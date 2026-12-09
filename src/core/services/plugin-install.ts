import { invoke } from '@tauri-apps/api/core';

/**
 * Установка и управление плагинами.
 *
 * Зачем отдельный сервис, а не вызовы `invoke` из плагина: менеджер плагинов —
 * это UI, а логика установки (распаковка, проверка манифеста, атомарная замена)
 * живёт в Rust. Плагин не должен знать ни про `zip`, ни про пути.
 */

export interface InstallResult {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly path: string;
  readonly files: number;
  /** `true`, если установлен поверх существующего. */
  readonly replaced: boolean;
}

export interface PluginInstallService {
  /** Установить плагин из `.zip`. */
  installFromZip(archivePath: string): Promise<InstallResult>;
  /** Удалить пользовательский плагин. Встроенные не удаляются. */
  uninstall(pluginId: string): Promise<void>;
  /** Включить или отключить плагин. Возвращает список отключённых. */
  setEnabled(pluginId: string, enabled: boolean): Promise<string[]>;
  /** Список отключённых плагинов. */
  disabled(): Promise<string[]>;
  /** Каталог пользовательских плагинов. */
  userDir(): Promise<string>;
}

export class TauriPluginInstallService implements PluginInstallService {
  installFromZip(archivePath: string): Promise<InstallResult> {
    return invoke<InstallResult>('plugins_install_zip', { archivePath });
  }

  uninstall(pluginId: string): Promise<void> {
    return invoke('plugins_uninstall', { pluginId });
  }

  setEnabled(pluginId: string, enabled: boolean): Promise<string[]> {
    return invoke<string[]>('plugins_set_enabled', { pluginId, enabled });
  }

  disabled(): Promise<string[]> {
    return invoke<string[]>('plugins_disabled');
  }

  userDir(): Promise<string> {
    return invoke<string>('plugins_user_dir');
  }
}
