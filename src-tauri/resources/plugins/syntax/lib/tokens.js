/**
 * Работа с токенами: типы, нормализация, экранирование, строковый сканер.
 *
 * Общий модуль для `index.js` и для плагинов-языков (они импортируют его через
 * `syntax.api.helpers`). Вынесен отдельно, потому что и нормализация, и сканер
 * нужны в нескольких местах и не должны расходиться в поведении.
 */

/** @typedef {{ start: number; end: number; type: string }} Token */

import { TOKEN_TYPES, TOKEN_TYPE_SET } from './registry.js';

/** @typedef {(typeof TOKEN_TYPES)[number]} TokenType */

/** @param {string} s */
export function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Привести токены провайдера к безопасному виду.
 *
 * Провайдер может вернуть пересекающиеся диапазоны, выйти за пределы строки
 * или отдать неизвестный тип. Редактор не должен на этом ломаться: обрезаем,
 * сортируем, выбрасываем пересечения.
 *
 * @param {Token[]} tokens
 * @param {number} length
 * @returns {Token[]}
 */
export function sanitizeTokens(tokens, length) {
  if (!Array.isArray(tokens) || tokens.length === 0) return [];
  const clean = [];
  for (const token of tokens) {
    if (!token || typeof token !== 'object') continue;
    const start = Math.max(0, Math.min(length, Number(token.start) || 0));
    const end = Math.max(start, Math.min(length, Number(token.end) || 0));
    if (end <= start) continue;
    const type = TOKEN_TYPE_SET.has(token.type) ? token.type : 'invalid';
    clean.push({ start, end, type });
  }
  clean.sort((a, b) => a.start - b.start || b.end - a.end);

  const out = [];
  let cursor = 0;
  for (const token of clean) {
    if (token.end <= cursor) continue;
    const start = Math.max(token.start, cursor);
    out.push({ start, end: token.end, type: token.type });
    cursor = token.end;
  }
  return out;
}

/**
 * Строковый сканер — общая база для плагинов-языков.
 *
 * Языковые плагины не обязаны им пользоваться, но он снимает главную боль:
 * корректную обработку строк, комментариев и экранирования. Каждый такой
 * плагин иначе пишет это заново и ошибается.
 */
export class LineScanner {
  /** @param {string} line */
  constructor(line) {
    this.line = line;
    this.pos = 0;
    /** @type {Token[]} */
    this.tokens = [];
  }

  get done() {
    return this.pos >= this.line.length;
  }

  get char() {
    return this.line[this.pos] ?? '';
  }

  /** @param {number} n */
  peek(n = 0) {
    return this.line[this.pos + n] ?? '';
  }

  /** @param {string} s */
  startsWith(s) {
    return this.line.startsWith(s, this.pos);
  }

  /**
   * @param {TokenType} type
   * @param {number} start
   */
  push(type, start) {
    if (this.pos > start) this.tokens.push({ start, end: this.pos, type });
  }

  /** @param {number} n */
  advance(n = 1) {
    this.pos = Math.min(this.line.length, this.pos + n);
  }

  /** @param {string} chars */
  consumeWhile(chars) {
    const start = this.pos;
    while (!this.done && chars.includes(this.char)) this.advance();
    return this.line.slice(start, this.pos);
  }

  /** Пропустить пробелы. */
  skipSpaces() {
    this.consumeWhile(' \t\r');
  }
}

/**
 * Прочитать остаток строки как блочный комментарий, продолжить на следующей,
 * если он не закрылся.
 *
 * @param {LineScanner} sc
 * @param {{ close: string }} ctx
 * @returns {{ open: boolean }}
 */
export function consumeBlockComment(sc, ctx) {
  const start = sc.pos;
  while (!sc.done) {
    if (sc.startsWith(ctx.close)) {
      sc.advance(ctx.close.length);
      sc.push('comment', start);
      return { open: false };
    }
    sc.advance();
  }
  sc.push('comment', start);
  return { open: true };
}

/**
 * Строка с экранированием. Возвращает `open: true`, если строка не закрылась
 * и продолжается на следующей (многострочные шаблоны).
 *
 * @param {LineScanner} sc
 * @param {string} quote
 * @param {{ multiline?: boolean }} [options]
 */
export function consumeString(sc, quote, options = {}) {
  const start = sc.pos;
  sc.advance(quote.length);
  while (!sc.done) {
    if (sc.char === '\\') {
      sc.advance(2);
      continue;
    }
    if (sc.startsWith(quote)) {
      sc.advance(quote.length);
      sc.push('string', start);
      return { open: false };
    }
    if (!options.multiline && sc.char === '\n') break;
    sc.advance();
  }
  sc.push('string', start);
  return { open: Boolean(options.multiline) };
}

/** Общие помощники: экспортируются через `syntax.api.helpers`. */
export const helpers = {
  TOKEN_TYPES,
  LineScanner,
  escapeHtml,
  sanitizeTokens,
  consumeBlockComment,
  consumeString,
};
