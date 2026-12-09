/**
 * Универсальный токенизатор для языков «C-подобного» семейства и скриптов.
 *
 * Почему фабрика, а не десять почти одинаковых классов: у Go, Java, C#, C++,
 * Kotlin, Swift, PHP, Python и Shell отличается **только набор ключевых слов
 * и синтаксис комментариев**. Дублировать разбор строк и чисел десять раз —
 * значит десять раз ошибиться.
 *
 * Различия, которые параметризуются:
 *
 * - `lineComment` — `//`, `#`, `--`;
 * - `blockComment` — `['/*', '*\/']` или отсутствует;
 * - `keywords`, `types`, `literals` — наборы слов;
 * - `caseInsensitive` — SQL, где `SELECT` и `select` равны;
 * - `tripleQuoted` — Python, где `"""…"""` занимает много строк.
 */

/** @typedef {{ start: number; end: number; type: import('../../../../../src/core/plugin/capabilities').SyntaxTokenType }} Token */
/** @typedef {import('../../../../../src/core/plugin/capabilities').SyntaxTokenType} TokenType */

/**
 * @typedef {Object} LanguageSpec
 * @property {string} [lineComment]
 * @property {[string, string]} [blockComment]
 * @property {string[]} [keywords]
 * @property {string[]} [types]
 * @property {string[]} [literals]
 * @property {boolean} [caseInsensitive]
 * @property {boolean} [tripleQuoted] многострочные `"""…"""`
 * @property {boolean} [hashString] `#` начинает строку (Shell, Python)
 * @property {boolean} [noStrings] кавычки не строки (например, в `.env`)
 */

/**
 * Создать токенизатор по описанию языка.
 *
 * @param {LanguageSpec} spec
 */
export function makeLanguageTokenizer(spec) {
  /** @param {string} w */
  const norm = (w) => (spec.caseInsensitive ? w.toLowerCase() : w);
  const keywords = new Set((spec.keywords ?? []).map(norm));
  const types = new Set((spec.types ?? []).map(norm));
  const literals = new Set((spec.literals ?? []).map(norm));

  /**
   * @typedef {Object} State
   * @property {boolean} blockComment
   * @property {string} quote открытая кавычка многострочной строки
   */

  /** @returns {State} */
  const startState = () => ({ blockComment: false, quote: '' });

  /**
   * @param {string} line
   * @param {State} state
   * @returns {{ tokens: Token[]; state: State }}
   */
  function tokenizeLine(line, state) {
    /** @type {Token[]} */
    const tokens = [];
    const n = line.length;
    const s = { ...startState(), ...state };
    let i = 0;

    /** @param {number} start @param {number} end @param {import('../../../../../src/core/plugin/capabilities').SyntaxTokenType} type */
    const push = (start, end, type) => {
      if (end > start) tokens.push({ start, end, type });
    };

    // Продолжение многострочной строки (`"""…"""`).
    if (s.quote) {
      const close = line.indexOf(s.quote);
      if (close < 0) {
        push(0, n, 'string');
        return { tokens, state: s };
      }
      push(0, close + s.quote.length, 'string');
      i = close + s.quote.length;
      s.quote = '';
    }

    // Продолжение блочного комментария.
    if (s.blockComment) {
      const close = spec.blockComment?.[1] ?? '*/';
      const end = line.indexOf(close);
      if (end < 0) {
        push(0, n, 'comment');
        return { tokens, state: s };
      }
      push(0, end + close.length, 'comment');
      i = end + close.length;
      s.blockComment = false;
    }

    let prevWord = '';
    let prevType = '';

    while (i < n) {
      const c = line[i];

      if (c === ' ' || c === '\t' || c === '\r') {
        i++;
        continue;
      }

      // Строчный комментарий.
      if (spec.lineComment && line.startsWith(spec.lineComment, i)) {
        push(i, n, 'comment');
        i = n;
        break;
      }

      // Блочный комментарий.
      if (spec.blockComment && line.startsWith(spec.blockComment[0], i)) {
        const start = i;
        const end = line.indexOf(spec.blockComment[1], i + spec.blockComment[0].length);
        if (end < 0) {
          push(start, n, 'comment');
          s.blockComment = true;
          return { tokens, state: s };
        }
        push(start, end + spec.blockComment[1].length, 'comment');
        i = end + spec.blockComment[1].length;
        continue;
      }

      // Многострочная строка `"""` / `'''`.
      if (spec.tripleQuoted && (line.startsWith('"""', i) || line.startsWith("'''", i))) {
        const quote = line.slice(i, i + 3);
        const start = i;
        const end = line.indexOf(quote, i + 3);
        if (end < 0) {
          push(start, n, 'string');
          s.quote = quote;
          return { tokens, state: s };
        }
        push(start, end + 3, 'string');
        i = end + 3;
        continue;
      }

      // `#`-строка (Shell, Python, YAML).
      if (spec.hashString && c === '#') {
        push(i, n, 'comment');
        i = n;
        break;
      }

      // Обычная строка.
      if (!spec.noStrings && (c === '"' || c === "'" || c === '`')) {
        const start = i;
        let j = i + 1;
        while (j < n) {
          if (line[j] === '\\') {
            j += 2;
            continue;
          }
          if (line[j] === c) {
            j++;
            break;
          }
          j++;
        }
        push(start, j, 'string');
        i = j;
        prevType = 'string';
        prevWord = '';
        continue;
      }

      // Число.
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(line[i + 1] ?? ''))) {
        const start = i;
        if (c === '0' && /[xXbBoO]/.test(line[i + 1] ?? '')) {
          i += 2;
          while (i < n && /[0-9a-fA-F_]/.test(line[i])) i++;
        } else {
          while (i < n && /[0-9_.]/.test(line[i])) i++;
          if (/[eE]/.test(line[i] ?? '') && /[0-9+-]/.test(line[i + 1] ?? '')) {
            i += 2;
            while (i < n && /[0-9]/.test(line[i])) i++;
          }
        }
        while (i < n && /[A-Za-z]/.test(line[i])) i++;
        push(start, i, 'number');
        prevType = 'number';
        prevWord = '';
        continue;
      }

      // Идентификатор или ключевое слово.
      if (/[A-Za-z_$\u00C0-\uFFFF]/.test(c)) {
        const start = i;
        while (i < n && /[A-Za-z0-9_$\u00C0-\uFFFF]/.test(line[i])) i++;
        const word = line.slice(start, i);
        const key = norm(word);

        /** @type {import('../../../../../src/core/plugin/capabilities').SyntaxTokenType} */
        let type;
        if (keywords.has(key)) type = 'keyword';
        else if (types.has(key)) type = 'type';
        else if (literals.has(key)) type = 'constant';
        // `name(` — вызов.
        else if (line[i] === '(') type = 'function';
        // `x.field` — поле.
        else if (prevType === 'operator' && prevWord === '.') type = 'property';
        else if (/^[A-Z]/.test(word) && spec.caseInsensitive !== true) type = 'type';
        else type = 'variable';

        push(start, i, type);
        prevType = type;
        prevWord = word;
        continue;
      }

      // Операторы.
      if ('+-*/%=<>!&|^~?:.'.includes(c)) {
        const start = i;
        i++;
        // `==`, `!=`, `->`, `=>`, `::`, `+=` — одним токеном.
        if (i < n && '=<>|&+-*/'.includes(line[i])) i++;
        push(start, i, 'operator');
        prevType = 'operator';
        prevWord = line.slice(start, i);
        continue;
      }

      // Пунктуация.
      if ('(){}[];,'.includes(c)) {
        push(i, i + 1, 'punctuation');
        i++;
        prevType = 'punctuation';
        prevWord = c;
        continue;
      }

      i++;
    }

    return { tokens, state: s };
  }

  return { startState, tokenizeLine };
}
