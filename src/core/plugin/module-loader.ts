import type { PluginModule } from './api';
import type { PluginSourceEntry } from './source';
import {
  buildModuleGraph,
  jsonModule,
  rawModule,
  rewriteImports,
  scanImports,
  splitSpecifier,
  type ModuleGraphNode,
} from './module-graph';

export interface PluginModuleLoader {
  load(entry: PluginSourceEntry): Promise<PluginModule>;
}

/**
 * Загрузчик многофайловых плагинов.
 *
 * ## Как решается проблема относительных импортов
 *
 * Blob-URL не резолвит `./util.js`: у blob нет каталога, и браузер не знает,
 * откуда взять относительный путь. Поэтому загрузчик **собирает модули сам**:
 *
 * 1. строит граф импортов от entry (`buildModuleGraph`);
 * 2. идёт в порядке «зависимости раньше зависимых»;
 * 3. для каждого модуля подставляет в код URL уже собранных зависимостей
 *    (`rewriteImports`) и создаёт blob-URL;
 * 4. импортирует entry по его blob-URL.
 *
 * Порядок — единственное, что делает это возможным: к моменту сборки модуля
 * все его зависимости уже имеют URL.
 *
 * ## Почему blob, а не собственный протокол
 *
 * Собственный протокол (`aroma-plugin://`) дал бы «настоящие» URL и работал бы
 * без переписывания спецификаторов, но требует регистрации схемы в Rust,
 * отличается по origin между платформами (Windows: `http://scheme.localhost`,
 * macOS/Linux: `scheme://localhost`) и правки CSP. Blob-URL уже разрешён в CSP
 * (`script-src 'self' blob:`) и ведёт себя одинаково везде. Плата —
 * переписывание спецификаторов, что и делает `module-graph`.
 *
 * ## Ограничения, которые остаются
 *
 * - **Голые импорты** (`import x from 'react'`) отвергаются с внятной ошибкой:
 *   плагины грузятся без сборки и без `node_modules`.
 * - **Циклы** отвергаются: при сборке по порядку циклический граф не разрешить.
 *   Сообщение объясняет, что делать (вынести общий код в третий файл).
 * - **`?raw`** отдаёт текст файла строкой — удобно для шаблонов.
 * - **`.json`** отдаётся как `default`-export.
 *
 * ## Кэш
 *
 * Blob-URL не кэшируются между загрузками: при горячей перезагрузке плагин
 * должен получить новый код, а не старый из кэша браузера. Это же требование
 * закрывает «правка не применилась».
 */
export class GraphModuleLoader implements PluginModuleLoader {
  async load(entry: PluginSourceEntry): Promise<PluginModule> {
    const pluginId = entry.manifest.id;
    const entryPath = normalizeEntryPath(entry.entryPath ?? entry.manifest.entry ?? 'index.js');

    // Быстрый путь: один файл без импортов. Это все старые плагины, и ради них
    // не нужно ни ходить на диск, ни строить граф.
    if (scanImports(entry.entryCode).length === 0) {
      return importBlob(entry.entryCode, pluginId);
    }

    if (!entry.readFile) {
      // Импорты есть, но читать файлы нечем: сообщение должно быть внятным,
      // а не «Cannot resolve module».
      throw new Error(
        `[plugin:${pluginId}] "index.js" содержит импорты, но источник не умеет читать ` +
          'файлы плагина. Многофайловые плагины требуют файлового источника ' +
          '(FilesystemPluginSource).',
      );
    }

    const graph = await buildModuleGraph({
      pluginId,
      entryPath,
      entryCode: entry.entryCode,
      files: entry.files ?? [],
      readFile: entry.readFile,
    });

    /** URL уже собранных модулей: путь внутри плагина → blob-URL. */
    const urls = new Map<string, string>();
    const created: string[] = [];

    try {
      for (const node of graph.order) {
        const url = this.buildModule(node, urls, created);
        urls.set(node.path, url);
      }

      const entryUrl = urls.get(graph.entry);
      if (!entryUrl) {
        throw new Error(`[plugin:${pluginId}] загрузчик не собрал entry "${graph.entry}"`);
      }

      return await importBlobUrl(entryUrl);
    } finally {
      // Освобождаем blob-URL: модуль уже импортирован, а браузер держит его
      // код сам. Без этого каждая перезагрузка плагина текла бы.
      for (const url of created) URL.revokeObjectURL(url);
    }
  }

  /** Собрать один модуль: подставить URL зависимостей и создать blob. */
  private buildModule(
    node: ModuleGraphNode,
    urls: Map<string, string>,
    created: string[],
  ): string {
    const { query } = splitSpecifier(node.path);

    // Файл отдаётся не как JavaScript: `?raw` — строкой, `.json` — данными.
    if (query === 'raw') return makeUrl(rawModule(node.code), created);
    if (node.path.endsWith('.json')) return makeUrl(jsonModule(node.code), created);

    const refs = scanImports(node.code);
    const imports = refs.map((ref, index) => {
      const resolved = node.resolved[index];
      const url = resolved ? urls.get(resolved) : undefined;
      if (!url) {
        // Сюда попасть нельзя, если граф построен верно: зависимости уже
        // собраны. Но молчать нельзя — иначе модуль упадёт непонятно где.
        throw new Error(
          `[loader] "${node.path}": нет URL для "${ref.specifier}" — нарушен порядок сборки`,
        );
      }
      return { ref, url };
    });

    return makeUrl(rewriteImports(node.code, imports), created);
  }
}

/**
 * Загрузчик одного файла: прежнее поведение. Оставлен для источников в памяти
 * и для тестов, где файлов плагина нет.
 */
export class BlobModuleLoader implements PluginModuleLoader {
  async load(entry: PluginSourceEntry): Promise<PluginModule> {
    const imports = scanImports(entry.entryCode);
    if (imports.length > 0) {
      throw new Error(
        `[plugin:${entry.manifest.id}] BlobModuleLoader не поддерживает импорты ` +
          `(${imports.map((r) => r.specifier).join(', ')}). Используйте GraphModuleLoader.`,
      );
    }
    return importBlob(entry.entryCode, entry.manifest.id);
  }
}

/** Привести путь entry к виду плагина (`./index.js` → `index.js`). */
function normalizeEntryPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

function makeUrl(code: string, created: string[]): string {
  const blob = new Blob([code], { type: 'text/javascript' });
  const url = URL.createObjectURL(blob);
  created.push(url);
  return url;
}

async function importBlob(code: string, pluginId: string): Promise<PluginModule> {
  const url = makeUrl(code, []);
  try {
    return await importBlobUrl(url);
  } catch (e) {
    throw new Error(`[plugin:${pluginId}] не удалось загрузить модуль: ${describeImportError(e)}`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function importBlobUrl(url: string): Promise<PluginModule> {
  const mod = (await import(/* @vite-ignore */ url)) as Partial<PluginModule>;
  return {
    activate: typeof mod.activate === 'function' ? mod.activate.bind(mod) : undefined,
    deactivate: typeof mod.deactivate === 'function' ? mod.deactivate.bind(mod) : undefined,
  };
}

/**
 * Ошибка импорта модуля.
 *
 * Браузер даёт `SyntaxError` без номера строки относительно blob-URL, что
 * бесполезно автору плагина. Здесь хотя бы объясняется, что произошло.
 */
function describeImportError(e: unknown): string {
  if (e instanceof SyntaxError) {
    return `синтаксическая ошибка в коде плагина: ${e.message}`;
  }
  if (e instanceof Error) return e.message;
  return String(e);
}
