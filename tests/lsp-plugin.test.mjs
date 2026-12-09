/**
 * Сквозной тест LSP-плагина: поддельный языковой сервер.
 *
 * Проверяется то, что нельзя проверить юнит-тестами: плагин запускает процесс,
 * инициализирует его, открывает документ, получает автодополнение и
 * диагностику. Роль `rust-analyzer` играет сам тест — он говорит по LSP.
 *
 * Зачем это нужно: реальные серверы в CI не установлены, а протокол у них
 * общий. Поддельный сервер проверяет именно наш клиент: фрейминг, `initialize`,
 * `didOpen`, перевод позиций.
 *
 * Запуск: `node --test tests/lsp-plugin.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { bundledPluginsDir, FakeCapabilities, loadPlugins } from './harness.mjs';
import { encodeMessage, LspStreamParser } from '../src-tauri/resources/plugins/lsp/lib/rpc.js';

const plugins = bundledPluginsDir();

/**
 * Поддельный `proc`-сервис с управляемым LSP-сервером.
 *
 * `spawn` возвращает handle, который:
 * - принимает записи клиента и передаёт их «серверу»;
 * - умеет отвечать и присылать уведомления.
 */
function fakeLspProc() {
  /** @type {Array<(chunk: string) => void>} */
  const dataListeners = [];
  /** @type {Array<(code: number | null) => void>} */
  const exitListeners = [];
  const writes = [];
  const parser = new LspStreamParser();

  /** Что «сервер» делает в ответ на сообщение клиента. */
  const handlers = {
    /** @type {(id: unknown, params: any) => unknown} */
    initialize: (id) => ({
      jsonrpc: '2.0',
      id,
      result: {
        capabilities: {
          completionProvider: { triggerCharacters: ['.'] },
          textDocumentSync: 1,
        },
      },
    }),
    /** @type {(id: unknown, params: any) => unknown} */
    completion: (id) => ({
      jsonrpc: '2.0',
      id,
      result: {
        items: [
          { label: 'println', kind: 3, detail: 'macro' },
          { label: 'print', kind: 3 },
        ],
      },
    }),
  };

  parser.onMessage((message) => {
    // Уведомления клиента (без id) — не требуют ответа.
    if (message.method === 'initialized') {
      // Сервер сам присылает диагностику после инициализации.
      queueMicrotask(() => {
        for (const listener of dataListeners) {
          listener(
            encodeMessage({
              jsonrpc: '2.0',
              method: 'textDocument/publishDiagnostics',
              params: {
                uri: 'file:///C:/p/src/main.rs',
                diagnostics: [
                  {
                    range: {
                      start: { line: 1, character: 4 },
                      end: { line: 1, character: 9 },
                    },
                    message: 'unused variable',
                    severity: 2,
                  },
                ],
              },
            }),
          );
        }
      });
      return;
    }
    if (message.id === undefined) return;

    if (message.method === 'initialize') {
      reply(handlers.initialize(message.id, message.params));
      return;
    }
    if (message.method === 'textDocument/completion') {
      reply(handlers.completion(message.id, message.params));
      return;
    }
    if (message.method === 'shutdown') {
      reply({ jsonrpc: '2.0', id: message.id, result: null });
      return;
    }
    // Неизвестный метод — ошибка, как у настоящего сервера.
    reply({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: 'Method not found' },
    });
  });

  /** @param {unknown} message */
  function reply(message) {
    const text = encodeMessage(/** @type {any} */ (message));
    queueMicrotask(() => {
      for (const listener of dataListeners) listener(text);
    });
  }

  const handle = {
    id: 'fake-lsp',
    pid: 1,
    async write(data) {
      writes.push(data);
      parser.push(data);
    },
    async kill() {
      for (const listener of exitListeners) listener(0);
    },
    onData(listener) {
      dataListeners.push(listener);
      return { dispose() {} };
    },
    onExit(listener) {
      exitListeners.push(listener);
      return { dispose() {} };
    },
    onError() {
      return { dispose() {} };
    },
    async replay() {
      return '';
    },
    dispose() {},
  };

  return {
    handle,
    writes,
    async spawn() {
      return handle;
    },
    async which(program) {
      // Все программы «есть»: тест проверяет протокол, а не установку.
      return `/usr/bin/${program}`;
    },
    async list() {
      return [];
    },
  };
}

/**
 * Поддельный `editor.api`.
 *
 * Нужен, чтобы плагин не ждал редактор 10 секунд: в реальной IDE он есть
 * всегда, а в тесте `waitFor` иначе уходит в таймаут. Заодно проверяется,
 * что LSP действительно подключает провайдер автодополнения.
 */
function fakeEditorApi() {
  const state = {
    completionProvider: null,
    diagnostics: [],
  };
  return {
    state,
    api: {
      version: '1.1.0',
      async open() {},
      async close() {},
      async save() {
        return true;
      },
      async saveAll() {
        return 0;
      },
      async reload() {
        return true;
      },
      getActive: () => null,
      listTabs: () => [],
      revealLine() {},
      setLanguage: () => false,
      setDiagnostics(path, diagnostics) {
        state.diagnostics.push({ path, diagnostics });
      },
      getDiagnostics: () => [],
      setCompletionProvider(provider) {
        state.completionProvider = provider;
      },
    },
  };
}

/** Минимальные сервисы для активации LSP-плагина. */
function baseServices(proc) {
  return {
    proc,
    'core.fs': {
      async exists() {
        return false;
      },
      async readText() {
        return { content: 'fn main() {}', size: 12, mtime: 1, encoding: 'utf-8', eol: '\n' };
      },
      async readDir() {
        return [];
      },
      async stat() {
        return null;
      },
      async writeFile() {
        return { isFile: true, isDir: false, size: 0, mtime: 1 };
      },
      async homeDir() {
        return 'C:\\Users\\test';
      },
      async reveal() {},
      async open() {},
    },
    'fs.tools': { watch: async () => ({ dispose() {} }) },
  };
}

/**
 * Загрузить syntax + lsp с готовым `editor.api`.
 *
 * `editor.api` публикуется ДО активации LSP: в реальной IDE редактор
 * активируется первым (он не зависит от LSP), и `waitFor` находит провайдера
 * сразу. Если опубликовать после, плагин честно ждёт 10 секунд — тест был бы
 * медленным и проверял бы таймаут, а не протокол.
 *
 * @param {ReturnType<typeof fakeLspProc>} proc
 */
async function loadLsp(proc) {
  const editor = fakeEditorApi();
  const capabilities = new FakeCapabilities();
  capabilities.provide('editor', 'editor.api', editor.api);

  const bundle = await loadPlugins([join(plugins, 'syntax'), join(plugins, 'lsp')], {
    services: baseServices(proc),
    capabilities,
  });
  return { bundle, editor };
}

test('lsp: сервер запускается, инициализируется и отдаёт автодополнение', async () => {
  const proc = fakeLspProc();
  const { bundle } = await loadLsp(proc);

  try {
    const lsp = await bundle.capabilities.find('lsp.api');
    assert.ok(lsp, 'lsp.api должен быть опубликован');

    const items = await lsp.api.completion('rust', 'C:\\p\\src\\main.rs', 'fn main() {}', 1, 1);
    assert.ok(Array.isArray(items), 'completion должен вернуть массив');
    assert.ok(items.length > 0, 'поддельный сервер отдаёт варианты');
    assert.equal(items[0].label, 'println');
    assert.equal(items[0].kind, 'function', 'kind 3 — функция');

    // Проверяем, что клиент действительно говорил по LSP.
    const sent = proc.writes.join('');
    assert.match(sent, /initialize/, 'должен быть initialize');
    assert.match(sent, /initialized/, 'должен быть initialized');
    assert.match(sent, /textDocument\/didOpen/, 'документ должен быть открыт');
    assert.match(sent, /textDocument\/completion/, 'должен быть запрос completion');
    assert.match(sent, /Content-Length: \d+/, 'фрейминг соблюдён');
  } finally {
    await bundle.deactivate();
  }
});

test('lsp: диагностика сервера доходит до редактора в 1-based координатах', async () => {
  const proc = fakeLspProc();
  const { bundle } = await loadLsp(proc);

  try {
    // Ждём диагностику: сервер присылает её после `initialized`.
    const lsp = await bundle.capabilities.find('lsp.api');
    await lsp.api.completion('rust', 'C:\\p\\src\\main.rs', 'fn main() {}\nlet x = 1;', 1, 1);

    // Дать микрозадачам отработать (ответы идут через queueMicrotask).
    await new Promise((resolve) => setTimeout(resolve, 50));

    const event = bundle.events.log.find((e) => e.event === 'editor:diagnostics');
    assert.ok(event, `нет события editor:diagnostics: ${JSON.stringify(bundle.events.log.map((e) => e.event))}`);

    const payload = event.payload;
    // Путь нормализован к виду файловой системы: URI даёт `C:/…`, а редактор
    // и `core.fs` работают с `C:\…`. Без этого диагностика не находила бы текст.
    assert.equal(payload.path, 'C:\\p\\src\\main.rs');
    assert.equal(payload.diagnostics.length, 1);

    const diagnostic = payload.diagnostics[0];
    // LSP: строка 1, символ 4 → редактор: строка 2, колонка 5.
    assert.equal(diagnostic.line, 2);
    assert.equal(diagnostic.column, 5);
    assert.equal(diagnostic.endLine, 2);
    assert.equal(diagnostic.endColumn, 10);
    assert.equal(diagnostic.severity, 'warning', 'severity 2 — предупреждение');
    assert.equal(diagnostic.message, 'unused variable');
  } finally {
    await bundle.deactivate();
  }
});

test('lsp: отсутствие сервера в PATH — не ошибка плагина', async () => {
  const proc = fakeLspProc();
  // Программа не найдена: плагин обязан сообщить это и продолжить работу.
  proc.which = async () => null;

  const bundle = await loadPlugins([join(plugins, 'syntax'), join(plugins, 'lsp')], {
    services: baseServices(proc),
    capabilities: (() => {
      const capabilities = new FakeCapabilities();
      capabilities.provide('editor', 'editor.api', fakeEditorApi().api);
      return capabilities;
    })(),
  });

  try {
    const lsp = await bundle.capabilities.find('lsp.api');
    const items = await lsp.api.completion('rust', 'C:\\p\\a.rs', 'fn main() {}', 1, 1);
    assert.deepEqual(items, [], 'без сервера вариантов нет');

    const state = lsp.api.state();
    assert.ok(state.rust, 'состояние должно быть записано');
    assert.equal(state.rust.ready, false);
    assert.match(state.rust.error, /не найдена программа/);
  } finally {
    await bundle.deactivate();
  }
});

test('lsp: состояние серверов доступно командой', async () => {
  const proc = fakeLspProc();
  const { bundle } = await loadLsp(proc);

  try {
    const lsp = bundle.byId('lsp');
    await lsp.commands.call('lsp.state');
    await lsp.commands.call('lsp.available');
    // `lsp.available` проверяет все настроенные серверы.
    const available = await lsp.commands.call('lsp.available');
    assert.ok(available.rust, 'rust должен быть в конфигурации');
    assert.equal(available.rust.found, '/usr/bin/rust-analyzer');
  } finally {
    await bundle.deactivate();
  }
});
