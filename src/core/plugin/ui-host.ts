import { toDisposable } from '../disposable';
import type { Disposable } from '../disposable';
import type { Region, SlotOptions } from '../types';
import type { SlotHandle } from './api';
import type { ConfirmOptions, NotifyOptions, PromptOptions, UiTheme } from '../ui/types';

export interface UiHost {
  slot(pluginId: string, region: Region, options?: SlotOptions): Promise<SlotHandle>;
  notify(pluginId: string, message: string, options?: NotifyOptions): Disposable;
  confirm(pluginId: string, message: string, options?: ConfirmOptions): Promise<boolean>;
  prompt(pluginId: string, message: string, options?: PromptOptions): Promise<string | null>;
  readonly theme: UiTheme;
  dispose(): void;
}

/** Заглушка для тестов и headless-режима. */
export class NullUiHost implements UiHost {
  private counter = 0;

  readonly theme: UiTheme = {
    token: () => '',
    setToken: () => {},
    dark: true,
  };

  slot(pluginId: string, region: Region, _options?: SlotOptions): Promise<SlotHandle> {
    const element = document.createElement('div');
    const id = `null:${pluginId}:${region}:${++this.counter}`;
    return Promise.resolve({
      id,
      region,
      element,
      tier: 'normal',
      zIndex: 0,
      create: <K extends keyof HTMLElementTagNameMap>(tag: K) =>
        element.ownerDocument.createElement(tag),
      addSlot: () => {
        throw new Error('NullUiHost does not support nested slots');
      },
      dispose: () => element.remove(),
    });
  }

  notify(_pluginId: string, _message: string, _options?: NotifyOptions): Disposable {
    return toDisposable(() => {});
  }

  confirm(_pluginId: string, _message: string, _options?: ConfirmOptions): Promise<boolean> {
    return Promise.resolve(false);
  }

  prompt(_pluginId: string, _message: string, _options?: PromptOptions): Promise<string | null> {
    return Promise.resolve(null);
  }

  dispose(): void {}
}
