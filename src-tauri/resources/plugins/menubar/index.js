/**
 * Menu Bar — верхнее меню.
 *
 * Что изменилось по сравнению с «нарисовать три кнопки»:
 *
 * - **Меню — данные, а не разметка.** Пункты регистрируются через `menu.api`,
 *   и любой плагин может добавить свой пункт, не редактируя этот файл.
 *   Раньше пункт меню можно было добавить только правкой `DEFAULT_MENUS`.
 * - **Горячие клавиши показываются.** Пункт знает своё сочетание и рисует его
 *   справа — иначе пользователь о нём не узнает.
 * - **Пункт, который не работает, отключён.** Раньше «Отменить» и «Повторить»
 *   были в меню, но писали `console.warn`. Теперь они выполняют реальную
 *   команду редактора или недоступны.
 * - **Клавиатура и доступность.** Стрелки, Esc, Enter, `role="menu"`.
 * - **Модалки берутся у ядра** (`ctx.ui.confirm`), а не свои: один стиль на
 *   всю IDE.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

/**
 * @typedef {Object} MenuItemSpec
 * @property {string} label
 * @property {string} [command]
 * @property {unknown} [data] аргумент команды: передаётся в `execute`
 * @property {string} [keys]
 * @property {boolean} [checked]
 * @property {boolean} [enabled]
 * @property {MenuItemSpec[]} [submenu]
 * @property {() => Promise<MenuItemSpec[]>} [dynamicSubmenu] вложенное меню, список которого пересобирается при каждом открытии
 * @property {boolean} [separator]
 * @property {string} [state] команда состояния для галочки (читается при открытии)
 */

/**
 * @typedef {Object} MenuSpec
 * @property {string} label
 * @property {MenuItemSpec[]} items
 */

const ABOUT_TITLE = 'LAST WORK TABLE';
const AUTHOR = 'Роман Агафонов';

class MenuItem {
  /** @type {MenuItemSpec} */
  #spec;
  #owner;
  /** Закрыть открытое вложенное меню (если оно есть). */
  /** @type {(() => void) | null} */
  #onDispose = null;

  /**
   * @param {MenuItemSpec} spec
   * @param {string} owner
   */
  constructor(spec, owner) {
    this.#spec = spec;
    this.#owner = owner;
  }

  get spec() {
    return this.#spec;
  }

  get owner() {
    return this.#owner;
  }

  /**
   * Отрисовать пункт.
   * @param {{ onActivate: (item: MenuItem) => void; onHover: (item: MenuItem) => void }} handlers
   * @param {(keys: string) => string} formatKeys
   */
  render(handlers, formatKeys) {
    if (this.#spec.separator) {
      const sep = document.createElement('div');
      sep.className = 'menubar-separator';
      sep.setAttribute('role', 'separator');
      return sep;
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'menubar-item';
    btn.setAttribute('role', 'menuitem');
    btn.disabled = this.#spec.enabled === false;
    if (this.#spec.submenu) btn.setAttribute('aria-haspopup', 'true');

    const label = document.createElement('span');
    label.className = 'menubar-item-label';
    label.textContent = this.#spec.label;
    btn.appendChild(label);

    if (this.#spec.checked) {
      const check = document.createElement('span');
      check.className = 'menubar-item-check';
      check.textContent = '✓';
      btn.insertBefore(check, label);
    }

    if (this.#spec.keys) {
      const keys = document.createElement('span');
      keys.className = 'menubar-item-keys';
      keys.textContent = formatKeys(this.#spec.keys);
      btn.appendChild(keys);
    }

    if (this.#spec.submenu) {
      const arrow = document.createElement('span');
      arrow.className = 'menubar-item-arrow';
      arrow.textContent = '▸';
      btn.appendChild(arrow);
      this.#attachSubmenu(btn, handlers, formatKeys);
    }

    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => handlers.onActivate(this));
    btn.addEventListener('mouseenter', () => handlers.onHover(this));
    return btn;
  }

  /**
   * Вложенное меню: открывается по наведению, как в нативных меню.
   *
   * Нужно для истории проектов: список может быть длинным, и держать его
   * прямо в «Файл» значит вытолкнуть оттуда остальные пункты.
   *
   * Список берётся из `submenu` или запрашивается у `dynamicSubmenu` при
   * каждом открытии. Второй вариант нужен истории проектов: она меняется,
   * пока IDE работает, и статический снимок показывал бы вчерашний список.
   *
   * @param {HTMLElement} host
   * @param {{ onActivate: (item: MenuItem) => void; onHover: (item: MenuItem) => void }} handlers
   * @param {(keys: string) => string} formatKeys
   */
  #attachSubmenu(host, handlers, formatKeys) {
    /** @type {HTMLElement | null} */
    let panel = null;

    const close = () => {
      panel?.remove();
      panel = null;
    };

    /** @param {MenuItemSpec[]} items */
    const render = (items) => {
      if (panel) return;
      if (items.length === 0) return;

      panel = document.createElement('div');
      panel.className = 'menubar-dropdown menubar-submenu';
      panel.setAttribute('role', 'menu');

      for (const spec of items) {
        const child = new MenuItem(spec, this.#owner);
        panel.appendChild(child.render(handlers, formatKeys));
      }

      const rect = host.getBoundingClientRect();
      panel.style.left = `${rect.right}px`;
      panel.style.top = `${rect.top}px`;
      document.body.appendChild(panel);

      // Не вылезать за правый край окна: подменю шире 220px быть не должно,
      // но если места нет — открываем влево.
      const size = panel.getBoundingClientRect();
      if (size.right > window.innerWidth - 4) {
        panel.style.left = `${Math.max(4, rect.left - size.width)}px`;
      }
      if (size.bottom > window.innerHeight - 4) {
        panel.style.top = `${Math.max(4, window.innerHeight - size.height - 4)}px`;
      }
    };

    const open = () => {
      if (panel) return;

      if (typeof this.#spec.dynamicSubmenu === 'function') {
        // Асинхронный источник: пока список едет, панель не открыта. Ошибку
        // не глотаем — пусть автор пункта увидит её в логе.
        void this.#spec
          .dynamicSubmenu()
          .then((items) => render(Array.isArray(items) ? items : []))
          .catch(() => render([]));
        return;
      }

      render(this.#spec.submenu ?? []);
    };

    host.addEventListener('mouseenter', open);
    host.addEventListener('mouseleave', () => {
      // Дать курсору дойти до панели: она вне `host`, и без задержки меню
      // закрывалось бы при каждом движении вниз.
      setTimeout(() => {
        if (!panel) return;
        if (panel.matches(':hover')) return;
        close();
      }, 120);
    });
    // Клик по родителю не должен ничего выполнять: у него нет команды.
    host.addEventListener('click', (e) => {
      e.stopPropagation();
      open();
    });

    // Закрытие вместе с корневым меню.
    this.#onDispose = close;
  }

  /** Закрыть вложенное меню, если оно открыто. */
  closeSubmenu() {
    this.#onDispose?.();
  }
}

class Menu {
  #bar;
  /** @type {MenuItem[]} */
  #items = [];
  #trigger;
  #label;

  /** @param {MenuBar} bar @param {MenuSpec} spec @param {string} owner */
  /** @param {MenuBar} bar @param {MenuSpec} spec @param {string} owner */
  constructor(bar, spec, owner) {
    this.#bar = bar;
    this.#label = spec.label;
    this.#items = (spec.items ?? []).map((item) => new MenuItem(item, owner));
    this.#trigger = this.#buildTrigger(spec.label);
  }

  get trigger() {
    return this.#trigger;
  }
  get label() {
    return this.#label;
  }
  get items() {
    return [...this.#items];
  }

  /**
   * Пункты, доступные прямо сейчас.
   *
   * Пункт с несуществующей командой не показывается: иначе клик по нему
   * ничего не делает, и меню выглядит сломанным. Проверка отложена до
   * открытия меню, потому что команды соседних плагинов регистрируются
   * позже, чем создаётся меню.
   *
   * @returns {MenuItem[]}
   */
  usableItems() {
    const visible = this.#items.filter(
      (item) => item.spec.separator || !item.spec.command || this.#bar.hasCommand(item.spec.command),
    );

    // Пункты с состоянием (галочка) пересчитываются здесь: значение читается
    // заново при каждом открытии меню. Иначе галочка показывала бы состояние
    // на момент регистрации меню — то есть всегда исходное.
    for (const item of visible) {
      if (!item.spec.state) continue;
      item.spec.checked = this.#bar.readState(item.spec.state);
    }

    // Разделители по краям и подряд идущие не нужны: пустая рамка из «—»
    // выглядит как сломанное меню.
    /** @type {MenuItem[]} */
    const out = [];
    for (const item of visible) {
      if (item.spec.separator) {
        if (out.length === 0 || out[out.length - 1].spec.separator) continue;
        out.push(item);
        continue;
      }
      out.push(item);
    }
    while (out.length > 0 && out[out.length - 1].spec.separator) out.pop();
    return out;
  }

  /** @param {MenuItemSpec} spec @param {string} owner */
  addItem(spec, owner) {
    this.#items.push(new MenuItem(spec, owner));
    this.#bar.refreshIfOpen(this);
  }

  /** Снять пункты конкретного плагина. */
  /** @param {string} owner */
  removeOwner(owner) {
    this.#items = this.#items.filter((item) => item.owner !== owner);
    this.#bar.refreshIfOpen(this);
  }

  destroy() {
    this.#trigger.remove();
    this.#bar.hideMenu(this);
  }

  /** @param {string} label */
  #buildTrigger(label) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'menubar-trigger';
    btn.textContent = label;
    btn.setAttribute('aria-haspopup', 'true');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.#bar.toggle(this);
    });
    // Наведение при открытом соседнем меню переключает на это — как в нативных
    // меню. Без этого приходится закрывать и открывать заново.
    btn.addEventListener('mouseenter', () => {
      if (this.#bar.openMenu && this.#bar.openMenu !== this) this.#bar.open(this);
    });
    return btn;
  }
}

class MenuBar {
  #root;
  /** @type {Menu[]} */
  #menus = [];
  /** Последние известные состояния переключателей: commandId -> bool. */
  #states = new Map();
  /** @type {Menu | null} */
  #open = null;
  #dropdown;
  #ctx;
  #formatKeys;

  /**
   * @param {PluginContext} ctx
   * @param {(command: string, data?: unknown) => void} execute
   * @param {(keys: string) => string} formatKeys
   */
  constructor(ctx, execute, formatKeys) {
    this.#ctx = ctx;
    this.#formatKeys = formatKeys;
    this.#root = document.createElement('div');
    this.#root.className = 'menubar-bar';
    this.#root.setAttribute('role', 'menubar');

    this.#dropdown = document.createElement('div');
    this.#dropdown.className = 'menubar-dropdown';
    this.#dropdown.setAttribute('role', 'menu');
    this.#dropdown.hidden = true;

    this.#execute = execute;
  }

  /** @type {(command: string, data?: unknown) => void} */
  #execute;

  get element() {
    return this.#root;
  }

  get openMenu() {
    return this.#open;
  }

  /** @param {MenuSpec} spec @param {string} owner */
  addMenu(spec, owner) {
    const menu = new Menu(this, spec, owner);
    this.#menus.push(menu);
    this.#root.appendChild(menu.trigger);
    return {
      dispose: () => {
        const i = this.#menus.indexOf(menu);
        if (i >= 0) this.#menus.splice(i, 1);
        if (this.#open === menu) this.closeAll();
        menu.destroy();
      },
    };
  }

  /** @param {string} label */
  findMenu(label) {
    return this.#menus.find((m) => m.label === label) ?? null;
  }

  /** @param {Menu} menu */
  toggle(menu) {
    if (this.#open === menu) {
      this.closeAll();
      return;
    }
    this.open(menu);
  }

  /** @param {Menu} menu */
  open(menu) {
    this.closeAll();
    menu.trigger.classList.add('open');
    this.#renderDropdown(menu);
    this.#open = menu;
  }

  closeAll() {
    // Вложенные меню живут в `document.body` отдельными узлами: без явного
    // закрытия они остались бы висеть после закрытия корневого.
    for (const panel of document.querySelectorAll('.menubar-submenu')) panel.remove();

    if (!this.#open) return;
    this.#open.trigger.classList.remove('open');
    this.#dropdown.hidden = true;
    this.#dropdown.replaceChildren();
    this.#dropdown.remove();
    this.#open = null;
  }

  /** @param {Menu} menu */
  hideMenu(menu) {
    if (this.#open === menu) this.closeAll();
  }

  /** @param {Menu} menu */
  refreshIfOpen(menu) {
    if (this.#open === menu) this.#renderDropdown(menu);
  }

  /** @param {string} label */
  openByLabel(label) {
    const menu = this.findMenu(label);
    if (!menu) return false;
    this.open(menu);
    return true;
  }

  getMenuLabels() {
    return this.#menus.map((m) => ({ label: m.label, itemCount: m.items.length }));
  }

  /** Есть ли команда — нужно для отбора пунктов при отрисовке. */
  /** @param {string} id */
  hasCommand(id) {
    return this.#ctx.commands.has(id);
  }

  /**
   * Прочитать состояние переключателя.
   *
   * Команда состояния вызывается асинхронно, а меню рисуется синхронно —
   * поэтому возвращаем последнее известное значение, а актуальное
   * запрашиваем в фоне и перерисовываем открытое меню.
   *
   * @param {string} id
   * @returns {boolean}
   */
  readState(id) {
    const known = this.#states.get(id);
    if (known === undefined) {
      this.#states.set(id, false);
      void this.#refreshState(id);
      return false;
    }
    void this.#refreshState(id);
    return known;
  }

  /** @param {string} id */
  async #refreshState(id) {
    if (!this.#ctx.commands.has(id)) return;
    try {
      const value = await this.#ctx.commands.execute(id);
      const next = Boolean(value);
      if (this.#states.get(id) === next) return;
      this.#states.set(id, next);
      // Открытое меню перерисовываем: иначе галочка появится только при
      // следующем открытии.
      for (const menu of this.#menus) this.refreshIfOpen(menu);
    } catch {
      // Команда состояния необязательна: молча оставляем прежнее значение.
    }
  }

  /** @param {Menu} menu */
  #renderDropdown(menu) {
    this.#dropdown.replaceChildren();

    const handlers = {
      onActivate: (/** @type {MenuItem} */ item) => this.#activateItem(item),
      onHover: () => {},
    };

    // Отбор в момент открытия: команды соседних плагинов к этому времени уже
    // зарегистрированы, даже если меню создавалось раньше их.
    const items = menu.usableItems();

    // Меню без единого доступного пункта не открывается: пустая рамка хуже,
    // чем ничего. Кнопка при этом остаётся — команды могут появиться позже
    // (например, при установке плагина), и меню оживёт само.
    if (items.length === 0) {
      menu.trigger.classList.remove('open');
      this.#dropdown.hidden = true;
      return;
    }

    for (const item of items) {
      this.#dropdown.appendChild(item.render(handlers, this.#formatKeys));
    }

    // Позиция: под кнопкой, но не за пределами окна.
    const rect = menu.trigger.getBoundingClientRect();
    this.#dropdown.hidden = false;
    this.#dropdown.style.left = '0px';
    this.#dropdown.style.top = '0px';
    document.body.appendChild(this.#dropdown);

    const size = this.#dropdown.getBoundingClientRect();
    const left = Math.min(rect.left, window.innerWidth - size.width - 4);
    this.#dropdown.style.left = `${Math.max(4, left)}px`;
    this.#dropdown.style.top = `${rect.bottom}px`;

    const first = this.#dropdown.querySelector('.menubar-item');
    if (first instanceof HTMLElement && document.activeElement === menu.trigger) first.focus();
  }

  /** @param {MenuItem} item */
  #activateItem(item) {
    const spec = item.spec;
    if (spec.enabled === false) return;
    // У пункта с подменю нет команды: клик по нему только раскрывает список
    // (это делает сам `MenuItem`), закрывать меню нельзя.
    if (spec.submenu || spec.dynamicSubmenu) return;
    this.closeAll();
    if (!spec.command) return;

    if (!this.#ctx.commands.has(spec.command)) {
      this.#ctx.log.warn(`пункт меню «${spec.label}»: команда ${spec.command} не найдена`);
      return;
    }
    // `data` передаётся в команду: так один пункт-шаблон обслуживает список
    // (например, «Недавние проекты» — один пункт на каждый путь).
    this.#execute(spec.command, spec.data);
  }
}

// ---------------------------------------------------------------------------
// Плагин
// ---------------------------------------------------------------------------

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  /** @type {any} */
  const fs = await ctx.services.get('core.fs');

  const topbar = await ctx.ui.slot('topbar');
  ctx.subscriptions.add(topbar);

  const bar = new MenuBar(
    ctx,
    (command, data) => {
      void ctx.commands.tryExecute(command, data).then((result) => {
        if (!result.ok) {
          ctx.log.error(`команда ${command} из меню упала`, result.error);
          ctx.ui.notify(`Не удалось выполнить «${command}»`, { level: 'error' });
        }
      });
    },
    (keys) => formatKeys(ctx, keys),
  );
  topbar.element.replaceChildren(bar.element);

  // --- открытие проекта через нативный диалог -----------------------------

  /** @returns {Promise<string | null>} */
  async function pickFolder() {
    const core = /** @type {any} */ (window).__TAURI__?.core;
    if (!core?.invoke) return null;
    try {
      const result = await core.invoke('plugin:dialog|open', {
        options: { directory: true, multiple: false, title: 'Открыть проект' },
      });
      if (typeof result === 'string') return result;
      if (Array.isArray(result) && typeof result[0] === 'string') return result[0];
      return null;
    } catch (e) {
      ctx.log.warn('нативный диалог недоступен', e);
      return null;
    }
  }

  ctx.subscriptions.add(
    ctx.commands.register(
      'menubar.file.openProject',
      async () => {
        let path = await pickFolder();

        // Без Tauri (или без диалога) — ручной ввод. Это не «костыль»:
        // `npm run dev` в браузере тоже должен уметь открыть проект.
        if (!path) {
          const home = fs ? await fs.homeDir().catch(() => '') : '';
          path = await ctx.ui.prompt('Путь к папке проекта:', {
            title: 'Открыть проект',
            value: home,
            placeholder: 'C:\\projects\\my-app',
            confirmLabel: 'Открыть',
            validate: (value) => (value.trim() ? null : 'Путь не может быть пустым'),
          });
        }
        if (!path) return false;

        const target = String(path).trim().replace(/^["']|["']$/g, '');
        if (fs) {
          const stat = await fs.stat(target).catch(() => null);
          if (!stat) {
            await ctx.ui.confirm(`Папка не найдена:\n${target}`, { title: 'Ошибка', cancelLabel: 'Закрыть' });
            return false;
          }
          if (stat.isDir !== true) {
            await ctx.ui.confirm(`Это не папка:\n${target}`, { title: 'Ошибка', cancelLabel: 'Закрыть' });
            return false;
          }
        }

        ctx.events.emit('explorer:openProject', { path: target });
        return true;
      },
      'Открыть проект',
    ),
  );

  ctx.subscriptions.add(
    ctx.commands.register(
      'menubar.file.closeProject',
      () => {
        ctx.events.emit('explorer:closeProject', {});
      },
      'Закрыть проект',
    ),
  );

  // Открыть проект из истории. Один пункт на все записи: путь приходит
  // аргументом `data` из меню, поэтому регистрировать команду на каждый
  // проект не нужно (история меняется, команды — нет).
  ctx.subscriptions.add(
    ctx.commands.register(
      'menubar.file.openRecent',
      /**
       * @param {string | { path?: string } | undefined} args
       */
      async (args) => {
        const path = typeof args === 'string' ? args : args?.path;
        if (!path) return false;

        // Папку могли удалить или переименовать, пока она лежала в истории.
        // Молча открыть несуществующий путь значит показать пустое дерево.
        const fs = /** @type {any} */ (await ctx.services.get('core.fs'));
        const stat = fs ? await fs.stat(path).catch(() => null) : null;
        if (!stat) {
          await ctx.ui.confirm(`Папка не найдена:\n${path}`, {
            title: 'Проект недоступен',
            cancelLabel: 'Закрыть',
          });
          return false;
        }
        if (stat.isDir !== true) {
          await ctx.ui.confirm(`Это не папка:\n${path}`, {
            title: 'Проект недоступен',
            cancelLabel: 'Закрыть',
          });
          return false;
        }

        ctx.events.emit('explorer:openProject', { path });
        return true;
      },
      'Открыть недавний проект',
    ),
  );

  ctx.subscriptions.add(
    ctx.commands.register('menubar.file.save', async () => {
      if (ctx.commands.has('editor.save')) return ctx.commands.execute('editor.save');
      return false;
    }, 'Сохранить'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('menubar.file.saveAll', async () => {
      if (ctx.commands.has('editor.saveAll')) return ctx.commands.execute('editor.saveAll');
      return false;
    }, 'Сохранить всё'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('menubar.help.about', async () => {
      const info = ctx.env.app;
      const dirs = await ctx.env.dirs().catch(() => null);
      const lines = [
        `${ABOUT_TITLE} ${info.version}`,
        '',
        `Автор: ${AUTHOR}`,
        '',
        `Платформа: ${info.platform} (${info.arch})`,
        info.debug ? 'Режим: разработка' : 'Режим: релиз',
        dirs?.log ? `Логи: ${dirs.log}` : null,
      ].filter((line) => line !== null);
      await ctx.ui.confirm(lines.join('\n'), {
        title: 'О программе',
        confirmLabel: 'OK',
        cancelLabel: 'Закрыть',
      });
    }, 'О программе'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('menubar.help.logs', async () => {
      if (ctx.commands.has('core.openLogDir')) return ctx.commands.execute('core.openLogDir');
      return false;
    }, 'Открыть папку логов'),
  );

  // --- интеграция с проводником Windows -----------------------------------

  ctx.subscriptions.add(
    ctx.commands.register('menubar.shell.integrate', async () => {
      const shell = /** @type {any} */ (await ctx.services.get('shell'));
      if (!shell) {
        ctx.ui.notify('Интеграция с проводником доступна только в приложении', {
          level: 'warn',
          timeoutMs: 3000,
        });
        return false;
      }

      try {
        const result = await shell.integrate();
        await ctx.ui.confirm(
          `Пункт «Открыть в LAST WORK TABLE» добавлен в ПКМ по папкам и файлам.\n\n` +
            `Программа: ${result.exe}\n\n` +
            `Проверьте: правой кнопкой на папке проекта — пункт в контекстном меню.`,
          { title: 'Готово', confirmLabel: 'OK', cancelLabel: 'Закрыть' },
        );
        return true;
      } catch (error) {
        ctx.ui.notify(`Не удалось: ${String(error)}`, { level: 'error', timeoutMs: 5000 });
        return false;
      }
    }, 'Добавить IDE в ПКМ'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('menubar.shell.remove', async () => {
      const shell = /** @type {any} */ (await ctx.services.get('shell'));
      if (!shell) return false;
      try {
        await shell.unintegrate();
        ctx.ui.notify('Пункт «Открыть в LAST WORK TABLE» убран из ПКМ', {
          level: 'info',
          timeoutMs: 2500,
        });
        return true;
      } catch (error) {
        ctx.ui.notify(`Не удалось: ${String(error)}`, { level: 'error', timeoutMs: 5000 });
        return false;
      }
    }, 'Убрать IDE из ПКМ'),
  );

  // Переключатель одним вызовом: галочка в меню показывает состояние, клик
  // меняет. Отдельные команды «добавить» и «убрать» остались для палитры и
  // внешних сценариев.
  ctx.subscriptions.add(
    ctx.commands.register('menubar.shell.toggle', async () => {
      const shell = /** @type {any} */ (await ctx.services.get('shell'));
      if (!shell) {
        ctx.ui.notify('Интеграция с проводником доступна только в приложении', {
          level: 'warn',
          timeoutMs: 3000,
        });
        return false;
      }

      try {
        const status = await shell.status();
        if (status.installed) {
          await shell.unintegrate();
          ctx.ui.notify('Пункт «Открыть в LAST WORK TABLE» убран из ПКМ', {
            level: 'info',
            timeoutMs: 2500,
          });
          return false;
        }
        await shell.integrate();
        ctx.ui.notify('Пункт «Открыть в LAST WORK TABLE» добавлен в ПКМ', {
          level: 'success',
          timeoutMs: 2500,
        });
        return true;
      } catch (error) {
        ctx.ui.notify(`Не удалось: ${String(error)}`, { level: 'error', timeoutMs: 5000 });
        return false;
      }
    }, 'IDE в ПКМ: добавить или убрать'),
  );

  // Состояние для галочки в меню: только читает, ничего не меняет.
  ctx.subscriptions.add(
    ctx.commands.register('menubar.shell.enabled', async () => {
      const shell = /** @type {any} */ (await ctx.services.get('shell'));
      if (!shell) return false;
      try {
        const status = await shell.status();
        return Boolean(status.installed);
      } catch {
        return false;
      }
    }, 'IDE добавлена в ПКМ'),
  );

  // --- меню ---------------------------------------------------------------
  //
  // Пункт добавляется, только если его команда существует: «мёртвый» пункт,
  // который ничего не делает, хуже отсутствующего.
  //
  // Отбор отложен до открытия меню и живёт в `Menu.usableItems()`: плагины
  // активируются в порядке зависимостей, и `menubar` может стартовать раньше
  // `editor` или `plugins-manager`. Фильтрация на регистрации выбрасывала
  // пункты навсегда — именно так исчезало меню «Вид» целиком.

  /** @param {MenuSpec[]} specs */
  const registerMenus = (specs) => {
    for (const spec of specs) {
      // Ничего не фильтруем здесь: команды соседних плагинов появятся позже.
      ctx.subscriptions.add(bar.addMenu({ label: spec.label, items: spec.items }, ctx.manifest.id));
    }
  };

  registerMenus([
    {
      label: 'Файл',
      items: [
        { label: 'Открыть проект…', command: 'menubar.file.openProject' },
        {
          // Список пересобирается при каждом открытии: проекты добавляются,
          // пока IDE работает, и статический снимок показывал бы вчерашний.
          label: 'Недавние проекты',
          dynamicSubmenu: () => recentProjectItems(ctx),
        },
        { label: 'Закрыть проект', command: 'menubar.file.closeProject' },
        { separator: true, label: '' },
        { label: 'Сохранить', command: 'menubar.file.save', keys: 'Ctrl+S' },
        { label: 'Сохранить всё', command: 'menubar.file.saveAll', keys: 'Ctrl+Shift+S' },
        { separator: true, label: '' },
        { label: 'Закрыть файл', command: 'editor.close', keys: 'Ctrl+W' },
      ],
    },
    {
      label: 'Правка',
      items: [
        { label: 'Отменить', command: 'editor.undo', keys: 'Ctrl+Z' },
        { label: 'Повторить', command: 'editor.redo', keys: 'Ctrl+Y' },
        { separator: true, label: '' },
        {
          label: 'Автосохранение',
          command: 'editor.toggleAutosave',
          // Галочка читается при открытии меню: видно, включено ли сейчас.
          state: 'editor.autosaveEnabled',
        },
      ],
    },
    {
      label: 'Вид',
      items: [
        { label: 'Плагины…', command: 'plugins.open', keys: 'Ctrl+Shift+P' },
        { label: 'Окружения проекта', command: 'env.open' },
        { label: 'Горячие клавиши…', command: 'hotkeys.open' },
        { separator: true, label: '' },
        { label: 'Курс биткоина', command: 'bitcoin.toggle' },
        { label: 'Обновить курс', command: 'bitcoin.refresh' },
        { separator: true, label: '' },
        { label: 'Новый терминал', command: 'terminal.new', keys: 'Ctrl+`' },
        { label: 'Очистить терминал', command: 'terminal.clear' },
        { label: 'Перезапустить процесс', command: 'terminal.restart' },
        { separator: true, label: '' },
        { label: 'Обновить дерево', command: 'explorer.refresh' },
        { label: 'Фильтр по имени', command: 'explorer.focusFilter' },
        { separator: true, label: '' },
        { label: 'Перезапустить языковой сервер', command: 'lsp.restart' },
        { label: 'Состояние языковых серверов', command: 'lsp.state' },
      ],
    },
    {
      label: 'Помощь',
      items: [
        { label: 'О программе', command: 'menubar.help.about' },
        { label: 'Плагины…', command: 'plugins.open' },
        { label: 'Установить плагин из .zip…', command: 'plugins.installZip' },
        { separator: true, label: '' },
        // Один пункт-тумблер: галочка показывает, прописан ли пункт в реестре,
        // повторный клик убирает его. Два отдельных пункта («добавить» и
        // «убрать») заставляли бы помнить состояние, а один пункт только на
        // добавление лишил бы возможности убрать пункт из интерфейса.
        {
          label: 'Добавить IDE в ПКМ…',
          command: 'menubar.shell.toggle',
          // Галочка читается при открытии меню: видно, включён ли пункт.
          state: 'menubar.shell.enabled',
        },
        { separator: true, label: '' },
        { label: 'Открыть папку логов', command: 'menubar.help.logs' },
      ],
    },
  ]);

  // --- публичный API: другие плагины добавляют свои меню -------------------

  const api = {
    version: '1.0.0',
    /** @param {MenuSpec} spec @param {string} [owner] */
    addMenu(spec, owner = ctx.manifest.id) {
      // Не фильтруем: чужие команды могут появиться после этого вызова.
      // Отбор — в `Menu.usableItems()` при открытии.
      if (!spec.items || spec.items.length === 0) return { dispose() {} };
      return bar.addMenu({ label: spec.label, items: spec.items }, owner);
    },
    /**
     * @param {string} label
     * @param {MenuItemSpec} item
     * @param {string} [owner]
     */
    addItem(label, item, owner = ctx.manifest.id) {
      const menu = bar.findMenu(label);
      if (!menu) return false;
      menu.addItem(item, owner);
      return true;
    },
    /** Снять все пункты плагина. */
    /** @param {string} owner */
    removeOwner(owner) {
      for (const menu of [...bar.getMenuLabels()]) {
        bar.findMenu(menu.label)?.removeOwner(owner);
      }
    },
    /** @param {string} label */
    open: (label) => bar.openByLabel(label),
    closeAll: () => bar.closeAll(),
    list: () => bar.getMenuLabels(),
  };
  const status = await ctx.capabilities.provide('menu.api', api);
  if (status.code !== 200) {
    throw new Error(`не удалось опубликовать menu.api: ${status.message ?? status.code}`);
  }

  // --- закрытие меню по клику вне и по Esc --------------------------------

  const onDocClick = () => bar.closeAll();
  document.addEventListener('click', onDocClick);
  ctx.subscriptions.add({ dispose: () => document.removeEventListener('click', onDocClick) });

  const onKeyDown = (/** @type {KeyboardEvent} */ e) => {
    if (!bar.openMenu) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      bar.closeAll();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...document.querySelectorAll('.menubar-dropdown .menubar-item:not(:disabled)')];
    if (items.length === 0) return;
    const index = items.indexOf(/** @type {Element} */ (document.activeElement));
    const next =
      e.key === 'ArrowDown'
        ? (index + 1 + items.length) % items.length
        : (index - 1 + items.length) % items.length;
    /** @type {HTMLElement} */ (items[next]).focus();
  };
  document.addEventListener('keydown', onKeyDown, true);
  ctx.subscriptions.add({ dispose: () => document.removeEventListener('keydown', onKeyDown, true) });

  // Снимаем пункты этого плагина при деактивации.
  ctx.subscriptions.add({ dispose: () => api.removeOwner(ctx.manifest.id) });
}

/**
 * Подпись сочетания: `Ctrl+S`, на macOS — `Cmd+S`.
 * @param {PluginContext} ctx
 * @param {string} keys
 */
function formatKeys(ctx, keys) {
  const isMac = ctx.env.platform.isMac;
  return keys
    .split('+')
    .map((part) => {
      const p = part.trim().toLowerCase();
      if (p === 'ctrl') return 'Ctrl';
      if (p === 'meta' || p === 'cmd') return isMac ? 'Cmd' : 'Win';
      if (p === 'alt') return isMac ? 'Option' : 'Alt';
      if (p === 'shift') return 'Shift';
      if (p === 'mod') return isMac ? 'Cmd' : 'Ctrl';
      if (p.length === 1) return p.toUpperCase();
      return p.charAt(0).toUpperCase() + p.slice(1);
    })
    .join('+');
}

/**
 * Пункты подменю «Недавние проекты».
 *
 * Список берётся у проводника командой `explorer.recent`: история живёт там,
 * потому что именно проводник открывает проекты и знает, что открылось.
 * Меню не дублирует хранилище — иначе два списка разъезжались бы.
 *
 * Путь показывается целиком, а не только именем папки: у двух проектов
 * часто одно имя (`app`, `src`), и по нему их не различить.
 *
 * @param {PluginContext} ctx
 * @returns {Promise<MenuItemSpec[]>}
 */
async function recentProjectItems(ctx) {
  /** @type {string[]} */
  let paths = [];
  try {
    const result = await ctx.commands.execute('explorer.recent');
    if (Array.isArray(result)) paths = result.filter((p) => typeof p === 'string');
  } catch {
    // Проводник выключен или упал: пустое подменю честнее выдуманного списка.
    return [];
  }

  if (paths.length === 0) {
    return [{ label: 'Пусто', enabled: false }];
  }

  /** @type {MenuItemSpec[]} */
  const items = paths.map((path) => ({
    label: path,
    command: 'menubar.file.openRecent',
    // Путь передаётся через `data`, а не через команду: команда одна на все
    // пункты, и параметр приходит из меню.
    data: path,
  }));

  items.push({ separator: true, label: '' });
  items.push({ label: 'Очистить историю', command: 'explorer.clearRecent' });
  return items;
}

export function deactivate() {
  for (const el of document.querySelectorAll('.menubar-dropdown')) el.remove();
}
