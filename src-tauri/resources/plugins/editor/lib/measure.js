/**
 * Измерение координат текста в `textarea`.
 *
 * Зачем это нужно. Попап автодополнения позиционируется поверх `textarea`, а он
 * не отдаёт координаты каретки: у него нет ни `getBoundingClientRect` для
 * символа, ни API раскладки. Единственный точный способ — измерить текст
 * скрытым «зеркалом»: тем же шрифтом, с теми же паддингами и `white-space`,
 * а затем прочитать позицию маркера.
 *
 * Почему не «ширина символа × позиция»: шрифт может быть не моноширинным,
 * в тексте есть табы, эмодзи и CJK. Зеркало даёт точный ответ для любого
 * текста и любой раскладки.
 */

/** @typedef {{ x: number; y: number; lineHeight: number }} CaretPoint */

/**
 * Свойства, которые должны совпадать у textarea и зеркала.
 *
 * Список полный намеренно: пропущенное свойство даёт расхождение в пикселях,
 * а искать его потом крайне неприятно — попап «чуть-чуть не там».
 */
const COPIED_STYLES = [
  'box-sizing',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'font-variant-ligatures',
  'letter-spacing',
  'line-height',
  'tab-size',
  'text-indent',
  'text-transform',
  'word-spacing',
  'white-space',
  'overflow-wrap',
];

/**
 * Зеркало для измерения текста.
 *
 * Создаётся один раз на редактор и переиспользуется: пересоздание на каждое
 * нажатие клавиши — лишние reflow и мусор в DOM.
 */
export class TextMeasurer {
  /** @type {HTMLElement} */
  #mirror;
  /** @type {HTMLElement} */
  #marker;
  /** @type {HTMLTextAreaElement | null} */
  #source = null;

  constructor() {
    this.#mirror = document.createElement('div');
    this.#mirror.setAttribute('aria-hidden', 'true');
    this.#mirror.className = 'aroma-measure';
    // Стили в CSS-классе, а не инлайном: их же переопределяет тема.
    this.#marker = document.createElement('span');
    this.#marker.className = 'aroma-measure-marker';
    this.#marker.textContent = '\u200b';
    this.#mirror.appendChild(this.#marker);
  }

  /**
   * Подключить зеркало к контейнеру textarea: координаты считаются
   * относительно него.
   *
   * @param {HTMLElement} container
   */
  mount(container) {
    container.appendChild(this.#mirror);
  }

  dispose() {
    this.#mirror.remove();
    this.#source = null;
  }

  /**
   * Синхронизировать стили зеркала со `textarea`.
   *
   * Вызывается перед каждым измерением, а не один раз: размер шрифта может
   * измениться (пользователь сменил тему или масштаб), и зеркало начало бы
   * врать.
   *
   * @param {HTMLTextAreaElement} textarea
   */
  sync(textarea) {
    this.#source = textarea;
    const computed = getComputedStyle(textarea);
    const style = this.#mirror.style;
    for (const name of COPIED_STYLES) {
      style.setProperty(name, computed.getPropertyValue(name));
    }
    // Ширина — как у клиентской области textarea: при `soft`-переносе зеркало
    // должно переносить там же, иначе координаты уедут на длинных строках.
    style.setProperty('width', `${textarea.clientWidth}px`);
    style.setProperty('height', 'auto');
  }

  /**
   * Координаты позиции в тексте, без учёта прокрутки.
   *
   * @param {string} value
   * @param {number} offset
   * @returns {CaretPoint}
   */
  measure(value, offset) {
    const clamped = Math.max(0, Math.min(offset, value.length));
    const before = value.slice(0, clamped);

    // Маркер ставится сразу после текста «до каретки»: его `offsetTop` и
    // `offsetLeft` и есть искомая точка.
    this.#mirror.replaceChildren(document.createTextNode(before), this.#marker);

    return {
      x: this.#marker.offsetLeft,
      y: this.#marker.offsetTop,
      lineHeight: this.#lineHeight(),
    };
  }

  /**
   * Координаты в видимой области: прокрутка textarea вычитается, потому что
   * попап позиционируется относительно видимой части, а не всего документа.
   *
   * @param {HTMLTextAreaElement} textarea
   * @param {number} offset
   * @returns {CaretPoint}
   */
  measureVisible(textarea, offset) {
    this.sync(textarea);
    const point = this.measure(textarea.value, offset);
    return {
      x: point.x - textarea.scrollLeft,
      y: point.y - textarea.scrollTop,
      lineHeight: point.lineHeight,
    };
  }

  #lineHeight() {
    const source = this.#source;
    if (source) {
      const computed = getComputedStyle(source);
      const lineHeight = Number.parseFloat(computed.lineHeight);
      if (Number.isFinite(lineHeight)) return lineHeight;
      const fontSize = Number.parseFloat(computed.fontSize);
      if (Number.isFinite(fontSize)) return fontSize * 1.5;
    }
    return 19.5;
  }
}
