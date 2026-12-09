/**
 * Вкладка с произвольным содержимым: превью, картинка, что угодно.
 *
 * ## Зачем
 *
 * Редактор умеет одно — `textarea` с текстом. Но в IDE открывают не только
 * текст: markdown хочется видеть отрисованным, картинку — картинкой. Делать
 * для этого отдельное модальное окно значит потерять вкладки: два превью
 * рядом не открыть, вернуться к коду — закрыть и открыть заново.
 *
 * ## Как устроена
 *
 * `ViewTab` притворяется обычной вкладкой: у неё те же `path`, `name`,
 * `element`, `setActive`, и она лежит в том же `#tabs`, что и `EditorTab`.
 * Разница только в монтировании: вместо `EditorView` она отдаёт свой DOM.
 *
 * Содержимое создаётся лениво и кэшируется: переключение между вкладками не
 * должно пересобирать превью заново (и терять позицию прокрутки).
 */

import { buildTabElement } from './tab.js';

export class ViewTab {
  /** @type {string} */
  #id;
  /** @type {string} */
  #name;
  /** @type {() => HTMLElement} */
  #render;
  /** @type {(() => void) | null} */
  #onDispose;
  /** @type {HTMLElement} */
  #element;
  /** @type {HTMLElement | null} */
  #content = null;

  /**
   * @param {string} id
   * @param {string} name
   * @param {{
   *   render: () => HTMLElement;
   *   onDispose?: () => void;
   *   tooltip?: string;
   * }} spec
   * @param {{ onSelect: (id: string) => void; onClose: (id: string) => void }} handlers
   */
  constructor(id, name, spec, handlers) {
    this.#id = id;
    this.#name = name;
    this.#render = spec.render;
    this.#onDispose = spec.onDispose ?? null;
    this.#element = buildTabElement(id, name, handlers, {
      tooltip: spec.tooltip,
      // Превью и картинки не «грязные»: сохранять нечего.
      closeTitle: 'Закрыть',
    });
  }

  get path() {
    return this.#id;
  }

  get name() {
    return this.#name;
  }

  /** Содержимого-текста нет: вкладка не участвует в сохранении. */
  get content() {
    return '';
  }

  /** Всегда `false`: сохранять нечего, автодополнение не нужно. */
  get dirty() {
    return false;
  }

  get element() {
    return this.#element;
  }

  get mtime() {
    return null;
  }

  /** Признак для рабочего пространства: это не текстовый файл. */
  get isView() {
    return true;
  }

  setContent() {}
  markDirty() {}
  markClean() {}
  setMtime() {}

  /** @param {boolean} active */
  setActive(active) {
    this.#element.classList.toggle('active', active);
    this.#element.setAttribute('aria-selected', active ? 'true' : 'false');
  }

  /**
   * Собрать содержимое. Повторный вызов отдаёт тот же узел: прокрутка и
   * выделение переживают переключение вкладок.
   */
  render() {
    if (!this.#content) {
      this.#content = this.#render();
      this.#content.classList.add('editor-view');
    }
    return this.#content;
  }

  dispose() {
    try {
      this.#onDispose?.();
    } catch {
      // Ошибка в чужом обработчике не должна ломать закрытие вкладки.
    }
    this.#content = null;
    this.#element.remove();
  }
}
