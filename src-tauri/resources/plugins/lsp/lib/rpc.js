/**
 * JSON-RPC 2.0 поверх `proc` — транспорт для LSP.
 *
 * ## Почему не WebSocket и не stdio напрямую
 *
 * LSP по спецификации говорит по stdio с фреймингом `Content-Length`. У плагина
 * нет прямого доступа к stdio процесса — только `proc.spawn` с `onData`. Значит,
 * плагин сам режет поток на сообщения: копит байты, читает заголовки, ждёт
 * полное тело.
 *
 * ## Почему нужен свой парсер
 *
 * `proc:data` приходит кусками произвольного размера: заголовок может
 * разорваться между чанками, тело — тоже. Наивное `JSON.parse(chunk)` падает
 * на первом же крупном ответе. Здесь буфер накапливается, и сообщение
 * извлекается только когда оно целиком в буфере.
 *
 * ## Почему `Content-Length` в байтах, а не в символах
 *
 * `proc.onData` отдаёт **строку** (UTF-8 уже декодирован бэкендом). Длина в
 * байтах и в символах не совпадает для не-ASCII: русские буквы в сообщении
 * LSP — обычное дело (сообщения об ошибках). Поэтому тело измеряется через
 * `TextEncoder`, а буфер хранится как строка с учётом этой длины.
 */

/** @typedef {{ jsonrpc: '2.0'; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } }} JsonRpcMessage */

/**
 * Разбор потока LSP на сообщения.
 *
 * Класс не знает про транспорт: на вход — куски текста, на выход — готовые
 * сообщения. Это позволяет тестировать его без процесса.
 */
export class LspStreamParser {
  /** @type {string} */
  #buffer = '';
  /** @type {((message: JsonRpcMessage) => void) | null} */
  #onMessage = null;

  /** @param {(message: JsonRpcMessage) => void} handler */
  onMessage(handler) {
    this.#onMessage = handler;
  }

  /** @param {string} chunk */
  push(chunk) {
    this.#buffer += chunk;
    this.#drain();
  }

  /** Остаток буфера — для диагностики «сервер прислал мусор». */
  get pending() {
    return this.#buffer;
  }

  #drain() {
    // Одно чтение может содержать несколько сообщений: сервер вправе прислать
    // ответ на completion и диагностику одним пакетом.
    for (;;) {
      const headerEnd = this.#buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;

      const header = this.#buffer.slice(0, headerEnd);
      const lengthMatch = /content-length:\s*(\d+)/i.exec(header);
      if (!lengthMatch) {
        // Заголовок без длины — поток рассинхронизирован. Дальше читать
        // бессмысленно: всё, что придёт, будет мусором.
        this.#buffer = '';
        return;
      }

      const length = Number(lengthMatch[1]);
      const bodyStart = headerEnd + 4;
      const available = this.#buffer.length - bodyStart;

      if (available < length) return; // Тело ещё не пришло целиком.

      const body = this.#buffer.slice(bodyStart, bodyStart + length);
      this.#buffer = this.#buffer.slice(bodyStart + length);

      try {
        const message = JSON.parse(body);
        this.#onMessage?.(message);
      } catch (e) {
        console.error('[lsp] не удалось разобрать сообщение', e, body.slice(0, 200));
      }
    }
  }
}

/**
 * Кодировать сообщение в формат LSP.
 *
 * `Content-Length` считается по байтам UTF-8: кириллица в `message` иначе
 * ломала бы фрейминг, и сервер читал бы обрезанный JSON.
 *
 * @param {JsonRpcMessage} message
 */
export function encodeMessage(message) {
  const body = JSON.stringify(message);
  const bytes = new TextEncoder().encode(body).length;
  return `Content-Length: ${bytes}\r\n\r\n${body}`;
}

/**
 * JSON-RPC клиент: пары «запрос → ответ», таймауты, уведомления.
 *
 * Таймаут обязателен: языковой сервер может зависнуть (индексация, дедлок), и
 * без таймаута `await` в команде редактора висел бы вечно, блокируя попап.
 */
export class JsonRpcClient {
  /** @type {(payload: string) => void} */
  #write;
  #nextId = 1;
  /** @type {Map<number | string, { resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> }>} */
  #pending = new Map();
  /** @type {Map<string, (params: unknown) => void>} */
  #notifications = new Map();
  /** @type {LspStreamParser} */
  #parser;
  #disposed = false;

  /**
   * @param {(payload: string) => void} write как отправить текст серверу
   */
  constructor(write) {
    this.#write = write;
    this.#parser = new LspStreamParser();
    this.#parser.onMessage((message) => this.#handle(message));
  }

  /** @param {string} chunk */
  feed(chunk) {
    if (this.#disposed) return;
    this.#parser.push(chunk);
  }

  /**
   * Отправить запрос и дождаться ответа.
   *
   * @param {string} method
   * @param {unknown} params
   * @param {number} [timeoutMs]
   */
  request(method, params, timeoutMs = 15000) {
    if (this.#disposed) {
      return Promise.reject(new Error('LSP-клиент закрыт'));
    }

    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`LSP: нет ответа на "${method}" за ${timeoutMs} мс`));
      }, timeoutMs);

      this.#pending.set(id, { resolve, reject, timer });
      this.#send({ jsonrpc: '2.0', id, method, params });
    });
  }

  /**
   * Отправить уведомление (без ответа).
   * @param {string} method
   * @param {unknown} params
   */
  notify(method, params) {
    if (this.#disposed) return;
    this.#send({ jsonrpc: '2.0', method, params });
  }

  /**
   * Подписаться на уведомление сервера.
   * @param {string} method
   * @param {(params: unknown) => void} handler
   */
  onNotification(method, handler) {
    this.#notifications.set(method, handler);
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const [, entry] of this.#pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('LSP-клиент закрыт'));
    }
    this.#pending.clear();
    this.#notifications.clear();
  }

  /** @param {JsonRpcMessage} message */
  #send(message) {
    try {
      this.#write(encodeMessage(message));
    } catch (e) {
      console.error('[lsp] отправка не удалась', e);
    }
  }

  /** @param {JsonRpcMessage} message */
  #handle(message) {
    // Ответ на наш запрос.
    if (message.id !== undefined && message.method === undefined) {
      const entry = this.#pending.get(message.id);
      if (!entry) return; // Поздний ответ после таймаута — игнорируем.
      this.#pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        entry.reject(new Error(`LSP ${message.error.code}: ${message.error.message}`));
      } else {
        entry.resolve(message.result);
      }
      return;
    }

    // Запрос от сервера: LSP требует ответить, иначе сервер ждёт и не работает.
    if (message.id !== undefined && message.method) {
      this.#respondToServer(message);
      return;
    }

    // Уведомление от сервера.
    if (message.method) {
      const handler = this.#notifications.get(message.method);
      if (handler) {
        try {
          handler(message.params);
        } catch (e) {
          console.error(`[lsp] обработчик "${message.method}" упал`, e);
        }
      }
    }
  }

  /**
   * Ответ на запрос сервера.
   *
   * Сервер вправе спросить клиента о конфигурации (`workspace/configuration`)
   * или о действии (`window/showMessageRequest`). Если не ответить, он будет
   * ждать до своего таймаута, и все запросы встанут.
   *
   * @param {JsonRpcMessage} message
   */
  #respondToServer(message) {
    const id = message.id;
    let result = null;

    if (message.method === 'workspace/configuration') {
      // Возвращаем массив `null` по числу запрошенных секций: так сервер
      // использует свои умолчания, а не падает.
      const params = /** @type {{ items?: unknown[] } | undefined} */ (message.params);
      result = (params?.items ?? []).map(() => null);
    } else if (message.method === 'workspace/workspaceFolders') {
      result = [];
    } else if (message.method === 'client/registerCapability') {
      result = null;
    } else if (message.method === 'window/workDoneProgress/create') {
      result = null;
    }

    this.#send({ jsonrpc: '2.0', id, result });
  }
}
