/**
 * Syntax Core — реестр языков и файловых типов.
 *
 * Многофайловый плагин: реестр (`lib/registry.js`), документ с инкрементальной
 * токенизацией (`lib/document.js`) и работа с токенами (`lib/tokens.js`)
 * вынесены в отдельные модули. Здесь — только жизненный цикл и публичный API.
 *
 * Зачем отдельный плагин: редактор не должен знать ни одного языка. Он
 * спрашивает `syntax.api` «чем подсветить `main.rs`», а провайдера даёт
 * плагин-язык (`syntax-rust`, `syntax-js`).
 *
 * ## Контракт провайдера
 *
 * Обязательны только `id` и `tokenizeLine`:
 *
 * ```js
 * {
 *   id: 'rust',
 *   name: 'Rust',
 *   extensions: ['rs'],                 // без точки, регистр не важен
 *   filenames: ['Cargo.toml'],          // точное имя файла
 *   aliases: ['rust'],                  // для «Выбрать язык»
 *   firstLine: /^#!.*\bnode\b/,         // shebang
 *   startState(): S                     // начальное состояние (по умолчанию null)
 *   tokenizeLine(line, state, lineIndex) -> { tokens, state }
 * }
 * ```
 *
 * `tokens` — `[{ start, end, type }]`, смещения **в символах строки**.
 * `state` — произвольный объект; сессия сравнивает его, чтобы не пересчитывать
 * файл целиком при каждом нажатии клавиши.
 *
 * ## Типы токенов
 *
 * Фиксированный набор классов (`TOKEN_TYPES`). Плагин-язык не придумывает свои
 * CSS-классы: тема оформления одна на всю IDE, и новый язык получает её
 * бесплатно.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

import { LanguageRegistry, TOKEN_TYPES } from './lib/registry.js';
import { TokenizedDocument } from './lib/document.js';
import { helpers } from './lib/tokens.js';

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const registry = new LanguageRegistry();
  /** @type {Map<string, TokenizedDocument>} */
  const documents = new Map();

  ctx.log.info('syntax core: старт');

  const api = {
    version: '1.0.0',
    tokenTypes: [...TOKEN_TYPES],
    helpers,

    /**
     * Зарегистрировать язык.
     * @param {import('./lib/registry.js').LanguageProvider} provider
     */
    register(provider) {
      const result = registry.register(provider);
      if (!result.ok) {
        ctx.log.error(`регистрация языка отклонена: ${result.error}`);
        return result;
      }
      const id = provider.id.toLowerCase();
      ctx.log.info(`язык зарегистрирован: ${id} (всего ${registry.size})`);

      // Документы, открытые этим языком, нужно пересчитать: редактор мог
      // открыть `.rs` до того, как плагин Rust успел активироваться.
      for (const doc of documents.values()) {
        if (doc.provider?.id === id) doc.setProvider(registry.get(id));
      }

      void ctx.io.publish('changed', { id, languages: registry.list() });
      ctx.events.emit('syntax:changed', { id });
      return result;
    },

    /** @param {string} id */
    unregister(id) {
      const removed = registry.unregister(id);
      if (removed) ctx.events.emit('syntax:changed', { id: String(id).toLowerCase() });
      return removed;
    },

    /** @param {string} id */
    get(id) {
      return registry.get(id);
    },

    list() {
      return registry.list();
    },

    get size() {
      return registry.size;
    },

    /**
     * Язык по пути. `firstLine` — первая строка файла: нужна для shebang.
     * @param {string} path
     * @param {string} [firstLine]
     */
    detect(path, firstLine) {
      const provider = registry.detect(path, firstLine);
      return provider ? { id: provider.id, name: provider.name ?? provider.id } : null;
    },

    /**
     * Открыть документ для инкрементальной подсветки.
     *
     * @param {string} path
     * @param {string} text
     * @param {string} [languageId] явный язык (перекрывает определение по пути)
     */
    open(path, text, languageId) {
      const provider = languageId
        ? registry.get(languageId)
        : registry.detect(path, text.split('\n', 1)[0]);
      const doc = new TokenizedDocument(provider);
      doc.setText(text);
      documents.set(path, doc);
      return doc;
    },

    /** @param {string} path */
    close(path) {
      documents.delete(path);
    },

    /** @param {string} path */
    document(path) {
      return documents.get(path) ?? null;
    },

    /**
     * Сменить язык открытого документа.
     * @param {string} path
     * @param {string} languageId
     */
    setLanguage(path, languageId) {
      const doc = documents.get(path);
      if (!doc) return false;
      doc.setProvider(registry.get(languageId));
      return true;
    },

    /**
     * Разметка строки в HTML с классами `tok-*`.
     * @param {string} path
     * @param {number} line
     */
    html(path, line) {
      return documents.get(path)?.htmlOf(line) ?? '';
    },

    /**
     * Токены строки — для тестов и собственных рендереров.
     * @param {string} path
     * @param {number} line
     */
    tokens(path, line) {
      return documents.get(path)?.tokensOf(line) ?? [];
    },
  };

  ctx.subscriptions.add(
    ctx.events.on('editor:closed', (payload) => {
      const args = /** @type {{ path?: string } | null} */ (payload);
      if (args?.path) documents.delete(args.path);
    }),
  );

  const status = await ctx.capabilities.provide('syntax.api', api);
  if (status.code !== 200) {
    throw new Error(`не удалось опубликовать syntax.api: ${status.message ?? status.code}`);
  }
  ctx.log.info('syntax.api опубликован');
}
