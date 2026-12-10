/**
 * Learn LWT — учебник проекта.
 *
 * ## Что это
 *
 * Локальная вики: набор страниц Markdown в папке `.lwt/wiki` внутри проекта.
 * Открывается из меню «Помощь → Учебник». Читать и править можно прямо в
 * IDE, без внешнего редактора и без сервера.
 *
 * ## Почему файлы в проекте, а не в профиле IDE
 *
 * Учебник — часть проекта, как README. Он должен ехать вместе с репозиторием:
 * новый человек в команде клонирует проект и сразу получает инструкции.
 * Хранилище в `%APPDATA%` этого не даёт — оно привязано к машине.
 *
 * ## Почему папка `.lwt`, а не `docs`
 *
 * `docs` занята в большинстве проектов, и складывать туда свою структуру
 * значит спорить с существующей. Точка в начале прячет папку из проводника
 * (он скрывает каталоги с точкой), поэтому вики не мешает навигации, но
 * остаётся в репозитории.
 *
 * ## Редактирование
 *
 * Правка идёт в том же окне: предпросмотр и textarea переключаются. Так
 * не нужно открывать два окна и терять место, где остановился.
 *
 * ## Зависимости
 *
 * `menu.api` и `explorer.api` — необязательные: без меню учебник
 * открывается командой, без проводника — из списка страниц. Плагин не
 * должен умирать из-за отсутствия соседа.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

/**
 * Папка вики внутри проекта — двумя сегментами, а не строкой с `/`.
 *
 * Если держать `.lwt/wiki` одной строкой, `joinPath` на Windows склеит её с
 * корнем через `\`, и получится `C:\proj\.lwt/wiki` — смесь разделителей.
 * Файловая система такое переживёт, а сравнение путей с уже сохранёнными
 * (и `readDir` по такому пути) — нет.
 */
const WIKI_SEGMENTS = ['.lwt', 'wiki'];

/** Первая страница: её создаём, если вики ещё нет. */
const HOME_PAGE = 'index.md';

/** Шаблон стартовой страницы. */
const HOME_TEMPLATE = `# Учебник проекта

Этот файл — начало локальной вики проекта. Он лежит в \`.lwt/wiki/\` и
редактируется прямо здесь.

## Как пользоваться

- Слева — список страниц, справа — текст.
- **Новая страница** создаёт файл рядом с этим.
- **Изменить** переключает режим правки; **Сохранить** пишет на диск.
- Страницы — обычный Markdown, поэтому их можно читать и в редакторе, и на
  GitHub.

## Зачем это

Инструкции живут рядом с кодом: новый человек в команде открывает проект и
сразу видит, как его запускать. Ничего не нужно искать в переписках.

## Что писать

- как запустить проект и что для этого нужно;
- где лежат ключевые модули и почему они так устроены;
- какие правила в команде: ветки, коммиты, ревью;
- что уже пробовали и почему отказались.
`;

/** @param {string} path */
function baseName(path) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** @param {string} path */
function extOf(path) {
  const name = baseName(path);
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i + 1).toLowerCase();
}

/** @param {string} parent @param {string} name */
function joinPath(parent, name) {
  if (!parent) return name;
  const sep = parent.includes('/') && !parent.includes('\\') ? '/' : '\\';
  return parent.endsWith('/') || parent.endsWith('\\') ? `${parent}${name}` : `${parent}${sep}${name}`;
}

/**
 * Простой рендерер Markdown для учебника.
 *
 * Отдельный от `read_readme`, потому что плагины не делят код: каждый
 * грузится как самостоятельная папка. Дублирование здесь дешевле, чем
 * жёсткая зависимость учебника от другого плагина — иначе выключение
 * превью ломало бы учебник.
 *
 * @param {string} source
 */
function renderMarkdown(source) {
  const esc = (/** @type {string} */ text) =>
    text.replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
    );

  const inline = (/** @type {string} */ text) => {
    /** @type {string[]} */
    const codes = [];
    let out = text.replace(/`([^`\n]+)`/g, (_, code) => {
      codes.push(code);
      return `\uE000${codes.length - 1}\uE001`;
    });
    out = esc(out)
      .replace(
        /\[([^\]]*)\]\(([^)\s]+)\)/g,
        (match, label, href) => {
          // Только безопасные схемы: файл вики — внешние данные.
          const compact = String(href).replace(/\s/g, '');
          if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(compact) && !/^(https?|mailto):/i.test(compact)) {
            return esc(match);
          }
          return `<a href="${esc(href)}" target="_blank" rel="noreferrer">${label}</a>`;
        },
      )
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\uE000(\d+)\uE001/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
    return out;
  };

  const lines = String(source ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');

  /** @type {string[]} */
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    const fence = /^\s*```\s*([^\s`]*)\s*$/.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      i++;
      out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }

    if (line.trim() === '') {
      i++;
      continue;
    }

    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      out.push('<hr />');
      i++;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${renderMarkdown(body.join('\n'))}</blockquote>`);
      continue;
    }

    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      /** @type {string[]} */
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
        i++;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${tag}>`);
      continue;
    }

    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^\s*```/.test(lines[i]) &&
      !/^#{1,6}\s/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    if (para.length > 0) out.push(`<p>${inline(para.join(' '))}</p>`);
  }

  return out.join('\n');
}

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const fs = /** @type {any} */ (await ctx.services.get('core.fs'));

  /** Корень открытого проекта. */
  /** @type {string | null} */
  let projectRoot = null;
  /** @type {string[]} */
  let pages = [];
  /** Текущая открытая страница. */
  /** @type {string | null} */
  let current = null;
  /** Режим правки. */
  let editing = false;

  // --- Окно ---------------------------------------------------------------

  /** @type {{ element: HTMLElement; dispose(): void } | null} */
  let slot = null;
  let backdrop = /** @type {HTMLElement | null} */ (null);
  let listEl = /** @type {HTMLElement | null} */ (null);
  let bodyEl = /** @type {HTMLElement | null} */ (null);
  let editorEl = /** @type {HTMLTextAreaElement | null} */ (null);
  let titleEl = /** @type {HTMLElement | null} */ (null);
  let statusEl = /** @type {HTMLElement | null} */ (null);
  let pathEl = /** @type {HTMLElement | null} */ (null);

  /** @param {string} text @param {'info'|'error'|'ok'} [kind] */
  function setStatus(text, kind = 'info') {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.dataset.kind = kind;
  }

  function wikiDir() {
    if (!projectRoot) return null;
    // Сегменты склеиваются по одному: разделитель выбирает `joinPath` под
    // платформу, а не литерал в константе.
    return WIKI_SEGMENTS.reduce((acc, segment) => joinPath(acc, segment), projectRoot);
  }

  /** Прочитать корень проекта из общего хранилища — его пишет проводник. */
  async function resolveProject() {
    const stored = await ctx.storage.get('workspaceRoot').catch(() => null);
    if (typeof stored === 'string' && stored) {
      projectRoot = stored;
      return true;
    }
    return false;
  }

  /** Список страниц вики (только `.md`). */
  async function loadPages() {
    pages = [];
    const dir = wikiDir();
    if (!dir || !fs) return pages;

    try {
      const entries = await fs.readDir(dir);
      if (!Array.isArray(entries)) return pages;
      pages = entries
        .filter((e) => e && e.isDir !== true && extOf(String(e.name)) === 'md')
        .map((e) => String(e.name))
        .sort((a, b) => {
          // Стартовая страница всегда первая: с неё начинают читать.
          if (a === HOME_PAGE) return -1;
          if (b === HOME_PAGE) return 1;
          return a.localeCompare(b);
        });
    } catch {
      // Папки ещё нет — это нормальное состояние нового проекта.
      pages = [];
    }
    return pages;
  }

  /** Создать вики с нуля: папку и стартовую страницу. */
  async function ensureWiki() {
    const dir = wikiDir();
    if (!dir || !fs) return false;

    try {
      const exists = await fs.exists(dir).catch(() => false);
      if (!exists) await fs.mkdir(dir, true);

      const home = joinPath(dir, HOME_PAGE);
      const hasHome = await fs.exists(home).catch(() => false);
      if (!hasHome) await fs.writeFile(home, HOME_TEMPLATE);
      return true;
    } catch (error) {
      setStatus(`Не удалось создать вики: ${String(error)}`, 'error');
      return false;
    }
  }

  /** @param {string} name */
  async function readPage(name) {
    const dir = wikiDir();
    if (!dir || !fs) return null;
    try {
      const text = await fs.readFile(joinPath(dir, name));
      return typeof text === 'string' ? text : null;
    } catch (error) {
      setStatus(`Не удалось прочитать «${name}»: ${String(error)}`, 'error');
      return null;
    }
  }

  /** @param {string} name @param {string} text */
  async function writePage(name, text) {
    const dir = wikiDir();
    if (!dir || !fs) return false;
    try {
      await fs.writeFile(joinPath(dir, name), text);
      return true;
    } catch (error) {
      setStatus(`Не удалось сохранить «${name}»: ${String(error)}`, 'error');
      return false;
    }
  }

  function renderList() {
    if (!listEl) return;

    if (!projectRoot) {
      listEl.innerHTML = `<p class="lwt-wiki__empty">Проект не открыт.</p>`;
      return;
    }
    if (pages.length === 0) {
      listEl.innerHTML = `<p class="lwt-wiki__empty">Страниц пока нет.</p>`;
      return;
    }

    listEl.innerHTML = pages
      .map(
        (name) => `
        <button type="button"
                class="lwt-wiki__page${name === current ? ' lwt-wiki__page--active' : ''}"
                data-page="${name.replace(/"/g, '&quot;')}">
          ${name.replace(/&/g, '&amp;').replace(/</g, '&lt;')}
        </button>`,
      )
      .join('');
  }

  /** Показать страницу в режиме чтения или правки. */
  /** @param {string} name */
  async function showPage(name) {
    if (!bodyEl || !editorEl) return;

    current = name;
    editing = false;
    renderList();

    const text = await readPage(name);
    if (text === null) {
      if (titleEl) titleEl.textContent = name;
      bodyEl.innerHTML = `<p class="lwt-wiki__empty">Страница не прочитана.</p>`;
      return;
    }

    if (titleEl) titleEl.textContent = baseName(name).replace(/\.md$/i, '');
    if (pathEl) pathEl.textContent = `${WIKI_SEGMENTS.join('/')}/${name}`;
    editorEl.value = text;
    bodyEl.innerHTML = renderMarkdown(text);
    bodyEl.hidden = false;
    editorEl.hidden = true;
    setStatus('Готово.');
  }

  /** Переключить режим правки. */
  function toggleEdit() {
    if (!bodyEl || !editorEl) return;
    editing = !editing;
    bodyEl.hidden = editing;
    editorEl.hidden = !editing;
    if (editing) {
      editorEl.focus();
      setStatus('Правка: Ctrl+S — сохранить, Esc — выйти из правки.');
    } else {
      setStatus('Чтение.');
    }
  }

  async function savePage() {
    if (!editorEl || !current) return false;
    const ok = await writePage(current, editorEl.value);
    if (!ok) return false;

    await showPage(current);
    setStatus(`«${current}» сохранён.`, 'ok');
    ctx.events.emit('wiki:changed', { path: joinPath(wikiDir() ?? '', current) });
    return true;
  }

  async function createPage() {
    const name = await ctx.ui.prompt('Имя страницы:', {
      title: 'Новая страница',
      placeholder: 'setup.md',
      validate: (value) => {
        const v = value.trim();
        if (!v) return 'Имя не может быть пустым';
        if (/[\\/:*?"<>|]/.test(v)) return 'Имя содержит недопустимые символы';
        const file = v.toLowerCase().endsWith('.md') ? v : `${v}.md`;
        if (pages.includes(file)) return 'Такая страница уже есть';
        return null;
      },
    });
    if (!name) return;

    const file = name.trim().toLowerCase().endsWith('.md') ? name.trim() : `${name.trim()}.md`;
    const ok = await writePage(file, `# ${file.replace(/\.md$/i, '')}\n\n`);
    if (!ok) return;

    await loadPages();
    await showPage(file);
    // Сразу в правку: пустая страница нужна только чтобы в неё писать.
    toggleEdit();
  }

  function close() {
    backdrop?.remove();
    backdrop = null;
    listEl = null;
    bodyEl = null;
    editorEl = null;
    titleEl = null;
    statusEl = null;
    pathEl = null;
    slot?.dispose();
    slot = null;
  }

  async function open() {
    if (backdrop) {
      await refreshAndShow();
      return;
    }

    if (!projectRoot) await resolveProject();
    if (!projectRoot) {
      ctx.ui.notify('Учебник: сначала откройте проект — вики живёт в его папке.', {
        level: 'warn',
        timeoutMs: 4000,
      });
      return;
    }

    await ensureWiki();
    await loadPages();

    slot = await ctx.ui.slot('overlay', { scroll: false });

    backdrop = document.createElement('div');
    backdrop.className = 'ide-modal-backdrop lwt-wiki__backdrop';
    backdrop.style.pointerEvents = 'auto';

    const card = document.createElement('div');
    card.className = 'ide-modal-card lwt-wiki';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', 'Учебник');

    const head = document.createElement('div');
    head.className = 'ide-modal-head lwt-wiki__head';

    const titles = document.createElement('div');
    titles.className = 'lwt-wiki__titles';
    titleEl = document.createElement('h2');
    titleEl.className = 'ide-modal-title lwt-wiki__title';
    titleEl.textContent = 'Учебник';
    pathEl = document.createElement('span');
    pathEl.className = 'lwt-wiki__path';
    titles.append(titleEl, pathEl);

    const actions = document.createElement('div');
    actions.className = 'lwt-wiki__actions';

    /** @param {string} label @param {string} action @param {string} [title] */
    const button = (label, action, title) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lwt-wiki__btn';
      btn.textContent = label;
      btn.dataset.action = action;
      if (title) btn.title = title;
      return btn;
    };

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lwt-wiki__btn lwt-wiki__btn--ghost';
    closeBtn.setAttribute('aria-label', 'Закрыть');
    closeBtn.textContent = '×';

    actions.append(
      button('Новая', 'new-page'),
      button('Изменить', 'edit'),
      button('Сохранить', 'save'),
      button('Открыть папку', 'reveal'),
      closeBtn,
    );
    head.append(titles, actions);

    const layout = document.createElement('div');
    layout.className = 'lwt-wiki__layout';

    listEl = document.createElement('nav');
    listEl.className = 'lwt-wiki__list';
    listEl.setAttribute('aria-label', 'Страницы учебника');

    const content = document.createElement('div');
    content.className = 'lwt-wiki__content';

    bodyEl = document.createElement('article');
    bodyEl.className = 'lwt-wiki__body';

    editorEl = document.createElement('textarea');
    editorEl.className = 'lwt-wiki__editor';
    editorEl.spellcheck = false;
    editorEl.hidden = true;
    editorEl.setAttribute('aria-label', 'Текст страницы');

    content.append(bodyEl, editorEl);
    layout.append(listEl, content);

    statusEl = document.createElement('footer');
    statusEl.className = 'lwt-wiki__foot';

    card.append(head, layout, statusEl);
    backdrop.appendChild(card);
    slot.element.appendChild(backdrop);

    closeBtn.addEventListener('click', close);
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close();
    });

    card.addEventListener('click', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      const page = target.closest('[data-page]')?.getAttribute('data-page');
      if (page) {
        void showPage(page);
        return;
      }

      const action = target.closest('[data-action]')?.getAttribute('data-action');
      if (action === 'new-page') void createPage();
      if (action === 'edit') toggleEdit();
      if (action === 'save') void savePage();
      if (action === 'reveal') {
        const dir = wikiDir();
        if (dir) void fs?.reveal(dir).catch(() => {});
      }
    });

    // Ctrl+S сохраняет прямо из редактора: привычка сильнее кнопки.
    editorEl.addEventListener('keydown', (event) => {
      if (event.key === 's' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void savePage();
      }
      if (event.key === 'Escape' && editing) {
        event.stopPropagation();
        toggleEdit();
      }
    });

    // Esc закрывает окно, но только в режиме чтения: иначе он выкидывает
    // из правки вместе с несохранённым текстом.
    const onKey = (/** @type {KeyboardEvent} */ event) => {
      if (event.key === 'Escape' && backdrop && !editing) {
        event.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    ctx.subscriptions.add({ dispose: () => window.removeEventListener('keydown', onKey, true) });

    renderList();
    await refreshAndShow();
  }

  /** Перечитать список и открыть стартовую страницу, если ничего не открыто. */
  async function refreshAndShow() {
    await loadPages();
    renderList();

    if (pages.length === 0) {
      if (bodyEl) {
        bodyEl.innerHTML = `<p class="lwt-wiki__empty">Страниц нет. Нажмите «Новая».</p>`;
      }
      return;
    }

    const target = current && pages.includes(current) ? current : (pages[0] ?? null);
    if (target) await showPage(target);
  }

  // --- Подписки на проект -------------------------------------------------

  // Проект могли открыть или закрыть, пока плагин уже работает.
  ctx.subscriptions.add(
    ctx.events.on('explorer:rootChanged', (payload) => {
      const path = /** @type {{ path?: string | null } | null} */ (payload)?.path ?? null;
      projectRoot = path;
      pages = [];
      current = null;
      if (backdrop) void refreshAndShow();
    }),
  );

  // --- Меню ---------------------------------------------------------------

  /**
   * Добавить пункт «Помощь → Учебник».
   *
   * Не блокирует активацию: `menubar` — обычный плагин, и ждать его внутри
   * `activate()` значит держать очередь запуска до истечения таймаута. Пункт
   * добавляется, когда меню появится.
   */
  function addMenuItem(/** @type {any} */ menuApi) {
    try {
      menuApi.addItem('Помощь', { label: 'Учебник', command: 'wiki.open' });
    } catch (error) {
      ctx.log.warn('не удалось добавить «Помощь → Учебник»', error);
    }
  }

  // Подписка на появление меню — до первого обращения: меню может появиться
  // между проверкой и подпиской.
  ctx.subscriptions.add(
    ctx.capabilities.onChange((change) => {
      if (change.type !== 'provided' || change.capabilityId !== 'menu.api') return;
      void ctx.capabilities.find('menu.api').then((handle) => {
        if (handle) addMenuItem(handle.api);
      });
    }),
  );

  void ctx.capabilities
    .find('menu.api')
    .then((handle) => {
      if (handle) addMenuItem(handle.api);
    })
    .catch((error) => {
      ctx.log.warn('меню недоступно: «Помощь → Учебник» не добавлен', error);
    });

  // --- Команды ------------------------------------------------------------

  ctx.subscriptions.add(
    ctx.commands.register('wiki.open', async () => {
      await open();
      return true;
    }, 'Учебник проекта'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('wiki.newPage', async () => {
      await open();
      await createPage();
      return true;
    }, 'Учебник: новая страница'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('wiki.pages', async () => {
      if (!projectRoot) await resolveProject();
      await loadPages();
      return pages.map((name) => ({ name, path: joinPath(wikiDir() ?? '', name) }));
    }, 'Учебник: список страниц'),
  );

  ctx.subscriptions.add({ dispose: close });
}
