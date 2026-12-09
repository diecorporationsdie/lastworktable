import { DisposableBase, toDisposable } from './disposable';
import type { Disposable } from './disposable';
import { isolateAsync } from './errors';

export type CommandHandler<A = unknown, R = unknown> = (args: A) => Promise<R> | R;

export interface CommandDescriptor {
  readonly id: string;
  readonly description?: string;
  /** Кто зарегистрировал команду: `core` или id плагина. */
  readonly owner?: string;
}

/** Команда не найдена или её обработчик упал. */
export class CommandError extends Error {
  constructor(
    readonly id: string,
    message: string,
    readonly cause?: unknown,
  ) {
    super(`[command:${id}] ${message}`);
    this.name = 'CommandError';
  }
}

export interface CommandResult<R> {
  readonly ok: boolean;
  readonly value?: R;
  readonly error?: unknown;
}

interface CommandEntry {
  readonly handler: CommandHandler<unknown, unknown>;
  readonly description?: string;
  readonly owner?: string;
}

export class CommandRegistry extends DisposableBase {
  private readonly entries = new Map<string, CommandEntry>();

  register<A = void, R = unknown>(
    id: string,
    handler: CommandHandler<A, R>,
    description?: string,
    owner?: string,
  ): Disposable {
    const existing = this.entries.get(id);
    if (existing) {
      throw new CommandError(
        id,
        `команда уже зарегистрирована${existing.owner ? ` плагином "${existing.owner}"` : ''}`,
      );
    }
    const entry: CommandEntry = {
      handler: handler as CommandHandler<unknown, unknown>,
      description,
      owner,
    };
    this.entries.set(id, entry);

    return toDisposable(() => {
      // Удаляем только свою запись: при горячей перезагрузке старый dispose
      // не должен снести команду нового экземпляра плагина.
      if (this.entries.get(id) === entry) this.entries.delete(id);
    });
  }

  /**
   * Выполнить команду, пробрасывая ошибку. Основной способ для нового кода:
   * молчаливый `undefined` в IDE неотличим от «команда ничего не делает».
   */
  async invoke<R = unknown>(id: string, args?: unknown): Promise<R> {
    const entry = this.entries.get(id);
    if (!entry) throw new CommandError(id, 'команда не найдена');
    try {
      return (await entry.handler(args)) as R;
    } catch (e) {
      throw new CommandError(id, e instanceof Error ? e.message : String(e), e);
    }
  }

  /**
   * Выполнить команду, не бросая исключение (обратная совместимость: на этом
   * поведении построены старые плагины).
   */
  execute<R = unknown>(id: string, args?: unknown): Promise<R | undefined> {
    return isolateAsync(
      async () => this.invoke<R>(id, args),
      (e) => console.error(`[command:${id}]`, e),
    );
  }

  /** Выполнить и вернуть результат-объект: удобно для меню и палитры команд. */
  async tryExecute<R = unknown>(id: string, args?: unknown): Promise<CommandResult<R>> {
    try {
      return { ok: true, value: await this.invoke<R>(id, args) };
    } catch (e) {
      return { ok: false, error: e };
    }
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  get(id: string): CommandDescriptor | undefined {
    const entry = this.entries.get(id);
    return entry ? { id, description: entry.description, owner: entry.owner } : undefined;
  }

  /** Список команд с описаниями и владельцем — основа палитры команд. */
  list(): CommandDescriptor[] {
    return [...this.entries.entries()]
      .map(([id, entry]) => ({ id, description: entry.description, owner: entry.owner }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  dispose(): void {
    this.entries.clear();
    super.dispose();
  }
}
