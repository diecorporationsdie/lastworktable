/**
 * Тесты учебника (`LearnLWT`).
 *
 * Ключевые риски плагина:
 *
 * - вики живёт в папке проекта и создаётся при первом открытии — если это
 *   не работает, «Учебник» открывает пустоту;
 * - страницы читаются и пишутся через `core.fs`, ошибки должны быть видны;
 * - пункт меню «Помощь → Учебник» добавляется через `menu.api` и не должен
 *   ломать активацию, если меню ещё нет.
 *
 * Запуск: `node --test tests/learn-lwt.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { FakeStorage, bundledPluginsDir, loadPlugin } from './harness.mjs';

const plugins = bundledPluginsDir();

/**
 * Поддельная файловая система в памяти.
 *
 * Повторяет контракт `core.fs`, но без диска: тесты не должны ничего
 * создавать в реальном проекте.
 */
function fakeFs(initial = {}) {
  const files = new Map(Object.entries(initial));
  /** @type {string[]} */
  const created = [];

  return {
    files,
    created,
    async exists(path) {
      if (files.has(path)) return true;
      // Папка «существует», если в ней есть файлы.
      for (const key of files.keys()) {
        if (key.startsWith(`${path}\\`) || key.startsWith(`${path}/`)) return true;
      }
      return false;
    },
    async mkdir(path) {
      created.push(path);
    },
    async readFile(path) {
      if (!files.has(path)) throw new Error(`NOT_FOUND: ${path}`);
      return files.get(path);
    },
    async writeFile(path, contents) {
      files.set(path, contents);
      return { isFile: true, isDir: false, size: contents.length, mtime: 1 };
    },
    async readDir(path) {
      const prefix = `${path}\\`;
      const prefixAlt = `${path}/`;
      const names = new Set();
      for (const key of files.keys()) {
        if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split(/[\\/]/)[0]);
        else if (key.startsWith(prefixAlt)) names.add(key.slice(prefixAlt.length).split(/[\\/]/)[0]);
      }
      return [...names].map((name) => ({ name, isDir: false, isFile: true }));
    },
    async stat(path) {
      if (files.has(path)) return { isFile: true, isDir: false, size: 1 };
      return null;
    },
    async reveal() {},
  };
}

/** Заглушка меню: запоминает добавленные пункты. */
function fakeMenu() {
  const items = [];
  return {
    items,
    api: {
      addItem(menuLabel, item) {
        items.push({ menu: menuLabel, ...item });
        return true;
      },
    },
  };
}

/** Загрузить плагин с проектом в хранилище. */
async function loadWiki(options = {}) {
  const fs = options.fs ?? fakeFs();
  const storage = options.storage ?? new FakeStorage();
  await storage.set('workspaceRoot', options.root ?? 'C:\\proj');

  const plugin = await loadPlugin(join(plugins, 'LearnLWT'), {
    services: { 'core.fs': fs },
    storage,
  });

  return { plugin, fs, storage };
}

// ---------------------------------------------------------------------------
// Меню
// ---------------------------------------------------------------------------

test('учебник: пункт «Помощь → Учебник» добавляется через menu.api', async () => {
  const menu = fakeMenu();
  const { plugin } = await loadWiki();

  await plugin.capabilities.provide('menubar', 'menu.api', menu.api);
  await plugin.activate();

  assert.equal(menu.items.length, 1, 'пункт добавлен');
  assert.equal(menu.items[0].menu, 'Помощь', 'в правильное меню');
  assert.equal(menu.items[0].label, 'Учебник');
  assert.equal(menu.items[0].command, 'wiki.open');

  await plugin.deactivate();
});

test('учебник: без меню плагин активируется и не падает', async () => {
  // `menu.api` необязателен: учебник должен жить и без верхнего меню.
  //
  // Плагин больше НЕ ждёт меню блокирующе: ожидание внутри `activate()`
  // держало очередь запуска до истечения таймаута. Теперь пункт добавляется,
  // когда меню появится, — и предупреждения в логе нет, потому что это
  // нормальная ситуация, а не проблема.
  const { plugin } = await loadWiki();
  await plugin.activate();

  // Активация прошла — плагин работоспособен без меню.
  const handle = await plugin.capabilities.find('menu.api');
  assert.equal(handle, null, 'меню действительно нет');

  await plugin.deactivate();
});

test('учебник: пункт меню добавляется, когда меню появляется позже', async () => {
  const { plugin } = await loadWiki();
  await plugin.activate();

  // Меню публикуется ПОСЛЕ активации учебника — как в реальной IDE, где
  // `menubar` может стартовать позже.
  const items = [];
  await plugin.capabilities.provide('menu', 'menu.api', {
    addItem(/** @type {string} */ label, /** @type {any} */ item) {
      items.push({ label, item });
      return true;
    },
  });

  // Дать отработать подписке на появление capability.
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.equal(items.length, 1, 'пункт добавлен после появления меню');
  assert.equal(items[0].label, 'Помощь');
  assert.equal(items[0].item.command, 'wiki.open');

  await plugin.deactivate();
});

// ---------------------------------------------------------------------------
// Вики проекта
// ---------------------------------------------------------------------------

test('учебник: первый запуск создаёт папку и стартовую страницу', async () => {
  const { plugin, fs } = await loadWiki();
  await plugin.activate();

  await plugin.ctx.commands.execute('wiki.open');

  const dir = 'C:\\proj\\.lwt\\wiki';
  assert.ok(fs.created.includes(dir), `папка вики создана: ${fs.created.join(', ')}`);
  assert.ok(fs.files.has(`${dir}\\index.md`), 'стартовая страница создана');

  const home = fs.files.get(`${dir}\\index.md`);
  assert.ok(home.includes('# Учебник проекта'), 'страница не пустая');

  await plugin.deactivate();
});

test('учебник: существующая вики не перезаписывается', async () => {
  // Иначе правки пользователя исчезали бы при каждом открытии.
  const dir = 'C:\\proj\\.lwt\\wiki';
  const fs = fakeFs({ [`${dir}\\index.md`]: '# Моя вики\n\nВажный текст.' });
  const { plugin } = await loadWiki({ fs });
  await plugin.activate();

  await plugin.ctx.commands.execute('wiki.open');

  assert.equal(
    fs.files.get(`${dir}\\index.md`),
    '# Моя вики\n\nВажный текст.',
    'содержимое сохранено',
  );

  await plugin.deactivate();
});

test('учебник: список страниц отдаёт только .md и ставит index.md первым', async () => {
  const dir = 'C:\\proj\\.lwt\\wiki';
  const fs = fakeFs({
    [`${dir}\\index.md`]: '# Главная',
    [`${dir}\\setup.md`]: '# Установка',
    [`${dir}\\picture.png`]: 'binary',
    [`${dir}\\notes.txt`]: 'text',
  });

  const { plugin } = await loadWiki({ fs });
  await plugin.activate();

  const pages = await plugin.ctx.commands.execute('wiki.pages');
  const names = pages.map((p) => p.name);

  assert.deepEqual(names, ['index.md', 'setup.md'], `страницы: ${JSON.stringify(names)}`);
  assert.ok(pages[0].path.endsWith('index.md'), 'путь отдан');

  await plugin.deactivate();
});

test('учебник: без открытого проекта вики не создаётся', async () => {
  const fs = fakeFs();
  const storage = new FakeStorage();
  // Проект не открыт: `workspaceRoot` пуст.

  const plugin = await loadPlugin(join(plugins, 'LearnLWT'), {
    services: { 'core.fs': fs },
    storage,
  });
  await plugin.activate();

  const ok = await plugin.ctx.commands.execute('wiki.open');
  assert.equal(ok, true, 'команда не падает');
  assert.equal(fs.created.length, 0, 'папка не создавалась без проекта');
  assert.equal(plugin.ctx.ui.slots.length, 0, 'окно не открывалось');

  const notices = plugin.ctx.ui.notifications ?? [];
  assert.ok(
    notices.some((n) => String(n.message).includes('проект')),
    `причина объяснена: ${JSON.stringify(notices)}`,
  );

  await plugin.deactivate();
});

test('учебник: смена проекта сбрасывает список страниц', async () => {
  // Иначе после открытия другого проекта в списке остались бы чужие имена.
  const dirA = 'C:\\a\\.lwt\\wiki';
  const fs = fakeFs({ [`${dirA}\\index.md`]: '# A' });
  const { plugin } = await loadWiki({ fs, root: 'C:\\a' });
  await plugin.activate();

  const before = await plugin.ctx.commands.execute('wiki.pages');
  assert.equal(before.length, 1);

  plugin.ctx.events.emit('explorer:rootChanged', { path: 'C:\\b' });

  const after = await plugin.ctx.commands.execute('wiki.pages');
  assert.equal(after.length, 0, 'список нового проекта пуст');

  await plugin.deactivate();
});

test('учебник: открывает окно в overlay и не занимает sidebar', async () => {
  const { plugin } = await loadWiki();
  await plugin.activate();

  await plugin.ctx.commands.execute('wiki.open');

  const regions = plugin.ctx.ui.slots.map((s) => s.region);
  assert.ok(regions.includes('overlay'), `окно в overlay: ${JSON.stringify(regions)}`);
  assert.equal(regions.includes('sidebar'), false, 'sidebar не занят');

  await plugin.deactivate();
});

test('учебник: регистрирует команды', async () => {
  const { plugin } = await loadWiki();
  await plugin.activate();

  assert.ok(plugin.ctx.commands.has('wiki.open'));
  assert.ok(plugin.ctx.commands.has('wiki.newPage'));
  assert.ok(plugin.ctx.commands.has('wiki.pages'));

  await plugin.deactivate();
});

test('учебник: страницы переживают перезагрузку плагина', async () => {
  const storage = new FakeStorage();
  const dir = 'C:\\proj\\.lwt\\wiki';
  const fs = fakeFs({ [`${dir}\\index.md`]: '# Живая вики' });

  const first = await loadWiki({ fs, storage });
  await first.plugin.activate();
  const pages = await first.plugin.ctx.commands.execute('wiki.pages');
  assert.equal(pages.length, 1);
  await first.plugin.deactivate();

  // Второй запуск видит тот же файл: вики на диске, а не в памяти.
  const second = await loadWiki({ fs, storage });
  await second.plugin.activate();
  const again = await second.plugin.ctx.commands.execute('wiki.pages');
  assert.equal(again.length, 1);
  await second.plugin.deactivate();
});
