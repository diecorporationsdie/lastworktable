/**
 * Вид редактора: `textarea` поверх подсвеченного слоя.
 *
 * Почему так, а не CodeMirror/Monaco: плагин грузится как ESM без сборки, а
 * Monaco — это десятки мегабайт и своя тема. `textarea` даёт нативное
 * поведение ввода (IME, undo, выделение, автозамена, контекстное меню) и
 * работает без зависимостей.
 *
 * Цена решения — всё, что браузер не умеет поверх `textarea`, приходится
 * делать самим: подсветку (слой под текстом), позиционирование попапа
 * (зеркало измерения) и подчёркивание диагностик (третий слой).
 */

import { CompletionPopup, replaceRange } from './completion.js';
import { TextMeasurer } from './measure.js';

/** @typedef {import('./measure.js').CaretPoint} CaretPoint */
/** @typedef {{ line: number; column: number; endLine: number; endColumn: number; message: string; severity: 'error'|'warning'|'info' }} Diagnostic */
/** @typedef {{ label: string; detail?: string; insertText?: string; kind?: string }} CompletionItem */
/**
 * Провайдер автодополнения: получает контекст, возвращает варианты.
 * @typedef {(context: { path: string; value: string; offset: number; line: number; column: number; word: string }) => Promise<CompletionItem[]> | CompletionItem[]} CompletionProvider
 */

const MAX_HIGHLIGHT_LINES = 5000;

/** @param {string} s */
export function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Найти элемент и проверить, что он есть.
 *
 * `querySelector` возвращает `Element | null`, и в коде «построили DOM — сразу
 * нашли в нём узлы» проверка на `null` бессмысленна: если её нет, это ошибка
 * программиста, а не пользователя. Бросаем сразу и с понятным текстом,
 * вместо `Cannot read properties of null` через 200 строк.
 *
 * @template {Element} T
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {T}
 */
export function qs(root, selector) {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`editor: не найден узел «${selector}»`);
  return /** @type {T} */ (el);
}

export class EditorView {
  /** @type {HTMLElement} */
  #root;
  /** @type {HTMLElement} */
  #gutter;
  /** @type {HTMLElement} */
  #highlight;
  /** @type {HTMLElement} */
  #diagnosticsLayer;
  /** @type {HTMLTextAreaElement} */
  #input;
  /** @type {any} */
  #syntaxDoc = null;
  /** @type {TextMeasurer} */
  #measurer;
  /** @type {CompletionPopup} */
  #popup;
  /** @type {(value: string, line: number) => void} */
  #onChange;
  /** @type {(line: number, column: number) => void} */
  #onCursor;
  /**
   * Провайдер автодополнения. Возвращает варианты или пустой массив.
   * @type {((context: { path: string; value: string; offset: number; line: number; column: number; word: string }) => Promise<CompletionItem[]> | CompletionItem[]) | null}
   */
  #completionProvider = null;
  /** @type {string} */
  #path = '';
  /** @type {Diagnostic[]} */
  #diagnostics = [];
  #renderScheduled = false;
  #lastLineCount = 0;
  /** @type {(() => void) | null} */
  #onScroll = null;
  /** @type {((e: KeyboardEvent) => void) | null} */
  #onKeyDown = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  #completionTimer = null;

  /**
   * @param {object} options
   * @param {string} options.content
   * @param {string} options.path
   * @param {any} options.syntaxDoc документ из syntax.api
   * @param {(value: string, line: number) => void} options.onChange
   * @param {(line: number, column: number) => void} options.onCursor
   */
  constructor(options) {
    this.#syntaxDoc = options.syntaxDoc;
    this.#path = options.path;
    this.#onChange = options.onChange;
    this.#onCursor = options.onCursor;
    this.#measurer = new TextMeasurer();
    this.#popup = new CompletionPopup();
    this.#root = this.#build();
    this.#gutter = qs(this.#root, '.aroma-gutter');
    this.#highlight = qs(this.#root, '.aroma-highlight');
    this.#diagnosticsLayer = qs(this.#root, '.aroma-diagnostics');
    this.#input = qs(this.#root, '.aroma-input');
    this.#measurer.mount(qs(this.#root, '.aroma-scroller'));
    this.#popup.mount(qs(this.#root, '.aroma-scroller'));
    this.#bind();
    this.setValue(options.content);
  }

  get element() {
    return this.#root;
  }

  getValue() {
    return this.#input.value;
  }

  /** @param {string} path */
  setPath(path) {
    this.#path = path;
  }

  /**
   * Подключить провайдер автодополнения.
   * @param {CompletionProvider | null} provider
   */
  setCompletionProvider(provider) {
    this.#completionProvider = provider;
  }

  /** @param {Diagnostic[]} diagnostics */
  setDiagnostics(diagnostics) {
    this.#diagnostics = Array.isArray(diagnostics) ? diagnostics : [];
    this.#renderDiagnostics();
  }

  /**
   * Позиция курсора: строка и колонка (1-based) — для статусбара.
   */
  get cursor() {
    const value = this.#input.value;
    const pos = this.#input.selectionStart;
    const before = value.slice(0, pos);
    const line = before.split('\n').length;
    const column = pos - before.lastIndexOf('\n');
    return { line, column, offset: pos };
  }

  /** @param {string} value */
  setValue(value) {
    this.#input.value = value;
    // Полная замена содержимого (перечитывание с диска, смена языка): хвост
    // пересчитывать нельзя — состояние всех строк могло измениться.
    this.#render(0);
    this.#renderDiagnostics();
    this.#notifyCursor();
  }

  /** @param {number} line */
  revealLine(line) {
    const lines = this.#input.value.split('\n');
    const target = Math.max(1, Math.min(line, lines.length));
    let offset = 0;
    for (let i = 0; i < target - 1; i++) offset += lines[i].length + 1;
    this.#input.selectionStart = this.#input.selectionEnd = offset;

    const lineHeight = this.#lineHeight();
    const targetScroll = Math.max(0, (target - 1) * lineHeight - this.#input.clientHeight / 2);
    this.#input.scrollTop = targetScroll;
    this.#syncScroll();
    this.#notifyCursor();
    this.focus();
  }

  focus() {
    this.#input.focus();
  }

  /** Открыть автодополнение принудительно (Ctrl+Space). */
  async triggerCompletion() {
    await this.#requestCompletion(true);
  }

  dispose() {
    if (this.#onScroll) this.#input.removeEventListener('scroll', this.#onScroll);
    if (this.#onKeyDown) this.#input.removeEventListener('keydown', this.#onKeyDown);
    if (this.#completionTimer) clearTimeout(this.#completionTimer);
    this.#popup.dispose();
    this.#measurer.dispose();
    this.#root.remove();
  }

  #build() {
    const root = document.createElement('div');
    root.className = 'aroma-editor';

    const gutter = document.createElement('div');
    gutter.className = 'aroma-gutter';
    gutter.setAttribute('aria-hidden', 'true');

    const scroller = document.createElement('div');
    scroller.className = 'aroma-scroller';

    const highlight = document.createElement('pre');
    highlight.className = 'aroma-highlight';
    highlight.setAttribute('aria-hidden', 'true');

    // Слой диагностик лежит между подсветкой и вводом: он не перехватывает
    // события и не мешает выделению текста.
    const diagnostics = document.createElement('div');
    diagnostics.className = 'aroma-diagnostics';
    diagnostics.setAttribute('aria-hidden', 'true');

    const input = document.createElement('textarea');
    input.className = 'aroma-input';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('wrap', 'off');
    input.setAttribute('aria-label', 'Редактор кода');

    scroller.append(highlight, diagnostics, input);
    root.append(gutter, scroller);
    return root;
  }

  #bind() {
    this.#input.addEventListener('input', (e) => {
      this.#scheduleRender();
      this.#onChange(this.#input.value, this.cursor.line);
      // Автодополнение по вводу — только если это не вставка/удаление
      // большого куска: `inputType` различает их.
      const type = /** @type {InputEvent} */ (e).inputType ?? '';
      if (type === 'insertText' || type === 'insertCompositionText') {
        this.#scheduleCompletion();
      } else {
        this.#popup.hide();
      }
    });

    this.#onScroll = () => this.#syncScroll();
    this.#input.addEventListener('scroll', this.#onScroll);

    this.#input.addEventListener('click', () => {
      this.#popup.hide();
      this.#notifyCursor();
    });
    this.#input.addEventListener('keyup', () => this.#notifyCursor());
    this.#input.addEventListener('select', () => this.#notifyCursor());
    // Уход фокуса закрывает попап: иначе он «висит» поверх другой панели.
    this.#input.addEventListener('blur', () => this.#popup.hide());

    this.#onKeyDown = (e) => this.#handleKeyDown(e);
    this.#input.addEventListener('keydown', this.#onKeyDown);
  }

  /** @param {KeyboardEvent} e */
  #handleKeyDown(e) {
    // Попап первым: он перехватывает стрелки и Enter, пока виден.
    if (this.#popup.handleKey(e)) return;

    if (e.key === 'Tab') {
      e.preventDefault();
      this.#indent(e.shiftKey);
      return;
    }

    // Ctrl+Space — показать варианты вручную.
    if (e.key === ' ' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void this.triggerCompletion();
      return;
    }

    /** @type {Record<string, string>} */
    const pairs = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
    const closing = pairs[e.key];
    if (closing && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const { selectionStart: start, selectionEnd: end, value } = this.#input;
      if (start === end) {
        // Не дублируем закрывающий символ, если он уже стоит справа.
        if (value[start] === closing) {
          e.preventDefault();
          this.#input.selectionStart = this.#input.selectionEnd = start + 1;
          this.#notifyCursor();
          return;
        }
        e.preventDefault();
        const selected = value.slice(start, end);
        this.#input.value = `${value.slice(0, start)}${e.key}${selected}${closing}${value.slice(end)}`;
        this.#input.selectionStart = this.#input.selectionEnd = start + 1;
        this.#scheduleRender();
        this.#onChange(this.#input.value, this.cursor.line);
        this.#notifyCursor();
      }
    }

    // Enter между `{` и `}` — с отступом на новую строку.
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
      const { selectionStart: start, selectionEnd: end, value } = this.#input;
      if (start !== end) return;
      const before = value[start - 1];
      const after = value[start];
      if (
        (before === '{' || before === '[' || before === '(') &&
        (after === '}' || after === ']' || after === ')')
      ) {
        e.preventDefault();
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        const indent = (value.slice(lineStart, start).match(/^[ \t]*/) ?? [''])[0];
        const inner = `${indent}  `;
        const insert = `\n${inner}\n${indent}`;
        this.#input.value = `${value.slice(0, start)}${insert}${value.slice(start)}`;
        this.#input.selectionStart = this.#input.selectionEnd = start + 1 + inner.length;
        this.#scheduleRender();
        this.#onChange(this.#input.value, this.cursor.line);
        this.#notifyCursor();
      }
    }
  }

  /**
   * Отложенный запрос автодополнения: не дёргаем провайдера на каждый символ,
   * иначе LSP-запрос уходит на каждое нажатие.
   */
  #scheduleCompletion() {
    if (this.#completionTimer) clearTimeout(this.#completionTimer);
    this.#completionTimer = setTimeout(() => {
      this.#completionTimer = null;
      void this.#requestCompletion(false);
    }, 60);
  }

  /**
   * Запросить варианты и показать попап.
   * @param {boolean} manual `true` — по Ctrl+Space (показывать даже пустой список)
   */
  async #requestCompletion(manual) {
    const provider = this.#completionProvider;
    if (!provider) return;

    const { line, column, offset } = this.cursor;
    const value = this.#input.value;

    // Слово слева от курсора: по нему фильтруем и его заменяем при вставке.
    const lineStart = value.lastIndexOf('\n', offset - 1) + 1;
    const beforeCursor = value.slice(lineStart, offset);
    const wordMatch = /[A-Za-z0-9_$]+$/.exec(beforeCursor);
    const word = wordMatch ? wordMatch[0] : '';

    let items;
    try {
      items = await provider({
        path: this.#path,
        value,
        offset,
        line,
        column,
        word,
      });
    } catch (e) {
      console.error('[editor] провайдер автодополнения упал', e);
      return;
    }

    if (!Array.isArray(items) || items.length === 0) {
      // Вручную вызванный и пустой — сообщаем, что вариантов нет, но не
      // открываем попап с пустотой: это выглядит как баг.
      if (manual) this.#popup.hide();
      return;
    }

    // Не показываем попап, если курсор уже уехал (пользователь продолжил печатать).
    if (this.cursor.offset !== offset) return;

    const at = this.#measurer.measureVisible(this.#input, offset - word.length);
    this.#popup.show(items.slice(0, 50), at, (item) => {
      const insert = item.insertText ?? item.label;
      replaceRange(this.#input, offset - word.length, offset, insert);
      this.#scheduleRender();
      this.#onChange(this.#input.value, this.cursor.line);
      this.#notifyCursor();
    });
  }

  /** @param {boolean} outdent */
  #indent(outdent) {
    const { selectionStart: start, selectionEnd: end, value } = this.#input;
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const nextBreak = value.indexOf('\n', end);
    const lineEnd = nextBreak < 0 ? value.length : nextBreak;
    const block = value.slice(lineStart, lineEnd);

    let next;
    if (outdent) {
      next = block.replace(/^ {1,2}/gm, '');
    } else if (start === end) {
      next = `${block.slice(0, start - lineStart)}  ${block.slice(start - lineStart)}`;
    } else {
      next = block.replace(/^/gm, '  ');
    }

    this.#input.value = `${value.slice(0, lineStart)}${next}${value.slice(lineEnd)}`;
    const delta = next.length - block.length;
    this.#input.selectionStart = start;
    this.#input.selectionEnd = Math.max(start, end + delta);
    this.#scheduleRender();
    this.#onChange(this.#input.value, this.cursor.line);
    this.#notifyCursor();
  }

  #notifyCursor() {
    const { line, column } = this.cursor;
    this.#onCursor(line, column);
  }

  #lineHeight() {
    const style = getComputedStyle(this.#input);
    const lineHeight = Number.parseFloat(style.lineHeight);
    if (Number.isFinite(lineHeight)) return lineHeight;
    const fontSize = Number.parseFloat(style.fontSize) || 13;
    return fontSize * 1.5;
  }

  #syncScroll() {
    this.#highlight.scrollTop = this.#input.scrollTop;
    this.#highlight.scrollLeft = this.#input.scrollLeft;
    this.#gutter.scrollTop = this.#input.scrollTop;
    this.#diagnosticsLayer.scrollTop = this.#input.scrollTop;
    this.#diagnosticsLayer.scrollLeft = this.#input.scrollLeft;
    // Попап привязан к координатам текста: при прокрутке он уехал бы.
    if (this.#popup.visible) this.#popup.hide();
  }

  /**
   * Перерисовать полотно.
   *
   * @param {number} [fromLine] с какой строки текст изменился. `0` — весь файл
   *   (загрузка, перечитывание с диска, смена языка); `undefined` — от курсора.
   */
  #render(fromLine) {
    const value = this.#input.value;
    const lines = value.split('\n');

    if (this.#syntaxDoc) {
      this.#syntaxDoc.setText(value, fromLine ?? Math.max(0, this.cursor.line - 2));
    }

    // Подсветка: каждая строка — отдельный `<div>`, чтобы не ломать разметку
    // на переносах и не собирать один огромный innerHTML.
    const limit = Math.min(lines.length, MAX_HIGHLIGHT_LINES);
    const parts = new Array(limit);
    for (let i = 0; i < limit; i++) {
      const html = this.#syntaxDoc ? this.#syntaxDoc.htmlOf(i) : escapeHtml(lines[i]);
      parts[i] = `<div class="aroma-line">${html || '&#8203;'}</div>`;
    }
    if (lines.length > limit) {
      parts.push(
        `<div class="aroma-line aroma-line-cut">… ещё ${lines.length - limit} строк (подсветка отключена)</div>`,
      );
    }
    this.#highlight.innerHTML = parts.join('');

    this.#renderGutter(lines.length);
    this.#syncScroll();
    // Диагностики привязаны к строкам: после изменения текста их позиции
    // могли сместиться.
    if (this.#diagnostics.length > 0) this.#renderDiagnostics();
  }

  /**
   * Подчеркнуть диагностики.
   *
   * Рисуются отдельным слоем абсолютно позиционированных полос: `textarea`
   * не умеет подсвечивать произвольные диапазоны, а портить подсветку
   * вставкой `<span>` нельзя — слой подсветки общий с текстом.
   */
  #renderDiagnostics() {
    const value = this.#input.value;
    const lines = value.split('\n');
    const lineHeight = this.#lineHeight();
    const computed = getComputedStyle(this.#input);
    const paddingTop = Number.parseFloat(computed.paddingTop) || 0;
    const paddingLeft = Number.parseFloat(computed.paddingLeft) || 0;

    const fragment = document.createDocumentFragment();
    for (const diagnostic of this.#diagnostics) {
      const lineIndex = Math.max(0, Math.min(diagnostic.line - 1, lines.length - 1));
      const text = lines[lineIndex] ?? '';
      const startCol = Math.max(0, (diagnostic.column ?? 1) - 1);
      const endCol = Math.max(
        startCol + 1,
        Math.min(text.length, (diagnostic.endColumn ?? text.length + 1) - 1),
      );

      const mark = document.createElement('div');
      mark.className = `aroma-diagnostic aroma-diagnostic-${diagnostic.severity ?? 'error'}`;
      mark.title = diagnostic.message ?? '';
      // Ширина в `ch` — приблизительно, но точнее без измерения каждого
      // символа: диагностика не требует пиксельной точности.
      const width = Math.max(1, endCol - startCol);
      mark.style.left = `calc(${paddingLeft}px + ${startCol}ch)`;
      mark.style.top = `${paddingTop + lineIndex * lineHeight + lineHeight - 2}px`;
      mark.style.width = `${width}ch`;
      fragment.appendChild(mark);
    }

    this.#diagnosticsLayer.replaceChildren(fragment);
    this.#diagnosticsLayer.scrollTop = this.#input.scrollTop;
    this.#diagnosticsLayer.scrollLeft = this.#input.scrollLeft;
  }

  /** @param {number} count */
  #renderGutter(count) {
    if (count === this.#lastLineCount) return;
    this.#lastLineCount = count;
    const parts = new Array(count);
    for (let i = 1; i <= count; i++) parts[i - 1] = `<div class="aroma-line-no">${i}</div>`;
    this.#gutter.innerHTML = parts.join('');
  }

  /**
   * Перерисовка отложена в кадр: на каждое нажатие клавиши перестраивать
   * разметку 5000 строк — заметные рывки при наборе.
   */
  #scheduleRender() {
    if (this.#renderScheduled) return;
    this.#renderScheduled = true;
    requestAnimationFrame(() => {
      this.#renderScheduled = false;
      this.#render();
    });
  }
}
