import { invoke } from '@tauri-apps/api/core';

/**
 * Окружение IDE: версия, платформа, пути.
 *
 * Плагину это нужно постоянно: показать версию в «О программе», выбрать
 * разделитель пути, положить кэш в `appDirs().cache`. Раньше каждый плагин
 * дёргал `invoke('app_info')` сам и сам разбирался с тем, что вне Tauri вызов
 * падает.
 */
export interface AppInfo {
  readonly name: string;
  readonly version: string;
  readonly platform: string;
  readonly arch: string;
  readonly debug: boolean;
  readonly logDir: string | null;
}

export interface AppDirs {
  readonly home: string | null;
  readonly config: string | null;
  readonly data: string | null;
  readonly localData: string | null;
  readonly cache: string | null;
  readonly log: string | null;
  readonly resource: string | null;
  readonly exe: string | null;
  readonly cwd: string | null;
  readonly desktop: string | null;
  readonly documents: string | null;
  readonly temp: string;
}

const FALLBACK: AppInfo = {
  name: 'LAST WORK TABLE',
  version: '0.0.0',
  platform: 'unknown',
  arch: 'unknown',
  debug: true,
  logDir: null,
};

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI__' in window;
}

/**
 * Путь, разделитель и прочие мелочи платформы. Раньше каждый плагин
 * реализовывал свой `joinPath` и свой `cleanPath` — и они расходились в
 * поведении (например, при смешанных `/` и `\`).
 */
export class Platform {
  readonly sep: string;
  readonly isWindows: boolean;
  readonly isMac: boolean;
  readonly isLinux: boolean;

  constructor(readonly info: AppInfo) {
    this.isWindows = info.platform === 'windows';
    this.isMac = info.platform === 'macos';
    this.isLinux = info.platform === 'linux';
    this.sep = this.isWindows ? '\\' : '/';
  }

  /** Собрать путь из частей, не дублируя разделители. */
  join(...parts: (string | null | undefined)[]): string {
    const clean = parts
      .filter((p): p is string => typeof p === 'string' && p.length > 0)
      .map((p, i) => {
        let s = p.replace(/[\\/]+/g, this.sep);
        if (i > 0) s = s.replace(new RegExp(`^\\${this.sep}+`), '');
        if (i < parts.length - 1) s = s.replace(new RegExp(`\\${this.sep}+$`), '');
        return s;
      });
    return clean.join(this.sep);
  }

  /** Последний компонент пути. */
  basename(path: string): string {
    const parts = path.split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] ?? path;
  }

  /** Каталог без последнего компонента. */
  dirname(path: string): string {
    const normalized = path.replace(/[\\/]+/g, this.sep);
    const idx = normalized.lastIndexOf(this.sep);
    if (idx <= 0) return normalized.slice(0, idx + 1) || this.sep;
    return normalized.slice(0, idx);
  }

  /** Расширение в нижнем регистре, без точки. */
  extname(path: string): string {
    const base = this.basename(path);
    const dot = base.lastIndexOf('.');
    if (dot <= 0) return '';
    return base.slice(dot + 1).toLowerCase();
  }

  /** Убрать парные кавычки: Windows «Копировать как путь» кладёт путь в `"…"`. */
  cleanPath(raw: string): string {
    const s = String(raw ?? '').trim();
    if (s.length < 2) return s;
    const first = s[0];
    const last = s[s.length - 1];
    if ((first === '"' || first === "'" || first === '`') && first === last) {
      return s.slice(1, -1).trim();
    }
    return s;
  }

  /** Относительный путь от `root`; `null`, если путь вне корня. */
  relative(root: string, path: string): string | null {
    const norm = (p: string) => p.replace(/[\\/]+/g, this.sep).replace(new RegExp(`\\${this.sep}+$`), '');
    const r = norm(root);
    const p = norm(path);
    const cmp = this.isWindows ? (a: string, b: string) => a.toLowerCase() === b.toLowerCase() : (a: string, b: string) => a === b;
    if (cmp(r, p)) return '';
    const prefix = `${r}${this.sep}`;
    if (this.isWindows ? p.toLowerCase().startsWith(prefix.toLowerCase()) : p.startsWith(prefix)) {
      return p.slice(prefix.length);
    }
    return null;
  }

  /** `true`, если путь — предок или совпадает. */
  isInside(root: string, path: string): boolean {
    return this.relative(root, path) !== null;
  }
}

export interface EnvironmentService {
  readonly info: AppInfo;
  readonly platform: Platform;
  dirs(): Promise<AppDirs>;
}

export class CoreEnvironment implements EnvironmentService {
  readonly platform: Platform;

  constructor(readonly info: AppInfo) {
    this.platform = new Platform(info);
  }

  async dirs(): Promise<AppDirs> {
    if (!isTauri()) {
      return {
        home: null,
        config: null,
        data: null,
        localData: null,
        cache: null,
        log: null,
        resource: null,
        exe: null,
        cwd: null,
        desktop: null,
        documents: null,
        temp: '',
      };
    }
    try {
      return await invoke<AppDirs>('fs_app_dirs');
    } catch {
      return {
        home: null,
        config: null,
        data: null,
        localData: null,
        cache: null,
        log: null,
        resource: null,
        exe: null,
        cwd: null,
        desktop: null,
        documents: null,
        temp: '',
      };
    }
  }

  static async load(): Promise<CoreEnvironment> {
    if (!isTauri()) return new CoreEnvironment(FALLBACK);
    try {
      const info = await invoke<AppInfo>('app_info');
      return new CoreEnvironment(info);
    } catch {
      return new CoreEnvironment(FALLBACK);
    }
  }
}
