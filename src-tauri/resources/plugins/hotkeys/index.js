/**
 * Управление горячими клавишами.
 *
 * ## Задача
 *
 * Пользователь должен видеть **все** сочетания разом, менять их и понимать,
 * что занято. Раньше хоткей жил в том плагине, который его регистрировал:
 * найти его можно было только чтением кода.
 *
 * ## Как устроено
 *
 * Ядро (`KeybindingService`) — единственная точка перехвата клавиш. Плагин не
 * вешает свои `keydown`-слушатели: он читает `ctx.keybindings.list()`,
 * показывает таблицу и регистрирует **переопределения**.
 *
 * Переопределение — это не замена чужой записи, а новая привязка с более
 * высоким приоритетом. Так плагин не ломает чужую регистрацию: снятие
 * переопределения возвращает исходное сочетание.
 *
 * ## Сохранение
 *
 * Переопределения лежат в `ctx.storage`, поэтому переживают перезапуск.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

const STORAGE_KEY = 'overrides';

/** Модификаторы, которые понимает ядро. */
const MODIFIERS = ['ctrl', 'shift', 'alt', 'meta'];

/**
 * Популярные сочетания для быстрого выбора.
 *
 * Список не «правильный», а практичный: с него начинают, когда не знают,
 * что назначить.
 */
const PRESETS = [
  'Ctrl+S',
  'Ctrl+Shift+S',
  'Ctrl+X',
  'Ctrl+C',
  'Ctrl+V',
  'Ctrl+Z',
  'Ctrl+Y',
  'Ctrl+Shift+Z',
  'Ctrl+D',
  'Ctrl+F',
  'Ctrl+H',
  'Ctrl+P',
  'Ctrl+Shift+P',
  'Ctrl+W',
  'Ctrl+N',
  'Ctrl+O',
  'Ctrl+B',
  'Ctrl+J',
  'Ctrl+K',
  'Ctrl+L',
  'F2',
  'F5',
  'F12',
  'Escape',
];

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  /**
   * Переопределения: `commandId -> keys`.
   * @type {Record<string, string>}
   */
  let overrides = /** @type {any} */ (await ctx.storage.get(STORAGE_KEY, {})) ?? {};

  /** @type {Map<string, { dispose(): void }>} */
  const applied = new Map();

  /** Сохранить и применить одно переопределение. */
  async function persist() {
    await ctx.storage.set(STORAGE_KEY, overrides);
  }

  /** Снять все наши привязки: при смене набора их надо пересобрать. */
  function clearApplied() {
    for (const handle of applied.values()) handle.dispose();
    applied.clear();
  }

  /**
   * Применить переопределения.
   *
   * Сначала снимаем все прежние: иначе смена сочетания оставила бы старое
   * висеть в ядре, и клавиша срабатывала бы дважды.
   */
  function applyAll() {
    clearApplied();
    for (const [commandId, keys] of Object.entries(overrides)) {
      if (!keys) continue;
      if (!ctx.commands.has(commandId)) {
        // Команда исчезла (плагин удалили) — привязка бессмысленна.
        continue;
      }
      try {
        applied.set(
          commandId,
          ctx.keybindings.register(keys, commandId, { description: 'переопределено' }),
        );
      } catch (error) {
        ctx.log.warn(`хоткей «${keys}» для ${commandId} не применён: ${String(error)}`);
      }
    }
  }

  applyAll();

  // --- Команды -----------------------------------------------------------

  ctx.subscriptions.add(
    ctx.commands.register('hotkeys.list', () => {
      // Собираем снимок: список ядра меняется, а UI должен показать целое.
      const bindings = ctx.keybindings.list();
      return bindings.map((binding) => ({
        keys: binding.keys,
        command: binding.command,
        owner: binding.owner,
        description: binding.description ?? '',
        overridden: Object.prototype.hasOwnProperty.call(overrides, binding.command),
        preset: overrides[binding.command] ?? null,
      }));
    }, 'Хоткеи: список'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('hotkeys.set', async (input) => {
      const spec = /** @type {any} */ (input);
      if (!spec?.command || typeof spec.command !== 'string') {
        throw new Error('нужен id команды');
      }
      if (!ctx.commands.has(spec.command)) {
        throw new Error(`команда «${spec.command}» не найдена`);
      }

      const keys = typeof spec.keys === 'string' ? spec.keys.trim() : '';
      if (keys) {
        // Проверка до регистрации: иначе конфликт всплывёт исключением из
        // ядра, и пользователь не поймёт, что именно занято.
        const taken = ctx.keybindings.list().find(
          (b) => b.command !== spec.command && b.keys.toLowerCase() === keys.toLowerCase(),
        );
        if (taken && !spec.force) {
          throw new Error(`«${keys}» уже занято командой ${taken.command}`);
        }
        overrides[spec.command] = keys;
      } else {
        // Пустая строка — снять переопределение.
        delete overrides[spec.command];
      }

      await persist();
      applyAll();
      return { command: spec.command, keys: keys || null };
    }, 'Хоткеи: назначить'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('hotkeys.reset', async (input) => {
      const spec = /** @type {any} */ (input);
      if (spec?.command) delete overrides[spec.command];
      else overrides = {};
      await persist();
      applyAll();
      return Object.keys(overrides).length;
    }, 'Хоткеи: сбросить переопределения'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('hotkeys.presets', () => PRESETS, 'Хоткеи: популярные сочетания'),
  );

  // --- Модальное окно ----------------------------------------------------

  /** @type {{ element: HTMLElement; dispose(): void } | null} */
  let slot = null;
  let backdrop = /** @type {HTMLElement | null} */ (null);
  let body = /** @type {HTMLElement | null} */ (null);
  let filter = /** @type {HTMLInputElement | null} */ (null);
  let status = /** @type {HTMLElement | null} */ (null);

  /** Экранирование: id и описания команд приходят из чужих плагинов. */
  const esc = (/** @type {unknown} */ value) =>
    String(value).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
    );

  /** @param {string} text @param {'info'|'error'|'ok'} [kind] */
  function setStatus(text, kind = 'info') {
    if (!status) return;
    status.textContent = text;
    status.dataset.kind = kind;
  }

  function render() {
    if (!body || !filter) return;

    const query = filter.value.trim().toLowerCase();
    const all = ctx.keybindings.list();
    const rows = all.filter(
      (b) =>
        !query ||
        b.keys.toLowerCase().includes(query) ||
        b.command.toLowerCase().includes(query) ||
        (b.description ?? '').toLowerCase().includes(query),
    );

    if (rows.length === 0) {
      body.innerHTML = `<p class="aroma-hotkeys__empty">Сочетания не найдены.</p>`;
      return;
    }

    body.innerHTML = rows
      .map((binding) => {
        const isOverridden = Object.prototype.hasOwnProperty.call(overrides, binding.command);
        return `
          <div class="aroma-hotkeys__row" data-command="${esc(binding.command)}">
            <input class="aroma-hotkeys__keys" type="text" readonly
                   value="${esc(isOverridden ? overrides[binding.command] : binding.keys)}"
                   data-capture="${esc(binding.command)}"
                   title="Нажмите, затем введите сочетание" />
            <div class="aroma-hotkeys__info">
              <span class="aroma-hotkeys__command">${esc(binding.description || binding.command)}</span>
              <span class="aroma-hotkeys__id">${esc(binding.command)} · ${esc(binding.owner)}</span>
            </div>
            ${
              isOverridden
                ? `<button type="button" class="aroma-hotkeys__reset" data-reset="${esc(binding.command)}"
                     title="Вернуть исходное сочетание">↺</button>`
                : ''
            }
          </div>
        `;
      })
      .join('');
  }

  async function open() {
    if (backdrop) {
      render();
      return;
    }

    slot = await ctx.ui.slot('overlay', { scroll: false });

    backdrop = document.createElement('div');
    backdrop.className = 'ide-modal-backdrop';
    backdrop.dataset.danger = 'false';
    backdrop.style.pointerEvents = 'auto';

    const card = document.createElement('div');
    card.className = 'ide-modal-card aroma-hotkeys-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', 'Горячие клавиши');

    const head = document.createElement('div');
    head.className = 'ide-modal-head';
    const title = document.createElement('h2');
    title.className = 'ide-modal-title';
    title.textContent = 'Горячие клавиши';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aroma-hotkeys__close';
    closeBtn.setAttribute('aria-label', 'Закрыть');
    closeBtn.textContent = '×';
    head.append(title, closeBtn);

    const wrapper = document.createElement('div');
    wrapper.className = 'aroma-hotkeys';
    wrapper.innerHTML = `
      <div class="aroma-hotkeys__bar">
        <input type="search" placeholder="Поиск по команде или сочетанию" data-role="filter" />
        <button type="button" class="aroma-hotkeys__btn" data-action="reset-all">Сбросить всё</button>
      </div>
      <div class="aroma-hotkeys__body" data-role="body"></div>
      <footer class="aroma-hotkeys__foot" data-role="status"></footer>
    `;

    body = /** @type {HTMLElement | null} */ (wrapper.querySelector('[data-role="body"]'));
    filter = /** @type {HTMLInputElement | null} */ (wrapper.querySelector('[data-role="filter"]'));
    status = /** @type {HTMLElement | null} */ (wrapper.querySelector('[data-role="status"]'));

    card.append(head, wrapper);
    backdrop.appendChild(card);
    slot.element.appendChild(backdrop);

    closeBtn.addEventListener('click', close);
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close();
    });

    const onKey = (/** @type {KeyboardEvent} */ event) => {
      if (event.key === 'Escape' && backdrop) {
        event.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    ctx.subscriptions.add({ dispose: () => window.removeEventListener('keydown', onKey, true) });

    filter?.addEventListener('input', render);

    wrapper.addEventListener('click', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);

      if (target.closest('[data-action="reset-all"]')) {
        void ctx.commands
          .execute('hotkeys.reset', {})
          .then(() => {
            render();
            setStatus('Все переопределения сняты.', 'ok');
          })
          .catch((error) => setStatus(String(error), 'error'));
        return;
      }

      const resetId = target.closest('[data-reset]')?.getAttribute('data-reset');
      if (resetId) {
        void ctx.commands
          .execute('hotkeys.reset', { command: resetId })
          .then(() => {
            render();
            setStatus('Сочетание восстановлено.', 'ok');
          })
          .catch((error) => setStatus(String(error), 'error'));
      }
    });

    // Захват сочетания: пользователь нажимает клавишу прямо в поле.
    wrapper.addEventListener('keydown', (event) => {
      const input = /** @type {HTMLInputElement} */ (event.target);
      const command = input?.getAttribute?.('data-capture');
      if (!command) return;

      event.preventDefault();
      event.stopPropagation();

      // Escape и Backspace — снять переопределение, а не назначить их.
      if (event.key === 'Escape') {
        input.blur();
        return;
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        void ctx.commands
          .execute('hotkeys.reset', { command })
          .then(() => {
            render();
            setStatus('Сочетание восстановлено.', 'ok');
          })
          .catch((error) => setStatus(String(error), 'error'));
        return;
      }

      const parts = [];
      if (event.ctrlKey) parts.push('Ctrl');
      if (event.shiftKey) parts.push('Shift');
      if (event.altKey) parts.push('Alt');
      if (event.metaKey) parts.push('Meta');

      // Модификатор сам по себе — не сочетание: ждём основную клавишу.
      if (MODIFIERS.includes(event.key.toLowerCase())) {
        input.value = [...parts, '…'].join('+');
        return;
      }

      const key = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key;
      parts.push(key);
      const keys = parts.join('+');

      void ctx.commands
        .execute('hotkeys.set', { command, keys })
        .then(() => {
          render();
          setStatus(`Назначено: ${keys}`, 'ok');
        })
        .catch((error) => {
          setStatus(String(error), 'error');
          render();
        });
    });

    render();
    setStatus(
      `Сочетаний: ${ctx.keybindings.list().length}. Нажмите на поле и введите новое.`,
      'info',
    );
  }

  function close() {
    backdrop?.remove();
    backdrop = null;
    body = null;
    filter = null;
    status = null;
    slot?.dispose();
    slot = null;
  }

  ctx.subscriptions.add(
    ctx.commands.register('hotkeys.open', async () => {
      await open();
      return true;
    }, 'Горячие клавиши: настройки'),
  );

  ctx.subscriptions.add({ dispose: close });
}
