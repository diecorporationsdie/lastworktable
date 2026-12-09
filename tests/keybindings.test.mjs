/**
 * Тесты разбора горячих клавиш и очереди активации плагинов.
 *
 * Три бага, которые эти тесты закрывают:
 *
 * 1. **Ctrl+S «иногда не работал»** — на самом деле не работал на не
 *    латинской раскладке: `event.key` для `Ctrl+S` в русской раскладке равен
 *    `ы`. Проверяется на `code: 'KeyS'` + `key: 'ы'`.
 * 2. **Долгий запуск** — редактор блокирующе ждал `syntax.api`, стоя в
 *    порядке активации раньше него.
 * 3. **Крестики на сплэше при живых плагинах** — гонка между `activateAll`
 *    и перезагрузкой давала `already active`.
 *
 * Запуск: `node --test tests/keybindings.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { bundledPluginsDir, loadPlugin } from './harness.mjs';
import { eventKeys, keyOf, normalize } from '../src/core/keybinding-keys.ts';

const plugins = bundledPluginsDir();

/**
 * Событие клавиатуры для теста.
 *
 * `code` — физическая клавиша (не зависит от раскладки), `key` — то, что
 * видит браузер. Именно расхождение между ними и было багом.
 */
function keyEvent(key, { code = '', ctrl = false, shift = false, alt = false } = {}) {
  return { key, code, ctrlKey: ctrl, shiftKey: shift, altKey: alt, metaKey: false };
}

// ---------------------------------------------------------------------------
// Раскладка
// ---------------------------------------------------------------------------

test('клавиши: Ctrl+S распознаётся в русской раскладке', () => {
  // Русская раскладка: физическая клавиша S даёт `key === 'ы'`.
  // До исправления здесь получалось `ctrl+ы`, и `Ctrl+S` не срабатывал.
  assert.equal(eventKeys(keyEvent('ы', { code: 'KeyS', ctrl: true })), 'ctrl+s');
});

test('клавиши: Ctrl+S распознаётся в латинской раскладке', () => {
  assert.equal(eventKeys(keyEvent('s', { code: 'KeyS', ctrl: true })), 'ctrl+s');
});

test('клавиши: обе раскладки дают одно и то же сочетание', () => {
  const ru = eventKeys(keyEvent('ы', { code: 'KeyS', ctrl: true }));
  const en = eventKeys(keyEvent('s', { code: 'KeyS', ctrl: true }));
  assert.equal(ru, en, 'сочетание не должно зависеть от раскладки');
});

test('клавиши: Ctrl+Shift+S не путается с Ctrl+S', () => {
  assert.equal(eventKeys(keyEvent('Ы', { code: 'KeyS', ctrl: true, shift: true })), 'ctrl+shift+s');
  assert.equal(eventKeys(keyEvent('ы', { code: 'KeyS', ctrl: true })), 'ctrl+s');
});

test('клавиши: Ctrl+W в русской раскладке', () => {
  // Физическая W в русской раскладке — «ц».
  assert.equal(eventKeys(keyEvent('ц', { code: 'KeyW', ctrl: true })), 'ctrl+w');
});

test('клавиши: Ctrl+Z в русской раскладке', () => {
  assert.equal(eventKeys(keyEvent('я', { code: 'KeyZ', ctrl: true })), 'ctrl+z');
});

test('клавиши: цифры верхнего ряда не зависят от раскладки', () => {
  assert.equal(keyOf({ key: '1', code: 'Digit1' }), '1');
  // На некоторых раскладках Shift+1 даёт «!», но физическая клавиша та же.
  assert.equal(keyOf({ key: '!', code: 'Digit1' }), '1');
});

test('клавиши: функциональные клавиши работают без code', () => {
  assert.equal(keyOf({ key: 'F5', code: 'F5' }), 'f5');
  assert.equal(keyOf({ key: 'Escape', code: 'Escape' }), 'escape');
});

test('клавиши: пробел нормализуется в space', () => {
  assert.equal(keyOf({ key: ' ', code: 'Space' }), 'space');
});

test('клавиши: событие без code не ломает разбор', () => {
  // Синтетические события и старые движки могут не иметь `code`.
  assert.equal(eventKeys({ key: 's', ctrlKey: true }), 'ctrl+s');
});

// ---------------------------------------------------------------------------
// Нормализация записи
// ---------------------------------------------------------------------------

test('клавиши: запись сочетания нормализуется', () => {
  assert.equal(normalize('Ctrl+Shift+P'), 'ctrl+shift+p');
  assert.equal(normalize('ctrl + shift + p'), 'ctrl+shift+p', 'пробелы вокруг + допустимы');
  assert.equal(normalize('CMD+K'), 'meta+k', 'Cmd сводится к meta');
  assert.equal(normalize('Win+K'), 'meta+k', 'Win сводится к meta');
});

test('клавиши: запись сочетания совпадает с разбором события', () => {
  // Главная инварианта: то, что зарегистрировали, то и поймали.
  for (const [written, key, code] of [
    ['Ctrl+S', 'ы', 'KeyS'],
    ['Ctrl+Shift+S', 'Ы', 'KeyS'],
    ['Ctrl+Alt+K', 'л', 'KeyK'],
    ['Ctrl+1', '1', 'Digit1'],
  ]) {
    const registered = normalize(written);
    const pressed = eventKeys(
      keyEvent(key, {
        code,
        ctrl: written.includes('Ctrl'),
        shift: written.includes('Shift'),
        alt: written.includes('Alt'),
      }),
    );
    assert.equal(registered, pressed, `«${written}» не совпало с нажатием`);
  }
});

test('клавиши: модификаторы идут в фиксированном порядке', () => {
  // Иначе `Shift+Ctrl+S` и `Ctrl+Shift+S` были бы разными сочетаниями.
  const a = eventKeys(keyEvent('s', { code: 'KeyS', ctrl: true, shift: true }));
  const b = eventKeys(keyEvent('s', { code: 'KeyS', shift: true, ctrl: true }));
  assert.equal(a, b);
});

// ---------------------------------------------------------------------------
// Редактор: подсветка не блокирует активацию
// ---------------------------------------------------------------------------

/** Минимальный `core.fs` для активации редактора. */
function fakeFs() {
  return {
    async readText() {
      return { content: '', mtime: null };
    },
    async exists() {
      return false;
    },
    async writeFile() {
      return { mtime: null };
    },
  };
}

test('editor: активация не ждёт syntax.api', async () => {
  // `syntax` НЕ загружается: раньше `attachSyntax` ждал его 10 секунд,
  // и всё это время запуск IDE стоял. Теперь редактор готов сразу.
  const started = Date.now();
  const plugin = await loadPlugin(join(plugins, 'editor'), {
    services: { 'core.fs': fakeFs() },
  });
  await plugin.activate();
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 3000, `активация заняла ${elapsed} мс — ожидание не убрано`);

  const handle = await plugin.capabilities.find('editor.api');
  assert.ok(handle, 'editor.api опубликован без syntax');

  await plugin.deactivate();
});

test('editor: подсветка подключается, когда syntax появляется позже', async () => {
  const plugin = await loadPlugin(join(plugins, 'editor'), {
    services: { 'core.fs': fakeFs() },
  });
  await plugin.activate();

  // Публикуем syntax.api уже ПОСЛЕ активации редактора.
  const syntaxApi = {
    detect: () => ({ id: 'js', name: 'JavaScript' }),
    open: () => ({ id: 'js' }),
    close: () => {},
    tokenize: () => [],
    setLanguage: () => true,
    languages: () => [],
  };
  await plugin.capabilities.provide('syntax', 'syntax.api', syntaxApi);

  // Дать отработать фоновому ожиданию.
  await new Promise((resolve) => setTimeout(resolve, 50));

  const infos = plugin.log.entries.filter((e) => e.message.includes('подсветка подключена'));
  assert.equal(infos.length, 1, 'подсветка подключилась после появления syntax.api');

  await plugin.deactivate();
});
