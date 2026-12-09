/**
 * Рабочее пространство редактора: вкладки, сохранение, подсветка, диагностика.
 *
 * Вынесено из `index.js`, чтобы точка входа занималась только регистрацией
 * команд и событиями. Здесь — вся логика «что происходит с файлом».
 */

/** @typedef {import('./view.js').Diagnostic} Diagnostic */
/** @typedef {import('./view.js').CompletionProvider} CompletionProvider */
/** @typedef {import('../../../../../src/core/plugin').PluginContext} PluginContext */
/** @typedef {import('./completion.js').CompletionItem} CompletionItem */

import { EditorTab } from './tab.js';
import { EditorView } from './view.js';
import { ViewTab } from './view-tab.js';
import { wordCompletion } from './word-completion.js';

const AUTOSAVE_DELAY_MS = 700;
const STORAGE_OPEN_TABS = 'openTabs';
const STORAGE_ACTIVE_TAB = 'activeTab';
const STORAGE_AUTOSAVE = 'autosave';

/** Расширения, для которых автосохранение выключено по умолчанию. */
const NO_AUTOSAVE_EXT = new Set(['md', 'txt', 'log', 'csv']);

/**
 * @typedef {Object} EditorStatus
 * @property {string | null} path
 * @property {string | null} name
 * @property {boolean} dirty
 * @property {number | null} line
 * @property {number | null} column
 * @property {string | null} language
 * @property {boolean} autosave
 * @property {number} problems
 */

export class EditorWorkspace {
  /** @type {import('../../../../../src/core/plugin').PluginContext} */
  #ctx;
  /** @type {any} */
  #fs;
  /** @type {HTMLElement} */
  #host;
  /** @type {HTMLElement} */
  #tabsBar;
  /** @type {Map<string, EditorTab | ViewTab>} */
  #tabs = new Map();
  /** @type {string | null} */
  #activePath = null;
  /** @type {EditorView | null} */
  #view = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  #saveTimer = null;
  /** @type {any} */
  #syntax = null;
  #autosave = true;
  /** @type {((s: EditorStatus) => void) | null} */
  #statusListener = null;
  /**
   * Внешний провайдер автодополнения (LSP). Если его нет — работает
   * автодополнение по словам документа.
   * @type {((context: { path: string; value: string; offset: number; line: number; column: number; word: string }) => Promise<CompletionItem[]> | CompletionItem[]) | null}
   */
  #completionProvider = null;
  /** @type {Map<string, Diagnostic[]>} */
  #diagnostics = new Map();

  /**
   * @param {import('../../../../../src/core/plugin').PluginContext} ctx
   * @param {any} fs
   * @param {{ host: HTMLElement; tabsBar: HTMLElement; onStatus: (s: EditorStatus) => void }} ui
   */
  constructor(ctx, fs, ui) {
    this.#ctx = ctx;
    this.#fs = fs;
    this.#host = ui.host;
    this.#tabsBar = ui.tabsBar;
    this.#statusListener = ui.onStatus;
    this.#showEmpty();
  }

  /**
   * Подключить `syntax.api`, когда он появится.
   *
   * Ждать нельзя блокирующе. Активация плагинов идёт последовательно, и
   * `editor` в этом порядке стоит задолго до `syntax`. Ожидание внутри
   * `activate()` держало весь цикл запуска: редактор «ждал» подсветку,
   * которая не могла появиться, пока он не отпустит очередь — до истечения
   * таймаута. Отсюда и долгий запуск, и подсветка, включавшаяся только
   * после перезапуска.
   *
   * Быстрый путь: если `syntax.api` уже есть — подключаем сразу, ожидание
   * стоит одного микрозадания. Иначе подписка на появление в фоне.
   */
  async attachSyntax() {
    const apply = (/** @type {any} */ handle) => {
      this.#syntax = handle.api;
      this.#ctx.log.info(`подсветка подключена (${handle.pluginId}@${handle.version})`);
      this.#reopenSyntaxDocuments();
    };

    // Языки могли зарегистрироваться позже, чем открылись вкладки.
    this.#ctx.subscriptions.add(
      this.#ctx.events.on('syntax:changed', () => this.#reopenSyntaxDocuments()),
    );

    const existing = await this.#ctx.capabilities.find('syntax.api');
    if (existing) {
      apply(existing);
      return;
    }

    // Ждём появления без ограничения по времени: подсветка не обязательна
    // для работы редактора, поэтому ждать можно сколько угодно и в фоне.
    // Ошибка подключения не должна всплывать необработанным отказом — она
    // остаётся в логе, а редактор продолжает работать без подсветки.
    void this.#ctx.capabilities
      .waitFor('syntax.api', { timeoutMs: 0 })
      .then((handle) => {
        if (handle) apply(handle);
      })
      .catch((error) => {
        this.#ctx.log.warn('не удалось подключить подсветку', error);
      });
  }

  /**
   * Подключить внешний провайдер автодополнения (обычно LSP).
   *
   * Контракт: провайдер получает контекст и возвращает варианты. Ошибка
   * провайдера не должна ломать редактор — она ловится в `view`.
   *
   * @param {CompletionProvider | null} provider
   */
  setCompletionProvider(provider) {
    this.#completionProvider = provider;
    this.#view?.setCompletionProvider((context) => this.#complete(context));
  }

  /** @param {string} path */
  isOpen(path) {
    return this.#tabs.has(path);
  }

  /**
   * Открыта ли вкладка-превью с таким ключом.
   * @param {string} id
   */
  isViewOpen(id) {
    const tab = this.#tabs.get(id);
    return tab?.isView === true;
  }

  get tabs() {
    return [...this.#tabs.values()].map((t) => ({
      path: t.path,
      name: t.name,
      dirty: t.dirty,
      active: t.path === this.#activePath,
      // `true` — вкладка не текстовый файл (превью, картинка).
      view: t.isView === true,
    }));
  }

  get activePath() {
    return this.#activePath;
  }

  /**
   * Открыть файл. Если вкладка уже есть — переключиться, не перечитывая диск
   * (иначе несохранённые правки исчезают).
   *
   * @param {string} path
   * @param {{ name?: string; line?: number }} [options]
   */
  async open(path, options = {}) {
    if (this.#tabs.has(path)) {
      this.#switchTo(path);
      if (options.line) this.#view?.revealLine(options.line);
      return;
    }

    let text;
    let mtime = null;
    try {
      const file = await this.#fs.readText(path);
      text = file.content;
      mtime = file.mtime ?? null;
    } catch (e) {
      // Бэкенд бросает строку `КОД: сообщение`, но плагин не должен на этом
      // держаться: `String(new Error(...))` даёт префикс `Error: `.
      const message = String(e);
      if (message.includes('NOT_UTF8')) {
        this.#ctx.ui.notify(
          `«${this.#baseName(path)}» — не текстовый файл. Откройте его внешней программой.`,
          { level: 'warn' },
        );
        return;
      }
      this.#ctx.log.error(`не удалось прочитать ${path}`, e);
      this.#ctx.ui.notify(`Не удалось открыть ${this.#baseName(path)}: ${message}`, {
        level: 'error',
      });
      return;
    }

    const name = options.name ?? this.#baseName(path);
    const tab = new EditorTab(path, name, text, {
      onSelect: (p) => this.#switchTo(p),
      onClose: (p) => void this.requestClose(p),
    });
    tab.setMtime(mtime);
    this.#tabs.set(path, tab);
    this.#tabsBar.appendChild(tab.element);
    this.#switchTo(path);
    if (options.line) this.#view?.revealLine(options.line);

    this.#ctx.events.emit('editor:opened', { path, name });
    this.#ctx.io.publish('opened', { path, name });
    void this.#persist();
  }

  /**
   * Открыть вкладку с произвольным содержимым: превью, картинка, что угодно.
   *
   * Ключ (`id`) должен быть уникальным, но не обязан быть путём к файлу:
   * превью одного и того же `.md` — отдельная вкладка от самого файла, иначе
   * переключение на текст закрывало бы превью.
   *
   * Если вкладка с таким ключом уже открыта, содержимое пересобирается:
   * пользователь ждёт свежее превью после правки файла, а не кэш.
   *
   * @param {string} id
   * @param {string} name
   * @param {{ render: () => HTMLElement; onDispose?: () => void; tooltip?: string }} spec
   */
  openView(id, name, spec) {
    const existing = this.#tabs.get(id);
    if (existing) {
      // Пересоздаём содержимое: файл мог измениться.
      if (existing.isView === true) {
        /** @type {ViewTab} */ (existing).dispose();
        this.#tabs.delete(id);
      } else {
        this.#switchTo(id);
        return;
      }
    }

    const tab = new ViewTab(id, name, spec, {
      onSelect: (p) => this.#switchTo(p),
      onClose: (p) => this.close(p),
    });
    this.#tabs.set(id, tab);
    this.#tabsBar.appendChild(tab.element);
    this.#switchTo(id);
  }

  /**
   * Закрыть вкладку. Грязную — только с подтверждением: молча потерять
   * правки хуже, чем лишний диалог.
   *
   * @param {string} path
   */
  async requestClose(path) {
    const tab = this.#tabs.get(path);
    if (!tab) return;
    // У вкладки-превью сохранять нечего.
    if (tab.isView === true) {
      this.close(path);
      return;
    }
    if (tab.dirty) {
      const choice = await this.#ctx.ui.confirm(
        `«${tab.name}» изменён. Сохранить перед закрытием?`,
        { title: 'Несохранённые изменения', confirmLabel: 'Сохранить', cancelLabel: 'Не сохранять' },
      );
      if (choice) {
        const saved = await this.#writeTab(tab);
        if (!saved) return; // Не смогли записать — вкладку не закрываем.
      }
    }
    this.close(path);
  }

  /** @param {string} path */
  close(path) {
    const tab = this.#tabs.get(path);
    if (!tab) return;
    if (tab.isView === true) {
      /** @type {ViewTab} */ (tab).dispose();
    } else {
      tab.element.remove();
    }
    this.#tabs.delete(path);
    this.#diagnostics.delete(path);
    this.#syntax?.close?.(path);

    this.#ctx.events.emit('editor:closed', { path });
    void this.#persist();

    if (this.#activePath !== path) return;
    const next = this.#tabs.keys().next().value;
    if (next) {
      this.#switchTo(next);
      return;
    }
    this.#activePath = null;
    this.#view?.dispose();
    this.#view = null;
    this.#host.replaceChildren();
    this.#showEmpty();
    this.#emitStatus();
  }

  /** Сохранить активную вкладку. */
  async save() {
    const tab = this.#activePath ? this.#tabs.get(this.#activePath) : null;
    if (!tab) return false;
    return this.#writeTab(tab);
  }

  /** Сохранить всё. */
  async saveAll() {
    let saved = 0;
    for (const tab of this.#tabs.values()) {
      if (tab.dirty && (await this.#writeTab(tab))) saved++;
    }
    if (saved > 0) {
      this.#ctx.ui.notify(`Сохранено файлов: ${saved}`, { level: 'success', timeoutMs: 1500 });
    }
    return saved;
  }

  /**
   * Отменить/повторить. Делегируется нативному `execCommand` textarea: своя
   * история — это отдельный класс ошибок (несовпадение с нативным undo при
   * вводе, IME, автозамене).
   *
   * @param {'undo'|'redo'} action
   */
  history(action) {
    if (!this.#view) return false;
    this.#view.focus();
    try {
      const ok = document.execCommand(action);
      if (ok) {
        const tab = this.#activePath ? this.#tabs.get(this.#activePath) : null;
        if (tab) {
          tab.setContent(this.#view.getValue());
          tab.markDirty();
        }
        this.#emitStatus();
        this.#scheduleSave();
      }
      return ok;
    } catch (e) {
      this.#ctx.log.warn(`${action} недоступен`, e);
      return false;
    }
  }

  /**
   * Перечитать файл с диска. Нужно после внешней правки (git, форматтер).
   *
   * @param {string} path
   */
  async reloadFromDisk(path) {
    const tab = this.#tabs.get(path);
    if (!tab) return false;
    try {
      const file = await this.#fs.readText(path);
      tab.setContent(file.content);
      tab.setMtime(file.mtime ?? null);
      tab.markClean();
      if (this.#activePath === path && this.#view) {
        this.#view.setValue(file.content);
      }
      this.#ctx.events.emit('editor:reloaded', { path });
      return true;
    } catch (e) {
      this.#ctx.log.error(`не удалось перечитать ${path}`, e);
      return false;
    }
  }

  /** @param {string} path */
  setActive(path) {
    this.#switchTo(path);
  }

  /**
   * Поставить курсор на строку в открытом файле.
   * @param {string} path
   * @param {number} line
   */
  revealLine(path, line) {
    if (this.#activePath !== path) this.#switchTo(path);
    this.#view?.revealLine(line);
  }

  /**
   * Переключить язык активного документа вручную.
   * @param {string} path
   * @param {string} languageId
   */
  setLanguage(path, languageId) {
    if (!this.#syntax) return false;
    const ok = this.#syntax.setLanguage(path, languageId);
    if (ok && this.#activePath === path && this.#view) {
      this.#view.setValue(this.#view.getValue());
    }
    return ok;
  }

  /**
   * Установить диагностики для файла и показать их, если он активен.
   *
   * @param {string} path
   * @param {Diagnostic[]} diagnostics
   */
  setDiagnostics(path, diagnostics) {
    if (!Array.isArray(diagnostics) || diagnostics.length === 0) {
      this.#diagnostics.delete(path);
    } else {
      this.#diagnostics.set(path, diagnostics);
    }
    if (this.#activePath === path && this.#view) {
      this.#view.setDiagnostics(this.#diagnostics.get(path) ?? []);
    }
    this.#emitStatus();
  }

  /** @param {string} path */
  diagnosticsOf(path) {
    return this.#diagnostics.get(path) ?? [];
  }

  /** Все диагностики: путь → список. */
  allDiagnostics() {
    return Object.fromEntries(this.#diagnostics);
  }

  /** @param {boolean} enabled */
  setAutosave(enabled) {
    this.#autosave = enabled;
    void this.#ctx.storage.set(STORAGE_AUTOSAVE, enabled);
    this.#emitStatus();
  }

  get autosave() {
    return this.#autosave;
  }

  /** Восстановить открытые вкладки после перезапуска IDE. */
  async restore() {
    const stored = await this.#ctx.storage.get(STORAGE_AUTOSAVE);
    if (typeof stored === 'boolean') this.#autosave = stored;

    const paths = await this.#ctx.storage.get(STORAGE_OPEN_TABS);
    const active = await this.#ctx.storage.get(STORAGE_ACTIVE_TAB);
    if (!Array.isArray(paths)) return;

    for (const path of paths) {
      if (typeof path !== 'string') continue;
      // Файл могли удалить, пока IDE была закрыта.
      const exists = await this.#fs.exists(path).catch(() => false);
      if (!exists) continue;
      await this.open(path);
    }
    if (typeof active === 'string' && this.#tabs.has(active)) this.#switchTo(active);
  }

  dispose() {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#view?.dispose();
    this.#view = null;
    this.#tabs.clear();
    this.#diagnostics.clear();
  }

  // --- внутреннее ---------------------------------------------------------

  /**
   * Автодополнение: внешний провайдер, иначе — по словам документа.
   * @param {{ path: string; value: string; offset: number; line: number; column: number; word: string }} context
   */
  async #complete(context) {
    if (this.#completionProvider) {
      const items = await this.#completionProvider(context);
      if (Array.isArray(items) && items.length > 0) return items;
    }
    return wordCompletion(context);
  }

  /** @param {EditorTab | ViewTab} tab */
  async #writeTab(tab) {
    // У вкладки-превью нет текста: записывать нечего и некуда.
    if (tab.isView === true) return false;
    const content =
      this.#activePath === tab.path && this.#view ? this.#view.getValue() : tab.content;
    try {
      const stat = await this.#fs.writeFile(tab.path, content);
      tab.setContent(content);
      tab.setMtime(stat?.mtime ?? null);
      tab.markClean();
    } catch (e) {
      this.#ctx.log.error(`не удалось записать ${tab.path}`, e);
      this.#ctx.ui.notify(`Не удалось сохранить ${tab.name}: ${String(e)}`, { level: 'error' });
      return false;
    }
    this.#ctx.events.emit('editor:saved', { path: tab.path });
    this.#ctx.io.publish('saved', { path: tab.path });
    this.#emitStatus();
    return true;
  }

  #scheduleSave() {
    if (!this.#autosave) return;
    const path = this.#activePath;
    if (!path) return;
    const ext = this.#extName(path);
    if (NO_AUTOSAVE_EXT.has(ext)) return;

    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = null;
      const tab = path ? this.#tabs.get(path) : null;
      if (tab?.dirty) void this.#writeTab(tab);
    }, AUTOSAVE_DELAY_MS);
  }

  /** @param {string} path */
  #switchTo(path) {
    if (!this.#tabs.has(path)) return;
    if (this.#activePath === path) {
      this.#view?.focus();
      return;
    }

    // Текущее содержимое сохраняем в модель до пересоздания вида.
    // У вкладки-превью содержимого нет — её `content` всегда пуст.
    if (this.#activePath && this.#view) {
      const current = this.#tabs.get(this.#activePath);
      if (current && current.isView !== true) current.setContent(this.#view.getValue());
    }

    for (const tab of this.#tabs.values()) tab.setActive(tab.path === path);
    this.#activePath = path;
    this.#mount(path);
    void this.#persist();
    this.#ctx.events.emit('editor:activeChanged', { path });
    this.#ioPublishActive(path);
  }

  /** @param {string} path */
  #mount(path) {
    const tab = this.#tabs.get(path);
    if (!tab) return;
    this.#view?.dispose();
    this.#view = null;
    this.#host.replaceChildren();

    // Вкладка-превью отдаёт готовый DOM: `textarea` для неё не нужен.
    if (tab.isView === true) {
      const view = /** @type {ViewTab} */ (tab);
      this.#host.appendChild(view.render());
      this.#emitStatus();
      return;
    }

    const syntaxDoc = this.#syntax ? this.#syntax.open(path, tab.content) : null;
    this.#view = new EditorView({
      content: tab.content,
      path,
      syntaxDoc,
      onChange: (value, line) => {
        const current = this.#tabs.get(path);
        if (!current) return;
        current.setContent(value);
        current.markDirty();
        this.#emitStatus();
        this.#scheduleSave();
        // `value` передаётся вместе с событием: языковому серверу нужен текст,
        // а не только факт изменения. Без него `didChange` отправить нечем.
        this.#ctx.events.emit('editor:changed', { path, line, value });
      },
      onCursor: (line, column) => this.#emitStatus(line, column),
    });
    this.#view.setCompletionProvider((context) => this.#complete(context));
    this.#view.setDiagnostics(this.#diagnostics.get(path) ?? []);
    this.#host.appendChild(this.#view.element);
    this.#view.focus();
    this.#emitStatus();
  }

  #reopenSyntaxDocuments() {
    if (!this.#syntax) return;
    for (const tab of this.#tabs.values()) {
      if (tab.isView === true) continue;
      this.#syntax.close?.(tab.path);
      this.#syntax.open(tab.path, tab.content);
    }
    if (this.#activePath && this.#view) {
      // Перерисовать активную вкладку: язык мог появиться только сейчас.
      this.#view.setValue(this.#view.getValue());
    }
  }

  /**
   * @param {number | null} [line]
   * @param {number | null} [column]
   */
  #emitStatus(line, column) {
    const tab = this.#activePath ? this.#tabs.get(this.#activePath) : null;
    // У превью нет ни языка, ни диагностик: статусбар показывает только имя.
    const isView = tab?.isView === true;
    const language = !isView && tab && this.#syntax ? this.#syntax.detect(tab.path) : null;
    const problems = !isView && tab ? this.#diagnostics.get(tab.path)?.length ?? 0 : 0;
    this.#statusListener?.({
      path: tab?.path ?? null,
      name: tab?.name ?? null,
      dirty: tab?.dirty ?? false,
      line: line ?? null,
      column: column ?? null,
      language: language?.name ?? null,
      autosave: this.#autosave,
      problems,
    });
  }

  /** @param {string} path */
  #ioPublishActive(path) {
    void this.#ctx.io.publish('activeChanged', { path });
  }

  async #persist() {
    // Вкладки-превью не сохраняются: их id синтетический, и после перезапуска
    // открывать по нему нечего.
    const paths = [...this.#tabs.values()]
      .filter((t) => t.isView !== true)
      .map((t) => t.path);
    await this.#ctx.storage.set(STORAGE_OPEN_TABS, paths);
    if (this.#activePath && this.#tabs.get(this.#activePath)?.isView !== true) {
      await this.#ctx.storage.set(STORAGE_ACTIVE_TAB, this.#activePath);
    }
  }

  #showEmpty() {
    const empty = document.createElement('div');
    empty.className = 'editor-empty';
    empty.textContent = 'Файл не открыт — выберите его в проводнике';
    this.#host.appendChild(empty);
  }

  /** @param {string} path */
  #baseName(path) {
    return path.split(/[\\/]/).pop() ?? path;
  }

  /** @param {string} path */
  #extName(path) {
    const base = this.#baseName(path);
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  }
}
