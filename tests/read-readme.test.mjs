/**
 * Тесты превью Markdown (`read_readme`).
 *
 * Плагин состоит из двух частей, и у каждой свой риск:
 *
 * - **рендерер** — внешние данные из чужого README. Ошибка здесь это не
 *   «некрасиво», а исполнение чужого кода в IDE;
 * - **пункт меню** — появляется через `explorer.api` и должен исчезать
 *   вместе с плагином, иначе остаётся «мёртвый» пункт.
 *
 * Запуск: `node --test tests/read-readme.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { bundledPluginsDir, loadPlugin } from './harness.mjs';
import { inline, outline, renderMarkdown, slug } from '../src-tauri/resources/plugins/read_readme/lib/markdown.js';

const plugins = bundledPluginsDir();

// ---------------------------------------------------------------------------
// Рендерер: безопасность
// ---------------------------------------------------------------------------

test('md: HTML из файла не исполняется, а показывается текстом', () => {
  const html = renderMarkdown('<script>alert(1)</script>');
  assert.ok(!html.includes('<script'), `скрипт попал в разметку: ${html}`);
  assert.ok(html.includes('&lt;script&gt;'), 'тег показан как текст');
});

test('md: событие в атрибуте не проходит', () => {
  // `onerror` можно вписать в `<img>` — но разметка экранируется целиком.
  const html = renderMarkdown('<img src=x onerror="alert(1)">');
  assert.ok(!html.includes('onerror="alert'), 'атрибут остался исполняемым');
  assert.ok(html.includes('&lt;img'), 'тег показан текстом');
});

test('md: ссылка с javascript: не становится кликабельной', () => {
  const html = renderMarkdown('[тык](javascript:alert(1))');
  assert.ok(!html.includes('href="javascript'), `опасная ссылка прошла: ${html}`);
  // Ссылка не создана вовсе — текст остался текстом.
  assert.ok(!html.includes('<a '), 'ссылка не должна создаваться');
});

test('md: javascript: с переводом строки внутри тоже отвергается', () => {
  // Известный обход: `java\nscript:` — браузер такое исполняет.
  const html = renderMarkdown('[x](java\nscript:alert(1))');
  assert.ok(!html.includes('href="java'), `обход прошёл: ${html}`);
});

test('md: http-ссылки остаются рабочими и открываются отдельно', () => {
  const html = renderMarkdown('[сайт](https://example.com)');
  assert.ok(html.includes('href="https://example.com"'), 'ссылка создана');
  assert.ok(html.includes('rel="noreferrer"'), 'внешняя ссылка без opener');
  assert.ok(html.includes('target="_blank"'), 'открывается отдельно от IDE');
});

test('md: картинка data: разрешена, но только как картинка', () => {
  const img = renderMarkdown('![i](data:image/png;base64,AA)');
  assert.ok(img.includes('src="data:image/png'), 'иконка в data-URL работает');

  const link = renderMarkdown('[x](data:text/html,<script>)');
  assert.ok(!link.includes('href="data:'), 'data: в ссылке запрещён');
});

// ---------------------------------------------------------------------------
// Рендерер: разметка
// ---------------------------------------------------------------------------

test('md: заголовки получают якоря и уровень', () => {
  const html = renderMarkdown('# Раз\n\n## Два');
  assert.ok(html.includes('<h1 id="раз">'), html);
  assert.ok(html.includes('<h2 id="два">'), html);
});

test('md: жирный, курсив, код и зачёркнутый', () => {
  const html = renderMarkdown('**ж** *к* `code` ~~s~~');
  assert.ok(html.includes('<strong>ж</strong>'), html);
  assert.ok(html.includes('<em>к</em>'), html);
  assert.ok(html.includes('<code>code</code>'), html);
  assert.ok(html.includes('<del>s</del>'), html);
});

test('md: код внутри `…` не разбирается как разметка', () => {
  const html = renderMarkdown('`**не жирный**`');
  assert.ok(html.includes('<code>**не жирный**</code>'), html);
  assert.ok(!html.includes('<strong>'), 'разметка внутри кода не применилась');
});

test('md: блок кода сохраняет содержимое и язык', () => {
  const html = renderMarkdown('```js\nconst a = 1 < 2;\n```');
  assert.ok(html.includes('language-js'), html);
  assert.ok(html.includes('const a = 1 &lt; 2;'), 'содержимое экранировано');
});

test('md: таблица собирается с заголовком и телом', () => {
  const html = renderMarkdown('| a | b |\n|---|---|\n| 1 | 2 |');
  assert.ok(html.includes('<table>'), html);
  assert.ok(html.includes('<th>a</th>'), html);
  assert.ok(html.includes('<td>1</td>'), html);
});

test('md: выравнивание из разделителя попадает в стиль', () => {
  const html = renderMarkdown('| a | b |\n|:--|--:|\n| 1 | 2 |');
  assert.ok(html.includes('text-align:right'), html);
});

test('md: нумерованный список сохраняет начало', () => {
  const html = renderMarkdown('3. три\n4. четыре');
  assert.ok(html.includes('<ol start="3">'), html);
});

test('md: чек-лист даёт чекбоксы', () => {
  const html = renderMarkdown('- [x] да\n- [ ] нет');
  assert.ok(html.includes('checked'), 'отмеченный пункт отмечен');
  assert.ok(html.includes('md-task'), 'пункт помечен как задача');
});

test('md: вложенный список не схлопывается в плоский', () => {
  const html = renderMarkdown('- a\n  - b\n  - c\n- d');
  // Два списка: внешний и вложенный внутри первого пункта.
  assert.equal((html.match(/<ul>/g) ?? []).length, 2, html);
});

test('md: цитата разбирает внутреннюю разметку', () => {
  const html = renderMarkdown('> **важно**');
  assert.ok(html.includes('<blockquote>'), html);
  assert.ok(html.includes('<strong>важно</strong>'), 'разметка внутри цитаты работает');
});

test('md: горизонтальная линия', () => {
  assert.ok(renderMarkdown('---').includes('<hr />'));
  assert.ok(renderMarkdown('***').includes('<hr />'));
});

test('md: экранирование звёздочки не делает курсив', () => {
  const html = renderMarkdown('\\*не курсив\\*');
  assert.ok(!html.includes('<em>'), html);
  assert.ok(html.includes('*не курсив*'), 'звёздочки остались текстом');
});

test('md: CRLF и BOM из Windows-файла не ломают разбор', () => {
  const html = renderMarkdown('\uFEFF# Заголовок\r\n\r\nТекст\r\n');
  assert.ok(html.includes('<h1 id="заголовок">'), html);
  assert.ok(html.includes('Текст'), html);
});

test('md: пустой документ даёт пустую строку, а не мусор', () => {
  assert.equal(renderMarkdown(''), '');
  assert.equal(renderMarkdown(null), '');
});

// ---------------------------------------------------------------------------
// Оглавление
// ---------------------------------------------------------------------------

test('md: оглавление собирает заголовки и пропускает код', () => {
  const src = '# Один\n\n```\n# не заголовок\n```\n\n## Два';
  const toc = outline(src);
  assert.deepEqual(
    toc.map((h) => h.text),
    ['Один', 'Два'],
    'заголовок из блока кода не попал в оглавление',
  );
  assert.equal(toc[0].level, 1);
  assert.equal(toc[1].level, 2);
});

test('md: slug убирает разметку и приводит к нижнему регистру', () => {
  assert.equal(slug('## **Раздел** 1. Тест'), 'раздел-1-тест');
});

test('md: inline без ссылок не создаёт ссылки', () => {
  // Так подписи в таблицах не превращаются в ссылки, если это не нужно.
  const html = inline('[x](https://e.com)', { links: false });
  assert.ok(!html.includes('<a '), html);
});

// ---------------------------------------------------------------------------
// Пункт меню в проводнике
// ---------------------------------------------------------------------------

/**
 * Заглушка проводника: запоминает пункты и умеет их снимать.
 *
 * Контракт повторяет `explorer.api`: `addMenuItem` возвращает `Disposable`.
 */
function fakeExplorer() {
  const items = [];
  return {
    items,
    api: {
      addMenuItem(spec) {
        const entry = { ...spec, alive: true };
        items.push(entry);
        return {
          dispose() {
            entry.alive = false;
            const i = items.indexOf(entry);
            if (i >= 0) items.splice(i, 1);
          },
        };
      },
      rootPath: () => 'C:\\proj',
    },
  };
}

/** Минимальный `core.fs`: только чтение текста. */
function fakeFs(files) {
  return {
    async stat(path) {
      if (!(path in files)) return null;
      return { isFile: true, isDir: false, size: files[path].length };
    },
    async readFile(path) {
      if (!(path in files)) throw new Error(`NOT_FOUND: ${path}`);
      return files[path];
    },
  };
}

test('read_readme: пункт меню показывается только для .md', async () => {
  const explorer = fakeExplorer();
  const plugin = await loadPlugin(join(plugins, 'read_readme'), {
    services: { 'core.fs': fakeFs({}) },
  });

  // Проводник публикуется «на ходу»: плагин ждёт capability.
  await plugin.capabilities.provide('explorer', 'explorer.api', explorer.api);
  await plugin.activate();

  assert.equal(explorer.items.length, 1, 'пункт добавлен');

  const item = explorer.items[0];
  assert.equal(item.label, 'Открыть превью');
  assert.equal(item.when({ path: 'C:\\p\\README.md', isDir: false, name: 'README.md' }), true);
  assert.equal(item.when({ path: 'C:\\p\\a.markdown', isDir: false, name: 'a.markdown' }), true);
  assert.equal(item.when({ path: 'C:\\p\\main.rs', isDir: false, name: 'main.rs' }), false);
  assert.equal(item.when({ path: 'C:\\p\\docs', isDir: true, name: 'docs' }), false);

  await plugin.deactivate();
  assert.equal(explorer.items.length, 0, 'при выгрузке пункт снят');
});

test('read_readme: без проводника плагин активируется и не падает', async () => {
  // `explorer.api` объявлен необязательным: плагин должен жить и без него.
  const plugin = await loadPlugin(join(plugins, 'read_readme'), {
    services: { 'core.fs': fakeFs({}) },
  });
  await plugin.activate();

  const warnings = plugin.log.entries.filter((e) => e.level === 'warn');
  assert.ok(
    warnings.some((w) => w.message.includes('проводник')),
    'причина видна в логе',
  );

  await plugin.deactivate();
});

test('read_readme: команда рендеринга доступна другим плагинам', async () => {
  const plugin = await loadPlugin(join(plugins, 'read_readme'), {
    services: { 'core.fs': fakeFs({}) },
  });
  await plugin.activate();

  const html = await plugin.ctx.commands.execute('markdown.render', '# Привет');
  assert.ok(html.includes('<h1'), html);

  await plugin.deactivate();
});

test('read_readme: превью не открывается для не-Markdown файла', async () => {
  const plugin = await loadPlugin(join(plugins, 'read_readme'), {
    services: { 'core.fs': fakeFs({ 'C:\\p\\a.rs': 'fn main() {}' }) },
  });
  await plugin.activate();

  const ok = await plugin.ctx.commands.execute('markdown.preview', { path: 'C:\\p\\a.rs' });
  assert.equal(ok, false, 'посторонний файл отвергнут');
  assert.equal(plugin.ctx.ui.slots.length, 0, 'окно не создавалось');

  await plugin.deactivate();
});

test('read_readme: превью читает файл и показывает его в overlay', async () => {
  const plugin = await loadPlugin(join(plugins, 'read_readme'), {
    services: {
      'core.fs': fakeFs({ 'C:\\p\\README.md': '# Проект\n\nОписание.' }),
    },
  });
  await plugin.activate();

  const ok = await plugin.ctx.commands.execute('markdown.preview', { path: 'C:\\p\\README.md' });
  assert.equal(ok, true, 'превью открылось');

  const slot = plugin.ctx.ui.slots.at(-1);
  assert.equal(slot.region, 'overlay', 'превью в overlay');

  await plugin.deactivate();
});

test('read_readme: ошибка чтения показывается, а не глотается', async () => {
  const plugin = await loadPlugin(join(plugins, 'read_readme'), {
    services: {
      'core.fs': {
        async stat() {
          return { isFile: true, isDir: false, size: 10 };
        },
        async readFile() {
          throw new Error('ACCESS_DENIED');
        },
      },
    },
  });
  await plugin.activate();

  // Не должно бросить: причина показывается в окне превью.
  const ok = await plugin.ctx.commands.execute('markdown.preview', { path: 'C:\\p\\a.md' });
  assert.equal(ok, false);

  await plugin.deactivate();
});
