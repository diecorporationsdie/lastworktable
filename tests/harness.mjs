/**
 * Тестовый харнесс для плагинов LAST WORK TABLE.
 *
 * Зачем: плагин — это ESM-файл, который грузится через blob-URL и получает
 * `PluginContext`. Проверять его в браузере вручную — это регрессии, которые
 * замечают пользователи. Здесь контекст воспроизводится целиком: команды,
 * события, хранилище, UI, IO, capabilities, логгер.
 *
 * Запуск:
 *
 * ```bash
 * node --test tests/plugins.test.mjs
 * ```
 *
 * Харнесс намеренно не тянет DOM-библиотеки: плагин, которому нужен
 * `document`, должен сам решать, как его получить. `FakeUiHost` создаёт
 * настоящие элементы через `document`, если он есть в окружении, и отдаёт
 * заглушку, если нет.
 */

import { readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * @typedef {{ dispose(): void }} Disposable
 * @typedef {{ code: number; message?: string; value?: unknown; deliveredTo?: number }} StatusResult
 */

/**
 * Минимальный DOM для тестов UI-плагинов.
 *
 * Зачем свой, а не jsdom: плагины пользуются очень узким набором API
 * (`createElement`, `appendChild`, `classList`, `dataset`, `addEventListener`),
 * а jsdom — это зависимость и десятки мегабайт. Здесь реализовано ровно то,
 * что нужно, и если плагин начнёт требовать больше — тест это покажет.
 *
 * Настоящий DOM подставляется, если он уже есть в окружении.
 */
class StubClassList {
  #set = new Set();

  add(...names) {
    for (const name of names) this.#set.add(name);
  }

  remove(...names) {
    for (const name of names) this.#set.delete(name);
  }

  toggle(name, force) {
    const has = this.#set.has(name);
    const next = force === undefined ? !has : Boolean(force);
    if (next) this.#set.add(name);
    else this.#set.delete(name);
    return next;
  }

  contains(name) {
    return this.#set.has(name);
  }

  toString() {
    return [...this.#set].join(' ');
  }
}

class StubElement {
  constructor(tagName) {
    this.tagName = String(tagName ?? 'div').toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.classList = new StubClassList();
    this.dataset = {};
    this.style = {
      setProperty() {},
      removeProperty() {},
      getPropertyValue: () => '',
      cssText: '',
    };
    this.attributes = new Map();
    this._listeners = new Map();
    this._html = '';
    this._text = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.checked = false;
    this.tabIndex = -1;
    this.title = '';
    this.type = '';
    this.placeholder = '';
    this.spellcheck = true;
  }

  /**
   * Поддельный 2D-контекст canvas.
   *
   * Плагины, которые рисуют (снег), не должны падать в тестах из-за
   * отсутствия настоящего canvas. Методы — пустышки, но их наличие
   * позволяет проверить логику: слой создан, стили выставлены, анимация
   * запускается и останавливается.
   */
  getContext() {
    return {
      setTransform() {},
      clearRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      fill() {},
      stroke() {},
      fillRect() {},
      save() {},
      restore() {},
      measureText: () => ({ width: 0 }),
      fillText() {},
      shadowBlur: 0,
      shadowColor: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
    };
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(value) {
    this._text = value === null || value === undefined ? '' : String(value);
    this.children = [];
  }

  get innerHTML() {
    return this._html;
  }

  set innerHTML(value) {
    this._html = String(value ?? '');
  }

  get className() {
    return this.classList.toString();
  }

  set className(value) {
    this.classList = new StubClassList();
    for (const name of String(value ?? '').split(/\s+/)) {
      if (name) this.classList.add(name);
    }
  }

  get firstChild() {
    return this.children[0] ?? null;
  }

  appendChild(child) {
    if (child?.parentElement) child.parentElement.removeChild?.(child);
    this.children.push(child);
    if (child) child.parentElement = this;
    return child;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const text = new StubElement('#text');
        text.textContent = node;
        this.appendChild(text);
      } else {
        this.appendChild(node);
      }
    }
  }

  insertBefore(node, reference) {
    const index = this.children.indexOf(reference);
    if (index < 0) return this.appendChild(node);
    this.children.splice(index, 0, node);
    if (node) node.parentElement = this;
    return node;
  }

  replaceChildren(...nodes) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }

  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (child) child.parentElement = null;
    return child;
  }

  remove() {
    this.parentElement?.removeChild(this);
  }

  addEventListener(type, listener) {
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type, listener) {
    this._listeners.get(type)?.delete(listener);
  }

  /** Синтетическое событие: тесты «кликают» без браузера. */
  dispatchEvent(event) {
    const type = event?.type;
    const list = this._listeners.get(type);
    if (list) for (const listener of [...list]) listener(event);
    return true;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'title') this.title = String(value);
    if (name === 'hidden') this.hidden = true;
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matches(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 };
  }

  focus() {}
  blur() {}
  select() {}
  click() {
    this.dispatchEvent({ type: 'click', target: this, stopPropagation() {}, preventDefault() {} });
  }
}

/** Очень простой матчер: `.class`, `tag`, `[attr]`, `[attr="v"]`. */
function matches(element, selector) {
  const parts = String(selector).trim().split(/\s+/);
  const last = parts[parts.length - 1] ?? selector;
  if (last.startsWith('.')) return element.classList.contains(last.slice(1));
  if (last.startsWith('[')) {
    const attr = last.slice(1, -1);
    const eq = attr.indexOf('=');
    if (eq < 0) return element.attributes.has(attr);
    const name = attr.slice(0, eq);
    const value = attr.slice(eq + 1).replace(/^["']|["']$/g, '');
    return element.getAttribute(name) === value;
  }
  return element.tagName.toLowerCase() === last.toLowerCase();
}

class StubDocument {
  constructor() {
    this.documentElement = new StubElement('html');
    this.body = new StubElement('body');
    this.head = new StubElement('head');
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this._listeners = new Map();
    this.activeElement = null;
    this.title = '';
  }

  createElement(tag) {
    return new StubElement(tag);
  }

  createTextNode(text) {
    const node = new StubElement('#text');
    node.textContent = text;
    return node;
  }

  createDocumentFragment() {
    return new StubElement('#fragment');
  }

  getElementById() {
    return null;
  }

  querySelector(selector) {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector) {
    return this.documentElement.querySelectorAll(selector);
  }

  addEventListener(type, listener) {
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type, listener) {
    this._listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event) {
    for (const listener of [...(this._listeners.get(event.type) ?? [])]) listener(event);
    return true;
  }

  execCommand() {
    return false;
  }
}

/** Установить поддельный DOM глобально, если его ещё нет. */
export function ensureDom() {
  if (typeof globalThis.document !== 'undefined') return false;

  let rafCounter = 0;

  const doc = new StubDocument();
  globalThis.document = doc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    /**
     * `matchMedia` в тестах всегда «движение разрешено».
     *
     * Так проверяется обычный путь. Ветка `prefers-reduced-motion` требует
     * отдельного теста с подменённым `matches`, иначе она останется
     * непроверенной.
     */
    matchMedia: (query) => ({
      media: query,
      matches: false,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
    /**
     * `requestAnimationFrame` не запускает цикл в тестах.
     *
     * Если бы он планировал кадр через `setTimeout`, плагин снега крутил бы
     * анимацию бесконечно и процесс тестов никогда не завершался. Возвращаем
     * идентификатор и ничего не вызываем: проверяется запуск и остановка, а
     * не сама отрисовка (она проверяется в браузере).
     */
    requestAnimationFrame: () => ++rafCounter,
    cancelAnimationFrame: () => {},
  };
  globalThis.HTMLElement = StubElement;
  globalThis.HTMLInputElement = StubElement;
  globalThis.HTMLTextAreaElement = StubElement;
  globalThis.HTMLButtonElement = StubElement;
  globalThis.Node = StubElement;
  globalThis.Event = class {
    constructor(type) {
      this.type = type;
    }
  };
  globalThis.CustomEvent = class extends globalThis.Event {
    constructor(type, init) {
      super(type);
      this.detail = init?.detail;
    }
  };
  globalThis.getComputedStyle = () => ({
    lineHeight: '19.5',
    fontSize: '13px',
    getPropertyValue: () => '',
  });
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.CSS = { escape: (v) => String(v).replace(/["\\]/g, '\\$&') };
  // `navigator` в Node уже есть и только для чтения: добавляем буфер обмена
  // в существующий объект, а не заменяем его.
  if (typeof globalThis.navigator === 'object' && globalThis.navigator !== null) {
    try {
      globalThis.navigator.clipboard = { writeText: async () => {} };
    } catch {
      // Свойство недоступно — плагин обязан пережить отсутствие буфера.
    }
  }
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };

  return true;
}

/** Простейший Disposable-контейнер, повторяющий семантику ядра. */
export class DisposableStore {
  #items = new Set();
  #disposed = false;

  get size() {
    return this.#items.size;
  }

  get isDisposed() {
    return this.#disposed;
  }

  add(item) {
    if (this.#disposed) {
      item.dispose?.();
      throw new Error('DisposableStore is already disposed');
    }
    this.#items.add(item);
    return item;
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const item of this.#items) {
      try {
        item.dispose?.();
      } catch (e) {
        console.error('[test] dispose failed', e);
      }
    }
    this.#items.clear();
  }
}

const toDisposable = (fn) => {
  let done = false;
  return {
    dispose() {
      if (done) return;
      done = true;
      fn();
    },
  };
};

export class FakeCommands {
  #handlers = new Map();

  register(id, handler, description) {
    if (this.#handlers.has(id)) throw new Error(`command already registered: ${id}`);
    this.#handlers.set(id, { handler, description });
    return toDisposable(() => this.#handlers.delete(id));
  }

  async invoke(id, args) {
    const entry = this.#handlers.get(id);
    if (!entry) throw new Error(`command not found: ${id}`);
    return entry.handler(args);
  }

  async execute(id, args) {
    try {
      return await this.invoke(id, args);
    } catch {
      return undefined;
    }
  }

  async tryExecute(id, args) {
    try {
      return { ok: true, value: await this.invoke(id, args) };
    } catch (error) {
      return { ok: false, error };
    }
  }

  has(id) {
    return this.#handlers.has(id);
  }

  list() {
    return [...this.#handlers.entries()].map(([id, e]) => ({ id, description: e.description }));
  }

  /** Удобно в тестах: вызвать команду и получить значение. */
  call(id, args) {
    return this.invoke(id, args);
  }
}

export class FakeEvents {
  #listeners = new Map();
  /** Все эмитированные события: тесты проверяют контракт, а не реализацию. */
  log = [];

  on(event, listener) {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    set.add(listener);
    return toDisposable(() => set.delete(listener));
  }

  once(event, listener) {
    const sub = this.on(event, (payload) => {
      sub.dispose();
      listener(payload);
    });
    return sub;
  }

  emit(event, payload) {
    this.log.push({ event, payload });
    const set = this.#listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch (e) {
        console.error(`[test:event:${event}]`, e);
      }
    }
  }

  listenerCount(event) {
    return this.#listeners.get(event)?.size ?? 0;
  }

  list() {
    return [...this.#listeners.keys()].sort();
  }
}

export class FakeStorage {
  #data = new Map();

  get(key, fallback) {
    return Promise.resolve(this.#data.has(key) ? this.#data.get(key) : fallback);
  }

  set(key, value) {
    this.#data.set(key, structuredClone(value));
    return Promise.resolve();
  }

  delete(key) {
    this.#data.delete(key);
    return Promise.resolve();
  }

  has(key) {
    return Promise.resolve(this.#data.has(key));
  }

  keys() {
    return Promise.resolve([...this.#data.keys()]);
  }

  all() {
    return Promise.resolve(Object.fromEntries(this.#data));
  }

  clear() {
    this.#data.clear();
    return Promise.resolve();
  }
}

export class FakeIo {
  #outputs = new Map();
  #inputs = new Map();

  publish(outputId, value) {
    const set = this.#outputs.get(outputId);
    if (!set) return Promise.resolve({ code: 404, message: `output not declared: ${outputId}` });
    for (const listener of [...set]) listener(value);
    return Promise.resolve({ code: set.size ? 200 : 202, deliveredTo: set.size });
  }

  onInput(inputId, handler) {
    if (this.#inputs.has(inputId)) {
      return Promise.reject(new Error(`input already declared: ${inputId}`));
    }
    this.#inputs.set(inputId, handler);
    return Promise.resolve(toDisposable(() => this.#inputs.delete(inputId)));
  }

  subscribe(pluginId, outputId, listener) {
    const key = `${pluginId}:${outputId}`;
    let set = this.#outputs.get(key);
    if (!set) {
      set = new Set();
      this.#outputs.set(key, set);
    }
    set.add(listener);
    return Promise.resolve(toDisposable(() => set.delete(listener)));
  }

  inject(pluginId, inputId, value) {
    const handler = this.#inputs.get(`${pluginId}:${inputId}`);
    if (!handler) return Promise.resolve({ code: 404 });
    return Promise.resolve(handler(value)).then((r) => r ?? { code: 200 });
  }

  /** Тест: объявить выход, чтобы `subscribe` работал. */
  declareOutput(pluginId, outputId) {
    const key = `${pluginId}:${outputId}`;
    if (!this.#outputs.has(key)) this.#outputs.set(key, new Set());
  }
}

export class FakeCapabilities {
  #providers = new Map();
  #waiters = new Set();
  /** Подписчики `onChange`: уведомляются при появлении и снятии провайдера. */
  #changeListeners = new Set();

  provide(pluginId, capabilityId, api) {
    const key = `${pluginId}:${capabilityId}`;
    if (this.#providers.has(key)) {
      return { code: 409, message: `capability already provided: ${key}` };
    }
    this.#providers.set(key, { pluginId, capabilityId, api, version: '1.0.0', alive: true });
    for (const waiter of [...this.#waiters]) {
      if (waiter.capabilityId === capabilityId) {
        this.#waiters.delete(waiter);
        waiter.resolve(this.#handle(key));
      }
    }
    for (const listener of [...this.#changeListeners]) {
      listener({ type: 'provided', pluginId, capabilityId, version: '1.0.0' });
    }
    return { code: 200 };
  }

  handle(pluginId, capabilityId) {
    return Promise.resolve(this.#handle(`${pluginId}:${capabilityId}`));
  }

  find(capabilityId) {
    for (const [key, record] of this.#providers) {
      if (record.capabilityId === capabilityId && record.alive) return Promise.resolve(this.#handle(key));
    }
    return Promise.resolve(null);
  }

  all(capabilityId) {
    const out = [];
    for (const [key, record] of this.#providers) {
      if (record.capabilityId === capabilityId && record.alive) out.push(this.#handle(key));
    }
    return Promise.resolve(out);
  }

  list() {
    return Promise.resolve(
      [...this.#providers.values()].map((p) => ({
        pluginId: p.pluginId,
        capabilityId: p.capabilityId,
        version: p.version,
      })),
    );
  }

  waitFor(capabilityId, options = {}) {
    const found = [...this.#providers.entries()].find(
      ([, r]) => r.capabilityId === capabilityId && r.alive,
    );
    if (found) return Promise.resolve(this.#handle(found[0]));

    const timeoutMs = options.timeoutMs ?? 5000;
    return new Promise((resolveWait) => {
      const waiter = {
        capabilityId,
        resolve: resolveWait,
        timer: setTimeout(() => {
          this.#waiters.delete(waiter);
          resolveWait(null);
        }, timeoutMs),
      };
      this.#waiters.add(waiter);
    });
  }

  /**
   * Подписка на появление/исчезновение провайдеров.
   *
   * Нужна плагинам, которые не ждут capability блокирующе, а добавляют пункт
   * меню, когда провайдер появится (учебник, превью Markdown, картинки).
   * Пустышка здесь означала бы, что такие плагины в тестах не работают.
   */
  onChange(listener) {
    this.#changeListeners.add(listener);
    return toDisposable(() => this.#changeListeners.delete(listener));
  }

  inject() {
    return Promise.resolve({ code: 200 });
  }

  /** Снять всех провайдеров плагина: в ядре это делает `dropPlugin`. */
  dropPlugin(pluginId) {
    for (const [key, record] of [...this.#providers]) {
      if (record.pluginId === pluginId) {
        record.alive = false;
        this.#providers.delete(key);
      }
    }
  }

  #handle(key) {
    const record = this.#providers.get(key);
    if (!record) return null;
    return {
      pluginId: record.pluginId,
      capabilityId: record.capabilityId,
      version: record.version,
      api: record.api,
      get alive() {
        return record.alive;
      },
      onRemoved() {
        return toDisposable(() => {});
      },
      dispose() {},
    };
  }
}

/**
 * UI-заглушка. `document` может отсутствовать (Node без DOM): тогда плагин,
 * которому он нужен, тестировать через этот хост нельзя — и это честно.
 */
class FakeUiHost {
  #counter = 0;
  #slots = [];
  notifications = [];

  slot(region, options = {}) {
    const id = `test:${region}:${++this.#counter}`;
    const element =
      typeof document !== 'undefined' ? document.createElement('div') : makeStubElement();
    // Атрибуты — как у настоящего `UiHost.mountSlot`. Без них проверки
    // «слот не модальный» и «слот ниже модалок» проходили бы впустую:
    // `dataset` у заглушки всегда пустой.
    element.className = `ide-slot plugin-test`;
    element.dataset.region = region;
    element.dataset.position = options.position ?? 'relative';
    element.dataset.tier = options.tier ?? (region === 'overlay' ? 'overlay' : 'normal');
    element.dataset.grow = options.grow ? 'true' : 'false';
    const slot = {
      id,
      region,
      element,
      tier: element.dataset.tier,
      zIndex: 1,
      create: (tag) =>
        typeof document !== 'undefined' ? document.createElement(tag) : makeStubElement(),
      addSlot: (opts) => this.slot(region, opts),
      dispose: () => element.remove?.(),
    };
    this.#slots.push(slot);
    return Promise.resolve(slot);
  }

  notify(message, options = {}) {
    this.notifications.push({ message, ...options });
    return toDisposable(() => {});
  }

  confirm() {
    return Promise.resolve(false);
  }

  prompt() {
    return Promise.resolve(null);
  }

  get slots() {
    return [...this.#slots];
  }
}

function makeStubElement() {
  const element = {
    children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    dataset: {},
    style: { setProperty() {}, cssText: '' },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    },
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute() {},
    getAttribute: () => null,
    focus() {},
  };
  return element;
}

class FakeLogger {
  entries = [];

  constructor(scope) {
    this.scope = scope;
  }

  #write(level, message, data) {
    this.entries.push({ level, message, data, scope: this.scope });
  }

  trace(m, d) { this.#write('trace', m, d); }
  debug(m, d) { this.#write('debug', m, d); }
  info(m, d) { this.#write('info', m, d); }
  warn(m, d) { this.#write('warn', m, d); }
  error(m, d) { this.#write('error', m, d); }
  child(scope) {
    return new FakeLogger(`${this.scope}/${scope}`);
  }
  isEnabled() {
    return true;
  }
}

/**
 * Собрать контекст плагина для теста.
 *
 * `capabilities` и `io` можно передать снаружи: в реальной IDE все плагины
 * видят один реестр capabilities, и плагин-язык обязан находить `syntax.api`
 * провайдера, загруженного другим харнессом.
 *
 * @param {object} [options]
 * @param {string} [options.pluginId]
 * @param {Record<string, unknown>} [options.manifest]
 * @param {Record<string, unknown>} [options.services]
 * @param {FakeCapabilities} [options.capabilities]
 * @param {FakeIo} [options.io]
 * @param {FakeEvents} [options.events]
 * @param {FakeCommands} [options.commands]
 */
export function createTestContext(options = {}) {
  const pluginId = options.pluginId ?? 'test-plugin';
  const subscriptions = new DisposableStore();
  // В реальной IDE реестр команд один на всё приложение: меню должно видеть
  // команды редактора, а палитра — команды всех плагинов.
  const commands = options.commands ?? new FakeCommands();
  const events = options.events ?? new FakeEvents();
  const ui = new FakeUiHost();
  const io = options.io ?? new FakeIo();
  const capabilities = options.capabilities ?? new FakeCapabilities();
  const log = new FakeLogger(`plugin:${pluginId}`);
  const storage = options.storage ?? new FakeStorage();

  const context = {
    manifest: Object.freeze({ id: pluginId, name: pluginId, version: '1.0.0', ...options.manifest }),
    commands,
    events,
    ui,
    services: {
      get: (name) => Promise.resolve(options.services?.[name]),
    },
    storage,
    io,
    // Как в ядре: плагин видит API, уже привязанный к его id.
    capabilities: {
      provide: (capabilityId, api) => Promise.resolve(capabilities.provide(pluginId, capabilityId, api)),
      handle: (otherId, capabilityId) => capabilities.handle(otherId, capabilityId),
      find: (capabilityId) => capabilities.find(capabilityId),
      all: (capabilityId) => capabilities.all(capabilityId),
      list: () => capabilities.list(),
      waitFor: (capabilityId, opts) => capabilities.waitFor(capabilityId, opts),
      onChange: (listener) => capabilities.onChange(listener),
      inject: (...args) => capabilities.inject(...args),
    },
    subscriptions: {
      add: (d) => subscriptions.add(d),
      get size() {
        return subscriptions.size;
      },
    },
    log,
    env: {
      pluginId,
      app: { name: 'LAST WORK TABLE', version: 'test', platform: 'windows', arch: 'x64', debug: true, logDir: null },
      platform: {
        sep: '\\',
        isWindows: true,
        isMac: false,
        isLinux: false,
        join: (...parts) => parts.filter(Boolean).join('\\'),
        basename: (p) => p.split(/[\\/]/).pop() ?? p,
        dirname: (p) => p.split(/[\\/]/).slice(0, -1).join('\\'),
        extname: (p) => p.split('.').pop() ?? '',
        cleanPath: (p) => p.trim().replace(/^["']|["']$/g, ''),
        relative: () => null,
        isInside: () => false,
      },
      dirs: () => Promise.resolve({ temp: '' }),
    },
    keybindings: {
      register: () => toDisposable(() => {}),
      isTaken: () => false,
      list: () => [],
    },
    logLevel: 'debug',
  };

  return {
    ctx: context,
    subscriptions,
    commands,
    events,
    ui,
    io,
    capabilities,
    log,
    storage,
  };
}

/**
 * Проверить, что все относительные импорты плагина указывают на существующие
 * файлы.
 *
 * Зачем: Node резолвит импорты сам, но сообщение об ошибке («Cannot find module
 * … imported from …») появляется только при исполнении, и в нём нет подсказки,
 * что плагин многофайловый. Здесь проверка идёт до импорта и говорит на языке
 * автора плагина.
 *
 * @param {string} dir
 * @param {string} entryName
 */
async function assertImportsResolve(dir, entryName) {
  const seen = new Set();
  const queue = [entryName.replace(/\\/g, '/')];

  while (queue.length > 0) {
    const rel = queue.pop();
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);

    const full = join(dir, rel);
    const text = await readFile(full, 'utf8').catch(() => null);
    if (text === null) {
      throw new Error(
        `плагин: файл "${rel}" не найден (импортирован из другого модуля). ` +
          'Проверьте путь и расширение.',
      );
    }

    // Тот же приём, что в `module-graph`: ищем спецификаторы по коду, не по
    // регулярке «from '…'» — иначе `const from = './x'` даёт ложное срабатывание.
    for (const match of text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]/gm)) {
      const specifier = match[1];
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) {
        throw new Error(
          `плагин "${rel}": голый импорт "${specifier}". ` +
            'Плагины грузятся без сборки и без node_modules — используйте относительный путь.',
        );
      }
      const base = specifier.startsWith('/')
        ? specifier.slice(1)
        : join(pluginDirOf(rel), specifier);
      const normalized = base.replace(/\\/g, '/');
      queue.push(normalized);
    }

    // Импорты ради побочных эффектов: `import './x.js'`.
    for (const match of text.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      queue.push(join(pluginDirOf(rel), specifier).replace(/\\/g, '/'));
    }
  }
}

/**
 * Каталог пути внутри плагина (не путать с dirname из 
ode:path).
 * @param {string} path
 */
function pluginDirOf(path) {
  const idx = path.lastIndexOf('/');
  return idx < 0 ? '' : path.slice(0, idx);
}

/**
 * Загрузить плагин из каталога и активировать его.
 *
 * Харнесс импортирует entry как **настоящий файл**, поэтому относительные
 * импорты резолвит Node. Это не то же самое, что делает IDE (там blob-URL и
 * `GraphModuleLoader`), но проверяет те же плагины: код один и тот же.
 * Сам загрузчик проверяется отдельно — `tests/loader.test.mjs` и
 * `tests/browser/` (настоящий браузер).
 *
 * @param {string} pluginDir
 * @param {object} [options] передаётся в `createTestContext`
 */
export async function loadPlugin(pluginDir, options = {}) {
  ensureDom();

  const dir = resolve(pluginDir);
  const manifestPath = join(dir, 'plugin.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));

  // `entry` по умолчанию `index.js` — как в ядре.
  const entryName = manifest.entry ?? 'index.js';
  const entryPath = join(dir, entryName);
  const info = await stat(entryPath).catch(() => null);
  if (!info?.isFile()) throw new Error(`entry не найден: ${entryPath}`);

  // Ранняя проверка многофайловости: битый относительный импорт должен падать
  // с понятным сообщением, а не «Cannot find module» из глубины Node.
  await assertImportsResolve(dir, entryName);

  const harness = createTestContext({
    pluginId: manifest.id,
    manifest,
    services: options.services,
    capabilities: options.capabilities,
    io: options.io,
    events: options.events,
    commands: options.commands,
    storage: options.storage,
  });

  // Стили плагина: `UiHost` вставляет их в `<head>` при активации. Харнесс
  // делает то же — иначе тест не увидит, что подсветка отдаёт классы `tok-*`,
  // а цветов для них нет. Именно так баг с подсветкой и прятался.
  const styleName = manifest.style ?? 'style.css';
  const styleCode = await readFile(join(dir, styleName), 'utf8').catch(() => '');
  if (styleCode && typeof document !== 'undefined') {
    const el = document.createElement('style');
    el.dataset.pluginId = manifest.id;
    el.textContent = styleCode;
    document.head.appendChild(el);
  }

  const module = await import(`${pathToFileURL(entryPath).href}?t=${Date.now()}`);

  // Объявляем выходы заранее: в ядре это делает хост до активации.
  for (const output of manifest.outputs ?? []) {
    harness.io.declareOutput(manifest.id, output.id);
  }

  /** Вызывается хостом до `activate`: плагин ещё не активирован. */
  const activate = async () => {
    if (typeof module.activate !== 'function') {
      throw new Error(`плагин "${manifest.id}": нет activate()`);
    }
    await module.activate(harness.ctx);
  };

  return {
    manifest,
    dir,
    module,
    ...harness,
    activate,
    async deactivate() {
      await module.deactivate?.();
      harness.subscriptions.dispose();
      // Провайдеры снимаются вместе с плагином: иначе следующий тест увидит
      // capability от предыдущего.
      harness.capabilities.dropPlugin(manifest.id);
    },
  };
}

/**
 * Загрузить набор плагинов в общем окружении — как это делает IDE.
 * Порядок активации задаёт вызывающий: в ядре его вычисляет граф зависимостей.
 *
 * @param {string[]} dirs
 * @param {object} [options]
 */
export async function loadPlugins(dirs, options = {}) {
  const capabilities = options.capabilities ?? new FakeCapabilities();
  const io = options.io ?? new FakeIo();
  const events = options.events ?? new FakeEvents();
  const commands = options.commands ?? new FakeCommands();

  const loaded = [];
  for (const dir of dirs) {
    const plugin = await loadPlugin(dir, { ...options, capabilities, io, events, commands });
    await plugin.activate();
    loaded.push(plugin);
  }

  return {
    plugins: loaded,
    capabilities,
    io,
    events,
    commands,
    byId: (id) => loaded.find((p) => p.manifest.id === id),
    async deactivate() {
      for (const plugin of [...loaded].reverse()) await plugin.deactivate();
    },
  };
}

/**
 * Развернуть токены строки в массив `[тип, текст]` — так тесты читаются
 * заметно лучше, чем сравнение смещений.
 *
 * @param {Array<{ start: number; end: number; type: string }>} tokens
 * @param {string} line
 */
export function tokenTexts(tokens, line) {
  return tokens.map((t) => [t.type, line.slice(t.start, t.end)]);
}

/**
 * Проверить инварианты токенов, которые обязана соблюдать любая подсветка:
 * монотонность, отсутствие пересечений, попадание в границы строки.
 *
 * @param {Array<{ start: number; end: number; type: string }>} tokens
 * @param {number} length
 */
export function assertTokenInvariants(tokens, length) {
  let cursor = 0;
  for (const token of tokens) {
    if (token.start < cursor) {
      throw new Error(`пересечение токенов на ${token.start} (курсор ${cursor})`);
    }
    if (token.end <= token.start) {
      throw new Error(`пустой токен: ${JSON.stringify(token)}`);
    }
    if (token.end > length) {
      throw new Error(`токен выходит за строку: ${JSON.stringify(token)} при длине ${length}`);
    }
    cursor = token.end;
  }
}

/** Путь к встроенным плагинам репозитория. */
export function bundledPluginsDir() {
  return resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'src-tauri', 'resources', 'plugins');
}
