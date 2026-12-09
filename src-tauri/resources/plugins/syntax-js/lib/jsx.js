/**
 * JSX/TSX: полноценная разметка тега по частям.
 *
 * ## Почему это отдельный модуль
 *
 * Прежний подход размечал `<div className="x">` одним токеном `tag`. Для
 * подсветки этого хватает, но не для структурного анализа: нельзя понять, где
 * имя тега, где атрибут, где значение, где текст, а где JS-выражение в `{…}`.
 *
 * ## Что размечается
 *
 * ```
 * <Button size="lg" onClick={() => go()} disabled>
 *  ^tag   ^attr  ^op ^string    ^attr ^op ^punct ^punct ^attr
 * ```
 *
 * - имя открывающего и закрывающего тега (`tag`);
 * - имена атрибутов (`attribute`);
 * - строковые значения (`string`);
 * - `{…}`-выражения: внутри — обычная JS-токенизация;
 * - JSX-комментарии `{/* … *\/}`;
 * - фрагменты `<>…</>`.
 *
 * ## Модель состояния
 *
 * Четыре режима, и переходы между ними — главное в этом файле:
 *
 * ```
 *   js ──"<div>"──▶ jsxText ──"{…}"──▶ jsxExpr
 *    ▲                │  ▲               │
 *    │                │  └──"}"──────────┘
 *    │                └──"<span>"──▶ jsxTag
 *    │                                  │
 *    └────────"</div>" / "/>"───────────┘
 * ```
 *
 * `js` — обычный JS до первого JSX-элемента. После **закрывающего** тега мы
 * возвращаемся в `js`, а не в `jsxText`: `<div>…</div>` — это выражение внутри
 * JS, и после него снова идёт код.
 *
 * Состояние переживает конец строки: тег и выражение могут занимать несколько
 * строк.
 */

/** @typedef {{ start: number; end: number; type: import('../../../../../src/core/plugin/capabilities').SyntaxTokenType }} Token */
/**
 * @typedef {Object} JsxState
 * @property {'js'|'jsxText'|'jsxTag'|'jsxExpr'} mode
 * @property {number} exprDepth глубина `{` внутри выражения
 * @property {string} quote открытая кавычка в значении атрибута
 * @property {boolean} closingTag `true` — сейчас закрывающий тег `</…>`
 * @property {boolean} tagNamePending `true` — следующий идентификатор это имя тега
 */

/** @returns {JsxState} */
export function startJsxState() {
  return { mode: 'js', exprDepth: 0, quote: '', closingTag: false, tagNamePending: false };
}

/**
 * Разметить строку JSX-файла.
 *
 * @param {string} line
 * @param {JsxState} state
 * @param {(segment: string) => { tokens: Token[] }} jsTokenize
 *   токенизатор JS: используется для кода до первого `<` и для `{…}`
 * @returns {{ tokens: Token[]; state: JsxState }}
 */
export function tokenizeJsxLine(line, state, jsTokenize) {
  /** @type {Token[]} */
  const tokens = [];
  const n = line.length;
  const s = { ...startJsxState(), ...state };
  let i = 0;

  /** @param {number} start @param {number} end @param {import('../../../../../src/core/plugin/capabilities').SyntaxTokenType} type */
  const push = (start, end, type) => {
    if (end > start) tokens.push({ start, end, type });
  };

  /** @param {string} segment @param {number} offset */
  const pushJs = (segment, offset) => {
    if (!segment) return;
    for (const token of jsTokenize(segment).tokens) {
      tokens.push({ start: token.start + offset, end: token.end + offset, type: token.type });
    }
  };

  // --- продолжение многострочного выражения `{…}` -------------------------

  if (s.mode === 'jsxExpr') {
    const result = scanExpression(line, 0, s.exprDepth, jsTokenize);
    tokens.push(...result.tokens);
    i = result.pos;
    s.exprDepth = result.depth;
    if (result.depth > 0) {
      return { tokens, state: { ...s, mode: 'jsxExpr' } };
    }
    // Выражение закрылось: мы снова среди детей тега.
    s.mode = 'jsxText';
  }

  // --- продолжение значения атрибута в кавычках --------------------------

  if (s.quote) {
    const end = line.indexOf(s.quote, i);
    if (end < 0) {
      push(i, n, 'string');
      return { tokens, state: s };
    }
    push(i, end + 1, 'string');
    i = end + 1;
    s.quote = '';
  }

  while (i < n) {
    // =====================================================================
    // Обычный JS до первого JSX-элемента
    // =====================================================================
    if (s.mode === 'js') {
      const jsxAt = findJsxStart(line, i);
      if (jsxAt < 0) {
        pushJs(line.slice(i), i);
        i = n;
        break;
      }

      pushJs(line.slice(i, jsxAt), i);
      i = jsxAt;

      // `<` открывает тег.
      push(i, i + 1, 'punctuation');
      i++;
      s.mode = 'jsxTag';
      s.closingTag = false;
      s.tagNamePending = true;
      if (line[i] === '/') {
        push(i, i + 1, 'punctuation');
        i++;
        s.closingTag = true;
      }
      continue;
    }

    // =====================================================================
    // Внутри тега: имя, атрибуты, значения
    // =====================================================================
    if (s.mode === 'jsxTag') {
      const c = line[i];

      if (c === ' ' || c === '\t' || c === '\r') {
        i++;
        continue;
      }

      // Конец тега.
      if (c === '>') {
        push(i, i + 1, 'punctuation');
        i++;
        // Закрывающий тег возвращает в JS-код; открывающий — в детей.
        s.mode = s.closingTag ? 'js' : 'jsxText';
        s.closingTag = false;
        continue;
      }

      // Самозакрывающийся тег.
      if (c === '/' && line[i + 1] === '>') {
        push(i, i + 2, 'punctuation');
        i += 2;
        s.mode = 'js';
        s.closingTag = false;
        continue;
      }

      // Значение атрибута в кавычках.
      if (c === '"' || c === "'") {
        const end = line.indexOf(c, i + 1);
        if (end < 0) {
          push(i, n, 'string');
          s.quote = c;
          return { tokens, state: s };
        }
        push(i, end + 1, 'string');
        i = end + 1;
        continue;
      }

      // Выражение как значение атрибута: `onClick={…}`.
      if (c === '{') {
        push(i, i + 1, 'punctuation');
        const result = scanExpression(line, i + 1, 1, jsTokenize);
        tokens.push(...result.tokens);
        i = result.pos;
        if (result.depth > 0) {
          return { tokens, state: { ...s, mode: 'jsxExpr', exprDepth: result.depth } };
        }
        continue;
      }

      // `=` между атрибутом и значением.
      if (c === '=') {
        push(i, i + 1, 'operator');
        i++;
        continue;
      }

      // Имя атрибута. Допускаем `-` и `:` (`aria-label`, `xlink:href`).
      // Первый идентификатор после `<` — имя тега, остальные — атрибуты.
      if (/[A-Za-z_$@]/.test(c)) {
        const start = i;
        while (i < n && /[A-Za-z0-9_$:.\-@]/.test(line[i])) i++;
        push(start, i, s.tagNamePending ? 'tag' : 'attribute');
        s.tagNamePending = false;
        continue;
      }

      // Неизвестный символ внутри тега: прогресс обязателен.
      i++;
      continue;
    }

    // =====================================================================
    // JSX-текст между тегами
    // =====================================================================
    if (s.mode === 'jsxText') {
      const c = line[i];

      // Комментарий `{/* … */}`.
      if (c === '{' && line.startsWith('{/*', i)) {
        const start = i;
        const close = line.indexOf('*/}', i + 3);
        if (close < 0) {
          push(start, n, 'comment');
          return { tokens, state: s };
        }
        push(start, close + 3, 'comment');
        i = close + 3;
        continue;
      }

      // Выражение в детях: `<div>{value}</div>`.
      if (c === '{') {
        push(i, i + 1, 'punctuation');
        const result = scanExpression(line, i + 1, 1, jsTokenize);
        tokens.push(...result.tokens);
        i = result.pos;
        if (result.depth > 0) {
          return { tokens, state: { ...s, mode: 'jsxExpr', exprDepth: result.depth } };
        }
        continue;
      }

      // Фрагмент `<>`.
      if (c === '<' && line[i + 1] === '>') {
        push(i, i + 2, 'punctuation');
        i += 2;
        continue;
      }

      // Начало тега.
      if (c === '<') {
        push(i, i + 1, 'punctuation');
        i++;
        s.mode = 'jsxTag';
        s.closingTag = false;
        s.tagNamePending = true;
        if (line[i] === '/') {
          push(i, i + 1, 'punctuation');
          i++;
          s.closingTag = true;
        }
        continue;
      }

      // Обычный текст: не токенизируем, он должен выглядеть как текст.
      i++;
      continue;
    }
  }

  return { tokens, state: s };
}

/**
 * Найти начало JSX-элемента в JS-коде.
 *
 * Отсекает сравнения (`a < b`) и дженерики (`Array<T>`): перед `<` не должно
 * быть идентификатора вплотную, а после — должен идти идентификатор, `/` или `>`.
 *
 * @param {string} line
 * @param {number} from
 * @returns {number} индекс `<` или `-1`
 */
export function findJsxStart(line, from) {
  for (let i = from; i < line.length; i++) {
    if (line[i] !== '<') continue;
    if (!looksLikeJsxStart(line, i)) continue;
    return i;
  }
  return -1;
}

/**
 * Похоже ли `<` на начало JSX-тега.
 * @param {string} line
 * @param {number} i
 */
export function looksLikeJsxStart(line, i) {
  const next = line[i + 1] ?? '';
  if (next === '>' || next === '/') return true;
  if (!/[A-Za-z_$]/.test(next)) return false;
  // `a<b` и `fn<T>` — сравнение/дженерик, а не тег.
  const before = line[i - 1] ?? '';
  return !/[A-Za-z0-9_$)\]]/.test(before);
}

/**
 * Просканировать JS-выражение внутри `{…}`.
 *
 * Возвращает токены JS (с пересчётом позиций) и оставшуюся глубину: `0` —
 * выражение закрылось, `>0` — продолжается на следующей строке.
 *
 * @param {string} line
 * @param {number} from позиция сразу после `{`
 * @param {number} initialDepth
 * @param {(segment: string) => { tokens: Token[] }} jsTokenize
 */
export function scanExpression(line, from, initialDepth, jsTokenize) {
  let depth = initialDepth;
  let i = from;
  let quote = '';
  let inTemplate = false;

  while (i < line.length) {
    const c = line[i];

    if (quote) {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === quote) quote = '';
      i++;
      continue;
    }

    if (inTemplate) {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') inTemplate = false;
      i++;
      continue;
    }

    if (c === '"' || c === "'") {
      quote = c;
      i++;
      continue;
    }
    if (c === '`') {
      inTemplate = true;
      i++;
      continue;
    }

    if (c === '{') {
      depth++;
      i++;
      continue;
    }

    if (c === '}') {
      depth--;
      i++;
      if (depth === 0) {
        return { tokens: tokenizeSegment(line, from, i - 1, jsTokenize), pos: i, depth: 0 };
      }
      continue;
    }

    i++;
  }

  return { tokens: tokenizeSegment(line, from, line.length, jsTokenize), pos: line.length, depth };
}

/**
 * Токенизировать сегмент строки как JS, сдвинув позиции.
 *
 * @param {string} line
 * @param {number} from
 * @param {number} to
 * @param {(segment: string) => { tokens: Token[] }} jsTokenize
 */
function tokenizeSegment(line, from, to, jsTokenize) {
  const segment = line.slice(from, to);
  if (!segment) return [];
  return jsTokenize(segment).tokens.map((t) => ({
    start: t.start + from,
    end: t.end + from,
    type: t.type,
  }));
}
