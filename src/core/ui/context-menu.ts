/*
 * Отключение нативного контекстного меню WebView2.
 *
 * Зачем: у браузерного движка своё меню — «Обновить», «Сохранить как»,
 * «Печать», «Просмотр кода». В IDE оно бессмысленно: «Обновить» перезагружает
 * приложение и теряет несохранённые вкладки, а «Просмотр кода» показывает
 * исходник вместо файла проекта. Пользователь видит его вместо нашего меню
 * всюду, где мы не перехватили `contextmenu`: пустое место в проводнике,
 * панель терминала.
 *
 * Перехват глобальный и на фазе захвата: он должен срабатывать раньше, чем
 * плагин нарисует своё меню, и не зависеть от порядка подписки. Плагины,
 * которым меню нужно, вызывают `preventDefault` сами и показывают своё — наш
 * обработчик им не мешает.
 *
 * Что остаётся: в полях ввода меню браузера полезно — «Копировать»,
 * «Вставить», «Выделить всё». Поэтому там нативное меню сохраняется:
 * отключать его значило бы сломать работу с текстом, а своё меню для
 * `textarea` никто не рисует.
 */

/** Поля, где нативное меню нужно: копирование и вставка текста. */
const TEXT_INPUT_TAGS = new Set(['INPUT', 'TEXTAREA']);

/**
 * Нужно ли сохранить нативное меню в этом месте.
 *
 * @param {EventTarget | null} target
 */
function keepsNativeMenu(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (TEXT_INPUT_TAGS.has(target.tagName)) return true;

  // `contenteditable` встречается в редакторах на div-ах. Проверяем и свойство,
  // и атрибут: свойство считает наследование от родителя, но в окружениях без
  // полноценного DOM (тесты, SSR) его может не быть.
  if (target.isContentEditable) return true;
  const editable = target.getAttribute('contenteditable');
  return editable === '' || editable === 'true' || editable === 'plaintext-only';
}

/**
 * Отключить меню WebView2 везде, кроме полей ввода.
 *
 * Возвращает функцию отключения — на случай, если понадобится вернуть.
 */
export function disableNativeContextMenu(): () => void {
  const handler = (event: MouseEvent): void => {
    if (keepsNativeMenu(event.target)) return;
    event.preventDefault();
  };

  // `capture: true` — перехват раньше обработчиков плагинов: те вызывают
  // `preventDefault` сами, но нам важно не дать меню появиться и там, где
  // плагин про `contextmenu` не думал.
  document.addEventListener('contextmenu', handler, { capture: true });

  return () => document.removeEventListener('contextmenu', handler, { capture: true });
}
