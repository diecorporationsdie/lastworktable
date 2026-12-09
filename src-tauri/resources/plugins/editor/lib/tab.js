/**
 * Вкладка редактора: путь, содержимое, «грязность», DOM заголовка.
 *
 * Содержимое хранится здесь, а не в `textarea`: при переключении вкладок вид
 * пересоздаётся, и текст должен пережить это.
 */

/**
 * Построить DOM заголовка вкладки.
 *
 * Вынесено из класса, потому что вкладок два вида — с текстом (`EditorTab`)
 * и с произвольным содержимым (`ViewTab`), — а заголовок у них обязан быть
 * одинаковым: разъехавшиеся кнопки закрытия и отступы выглядят как баг.
 *
 * @param {string} id путь или синтетический id
 * @param {string} name
 * @param {{ onSelect: (id: string) => void; onClose: (id: string) => void }} handlers
 * @param {{ tooltip?: string; closeTitle?: string }} [options]
 * @returns {HTMLElement}
 */
export function buildTabElement(id, name, handlers, options = {}) {
  const el = document.createElement('div');
  el.className = 'editor-tab';
  el.title = options.tooltip ?? id;
  el.dataset.path = id;
  el.setAttribute('role', 'tab');
  el.tabIndex = 0;

  const label = document.createElement('span');
  label.className = 'editor-tab-label';
  label.textContent = name;

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'editor-tab-close';
  close.textContent = '×';
  close.title = options.closeTitle ?? 'Закрыть (Ctrl+W)';
  close.setAttribute('aria-label', `Закрыть ${name}`);
  close.addEventListener('click', (e) => {
    e.stopPropagation();
    handlers.onClose(id);
  });

  el.append(label, close);
  el.addEventListener('click', () => handlers.onSelect(id));
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handlers.onSelect(id);
    }
  });
  // Средняя кнопка мыши закрывает вкладку — привычное поведение браузера.
  el.addEventListener('auxclick', (e) => {
    if (e.button === 1) {
      e.preventDefault();
      handlers.onClose(id);
    }
  });
  return el;
}

export class EditorTab {
  /** @type {string} */
  #path;
  /** @type {string} */
  #name;
  /** @type {string} */
  #content;
  #dirty = false;
  /** @type {HTMLElement} */
  #element;
  /** @type {number | null} */
  #mtime = null;
  /** @type {(path: string) => void} */
  #onSelect;
  /** @type {(path: string) => void} */
  #onClose;

  /**
   * @param {string} path
   * @param {string} name
   * @param {string} content
   * @param {{ onSelect: (path: string) => void; onClose: (path: string) => void }} handlers
   */
  constructor(path, name, content, handlers) {
    this.#path = path;
    this.#name = name;
    this.#content = content;
    this.#onSelect = handlers.onSelect;
    this.#onClose = handlers.onClose;
    this.#element = buildTabElement(path, name, {
      onSelect: (id) => this.#onSelect(id),
      onClose: (id) => this.#onClose(id),
    });
  }

  get path() {
    return this.#path;
  }
  get name() {
    return this.#name;
  }
  get content() {
    return this.#content;
  }
  get dirty() {
    return this.#dirty;
  }
  get element() {
    return this.#element;
  }
  get mtime() {
    return this.#mtime;
  }

  /** Признак для рабочего пространства: это текстовый файл. */
  get isView() {
    return false;
  }

  /** @param {string} content */
  setContent(content) {
    this.#content = content;
  }

  /** @param {number | null} mtime */
  setMtime(mtime) {
    this.#mtime = mtime ?? null;
  }

  /** @param {boolean} active */
  setActive(active) {
    this.#element.classList.toggle('active', active);
    this.#element.setAttribute('aria-selected', active ? 'true' : 'false');
  }

  markDirty() {
    if (this.#dirty) return;
    this.#dirty = true;
    this.#element.classList.add('dirty');
    this.#element.title = `${this.#path} — есть несохранённые изменения`;
  }

  markClean() {
    if (!this.#dirty) return;
    this.#dirty = false;
    this.#element.classList.remove('dirty');
    this.#element.title = this.#path;
  }

  /** @param {string} name */
  rename(name) {
    this.#name = name;
    const label = this.#element.querySelector('.editor-tab-label');
    if (label) label.textContent = name;
  }

  dispose() {
    this.#element.remove();
  }
}
