import { invoke } from '@tauri-apps/api/core';

/**
 * Реестр плагинов: список, состояние, корни.
 *
 * Зачем сервис, а не прямое чтение из хоста: менеджер плагинов — обычный
 * плагин, и он не должен получать внутренний объект `PluginHost`. Здесь —
 * узкий контракт: что установлено, что включено, откуда взято.
 */

export interface PluginInfo {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  /** `bundled` | `exe_sibling` | `user` | `dev` */
  readonly source: string;
  /** Каталог, из которого взят плагин. */
  readonly root: string;
  readonly valid: boolean;
  /** Причина, если `valid: false`. */
  readonly error?: string;
  /** `false` — отключён пользователем. */
  readonly enabled: boolean;
  /** `true` — плагин активен прямо сейчас. */
  readonly active: boolean;
  readonly mtime?: number;
}

export interface PluginRootInfo {
  readonly kind: string;
  readonly path: string;
}

export interface PluginDiagnostic {
  readonly id: string;
  readonly path: string;
  readonly error: string;
}

export interface PluginRegistryService {
  /** Все плагины, которые видит ядро, включая невалидные и отключённые. */
  list(): Promise<PluginInfo[]>;
  /** Причины, по которым плагины не загрузились. */
  diagnostics(): Promise<PluginDiagnostic[]>;
  /** Корни, которые просматриваются: помогает понять «куда ставить». */
  roots(): Promise<PluginRootInfo[]>;
  /** Перечитать каталоги плагинов (после установки или удаления). */
  rescan(): Promise<void>;
}

/** Запись из `plugins_scan`. */
interface RawEntry {
  readonly id: string;
  readonly manifestJson: string;
  readonly root: string;
  readonly source: string;
  readonly valid: boolean;
  readonly error: string | null;
  readonly name: string | null;
  readonly version: string | null;
  readonly mtime: number | null;
  readonly enabled?: boolean;
}

interface ManifestShape {
  readonly name?: string;
  readonly version?: string;
  readonly description?: string;
}

/**
 * Собрать `PluginInfo` из сырой записи бэкенда.
 *
 * `active` берётся из списка активных плагинов хоста: бэкенд не знает, что
 * реально загрузилось, а UI должен различать «включён» и «работает».
 */
export class TauriPluginRegistryService implements PluginRegistryService {
  constructor(private readonly activeIds: () => readonly string[]) {}

  async list(): Promise<PluginInfo[]> {
    const raw = await invoke<RawEntry[]>('plugins_scan');
    const active = new Set(this.activeIds());

    return raw.map((entry) => {
      let manifest: ManifestShape = {};
      try {
        manifest = JSON.parse(entry.manifestJson) as ManifestShape;
      } catch {
        // Битый манифест уже помечен `valid: false`; здесь просто нет полей.
      }
      return {
        id: entry.id,
        name: entry.name ?? manifest.name ?? entry.id,
        version: entry.version ?? manifest.version ?? '0.0.0',
        description: manifest.description,
        source: entry.source,
        root: entry.root,
        valid: entry.valid,
        error: entry.error ?? undefined,
        // Бэкенд отдаёт `enabled`; если поле не пришло (старая сборка) —
        // считаем плагин включённым, чтобы не показывать ложное «отключён».
        enabled: entry.enabled ?? true,
        active: active.has(entry.id),
        mtime: entry.mtime ?? undefined,
      };
    });
  }

  diagnostics(): Promise<PluginDiagnostic[]> {
    return invoke<PluginDiagnostic[]>('plugins_diagnostics');
  }

  roots(): Promise<PluginRootInfo[]> {
    return invoke<PluginRootInfo[]>('plugins_roots');
  }

  async rescan(): Promise<void> {
    await invoke('plugins_rescan');
  }
}
