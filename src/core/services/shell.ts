import { invoke } from '@tauri-apps/api/core';

/**
 * Интеграция с проводником Windows.
 *
 * Зачем сервис, а не прямой `invoke` из меню: пункт меню — это запись в
 * реестр, и её установка/удаление должны быть доступны любому плагину
 * (меню, настройки, приветственный экран), а не только одному.
 */

export interface ShellIntegration {
  /** `true` — пункт «Открыть в LAST WORK TABLE» зарегистрирован. */
  readonly installed: boolean;
  /** Путь к exe, прописанный в реестре. */
  readonly exe: string;
  /** Ключи реестра, которые используются. */
  readonly keys: readonly string[];
}

export interface ShellService {
  /** Прописать пункт в контекстное меню. */
  integrate(): Promise<ShellIntegration>;
  /** Убрать пункт из контекстного меню. */
  unintegrate(): Promise<void>;
  /** Проверить, установлен ли пункт. */
  status(): Promise<ShellIntegration>;
  /** Путь, с которым приложение запущено (для «Открыть в LAST WORK TABLE»). */
  launchPath(): Promise<string | null>;
}

export class TauriShellService implements ShellService {
  integrate(): Promise<ShellIntegration> {
    return invoke<ShellIntegration>('shell_integrate');
  }

  unintegrate(): Promise<void> {
    return invoke('shell_unintegrate');
  }

  status(): Promise<ShellIntegration> {
    return invoke<ShellIntegration>('shell_integration_status');
  }

  launchPath(): Promise<string | null> {
    return invoke<string | null>('shell_launch_path');
  }
}
