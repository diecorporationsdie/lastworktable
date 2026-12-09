import { DisposableBase, toDisposable } from './disposable';
import type { Disposable } from './disposable';
import { isolate } from './errors';

/**
 * Подписчик события. Может вернуть промис — шина его не ждёт, но и не
 * оставляет `unhandled rejection`: ошибка асинхронного подписчика попадает
 * в консоль с именем события.
 */
export type Listener<T> = (payload: T) => void | Promise<void>;

export class EventBus extends DisposableBase {
  private readonly listeners = new Map<string, Set<Listener<unknown>>>();

  on<T>(event: string, listener: Listener<T>): Disposable {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<unknown>);

    return toDisposable(() => {
      set.delete(listener as Listener<unknown>);
      if (set.size === 0) this.listeners.delete(event);
    });
  }

  /**
   * Однократная подписка. Нужна для «дождаться готовности»: подписка на
   * `editor:ready`, `explorer:rootChanged` и подобные события, которые
   * приходят ровно один раз за жизнь плагина.
   */
  once<T>(event: string, listener: Listener<T>): Disposable {
    const sub = this.on<T>(event, (payload) => {
      sub.dispose();
      return listener(payload);
    });
    return sub;
  }

  emit<T>(event: string, payload: T): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      isolate(
        () => {
          const result = listener(payload);
          // Асинхронный подписчик не должен превращаться в unhandled rejection.
          if (result instanceof Promise) {
            void result.catch((e: unknown) => {
              console.error(`[event:${event}] async listener failed`, e);
            });
          }
        },
        (e) => console.error(`[event:${event}]`, e),
      );
    }
  }

  /** Сколько подписчиков у события: помогает находить утечки при HMR. */
  listenerCount(event: string): number {
    return this.listeners.get(event)?.size ?? 0;
  }

  /** Все события, на которые кто-то подписан. */
  list(): string[] {
    return [...this.listeners.keys()].sort();
  }

  dispose(): void {
    this.listeners.clear();
    super.dispose();
  }
}