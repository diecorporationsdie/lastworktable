import type { Disposable } from '../disposable';
import type { AppDirs, AppInfo, EnvironmentService } from '../env';
import type { KeybindingOptions } from '../keybindings';
import type { LogLevel, Logger } from '../log';
import type { PluginManifest, Region, SlotOptions, ZTier } from '../types';
import type { CapabilityDescriptor, CapabilityHandle, CapabilityMutator } from './capability';
import type { InputHandler, OutputListener } from './io';
import type { PluginStatusResult } from './status';

export interface SlotHandle extends Disposable {
  readonly id: string;
  readonly region: Region;
  readonly element: HTMLElement;
  readonly tier: ZTier;
  readonly zIndex: number;
  create<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K];
  addSlot(options?: SlotOptions): SlotHandle;
}

export interface PluginCommandsApi {
  register<A = void, R = unknown>(
    id: string,
    handler: (args: A) => Promise<R> | R,
    description?: string,
  ): Disposable;
  /** Выполнить и получить значение; `undefined`, если команда упала. */
  execute<R = unknown>(id: string, args?: unknown): Promise<R | undefined>;
  /** Выполнить; бросает `CommandError`, если команды нет или обработчик упал. */
  invoke<R = unknown>(id: string, args?: unknown): Promise<R>;
  /** Выполнить без исключения: `{ ok, value | error }`. */
  tryExecute<R = unknown>(
    id: string,
    args?: unknown,
  ): Promise<{ readonly ok: boolean; readonly value?: R; readonly error?: unknown }>;
  has(id: string): boolean;
  /** Все команды с описанием и владельцем — основа палитры команд. */
  list(): { readonly id: string; readonly description?: string; readonly owner?: string }[];
}

export interface PluginEventsApi {
  on<T>(event: string, listener: (payload: T) => void | Promise<void>): Disposable;
  once<T>(event: string, listener: (payload: T) => void | Promise<void>): Disposable;
  emit<T>(event: string, payload: T): void;
  listenerCount(event: string): number;
  /** Имена событий, на которые кто-то подписан (диагностика утечек). */
  list(): string[];
}

export interface PluginUiApi {
  slot(region: Region, options?: SlotOptions): Promise<SlotHandle>;
  /** Уведомление в правом нижнем углу. Возвращает Disposable для закрытия. */
  notify(
    message: string,
    options?: { level?: 'info' | 'success' | 'warn' | 'error'; timeoutMs?: number },
  ): Disposable;
  /** Модальное подтверждение. `true` — пользователь согласился. */
  confirm(
    message: string,
    options?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean },
  ): Promise<boolean>;
  /** Модальный ввод строки. `null` — отмена. */
  prompt(
    message: string,
    options?: {
      title?: string;
      value?: string;
      placeholder?: string;
      confirmLabel?: string;
      /** Вернуть текст ошибки, чтобы не закрывать диалог. */
      validate?: (value: string) => string | null;
    },
  ): Promise<string | null>;
}

export interface PluginServicesApi {
  get<T = unknown>(name: string): Promise<T | undefined>;
}

export interface PluginStorageApi {
  get<T>(key: string, fallback?: T): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  has(key: string): Promise<boolean>;
  keys(): Promise<string[]>;
  /** Снимок namespace целиком — для экспорта и диагностики. */
  all(): Promise<Record<string, unknown>>;
  clear(): Promise<void>;
}

export interface PluginIoApi {
  publish(outputId: string, value: unknown): Promise<PluginStatusResult>;
  onInput(inputId: string, handler: InputHandler): Promise<Disposable>;
  subscribe(pluginId: string, outputId: string, listener: OutputListener): Promise<Disposable>;
  inject(pluginId: string, inputId: string, value: unknown): Promise<PluginStatusResult>;
}

export interface PluginCapabilitiesApi {
  provide<T>(capabilityId: string, api: T): Promise<PluginStatusResult>;
  handle<T = unknown>(pluginId: string, capabilityId: string): Promise<CapabilityHandle<T> | null>;
  find<T = unknown>(capabilityId: string): Promise<CapabilityHandle<T> | null>;
  all<T = unknown>(capabilityId: string): Promise<CapabilityHandle<T>[]>;
  list(): Promise<CapabilityDescriptor[]>;
  /**
   * Дождаться появления capability. Это заменяет `setTimeout`-ретраи: плагин
   * может быть активирован раньше провайдера (опциональная зависимость,
   * установка на ходу, горячая перезагрузка).
   */
  waitFor<T = unknown>(
    capabilityId: string,
    options?: { version?: string; timeoutMs?: number },
  ): Promise<CapabilityHandle<T> | null>;
  /** Подписка на появление и исчезновение провайдеров. */
  onChange(
    listener: (change: {
      readonly type: 'provided' | 'removed';
      readonly pluginId: string;
      readonly capabilityId: string;
      readonly version?: string;
    }) => void,
  ): Disposable;
  inject<T = unknown, R = unknown>(
    pluginId: string,
    capabilityId: string,
    mutator: CapabilityMutator<T, R>,
  ): Promise<PluginStatusResult<R>>;
}

export interface PluginSubscriptions {
  add(disposable: Disposable): Disposable;
  readonly size: number;
}

/** Окружение, доступное плагину. */
export interface PluginEnvironment {
  readonly pluginId: string;
  readonly app: AppInfo;
  readonly platform: EnvironmentService['platform'];
  dirs(): Promise<AppDirs>;
}

export interface PluginKeybindingsApi {
  register(keys: string, command: string, options?: KeybindingOptions): Disposable;
  isTaken(keys: string): boolean;
  list(): { readonly keys: string; readonly command: string; readonly owner: string; readonly description?: string }[];
}

export interface PluginContext {
  readonly manifest: Readonly<PluginManifest>;
  readonly commands: PluginCommandsApi;
  readonly events: PluginEventsApi;
  readonly ui: PluginUiApi;
  readonly services: PluginServicesApi;
  readonly storage: PluginStorageApi;
  readonly io: PluginIoApi;
  readonly capabilities: PluginCapabilitiesApi;
  readonly subscriptions: PluginSubscriptions;
  /** Логгер с префиксом плагина: попадает в консоль и в диагностику. */
  readonly log: Logger;
  /** Окружение: версия IDE, платформа, пути. */
  readonly env: PluginEnvironment;
  /** Горячие клавиши: единая точка вместо своих `keydown`-слушателей. */
  readonly keybindings: PluginKeybindingsApi;
  /** Текущий уровень логирования (можно поднять из настроек). */
  readonly logLevel: LogLevel;
}

export interface PluginModule {
  activate?(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
