/**
 * Окружения проекта: отдельный набор инструментов на каждый проект.
 *
 * ## Задача
 *
 * Один проект требует Node 18, другой — Node 22, третий — Python 3.11, а
 * четвёртый — Android SDK. Ставить всё глобально значит ломать предыдущий
 * проект при каждом переключении.
 *
 * ## Решение
 *
 * Окружение — это набор инструментов с путями. При активации его пути
 * добавляются **первыми** в `PATH`, поэтому локальный `node` перекрывает
 * глобальный, а системный `PATH` сохраняется — `git` и `cmd` продолжают
 * находиться.
 *
 * ## Свёрнутая шапка
 *
 * Панель свёрнута по умолчанию: окружения нужны редко, а место в боковой
 * панели нужно проводнику. Развёрнутая панель показывает «плюс», по которому
 * открывается выбор инструментов галочками и версиями.
 *
 * ## Чего плагин не делает
 *
 * Он **не скачивает** инструменты: загрузка Node/Python/JDK требует зеркал,
 * контрольных сумм, распаковки и лицензий. Он управляет тем, что уже лежит на
 * диске. Главная проблема — переключение между установленными наборами —
 * этим решается.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

import { TOOLS, binFor, findTool } from './lib/tools.js';

/**
 * @typedef {Object} Tool
 * @property {string} id
 * @property {string} version
 * @property {string} path
 * @property {string} [bin]
 */

/**
 * @typedef {Object} Environment
 * @property {string} id
 * @property {string} name
 * @property {string} [root]
 * @property {Tool[]} tools
 * @property {Record<string, string>} [env]
 */

const STORAGE_KEY = 'environments';
const ACTIVE_KEY = 'activeEnvironment';
const COLLAPSED_KEY = 'collapsed';

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  /** @type {{ environments: Environment[] }} */
  const saved = (await ctx.storage.get(STORAGE_KEY, { environments: [] })) ?? {
    environments: [],
  };
  /** @type {Environment[]} */
  let environments = Array.isArray(saved.environments) ? saved.environments : [];
  /** @type {string | null} */
  let activeId = (await ctx.storage.get(ACTIVE_KEY, null)) ?? null;
  /** Шапка свёрнута по умолчанию: панель не должна занимать место постоянно. */
  let collapsed = (await ctx.storage.get(COLLAPSED_KEY, true)) ?? true;

  // Если сохранённое окружение удалили — активного нет.
  if (activeId && !environments.some((e) => e.id === activeId)) activeId = null;

  async function persist() {
    await ctx.storage.set(STORAGE_KEY, { environments });
    await ctx.storage.set(ACTIVE_KEY, activeId);
    await ctx.storage.set(COLLAPSED_KEY, collapsed);
  }

  /**
   * Собрать переменные окружения для набора.
   *
   * `PATH` собирается из путей инструментов, а не заменяется: без системного
   * `PATH` перестанут находиться `cmd`, `git` и всё остальное.
   *
   * @param {Environment | null} environment
   * @returns {Record<string, string>}
   */
  function buildEnv(environment) {
    if (!environment) return {};

    /** @type {Record<string, string>} */
    const result = { ...(environment.env ?? {}) };
    /** @type {string[]} */
    const extraPaths = [];

    for (const tool of environment.tools) {
      if (!tool.path) continue;
      // `bin` — типичный подкаталог: `<root>/bin` у Node и Python,
      // `<root>/Scripts` у pip на Windows.
      extraPaths.push(tool.bin ? `${tool.path}\\${tool.bin}` : tool.path);
    }

    if (extraPaths.length > 0) {
      const sep = navigator.userAgent.includes('Windows') ? ';' : ':';
      // Инструменты окружения идут первыми: они должны перекрывать глобальные.
      result.PATH = [...extraPaths, '$PATH'].join(sep);
    }

    return result;
  }

  /** @param {string | null} id */
  async function setActive(id) {
    activeId = id;
    await persist();

    const environment = environments.find((e) => e.id === id) ?? null;
    const env = buildEnv(environment);

    // Терминал читает это событие и перезапускает сессию с новыми переменными.
    ctx.events.emit('environment:changed', {
      id,
      name: environment?.name ?? null,
      env,
      tools: environment?.tools ?? [],
    });

    ctx.ui.notify(
      environment ? `Окружение: ${environment.name}` : 'Окружение проекта сброшено',
      { level: 'info', timeoutMs: 1800 },
    );
    return environment;
  }

  // --- Команды -----------------------------------------------------------

  ctx.subscriptions.add(
    ctx.commands.register('env.list', () => ({
      active: activeId,
      environments: environments.map((e) => ({
        id: e.id,
        name: e.name,
        root: e.root,
        tools: e.tools.map((t) => `${t.id} ${t.version}`),
      })),
    }), 'Окружения: список'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('env.create', async (input) => {
      const spec = /** @type {any} */ (input);
      if (!spec?.name) throw new Error('нужно имя окружения');

      const slug = String(spec.name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const id = spec.id ?? (slug || `env-${Date.now()}`);

      if (environments.some((e) => e.id === id)) {
        throw new Error(`окружение «${id}» уже существует`);
      }

      /** @type {Environment} */
      const environment = {
        id,
        name: String(spec.name),
        root: spec.root ? String(spec.root) : undefined,
        tools: Array.isArray(spec.tools) ? spec.tools : [],
        env: spec.env && typeof spec.env === 'object' ? spec.env : undefined,
      };

      environments = [...environments, environment];
      await persist();
      ctx.ui.notify(`Окружение «${environment.name}» создано`, {
        level: 'success',
        timeoutMs: 2000,
      });
      return environment;
    }, 'Окружения: создать'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('env.addTool', async (input) => {
      const spec = /** @type {any} */ (input);
      const environment = environments.find((e) => e.id === spec?.envId);
      if (!environment) throw new Error(`окружение «${spec?.envId}» не найдено`);
      if (!spec.id || !spec.path) throw new Error('нужны id инструмента и путь');

      /** @type {Tool} */
      const tool = {
        id: String(spec.id),
        version: String(spec.version ?? 'unknown'),
        path: String(spec.path),
        bin: spec.bin ? String(spec.bin) : undefined,
      };

      // Один инструмент — одна запись: иначе `PATH` разрастётся дублями.
      environment.tools = [...environment.tools.filter((t) => t.id !== tool.id), tool];
      await persist();
      return environment;
    }, 'Окружения: добавить инструмент'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('env.removeTool', async (input) => {
      const spec = /** @type {any} */ (input);
      const environment = environments.find((e) => e.id === spec?.envId);
      if (!environment) throw new Error(`окружение «${spec?.envId}» не найдено`);
      environment.tools = environment.tools.filter((t) => t.id !== spec.toolId);
      await persist();
      return environment;
    }, 'Окружения: убрать инструмент'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('env.activate', async (raw) => {
      const environment = await setActive(typeof raw === 'string' ? raw : null);
      return environment;
    }, 'Окружения: активировать'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('env.deactivate', async () => {
      await setActive(null);
      return null;
    }, 'Окружения: сбросить'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('env.remove', async (raw) => {
      const id = String(raw);
      environments = environments.filter((e) => e.id !== id);
      if (activeId === id) activeId = null;
      await persist();
      return environments;
    }, 'Окружения: удалить'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('env.envFor', (raw) => {
      const id = typeof raw === 'string' ? raw : activeId;
      const environment = environments.find((e) => e.id === id) ?? null;
      return buildEnv(environment);
    }, 'Окружения: переменные окружения'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('env.collapse', async (raw) => {
      collapsed = typeof raw === 'boolean' ? raw : !collapsed;
      await ctx.storage.set(COLLAPSED_KEY, collapsed);
      render();
      return collapsed;
    }, 'Окружения: свернуть/развернуть'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('env.tools', () => TOOLS, 'Окружения: каталог инструментов'),
  );

  // --- UI ----------------------------------------------------------------

  const root = document.createElement('div');
  root.className = 'aroma-env';

  /** Экранирование: имена и пути приходят с диска. */
  const esc = (/** @type {unknown} */ value) =>
    String(value).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
    );

  /** @type {Set<string>} выбранные в «плюсе» инструменты */
  const picked = new Set();
  /** @type {Map<string, string>} выбранная версия на инструмент */
  const pickedVersions = new Map();
  /** Открыт ли выбор инструментов. */
  let pickerOpen = false;

  function render() {
    const active = environments.find((e) => e.id === activeId) ?? null;

    // Свёрнутое состояние: одна строка, по которой можно развернуть.
    if (collapsed) {
      root.innerHTML = `
        <button type="button" class="aroma-env__toggle" data-action="expand"
                aria-expanded="false" title="Развернуть окружения">
          <span class="aroma-env__chevron">▸</span>
          <span class="aroma-env__toggle-label">Окружения</span>
          ${
            active
              ? `<span class="aroma-env__active-name">${esc(active.name)}</span>`
              : '<span class="aroma-env__muted">системное</span>'
          }
        </button>
      `;
      return;
    }

    const rows =
      environments.length === 0
        ? `<p class="aroma-env__empty">
             Окружений пока нет. Нажмите «+», чтобы выбрать инструменты для проекта.
           </p>`
        : environments
            .map((environment) => {
              const isActive = environment.id === activeId;
              const tools =
                environment.tools.length === 0
                  ? '<span class="aroma-env__muted">инструменты не добавлены</span>'
                  : environment.tools
                      .map((tool) => {
                        const spec = findTool(tool.id);
                        return `<span class="aroma-env__tool" title="${esc(tool.path)}">
                                  ${esc(spec?.icon ?? '•')} ${esc(tool.id)}
                                  <b>${esc(tool.version)}</b>
                                </span>`;
                      })
                      .join('');

              return `
                <article class="aroma-env__item${isActive ? ' aroma-env__item--active' : ''}">
                  <div class="aroma-env__head">
                    <label class="aroma-env__pick">
                      <input type="radio" name="env" data-activate="${esc(environment.id)}"
                             ${isActive ? 'checked' : ''} />
                      <span class="aroma-env__name">${esc(environment.name)}</span>
                    </label>
                    <button type="button" class="aroma-env__icon"
                            data-remove="${esc(environment.id)}"
                            title="Удалить окружение">×</button>
                  </div>
                  <div class="aroma-env__tools">${tools}</div>
                  ${environment.root ? `<p class="aroma-env__root">${esc(environment.root)}</p>` : ''}
                </article>
              `;
            })
            .join('');

    root.innerHTML = `
      <header class="aroma-env__header">
        <button type="button" class="aroma-env__toggle" data-action="collapse"
                aria-expanded="true" title="Свернуть окружения">
          <span class="aroma-env__chevron">▾</span>
          <span class="aroma-env__toggle-label">Окружения</span>
        </button>
        <button type="button" class="aroma-env__add" data-action="picker"
                title="Добавить инструменты в проект">+</button>
      </header>
      <div class="aroma-env__list">${rows}</div>
      ${pickerOpen ? renderPicker() : ''}
      <footer class="aroma-env__foot">
        ${
          active
            ? `Активно: <b>${esc(active.name)}</b> — инструменты первыми в PATH`
            : 'Окружение не выбрано: используется системное'
        }
      </footer>
    `;
  }

  /** Выбор инструментов: галочки, а под выбранным — версии. */
  function renderPicker() {
    const items = TOOLS.map((tool) => {
      const on = picked.has(tool.id);
      const version = pickedVersions.get(tool.id) ?? tool.versions[0]?.version ?? '';
      const options = tool.versions
        .map(
          (v) =>
            `<option value="${esc(v.version)}" ${v.version === version ? 'selected' : ''}>
               ${esc(v.version)}${v.label ? ` — ${esc(v.label)}` : ''}
             </option>`,
        )
        .join('');

      return `
        <div class="aroma-env__option${on ? ' aroma-env__option--on' : ''}">
          <label class="aroma-env__option-head">
            <input type="checkbox" data-pick="${esc(tool.id)}" ${on ? 'checked' : ''} />
            <span class="aroma-env__option-icon">${esc(tool.icon)}</span>
            <span class="aroma-env__option-name">${esc(tool.name)}</span>
          </label>
          ${
            on
              ? `<div class="aroma-env__option-body">
                   <label class="aroma-env__field">
                     <span>Версия</span>
                     <select data-version="${esc(tool.id)}">${options}</select>
                   </label>
                   <p class="aroma-env__hint">${esc(tool.description)}${tool.hint ? ` · обычно ${esc(tool.hint)}` : ''}</p>
                 </div>`
              : ''
          }
        </div>
      `;
    }).join('');

    return `
      <div class="aroma-env__picker">
        <div class="aroma-env__picker-head">
          <span>Что добавить в проект</span>
          <button type="button" class="aroma-env__icon" data-action="picker-close" title="Закрыть">×</button>
        </div>
        <div class="aroma-env__picker-body">${items}</div>
        <div class="aroma-env__picker-foot">
          <button type="button" class="aroma-env__btn" data-action="picker-apply"
                  ${picked.size === 0 ? 'disabled' : ''}>
            Добавить выбранное (${picked.size})
          </button>
        </div>
      </div>
    `;
  }

  /** Создать окружение из отмеченных инструментов. */
  async function applyPicker() {
    if (picked.size === 0) return;

    const name = await ctx.ui.prompt('Название окружения', {
      title: 'Новое окружение',
      placeholder: 'Мой проект',
    });
    if (!name) return;

    /** @type {Tool[]} */
    const tools = [];
    for (const id of picked) {
      const spec = findTool(id);
      if (!spec) continue;
      const version = pickedVersions.get(id) ?? spec.versions[0]?.version ?? 'unknown';
      // Путь спрашиваем один раз на инструмент: без него запись в `PATH`
      // бессмысленна, а угадывать каталог нельзя — он у каждого свой.
      const path = await ctx.ui.prompt(
        `Каталог для ${spec.name} ${version}`,
        { title: 'Путь к инструменту', placeholder: spec.hint ?? 'D:\\envs\\tool' },
      );
      if (!path) continue;
      tools.push({
        id,
        version,
        path,
        bin: binFor(id, version),
      });
    }

    if (tools.length === 0) {
      ctx.ui.notify('Ни один путь не указан — окружение не создано', {
        level: 'warn',
        timeoutMs: 2500,
      });
      return;
    }

    try {
      const created = await ctx.commands.execute('env.create', { name, tools });
      // Первое окружение делаем активным: иначе пользователь создал его и
      // не увидел эффекта.
      if (created && environments.length === 1) {
        await setActive(/** @type {any} */ (created).id);
      }
      picked.clear();
      pickedVersions.clear();
      pickerOpen = false;
      render();
      ctx.ui.notify(`Окружение «${name}» создано`, { level: 'success', timeoutMs: 2000 });
    } catch (error) {
      ctx.ui.notify(String(error), { level: 'error', timeoutMs: 4000 });
    }
  }

  root.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    const action = target.closest('[data-action]')?.getAttribute('data-action');

    if (action === 'expand' || action === 'collapse') {
      // `collapsed: true` — свернуть. Кнопка «развернуть» должна передать
      // `false`, иначе она сворачивает ещё сильнее (было перепутано).
      void ctx.commands.execute('env.collapse', action === 'collapse');
      return;
    }
    if (action === 'picker') {
      pickerOpen = !pickerOpen;
      render();
      return;
    }
    if (action === 'picker-close') {
      pickerOpen = false;
      render();
      return;
    }
    if (action === 'picker-apply') {
      void applyPicker();
      return;
    }

    const removeId = target.closest('[data-remove]')?.getAttribute('data-remove');
    if (removeId) {
      void (async () => {
        const environment = environments.find((e) => e.id === removeId);
        const ok = await ctx.ui.confirm(
          `Удалить окружение «${environment?.name ?? removeId}»?\n\n` +
            'Инструменты на диске останутся, удалится только описание.',
          { title: 'Удаление окружения', confirmLabel: 'Удалить', cancelLabel: 'Отмена' },
        );
        if (!ok) return;
        await ctx.commands.execute('env.remove', removeId);
        render();
      })();
    }
  });

  root.addEventListener('change', (event) => {
    const input = /** @type {HTMLInputElement} */ (event.target);

    const id = input.getAttribute('data-activate');
    if (id) {
      void setActive(id).then(render);
      return;
    }

    const pickId = input.getAttribute('data-pick');
    if (pickId) {
      if (input.checked) {
        picked.add(pickId);
        const spec = findTool(pickId);
        if (spec && !pickedVersions.has(pickId)) {
          pickedVersions.set(pickId, spec.versions[0]?.version ?? '');
        }
      } else {
        picked.delete(pickId);
      }
      render();
      return;
    }

    const versionId = input.getAttribute('data-version');
    if (versionId) {
      pickedVersions.set(versionId, input.value);
    }
  });

  const slot = await ctx.ui.slot('sidebar', { scroll: false });
  slot.element.appendChild(root);
  ctx.subscriptions.add(slot);

  ctx.subscriptions.add(
    ctx.commands.register('env.open', async () => {
      // Открыть панель значит показать её содержимое: разворачиваем.
      if (collapsed) await ctx.commands.execute('env.collapse', false);
      render();
      return true;
    }, 'Окружения: открыть панель'),
  );

  render();
}
