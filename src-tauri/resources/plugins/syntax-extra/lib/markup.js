/**
 * Токенизаторы для веб-разметки и стилей: HTML, XML, CSS.
 *
 * Почему отдельный модуль: у них общая особенность — «вложенные языки».
 * В HTML внутри `<style>` живёт CSS, внутри `<script>` — JS, а в CSS внутри
 * `url()` бывает что угодно. Наивная разметка «по символам» этого не умеет.
 */

/** @typedef {{ start: number; end: number; type: import('../../../../../src/core/plugin/capabilities').SyntaxTokenType }} Token */

/**
 * HTML/XML: теги, атрибуты, значения, комментарии, `<!DOCTYPE>`, сущности.
 *
 * @param {{ xml?: boolean }} [options] `xml` — регистр тегов важен, нет `<!DOCTYPE>`
 */
export function makeMarkupTokenizer(options = {}) {
  /** @typedef {{ mode: 'text'|'tag'|'comment'|'cdata'; closing: boolean }} MarkupState */
  /** @returns {MarkupState} */
  const startState = () => ({ mode: 'text', closing: false });

  /**
   * @param {string} line
   * @param {MarkupState} state
   * @returns {{ tokens: Token[]; state: MarkupState }}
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

    // Продолжение многострочного комментария или CDATA.
    if (s.mode === 'comment') {
      const end = line.indexOf('-->');
      if (end < 0) {
        push(0, n, 'comment');
        return { tokens, state: s };
      }
      push(0, end + 3, 'comment');
      i = end + 3;
      s.mode = 'text';
    }

    // Продолжение открытого тега с предыдущей строки.
    let inTag = s.mode === 'tag';

    while (i < n) {
      if (inTag) {
        const c = line[i];

        // `>` и `/>` закрывают тег — проверяются раньше строк, иначе
        // `>` внутри `<div …>` попал бы в «строку».
        if (c === '>') {
          push(i, i + 1, 'punctuation');
          i++;
          inTag = false;
          s.mode = 'text';
          continue;
        }

        if (c === '/' && line[i + 1] === '>') {
          push(i, i + 2, 'punctuation');
          i += 2;
          inTag = false;
          s.mode = 'text';
          continue;
        }

        if (c === '"' || c === "'") {
          const end = line.indexOf(c, i + 1);
          if (end < 0) {
            // Значение не закрылось: продолжаем на следующей строке.
            push(i, n, 'string');
            return { tokens, state: { ...s, mode: 'tag', closing: s.closing } };
          }
          push(i, end + 1, 'string');
          i = end + 1;
          continue;
        }

        if (c === '=') {
          push(i, i + 1, 'operator');
          i++;
          continue;
        }

        if (c === '/' || c === ' ') {
          i++;
          continue;
        }

        // Имя атрибута.
        if (/[A-Za-z_:@]/.test(c)) {
          const start = i;
          while (i < n && /[A-Za-z0-9_:.@-]/.test(line[i])) i++;
          push(start, i, 'attribute');
          continue;
        }

        i++;
        continue;
      }

      // Вне тега: ищем `<`.
      const c = line[i];

      if (c === '<') {
        // Комментарий.
        if (line.startsWith('<!--', i)) {
          const start = i;
          const end = line.indexOf('-->', i + 4);
          if (end < 0) {
            push(start, n, 'comment');
            return { tokens, state: { ...s, mode: 'comment' } };
          }
          push(start, end + 3, 'comment');
          i = end + 3;
          continue;
        }

        // `<!DOCTYPE …>`, `<![CDATA[`.
        if (line.startsWith('<![CDATA[', i)) {
          const start = i;
          const end = line.indexOf(']]>', i + 9);
          if (end < 0) {
            push(start, n, 'string');
            return { tokens, state: s };
          }
          push(start, end + 3, 'string');
          i = end + 3;
          continue;
        }

        if (line[i + 1] === '!' || line[i + 1] === '?') {
          const start = i;
          const end = line.indexOf('>', i);
          if (end < 0) {
            push(start, n, 'comment');
            return { tokens, state: s };
          }
          push(start, end + 1, 'comment');
          i = end + 1;
          continue;
        }

        // Закрывающий тег `</name>`.
        if (line[i + 1] === '/') {
          push(i, i + 2, 'punctuation');
          i += 2;
          const start = i;
          while (i < n && /[A-Za-z0-9_:.-]/.test(line[i])) i++;
          push(start, i, 'tag');
          s.closing = true;
          inTag = true;
          s.mode = 'tag';
          continue;
        }

        // Открывающий тег `<name`.
        if (/[A-Za-z_]/.test(line[i + 1] ?? '')) {
          push(i, i + 1, 'punctuation');
          i++;
          const start = i;
          while (i < n && /[A-Za-z0-9_:.-]/.test(line[i])) i++;
          push(start, i, 'tag');
          s.closing = false;
          inTag = true;
          s.mode = 'tag';
          continue;
        }
      }

      // Сущность `&amp;`.
      if (c === '&') {
        const match = /^&[#A-Za-z0-9]+;/.exec(line.slice(i));
        if (match) {
          push(i, i + match[0].length, 'constant');
          i += match[0].length;
          continue;
        }
      }

      i++;
    }

    void options;
    return { tokens, state: { ...s, mode: inTag ? 'tag' : 'text', closing: s.closing } };
  }

  return { startState, tokenizeLine };
}

/** Свойства CSS, которые стоит подсветить отдельно от значений. */
const CSS_AT_RULES = new Set([
  '@media', '@import', '@supports', '@font-face', '@keyframes', '@layer',
  '@container', '@page', '@charset', '@namespace', '@property',
]);

/**
 * CSS: селекторы, свойства, значения, `@-правила`, комментарии.
 *
 * @returns {{ startState: () => any; tokenizeLine: (line: string, state: any) => { tokens: Token[]; state: any } }}
 */
export function makeCssTokenizer() {
  /** @returns {{ blockComment: boolean; inBlock: boolean }} */
  const startState = () => ({ blockComment: false, inBlock: false });

  /**
   * @param {string} line
   * @param {{ blockComment: boolean; inBlock: boolean }} state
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

    if (s.blockComment) {
      const end = line.indexOf('*/');
      if (end < 0) {
        push(0, n, 'comment');
        return { tokens, state: s };
      }
      push(0, end + 2, 'comment');
      i = end + 2;
      s.blockComment = false;
    }

    while (i < n) {
      const c = line[i];

      if (c === ' ' || c === '\t' || c === '\r') {
        i++;
        continue;
      }

      // Комментарий.
      if (c === '/' && line[i + 1] === '*') {
        const start = i;
        const end = line.indexOf('*/', i + 2);
        if (end < 0) {
          push(start, n, 'comment');
          s.blockComment = true;
          return { tokens, state: s };
        }
        push(start, end + 2, 'comment');
        i = end + 2;
        continue;
      }

      // `@media`, `@import`.
      if (c === '@') {
        const start = i;
        while (i < n && /[A-Za-z@-]/.test(line[i])) i++;
        const word = line.slice(start, i);
        push(start, i, CSS_AT_RULES.has(word) ? 'keyword' : 'attribute');
        continue;
      }

      // Строка.
      if (c === '"' || c === "'") {
        const start = i;
        const end = line.indexOf(c, i + 1);
        if (end < 0) {
          push(start, n, 'string');
          i = n;
          continue;
        }
        push(start, end + 1, 'string');
        i = end + 1;
        continue;
      }

      // Селектор класса/идентификатора. Внутри блока `#fff` — цвет, а не id.
      if (c === '.' || (c === '#' && !s.inBlock)) {
        const start = i;
        i++;
        while (i < n && /[A-Za-z0-9_-]/.test(line[i])) i++;
        push(start, i, 'tag');
        continue;
      }

      // Цвет `#fff` / `#a1b2c3` внутри блока.
      if (c === '#' && s.inBlock) {
        const start = i;
        i++;
        while (i < n && /[0-9a-fA-F]/.test(line[i])) i++;
        push(start, i, 'number');
        continue;
      }

      // `:` — разделитель свойства и значения. Проверяется раньше псевдокласса:
      // иначе `color:` размечался бы как `:root`.
      if (c === ':' && s.inBlock) {
        push(i, i + 1, 'operator');
        i++;
        continue;
      }

      // `:root`, `:hover`, `::before` — только вне блока.
      if (c === ':') {
        const start = i;
        i++;
        if (line[i] === ':') i++;
        while (i < n && /[A-Za-z0-9_-]/.test(line[i])) i++;
        push(start, i, 'constant');
        continue;
      }

      // `{` — начало блока; `}` — конец.
      if (c === '{') {
        push(i, i + 1, 'punctuation');
        i++;
        s.inBlock = true;
        continue;
      }
      if (c === '}') {
        push(i, i + 1, 'punctuation');
        i++;
        s.inBlock = false;
        continue;
      }

      if (c === ';') {
        push(i, i + 1, 'punctuation');
        i++;
        continue;
      }

      // `!important`.
      if (c === '!' && line.startsWith('!important', i)) {
        push(i, i + 10, 'keyword');
        i += 10;
        continue;
      }

      // Число со единицей: `10px`, `1.5rem`, `100%`.
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(line[i + 1] ?? ''))) {
        const start = i;
        while (i < n && /[0-9.]/.test(line[i])) i++;
        while (i < n && /[A-Za-z%]/.test(line[i])) i++;
        push(start, i, 'number');
        continue;
      }

      // `url(…)`, `calc(…)` и прочие функции.
      if (/[A-Za-z_-]/.test(c)) {
        const start = i;
        while (i < n && /[A-Za-z0-9_-]/.test(line[i])) i++;

        // Внутри блока `слово:` — это свойство.
        if (s.inBlock && line[i] === ':') {
          push(start, i, 'property');
          continue;
        }
        // `url(` — значение.
        if (line[i] === '(') {
          push(start, i, 'function');
          continue;
        }
        push(start, i, s.inBlock ? 'constant' : 'tag');
        continue;
      }

      i++;
    }

    return { tokens, state: s };
  }

  return { startState, tokenizeLine };
}
