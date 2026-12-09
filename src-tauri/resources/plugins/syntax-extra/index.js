/**
 * Подсветка остальных форматов: CSS, HTML, Markdown, YAML, TOML, INI, Shell,
 * SQL, Python, Go, C/C++/C#/Java/Kotlin/Swift, diff.
 *
 * ## Зачем этот плагин
 *
 * Когда редактор перестал знать языки сам и стал спрашивать `syntax.api`,
 * подсветку получили только Rust и JS/TS. Всё остальное — `.css`, `.html`,
 * `.md`, `.yaml`, `.py`, `.go`, `.sh` — показывалось как обычный текст.
 * Пользователь видел «подсветка не работает»: для его файлов её просто не было.
 *
 * Здесь закрываются все распространённые форматы, которые встречаются в
 * реальном проекте: от конфигов и скриптов до Markdown и diff.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */
/** @typedef {import('../../../../src/core/plugin/capabilities').SyntaxApi} SyntaxApi */

import { makeCssTokenizer, makeMarkupTokenizer } from './lib/markup.js';
import { makeLanguageTokenizer } from './lib/generic.js';
import {
  makeDiffTokenizer,
  makeIniTokenizer,
  makeTomlTokenizer,
  makeYamlTokenizer,
} from './lib/config.js';

/**
 * Описание языка для регистрации.
 *
 * `tokenizer` — объект с `startState` и `tokenizeLine`; `extensions` — без
 * точки; `filenames` — точные имена файлов, которые важнее расширения.
 *
 * @typedef {Object} LanguageEntry
 * @property {string} id
 * @property {string} name
 * @property {string[]} extensions
 * @property {string[]} [filenames]
 * @property {{ startState: () => any; tokenizeLine: (line: string, state: any) => any }} tokenizer
 */

/** @type {LanguageEntry[]} */
const LANGUAGES = [
  // --- веб ---
  {
    id: 'css',
    name: 'CSS',
    extensions: ['css', 'scss', 'sass', 'less'],
    tokenizer: makeCssTokenizer(),
  },
  {
    id: 'html',
    name: 'HTML',
    extensions: ['html', 'htm', 'xhtml'],
    tokenizer: makeMarkupTokenizer(),
  },
  {
    id: 'xml',
    name: 'XML',
    extensions: ['xml', 'svg', 'xsl', 'xslt', 'plist', 'csproj', 'props', 'targets', 'resx'],
    tokenizer: makeMarkupTokenizer({ xml: true }),
  },

  // --- разметка и данные ---
  {
    id: 'markdown',
    name: 'Markdown',
    extensions: ['md', 'markdown', 'mdx'],
    filenames: ['README', 'CHANGELOG', 'LICENSE', 'CONTRIBUTING'],
    tokenizer: makeMarkdownTokenizer(),
  },
  {
    id: 'yaml',
    name: 'YAML',
    extensions: ['yml', 'yaml'],
    filenames: ['docker-compose.yml', '.gitlab-ci.yml'],
    tokenizer: makeYamlTokenizer(),
  },
  {
    id: 'toml',
    name: 'TOML',
    extensions: ['toml'],
    filenames: ['Cargo.toml', 'Cargo.lock', 'pyproject.toml', 'rustfmt.toml'],
    tokenizer: makeTomlTokenizer(),
  },
  {
    id: 'ini',
    name: 'INI / .env',
    extensions: ['ini', 'cfg', 'conf', 'env', 'properties', 'editorconfig', 'gitconfig'],
    filenames: ['.editorconfig', '.gitconfig', '.env', '.env.local'],
    tokenizer: makeIniTokenizer(),
  },
  {
    id: 'diff',
    name: 'Diff',
    extensions: ['diff', 'patch'],
    tokenizer: makeDiffTokenizer(),
  },

  // --- скрипты ---
  {
    id: 'shell',
    name: 'Shell',
    extensions: ['sh', 'bash', 'zsh', 'fish', 'ksh'],
    filenames: ['.bashrc', '.zshrc', '.profile', '.bash_profile'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '#',
      hashString: true,
      keywords: [
        'if', 'then', 'else', 'elif', 'fi', 'case', 'esac', 'for', 'while', 'until',
        'do', 'done', 'function', 'return', 'in', 'select', 'time', 'local', 'export',
        'readonly', 'declare', 'typeset', 'unset', 'shift', 'break', 'continue',
        'source', 'alias', 'eval', 'exec', 'exit', 'trap', 'set', 'wait', 'read',
      ],
      literals: ['true', 'false', 'null'],
    }),
  },
  {
    id: 'powershell',
    name: 'PowerShell',
    extensions: ['ps1', 'psm1', 'psd1'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '#',
      blockComment: ['<#', '#>'],
      caseInsensitive: true,
      keywords: [
        'if', 'else', 'elseif', 'switch', 'foreach', 'for', 'while', 'do', 'until',
        'function', 'param', 'return', 'try', 'catch', 'finally', 'throw', 'break',
        'continue', 'class', 'enum', 'begin', 'process', 'end', 'filter', 'in',
        'trap', 'exit',
      ],
      literals: ['$true', '$false', '$null'],
    }),
  },
  {
    id: 'python',
    name: 'Python',
    extensions: ['py', 'pyw', 'pyi'],
    filenames: ['SConstruct', 'SConscript'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '#',
      tripleQuoted: true,
      hashString: true,
      keywords: [
        'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def',
        'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if',
        'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise',
        'return', 'try', 'while', 'with', 'yield', 'match', 'case', 'self', 'cls',
      ],
      types: ['int', 'float', 'str', 'bool', 'bytes', 'list', 'dict', 'set', 'tuple', 'object'],
      literals: ['True', 'False', 'None', 'NotImplemented', 'Ellipsis'],
    }),
  },
  {
    id: 'ruby',
    name: 'Ruby',
    extensions: ['rb', 'rake', 'gemspec'],
    filenames: ['Gemfile', 'Rakefile'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '#',
      hashString: true,
      keywords: [
        'alias', 'and', 'begin', 'break', 'case', 'class', 'def', 'defined?', 'do',
        'else', 'elsif', 'end', 'ensure', 'for', 'if', 'in', 'module', 'next', 'not',
        'or', 'redo', 'rescue', 'retry', 'return', 'then', 'undef', 'unless', 'until',
        'when', 'while', 'yield', 'require', 'require_relative', 'attr_accessor',
      ],
      literals: ['true', 'false', 'nil', 'self'],
    }),
  },
  {
    id: 'lua',
    name: 'Lua',
    extensions: ['lua'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '--',
      blockComment: ['--[[', ']]'],
      keywords: [
        'and', 'break', 'do', 'else', 'elseif', 'end', 'for', 'function', 'goto',
        'if', 'in', 'local', 'not', 'or', 'repeat', 'return', 'then', 'until', 'while',
      ],
      literals: ['true', 'false', 'nil'],
    }),
  },

  // --- компилируемые ---
  {
    id: 'go',
    name: 'Go',
    extensions: ['go'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '//',
      blockComment: ['/*', '*/'],
      keywords: [
        'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else',
        'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface',
        'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var',
      ],
      types: [
        'bool', 'byte', 'complex64', 'complex128', 'error', 'float32', 'float64',
        'int', 'int8', 'int16', 'int32', 'int64', 'rune', 'string', 'uint', 'uint8',
        'uint16', 'uint32', 'uint64', 'uintptr', 'any',
      ],
      literals: ['true', 'false', 'nil', 'iota'],
    }),
  },
  {
    id: 'c',
    name: 'C',
    extensions: ['c', 'h'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '//',
      blockComment: ['/*', '*/'],
      keywords: [
        'auto', 'break', 'case', 'const', 'continue', 'default', 'do', 'else', 'enum',
        'extern', 'for', 'goto', 'if', 'inline', 'register', 'restrict', 'return',
        'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'volatile', 'while',
        'include', 'define', 'ifdef', 'ifndef', 'endif', 'pragma',
      ],
      types: [
        'char', 'double', 'float', 'int', 'long', 'short', 'signed', 'unsigned', 'void',
        'size_t', 'ssize_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t',
        'uint16_t', 'uint32_t', 'uint64_t', 'bool', 'FILE',
      ],
      literals: ['NULL', 'true', 'false'],
    }),
  },
  {
    id: 'cpp',
    name: 'C++',
    extensions: ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'ipp', 'tpp'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '//',
      blockComment: ['/*', '*/'],
      keywords: [
        'alignas', 'alignof', 'and', 'asm', 'auto', 'break', 'case', 'catch', 'class',
        'concept', 'const', 'consteval', 'constexpr', 'constinit', 'const_cast',
        'continue', 'co_await', 'co_return', 'co_yield', 'decltype', 'default',
        'delete', 'do', 'dynamic_cast', 'else', 'enum', 'explicit', 'export', 'extern',
        'for', 'friend', 'goto', 'if', 'inline', 'mutable', 'namespace', 'new',
        'noexcept', 'not', 'operator', 'or', 'private', 'protected', 'public',
        'reinterpret_cast', 'requires', 'return', 'sizeof', 'static', 'static_assert',
        'static_cast', 'struct', 'switch', 'template', 'this', 'throw', 'try',
        'typedef', 'typeid', 'typename', 'union', 'using', 'virtual', 'volatile', 'while',
      ],
      types: [
        'bool', 'char', 'char8_t', 'char16_t', 'char32_t', 'double', 'float', 'int',
        'long', 'short', 'signed', 'unsigned', 'void', 'wchar_t', 'size_t', 'string',
        'vector', 'map', 'set', 'unique_ptr', 'shared_ptr', 'optional', 'string_view',
      ],
      literals: ['nullptr', 'true', 'false'],
    }),
  },
  {
    id: 'csharp',
    name: 'C#',
    extensions: ['cs', 'csx'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '//',
      blockComment: ['/*', '*/'],
      keywords: [
        'abstract', 'as', 'async', 'await', 'base', 'break', 'case', 'catch', 'checked',
        'class', 'const', 'continue', 'default', 'delegate', 'do', 'else', 'enum',
        'event', 'explicit', 'extern', 'finally', 'fixed', 'for', 'foreach', 'goto',
        'if', 'implicit', 'in', 'interface', 'internal', 'is', 'lock', 'namespace',
        'new', 'operator', 'out', 'override', 'params', 'private', 'protected',
        'public', 'readonly', 'record', 'ref', 'return', 'sealed', 'sizeof',
        'stackalloc', 'static', 'struct', 'switch', 'this', 'throw', 'try', 'typeof',
        'unchecked', 'unsafe', 'using', 'virtual', 'volatile', 'while', 'yield', 'var',
        'get', 'set', 'init', 'where', 'when',
      ],
      types: [
        'bool', 'byte', 'char', 'decimal', 'double', 'float', 'int', 'long', 'object',
        'sbyte', 'short', 'string', 'uint', 'ulong', 'ushort', 'void', 'dynamic',
        'Task', 'List', 'Dictionary', 'IEnumerable',
      ],
      literals: ['true', 'false', 'null'],
    }),
  },
  {
    id: 'java',
    name: 'Java',
    extensions: ['java'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '//',
      blockComment: ['/*', '*/'],
      keywords: [
        'abstract', 'assert', 'break', 'case', 'catch', 'class', 'const', 'continue',
        'default', 'do', 'else', 'enum', 'extends', 'final', 'finally', 'for', 'goto',
        'if', 'implements', 'import', 'instanceof', 'interface', 'native', 'new',
        'package', 'private', 'protected', 'public', 'record', 'return', 'sealed',
        'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw',
        'throws', 'transient', 'try', 'var', 'volatile', 'while', 'yield',
      ],
      types: [
        'boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short', 'void',
        'String', 'Object', 'List', 'Map', 'Set',
      ],
      literals: ['true', 'false', 'null'],
    }),
  },
  {
    id: 'kotlin',
    name: 'Kotlin',
    extensions: ['kt', 'kts'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '//',
      blockComment: ['/*', '*/'],
      keywords: [
        'as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if',
        'in', 'interface', 'is', 'null', 'object', 'package', 'return', 'super', 'this',
        'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var', 'when', 'while',
        'by', 'catch', 'constructor', 'delegate', 'dynamic', 'field', 'file', 'finally',
        'get', 'import', 'init', 'param', 'property', 'receiver', 'set', 'setparam',
        'where', 'actual', 'abstract', 'annotation', 'companion', 'const', 'crossinline',
        'data', 'enum', 'expect', 'external', 'final', 'infix', 'inline', 'inner',
        'internal', 'lateinit', 'noinline', 'open', 'operator', 'out', 'override',
        'private', 'protected', 'public', 'reified', 'sealed', 'suspend', 'tailrec',
        'vararg', 'field', 'it',
      ],
      types: [
        'Any', 'Boolean', 'Byte', 'Char', 'Double', 'Float', 'Int', 'Long', 'Short',
        'String', 'Unit', 'Nothing', 'List', 'Map', 'Set', 'Array',
      ],
    }),
  },
  {
    id: 'swift',
    name: 'Swift',
    extensions: ['swift'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '//',
      blockComment: ['/*', '*/'],
      keywords: [
        'associatedtype', 'class', 'deinit', 'enum', 'extension', 'fileprivate', 'func',
        'import', 'init', 'inout', 'internal', 'let', 'open', 'operator', 'private',
        'protocol', 'public', 'rethrows', 'static', 'struct', 'subscript', 'typealias',
        'var', 'break', 'case', 'continue', 'default', 'defer', 'do', 'else',
        'fallthrough', 'for', 'guard', 'if', 'in', 'repeat', 'return', 'switch',
        'where', 'while', 'as', 'catch', 'is', 'throw', 'throws', 'try', 'await',
        'async', 'some', 'any',
      ],
      types: [
        'Bool', 'Double', 'Float', 'Int', 'String', 'Character', 'Array', 'Dictionary',
        'Set', 'Optional', 'Void', 'Any', 'AnyObject',
      ],
      literals: ['true', 'false', 'nil', 'self', 'super'],
    }),
  },
  {
    id: 'php',
    name: 'PHP',
    extensions: ['php', 'phtml'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '//',
      blockComment: ['/*', '*/'],
      keywords: [
        'abstract', 'and', 'array', 'as', 'break', 'callable', 'case', 'catch', 'class',
        'clone', 'const', 'continue', 'declare', 'default', 'do', 'echo', 'else',
        'elseif', 'empty', 'enddeclare', 'endfor', 'endforeach', 'endif', 'endswitch',
        'endwhile', 'enum', 'extends', 'final', 'finally', 'fn', 'for', 'foreach',
        'function', 'global', 'goto', 'if', 'implements', 'include', 'include_once',
        'instanceof', 'insteadof', 'interface', 'isset', 'list', 'match', 'namespace',
        'new', 'or', 'print', 'private', 'protected', 'public', 'readonly', 'require',
        'require_once', 'return', 'static', 'switch', 'throw', 'trait', 'try', 'unset',
        'use', 'var', 'while', 'xor', 'yield',
      ],
      types: ['bool', 'int', 'float', 'string', 'array', 'object', 'mixed', 'void', 'never'],
      literals: ['true', 'false', 'null', 'TRUE', 'FALSE', 'NULL'],
    }),
  },
  {
    id: 'sql',
    name: 'SQL',
    extensions: ['sql'],
    tokenizer: makeLanguageTokenizer({
      lineComment: '--',
      blockComment: ['/*', '*/'],
      caseInsensitive: true,
      keywords: [
        'add', 'all', 'alter', 'and', 'any', 'as', 'asc', 'begin', 'between', 'by',
        'case', 'cast', 'column', 'commit', 'constraint', 'create', 'cross', 'database',
        'default', 'delete', 'desc', 'distinct', 'drop', 'else', 'end', 'except',
        'exec', 'execute', 'exists', 'foreign', 'from', 'full', 'group', 'having',
        'if', 'in', 'index', 'inner', 'insert', 'intersect', 'into', 'is', 'join',
        'key', 'left', 'like', 'limit', 'not', 'null', 'offset', 'on', 'or', 'order',
        'outer', 'primary', 'procedure', 'references', 'right', 'rollback', 'select',
        'set', 'table', 'then', 'top', 'transaction', 'trigger', 'union', 'unique',
        'update', 'values', 'view', 'when', 'where', 'with',
      ],
      types: [
        'bigint', 'binary', 'bit', 'blob', 'boolean', 'char', 'date', 'datetime',
        'decimal', 'double', 'float', 'int', 'integer', 'json', 'numeric', 'real',
        'smallint', 'text', 'time', 'timestamp', 'tinyint', 'uuid', 'varchar',
      ],
      literals: ['true', 'false', 'null'],
    }),
  },
];

/**
 * Markdown: заголовки, списки, код, ссылки, выделение.
 *
 * Отдельная реализация, потому что Markdown — не «язык с ключевыми словами»:
 * здесь важна структура строки, а не идентификаторы.
 *
 * @returns {{ startState: () => any; tokenizeLine: (line: string, state: any) => { tokens: import('../../../../src/core/plugin/capabilities').SyntaxToken[]; state: any } }}
 */
function makeMarkdownTokenizer() {
  /** @returns {{ fence: string | null }} */
  const startState = () => ({ fence: null });

  /**
   * @param {string} line
   * @param {{ fence: string | null }} state
   */
  function tokenizeLine(line, state) {
    /** @type {import('../../../../src/core/plugin/capabilities').SyntaxToken[]} */
    const tokens = [];
    const n = line.length;
    const s = { ...startState(), ...state };

    /** @param {number} start @param {number} end @param {import('../../../../src/core/plugin/capabilities').SyntaxTokenType} type */
    const push = (start, end, type) => {
      if (end > start) tokens.push({ start, end, type });
    };

    // Внутри блока кода всё — строка.
    if (s.fence) {
      if (line.trimStart().startsWith(s.fence)) {
        push(0, n, 'keyword');
        s.fence = null;
        return { tokens, state: s };
      }
      push(0, n, 'string');
      return { tokens, state: s };
    }

    // Начало блока кода ```lang.
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      push(0, n, 'keyword');
      s.fence = fenceMatch[1];
      return { tokens, state: s };
    }

    // Заголовок `# …`.
    const heading = /^\s{0,3}(#{1,6})\s/.exec(line);
    if (heading) {
      push(0, n, 'type');
      return { tokens, state: s };
    }

    // Цитата.
    if (/^\s*>/.test(line)) {
      push(0, n, 'comment');
      return { tokens, state: s };
    }

    // Горизонтальная линия.
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      push(0, n, 'punctuation');
      return { tokens, state: s };
    }

    let i = 0;
    while (i < n) {
      const c = line[i];

      // Код в строке `` `code` ``.
      if (c === '`') {
        const end = line.indexOf('`', i + 1);
        if (end > 0) {
          push(i, end + 1, 'string');
          i = end + 1;
          continue;
        }
      }

      // Ссылка `[текст](url)`.
      if (c === '[') {
        const close = line.indexOf(']', i);
        if (close > 0) {
          push(i, close + 1, 'variable');
          if (line[close + 1] === '(') {
            const paren = line.indexOf(')', close + 2);
            if (paren > 0) {
              push(close + 1, paren + 1, 'string');
              i = paren + 1;
              continue;
            }
          }
          i = close + 1;
          continue;
        }
      }

      // Выделение `**жирный**`, `*курсив*`.
      if (c === '*' || c === '_') {
        const marker = line.startsWith(c + c, i) ? c + c : c;
        const end = line.indexOf(marker, i + marker.length);
        if (end > 0) {
          push(i, end + marker.length, 'keyword');
          i = end + marker.length;
          continue;
        }
      }

      // Элемент списка.
      if ((c === '-' || c === '*' || c === '+') && line[i + 1] === ' ') {
        push(i, i + 1, 'punctuation');
        i++;
        continue;
      }

      i++;
    }

    return { tokens, state: s };
  }

  return { startState, tokenizeLine };
}

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const handle = await ctx.capabilities.waitFor('syntax.api', { timeoutMs: 5000 });
  if (!handle) throw new Error('syntax.api не появился: плагин syntax не активен');

  /** @type {SyntaxApi} */
  const syntax = /** @type {any} */ (handle.api);

  let registered = 0;
  /** @type {string[]} */
  const failed = [];

  for (const language of LANGUAGES) {
    const result = syntax.register({
      id: language.id,
      name: language.name,
      extensions: language.extensions,
      filenames: language.filenames ?? [],
      aliases: [language.id],
      startState: language.tokenizer.startState,
      tokenizeLine: language.tokenizer.tokenizeLine,
    });

    if (result?.ok) {
      registered++;
    } else {
      failed.push(`${language.id}: ${result?.error ?? 'неизвестная ошибка'}`);
    }
  }

  if (registered === 0) {
    throw new Error(`ни один язык не зарегистрирован: ${failed.join('; ')}`);
  }

  ctx.log.info(`зарегистрировано форматов: ${registered} из ${LANGUAGES.length}`);
  if (failed.length > 0) ctx.log.warn(`не зарегистрированы: ${failed.join('; ')}`);

  ctx.subscriptions.add(
    ctx.commands.register(
      'syntax-extra.list',
      () => ({
        mine: LANGUAGES.map((l) => ({ id: l.id, extensions: l.extensions })),
        registered: syntax.list().map((/** @type {{ id: string }} */ l) => l.id),
      }),
      'Форматы, добавленные этим плагином',
    ),
  );
}
