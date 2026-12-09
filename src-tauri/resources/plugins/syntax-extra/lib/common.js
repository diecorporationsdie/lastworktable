/**
 * Общие помощники для токенизаторов `syntax-extra`.
 *
 * Каждый язык здесь — построчный токенизатор с состоянием: контракт тот же,
 * что у `syntax-rust` и `syntax-js` (см. `syntax.api`).
 */

/** @typedef {{ start: number; end: number; type: import('../../../../../src/core/plugin/capabilities').SyntaxTokenType }} Token */
/** @typedef {import('../../../../../src/core/plugin/capabilities').SyntaxTokenType} TokenType */

/**
 * Прочитать строку с экранированием.
 *
 * @param {string} line
 * @param {number} from позиция открывающей кавычки
 * @param {string} quote
 * @param {{ multiline?: boolean }} [options]
 * @returns {{ pos: number; open: boolean }}
 */
export function scanString(line, from, quote, options = {}) {
  let i = from + quote.length;
  while (i < line.length) {
    if (line[i] === '\\') {
      i += 2;
      continue;
    }
    if (line.startsWith(quote, i)) return { pos: i + quote.length, open: false };
    if (!options.multiline && line[i] === '\n') break;
    i++;
  }
  return { pos: line.length, open: Boolean(options.multiline) };
}

/**
 * Прочитать блочный комментарий до конца строки или до закрывающей пары.
 *
 * @param {string} line
 * @param {number} from
 * @param {string} close
 * @returns {{ pos: number; open: boolean }}
 */
export function scanBlockComment(line, from, close) {
  const end = line.indexOf(close, from);
  if (end < 0) return { pos: line.length, open: true };
  return { pos: end + close.length, open: false };
}

/**
 * Собрать токены сегмента через другой токенизатор, сдвинув позиции.
 *
 * @param {(line: string) => { tokens: Token[] }} tokenize
 * @param {string} segment
 * @param {number} offset
 * @returns {Token[]}
 */
export function shifted(tokenize, segment, offset) {
  if (!segment) return [];
  return tokenize(segment).tokens.map((t) => ({
    start: t.start + offset,
    end: t.end + offset,
    type: t.type,
  }));
}

/**
 * Набор ключевых слов из массива — с проверкой на регистр.
 * @param {string[]} words
 * @param {boolean} [caseInsensitive]
 */
export function keywordSet(words, caseInsensitive = false) {
  const set = new Set(caseInsensitive ? words.map((w) => w.toLowerCase()) : words);
  /** @param {string} word */
  return (word) => set.has(caseInsensitive ? word.toLowerCase() : word);
}
