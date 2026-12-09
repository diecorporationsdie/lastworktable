import { invoke } from '@tauri-apps/api/core';
import type { PluginManifest } from '../types';
import type { PluginSource, PluginSourceEntry } from './source';

/**
 * Запись плагина из бэкенда. Поля — camelCase, как в `src-tauri/src/plugins.rs`.
 */
interface RawPluginEntry {
  readonly id: string;
  readonly manifestJson: string;
  /** Корень, из которого взят плагин: `bundled`, `user`, `dev`, … */
  readonly root: string;
  readonly source: string;
  /** `false`, если манифест не прошёл проверку в ядре. */
  readonly valid: boolean;
  readonly error: string | null;
  readonly name: string | null;
  readonly version: string | null;
  readonly entry: string | null;
  readonly style: string | null;
  readonly mtime: number | null;
  /**
   * `false` — плагин отключён пользователем.
   *
   * Необязательное: поле появилось позже, и старая сборка бэкенда его не
   * присылает. Отсутствие означает «включён» — иначе обновление фронта без
   * бэкенда отключило бы все плагины сразу.
   */
  readonly enabled?: boolean;
}

export interface PluginDiagnostic {
  readonly id: string;
  readonly path: string;
  readonly error: string;
}

export interface PluginRootInfo {
  readonly kind: string;
  readonly path: string;
}

export interface PluginFileInfo {
  readonly path: string;
  readonly size: number;
  readonly isDir: boolean;
}

export interface PluginBinary {
  readonly base64: string;
  readonly size: number;
}

const DEFAULT_ENTRY = 'index.js';
const DEFAULT_STYLE = 'style.css';

export class FilesystemPluginSource implements PluginSource {
  private index = new Map<string, RawPluginEntry>();
  private scanning: Promise<void> | null = null;

  async refresh(): Promise<void> {
    // Параллельные вызовы (сплэш + activateAll) не должны сканировать дважды:
    // оба ждут один и тот же скан.
    if (this.scanning) return this.scanning;
    this.scanning = (async () => {
      const raw = await invoke<RawPluginEntry[]>('plugins_scan');
      const next = new Map<string, RawPluginEntry>();
      for (const e of raw) next.set(e.id, e);
      this.index = next;
    })();
    try {
      await this.scanning;
    } finally {
      this.scanning = null;
    }
  }

  async list(): Promise<PluginManifest[]> {
    if (this.index.size === 0) await this.refresh();
    const out: PluginManifest[] = [];
    for (const entry of this.index.values()) {
      // Плагин с невалидным манифестом не должен валить загрузку остальных:
      // его причина видна в plugins_diagnostics.
      if (!entry.valid) continue;
      // Отключённый плагин не попадает в список доступных. Это единственное
      // место, где решается «грузить или нет»: хост и `reloadMany` работают
      // по этому списку, поэтому отключение действует и на горячей
      // перезагрузке, а не только при старте IDE.
      if (entry.enabled === false) continue;
      try {
        out.push(this.parseManifest(entry));
      } catch (e) {
        console.error(`[plugins] ${entry.id}: ${String(e)}`);
      }
    }
    return out;
  }

  /** Отключён ли плагин пользователем. */
  isEnabled(id: string): boolean {
    const entry = this.index.get(id);
    return entry ? entry.enabled !== false : true;
  }

  async load(id: string): Promise<PluginSourceEntry> {
    if (!this.index.has(id)) await this.refresh();
    const raw = this.index.get(id);
    if (!raw) throw new Error(`Plugin not found: ${id}`);
    if (!raw.valid) throw new Error(`Plugin "${id}" is invalid: ${raw.error ?? 'unknown reason'}`);

    const manifest = this.parseManifest(raw);
    const entryName = raw.entry ?? manifest.entry ?? DEFAULT_ENTRY;
    const styleName = raw.style ?? manifest.style ?? DEFAULT_STYLE;

    // Корень передаётся явно: иначе манифест и код могли прийти из разных
    // папок (плагин есть и в `dev`, и в `user`).
    const entryCode = await invoke<string>('plugins_read', {
      pluginId: id,
      file: entryName,
      root: raw.root,
    });
    const styleCode = await this.tryRead(id, styleName, raw.root);

    // Список файлов нужен загрузчику, чтобы разрешать относительные импорты
    // без похода на диск на каждый спецификатор.
    const files = await this.listFiles(id).catch(() => []);

    return {
      manifest,
      entryCode,
      styleCode,
      entryPath: entryName,
      root: raw.root,
      source: raw.source,
      files: files.filter((f) => !f.isDir).map((f) => f.path),
      readFile: (path: string) => this.readPluginFile(id, path, raw.root),
    };
  }

  /** Прочитать файл плагина — используется загрузчиком модулей. */
  private readPluginFile(id: string, path: string, root: string): Promise<string> {
    return invoke<string>('plugins_read', { pluginId: id, file: path, root });
  }

  /** Причины, по которым плагины не загрузились. */
  async diagnostics(): Promise<PluginDiagnostic[]> {
    return invoke<PluginDiagnostic[]>('plugins_diagnostics');
  }

  /** Корни, которые реально просматриваются: помогает понять «куда ставить». */
  async roots(): Promise<PluginRootInfo[]> {
    return invoke<PluginRootInfo[]>('plugins_roots');
  }

  /** Сбросить кэш ядра: нужно после установки или удаления плагина. */
  async rescan(): Promise<void> {
    await invoke('plugins_rescan');
    this.index = new Map();
    await this.refresh();
  }

  /** Забыть результаты сканирования: следующий `list()` перечитает диск. */
  invalidate(): void {
    this.index = new Map();
  }

  /** Файлы плагина: ассеты, которые он привёз с собой. */
  async listFiles(id: string): Promise<PluginFileInfo[]> {
    const raw = this.index.get(id);
    return invoke<PluginFileInfo[]>('plugins_list_files', {
      pluginId: id,
      root: raw?.root,
    });
  }

  /** Бинарный ресурс плагина (иконка, картинка, шрифт). */
  async readBinary(id: string, file: string): Promise<PluginBinary> {
    const raw = this.index.get(id);
    return invoke<PluginBinary>('plugins_read_binary', {
      pluginId: id,
      file,
      root: raw?.root,
    });
  }

  private parseManifest(raw: RawPluginEntry): PluginManifest {
    const parsed = JSON.parse(raw.manifestJson) as PluginManifest;
    if (parsed.id !== raw.id) {
      throw new Error(`Plugin id mismatch: folder "${raw.id}" vs manifest "${parsed.id}"`);
    }
    return parsed;
  }

  private async tryRead(id: string, file: string, root: string): Promise<string | undefined> {
    try {
      return await invoke<string>('plugins_read', { pluginId: id, file, root });
    } catch (e) {
      // `style.css` опционален — его отсутствие не ошибка. Но если файл
      // объявлен в манифесте, а прочитать не удалось, это надо видеть: иначе
      // плагин работает, а оформление молча не применяется.
      console.warn(`[plugins] ${id}: не удалось прочитать «${file}»: ${String(e)}`);
      return undefined;
    }
  }
}
