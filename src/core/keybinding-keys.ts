/**
 * Разбор сочетаний клавиш: чистые функции без зависимостей.
 *
 * Вынесено из `keybindings.ts` по двум причинам:
 *
 * 1. **Тестируемость.** Модуль без импортов проверяется в Node напрямую,
 *    а `keybindings.ts` тянет `disposable` и в Node не резолвится (импорты
 *    без расширений). Именно из-за отсутствия тестов баг с раскладкой жил
 *    незамеченным.
 * 2. **Одна ответственность.** Здесь только «что за клавиши нажали», а
 *    реестр, приоритеты и конфликты — в сервисе.
 *
 * Главное правило: для букв и цифр используется `event.code`, а не
 * `event.key`. `key` зависит от раскладки — при русской `Ctrl+S` даёт
 * `key === 'ы'`, и привязка `ctrl+s` не срабатывала. `code` привязан к
 * физической клавише и от раскладки не зависит.
 */

/**
 * Нормализовать запись сочетания: `Ctrl + Shift + P` → `ctrl+shift+p`.
 *
 * `Cmd`/`Command`/`Win` сводятся к `meta`: на macOS это одна клавиша, и
 * плагин не должен знать, под какой ОС он работает.
 */
export function normalize(keys: string): string {
  return keys
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
    .map((p) => (p === 'cmd' || p === 'command' || p === 'win' ? 'meta' : p))
    .join('+');
}

/**
 * Клавиша события в нормализованном виде.
 *
 * Буквы и цифры верхнего ряда берутся из `event.code` (`KeyS` → `s`,
 * `Digit1` → `1`): так `Ctrl+S` работает на любой раскладке. Специальные
 * клавиши (`F5`, `Escape`, `ArrowUp`) берутся из `event.key` — у них нет
 * `code` вида `KeyX`.
 */
export function keyOf(event: { readonly key: string; readonly code?: string }): string {
  const code = event.code ?? '';

  // Буква: `KeyA`…`KeyZ`. Физическая клавиша, раскладка не важна.
  if (code.length === 4 && code.startsWith('Key')) {
    return code.slice(3).toLowerCase();
  }
  // Цифра верхнего ряда: `Digit0`…`Digit9`.
  if (code.length === 6 && code.startsWith('Digit')) {
    return code.slice(5);
  }

  const key = event.key.toLowerCase();
  return key === ' ' ? 'space' : key;
}

/** Полное сочетание события: модификаторы плюс клавиша, порядок фиксирован. */
export function eventKeys(event: {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
}): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('ctrl');
  if (event.shiftKey) parts.push('shift');
  if (event.altKey) parts.push('alt');
  if (event.metaKey) parts.push('meta');
  parts.push(keyOf(event));
  return parts.join('+');
}
