/**
 * Markdown Preview — превью `.md` отдельной вкладкой.
 *
 * ## Почему вкладка, а не модалка
 *
 * Превью нужно сравнивать с кодом: открыл README, посмотрел, вернулся в
 * файл. Модалка закрывает всё окно и требует закрыть её, чтобы вернуться.
 * Вкладка живёт рядом с остальными, переключается кликом и не мешает.
 *
 * ## Как попадает в ленту вкладок
 *
 * Через `editor.api.openView()` — редактор даёт вкладку с произвольным
 * содержимым. Плагин не знает, как устроена лента, и не рисует свою.
 *
 * ## Как попадает в меню
 *
 * Через `explorer.api.addMenuItem()` — проводник не знает ни про Markdown,
 * ни про превью. Пункт появляется только для `.md` (`when`), а при
 * выгрузке плагина исчезает вместе с подпиской.
 *
 * ## Где рендерер
 *
 * `lib/markdown.js`: без зависимостей, потому что плагины грузятся без
 * сборки. Там же — экранирование и проверка схем ссылок: README в чужом
 * репозитории не должен выполнять код.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

import { outline, renderMarkdown } from './lib/markdown.js';

/** Расширения, для которых показываем пункт меню. */
const MARKDOWN_EXT = /\.(md|markdown|mdown|mkd)$/i;

/** Предел размера: гигантский README не должен вешать окно. */
const MAX_BYTES = 2 * 1024 * 1024;

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const fs = /** @type {any} */ (await ctx.services.get('core.fs'));

  /** @param {string} path */
  function baseName(path) {
    return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  }

  /**
   * Ключ вкладки превью.
   *
   * Отдельный от пути к файлу: иначе превью и текст одного README спорили бы
   * за одну вкладку, и переключение на код закрывало бы превью.
   */
  /** @param {string} path */
  function viewId(path) {
    return `markdown-preview:${path}`;
  }

  /**
   * Открыть превью вкладкой.
   *
   * @param {string} path
   * @returns {Promise<boolean>}
   */
  async function openPreview(path) {
    if (!path || !MARKDOWN_EXT.test(path)) return false;

    const editor = await ctx.capabilities.waitFor('editor.api', { timeoutMs: 2000 });
    if (!editor) {
      ctx.ui.notify('Превью Markdown: редактор недоступен.', { level: 'warn' });
      return false;
    }

    const editorApi = /** @type {{
     *   openView(id: string, name: string, spec: {
     *     render: () => HTMLElement;
     *     onDispose?: () => void;
     *     tooltip?: string;
     *   }): void;
     * }} */ (editor.api);

    if (!fs) {
      ctx.ui.notify('Превью Markdown: сервис файлов недоступен.', { level: 'warn' });
      return false;
    }

    let text;
    try {
      const stat = await fs.stat(path);
      if (!stat || stat.isDir) {
        ctx.ui.notify(`Это не файл: ${path}`, { level: 'error' });
        return false;
      }
      if (typeof stat.size === 'number' && stat.size > MAX_BYTES) {
        ctx.ui.notify(
          `Файл больше ${Math.round(MAX_BYTES / 1024 / 1024)} МБ — превью не откроется.`,
          { level: 'warn' },
        );
        return false;
      }
      text = await fs.readFile(path);
    } catch (error) {
      ctx.ui.notify(`Не удалось прочитать файл: ${String(error)}`, { level: 'error' });
      return false;
    }

    if (typeof text !== 'string') {
      ctx.ui.notify('Файл прочитан не как текст.', { level: 'error' });
      return false;
    }

    // Рендерер экранирует всё, что пришло из файла, — вставлять можно.
    editorApi.openView(viewId(path), `${baseName(path)} · превью`, {
      tooltip: path,
      render: () => buildPreview(text, path),
    });
    return true;
  }

  /**
   * Собрать DOM превью: оглавление и текст.
   *
   * @param {string} text
   * @param {string} path
   */
  function buildPreview(text, path) {
    const root = document.createElement('div');
    root.className = 'md-preview';
    root.dataset.path = path;

    const headings = outline(text);

    // Оглавление показываем только при двух и более заголовках: колонка из
    // одной строки занимает место и ничего не даёт.
    if (headings.length >= 2) {
      const toc = document.createElement('nav');
      toc.className = 'md-preview__toc';
      toc.setAttribute('aria-label', 'Содержание');

      const title = document.createElement('div');
      title.className = 'md-preview__toc-title';
      title.textContent = 'Содержание';
      toc.appendChild(title);

      for (const heading of headings) {
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'md-preview__toc-link';
        link.style.paddingLeft = `${Math.max(0, heading.level - 1) * 10 + 8}px`;
        link.textContent = heading.text;
        link.addEventListener('click', () => {
          const target = body.querySelector(`[id="${cssEscape(heading.id)}"]`);
          if (target instanceof HTMLElement) {
            target.scrollIntoView({ block: 'start', behavior: 'smooth' });
          }
        });
        toc.appendChild(link);
      }
      root.appendChild(toc);
    }

    const body = document.createElement('article');
    body.className = 'md-preview__body';
    body.innerHTML = renderMarkdown(text);

    // Ссылки на заголовки внутри документа: браузерный переход по `#id`
    // внутри вкладки не сработает — прокручиваем сами.
    body.addEventListener('click', (event) => {
      const anchor = /** @type {HTMLElement} */ (event.target).closest('a');
      if (!anchor) return;
      const href = anchor.getAttribute('href') ?? '';
      if (!href.startsWith('#')) return;
      event.preventDefault();
      const target = body.querySelector(`[id="${cssEscape(href.slice(1))}"]`);
      if (target instanceof HTMLElement) {
        target.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    });

    root.appendChild(body);
    return root;
  }

  /** @param {string} value */
  function cssEscape(value) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
    return value.replace(/["\\]/g, '\\$&');
  }

  // --- Меню проводника ----------------------------------------------------

  /** @type {{ dispose(): void } | null} */
  let menuItem = null;

  function attachMenuItem() {
    if (menuItem) return;

    void ctx.capabilities.find('explorer.api').then((handle) => {
      if (!handle || menuItem) return;
      const api = /** @type {{
       *   addMenuItem(spec: {
       *     label: string;
       *     when?: (info: { path: string; isDir: boolean; name: string }) => boolean;
       *     run: (info: { path: string; isDir: boolean; name: string }) => void;
       *   }): { dispose(): void };
       * }} */ (handle.api);

      menuItem = api.addMenuItem({
        label: 'Открыть превью',
        // Только Markdown: пункт «Открыть превью» на `.exe` выглядел бы поломкой.
        when: (/** @type {{ isDir: boolean; name: string }} */ { isDir, name }) =>
          !isDir && MARKDOWN_EXT.test(name),
        run: (/** @type {{ path: string }} */ { path }) => void openPreview(path),
      });
      ctx.subscriptions.add(menuItem);
    });
  }

  // `optional: true` в манифесте: без проводника плагин бесполезен, но и
  // падать из-за его отсутствия не должен — команду можно вызвать вручную.
  //
  // Ждать обязательно, а не только `find`: необязательные зависимости не
  // участвуют в сортировке активации, и плагин легко стартует раньше
  // проводника. Без ожидания пункт меню просто не появился бы.
  const explorer = await ctx.capabilities.waitFor('explorer.api', { timeoutMs: 1500 });

  if (explorer) {
    attachMenuItem();
  } else {
    // Проводник может включиться позже (горячая перезагрузка, установка на
    // ходу) — тогда пункт обязан появиться без перезапуска IDE.
    ctx.subscriptions.add(
      ctx.capabilities.onChange((change) => {
        if (change.type === 'provided' && change.capabilityId === 'explorer.api') {
          attachMenuItem();
        }
      }),
    );
    ctx.log.warn('проводник не найден: пункт меню появится, когда он активируется');
  }

  // --- Команды ------------------------------------------------------------

  ctx.subscriptions.add(
    ctx.commands.register(
      'markdown.preview',
      /**
       * @param {{ path?: string } | string | undefined} args
       */
      async (args) => {
        const path = typeof args === 'string' ? args : args?.path;
        if (!path) return false;
        return openPreview(path);
      },
      'Открыть превью Markdown',
    ),
  );

  ctx.subscriptions.add(
    ctx.commands.register(
      'markdown.render',
      /**
       * Отрисовать Markdown в HTML, не открывая вкладку.
       *
       * Нужна тестам и другим плагинам: конвертер полезен сам по себе
       * (например, для экспорта или для подсказок с Markdown).
       *
       * @param {string} source
       */
      (source) => renderMarkdown(String(source ?? '')),
      'Markdown → HTML',
    ),
  );
}
