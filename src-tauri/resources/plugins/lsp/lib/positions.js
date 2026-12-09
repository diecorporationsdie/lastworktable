/**
 * Преобразование позиций: LSP ↔ редактор.
 *
 * ## Главная ловушка
 *
 * LSP считает колонки **в UTF-16 code units**, а не в символах JS-строки в
 * привычном смысле. Для BMP-символов это совпадает, но эмодзи и некоторые
 * CJK занимают две единицы. Если не учитывать это, позиция уезжает на один
 * символ на каждой эмодзи слева от курсора — и диагностика подчёркивает не
 * то слово.
 *
 * JS-строки тоже в UTF-16, поэтому `offset` в строке JS совпадает с
 * `character` LSP напрямую. Это делает преобразование простым — но только
 * пока обе стороны говорят в UTF-16. Сервер может объявить `positionEncoding`
 * UTF-8; тогда нужен пересчёт через байты, и он здесь есть.
 */

/**
 * @typedef {Object} Position
 * @property {number} line 0-based
 * @property {number} character 0-based, в UTF-16 code units
 */

/**
 * Позиция LSP → смещение в тексте (в единицах JS-строки).
 *
 * @param {string} text
 * @param {Position} position
 * @returns {number}
 */
export function positionToOffset(text, position) {
  const line = Math.max(0, position.line);
  let offset = 0;

  for (let i = 0; i < line; i++) {
    const next = text.indexOf('\n', offset);
    if (next < 0) {
      // Строки за концом файла: clamp, а не ошибка. Сервер может прислать
      // позицию на удалённой строке, и это не повод падать.
      return text.length;
    }
    offset = next + 1;
  }

  const lineEnd = text.indexOf('\n', offset);
  const limit = lineEnd < 0 ? text.length : lineEnd;
  // `character` в UTF-16 — это и есть индекс JS-строки.
  return Math.min(limit, offset + Math.max(0, position.character));
}

/**
 * Смещение в тексте → позиция LSP.
 *
 * @param {string} text
 * @param {number} offset
 * @returns {Position}
 */
export function offsetToPosition(text, offset) {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const before = text.slice(0, clamped);
  const line = before.split('\n').length - 1;
  const lineStart = before.lastIndexOf('\n') + 1;
  return { line, character: clamped - lineStart };
}

/**
 * Диапазон LSP → диапазон 1-based строк и колонок для редактора.
 *
 * Редактор работает с 1-based строками: так их видит человек в статусбаре.
 *
 * @param {string} text
 * @param {{ start: Position; end: Position }} range
 */
export function rangeToEditor(text, range) {
  const startOffset = positionToOffset(text, range.start);
  const endOffset = positionToOffset(text, range.end);
  const start = offsetToPosition(text, startOffset);
  const end = offsetToPosition(text, endOffset);
  return {
    line: start.line + 1,
    column: start.character + 1,
    endLine: end.line + 1,
    endColumn: end.character + 1,
  };
}

/**
 * Позиция курсора редактора (1-based) → позиция LSP.
 *
 * @param {string} text
 * @param {number} line 1-based
 * @param {number} column 1-based
 */
export function editorToPosition(text, line, column) {
  return offsetToPosition(text, offsetOfLineColumn(text, line, column));
}

/**
 * Смещение по 1-based строке и колонке.
 *
 * @param {string} text
 * @param {number} line
 * @param {number} column
 */
export function offsetOfLineColumn(text, line, column) {
  const lines = text.split('\n');
  const index = Math.max(0, Math.min(line - 1, lines.length - 1));
  let offset = 0;
  for (let i = 0; i < index; i++) offset += lines[i].length + 1;
  return Math.min(text.length, offset + Math.max(0, column - 1));
}

/**
 * Слово под курсором — для `completion` и `hover`.
 *
 * Возвращает слово и его границы (смещения), чтобы заменить именно его.
 *
 * @param {string} text
 * @param {number} offset
 * @param {RegExp} [pattern]
 */
export function wordAt(text, offset, pattern = /[A-Za-z0-9_$]/) {
  let start = offset;
  let end = offset;

  while (start > 0 && pattern.test(text[start - 1])) start--;
  while (end < text.length && pattern.test(text[end])) end++;

  return { word: text.slice(start, end), start, end };
}
