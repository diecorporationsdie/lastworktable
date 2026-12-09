import type { PluginManifest } from '../types';

export interface PluginSourceEntry {
  readonly manifest: PluginManifest;
  /** Код entry-модуля. */
  readonly entryCode: string;
  /** Путь entry внутри плагина (`index.js`, `src/main.js`). */
  readonly entryPath?: string;
  readonly styleCode?: string;
  /** Корень, из которого взят плагин (для диагностики). */
  readonly root?: string;
  /** Вид источника: `bundled` | `user` | `dev` | … */
  readonly source?: string;
  /**
   * Список файлов плагина (пути через `/`, включая каталоги).
   *
   * Загрузчику модулей нужен заранее: разрешение импорта — это поиск по
   * известным путям, а не поход на диск на каждый кандидат. Один вызов
   * `plugins_list_files` дешевле, чем 4 IPC-пробы на каждый спецификатор.
   */
  readonly files?: readonly string[];
  /** Чтение файла плагина: нужно загрузчику многофайловых плагинов. */
  readonly readFile?: (path: string) => Promise<string>;
}

export interface PluginSource {
  list(): Promise<PluginManifest[]>;
  load(id: string): Promise<PluginSourceEntry>;
  /**
   * Забыть закэшированные результаты. Нужен перед горячей перезагрузкой:
   * иначе после правки `plugin.json` хост продолжит видеть старый манифест.
   */
  invalidate?(): void;
  refresh?(): Promise<void>;
}

export class InMemoryPluginSource implements PluginSource {
  private readonly entries = new Map<string, PluginSourceEntry>();

  register(entry: PluginSourceEntry): void {
    this.entries.set(entry.manifest.id, entry);
  }

  /**
   * Зарегистрировать плагин из набора файлов — как папку на диске.
   *
   * Используется тестами и встроенными плагинами без файловой системы.
   * `entry` по умолчанию `index.js`, как в манифесте.
   */
  registerFiles(manifest: PluginManifest, files: Record<string, string>): void {
    const entryPath = manifest.entry ?? 'index.js';
    const entryCode = files[entryPath];
    if (entryCode === undefined) {
      throw new Error(`plugin "${manifest.id}": нет файла entry "${entryPath}"`);
    }
    const styleName = manifest.style ?? 'style.css';
    this.register({
      manifest,
      entryCode,
      entryPath,
      styleCode: files[styleName],
      files: Object.keys(files),
      readFile: (path: string) => {
        const content = files[path];
        if (content === undefined) {
          return Promise.reject(new Error(`plugin "${manifest.id}": нет файла "${path}"`));
        }
        return Promise.resolve(content);
      },
    });
  }

  unregister(id: string): void {
    this.entries.delete(id);
  }

  list(): Promise<PluginManifest[]> {
    return Promise.resolve([...this.entries.values()].map((e) => e.manifest));
  }

  load(id: string): Promise<PluginSourceEntry> {
    const entry = this.entries.get(id);
    if (!entry) {
      return Promise.reject(new Error(`Plugin not found: ${id}`));
    }
    return Promise.resolve(entry);
  }
}
