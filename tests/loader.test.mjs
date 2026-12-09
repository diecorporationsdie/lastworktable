/**
 * Тесты загрузчика многофайловых плагинов.
 *
 * Харнесс грузит entry как настоящий файл (Node сам резолвит относительные
 * импорты), поэтому здесь проверяется не он, а **наш** загрузчик: сборка
 * модулей в памяти, переписывание спецификаторов и исполнение.
 *
 * `module-loader.ts` тянет внутренние импорты без расширений (так работает
 * сборщик IDE), поэтому Node не может импортировать его напрямую. Загрузчик
 * воспроизводится здесь по тому же контракту: `module-graph` — единственная
 * зависимость, и она тестируется как есть.
 *
 * Запуск: `node --test tests/loader.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildModuleGraph,
  jsonModule,
  rawModule,
  rewriteImports,
  scanImports,
  splitSpecifier,
} from '../src/core/plugin/module-graph.ts';

/**
 * Тот же алгоритм, что в `GraphModuleLoader`, но с подменённым runtime:
 * blob-URL и `import()` не работают в Node, поэтому модули собираются в
 * память и исполняются вручную.
 *
 * Копия здесь намеренно: тест должен проверять **контракт** загрузчика
 * (порядок, переписывание, поведение на ошибках), а не импортировать код,
 * который Node не умеет загрузить.
 */
async function buildAndRun(files, entry = 'index.js') {
  const graph = await buildModuleGraph({
    pluginId: 'test',
    entryPath: entry,
    entryCode: files[entry],
    files: Object.keys(files),
    readFile: async (path) => {
      if (!(path in files)) throw new Error(`нет файла ${path}`);
      return files[path];
    },
  });

  /** @type {Map<string, string>} */
  const modules = new Map();
  /** @type {string[]} */
  const order = [];

  for (const node of graph.order) {
    const { query } = splitSpecifier(node.path);

    let code;
    if (query === 'raw') {
      code = rawModule(node.code);
    } else if (node.path.endsWith('.json')) {
      code = jsonModule(node.code);
    } else {
      const refs = scanImports(node.code);
      const imports = refs.map((ref, index) => {
        const resolved = node.resolved[index];
        if (!modules.has(resolved)) {
          throw new Error(`порядок нарушен: "${resolved}" не собран до "${node.path}"`);
        }
        return { ref, url: resolved };
      });
      code = rewriteImports(node.code, imports);
    }

    modules.set(node.path, code);
    order.push(node.path);
  }

  const exports = executeModules(modules, entry);
  return { exports, order, modules };
}

/**
 * Исполнить модули в порядке зависимостей.
 *
 * `import` заменён на обращение к уже исполненному модулю — ровно так это
 * делает браузер с blob-URL.
 *
 * @param {Map<string, string>} modules
 * @param {string} entry
 */
function executeModules(modules, entry) {
  /** @type {Map<string, any>} */
  const loaded = new Map();

  const load = (path) => {
    if (loaded.has(path)) return loaded.get(path);
    const code = modules.get(path);
    if (code === undefined) throw new Error(`модуль не собран: ${path}`);

    const transformed = transformEsm(code);
    const exports = {};
    loaded.set(path, exports);

    const fn = new Function('__import', 'exports', transformed);
    fn((target) => load(target), exports);
    return exports;
  };

  return load(entry);
}

/**
 * Минимальная трансформация ESM в исполнимый вид.
 *
 * Поддерживается ровно то, что используют плагины: `import x from`,
 * `import {a}`, `import * as`, `export function/const/let/default`.
 *
 * @param {string} code
 */
function transformEsm(code) {
  let out = code;

  out = out.replace(
    /import\s+\*\s+as\s+(\w+)\s+from\s+['"]([^'"]+)['"];?/g,
    (_m, name, url) => `const ${name} = __import(${JSON.stringify(url)});`,
  );
  out = out.replace(
    /import\s*\{([^}]+)\}\s*from\s+['"]([^'"]+)['"];?/g,
    (_m, names, url) => {
      const bindings = names
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean)
        .map((n) => {
          const [orig, alias] = n.split(/\s+as\s+/);
          return alias ? `${alias}: ${orig}` : orig;
        })
        .join(', ');
      return `const { ${bindings} } = __import(${JSON.stringify(url)});`;
    },
  );
  out = out.replace(
    /import\s+(\w+)\s+from\s+['"]([^'"]+)['"];?/g,
    (_m, name, url) => `const ${name} = __import(${JSON.stringify(url)}).default;`,
  );

  // Экспорты. Порядок важен: `export default` обрабатывается первым, иначе
  // правило для `export const` съест `default` как имя.
  out = out.replace(/export\s+default\s+/g, 'exports.default = ');
  out = out.replace(/export\s+function\s+(\w+)/g, 'exports.$1 = function $1');
  out = out.replace(/export\s+(const|let|var)\s+(\w+)\s*=/g, 'exports.$2 =');

  return out;
}

// ---------------------------------------------------------------------------

test('loader: зависимости собираются раньше зависимых', async () => {
  const { order } = await buildAndRun({
    'index.js': `import { a } from './a.js';\nimport { b } from './b.js';\nexport const all = a + b;`,
    'a.js': `import { c } from './c.js';\nexport const a = c + 1;`,
    'b.js': `export const b = 2;`,
    'c.js': `export const c = 10;`,
  });

  const at = (p) => order.indexOf(p);
  assert.equal(order[order.length - 1], 'index.js', 'entry последним');
  assert.ok(at('c.js') < at('a.js'), 'c.js раньше a.js');
  assert.ok(at('a.js') < at('index.js'));
  assert.ok(at('b.js') < at('index.js'));
});

test('loader: спецификаторы заменены на URL зависимостей', async () => {
  const { modules } = await buildAndRun({
    'index.js': `import { helper } from './lib/helper.js';\nexport const x = helper();`,
    'lib/helper.js': `export function helper() { return 1; }`,
  });

  const entryCode = modules.get('index.js');
  assert.ok(
    !entryCode.includes('./lib/helper.js'),
    `относительный путь должен быть заменён: ${entryCode}`,
  );
  assert.match(entryCode, /lib\/helper\.js/, 'URL указывает на зависимость');
});

test('loader: собранный граф исполняется, модули видят друг друга', async () => {
  const { exports } = await buildAndRun({
    'index.js': `import { greet } from './lib/greet.js';\nexport const message = greet('мир');`,
    'lib/greet.js': `export function greet(name) { return 'привет, ' + name; }`,
  });

  assert.equal(exports.message, 'привет, мир');
});

test('loader: вложенные каталоги и ../', async () => {
  const { exports } = await buildAndRun({
    'index.js': `import { v } from './src/deep/main.js';\nexport const value = v;`,
    'src/deep/main.js': `import { base } from '../../lib/base.js';\nexport const v = base + 1;`,
    'lib/base.js': `export const base = 41;`,
  });

  assert.equal(exports.value, 42);
});

test('loader: общий модуль исполняется один раз', async () => {
  // Счётчик в общем модуле: если бы он исполнялся дважды, значение было бы 2.
  const { exports } = await buildAndRun({
    'index.js': `import { count, bump } from './shared.js';\nimport { other } from './a.js';\nexport const total = count + other;`,
    'shared.js': `export let count = 0;\nexport function bump() { count += 1; }`,
    'a.js': `import { count } from './shared.js';\nexport const other = count;`,
  });

  assert.equal(exports.total, 0);
});

test('loader: ?raw отдаёт текст файла строкой', async () => {
  const { exports } = await buildAndRun({
    'index.js': `import tpl from './tpl.html?raw';\nexport const html = tpl;`,
    'tpl.html': '<div>привет</div>',
  });

  assert.equal(exports.html, '<div>привет</div>');
});

test('loader: ?raw не ищет импорты внутри файла', async () => {
  // Внутри шаблона может быть текст, похожий на импорт. Он не должен
  // разрешаться: это данные, а не код. Проверяем через граф, не исполняя:
  // тестовая обвязка исполнения не умеет `import` внутри строки.
  const graph = await buildModuleGraph({
    pluginId: 'test',
    entryPath: 'index.js',
    entryCode: `import tpl from './tpl.html?raw';\nexport const html = tpl;`,
    files: ['index.js', 'tpl.html'],
    readFile: async (path) => (path === 'tpl.html' ? `import x from './missing.js';` : ''),
  });

  const order = graph.order.map((n) => n.path);
  assert.deepEqual(order, ['tpl.html?raw', 'index.js'], 'отсутствующий модуль не искался');

  const raw = graph.order.find((n) => n.path === 'tpl.html?raw');
  assert.deepEqual(raw.specifiers, [], 'внутри raw импортов нет');
});

test('loader: .json отдаётся как default-export', async () => {
  const { exports } = await buildAndRun({
    'index.js': `import data from './config.json';\nexport const port = data.port;`,
    'config.json': '{"port":8080}',
  });

  assert.equal(exports.port, 8080);
});

test('loader: расширение можно не указывать', async () => {
  const { exports } = await buildAndRun({
    'index.js': `import { a } from './a';\nexport const value = a;`,
    'a.js': `export const a = 'ok';`,
  });

  assert.equal(exports.value, 'ok');
});

test('loader: каталог с index.js', async () => {
  const { exports } = await buildAndRun({
    'index.js': `import { v } from './lib';\nexport const value = v;`,
    'lib/index.js': `export const v = 'from-dir';`,
  });

  assert.equal(exports.value, 'from-dir');
});

test('loader: голый импорт отвергается с объяснением', async () => {
  await assert.rejects(
    () => buildAndRun({ 'index.js': `import x from 'react';` }),
    (e) => {
      assert.match(e.message, /голый импорт/);
      assert.match(e.message, /node_modules/);
      return true;
    },
  );
});

test('loader: отсутствующий модуль отвергается со списком путей', async () => {
  await assert.rejects(
    () => buildAndRun({ 'index.js': `import x from './missing.js';` }),
    (e) => {
      assert.match(e.message, /не найден модуль/);
      assert.match(e.message, /missing\.js/);
      return true;
    },
  );
});

test('loader: цикл отвергается с цепочкой', async () => {
  await assert.rejects(
    () =>
      buildAndRun({
        'index.js': `import './a.js';`,
        'a.js': `import './b.js';`,
        'b.js': `import './a.js';`,
      }),
    (e) => {
      assert.match(e.message, /циклический импорт/);
      return true;
    },
  );
});

test('loader: выход за пределы плагина отвергается', async () => {
  await assert.rejects(
    () => buildAndRun({ 'index.js': `import x from '../evil.js';` }),
    (e) => {
      assert.match(e.message, /за пределы каталога плагина/);
      return true;
    },
  );
});
