/**
 * Тесты запуска: ни один плагин не должен блокировать очередь активации.
 *
 * Реальный лог показал 12 327 мс до готовности IDE, из них:
 *
 * - **10 100 мс** — редактор ждал `syntax.api` блокирующе, стоя в порядке
 *   активации вторым (а `syntax` — четырнадцатым);
 * - **1 500 мс** — `LearnLWT` ждал `menu.api`;
 * - **до 10 000 мс** — `lsp` ждал `editor.api`.
 *
 * Все три ждали capability, которая не могла появиться, пока они держат
 * очередь. Теперь ожидание идёт фоном: плагин готов сразу, связывание
 * происходит, когда провайдер появится.
 *
 * Тесты измеряют время активации: если кто-то снова начнёт ждать
 * блокирующе, они упадут.
 *
 * Запуск: `node --test tests/startup.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { bundledPluginsDir, loadPlugin, loadPlugins } from './harness.mjs';

const plugins = bundledPluginsDir();

/**
 * Предел активации одного плагина.
 *
 * Реальные активации занимают единицы-десятки миллисекунд. 500 мс — с
 * большим запасом на медленной машине, но втрое меньше любого из таймаутов,
 * которые были причиной бага (1500, 10 000 мс).
 */
const ACTIVATION_BUDGET_MS = 500;

/** Минимальный `core.fs`. */
function fakeFs() {
  return {
    async readText() {
      return { content: '', mtime: null };
    },
    async readFile() {
      return '';
    },
    async exists() {
      return false;
    },
    async stat() {
      return null;
    },
    async readDir() {
      return [];
    },
    async writeFile() {
      return { mtime: null };
    },
    async homeDir() {
      return 'C:\\Users\\test';
    },
  };
}

/** Сервисы, без которых плагины не активируются. */
function services() {
  return {
    'core.fs': fakeFs(),
    'fs.tools': { watch: async () => ({ dispose() {} }) },
    proc: {
      async which() {
        return null;
      },
      async spawn() {
        return { id: 'proc-1' };
      },
    },
    pty: {
      async spawn() {
        return { id: 'pty-1', cols: 80, rows: 24 };
      },
      async write() {},
      async resize() {},
      async kill() {},
      async list() {
        return [];
      },
      async replay() {
        return '';
      },
    },
  };
}

/** @param {string} dir @param {string} name */
async function timedActivation(dir, name) {
  const plugin = await loadPlugin(join(plugins, dir), { services: services() });
  const started = Date.now();
  await plugin.activate();
  const elapsed = Date.now() - started;
  await plugin.deactivate();
  assert.ok(
    elapsed < ACTIVATION_BUDGET_MS,
    `${name}: активация ${elapsed} мс — плагин ждёт capability блокирующе`,
  );
}

test('запуск: редактор не ждёт syntax.api', async () => {
  // `syntax` НЕ загружается вообще: раньше это давало 10 секунд ожидания.
  await timedActivation('editor', 'editor');
});

test('запуск: редактор публикует editor.api без подсветки', async () => {
  const plugin = await loadPlugin(join(plugins, 'editor'), { services: services() });
  await plugin.activate();
  try {
    const handle = await plugin.capabilities.find('editor.api');
    assert.ok(handle, 'editor.api доступен сразу');
  } finally {
    await plugin.deactivate();
  }
});

test('запуск: учебник не ждёт menu.api', async () => {
  await timedActivation('LearnLWT', 'LearnLWT');
});

test('запуск: LSP не ждёт editor.api', async () => {
  // Раньше здесь было 10 секунд ожидания. LSP работоспособен без редактора:
  // серверы запускаются по требованию, автодополнение просто не подключится.
  await timedActivation('lsp', 'lsp');
});

test('запуск: превью Markdown не ждёт проводник', async () => {
  await timedActivation('read_readme', 'read_readme');
});

test('запуск: просмотр картинок не ждёт проводник', async () => {
  await timedActivation('image_viewer', 'image_viewer');
});

test('запуск: все встроенные плагины активируются быстро', async () => {
  // Полный набор: ловит блокирующие ожидания, которые появились в новых
  // плагинах, а не только в тех, что были причиной бага.
  //
  // `terminal` исключён: он грузит xterm.js, а в Node-тестах настоящего
  // терминала нет (это проверяется в браузере, `tests/browser/`).
  const dirs = [
    'syntax',
    'syntax-rust',
    'syntax-js',
    'syntax-extra',
    'editor',
    'explorer',
    'menubar',
    'plugins-manager',
    'hotkeys',
    'environments',
    'history',
    'bitcoin',
    'snowfall',
    'read_readme',
    'image_viewer',
    'LearnLWT',
    'lsp',
  ].map((id) => join(plugins, id));

  const started = Date.now();
  const bundle = await loadPlugins(dirs, { services: services() });
  const elapsed = Date.now() - started;

  try {
    // Семнадцать плагинов: даже по 100 мс на каждый — 1.7 с. Держим общий
    // предел в 5 с, чтобы тест не был хрупким на медленной машине, но и не
    // пропускал возврат блокирующих ожиданий (те давали 12 с и больше).
    assert.ok(
      elapsed < 5000,
      `все плагины активировались за ${elapsed} мс — слишком долго`,
    );
    assert.equal(bundle.plugins.length, dirs.length, 'все плагины загрузились');
  } finally {
    await bundle.deactivate();
  }
});

test('запуск: подсветка подключается, когда syntax появляется позже', async () => {
  // Обратная сторона фонового ожидания: связывание обязано произойти.
  const plugin = await loadPlugin(join(plugins, 'editor'), { services: services() });
  await plugin.activate();
  try {
    const before = plugin.log.entries.filter((e) => e.message.includes('подсветка подключена'));
    assert.equal(before.length, 0, 'до появления syntax подсветки нет');

    await plugin.capabilities.provide('syntax', 'syntax.api', {
      detect: () => ({ id: 'js', name: 'JavaScript' }),
      open: () => ({ id: 'js' }),
      close: () => {},
      tokenize: () => [],
      setLanguage: () => true,
      languages: () => [],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    const after = plugin.log.entries.filter((e) => e.message.includes('подсветка подключена'));
    assert.equal(after.length, 1, 'подсветка подключилась после появления syntax.api');
  } finally {
    await plugin.deactivate();
  }
});
