import { EventBus } from './core/event-bus';
import { CommandRegistry } from './core/command-registry';
import { Storage, MemoryStorageBackend, TauriStorageBackend } from './core/storage';
import {
  ServiceRegistry,
  TauriFsService,
  TauriFsToolsService,
  TauriPluginInstallService,
  TauriPluginRegistryService,
  TauriShellService,
  TauriProcService,
  TauriPtyService,
  TauriSerialService,
} from './core/services';
import { CoreEnvironment, isTauri } from './core/env';
import { KeybindingService } from './core/keybindings';
import { LogService } from './core/log';
import { LayoutManager, DomUiHost, DomTheme, SplashScreen, disableNativeContextMenu } from './core/ui';
import {
  CapabilityRegistry,
  FilesystemPluginSource,
  GraphModuleLoader,
  IORegistry,
  PluginHost,
} from './core/plugin';
import { listen } from '@tauri-apps/api/event';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

const MIN_SPLASH_MS = 700;

export interface CoreServices {
  readonly events: EventBus;
  readonly commands: CommandRegistry;
  readonly storage: Storage;
  readonly services: ServiceRegistry;
  readonly log: LogService;
  readonly env: CoreEnvironment;
  readonly keybindings: KeybindingService;
  dispose(): void;
}

/**
 * Ссылка на хост плагинов для сервисов, которым нужен список активных.
 *
 * Хост создаётся позже `createCore` (он зависит от сервисов), поэтому
 * передаётся функция, а не сам объект: к моменту первого вызова он уже есть.
 */
let hostRef: { listActive(): string[] } | null = null;

export function createCore(env: CoreEnvironment): CoreServices {
  const log = new LogService(2000, env.info.debug ? 'debug' : 'info');
  const events = new EventBus();
  const commands = new CommandRegistry();
  const storage = new Storage(isTauri() ? new TauriStorageBackend() : new MemoryStorageBackend());
  const services = new ServiceRegistry();
  const keybindings = new KeybindingService(commands, env.platform.isMac);

  // Имена сервисов — публичный контракт плагинов. `core.fs` и `pty` уже
  // использовались, остальные добавлены для новых возможностей.
  services.register('core.fs', new TauriFsService());
  services.register('pty', new TauriPtyService());
  services.register('proc', new TauriProcService());
  services.register('serial', new TauriSerialService());
  services.register('fs.tools', new TauriFsToolsService());
  services.register('plugins.install', new TauriPluginInstallService());
  services.register('shell', new TauriShellService());
  // Реестр знает про активные плагины: `list()` вызывается лениво, поэтому
  // ссылка на функцию, а не снимок.
  services.register(
    'plugins.registry',
    new TauriPluginRegistryService(() => hostRef?.listActive() ?? []),
  );
  services.register('vendor.xterm', { Terminal, FitAddon });
  services.register('core.env', env);
  services.register('core.log', log);

  return {
    events,
    commands,
    storage,
    services,
    log,
    env,
    keybindings,
    dispose() {
      keybindings.dispose();
      services.dispose();
      events.dispose();
      commands.dispose();
    },
  };
}

/**
 * Человекочитаемая причина ошибки плагина.
 *
 * `String(new Error('x'))` даёт `Error: x`, а вложенная причина теряется.
 * Здесь достаём `message` и `cause` — в логе нужна причина, а не тип.
 *
 * @param {unknown} error
 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause;
    return cause === undefined ? error.message : `${error.message}: ${describeError(cause)}`;
  }
  return typeof error === 'string' ? error : JSON.stringify(error);
}

function renderFallback(layout: LayoutManager, title: string, hint: string): void {
  const wrap = document.createElement('div');
  wrap.style.cssText =
    'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
    'height:100%;gap:8px;padding:32px;text-align:center;color:var(--ide-fg-muted);';
  const h = document.createElement('div');
  h.textContent = title;
  h.style.cssText = 'font-size:14px;color:var(--ide-fg);white-space:pre-wrap;';
  const p = document.createElement('div');
  p.textContent = hint;
  p.style.fontSize = '12px';
  p.style.whiteSpace = 'pre-wrap';
  wrap.append(h, p);
  layout.region('main').appendChild(wrap);
}

/** Глобальный перехват: ошибка плагина должна попасть в лог, а не только в консоль. */
function installErrorHooks(log: LogService): void {
  const scoped = log.scoped('core');
  window.addEventListener('error', (e) => {
    scoped.error(`${e.message} (${e.filename}:${e.lineno}:${e.colno})`, e.error);
  });
  window.addEventListener('unhandledrejection', (e) => {
    scoped.error('unhandled promise rejection', e.reason);
  });
}

async function bootstrap(root: HTMLElement): Promise<void> {
  const splash = new SplashScreen('LAST WORK TABLE');
  const startedAt = performance.now();

  const env = await CoreEnvironment.load();
  const core = createCore(env);
  installErrorHooks(core.log);
  const log = core.log.scoped('core');

  core.commands.register('core.ping', () => 'pong', 'Healthcheck');
  core.commands.register(
    'core.info',
    () => ({ ...core.env.info, platform: core.env.platform.info.platform }),
    'Версия и платформа',
  );
  core.commands.register(
    'core.logs',
    (options?: { level?: 'trace' | 'debug' | 'info' | 'warn' | 'error'; source?: string; limit?: number }) =>
      core.log.history(options ?? {}),
    'Последние записи лога',
  );
  core.commands.register('core.commands', () => core.commands.list(), 'Список команд');
  core.commands.register('core.keybindings', () => core.keybindings.list(), 'Список горячих клавиш');
  core.commands.register('core.openLogDir', async () => {
    // `ServiceRegistry.get` синхронный: `await` на нём вводил в заблуждение
    // (и падал бы на реальном сервисе, который не промис).
    const fs = core.services.get<{ open(path: string): Promise<void> }>('core.fs');
    const dir = core.env.info.logDir;
    if (!fs || !dir) return false;
    await fs.open(dir);
    return true;
  }, 'Открыть папку логов');

  const layout = new LayoutManager(core.storage, 'LAST WORK TABLE');
  await layout.mount(root);
  root.appendChild(splash.element);

  const io = new IORegistry();
  const capabilities = new CapabilityRegistry();
  const source = new FilesystemPluginSource();
  const uiHost = new DomUiHost({ layout, theme: new DomTheme() });

  const host = new PluginHost({
    source,
    // Многофайловые плагины: загрузчик сам собирает граф модулей и подставляет
    // URL зависимостей. Однофайловые плагины идут по быстрому пути.
    loader: new GraphModuleLoader(),
    contextDeps: {
      commands: core.commands,
      events: core.events,
      storage: core.storage,
      services: core.services,
      ui: uiHost,
      io,
      capabilities,
      log: core.log,
      env: core.env,
      keybindings: core.keybindings,
    },
  });

  // Хост создан — сервис реестра теперь может спрашивать активные плагины.
  hostRef = host;
  // вешают собственные слушатели на document.
  const onKeyDown = (e: KeyboardEvent): void => {
    core.keybindings.handle(e);
  };
  window.addEventListener('keydown', onKeyDown, true);

  // Меню WebView2 («Обновить», «Печать», «Просмотр кода») в IDE не нужно:
  // «Обновить» перезагружает приложение и теряет несохранённые вкладки.
  // Отключаем сразу, до активации плагинов, — иначе оно успевает показаться
  // при первом клике правой кнопкой.
  const restoreContextMenu = disableNativeContextMenu();

  // Логи бэкенда (release-сборка без консоли) — в общий лог.
  let unlistenLog: (() => void) | null = null;
  if (isTauri()) {
    try {
      unlistenLog = await listen<{ level: string; target: string; message: string }>(
        'app:log',
        (event) => {
          const p = event.payload;
          const level = (['trace', 'debug', 'info', 'warn', 'error'] as const).includes(
            p.level as 'info',
          )
            ? (p.level as 'info')
            : 'info';
          core.log.record(level, p.target, p.message);
        },
      );
    } catch (e) {
      log.warn('события логов бэкенда недоступны', e);
    }
  }

  // --- Горячая перезагрузка плагинов -------------------------------------
  // Бэкенд следит за каталогами плагинов и присылает id изменившихся файлов.
  // Без этого правка index.js требовала бы перезапуска IDE — а это основной
  // цикл разработки в плагинной IDE.
  let unlistenPlugins: (() => void) | null = null;
  let unlistenPluginsJs: { dispose(): void } | null = null;

  // Перезагрузка по требованию плагина: менеджер плагинов эмитит это событие
  // в JS-шине, а не через бэкенд. Без этой подписки отключение плагина
  // действовало только после перезапуска IDE.
  const onPluginsChanged = (payload: { ids?: string[] } | null): void => {
    const ids = payload?.ids ?? [];
    if (ids.length === 0) return;
    log.info(`перезагрузка плагинов: ${ids.join(', ')}`);
    void host.reloadMany(ids).catch((e: unknown) => {
      log.error('перезагрузка плагинов не удалась', e);
    });
  };
  unlistenPluginsJs = core.events.on('plugins:changed', onPluginsChanged);

  if (isTauri()) {
    try {
      unlistenPlugins = await listen<{ ids: string[] }>('plugins:changed', (event) => {
        onPluginsChanged(event.payload);
      });
    } catch (e) {
      log.warn('горячая перезагрузка недоступна', e);
    }
  }

  try {
    splash.setStatus('Поиск плагинов…');
    const manifests = await host.listAvailable();
    splash.setPlugins(manifests.map((m) => ({ id: m.id, name: m.name })));

    const total = manifests.length;
    // Считаем именно уникальные плагины, а не события: при повторном проходе
    // по упавшим плагин присылает `error`, а затем `ok`, и простой счётчик
    // переполнил бы прогресс («18/17»).
    const completed = new Set<string>();
    const report = (): void => {
      splash.setStatus(`Загрузка плагинов (${completed.size}/${total})…`);
    };
    splash.setStatus(total === 0 ? 'Плагины не найдены' : `Загрузка плагинов (0/${total})…`);

    await host.activateAll((event) => {
      const name = event.manifest.name || event.manifest.id;
      switch (event.type) {
        case 'start':
          splash.setChip(event.manifest.id, 'loading');
          splash.setStatus(`Загрузка: ${name}…`);
          break;
        case 'ok':
          splash.setChip(event.manifest.id, 'ok');
          completed.add(event.manifest.id);
          report();
          break;
        case 'error':
          splash.setChip(event.manifest.id, 'error');
          completed.add(event.manifest.id);
          report();
          // Причина важнее факта: без неё «не активирован» не отлаживается.
          log.error(`плагин ${name} не активирован: ${describeError(event.error)}`);
          break;
        case 'skipped':
          splash.setChip(event.manifest.id, 'skipped');
          completed.add(event.manifest.id);
          report();
          break;
      }
    });

    const active = host.listActive();
    if (active.length === 0) {
      // Причина важнее факта: «плагинов нет» и «плагины битые» — разные
      // проблемы, и пользователь должен видеть, какая именно.
      const diagnostics = await source.diagnostics().catch(() => []);
      splash.setStatus('Плагины не найдены');
      const hint =
        diagnostics.length > 0
          ? `Плагины найдены, но не загружены:\n${diagnostics
              .map((d) => `${d.id}: ${d.error}`)
              .join('\n')}`
          : 'Проверьте папку resources/plugins/ (или plugins/).';
      renderFallback(layout, 'Плагины не найдены', hint);
      if (diagnostics.length > 0) log.warn('плагины с ошибками', diagnostics);
    }

    const elapsed = performance.now() - startedAt;
    if (elapsed < MIN_SPLASH_MS) {
      await new Promise<void>((r) => setTimeout(r, MIN_SPLASH_MS - elapsed));
    }
    await splash.fadeOut();
    log.info(
      `запуск за ${Math.round(performance.now() - startedAt)} мс, плагинов: ${active.length}`,
    );
  } catch (e) {
    splash.setStatus(`Ошибка запуска: ${String(e)}`);
    log.error('запуск IDE не удался', e);
    renderFallback(layout, 'Не удалось запустить IDE', String(e));
    await new Promise<void>((r) => setTimeout(r, 1200));
  } finally {
    splash.dispose();
  }

  window.addEventListener('beforeunload', () => {
    window.removeEventListener('keydown', onKeyDown, true);
    restoreContextMenu();
    unlistenLog?.();
    unlistenPlugins?.();
    unlistenPluginsJs?.dispose();
    void host.shutdown();
    host.dispose();
    capabilities.dispose();
    io.dispose();
    uiHost.dispose();
    layout.dispose();
    core.dispose();
  });
}

const root = document.getElementById('app');
if (!root) throw new Error('#app not found');
void bootstrap(root);
