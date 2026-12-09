/**
 * Граф модулей плагина: разбор импортов, разрешение путей, порядок сборки.
 *
 * Модуль намеренно чистый: он не знает ни про DOM, ни про blob-URL, ни про
 * Tauri. На вход — пути и тексты, на выход — порядок и список зависимостей.
 * Поэтому его можно проверять в Node без браузера, а загрузчик остаётся
 * тонким: он только создаёт URL и подставляет их в код.
 *
 * Почему не полноценный парсер: плагин — это ESM без сборки, и всё, что нужно
 * знать про импорты, — это спецификаторы. Но и регуляркой не обойтись:
 * `import` встречается в комментариях и строках, а `from` — обычное имя
 * переменной (`const from = './x'`). Поэтому — однопроходный сканер, который
 * различает код, строки и комментарии.
 */

export type ImportKind = 'static' | 'dynamic';

export interface ImportRef {
  /** Спецификатор как он написан, без кавычек. */
  readonly specifier: string;
  /** Индекс первого символа внутри кавычек. */
  readonly start: number;
  /** Индекс сразу после последнего символа внутри кавычек. */
  readonly end: number;
  readonly kind: ImportKind;
}

/** Символы, допустимые в идентификаторе JS. */
function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

/**
 * Найти в коде все спецификаторы импортов и позиции их текста.
 *
 * Поддерживается:
 *
 * - `import x from '…'`, `import '…'`, `import {a} from "…"`, `import * as ns from '…'`;
 * - `export {a} from '…'`, `export * from '…'`;
 * - `import('…')` с строковым литералом.
 *
 * Позиции нужны, чтобы заменить **только текст спецификатора**, не трогая
 * кавычки и остальной код.
 */
export function scanImports(source: string): ImportRef[] {
  /** @type {ImportRef[]} */
  const refs: ImportRef[] = [];
  const n = source.length;
  let i = 0;

  /** Пропустить пробелы и комментарии. */
  const skipTrivia = (from: number): number => {
    let j = from;
    while (j < n) {
      const c = source[j];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
        j++;
        continue;
      }
      if (c === '/' && source[j + 1] === '/') {
        const end = source.indexOf('\n', j + 2);
        j = end < 0 ? n : end + 1;
        continue;
      }
      if (c === '/' && source[j + 1] === '*') {
        const end = source.indexOf('*/', j + 2);
        j = end < 0 ? n : end + 2;
        continue;
      }
      break;
    }
    return j;
  };

  /**
   * Прочитать строковый литерал, начиная с кавычки.
   * Возвращает содержимое и позиции, либо `null` для незакрытой строки.
   */
  const readString = (
    at: number,
  ): { value: string; start: number; end: number; next: number } | null => {
    const quote = source[at];
    let j = at + 1;
    while (j < n) {
      const c = source[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === quote) {
        return { value: source.slice(at + 1, j), start: at + 1, end: j, next: j + 1 };
      }
      if (c === '\n') return null;
      j++;
    }
    return null;
  };

  while (i < n) {
    const c = source[i];

    // Комментарии: внутри них `import` — не импорт.
    if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }

    // Строки и шаблоны пропускаем целиком: их содержимое — данные, не код.
    // `import` внутри строки не должен считаться импортом.
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      let j = i + 1;
      while (j < n) {
        if (source[j] === '\\') {
          j += 2;
          continue;
        }
        if (source[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      i = j;
      continue;
    }

    if (!isIdentStart(c)) {
      i++;
      continue;
    }

    const wordStart = i;
    while (i < n && isIdentPart(source[i])) i++;
    const word = source.slice(wordStart, i);

    // `import(…)` — динамический импорт; `import '…'` — побочные эффекты.
    if (word === 'import') {
      const after = skipTrivia(i);
      const ch = source[after];

      if (ch === '(') {
        const argAt = skipTrivia(after + 1);
        if (source[argAt] === '"' || source[argAt] === "'") {
          const lit = readString(argAt);
          if (lit) {
            refs.push({ specifier: lit.value, start: lit.start, end: lit.end, kind: 'dynamic' });
            i = lit.next;
          }
        }
        continue;
      }

      if (ch === '"' || ch === "'") {
        const lit = readString(after);
        if (lit) {
          refs.push({ specifier: lit.value, start: lit.start, end: lit.end, kind: 'static' });
          i = lit.next;
        }
        continue;
      }

      // `import … from '…'` и `import.meta` — спецификатор ищется на `from`.
      continue;
    }

    // `from '…'` в import/export. Ложное срабатывание на `const from = …`
    // невозможно: там после `from` идёт `=`, а не кавычка.
    if (word === 'from') {
      const after = skipTrivia(i);
      if (source[after] === '"' || source[after] === "'") {
        const lit = readString(after);
        if (lit) {
          refs.push({ specifier: lit.value, start: lit.start, end: lit.end, kind: 'static' });
          i = lit.next;
        }
      }
      continue;
    }
  }

  return refs;
}

/** Каталог пути внутри плагина (`a/b/c.js` → `a/b`). */
export function dirnameOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx < 0 ? '' : path.slice(0, idx);
}

/** Разделить спецификатор на путь и суффикс (`./data.txt?raw`). */
export function splitSpecifier(specifier: string): { path: string; query: string } {
  const q = specifier.indexOf('?');
  if (q < 0) return { path: specifier, query: '' };
  return { path: specifier.slice(0, q), query: specifier.slice(q + 1) };
}

/**
 * Нормализовать путь внутри плагина: убрать `.`, свернуть `..`.
 *
 * `null` — путь выходит за пределы каталога плагина. Плагин не должен
 * импортировать файлы соседа или системы; бэкенд это тоже проверяет, но
 * загрузчик обязан отклонить такой импорт до чтения, с понятным сообщением.
 */
export function normalizePluginPath(path: string): string | null {
  const parts = path.replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.length === 0 ? null : out.join('/');
}

export type SpecifierKind = 'relative' | 'rooted' | 'bare';

/** Классифицировать спецификатор. `bare` — то, что нельзя разрешить. */
export function classifySpecifier(specifier: string): SpecifierKind {
  if (specifier === '.' || specifier === '..') return 'relative';
  if (specifier.startsWith('./') || specifier.startsWith('../')) return 'relative';
  // `/a.js` — от корня плагина: удобно из глубоких файлов.
  if (specifier.startsWith('/')) return 'rooted';
  return 'bare';
}

/**
 * Привести спецификатор к пути внутри плагина.
 *
 * @returns нормализованный путь (с сохранённым `?raw`) или `null`, если путь
 *   недопустим или ведёт за пределы плагина.
 */
export function resolveSpecifier(fromPath: string, specifier: string): string | null {
  const kind = classifySpecifier(specifier);
  if (kind === 'bare') return null;

  const { path, query } = splitSpecifier(specifier);
  const base = kind === 'rooted' ? '' : dirnameOf(fromPath);
  const raw = kind === 'rooted' ? path.slice(1) : base ? `${base}/${path}` : path;

  const normalized = normalizePluginPath(raw);
  if (!normalized) return null;
  return query ? `${normalized}?${query}` : normalized;
}

/**
 * Кандидаты пути в порядке приоритета.
 *
 * Порядок повторяет то, к чему привыкли авторы: сначала точное имя, затем
 * `.js`, `.mjs`, `.json`, затем каталог с `index.js`.
 */
export const RESOLVE_CANDIDATES = ['', '.js', '.mjs', '.json', '/index.js', '/index.mjs'] as const;

export interface ModuleGraphNode {
  readonly path: string;
  readonly code: string;
  /** Спецификаторы в порядке появления. */
  readonly specifiers: readonly string[];
  /** Разрешённые пути в том же порядке. */
  readonly resolved: readonly string[];
}

export interface ModuleGraph {
  readonly entry: string;
  /** Зависимости раньше зависимых: в этом порядке создаются URL. */
  readonly order: readonly ModuleGraphNode[];
}

export interface BuildModuleGraphOptions {
  readonly pluginId: string;
  readonly entryPath: string;
  /** Уже прочитанный код entry: хост читает его для манифеста. */
  readonly entryCode: string;
  /** Известные файлы плагина (из `plugins_list_files`). */
  readonly files: readonly string[];
  /** Чтение файла плагина по пути. */
  readonly readFile: (path: string) => Promise<string>;
}

/**
 * Ошибка сборки графа. Сообщение адресовано автору плагина.
 *
 * Записано без parameter properties (`constructor(readonly x)`) намеренно:
 * модуль проверяется в Node, который снимает типы «стиранием» и такой
 * синтаксис не поддерживает. Это же ограничение действует для любого файла,
 * который тестируется напрямую.
 */
export class ModuleGraphError extends Error {
  readonly pluginId: string;

  constructor(pluginId: string, message: string) {
    super(`[plugin:${pluginId}] ${message}`);
    this.name = 'ModuleGraphError';
    this.pluginId = pluginId;
  }
}

/**
 * Построить граф модулей от entry.
 *
 * Обход в глубину с пост-порядком: зависимость попадает в `order` раньше
 * того, кто её импортирует. Это единственный порядок, при котором URL
 * зависимости уже существует к моменту сборки импортёра.
 *
 * Циклы — ошибка с цепочкой в сообщении. ESM циклы допускает, но наш загрузчик
 * собирает модули по порядку, и корректно разрешить цикл нечем: URL каждого
 * модуля зависит от URL другого.
 */
export async function buildModuleGraph(
  options: BuildModuleGraphOptions,
): Promise<ModuleGraph> {
  const { pluginId, entryPath, entryCode, files, readFile } = options;

  // Нормализуем список файлов: он приходит из бэкенда с `/`, но источник в
  // памяти может отдать и `\`.
  const known = new Map<string, string>();
  for (const file of files) {
    const normalized = normalizePluginPath(file);
    if (normalized) known.set(normalized, normalized);
  }
  known.set(entryPath, entryPath);

  const cache = new Map<string, ModuleGraphNode>();
  const order: ModuleGraphNode[] = [];
  /** Стек текущего обхода — для сообщения о цикле. */
  const stack: string[] = [];

  const exists = (candidate: string): boolean => known.has(candidate);

  /**
   * Разрешить спецификатор в существующий путь плагина.
   *
   * Проверяет всё, что может пойти не так у автора плагина, и объясняет
   * причину — а не просто «модуль не найден».
   */
  const resolveOne = async (fromPath: string, specifier: string): Promise<string> => {
    if (classifySpecifier(specifier) === 'bare') {
      throw new ModuleGraphError(
        pluginId,
        `голый импорт "${specifier}" в "${fromPath}". Плагины грузятся без сборки и без ` +
          'node_modules, поэтому импортировать пакеты нельзя. Используйте относительный ' +
          'путь ("./lib/x.js") или вставьте код в файл плагина.',
      );
    }

    const resolved = resolveSpecifier(fromPath, specifier);
    if (!resolved) {
      throw new ModuleGraphError(
        pluginId,
        `недопустимый путь "${specifier}" в "${fromPath}": выход за пределы каталога плагина запрещён.`,
      );
    }

    const { path, query } = splitSpecifier(resolved);
    if (query && query !== 'raw') {
      throw new ModuleGraphError(
        pluginId,
        `неизвестный суффикс "?${query}" в "${fromPath}". Поддерживается только "?raw".`,
      );
    }

    for (const suffix of RESOLVE_CANDIDATES) {
      const candidate = `${path}${suffix}`;
      if (!exists(candidate)) continue;
      return query ? `${candidate}?${query}` : candidate;
    }

    // Список файлов мог не дойти: источник без `plugins_list_files` отдаёт
    // пустой массив, и тогда любой импорт «не находился» бы, хотя файл есть.
    // Пробуем прочитать кандидатов по одному — это дороже, но правильнее:
    // лучше один лишний запрос, чем сломанный плагин.
    for (const suffix of RESOLVE_CANDIDATES) {
      const candidate = `${path}${suffix}`;
      try {
        await readFile(candidate);
        // Файл читается — запоминаем, чтобы не проверять повторно.
        known.set(candidate, candidate);
        return query ? `${candidate}?${query}` : candidate;
      } catch {
        // Не читается — пробуем следующий вариант.
      }
    }

    const tried = RESOLVE_CANDIDATES.map((s) => `${path}${s}`).join(', ');
    throw new ModuleGraphError(
      pluginId,
      `не найден модуль "${specifier}" из "${fromPath}". Проверены: ${tried}.`,
    );
  };

  /**
   * Обойти модуль и его зависимости.
   *
   * `stack` хранит путь обхода целиком: проверка цикла и сообщение о нём
   * должны видеть всю цепочку, а не только непосредственного родителя.
   */
  const visit = async (path: string, preloaded?: string): Promise<void> => {
    if (cache.has(path)) return;

    const cycleAt = stack.indexOf(path);
    if (cycleAt >= 0) {
      const chain = [...stack.slice(cycleAt), path].join(' → ');
      throw new ModuleGraphError(
        pluginId,
        `циклический импорт: ${chain}. Загрузчик собирает модули по порядку, поэтому ` +
          'цикл разрешить нечем — вынесите общий код в третий файл, который импортируют оба.',
      );
    }

    const { path: plainPath, query } = splitSpecifier(path);
    const code = preloaded ?? (await readFile(plainPath));

    // `?raw` — текст как есть: импортов в нём нет по определению.
    if (query === 'raw') {
      const node: ModuleGraphNode = { path, code, specifiers: [], resolved: [] };
      cache.set(path, node);
      order.push(node);
      return;
    }

    const refs = scanImports(code);
    const specifiers: string[] = [];
    const resolvedPaths: string[] = [];

    stack.push(path);
    try {
      for (const ref of refs) {
        const target = await resolveOne(path, ref.specifier);
        specifiers.push(ref.specifier);
        resolvedPaths.push(target);
        await visit(target);
      }
    } finally {
      stack.pop();
    }

    const node: ModuleGraphNode = { path, code, specifiers, resolved: resolvedPaths };
    cache.set(path, node);
    order.push(node);
  };

  await visit(entryPath, entryCode);

  return { entry: entryPath, order };
}

/**
 * Подставить URL разрешённых зависимостей в код.
 *
 * Правки идут с конца: иначе вставка более длинной строки сдвигала бы позиции
 * ещё не обработанных спецификаторов.
 */
export function rewriteImports(
  code: string,
  imports: readonly { ref: ImportRef; url: string }[],
): string {
  const sorted = [...imports].sort((a, b) => b.ref.start - a.ref.start);
  let out = code;
  for (const { ref, url } of sorted) {
    out = out.slice(0, ref.start) + url + out.slice(ref.end);
  }
  return out;
}

/** Модуль для `?raw`: текст файла как `default`-export. */
export function rawModule(text: string): string {
  return `export default ${JSON.stringify(text)};\n`;
}

/** Модуль для `.json`: разобранные данные как `default`-export. */
export function jsonModule(text: string): string {
  // Через `JSON.parse`, а не вставкой текста: JSON с U+2028/U+2029 — валидный
  // JSON, но невалидный JS-литерал, и вставка ломала бы загрузку.
  return `const data = JSON.parse(${JSON.stringify(text)});\nexport default data;\n`;
}
