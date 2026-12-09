/**
 * Реестр языков: регистрация провайдеров и определение языка по пути.
 *
 * Вынесен из `index.js`, чтобы его можно было тестировать отдельно и чтобы
 * `index.js` занимался только жизненным циклом плагина.
 */

/** @typedef {{ start: number; end: number; type: string }} Token */
/** @typedef {{ tokens: Token[]; state: unknown }} TokenizeResult */
/**
 * @typedef {Object} LanguageProvider
 * @property {string} id
 * @property {string} [name]
 * @property {string[]} [extensions]
 * @property {string[]} [filenames]
 * @property {string[]} [aliases]
 * @property {RegExp} [firstLine]
 * @property {() => unknown} [startState]
 * @property {(line: string, state: unknown, lineIndex: number) => TokenizeResult} tokenizeLine
 * @property {Object} [languageConfiguration]
 */

/**
 * Классы токенов. Плагины обязаны использовать только их: иначе тема не
 * покрасит новый тип, и он будет выглядеть как обычный текст.
 */
export const TOKEN_TYPES = Object.freeze([
  'comment',
  'string',
  'template',
  'number',
  'keyword',
  'type',
  'namespace',
  'function',
  'variable',
  'property',
  'constant',
  'operator',
  'punctuation',
  'tag',
  'attribute',
  'decorator',
  'regexp',
  'macro',
  'lifetime',
  'invalid',
]);

export const TOKEN_TYPE_SET = new Set(TOKEN_TYPES);

/** Предел провайдеров: защита от плагина, который регистрирует языки в цикле. */
const MAX_PROVIDERS = 200;

export class LanguageRegistry {
  /** @type {Map<string, LanguageProvider>} */
  #providers = new Map();
  /** @type {Map<string, string>} */
  #byExtension = new Map();
  /** @type {Map<string, string>} */
  #byFilename = new Map();
  /** @type {Map<string, string>} */
  #byAlias = new Map();

  /**
   * Зарегистрировать язык. Повторная регистрация того же id заменяет
   * предыдущий провайдер: при горячей перезагрузке плагин регистрируется
   * заново, и старый провайдер не должен остаться.
   *
   * @param {LanguageProvider} provider
   * @returns {{ ok: boolean; error?: string }}
   */
  register(provider) {
    if (!provider || typeof provider !== 'object') {
      return { ok: false, error: 'провайдер должен быть объектом' };
    }
    if (typeof provider.id !== 'string' || !provider.id.trim()) {
      return { ok: false, error: 'у провайдера нет id' };
    }
    if (typeof provider.tokenizeLine !== 'function') {
      return { ok: false, error: `провайдер "${provider.id}": нет tokenizeLine()` };
    }
    if (this.#providers.size >= MAX_PROVIDERS && !this.#providers.has(provider.id)) {
      return { ok: false, error: `предел провайдеров (${MAX_PROVIDERS})` };
    }

    const id = provider.id.trim().toLowerCase();
    this.unregister(id);
    this.#providers.set(id, { ...provider, id });
    this.#rebuildIndexes();
    return { ok: true };
  }

  /** @param {string} id */
  unregister(id) {
    const key = String(id).toLowerCase();
    if (!this.#providers.has(key)) return false;
    this.#providers.delete(key);
    this.#rebuildIndexes();
    return true;
  }

  /** @param {string} id */
  get(id) {
    return this.#providers.get(String(id).toLowerCase()) ?? null;
  }

  /**
   * Язык по пути: сначала точное имя файла (`Cargo.toml`, `Dockerfile`),
   * потом расширение, потом shebang. Имя важнее расширения.
   *
   * @param {string} path
   * @param {string} [firstLine]
   */
  detect(path, firstLine) {
    const normalized = String(path ?? '').replace(/\\/g, '/');
    const base = normalized.split('/').pop() ?? '';
    const lower = base.toLowerCase();

    const byName = this.#byFilename.get(lower);
    if (byName) return this.get(byName);

    const dot = lower.lastIndexOf('.');
    if (dot > 0) {
      const ext = lower.slice(dot + 1);
      const byExt = this.#byExtension.get(ext);
      if (byExt) return this.get(byExt);
    }

    if (firstLine) {
      for (const provider of this.#providers.values()) {
        if (!provider.firstLine) continue;
        try {
          if (provider.firstLine.test(firstLine)) return provider;
        } catch {
          // Кривое регулярное выражение плагина не должно ломать определение.
        }
      }
    }
    return null;
  }

  /** Список языков для палитры «Выбрать язык». */
  list() {
    return [...this.#providers.values()]
      .map((p) => ({
        id: p.id,
        name: p.name ?? p.id,
        extensions: [...(p.extensions ?? [])],
        filenames: [...(p.filenames ?? [])],
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  get size() {
    return this.#providers.size;
  }

  #rebuildIndexes() {
    this.#byExtension.clear();
    this.#byFilename.clear();
    this.#byAlias.clear();
    for (const p of this.#providers.values()) {
      for (const ext of p.extensions ?? []) {
        this.#byExtension.set(String(ext).toLowerCase().replace(/^\./, ''), p.id);
      }
      for (const name of p.filenames ?? []) {
        this.#byFilename.set(String(name).toLowerCase(), p.id);
      }
      for (const alias of p.aliases ?? []) {
        this.#byAlias.set(String(alias).toLowerCase(), p.id);
      }
    }
  }
}
