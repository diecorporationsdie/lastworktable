import { toDisposable } from '../disposable';
import type { Disposable } from '../disposable';
import type { Region, SlotOptions, ZTier } from '../types';
import type { SlotHandle } from '../plugin/api';
import type { UiHost } from '../plugin/ui-host';
import type { LayoutManager } from './layout';
import { ZIndexPool } from './positioning';
import type { ConfirmOptions, NotifyOptions, PromptOptions, UiTheme } from './types';

class SlotImpl implements SlotHandle {
  private disposed = false;

  constructor(
    readonly id: string,
    readonly region: Region,
    readonly element: HTMLElement,
    readonly tier: ZTier,
    readonly zIndex: number,
    private readonly pluginId: string,
    private readonly host: DomUiHost,
  ) {}

  create<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K] {
    return this.element.ownerDocument.createElement(tag);
  }

  addSlot(options: SlotOptions = {}): SlotHandle {
    return this.host.mountSlot(this.pluginId, this.region, this.element, options);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.element.remove();
  }
}

interface ToastEntry {
  readonly el: HTMLElement;
  timer: number | null;
}

interface ModalHandle {
  readonly body: HTMLElement;
  attachActions(spec: {
    confirmLabel: string;
    cancelLabel: string;
    danger: boolean;
    onConfirm: () => void;
    onCancel: () => void;
  }): void;
  onEscape(handler: () => void): void;
  onEnter(handler: () => void): void;
  focusPrimary(): void;
  dispose(): void;
}

/**
 * Единственный экземпляр на приложение: уведомления и модалки нужны каждому
 * плагину, но слой должен быть общий, иначе три плагина дают три стиля и три
 * разных z-index.
 */
class FeedbackLayer {
  private readonly toasts: HTMLElement;
  private readonly modals: HTMLElement;
  private readonly stack = new Map<string, ToastEntry>();
  private counter = 0;

  constructor(overlay: HTMLElement, private readonly zpool: ZIndexPool) {
    this.modals = document.createElement('div');
    this.modals.className = 'ide-modals';
    this.modals.dataset.pluginId = 'core';

    this.toasts = document.createElement('div');
    this.toasts.className = 'ide-toasts';
    this.toasts.dataset.pluginId = 'core';
    this.toasts.setAttribute('aria-live', 'polite');

    overlay.append(this.modals, this.toasts);
  }

  notify(message: string, options: NotifyOptions = {}): Disposable {
    const level = options.level ?? 'info';
    const timeoutMs = options.timeoutMs ?? (level === 'error' ? 8000 : 3500);
    const id = `toast-${++this.counter}`;

    const el = document.createElement('div');
    el.className = `ide-toast ide-toast-${level}`;
    el.dataset.toastId = id;
    el.setAttribute('role', level === 'error' ? 'alert' : 'status');

    const text = document.createElement('span');
    text.className = 'ide-toast-text';
    text.textContent = message;
    el.appendChild(text);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'ide-toast-close';
    close.textContent = '×';
    close.title = 'Закрыть';
    close.setAttribute('aria-label', 'Закрыть уведомление');
    el.appendChild(close);

    const entry: ToastEntry = { el, timer: null };
    const remove = (): void => {
      if (!this.stack.has(id)) return;
      this.stack.delete(id);
      if (entry.timer !== null) window.clearTimeout(entry.timer);
      el.classList.add('leaving');
      window.setTimeout(() => el.remove(), 180);
    };

    close.addEventListener('click', remove);
    this.toasts.appendChild(el);
    if (timeoutMs > 0) entry.timer = window.setTimeout(remove, timeoutMs);
    this.stack.set(id, entry);

    return toDisposable(remove);
  }

  confirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const danger = options.danger === true;
      const root = this.buildModal(options.title ?? 'Подтверждение', danger);

      const p = document.createElement('p');
      p.className = 'ide-modal-text';
      p.textContent = message;
      root.body.appendChild(p);

      const finish = (value: boolean): void => {
        root.dispose();
        resolve(value);
      };

      root.attachActions({
        confirmLabel: options.confirmLabel ?? 'OK',
        cancelLabel: options.cancelLabel ?? 'Отмена',
        danger,
        onConfirm: () => finish(true),
        onCancel: () => finish(false),
      });
      root.onEscape(() => finish(false));
      root.onEnter(() => finish(true));
      queueMicrotask(() => root.focusPrimary());
    });
  }

  prompt(message: string, options: PromptOptions = {}): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      const root = this.buildModal(options.title ?? 'Ввод', false);

      const p = document.createElement('p');
      p.className = 'ide-modal-text';
      p.textContent = message;
      root.body.appendChild(p);

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'ide-modal-input';
      input.value = options.value ?? '';
      input.placeholder = options.placeholder ?? '';
      input.spellcheck = false;
      root.body.appendChild(input);

      const error = document.createElement('p');
      error.className = 'ide-modal-error';
      error.hidden = true;
      root.body.appendChild(error);

      const finish = (value: string | null): void => {
        root.dispose();
        resolve(value);
      };

      const submit = (): void => {
        const value = input.value;
        const problem = options.validate?.(value) ?? null;
        if (problem) {
          error.textContent = problem;
          error.hidden = false;
          input.focus();
          return;
        }
        finish(value);
      };

      root.attachActions({
        confirmLabel: options.confirmLabel ?? 'OK',
        cancelLabel: 'Отмена',
        danger: false,
        onConfirm: submit,
        onCancel: () => finish(null),
      });
      root.onEscape(() => finish(null));
      root.onEnter(submit);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
    });
  }

  dispose(): void {
    for (const [, entry] of this.stack) {
      if (entry.timer !== null) window.clearTimeout(entry.timer);
      entry.el.remove();
    }
    this.stack.clear();
    this.modals.remove();
    this.toasts.remove();
  }

  private buildModal(title: string, danger: boolean): ModalHandle {
    const root = document.createElement('div');
    root.className = 'ide-modal-backdrop';
    root.dataset.danger = danger ? 'true' : 'false';
    root.style.zIndex = String(this.zpool.next('modal'));

    const card = document.createElement('div');
    card.className = 'ide-modal-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');

    const head = document.createElement('div');
    head.className = 'ide-modal-head';
    const h = document.createElement('h2');
    h.className = 'ide-modal-title';
    h.textContent = title;
    head.appendChild(h);
    card.appendChild(head);

    const body = document.createElement('div');
    body.className = 'ide-modal-body';
    card.appendChild(body);

    root.appendChild(card);
    this.modals.appendChild(root);

    const listeners: (() => void)[] = [];

    return {
      body,
      attachActions: (spec) => {
        const actions = document.createElement('div');
        actions.className = 'ide-modal-actions';

        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'ide-modal-btn';
        cancel.textContent = spec.cancelLabel;
        cancel.addEventListener('click', spec.onCancel);

        const confirm = document.createElement('button');
        confirm.type = 'button';
        confirm.className = `ide-modal-btn primary${spec.danger ? ' danger' : ''}`;
        confirm.textContent = spec.confirmLabel;
        confirm.addEventListener('click', spec.onConfirm);

        actions.append(cancel, confirm);
        card.appendChild(actions);

        // Клик по подложке — отмена. Слушаем на mousedown, чтобы выделение
        // текста внутри карточки не закрывало диалог.
        root.addEventListener('mousedown', (e) => {
          if (e.target === root) spec.onCancel();
        });
      },
      onEscape: (handler) => {
        const fn = (e: KeyboardEvent): void => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          handler();
        };
        document.addEventListener('keydown', fn, true);
        listeners.push(() => document.removeEventListener('keydown', fn, true));
      },
      onEnter: (handler) => {
        const fn = (e: KeyboardEvent): void => {
          if (e.key !== 'Enter' || e.isComposing) return;
          const target = e.target;
          // Enter внутри textarea — перенос строки, а не подтверждение.
          if (target instanceof HTMLTextAreaElement) return;
          e.preventDefault();
          e.stopPropagation();
          handler();
        };
        document.addEventListener('keydown', fn, true);
        listeners.push(() => document.removeEventListener('keydown', fn, true));
      },
      focusPrimary: () => {
        const target =
          card.querySelector<HTMLElement>('.ide-modal-btn.primary') ??
          card.querySelector<HTMLElement>('.ide-modal-input') ??
          card.querySelector<HTMLElement>('.ide-modal-btn');
        target?.focus();
      },
      dispose: () => {
        for (const off of listeners) off();
        listeners.length = 0;
        root.remove();
      },
    };
  }
}

export interface UiHostOptions {
  readonly layout: LayoutManager;
  readonly theme: UiTheme;
}

export class DomUiHost implements UiHost {
  private counter = 0;
  private readonly zpool = new ZIndexPool();
  private readonly feedback: FeedbackLayer;

  constructor(private readonly options: UiHostOptions) {
    this.feedback = new FeedbackLayer(options.layout.region('overlay'), this.zpool);
  }

  get layout(): LayoutManager {
    return this.options.layout;
  }

  get theme(): UiTheme {
    return this.options.theme;
  }

  slot(pluginId: string, region: Region, options: SlotOptions = {}): Promise<SlotHandle> {
    const container = this.options.layout.region(region);
    return Promise.resolve(this.mountSlot(pluginId, region, container, options));
  }

  notify(_pluginId: string, message: string, options: NotifyOptions = {}): Disposable {
    return this.feedback.notify(message, options);
  }

  confirm(_pluginId: string, message: string, options?: ConfirmOptions): Promise<boolean> {
    return this.feedback.confirm(message, options);
  }

  prompt(_pluginId: string, message: string, options?: PromptOptions): Promise<string | null> {
    return this.feedback.prompt(message, options);
  }

  mountSlot(
    pluginId: string,
    region: Region,
    container: HTMLElement,
    options: SlotOptions = {},
  ): SlotHandle {
    const position = options.position ?? 'relative';
    const tier = options.tier ?? (region === 'overlay' ? 'overlay' : 'normal');
    const scroll = options.scroll ?? true;
    const grow = options.grow ?? false;
    const zIndex = this.zpool.next(tier);
    const id = `${pluginId}:${region}:${++this.counter}`;

    const element = document.createElement('div');
    element.className = `ide-slot plugin-${pluginId}`;
    element.dataset.pluginId = pluginId;
    element.dataset.region = region;
    element.dataset.slotId = id;
    element.dataset.position = position;
    element.dataset.tier = tier;
    // По умолчанию слот не растягивается: панели в sidebar должны идти друг
    // за другом, а не делить высоту поровну.
    element.dataset.grow = grow ? 'true' : 'false';
    element.style.zIndex = String(zIndex);
    if (!scroll) element.style.overflow = 'hidden';
    container.appendChild(element);

    return new SlotImpl(id, region, element, tier, zIndex, pluginId, this);
  }

  dispose(): void {
    this.feedback.dispose();
  }
}

/** Тема на основе CSS-переменных документа. */
export class DomTheme implements UiTheme {
  readonly dark = true;

  token(name: string): string {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value;
  }

  setToken(name: string, value: string): void {
    document.documentElement.style.setProperty(name, value);
  }
}
