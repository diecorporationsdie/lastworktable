/**
 * Тесты плагина `syntax-extra`: подсветка остальных форматов.
 *
 * Этот плагин появился из-за реального бага: после переноса подсветки в
 * плагины редактор знал только Rust и JS/TS, а `.css`, `.html`, `.md`, `.py`
 * показывались как обычный текст. Пользователь видел «подсветка не работает».
 *
 * Тесты проверяют и то, что язык **находится**, и то, что он **размечается**:
 * найти язык и не разметить — та же поломка, только тише.
 *
 * Запуск: `node --test tests/syntax-extra.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import {
  assertTokenInvariants,
  bundledPluginsDir,
  loadPlugins,
  tokenTexts,
} from './harness.mjs';

const plugins = bundledPluginsDir();
const syntaxDir = join(plugins, 'syntax');
const extraDir = join(plugins, 'syntax-extra');

/** Загрузить syntax + syntax-extra. */
async function withExtra(fn) {
  const bundle = await loadPlugins([syntaxDir, extraDir]);
  const { api } = await bundle.capabilities.find('syntax.api');
  try {
    await fn({ api });
  } finally {
    await bundle.deactivate();
  }
}

/** Токены первой строки в виде `[тип, текст]`. */
function firstLine(api, path, text) {
  const doc = api.open(path, text);
  const line = text.split('\n')[0];
  return { pairs: tokenTexts(doc.tokensOf(0), line), length: line.length, doc };
}

// ---------------------------------------------------------------------------
// Регистрация и определение
// ---------------------------------------------------------------------------

test('extra: все распространённые расширения получают язык', async () => {
  await withExtra(async ({ api }) => {
    /** @type {Array<[string, string]>} */
    const expected = [
      ['a.css', 'css'],
      ['a.scss', 'css'],
      ['a.html', 'html'],
      ['a.htm', 'html'],
      ['a.xml', 'xml'],
      ['a.svg', 'xml'],
      ['a.md', 'markdown'],
      ['a.yaml', 'yaml'],
      ['a.yml', 'yaml'],
      ['a.toml', 'toml'],
      ['a.ini', 'ini'],
      ['a.env', 'ini'],
      ['a.diff', 'diff'],
      ['a.sh', 'shell'],
      ['a.bash', 'shell'],
      ['a.ps1', 'powershell'],
      ['a.py', 'python'],
      ['a.rb', 'ruby'],
      ['a.lua', 'lua'],
      ['a.go', 'go'],
      ['a.c', 'c'],
      ['a.h', 'c'],
      ['a.cpp', 'cpp'],
      ['a.hpp', 'cpp'],
      ['a.cs', 'csharp'],
      ['a.java', 'java'],
      ['a.kt', 'kotlin'],
      ['a.swift', 'swift'],
      ['a.php', 'php'],
      ['a.sql', 'sql'],
    ];

    for (const [file, language] of expected) {
      assert.equal(api.detect(file)?.id, language, `${file} должен быть ${language}`);
    }
  });
});

test('extra: точные имена файлов важнее расширения', async () => {
  await withExtra(async ({ api }) => {
    assert.equal(api.detect('Cargo.toml')?.id, 'toml');
    assert.equal(api.detect('docker-compose.yml')?.id, 'yaml');
    assert.equal(api.detect('.editorconfig')?.id, 'ini');
    assert.equal(api.detect('README')?.id, 'markdown');
  });
});

test('extra: не перекрывает языки из других плагинов', async () => {
  await withExtra(async ({ api }) => {
    // Rust и JS/TS регистрируются своими плагинами — здесь их нет,
    // значит и определяться они не должны.
    assert.equal(api.detect('a.rs'), null);
    assert.equal(api.detect('a.ts'), null);
    assert.equal(api.detect('a.tsx'), null);
  });
});

// ---------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------

test('extra/css: свойства, значения, цвета, единицы', async () => {
  await withExtra(async ({ api }) => {
    const text = '.btn { color: #fff; margin: 10px; }';
    const { pairs, length } = firstLine(api, 'a.css', text);

    assert.ok(pairs.some(([t, s]) => t === 'tag' && s === '.btn'), 'селектор');
    assert.ok(pairs.some(([t, s]) => t === 'property' && s === 'color'), 'свойство');
    assert.ok(pairs.some(([t, s]) => t === 'number' && s === '#fff'), 'цвет — не id');
    assert.ok(pairs.some(([t, s]) => t === 'number' && s === '10px'), 'единицы');
    assertTokenInvariants(firstLine(api, 'a.css', text).doc.tokensOf(0), length);
  });
});

test('extra/css: псевдокласс не путается с двоеточием свойства', async () => {
  await withExtra(async ({ api }) => {
    const hover = 'a:hover { color: red }';
    const hoverPairs = firstLine(api, 'a.css', hover).pairs;
    assert.ok(
      hoverPairs.some(([t, s]) => t === 'constant' && s === ':hover'),
      `псевдокласс: ${JSON.stringify(hoverPairs)}`,
    );

    const prop = 'a { color: red }';
    const propPairs = firstLine(api, 'a.css', prop).pairs;
    assert.ok(
      propPairs.some(([t, s]) => t === 'property' && s === 'color'),
      `свойство: ${JSON.stringify(propPairs)}`,
    );
    assert.ok(
      propPairs.some(([t, s]) => t === 'operator' && s === ':'),
      'двоеточие свойства — оператор',
    );
  });
});

test('extra/css: комментарии и @-правила', async () => {
  await withExtra(async ({ api }) => {
    const at = '@media (min-width: 600px) { }';
    assert.ok(
      firstLine(api, 'a.css', at).pairs.some(([t, s]) => t === 'keyword' && s === '@media'),
      '@media — ключевое слово',
    );

    const doc = api.open('a.css', '/* заметка */\n.x { }');
    assert.ok(
      tokenTexts(doc.tokensOf(0), '/* заметка */').some(([t]) => t === 'comment'),
    );
  });
});

// ---------------------------------------------------------------------------
// HTML / XML
// ---------------------------------------------------------------------------

test('extra/html: тег, атрибут, значение размечаются по отдельности', async () => {
  await withExtra(async ({ api }) => {
    const text = '<div class="x">text</div>';
    const { pairs } = firstLine(api, 'a.html', text);

    assert.ok(pairs.some(([t, s]) => t === 'tag' && s === 'div'), 'имя тега');
    assert.ok(pairs.some(([t, s]) => t === 'attribute' && s === 'class'), 'атрибут');
    assert.ok(pairs.some(([t, s]) => t === 'string' && s === '"x"'), 'значение');
    // Закрывающий тег тоже размечен.
    assert.equal(
      pairs.filter(([t, s]) => t === 'tag' && s === 'div').length,
      2,
      'открывающий и закрывающий теги',
    );
  });
});

test('extra/html: комментарий и DOCTYPE', async () => {
  await withExtra(async ({ api }) => {
    const doc = api.open('a.html', '<!-- комментарий -->\n<div></div>');
    assert.ok(
      tokenTexts(doc.tokensOf(0), '<!-- комментарий -->').some(([t]) => t === 'comment'),
    );

    const doctype = '<!DOCTYPE html>';
    assert.ok(
      firstLine(api, 'a.html', doctype).pairs.some(([t]) => t === 'comment'),
      'DOCTYPE — не тег',
    );
  });
});

test('extra/html: многострочный тег сохраняет состояние', async () => {
  await withExtra(async ({ api }) => {
    const lines = ['<div', '  class="x"', '>'];
    const doc = api.open('a.html', lines.join('\n'));

    assert.ok(
      tokenTexts(doc.tokensOf(1), lines[1]).some(([t, s]) => t === 'attribute' && s === 'class'),
      'атрибут на второй строке',
    );
    assert.ok(
      tokenTexts(doc.tokensOf(2), lines[2]).some(([t, s]) => t === 'punctuation' && s === '>'),
      'закрытие тега на третьей',
    );
  });
});

test('extra/xml: SVG и самозакрывающиеся теги', async () => {
  await withExtra(async ({ api }) => {
    const text = '<svg width="10"><path d="M0 0"/></svg>';
    const { pairs, length, doc } = firstLine(api, 'a.svg', text);
    assert.ok(pairs.some(([t, s]) => t === 'tag' && s === 'svg'));
    assert.ok(pairs.some(([t, s]) => t === 'punctuation' && s === '/>'));
    assertTokenInvariants(doc.tokensOf(0), length);
  });
});

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

test('extra/markdown: заголовки, выделение, код', async () => {
  await withExtra(async ({ api }) => {
    assert.ok(
      firstLine(api, 'a.md', '## Заголовок').pairs.some(([t]) => t === 'type'),
      'заголовок',
    );

    const inline = 'текст **жирный** и `код`';
    const pairs = firstLine(api, 'a.md', inline).pairs;
    assert.ok(pairs.some(([t, s]) => t === 'keyword' && s === '**жирный**'), 'выделение');
    assert.ok(pairs.some(([t, s]) => t === 'string' && s === '`код`'), 'код в строке');
  });
});

test('extra/markdown: блок кода многострочный', async () => {
  await withExtra(async ({ api }) => {
    const doc = api.open('a.md', ['```js', 'const x = 1;', '```'].join('\n'));
    assert.ok(tokenTexts(doc.tokensOf(0), '```js').some(([t]) => t === 'keyword'));
    assert.ok(
      tokenTexts(doc.tokensOf(1), 'const x = 1;').some(([t]) => t === 'string'),
      'внутри блока — строка',
    );
    assert.ok(tokenTexts(doc.tokensOf(2), '```').some(([t]) => t === 'keyword'));
  });
});

// ---------------------------------------------------------------------------
// Конфиги
// ---------------------------------------------------------------------------

test('extra/yaml: ключи, значения, комментарии', async () => {
  await withExtra(async ({ api }) => {
    const pairs = firstLine(api, 'a.yaml', 'name: test').pairs;
    assert.ok(pairs.some(([t, s]) => t === 'property' && s === 'name'), 'ключ');
    assert.ok(pairs.some(([t, s]) => t === 'variable' && s === 'test'), 'значение');

    const withComment = firstLine(api, 'a.yaml', 'name: test # заметка').pairs;
    assert.ok(
      withComment.some(([t]) => t === 'comment'),
      'комментарий после значения',
    );
  });
});

test('extra/yaml: блочный скаляр', async () => {
  await withExtra(async ({ api }) => {
    const doc = api.open('a.yaml', ['text: |', '  строка один', '  строка два', 'other: 1'].join('\n'));
    assert.ok(
      tokenTexts(doc.tokensOf(1), '  строка один').some(([t]) => t === 'string'),
      'содержимое блока — строка',
    );
    assert.ok(
      tokenTexts(doc.tokensOf(3), 'other: 1').some(([t, s]) => t === 'property' && s === 'other'),
      'после блока снова ключи',
    );
  });
});

test('extra/toml: секции и пары ключ-значение', async () => {
  await withExtra(async ({ api }) => {
    assert.ok(
      firstLine(api, 'a.toml', '[package]').pairs.some(([t, s]) => t === 'attribute' && s === '[package]'),
      'секция',
    );

    const pairs = firstLine(api, 'a.toml', 'name = "test"').pairs;
    assert.ok(pairs.some(([t, s]) => t === 'property' && s === 'name'), 'ключ');
    assert.ok(pairs.some(([t, s]) => t === 'string' && s === '"test"'), 'значение');
  });
});

test('extra/ini: секции и ключи', async () => {
  await withExtra(async ({ api }) => {
    assert.ok(
      firstLine(api, 'a.ini', '[section]').pairs.some(([t]) => t === 'attribute'),
    );
    const pairs = firstLine(api, 'a.ini', 'key=value').pairs;
    assert.ok(pairs.some(([t, s]) => t === 'property' && s === 'key'));
    assert.ok(pairs.some(([t, s]) => t === 'variable' && s === 'value'));
  });
});

test('extra/diff: добавленные и удалённые строки', async () => {
  await withExtra(async ({ api }) => {
    const doc = api.open('a.diff', ['--- a', '+++ b', '@@ -1 +1 @@', '-old', '+new'].join('\n'));
    assert.ok(tokenTexts(doc.tokensOf(0), '--- a').some(([t]) => t === 'keyword'));
    assert.ok(tokenTexts(doc.tokensOf(2), '@@ -1 +1 @@').some(([t]) => t === 'attribute'));
    assert.ok(tokenTexts(doc.tokensOf(3), '-old').some(([t]) => t === 'invalid'));
    assert.ok(tokenTexts(doc.tokensOf(4), '+new').some(([t]) => t === 'string'));
  });
});

// ---------------------------------------------------------------------------
// Языки программирования
// ---------------------------------------------------------------------------

test('extra/python: ключевые слова, функции, многострочные строки', async () => {
  await withExtra(async ({ api }) => {
    const pairs = firstLine(api, 'a.py', 'def f(x):').pairs;
    assert.ok(pairs.some(([t, s]) => t === 'keyword' && s === 'def'));
    assert.ok(pairs.some(([t, s]) => t === 'function' && s === 'f'));

    const doc = api.open('a.py', ['x = """', 'много строк', '"""'].join('\n'));
    assert.ok(
      tokenTexts(doc.tokensOf(1), 'много строк').some(([t]) => t === 'string'),
      'многострочная строка продолжается',
    );
  });
});

test('extra/go: типы и ключевые слова', async () => {
  await withExtra(async ({ api }) => {
    const pairs = firstLine(api, 'a.go', 'func main() { var x int = 1 }').pairs;
    assert.ok(pairs.some(([t, s]) => t === 'keyword' && s === 'func'));
    assert.ok(pairs.some(([t, s]) => t === 'function' && s === 'main'));
    assert.ok(pairs.some(([t, s]) => t === 'type' && s === 'int'));
    assert.ok(pairs.some(([t, s]) => t === 'number' && s === '1'));
  });
});

test('extra/shell: if/then/fi и переменные', async () => {
  await withExtra(async ({ api }) => {
    const pairs = firstLine(api, 'a.sh', 'if [ -f "$f" ]; then echo ok; fi').pairs;
    assert.ok(pairs.some(([t, s]) => t === 'keyword' && s === 'if'));
    assert.ok(pairs.some(([t, s]) => t === 'keyword' && s === 'then'));
    assert.ok(pairs.some(([t, s]) => t === 'keyword' && s === 'fi'));
    assert.ok(pairs.some(([t, s]) => t === 'string' && s === '"$f"'));
  });
});

test('extra/shell: комментарий и shebang', async () => {
  await withExtra(async ({ api }) => {
    const doc = api.open('a.sh', '#!/bin/bash\necho hi');
    assert.ok(
      tokenTexts(doc.tokensOf(0), '#!/bin/bash').some(([t]) => t === 'comment'),
      'shebang — комментарий',
    );
  });
});

test('extra/sql: регистр не важен', async () => {
  await withExtra(async ({ api }) => {
    const upper = firstLine(api, 'a.sql', 'SELECT id FROM users').pairs;
    const lower = firstLine(api, 'a.sql', 'select id from users').pairs;

    assert.ok(upper.some(([t, s]) => t === 'keyword' && s === 'SELECT'));
    assert.ok(lower.some(([t, s]) => t === 'keyword' && s === 'select'));
  });
});

test('extra/c: препроцессор и типы', async () => {
  await withExtra(async ({ api }) => {
    const pairs = firstLine(api, 'a.c', '#include <stdio.h>').pairs;
    assert.ok(
      pairs.some(([t]) => t === 'keyword'),
      `директива препроцессора: ${JSON.stringify(pairs)}`,
    );

    const typed = firstLine(api, 'a.c', 'static int x = 0;').pairs;
    assert.ok(typed.some(([t, s]) => t === 'keyword' && s === 'static'));
    assert.ok(typed.some(([t, s]) => t === 'type' && s === 'int'));
  });
});

// ---------------------------------------------------------------------------
// Устойчивость
// ---------------------------------------------------------------------------

test('extra: токенизация не зацикливается на мусоре', async () => {
  await withExtra(async ({ api }) => {
    const garbage = ['{{{{', '<<<<', '####', '""""', '```', '@@@', '\\\\', '--', ':::', '\u0000'];
    for (const file of ['a.css', 'a.html', 'a.md', 'a.yaml', 'a.toml', 'a.py', 'a.sql']) {
      const doc = api.open(file, '');
      for (const line of garbage) {
        doc.setText(line);
        assertTokenInvariants(doc.tokensOf(0), line.length);
      }
    }
  });
});
