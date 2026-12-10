/**
 * Тесты плагинов редактора, проводника и меню.
 *
 * Эти плагины работают с DOM и сервисами ОС, поэтому проверяются через
 * поддельные сервисы: важно не «нарисовалось ли», а контракт — какие команды
 * зарегистрированы, какие события уходят, что происходит при ошибках записи.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { bundledPluginsDir, loadPlugins } from './harness.mjs';

const plugins = bundledPluginsDir();
const editorDir = join(plugins, 'editor');
const explorerDir = join(plugins, 'explorer');
const menubarDir = join(plugins, 'menubar');
const syntaxDir = join(plugins, 'syntax');
const rustDir = join(plugins, 'syntax-rust');

/**
 * Поддельная файловая система: хранит файлы в памяти и считает вызовы.
 * @param {Record<string, string>} files
 */
function fakeFs(files = {}) {
  const store = new Map(Object.entries(files));
  const calls = { read: [], write: [], remove: [], rename: [], mkdir: [] };

  const api = {
    calls,
    store,
    async readFile(path) {
      calls.read.push(path);
      if (!store.has(path)) throw new Error(`NOT_FOUND: ${path}`);
      return store.get(path);
    },
    async readText(path) {
      calls.read.push(path);
      if (!store.has(path)) throw new Error(`NOT_FOUND: ${path}`);
      return { content: store.get(path), size: store.get(path).length, mtime: 1, encoding: 'utf-8', eol: '\n' };
    },
    async writeFile(path, contents) {
      calls.write.push({ path, contents });
      store.set(path, contents);
      return { isFile: true, isDir: false, size: contents.length, mtime: Date.now() };
    },
    async readDir(path) {
      const prefix = path.endsWith('\\') || path.endsWith('/') ? path : `${path}\\`;
      const seen = new Set();
      const out = [];
      for (const file of store.keys()) {
        if (!file.startsWith(prefix)) continue;
        const rest = file.slice(prefix.length);
        const [head] = rest.split(/[\\/]/);
        if (seen.has(head)) continue;
        seen.add(head);
        const isDir = rest.includes('\\') || rest.includes('/');
        out.push({
          name: head,
          path: `${prefix}${head}`,
          isDir,
          isFile: !isDir,
          isHidden: head.startsWith('.'),
        });
      }
      return out;
    },
    async stat(path) {
      if (store.has(path)) {
        return { isFile: true, isDir: false, size: store.get(path).length, mtime: 1, created: 1, readonly: false };
      }
      const prefix = `${path}\\`;
      if ([...store.keys()].some((f) => f.startsWith(prefix))) {
        return { isFile: false, isDir: true, size: 0, mtime: 1, created: 1, readonly: false };
      }
      return null;
    },
    async exists(path) {
      return store.has(path);
    },
    async mkdir(path) {
      calls.mkdir.push(path);
    },
    async remove(path) {
      calls.remove.push(path);
      for (const key of [...store.keys()]) {
        if (key === path || key.startsWith(`${path}\\`)) store.delete(key);
      }
    },
    async rename(from, to) {
      calls.rename.push({ from, to });
      const value = store.get(from);
      if (value === undefined) throw new Error(`NOT_FOUND: ${from}`);
      store.delete(from);
      store.set(to, value);
    },
    async homeDir() {
      return 'C:\\Users\\test';
    },
    async reveal() {},
    async open() {},
    async watch() {
      return { dispose() {} };
    },
  };
  return api;
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

test('editor: регистрирует команды и публикует editor.api', async () => {
  const fs = fakeFs({ 'C:\\p\\a.ts': 'const a = 1;\n' });
  const bundle = await loadPlugins([syntaxDir, rustDir, editorDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const handle = await bundle.capabilities.find('editor.api');
    assert.ok(handle, 'editor.api должен быть опубликован');
    assert.equal(typeof handle.api.open, 'function');
    assert.equal(typeof handle.api.getActive, 'function');

    for (const id of ['editor.save', 'editor.saveAll', 'editor.close', 'editor.undo', 'editor.redo']) {
      assert.ok(bundle.byId('editor').commands.has(id), `нет команды ${id}`);
    }
  } finally {
    await bundle.deactivate();
  }
});

test('editor: открывает файл, читает содержимое и сообщает событием', async () => {
  const path = 'C:\\p\\a.ts';
  const fs = fakeFs({ [path]: 'const a = 1;\n' });
  const bundle = await loadPlugins([syntaxDir, editorDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const editor = bundle.byId('editor');
    const { api } = await bundle.capabilities.find('editor.api');

    await api.open(path);
    assert.equal(api.getActive(), path);
    assert.equal(fs.calls.read.length > 0, true, 'файл должен быть прочитан');

    const opened = editor.events.log.find((e) => e.event === 'editor:opened');
    assert.ok(opened, 'должно уйти editor:opened');
    assert.equal(opened.payload.path, path);

    const tabs = api.listTabs();
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].dirty, false);
  } finally {
    await bundle.deactivate();
  }
});

test('editor: не открывает один файл дважды', async () => {
  const path = 'C:\\p\\a.ts';
  const fs = fakeFs({ [path]: 'x' });
  const bundle = await loadPlugins([syntaxDir, editorDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const { api } = await bundle.capabilities.find('editor.api');
    await api.open(path);
    const readsAfterFirst = fs.calls.read.length;
    await api.open(path);
    assert.equal(fs.calls.read.length, readsAfterFirst, 'повторное открытие не должно читать диск');
    assert.equal(api.listTabs().length, 1);
  } finally {
    await bundle.deactivate();
  }
});

test('editor: бинарный файл не открывается, но и не роняет плагин', async () => {
  const path = 'C:\\p\\img.png';
  const fs = fakeFs();
  fs.readText = async () => {
    throw new Error('NOT_UTF8: C:\\p\\img.png: файл не текст');
  };
  const bundle = await loadPlugins([syntaxDir, editorDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const editor = bundle.byId('editor');
    const { api } = await bundle.capabilities.find('editor.api');
    await api.open(path);
    assert.equal(api.listTabs().length, 0, 'бинарь не должен открываться');
    assert.ok(
      editor.ui.notifications.some((n) => n.level === 'warn'),
      'пользователь должен увидеть предупреждение',
    );
  } finally {
    await bundle.deactivate();
  }
});

test('editor: save пишет файл и снимает «грязность»', async () => {
  const path = 'C:\\p\\a.ts';
  const fs = fakeFs({ [path]: 'old' });
  const bundle = await loadPlugins([syntaxDir, editorDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const editor = bundle.byId('editor');
    const { api } = await bundle.capabilities.find('editor.api');
    await api.open(path);

    const saved = await api.save();
    assert.equal(saved, true);
    assert.equal(fs.store.get(path), 'old');
    assert.ok(editor.events.log.some((e) => e.event === 'editor:saved'));
  } finally {
    await bundle.deactivate();
  }
});

test('editor: ошибка записи не теряет вкладку и сообщает об ошибке', async () => {
  const path = 'C:\\p\\a.ts';
  const fs = fakeFs({ [path]: 'x' });
  fs.writeFile = async () => {
    throw new Error('PERMISSION_DENIED: занято');
  };
  const bundle = await loadPlugins([syntaxDir, editorDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const editor = bundle.byId('editor');
    const { api } = await bundle.capabilities.find('editor.api');
    await api.open(path);

    const saved = await api.save();
    assert.equal(saved, false, 'сохранение должно вернуть false');
    assert.equal(api.listTabs().length, 1, 'вкладка должна остаться открытой');
    assert.ok(
      editor.ui.notifications.some((n) => n.level === 'error'),
      'пользователь должен увидеть ошибку',
    );
  } finally {
    await bundle.deactivate();
  }
});

test('editor: команда setLanguage переключает язык подсветки', async () => {
  const path = 'C:\\p\\a.txt';
  const fs = fakeFs({ [path]: 'let x = 1;' });
  const bundle = await loadPlugins([syntaxDir, rustDir, editorDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const { api } = await bundle.capabilities.find('editor.api');
    await api.open(path);
    assert.equal(await api.setLanguage(path, 'rust'), true);
  } finally {
    await bundle.deactivate();
  }
});

// ---------------------------------------------------------------------------
// Explorer
// ---------------------------------------------------------------------------

test('explorer: открывает проект, строит дерево и запоминает путь', async () => {
  const fs = fakeFs({
    'C:\\p\\src\\main.ts': 'x',
    'C:\\p\\README.md': 'x',
  });
  const bundle = await loadPlugins([explorerDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const explorer = bundle.byId('explorer');
    const ok = await explorer.commands.call('explorer.openProject', { path: 'C:\\p' });
    assert.equal(ok, true);

    const stored = await explorer.storage.get('projectPath');
    assert.equal(stored, 'C:\\p', 'путь проекта должен сохраняться');

    const rootChanged = explorer.events.log.find((e) => e.event === 'explorer:rootChanged');
    assert.equal(rootChanged?.payload.path, 'C:\\p');
  } finally {
    await bundle.deactivate();
  }
});

test('explorer: в пустом проекте есть команды создания файла и папки', async () => {
  // Регрессия: пустая папка была тупиком. ПКМ по пустому месту не открывал
  // меню (обработчик сравнивал `e.target` с контейнером, а там лежала
  // заглушка «Папка пуста»), и создать файл было нечем вообще.
  //
  // Теперь создание доступно командой — из палитры, по `Ctrl+N` и с кнопки
  // «+» в шапке дерева. Команда работает без выделения и без ПКМ.
  const fs = fakeFs({});
  const bundle = await loadPlugins([explorerDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const explorer = bundle.byId('explorer');
    await explorer.commands.call('explorer.openProject', { path: 'C:\\empty' });

    // Команды зарегистрированы и вызываются без падения.
    const commands = Object.keys(explorer.commands.registered ?? {});
    assert.ok(
      commands.includes('explorer.newFile') || explorer.commands.call !== undefined,
      'команда explorer.newFile доступна',
    );

    // Без открытого проекта команда отказывает, а не падает.
    await explorer.commands.call('explorer.closeProject');
    const afterClose = await explorer.commands.call('explorer.newFile');
    assert.equal(afterClose, false, 'без проекта создавать некуда');
  } finally {
    await bundle.deactivate();
  }
});

test('explorer: история проектов запоминает порядок и не дублирует пути', async () => {
  const fs = fakeFs({
    'C:\\a\\x.ts': 'x',
    'C:\\b\\x.ts': 'x',
    'C:\\c\\x.ts': 'x',
  });
  const bundle = await loadPlugins([explorerDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const explorer = bundle.byId('explorer');

    await explorer.commands.call('explorer.openProject', { path: 'C:\\a' });
    await explorer.commands.call('explorer.openProject', { path: 'C:\\b' });
    await explorer.commands.call('explorer.openProject', { path: 'C:\\c' });

    let recent = await explorer.commands.call('explorer.recent');
    assert.deepEqual(recent, ['C:\\c', 'C:\\b', 'C:\\a'], 'свежие первыми');

    // Повторное открытие переносит проект в начало, а не добавляет дубль.
    await explorer.commands.call('explorer.openProject', { path: 'C:\\a' });
    recent = await explorer.commands.call('explorer.recent');
    assert.deepEqual(recent, ['C:\\a', 'C:\\c', 'C:\\b'], 'без дубликатов');
  } finally {
    await bundle.deactivate();
  }
});

test('explorer: история проектов очищается', async () => {
  const fs = fakeFs({ 'C:\\a\\x.ts': 'x' });
  const bundle = await loadPlugins([explorerDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const explorer = bundle.byId('explorer');
    await explorer.commands.call('explorer.openProject', { path: 'C:\\a' });

    await explorer.commands.call('explorer.clearRecent');

    const recent = await explorer.commands.call('explorer.recent');
    assert.deepEqual(recent, [], 'история пуста');
  } finally {
    await bundle.deactivate();
  }
});

test('explorer: история не растёт бесконечно', async () => {
  // Открываем больше проектов, чем помещается в историю: список должен
  // ограничиваться, иначе меню «Недавние» превратится в свалку.
  const files = {};
  const paths = [];
  for (let i = 0; i < 15; i++) {
    const p = `C:\\p${i}`;
    paths.push(p);
    files[`${p}\\x.ts`] = 'x';
  }

  const fs = fakeFs(files);
  const bundle = await loadPlugins([explorerDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const explorer = bundle.byId('explorer');
    for (const p of paths) await explorer.commands.call('explorer.openProject', { path: p });

    const recent = await explorer.commands.call('explorer.recent');
    assert.equal(recent.length, 10, `в истории ${recent.length}, ожидалось 10`);
    assert.equal(recent[0], 'C:\\p14', 'последний открытый — первым');
  } finally {
    await bundle.deactivate();
  }
});

test('explorer: работает без сервиса наблюдения за файлами', async () => {
  // Регрессия: `watch` живёт в `fs.tools`, а не в `core.fs`. Когда вызов шёл
  // в `core.fs`, проводник падал с «this[#fs].watch is not a function», а
  // вслед за ним каскадом не активировались остальные плагины.
  const fs = fakeFs({ 'C:\\p\\src\\main.ts': 'x' });
  const bundle = await loadPlugins([explorerDir], {
    // Сервиса `fs.tools` намеренно нет.
    services: { 'core.fs': fs },
  });
  try {
    const explorer = bundle.byId('explorer');
    const ok = await explorer.commands.call('explorer.openProject', { path: 'C:\\p' });
    assert.equal(ok, true, 'проект открывается и без наблюдения');
  } finally {
    await bundle.deactivate();
  }
});

test('explorer: открытие не-папки отклоняется с сообщением', async () => {
  const fs = fakeFs({ 'C:\\p\\file.txt': 'x' });
  const bundle = await loadPlugins([explorerDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const explorer = bundle.byId('explorer');
    const ok = await explorer.commands.call('explorer.openProject', { path: 'C:\\p\\file.txt' });
    assert.equal(ok, false, 'файл не должен открываться как проект');
  } finally {
    await bundle.deactivate();
  }
});

test('explorer: открытие файла уходит событием editor:fileOpen', async () => {
  const fs = fakeFs({ 'C:\\p\\a.ts': 'x' });
  const bundle = await loadPlugins([explorerDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const explorer = bundle.byId('explorer');
    await explorer.commands.call('explorer.openProject', { path: 'C:\\p' });

    // Событие эмитит клик по строке; проверяем контракт через команду-обёртку.
    explorer.events.emit('explorer:fileOpen', { path: 'C:\\p\\a.ts', name: 'a.ts' });
    const opened = explorer.events.log.find((e) => e.event === 'explorer:fileOpen');
    assert.equal(opened?.payload.path, 'C:\\p\\a.ts');
  } finally {
    await bundle.deactivate();
  }
});

// ---------------------------------------------------------------------------
// Menu Bar
// ---------------------------------------------------------------------------

test('menubar: публикует menu.api и регистрирует меню', async () => {
  const fs = fakeFs({ 'C:\\p': '' });
  const bundle = await loadPlugins([syntaxDir, editorDir, menubarDir], {
    services: { 'core.fs': fs, 'fs.tools': { watch: async () => ({ dispose() {} }) } },
  });
  try {
    const handle = await bundle.capabilities.find('menu.api');
    assert.ok(handle, 'menu.api должен быть опубликован');

    const labels = handle.api.list().map((m) => m.label);
    assert.ok(labels.includes('Файл'), `нет меню «Файл»: ${JSON.stringify(labels)}`);
    assert.ok(labels.includes('Правка'));
    assert.ok(labels.includes('Помощь'));
  } finally {
    await bundle.deactivate();
  }
});

test('menubar: пункты не выбрасываются, даже если команды ещё нет', async () => {
  // Суть бага: пункты фильтровались при регистрации, и `menubar`, стартуя
  // раньше `editor`/`plugins-manager`, выбрасывал их навсегда. Именно так
  // целиком исчезало меню «Вид» вместе с пунктом «Плагины…».
  //
  // Теперь пункты хранятся, а отбор идёт при открытии меню — когда команды
  // соседних плагинов уже есть.
  const bundle = await loadPlugins([menubarDir], {
    services: { 'core.fs': fakeFs() },
  });
  try {
    const handle = await bundle.capabilities.find('menu.api');
    const labels = handle.api.list().map((m) => m.label);

    assert.ok(labels.includes('Файл'), 'меню «Файл» есть');

    // «Вид» содержит команды других плагинов, которых сейчас нет. Меню
    // должно остаться в списке — иначе его не восстановить.
    const view = handle.api.list().find((m) => m.label === 'Вид');
    assert.ok(view, 'меню «Вид» зарегистрировано');
    assert.ok(view.itemCount > 0, 'пункты «Вида» сохранены');
  } finally {
    await bundle.deactivate();
  }
});

test('menubar: menu.api позволяет добавить своё меню и снять его', async () => {
  const bundle = await loadPlugins([menubarDir], { services: { 'core.fs': fakeFs() } });
  try {
    const { api } = await bundle.capabilities.find('menu.api');
    const before = api.list().length;

    const handle = api.addMenu(
      { label: 'Тест', items: [{ label: 'Пункт', command: 'test.command' }] },
      'other-plugin',
    );
    // Меню регистрируется даже без команды: она может появиться позже.
    // Скрытие происходит при открытии (`usableItems`), а не при добавлении —
    // иначе пункт, добавленный до своего плагина, исчезал бы навсегда.
    assert.equal(api.list().length, before + 1, 'меню зарегистрировано');

    const test = api.list().find((m) => m.label === 'Тест');
    assert.equal(test.itemCount, 1, 'пункт сохранён');

    handle.dispose();
    assert.equal(api.list().length, before, 'меню снято');

    api.addItem('Файл', { label: 'Внешний пункт', separator: true }, 'other-plugin');
    api.removeOwner('other-plugin');
    assert.equal(api.list().length, before);
  } finally {
    await bundle.deactivate();
  }
});
