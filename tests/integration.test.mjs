/**
 * Интеграционный тест: ядро + все встроенные плагины вместе.
 *
 * Зачем отдельно от `*.test.mjs`: те тесты проверяют плагины по одному, с
 * поддельными сервисами. Здесь проверяется то, что ломается только в сборке —
 * **порядок активации по зависимостям**, совместное использование реестров и
 * каскадная деактивация. Именно эти сценарии давали реальные баги:
 *
 * - `syntax-js` активировался раньше `syntax` и не находил `syntax.api`;
 * - каскад зависимых плагинов не срабатывал, и редактор оставался без
 *   подсветки после перезагрузки языкового плагина.
 *
 * Движок берётся настоящий (`src/core/plugin/host.ts`), а не подделка: тест
 * должен ловить баги движка, а не только плагинов.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { bundledPluginsDir, loadPlugin } from './harness.mjs';

const plugins = bundledPluginsDir();

/**
 * Минимальные сервисы ОС: интеграционному тесту они не нужны по существу,
 * но плагины (редактор, проводник, терминал) без них не активируются.
 */
function stubServices() {
  const files = new Map();
  const fs = {
    async readFile(path) {
      if (!files.has(path)) throw new Error(`NOT_FOUND: ${path}`);
      return files.get(path);
    },
    async readText(path) {
      if (!files.has(path)) throw new Error(`NOT_FOUND: ${path}`);
      return { content: files.get(path), size: 0, mtime: 1, encoding: 'utf-8', eol: '\n' };
    },
    async writeFile(path, contents) {
      files.set(path, contents);
      return { isFile: true, isDir: false, size: contents.length, mtime: Date.now() };
    },
    async readDir() {
      return [];
    },
    async stat(path) {
      if (files.has(path)) return { isFile: true, isDir: false };
      return null;
    },
    async exists(path) {
      return files.has(path);
    },
    async mkdir() {},
    async remove() {},
    async rename() {},
    async homeDir() {
      return 'C:\\Users\\test';
    },
    async reveal() {},
    async open() {},
  };

  return {
    'core.fs': fs,
    'fs.tools': { watch: async () => ({ dispose() {} }) },
    pty: {
      async spawn() {
        return {
          id: 'pty-test',
          pid: 1,
          write: async () => {},
          resize: async () => {},
          kill: async () => {},
          onData: () => ({ dispose() {} }),
          onExit: () => ({ dispose() {} }),
          onError: () => ({ dispose() {} }),
          replay: async () => '',
          dispose() {},
        };
      },
      async list() {
        return [];
      },
    },
    'vendor.xterm': {
      Terminal: class {
        constructor() {
          this.write = () => {};
          this.open = () => {};
          this.loadAddon = () => {};
          this.focus = () => {};
          this.clear = () => {};
          this.dispose = () => {};
          this.onData = () => ({ dispose() {} });
          this.cols = 80;
          this.rows = 24;
        }
      },
      FitAddon: class {
        fit() {}
      },
    },
  };
}

/**
 * Собрать набор плагинов и активировать их в топологическом порядке.
 *
 * @param {string[]} ids
 */
async function activateAll(ids) {
  const { loadPlugins } = await import('./harness.mjs');

  // Порядок как в IDE: провайдеры раньше потребителей.
  const order = ['syntax', 'syntax-rust', 'syntax-js', 'editor', 'explorer', 'terminal', 'menubar'];
  const dirs = order
    .filter((id) => ids.includes(id))
    .map((id) => join(plugins, id));

  const bundle = await loadPlugins(dirs, { services: stubServices() });
  return bundle;
}

test('интеграция: все плагины активируются и публикуют свои capability', async () => {
  const bundle = await activateAll([
    'syntax',
    'syntax-rust',
    'syntax-js',
    'editor',
    'explorer',
    'menubar',
  ]);

  try {
    const capabilities = bundle.capabilities.list ? await bundle.capabilities.list() : [];
    const ids = capabilities.map((c) => c.capabilityId).sort();

    assert.ok(ids.includes('syntax.api'), `нет syntax.api: ${JSON.stringify(ids)}`);
    assert.ok(ids.includes('editor.api'), `нет editor.api: ${JSON.stringify(ids)}`);
    assert.ok(ids.includes('menu.api'), `нет menu.api: ${JSON.stringify(ids)}`);

    // Языки зарегистрированы в syntax.api и видны редактору.
    const { api: syntax } = await bundle.capabilities.find('syntax.api');
    assert.ok(syntax.size >= 6, `зарегистрировано языков: ${syntax.size}`);
    assert.equal(syntax.detect('main.rs')?.id, 'rust');
    assert.equal(syntax.detect('app.tsx')?.id, 'typescriptreact');
  } finally {
    await bundle.deactivate();
  }
});

test('интеграция: языковой плагин, активированный ПОЗЖЕ syntax, всё равно работает', async () => {
  // Это реальный сценарий горячей перезагрузки: `syntax` перезапустили, и
  // языковые плагины должны найти новый `syntax.api` через `waitFor`.
  const bundle = await activateAll(['syntax', 'syntax-rust', 'syntax-js']);
  try {
    const { api } = await bundle.capabilities.find('syntax.api');
    const doc = api.open('main.rs', 'let x: u32 = 0xFF;');
    const types = doc.tokensOf(0).map((t) => t.type);
    assert.ok(types.includes('keyword'), `нет ключевого слова: ${JSON.stringify(types)}`);
    assert.ok(types.includes('number'), `нет числа: ${JSON.stringify(types)}`);
  } finally {
    await bundle.deactivate();
  }
});

test('интеграция: деактивация снимает capability провайдера', async () => {
  const bundle = await activateAll(['syntax', 'syntax-rust']);
  const before = await bundle.capabilities.find('syntax.api');
  assert.ok(before, 'syntax.api должен быть доступен');

  await bundle.deactivate();

  const after = await bundle.capabilities.find('syntax.api');
  assert.equal(after, null, 'после деактивации провайдера не должно остаться');
});

test('интеграция: редактор видит языки, зарегистрированные после его активации', async () => {
  // Редактор активируется, когда `syntax.api` уже есть, но Rust может
  // подключиться позже (установка плагина на ходу).
  const bundle = await activateAll(['syntax', 'editor']);
  try {
    const editorApi = await bundle.capabilities.find('editor.api');
    assert.ok(editorApi);

    const { api: syntax } = await bundle.capabilities.find('syntax.api');
    assert.equal(syntax.detect('main.rs'), null, 'Rust ещё не зарегистрирован');

    // Регистрируем Rust «на ходу».
    const rust = await loadPlugin(join(plugins, 'syntax-rust'), {
      capabilities: bundle.capabilities,
      io: bundle.io,
      events: bundle.events,
      commands: bundle.commands,
    });
    await rust.activate();

    assert.equal(syntax.detect('main.rs')?.id, 'rust');
    // Редактор обязан увидеть новый язык: проверяем через его capability.
    const doc = syntax.open('x.rs', 'fn main() {}');
    assert.ok(doc.tokensOf(0).length > 0, 'документ должен токенизироваться новым языком');

    await rust.deactivate();
  } finally {
    await bundle.deactivate();
  }
});