import type { Disposable } from '../disposable';

export type NotifyLevel = 'info' | 'success' | 'warn' | 'error';

export interface NotifyOptions {
  readonly level?: NotifyLevel;
  /** `0` — не закрывать автоматически. */
  readonly timeoutMs?: number;
}

export interface ConfirmOptions {
  readonly title?: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  /** Красная кнопка подтверждения: удаление, перезапись. */
  readonly danger?: boolean;
}

export interface PromptOptions {
  readonly title?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly confirmLabel?: string;
  /** Вернуть текст ошибки, чтобы не закрывать диалог. */
  readonly validate?: (value: string) => string | null;
}

/**
 * Уведомления и модалки.
 *
 * Почему в ядре: каждый плагин писал свой `Modal` (menubar, explorer), и они
 * расходились по стилю, z-index и обработке Esc. Один слой — одно поведение.
 */
export interface UiFeedback {
  notify(message: string, options?: NotifyOptions): Disposable;
  confirm(message: string, options?: ConfirmOptions): Promise<boolean>;
  prompt(message: string, options?: PromptOptions): Promise<string | null>;
}

/** Тема: плагины берут цвета отсюда, а не хардкодят. */
export interface UiTheme {
  /** Значение CSS-переменной, например `--ide-bg`. */
  token(name: string): string;
  /** Установить CSS-переменную (тема, плотность). */
  setToken(name: string, value: string): void;
  /** `true`, если включена тёмная тема. */
  readonly dark: boolean;
}
