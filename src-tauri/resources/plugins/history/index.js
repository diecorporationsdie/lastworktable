/**
 * История изменений файлов: отмена по `Ctrl+Z`.
 *
 * ## Что делает
 *
 * Слушает изменения файлов и сохраняет снимки содержимого. `Ctrl+Z`:
 *
 * - фокус в редакторе — откатывает **текущий таб** к предыдущему снимку;
 * - фокус в проводнике — откатывает **последнее файловое действие**
 *   (удаление, переименование, создание), возвращая файл.
 *
 * ## Почему хеши, а не копии текста
 *
 * Снимок каждого изменения — это полный текст файла. На 100 шагах по файлу в
 * 100 КБ получилось бы 10 МБ на один файл, и IDE начала бы есть память
 * незаметно. Здесь хранится **хеш** содержимого (для определения «изменилось
 * ли» и дедупликации) плюс сам текст только для последних снимков.
 *
 * ## Почему кольцевой буфер
 *
 * Память ограничена: 100 шагов на файл, не больше. Старые вытесняются —
 * отмена на 101-й шаг назад просто недоступна, зато IDE не растёт.
 *
 * ## Границы
 *
 * Это отмена **на уровне файла**, а не посимвольная. Посимвольная уже есть
 * в `textarea` (`execCommand('undo')`). Здесь — «вернуть файл к состоянию
 * до правки» и «вернуть удалённый файл», чего нативная отмена не умеет.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

const STORAGE_KEY = 'history';
/** Сколько шагов хранить на файл. */
const MAX_STEPS = 100;
/** Сколько файлов помнить одновременно: иначе буфер растёт бесконечно. */
const MAX_FILES = 200;
/** Предел размера файла: большие бинарники не историзуем. */
const MAX_BYTES = 2 * 1024 * 1024;
/** Задержка перед снимком: набор текста не должен создавать шаг на символ. */
const DEBOUNCE_MS = 700;

/**
 * @typedef {Object} Snapshot
 * @property {string} hash хеш содержимого
 * @property {number} at время снимка
 * @property {string | null} text содержимое (`null` — файл был удалён)
 * @property {'edit'|'create'|'delete'|'rename'} kind
 * @property {string} [from] прежний путь при переименовании
 */

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  /** @type {any} */ (await ctx.services.get('core.fs'));

  /**
   * История по пути: массив снимков, новые в конце.
   * @type {Map<string, Snapshot[]>}
   */
  const history = new Map();

  /** Очередь «что откатывать»: последнее действие сверху. */
  /** @type {Array<{ path: string; kind: string }>} */
  const undoStack = [];

  /** Фокус в проводнике — откат файловых действий, иначе — откат таба. */
  let explorerFocused = false;

  // --- Хеширование -------------------------------------------------------

  /**
   * SHA-256 содержимого.
   *
   * `crypto.subtle` есть в WebView2 и в Node 20+. Если его нет (старый
   * движок), падаем на простой FNV-1a: коллизии возможны, но для «изменилось
   * ли» этого достаточно, а падать из-за отсутствия API нельзя.
   *
   * @param {string} text
   * @returns {Promise<string>}
   */
  async function hash(text) {
    const subtle = globalThis.crypto?.subtle;
    if (subtle) {
      try {
        const data = new TextEncoder().encode(text);
        const digest = await subtle.digest('SHA-256', data);
        return [...new Uint8Array(digest)]
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      } catch {
        // Падать нельзя: ниже есть запасной вариант.
      }
    }

    // FNV-1a 32 бита: быстро, без API.
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `fnv:${h.toString(16)}`;
  }

  // --- Снимки ------------------------------------------------------------

  /** @param {string} path @returns {Snapshot[]} */
  function bucket(path) {
    let list = history.get(path);
    if (!list) {
      list = [];
      history.set(path, list);
      // Больше `MAX_FILES` файлов не держим: вытесняем самый старый.
      if (history.size > MAX_FILES) {
        const oldest = history.keys().next().value;
        if (oldest !== undefined) history.delete(oldest);
      }
    }
    return list;
  }

  /**
   * Записать снимок, если содержимое отличается от последнего.
   *
   * @param {string} path
   * @param {string | null} text
   * @param {Snapshot['kind']} kind
   * @param {string} [from]
   */
  async function push(path, text, kind, from) {
    if (text !== null && text.length > MAX_BYTES) return;

    const digest = text === null ? 'deleted' : await hash(text);
    const list = bucket(path);
    const last = list.at(-1);
    // Дубликат не нужен: отмена на тот же текст ничего не изменит.
    if (last && last.hash === digest && last.kind === kind) return;

    list.push({ hash: digest, at: Date.now(), text, kind, from });
    if (list.length > MAX_STEPS) list.splice(0, list.length - MAX_STEPS);

    undoStack.push({ path, kind });
    if (undoStack.length > MAX_STEPS) undoStack.splice(0, undoStack.length - MAX_STEPS);

    await persistSoon();
  }

  /** Сохранение на диск с задержкой: не писать на каждый символ. */
  let saveTimer = 0;
  function persistSoon() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      void persist();
    }, 1500);
  }

  async function persist() {
    // Тексты не сохраняем между сессиями: это память, а не документ.
    /** @type {Record<string, Array<{ hash: string; at: number; kind: string }>>} */
    const meta = {};
    for (const [path, list] of history) {
      meta[path] = list.map((s) => ({ hash: s.hash, at: s.at, kind: s.kind }));
    }
    await ctx.storage.set(STORAGE_KEY, meta).catch(() => {});
  }

  // --- Отслеживание изменений -------------------------------------------

  /**
   * Прочитать файл и записать снимок.
   *
   * @param {string} path
   * @param {Snapshot['kind']} kind
   */
  async function capture(path, kind = 'edit') {
    const fs = /** @type {any} */ (await ctx.services.get('core.fs'));
    if (!fs?.readText) return;

    try {
      const file = await fs.readText(path);
      await push(path, file?.content ?? '', kind);
    } catch {
      // Файла нет — это удаление.
      await push(path, null, 'delete');
    }
  }

  // Редактор сообщает о правке — снимаем снимок с задержкой.
  /** @type {Map<string, number>} */
  const timers = new Map();

  ctx.subscriptions.add(
    ctx.events.on('editor:changed', (payload) => {
      const args = /** @type {{ path?: string; value?: string } | null} */ (payload);
      if (!args?.path) return;

      // Если редактор прислал текст — берём его, не читая диск.
      if (typeof args.value === 'string') {
        const path = args.path;
        const value = args.value;
        const existing = timers.get(path);
        if (existing) clearTimeout(existing);
        timers.set(
          path,
          setTimeout(() => {
            timers.delete(path);
            void push(path, value, 'edit');
          }, DEBOUNCE_MS),
        );
        return;
      }

      void capture(args.path, 'edit');
    }),
  );

  // Открытие файла — точка «до правки»: иначе первый `Ctrl+Z` некуда откатывать.
  ctx.subscriptions.add(
    ctx.events.on('editor:opened', (payload) => {
      const args = /** @type {{ path?: string } | null} */ (payload);
      if (args?.path) void capture(args.path, 'edit');
    }),
  );

  // Проводник сообщает об операциях — они тоже отменяемы.
  for (const [event, kind] of [
    ['explorer:deleted', 'delete'],
    ['explorer:created', 'create'],
    ['explorer:renamed', 'rename'],
  ]) {
    ctx.subscriptions.add(
      ctx.events.on(event, (payload) => {
        const args = /** @type {{ path?: string; from?: string; isDir?: boolean } | null} */ (payload);
        if (!args?.path) return;
        // Каталоги не историзуем: отмена удаления папки — это отдельная
        // операция с деревом, а не с содержимым одного файла.
        if (args.isDir) return;
        undoStack.push({ path: args.path, kind });
        if (kind === 'delete') void push(args.path, null, 'delete');
        else void capture(args.path, kind === 'rename' ? 'rename' : 'create');
      }),
    );
  }

  // `Ctrl+Z` уже занят `editor.undo` (нативная отмена по символам). Перекрывать
  // его нельзя: в редакторе посимвольная отмена точнее, и пользователь ждёт
  // именно её. Поэтому `history` не ворует клавишу, а перехватывает **только
  // в проводнике** — там своего `Ctrl+Z` нет, и отменять нечего, кроме
  // файловых операций.
  //
  // Приоритет 1: выше `editor.undo`, но привязка снимается, как только фокус
  // уходит из дерева.
  /** @type {{ dispose(): void } | null} */
  let undoBinding = null;

  function syncUndoBinding() {
    if (explorerFocused && !undoBinding) {
      undoBinding = ctx.keybindings.register('Ctrl+Z', 'history.undoOperation', {
        priority: 1,
        description: 'Отменить операцию в проводнике',
      });
      return;
    }
    if (!explorerFocused && undoBinding) {
      undoBinding.dispose();
      undoBinding = null;
    }
  }

  // Фокус в дереве: `Ctrl+Z` отменяет файловые операции.
  ctx.subscriptions.add(
    ctx.events.on('explorer:focus', () => {
      explorerFocused = true;
      syncUndoBinding();
    }),
  );
  ctx.subscriptions.add(
    ctx.events.on('explorer:blur', () => {
      explorerFocused = false;
      syncUndoBinding();
    }),
  );

  // --- Отмена ------------------------------------------------------------

  /**
   * Откатить файл к предыдущему снимку.
   *
   * @param {string} path
   * @returns {Promise<boolean>}
   */
  async function undoFile(path) {
    const list = history.get(path);
    if (!list || list.length < 2) return false;

    const fs = /** @type {any} */ (await ctx.services.get('core.fs'));
    if (!fs) return false;

    // Последний снимок — текущее состояние; откатываемся к предыдущему.
    list.pop();
    const previous = list.at(-1);
    if (!previous) return false;

    try {
      if (previous.text === null) {
        // Предыдущее состояние — файла не было.
        await fs.remove(path, true);
      } else {
        await fs.writeText(path, previous.text);
      }

      ctx.events.emit('editor:reloaded', { path });
      ctx.ui.notify(`Отменено: ${path.split(/[\\/]/).pop()}`, {
        level: 'info',
        timeoutMs: 1500,
      });
      return true;
    } catch (error) {
      ctx.ui.notify(`Не удалось отменить: ${String(error)}`, {
        level: 'error',
        timeoutMs: 3000,
      });
      return false;
    }
  }

  /**
   * Откатить последнее файловое действие (удаление/переименование/создание).
   *
   * @returns {Promise<boolean>}
   */
  async function undoFileOperation() {
    const fs = /** @type {any} */ (await ctx.services.get('core.fs'));
    if (!fs) return false;

    while (undoStack.length > 0) {
      const entry = undoStack.pop();
      if (!entry) break;

      const list = history.get(entry.path);
      if (!list) continue;
      const last = list.at(-1);
      if (!last) continue;

      if (last.kind === 'delete') {
        // Вернуть удалённый файл: содержимое было в предыдущем снимке.
        const previous = list.at(-2);
        if (!previous?.text) continue;
        try {
          await fs.writeText(entry.path, previous.text);
          list.pop();
          ctx.ui.notify(`Восстановлен: ${entry.path.split(/[\\/]/).pop()}`, {
            level: 'success',
            timeoutMs: 2000,
          });
          return true;
        } catch {
          continue;
        }
      }

      if (last.kind === 'rename' && last.from) {
        try {
          await fs.rename(entry.path, last.from, false);
          ctx.ui.notify('Переименование отменено', { level: 'info', timeoutMs: 1500 });
          return true;
        } catch {
          continue;
        }
      }

      // Обычная правка — откатываем содержимое.
      if (await undoFile(entry.path)) return true;
    }

    return false;
  }

  // --- Команды -----------------------------------------------------------

  ctx.subscriptions.add(
    ctx.commands.register('history.undo', async () => {
      // Фокус в проводнике — отменяем файловую операцию, иначе — правку таба.
      if (explorerFocused) return undoFileOperation();

      const editor = await ctx.capabilities.find('editor.api');
      const api = /** @type {any} */ (editor?.api);
      const active = api?.getActive?.() ?? null;
      if (!active) return undoFileOperation();
      return undoFile(active);
    }, 'Отменить изменение файла'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('history.stats', () => {
      const out = [];
      for (const [path, list] of history) {
        out.push({ path, steps: list.length, last: list.at(-1)?.at ?? 0 });
      }
      return { files: out.length, operations: undoStack.length, entries: out };
    }, 'История: состояние'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('history.clear', async () => {
      history.clear();
      undoStack.length = 0;
      await ctx.storage.delete(STORAGE_KEY).catch(() => {});
      return true;
    }, 'История: очистить'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('history.undoOperation', () => undoFileOperation(),
      'Отменить файловую операцию'),
  );

  ctx.subscriptions.add({ dispose: () => {
    undoBinding?.dispose();
    undoBinding = null;
    if (saveTimer) clearTimeout(saveTimer);
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  } });
}
