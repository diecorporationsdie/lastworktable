/**
 * Rust: построчный токенизатор с состоянием.
 *
 * Контракт `syntax.api` (см. плагин `syntax`):
 *
 * ```js
 * {
 *   id, name, extensions, filenames,
 *   startState(): S
 *   tokenizeLine(line, state, lineIndex): { tokens: [{start,end,type}], state: S }
 * }
 * ```
 *
 * Позиции токенов — **относительно начала строки**. Состояние — обычный
 * объект: сессия сравнивает его, чтобы не пересчитывать файл целиком.
 *
 * Что здесь важно и почему это не «регулярки по строкам»:
 *
 * - **Вложенные блочные комментарии.** Rust разрешает комментарий внутри
 *   комментария, и наивная регулярка закрывает внешний на первом же
 *   закрывающем токене. Здесь глубина считается явно.
 * - **Сырые строки** `r#"…"#` могут содержать кавычки и переносы строк;
 *   их глубина зависит от числа `#`.
 * - **Символ против лайфтайма.** `'a'` — символ, `'a` — лайфтайм,
 *   `'\n'` — escape-символ. Отличить их можно только по следующему символу.
 * - **Обычные строки в Rust многострочные.** Перенос строки внутри `"…"`
 *   не ошибка, поэтому состояние обязано пережить конец строки.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */
/** @typedef {import('../../../../src/core/plugin/capabilities').SyntaxApi} SyntaxApi */
/** @typedef {{ start: number; end: number; type: import('../../../../src/core/plugin/capabilities').SyntaxTokenType }} Token */
/** @typedef {{ block: number; raw: number | null; str: boolean; byte: boolean }} RustState */

const KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
  'extern', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move',
  'mut', 'pub', 'ref', 'return', 'static', 'struct', 'super', 'trait', 'type', 'unsafe',
  'use', 'where', 'while', 'yield', 'union', 'macro', 'macro_rules', 'try', 'become',
  'box', 'do', 'final', 'override', 'priv', 'typeof', 'unsized', 'virtual', 'abstract',
]);

/** Примитивные типы: подсвечиваются как типы, а не как ключевые слова. */
const PRIMITIVE_TYPES = new Set([
  'i8', 'i16', 'i32', 'i64', 'i128', 'isize',
  'u8', 'u16', 'u32', 'u64', 'u128', 'usize',
  'f32', 'f64', 'bool', 'char', 'str', 'String', 'Self',
]);

/** Литералы-константы: `true`/`false` и варианты стандартных enum. */
const CONSTANTS = new Set(['true', 'false', 'None', 'Some', 'Ok', 'Err']);

/** Ключевые слова, после которых идёт имя типа или функции. */
const FN_CONTEXT = new Set(['fn']);
const TYPE_CONTEXT = new Set(['struct', 'enum', 'trait', 'type', 'impl', 'union']);

const OPERATORS = new Set([
  '+', '-', '*', '/', '%', '^', '!', '&', '|', '=', '<', '>', '@', '.', '?', '~', ':',
]);

const IDENT_START = /[A-Za-z_]/;
const IDENT_PART = /[A-Za-z0-9_]/;
const DIGIT = /[0-9]/;

/** @returns {RustState} */
function startState() {
  return { block: 0, raw: null, str: false, byte: false };
}

/**
 * @param {string} line
 * @param {RustState} state
 * @returns {{ tokens: Token[]; state: RustState }}
 */
function tokenizeLine(line, state) {
  /** @type {Token[]} */
  const tokens = [];
  const n = line.length;
  let i = 0;
  // `const`: сам объект не переприсваивается, меняются только его поля.
  const s = { ...startState(), ...state };

  /** @param {number} start @param {import('../../../../src/core/plugin/capabilities').SyntaxTokenType} type */
  const push = (start, type) => {
    if (i > start) tokens.push({ start, end: i, type });
  };

  // --- продолжение конструкций с предыдущих строк -------------------------

  // Блочный комментарий: Rust допускает вложенность.
  if (s.block > 0) {
    const start = 0;
    let depth = s.block;
    while (i < n) {
      if (line.startsWith('/*', i)) {
        depth++;
        i += 2;
        continue;
      }
      if (line.startsWith('*/', i)) {
        depth--;
        i += 2;
        if (depth === 0) break;
        continue;
      }
      i++;
    }
    push(start, 'comment');
    s.block = depth;
    if (depth > 0) return { tokens, state: s };
  }

  // Сырая строка `r###"…"###`.
  if (s.raw !== null) {
    const start = i;
    const closing = `"${'#'.repeat(s.raw)}`;
    const end = line.indexOf(closing, i);
    if (end < 0) {
      i = n;
      push(start, 'string');
      return { tokens, state: s };
    }
    i = end + closing.length;
    push(start, 'string');
    s.raw = null;
  }

  // Обычная строка, начатая на предыдущей строке.
  if (s.str) {
    const start = i;
    while (i < n) {
      if (line[i] === '\\') {
        i += 2;
        continue;
      }
      if (line[i] === '"') {
        i++;
        s.str = false;
        break;
      }
      i++;
    }
    push(start, 'string');
    if (s.str) return { tokens, state: s };
  }

  // --- основная строка ----------------------------------------------------

  /** Последний значимый токен: нужен, чтобы отличить `::`-путь от поля. */
  let prevSignificant = '';
  let prevWord = '';

  while (i < n) {
    const c = line[i];

    // Пробелы не токенизируются: подсветка идёт по тексту, а не по пробелам.
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }

    // Комментарии.
    if (c === '/' && line[i + 1] === '/') {
      const start = i;
      i = n;
      push(start, 'comment');
      break;
    }
    if (c === '/' && line[i + 1] === '*') {
      const start = i;
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (line.startsWith('/*', i)) {
          depth++;
          i += 2;
          continue;
        }
        if (line.startsWith('*/', i)) {
          depth--;
          i += 2;
          continue;
        }
        i++;
      }
      push(start, 'comment');
      s.block = depth;
      if (depth > 0) return { tokens, state: s };
      continue;
    }

    // Сырые строки: r"…", r#"…"#, br"…", b"…", c"…".
    if (c === 'r' || (c === 'b' && line[i + 1] === 'r')) {
      const start = i;
      let j = c === 'b' ? i + 2 : i + 1;
      let hashes = 0;
      while (line[j] === '#') {
        hashes++;
        j++;
      }
      if (line[j] === '"') {
        const closing = `"${'#'.repeat(hashes)}`;
        const end = line.indexOf(closing, j + 1);
        if (end < 0) {
          i = n;
          push(start, 'string');
          s.raw = hashes;
          return { tokens, state: s };
        }
        i = end + closing.length;
        push(start, 'string');
        prevSignificant = 'string';
        continue;
      }
      // Это не сырая строка, а идентификатор — проваливаемся в общий разбор.
      i = start;
    }

    // Байтовые строки `b"…"` и C-строки `c"…"`.
    if ((c === 'b' || c === 'c') && line[i + 1] === '"') {
      const start = i;
      i += 2;
      let closed = false;
      while (i < n) {
        if (line[i] === '\\') {
          i += 2;
          continue;
        }
        if (line[i] === '"') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      push(start, 'string');
      s.str = !closed;
      if (!closed) return { tokens, state: s };
      continue;
    }

    // Обычная строка.
    if (c === '"') {
      const start = i;
      i++;
      let closed = false;
      while (i < n) {
        if (line[i] === '\\') {
          i += 2;
          continue;
        }
        if (line[i] === '"') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      push(start, 'string');
      s.str = !closed;
      if (!closed) return { tokens, state: s };
      prevSignificant = 'string';
      continue;
    }

    // Символ, байтовый символ или лайфтайм.
    if (c === "'") {
      const start = i;
      const next = line[i + 1] ?? '';
      // `'\n'`, `'\''`, `'\u{1F600}'` — escape-символ.
      if (next === '\\') {
        i += 2;
        while (i < n && line[i] !== "'") {
          if (line[i] === '\\') i++;
          i++;
        }
        if (i < n) i++;
        push(start, 'string');
        continue;
      }
      // `'a'` — символ; `'a` — лайфтайм.
      if (next && line[i + 2] === "'") {
        i += 3;
        push(start, 'string');
        continue;
      }
      // Лайфтайм: `'a`, `'static`, `'_`.
      i++;
      while (i < n && IDENT_PART.test(line[i])) i++;
      if (i === start + 1) {
        // Одинокая кавычка: это ошибка в коде, но подсветка не должна падать.
        i = start + 1;
        push(start, 'invalid');
        continue;
      }
      push(start, 'lifetime');
      prevSignificant = 'lifetime';
      continue;
    }

    // Атрибуты: `#[derive(Debug)]`, `#![no_std]`.
    if (c === '#' && (line[i + 1] === '[' || (line[i + 1] === '!' && line[i + 2] === '['))) {
      const start = i;
      i++;
      if (line[i] === '!') i++;
      let depth = 0;
      while (i < n) {
        if (line[i] === '[') depth++;
        else if (line[i] === ']') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
      push(start, 'attribute');
      continue;
    }

    // Числа: `1_000`, `0xFF`, `0b1010`, `1.5e-3`, `3.0f64`, `42u8`.
    if (DIGIT.test(c) || (c === '.' && DIGIT.test(line[i + 1] ?? ''))) {
      const start = i;
      if (c === '0' && /[xXoObB]/.test(line[i + 1] ?? '')) {
        i += 2;
        while (i < n && /[0-9a-fA-F_]/.test(line[i])) i++;
      } else {
        while (i < n && /[0-9_]/.test(line[i])) i++;
        if (line[i] === '.' && DIGIT.test(line[i + 1] ?? '')) {
          i++;
          while (i < n && /[0-9_]/.test(line[i])) i++;
        }
        if (/[eE]/.test(line[i] ?? '') && /[0-9+-]/.test(line[i + 1] ?? '')) {
          i += 2;
          while (i < n && /[0-9_]/.test(line[i])) i++;
        }
      }
      // Суффикс типа: `u8`, `i32`, `f64`, `usize`.
      while (i < n && IDENT_PART.test(line[i])) i++;
      push(start, 'number');
      prevSignificant = 'number';
      continue;
    }

    // Идентификаторы и ключевые слова.
    if (IDENT_START.test(c)) {
      const start = i;
      while (i < n && IDENT_PART.test(line[i])) i++;
      const word = line.slice(start, i);

      // `println!` / `vec!` / `matches!` — макрос.
      if (line[i] === '!') {
        i++;
        push(start, 'macro');
        prevSignificant = 'macro';
        prevWord = word;
        continue;
      }

      /** @type {import('../../../../src/core/plugin/capabilities').SyntaxTokenType} */
      let type = 'variable';
      if (CONSTANTS.has(word)) type = 'constant';
      else if (PRIMITIVE_TYPES.has(word)) type = 'type';
      else if (KEYWORDS.has(word)) type = 'keyword';
      else if (FN_CONTEXT.has(prevWord) && prevSignificant === 'keyword') type = 'function';
      else if (TYPE_CONTEXT.has(prevWord) && prevSignificant === 'keyword') type = 'type';
      // `Foo::new` — путь: сегмент до `::` это тип/модуль.
      else if (line.startsWith('::', i)) type = /^[A-Z]/.test(word) ? 'type' : 'namespace';
      // `x.field` — поле.
      else if (prevSignificant === '.' || prevSignificant === '?.') type = 'property';
      // `name(` — вызов функции.
      else if (line[i] === '(') type = 'function';
      // `Foo { … }`, `Foo::<T>` и `Foo` с большой буквы — тип.
      else if (/^[A-Z]/.test(word)) type = 'type';
      else if (line[i] === ':' && line[i + 1] !== ':') type = 'property';

      push(start, type);
      prevSignificant = type;
      prevWord = word;
      continue;
    }

    // Операторы и пунктуация.
    if (OPERATORS.has(c)) {
      const start = i;
      // Многосимвольные операторы — одним токеном: `->`, `=>`, `::`, `..=`.
      const multi = ['..=', '...', '::', '->', '=>', '==', '!=', '<=', '>=', '&&', '||', '+=',
        '-=', '*=', '/=', '%=', '^=', '&=', '|=', '<<', '>>', '..'];
      const match = multi.find((op) => line.startsWith(op, i));
      i += match ? match.length : 1;
      push(start, match === '::' || match === '.' || match === '..' || match === '..=' ? 'punctuation' : 'operator');
      prevSignificant = match ?? c;
      continue;
    }

    if ('{}[](),;'.includes(c)) {
      const start = i;
      i++;
      push(start, 'punctuation');
      prevSignificant = c;
      continue;
    }

    // Неизвестный символ: помечаем, но не зацикливаемся.
    i++;
  }

  return { tokens, state: s };
}

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const handle = await ctx.capabilities.waitFor('syntax.api', { timeoutMs: 5000 });
  if (!handle) throw new Error('syntax.api не появился: плагин syntax не активен');

  /** @type {SyntaxApi} */
  const syntax = /** @type {any} */ (handle.api);
  ctx.log.info(`регистрирую Rust в syntax.api (${handle.pluginId}@${handle.version})`);

  const result = syntax.register({
    id: 'rust',
    name: 'Rust',
    extensions: ['rs'],
    filenames: [],
    aliases: ['rust', 'rs'],
    languageConfiguration: {
      lineComment: '//',
      blockComment: ['/*', '*/'],
      brackets: [
        ['{', '}'],
        ['[', ']'],
        ['(', ')'],
      ],
      autoClosingPairs: [
        ['{', '}'],
        ['[', ']'],
        ['(', ')'],
        ['"', '"'],
        ["'", "'"],
      ],
    },
    startState,
    tokenizeLine: (/** @type {string} */ line, /** @type {any} */ state) => tokenizeLine(line, state),
  });

  if (!result?.ok) {
    throw new Error(`не удалось зарегистрировать Rust: ${result?.error ?? 'неизвестная ошибка'}`);
  }

  // Диагностика для автора плагина: видно, что язык действительно виден IDE.
  ctx.subscriptions.add(
    ctx.commands.register('syntax-rust.info', () => ({
      id: 'rust',
      extensions: ['rs'],
      registered: true,
      languages: syntax.list().map((/** @type {{ id: string }} */ l) => l.id),
    }), 'Проверить регистрацию Rust'),
  );
}
