/**
 * Тесты отключения нативного контекстного меню WebView2.
 *
 * Проблема, которую это закрывает: правый клик по пустому месту в проводнике
 * показывал меню браузера — «Обновить», «Сохранить как», «Печать»,
 * «Просмотр кода». «Обновить» перезагружает приложение и теряет
 * несохранённые вкладки, а «Просмотр кода» показывает исходник вместо файла
 * проекта.
 *
 * Ключевое свойство: в полях ввода меню должно ОСТАТЬСЯ — иначе ломаются
 * «Копировать» и «Вставить».
 *
 * Запуск: `node --test tests/context-menu.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ensureDom } from './harness.mjs';
import { disableNativeContextMenu } from '../src/core/ui/context-menu.ts';

ensureDom();

/** Событие `contextmenu`, как его видит обработчик. */
function contextMenuOn(target) {
  let prevented = false;
  const event = {
    type: 'contextmenu',
    target,
    preventDefault() {
      prevented = true;
    },
  };
  document.dispatchEvent(event);
  return prevented;
}

test('меню: отключено на пустом месте документа', () => {
  const restore = disableNativeContextMenu();
  try {
    assert.equal(contextMenuOn(document.body), true, 'меню не должно появляться');
  } finally {
    restore();
  }
});

test('меню: отключено на обычном элементе интерфейса', () => {
  const restore = disableNativeContextMenu();
  try {
    const div = document.createElement('div');
    document.body.appendChild(div);
    assert.equal(contextMenuOn(div), true);
    div.remove();
  } finally {
    restore();
  }
});

test('меню: остаётся в текстовом поле', () => {
  const restore = disableNativeContextMenu();
  try {
    const input = document.createElement('input');
    document.body.appendChild(input);
    // В поле нужны «Копировать», «Вставить», «Выделить всё».
    assert.equal(contextMenuOn(input), false, 'меню в поле ввода нужно');
    input.remove();
  } finally {
    restore();
  }
});

test('меню: остаётся в textarea редактора', () => {
  const restore = disableNativeContextMenu();
  try {
    const area = document.createElement('textarea');
    document.body.appendChild(area);
    assert.equal(contextMenuOn(area), false, 'меню в редакторе нужно');
    area.remove();
  } finally {
    restore();
  }
});

test('меню: остаётся в contenteditable', () => {
  const restore = disableNativeContextMenu();
  try {
    const div = document.createElement('div');
    div.setAttribute('contenteditable', 'true');
    document.body.appendChild(div);
    assert.equal(contextMenuOn(div), false, 'в редактируемом блоке меню нужно');
    div.remove();
  } finally {
    restore();
  }
});

test('меню: отключение снимается вызовом restore', () => {
  const restore = disableNativeContextMenu();
  restore();

  // После снятия обработчика событие не отменяется — меню вернётся.
  assert.equal(contextMenuOn(document.body), false);
});

test('меню: повторное отключение не ломает первое', () => {
  // Две подписки подряд — штатная ситуация при перезагрузке страницы.
  const first = disableNativeContextMenu();
  const second = disableNativeContextMenu();
  try {
    assert.equal(contextMenuOn(document.body), true);
  } finally {
    first();
    second();
  }
});
