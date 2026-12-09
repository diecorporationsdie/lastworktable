/**
 * Языковой сервер: запуск процесса, инициализация, документы, запросы.
 *
 * Один экземпляр = один процесс LSP для одного языка. Клиент сам решает,
 * когда перезапустить сервер (падение, смена конфигурации).
 */

/** @typedef {import('./positions.js').Position} Position */

import { JsonRpcClient } from './rpc.js';
import { offsetOfLineColumn, offsetToPosition } from './positions.js';

/** Ключ языка → сервер. Заполняется конфигурацией. */
export const DEFAULT_TIMEOUT_MS = 20000;

/**
 * Языковой сервер.
 *
 * Жизненный цикл:
 *
 * ```
 * spawn → initialize → initialized → didOpen(doc) → запросы → shutdown/exit
 * ```
 *
 * `initialize` обязателен: без него сервер не отвечает ни на что.
 */
export class LanguageServer {
  /** @type {string} */
  #languageId;
  /** @type {any} */
  #proc = null;
  /** @type {JsonRpcClient | null} */
  #rpc = null;
  /** @type {string | null} */
  #rootUri = null;
  #ready = false;
  #disposed = false;
  /** @type {Map<string, { version: number; text: string; languageId: string }>} */
  #documents = new Map();
  /** @type {Array<{ dispose(): void }>} */
  #subs = [];
  /** @type {((params: unknown) => void) | null} */
  #onDiagnostics = null;
  /** @type {(state: { languageId: string; ready: boolean; error?: string }) => void} */
  #onStateChange;
  /** @type {any} */
  #capabilities = {};

  /**
   * @param {object} options
   * @param {string} options.languageId
   * @param {(state: { languageId: string; ready: boolean; error?: string }) => void} options.onStateChange
   */
  constructor(options) {
    this.#languageId = options.languageId;
    this.#onStateChange = options.onStateChange;
  }

  get languageId() {
    return this.#languageId;
  }

  get ready() {
    return this.#ready && !this.#disposed;
  }

  get capabilities() {
    return this.#capabilities;
  }

  /**
   * Запустить сервер.
   *
   * @param {object} options
   * @param {any} options.proc сервис `proc`
   * @param {string} options.command
   * @param {string[]} [options.args]
   * @param {string} [options.cwd]
   * @param {Record<string, string>} [options.env]
   * @param {string | null} [options.rootUri]
   * @param {string} [options.rootPath]
   */
  async start(options) {
    const { proc, command, args = [], cwd, env, rootUri, rootPath: rootPathRaw } = options;
    this.#rootUri = rootUri ?? null;

    // `shell: false` — принципиально: языковой сервер запускается как
    // программа с аргументами, а не через оболочку. Иначе путь с пробелом
    // развалится, а `&` в пути исполнится как оператор.
    const handle = await proc.spawn({
      program: command,
      args,
      cwd,
      env,
      shell: false,
      stdin: true,
    });
    this.#proc = handle;

    const rpc = new JsonRpcClient((payload) => {
      void handle.write(payload);
    });
    this.#rpc = rpc;

    this.#subs.push(handle.onData((/** @type {string} */ chunk) => rpc.feed(chunk)));
    this.#subs.push(
      handle.onExit((/** @type {number | null} */ code) => {
        this.#ready = false;
        this.#onStateChange({
          languageId: this.#languageId,
          ready: false,
          error: code === 0 ? undefined : `сервер завершился с кодом ${code}`,
        });
      }),
    );
    this.#subs.push(
      handle.onError((/** @type {string} */ message) => {
        this.#onStateChange({
          languageId: this.#languageId,
          ready: false,
          error: message,
        });
      }),
    );

    rpc.onNotification('textDocument/publishDiagnostics', (params) => {
      this.#onDiagnostics?.(params);
    });
    // Сервер может попросить перечитать конфигурацию — отвечаем пустым.
    rpc.onNotification('workspace/configuration', () => {});

    const rootPath = rootPathRaw ?? null;
    const initResult = await rpc.request(
      'initialize',
      {
        processId: null,
        clientInfo: { name: 'LAST WORK TABLE', version: '0.7.0' },
        rootUri: this.#rootUri,
        rootPath,
        capabilities: {
          textDocument: {
            synchronization: { dynamicRegistration: false, didSave: true },
            completion: {
              dynamicRegistration: false,
              completionItem: {
                snippetSupport: false,
                documentationFormat: ['plaintext', 'markdown'],
                // Серверу сообщаем, что умеем `insertText` и `textEdit`.
                insertReplaceSupport: true,
              },
              contextSupport: true,
            },
            hover: { contentFormat: ['plaintext', 'markdown'] },
            publishDiagnostics: { relatedInformation: false },
          },
          workspace: {
            workspaceFolders: false,
            configuration: false,
          },
          window: { workDoneProgress: false },
        },
      },
      DEFAULT_TIMEOUT_MS,
    );

    this.#capabilities = /** @type {any} */ (initResult)?.capabilities ?? {};
    rpc.notify('initialized', {});
    this.#ready = true;
    this.#onStateChange({ languageId: this.#languageId, ready: true });
  }

  /** @param {(params: unknown) => void} handler */
  onDiagnostics(handler) {
    this.#onDiagnostics = handler;
  }

  /**
   * Сообщить серверу, что документ открыт. Без этого `completion` вернёт пусто:
   * сервер не знает о файле.
   *
   * @param {string} path
   * @param {string} text
   * @param {string} languageId
   */
  didOpen(path, text, languageId) {
    if (!this.#rpc || !this.ready) return;
    const existing = this.#documents.get(path);
    const version = (existing?.version ?? 0) + 1;
    this.#documents.set(path, { version, text, languageId });

    this.#rpc.notify('textDocument/didOpen', {
      textDocument: {
        uri: toUri(path),
        languageId,
        version,
        text,
      },
    });
  }

  /**
   * Полное обновление документа.
   *
   * LSP допускает инкрементальные правки диапазоном, но они требуют точных
   * позиций и легко рассинхронизируют сервер при ошибке. Полное обновление
   * дешевле по надёжности: тексты в редакторе не настолько велики, а
   * «сервер думает, что текст другой» — самый неприятный класс багов.
   *
   * @param {string} path
   * @param {string} text
   */
  didChange(path, text) {
    if (!this.#rpc || !this.ready) return;
    const doc = this.#documents.get(path);
    if (!doc) return;
    if (doc.text === text) return;

    doc.version += 1;
    doc.text = text;
    this.#rpc.notify('textDocument/didChange', {
      textDocument: { uri: toUri(path), version: doc.version },
      contentChanges: [{ text }],
    });
  }

  /** @param {string} path */
  didClose(path) {
    if (!this.#rpc || !this.ready) return;
    if (!this.#documents.has(path)) return;
    this.#documents.delete(path);
    this.#rpc.notify('textDocument/didClose', { textDocument: { uri: toUri(path) } });
  }

  /**
   * Запросить варианты автодополнения.
   *
   * @param {string} path
   * @param {string} text
   * @param {number} line 1-based
   * @param {number} column 1-based
   */
  async completion(path, text, line, column) {
    if (!this.#rpc || !this.ready) return [];
    const offset = offsetOfLineColumn(text, line, column);
    const position = offsetToPosition(text, offset);

    const result = await this.#rpc.request('textDocument/completion', {
      textDocument: { uri: toUri(path) },
      position,
      context: { triggerKind: 1 },
    });

    // Ответ бывает двух видов: массив или `CompletionList`.
    if (Array.isArray(result)) return result;
    const list = /** @type {{ items?: unknown[] } | null} */ (result);
    return Array.isArray(list?.items) ? list.items : [];
  }

  /**
   * Запросить подсказку под курсором.
   *
   * @param {string} path
   * @param {string} text
   * @param {number} line 1-based
   * @param {number} column 1-based
   */
  async hover(path, text, line, column) {
    if (!this.#rpc || !this.ready) return null;
    const offset = offsetOfLineColumn(text, line, column);
    const position = offsetToPosition(text, offset);
    return this.#rpc.request('textDocument/hover', {
      textDocument: { uri: toUri(path) },
      position,
    });
  }

  /** Корректно погасить сервер. */
  async stop() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#ready = false;

    if (this.#rpc) {
      // `shutdown` — вежливая просьба, `exit` — приказ. Если сервер не
      // ответил за секунду, процесс всё равно убивается ниже.
      try {
        await this.#rpc.request('shutdown', null, 1000);
        this.#rpc.notify('exit', null);
      } catch {
        // Сервер мог уже умереть — это не ошибка остановки.
      }
      this.#rpc.dispose();
      this.#rpc = null;
    }

    for (const sub of this.#subs) {
      try {
        sub.dispose?.();
      } catch {
        // Освобождение не должно бросать.
      }
    }
    this.#subs = [];

    const proc = this.#proc;
    this.#proc = null;
    if (proc) {
      try {
        await proc.kill();
      } catch {
        // Процесс мог завершиться сам.
      }
    }
    this.#documents.clear();
  }
}

/**
 * Путь → URI файла.
 *
 * Windows: `C:\a\b.ts` → `file:///C:/a/b.ts`. Кодировать нужно пробелы и
 * не-ASCII, иначе сервер не откроет файл.
 *
 * @param {string} path
 */
export function toUri(path) {
  const normalized = path.replace(/\\/g, '/');
  const withSlash = normalized.startsWith('/') ? normalized : `/${normalized}`;
  // `encodeURI` не трогает `:` и `/` — они нужны в пути.
  return `file://${encodeURI(withSlash)}`;
}

/**
 * URI → путь.
 * @param {string} uri
 */
export function fromUri(uri) {
  let path = uri.replace(/^file:\/\//, '');
  try {
    path = decodeURI(path);
  } catch {
    // Битый процентный escape: оставляем как есть.
  }
  // Windows: `/C:/a/b` → `C:/a/b`.
  if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
  return path;
}
