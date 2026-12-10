/**
 * Проверка новых плагинов в настоящем браузере.
 *
 * ## Зачем отдельно от `node --test`
 *
 * Поддельный DOM в `tests/harness.mjs` не разбирает `innerHTML` и не умеет
 * canvas. Поэтому в Node проверяется логика (команды, события, вызовы
 * сервисов), а здесь — то, что видит пользователь:
 *
 * - панель менеджера плагинов действительно отрисована;
 * - canvas снега создан, растянут на окно и не перехватывает мышь;
 * - панель окружений показывает созданные наборы.
 *
 * Запуск: `npm run test:browser` — страница прогоняет проверки сама.
 */

import { GraphModuleLoader } from '../../src/core/plugin/module-loader';
import type { PluginManifest } from '../../src/core/plugin/source';
// Стили приложения: часть проверок — про раскладку (слоты не должны делить
// высоту поровну). Импорт, а не `<link>`: Vite обрабатывает только то, что
// импортировано из модуля или лежит внутри `root`.
import '../../src/styles/base.css';
import '../../src/styles/layout.css';

interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

interface Slot {
  readonly element: HTMLElement;
  dispose(): void;
}

interface TestContext {
  readonly commands: {
    register(id: string, handler: (args?: unknown) => unknown): { dispose(): void };
    execute(id: string, args?: unknown): Promise<unknown>;
    has(id: string): boolean;
  };
  readonly ui: { readonly slots: Slot[] };
  readonly storage: {
    get(key: string, fallback?: unknown): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
  };
  /** Шина событий: нужна для сквозных проверок «проводник → редактор». */
  readonly events: ReturnType<typeof makeEvents>;
}

const checks: Check[] = [];
const results = document.getElementById('results') as HTMLElement;

function record(name: string, ok: boolean, detail?: string): void {
  checks.push({ name, ok, detail });
}

function render(): void {
  const passed = checks.filter((c) => c.ok).length;

  /*
   * Убрать интерфейс плагинов перед показом отчёта.
   *
   * Проверки монтируют в `document.body` настоящие слоты: проводник, превью,
   * редактор. Они остаются в разметке после прогона и перекрывают отчёт —
   * на скриншоте был виден чужой интерфейс вместо списка проверок.
   */
  for (const child of [...document.body.children]) {
    if (child.id !== 'results') child.remove();
  }

  /*
   * Снять ограничение высоты окна.
   *
   * `base.css` (плагины внедряют его в рантайме, то есть ПОЗЖЕ стилей этой
   * страницы) ставит `html, body { height: 100%; overflow: hidden }` — в IDE
   * прокручиваются панели, а не окно. На странице проверок это обрезало
   * отчёт: из 73 строк было видно 20, и полностраничный скриншот показывал
   * ровно первый экран.
   *
   * Инлайн-стиль с `!important` перебивает таблицу стилей без `!important`,
   * поэтому правило `base.css` здесь проигрывает.
   */
  document.documentElement.style.setProperty('height', 'auto', 'important');
  document.body.style.setProperty('height', 'auto', 'important');
  document.body.style.setProperty('overflow', 'visible', 'important');

  /*
   * Отчёт собирается DOM-узлами, а не строкой `innerHTML`.
   *
   * Через `innerHTML` одна из проверок могла испортить разметку своим
   * `detail`. `textContent` экранирует всё сам, и такой класс ошибок
   * исчезает.
   */
  results.replaceChildren();
  results.style.setProperty('position', 'static', 'important');
  results.style.setProperty('overflow', 'visible', 'important');

  const heading = document.createElement('h1');
  heading.textContent = `${passed === checks.length ? '✓' : '✗'} Плагины в браузере: ${passed}/${checks.length}`;
  results.appendChild(heading);

  const list = document.createElement('ul');
  for (const check of checks) {
    const item = document.createElement('li');
    item.className = check.ok ? 'ok' : 'fail';
    item.textContent = `${check.ok ? '✓' : '✗'} ${check.name}`;
    if (check.detail) {
      const detail = document.createElement('span');
      detail.className = 'detail';
      detail.textContent = ` — ${check.detail}`;
      item.appendChild(detail);
    }
    list.appendChild(item);
  }
  results.appendChild(list);
}

/** Простое хранилище в памяти: как `ctx.storage`, но без Tauri. */
function makeStorage(): TestContext['storage'] {
  const data = new Map<string, unknown>();
  return {
    async get(key, fallback) {
      return data.has(key) ? data.get(key) : fallback;
    },
    async set(key, value) {
      data.set(key, value);
    },
  };
}

/**
 * Загрузить плагин в браузере тем же загрузчиком, что и IDE.
 *
 * Плагин пишется как ESM без сборки, поэтому грузится через
 * `GraphModuleLoader` из `resources/plugins`. Это проверяет и сам загрузчик:
 * если он сломается, проверки ниже упадут.
 */
async function loadPlugin(
  id: string,
  services: Record<string, unknown>,
  events?: ReturnType<typeof makeEvents>,
  capabilities?: ReturnType<typeof makeCapabilities>,
  options?: { storage?: TestContext['storage'] },
): Promise<TestContext> {
  // `publicDir` копирует содержимое `resources/plugins` в корень сборки,
  // поэтому путь — просто `/имя-плагина`, как и в приложении.
  const base = `/${id}`;
  const manifest = (await fetch(`${base}/plugin.json`).then((r) => r.json())) as PluginManifest;
  const entryName = manifest.entry ?? 'index.js';
  const entryCode = await fetch(`${base}/${entryName}`).then((r) => r.text());

  // Стили плагина: `UiHost` вставляет их в `<head>` при активации. Без этого
  // шага проверка подсветки показывала цвет обычного текста — и была права,
  // потому что `.tok-*` действительно не были подключены.
  const styleName = (manifest as { style?: string }).style ?? 'style.css';
  const styleCode = await fetch(`${base}/${styleName}`)
    .then((r) => (r.ok && !(r.headers.get('content-type') ?? '').includes('text/html') ? r.text() : ''))
    .catch(() => '');
  if (styleCode) {
    const style = document.createElement('style');
    style.dataset.pluginId = id;
    style.textContent = styleCode;
    document.head.appendChild(style);
  }

  const module = await new GraphModuleLoader().load({
    manifest,
    entryCode,
    entryPath: entryName,
    // Многофайловый плагин читает свои модули отсюда.
    async readFile(path: string): Promise<string> {
      // Загрузчик передаёт путь внутри плагина; он может начинаться с `/`,
      // поэтому двойной слэш схлопываем — иначе сервер отдаст 404.
      const clean = path.replace(/^\/+/, '');
      const response = await fetch(`${base}/${clean}`);
      if (!response.ok) throw new Error(`нет файла ${path} (${response.status})`);

      // Vite-preview отдаёт `index.html` со статусом 200 на любой
      // несуществующий путь (SPA-fallback). Без этой проверки загрузчик
      // «находил» бы модуль и получал HTML вместо кода.
      const type = response.headers.get('content-type') ?? '';
      if (type.includes('text/html')) {
        throw new Error(`нет файла ${path} (SPA-fallback вернул HTML)`);
      }
      return response.text();
    },
  });

  const slots: Slot[] = [];
  const commands = new Map<string, (args?: unknown) => unknown>();
  // Хранилище можно передать снаружи: проверке групп нужно подготовить
  // состояние до активации плагина.
  const storage = options?.storage ?? makeStorage();

  const ctx = {
    manifest,
    commands: {
      register(name: string, handler: (args?: unknown) => unknown) {
        commands.set(name, handler);
        return { dispose: () => commands.delete(name) };
      },
      async execute(name: string, args?: unknown) {
        return commands.get(name)?.(args);
      },
      has: (name: string) => commands.has(name),
    },
    events: events ?? makeEvents(),
    ui: {
      async slot(
        region: string,
        options?: { grow?: boolean; position?: string; tier?: string; scroll?: boolean },
      ) {
        const element = document.createElement('div');
        // Классы и атрибуты как у настоящего `UiHost.mountSlot`: без них
        // проверка раскладки измеряла бы пустой div. `data-position` важен
        // особо — от него зависит правило `.ide-slot[data-position="fixed"]`,
        // на котором виджет BTC и пропадал.
        element.className = 'ide-slot';
        element.dataset.region = region;
        element.dataset.grow = options?.grow ? 'true' : 'false';
        element.dataset.position = options?.position ?? 'relative';
        element.dataset.tier = options?.tier ?? (region === 'overlay' ? 'overlay' : 'normal');
        // Как в ядре: `scroll: false` ставит `overflow: hidden` инлайном.
        // Именно эта обрезка и прятала виджет, поэтому заглушка обязана её
        // воспроизводить — иначе проверка «карточка видна» ничего не стоит.
        if (!options?.scroll) element.style.overflow = 'hidden';
        // Приблизительно как в `ZIndexPool`: модалки слоя `overlay` выше.
        element.style.zIndex = element.dataset.tier === 'normal' ? '100' : '1000';
        document.body.appendChild(element);
        const handle: Slot = { element, dispose: () => element.remove() };
        slots.push(handle);
        return handle;
      },
      notify() {
        return { dispose() {} };
      },
      async confirm() {
        return true;
      },
      async prompt() {
        return null;
      },
      get slots() {
        return slots;
      },
    },
    services: { get: async (name: string) => services[name] },
    storage,
    // IO-шина: плагины публикуют выходы (`editor:opened`) и подписываются
    // на входы. Без `publish` активация редактора падала.
    io: {
      async open() {},
      async publish() {
        return { code: 200 } as unknown;
      },
      async onInput() {
        return { dispose() {} };
      },
      async subscribe() {
        return { dispose() {} };
      },
      async inject() {
        return { code: 200 } as unknown;
      },
    },
    // Горячие клавиши: редактор регистрирует Ctrl+S, Ctrl+Z и прочие.
    keybindings: {
      register() {
        return { dispose() {} };
      },
      isTaken() {
        return false;
      },
      list() {
        return [];
      },
    },
    capabilities: capabilities ?? makeCapabilities(),
    subscriptions: { add: () => ({ dispose() {} }), size: 0 },
    log: { info() {}, warn() {}, error() {}, debug() {} },
    env: { dirs: async () => ({}), app: { version: 'test' } },
  };

  await (module as { activate?: (c: unknown) => Promise<void> }).activate?.(ctx);
  return ctx as unknown as TestContext;
}

/**
 * Рабочий реестр capabilities.
 *
 * Плагины общаются через `provide`/`find`: `syntax` публикует `syntax.api`,
 * редактор его ищет. Заглушка без `provide` валила активацию `syntax` —
 * и сквозная проверка редактора не могла даже начаться.
 *
 * @param {Map<string, unknown>} [store] общий реестр для нескольких плагинов
 */
function makeCapabilities(store = new Map<string, unknown>()): {
  provide(id: string, api: unknown): Promise<{ ok: boolean }>;
  find(id: string): Promise<{ api: unknown; version: string } | null>;
  handle(pluginId: string, id: string): Promise<{ api: unknown } | null>;
  all(id: string): Promise<Array<{ api: unknown }>>;
  list(): Promise<Array<{ id: string }>>;
  waitFor(id: string): Promise<{ api: unknown; version: string } | null>;
  onChange(): { dispose(): void };
  inject(): Promise<{ ok: boolean }>;
} {
  return {
    async provide(id, api) {
      store.set(id, api);
      // `PluginStatusResult`: плагины проверяют `status.code !== 200`.
      return { ok: true, code: 200 } as unknown as { ok: boolean };
    },
    async find(id) {
      return store.has(id) ? { api: store.get(id), version: '1.0.0' } : null;
    },
    async handle(_pluginId, id) {
      return store.has(id) ? { api: store.get(id) } : null;
    },
    async all(id) {
      return store.has(id) ? [{ api: store.get(id) }] : [];
    },
    async list() {
      return [...store.keys()].map((id) => ({ id }));
    },
    async waitFor(id) {
      return store.has(id) ? { api: store.get(id), version: '1.0.0' } : null;
    },
    onChange() {
      return { dispose() {} };
    },
    async inject() {
      return { ok: true };
    },
  };
}

/** HTML всех слотов плагина. */
function htmlOf(ctx: TestContext): string {
  return ctx.ui.slots.map((s) => s.element.innerHTML).join('');
}

/**
 * Рабочая шина событий.
 *
 * Раньше заглушка игнорировала `on`, поэтому плагин, подписанный на событие,
 * никогда его не получал — и сквозные проверки были невозможны.
 */
function makeEvents(): {
  emit(name: string, payload?: unknown): void;
  on(name: string, listener: (payload: unknown) => void): { dispose(): void };
  log: Array<{ name: string; payload: unknown }>;
} {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const log: Array<{ name: string; payload: unknown }> = [];

  return {
    log,
    emit(name, payload) {
      log.push({ name, payload });
      for (const listener of listeners.get(name) ?? []) {
        try {
          listener(payload);
        } catch (error) {
          console.error(`[test:event:${name}]`, error);
        }
      }
    },
    on(name, listener) {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      set.add(listener);
      return { dispose: () => set.delete(listener) };
    },
  };
}

/**
 * Смонтировать редактор и открыть в нём файл через событие проводника.
 *
 * Проверяет весь путь, а не отдельные звенья: клик в дереве → событие
 * `explorer:fileOpen` → редактор читает файл → вкладка → отрисовка.
 * Раньше тесты смотрели только на эмит события, поэтому пропустили, что
 * файл в редакторе не появляется.
 */
async function mountEditorWithFile(): Promise<{
  tabs: string[];
  text: string;
  highlighted: boolean;
  tokenColored: boolean;
  tokenColor: string;
  highlightSample: string;
  visible: boolean;
  width: number;
  height: number;
}> {
  // Настоящая раскладка: регионы и слоты с теми же классами, что в IDE.
  // `#results` не трогаем: в нём отчёт, и его потеря оставляла пустую
  // страницу вместо результата. Раскладку уводим за экран — она нужна для
  // измерений, а не для показа, и не должна перекрывать отчёт.
  for (const old of document.querySelectorAll('.ide-shell')) old.remove();
  const shell = document.createElement('div');
  shell.className = 'ide-shell';
  shell.style.cssText =
    'position:fixed;left:-20000px;top:0;width:1200px;height:800px;opacity:0;pointer-events:none;';

  const main = document.createElement('div');
  main.className = 'ide-region ide-main';
  main.dataset.region = 'main';
  // Высота обязательна: `main` — grid-область, а без сетки у неё нулевая
  // высота, и слот редактора измерялся бы как 0×0.
  main.style.cssText = 'display:flex;flex-direction:column;width:1200px;height:800px;';
  shell.appendChild(main);
  document.body.appendChild(shell);

  const files = new Map<string, string>([
    ['C:\\proj\\main.rs', 'fn main() {\n    let x = 1;\n}\n'],
  ]);

  const fs = {
    async readText(path: string) {
      if (!files.has(path)) throw new Error(`NOT_FOUND: ${path}`);
      const content = files.get(path) ?? '';
      return { content, size: content.length, mtime: 1, encoding: 'utf-8', eol: '\n' };
    },
    async writeText(path: string, content: string) {
      files.set(path, content);
      return { isFile: true, isDir: false, size: content.length, mtime: 1 };
    },
    async stat() {
      return { isFile: true, isDir: false, size: 1, mtime: 1 };
    },
    async readDir() {
      return [];
    },
    async exists() {
      return false;
    },
    async mkdir() {},
    async remove() {},
    async rename() {},
    async homeDir() {
      return 'C:\\';
    },
    async reveal() {},
    async open() {},
  };

  // Регистр: `syntax` → `syntax-rust` → `editor`, как в IDE.
  const registry = new Map<string, { id: string; extensions: string[] }>();
  const syntaxApi = {
    register(provider: { id: string; extensions: string[] }) {
      registry.set(provider.id, provider);
      return { ok: true };
    },
    detect(path: string) {
      const ext = path.split('.').pop() ?? '';
      for (const language of registry.values()) {
        if (language.extensions.includes(ext)) return language;
      }
      return null;
    },
    open() {
      return null;
    },
    list: () => [...registry.values()],
  };

  // `syntax` и `syntax-rust` дают подсветку; `editor` монтируется в `main`.
  // Шина событий и реестр capabilities общие: иначе редактор не услышит
  // проводник и не найдёт `syntax.api`.
  const events = makeEvents();
  const capabilities = makeCapabilities();
  for (const id of ['syntax', 'syntax-rust']) {
    await loadPlugin(id, { 'syntax.api': syntaxApi }, events, capabilities);
  }

  const ctx = await loadPlugin(
    'editor',
    { 'core.fs': fs, 'syntax.api': syntaxApi },
    events,
    capabilities,
  );

  // Слот редактора должен попасть в регион `main`, иначе он вне раскладки.
  const slot = ctx.ui.slots[0];
  if (slot && !main.contains(slot.element)) main.appendChild(slot.element);

  // Имитируем клик в проводнике.
  events.emit('explorer:fileOpen', { path: 'C:\\proj\\main.rs', name: 'main.rs' });

  // Даём отработать асинхронному чтению файла и отрисовке.
  await new Promise((resolve) => setTimeout(resolve, 500));

  // Только сами вкладки: `.editor-tab` содержит подпись и кнопку закрытия,
  // и селектор по `[role=tab]` цеплял бы ещё и подпись.
  const tabs = [...main.querySelectorAll('.editor-tab')].map(
    (el) => el.querySelector('.editor-tab-label')?.textContent?.trim() ?? '',
  );

  const textarea = main.querySelector('textarea');
  const highlight = main.querySelector('.aroma-highlight');
  const rect = textarea?.getBoundingClientRect();

  // Вычисленный цвет токена: если CSS плагина syntax не подключён, он
  // совпадёт с цветом обычного текста.
  const keyword = highlight?.querySelector('.tok-keyword');
  const tokenColor = keyword ? getComputedStyle(keyword).color : '';
  const fgColor = highlight ? getComputedStyle(highlight).color : '';

  return {
    tabs,
    text: textarea?.value ?? '',
    highlighted: Boolean(highlight?.innerHTML?.includes('tok-')),
    tokenColored: tokenColor !== '' && tokenColor !== fgColor,
    tokenColor,
    highlightSample: highlight?.innerHTML?.slice(0, 60) ?? 'нет подсветки',
    visible: Boolean(rect && rect.width > 0 && rect.height > 0),
    width: rect?.width ?? 0,
    height: rect?.height ?? 0,
  };
}

async function run(): Promise<void> {
  // --- Менеджер плагинов -------------------------------------------------

  try {
    const ctx = await loadPlugin('plugins-manager', {
      'plugins.registry': {
        async list() {
          return [
            {
              id: 'editor',
              name: 'Editor',
              version: '1.2.0',
              description: 'Редактор с вкладками',
              source: 'bundled',
              root: '/plugins/editor',
              valid: true,
              enabled: true,
              active: true,
            },
            {
              id: 'my-plugin',
              name: 'My Plugin',
              version: '0.1.0',
              source: 'user',
              root: '/plugins/my-plugin',
              valid: true,
              enabled: false,
              active: false,
            },
            {
              id: 'broken',
              name: 'Broken',
              version: '0.0.1',
              source: 'user',
              root: '/plugins/broken',
              valid: false,
              error: 'файл входа не найден: index.js',
              enabled: true,
              active: false,
            },
          ];
        },
        async rescan() {},
      },
      'plugins.install': {
        async installFromZip() {
          throw new Error('не должен вызываться');
        },
        async uninstall() {},
        async setEnabled() {
          return [];
        },
        async userDir() {
          return '/plugins';
        },
      },
    });

    // Модалка создаётся по команде: до неё слотов нет.
    record('менеджер: до открытия ничего не занимает', ctx.ui.slots.length === 0);

    await ctx.commands.execute('plugins.open');

    const html = htmlOf(ctx);
    record('менеджер: панель отрисована', html.includes('aroma-plugins__item'));
    record('менеджер: имя видно', html.includes('My Plugin'));
    record('менеджер: версия видна', html.includes('1.2.0'));
    record('менеджер: источник подписан', html.includes('встроенный'));
    record('менеджер: отключённый приглушён', html.includes('aroma-plugins__item--off'));
    record('менеджер: ошибка загрузки видна', html.includes('файл входа не найден'));
    record('менеджер: у пользовательского есть удаление', html.includes('data-remove="my-plugin"'));
    record('менеджер: у встроенного нет удаления', !html.includes('data-remove="editor"'));

    // Модалка, а не панель: она должна перекрывать интерфейс.
    const overlay = ctx.ui.slots.find((s) => s.element.querySelector('.ide-modal-backdrop'));
    record('менеджер: модалка в overlay', Boolean(overlay));

    // Лента вкладок: «Все» плюс кнопка создания группы. Без неё группы
    // не к чему привязать.
    record('менеджер: вкладка «Все» есть', html.includes('data-tab="all"'));
    record('менеджер: кнопка новой группы есть', html.includes('data-action="add-group"'));

    // Переключатель — единственный способ включить плагин мышью.
    const toggle = ctx.ui.slots[0]?.element.querySelector('[data-toggle="my-plugin"]');
    record('менеджер: переключатель на месте', Boolean(toggle));

    // Ключевой баг: после отключения тумблер исчезал вместе с панелью.
    // Проверяем, что при `enabled: false` переключатель остаётся в разметке.
    const offItem = ctx.ui.slots[0]?.element.querySelector(
      '.aroma-plugins__item--off [data-toggle="my-plugin"]',
    );
    record('менеджер: у отключённого тумблер остался', Boolean(offItem));

    // Выбор группы на вкладке «Все»: пустой список групп — только заглушка.
    const groupSelect = ctx.ui.slots[0]?.element.querySelector('[data-group-of="editor"]');
    record('менеджер: выбор группы у плагина есть', Boolean(groupSelect));
  } catch (error) {
    record('менеджер: панель отрисована', false, String(error));
  }

  // --- Менеджер: группа с плагинами --------------------------------------

  try {
    // Группа уже в хранилище: проверяем вкладку, участников и кнопку
    // активации — то, ради чего группы и делались.
    const storage = makeStorage();
    await storage.set('plugin-groups', {
      groups: [{ id: 'g-work', name: 'Работа', plugins: ['editor'] }],
      activeTab: 'all',
    });

    const ctx = await loadPlugin(
      'plugins-manager',
      {
        'plugins.registry': {
          async list() {
            return [
              {
                id: 'editor',
                name: 'Editor',
                version: '1.2.0',
                source: 'bundled',
                root: '/p/editor',
                valid: true,
                enabled: true,
                active: true,
              },
              {
                id: 'snowfall',
                name: 'Snowfall',
                version: '1.0.0',
                source: 'bundled',
                root: '/p/snowfall',
                valid: true,
                enabled: true,
                active: true,
              },
            ];
          },
          async rescan() {},
        },
        'plugins.install': {
          async installFromZip() {
            throw new Error('не должен вызываться');
          },
          async uninstall() {},
          async setEnabled() {
            return [];
          },
          async userDir() {
            return '/p';
          },
        },
      },
      undefined,
      undefined,
      { storage },
    );

    // Вкладки рисуются при открытии окна: до команды их нет.
    await ctx.commands.execute('plugins.open');
    let html = htmlOf(ctx);

    record('группы: вкладка группы отрисована', html.includes('data-tab="g-work"'), 'g-work');
    record('группы: название группы видно', html.includes('Работа'));

    // Переключаемся на вкладку группы.
    const tab = ctx.ui.slots[0]?.element.querySelector('[data-tab="g-work"]');
    tab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    html = htmlOf(ctx);

    record('группы: кнопка активации появилась', html.includes('data-action="activate-group"'));
    record('группы: галочка «в группе» есть', html.includes('data-member="editor"'));
    record(
      'группы: у плагина вне группы галочка не отмечена',
      /data-member="snowfall"\s*\/>/.test(html.replace(/\s+/g, ' ')) ||
        !/data-member="snowfall"[^>]*checked/.test(html),
    );
  } catch (error) {
    record('группы: вкладка группы отрисована', false, String(error));
  }

  // --- Превью Markdown ----------------------------------------------------

  try {
    // Пункт меню живёт в проводнике, поэтому нужен его API.
    const menuItems: Array<{
      label: string;
      when?: (info: { path: string; isDir: boolean; name: string }) => boolean;
      run: (info: { path: string; isDir: boolean; name: string }) => void;
    }> = [];
    const explorerApi = {
      addMenuItem(spec: (typeof menuItems)[number]) {
        menuItems.push(spec);
        return { dispose() {} };
      },
      addOpenHandler() {
        return { dispose() {} };
      },
      rootPath: () => 'C:\\proj',
    };

    // Превью открывается вкладкой через `editor.api.openView`. Заглушка
    // повторяет контракт и монтирует содержимое в документ — так проверки
    // ниже видят настоящий DOM, а не только факт вызова.
    const views: Array<{ id: string; name: string; spec: { render: () => HTMLElement } }> = [];
    const editorApi = {
      openView(id: string, name: string, spec: { render: () => HTMLElement }) {
        views.push({ id, name, spec });
        const host = document.createElement('div');
        host.className = 'editor-view';
        document.body.appendChild(host);
        host.appendChild(spec.render());
      },
      isViewOpen: (id: string) => views.some((v) => v.id === id),
    };

    // Провайдеры публикуются ДО активации: плагин ждёт их через `waitFor`,
    // а заглушка `waitFor` не ждёт появления провайдера.
    const capabilities = makeCapabilities();
    await capabilities.provide('explorer.api', explorerApi);
    await capabilities.provide('editor.api', editorApi);

    const ctx = await loadPlugin(
      'read_readme',
      {
        'core.fs': {
          async stat() {
            return { isFile: true, isDir: false, size: 64 };
          },
          async readFile() {
            // Два заголовка обязательны: при одном оглавление скрывается —
            // колонка из одной строки только занимает место.
            return (
              '# Заголовок\n\nТекст с **жирным**.\n\n## Раздел\n\n' +
              '| a | b |\n|---|---|\n| 1 | 2 |\n'
            );
          },
        },
      },
      undefined,
      capabilities,
    );

    record('превью: пункт меню добавлен', menuItems.length === 1, `${menuItems.length}`);
    record(
      'превью: пункт только для .md',
      Boolean(
        menuItems[0]?.when?.({ path: 'C:\\p\\a.md', isDir: false, name: 'a.md' }) &&
          !menuItems[0]?.when?.({ path: 'C:\\p\\a.rs', isDir: false, name: 'a.rs' }),
      ),
    );

    await ctx.commands.execute('markdown.preview', { path: 'C:\\p\\README.md' });

    // Превью живёт вкладкой редактора, а не модалкой: `.md-preview` должен
    // оказаться в хосте вкладок, иначе он никуда не примонтирован.
    const card = document.querySelector<HTMLElement>('.md-preview');
    record('превью: вкладка создана', Boolean(card));
    record('превью: заголовок отрисован', Boolean(card?.querySelector('h1')));
    record('превью: таблица отрисована', Boolean(card?.querySelector('table')));
    record(
      'превью: оглавление есть',
      Boolean(card?.querySelector('.md-preview__toc-link')),
      card?.querySelectorAll('.md-preview__toc-link').length.toString() ?? '0',
    );

    // Модалки быть не должно: превью открывается в ленте вкладок.
    //
    // Проверяем именно вложенность в модалку, а не отсутствие
    // `.ide-modal-backdrop` в документе: модалка менеджера плагинов с
    // предыдущих проверок всё ещё висит в DOM, и глобальная проверка ловила
    // бы её, а не превью.
    record('превью: не в модалке', card?.closest('.ide-modal-backdrop') === null);

    const rect = card?.getBoundingClientRect();
    record(
      'превью: видно',
      Boolean(rect && rect.width > 0 && rect.height > 0),
      rect ? `${Math.round(rect.width)}×${Math.round(rect.height)}` : 'нулевой размер',
    );
  } catch (error) {
    record('превью: вкладка создана', false, String(error));
  }

  // --- Проводник: пустой проект -------------------------------------------
  //
  // Главная регрессия: в пустой папке нечем создать файл. ПКМ не открывал
  // меню (обработчик сравнивал `e.target` с контейнером, а там лежала
  // заглушка «Папка пуста»), поэтому проверяем и меню, и кнопку «+».

  try {
    const created: string[] = [];
    const explorerCtx = await loadPlugin(
      'explorer',
      {
        'core.fs': {
          async stat() {
            return { isFile: false, isDir: true };
          },
          async readDir() {
            // Пустая папка: ни одного файла.
            return [];
          },
          async writeFile(/** @type {string} */ path: string) {
            created.push(path);
            return { isFile: true, isDir: false, size: 0, mtime: 1 };
          },
          async mkdir() {},
          async exists() {
            return false;
          },
        },
        'fs.tools': { watch: async () => ({ dispose() {} }) },
      },
      undefined,
      makeCapabilities(),
    );

    await explorerCtx.commands.execute('explorer.openProject', { path: 'C:\\empty' });
    await new Promise((resolve) => setTimeout(resolve, 80));

    const treeEl = document.querySelector<HTMLElement>('.explorer-tree');
    record('проводник: дерево отрисовано', Boolean(treeEl));

    // Кнопка «+» в шапке: главный способ начать работу в пустом проекте.
    const newFileBtn = document.querySelector<HTMLElement>(
      '.explorer-header-btn[data-action="new-file"]',
    );
    record('проводник: кнопка «+» есть', Boolean(newFileBtn));
    record(
      'проводник: кнопка «+» видима',
      Boolean(newFileBtn && newFileBtn.getBoundingClientRect().width > 0),
      newFileBtn ? `${Math.round(newFileBtn.getBoundingClientRect().width)}px` : 'нет',
    );

    // Клик по «+» открывает поле ввода прямо в дереве, а не модалку.
    newFileBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 80));

    const inlineInput = document.querySelector<HTMLInputElement>('.explorer-inline-input');
    record('проводник: поле ввода имени появилось', Boolean(inlineInput));
    record(
      'проводник: поле получило фокус',
      document.activeElement === inlineInput,
      document.activeElement?.className ?? 'ничего',
    );
    record(
      'проводник: имя вводится не в модалке',
      // Проверяем вложенность поля, а не отсутствие `.ide-modal-backdrop` в
      // документе: модалка менеджера плагинов с предыдущих проверок всё ещё
      // висит в DOM, и глобальная проверка ловила бы её.
      Boolean(inlineInput) && inlineInput?.closest('.ide-modal-backdrop') === null,
      'поле ввода живёт в дереве',
    );

    // Ввод имени и Enter создают файл.
    if (inlineInput) {
      inlineInput.value = 'main.ts';
      inlineInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    record(
      'проводник: файл создан',
      created.some((p) => p.endsWith('main.ts')),
      created.join(', ') || 'ничего не создано',
    );

    // ПКМ по пустому месту открывает меню проекта, а не меню браузера.
    const tree2 = document.querySelector<HTMLElement>('.explorer-tree');
    if (tree2) {
      const event = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 40,
        clientY: 40,
      });
      tree2.dispatchEvent(event);
      await new Promise((resolve) => setTimeout(resolve, 60));
      record('проводник: ПКМ по пустому месту отменяет меню браузера', event.defaultPrevented);
      record(
        'проводник: ПКМ открывает меню проекта',
        Boolean(document.querySelector('.explorer-menu')),
      );
    }
  } catch (error) {
    record('проводник: пустой проект', false, String(error));
  }

  // --- Снег --------------------------------------------------------------

  try {
    await loadPlugin('snowfall', {});
    const canvas = document.querySelector<HTMLCanvasElement>('.aroma-snowfall');
    record('снег: canvas создан', Boolean(canvas));
    record(
      'снег: не перехватывает мышь',
      canvas ? getComputedStyle(canvas).pointerEvents === 'none' : false,
      canvas ? getComputedStyle(canvas).pointerEvents : 'нет canvas',
    );
    record('снег: скрыт от скринридеров', canvas?.getAttribute('aria-hidden') === 'true');
    record(
      'снег: ниже модальных окон',
      canvas ? Number(getComputedStyle(canvas).zIndex) < 1000 : false,
      canvas ? `z-index ${getComputedStyle(canvas).zIndex}` : '',
    );
    // Растянут на окно: иначе снег рисовался бы в углу.
    record(
      'снег: растянут на окно',
      canvas ? canvas.width >= window.innerWidth && canvas.height >= window.innerHeight : false,
      canvas ? `${canvas.width}×${canvas.height}` : '',
    );
  } catch (error) {
    record('снег: canvas создан', false, String(error));
  }

  // --- Окружения ---------------------------------------------------------

  try {
    const ctx = await loadPlugin('environments', {});

    // По умолчанию панель свёрнута: она не должна занимать место постоянно.
    let html = htmlOf(ctx);
    record('окружения: по умолчанию свёрнуты', html.includes('data-action="expand"'));
    record('окружения: развёрнутого списка нет', !html.includes('aroma-env__item'));

    await ctx.commands.execute('env.create', {
      name: 'Node 22',
      tools: [{ id: 'node', version: '22.1.0', path: 'D:\\envs\\node22', bin: 'bin' }],
    });
    await ctx.commands.execute('env.open');

    html = htmlOf(ctx);
    record('окружения: после открытия развёрнуты', html.includes('data-action="collapse"'));
    record('окружения: панель отрисована', html.includes('aroma-env__item'));
    record('окружения: имя видно', html.includes('Node 22'));
    record('окружения: версия инструмента видна', html.includes('22.1.0'));
    record('окружения: выбор окружения есть', html.includes('data-activate='));

    // «Плюс» — единственный способ добавить инструменты; без него непонятно,
    // как начать.
    record('окружения: плюс на месте', html.includes('data-action="picker"'));

    // Открываем выбор инструментов: должны появиться галочки.
    const addButton = ctx.ui.slots[0]?.element.querySelector('[data-action="picker"]');
    addButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    html = htmlOf(ctx);
    record('окружения: выбор инструментов открылся', html.includes('aroma-env__picker'));
    record('окружения: инструменты с галочками', html.includes('data-pick="node"'));
    record('окружения: Python в списке', html.includes('data-pick="python"'));
  } catch (error) {
    record('окружения: панель отрисована', false, String(error));
  }

  // --- Иконки проводника -------------------------------------------------

  try {
    const { iconFor } = await import(
      '../../src-tauri/resources/plugins/explorer/lib/icons.js'
    );

    // Раньше все файлы были `📄`: именно это и было багом.
    const glyphs = new Set(
      ['main.rs', 'style.css', 'package.json', 'README.md'].map((n) => iconFor(n).glyph),
    );
    record('иконки: типы различаются', glyphs.size >= 4, [...glyphs].join(' '));
    record('иконки: Rust узнаётся', iconFor('main.rs').kind === 'Rust');
    record('иконки: package.json — npm', iconFor('package.json').kind === 'npm');
  } catch (error) {
    record('иконки: типы различаются', false, String(error));
  }

  // --- График биткоина ---------------------------------------------------

  try {
    // Настоящая раскладка: регион `overlay` с теми же классами, что в IDE.
    // Без неё проверялось бы только наличие разметки, а не то, видно ли
    // карточку. Именно этого не хватало: виджет монтировался и работал, но
    // был срезан `overflow` слота, и ни одна проверка этого не замечала.
    const shell = document.createElement('div');
    shell.className = 'ide-shell';
    shell.style.cssText = 'position:fixed;inset:0;pointer-events:none;';
    const overlay = document.createElement('div');
    overlay.className = 'ide-region ide-overlay';
    overlay.dataset.region = 'overlay';
    shell.appendChild(overlay);
    document.body.appendChild(shell);

    // Сеть в проверке не нужна, но `fetch` подменяем **после** загрузки
    // плагина: загрузчик читает `plugin.json` и `index.js` тем же `fetch`,
    // и подмена до него ломала бы загрузку.
    const originalFetch = globalThis.fetch;
    const ctx = await loadPlugin('bitcoin', {});

    // Заглушка `ui.slot` вешает слот на `body`; переносим его в настоящий
    // регион, чтобы позиционирование считалось от `overlay`, как в IDE.
    const slot = ctx.ui.slots.at(-1);
    if (slot) overlay.appendChild(slot.element);

    const priceBody = JSON.stringify({ bitcoin: { usd: 67_432.18, usd_24h_change: 2.31 } });
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      async json() {
        return JSON.parse(priceBody);
      },
      async text() {
        return priceBody;
      },
    })) as unknown as typeof fetch;

    // Первый запрос ушёл при активации (с настоящей сетью — он мог не
    // пройти). Просим обновление явно, уже с подменой.
    await ctx.commands.execute('bitcoin.refresh');
    await new Promise((resolve) => setTimeout(resolve, 100));
    globalThis.fetch = originalFetch;

    const card = document.querySelector<HTMLElement>('.aroma-btc');
    record('btc: карточка создана', Boolean(card));

    const style = card ? getComputedStyle(card) : null;
    // `fixed` внутри ОБЫЧНОГО слота `overlay` (без `position: 'fixed'`):
    // только так карточка отсчитывается от окна. Модальный слот создал бы
    // containing block, и карточка привязалась бы к нулевому боксу слота.
    record(
      'btc: закреплена в правом нижнем углу',
      style?.position === 'fixed' && style.right !== 'auto' && style.bottom !== 'auto',
      style ? `position=${style.position} right=${style.right} bottom=${style.bottom}` : '',
    );
    record(
      'btc: слот не модальный',
      slot?.element.dataset.position !== 'fixed',
      `data-position=${slot?.element.dataset.position}`,
    );

    // Главное: карточка должна быть видна. Ненулевой размер и попадание в
    // окно — именно то, чего не хватало.
    const rect = card?.getBoundingClientRect() ?? null;
    record(
      'btc: карточка видна на экране',
      Boolean(rect && rect.width > 0 && rect.height > 0),
      rect ? `${Math.round(rect.width)}×${Math.round(rect.height)}` : 'нулевой размер',
    );
    record(
      'btc: карточка в пределах окна',
      Boolean(
        rect &&
          rect.right > 0 &&
          rect.bottom > 0 &&
          rect.left < window.innerWidth &&
          rect.top < window.innerHeight,
      ),
      rect ? `left=${Math.round(rect.left)} top=${Math.round(rect.top)}` : '',
    );

    // Клик по центру карточки должен попадать в неё: обрезанный `overflow`
    // элемент не проходит hit-test, хотя прямоугольник у него есть.
    const hit = rect
      ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : null;
    record(
      'btc: карточка не срезана слоем',
      Boolean(hit && hit.closest('.aroma-btc')),
      hit ? hit.className || hit.tagName : 'мимо',
    );

    const priceText = card?.querySelector('.aroma-btc__price')?.textContent ?? '';
    record('btc: цена показана', /\d/.test(priceText), priceText);

    const chart = card?.querySelector('canvas');
    record('btc: график есть', Boolean(chart));
    record(
      'btc: график нарисован',
      chart ? chart.width > 0 && chart.height > 0 : false,
      chart ? `${chart.width}×${chart.height}` : '',
    );

    // Скрытие — единственный способ убрать виджет с глаз. Сравниваем до и
    // после: проверять только «стало false» нельзя — виджет мог быть уже
    // скрыт, и тогда проверка прошла бы впустую.
    const before = card?.dataset.visible;
    await ctx.commands.execute('bitcoin.toggle');
    const after = card?.dataset.visible;
    record(
      'btc: скрывается по команде',
      before !== after && after === 'false',
      `${before} → ${after}`,
    );

    shell.remove();
  } catch (error) {
    record('btc: карточка создана', false, String(error));
  }

  // --- Раскладка: слоты не должны делить высоту поровну ------------------

  try {
    // Настоящий `UiHost` здесь не поднять (нужен Tauri), но правило CSS —
    // источник бага. Проверяем, что оно загружено и не растягивает слоты.
    const probe = document.createElement('div');
    probe.className = 'ide-slot';
    document.body.appendChild(probe);
    const flex = getComputedStyle(probe).flex;
    record(
      'раскладка: слот не растягивается по умолчанию',
      !flex.startsWith('1 1'),
      flex || 'нет правила',
    );

    probe.dataset.grow = 'true';
    const grown = getComputedStyle(probe).flex;
    record('раскладка: grow растягивает слот', grown.startsWith('1 1'), grown);

    probe.remove();
  } catch (error) {
    record('раскладка: слот не растягивается по умолчанию', false, String(error));
  }

  // --- Редактор: файл из проводника действительно появляется ------------

  try {
    // Это сквозная проверка: проводник эмитит событие, редактор его ловит и
    // показывает текст. Раньше тесты проверяли только эмит — и не замечали,
    // что файл в редакторе не появляется.
    const doc = await mountEditorWithFile();

    record('редактор: вкладка создана', doc.tabs.includes('main.rs'), doc.tabs.join(', '));
    record('редактор: текст загружен', doc.text.includes('fn main'), doc.text.slice(0, 40));
    record('редактор: подсветка применилась', doc.highlighted, doc.highlightSample);
    // Класс `tok-keyword` бесполезен, если CSS плагина `syntax` не подключён:
    // цвет остался бы цветом текста. Проверяем вычисленный цвет.
    record(
      'редактор: токен окрашен',
      doc.tokenColored,
      `цвет токена: ${doc.tokenColor}`,
    );
    record(
      'редактор: textarea видна',
      doc.visible,
      doc.visible ? `${doc.width}×${doc.height}` : 'нулевой размер',
    );
  } catch (error) {
    record('редактор: вкладка создана', false, String(error));
  }

  render();
  document.title = checks.every((c) => c.ok)
    ? `OK ${checks.length}/${checks.length}`
    : `FAIL ${checks.filter((c) => c.ok).length}/${checks.length}`;
  (window as unknown as { __checks: Check[] }).__checks = checks;
}

// Ошибка вне `try` внутри `run()` не должна оставлять пустую страницу:
// иначе причина падения не видна ни в тесте, ни при отладке.
void run().catch((error: unknown) => {
  record('страница проверок: запуск', false, String(error));
  render();
  document.title = `FAIL ${checks.filter((c) => c.ok).length}/${checks.length}`;
  console.error('[plugins-check]', error);
});

