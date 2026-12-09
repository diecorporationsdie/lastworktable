import { invoke } from '@tauri-apps/api/core';

import { toDisposable } from './disposable';
import type { Disposable } from './disposable';

/**
 * Записать строку в файл лога бэкенда.
 *
 * В браузере без Tauri `invoke` нет — тогда молча выходим: лог в консоли
 * остаётся, а падать из-за отсутствия бэкенда нельзя.
 *
 * @param {string} level
 * @param {string} source
 * @param {string} message
 */
async function writeToFile(level: string, source: string, message: string): Promise<void> {
  if (!('__TAURI_INTERNALS__' in globalThis)) return;
  await invoke('app_log', { level, source, message });
}

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
};

export interface LogRecord {
  readonly seq: number;
  /** `performance.now()`-совместимая метка; для человека — `time`. */
  readonly ts: number;
  readonly time: string;
  readonly level: LogLevel;
  /** `plugin:<id>`, `core`, имя сервиса. */
  readonly source: string;
  readonly message: string;
  readonly data?: unknown;
}

/** Скоуп-логгер, который получает плагин. */
export interface Logger {
  trace(message: string, data?: unknown): void;
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  /** Дочерний скоуп: `ctx.log.child('lsp')` → `plugin:editor/lsp`. */
  child(scope: string): Logger;
  /** Включён ли уровень: не собирать дорогие данные впустую. */
  isEnabled(level: LogLevel): boolean;
}

/**
 * Единая точка логирования.
 *
 * Зачем это в ядре, а не `console.log` в плагине:
 *
 * - **Консоль WebView2 не видна пользователю.** В release окно DevTools
 *   закрыто, и `console.error` из плагина пропадает бесследно. Панель «Вывод»
 *   и файл лога получают событие `app:log`.
 * - **Атрибуция.** У каждой записи есть источник (`plugin:editor`), иначе при
 *   десятке плагинов непонятно, кто шумит.
 * - **Кольцевой буфер.** Последние записи доступны без DevTools — через
 *   команду `core.logs` и диагностику плагинов.
 * - **Уровни.** В release `debug` не пишется в файл, но остаётся в буфере.
 */
export class LogService {
  private seq = 0;
  private readonly buffer: LogRecord[] = [];
  private readonly listeners = new Set<(record: LogRecord) => void>();
  private readonly timers = new Map<string, number>();
  private readonly counters: Record<LogLevel, number> = {
    trace: 0,
    debug: 0,
    info: 0,
    warn: 0,
    error: 0,
  };

  constructor(
    private readonly capacity = 1000,
    private readonly minLevel: LogLevel = 'debug',
  ) {}

  scoped(source: string): Logger {
    return this.makeLogger(source);
  }

  /** Записать готовую запись (используется адаптером `app:log` из Rust). */
  record(level: LogLevel, source: string, message: string, data?: unknown): void {
    if (ORDER[level] < ORDER[this.minLevel]) return;
    this.counters[level]++;
    const entry: LogRecord = {
      seq: ++this.seq,
      ts: performance.now(),
      time: new Date().toISOString().slice(11, 23),
      level,
      source,
      message,
      data,
    };
    this.buffer.push(entry);
    if (this.buffer.length > this.capacity) {
      this.buffer.splice(0, this.buffer.length - this.capacity);
    }

    const line = `[${entry.time}] ${level.toUpperCase().padEnd(5)} ${source}: ${message}`;
    if (level === 'error') console.error(line, data ?? '');
    else if (level === 'warn') console.warn(line, data ?? '');
    else if (level === 'debug' || level === 'trace') console.debug(line, data ?? '');

    // Дублируем в файл через бэкенд: пользователь не открывает DevTools, а лог
    // открыть может. Ошибка записи не должна влиять на работу — поэтому без
    // `await` и без проброса.
    if (level !== 'trace') {
      void writeToFile(level, source, message).catch(() => {});
    }

    for (const listener of [...this.listeners]) {
      try {
        listener(entry);
      } catch {
        // Логирование не имеет права падать.
      }
    }
  }

  history(options: { level?: LogLevel; source?: string; limit?: number } = {}): LogRecord[] {
    const min = options.level ? ORDER[options.level] : 0;
    let out = this.buffer.filter(
      (r) =>
        ORDER[r.level] >= min &&
        (options.source === undefined || r.source.startsWith(options.source)),
    );
    const limit = options.limit ?? 200;
    if (out.length > limit) out = out.slice(out.length - limit);
    return out;
  }

  stats(): Record<LogLevel, number> {
    return { ...this.counters };
  }

  onDidLog(listener: (record: LogRecord) => void): Disposable {
    this.listeners.add(listener);
    return toDisposable(() => this.listeners.delete(listener));
  }

  /** Троттлинг: не чаще одного раза в `ms` на ключ. */
  throttled(key: string, ms: number): boolean {
    const now = performance.now();
    const last = this.timers.get(key) ?? -Infinity;
    if (now - last < ms) return false;
    this.timers.set(key, now);
    return true;
  }

  private makeLogger(source: string): Logger {
    const write = (level: LogLevel) => (message: string, data?: unknown) =>
      this.record(level, source, message, data);
    return {
      trace: write('trace'),
      debug: write('debug'),
      info: write('info'),
      warn: write('warn'),
      error: write('error'),
      child: (scope: string) => this.makeLogger(`${source}/${scope}`),
      isEnabled: (level: LogLevel) => ORDER[level] >= ORDER[this.minLevel],
    };
  }
}
