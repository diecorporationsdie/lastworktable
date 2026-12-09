/**
 * JavaScript / TypeScript / JSX / TSX: регистрация языков.
 *
 * Токенизатор JS — в `lib/js.js`, JSX — в `lib/jsx.js`. Здесь только связь
 * между ними и регистрация в `syntax.api`.
 *
 * Почему JSX отдельным модулем: у него своя модель состояния (режим тега,
 * глубина выражения, открытая кавычка атрибута), и смешивать её с состоянием
 * JS-строк значило бы получить нечитаемый гибрид.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */
/** @typedef {import('../../../../src/core/plugin/capabilities').SyntaxApi} SyntaxApi */
/** @typedef {{ start: number; end: number; type: import('../../../../src/core/plugin/capabilities').SyntaxTokenType }} Token */

import { startState as startJsState, tokenizeJsLine } from './lib/js.js';
import { startJsxState, tokenizeJsxLine } from './lib/jsx.js';

/**
 * Токенизатор для языка.
 *
 * Для `.js`/`.ts` — чистый JS. Для `.jsx`/`.tsx` — JSX-режим, который
 * переиспользует JS-токенизатор для кода и выражений.
 *
 * @param {boolean} jsx
 */
function makeTokenizer(jsx) {
  if (!jsx) {
    return {
      startState: startJsState,
      /** @param {string} line @param {unknown} state */
      tokenizeLine: (/** @type {string} */ line, /** @type {unknown} */ state) =>
        tokenizeJsLine(line, /** @type {any} */ (state)),
    };
  }

  return {
    startState: startJsxState,
    /**
     * @param {string} line
     * @param {unknown} state
     */
    tokenizeLine: (line, state) => {
      // JS-сегменты токенизируются без сохранения состояния: внутри JSX
      // многострочные JS-строки не встречаются (они были бы в `{…}`, а это
      // отдельный режим).
      return tokenizeJsxLine(line, /** @type {any} */ (state), (segment) => ({
        tokens: tokenizeJsLine(segment, startJsState()).tokens,
      }));
    },
  };
}

/**
 * Описания языков. `json` обслуживается тем же JS-токенизатором: строки,
 * числа, литералы и пунктуация совпадают, а отдельный JSON-токенизатор —
 * лишний код без пользы.
 *
 * @type {Array<{ id: string; name: string; extensions: string[]; jsx: boolean; filenames?: string[] }>}
 */
const LANGUAGES = [
  { id: 'javascript', name: 'JavaScript', extensions: ['js', 'mjs', 'cjs'], jsx: false },
  { id: 'javascriptreact', name: 'JavaScript React', extensions: ['jsx'], jsx: true },
  { id: 'typescript', name: 'TypeScript', extensions: ['ts', 'mts', 'cts'], jsx: false },
  { id: 'typescriptreact', name: 'TypeScript React', extensions: ['tsx'], jsx: true },
  { id: 'json', name: 'JSON', extensions: ['json', 'jsonc'], jsx: false },
];

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const handle = await ctx.capabilities.waitFor('syntax.api', { timeoutMs: 5000 });
  if (!handle) throw new Error('syntax.api не появился: плагин syntax не активен');

  /** @type {SyntaxApi} */
  const syntax = /** @type {any} */ (handle.api);

  let registered = 0;
  for (const language of LANGUAGES) {
    const tokenizer = makeTokenizer(language.jsx);
    const result = syntax.register({
      id: language.id,
      name: language.name,
      extensions: language.extensions,
      filenames: language.filenames ?? [],
      aliases: [language.id],
      startState: tokenizer.startState,
      tokenizeLine: tokenizer.tokenizeLine,
    });

    if (result?.ok) {
      registered++;
      ctx.log.info(`язык зарегистрирован: ${language.id}`);
    } else {
      ctx.log.error(`не удалось зарегистрировать ${language.id}: ${result?.error}`);
    }
  }

  if (registered === 0) {
    throw new Error('ни один язык JS/TS не зарегистрирован');
  }

  ctx.subscriptions.add(
    ctx.commands.register(
      'syntax-js.info',
      () => ({
        mine: LANGUAGES.map((l) => l.id),
        registered: syntax.list().map((/** @type {{ id: string }} */ l) => l.id),
      }),
      'Проверить регистрацию JS/TS',
    ),
  );
}
