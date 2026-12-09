import { DisposableBase, toDisposable } from './disposable';
import type { Disposable } from './disposable';
import type { CommandRegistry } from './command-registry';

/**
 * Горячие клавиши.
 *
 * Зачем это ядру: каждый плагин вешал свой `document.addEventListener('keydown')`,
 * и два плагина с одним сочетанием срабатывали оба — в непредсказуемом порядке.
 * Здесь одна точка перехвата, явный приоритет и видимые конфликты.
 *
 * Формат: `Ctrl+Shift+P`, `F5`, `Mod+K` (`Mod` = Ctrl на Windows/Linux, Cmd на macOS).
 */

export interface KeybindingOptions {
  /** Приоритет при конфликте: больше — важнее. По умолчанию 0. */
  readonly priority?: number;
  /** Показывать ли в палитре/меню (по умолчанию `true`). */
  readonly description?: string;
}

interface Binding {
  readonly keys: string;
  readonly command: string;
  readonly owner: string;
  readonly priority: number;
  readonly description?: string;
}

function normalize(keys: string): string {
  return keys
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
    .map((p) => (p === 'cmd' || p === 'command' || p === 'win' ? 'meta' : p))
    .join('+');
}

function eventKeys(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('ctrl');
  if (event.shiftKey) parts.push('shift');
  if (event.altKey) parts.push('alt');
  if (event.metaKey) parts.push('meta');
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key.toLowerCase();
  parts.push(key === ' ' ? 'space' : key);
  return parts.join('+');
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export class KeybindingService extends DisposableBase {
  private readonly bindings: Binding[] = [];
  private readonly conflicts: string[] = [];

  constructor(
    private readonly commands: CommandRegistry,
    private readonly isMac: boolean,
  ) {
    super();
  }

  /** Подпись для меню: `ctrl+shift+p` → `Ctrl+Shift+P` (на macOS — `Cmd`). */
  label(keys: string): string {
    return normalize(keys)
      .split('+')
      .map((p) => {
        if (p === 'ctrl') return 'Ctrl';
        if (p === 'meta') return this.isMac ? 'Cmd' : 'Win';
        if (p === 'alt') return this.isMac ? 'Option' : 'Alt';
        if (p === 'shift') return 'Shift';
        if (p.length === 1) return p.toUpperCase();
        return p.charAt(0).toUpperCase() + p.slice(1);
      })
      .join('+');
  }

  /**
   * Зарегистрировать сочетание.
   *
   * Сочетание без модификатора (`F5`, `Escape`) не срабатывает, когда фокус в
   * поле ввода: иначе набор текста в редакторе ломается. Сочетание с Ctrl/Alt/Meta
   * срабатывает всегда — `Ctrl+S` должен сохранять из любого места.
   */
  register(keys: string, command: string, owner: string, options: KeybindingOptions = {}): Disposable {
    const normalized = normalize(keys);
    const conflict = this.bindings.find((b) => b.keys === normalized);
    if (conflict) {
      this.conflicts.push(
        `${keys}: "${command}" (${owner}) перекрывает "${conflict.command}" (${conflict.owner})`,
      );
      if (conflict.priority >= (options.priority ?? 0)) {
        return toDisposable(() => {});
      }
      this.bindings.splice(this.bindings.indexOf(conflict), 1);
    }

    const binding: Binding = {
      keys: normalized,
      command,
      owner,
      priority: options.priority ?? 0,
      description: options.description,
    };
    this.bindings.push(binding);
    return toDisposable(() => {
      const i = this.bindings.indexOf(binding);
      if (i >= 0) this.bindings.splice(i, 1);
    });
  }

  /** Единый обработчик. Возвращает `true`, если событие поглощено. */
  handle(event: KeyboardEvent): boolean {
    if (event.defaultPrevented || event.isComposing) return false;
    const keys = eventKeys(event);
    const binding = this.bindings.find((b) => b.keys === keys);
    if (!binding) return false;

    const hasModifier = event.ctrlKey || event.altKey || event.metaKey;
    if (!hasModifier && isEditable(event.target)) return false;
    if (!this.commands.has(binding.command)) return false;

    event.preventDefault();
    event.stopPropagation();
    void this.commands.execute(binding.command);
    return true;
  }

  isTaken(keys: string): boolean {
    const normalized = normalize(keys);
    return this.bindings.some((b) => b.keys === normalized);
  }

  list(): { readonly keys: string; readonly command: string; readonly owner: string; readonly description?: string }[] {
    return this.bindings
      .map((b) => ({ keys: b.keys, command: b.command, owner: b.owner, description: b.description }))
      .sort((a, b) => a.keys.localeCompare(b.keys));
  }

  /** Конфликты, обнаруженные при регистрации — для панели диагностики. */
  conflictList(): string[] {
    return [...this.conflicts];
  }

  dispose(): void {
    this.bindings.length = 0;
    this.conflicts.length = 0;
    super.dispose();
  }
}
