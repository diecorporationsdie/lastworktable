/**
 * Проверка `GraphModuleLoader` в настоящем браузере.
 *
 * Зачем отдельно от Node-тестов: загрузчик опирается на `Blob`, `URL.createObjectURL`
 * и динамический `import()` blob-URL. В Node этого нет, поэтому там проверялся
 * только граф. Здесь проверяется то, что действительно исполняется в IDE:
 * сборка модулей, подстановка URL и реальный `import()`.
 *
 * Результат выводится в DOM и в `window.__TEST_RESULTS`, чтобы его можно было
 * прочитать из браузерного теста.
 */

import { GraphModuleLoader } from '../../src/core/plugin/module-loader';

interface CheckResult {
  name: string;
  ok: boolean;
  detail?: string;
}

const results: CheckResult[] = [];

async function check(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e) });
  }
}

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

/** Собрать плагин из «папки в памяти» и активировать его. */
async function loadPlugin(files: Record<string, string>, entry = 'index.js') {
  const loader = new GraphModuleLoader();
  return loader.load({
    manifest: { id: 'test', name: 'Test', version: '1.0.0' },
    entryCode: files[entry],
    entryPath: entry,
    files: Object.keys(files),
    readFile: (path: string) => {
      const content = files[path];
      if (content === undefined) {
        return Promise.reject(new Error(`нет файла ${path}`));
      }
      return Promise.resolve(content);
    },
  });
}

async function run(): Promise<void> {
  await check('один файл без импортов', async () => {
    const mod = await loadPlugin({
      'index.js': `export function activate() { globalThis.__single = 'ok'; }`,
    });
    await mod.activate?.({} as never);
    assert((globalThis as Record<string, unknown>).__single === 'ok', 'activate не вызвался');
  });

  await check('относительный импорт в подкаталоге', async () => {
    const mod = await loadPlugin({
      'index.js': `
        import { greet } from './lib/greet.js';
        export function activate() { globalThis.__greet = greet('мир'); }
      `,
      'lib/greet.js': `export function greet(name) { return 'привет, ' + name; }`,
    });
    await mod.activate?.({} as never);
    assert((globalThis as Record<string, unknown>).__greet === 'привет, мир', 'импорт не сработал');
  });

  await check('вложенные каталоги и ../', async () => {
    const mod = await loadPlugin({
      'index.js': `
        import { v } from './src/deep/main.js';
        export function activate() { globalThis.__nested = v; }
      `,
      'src/deep/main.js': `
        import { base } from '../../lib/base.js';
        export const v = base + 1;
      `,
      'lib/base.js': `export const base = 41;`,
    });
    await mod.activate?.({} as never);
    assert((globalThis as Record<string, unknown>).__nested === 42, 'вложенность не сработала');
  });

  await check('общий модуль — один экземпляр', async () => {
    const mod = await loadPlugin({
      'index.js': `
        import { state, inc } from './shared.js';
        import './a.js';
        export function activate() { globalThis.__count = state.count; }
      `,
      'shared.js': `export const state = { count: 0 };\nexport function inc() { state.count++; }`,
      'a.js': `import { inc } from './shared.js';\ninc();`,
    });
    await mod.activate?.({} as never);
    // Если бы shared.js исполнился дважды, count был бы 0.
    assert((globalThis as Record<string, unknown>).__count === 1, 'общий модуль продублирован');
  });

  await check('?raw отдаёт текст файла', async () => {
    const mod = await loadPlugin({
      'index.js': `
        import tpl from './tpl.html?raw';
        export function activate() { globalThis.__tpl = tpl; }
      `,
      'tpl.html': '<div class="x">привет & пока</div>',
    });
    await mod.activate?.({} as never);
    assert(
      (globalThis as Record<string, unknown>).__tpl === '<div class="x">привет & пока</div>',
      'raw не сработал',
    );
  });

  await check('.json как default-export', async () => {
    const mod = await loadPlugin({
      'index.js': `
        import cfg from './config.json';
        export function activate() { globalThis.__port = cfg.port; }
      `,
      'config.json': '{"port":8080,"name":"тест"}',
    });
    await mod.activate?.({} as never);
    assert((globalThis as Record<string, unknown>).__port === 8080, 'json не сработал');
  });

  await check('голый импорт отвергается с объяснением', async () => {
    let error: unknown = null;
    try {
      await loadPlugin({ 'index.js': `import x from 'react';` });
    } catch (e) {
      error = e;
    }
    assert(error !== null, 'должна быть ошибка');
    const message = String(error);
    assert(message.includes('голый импорт'), `не то сообщение: ${message}`);
    assert(message.includes('node_modules'), 'нет объяснения про node_modules');
  });

  await check('цикл отвергается с цепочкой', async () => {
    let error: unknown = null;
    try {
      await loadPlugin({
        'index.js': `import './a.js';`,
        'a.js': `import './b.js';`,
        'b.js': `import './a.js';`,
      });
    } catch (e) {
      error = e;
    }
    assert(String(error).includes('циклический импорт'), `не то сообщение: ${String(error)}`);
  });

  await check('повторная загрузка даёт свежий код', async () => {
    // Горячая перезагрузка: правка файла должна примениться.
    const first = await loadPlugin({
      'index.js': `export function activate() { globalThis.__ver = 1; }`,
    });
    await first.activate?.({} as never);
    assert((globalThis as Record<string, unknown>).__ver === 1, 'первая версия');

    const second = await loadPlugin({
      'index.js': `export function activate() { globalThis.__ver = 2; }`,
    });
    await second.activate?.({} as never);
    assert((globalThis as Record<string, unknown>).__ver === 2, 'вторая версия не применилась');
  });

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;

  const el = document.getElementById('results');
  if (el) {
    el.innerHTML = results
      .map((r) =>
        r.ok
          ? `<div class="ok">✓ ${r.name}</div>`
          : `<div class="fail">✗ ${r.name}: ${r.detail ?? ''}</div>`,
      )
      .join('');
  }

  (globalThis as Record<string, unknown>).__TEST_RESULTS = {
    passed,
    failed,
    results,
  };
}

void run();
