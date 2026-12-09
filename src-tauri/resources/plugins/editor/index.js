/**
 * Editor — редактор кода.
 *
 * Многофайловый плагин: вид (`lib/view.js`), вкладка (`lib/tab.js`),
 * измерение координат (`lib/measure.js`), попап (`lib/completion.js`),
 * автодополнение по словам (`lib/word-completion.js`) и рабочее пространство
 * (`lib/workspace.js`) вынесены в модули. Здесь — только жизненный цикл,
 * команды и публичный API.
 *
 * Почему не CodeMirror/Monaco: плагин грузится как ESM без сборки, а Monaco —
 * это десятки мегабайт и своя тема, не связанная с IDE. `textarea` даёт
 * нативное поведение ввода (IME, undo, выделение, автозамена) и не требует
 * зависимостей.
 *
 * Что делает плагин:
 *
 * - открывает/закрывает вкладки, следит за «грязностью», сохраняет по Ctrl+S
 *   и автосохранением;
 * - подсвечивает через `syntax.api`, а не знает ни одного языка сам;
 * - автодополнение: по словам документа всегда, через LSP — когда он есть;
 * - показывает диагностики (LSP) подчёркиванием;
 * - отдаёт наружу `editor.api`: другие плагины открывают файлы, ставят курсор
 *   и публикуют диагностику, не зная, как устроен редактор.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */
/** @typedef {import('./lib/workspace.js').EditorStatus} EditorStatus */

import { EditorWorkspace } from './lib/workspace.js';

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const fs = await ctx.services.get('core.fs');
  if (!fs) throw new Error('core.fs service unavailable');

  // Редактор занимает весь регион main — ему нужна вся высота.
  const slot = await ctx.ui.slot('main', { scroll: false, grow: true });
  ctx.subscriptions.add(slot);
  slot.element.replaceChildren();

  const tabsBar = document.createElement('div');
  tabsBar.className = 'editor-tabs';
  tabsBar.setAttribute('role', 'tablist');
  slot.element.appendChild(tabsBar);

  const host = document.createElement('div');
  host.className = 'editor-host';
  slot.element.appendChild(host);

  // Статусбар: строка/колонка, язык, проблемы, автосохранение.
  const statusBar = document.createElement('div');
  statusBar.className = 'editor-status';
  const statusLeft = document.createElement('span');
  statusLeft.className = 'editor-status-left';
  const statusRight = document.createElement('span');
  statusRight.className = 'editor-status-right';
  statusBar.append(statusLeft, statusRight);
  slot.element.appendChild(statusBar);

  const workspace = new EditorWorkspace(ctx, fs, {
    host,
    tabsBar,
    onStatus: (s) => {
      if (!s.path) {
        statusLeft.textContent = '';
        statusRight.textContent = '';
        return;
      }
      const cursor = s.line ? `Стр ${s.line}, Кол ${s.column}` : '';
      const language = s.language ?? 'Обычный текст';
      const problems = s.problems > 0 ? `⚠ ${s.problems}` : '';
      statusLeft.textContent = `${s.name}${s.dirty ? ' ●' : ''}`;
      statusRight.textContent = [cursor, language, problems, s.autosave ? 'автосохранение' : '']
        .filter(Boolean)
        .join('  ·  ');
    },
  });
  ctx.subscriptions.add({ dispose: () => workspace.dispose() });

  // --- события от других плагинов -----------------------------------------

  ctx.subscriptions.add(
    ctx.events.on('explorer:fileOpen', (payload) => {
      const args = /** @type {{ path?: string; name?: string; line?: number } | null} */ (payload);
      if (args?.path) void workspace.open(args.path, { name: args.name, line: args.line });
    }),
  );

  // Диагностика от языкового сервера: плагин LSP эмитит `editor:diagnostics`,
  // редактор только рисует. Так LSP не зависит от редактора, а редактор — от LSP.
  ctx.subscriptions.add(
    ctx.events.on('editor:diagnostics', (payload) => {
      const args = /** @type {{ path?: string; diagnostics?: any[] } | null} */ (payload);
      if (!args?.path) return;
      workspace.setDiagnostics(args.path, args.diagnostics ?? []);
    }),
  );

  // Внешняя правка файла: если вкладка не «грязная» — перечитываем молча,
  // иначе спрашиваем. Без этого IDE показывает устаревший текст.
  //
  // Подписка идёт через `fs.tools.watch`, а не через событие шины: наблюдение
  // за файлами живёт в Rust, и `fs:changed` — событие бэкенда.
  void (async () => {
    /** @type {any} */
    const tools = await ctx.services.get('fs.tools');
    if (typeof tools?.watch !== 'function') return;

    /** @type {Map<string, { timer: ReturnType<typeof setTimeout> | null }>} */
    const pendingPaths = new Map();
    /** @type {string[]} */
    const watchedRoots = [];

    const flush = async () => {
      const entries = [...pendingPaths.entries()];
      pendingPaths.clear();
      for (const [path, state] of entries) {
        if (state.timer) clearTimeout(state.timer);
        const tab = workspace.tabs.find((t) => t.path === path);
        if (!tab) continue;
        if (!tab.dirty) {
          await workspace.reloadFromDisk(path);
          continue;
        }
        const reload = await ctx.ui.confirm(
          `«${tab.name}» изменён на диске. Перечитать и потерять правки?`,
          { title: 'Файл изменён', confirmLabel: 'Перечитать', cancelLabel: 'Оставить моё' },
        );
        if (reload) await workspace.reloadFromDisk(path);
      }
    };

    /** @param {string | undefined} root */
    const subscribe = async (root) => {
      if (!root || watchedRoots.includes(root)) return;
      try {
        const sub = await tools.watch(
          root,
          (/** @type {any[]} */ changes) => {
            for (const change of changes) {
              if (!change?.path || change.kind === 'removed') continue;
              const tab = workspace.tabs.find((t) => t.path === change.path);
              if (!tab) continue;
              // Форматтер и git пишут файл несколько раз: даём паузу, чтобы
              // не спрашивать пользователя трижды подряд.
              const existing = pendingPaths.get(change.path);
              if (existing?.timer) clearTimeout(existing.timer);
              pendingPaths.set(change.path, {
                timer: setTimeout(() => void flush(), 300),
              });
            }
          },
          { recursive: true, debounceMs: 120 },
        );
        ctx.subscriptions.add(sub);
        watchedRoots.push(root);
      } catch (e) {
        ctx.log.warn(`наблюдение за ${root} недоступно`, e);
      }
    };

    const root = await ctx.storage.get('workspaceRoot');
    if (typeof root === 'string') await subscribe(root);
    ctx.subscriptions.add(
      ctx.events.on('explorer:rootChanged', (payload) => {
        const args = /** @type {{ path?: string } | null} */ (payload);
        void subscribe(args?.path);
      }),
    );
  })();

  // --- команды ------------------------------------------------------------

  /**
   * @typedef {[string, (args?: any) => any, string]} CommandSpec
   * @type {CommandSpec[]}
   */
  const commands = [
    ['editor.save', () => workspace.save(), 'Сохранить файл'],
    ['editor.saveAll', () => workspace.saveAll(), 'Сохранить все файлы'],
    [
      'editor.close',
      () => (workspace.activePath ? workspace.requestClose(workspace.activePath) : undefined),
      'Закрыть файл',
    ],
    ['editor.undo', () => workspace.history('undo'), 'Отменить'],
    ['editor.redo', () => workspace.history('redo'), 'Повторить'],
    ['editor.tabs', () => workspace.tabs, 'Список открытых вкладок'],
    ['editor.active', () => workspace.activePath, 'Путь активного файла'],
    ['editor.diagnostics', () => workspace.allDiagnostics(), 'Диагностики по файлам'],
    [
      'editor.setLanguage',
      /**
       * @param {{ path?: string; languageId?: string } | undefined} args
       */
      async (args) => {
        const path = args?.path ?? workspace.activePath;
        if (!path || !args?.languageId) return false;
        return workspace.setLanguage(path, args.languageId);
      },
      'Сменить язык подсветки',
    ],
    [
      'editor.toggleAutosave',
      () => {
        workspace.setAutosave(!workspace.autosave);
        return workspace.autosave;
      },
      'Включить/выключить автосохранение',
    ],
    [
      // Состояние для галочки в меню: только читает, ничего не меняет.
      'editor.autosaveEnabled',
      () => workspace.autosave,
      'Автосохранение включено',
    ],
    [
      'editor.revealLine',
      /**
       * @param {{ path?: string; line?: number } | undefined} args
       */
      (args) => {
        const path = args?.path ?? workspace.activePath;
        if (!path || !args?.line) return false;
        workspace.revealLine(path, Number(args.line));
        return true;
      },
      'Перейти к строке',
    ],
  ];
  for (const [id, handler, description] of commands) {
    ctx.subscriptions.add(ctx.commands.register(id, handler, description));
  }

  // --- горячие клавиши через ядро, а не свой document-слушатель ------------

  /** @type {Array<[string, string]>} */
  const keybindings = [
    ['Ctrl+S', 'editor.save'],
    ['Ctrl+Shift+S', 'editor.saveAll'],
    ['Ctrl+W', 'editor.close'],
    ['Ctrl+Z', 'editor.undo'],
    ['Ctrl+Y', 'editor.redo'],
    ['Ctrl+Shift+Z', 'editor.redo'],
  ];
  for (const [keys, command] of keybindings) {
    ctx.subscriptions.add(ctx.keybindings.register(keys, command, { priority: 10 }));
  }

  // --- публичный API ------------------------------------------------------

  const api = {
    version: '1.1.0',
    /**
     * @param {string} path
     * @param {{ name?: string; line?: number }} [options]
     */
    open: (path, options) => workspace.open(path, options),
    /** @param {string} path */
    close: (path) => workspace.requestClose(path),
    save: () => workspace.save(),
    saveAll: () => workspace.saveAll(),
    /** @param {string} path */
    reload: (path) => workspace.reloadFromDisk(path),
    getActive: () => workspace.activePath,
    listTabs: () => workspace.tabs,
    /**
     * Открыть вкладку с произвольным содержимым (превью, картинка).
     *
     * Вкладка живёт в общей ленте: рядом с кодом, с той же кнопкой закрытия.
     * `id` — ключ вкладки, `render` создаёт DOM.
     *
     * @param {string} id
     * @param {string} name
     * @param {{ render: () => HTMLElement; onDispose?: () => void; tooltip?: string }} spec
     */
    openView: (id, name, spec) => workspace.openView(id, name, spec),
    /** @param {string} id */
    isViewOpen: (id) => workspace.isViewOpen(id),
    /**
     * @param {string} path
     * @param {number} line
     */
    revealLine: (path, line) => workspace.revealLine(path, line),
    /**
     * @param {string} path
     * @param {string} languageId
     */
    setLanguage: (path, languageId) => workspace.setLanguage(path, languageId),
    /**
     * Опубликовать диагностику для файла.
     * @param {string} path
     * @param {any[]} diagnostics
     */
    setDiagnostics: (path, diagnostics) => workspace.setDiagnostics(path, diagnostics),
    /** @param {string} path */
    getDiagnostics: (path) => workspace.diagnosticsOf(path),
    /**
     * Подключить внешний провайдер автодополнения (LSP).
     * @param {any} provider
     */
    setCompletionProvider: (provider) => workspace.setCompletionProvider(provider),
  };
  const status = await ctx.capabilities.provide('editor.api', api);
  if (status.code !== 200) {
    throw new Error(`не удалось опубликовать editor.api: ${status.message ?? status.code}`);
  }

  // Подсветка подключается фоном: `attachSyntax` не блокирует активацию.
  // Блокирующее ожидание здесь держало весь запуск IDE — `editor` стоит в
  // порядке активации раньше `syntax` и ждал его до истечения таймаута.
  // Ошибку не пробрасываем: без подсветки редактор работает.
  void workspace.attachSyntax().catch((error) => {
    ctx.log.warn('подсветка не подключена', error);
  });
  await workspace.restore();

  ctx.log.info('редактор готов');
}
