/**
 * Markdown Preview — превью `.md` по правой кнопке в проводнике.
 *
 * ## Зачем отдельный плагин
 *
 * Превью — это чтение, а редактор — это правка. Смешивать их в одном плагине
 * значит усложнять редактор ради возможности, которая нужна реже. Здесь же
 * всё изолировано: свой рендерер, своя вкладка, свой стиль.
 *
 * ## Как попадает в меню
 *
 * Через `explorer.api.addMenuItem()` — проводник не знает ни про Markdown,
 * ни про превью. Пункт появляется только для файлов `.md` (`when`), а при
 * выгрузке плагина исчезает вместе с подпиской.
 *
 * ## Почему модалка, а не вкладка редактора
 *
 * Вкладка редактора — это `textarea` с подсветкой; вставить туда готовый HTML
 * нельзя. Отдельное окно поверх IDE даёт нормальную вёрстку: таблицы,
 * списки, блоки кода, картинки.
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

  /** @type {{ element: HTMLElement; dispose(): void } | null} */
  let slot = null;
  let backdrop = /** @type {HTMLElement | null} */ (null);
  let card = /** @type {HTMLElement | null} */ (null);
  let bodyEl = /** @type {HTMLElement | null} */ (null);
  let tocEl = /** @type {HTMLElement | null} */ (null);
  let titleEl = /** @type {HTMLElement | null} */ (null);

  /** @param {string} path */
  function baseName(path) {
    return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  }

  /** @param {string} text @param {'info'|'error'} [kind] */
  function setBody(text, kind = 'info') {
    if (!bodyEl) return;
    bodyEl.replaceChildren();
    const p = document.createElement('p');
    p.className = kind === 'error' ? 'md-preview__error' : 'md-preview__note';
    p.textContent = text;
    bodyEl.appendChild(p);
  }

  function close() {
    backdrop?.remove();
    backdrop = null;
    card = null;
    bodyEl = null;
    tocEl = null;
    titleEl = null;
    slot?.dispose();
    slot = null;
  }

  /**
   * Показать превью файла.
   *
   * @param {string} path
   * @returns {Promise<boolean>}
   */
  async function openPreview(path) {
    if (!path || !MARKDOWN_EXT.test(path)) return false;

    // Окно одно: повторный вызов обновляет содержимое, а не плодит модалки.
    if (!backdrop) {
      slot = await ctx.ui.slot('overlay', { scroll: false });

      backdrop = document.createElement('div');
      backdrop.className = 'ide-modal-backdrop md-preview__backdrop';
      backdrop.style.pointerEvents = 'auto';

      const cardEl = document.createElement('div');
      cardEl.className = 'ide-modal-card md-preview';
      cardEl.setAttribute('role', 'dialog');
      cardEl.setAttribute('aria-modal', 'true');
      cardEl.setAttribute('aria-label', 'Превью Markdown');
      card = cardEl;

      const head = document.createElement('div');
      head.className = 'ide-modal-head md-preview__head';

      titleEl = document.createElement('h2');
      titleEl.className = 'ide-modal-title md-preview__title';
      titleEl.textContent = 'Превью';

      const actions = document.createElement('div');
      actions.className = 'md-preview__actions';

      const sourceBtn = document.createElement('button');
      sourceBtn.type = 'button';
      sourceBtn.className = 'md-preview__btn';
      sourceBtn.textContent = 'Открыть в редакторе';
      sourceBtn.dataset.action = 'source';

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'md-preview__btn md-preview__btn--ghost';
      closeBtn.setAttribute('aria-label', 'Закрыть');
      closeBtn.textContent = '×';

      actions.append(sourceBtn, closeBtn);
      head.append(titleEl, actions);

      const layout = document.createElement('div');
      layout.className = 'md-preview__layout';

      tocEl = document.createElement('nav');
      tocEl.className = 'md-preview__toc';
      tocEl.setAttribute('aria-label', 'Содержание');

      bodyEl = document.createElement('div');
      bodyEl.className = 'md-preview__body';

      layout.append(tocEl, bodyEl);
      cardEl.append(head, layout);
      backdrop.appendChild(cardEl);
      slot.element.appendChild(backdrop);

      closeBtn.addEventListener('click', close);
      backdrop.addEventListener('click', (event) => {
        if (event.target === backdrop) close();
      });

      // Esc закрывает превью, но не даёт событию уйти в редактор.
      const onKey = (/** @type {KeyboardEvent} */ event) => {
        if (event.key === 'Escape' && backdrop) {
          event.stopPropagation();
          close();
        }
      };
      window.addEventListener('keydown', onKey, true);
      ctx.subscriptions.add({ dispose: () => window.removeEventListener('keydown', onKey, true) });

      // «Открыть в редакторе» — обычное открытие файла: превью только читает.
      sourceBtn.addEventListener('click', () => {
        const current = cardEl.dataset.path;
        if (!current) return;
        ctx.events.emit('explorer:fileOpen', { path: current, name: baseName(current) });
        close();
      });

      // Ссылки на заголовки внутри документа должны работать: браузерный
      // переход по `#id` в модалке не сработает, прокручиваем сами.
      bodyEl.addEventListener('click', (event) => {
        const anchor = /** @type {HTMLElement} */ (event.target).closest('a');
        if (!anchor) return;
        const href = anchor.getAttribute('href') ?? '';
        if (!href.startsWith('#')) return;
        event.preventDefault();
        const id = href.slice(1);
        const target = bodyEl?.querySelector(`[id="${CSS.escape(id)}"]`);
        if (target instanceof HTMLElement) target.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });

      backdrop.dataset.path = '';
    }

    // Ссылка на карточку хранится отдельно: `firstElementChild` у заглушки
    // DOM в тестах отсутствует, и превью падало бы с `TypeError` вместо
    // того, чтобы показать файл.
    if (card) card.dataset.path = path;
    if (titleEl) titleEl.textContent = baseName(path);

    if (!fs) {
      setBody('Сервис файлов недоступен: превью работает только в приложении.', 'error');
      return false;
    }

    setBody('Читаю файл…');

    let text;
    try {
      const stat = await fs.stat(path);
      if (!stat || stat.isDir) {
        setBody(`Это не файл: ${path}`, 'error');
        return false;
      }
      if (typeof stat.size === 'number' && stat.size > MAX_BYTES) {
        setBody(
          `Файл больше ${Math.round(MAX_BYTES / 1024 / 1024)} МБ — превью не откроется. ` +
            'Откройте его в редакторе.',
          'error',
        );
        return false;
      }
      text = await fs.readFile(path);
    } catch (error) {
      setBody(`Не удалось прочитать файл: ${String(error)}`, 'error');
      return false;
    }

    if (typeof text !== 'string') {
      setBody('Файл прочитан не как текст.', 'error');
      return false;
    }

    // Рендерер экранирует всё, что пришло из файла, — вставлять можно.
    if (bodyEl) bodyEl.innerHTML = renderMarkdown(text);

    renderToc(outline(text));
    return true;
  }

  /** @param {Array<{ level: number; text: string; id: string }>} headings */
  function renderToc(headings) {
    if (!tocEl) return;

    // Один заголовок — это не оглавление: колонка только занимала бы место.
    if (headings.length < 2) {
      tocEl.replaceChildren();
      tocEl.hidden = true;
      return;
    }

    tocEl.hidden = false;
    tocEl.replaceChildren();

    const title = document.createElement('div');
    title.className = 'md-preview__toc-title';
    title.textContent = 'Содержание';
    tocEl.appendChild(title);

    for (const heading of headings) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'md-preview__toc-link';
      // Отступ по уровню: видно структуру документа.
      link.style.paddingLeft = `${Math.max(0, heading.level - 1) * 10 + 8}px`;
      link.textContent = heading.text;
      link.addEventListener('click', () => {
        const target = bodyEl?.querySelector(`[id="${CSS.escape(heading.id)}"]`);
        if (target instanceof HTMLElement) {
          target.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }
      });
      tocEl.appendChild(link);
    }
  }

  // --- Меню проводника ----------------------------------------------------

  /** @type {{ dispose(): void } | null} */
  let menuItem = null;

  /**
   * Подписать пункт на `explorer.api`.
   *
   * Возвращает `true`, если удалось. Отдельной функцией, потому что
   * подписаться нужно и сразу, и позже — когда проводник появится.
   */
  function attachMenuItem() {
    if (menuItem) return true;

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
       * Отрисовать Markdown в HTML, не открывая окно.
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

  ctx.subscriptions.add({ dispose: close });
}
