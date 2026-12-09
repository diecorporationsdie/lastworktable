import { invoke } from '@tauri-apps/api/core';

export interface StorageNamespace {
  get<T>(key: string, fallback?: T): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  has(key: string): Promise<boolean>;
  keys(): Promise<string[]>;
  /** Снимок namespace целиком — для диагностики и экспорта. */
  all(): Promise<Record<string, unknown>>;
  /** Удалить все ключи namespace. */
  clear(): Promise<void>;
}

export interface StorageBackend {
  read(namespace: string): Promise<Record<string, unknown>>;
  write(namespace: string, data: Record<string, unknown>): Promise<void>;
}

export class MemoryStorageBackend implements StorageBackend {
  private readonly data = new Map<string, Record<string, unknown>>();

  read(namespace: string): Promise<Record<string, unknown>> {
    return Promise.resolve({ ...(this.data.get(namespace) ?? {}) });
  }

  write(namespace: string, data: Record<string, unknown>): Promise<void> {
    this.data.set(namespace, { ...data });
    return Promise.resolve();
  }
}

interface NamespaceState {
  /** Разрешённый промис загрузки: второй `get` не читает диск повторно. */
  loaded: Promise<Record<string, unknown>> | null;
  data: Record<string, unknown>;
  /** Очередь записей: порядок не должен зависеть от скорости диска. */
  queue: Promise<void>;
}

/**
 * Персистентное хранилище: namespace → JSON-объект.
 *
 * Гарантии:
 *
 * - **Один `read` на namespace.** Раньше два параллельных `get` могли начать
 *   два чтения, а `set` — получить объект, который уже не является тем, что
 *   лежит в кэше; часть записей при этом терялась. Теперь загрузка мемоизирована.
 * - **Записи одного namespace сериализуются.** Два плагина, пишущих соседние
 *   ключи, не перетирают друг друга.
 * - **Сбой записи не ломает кэш.** Ошибка возвращается вызывающему, данные в
 *   памяти остаются согласованными.
 */
export class Storage {
  private readonly states = new Map<string, NamespaceState>();

  constructor(private readonly backend: StorageBackend) {}

  namespace(name: string): StorageNamespace {
    const state = this.stateOf(name);

    const load = (): Promise<Record<string, unknown>> => {
      if (!state.loaded) {
        state.loaded = this.backend
          .read(name)
          .then((data) => {
            state.data = data;
            return state.data;
          })
          .catch((e: unknown) => {
            // Битый файл бэкенд уже отложил в `.corrupt-*.json`; IDE должна
            // запуститься, а не упасть на настройках.
            console.warn('[storage] read failed', name, e);
            state.data = {};
            return state.data;
          });
      }
      return state.loaded;
    };

    const enqueue = (task: () => Promise<void>): Promise<void> => {
      const next = state.queue.then(task, task);
      // Очередь не должна «залипать» после ошибки: храним проглоченную копию.
      state.queue = next.catch(() => {});
      return next;
    };

    const flush = (): Promise<void> =>
      enqueue(async () => {
        await load();
        await this.backend.write(name, { ...state.data });
      });

    return {
      async get<T>(key: string, fallback?: T): Promise<T | undefined> {
        await load();
        return key in state.data ? (state.data[key] as T) : fallback;
      },
      async set<T>(key: string, value: T): Promise<void> {
        await load();
        state.data[key] = value;
        await flush();
      },
      async delete(key: string): Promise<void> {
        await load();
        if (!(key in state.data)) return;
        delete state.data[key];
        await flush();
      },
      async has(key: string): Promise<boolean> {
        await load();
        return key in state.data;
      },
      async keys(): Promise<string[]> {
        await load();
        return Object.keys(state.data);
      },
      async all(): Promise<Record<string, unknown>> {
        await load();
        return { ...state.data };
      },
      async clear(): Promise<void> {
        await load();
        state.data = {};
        await flush();
      },
    };
  }

  /** Дождаться всех незавершённых записей (нужно при выходе). */
  async flush(): Promise<void> {
    await Promise.all([...this.states.values()].map((s) => s.queue));
  }

  private stateOf(name: string): NamespaceState {
    let state = this.states.get(name);
    if (!state) {
      state = { loaded: null, data: {}, queue: Promise.resolve() };
      this.states.set(name, state);
    }
    return state;
  }
}

export class TauriStorageBackend implements StorageBackend {
  async read(namespace: string): Promise<Record<string, unknown>> {
    try {
      const data = await invoke<unknown>('storage_read', { namespace });
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        return data as Record<string, unknown>;
      }
      return {};
    } catch (e) {
      // Битый файл бэкенд уже отложил в `.corrupt-*.json`; IDE должна
      // запуститься, а не упасть на настройках.
      console.warn('[storage] read failed', namespace, e);
      return {};
    }
  }

  async write(namespace: string, data: Record<string, unknown>): Promise<void> {
    try {
      await invoke('storage_write', { namespace, data, merge: false });
    } catch (e) {
      console.warn('[storage] write failed', namespace, e);
      throw e;
    }
  }
}
