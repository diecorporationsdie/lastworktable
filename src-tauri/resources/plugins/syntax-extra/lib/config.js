/**
 * Токенизаторы для конфигурационных форматов: YAML, TOML, INI, `.env`, diff.
 *
 * Общая особенность: это «данные, записанные текстом». Здесь важен не вызов
 * функций, а структура — ключи, секции, значения, типы. Поэтому разметка
 * отличается от языков программирования.
 */

/** @typedef {{ start: number; end: number; type: import('../../../../../src/core/plugin/capabilities').SyntaxTokenType }} Token */

/**
 * YAML: ключи, значения, якоря, теги, многострочные блоки.
 *
 * @returns {{ startState: () => any; tokenizeLine: (line: string, state: any) => { tokens: Token[]; state: any } }}
 */
export function makeYamlTokenizer() {
  /** @returns {{ block: number | null }} */
  const startState = () => ({ block: null });

  /**
   * @param {string} line
   * @param {{ block: number | null }} state
   */
  function tokenizeLine(line, state) {
    /** @type {Token[]} */
    const tokens = [];
    const n = line.length;
    const s = { ...startState(), ...state };

    /** @param {number} start @param {number} end @param {import('../../../../../src/core/plugin/capabilities').SyntaxTokenType} type */
    const push = (start, end, type) => {
      if (end > start) tokens.push({ start, end, type });
    };

    // Блочный скаляр `|` / `>`: всё, что с отступом больше — строка.
    if (s.block !== null) {
      const indent = line.length - line.trimStart().length;
      if (line.trim() === '' || indent > s.block) {
        push(0, n, 'string');
        return { tokens, state: s };
      }
      s.block = null;
    }

    let i = 0;

    // Комментарий в начале строки.
    const trimmedStart = line.length - line.trimStart().length;
    if (line[trimmedStart] === '#') {
      push(trimmedStart, n, 'comment');
      return { tokens, state: s };
    }

    // `---` / `...` — разделители документов.
    if (/^(---|\.\.\.)\s*$/.test(line)) {
      push(trimmedStart, n, 'keyword');
      return { tokens, state: s };
    }

    // Элемент списка `- `.
    if (line[trimmedStart] === '-' && (line[trimmedStart + 1] === ' ' || trimmedStart + 1 === n)) {
      push(trimmedStart, trimmedStart + 1, 'punctuation');
      i = trimmedStart + 1;
    } else {
      i = trimmedStart;
    }

    // Ключ до `:`.
    const keyMatch = /^([A-Za-z0-9_.$"\-\u00C0-\uFFFF][^:\n]*?)\s*:(\s|$)/.exec(line.slice(i));
    if (keyMatch) {
      push(i, i + keyMatch[1].length, 'property');
      i += keyMatch[1].length;
      push(i, i + 1, 'punctuation');
      i++;
    }

    // Остаток строки — значение.
    while (i < n) {
      const c = line[i];

      if (c === ' ' || c === '\t') {
        i++;
        continue;
      }

      // Комментарий после значения.
      if (c === '#' && (i === 0 || line[i - 1] === ' ')) {
        push(i, n, 'comment');
        i = n;
        break;
      }

      // Строка.
      if (c === '"' || c === "'") {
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
        continue;
      }

      // Якорь и тег: `&anchor`, `*alias`, `!!str`.
      if (c === '&' || c === '*' || c === '!') {
        const start = i;
        i++;
        while (i < n && /[A-Za-z0-9_!-]/.test(line[i])) i++;
        push(start, i, 'attribute');
        continue;
      }

      // Блочный скаляр.
      if ((c === '|' || c === '>') && /^\s*[|>][+-]?\s*$/.test(line.slice(i))) {
        push(i, n, 'operator');
        s.block = line.length - line.trimStart().length;
        i = n;
        break;
      }

      // Логические значения и null.
      if (/^[A-Za-z]/.test(line.slice(i))) {
        const word = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(line.slice(i));
        if (word) {
          const text = word[0];
          const isLiteral = /^(true|false|null|yes|no|on|off|True|False|Null|Yes|No)$/.test(text);
          push(i, i + text.length, isLiteral ? 'constant' : 'variable');
          i += text.length;
          continue;
        }
      }

      // Число.
      if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(line[i + 1] ?? ''))) {
        const start = i;
        i++;
        while (i < n && /[0-9_.eE+-]/.test(line[i])) i++;
        push(start, i, 'number');
        continue;
      }

      i++;
    }

    return { tokens, state: s };
  }

  return { startState, tokenizeLine };
}

/**
 * TOML: `[section]`, `key = value`, строки, даты, массивы.
 *
 * @returns {{ startState: () => any; tokenizeLine: (line: string, state: any) => { tokens: Token[]; state: any } }}
 */
export function makeTomlTokenizer() {
  /** @returns {{ multiline: string | null }} */
  const startState = () => ({ multiline: null });

  /**
   * @param {string} line
   * @param {{ multiline: string | null }} state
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

    // Продолжение многострочной строки.
    if (s.multiline) {
      const close = line.indexOf(s.multiline);
      if (close < 0) {
        push(0, n, 'string');
        return { tokens, state: s };
      }
      push(0, close + 3, 'string');
      i = close + 3;
      s.multiline = null;
    }

    while (i < n) {
      const c = line[i];

      if (c === ' ' || c === '\t' || c === '\r') {
        i++;
        continue;
      }

      if (c === '#') {
        push(i, n, 'comment');
        i = n;
        break;
      }

      // `[table]` / `[[array]]`.
      if (c === '[') {
        const start = i;
        const isArray = line[i + 1] === '[';
        const close = line.indexOf(isArray ? ']]' : ']', i + (isArray ? 2 : 1));
        if (close < 0) {
          push(start, n, 'attribute');
          i = n;
          break;
        }
        push(start, close + (isArray ? 2 : 1), 'attribute');
        i = close + (isArray ? 2 : 1);
        continue;
      }

      // Многострочная строка.
      if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
        const quote = line.slice(i, i + 3);
        const start = i;
        const end = line.indexOf(quote, i + 3);
        if (end < 0) {
          push(start, n, 'string');
          s.multiline = quote;
          return { tokens, state: s };
        }
        push(start, end + 3, 'string');
        i = end + 3;
        continue;
      }

      // Обычная строка.
      if (c === '"' || c === "'") {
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
        continue;
      }

      // `=`.
      if (c === '=') {
        push(i, i + 1, 'operator');
        i++;
        continue;
      }

      // Ключ.
      if (/[A-Za-z0-9_\-"]/.test(c)) {
        const start = i;
        if (c === '"' || c === "'") {
          i++;
          while (i < n && line[i] !== c) i++;
          i++;
        } else {
          while (i < n && /[A-Za-z0-9_\-.]/.test(line[i])) i++;
        }
        // Ключ — то, что стоит до `=`.
        const rest = line.slice(i).trimStart();
        push(start, i, rest.startsWith('=') ? 'property' : 'variable');
        continue;
      }

      // Дата/время.
      if (/[0-9]/.test(c)) {
        const start = i;
        while (i < n && /[0-9T:.Z+-]/.test(line[i])) i++;
        const text = line.slice(start, i);
        push(start, i, /^\d{4}-\d{2}-\d{2}/.test(text) ? 'constant' : 'number');
        continue;
      }

      // `true` / `false`.
      if (/^[A-Za-z]/.test(c)) {
        const word = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(line.slice(i));
        if (word) {
          const isLiteral = /^(true|false)$/.test(word[0]);
          push(i, i + word[0].length, isLiteral ? 'constant' : 'variable');
          i += word[0].length;
          continue;
        }
      }

      i++;
    }

    return { tokens, state: s };
  }

  return { startState, tokenizeLine };
}

/**
 * INI и `.env`: секции, ключи, значения, комментарии.
 *
 * @returns {{ startState: () => any; tokenizeLine: (line: string, state: any) => { tokens: Token[]; state: any } }}
 */
export function makeIniTokenizer() {
  /** @returns {Record<string, never>} */
  const startState = () => ({});

  /**
   * @param {string} line
   */
  function tokenizeLine(line) {
    /** @type {Token[]} */
    const tokens = [];
    const n = line.length;
    const trimmed = line.trimStart();
    const start = line.length - trimmed.length;

    if (trimmed === '') return { tokens, state: {} };

    // Комментарий.
    if (trimmed[0] === '#' || trimmed[0] === ';') {
      tokens.push({ start, end: n, type: 'comment' });
      return { tokens, state: {} };
    }

    // `[section]`.
    if (trimmed[0] === '[') {
      const close = line.indexOf(']', start);
      tokens.push({
        start,
        end: close < 0 ? n : close + 1,
        type: 'attribute',
      });
      return { tokens, state: {} };
    }

    // `KEY=value` или `KEY: value`.
    const sep = trimmed.search(/[=:]/);
    if (sep > 0) {
      const keyEnd = start + sep;
      tokens.push({ start, end: keyEnd, type: 'property' });
      tokens.push({ start: keyEnd, end: keyEnd + 1, type: 'operator' });

      let i = keyEnd + 1;
      while (i < n && (line[i] === ' ' || line[i] === '\t')) i++;
      if (i < n) {
        // Значение: строка, число или литерал.
        const value = line.slice(i);
        /** @type {import('../../../../../src/core/plugin/capabilities').SyntaxTokenType} */
        let type = 'variable';
        if (/^["']/.test(value)) type = 'string';
        else if (/^-?[0-9.]/.test(value)) type = 'number';
        else if (/^(true|false|null|yes|no)$/i.test(value.trim())) type = 'constant';
        tokens.push({ start: i, end: n, type });
      }
    }

    return { tokens, state: {} };
  }

  return { startState, tokenizeLine };
}

/**
 * Diff: добавленные и удалённые строки, заголовки файлов, хунки.
 *
 * @returns {{ startState: () => any; tokenizeLine: (line: string, state: any) => { tokens: Token[]; state: any } }}
 */
export function makeDiffTokenizer() {
  /** @returns {Record<string, never>} */
  const startState = () => ({});

  /**
   * @param {string} line
   */
  function tokenizeLine(line) {
    /** @type {Token[]} */
    const tokens = [];
    const n = line.length;
    if (n === 0) return { tokens, state: {} };

    // Заголовки файлов.
    if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('+++') || line.startsWith('---')) {
      tokens.push({ start: 0, end: n, type: 'keyword' });
      return { tokens, state: {} };
    }

    // Хунки `@@ -1,3 +1,4 @@`.
    if (line.startsWith('@@')) {
      tokens.push({ start: 0, end: n, type: 'attribute' });
      return { tokens, state: {} };
    }

    // Добавленные строки.
    if (line.startsWith('+')) {
      tokens.push({ start: 0, end: n, type: 'string' });
      return { tokens, state: {} };
    }

    // Удалённые строки.
    if (line.startsWith('-')) {
      tokens.push({ start: 0, end: n, type: 'invalid' });
      return { tokens, state: {} };
    }

    // Контекст.
    tokens.push({ start: 0, end: n, type: 'comment' });
    return { tokens, state: {} };
  }

  return { startState, tokenizeLine };
}
