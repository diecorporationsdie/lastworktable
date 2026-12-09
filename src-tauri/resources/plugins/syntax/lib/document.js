/**
 * Документ с инкрементальной токенизацией.
 *
 * Хранит по строке: токены, состояние на конец строки и признак актуальности.
 * При изменении текста пересчитываются только строки от `fromLine` до первой,
 * где новое состояние совпало с прошлым.
 *
 * Почему построчно. Полный проход по файлу на каждый символ — это O(n) на
 * символ: на 5000 строк редактор начинает заметно тормозить. С состоянием
 * достаточно пересчитать одну-две строки.
 */

/** @typedef {{ start: number; end: number; type: string }} Token */
/** @typedef {import('./registry.js').LanguageProvider} LanguageProvider */
/** @typedef {import('./tokens.js').TokenType} TokenType */

import { escapeHtml, sanitizeTokens } from './tokens.js';

/**
 * Сравнение состояний. Состояние — произвольный объект от провайдера, но
 * сравнивать его нужно быстро: `JSON.stringify` на каждом шаге дорого.
 *
 * Сравниваются только «плоские» значения. Если провайдер положил в состояние
 * объект, сравнение вернёт `false` — пересчёт будет чаще, но корректность не
 * пострадает (лишний пересчёт дешевле пропущенного).
 *
 * @param {unknown} a
 * @param {unknown} b
 */
export function sameState(a, b) {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  const ao = /** @type {Record<string, unknown>} */ (a);
  const bo = /** @type {Record<string, unknown>} */ (b);
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  if (ak.length !== bk.length) return false;
  for (const key of ak) {
    if (ao[key] !== bo[key]) return false;
  }
  return true;
}

export class TokenizedDocument {
  /** @type {LanguageProvider | null} */
  #provider = null;
  /** @type {string[]} */
  #lines = [];
  /** @type {Token[][]} */
  #tokens = [];
  /** @type {unknown[]} */
  #states = [];
  /** @type {boolean[]} */
  #valid = [];

  /** @param {LanguageProvider | null} provider */
  constructor(provider) {
    this.#provider = provider;
  }

  get provider() {
    return this.#provider;
  }

  get lineCount() {
    return this.#lines.length;
  }

  /**
   * Установить текст. `fromLine` позволяет пересчитать только хвост: редактор
   * знает, какую строку пользователь изменил.
   *
   * @param {string} text
   * @param {number} [fromLine]
   */
  setText(text, fromLine = 0) {
    const lines = text.split('\n');
    const structural =
      lines.length !== this.#lines.length || fromLine <= 0 || fromLine >= this.#lines.length;

    this.#lines = lines;

    if (structural) {
      this.#tokens = new Array(lines.length);
      this.#states = new Array(lines.length);
      this.#valid = new Array(lines.length).fill(false);
      this.#update(0);
      return;
    }

    // Начинаем на строку раньше: состояние на её конец могло измениться, если
    // правка закрыла или открыла многострочную конструкцию.
    this.#update(Math.max(0, fromLine - 1));
  }

  /** @param {LanguageProvider | null} provider */
  setProvider(provider) {
    this.#provider = provider;
    this.#tokens = new Array(this.#lines.length);
    this.#states = new Array(this.#lines.length);
    this.#valid = new Array(this.#lines.length).fill(false);
    this.#update(0);
  }

  /** @param {number} line */
  tokensOf(line) {
    return this.#tokens[line] ?? [];
  }

  /** @param {number} line */
  textOf(line) {
    return this.#lines[line] ?? '';
  }

  /**
   * Разметка строки в HTML с классами `tok-*`.
   * @param {number} line
   */
  htmlOf(line) {
    const text = this.textOf(line);
    const tokens = this.tokensOf(line);
    if (tokens.length === 0) return escapeHtml(text);

    const parts = [];
    let cursor = 0;
    for (const token of tokens) {
      if (token.start > cursor) parts.push(escapeHtml(text.slice(cursor, token.start)));
      parts.push(
        `<span class="tok-${token.type}">${escapeHtml(text.slice(token.start, token.end))}</span>`,
      );
      cursor = token.end;
    }
    if (cursor < text.length) parts.push(escapeHtml(text.slice(cursor)));
    return parts.join('');
  }

  /** @param {number} from */
  #update(from) {
    const provider = this.#provider;
    if (!provider) return;

    const initialState = typeof provider.startState === 'function' ? provider.startState() : null;
    let state = from > 0 && this.#valid[from - 1] ? this.#states[from - 1] : initialState;

    for (let i = from; i < this.#lines.length; i++) {
      const previousState = this.#states[i];
      const wasValid = this.#valid[i];

      let result;
      try {
        result = provider.tokenizeLine(this.#lines[i], state, i);
      } catch (e) {
        // Провайдер упал на этой строке: помечаем её как обычный текст и
        // продолжаем, иначе один баг в токенизаторе «съедает» весь файл.
        console.error(`[syntax:${provider.id}] tokenizeLine failed on line ${i + 1}`, e);
        this.#tokens[i] = [];
        this.#valid[i] = true;
        this.#states[i] = initialState;
        state = initialState;
        continue;
      }

      const nextState = result?.state ?? initialState;
      this.#tokens[i] = sanitizeTokens(result?.tokens ?? [], this.#lines[i].length);
      this.#valid[i] = true;
      this.#states[i] = nextState;

      // Состояние на конец строки не изменилось, и сама строка уже была
      // посчитана — значит и весь хвост останется прежним.
      if (i > from && wasValid && sameState(previousState, nextState)) break;

      state = nextState;
    }
  }
}
