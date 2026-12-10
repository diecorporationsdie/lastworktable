/**
 * Explorer — дерево файлов проекта.
 *
 * Что здесь сделано «по-взрослому»:
 *
 * - **Ленивая загрузка с кэшем.** Каталог читается один раз; повторное
 *   раскрытие не ходит на диск. Но если файл появился снаружи — кэш
 *   сбрасывается по `fs:changed`, иначе дерево врёт.
 * - **Один наблюдатель на проект.** Не на каждый узел: у `notify` ограничение
 *   на число watch-хэндлов, и сотня подписок на каталоги его исчерпывает.
 * - **Фильтр и клавиатура.** Работа с деревом без мыши: стрелки, Enter,
 *   Delete/F2, поиск по имени.
 * - **Контекстное меню** с операциями, которые не требуют отдельного окна:
 *   создать файл/папку, переименовать, удалить, скопировать путь, открыть в
 *   системе. Все операции спрашивают подтверждение там, где есть риск.
 * - **Точка расширения для чужих пунктов меню** (`explorer.api`). Иначе
 *   «Открыть превью Markdown» пришлось бы вписывать сюда, и каждая новая
 *   возможность правила бы проводник вместо своего плагина.
 * - **Ошибки видны.** Не удалось прочитать каталог — в узле, а не в консоли.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */
/** @typedef {{ name: string; path: string; isDir: boolean; isHidden: boolean }} FsEntry */

import { iconFor } from './lib/icons.js';

const STORAGE_PROJECT = 'projectPath';
const STORAGE_EXPANDED = 'expandedPaths';
const STORAGE_FILTER = 'filter';
/** История открытых проектов: самые свежие первыми. */
const STORAGE_RECENT = 'recentProjects';

/**
 * Сколько проектов помнить.
 *
 * Десять — предел, за которым список перестаёт помогать: в меню он уже не
 * помещается без прокрутки, а найти в нём нужное дольше, чем открыть папку.
 */
const RECENT_LIMIT = 10;

/** Каталоги, которые почти никогда не нужны и всегда огромны. */
const HIDDEN_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'target', 'dist', 'build']);

/** @param {string} parent @param {string} name */
function joinPath(parent, name) {
  if (!parent) return name;
  const sep = parent.includes('/') && !parent.includes('\\') ? '/' : '\\';
  return parent.endsWith('/') || parent.endsWith('\\') ? `${parent}${name}` : `${parent}${sep}${name}`;
}

/** @param {string} path */
function baseName(path) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * Привести запись `readDir` к внутреннему виду.
 * @param {any} raw
 * @param {string} parentPath
 * @returns {FsEntry | null}
 */
function normalizeEntry(raw, parentPath) {
  if (!raw || typeof raw !== 'object') return null;
  const name = typeof raw.name === 'string' ? raw.name : '';
  if (!name) return null;

  const isDir = raw.isDir === true || raw.is_dir === true || raw.isDirectory === true;
  const path =
    (typeof raw.path === 'string' && raw.path) ||
    (typeof raw.fullPath === 'string' && raw.fullPath) ||
    joinPath(parentPath, name);

  return { name, path, isDir, isHidden: raw.isHidden === true || raw.is_hidden === true };
}

/**
 * Сравнение записей: каталоги первыми, затем по имени без учёта регистра.
 * @param {FsEntry} a
 * @param {FsEntry} b
 */
function compareEntries(a, b) {
  if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

// ---------------------------------------------------------------------------
// Контекстное меню
// ---------------------------------------------------------------------------

class ContextMenu {
  /** @type {HTMLElement} */
  #element;
  /** @type {(() => void) | null} */
  #onHide = null;

  constructor() {
    this.#element = document.createElement('div');
    this.#element.className = 'explorer-menu';
    this.#element.hidden = true;
    this.#element.setAttribute('role', 'menu');
  }

  get element() {
    return this.#element;
  }

  /**
   * @param {number} x
   * @param {number} y
   * @param {Array<{
   *   label: string;
   *   action: () => void;
   *   danger?: boolean;
   *   separator?: boolean;
   *   shortcut?: string;
   *   disabled?: boolean;
   * }>} items
   */
  show(x, y, items) {
    this.hide();
    for (const item of items) {
      if (item.separator) {
        const sep = document.createElement('div');
        sep.className = 'explorer-menu-sep';
        this.#element.appendChild(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `explorer-menu-item${item.danger ? ' danger' : ''}`;
      btn.setAttribute('role', 'menuitem');

      // Подпись и сочетание клавиш — разными узлами: сочетание прижимается
      // вправо и не мешает длинной подписи.
      const label = document.createElement('span');
      label.className = 'explorer-menu-label';
      label.textContent = item.label;
      btn.appendChild(label);

      if (item.shortcut) {
        const keys = document.createElement('span');
        keys.className = 'explorer-menu-keys';
        keys.textContent = item.shortcut;
        btn.appendChild(keys);
      }

      if (item.disabled) {
        // Пункт виден, но недоступен: так пользователь узнаёт, что операция
        // есть, просто сейчас нечего вставлять.
        btn.disabled = true;
        btn.setAttribute('aria-disabled', 'true');
      } else {
        btn.addEventListener('click', () => {
          this.hide();
          item.action();
        });
      }

      this.#element.appendChild(btn);
    }

    // Меню должно оставаться в окне: у правого/нижнего края оно разворачивается.
    this.#element.hidden = false;
    this.#element.style.left = '0px';
    this.#element.style.top = '0px';
    const rect = this.#element.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - rect.width - 8);
    const top = Math.min(y, window.innerHeight - rect.height - 8);
    this.#element.style.left = `${Math.max(4, left)}px`;
    this.#element.style.top = `${Math.max(4, top)}px`;

    document.body.appendChild(this.#element);

    const onDocClick = (/** @type {MouseEvent} */ e) => {
      if (!this.#element.contains(/** @type {Node} */ (e.target))) this.hide();
    };
    const onKey = (/** @type {KeyboardEvent} */ e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.hide();
      }
    };
    // `setTimeout` — иначе текущий клик сразу закроет только что открытое меню.
    setTimeout(() => {
      document.addEventListener('mousedown', onDocClick);
      document.addEventListener('keydown', onKey, true);
    }, 0);
    this.#onHide = () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey, true);
    };
  }

  hide() {
    if (this.#element.hidden) return;
    this.#element.hidden = true;
    this.#element.replaceChildren();
    this.#element.remove();
    this.#onHide?.();
    this.#onHide = null;
  }

  dispose() {
    this.hide();
    this.#element.remove();
  }
}

// ---------------------------------------------------------------------------
// Узел дерева
// ---------------------------------------------------------------------------

class ExplorerNode {
  /** @type {ExplorerTree} */
  #tree;
  /** @type {FsEntry} */
  #entry;
  /** @type {HTMLElement} */
  #element;
  /** @type {HTMLElement | null} */
  #childrenEl = null;
  /** @type {HTMLElement} */
  #row;
  #loaded = false;
  /** @type {string | null} */
  #error = null;

  /** @param {ExplorerTree} tree @param {FsEntry} entry */
  constructor(tree, entry) {
    this.#tree = tree;
    this.#entry = entry;
    this.#element = document.createElement('div');
    this.#element.className = 'explorer-node';
    this.#row = this.#buildRow();
    this.#element.appendChild(this.#row);

    if (entry.isDir) {
      this.#childrenEl = document.createElement('div');
      this.#childrenEl.className = 'explorer-children';
      this.#childrenEl.hidden = true;
      this.#element.appendChild(this.#childrenEl);
    }
  }

  get element() {
    return this.#element;
  }
  get path() {
    return this.#entry.path;
  }
  get isDir() {
    return this.#entry.isDir;
  }
  get row() {
    return this.#row;
  }

  /** Контейнер детей: нужен для inline-ввода имени внутри папки. */
  get childrenElement() {
    return this.#childrenEl;
  }

  /**
   * Найти вложенный узел по пути.
   *
   * Ищет только среди уже отрисованных детей: если папка не раскрыта, её
   * содержимого в DOM нет. Для создания файла это неважно — папку перед
   * этим раскрывают.
   *
   * @param {string} path
   * @returns {ExplorerNode | null}
   */
  findByPath(path) {
    if (!this.#childrenEl) return null;
    for (const child of [...this.#childrenEl.children]) {
      const node = /** @type {any} */ (child)._node;
      if (!node) continue;
      if (node.path === path) return node;
      const deeper = node.findByPath?.(path);
      if (deeper) return deeper;
    }
    return null;
  }

  /** Сбросить кэш каталога: после внешних изменений дерево нужно перечитать. */
  invalidate() {
    if (!this.#entry.isDir) return;
    this.#loaded = false;
    this.#error = null;
    if (this.#childrenEl) this.#childrenEl.replaceChildren();
  }

  async renderIfExpanded() {
    if (this.#entry.isDir && this.#tree.isExpanded(this.path)) {
      await this.#ensureChildren();
      this.#setExpandedVisual(true);
    }
  }

  #buildRow() {
    const row = document.createElement('div');
    row.className = 'explorer-row';
    row.classList.toggle('is-dir', this.#entry.isDir);
    row.classList.toggle('is-file', !this.#entry.isDir);
    row.title = this.#entry.path;
    row.dataset.path = this.#entry.path;
    row.tabIndex = -1;

    const chevron = document.createElement('span');
    chevron.className = 'explorer-chevron';
    if (this.#entry.isDir) chevron.textContent = this.#tree.isExpanded(this.path) ? '▾' : '▸';
    row.appendChild(chevron);

    const icon = document.createElement('span');
    icon.className = 'explorer-icon';
    // Иконка по типу файла: `main.rs`, `package.json` и `style.css` выглядят
    // по-разному, а не одинаковым `📄`.
    const spec = iconFor(this.#entry.name, {
      isDir: this.#entry.isDir,
      expanded: this.#entry.isDir ? this.#tree.isExpanded(this.path) : false,
    });
    icon.textContent = spec.glyph;
    icon.style.color = spec.color;
    icon.title = spec.kind;
    row.appendChild(icon);

    const label = document.createElement('span');
    label.className = 'explorer-label';
    label.textContent = this.#entry.name;
    row.appendChild(label);

    row.addEventListener('click', () => {
      this.#tree.select(this);
      if (this.#entry.isDir) void this.toggle();
      else this.#tree.openFile(this.#entry.path);
    });

    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.#tree.select(this);
      this.#tree.showContextMenu(this, e.clientX, e.clientY);
    });

    // Двойной клик по папке — раскрыть/свернуть вместе с вложенными.
    row.addEventListener('dblclick', () => {
      if (this.#entry.isDir) void this.toggle(true);
    });

    return row;
  }

  /** @param {boolean} [deep] раскрыть/свернуть всё поддерево */
  async toggle(deep = false) {
    const expanded = !this.#tree.isExpanded(this.path);
    this.#tree.setExpanded(this.path, expanded);
    this.#setExpandedVisual(expanded);
    if (expanded) {
      await this.#ensureChildren();
      if (deep) await this.#expandAll(this.#childrenEl);
    }
    this.#tree.schedulePersist();
  }

  /** @param {HTMLElement | null} container */
  async #expandAll(container) {
    if (!container) return;
    for (const child of container.children) {
      const node = /** @type {any} */ (child)._node;
      if (node?.isDir) {
        this.#tree.setExpanded(node.path, true);
        node.#setExpandedVisual(true);
        await node.#ensureChildren();
        await node.#expandAll(node.#childrenEl);
      }
    }
  }

  /** @param {boolean} expanded */
  #setExpandedVisual(expanded) {
    this.#row.classList.toggle('expanded', expanded);
    if (this.#childrenEl) this.#childrenEl.hidden = !expanded;
    const chevron = this.#row.querySelector('.explorer-chevron');
    if (chevron && this.#entry.isDir) chevron.textContent = expanded ? '▾' : '▸';
  }

  async #ensureChildren() {
    if (!this.#childrenEl) return;
    if (this.#loaded) return;

    this.#loaded = true;
    this.#childrenEl.replaceChildren();

    let entries;
    try {
      entries = await this.#tree.readDirectory(this.path);
    } catch (e) {
      // Ошибка должна быть видна в дереве: «пустая папка» и «нет прав» —
      // разные вещи, и пользователь должен понимать, что произошло.
      this.#error = String(e);
      const err = document.createElement('div');
      err.className = 'explorer-error';
      err.textContent = `Не удалось прочитать: ${this.#error}`;
      this.#childrenEl.appendChild(err);
      return;
    }

    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'explorer-empty-node';
      empty.textContent = 'пусто';
      this.#childrenEl.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const entry of entries) {
      const node = new ExplorerNode(this.#tree, entry);
      // Ссылка нужна `#expandAll`: иначе пришлось бы искать узел по DOM.
      /** @type {any} */ (node.element)._node = node;
      fragment.appendChild(node.element);
    }
    this.#childrenEl.appendChild(fragment);

    // Раскрытые ранее подкаталоги восстанавливаем после вставки: так DOM
    // вставляется один раз, а не на каждый узел.
    for (const child of [...this.#childrenEl.children]) {
      const node = /** @type {any} */ (child)._node;
      if (node) await node.renderIfExpanded();
    }
  }

  /** Перечитать каталог, если он раскрыт. */
  async refresh() {
    if (!this.#entry.isDir || !this.#tree.isExpanded(this.path)) return;
    this.invalidate();
    await this.#ensureChildren();
  }

  /** Найти дочерний узел по пути (только среди загруженных). */
  /** @param {string} path */
  findChild(path) {
    if (!this.#childrenEl) return null;
    for (const child of [...this.#childrenEl.children]) {
      const node = /** @type {any} */ (child)._node;
      if (node?.path === path) return node;
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Дерево
// ---------------------------------------------------------------------------

class ExplorerTree {
  /** @type {PluginContext} */
  #ctx;
  /** @type {any} */
  #fs;
  /** Сервис наблюдения за файлами: `watch` есть только здесь. */
  #fsTools;
  /** @type {HTMLElement} */
  #header;
  /** Подпись в шапке: отдельный узел, чтобы кнопки рядом не затирались. */
  #headerLabel;
  /** @type {HTMLElement} */
  #container;
  /** @type {ContextMenu} */
  #menu;
  /** @type {HTMLInputElement} */
  #filterInput;
  /** @type {Set<string>} */
  #expanded = new Set();
  /** @type {ReturnType<typeof setTimeout> | null} */
  #saveTimer = null;
  /** @type {string | null} */
  #rootPath = null;
  #filter = '';
  /** @type {ExplorerNode | null} */
  #selected = null;
  /**
   * Внутренний буфер обмена для файлов.
   *
   * Системный буфер Windows для файлов требует `CF_HDROP`, которого нет в
   * браузерном API. Свой буфер решает задачу «скопировал здесь — вставил там»
   * внутри IDE, что и нужно в 99% случаев.
   *
   * @type {{ path: string; mode: 'copy'|'cut' } | null}
   */
  #clipboard = null;
  /** @type {{ dispose(): void } | null} */
  #watch = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  #refreshTimer = null;
  /**
   * Пункты контекстного меню от других плагинов.
   *
   * `explorer.api.addMenuItem()` кладёт сюда запись, и она рисуется в меню
   * файла/папки. Так «Открыть превью Markdown» живёт в своём плагине, а
   * проводник не знает ни про Markdown, ни про превью.
   *
   * @type {Array<{
   *   label: string;
   *   when: (info: { path: string; isDir: boolean; name: string }) => boolean;
   *   run: (info: { path: string; isDir: boolean; name: string }) => void;
   *   owner: string;
   * }>}
   */
  #menuItems = [];
  /**
   * Обработчики открытия файла от других плагинов.
   *
   * Плагин говорит «этот файл я открою сам» и возвращает `true` — тогда
   * событие `explorer:fileOpen` не эмитится и редактор не пытается читать
   * бинарь как текст. Так картинки открываются просмотрщиком, а не ошибкой.
   *
   * @type {Array<{
   *   handle: (info: { path: string; name: string; isDir: boolean }) => boolean;
   *   owner: string;
   * }>}
   */
  #openHandlers = [];

  /**
   * @param {PluginContext} ctx
   * @param {any} fs
   * @param {any} fsTools сервис наблюдения за файлами (`watch` живёт только здесь)
   * @param {{
   *   header: HTMLElement;
   *   headerLabel: HTMLElement;
   *   container: HTMLElement;
   *   filter: HTMLInputElement;
   * }} ui
   */
  constructor(ctx, fs, fsTools, ui) {
    this.#ctx = ctx;
    this.#fs = fs;
    this.#fsTools = fsTools;
    this.#header = ui.header;
    this.#headerLabel = ui.headerLabel;
    this.#container = ui.container;
    this.#filterInput = ui.filter;
    this.#menu = new ContextMenu();
  }

  get rootPath() {
    return this.#rootPath;
  }

  get menu() {
    return this.#menu;
  }

  /**
   * Добавить пункт в контекстное меню файла/папки.
   *
   * `when` решает, показывать ли пункт (например, только для `.md`),
   * `run` получает путь. Возвращает `Disposable`: при выгрузке плагина
   * пункт должен исчезнуть вместе с ним.
   *
   * @param {{
   *   label: string;
   *   when?: (info: { path: string; isDir: boolean; name: string }) => boolean;
   *   run: (info: { path: string; isDir: boolean; name: string }) => void;
   * }} spec
   * @param {string} owner id плагина-владельца
   */
  addMenuItem(spec, owner) {
    if (!spec || typeof spec.label !== 'string' || typeof spec.run !== 'function') {
      return { dispose() {} };
    }
    const entry = {
      label: spec.label,
      when: typeof spec.when === 'function' ? spec.when : () => true,
      run: spec.run,
      owner,
    };
    this.#menuItems.push(entry);
    return {
      dispose: () => {
        const i = this.#menuItems.indexOf(entry);
        if (i >= 0) this.#menuItems.splice(i, 1);
      },
    };
  }

  /**
   * Перехватить открытие файла.
   *
   * Обработчик получает `{ path, name, isDir }` и возвращает `true`, если
   * открыл файл сам. Тогда `explorer:fileOpen` не эмитится, и редактор не
   * пытается прочитать бинарь как текст.
   *
   * Возвращает `Disposable`: при выгрузке плагина перехват снимается.
   *
   * @param {(info: { path: string; name: string; isDir: boolean }) => boolean} handle
   * @param {string} owner id плагина-владельца
   */
  addOpenHandler(handle, owner) {
    if (typeof handle !== 'function') return { dispose() {} };
    const entry = { handle, owner };
    // Новый обработчик идёт первым: плагин, который только что активировался,
    // должен перехватывать раньше общего «открыть в редакторе».
    this.#openHandlers.unshift(entry);
    return {
      dispose: () => {
        const i = this.#openHandlers.indexOf(entry);
        if (i >= 0) this.#openHandlers.splice(i, 1);
      },
    };
  }

  /** @param {string} path */
  isExpanded(path) {
    return this.#expanded.has(path);
  }

  /** @param {string} path @param {boolean} expanded */
  setExpanded(path, expanded) {
    if (expanded) this.#expanded.add(path);
    else this.#expanded.delete(path);
  }

  schedulePersist() {
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = null;
      void this.#ctx.storage.set(STORAGE_EXPANDED, [...this.#expanded]);
    }, 250);
  }

  async restore() {
    const filter = await this.#ctx.storage.get(STORAGE_FILTER);
    if (typeof filter === 'string') {
      this.#filter = filter;
      this.#filterInput.value = filter;
    }
    const expanded = await this.#ctx.storage.get(STORAGE_EXPANDED);
    if (Array.isArray(expanded)) for (const p of expanded) this.#expanded.add(p);

    const path = await this.#ctx.storage.get(STORAGE_PROJECT);
    if (typeof path === 'string' && path) await this.open(path, { persist: false });
    else this.#showPlaceholder('Проект не открыт. Файл → Открыть проект…');
  }

  /**
   * @param {string} path
   * @param {{ persist?: boolean }} [options]
   */
  async open(path, options = {}) {
    const target = String(path ?? '').trim().replace(/^["']|["']$/g, '');
    if (!target) return false;

    let stat;
    try {
      stat = await this.#fs.stat(target);
    } catch (e) {
      this.#showPlaceholder(`Не удалось проверить путь: ${String(e)}`);
      return false;
    }
    if (!stat || stat.isDir !== true) {
      this.#showPlaceholder(`Это не папка: ${target}`);
      return false;
    }

    this.#rootPath = target;
    this.#setHeader(target);
    await this.#render();
    await this.#startWatching(target);
    if (options.persist !== false) {
      await this.#ctx.storage.set(STORAGE_PROJECT, target);
      // Другие плагины (редактор) подписываются на наблюдение за этим корнем.
      await this.#ctx.storage.set('workspaceRoot', target);
      await this.#rememberRecent(target);
    }

    this.#ctx.events.emit('explorer:rootChanged', { path: target });
    void this.#ctx.io.publish('rootChanged', { path: target });
    return true;
  }

  /**
   * Запомнить проект в истории.
   *
   * Путь переносится в начало списка, дубликаты убираются. Открытие одного и
   * того же проекта дважды не должно давать две строки в меню.
   *
   * @param {string} path
   */
  async #rememberRecent(path) {
    const list = await this.recentProjects();
    const next = [path, ...list.filter((p) => p.toLowerCase() !== path.toLowerCase())];
    await this.#ctx.storage.set(STORAGE_RECENT, next.slice(0, RECENT_LIMIT));
  }

  /**
   * История проектов, самые свежие первыми.
   *
   * Читается напрямую из хранилища, а не из кэша в памяти: список нужен
   * другому плагину (меню), и он должен видеть актуальное состояние, даже
   * если проекты открывались в другом окне.
   *
   * @returns {Promise<string[]>}
   */
  async recentProjects() {
    const stored = await this.#ctx.storage.get(STORAGE_RECENT);
    if (!Array.isArray(stored)) return [];
    return stored.filter((item) => typeof item === 'string' && item.trim() !== '');
  }

  /** Очистить историю проектов. */
  async clearRecent() {
    await this.#ctx.storage.set(STORAGE_RECENT, []);
    return true;
  }

  close() {
    this.#stopWatching();
    this.#rootPath = null;
    this.#expanded.clear();
    this.#container.replaceChildren();
    this.#setHeader(null);
    this.#showPlaceholder('Проект не открыт. Файл → Открыть проект…');
    void this.#ctx.storage.delete(STORAGE_PROJECT);
    void this.#ctx.storage.set(STORAGE_EXPANDED, []);
    this.#ctx.events.emit('explorer:rootChanged', { path: null });
  }

  /**
   * Прочитать каталог с учётом фильтра.
   * @param {string} dirPath
   * @returns {Promise<FsEntry[]>}
   */
  async readDirectory(dirPath) {
    const raw = await this.#fs.readDir(dirPath);
    if (!Array.isArray(raw)) return [];
    const entries = [];
    for (const item of raw) {
      const entry = normalizeEntry(item, dirPath);
      if (!entry) continue;
      // Скрытое показываем только если пользователь сам ищет: `.env` и
      // `.gitignore` нужны, а `.git` внутри — нет.
      if (!entry.isDir && entry.name.startsWith('.') && !this.#filter) continue;
      if (entry.isDir && HIDDEN_DIRS.has(entry.name) && !this.#filter) continue;
      entries.push(entry);
    }
    entries.sort(compareEntries);
    return this.#filter ? entries.filter((e) => this.#matchesFilter(e)) : entries;
  }

  /** @param {FsEntry} entry */
  #matchesFilter(entry) {
    if (!this.#filter) return true;
    return entry.name.toLowerCase().includes(this.#filter.toLowerCase());
  }

  /** @param {string} value */
  setFilter(value) {
    this.#filter = value.trim();
    void this.#ctx.storage.set(STORAGE_FILTER, this.#filter);
    if (this.#rootPath) void this.#render();
  }

  /**
   * Открыть файл: сначала спрашиваем обработчики плагинов, потом редактор.
   *
   * Плагин может перехватить открытие (картинка, PDF, что угодно) и вернуть
   * `true` — тогда событие `explorer:fileOpen` не эмитится. Иначе редактор
   * получил бы бинарный файл и показал «не текстовый».
   *
   * Если обработчик упал — открываем как обычно: сломанный плагин не должен
   * мешать работать с файлами.
   *
   * @param {string} path
   */
  openFile(path) {
    const info = { path, name: baseName(path), isDir: false };
    for (const handler of this.#openHandlers) {
      try {
        if (handler.handle(info) === true) return;
      } catch (error) {
        this.#ctx.log.warn(`обработчик открытия «${handler.owner}» упал`, error);
      }
    }
    this.#ctx.events.emit('explorer:fileOpen', { path, name: info.name });
  }

  /** @param {ExplorerNode} node */
  select(node) {
    if (this.#selected && this.#selected !== node) {
      this.#selected.row.classList.remove('selected');
      this.#selected.row.tabIndex = -1;
    }
    this.#selected = node;
    node.row.classList.add('selected');
    node.row.tabIndex = 0;
    node.row.focus();
  }

  get selected() {
    return this.#selected;
  }

  /** @param {ExplorerNode} node @param {number} x @param {number} y */
  showContextMenu(node, x, y) {
    const isDir = node.isDir;
    const path = node.path;
    const dir = isDir ? path : parentOf(path);
    const buffer = this.#clipboard;

    // Пункты от других плагинов (превью Markdown и всё, что появится
    // дальше). Вставляются перед служебными — «Обновить» должно оставаться
    // последним, как в проводнике Windows.
    const external = this.#menuItems
      .map((entry) => {
        try {
          if (!entry.when({ path, isDir, name: baseName(path) })) return null;
          return {
            label: entry.label,
            action: () => entry.run({ path, isDir, name: baseName(path) }),
          };
        } catch (error) {
          // Чужой пункт не должен ломать меню: плагин мог упасть или
          // вернуть мусор в `when`.
          this.#ctx.log.warn(`пункт меню «${entry.label}» пропущен`, error);
          return null;
        }
      })
      .filter((item) => item !== null);

    this.#menu.show(x, y, [
      {
        label: isDir ? 'Новый файл…' : 'Новый файл рядом…',
        action: () => void this.createEntry(dir, 'file'),
      },
      {
        label: 'Новая папка…',
        action: () => void this.createEntry(dir, 'dir'),
      },
      { separator: true, label: '', action: () => {} },
      {
        label: 'Копировать',
        shortcut: 'Ctrl+C',
        action: () => this.setClipboard(path, 'copy'),
      },
      {
        label: 'Вырезать',
        shortcut: 'Ctrl+X',
        action: () => this.setClipboard(path, 'cut'),
      },
      {
        label: buffer ? `Вставить «${baseName(buffer.path)}»` : 'Вставить',
        shortcut: 'Ctrl+V',
        disabled: !buffer,
        action: () => void this.pasteInto(dir),
      },
      {
        label: 'Дублировать',
        shortcut: 'Ctrl+D',
        action: () => void this.duplicateEntry(path),
      },
      { separator: true, label: '', action: () => {} },
      {
        label: 'Переименовать…',
        shortcut: 'F2',
        action: () => void this.renameEntry(path),
      },
      {
        label: 'Удалить',
        shortcut: 'Del',
        danger: true,
        action: () => void this.deleteEntry(path),
      },
      { separator: true, label: '', action: () => {} },
      {
        label: 'Копировать путь',
        action: () => void this.copyPath(path),
      },
      {
        label: 'Показать в проводнике',
        action: () => void this.#fs.reveal(path).catch(() => {}),
      },
      // Чужие пункты — отдельной группой: пользователь должен видеть, где
      // заканчиваются операции с файлом и начинаются возможности плагинов.
      ...(external.length > 0
        ? [{ separator: true, label: '', action: () => {} }, ...external]
        : []),
      { separator: true, label: '', action: () => {} },
      {
        label: 'Обновить',
        action: () => void this.refreshAll(),
      },
    ]);
  }

  /**
   * Создать файл или папку.
   *
   * Имя вводится прямо в дереве, как в VS Code: строка с полем ввода
   * появляется в нужном месте, `Enter` создаёт, `Esc` отменяет. Модалка
   * здесь была бы хуже — она закрывает дерево и не даёт видеть, куда
   * попадёт файл.
   *
   * @param {'file'|'dir'} kind
   * @param {string} parent
   */
  async createEntry(parent, kind) {
    // Ввод идёт внутри родителя: раскрываем его, иначе поля не будет видно.
    this.setExpanded(parent, true);
    if (parent === this.#rootPath) await this.#render();
    else await this.#nodeAt(parent)?.renderIfExpanded();

    const host =
      parent === this.#rootPath
        ? this.#container
        : (this.#nodeAt(parent)?.childrenElement ?? this.#container);

    const name = await this.#promptInlineName(host, kind);
    if (!name) return;

    const target = joinPath(parent, name);
    try {
      if (kind === 'dir') {
        await this.#fs.mkdir(target, false);
      } else {
        // `writeFile` создаёт файл; родительский каталог должен существовать.
        await this.#fs.writeFile(target, '');
      }
    } catch (e) {
      this.#ctx.ui.notify(`Не удалось создать: ${String(e)}`, { level: 'error' });
      return;
    }

    this.setExpanded(parent, true);
    await this.refreshAll();
    if (kind === 'file') this.openFile(target);
    this.#ctx.events.emit('explorer:changed', { path: target, kind: 'created' });
  }

  /**
   * Поле ввода имени прямо в дереве.
   *
   * Возвращает введённое имя или `null`, если пользователь отказался.
   * Расширение не подставляется: VS Code тоже его не подставляет — имя
   * вводится целиком, `main.ts`, а не `main`.
   *
   * @param {HTMLElement} host
   * @param {'file'|'dir'} kind
   * @returns {Promise<string | null>}
   */
  #promptInlineName(host, kind) {
    return new Promise((resolve) => {
      const row = document.createElement('div');
      row.className = 'explorer-inline-row';

      const icon = document.createElement('span');
      icon.className = 'explorer-icon';
      icon.textContent = kind === 'dir' ? '📁' : '📄';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'explorer-inline-input';
      input.placeholder = kind === 'dir' ? 'имя папки' : 'имя файла, например main.ts';
      input.spellcheck = false;
      input.autocomplete = 'off';

      const error = document.createElement('div');
      error.className = 'explorer-inline-error';
      error.hidden = true;

      row.append(icon, input);
      // Поле вставляется первым: новые файлы ожидаешь сверху списка.
      host.prepend(row);
      host.appendChild(error);

      /** @param {string | null} value */
      const finish = (value) => {
        row.remove();
        error.remove();
        resolve(value);
      };

      /** Проверить имя и показать причину, если оно не годится. */
      const validate = (/** @type {string} */ value) => {
        const v = value.trim();
        if (!v) return 'Имя не может быть пустым';
        if (/[\\/:*?"<>|]/.test(v)) return 'Имя содержит недопустимые символы';
        if (v === '.' || v === '..') return 'Такое имя занято системой';
        return null;
      };

      input.addEventListener('keydown', (event) => {
        // Останавливаем всплытие: иначе стрелки и Enter уйдут в дерево и
        // переместят выделение вместо ввода.
        event.stopPropagation();

        if (event.key === 'Escape') {
          event.preventDefault();
          finish(null);
          return;
        }
        if (event.key !== 'Enter') {
          error.hidden = true;
          return;
        }

        event.preventDefault();
        const reason = validate(input.value);
        if (reason) {
          error.textContent = reason;
          error.hidden = false;
          return;
        }
        finish(input.value.trim());
      });

      // Уход фокуса — отмена: иначе поле осталось бы висеть в дереве.
      input.addEventListener('blur', () => {
        // Дать шанс `keydown` обработать Enter раньше `blur`.
        setTimeout(() => finish(null), 120);
      });

      input.focus();
    });
  }

  /** @param {string} path */
  async renameEntry(path) {    const oldName = baseName(path);
    const name = await this.#ctx.ui.prompt('Новое имя:', {
      title: 'Переименовать',
      value: oldName,
      validate: (value) => {
        const v = value.trim();
        if (!v) return 'Имя не может быть пустым';
        if (/[\\/:*?"<>|]/.test(v)) return 'Имя содержит недопустимые символы';
        return null;
      },
    });
    if (!name || name.trim() === oldName) return;

    const target = joinPath(parentOf(path), name.trim());
    try {
      await this.#fs.rename(path, target, false);
    } catch (e) {
      this.#ctx.ui.notify(`Не удалось переименовать: ${String(e)}`, { level: 'error' });
      return;
    }

    this.#ctx.events.emit('explorer:changed', { path: target, kind: 'renamed', from: path });
    await this.refreshAll();
  }

  /** @param {string} path */
  async deleteEntry(path) {
    const name = baseName(path);
    const ok = await this.#ctx.ui.confirm(
      `Удалить «${name}»? Действие необратимо.`,
      { title: 'Удаление', confirmLabel: 'Удалить', danger: true },
    );
    if (!ok) return;

    try {
      await this.#fs.remove(path, true);
    } catch (e) {
      this.#ctx.ui.notify(`Не удалось удалить: ${String(e)}`, { level: 'error' });
      return;
    }

    this.#ctx.events.emit('explorer:changed', { path, kind: 'removed' });
    await this.refreshAll();
  }

  /** @param {string} path */
  async copyPath(path) {
    try {
      await navigator.clipboard.writeText(path);
      this.#ctx.ui.notify('Путь скопирован', { level: 'success', timeoutMs: 1500 });
    } catch {
      // Буфер обмена может быть недоступен: показываем путь, чтобы его
      // можно было выделить руками.
      await this.#ctx.ui.confirm(path, { title: 'Путь', confirmLabel: 'OK', cancelLabel: 'Закрыть' });
    }
  }

  /**
   * Дублировать файл или папку рядом с оригиналом.
   *
   * Имя строится как `name (копия)`, `name (копия 2)` — так же, как это делает
   * проводник Windows, чтобы пользователь не задумывался о схеме.
   *
   * @param {string} path
   */
  async duplicateEntry(path) {
    const parent = parentOf(path);
    const name = baseName(path);
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';

    try {
      // Ищем свободное имя: иначе копия затрёт существующий файл.
      let target = joinPath(parent, `${stem} (копия)${ext}`);
      let counter = 2;
      while (await this.#fs.stat(target)) {
        target = joinPath(parent, `${stem} (копия ${counter})${ext}`);
        counter++;
        if (counter > 1000) throw new Error('слишком много копий подряд');
      }

      await this.#fs.copy(path, target, false);
      await this.refreshAll();
      this.#ctx.ui.notify(`Создана копия: ${baseName(target)}`, {
        level: 'success',
        timeoutMs: 2000,
      });
    } catch (error) {
      this.#ctx.ui.notify(`Не удалось дублировать: ${String(error)}`, {
        level: 'error',
        timeoutMs: 4000,
      });
    }
  }

  /**
   * Положить путь в буфер обмена IDE.
   *
   * Это внутренний буфер, а не системный: копирование файла в системный буфер
   * Windows требует формата `CF_HDROP`, которого нет в браузерном API.
   *
   * @param {string} path
   * @param {'copy'|'cut'} mode
   */
  setClipboard(path, mode) {
    this.#clipboard = { path, mode };
    this.#ctx.ui.notify(
      mode === 'cut' ? `Вырезано: ${baseName(path)}` : `Скопировано: ${baseName(path)}`,
      { level: 'info', timeoutMs: 1500 },
    );
  }

  /**
   * Вставить из внутреннего буфера в папку.
   *
   * @param {string} targetDir
   */
  async pasteInto(targetDir) {
    const buffer = this.#clipboard;
    if (!buffer) return;

    const name = baseName(buffer.path);
    const target = joinPath(targetDir, name);

    try {
      // Вставка в ту же папку — это дублирование, иначе `copy` в себя же
      // затрёт файл нулевого размера.
      if (target === buffer.path) {
        await this.duplicateEntry(buffer.path);
        return;
      }

      if (await this.#fs.stat(target)) {
        const overwrite = await this.#ctx.ui.confirm(
          `«${name}» уже существует в этой папке. Заменить?`,
          { title: 'Вставка', confirmLabel: 'Заменить', cancelLabel: 'Отмена', danger: true },
        );
        if (!overwrite) return;
      }

      if (buffer.mode === 'cut') {
        await this.#fs.rename(buffer.path, target, true);
        this.#clipboard = null;
      } else {
        await this.#fs.copy(buffer.path, target, true);
      }

      await this.refreshAll();
      this.#ctx.ui.notify(`Вставлено: ${name}`, { level: 'success', timeoutMs: 2000 });
    } catch (error) {
      this.#ctx.ui.notify(`Не удалось вставить: ${String(error)}`, {
        level: 'error',
        timeoutMs: 4000,
      });
    }
  }

  async refreshAll() {
    if (!this.#rootPath) return;
    const scroll = this.#container.scrollTop;
    await this.#render();
    this.#container.scrollTop = scroll;
  }

  /**
   * Найти узел дерева по пути.
   *
   * Нужен для операций, адресованных папке (создание файла внутри неё):
   * `renderIfExpanded` и контейнер детей живут в узле, а не в дереве.
   *
   * @param {string} path
   * @returns {ExplorerNode | null}
   */
  #nodeAt(path) {
    for (const child of [...this.#container.children]) {
      const node = /** @type {any} */ (child)._node;
      if (node?.path === path) return node;
      const deeper = node?.findByPath?.(path);
      if (deeper) return deeper;
    }
    return null;
  }

  /** Клавиатурная навигация по дереву. */
  /** @param {KeyboardEvent} e */
  handleKey(e) {
    const rows = [...this.#container.querySelectorAll('.explorer-row')];
    if (rows.length === 0) return;
    const current = this.#selected?.row;
    const index = current ? rows.indexOf(current) : -1;

    /** @param {number} next */
    const focusRow = (next) => {
      const row = /** @type {HTMLElement} */ (rows[next]);
      const node = /** @type {any} */ (row.parentElement)._node;
      if (node) this.select(node);
    };

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focusRow(Math.min(rows.length - 1, index + 1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        focusRow(Math.max(0, index - 1));
        break;
      case 'ArrowRight':
        if (this.#selected?.isDir && !this.isExpanded(this.#selected.path)) {
          e.preventDefault();
          void this.#selected.toggle();
        }
        break;
      case 'ArrowLeft':
        if (this.#selected?.isDir && this.isExpanded(this.#selected.path)) {
          e.preventDefault();
          void this.#selected.toggle();
        }
        break;
      case 'Enter':
        if (this.#selected) {
          e.preventDefault();
          if (this.#selected.isDir) void this.#selected.toggle();
          else this.openFile(this.#selected.path);
        }
        break;
      case 'F2':
        if (this.#selected) {
          e.preventDefault();
          void this.renameEntry(this.#selected.path);
        }
        break;
      case 'Delete':
        if (this.#selected) {
          e.preventDefault();
          void this.deleteEntry(this.#selected.path);
        }
        break;
      default:
        break;
    }
  }

  /**
   * Сочетания клавиш для файловых операций.
   *
   * Отдельно от `handleKey`: навигация по дереву работает без модификаторов,
   * а копирование/вставка — только с Ctrl. Смешивать их в одном `switch`
   * значит проверять `ctrlKey` в каждой ветке.
   *
   * @param {KeyboardEvent} e
   * @returns {boolean} `true`, если событие обработано
   */
  handleClipboardKey(e) {
    if (!e.ctrlKey || e.altKey || e.metaKey) return false;
    const node = this.#selected;
    if (!node) return false;

    const key = e.key.toLowerCase();
    const dir = node.isDir ? node.path : parentOf(node.path);

    switch (key) {
      case 'c':
        e.preventDefault();
        this.setClipboard(node.path, 'copy');
        return true;
      case 'x':
        e.preventDefault();
        this.setClipboard(node.path, 'cut');
        return true;
      case 'v':
        e.preventDefault();
        void this.pasteInto(dir);
        return true;
      case 'd':
        e.preventDefault();
        void this.duplicateEntry(node.path);
        return true;
      default:
        return false;
    }
  }

  dispose() {
    this.#stopWatching();
    this.#menu.dispose();
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    if (this.#refreshTimer) clearTimeout(this.#refreshTimer);
  }

  // --- внутреннее ---------------------------------------------------------

  async #render() {
    this.#container.replaceChildren();
    if (!this.#rootPath) return;

    let entries;
    try {
      entries = await this.readDirectory(this.#rootPath);
    } catch (e) {
      this.#showPlaceholder(`Не удалось прочитать: ${String(e)}`);
      return;
    }

    if (entries.length === 0) {
      this.#showPlaceholder(this.#filter ? 'Ничего не найдено' : 'Папка пуста');
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const entry of entries) {
      const node = new ExplorerNode(this, entry);
      /** @type {any} */ (node.element)._node = node;
      fragment.appendChild(node.element);
    }
    this.#container.appendChild(fragment);

    for (const child of [...this.#container.children]) {
      const node = /** @type {any} */ (child)._node;
      if (node) await node.renderIfExpanded();
    }
  }

  /** @param {string} dirPath */
  async #startWatching(dirPath) {
    this.#stopWatching();
    // Сервиса наблюдения может не быть (урезанная сборка, тесты). Дерево
    // тогда работает без автообновления — это хуже, но не падение.
    if (!this.#fsTools || typeof this.#fsTools.watch !== 'function') {
      this.#ctx.log.warn('наблюдение за проектом недоступно: сервис fs.tools не подключён');
      return;
    }
    try {
      this.#watch = await this.#fsTools.watch(dirPath, (/** @type {any[]} */ changes) => {
        // Файлы пишутся пачками (сохранение, сборка): дерево обновляем один
        // раз после паузы, а не на каждое событие.
        if (this.#refreshTimer) clearTimeout(this.#refreshTimer);
        this.#refreshTimer = setTimeout(() => {
          this.#refreshTimer = null;
          void this.#onExternalChange(changes);
        }, 180);
      }, { recursive: true, debounceMs: 120 });
    } catch (e) {
      this.#ctx.log.warn(`наблюдение за проектом недоступно: ${String(e)}`);
    }
  }

  #stopWatching() {
    this.#watch?.dispose?.();
    this.#watch = null;
  }

  /** @param {Array<{ kind: string; path: string }>} changes */
  async #onExternalChange(changes) {
    if (!this.#rootPath) return;
    this.#ctx.log.debug(`изменения в проекте: ${changes.length}`);

    // Каталог, в котором что-то изменилось, нужно перечитать. Искать узел по
    // каждому файлу дороже, чем перечитать корень: дерево ленивое.
    await this.refreshAll();
    this.#ctx.events.emit('explorer:fsChanged', { changes });
  }

  /** @param {string | null} path */
  #setHeader(path) {
    if (path) {
      this.#headerLabel.textContent = baseName(path);
      this.#header.title = path;
    } else {
      this.#headerLabel.textContent = 'Explorer';
      this.#header.title = 'Проект не открыт';
    }
  }

  /** @param {string} message */
  #showPlaceholder(message) {
    const el = document.createElement('div');
    el.className = 'explorer-placeholder';
    el.textContent = message;
    this.#container.appendChild(el);
  }
}

/** @param {string} path */
function parentOf(path) {
  const normalized = path.replace(/[\\/]+$/, '');
  const idx = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
  return idx <= 0 ? normalized : normalized.slice(0, idx);
}

// ---------------------------------------------------------------------------
// Плагин
// ---------------------------------------------------------------------------

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const fs = await ctx.services.get('core.fs');
  if (!fs) throw new Error('core.fs service unavailable');

  // `watch` живёт в `fs.tools`, а не в `core.fs`: наблюдение за файлами —
  // отдельный сервис (нужен `notify`, пакетирование событий). Раньше вызов
  // шёл в `core.fs`, где метода нет, и проводник падал при открытии проекта.
  const fsTools = await ctx.services.get('fs.tools');

  const slot = await ctx.ui.slot('sidebar', { scroll: false });
  ctx.subscriptions.add(slot);
  slot.element.replaceChildren();

  // Шапка: подпись проекта и кнопки действий.
  //
  // Кнопка «+» нужна именно потому, что ПКМ — неочевидный жест: в пустой
  // папке не на что нажать, и создать файл было нечем вообще. Кнопка видна
  // всегда, работает и без проекта (тогда предлагает открыть папку).
  const header = document.createElement('div');
  header.className = 'explorer-header';

  const headerLabel = document.createElement('span');
  headerLabel.className = 'explorer-header-label';
  headerLabel.textContent = 'Explorer';
  header.appendChild(headerLabel);

  const headerActions = document.createElement('div');
  headerActions.className = 'explorer-header-actions';

  /** @param {string} label @param {string} title @param {string} action */
  const headerButton = (label, title, action) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'explorer-header-btn';
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.dataset.action = action;
    return btn;
  };

  const newFileBtn = headerButton('+', 'Новый файл (Ctrl+N)', 'new-file');
  const newFolderBtn = headerButton('⊞', 'Новая папка', 'new-folder');
  const refreshBtn = headerButton('⟳', 'Обновить (F5)', 'refresh');
  headerActions.append(newFileBtn, newFolderBtn, refreshBtn);
  header.appendChild(headerActions);

  slot.element.appendChild(header);

  const filterWrap = document.createElement('div');
  filterWrap.className = 'explorer-filter';
  const filterInput = document.createElement('input');
  filterInput.type = 'search';
  filterInput.className = 'explorer-filter-input';
  filterInput.placeholder = 'Фильтр по имени…';
  filterInput.spellcheck = false;
  filterWrap.appendChild(filterInput);
  slot.element.appendChild(filterWrap);

  const container = document.createElement('div');
  container.className = 'explorer-tree';
  container.tabIndex = 0;
  slot.element.appendChild(container);

  const tree = new ExplorerTree(ctx, fs, fsTools, {
    header,
    headerLabel,
    container,
    filter: filterInput,
  });
  ctx.subscriptions.add({ dispose: () => tree.dispose() });
  ctx.subscriptions.add({ dispose: () => tree.menu.dispose() });

  headerActions.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    const action = target.closest('[data-action]')?.getAttribute('data-action');
    if (!action) return;

    if (action === 'refresh') {
      void tree.refreshAll();
      return;
    }
    // Без открытого проекта создавать некуда: предлагаем открыть папку,
    // а не молча ничего не делать.
    const root = tree.rootPath;
    if (!root) {
      void ctx.commands.execute('menubar.file.openProject');
      return;
    }
    void tree.createEntry(root, action === 'new-folder' ? 'dir' : 'file');
  });

  filterInput.addEventListener('input', () => tree.setFilter(filterInput.value));
  filterInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      filterInput.value = '';
      tree.setFilter('');
      container.focus();
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      container.focus();
    }
  });

  container.addEventListener('keydown', (e) => {
    // Сначала файловые операции: они перехватывают Ctrl+C/X/V/D и не должны
    // доходить до навигации по дереву.
    if (tree.handleClipboardKey(e)) return;
    tree.handleKey(e);
  });

  // ПКМ по пустому месту — меню уровня проекта.
  //
  // Проверяем не «цель — сам контейнер», а «цель не внутри строки дерева».
  // В пустом проекте контейнер не пуст: в нём лежит заглушка «Папка пуста»,
  // и ПКМ попадал в неё — меню не открывалось вообще, а создать файл было
  // нечем. Именно так пустая папка превращалась в тупик.
  container.addEventListener('contextmenu', (e) => {
    const target = /** @type {HTMLElement | null} */ (e.target);
    if (target?.closest('.explorer-row')) return;
    e.preventDefault();
    const root = tree.rootPath;
    if (!root) return;
    tree.menu.show(e.clientX, e.clientY, [
      {
        label: 'Новый файл…',
        action: () => void tree.createEntry(root, 'file'),
      },
      {
        label: 'Новая папка…',
        action: () => void tree.createEntry(root, 'dir'),
      },
      { separator: true, label: '', action: () => {} },
      { label: 'Обновить', action: () => void tree.refreshAll() },
    ]);
  });

  await tree.restore();

  // --- запуск из проводника Windows («Открыть в LAST WORK TABLE») ---------------

  // Путь приходит аргументом командной строки. Если это папка — открываем её
  // как проект, если файл — открываем проект его родителя и сам файл.
  // Проверяем сразу при активации: отдельного события «приложение готово»
  // нет, а `explorer` активируется последним из тех, кому нужен проект.
  /**
   * Открыть путь, пришедший из проводника.
   *
   * Папка открывается как проект, файл — вместе с проектом родителя.
   *
   * @param {string} launchPath
   */
  async function openLaunchPath(launchPath) {
    // `fs` выше сужен проверкой, но в замыкании TS этого не видит.
    const fsApi = /** @type {any} */ (fs);

    try {
      const stat = await fsApi.stat(launchPath);
      if (stat?.isDir) {
        await tree.open(launchPath);
      } else if (stat?.isFile) {
        await tree.open(parentOf(launchPath));
        // Файл открываем после того, как проект появился в дереве. Событие
        // то же, что при клике в дереве.
        tree.openFile(launchPath);
      }
    } catch (error) {
      ctx.log.warn(`не удалось открыть путь из аргумента: ${String(error)}`);
    }
  }

  // Первый запуск: путь из командной строки. Проверяем сразу при активации —
  // отдельного события «приложение готово» нет, а `explorer` активируется
  // последним из тех, кому нужен проект.
  void (async () => {
    const shell = /** @type {any} */ (await ctx.services.get('shell'));
    const launchPath = await shell?.launchPath?.().catch(() => null);
    if (launchPath) await openLaunchPath(launchPath);
  })();

  // Повторный запуск: пользователь снова выбрал «Открыть в LAST WORK TABLE», пока
  // IDE уже работала. Второй процесс передал путь первому и завершился.
  ctx.subscriptions.add(
    ctx.events.on('app:launch-path', () => {
      void (async () => {
        const shell = /** @type {any} */ (await ctx.services.get('shell'));
        const launchPath = await shell?.launchPath?.().catch(() => null);
        if (launchPath) await openLaunchPath(launchPath);
      })();
    }),
  );

  // --- события от других плагинов -----------------------------------------

  ctx.subscriptions.add(
    ctx.events.on('explorer:openProject', (payload) => {
      if (payload?.path) void tree.open(payload.path);
    }),
  );
  ctx.subscriptions.add(ctx.events.on('explorer:closeProject', () => tree.close()));

  // Редактор сообщает об открытии файла — подсвечиваем его в дереве.
  ctx.subscriptions.add(
    ctx.events.on('editor:activeChanged', (payload) => {
      const args = /** @type {{ path?: string } | null} */ (payload);
      if (!args?.path) return;
      const row = container.querySelector(`.explorer-row[data-path="${cssEscape(args.path)}"]`);
      if (row instanceof HTMLElement) row.classList.add('active-file');
    }),
  );

  // --- команды ------------------------------------------------------------

  ctx.subscriptions.add(
    ctx.commands.register(
      'explorer.openProject',
      /**
       * @param {{ path?: string } | undefined} args
       */
      (args) => tree.open(args?.path ?? ''),
      'Открыть проект',
    ),
  );
  ctx.subscriptions.add(
    ctx.commands.register('explorer.closeProject', () => tree.close(), 'Закрыть проект'),
  );
  ctx.subscriptions.add(
    ctx.commands.register('explorer.refresh', () => tree.refreshAll(), 'Обновить дерево'),
  );
  ctx.subscriptions.add(
    ctx.commands.register('explorer.focusFilter', () => filterInput.focus(), 'Фильтр по имени'),
  );
  // История проектов: список читает меню, очистку — пользователь.
  ctx.subscriptions.add(
    ctx.commands.register('explorer.recent', () => tree.recentProjects(), 'Недавние проекты'),
  );
  ctx.subscriptions.add(
    ctx.commands.register('explorer.clearRecent', () => tree.clearRecent(), 'Очистить историю проектов'),
  );

  // Создание файла и папки из палитры и с клавиатуры. В пустом проекте это
  // единственный быстрый способ начать работу: ПКМ по пустому месту — жест,
  // о котором не догадываются.
  ctx.subscriptions.add(
    ctx.commands.register(
      'explorer.newFile',
      /**
       * @param {{ path?: string } | undefined} args
       */
      (args) => {
        const parent = args?.path ?? tree.rootPath;
        if (!parent) return false;
        void tree.createEntry(parent, 'file');
        return true;
      },
      'Новый файл',
    ),
  );
  ctx.subscriptions.add(
    ctx.commands.register(
      'explorer.newFolder',
      /**
       * @param {{ path?: string } | undefined} args
       */
      (args) => {
        const parent = args?.path ?? tree.rootPath;
        if (!parent) return false;
        void tree.createEntry(parent, 'dir');
        return true;
      },
      'Новая папка',
    ),
  );

  // `Ctrl+N` — привычное сочетание для «новый файл». Регистрируем только
  // если оно свободно: другой плагин мог занять его раньше.
  if (!ctx.keybindings.isTaken('Ctrl+N')) {
    ctx.subscriptions.add(
      ctx.keybindings.register('Ctrl+N', 'explorer.newFile', { priority: 5 }),
    );
  }

  // --- публичный API: чужие пункты контекстного меню ----------------------

  /**
   * Точка расширения для других плагинов.
   *
   * Зачем capability, а не событие: подписчик должен уметь **снять** свой
   * пункт при выгрузке. Событие этого не даёт — пункт остался бы в меню
   * после отключения плагина и падал бы при клике.
   */
  const api = {
    version: '1.0.0',
    /**
     * @param {{
     *   label: string;
     *   when?: (info: { path: string; isDir: boolean; name: string }) => boolean;
     *   run: (info: { path: string; isDir: boolean; name: string }) => void;
     * }} spec
     */
    addMenuItem(spec) {
      return tree.addMenuItem(spec, ctx.manifest.id);
    },
    /**
     * Перехватить открытие файла (картинки, PDF, что угодно).
     *
     * @param {(info: { path: string; name: string; isDir: boolean }) => boolean} handle
     */
    addOpenHandler(handle) {
      return tree.addOpenHandler(handle, ctx.manifest.id);
    },
    /** Корень открытого проекта или `null`. */
    rootPath: () => tree.rootPath,
    /** История проектов, самые свежие первыми. */
    recentProjects: () => tree.recentProjects(),
  };

  const status = await ctx.capabilities.provide('explorer.api', api);
  if (status.code !== 200) {
    // Не бросаем: проводник нужен и без расширений, а причина попадёт в лог.
    ctx.log.warn(`не удалось опубликовать explorer.api: ${status.message ?? status.code}`);
  }

  ctx.log.info('проводник готов');
}

/** Экранирование для селектора `[data-path="…"]`. */
/** @param {string} value */
function cssEscape(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}
