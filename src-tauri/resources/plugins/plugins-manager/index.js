/**
 * Менеджер плагинов: модальное окно со списком, установкой, переключением
 * и группами (наборами плагинов).
 *
 * ## Почему модалка, а не панель в sidebar
 *
 * Панель в `sidebar` делила место с проводником и окружениями: три плагина в
 * одной узкой колонке — тесно, а после сворачивания проводника панель
 * оказывалась одна на всю высоту. Менеджер плагинов — редкое действие
 * («посмотреть, что установлено»), поэтому модальное окно уместнее: оно не
 * занимает место постоянно и закрывается одной клавишей.
 *
 * ## Зачем группы
 *
 * Плагины конфликтуют не по отдельности, а наборами: «редактор + проводник +
 * терминал» для работы, «снег + биткоин» для скриншота, «только LSP» для
 * отладки языкового сервера. Выключать полтора десятка плагинов по одному —
 * это минута кликов и гарантированная ошибка «забыл один».
 *
 * Группа — именованный список id. Активация группы выключает всё, чего в ней
 * нет, и включает то, что есть: ровно один набор работает в каждый момент.
 * Это и есть «чистая» активация — без остатков от прошлого набора.
 *
 * ## Где живёт логика установки
 *
 * В Rust: там `zip`, проверка манифеста и атомарная замена. Плагин только
 * показывает список и вызывает команды — иначе пришлось бы дублировать
 * защиту от `..` в архиве и проверку `id`.
 *
 * Группы, наоборот, живут здесь: это пользовательская раскладка, а не
 * свойство файлов на диске. Ядру о ней знать незачем.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */
/** @typedef {import('../../../../src/core/services/plugin-registry').PluginInfo} PluginInfo */
/** @typedef {import('../../../../src/core/services/plugin-registry').PluginRegistryService} PluginRegistryService */
/** @typedef {import('../../../../src/core/services/plugin-install').PluginInstallService} PluginInstallService */

/** @typedef {{ id: string; name: string; plugins: string[] }} PluginGroup */

/** Ключ хранилища: наборы групп и открытая вкладка. */
const STORAGE_GROUPS = 'plugin-groups';

/** Вкладка «Все» — не группа, а обзор. */
const TAB_ALL = 'all';

/**
 * Плагин, который нельзя выключить при активации группы.
 *
 * Менеджер выключает всё, чего нет в группе. Если он выключит сам себя,
 * окно исчезнет прямо посреди операции: пользователь не увидит ни
 * результата, ни ошибки, а вернуть менеджер будет нечем — он и есть
 * единственный способ включить плагин обратно.
 */
const SELF_ID = 'plugins-manager';

/** @type {Record<string, string>} */
const SOURCE_LABELS = {
  bundled: 'встроенный',
  exe_sibling: 'портативный',
  user: 'установленный',
  dev: 'разработка',
};

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  /** @type {PluginRegistryService | null} */
  const registry = /** @type {any} */ (await ctx.services.get('plugins.registry'));
  /** @type {PluginInstallService | null} */
  const installer = /** @type {any} */ (await ctx.services.get('plugins.install'));

  if (!registry || !installer) {
    ctx.log.warn('менеджер плагинов: сервисы plugins.registry/plugins.install недоступны');
    return;
  }

  // После проверки выше сужение не сохраняется в замыканиях — фиксируем
  // не-null ссылки, чтобы не расставлять проверки по всему файлу.
  const reg = registry;
  const inst = installer;

  /** @type {PluginInfo[]} */
  let items = [];
  /** @type {PluginGroup[]} */
  let groups = [];
  /** `'all'` или id группы. */
  let activeTab = TAB_ALL;

  // --- Загрузка и сохранение групп ---------------------------------------

  /**
   * Прочитать группы из хранилища.
   *
   * Данные приходят с диска, поэтому проверяются поштучно: битый `groups`
   * (правка файла руками, старая версия плагина) не должен валить менеджер.
   * Плагины, которых больше нет, из групп вычищаются при первой же
   * синхронизации — иначе группа «активируется» в пустоту.
   */
  async function loadGroups() {
    const saved = /** @type {any} */ (await ctx.storage.get(STORAGE_GROUPS, {})) ?? {};
    /** @type {any[]} */
    const raw = Array.isArray(saved.groups) ? saved.groups : [];

    /** @param {any} id */
    const isId = (id) => typeof id === 'string';

    groups = raw
      .filter((g) => g && typeof g.id === 'string' && typeof g.name === 'string')
      .map((g) => ({
        id: String(g.id),
        name: String(g.name),
        plugins: /** @type {string[]} */ (Array.isArray(g.plugins) ? g.plugins.filter(isId) : []),
      }));
    activeTab = typeof saved.activeTab === 'string' ? saved.activeTab : TAB_ALL;
  }

  async function persistGroups() {
    await ctx.storage.set(STORAGE_GROUPS, { groups, activeTab });
  }

  /**
   * Убрать из групп плагины, которых больше нет.
   *
   * Иначе после удаления плагина группа хранила бы мёртвый id: активация
   * «включила бы» несуществующий плагин и отчиталась бы успехом.
   */
  function pruneGroups() {
    const alive = new Set(items.map((i) => i.id));
    let changed = false;
    for (const group of groups) {
      const next = group.plugins.filter((id) => alive.has(id));
      if (next.length !== group.plugins.length) {
        group.plugins = next;
        changed = true;
      }
    }
    return changed;
  }

  // --- Модальное окно ----------------------------------------------------

  /** @type {{ element: HTMLElement; dispose(): void } | null} */
  let slot = null;
  let backdrop = /** @type {HTMLElement | null} */ (null);
  let root = /** @type {HTMLElement | null} */ (null);
  let tabsEl = /** @type {HTMLElement | null} */ (null);
  let toolbarEl = /** @type {HTMLElement | null} */ (null);
  let list = /** @type {HTMLElement | null} */ (null);
  let status = /** @type {HTMLElement | null} */ (null);
  let filter = /** @type {HTMLInputElement | null} */ (null);

  /** Экранирование: имена и описания приходят из манифеста, то есть снаружи. */
  /** @param {unknown} value */
  function esc(value) {
    return String(value).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
    );
  }

  /** @param {string} text @param {'info'|'error'|'ok'} [kind] */
  function setStatus(text, kind = 'info') {
    if (!status) return;
    status.textContent = text;
    status.dataset.kind = kind;
  }

  /** @param {string} id */
  function groupById(id) {
    return groups.find((g) => g.id === id) ?? null;
  }

  /** Группы, в которых состоит плагин. */
  /** @param {string} pluginId */
  function groupsOf(pluginId) {
    return groups.filter((g) => g.plugins.includes(pluginId));
  }

  // --- Отрисовка ---------------------------------------------------------

  function renderTabs() {
    if (!tabsEl) return;

    /** @param {string} id @param {string} label @param {number} count */
    const tab = (id, label, count) =>
      `<button type="button" role="tab"
               class="aroma-plugins__tab${activeTab === id ? ' aroma-plugins__tab--active' : ''}"
               aria-selected="${activeTab === id}"
               data-tab="${esc(id)}"
               title="${esc(label)}">
         <span class="aroma-plugins__tab-label">${esc(label)}</span>
         <span class="aroma-plugins__tab-count">${count}</span>
       </button>`;

    tabsEl.innerHTML = [
      tab(TAB_ALL, 'Все', items.length),
      ...groups.map((g) => tab(g.id, g.name, g.plugins.length)),
      `<button type="button" class="aroma-plugins__tab aroma-plugins__tab--add"
               data-action="add-group" title="Новая группа">+</button>`,
    ].join('');
  }

  function renderToolbar() {
    if (!toolbarEl) return;

    const common = `
      <button type="button" class="aroma-plugins__btn" data-action="install">
        Установить из .zip
      </button>
      <button type="button" class="aroma-plugins__btn aroma-plugins__btn--ghost" data-action="refresh">
        Обновить
      </button>`;

    // На вкладке группы первым идёт главное действие — активация набора.
    const group = activeTab === TAB_ALL ? null : groupById(activeTab);
    const specific = group
      ? `<button type="button" class="aroma-plugins__btn aroma-plugins__btn--primary" data-action="activate-group">
           Активировать группу
         </button>
         <button type="button" class="aroma-plugins__btn aroma-plugins__btn--ghost" data-action="rename-group">
           Переименовать
         </button>
         <button type="button" class="aroma-plugins__btn aroma-plugins__btn--danger" data-action="delete-group">
           Удалить группу
         </button>`
      : '';

    toolbarEl.innerHTML = specific + common;
  }

  function renderList() {
    if (!list || !filter) return;

    const query = filter.value.trim().toLowerCase();
    const visible = items.filter(
      (item) =>
        !query ||
        item.id.toLowerCase().includes(query) ||
        item.name.toLowerCase().includes(query),
    );

    if (visible.length === 0) {
      list.innerHTML = `<p class="aroma-plugins__empty">Ничего не найдено.</p>`;
      return;
    }

    const group = activeTab === TAB_ALL ? null : groupById(activeTab);

    list.innerHTML = visible
      .map((item) => {
        const badges = [
          `<span class="aroma-plugins__badge">${esc(SOURCE_LABELS[item.source] ?? item.source)}</span>`,
          `<span class="aroma-plugins__badge">v${esc(item.version)}</span>`,
          item.active
            ? `<span class="aroma-plugins__badge aroma-plugins__badge--on">активен</span>`
            : '',
          // На вкладке «Все» видно, в каких наборах плагин уже состоит:
          // иначе добавление в группу — действие без обратной связи.
          ...(activeTab === TAB_ALL
            ? groupsOf(item.id).map(
                (g) => `<span class="aroma-plugins__badge aroma-plugins__badge--group">${esc(g.name)}</span>`,
              )
            : []),
        ]
          .filter(Boolean)
          .join('');

        // Ошибка загрузки важнее описания: иначе плагин «есть», но не работает.
        const problem = !item.valid
          ? `<p class="aroma-plugins__error">${esc(item.error ?? 'не загрузился')}</p>`
          : '';

        // Удалять можно только установленные пользователем.
        const removeBtn =
          item.source === 'user'
            ? `<button type="button" class="aroma-plugins__btn aroma-plugins__btn--danger" data-remove="${esc(item.id)}">Удалить</button>`
            : '';

        // На вкладке «Все» — выбор группы, в которую добавить плагин.
        // На вкладке группы — отметка «состоит в этом наборе».
        const groupControl = group
          ? `<label class="aroma-plugins__member" title="Состоит в группе «${esc(group.name)}»">
               <input type="checkbox" data-member="${esc(item.id)}"
                      ${group.plugins.includes(item.id) ? 'checked' : ''} />
               <span>в группе</span>
             </label>`
          : `<select class="aroma-plugins__group-select" data-group-of="${esc(item.id)}"
                     title="Добавить в группу">
               <option value="">В группу…</option>
               ${groups
                 .map(
                   (g) =>
                     `<option value="${esc(g.id)}">${esc(g.name)}${
                       g.plugins.includes(item.id) ? ' ✓' : ''
                     }</option>`,
                 )
                 .join('')}
             </select>`;

        return `
          <article class="aroma-plugins__item${item.enabled ? '' : ' aroma-plugins__item--off'}"
                   data-id="${esc(item.id)}">
            <div class="aroma-plugins__info">
              <h3 class="aroma-plugins__name">${esc(item.name)}</h3>
              <p class="aroma-plugins__id">${esc(item.id)}</p>
              <div class="aroma-plugins__badges">${badges}</div>
              ${item.description ? `<p class="aroma-plugins__desc">${esc(item.description)}</p>` : ''}
              ${problem}
            </div>
            <div class="aroma-plugins__controls">
              <label class="aroma-plugins__switch" title="${item.enabled ? 'Отключить' : 'Включить'}">
                <input type="checkbox" data-toggle="${esc(item.id)}" ${item.enabled ? 'checked' : ''} />
                <span class="aroma-plugins__slider"></span>
              </label>
              ${groupControl}
              ${removeBtn}
            </div>
          </article>
        `;
      })
      .join('');
  }

  function render() {
    renderTabs();
    renderToolbar();
    renderList();
  }

  async function refresh() {
    items = await reg.list();
    if (pruneGroups()) await persistGroups();
    render();
    return items;
  }

  // --- Действия ----------------------------------------------------------

  /**
   * Установка из архива.
   *
   * Путь вводится текстом: `ctx.ui.prompt` уже есть, а зависимость на
   * диалоговый плагин сделала бы менеджер неработающим без него.
   */
  async function installFromZip() {
    const path = await ctx.ui.prompt('Путь к архиву плагина (.zip)', {
      title: 'Установка плагина',
      placeholder: 'C:\\Downloads\\my-plugin.zip',
    });
    if (!path) return;

    setStatus('Устанавливаю…');
    try {
      const result = await inst.installFromZip(path);
      await reg.rescan();
      await refresh();
      setStatus(
        `Установлен «${result.name}» ${result.version}${result.replaced ? ' (замена)' : ''}. ` +
          `Файлов: ${result.files}.`,
        'ok',
      );
      // Хост перечитает каталоги и активирует новый плагин.
      ctx.events.emit('plugins:changed', { ids: [result.id] });
    } catch (error) {
      setStatus(`Не установлен: ${String(error)}`, 'error');
    }
  }

  /** @param {string} id @param {boolean} enabled */
  async function toggle(id, enabled) {
    const item = items.find((x) => x.id === id);
    setStatus(`${enabled ? 'Включаю' : 'Отключаю'} «${item?.name ?? id}»…`);

    try {
      await inst.setEnabled(id, enabled);
      // `plugins:changed` заставит хост выгрузить или поднять плагин.
      ctx.events.emit('plugins:changed', { ids: [id] });

      // Активность меняется асинхронно — перечитываем с небольшой задержкой,
      // чтобы бейдж «активен» не врал.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await refresh();
      setStatus(`«${item?.name ?? id}» ${enabled ? 'включён' : 'отключён'}.`, 'ok');
    } catch (error) {
      setStatus(`Не удалось: ${String(error)}`, 'error');
      // Возвращаем переключатель в прежнее положение.
      render();
    }
  }

  /** @param {string} id */
  async function remove(id) {
    const item = items.find((x) => x.id === id);
    const ok = await ctx.ui.confirm(
      `Удалить плагин «${item?.name ?? id}»?\n\nФайлы плагина будут удалены с диска.`,
      { title: 'Удаление плагина', confirmLabel: 'Удалить', cancelLabel: 'Отмена' },
    );
    if (!ok) return;

    setStatus('Удаляю…');
    try {
      await inst.uninstall(id);
      await reg.rescan();
      await refresh();
      setStatus(`«${item?.name ?? id}» удалён.`, 'ok');
      ctx.events.emit('plugins:changed', { ids: [id] });
    } catch (error) {
      setStatus(`Не удалён: ${String(error)}`, 'error');
    }
  }

  // --- Группы ------------------------------------------------------------

  async function addGroup() {
    const name = await ctx.ui.prompt('Название группы:', {
      title: 'Новая группа',
      placeholder: 'Работа',
      validate: (value) => {
        const v = value.trim();
        if (!v) return 'Название не может быть пустым';
        if (groups.some((g) => g.name.toLowerCase() === v.toLowerCase())) {
          return 'Группа с таким названием уже есть';
        }
        return null;
      },
    });
    if (!name) return;

    const group = { id: `group-${Date.now()}`, name: name.trim(), plugins: [] };
    groups.push(group);
    activeTab = group.id;
    await persistGroups();
    render();
    setStatus(`Группа «${group.name}» создана. Отметьте плагины, которые в неё входят.`, 'ok');
  }

  async function renameGroup() {
    const group = groupById(activeTab);
    if (!group) return;

    const name = await ctx.ui.prompt('Новое название группы:', {
      title: 'Переименовать группу',
      value: group.name,
      validate: (value) => {
        const v = value.trim();
        if (!v) return 'Название не может быть пустым';
        if (groups.some((g) => g.id !== group.id && g.name.toLowerCase() === v.toLowerCase())) {
          return 'Группа с таким названием уже есть';
        }
        return null;
      },
    });
    if (!name) return;

    group.name = name.trim();
    await persistGroups();
    render();
    setStatus(`Группа переименована в «${group.name}».`, 'ok');
  }

  async function deleteGroup() {
    const group = groupById(activeTab);
    if (!group) return;

    const ok = await ctx.ui.confirm(
      `Удалить группу «${group.name}»?\n\nПлагины останутся как есть — удаляется только набор.`,
      { title: 'Удаление группы', confirmLabel: 'Удалить', cancelLabel: 'Отмена', danger: true },
    );
    if (!ok) return;

    groups = groups.filter((g) => g.id !== group.id);
    activeTab = TAB_ALL;
    await persistGroups();
    render();
    setStatus(`Группа «${group.name}» удалена.`, 'ok');
  }

  /**
   * Добавить плагин в группу или убрать из неё.
   *
   * @param {string} pluginId
   * @param {string} groupId
   * @param {boolean} member
   */
  async function setMembership(pluginId, groupId, member) {
    const group = groupById(groupId);
    if (!group) return;

    const has = group.plugins.includes(pluginId);
    if (member && !has) group.plugins.push(pluginId);
    if (!member && has) group.plugins = group.plugins.filter((id) => id !== pluginId);

    await persistGroups();
    render();
  }

  /**
   * Активировать группу: включить всё из неё и выключить всё остальное.
   *
   * Почему не «включить только», а именно «включить и выключить»: плагины,
   * оставшиеся от прошлого набора, продолжают занимать слоты, вешать
   * горячие клавиши и портить вид. Пользователь ждёт ровно один работающий
   * набор — это и есть смысл группы.
   *
   * Отключённые плагины тоже проходятся: иначе после ручного выключения
   * внутри группы она «активировалась» бы с дырой.
   */
  async function activateGroup() {
    const group = groupById(activeTab);
    if (!group) return;

    if (group.plugins.length === 0) {
      setStatus(`Группа «${group.name}» пуста: отметьте плагины, которые в неё входят.`, 'error');
      return;
    }

    const wanted = new Set(group.plugins);
    const toEnable = items.filter((i) => wanted.has(i.id) && !i.enabled).map((i) => i.id);
    const toDisable = items
      .filter((i) => !wanted.has(i.id) && i.enabled)
      // Себя не выключаем: окно менеджера — единственный способ включить
      // плагины обратно, и оно исчезло бы прямо посреди операции.
      .filter((i) => i.id !== SELF_ID)
      .map((i) => i.id);

    // Пользователь должен знать, что менеджер остался включённым: иначе
    // «группа активна» и «в списке активных есть лишний» выглядят как баг.
    const selfOutside = !wanted.has(SELF_ID);

    setStatus(
      `Активирую «${group.name}»: включить ${toEnable.length}, отключить ${toDisable.length}…`,
    );

    try {
      // Сначала гасим лишнее: два набора одновременно — это конфликт
      // горячих клавиш и дубли слотов, а не промежуточное состояние.
      for (const id of toDisable) await inst.setEnabled(id, false);
      for (const id of toEnable) await inst.setEnabled(id, true);

      // Один вызов на все изменения: хост перезагрузит их одним проходом,
      // сохранив порядок зависимостей.
      const changed = [...toDisable, ...toEnable];
      if (changed.length > 0) ctx.events.emit('plugins:changed', { ids: changed });

      // Активность меняется асинхронно — ждём, чтобы бейджи не врали.
      await new Promise((resolve) => setTimeout(resolve, 400));
      await refresh();
      setStatus(
        `Группа «${group.name}» активна: включено ${wanted.size} из ${items.length}.` +
          (selfOutside ? ' Менеджер плагинов оставлен включённым.' : ''),
        'ok',
      );
    } catch (error) {
      setStatus(`Не удалось активировать группу: ${String(error)}`, 'error');
      await refresh();
    }
  }

  // --- Открытие и закрытие ----------------------------------------------

  function close() {
    backdrop?.remove();
    backdrop = null;
    root = null;
    tabsEl = null;
    toolbarEl = null;
    list = null;
    status = null;
    filter = null;
    slot?.dispose();
    slot = null;
  }

  async function open() {
    if (backdrop) {
      // Уже открыто: просто обновляем список.
      await refresh();
      return;
    }

    await loadGroups();

    // Регион `overlay` уже имеет `pointer-events: none` и правильный z-index,
    // поэтому фон и карточка рисуются внутри него.
    slot = await ctx.ui.slot('overlay', { scroll: false });

    backdrop = document.createElement('div');
    backdrop.className = 'ide-modal-backdrop';
    backdrop.dataset.danger = 'false';
    backdrop.style.pointerEvents = 'auto';

    const card = document.createElement('div');
    card.className = 'ide-modal-card aroma-plugins-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', 'Плагины');

    const head = document.createElement('div');
    head.className = 'ide-modal-head';
    const title = document.createElement('h2');
    title.className = 'ide-modal-title';
    title.textContent = 'Плагины';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aroma-plugins__close';
    closeBtn.setAttribute('aria-label', 'Закрыть');
    closeBtn.textContent = '×';
    head.append(title, closeBtn);

    root = document.createElement('div');
    root.className = 'aroma-plugins';
    root.innerHTML = `
      <div class="aroma-plugins__tabs" role="tablist" data-role="tabs"></div>
      <div class="aroma-plugins__actions" data-role="toolbar"></div>
      <div class="aroma-plugins__search">
        <input type="search" placeholder="Поиск по названию или id" data-role="filter" />
      </div>
      <div class="aroma-plugins__list" data-role="list"></div>
      <footer class="aroma-plugins__foot" data-role="status"></footer>
    `;

    tabsEl = /** @type {HTMLElement | null} */ (root.querySelector('[data-role="tabs"]'));
    toolbarEl = /** @type {HTMLElement | null} */ (root.querySelector('[data-role="toolbar"]'));
    list = /** @type {HTMLElement | null} */ (root.querySelector('[data-role="list"]'));
    status = /** @type {HTMLElement | null} */ (root.querySelector('[data-role="status"]'));
    filter = /** @type {HTMLInputElement | null} */ (
      root.querySelector('[data-role="filter"]')
    );

    card.append(head, root);
    backdrop.appendChild(card);
    slot.element.appendChild(backdrop);

    closeBtn.addEventListener('click', close);

    // Клик по фону закрывает; клик по карточке — нет.
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close();
    });

    // Esc закрывает: привычное поведение модального окна.
    const onKey = (/** @type {KeyboardEvent} */ event) => {
      if (event.key === 'Escape' && backdrop) {
        event.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    ctx.subscriptions.add({ dispose: () => window.removeEventListener('keydown', onKey, true) });

    root.addEventListener('click', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);

      // Переключение вкладки: сравнение по data-атрибуту, а не по классу —
      // клик может прийти в подпись или счётчик внутри кнопки.
      const tabId = target.closest('[data-tab]')?.getAttribute('data-tab');
      if (tabId) {
        activeTab = tabId;
        void persistGroups().then(() => render());
        return;
      }

      const action = target.closest('[data-action]')?.getAttribute('data-action');
      if (action === 'install') void installFromZip();
      if (action === 'add-group') void addGroup();
      if (action === 'rename-group') void renameGroup();
      if (action === 'delete-group') void deleteGroup();
      if (action === 'activate-group') void activateGroup();
      if (action === 'refresh') {
        setStatus('Обновляю…');
        void reg
          .rescan()
          .then(() => refresh())
          .then(() => setStatus('Список обновлён.', 'ok'))
          .catch((error) => setStatus(`Не удалось: ${String(error)}`, 'error'));
      }

      const removeId = target.closest('[data-remove]')?.getAttribute('data-remove');
      if (removeId) void remove(removeId);
    });

    root.addEventListener('change', (event) => {
      const input = /** @type {HTMLInputElement | HTMLSelectElement} */ (event.target);

      const toggleId = input.getAttribute('data-toggle');
      if (toggleId) {
        void toggle(toggleId, /** @type {HTMLInputElement} */ (input).checked);
        return;
      }

      const memberId = input.getAttribute('data-member');
      if (memberId) {
        void setMembership(memberId, activeTab, /** @type {HTMLInputElement} */ (input).checked);
        return;
      }

      // Выбор группы из списка на вкладке «Все».
      const pluginId = input.getAttribute('data-group-of');
      if (pluginId && input.value) {
        const groupId = input.value;
        input.value = '';
        void setMembership(pluginId, groupId, true);
      }
    });

    filter?.addEventListener('input', renderList);

    setStatus('Загружаю список…');
    try {
      const all = await refresh();
      const broken = all.filter((x) => !x.valid).length;
      const off = all.filter((x) => !x.enabled).length;
      const parts = [`Всего: ${all.length}`];
      if (off > 0) parts.push(`отключено: ${off}`);
      if (broken > 0) parts.push(`с ошибками: ${broken}`);
      if (groups.length > 0) parts.push(`групп: ${groups.length}`);
      setStatus(`${parts.join(', ')}.`, broken > 0 ? 'error' : 'ok');
    } catch (error) {
      setStatus(`Не удалось получить список: ${String(error)}`, 'error');
    }
  }

  // --- Команды -----------------------------------------------------------

  ctx.subscriptions.add(
    ctx.commands.register('plugins.open', async () => {
      await open();
      return true;
    }, 'Менеджер плагинов'),
  );

  /**
   * Горячая клавиша менеджера.
   *
   * Не украшение: группа может не включать `menubar`, и тогда меню исчезает.
   * Без собственной привязки вернуть плагины было бы нечем — менеджер
   * открывается только из меню. `Ctrl+Shift+P` выбран по привычке из VS Code
   * и совпадает с подписью в меню «Вид → Плагины…».
   */
  ctx.subscriptions.add(
    ctx.keybindings.register('Ctrl+Shift+P', 'plugins.open', {
      description: 'Менеджер плагинов',
    }),
  );

  ctx.subscriptions.add(
    ctx.commands.register('plugins.installZip', async () => {
      await open();
      await installFromZip();
      return true;
    }, 'Установить плагин из .zip'),
  );

  /**
   * Активировать группу по id, не открывая окно.
   *
   * Нужна горячим клавишам и внешним сценариям: «переключиться на набор
   * Работа» должно быть действием, а не путешествием по вкладкам.
   */
  ctx.subscriptions.add(
    ctx.commands.register('plugins.activateGroup', async (groupId) => {
      await loadGroups();
      items = await reg.list();
      const previous = activeTab;
      activeTab = typeof groupId === 'string' ? groupId : previous;
      if (!groupById(activeTab)) {
        activeTab = previous;
        return false;
      }
      await activateGroup();
      return activeTab;
    }, 'Активировать группу плагинов'),
  );

  /** Список групп — для палитры команд и горячих клавиш. */
  ctx.subscriptions.add(
    ctx.commands.register('plugins.groups', async () => {
      await loadGroups();
      return groups.map((g) => ({ id: g.id, name: g.name, plugins: [...g.plugins] }));
    }, 'Группы плагинов'),
  );

  // Модалка должна исчезнуть вместе с плагином.
  ctx.subscriptions.add({ dispose: close });
}
