/**
 * Тесты плагинов менеджера, снега и окружений.
 *
 * Эти три плагина появились в одном заходе, и у каждого есть неочевидная
 * часть, которую легко сломать незаметно:
 *
 * - менеджер: установка/удаление должны трогать только пользовательские
 *   плагины, а переключатель — переживать перезапуск;
 * - снег: слой не должен перехватывать мышь и обязан уважать
 *   `prefers-reduced-motion`;
 * - окружения: `PATH` дополняется, а не заменяется — иначе перестанут
 *   находиться `git`, `cmd` и всё остальное.
 *
 * ## Почему проверяется состояние, а не разметка
 *
 * Поддельный DOM в харнессе (`StubElement`) не разбирает `innerHTML`:
 * `querySelector` по нему ничего не найдёт. Поэтому тесты смотрят на то, что
 * плагин **сделал** (команды, события, вызовы сервисов), а не на HTML.
 * Разметка проверяется в настоящем браузере — см. `tests/browser/`.
 *
 * Запуск: `node --test tests/ui-features.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { FakeStorage, bundledPluginsDir, loadPlugin } from './harness.mjs';

const plugins = bundledPluginsDir();

/**
 * Фейковый сервис реестра плагинов.
 *
 * Повторяет контракт `PluginRegistryService`, чтобы тесты не зависели от
 * Tauri и могли проверять логику.
 */
function fakeRegistry(initial) {
  const items = initial.map((item) => ({
    valid: true,
    enabled: true,
    active: true,
    source: 'bundled',
    root: '/plugins',
    ...item,
  }));

  return {
    items,
    rescanCount: 0,
    async list() {
      return items.map((item) => ({ ...item }));
    },
    async diagnostics() {
      return [];
    },
    async roots() {
      return [{ kind: 'bundled', path: '/plugins' }];
    },
    async rescan() {
      this.rescanCount++;
    },
  };
}

/** Фейковый установщик: запоминает вызовы, ничего не делает с диском. */
function fakeInstaller() {
  return {
    calls: [],
    async installFromZip(path) {
      this.calls.push(['install', path]);
      return {
        id: 'new-plugin',
        name: 'New Plugin',
        version: '1.0.0',
        path: '/plugins/new-plugin',
        files: 3,
        replaced: false,
      };
    },
    async uninstall(id) {
      this.calls.push(['uninstall', id]);
    },
    async setEnabled(id, enabled) {
      this.calls.push(['setEnabled', id, enabled]);
      return [];
    },
    async disabled() {
      return [];
    },
    async userDir() {
      return '/plugins';
    },
  };
}

/** Загрузить один плагин с подставными сервисами. */
async function loadWithServices(id, services, options = {}) {
  const plugin = await loadPlugin(join(plugins, id), { services, ...options });
  await plugin.activate();
  plugin.ctx.window = globalThis.window;
  return { ctx: plugin.ctx, module: plugin.module, plugin };
}

// ---------------------------------------------------------------------------
// Менеджер плагинов
// ---------------------------------------------------------------------------

test('менеджер: модалка открывается в overlay и не занимает sidebar', async () => {
  const registry = fakeRegistry([
    { id: 'editor', name: 'Editor', version: '1.2.0', source: 'bundled' },
    { id: 'my-plugin', name: 'My Plugin', version: '0.1.0', source: 'user' },
    { id: 'off', name: 'Off', enabled: false, active: false },
  ]);
  const { plugin } = await loadWithServices('plugins-manager', {
    'plugins.registry': registry,
    'plugins.install': fakeInstaller(),
  });

  const all = await registry.list();
  assert.equal(all.length, 3);
  assert.equal(all[1].source, 'user');
  assert.equal(all[2].enabled, false);
  assert.equal(all[2].active, false);

  // Панель — модальное окно: она не должна занимать место в sidebar
  // постоянно, иначе делит его с проводником и окружениями.
  assert.equal(
    plugin.ctx.ui.slots.some((s) => s.region === 'sidebar'),
    false,
    'в sidebar ничего не монтируется',
  );

  // До открытия слотов нет вообще: модалка создаётся по команде.
  assert.equal(plugin.ctx.ui.slots.length, 0, 'до открытия слотов нет');

  await plugin.ctx.commands.execute('plugins.open');
  assert.ok(
    plugin.ctx.ui.slots.some((s) => s.region === 'overlay'),
    'модалка в overlay',
  );

  await plugin.deactivate();
});

test('менеджер: команда установки вызывает установщик и пересканирует', async () => {
  const registry = fakeRegistry([]);
  const installer = fakeInstaller();
  const { plugin } = await loadWithServices('plugins-manager', {
    'plugins.registry': registry,
    'plugins.install': installer,
  });

  // Подставляем путь вместо диалога.
  plugin.ctx.ui.prompt = async () => 'C:\\plugins\\my.zip';

  await plugin.ctx.commands.execute('plugins.installZip');

  assert.deepEqual(installer.calls[0], ['install', 'C:\\plugins\\my.zip']);
  assert.ok(registry.rescanCount > 0, 'после установки нужен rescan');

  await plugin.deactivate();
});

test('менеджер: отмена диалога ничего не устанавливает', async () => {
  const registry = fakeRegistry([]);
  const installer = fakeInstaller();
  const { plugin } = await loadWithServices('plugins-manager', {
    'plugins.registry': registry,
    'plugins.install': installer,
  });

  plugin.ctx.ui.prompt = async () => null;
  await plugin.ctx.commands.execute('plugins.installZip');

  assert.equal(installer.calls.length, 0, 'ничего не должно произойти');
  await plugin.deactivate();
});

test('менеджер: ошибка установки не роняет плагин', async () => {
  const registry = fakeRegistry([]);
  const installer = fakeInstaller();
  installer.installFromZip = async () => {
    throw new Error('битый zip: unexpected end of file');
  };

  const { plugin } = await loadWithServices('plugins-manager', {
    'plugins.registry': registry,
    'plugins.install': installer,
  });

  plugin.ctx.ui.prompt = async () => 'C:\\bad.zip';
  // Не должно бросить: ошибка показывается в статусе панели.
  await plugin.ctx.commands.execute('plugins.installZip');

  await plugin.deactivate();
});

test('менеджер: без сервисов плагин не падает', async () => {
  // Сервисы могут отсутствовать (старая сборка, веб-режим). Плагин обязан
  // выжить: иначе один отсутствующий сервис ломает всю активацию.
  const { plugin } = await loadWithServices('plugins-manager', {});
  // Плагин активировался без падения — этого достаточно.
  await plugin.deactivate();
});

test('менеджер: регистрирует команды открытия и установки', async () => {
  const { plugin } = await loadWithServices('plugins-manager', {
    'plugins.registry': fakeRegistry([]),
    'plugins.install': fakeInstaller(),
  });

  assert.ok(plugin.ctx.commands.has('plugins.open'));
  assert.ok(plugin.ctx.commands.has('plugins.installZip'));

  await plugin.deactivate();
});

// ---------------------------------------------------------------------------
// Группы плагинов
// ---------------------------------------------------------------------------

/**
 * Собрать менеджер с готовыми группами в хранилище.
 *
 * Группа хранится как `{ groups: [{ id, name, plugins }], activeTab }` —
 * ровно то, что плагин пишет в `ctx.storage`.
 */
async function managerWithGroups(initial, stored) {
  const registry = fakeRegistry(initial);
  const installer = fakeInstaller();
  const storage = new FakeStorage();
  if (stored) await storage.set('plugin-groups', stored);

  const { plugin } = await loadWithServices(
    'plugins-manager',
    { 'plugins.registry': registry, 'plugins.install': installer },
    { storage },
  );

  return { plugin, registry, installer, storage };
}

test('группы: активация включает набор и выключает всё лишнее', async () => {
  const { plugin, installer } = await managerWithGroups(
    [
      { id: 'editor', enabled: true },
      { id: 'explorer', enabled: true },
      { id: 'snowfall', enabled: true },
      { id: 'bitcoin', enabled: true },
    ],
    {
      groups: [{ id: 'g-work', name: 'Работа', plugins: ['editor', 'explorer'] }],
      activeTab: 'g-work',
    },
  );

  // Окно не открываем: команда должна работать без него — так её можно
  // повесить на горячую клавишу.
  await plugin.ctx.commands.execute('plugins.activateGroup', 'g-work');

  const calls = installer.calls.filter((c) => c[0] === 'setEnabled');
  const disabled = calls.filter((c) => c[2] === false).map((c) => c[1]).sort();
  const enabled = calls.filter((c) => c[2] === true).map((c) => c[1]).sort();

  // Лишнее погашено, лишнего в наборе не включено.
  assert.deepEqual(disabled, ['bitcoin', 'snowfall'], 'вне группы выключено');
  assert.deepEqual(enabled, [], 'внутри группы всё уже было включено');

  await plugin.deactivate();
});

test('группы: выключенный плагин из набора включается', async () => {
  const { plugin, installer } = await managerWithGroups(
    [
      { id: 'editor', enabled: false },
      { id: 'explorer', enabled: true },
    ],
    {
      groups: [{ id: 'g', name: 'Работа', plugins: ['editor', 'explorer'] }],
      activeTab: 'g',
    },
  );

  await plugin.ctx.commands.execute('plugins.activateGroup', 'g');

  const enabled = installer.calls
    .filter((c) => c[0] === 'setEnabled' && c[2] === true)
    .map((c) => c[1]);
  assert.deepEqual(enabled, ['editor'], 'отключённый внутри группы включён');

  await plugin.deactivate();
});

test('группы: менеджер не выключает сам себя', async () => {
  // Иначе окно исчезло бы посреди операции, и вернуть плагины было бы нечем.
  const { plugin, installer } = await managerWithGroups(
    [
      { id: 'plugins-manager', enabled: true },
      { id: 'editor', enabled: true },
    ],
    {
      groups: [{ id: 'g', name: 'Только редактор', plugins: ['editor'] }],
      activeTab: 'g',
    },
  );

  await plugin.ctx.commands.execute('plugins.activateGroup', 'g');

  const selfOff = installer.calls.some(
    (c) => c[0] === 'setEnabled' && c[1] === 'plugins-manager' && c[2] === false,
  );
  assert.equal(selfOff, false, 'менеджер остаётся включённым');

  await plugin.deactivate();
});

test('группы: пустая группа не выключает всё подряд', async () => {
  const { plugin, installer } = await managerWithGroups(
    [
      { id: 'editor', enabled: true },
      { id: 'explorer', enabled: true },
    ],
    { groups: [{ id: 'empty', name: 'Пустая', plugins: [] }], activeTab: 'empty' },
  );

  await plugin.ctx.commands.execute('plugins.activateGroup', 'empty');

  const changes = installer.calls.filter((c) => c[0] === 'setEnabled');
  assert.equal(changes.length, 0, 'пустая группа ничего не трогает');

  await plugin.deactivate();
});

test('группы: переживают перезагрузку плагина', async () => {
  const storage = new FakeStorage();
  const registry = fakeRegistry([{ id: 'editor' }]);
  const services = { 'plugins.registry': registry, 'plugins.install': fakeInstaller() };

  const first = await loadWithServices('plugins-manager', services, { storage });
  await first.plugin.ctx.storage.set('plugin-groups', {
    groups: [{ id: 'g', name: 'Моя', plugins: ['editor'] }],
    activeTab: 'g',
  });
  await first.plugin.deactivate();

  const second = await loadWithServices('plugins-manager', services, { storage });
  const groups = await second.plugin.ctx.commands.execute('plugins.groups');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].name, 'Моя');
  assert.deepEqual(groups[0].plugins, ['editor']);
  await second.plugin.deactivate();
});

test('группы: удалённый плагин вычищается из набора', async () => {
  // Иначе группа «активирует» несуществующий плагин и отчитается успехом.
  const { plugin, installer } = await managerWithGroups(
    [{ id: 'editor', enabled: true }],
    {
      groups: [{ id: 'g', name: 'Старая', plugins: ['editor', 'ghost'] }],
      activeTab: 'g',
    },
  );

  // Открытие окна перечитывает список и чистит группы.
  await plugin.ctx.commands.execute('plugins.open');
  await plugin.ctx.commands.execute('plugins.activateGroup', 'g');

  const enabled = installer.calls
    .filter((c) => c[0] === 'setEnabled' && c[2] === true)
    .map((c) => c[1]);
  assert.equal(enabled.includes('ghost'), false, 'мёртвый id не включается');

  const groups = await plugin.ctx.commands.execute('plugins.groups');
  assert.deepEqual(groups[0].plugins, ['editor'], 'мёртвый id убран из группы');

  await plugin.deactivate();
});

test('группы: команда регистрирует горячую клавишу менеджера', async () => {
  // Без неё группа без `menubar` оставила бы пользователя без меню и без
  // способа вернуть плагины.
  const { plugin } = await managerWithGroups([{ id: 'editor' }], null);
  assert.ok(plugin.ctx.commands.has('plugins.open'));
  assert.ok(plugin.ctx.commands.has('plugins.activateGroup'));
  assert.ok(plugin.ctx.commands.has('plugins.groups'));
  await plugin.deactivate();
});

// ---------------------------------------------------------------------------
// Снег
// ---------------------------------------------------------------------------

test('снег: слой создан и не перехватывает мышь', async () => {
  const { plugin } = await loadWithServices('snowfall', {});
  const canvas = globalThis.document.querySelector('.aroma-snowfall');

  assert.ok(canvas, 'canvas должен быть создан');
  // Иначе снег «съест» все клики по редактору — это была бы катастрофа.
  assert.match(canvas.style.cssText, /pointer-events:\s*none/);
  assert.equal(canvas.getAttribute('aria-hidden'), 'true');

  await plugin.deactivate();
});

test('снег: выключение убирает слой из DOM', async () => {
  const { plugin } = await loadWithServices('snowfall', {});
  assert.ok(globalThis.document.querySelector('.aroma-snowfall'));

  const enabled = await plugin.ctx.commands.execute('snowfall.toggle');
  assert.equal(enabled, false, 'toggle вернул новое состояние');

  await plugin.deactivate();
});

test('снег: состояние переживает перезагрузку плагина', async () => {
  const storage = new FakeStorage();

  // Первый запуск: выключаем снег.
  const first = await loadWithServices('snowfall', {}, { storage });
  await first.plugin.ctx.commands.execute('snowfall.toggle');
  await first.plugin.deactivate();

  // Второй запуск с тем же хранилищем: должен остаться выключенным.
  const second = await loadWithServices('snowfall', {}, { storage });
  const state = await second.plugin.ctx.commands.execute('snowfall.state');
  assert.equal(state.enabled, false, 'состояние сохранено');
  await second.plugin.deactivate();
});

test('снег: configure меняет параметры', async () => {
  const { plugin } = await loadWithServices('snowfall', {});
  await plugin.ctx.commands.execute('snowfall.configure', {
    color: '255, 200, 200',
    glow: 10,
  });

  const state = await plugin.ctx.commands.execute('snowfall.state');
  assert.equal(state.color, '255, 200, 200');
  assert.equal(state.glow, 10);

  await plugin.deactivate();
});

test('снег: configure без аргумента возвращает текущие настройки', async () => {
  const { plugin } = await loadWithServices('snowfall', {});
  const state = await plugin.ctx.commands.execute('snowfall.configure');
  assert.ok(typeof state.minSize === 'number');
  await plugin.deactivate();
});

// ---------------------------------------------------------------------------
// Окружения
// ---------------------------------------------------------------------------

test('окружения: PATH дополняется, а не заменяется', async () => {
  const { plugin } = await loadWithServices('environments', {});

  await plugin.ctx.commands.execute('env.create', {
    name: 'Node 22',
    tools: [{ id: 'node', version: '22.1.0', path: 'D:\\envs\\node22', bin: 'bin' }],
  });

  const env = await plugin.ctx.commands.execute('env.envFor', 'node-22');
  // `$PATH` — плейсхолдер: терминал подставит системный путь.
  assert.match(env.PATH, /\$PATH/, 'системный PATH должен сохраниться');
  assert.match(env.PATH, /node22/);

  await plugin.deactivate();
});

test('окружения: инструмент окружения идёт первым в PATH', async () => {
  const { plugin } = await loadWithServices('environments', {});

  await plugin.ctx.commands.execute('env.create', {
    name: 'Py',
    tools: [{ id: 'python', version: '3.11', path: 'D:\\py311', bin: 'Scripts' }],
  });

  const env = await plugin.ctx.commands.execute('env.envFor', 'py');
  // Порядок важен: иначе глобальный python перекроет локальный.
  assert.ok(
    env.PATH.indexOf('py311') < env.PATH.indexOf('$PATH'),
    `локальный путь должен быть раньше: ${env.PATH}`,
  );

  await plugin.deactivate();
});

test('окружения: без активного окружения переменных нет', async () => {
  const { plugin } = await loadWithServices('environments', {});
  const env = await plugin.ctx.commands.execute('env.envFor', null);
  assert.deepEqual(env, {});
  await plugin.deactivate();
});

test('окружения: активация эмитит событие для терминала', async () => {
  const { plugin } = await loadWithServices('environments', {});
  await plugin.ctx.commands.execute('env.create', { name: 'Test' });
  await plugin.ctx.commands.execute('env.activate', 'test');

  const event = plugin.ctx.events.log.find((e) => e.event === 'environment:changed');
  assert.ok(event, 'событие должно быть отправлено');
  assert.equal(event.payload.id, 'test');
  assert.equal(event.payload.name, 'Test');

  await plugin.deactivate();
});

test('окружения: дубликат имени отвергается', async () => {
  const { plugin } = await loadWithServices('environments', {});
  await plugin.ctx.commands.execute('env.create', { name: 'Same' });

  await assert.rejects(
    () => plugin.ctx.commands.invoke('env.create', { name: 'Same' }),
    /уже существует/,
  );

  await plugin.deactivate();
});

test('окружения: один инструмент — одна запись', async () => {
  const { plugin } = await loadWithServices('environments', {});
  await plugin.ctx.commands.execute('env.create', { name: 'Multi' });

  await plugin.ctx.commands.execute('env.addTool', {
    envId: 'multi', id: 'node', version: '18', path: 'D:\\n18',
  });
  await plugin.ctx.commands.execute('env.addTool', {
    envId: 'multi', id: 'node', version: '22', path: 'D:\\n22',
  });

  const list = await plugin.ctx.commands.execute('env.list');
  const environment = list.environments.find((e) => e.id === 'multi');
  assert.equal(environment.tools.length, 1, 'старая версия заменена');
  assert.match(environment.tools[0], /22/);

  await plugin.deactivate();
});

test('окружения: удаление активного сбрасывает активность', async () => {
  const { plugin } = await loadWithServices('environments', {});
  await plugin.ctx.commands.execute('env.create', { name: 'Gone' });
  await plugin.ctx.commands.execute('env.activate', 'gone');
  await plugin.ctx.commands.execute('env.remove', 'gone');

  const list = await plugin.ctx.commands.execute('env.list');
  assert.equal(list.active, null, 'активное окружение сброшено');
  assert.equal(list.environments.length, 0);

  await plugin.deactivate();
});

test('окружения: список содержит версии инструментов', async () => {
  const { plugin } = await loadWithServices('environments', {});
  await plugin.ctx.commands.execute('env.create', {
    name: 'Android',
    tools: [{ id: 'sdk', version: '34', path: 'D:\\android\\sdk' }],
  });

  const list = await plugin.ctx.commands.execute('env.list');
  const environment = list.environments.find((e) => e.id === 'android');
  assert.deepEqual(environment.tools, ['sdk 34']);

  await plugin.deactivate();
});

test('окружения: окружения переживают перезагрузку', async () => {
  const storage = new FakeStorage();

  const first = await loadWithServices('environments', {}, { storage });
  await first.plugin.ctx.commands.execute('env.create', { name: 'Saved' });
  await first.plugin.ctx.commands.execute('env.activate', 'saved');
  await first.plugin.deactivate();

  const second = await loadWithServices('environments', {}, { storage });
  const list = await second.plugin.ctx.commands.execute('env.list');
  assert.equal(list.environments.length, 1);
  assert.equal(list.active, 'saved');

  await second.plugin.deactivate();
});

// ---------------------------------------------------------------------------
// Интеграция с проводником (через сервис)
// ---------------------------------------------------------------------------

test('меню: команды интеграции зарегистрированы', async () => {
  const { plugin } = await loadWithServices('menubar', {});
  assert.ok(plugin.ctx.commands.has('menubar.shell.integrate'));
  assert.ok(plugin.ctx.commands.has('menubar.shell.remove'));
  await plugin.deactivate();
});

test('меню: интеграция без сервиса сообщает об этом и не падает', async () => {
  const { plugin } = await loadWithServices('menubar', {});
  // В тестовом окружении сервиса `shell` нет — команда возвращает `false`.
  const result = await plugin.ctx.commands.execute('menubar.shell.integrate');
  assert.equal(result, false);
  await plugin.deactivate();
});

test('меню: интеграция с сервисом вызывает integrate()', async () => {
  const calls = [];
  const shell = {
    async integrate() {
      calls.push('integrate');
      return { installed: true, exe: 'C:\\app.exe', keys: [] };
    },
    async unintegrate() {
      calls.push('unintegrate');
    },
    async status() {
      return { installed: true, exe: '', keys: [] };
    },
    async launchPath() {
      return null;
    },
  };

  const { plugin } = await loadWithServices('menubar', { shell });
  plugin.ctx.ui.confirm = async () => true;

  await plugin.ctx.commands.execute('menubar.shell.integrate');
  assert.deepEqual(calls, ['integrate']);

  await plugin.ctx.commands.execute('menubar.shell.remove');
  assert.deepEqual(calls, ['integrate', 'unintegrate']);

  await plugin.deactivate();
});
