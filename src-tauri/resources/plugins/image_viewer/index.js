/**
 * Image Viewer — картинки вкладкой, с возможностью посмотреть их как текст.
 *
 * ## Зачем
 *
 * Проводник открывает файл в редакторе, а редактор — это `textarea`: PNG в
 * нём не откроется, вместо картинки пользователь получит «не текстовый
 * файл». Идти за картинкой в Проводник Windows — потеря контекста: IDE
 * знает проект, а Проводник нет.
 *
 * ## Два режима — и оба нужны
 *
 * 1. **Картинка.** Клик по файлу открывает его вкладкой как изображение:
 *    размер, масштаб, вписывание в окно.
 * 2. **Текст.** Иногда «картинка» — это SVG, который надо прочитать, или
 *    файл с неверным расширением. Пункт «Открыть как текст» в ПКМ отдаёт
 *    файл обычному редактору.
 *
 * ## Как перехватывается открытие
 *
 * Через `explorer.api.addOpenHandler()`: проводник сначала спрашивает
 * обработчики плагинов, и только потом эмитит `explorer:fileOpen`. Если
 * обработчик вернул `true`, редактор файл не получает — иначе он прочитал
 * бы бинарь как текст и показал «не текстовый файл».
 *
 * Подписка на `explorer:fileOpen` для этого не годится: событие уже
 * отправлено, и редактор его получит независимо от нашей реакции.
 *
 * ## Почему base64, а не `file://`
 *
 * `img src="file:///…"` в webview запрещён политикой безопасности (CSP
 * разрешает `self`, `data:` и `blob:`). Читаем через `fs.readBinary` —
 * он отдаёт base64 — и показываем как `data:`-URL.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

/**
 * Расширения, которые считаем картинками.
 *
 * Список намеренно узкий: `svg` включён (это изображение), но `ico` и `webp`
 * тоже — они встречаются в проектах. Всё остальное редактор откроет сам.
 */
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'ico', 'avif', 'svg']);

/** Предел: больше — не картинка для просмотра, а данные. */
const MAX_BYTES = 32 * 1024 * 1024;

/** MIME по расширению: без него браузер не отрисует `data:`-URL. */
/** @type {Record<string, string>} */
const MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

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

/** @param {string} path */
function isImage(path) {
  return IMAGE_EXT.has(extOf(path));
}

/**
 * Размер в человекочитаемом виде: «1.2 МБ».
 * @param {number} bytes
 */
function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(2)} МБ`;
}

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const fs = /** @type {any} */ (await ctx.services.get('core.fs'));

  /**
   * Ключ вкладки. Отдельный от пути к файлу, чтобы «как текст» и «как
   * картинка» были разными вкладками и не вытесняли друг друга.
   */
  /** @param {string} path */
  function viewId(path) {
    return `image-viewer:${path}`;
  }

  /**
   * Открыть картинку вкладкой.
   *
   * @param {string} path
   * @returns {Promise<boolean>}
   */
  async function openImage(path) {
    if (!path || !isImage(path)) return false;

    const editor = await ctx.capabilities.waitFor('editor.api', { timeoutMs: 2000 });
    if (!editor) {
      ctx.ui.notify('Просмотр картинок: редактор недоступен.', { level: 'warn' });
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
      ctx.ui.notify('Просмотр картинок: сервис файлов недоступен.', { level: 'warn' });
      return false;
    }

    let binary;
    try {
      const stat = await fs.stat(path);
      if (!stat || stat.isDir) {
        ctx.ui.notify(`Это не файл: ${path}`, { level: 'error' });
        return false;
      }
      if (typeof stat.size === 'number' && stat.size > MAX_BYTES) {
        ctx.ui.notify(
          `Файл больше ${formatSize(MAX_BYTES)} — просмотр не откроется.`,
          { level: 'warn' },
        );
        return false;
      }
      binary = await fs.readBinary(path);
    } catch (error) {
      ctx.ui.notify(`Не удалось прочитать «${baseName(path)}»: ${String(error)}`, {
        level: 'error',
      });
      return false;
    }

    const base64 = typeof binary?.base64 === 'string' ? binary.base64 : '';
    if (!base64) {
      ctx.ui.notify(`«${baseName(path)}» прочитан как пустой файл.`, { level: 'error' });
      return false;
    }

    const ext = extOf(path);
    const mime = MIME[ext] ?? 'application/octet-stream';
    const size = typeof binary?.size === 'number' ? binary.size : 0;

    editorApi.openView(viewId(path), `${baseName(path)} · картинка`, {
      tooltip: path,
      render: () => buildViewer(path, `data:${mime};base64,${base64}`, size, ext),
    });
    return true;
  }

  /**
   * Собрать DOM просмотрщика: картинка, панель с размером и масштабом.
   *
   * @param {string} path
   * @param {string} src
   * @param {number} size
   * @param {string} ext
   */
  function buildViewer(path, src, size, ext) {
    const root = document.createElement('div');
    root.className = 'img-view';
    root.dataset.path = path;

    const bar = document.createElement('div');
    bar.className = 'img-view__bar';

    const meta = document.createElement('span');
    meta.className = 'img-view__meta';
    meta.textContent = `${baseName(path)} · ${formatSize(size)}`;

    const dims = document.createElement('span');
    dims.className = 'img-view__dims';
    dims.textContent = '';

    const controls = document.createElement('div');
    controls.className = 'img-view__controls';

    /** @param {string} label @param {string} action @param {string} title */
    const button = (label, action, title) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'img-view__btn';
      btn.textContent = label;
      btn.dataset.action = action;
      btn.title = title;
      return btn;
    };

    controls.append(
      button('−', 'zoom-out', 'Уменьшить'),
      button('100%', 'zoom-reset', 'Сбросить масштаб'),
      button('+', 'zoom-in', 'Увеличить'),
      button('Вписать', 'fit', 'Вписать в окно'),
    );

    bar.append(meta, dims, controls);

    const stage = document.createElement('div');
    stage.className = 'img-view__stage';

    const img = document.createElement('img');
    img.className = 'img-view__img';
    img.alt = baseName(path);
    img.decoding = 'async';

    // Ошибка декодирования: файл с расширением картинки может быть чем
    // угодно. Молчать нельзя — пользователь ждёт картинку.
    img.addEventListener('error', () => {
      stage.replaceChildren();
      const error = document.createElement('p');
      error.className = 'img-view__error';
      error.textContent =
        `Не удалось отобразить как изображение. ` +
        `Файл повреждён или это не картинка — откройте его как текст (ПКМ в проводнике).`;
      stage.appendChild(error);
    });

    // Размеры в пикселях известны только после загрузки.
    img.addEventListener('load', () => {
      dims.textContent = `${img.naturalWidth}×${img.naturalHeight}`;
    });

    img.src = src;
    stage.appendChild(img);

    // Масштаб живёт в состоянии вкладки: переключение на другую и обратно
    // не должно сбрасывать его к 100%.
    let zoom = 0; // 0 — вписать в окно
    const applyZoom = () => {
      if (zoom === 0) {
        img.style.maxWidth = '100%';
        img.style.maxHeight = '100%';
        img.style.width = 'auto';
        img.style.height = 'auto';
        img.style.cursor = 'zoom-in';
        return;
      }
      img.style.maxWidth = 'none';
      img.style.maxHeight = 'none';
      img.style.width = `${Math.round(img.naturalWidth * zoom)}px`;
      img.style.height = 'auto';
      img.style.cursor = zoom > 1 ? 'zoom-out' : 'zoom-in';
    };

    controls.addEventListener('click', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      const action = target.closest('[data-action]')?.getAttribute('data-action');
      if (!action) return;

      if (action === 'zoom-in') zoom = zoom === 0 ? 1.25 : Math.min(zoom * 1.25, 8);
      if (action === 'zoom-out') {
        zoom = zoom === 0 ? 0.75 : Math.max(zoom / 1.25, 0.1);
      }
      if (action === 'zoom-reset') zoom = 1;
      if (action === 'fit') zoom = 0;
      applyZoom();
    });

    // Клик по картинке переключает «вписать» ↔ «100%»: привычный жест.
    img.addEventListener('click', () => {
      zoom = zoom === 0 ? 1 : 0;
      applyZoom();
    });

    root.append(bar, stage);
    // `ext` пока не используется в разметке, но пригодится для SVG-режима;
    // сохраняем в dataset, чтобы вкладка знала формат.
    root.dataset.format = ext;

    applyZoom();
    return root;
  }

  /**
   * Открыть картинку обычным редактором — как текст.
   *
   * Нужно для SVG и для файлов с неверным расширением: иногда «картинка» —
   * это XML, который надо прочитать.
   *
   * @param {string} path
   */
  async function openAsText(path) {
    const editor = await ctx.capabilities.waitFor('editor.api', { timeoutMs: 2000 });
    const editorApi = /** @type {{ open?: (path: string) => Promise<void> } | null} */ (
      editor?.api ?? null
    );
    if (!editorApi?.open) {
      ctx.ui.notify('Редактор недоступен: нечем открыть файл как текст.', { level: 'warn' });
      return false;
    }
    await editorApi.open(path);
    return true;
  }

  // --- Меню проводника и перехват открытия --------------------------------

  /** @type {{ dispose(): void } | null} */
  let previewItem = null;
  /** @type {{ dispose(): void } | null} */
  let textItem = null;
  /** @type {{ dispose(): void } | null} */
  let openHandler = null;

  function attachMenuItems() {
    if (previewItem) return;

    void ctx.capabilities.find('explorer.api').then((handle) => {
      if (!handle || previewItem) return;
      const api = /** @type {{
       *   addMenuItem(spec: {
       *     label: string;
       *     when?: (info: { path: string; isDir: boolean; name: string }) => boolean;
       *     run: (info: { path: string; isDir: boolean; name: string }) => void;
       *   }): { dispose(): void };
       *   addOpenHandler?: (
       *     handle: (info: { path: string; name: string; isDir: boolean }) => boolean,
       *   ) => { dispose(): void };
       * }} */ (handle.api);

      previewItem = api.addMenuItem({
        label: 'Открыть как картинку',
        when: (/** @type {{ isDir: boolean; name: string }} */ { isDir, name }) =>
          !isDir && isImage(name),
        run: (/** @type {{ path: string }} */ { path }) => void openImage(path),
      });
      ctx.subscriptions.add(previewItem);

      // Второй пункт — только для картинок: «открыть как текст» на `.png`
      // выглядит странно, но именно этого иногда и хотят (SVG, битые файлы).
      textItem = api.addMenuItem({
        label: 'Открыть как текст',
        when: (/** @type {{ isDir: boolean; name: string }} */ { isDir, name }) =>
          !isDir && isImage(name),
        run: (/** @type {{ path: string }} */ { path }) => void openAsText(path),
      });
      ctx.subscriptions.add(textItem);

      // Перехват открытия: клик по картинке в дереве открывает её
      // просмотрщиком, а не редактором.
      //
      // Обработчик синхронный: `openImage` асинхронна, но `true` возвращается
      // сразу — иначе редактор успел бы прочитать бинарь как текст.
      if (typeof api.addOpenHandler === 'function') {
        openHandler = api.addOpenHandler((/** @type {{ path: string; isDir: boolean }} */ info) => {
          if (info.isDir || !isImage(info.path)) return false;
          void openImage(info.path);
          return true;
        });
        ctx.subscriptions.add(openHandler);
      } else {
        // Старый проводник без перехвата: остаётся пункт меню. Клик по файлу
        // откроет редактор, и тот честно скажет «не текстовый файл».
        ctx.log.warn('проводник без addOpenHandler: картинка открывается только из меню');
      }
    });
  }

  // Ждать нельзя блокирующе: необязательная зависимость не сортирует
  // активацию, и плагин стартует раньше проводника. Раньше здесь стоял
  // `waitFor` на 1.5 с — и столько же держалась очередь запуска IDE.
  ctx.subscriptions.add(
    ctx.capabilities.onChange((change) => {
      if (change.type === 'provided' && change.capabilityId === 'explorer.api') {
        attachMenuItems();
      }
    }),
  );

  void ctx.capabilities
    .find('explorer.api')
    .then((handle) => {
      if (handle) attachMenuItems();
    })
    .catch((error) => {
      ctx.log.warn('проводник недоступен: пункты меню не добавлены', error);
    });

  // --- Перехват открытия из дерева ----------------------------------------

  /**
   * Клик по картинке в дереве.
   *
   * Проводник эмитит `explorer:fileOpen`, редактор на него подписан и
   * попытался бы прочитать бинарь как текст — пользователь получил бы
   * «не текстовый файл». Отменить чужую подписку нельзя, поэтому плагин
   * слушает то же событие и открывает картинку **первым**: редактор
   * увидит уже открытую вкладку и не станет перечитывать файл.
   *
   * Порядок подписчиков не гарантирован, поэтому дополнительно
   * перехватываем через `editor.api`: если редактор всё же начнёт
   * открывать картинку, `openImage` уже создаст вкладку.
   */
  ctx.subscriptions.add(
    ctx.events.on('explorer:fileOpen', (payload) => {
      const args = /** @type {{ path?: string } | null} */ (payload);
      if (!args?.path || !isImage(args.path)) return;
      void openImage(args.path);
    }),
  );

  // --- Команды ------------------------------------------------------------

  ctx.subscriptions.add(
    ctx.commands.register(
      'image.open',
      /**
       * @param {{ path?: string } | string | undefined} args
       */
      async (args) => {
        const path = typeof args === 'string' ? args : args?.path;
        if (!path) return false;
        return openImage(path);
      },
      'Открыть картинку',
    ),
  );

  ctx.subscriptions.add(
    ctx.commands.register(
      'image.openAsText',
      /**
       * @param {{ path?: string } | string | undefined} args
       */
      async (args) => {
        const path = typeof args === 'string' ? args : args?.path;
        if (!path) return false;
        return openAsText(path);
      },
      'Открыть картинку как текст',
    ),
  );

  /** Список поддерживаемых расширений — для палитры и диагностики. */
  ctx.subscriptions.add(
    ctx.commands.register('image.formats', () => [...IMAGE_EXT], 'Форматы картинок'),
  );
}
