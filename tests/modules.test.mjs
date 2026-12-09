/**
 * Тесты графа модулей плагина: разбор импортов, разрешение путей, порядок.
 *
 * Это самый рискованный код в загрузчике: ошибка здесь означает «плагин не
 * загрузился» или, хуже, «загрузился наполовину». Поэтому проверяется не
 * только счастливый путь, но и то, что должно **отвергаться**.
 *
 * Запуск: `node --test tests/modules.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildModuleGraph,
  classifySpecifier,
  dirnameOf,
  jsonModule,
  ModuleGraphError,
  normalizePluginPath,
  rawModule,
  resolveSpecifier,
  rewriteImports,
  scanImports,
  splitSpecifier,
} from '../src/core/plugin/module-graph.ts';

// ---------------------------------------------------------------------------
// Сканер импортов
// ---------------------------------------------------------------------------

/** Удобный вид: только спецификаторы. */
const specs = (code) => scanImports(code).map((r) => r.specifier);

test('scan: все формы статического импорта', () => {
  assert.deepEqual(specs(`import './a.js';`), ['./a.js']);
  assert.deepEqual(specs(`import x from './a.js';`), ['./a.js']);
  assert.deepEqual(specs(`import { a, b } from "./b.js";`), ['./b.js']);
  assert.deepEqual(specs(`import * as ns from './c.js';`), ['./c.js']);
  assert.deepEqual(specs(`import def, { named } from './d.js';`), ['./d.js']);
  assert.deepEqual(specs(`import x, * as ns from './e.js';`), ['./e.js']);
});

test('scan: re-export', () => {
  assert.deepEqual(specs(`export { a } from './a.js';`), ['./a.js']);
  assert.deepEqual(specs(`export * from './all.js';`), ['./all.js']);
  assert.deepEqual(specs(`export * as ns from './ns.js';`), ['./ns.js']);
});

test('scan: динамический импорт', () => {
  const refs = scanImports(`const m = await import('./lazy.js');`);
  assert.deepEqual(refs.map((r) => r.specifier), ['./lazy.js']);
  assert.equal(refs[0].kind, 'dynamic');
});

test('scan: несколько импортов, порядок появления', () => {
  const code = `import a from './1.js';\nimport b from './2.js';\nexport * from './3.js';`;
  assert.deepEqual(specs(code), ['./1.js', './2.js', './3.js']);
});

test('scan: импорт в комментарии — не импорт', () => {
  assert.deepEqual(specs(`// import x from './no.js'\nconst a = 1;`), []);
  assert.deepEqual(specs(`/* import x from './no.js' */\nconst a = 1;`), []);
  assert.deepEqual(specs(`/**\n * import x from './no.js'\n */\nconst a = 1;`), []);
});

test('scan: импорт в строке — не импорт', () => {
  assert.deepEqual(specs(`const s = "import x from './no.js'";`), []);
  assert.deepEqual(specs(`const s = 'import("./no.js")';`), []);
  assert.deepEqual(specs('const t = `import x from "./no.js"`;'), []);
});

test('scan: `from` как имя переменной не ломает разбор', () => {
  // Ровно то, на чём падает регулярка «from '…'».
  assert.deepEqual(specs(`const from = './x';`), []);
  assert.deepEqual(specs(`function f(from) { return from; }`), []);
  assert.deepEqual(specs(`const o = { from: './x' };`), []);
  // Но настоящий импорт рядом — находится.
  assert.deepEqual(specs(`const from = './x';\nimport a from './y.js';`), ['./y.js']);
});

test('scan: позиции спецификатора точные', () => {
  const code = `import x from './a.js';`;
  const [ref] = scanImports(code);
  assert.equal(code.slice(ref.start, ref.end), './a.js');
  assert.equal(ref.start, code.indexOf("'./a.js'") + 1);
});

test('scan: `import.meta` не считается импортом', () => {
  assert.deepEqual(specs(`const u = import.meta.url;`), []);
});

test('scan: шаблонный спецификатор не разрешается (и не должен)', () => {
  // `import(\`./${x}.js\`)` невозможно разрешить статически.
  assert.deepEqual(specs('const m = import(`./${name}.js`);'), []);
});

// ---------------------------------------------------------------------------
// Пути
// ---------------------------------------------------------------------------

test('path: dirnameOf', () => {
  assert.equal(dirnameOf('index.js'), '');
  assert.equal(dirnameOf('a/b.js'), 'a');
  assert.equal(dirnameOf('a/b/c.js'), 'a/b');
});

test('path: splitSpecifier', () => {
  assert.deepEqual(splitSpecifier('./a.js'), { path: './a.js', query: '' });
  assert.deepEqual(splitSpecifier('./a.txt?raw'), { path: './a.txt', query: 'raw' });
});

test('path: classifySpecifier', () => {
  assert.equal(classifySpecifier('./a.js'), 'relative');
  assert.equal(classifySpecifier('../a.js'), 'relative');
  assert.equal(classifySpecifier('/a.js'), 'rooted');
  assert.equal(classifySpecifier('react'), 'bare');
  assert.equal(classifySpecifier('@scope/pkg'), 'bare');
});

test('path: normalizePluginPath сворачивает . и ..', () => {
  assert.equal(normalizePluginPath('a/b/c.js'), 'a/b/c.js');
  assert.equal(normalizePluginPath('a/./b.js'), 'a/b.js');
  assert.equal(normalizePluginPath('a/b/../c.js'), 'a/c.js');
  assert.equal(normalizePluginPath('./a.js'), 'a.js');
  assert.equal(normalizePluginPath('a\\b\\c.js'), 'a/b/c.js');
});

test('path: normalizePluginPath отвергает выход из плагина', () => {
  assert.equal(normalizePluginPath('../outside.js'), null);
  assert.equal(normalizePluginPath('a/../../outside.js'), null);
});

test('path: resolveSpecifier', () => {
  // От entry в корне.
  assert.equal(resolveSpecifier('index.js', './lib/util.js'), 'lib/util.js');
  // От вложенного файла.
  assert.equal(resolveSpecifier('src/main.js', './util.js'), 'src/util.js');
  assert.equal(resolveSpecifier('src/deep/main.js', '../util.js'), 'src/util.js');
  // От корня плагина.
  assert.equal(resolveSpecifier('src/deep/main.js', '/lib/util.js'), 'lib/util.js');
  // Голый импорт не разрешается.
  assert.equal(resolveSpecifier('index.js', 'react'), null);
  // Выход наружу.
  assert.equal(resolveSpecifier('index.js', '../evil.js'), null);
});

test('path: resolveSpecifier сохраняет ?raw', () => {
  assert.equal(resolveSpecifier('index.js', './tpl.html?raw'), 'tpl.html?raw');
});

// ---------------------------------------------------------------------------
// Граф
// ---------------------------------------------------------------------------

/**
 * Собрать граф из «папки в памяти».
 * @param {Record<string, string>} files
 * @param {string} [entry]
 */
async function graphOf(files, entry = 'index.js') {
  return buildModuleGraph({
    pluginId: 'test',
    entryPath: entry,
    entryCode: files[entry],
    files: Object.keys(files),
    readFile: async (path) => {
      if (!(path in files)) throw new Error(`нет файла ${path}`);
      return files[path];
    },
  });
}

test('graph: зависимости идут раньше зависимых', async () => {
  const graph = await graphOf({
    'index.js': `import { a } from './a.js';\nimport { b } from './b.js';`,
    'a.js': `import { c } from './c.js';\nexport const a = 1;`,
    'b.js': `export const b = 2;`,
    'c.js': `export const c = 3;`,
  });

  const order = graph.order.map((n) => n.path);
  assert.equal(order[order.length - 1], 'index.js', 'entry должен быть последним');

  const at = (p) => order.indexOf(p);
  assert.ok(at('c.js') < at('a.js'), 'c.js должен быть раньше a.js');
  assert.ok(at('a.js') < at('index.js'));
  assert.ok(at('b.js') < at('index.js'));
});

test('graph: общий модуль попадает в порядок один раз', async () => {
  const graph = await graphOf({
    'index.js': `import './a.js';\nimport './b.js';`,
    'a.js': `import './shared.js';`,
    'b.js': `import './shared.js';`,
    'shared.js': `export const s = 1;`,
  });
  const order = graph.order.map((n) => n.path);
  assert.equal(order.filter((p) => p === 'shared.js').length, 1);
});

test('graph: разрешение расширений', async () => {
  const graph = await graphOf({
    'index.js': `import './no-ext';\nimport './data.json';\nimport './dir';`,
    'no-ext.js': `export const x = 1;`,
    'data.json': `{"a":1}`,
    'dir/index.js': `export const y = 2;`,
  });
  const resolved = graph.order.find((n) => n.path === 'index.js').resolved;
  assert.deepEqual(resolved, ['no-ext.js', 'data.json', 'dir/index.js']);
});

test('graph: вложенные каталоги и ../', async () => {
  const graph = await graphOf({
    'index.js': `import { u } from './src/main.js';`,
    'src/main.js': `import { h } from '../lib/helper.js';`,
    'lib/helper.js': `export const h = 1;`,
  });
  const order = graph.order.map((n) => n.path);
  assert.deepEqual(order, ['lib/helper.js', 'src/main.js', 'index.js']);
});

test('graph: ?raw отдаёт файл как данные', async () => {
  const graph = await graphOf({
    'index.js': `import tpl from './tpl.html?raw';`,
    'tpl.html': `<div>import x from './no.js'</div>`,
  });
  const tpl = graph.order.find((n) => n.path === 'tpl.html?raw');
  assert.ok(tpl, 'raw-модуль должен быть в графе');
  assert.deepEqual(tpl.specifiers, [], 'внутри raw не ищем импорты');
});

test('graph: голый импорт отвергается с объяснением', async () => {
  await assert.rejects(
    () => graphOf({ 'index.js': `import x from 'react';` }),
    (e) => {
      assert.ok(e instanceof ModuleGraphError);
      assert.match(e.message, /голый импорт/);
      assert.match(e.message, /node_modules/);
      return true;
    },
  );
});

test('graph: выход за пределы плагина отвергается', async () => {
  await assert.rejects(
    () => graphOf({ 'index.js': `import x from '../evil.js';` }),
    (e) => {
      assert.ok(e instanceof ModuleGraphError);
      assert.match(e.message, /за пределы каталога плагина/);
      return true;
    },
  );
});

test('graph: отсутствующий модуль отвергается со списком проверенных путей', async () => {
  await assert.rejects(
    () => graphOf({ 'index.js': `import x from './missing.js';` }),
    (e) => {
      assert.match(e.message, /не найден модуль/);
      assert.match(e.message, /missing\.js/);
      assert.match(e.message, /index\.js/, 'должен быть список кандидатов');
      return true;
    },
  );
});

test('graph: цикл отвергается с цепочкой', async () => {
  await assert.rejects(
    () =>
      graphOf({
        'index.js': `import './a.js';`,
        'a.js': `import './b.js';`,
        'b.js': `import './a.js';`,
      }),
    (e) => {
      assert.match(e.message, /циклический импорт/);
      assert.match(e.message, /a\.js/, 'в сообщении должна быть цепочка');
      return true;
    },
  );
});

test('graph: самоссылка — тоже цикл', async () => {
  await assert.rejects(
    () => graphOf({ 'index.js': `import './index.js';` }),
    (e) => {
      assert.match(e.message, /циклический импорт/);
      return true;
    },
  );
});

test('graph: неизвестный суффикс отвергается', async () => {
  await assert.rejects(
    () => graphOf({ 'index.js': `import x from './a.js?worker';`, 'a.js': `` }),
    (e) => {
      assert.match(e.message, /\?worker/);
      return true;
    },
  );
});

test('graph: файл без импортов — один узел', async () => {
  const graph = await graphOf({ 'index.js': `export function activate() {}` });
  assert.equal(graph.order.length, 1);
  assert.equal(graph.order[0].path, 'index.js');
});

// ---------------------------------------------------------------------------
// Подстановка URL
// ---------------------------------------------------------------------------

test('rewrite: подставляет URL вместо спецификаторов', () => {
  const code = `import a from './a.js';\nimport b from './b.js';`;
  const refs = scanImports(code);
  const out = rewriteImports(code, [
    { ref: refs[0], url: 'blob:AAA' },
    { ref: refs[1], url: 'blob:BBB' },
  ]);
  assert.equal(out, `import a from 'blob:AAA';\nimport b from 'blob:BBB';`);
});

test('rewrite: кавычки сохраняются', () => {
  const code = `import a from "./a.js";`;
  const refs = scanImports(code);
  const out = rewriteImports(code, [{ ref: refs[0], url: 'blob:X' }]);
  assert.equal(out, `import a from "blob:X";`);
});

test('rewrite: более длинный URL не сдвигает следующие правки', () => {
  // Правки идут с конца: иначе вторая замена попала бы не туда.
  const code = `import './a.js';import './b.js';`;
  const refs = scanImports(code);
  const out = rewriteImports(code, [
    { ref: refs[0], url: 'blob:AAAAAAAAAAAAAAAA' },
    { ref: refs[1], url: 'blob:B' },
  ]);
  assert.equal(out, `import 'blob:AAAAAAAAAAAAAAAA';import 'blob:B';`);
  // Спецификаторы теперь URL — это ожидаемо: импорт остался, но разрешается
  // уже браузером, а не нашим графом.
  assert.deepEqual(specs(out), ['blob:AAAAAAAAAAAAAAAA', 'blob:B']);
});

test('rewrite: код вокруг правки не меняется', () => {
  const code = `// комментарий\nimport a from './a.js';\nconst x = 1; // хвост`;
  const refs = scanImports(code);
  const out = rewriteImports(code, [{ ref: refs[0], url: 'blob:Z' }]);
  assert.match(out, /^\/\/ комментарий/);
  assert.match(out, /const x = 1; \/\/ хвост$/);
});

// ---------------------------------------------------------------------------
// Обёртки модулей
// ---------------------------------------------------------------------------

test('rawModule: текст становится строкой', () => {
  const code = rawModule('a "quoted" <b> & \\ backslash');
  // Проверяем через настоящий eval: важно, что строка не ломает JS.
  const fn = new Function(`${code.replace('export default', 'return')}`);
  assert.equal(fn(), 'a "quoted" <b> & \\ backslash');
});

test('jsonModule: данные разбираются', () => {
  const code = jsonModule('{"a":1,"b":[2,3]}');
  const fn = new Function(`${code.replace('export default', 'return')}`);
  assert.deepEqual(fn(), { a: 1, b: [2, 3] });
});

test('jsonModule: U+2028 не ломает модуль', () => {
  // Валидный JSON, но невалидный JS-литерал: вставка текстом сломала бы код.
  const code = jsonModule('{"a":"line\u2028sep"}');
  const fn = new Function(`${code.replace('export default', 'return')}`);
  assert.equal(fn().a, 'line\u2028sep');
});
