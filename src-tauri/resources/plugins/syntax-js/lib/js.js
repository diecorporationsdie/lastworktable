/**
 * JavaScript / TypeScript: построчный токенизатор с состоянием.
 *
 * Трудные места, которые здесь решены (и на которых ломаются «регулярки по
 * строкам»):
 *
 * - **Шаблонные строки** занимают много строк, а внутри `${…}` снова бывает
 *   код, строка и вложенный шаблон. Состояние хранит глубину `${`.
 * - **`/` — деление или регулярка?** Зависит от предыдущего значимого токена:
 *   после идентификатора, числа, `)` и `]` это деление; после `(`, `,`, `=`,
 *   `return`, `=>` — регулярка.
 * - **TS-типы** (`interface`, `Array<string>`, `x as Foo`) подсвечиваются как
 *   типы, а не как переменные.
 *
 * JSX вынесен в `lib/jsx.js`: там своя модель состояния, потому что тег может
 * занимать несколько строк.
 */

/** @typedef {{ start: number; end: number; type: import('../../../../../src/core/plugin/capabilities').SyntaxTokenType }} Token */
/**
 * @typedef {Object} JsState
 * @property {boolean} blockComment
 * @property {''|'single'|'double'|'template'} string
 * @property {number} templateDepth глубина `${` внутри шаблонной строки
 */

const KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'finally',
  'for', 'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof',
  'interface', 'let', 'new', 'of', 'package', 'private', 'protected', 'public', 'readonly',
  'return', 'set', 'static', 'super', 'switch', 'this', 'throw', 'try', 'typeof', 'var',
  'void', 'while', 'with', 'yield', 'declare', 'namespace', 'module', 'abstract', 'satisfies',
  'keyof', 'infer', 'is', 'asserts', 'override', 'accessor', 'using',
]);

/** Ключевые слова, после которых идёт имя типа. */
const TYPE_CONTEXT = new Set([
  'interface', 'type', 'class', 'extends', 'implements', 'enum', 'namespace', 'declare',
  'as', 'satisfies',
]);

const LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);

/** Встроенные типы: подсвечиваются как типы. */
const BUILTIN_TYPES = new Set([
  'any', 'unknown', 'never', 'void', 'string', 'number', 'boolean', 'object', 'symbol',
  'bigint', 'Array', 'Promise', 'Record', 'Partial', 'Readonly', 'Map', 'Set', 'WeakMap',
  'WeakSet', 'Date', 'RegExp', 'Error', 'Function', 'Object', 'String', 'Number', 'Boolean',
  'Symbol', 'BigInt', 'JSON', 'Math', 'Reflect', 'Proxy', 'Iterable', 'Iterator',
]);

/** Ключевые слова, после которых `/` начинает регулярку. */
const REGEX_ALLOWED_AFTER_KEYWORD = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'case', 'do',
  'else', 'yield', 'await', 'throw',
]);

const PUNCT = new Set(['(', ')', '[', ']', '{', '}', ';', ',', '.', ':']);

const OPERATORS = [
  '>>>=', '===', '!==', '**=', '<<=', '>>=', '>>>', '...', '&&=', '||=', '??=',
  '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=',
  '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>',
];

const ID_START = /[A-Za-z_$\u00C0-\uFFFF]/;
const ID_PART = /[A-Za-z0-9_$\u00C0-\uFFFF]/;
const DIGIT = /[0-9]/;

/** @returns {JsState} */
export function startState() {
  return { blockComment: false, string: '', templateDepth: 0 };
}

/**
 * @param {string} line
 * @param {JsState} state
 * @returns {{ tokens: Token[]; state: JsState }}
 */
export function tokenizeJsLine(line, state) {
  /** @type {Token[]} */
  const tokens = [];
  const n = line.length;
  const s = { ...startState(), ...state };
  let i = 0;

  /** Предыдущий значимый токен: тип и текст. Нужен для `/` и TS-контекста. */
  let prevType = '';
  let prevWord = '';

  /** @param {number} start @param {number} end @param {import('../../../../../src/core/plugin/capabilities').SyntaxTokenType} type */
  const emit = (start, end, type) => {
    if (end > start) tokens.push({ start, end, type });
  };

  // --- продолжения многострочных конструкций ------------------------------

  if (s.blockComment) {
    const close = line.indexOf('*/');
    if (close < 0) {
      emit(0, n, 'comment');
      return { tokens, state: s };
    }
    i = close + 2;
    emit(0, i, 'comment');
    s.blockComment = false;
  }

  if (s.string === 'template') {
    const result = consumeTemplate(line, i, s.templateDepth);
    i = result.pos;
    emit(0, i, 'template');
    s.templateDepth = result.depth;
    if (result.open) {
      s.string = 'template';
      return { tokens, state: s };
    }
    s.string = '';
  } else if (s.string === 'single' || s.string === 'double') {
    const quote = s.string === 'single' ? "'" : '"';
    const result = consumeQuoted(line, i, quote);
    i = result.pos;
    emit(0, i, 'string');
    if (result.open) return { tokens, state: s };
    s.string = '';
  }

  // --- основная строка ----------------------------------------------------

  while (i < n) {
    const c = line[i];

    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }

    // Комментарии.
    if (c === '/' && line[i + 1] === '/') {
      emit(i, n, 'comment');
      i = n;
      break;
    }
    if (c === '/' && line[i + 1] === '*') {
      const start = i;
      const close = line.indexOf('*/', i + 2);
      if (close < 0) {
        emit(start, n, 'comment');
        s.blockComment = true;
        return { tokens, state: s };
      }
      i = close + 2;
      emit(start, i, 'comment');
      continue;
    }

    // `/`: регулярка или деление.
    if (c === '/') {
      const start = i;
      if (regexAllowed(prevType, prevWord)) {
        const end = scanRegex(line, i);
        if (end > 0) {
          i = end;
          emit(start, i, 'regexp');
          prevType = 'regexp';
          prevWord = '';
          continue;
        }
      }
      const isAssign = line[i + 1] === '=';
      i += isAssign ? 2 : 1;
      emit(start, i, 'operator');
      prevType = 'operator';
      prevWord = isAssign ? '/=' : '/';
      continue;
    }

    // Шаблонная строка.
    if (c === '`') {
      const start = i;
      const result = consumeTemplate(line, i + 1, 0);
      i = result.pos;
      emit(start, i, 'template');
      if (result.open) {
        s.string = 'template';
        s.templateDepth = result.depth;
        return { tokens, state: s };
      }
      prevType = 'template';
      prevWord = '';
      continue;
    }

    // Обычные строки.
    if (c === '"' || c === "'") {
      const start = i;
      const result = consumeQuoted(line, i + 1, c);
      i = result.pos;
      emit(start, i, 'string');
      if (result.open) {
        s.string = c === "'" ? 'single' : 'double';
        return { tokens, state: s };
      }
      prevType = 'string';
      prevWord = '';
      continue;
    }

    // Числа: `1_000`, `0xFF`, `1e-3`, `10n`.
    if (DIGIT.test(c) || (c === '.' && DIGIT.test(line[i + 1] ?? ''))) {
      const start = i;
      if (c === '0' && /[xXbBoO]/.test(line[i + 1] ?? '')) {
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
          while (i < n && DIGIT.test(line[i])) i++;
        }
      }
      if (line[i] === 'n') i++;
      emit(start, i, 'number');
      prevType = 'number';
      prevWord = '';
      continue;
    }

    // Декораторы: `@Component({...})`.
    if (c === '@' && ID_START.test(line[i + 1] ?? '')) {
      const start = i;
      i++;
      while (i < n && ID_PART.test(line[i])) i++;
      emit(start, i, 'decorator');
      continue;
    }

    // Приватные поля: `#count`.
    if (c === '#' && ID_START.test(line[i + 1] ?? '')) {
      const start = i;
      i++;
      while (i < n && ID_PART.test(line[i])) i++;
      emit(start, i, 'property');
      continue;
    }

    // Идентификаторы.
    if (ID_START.test(c)) {
      const start = i;
      while (i < n && ID_PART.test(line[i])) i++;
      const word = line.slice(start, i);

      /** @type {import('../../../../../src/core/plugin/capabilities').SyntaxTokenType} */
      let type;
      if (KEYWORDS.has(word)) type = 'keyword';
      else if (LITERALS.has(word)) type = 'constant';
      else if (BUILTIN_TYPES.has(word)) type = 'type';
      else if (TYPE_CONTEXT.has(prevWord) && prevType === 'keyword') type = 'type';
      else if (prevType === 'decorator' || prevType === 'tag') type = 'tag';
      else if (prevType === 'property') type = 'property';
      else if (line[i] === '(') type = 'function';
      else if (/^[A-Z]/.test(word)) type = 'type';
      else type = 'variable';

      emit(start, i, type);
      prevType = type;
      prevWord = word;
      continue;
    }

    // Пунктуация.
    if (PUNCT.has(c)) {
      const start = i;
      i++;
      emit(start, i, 'punctuation');
      prevType = 'punctuation';
      prevWord = c;
      continue;
    }

    // Операторы: сначала многосимвольные.
    const multi = OPERATORS.find((op) => line.startsWith(op, i));
    if (multi) {
      const start = i;
      i += multi.length;
      emit(start, i, 'operator');
      prevType = 'operator';
      prevWord = multi;
      continue;
    }
    if ('+-*%&|^!~<>=?'.includes(c)) {
      const start = i;
      i++;
      emit(start, i, 'operator');
      prevType = 'operator';
      prevWord = c;
      continue;
    }

    // Неизвестный символ: гарантируем прогресс, иначе цикл зависнет.
    i++;
  }

  return { tokens, state: s };
}

/**
 * `true`, если `/` в этой позиции начинает регулярку.
 *
 * @param {string} prevType
 * @param {string} prevWord
 */
function regexAllowed(prevType, prevWord) {
  if (prevType === '') return true;
  if (prevType === 'number' || prevType === 'string' || prevType === 'template') return false;
  if (prevType === 'regexp') return false;
  if (prevType === 'keyword') return REGEX_ALLOWED_AFTER_KEYWORD.has(prevWord);
  if (prevType === 'variable' || prevType === 'property' || prevType === 'type') {
    // После `x` и `)` — деление; после `(` и `,` — регулярка.
    return false;
  }
  if (prevType === 'punctuation') {
    return (
      prevWord === '(' ||
      prevWord === ',' ||
      prevWord === '{' ||
      prevWord === ';' ||
      prevWord === ':'
    );
  }
  if (prevType === 'operator') {
    return prevWord !== '++' && prevWord !== '--';
  }
  return true;
}

/**
 * Просканировать регулярку от `/`. Возвращает позицию после флагов или `-1`,
 * если это не регулярка.
 *
 * @param {string} line
 * @param {number} start
 */
function scanRegex(line, start) {
  let i = start + 1;
  let inClass = false;
  while (i < line.length) {
    const c = line[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      i++;
      while (i < line.length && /[a-z]/i.test(line[i])) i++;
      return i;
    }
    i++;
  }
  return -1;
}

/**
 * Строка в кавычках. Возвращает `open: true`, если не закрылась до конца
 * строки: подсветка не должна «съезжать» на следующую строку.
 *
 * @param {string} line
 * @param {number} from
 * @param {string} quote
 */
function consumeQuoted(line, from, quote) {
  let i = from;
  while (i < line.length) {
    if (line[i] === '\\') {
      i += 2;
      continue;
    }
    if (line[i] === quote) return { pos: i + 1, open: false };
    i++;
  }
  return { pos: line.length, open: true };
}

/**
 * Шаблонная строка: `` `…` ``, `` `…${code}…` ``. `depth` считает вложенность
 * `${`, чтобы `}` внутри выражения не закрыл шаблон.
 *
 * @param {string} line
 * @param {number} from
 * @param {number} initialDepth
 */
function consumeTemplate(line, from, initialDepth) {
  let i = from;
  let depth = initialDepth;

  while (i < line.length) {
    const c = line[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (depth === 0) {
      if (c === '`') return { pos: i + 1, open: false, depth: 0 };
      if (c === '$' && line[i + 1] === '{') {
        depth = 1;
        i += 2;
        continue;
      }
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
      continue;
    }
    i++;
  }

  return { pos: line.length, open: true, depth };
}
