/**
 * Попап автодополнения.
 *
 * Что он делает: показывает список вариантов рядом с курсором, позволяет
 * выбирать стрелками и вставлять по Enter/Tab. Вставка идёт через
 * `insertAtCursor`, а не через `value +=`, чтобы сохранить позицию курсора и
 * не сломать нативную историю отмены.
 *
 * Почему свой попап, а не `<datalist>`: `datalist` не управляется с клавиатуры,
 * не показывает подписи и типы, не фильтруется по контексту, а в WebView2
 * рисуется системным списком, который перекрывает всё.
 */

/** @typedef {{ label: string; detail?: string; insertText?: string; kind?: string }} CompletionItem */

/**
 * Заменить диапазон текста в `textarea`, сохранив историю отмены.
 *
 * `document.execCommand('insertText')` — единственный способ вставить текст
 * так, чтобы Ctrl+Z вернул состояние до вставки. Прямая запись в `value`
 * ломает нативную историю: отмена либо не работает, либо откатывает весь файл.
 *
 * @param {HTMLTextAreaElement} textarea
 * @param {number} start
 * @param {number} end
 * @param {string} text
 * @returns {boolean} удалось ли применить через execCommand
 */
export function replaceRange(textarea, start, end, text) {
  textarea.focus();
  textarea.setSelectionRange(start, end);

  let ok = false;
  try {
    ok = document.execCommand('insertText', false, text);
  } catch {
    ok = false;
  }

  if (!ok) {
    // Фолбэк: прямой ввод. Отмена такого изменения зависит от браузера, но
    // лучше вставить текст, чем не вставить вовсе.
    const value = textarea.value;
    textarea.value = value.slice(0, start) + text + value.slice(end);
    textarea.setSelectionRange(start + text.length, start + text.length);
    // Событие `input` не генерируется при прямой записи — сообщаем вручную,
    // иначе редактор не узнает об изменении.
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return ok;
}

export class CompletionPopup {
  /** @type {HTMLElement} */
  #root;
  /** @type {HTMLElement} */
  #list;
  /** @type {HTMLElement} */
  #empty;
  /** @type {CompletionItem[]} */
  #items = [];
  #selected = 0;
  #visible = false;
  /** @type {((item: CompletionItem) => void) | null} */
  #onAccept = null;

  constructor() {
    this.#root = document.createElement('div');
    this.#root.className = 'aroma-completions';
    this.#root.hidden = true;
    this.#root.setAttribute('role', 'listbox');

    this.#list = document.createElement('div');
    this.#list.className = 'aroma-completions-list';
    this.#root.appendChild(this.#list);

    this.#empty = document.createElement('div');
    this.#empty.className = 'aroma-completions-empty';
    this.#empty.textContent = 'Нет вариантов';
    this.#empty.hidden = true;
    this.#root.appendChild(this.#empty);
  }

  get element() {
    return this.#root;
  }

  get visible() {
    return this.#visible;
  }

  /** @param {HTMLElement} container */
  mount(container) {
    container.appendChild(this.#root);
  }

  /**
   * Показать попап.
   *
   * @param {CompletionItem[]} items
   * @param {{ x: number; y: number; lineHeight: number }} at координаты курсора
   * @param {(item: CompletionItem) => void} onAccept
   */
  show(items, at, onAccept) {
    this.#items = items;
    this.#selected = 0;
    this.#onAccept = onAccept;
    this.#visible = true;
    this.#root.hidden = false;
    this.#empty.hidden = items.length > 0;
    this.#render();

    // Позиция: под курсором, но не за границей контейнера. Размер попапа
    // известен только после отрисовки, поэтому сначала ставим в 0,0.
    this.#root.style.left = '0px';
    this.#root.style.top = '0px';
    const size = this.#root.getBoundingClientRect();
    const parent = this.#root.offsetParent;
    const maxWidth = parent instanceof HTMLElement ? parent.clientWidth : 800;
    const maxHeight = parent instanceof HTMLElement ? parent.clientHeight : 600;

    const left = Math.max(4, Math.min(at.x, maxWidth - size.width - 4));
    const below = at.y + at.lineHeight;
    const top = below + size.height > maxHeight ? Math.max(4, at.y - size.height) : below;

    this.#root.style.left = `${left}px`;
    this.#root.style.top = `${top}px`;
  }

  hide() {
    if (!this.#visible) return;
    this.#visible = false;
    this.#root.hidden = true;
    this.#items = [];
    this.#onAccept = null;
  }

  /**
   * Обработать клавишу. Возвращает `true`, если событие поглощено.
   *
   * @param {KeyboardEvent} event
   */
  handleKey(event) {
    if (!this.#visible) return false;

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.#move(1);
        return true;
      case 'ArrowUp':
        event.preventDefault();
        this.#move(-1);
        return true;
      case 'Enter':
      case 'Tab': {
        if (this.#items.length === 0) return false;
        event.preventDefault();
        this.accept();
        return true;
      }
      case 'Escape':
        event.preventDefault();
        this.hide();
        return true;
      default:
        return false;
    }
  }

  /** Вставить выбранный вариант. */
  accept() {
    const item = this.#items[this.#selected];
    if (!item) return;
    const handler = this.#onAccept;
    this.hide();
    handler?.(item);
  }

  dispose() {
    this.#root.remove();
    this.#items = [];
    this.#onAccept = null;
  }

  /** @param {number} delta */
  #move(delta) {
    if (this.#items.length === 0) return;
    const count = this.#items.length;
    this.#selected = (this.#selected + delta + count) % count;
    this.#render();
    this.#scrollIntoView();
  }

  #render() {
    const fragment = document.createDocumentFragment();
    this.#items.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = `aroma-completion${index === this.#selected ? ' selected' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', index === this.#selected ? 'true' : 'false');
      row.dataset.index = String(index);

      const kind = document.createElement('span');
      kind.className = 'aroma-completion-kind';
      kind.textContent = kindGlyph(item.kind);
      kind.title = item.kind ?? '';
      row.appendChild(kind);

      const label = document.createElement('span');
      label.className = 'aroma-completion-label';
      label.textContent = item.label;
      row.appendChild(label);

      if (item.detail) {
        const detail = document.createElement('span');
        detail.className = 'aroma-completion-detail';
        detail.textContent = item.detail;
        row.appendChild(detail);
      }

      // Клик мышью тоже вставляет: иначе попап выглядит, но не работает.
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.#selected = index;
        this.accept();
      });

      fragment.appendChild(row);
    });

    this.#list.replaceChildren(fragment);
  }

  #scrollIntoView() {
    const selected = this.#list.children[this.#selected];
    if (selected instanceof HTMLElement) selected.scrollIntoView({ block: 'nearest' });
  }
}

/** @param {string | undefined} kind */
function kindGlyph(kind) {
  switch (kind) {
    case 'keyword':
      return 'K';
    case 'function':
    case 'method':
      return 'ƒ';
    case 'variable':
    case 'field':
      return 'v';
    case 'type':
    case 'class':
    case 'interface':
      return 'T';
    case 'module':
      return 'M';
    case 'snippet':
      return '≡';
    case 'text':
      return 'abc';
    default:
      return '·';
  }
}
