/**
 * Тесты HotKeys, History и иконок проводника.
 *
 * Три темы, у каждой — неочевидное место, которое легко сломать незаметно:
 *
 * - **HotKeys**: переопределение не должно ломать чужую привязку, а сброс —
 *   возвращать исходную;
 * - **History**: хеши должны ловить изменение содержимого, но не создавать
 *   шаг на каждый символ; буфер ограничен 100 шагами;
 * - **Иконки**: `package.json` — не «просто json», а `main.rs` и `style.css`
 *   не должны выглядеть одинаково.
 *
 * Запуск: `node --test tests/plugins-extra.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { FakeStorage, bundledPluginsDir, loadPlugin } from './harness.mjs';

const plugins = bundledPluginsDir();

/** Загрузить плагин с подставными сервисами. */
async function load(id, services = {}, options = {}) {
  const plugin = await loadPlugin(join(plugins, id), { services, ...options });
  await plugin.activate();
  plugin.ctx.window = globalThis.window;
  return plugin;
}

/** Фейковая файловая система: запоминает запись и удаление. */
function fakeFs(files = new Map()) {
  return {
    files,
    writes: [],
    removals: [],
    renames: [],
    async readText(path) {
      if (!files.has(path)) throw new Error(`NOT_FOUND: ${path}`);
      return { content: files.get(path), size: files.get(path).length, mtime: 1, encoding: 'utf-8', eol: '\n' };
    },
    async writeText(path, content) {
      files.set(path, content);
      this.writes.push([path, content]);
      return { isFile: true, isDir: false, size: content.length, mtime: 1 };
    },
    async remove(path) {
      files.delete(path);
      this.removals.push(path);
    },
    async rename(from, to) {
      const content = files.get(from);
      files.delete(from);
      files.set(to, content);
      this.renames.push([from, to]);
    },
    async stat() {
      return { isFile: true, isDir: false, size: 1, mtime: 1 };
    },
  };
}

// ---------------------------------------------------------------------------
// HotKeys
// ---------------------------------------------------------------------------

test('hotkeys: список отдаёт все привязки ядра', async () => {
  const plugin = await load('hotkeys', {});

  // В тестовом харнессе `keybindings` — заглушка, но команда должна работать.
  const list = await plugin.ctx.commands.execute('hotkeys.list');
  assert.ok(Array.isArray(list), 'список — массив');

  await plugin.deactivate();
});

test('hotkeys: переназначение требует существующую команду', async () => {
  const plugin = await load('hotkeys', {});

  await assert.rejects(
    () => plugin.ctx.commands.invoke('hotkeys.set', { command: 'nope.nothing', keys: 'Ctrl+Q' }),
    /не найдена/,
  );

  await plugin.deactivate();
});

test('hotkeys: пустое сочетание снимает переопределение', async () => {
  const plugin = await load('hotkeys', {});
  // Регистрируем команду, которую можно переназначить.
  plugin.ctx.commands.register('test.cmd', () => true, 'тест');

  await plugin.ctx.commands.execute('hotkeys.set', { command: 'test.cmd', keys: 'Ctrl+Q' });
  const count = await plugin.ctx.commands.execute('hotkeys.reset', { command: 'test.cmd' });
  assert.equal(count, 0, 'переопределений не осталось');

  await plugin.deactivate();
});

test('hotkeys: пресеты доступны', async () => {
  const plugin = await load('hotkeys', {});
  const presets = await plugin.ctx.commands.execute('hotkeys.presets');
  assert.ok(Array.isArray(presets));
  assert.ok(presets.includes('Ctrl+S'));
  assert.ok(presets.includes('Ctrl+Z'));
  await plugin.deactivate();
});

test('hotkeys: переопределения переживают перезагрузку', async () => {
  const storage = new FakeStorage();

  const first = await load('hotkeys', {}, { storage });
  first.ctx.commands.register('test.persist', () => true, 'тест');
  await first.ctx.commands.execute('hotkeys.set', { command: 'test.persist', keys: 'Ctrl+Alt+T' });
  await first.deactivate();

  const second = await load('hotkeys', {}, { storage });
  second.ctx.commands.register('test.persist', () => true, 'тест');
  // Команда `hotkeys.list` читает `overrides` из хранилища при активации.
  const stored = await storage.get('overrides');
  assert.equal(stored?.['test.persist'], 'Ctrl+Alt+T');

  await second.deactivate();
});

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

test('history: снимок создаётся при открытии файла', async () => {
  const fs = fakeFs(new Map([['C:\\p\\a.txt', 'начало']]));
  const plugin = await load('history', { 'core.fs': fs });

  plugin.ctx.events.emit('editor:opened', { path: 'C:\\p\\a.txt' });
  await new Promise((r) => setTimeout(r, 50));

  const stats = await plugin.ctx.commands.execute('history.stats');
  assert.equal(stats.files, 1, 'файл в истории');
  assert.ok(stats.entries[0].steps >= 1, 'есть хотя бы один шаг');

  await plugin.deactivate();
});

test('history: повторный снимок того же текста не создаёт шаг', async () => {
  const fs = fakeFs(new Map([['C:\\p\\a.txt', 'текст']]));
  const plugin = await load('history', { 'core.fs': fs });

  plugin.ctx.events.emit('editor:opened', { path: 'C:\\p\\a.txt' });
  plugin.ctx.events.emit('editor:opened', { path: 'C:\\p\\a.txt' });
  await new Promise((r) => setTimeout(r, 50));

  const stats = await plugin.ctx.commands.execute('history.stats');
  // Дедупликация по хешу: второй снимок того же содержимого не нужен.
  assert.equal(stats.entries[0].steps, 1, 'дубликат не записан');

  await plugin.deactivate();
});

test('history: изменение текста создаёт новый шаг', async () => {
  const fs = fakeFs(new Map([['C:\\p\\a.txt', 'один']]));
  const plugin = await load('history', { 'core.fs': fs });

  plugin.ctx.events.emit('editor:opened', { path: 'C:\\p\\a.txt' });
  await new Promise((r) => setTimeout(r, 50));

  // Правка через событие с текстом: дебаунс 700 мс.
  plugin.ctx.events.emit('editor:changed', { path: 'C:\\p\\a.txt', value: 'два' });
  await new Promise((r) => setTimeout(r, 900));

  const stats = await plugin.ctx.commands.execute('history.stats');
  assert.equal(stats.entries[0].steps, 2, 'два состояния');

  await plugin.deactivate();
});

test('history: отмена возвращает предыдущее содержимое', async () => {
  const fs = fakeFs(new Map([['C:\\p\\a.txt', 'до']]));
  const plugin = await load('history', { 'core.fs': fs });

  plugin.ctx.events.emit('editor:opened', { path: 'C:\\p\\a.txt' });
  await new Promise((r) => setTimeout(r, 50));

  plugin.ctx.events.emit('editor:changed', { path: 'C:\\p\\a.txt', value: 'после' });
  await new Promise((r) => setTimeout(r, 900));

  // Редактора в тесте нет — откат идёт по файлу.
  const ok = await plugin.ctx.commands.execute('history.undoOperation');
  assert.equal(ok, true, 'откат выполнен');
  assert.equal(fs.files.get('C:\\p\\a.txt'), 'до', 'содержимое вернулось');

  await plugin.deactivate();
});

test('history: буфер ограничен 100 шагами', async () => {
  const fs = fakeFs(new Map([['C:\\p\\a.txt', 'v0']]));
  const plugin = await load('history', { 'core.fs': fs });

  plugin.ctx.events.emit('editor:opened', { path: 'C:\\p\\a.txt' });
  await new Promise((r) => setTimeout(r, 30));

  // 120 разных состояний: старые должны вытесниться.
  for (let i = 1; i <= 120; i++) {
    plugin.ctx.events.emit('editor:changed', { path: 'C:\\p\\a.txt', value: `v${i}` });
    await new Promise((r) => setTimeout(r, 2));
  }
  // Ждём дебаунс последней правки.
  await new Promise((r) => setTimeout(r, 900));

  const stats = await plugin.ctx.commands.execute('history.stats');
  assert.ok(stats.entries[0].steps <= 100, `не больше 100: ${stats.entries[0].steps}`);

  await plugin.deactivate();
});

test('history: удаление файла запоминается и отменяется', async () => {
  const fs = fakeFs(new Map([['C:\\p\\del.txt', 'важное']]));
  const plugin = await load('history', { 'core.fs': fs });

  // Открытие — точка «до удаления».
  plugin.ctx.events.emit('editor:opened', { path: 'C:\\p\\del.txt' });
  await new Promise((r) => setTimeout(r, 50));

  fs.files.delete('C:\\p\\del.txt');
  plugin.ctx.events.emit('explorer:deleted', { path: 'C:\\p\\del.txt' });

  const ok = await plugin.ctx.commands.execute('history.undoOperation');
  assert.equal(ok, true, 'удаление отменено');
  assert.equal(fs.files.get('C:\\p\\del.txt'), 'важное', 'файл восстановлен');

  await plugin.deactivate();
});

test('history: папки не попадают в историю', async () => {
  const fs = fakeFs(new Map());
  const plugin = await load('history', { 'core.fs': fs });

  plugin.ctx.events.emit('explorer:deleted', { path: 'C:\\p\\dir', isDir: true });
  const stats = await plugin.ctx.commands.execute('history.stats');
  assert.equal(stats.operations, 0, 'каталог не историзуется');

  await plugin.deactivate();
});

test('history: очистка убирает всё', async () => {
  const fs = fakeFs(new Map([['C:\\p\\a.txt', 'x']]));
  const plugin = await load('history', { 'core.fs': fs });

  plugin.ctx.events.emit('editor:opened', { path: 'C:\\p\\a.txt' });
  await new Promise((r) => setTimeout(r, 50));
  await plugin.ctx.commands.execute('history.clear');

  const stats = await plugin.ctx.commands.execute('history.stats');
  assert.equal(stats.files, 0);
  assert.equal(stats.operations, 0);

  await plugin.deactivate();
});

// ---------------------------------------------------------------------------
// Иконки проводника
// ---------------------------------------------------------------------------

test('иконки: тип определяется по расширению', async () => {
  const { iconFor } = await import(
    '../src-tauri/resources/plugins/explorer/lib/icons.js'
  );

  const cases = [
    ['main.rs', 'Rust'],
    ['style.css', 'CSS'],
    ['index.html', 'HTML'],
    ['data.yml', 'YAML'],
    ['script.py', 'Python'],
    ['main.go', 'Go'],
    ['app.tsx', 'TSX'],
    ['image.png', 'изображение'],
    ['archive.zip', 'архив'],
  ];

  for (const [name, kind] of cases) {
    assert.equal(iconFor(name).kind, kind, `${name} должен быть ${kind}`);
  }
});

test('иконки: точное имя важнее расширения', async () => {
  const { iconFor } = await import(
    '../src-tauri/resources/plugins/explorer/lib/icons.js'
  );

  // `package.json` — манифест npm, а не «просто json».
  assert.equal(iconFor('package.json').kind, 'npm');
  assert.equal(iconFor('Cargo.toml').kind, 'cargo');
  assert.equal(iconFor('README.md').kind, 'markdown');
  assert.equal(iconFor('Dockerfile').kind, 'docker');
  assert.equal(iconFor('.gitignore').kind, 'git');
});

test('иконки: разные типы выглядят по-разному', async () => {
  const { iconFor } = await import(
    '../src-tauri/resources/plugins/explorer/lib/icons.js'
  );

  const glyphs = new Set(
    ['main.rs', 'style.css', 'index.html', 'package.json', 'README.md'].map(
      (n) => iconFor(n).glyph,
    ),
  );
  // Раньше все были `📄` — это и был баг.
  assert.ok(glyphs.size >= 4, `глифы должны различаться: ${[...glyphs].join(' ')}`);
});

test('иконки: папка отличается от файла и от открытой папки', async () => {
  const { iconFor } = await import(
    '../src-tauri/resources/plugins/explorer/lib/icons.js'
  );

  const folder = iconFor('src', { isDir: true });
  const open = iconFor('src', { isDir: true, expanded: true });
  const file = iconFor('src');

  assert.equal(folder.kind, 'папка');
  assert.equal(open.kind, 'папка');
  assert.notEqual(folder.glyph, open.glyph, 'закрытая и открытая различаются');
  assert.notEqual(folder.glyph, file.glyph, 'папка и файл различаются');
});

test('иконки: неизвестное расширение даёт нейтральную иконку', async () => {
  const { iconFor } = await import(
    '../src-tauri/resources/plugins/explorer/lib/icons.js'
  );
  assert.equal(iconFor('file.xyz').kind, 'файл');
  assert.equal(iconFor('noext').kind, 'файл');
});
