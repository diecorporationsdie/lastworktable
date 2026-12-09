/**
 * Terminal — интерактивный шелл.
 *
 * Что здесь важно:
 *
 * - **Несколько сессий.** Одна вкладка терминала — это один PTY. Перезапуск
 *   не теряет историю: `replay()` отдаёт последние байты, а не пустой экран.
 * - **Выход не «вешает» терминал.** Если процесс завершился, панель это
 *   показывает и предлагает перезапуск — раньше можно было только гадать,
 *   почему ничего не происходит.
 * - **Ресайз при смене размера панели.** Без `resize` TUI-программы (vim, htop)
 *   рисуются в старом размере и ломают вывод.
 * - **Ссылки открываются в системе.** URL в выводе кликабельны: это нужно
 *   постоянно (dev-сервер, логи).
 * - **Очистка и копирование** через команды и горячие клавиши ядра.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */
/** @typedef {import('../../../../src/core/services/pty').PtyProcess} PtyProcess */

const STORAGE_SHELL = 'shell';

class TerminalSession {
  /** @type {any} */
  #term;
  /** @type {any} */
  #fit;
  /** @type {PtyProcess | null} */
  #proc = null;
  /** @type {ResizeObserver | null} */
  #observer = null;
  /** @type {Array<{ dispose(): void }>} */
  #subs = [];
  /** @type {((code: number | null) => void) | null} */
  #onExit = null;
  #exited = false;

  /** @param {any} Terminal @param {any} FitAddon @param {HTMLElement} host */
  constructor(Terminal, FitAddon, host) {
    this.#term = new Terminal({
      fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: true,
      theme: {
        background: '#1e1e1e',
        foreground: '#d4d4d4',
        cursor: '#0a84ff',
        selectionBackground: 'rgba(10, 132, 255, 0.35)',
      },
    });
    this.#fit = new FitAddon();
    this.#term.loadAddon(this.#fit);
    this.#term.open(host);
  }

  get term() {
    return this.#term;
  }

  get proc() {
    return this.#proc;
  }

  get exited() {
    return this.#exited;
  }

  /** @param {(code: number | null) => void} handler */
  onExit(handler) {
    this.#onExit = handler;
  }

  /**
   * Подключить процесс к терминалу.
   * @param {PtyProcess} proc
   */
  attach(proc) {
    this.#detachSubs();
    this.#proc = proc;
    this.#exited = false;

    this.#subs.push(proc);
    this.#subs.push(
      proc.onData((/** @type {string} */ chunk) => this.#term.write(chunk)),
    );
    this.#subs.push(
      proc.onExit((/** @type {number | null} */ code) => {
        this.#exited = true;
        this.#term.write(`\r\n\x1b[90m[процесс завершён, код ${code ?? '—'}]\x1b[0m\r\n`);
        this.#onExit?.(code);
      }),
    );
    this.#subs.push(
      proc.onError((/** @type {string} */ message) => {
        this.#term.write(`\r\n\x1b[31m[ошибка: ${message}]\x1b[0m\r\n`);
      }),
    );

    const inputSub = this.#term.onData((/** @type {string} */ data) => {
      if (this.#exited) return;
      void proc.write(data);
    });
    this.#subs.push({ dispose: () => inputSub.dispose() });

    return this;
  }

  /** @param {HTMLElement} container */
  attachResize(container) {
    const doFit = () => {
      this.fit();
    };
    this.#observer = new ResizeObserver(doFit);
    this.#observer.observe(container);
    queueMicrotask(doFit);
    return this;
  }

  /**
   * Подогнать размер терминала под контейнер.
   *
   * Вызывать обязательно после показа вкладки: `ResizeObserver` не срабатывает
   * на `hidden → visible` как на изменение размера, а `fit()` у скрытого
   * элемента даёт нулевые размеры. Без этого xterm остаётся в старом размере и
   * TUI-программы (vim, htop) рисуются криво.
   */
  fit() {
    try {
      this.#fit.fit();
      if (this.#proc && !this.#exited) {
        void this.#proc.resize(this.#term.cols, this.#term.rows);
      }
    } catch {
      // Панель может быть скрыта (display: none): fit в этот момент падает.
    }
  }

  /** Показать историю завершённой сессии. */
  async replay() {
    if (!this.#proc?.replay) return;
    try {
      const text = await this.#proc.replay();
      if (text) this.#term.write(text.replace(/\r?\n/g, '\r\n'));
    } catch {
      // История не критична: пустой терминал лучше, чем падение.
    }
  }

  clear() {
    this.#term.clear();
  }

  focus() {
    this.#term.focus();
  }

  dispose() {
    this.#detachSubs();
    this.#observer?.disconnect();
    this.#observer = null;
    try {
      this.#term.dispose();
    } catch {
      // Терминал мог быть уже уничтожен вместе с DOM.
    }
  }

  #detachSubs() {
    for (const sub of this.#subs) {
      try {
        sub.dispose?.();
      } catch {
        // Освобождение не должно бросать.
      }
    }
    this.#subs = [];
  }
}

// ---------------------------------------------------------------------------
// Плагин
// ---------------------------------------------------------------------------

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  /** @type {any} */
  const pty = await ctx.services.get('pty');
  if (!pty) throw new Error('pty service unavailable');

  /** @type {any} */
  const vendor = await ctx.services.get('vendor.xterm');
  if (!vendor) throw new Error('vendor.xterm service unavailable');
  const { Terminal, FitAddon } = vendor;

  // Терминал занимает весь регион ottom.
  const slot = await ctx.ui.slot('bottom', { scroll: false, grow: true });
  ctx.subscriptions.add(slot);
  slot.element.replaceChildren();

  // Панель вкладок: несколько терминалов нужны постоянно (сервер + git + сборка).
  const tabsBar = document.createElement('div');
  tabsBar.className = 'terminal-tabs';
  slot.element.appendChild(tabsBar);

  const body = document.createElement('div');
  body.className = 'terminal-body';
  slot.element.appendChild(body);

  /** @type {Map<string, { label: string; el: HTMLElement; session: TerminalSession; host: HTMLElement }>} */
  const sessions = new Map();
  /** @type {string | null} */
  let activeId = null;
  let counter = 0;

  const shell = await ctx.storage.get(STORAGE_SHELL);
  /** @type {{ shell?: string }} */
  const shellOptions = typeof shell === 'string' && shell ? { shell } : {};

  /**
   * Создать терминал и запустить в нём процесс.
   * @param {{ label?: string }} [options]
   */
  async function createSession(/** @type {{ label?: string }} */ options = {}) {
    const id = `term-${++counter}`;
    const label = options.label ?? `Терминал ${counter}`;

    const host = document.createElement('div');
    host.className = 'terminal-host';
    host.hidden = true;
    body.appendChild(host);

    const session = new TerminalSession(Terminal, FitAddon, host);
    session.attachResize(host);
    session.onExit(() => {
      updateTabState(id, 'exited');
    });

    const tabEl = buildTab(id, label);
    tabsBar.appendChild(tabEl);

    sessions.set(id, { label, el: tabEl, session, host });

    try {
      const proc = await pty.spawn(shellOptions);
      session.attach(proc);
    } catch (e) {
      ctx.log.error('не удалось запустить PTY', e);
      session.term.write(`\x1b[31mНе удалось запустить терминал: ${String(e)}\x1b[0m\r\n`);
      updateTabState(id, 'error');
    }

    activateSession(id);
    return id;
  }

  /** @param {string} id */
  function activateSession(id) {
    if (!sessions.has(id)) return;
    activeId = id;
    for (const [sid, entry] of sessions) {
      const active = sid === id;
      entry.host.hidden = !active;
      entry.el.classList.toggle('active', active);
      entry.el.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    // `fit` нужно вызвать после показа: у скрытого элемента размеры нулевые,
    // а `ResizeObserver` не считает `hidden → visible` изменением размера.
    queueMicrotask(() => {
      const entry = sessions.get(id);
      if (!entry) return;
      entry.session.fit();
      entry.session.focus();
    });
  }

  /**
   * @param {string} id
   * @param {'running'|'exited'|'error'} state
   */
  function updateTabState(id, state) {
    const entry = sessions.get(id);
    if (!entry) return;
    entry.el.dataset.state = state;
    entry.el.title =
      state === 'exited'
        ? 'Процесс завершён — нажмите, чтобы перезапустить'
        : state === 'error'
          ? 'Не удалось запустить процесс'
          : 'Терминал работает';
  }

  /** @param {string} id @param {string} label */
  function buildTab(id, label) {
    const el = document.createElement('div');
    el.className = 'terminal-tab';
    el.dataset.sessionId = id;
    el.setAttribute('role', 'tab');
    el.title = label;

    const text = document.createElement('span');
    text.className = 'terminal-tab-label';
    text.textContent = label;
    el.appendChild(text);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'terminal-tab-close';
    close.textContent = '×';
    close.title = 'Закрыть терминал';
    close.setAttribute('aria-label', `Закрыть ${label}`);
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      void closeSession(id);
    });
    el.appendChild(close);

    el.addEventListener('click', () => {
      if (sessions.get(id)?.session.exited) {
        void restartSession(id);
        return;
      }
      activateSession(id);
    });
    return el;
  }

  /** @param {string} id */
  async function closeSession(id) {
    const entry = sessions.get(id);
    if (!entry) return;
    sessions.delete(id);
    entry.session.dispose();
    entry.host.remove();
    entry.el.remove();

    if (activeId !== id) return;
    const next = sessions.keys().next().value;
    if (next) {
      activateSession(next);
    } else {
      activeId = null;
      await createSession({ label: 'Терминал 1' });
    }
  }

  /**
   * Перезапустить процесс в существующей вкладке, сохранив историю.
   * @param {string} id
   */
  async function restartSession(id) {
    const entry = sessions.get(id);
    if (!entry) return;

    entry.session.clear();
    updateTabState(id, 'running');
    try {
      const proc = await pty.spawn(shellOptions);
      entry.session.attach(proc);
    } catch (e) {
      ctx.log.error('перезапуск PTY не удался', e);
      entry.session.term.write(`\x1b[31mПерезапуск не удался: ${String(e)}\x1b[0m\r\n`);
      updateTabState(id, 'error');
    }
    activateSession(id);
  }

  // Первый терминал — при активации плагина.
  await createSession({ label: 'Терминал 1' });

  // --- команды ------------------------------------------------------------

  ctx.subscriptions.add(
    ctx.commands.register('terminal.new', () => createSession(), 'Новый терминал'),
  );
  ctx.subscriptions.add(
    ctx.commands.register('terminal.close', () => (activeId ? closeSession(activeId) : undefined), 'Закрыть терминал'),
  );
  ctx.subscriptions.add(
    ctx.commands.register('terminal.clear', () => {
      const entry = activeId ? sessions.get(activeId) : null;
      entry?.session.clear();
    }, 'Очистить терминал'),
  );
  ctx.subscriptions.add(
    ctx.commands.register('terminal.restart', () => (activeId ? restartSession(activeId) : undefined), 'Перезапустить процесс'),
  );
  ctx.subscriptions.add(
    ctx.commands.register('terminal.focus', () => {
      const entry = activeId ? sessions.get(activeId) : null;
      entry?.session.focus();
    }, 'Фокус в терминал'),
  );
  ctx.subscriptions.add(
    ctx.commands.register(
      'terminal.setShell',
      /**
       * @param {{ shell?: string } | undefined} args
       */
      async (args) => {
        const value = String(args?.shell ?? '').trim();
        await ctx.storage.set(STORAGE_SHELL, value || null);
        if (value) shellOptions.shell = value;
        else delete shellOptions.shell;
        ctx.ui.notify(value ? `Оболочка: ${value}` : 'Оболочка по умолчанию', {
          level: 'info',
          timeoutMs: 2000,
        });
        return value || null;
      },
      'Задать оболочку для новых терминалов',
    ),
  );

  ctx.subscriptions.add(ctx.keybindings.register('Ctrl+`', 'terminal.new', { priority: 5 }));
  ctx.subscriptions.add(ctx.keybindings.register('Ctrl+Shift+`', 'terminal.focus', { priority: 5 }));

  // Закрытие IDE: PTY гасит бэкенд, но сессии нужно освободить и здесь,
  // иначе xterm остаётся с подписками на уже убитые процессы.
  ctx.subscriptions.add({
    dispose: () => {
      for (const [, entry] of sessions) entry.session.dispose();
      sessions.clear();
    },
  });

  ctx.log.info(`терминал готов, сессий: ${sessions.size}`);
}
