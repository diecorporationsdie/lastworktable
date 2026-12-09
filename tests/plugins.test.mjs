/**
 * Тесты встроенных плагинов: синтаксис, редактор, проводник, терминал, меню.
 *
 * Запуск: `node --test tests/plugins.test.mjs`
 *
 * Тесты проверяют контракт, а не реализацию: какие токены получает строка,
 * какие события уходят, что происходит при ошибках провайдера. Именно это
 * ломается при рефакторинге плагина.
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
const rustDir = join(plugins, 'syntax-rust');
const jsDir = join(plugins, 'syntax-js');

/** Загрузить syntax core вместе с одним или несколькими языковыми плагинами. */
async function withLanguages(dirs, fn) {
  const bundle = await loadPlugins([syntaxDir, ...dirs]);
  const { api } = await bundle.capabilities.find('syntax.api');
  try {
    await fn({ api, bundle });
  } finally {
    await bundle.deactivate();
  }
}

// ---------------------------------------------------------------------------
// syntax core
// ---------------------------------------------------------------------------

test('syntax: публикует syntax.api и пустой реестр', async () => {
  const bundle = await loadPlugins([syntaxDir]);
  try {
    const handle = await bundle.capabilities.find('syntax.api');
    assert.ok(handle, 'syntax.api должен быть опубликован');
    assert.equal(handle.alive, true);

    const api = handle.api;
    assert.equal(api.detect('main.rs'), null, 'без провайдеров язык не определяется');
    assert.deepEqual(api.list(), []);
    assert.ok(api.tokenTypes.includes('keyword'));
    assert.ok(api.tokenTypes.includes('lifetime'));
  } finally {
    await bundle.deactivate();
  }
});

test('syntax: регистрация, определение по расширению и по имени файла', async () => {
  const bundle = await loadPlugins([syntaxDir]);
  try {
    const { api } = await bundle.capabilities.find('syntax.api');

    const result = api.register({
      id: 'demo',
      name: 'Demo',
      extensions: ['demo', 'dm'],
      filenames: ['DEMOFILE'],
      startState: () => ({ open: false }),
      tokenizeLine: () => ({ tokens: [], state: { open: false } }),
    });
    assert.deepEqual(result, { ok: true });

    assert.equal(api.detect('a/b/c.demo')?.id, 'demo');
    assert.equal(api.detect('C:\\project\\x.DM')?.id, 'demo', 'расширение не зависит от регистра');
    assert.equal(api.detect('DEMOFILE')?.id, 'demo', 'точное имя файла важнее расширения');
    assert.equal(api.detect('readme.md'), null);
  } finally {
    await bundle.deactivate();
  }
});

test('syntax: отклоняет провайдера без tokenizeLine', async () => {
  const bundle = await loadPlugins([syntaxDir]);
  try {
    const { api } = await bundle.capabilities.find('syntax.api');

    const bad = api.register({ id: 'bad', extensions: ['bad'] });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /tokenizeLine/);

    const noId = api.register({ tokenizeLine: () => ({ tokens: [], state: null }) });
    assert.equal(noId.ok, false);

    assert.equal(api.size, 0, 'отклонённые провайдеры не должны попадать в реестр');
  } finally {
    await bundle.deactivate();
  }
});

test('syntax: состояние переносится между строками', async () => {
  const bundle = await loadPlugins([syntaxDir]);
  try {
    const { api } = await bundle.capabilities.find('syntax.api');

    // Провайдер «открывает» блочный комментарий на одной строке и закрывает на
    // другой — ровно так работает многострочный комментарий.
    api.register({
      id: 'blocks',
      extensions: ['blk'],
      startState: () => ({ inBlock: false }),
      tokenizeLine: (line, state) => {
        const tokens = [];
        if (state.inBlock) {
          const close = line.indexOf('*/');
          if (close < 0) {
            tokens.push({ start: 0, end: line.length, type: 'comment' });
            return { tokens, state: { inBlock: true } };
          }
          tokens.push({ start: 0, end: close + 2, type: 'comment' });
          return { tokens, state: { inBlock: false } };
        }
        const open = line.indexOf('/*');
        if (open >= 0) {
          const close = line.indexOf('*/', open + 2);
          if (close < 0) {
            tokens.push({ start: open, end: line.length, type: 'comment' });
            return { tokens, state: { inBlock: true } };
          }
          tokens.push({ start: open, end: close + 2, type: 'comment' });
        }
        return { tokens, state: { inBlock: false } };
      },
    });

    const doc = api.open('x.blk', ['a /* start', 'middle', 'end */ b'].join('\n'));

    assert.deepEqual(tokenTexts(doc.tokensOf(0), 'a /* start'), [['comment', '/* start']]);
    assert.deepEqual(tokenTexts(doc.tokensOf(1), 'middle'), [['comment', 'middle']]);
    assert.deepEqual(tokenTexts(doc.tokensOf(2), 'end */ b'), [['comment', 'end */']]);
  } finally {
    await bundle.deactivate();
  }
});

test('syntax: инкрементальный пересчёт не теряет состояние', async () => {
  const bundle = await loadPlugins([syntaxDir]);
  try {
    const { api } = await bundle.capabilities.find('syntax.api');

    let calls = 0;
    api.register({
      id: 'count',
      extensions: ['cnt'],
      startState: () => ({ open: false }),
      tokenizeLine: (line, state) => {
        calls++;
        const nextOpen = line.endsWith('<<') ? true : line.endsWith('>>') ? false : state.open;
        return { tokens: [], state: { open: nextOpen } };
      },
    });

    const doc = api.open('a.cnt', ['x', 'y <<', 'z', 'w >>', 'v'].join('\n'));
    const before = calls;

    // Правка последней строки: пересчитываться должен только хвост.
    doc.setText(['x', 'y <<', 'z', 'w >>', 'v2'].join('\n'), 4);
    assert.ok(calls - before <= 3, `пересчитано строк: ${calls - before}, ожидалось не больше 3`);

    // Правка строки, закрывающей блок, обязана пересчитать последующие строки.
    const before2 = calls;
    doc.setText(['x', 'y <<', 'z', 'w', 'v2'].join('\n'), 3);
    assert.ok(calls - before2 >= 2, 'строки после изменённой должны быть пересчитаны');
  } finally {
    await bundle.deactivate();
  }
});

test('syntax: стили плагина попадают в документ', async () => {
  // Подсветка отдаёт классы `tok-*`, но цвет для них живёт в style.css
  // плагина `syntax`. Если стиль не подключён, разметка верная, а текст
  // остаётся одного цвета — именно так баг и выглядел для пользователя.
  const bundle = await loadPlugins([syntaxDir]);
  try {
    // Перебираем head.children, а не селектор: поддельный DOM в харнессе
    // не умеет [data-plugin-id].
    const styles = [...document.head.children].filter((c) => c.tagName === 'STYLE');
    const syntaxStyle = styles.find((s) => s.dataset.pluginId === 'syntax');
    assert.ok(syntaxStyle, 'style.css плагина syntax подключён');

    const css = syntaxStyle.textContent ?? '';
    assert.match(css, /\.tok-keyword\s*\{\s*color:/, 'правило для ключевых слов есть');
    assert.match(css, /--tok-keyword:/, 'переменная цвета объявлена');
  } finally {
    await bundle.deactivate();
  }
});

test('syntax: html экранирует разметку и оборачивает токены', async () => {
  const bundle = await loadPlugins([syntaxDir]);
  try {
    const { api } = await bundle.capabilities.find('syntax.api');

    api.register({
      id: 'html',
      extensions: ['h'],
      startState: () => null,
      tokenizeLine: (line) => {
        const idx = line.indexOf('<b>');
        if (idx < 0) return { tokens: [], state: null };
        return { tokens: [{ start: idx, end: idx + 3, type: 'keyword' }], state: null };
      },
    });

    const doc = api.open('a.h', '<b> & "x"');
    const html = doc.htmlOf(0);
    assert.match(html, /<span class="tok-keyword">&lt;b&gt;<\/span>/);
    assert.ok(html.includes('&amp;'), 'амперсанд должен быть экранирован');
    assert.ok(!html.includes('<b>'), 'сырой HTML из файла попадать в разметку не должен');
  } finally {
    await bundle.deactivate();
  }
});

test('syntax: битый провайдер не ломает документ', async () => {
  const bundle = await loadPlugins([syntaxDir]);
  try {
    const { api } = await bundle.capabilities.find('syntax.api');

    api.register({
      id: 'broken',
      extensions: ['br'],
      startState: () => null,
      tokenizeLine: (line) => {
        if (line === 'boom') throw new Error('provider exploded');
        // Мусорные токены: за границей строки, с неизвестным типом, пустые.
        return {
          tokens: [
            { start: 0, end: 999, type: 'nonsense' },
            { start: 5, end: 2, type: 'string' },
            { start: -4, end: 2, type: 'keyword' },
          ],
          state: null,
        };
      },
    });

    const doc = api.open('a.br', 'boom\nok');
    assert.deepEqual(doc.tokensOf(0), [], 'строка с исключением должна стать обычным текстом');

    const line = doc.textOf(1);
    const tokens = doc.tokensOf(1);
    assertTokenInvariants(tokens, line.length);
    assert.ok(tokens.every((t) => t.type === 'invalid' || t.type === 'keyword'));
  } finally {
    await bundle.deactivate();
  }
});

test('syntax: setLanguage и закрытие документа', async () => {
  const bundle = await loadPlugins([syntaxDir]);
  try {
    const { api } = await bundle.capabilities.find('syntax.api');

    for (const id of ['one', 'two']) {
      api.register({
        id,
        extensions: [id],
        startState: () => null,
        tokenizeLine: (line) => ({
          tokens: [
            { start: 0, end: Math.min(1, line.length), type: id === 'one' ? 'keyword' : 'string' },
          ],
          state: null,
        }),
      });
    }

    const doc = api.open('a.one', 'x');
    assert.equal(doc.provider.id, 'one');

    assert.equal(api.setLanguage('a.one', 'two'), true);
    assert.equal(doc.provider.id, 'two');
    assert.equal(doc.tokensOf(0)[0].type, 'string');

    api.close('a.one');
    assert.equal(api.document('a.one'), null);
  } finally {
    await bundle.deactivate();
  }
});

// ---------------------------------------------------------------------------
// Rust
// ---------------------------------------------------------------------------

test('rust: регистрируется в syntax.api', async () => {
  await withLanguages([rustDir], async ({ api }) => {
    const language = api.detect('src/main.rs');
    assert.equal(language?.id, 'rust');
    assert.equal(api.list().some((l) => l.id === 'rust'), true);
  });
});

test('rust: ключевые слова, функции, типы, макросы', async () => {
  await withLanguages([rustDir], async ({ api }) => {
    const doc = api.open('main.rs', '');
    const line = 'pub fn main() { println!("hi"); }';
    doc.setText(line);
    const pairs = tokenTexts(doc.tokensOf(0), line);

    assert.deepEqual(pairs[0], ['keyword', 'pub']);
    assert.deepEqual(pairs[1], ['keyword', 'fn']);
    assert.deepEqual(pairs[2], ['function', 'main']);
    assert.ok(
      pairs.some(([type, text]) => type === 'macro' && text === 'println!'),
      `макрос должен подсвечиваться: ${JSON.stringify(pairs)}`,
    );
    assert.ok(
      pairs.some(([type, text]) => type === 'string' && text === '"hi"'),
      'строка должна подсвечиваться',
    );
    assertTokenInvariants(doc.tokensOf(0), line.length);
  });
});

test('rust: вложенный блочный комментарий не закрывается первым */', async () => {
  await withLanguages([rustDir], async ({ api }) => {
    const doc = api.open('main.rs', '');
    const first = '/* outer /* inner */ still comment';
    const second = 'end */ code';
    doc.setText([first, second].join('\n'));

    assert.deepEqual(
      tokenTexts(doc.tokensOf(0), first),
      [['comment', first]],
      'первый закрывающий токен гасит только внутренний комментарий',
    );
    // На второй строке комментарий закрывается, и дальше снова идёт код.
    const pairs = tokenTexts(doc.tokensOf(1), second);
    assert.deepEqual(pairs[0], ['comment', 'end */']);
    assert.ok(
      pairs.some(([t, text]) => t === 'variable' && text === 'code'),
      `после закрытия внешнего комментария — код: ${JSON.stringify(pairs)}`,
    );
  });
});

test('rust: сырые строки с решётками и кавычками внутри', async () => {
  await withLanguages([rustDir], async ({ api }) => {
    const doc = api.open('main.rs', '');

    const one = 'let a = r#"contains " quote"#;';
    doc.setText(one);
    assert.deepEqual(
      tokenTexts(doc.tokensOf(0), one).find(([t]) => t === 'string'),
      ['string', 'r#"contains " quote"#'],
    );

    // Многострочная сырая строка: закрывающая последовательность — кавычка и
    // столько решёток, сколько было в открывающей.
    const first = 'let b = r##"line one';
    const second = 'line "two" "## + 1;';
    doc.setText([first, second].join('\n'));

    assert.deepEqual(
      tokenTexts(doc.tokensOf(0), first).find(([t]) => t === 'string'),
      ['string', 'r##"line one'],
    );

    const secondTokens = doc.tokensOf(1);
    assertTokenInvariants(secondTokens, second.length);
    assert.equal(secondTokens[0].type, 'string', 'продолжение сырой строки — строка');
    assert.ok(
      tokenTexts(secondTokens, second).some(([t, text]) => t === 'number' && text === '1'),
      `после закрытия сырой строки код снова токенизируется: ${JSON.stringify(
        tokenTexts(secondTokens, second),
      )}`,
    );
  });
});

test('rust: символ, лайфтайм и escape-символ различаются', async () => {
  await withLanguages([rustDir], async ({ api }) => {
    const doc = api.open('main.rs', '');
    const line = "fn f<'a>(x: &'a str) -> char { 'c' }";
    doc.setText(line);
    const pairs = tokenTexts(doc.tokensOf(0), line);

    assert.ok(
      pairs.some(([t, text]) => t === 'lifetime' && text === "'a"),
      `лайфтайм не распознан: ${JSON.stringify(pairs)}`,
    );
    assert.ok(
      pairs.some(([t, text]) => t === 'string' && text === "'c'"),
      `символ не распознан: ${JSON.stringify(pairs)}`,
    );

    const escaped = "let n = '\\n';";
    doc.setText(escaped);
    assert.ok(
      tokenTexts(doc.tokensOf(0), escaped).some(([t, text]) => t === 'string' && text === "'\\n'"),
      'escape-символ должен быть строкой',
    );
  });
});

test('rust: многострочная обычная строка продолжается', async () => {
  await withLanguages([rustDir], async ({ api }) => {
    const doc = api.open('main.rs', '');
    const first = 'let s = "first';
    const second = 'second";';
    doc.setText([first, second].join('\n'));

    assert.ok(
      tokenTexts(doc.tokensOf(0), first).some(([t, text]) => t === 'string' && text === '"first'),
      'незакрытая строка должна быть токеном строки',
    );

    const secondTokens = doc.tokensOf(1);
    assertTokenInvariants(secondTokens, second.length);
    assert.equal(secondTokens[0].type, 'string', 'продолжение строки — тоже строка');
    assert.ok(
      tokenTexts(secondTokens, second).some(([t, text]) => t === 'punctuation' && text === ';'),
      `после закрытия строки точка с запятой — пунктуация: ${JSON.stringify(
        tokenTexts(secondTokens, second),
      )}`,
    );
  });
});

test('rust: числа, атрибуты и типы', async () => {
  await withLanguages([rustDir], async ({ api }) => {
    const doc = api.open('main.rs', '');
    const line = '#[derive(Debug)] let x: u32 = 0xFF + 1_000;';
    doc.setText(line);
    const pairs = tokenTexts(doc.tokensOf(0), line);

    assert.ok(pairs.some(([t, text]) => t === 'attribute' && text === '#[derive(Debug)]'));
    assert.ok(pairs.some(([t, text]) => t === 'number' && text === '0xFF'));
    assert.ok(pairs.some(([t, text]) => t === 'number' && text === '1_000'));
    assert.ok(pairs.some(([t, text]) => t === 'type' && text === 'u32'));
    assertTokenInvariants(doc.tokensOf(0), line.length);
  });
});

test('rust: токенизация не зацикливается на мусоре', async () => {
  await withLanguages([rustDir], async ({ api }) => {
    const doc = api.open('main.rs', '');
    const lines = ['{{{{', '////', '""""', "'", '@@@@', '####', '0x', 'r#"', '*/ */', '`'];
    for (const line of lines) {
      doc.setText(line);
      assertTokenInvariants(doc.tokensOf(0), line.length);
    }
  });
});

// ---------------------------------------------------------------------------
// JavaScript / TypeScript
// ---------------------------------------------------------------------------

test('js: регистрирует JS, TS, JSX, TSX, JSON', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    assert.equal(api.detect('a.js')?.id, 'javascript');
    assert.equal(api.detect('a.mjs')?.id, 'javascript');
    assert.equal(api.detect('a.ts')?.id, 'typescript');
    assert.equal(api.detect('a.jsx')?.id, 'javascriptreact');
    assert.equal(api.detect('a.tsx')?.id, 'typescriptreact');
    assert.equal(api.detect('a.json')?.id, 'json');
  });
});

test('js: деление против регулярки', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.js', '');

    const division = 'const half = total / 2;';
    doc.setText(division);
    const divPairs = tokenTexts(doc.tokensOf(0), division);
    assert.ok(
      divPairs.some(([t, text]) => t === 'operator' && text === '/'),
      `после идентификатора / это деление: ${JSON.stringify(divPairs)}`,
    );

    const regex = 'const re = /ab+c/gi;';
    doc.setText(regex);
    const rePairs = tokenTexts(doc.tokensOf(0), regex);
    assert.ok(
      rePairs.some(([t, text]) => t === 'regexp' && text === '/ab+c/gi'),
      `после = / это регулярка: ${JSON.stringify(rePairs)}`,
    );

    const afterReturn = 'return /x/.test(s);';
    doc.setText(afterReturn);
    assert.ok(
      tokenTexts(doc.tokensOf(0), afterReturn).some(([t, text]) => t === 'regexp' && text === '/x/'),
      'после return / это регулярка',
    );
  });
});

test('js: шаблонная строка с вложенным выражением и переносом', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.js', '');
    const first = 'const s = `a ${x + `inner`} b';
    const second = 'tail`;';
    doc.setText([first, second].join('\n'));

    assertTokenInvariants(doc.tokensOf(0), first.length);
    assert.ok(
      tokenTexts(doc.tokensOf(0), first).some(
        ([t, text]) => t === 'template' && text === '`a ${x + `inner`} b',
      ),
      `вложенный шаблон не должен обрывать внешний: ${JSON.stringify(
        tokenTexts(doc.tokensOf(0), first),
      )}`,
    );

    assertTokenInvariants(doc.tokensOf(1), second.length);
    assert.equal(doc.tokensOf(1)[0].type, 'template', 'продолжение шаблона — template');
    assert.ok(
      tokenTexts(doc.tokensOf(1), second).some(([t, text]) => t === 'punctuation' && text === ';'),
      'после закрытия шаблона — пунктуация',
    );
  });
});

test('js: TS-типы, декораторы и литералы', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.ts', '');

    const line = 'interface User { readonly id: number }';
    doc.setText(line);
    const pairs = tokenTexts(doc.tokensOf(0), line);
    assert.ok(pairs.some(([t, text]) => t === 'keyword' && text === 'interface'));
    assert.ok(pairs.some(([t, text]) => t === 'type' && text === 'User'));
    assert.ok(pairs.some(([t, text]) => t === 'type' && text === 'number'));

    const decorated = '@Component({ selector: "x" })';
    doc.setText(decorated);
    assert.ok(
      tokenTexts(doc.tokensOf(0), decorated).some(
        ([t, text]) => t === 'decorator' && text === '@Component',
      ),
    );

    const literals = 'const flag = true;';
    doc.setText(literals);
    assert.ok(
      tokenTexts(doc.tokensOf(0), literals).some(([t, text]) => t === 'constant' && text === 'true'),
    );
  });
});

test('js: многострочный блочный комментарий', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.ts', '');
    doc.setText(['/* start', 'middle', 'end */ const x = 1;'].join('\n'));

    assert.equal(doc.tokensOf(0)[0].type, 'comment');
    assert.equal(doc.tokensOf(1)[0].type, 'comment');
    assert.ok(
      tokenTexts(doc.tokensOf(2), 'end */ const x = 1;').some(
        ([t, text]) => t === 'keyword' && text === 'const',
      ),
      'после закрытия комментария код снова токенизируется',
    );
  });
});

test('js: JSX-тег распознаётся только в tsx', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const line = 'const el = <div className="x">hi</div>;';

    const tsx = api.open('a.tsx', '');
    tsx.setText(line);
    assert.ok(
      tokenTexts(tsx.tokensOf(0), line).some(([t]) => t === 'tag'),
      'в .tsx тег должен распознаваться',
    );

    const ts = api.open('a.ts', '');
    ts.setText(line);
    assert.ok(
      !tokenTexts(ts.tokensOf(0), line).some(([t]) => t === 'tag'),
      'в .ts без JSX тега быть не должно',
    );
  });
});

test('jsx: тег размечается по частям, а не одним куском', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.tsx', '');
    const line = 'const el = <Button size="lg" disabled>text</Button>;';
    doc.setText(line);
    const pairs = tokenTexts(doc.tokensOf(0), line);

    const types = pairs.map(([t]) => t);
    assert.ok(types.includes('tag'), 'имя тега');
    assert.ok(types.includes('attribute'), 'имя атрибута');
    assert.ok(types.includes('string'), 'значение атрибута');

    // Конкретика: имя тега — tag, атрибут — attribute, значение — string.
    assert.ok(pairs.some(([t, text]) => t === 'tag' && text === 'Button'));
    assert.ok(pairs.some(([t, text]) => t === 'attribute' && text === 'size'));
    assert.ok(pairs.some(([t, text]) => t === 'string' && text === '"lg"'));
    assert.ok(pairs.some(([t, text]) => t === 'attribute' && text === 'disabled'));

    // Закрывающий тег тоже tag.
    assert.equal(
      pairs.filter(([t, text]) => t === 'tag' && text === 'Button').length,
      2,
      'открывающий и закрывающий теги — оба tag',
    );
  });
});

test('jsx: выражение в атрибуте размечается как JS', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.tsx', '');
    const line = '<Button onClick={() => go(1)} label={name} />';
    doc.setText(line);
    const pairs = tokenTexts(doc.tokensOf(0), line);

    assert.ok(pairs.some(([t, text]) => t === 'attribute' && text === 'onClick'));
    assert.ok(pairs.some(([t, text]) => t === 'operator' && text === '=>'), 'стрелка — JS');
    assert.ok(pairs.some(([t, text]) => t === 'function' && text === 'go'), 'вызов — JS');
    assert.ok(pairs.some(([t, text]) => t === 'number' && text === '1'), 'число — JS');
    assert.ok(pairs.some(([t, text]) => t === 'variable' && text === 'name'), 'переменная — JS');
    assertTokenInvariants(doc.tokensOf(0), line.length);
  });
});

test('jsx: выражение в детях и JSX-комментарий', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.tsx', '');

    const withExpr = '<div>{value + 1}</div>';
    doc.setText(withExpr);
    const pairs = tokenTexts(doc.tokensOf(0), withExpr);
    assert.ok(pairs.some(([t, text]) => t === 'variable' && text === 'value'));
    assert.ok(pairs.some(([t, text]) => t === 'operator' && text === '+'));
    assert.ok(pairs.some(([t, text]) => t === 'number' && text === '1'));

    const withComment = '<div>{/* заметка */}</div>';
    doc.setText(withComment);
    assert.ok(
      tokenTexts(doc.tokensOf(0), withComment).some(([t]) => t === 'comment'),
      'JSX-комментарий должен быть комментарием',
    );
  });
});

test('jsx: многострочный тег сохраняет состояние', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.tsx', '');
    const lines = [
      '<Button',
      '  size="lg"',
      '  onClick={handler}',
      '>',
      '  text',
      '</Button>',
    ];
    doc.setText(lines.join('\n'));

    // Строка 1: имя тега, тег не закрыт.
    assert.ok(tokenTexts(doc.tokensOf(0), lines[0]).some(([t, text]) => t === 'tag' && text === 'Button'));
    // Строка 2: атрибут и значение — состояние «внутри тега» пережило перенос.
    const line2 = tokenTexts(doc.tokensOf(1), lines[1]);
    assert.ok(line2.some(([t, text]) => t === 'attribute' && text === 'size'), JSON.stringify(line2));
    assert.ok(line2.some(([t, text]) => t === 'string' && text === '"lg"'));
    // Строка 4: конец тега, дальше текст.
    assert.ok(
      tokenTexts(doc.tokensOf(3), lines[3]).some(([t, text]) => t === 'punctuation' && text === '>'),
    );
    // Строка 6: закрывающий тег.
    assert.ok(
      tokenTexts(doc.tokensOf(5), lines[5]).some(([t, text]) => t === 'tag' && text === 'Button'),
      JSON.stringify(tokenTexts(doc.tokensOf(5), lines[5])),
    );

    for (const [i, line] of lines.entries()) {
      assertTokenInvariants(doc.tokensOf(i), line.length);
    }
  });
});

test('jsx: сравнение и дженерик не считаются тегом', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.tsx', '');

    const compare = 'if (a < b) { return 1; }';
    doc.setText(compare);
    assert.ok(
      !tokenTexts(doc.tokensOf(0), compare).some(([t]) => t === 'tag'),
      `a < b — сравнение, а не тег: ${JSON.stringify(tokenTexts(doc.tokensOf(0), compare))}`,
    );

    const generic = 'const x: Array<string> = [];';
    doc.setText(generic);
    assert.ok(
      !tokenTexts(doc.tokensOf(0), generic).some(([t]) => t === 'tag'),
      'Array<string> — дженерик, а не тег',
    );
  });
});

test('jsx: фрагмент и вложенные теги', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.tsx', '');
    const line = '<><span>a</span><b /></>';
    doc.setText(line);
    const pairs = tokenTexts(doc.tokensOf(0), line);

    assert.ok(pairs.some(([t, text]) => t === 'tag' && text === 'span'));
    assert.ok(pairs.some(([t, text]) => t === 'tag' && text === 'b'));
    assertTokenInvariants(doc.tokensOf(0), line.length);
  });
});

test('js: токенизация не зацикливается на мусоре', async () => {
  await withLanguages([jsDir], async ({ api }) => {
    const doc = api.open('a.ts', '');
    const lines = ['````', '////', '""""', "'", '${', '}}}', '/', '/[', '<', '#', '0x', '`${'];
    for (const line of lines) {
      doc.setText(line);
      assertTokenInvariants(doc.tokensOf(0), line.length);
    }
  });
});
