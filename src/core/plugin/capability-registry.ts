import { DisposableBase, DisposableStore, toDisposable } from '../disposable';
import type { Disposable } from '../disposable';
import { satisfies } from '../util/semver';
import type {
  CapabilityDescriptor,
  CapabilityHandle,
  CapabilityMutator,
} from './capability';
import { PluginStatus } from './status';
import type { PluginStatusResult } from './status';

interface ProviderRecord {
  readonly pluginId: string;
  readonly capabilityId: string;
  readonly version: string;
  readonly description?: string;
  readonly api: unknown;
  readonly injects: DisposableStore;
  readonly removedListeners: Set<() => void>;
  alive: boolean;
}

function key(pluginId: string, capabilityId: string): string {
  return `${pluginId}:${capabilityId}`;
}

class CapabilityHandleImpl<T> implements CapabilityHandle<T> {
  private disposed = false;

  constructor(private readonly record: ProviderRecord) {}

  get pluginId(): string {
    return this.record.pluginId;
  }

  get capabilityId(): string {
    return this.record.capabilityId;
  }

  get version(): string {
    return this.record.version;
  }

  get api(): T {
    if (!this.alive) throw new Error(`Capability ${this.capabilityId} no longer available`);
    return this.record.api as T;
  }

  get alive(): boolean {
    return this.record.alive && !this.disposed;
  }

  onRemoved(listener: () => void): Disposable {
    // Подписка на уже мёртвый провайдер должна сработать сразу, иначе
    // потребитель навсегда останется ждать события, которое не придёт.
    if (!this.record.alive) {
      listener();
      return toDisposable(() => {});
    }
    this.record.removedListeners.add(listener);
    return toDisposable(() => this.record.removedListeners.delete(listener));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.record.removedListeners.clear();
  }
}

export type CapabilityChange =
  | {
      readonly type: 'provided';
      readonly pluginId: string;
      readonly capabilityId: string;
      readonly version: string;
    }
  | {
      readonly type: 'removed';
      readonly pluginId: string;
      readonly capabilityId: string;
    };

export class CapabilityRegistry extends DisposableBase {
  private readonly providers = new Map<string, ProviderRecord>();
  private readonly byCapability = new Map<string, Set<string>>();
  /** Индекс «плагин → его capability»: раньше удаление шло по префиксу строки. */
  private readonly byPlugin = new Map<string, Set<string>>();
  private readonly changeListeners = new Set<(change: CapabilityChange) => void>();
  private readonly waiters = new Set<{
    capabilityId: string;
    version?: string;
    resolve: (handle: CapabilityHandle<unknown> | null) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  provide(
    pluginId: string,
    capabilityId: string,
    version: string,
    api: unknown,
    description?: string,
  ): Disposable {
    const k = key(pluginId, capabilityId);
    if (this.providers.has(k)) {
      throw new Error(`Capability already provided: ${k}`);
    }

    const record: ProviderRecord = {
      pluginId,
      capabilityId,
      version,
      description,
      api,
      injects: new DisposableStore(),
      removedListeners: new Set(),
      alive: true,
    };
    this.providers.set(k, record);
    this.index(this.byCapability, capabilityId, k);
    this.index(this.byPlugin, pluginId, k);
    this.notify({ type: 'provided', pluginId, capabilityId, version });
    this.settleWaiters();

    return toDisposable(() => this.remove(pluginId, capabilityId));
  }

  /**
   * Дождаться появления capability. Это ключевая вещь для DX: порядок
   * активации зависит от графа зависимостей, а `requires` покрывает не всё
   * (опциональные зависимости, плагины, установленные позже). Без такого
   * ожидания автор плагина пишет `setTimeout(retry, 100)`.
   *
   * `timeoutMs = 0` — ждать бессрочно.
   */
  waitFor<T = unknown>(
    capabilityId: string,
    options: { version?: string; timeoutMs?: number } = {},
  ): Promise<CapabilityHandle<T> | null> {
    const existing = this.find<T>(capabilityId);
    if (existing) return Promise.resolve(existing);

    const timeoutMs = options.timeoutMs ?? 10_000;
    return new Promise<CapabilityHandle<T> | null>((resolve) => {
      const waiter = {
        capabilityId,
        version: options.version,
        resolve: resolve as (h: CapabilityHandle<unknown> | null) => void,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          resolve(null);
        }, timeoutMs),
      };
      if (timeoutMs <= 0) clearTimeout(waiter.timer);
      this.waiters.add(waiter);
    });
  }

  /** Подписка на появление/исчезновение провайдеров — без polling. */
  onDidChange(listener: (change: CapabilityChange) => void): Disposable {
    this.changeListeners.add(listener);
    return toDisposable(() => this.changeListeners.delete(listener));
  }

  handle<T = unknown>(pluginId: string, capabilityId: string): CapabilityHandle<T> | null {
    const record = this.providers.get(key(pluginId, capabilityId));
    return record ? new CapabilityHandleImpl<T>(record) : null;
  }

  find<T = unknown>(capabilityId: string): CapabilityHandle<T> | null {
    const list = this.providersOf<T>(capabilityId);
    return list[0] ?? null;
  }

  providersOf<T = unknown>(capabilityId: string): CapabilityHandle<T>[] {
    const keys = this.byCapability.get(capabilityId);
    if (!keys) return [];
    const out: CapabilityHandle<T>[] = [];
    for (const k of keys) {
      const record = this.providers.get(k);
      if (record?.alive) out.push(new CapabilityHandleImpl<T>(record));
    }
    return out;
  }

  list(): CapabilityDescriptor[] {
    return [...this.providers.values()]
      .filter((r) => r.alive)
      .map((r) => ({
        pluginId: r.pluginId,
        capabilityId: r.capabilityId,
        version: r.version,
        description: r.description,
      }))
      .sort((a, b) => a.capabilityId.localeCompare(b.capabilityId));
  }

  satisfiesRequirement(capabilityId: string, versionRange?: string): boolean {
    const keys = this.byCapability.get(capabilityId);
    if (!keys || keys.size === 0) return false;
    if (!versionRange) {
      for (const k of keys) {
        if (this.providers.get(k)?.alive) return true;
      }
      return false;
    }
    for (const k of keys) {
      const record = this.providers.get(k);
      if (record?.alive && satisfies(record.version, versionRange)) return true;
    }
    return false;
  }

  async inject<T = unknown, R = unknown>(
    pluginId: string,
    capabilityId: string,
    mutator: CapabilityMutator<T, R>,
  ): Promise<PluginStatusResult<R>> {
    const record = this.providers.get(key(pluginId, capabilityId));
    if (!record || !record.alive) {
      return {
        code: PluginStatus.NOT_FOUND,
        message: `capability ${pluginId}:${capabilityId} not available`,
      };
    }
    try {
      const result = await mutator(record.api as T);
      const disposable = isDisposable(result) ? result : undefined;
      if (disposable) record.injects.add(disposable);
      return { code: PluginStatus.OK, value: disposable ? undefined : (result as R | undefined) };
    } catch (e) {
      return { code: PluginStatus.INTERNAL_ERROR, message: String(e) };
    }
  }

  dropPlugin(pluginId: string): void {
    const keys = this.byPlugin.get(pluginId);
    if (!keys) return;
    for (const k of [...keys]) {
      const record = this.providers.get(k);
      if (record) this.remove(record.pluginId, record.capabilityId);
    }
    this.byPlugin.delete(pluginId);
  }

  dispose(): void {
    for (const record of this.providers.values()) {
      this.markDead(record);
    }
    this.providers.clear();
    this.byCapability.clear();
    this.byPlugin.clear();
    this.changeListeners.clear();
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.waiters.clear();
    super.dispose();
  }

  private notify(change: CapabilityChange): void {
    for (const listener of [...this.changeListeners]) {
      try {
        listener(change);
      } catch (e) {
        console.error('[capability] change listener failed', e);
      }
    }
  }

  private settleWaiters(): void {
    if (this.waiters.size === 0) return;
    for (const waiter of [...this.waiters]) {
      if (!this.satisfiesRequirement(waiter.capabilityId, waiter.version)) continue;
      const handle = this.find(waiter.capabilityId);
      if (!handle) continue;
      this.waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(handle);
    }
  }

  private index(index: Map<string, Set<string>>, name: string, k: string): void {
    let set = index.get(name);
    if (!set) {
      set = new Set();
      index.set(name, set);
    }
    set.add(k);
  }

  private unindex(index: Map<string, Set<string>>, name: string, k: string): void {
    const set = index.get(name);
    if (!set) return;
    set.delete(k);
    if (set.size === 0) index.delete(name);
  }

  private remove(pluginId: string, capabilityId: string): void {
    const k = key(pluginId, capabilityId);
    const record = this.providers.get(k);
    if (!record) return;
    this.providers.delete(k);
    this.unindex(this.byCapability, capabilityId, k);
    this.unindex(this.byPlugin, pluginId, k);
    this.markDead(record);
    this.notify({ type: 'removed', pluginId, capabilityId });
  }

  private markDead(record: ProviderRecord): void {
    if (!record.alive) return;
    record.alive = false;
    for (const l of [...record.removedListeners]) {
      try {
        l();
      } catch (e) {
        console.error('[capability] removed listener failed', e);
      }
    }
    record.removedListeners.clear();
    try {
      record.injects.dispose();
    } catch (e) {
      console.error('[capability] injects dispose failed', e);
    }
  }
}

function isDisposable(value: unknown): value is Disposable {
  return (
    typeof value === 'object' &&
    value !== null &&
    'dispose' in value &&
    typeof (value as { dispose?: unknown }).dispose === 'function'
  );
}
