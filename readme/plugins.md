# Справочник по API плагинов

Версия документа: 0.2.0
Статус API: ранний, возможны ломающие изменения.

Краткое введение — в [plugins-quick.md](plugins-quick.md). Здесь — полный контракт.
Что изменилось в API и почему — в [api-audit.md](api-audit.md).

---

## Содержание

1. [Что такое плагин](#1-что-такое-плагин)
2. [Где лежат плагины](#2-где-лежат-плагины)
3. [Структура](#3-структура)
4. [Манифест](#4-манифест-pluginjson)
5. [Entry-модуль](#5-entry-модуль)
6. [PluginContext](#6-plugincontext)
7. [Сервисы ядра](#7-сервисы-ядра)
8. [IO между плагинами](#8-io-между-плагинами)
9. [Capabilities](#9-capabilities)
10. [Зависимости и порядок активации](#10-зависимости-и-порядок-активации)
11. [Версионирование](#11-версионирование-в-requires)
12. [Стили](#12-стили)
13. [Ограничения](#13-ограничения)
14. [Полный пример](#14-полный-пример)
15. [Чек-лист](#15-чек-лист-автора-плагина)
16. [Отладка и тесты](#16-отладка-и-тесты)
17. [Автодополнение и LSP](#17-автодополнение-и-lsp)
18. [Установка и управление плагинами](#18-установка-и-управление-плагинами)
19. [Окружения проекта](#19-окружения-проекта)
20. [Интеграция с проводником Windows](#20-интеграция-с-проводником-windows)
21. [Горячие клавиши](#21-горячие-клавиши)
22. [История изменений файлов](#22-история-изменений-файлов)
23. [Иконки файлов](#23-иконки-файлов)
24. [Отладка: плагин работает, но не выглядит](#24-отладка-почему-плагин-работает-но-не-выглядит)
25. [Группы плагинов](#25-группы-плагинов)
26. [Превью Markdown](#26-превью-markdown-read_readme)
27. [Учебник проекта](#27-учебник-проекта-learnlwt)
28. [Просмотр картинок](#28-просмотр-картинок-image_viewer)

---

## 1. Что такое плагин

Плагин — папка с манифестом `plugin.json` и входным JS-модулем (`index.js` по умолчанию). Хост обнаруживает плагины, активирует их в порядке зависимостей и выдаёт каждому изолированный `PluginContext` — доступ к командам, событиям, UI, хранилищу, IO, capabilities и сервисам ОС.

Ядро построено на `Disposable`. Всё, что плагин регистрирует (подписки, команды, слоты, порты, capability), освобождается при деактивации — если плагин положил это в `ctx.subscriptions`.

---

## 2. Где лежат плагины

Хост сканирует четыре корня и перекрывает по `id` в порядке приоритета — **позже найденный выигрывает**:

| Корень | Путь | Назначение |
|--------|------|-----------|
| `bundled` | `<resource_dir>/plugins/<id>/` | Поставляются с приложением |
| `exe_sibling` | `<папка .exe>/plugins/<id>/` | Portable-сборка |
| `user` | `%APPDATA%\com.aroma.ide\plugins\<id>\` | Устанавливает пользователь |
| `dev` | `<cwd>/plugins/<id>/` | Только в debug-сборке |

> **Имя папки должно совпадать с `id`.** Иначе плагин отклоняется, а причина видна в `plugins_diagnostics`.

Важно: для плагина выбирается **один** корень-победитель, и все его файлы читаются оттуда. Не бывает так, что `plugin.json` из `dev`, а `index.js` из `user`.

Установка = скопировать папку. Удаление = удалить папку. Правка `index.js` подхватывается на лету.

---

## 3. Структура

```
plugins/
└── my-plugin/
    ├── plugin.json      # манифест (обязателен)
    ├── index.js         # entry-модуль (имя задаётся полем entry)
    ├── style.css        # стили (имя задаётся полем style, опционально)
    └── lib/             # любые другие модули и ассеты
        └── util.js
```

Плагин может состоять из нескольких модулей: `index.js` импортирует их
относительными путями, загрузчик собирает граф и подставляет URL. Подробности —
в [§3.1](#31-многофайловые-плагины).

### 3.1. Многофайловые плагины

```js
// index.js
import { debounce } from './lib/debounce.js';
import defaults from './defaults.json';
import tpl from './tpl.html?raw';

export async function activate(ctx) {
  ctx.log.info(`шаблон: ${tpl.length} символов`);
}
```

Что поддерживается:

| Возможность | Пример |
|---|---|
| Относительные пути | `./lib/x.js`, `../shared/y.js` |
| От корня плагина | `/lib/z.js` |
| Без расширения | `./a` → `a.js`, `a.mjs`, `a.json`, `a/index.js` |
| JSON как данные | `import cfg from './config.json'` |
| Текст файла строкой | `import tpl from './tpl.html?raw'` |
| Re-export | `export { a } from './a.js'` |
| Динамический импорт | `await import('./lazy.js')` |

Что **не** поддерживается — и почему:

- **Пакеты** (`import x from 'react'`): плагины грузятся без сборки и без
  `node_modules`. Сообщение об ошибке объясняет это и предлагает вставить код
  в файл плагина.
- **Циклы** (`a → b → a`): загрузчик собирает модули по порядку, и цикл
  разрешить нечем. Сообщение называет цепочку и предлагает вынести общий код
  в третий файл.
- **Выход из каталога** (`../outside.js`): запрещён.

Горячая перезагрузка работает и для модулей: правка `lib/util.js` подхватывается
без перезапуска — blob-URL не кэшируются.

---

## 4. Манифест `plugin.json`

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "description": "Короткое описание",
  "entry": "index.js",
  "style": "style.css",
  "trust": "trusted",
  "inputs":  [{ "id": "setValue", "description": "Задать значение" }],
  "outputs": [{ "id": "valueChanged", "description": "Значение изменилось" }],
  "provides": [{ "id": "my.api", "version": "1.0.0", "description": "API плагина" }],
  "requires": [{ "id": "editor.api", "version": "^2.0.0", "optional": false }]
}
```

### Поля

| Поле | Обязательно | Описание |
|------|-------------|----------|
| `id` | ✅ | Уникальный. Совпадает с именем папки. Без `/`, `\`, `:`, `..` |
| `name` | ✅ | Отображаемое имя |
| `version` | ✅ | SemVer (`1.2.3`), используется при проверке зависимостей |
| `description` | | Произвольный текст |
| `entry` | | Имя entry-файла. По умолчанию `index.js` |
| `style` | | Имя CSS-файла. По умолчанию `style.css`. Может отсутствовать |
| `trust` | | `trusted` (по умолчанию) или `sandboxed`. **Sandboxed пока не поддерживается** |
| `inputs` | | Входные порты IO ([§8](#8-io-между-плагинами)) |
| `outputs` | | Выходные порты IO ([§8](#8-io-между-плагинами)) |
| `provides` | | Capabilities, которые плагин публикует ([§9](#9-capabilities)) |
| `requires` | | Capabilities, которые плагину нужны |

### Что проверяет ядро

Манифест валидируется **до** загрузки кода. Отклоняется, если:

- некорректный JSON или не объект;
- `id` пустой, содержит разделители или не совпадает с именем папки;
- `name` пустой;
- `entry`/`style` — абсолютный путь или содержит `..`;
- `trust` не `trusted`/`sandboxed`;
- файл из `entry` не существует.

Такой плагин не попадает в список, а причина возвращается командой `plugins_diagnostics`.

---

## 5. Entry-модуль

`index.js` — ES-модуль. Экспортирует один или оба символа:

```js
export async function activate(ctx) {
  // инициализация: команды, слоты, IO, capabilities
}

export function deactivate() {
  // опционально; всё из ctx.subscriptions уже будет освобождено
}
```

- `activate` может быть асинхронной. Если бросит исключение — плагин откатится целиком.
- `deactivate` вызывается **до** авто-dispose `ctx.subscriptions`.

Модуль грузится как blob-URL: **один самодостаточный файл**, без относительных импортов.

---

## 6. `PluginContext`

`ctx` в `activate(ctx)` — замороженный снимок API. Все поля read-only.

```ts
interface PluginContext {
  readonly manifest: Readonly<PluginManifest>;
  readonly commands: PluginCommandsApi;
  readonly events: PluginEventsApi;
  readonly ui: PluginUiApi;
  readonly services: PluginServicesApi;
  readonly storage: PluginStorageApi;
  readonly io: PluginIoApi;
  readonly capabilities: PluginCapabilitiesApi;
  readonly subscriptions: PluginSubscriptions;
  // --- добавлено в 0.2.0 ---
  readonly log: Logger;                       // логгер с префиксом плагина
  readonly env: PluginEnvironment;            // версия, платформа, пути
  readonly keybindings: PluginKeybindingsApi; // горячие клавиши без конфликтов
}
```

Каждый метод, возвращающий `Disposable`, регистрируйте в `ctx.subscriptions.add(...)` — иначе не освободится при деактивации.

```js
export function activate(ctx) {
  ctx.subscriptions.add(ctx.events.on('my-event', (p) => ctx.log.debug('событие', p)));
}
```

### 6.0. `ctx.log` — логирование

`console.log` из плагина в release-сборке пропадает: DevTools закрыт. Логгер
пишет в кольцевой буфер (доступен командой `core.logs`), в консоль и помечает
запись источником.

```js
ctx.log.info('проводник готов');         // источник: plugin:explorer
ctx.log.error('не удалось прочитать', e);

const lsp = ctx.log.child('lsp');        // источник: plugin:editor/lsp
if (lsp.isEnabled('debug')) lsp.debug('ответ сервера', { bytes: n });
```

Уровни: `trace` · `debug` · `info` · `warn` · `error`.

### 6.0.1. `ctx.env` — окружение

```js
ctx.env.app.version          // '0.1.0'
ctx.env.app.debug            // true в dev-сборке
ctx.env.platform.isWindows
ctx.env.platform.join('C:\\p', 'src', 'a.ts')
ctx.env.platform.basename('/a/b/c.ts')   // 'c.ts'
ctx.env.platform.extname('a.TS')         // 'ts'
ctx.env.platform.cleanPath('"C:\\a b"')  // снимает кавычки Windows
ctx.env.platform.relative(root, path)    // null, если вне корня
const dirs = await ctx.env.dirs();       // { config, cache, log, temp, … }
```

### 6.0.2. `ctx.keybindings` — горячие клавиши

Не вешайте свой `keydown` на `document`: два плагина с одним сочетанием
сработают оба, и порядок зависит от активации. Регистрируйте сочетание в ядре.

```js
ctx.subscriptions.add(
  ctx.keybindings.register('Ctrl+Shift+F', 'my.find', { priority: 10 })
);
```

- `Mod` = `Ctrl` на Windows/Linux, `Cmd` на macOS;
- сочетание без модификатора (`F5`, `Escape`) **не** срабатывает, когда фокус в
  поле ввода — иначе ломается набор текста;
- `isTaken(keys)` — проверить, занято ли сочетание;
- `list()` — все сочетания (команда ядра `core.keybindings`).

### 6.1. `ctx.commands` — реестр команд

```js
ctx.subscriptions.add(
  ctx.commands.register('my.doSomething', async (args) => ({ done: true }), 'Что делает')
);

const value = await ctx.commands.invoke('other.command', { x: 1 });  // бросает
const r = await ctx.commands.tryExecute('other.command');            // { ok, value|error }
const legacy = await ctx.commands.execute('other.command');          // undefined при ошибке
const all = ctx.commands.list();                                     // [{ id, description, owner }]
```

- `invoke` бросает `CommandError`, если команды нет или обработчик упал;
- `tryExecute` возвращает `{ ok, value }` или `{ ok: false, error }` — для меню;
- `execute` оставлен для совместимости: глотает ошибку и возвращает `undefined`;
- `list()` — основа палитры команд.

### 6.2. `ctx.events` — шина событий

```js
ctx.subscriptions.add(ctx.events.on('editor:open', ({ path }) => {
  // ...
}));

ctx.events.emit('my-plugin:ready', { version: '1.0.0' });
```

Падение подписчика не роняет остальных и не роняет ядро.

### 6.3. `ctx.ui` — слоты в регионах

```js
const slot = await ctx.ui.slot('sidebar', { tier: 'normal', scroll: true });
const btn = slot.create('button');
btn.textContent = 'Click';
btn.addEventListener('click', () => ctx.events.emit('my:clicked'));
slot.element.appendChild(btn);
ctx.subscriptions.add(slot);
```

**Регионы:** `topbar`, `sidebar`, `main`, `bottom`, `statusbar`, `overlay`.

**Tier (z-index):** `background` < `normal` < `raised` < `overlay` < `modal` < `system`.
По умолчанию: для `overlay` — `overlay`, для остальных — `normal`.

**Опции слота:**

| Опция | Значения | По умолчанию |
|-------|----------|--------------|
| `position` | `relative` \| `fixed` | `relative` |
| `tier` | см. выше | `normal` / `overlay` |
| `scroll` | `boolean` | `true` |
| `grow` | `boolean` | `false` |

`fixed` центрирует слот поверх окна (модалки, диалоги).

> **Не путать «поверх окна» и «модалка».** `position: 'fixed'` — это именно
> центрированная модалка: слот получает `transform` и становится containing
> block-ом для `position: fixed` потомков, а `overflow` слота их обрезает.
> Виджет в углу окна (курс BTC) должен просить обычный слот `overlay` и сам
> ставить себе `position: fixed`. Иначе он монтируется и работает, но на
> экране его нет — ровно так пропадал график биткоина.

`grow` — занять всё свободное место региона. По умолчанию слот занимает свою
высоту и прижимается к началу: панели в `sidebar` идут друг за другом, а не
делят высоту поровну. `grow: true` просят те, кому нужен весь регион —
редактор (`main`), терминал (`bottom`).

```js
// Панель: своя высота, прижата к верху.
const panel = await ctx.ui.slot('sidebar', { scroll: false });

// Редактор: весь регион.
const editor = await ctx.ui.slot('main', { scroll: false, grow: true });
```

Вложенные слоты — `slot.addSlot(options)`, вернёт `SlotHandle` внутри текущего.

`SlotHandle`: `id`, `region`, `element`, `tier`, `zIndex`, `create(tag)`, `addSlot(opts)`, `dispose()`.

### 6.3.1. `ctx.ui` — уведомления и диалоги

Не пишите свой `Modal`: у ядра есть общий слой, один на всё приложение. Иначе
три плагина дают три стиля, три z-index и три разных поведения Esc.

```js
ctx.ui.notify('Файл сохранён', { level: 'success', timeoutMs: 1500 });
ctx.ui.notify('Не удалось записать', { level: 'error' });   // 8 с по умолчанию

const ok = await ctx.ui.confirm('Удалить «main.ts»?', {
  title: 'Удаление',
  confirmLabel: 'Удалить',
  danger: true,          // красная кнопка
});

const name = await ctx.ui.prompt('Имя файла:', {
  value: 'main.ts',
  validate: (v) => (v.trim() ? null : 'Имя не может быть пустым'),
});
if (name === null) { /* отмена */ }
```

| Метод | Возвращает | Заметки |
|-------|-----------|---------|
| `notify(text, { level, timeoutMs })` | `Disposable` | `timeoutMs: 0` — не закрывать само |
| `confirm(text, opts)` | `Promise<boolean>` | Enter — подтвердить, Esc — отмена |
| `prompt(text, opts)` | `Promise<string \| null>` | `null` — отмена; `validate` не даёт закрыть |

Уровни уведомлений: `info` · `success` · `warn` · `error`.

### 6.4. `ctx.services` — сервисы ядра

```js
const fs     = await ctx.services.get('core.fs');    // FsService
const tools  = await ctx.services.get('fs.tools');   // FsToolsService
const pty    = await ctx.services.get('pty');        // PtyService
const proc   = await ctx.services.get('proc');       // ProcService
const serial = await ctx.services.get('serial');     // SerialService
const vendor = await ctx.services.get('vendor.xterm'); // { Terminal, FitAddon }
```

Подробности — в [§7](#7-сервисы-ядра).

### 6.5. `ctx.storage` — персистентное хранилище

Namespace изолирован: `plugin.<id>`. Формат — `key → JSON-значение`.

```js
await ctx.storage.set('lastFile', '/tmp/a.ts');
const p = await ctx.storage.get('lastFile', null);
const keys = await ctx.storage.keys();
const exists = await ctx.storage.has('lastFile');
const snapshot = await ctx.storage.all();   // весь namespace
await ctx.storage.delete('lastFile');
await ctx.storage.clear();                  // сбросить всё
```

Запись атомарна. Если файл повреждён, он откладывается в `.corrupt-*.json`, а IDE стартует с пустыми настройками вместо падения. Записи одного namespace сериализуются, поэтому два плагина не перетирают ключи друг друга.

### 6.6. `ctx.io` — входы/выходы между плагинами

Порты **объявляются в манифесте**, хост проверяет декларации.

```js
// Публикация (output должен быть в manifest.outputs)
const r = await ctx.io.publish('valueChanged', { value: 42 });
// r.code === 200 если кому-то доставили, 202 если никто не подписан

// Приём на свой input (должен быть в manifest.inputs)
ctx.subscriptions.add(
  await ctx.io.onInput('setValue', async (value) => {
    return { code: 200 };
  })
);

// Подписка на чужой output
ctx.subscriptions.add(
  await ctx.io.subscribe('other-plugin', 'someOutput', (v) => { /* ... */ })
);

// Отправить значение в чужой input
const status = await ctx.io.inject('other-plugin', 'someInput', { x: 1 });
```

### 6.7. `ctx.capabilities` — публикация API

```js
// Публикация: id должен быть в manifest.provides
await ctx.capabilities.provide('editor.api', {
  openFile: async (p) => { /* ... */ },
  getCurrent: () => ({ path: '/a.ts' }),
});

// Получить конкретного провайдера
const handle = await ctx.capabilities.handle('editor', 'editor.api');
if (handle?.alive) handle.api.openFile('/b.ts');

// Первый живой провайдер по id capability
const any = await ctx.capabilities.find('editor.api');

// Все провайдеры
const all = await ctx.capabilities.all('editor.api');

// Список описателей
const descriptors = await ctx.capabilities.list();

// «Инъекция»: mutate api провайдера, вернув Disposable
await ctx.capabilities.inject('editor', 'editor.api', (api) => {
  const off = api.hook(() => { /* ... */ });
  return off; // освободится при удалении capability
});

// Подписка на исчезновение capability
ctx.subscriptions.add(handle.onRemoved(() => {
  ctx.log.warn('editor.api ушёл');
}));
```

### 6.7.1. `ctx.capabilities.waitFor` — дождаться провайдера

Порядок активации строится по графу `requires`/`provides`, но покрывает не всё:
опциональные зависимости, плагины, установленные на ходу, горячая
перезагрузка. Не пишите `setTimeout`-ретраи — дождитесь провайдера.

```js
const handle = await ctx.capabilities.waitFor('syntax.api', {
  version: '^1.0.0',   // необязательно
  timeoutMs: 5000,     // по умолчанию 10000; 0 — ждать бессрочно
});

if (!handle) {
  // Провайдера нет: плагин обязан работать и без него (деградация),
  // а не падать — иначе установка одного плагина ломает другой.
  ctx.log.warn('syntax.api не появился, подсветка отключена');
  return;
}

const syntax = handle.api;
```

Подписка на появление и исчезновение провайдеров — вместо polling:

```js
ctx.subscriptions.add(
  ctx.capabilities.onChange((change) => {
    // change.type: 'provided' | 'removed'
    // change.pluginId, change.capabilityId, change.version?
    ctx.log.debug(`capability ${change.type}: ${change.capabilityId}`);
  })
);
```

### 6.8. `ctx.subscriptions`

`ctx.subscriptions.add(d)` — регистрирует disposable под жизненный цикл плагина. `ctx.subscriptions.size` — количество.

### 6.9. Результаты операций

Методы `io` и `capabilities` возвращают `PluginStatusResult`:

```ts
{ code: number; message?: string; value?: unknown; deliveredTo?: number }
```

| Код | Константа | Смысл |
|-----|-----------|-------|
| 200 | `OK` | Успех |
| 202 | `ACCEPTED` | Принято, но никто не слушал (IO) |
| 204 | `NO_CONTENT` | Пусто |
| 400 | `BAD_REQUEST` | Некорректный запрос / не объявлено в манифесте |
| 404 | `NOT_FOUND` | Порт/провайдер отсутствует |
| 409 | `CONFLICT` | Дубликат (capability уже предоставлена) |
| 424 | `DEPENDENCY_MISSING` | Не хватает зависимости |
| 500 | `INTERNAL_ERROR` | Обработчик упал |
| 503 | `NOT_AVAILABLE` | Временно недоступно |

---

## 7. Сервисы ядра

Сервисы — это доступ к ОС. В отличие от IO и capabilities, они не «между плагинами», а «между плагином и системой».

### 7.1. Ошибки сервисов

Все методы бросают строку вида `КОД: сообщение`, где сообщение содержит путь:

```js
try {
  await fs.readFile(path);
} catch (e) {
  if (String(e).startsWith('NOT_UTF8:')) {
    // это бинарь — читаем другим каналом
  }
}
```

| Код | Смысл |
|-----|-------|
| `NOT_FOUND` | файла/плагина нет |
| `PERMISSION_DENIED` | ОС не даёт доступ |
| `ALREADY_EXISTS` | цель уже существует |
| `NOT_A_DIRECTORY` / `IS_A_DIRECTORY` | не тот тип |
| `NOT_UTF8` | файл не текст — используйте бинарный канал |
| `TOO_LARGE` | превышен лимит чтения |
| `INVALID_PATH` | путь отвергнут проверкой (побег, ADS, абсолютный) |
| `INVALID_ARGUMENT` | некорректные данные вызова |
| `CROSS_DEVICE` | операция между разными томами |
| `BUSY` | файл занят другим процессом |
| `UNSUPPORTED` | операция не поддерживается |
| `INTERNAL` | внутренняя ошибка IDE |
| `UNKNOWN` | всё остальное |

### 7.2. `core.fs` — файлы

| Метод | Возвращает |
|-------|-----------|
| `readFile(path)` | `string` |
| `readText(path)` | `{ content, size, mtime, encoding, eol }` |
| `readBinary(path)` | `{ base64, size, mtime }` |
| `writeFile(path, contents)` | `Stat` |
| `writeBinary(path, base64)` | `Stat` |
| `appendFile(path, contents)` | `void` |
| `readDir(path)` | `DirEntry[]` (каталоги первыми) |
| `stat(path)` | `Stat \| null` |
| `exists(path)` | `boolean` |
| `mkdir(path, recursive?)` | `void` |
| `remove(path, recursive?)` | `void` |
| `rename(from, to, overwrite?)` | `void` |
| `copy(from, to, overwrite?)` | `void` |
| `canonicalize(path)` | `string` |
| `homeDir()` | `string` |
| `appDirs()` | `{ home, config, data, localData, cache, log, resource, exe, cwd, desktop, documents, temp }` |
| `reveal(path)` | показать в проводнике |
| `open(path)` | открыть программой по умолчанию |

```ts
interface DirEntry {
  name: string; path: string;
  isDir: boolean; isFile: boolean; isSymlink: boolean; isHidden: boolean;
  size: number; mtime: number | null;
}

interface Stat {
  isFile: boolean; isDir: boolean; isSymlink: boolean;
  size: number; mtime: number | null; created: number | null;
  readonly: boolean;
}
```

`mtime` и `created` — **миллисекунды** UNIX epoch.

`TextFile.encoding` — `utf-8`, `utf-8-bom` или `utf-8-lossy` (файл пришлось починить). `eol` — `\n` или `\r\n`.

**Гарантии:**

- запись атомарна (temp → `fsync` → `rename`), поэтому сбой питания не оставит обрезанный файл;
- `stat` отличает «нет файла» (`null`) от «нет прав» (ошибка);
- удаление корня диска, домашнего каталога и каталога настроек IDE отклоняется;
- ссылки удаляются как ссылки, а не как каталог, на который они указывают.

Для совместимости со старыми плагинами `DirEntry` и `Stat` дополнительно содержат snake_case-поля (`is_dir`, `is_file`, `is_symlink`).

### 7.3. `fs.tools` — поиск и наблюдение

```js
const result = await tools.search({
  query: 'useState',
  roots: [projectPath],
  include: ['*.ts', '*.tsx'],
  exclude: ['*.min.js'],
  caseSensitive: false,
  regex: false,
  wholeWord: false,
  contextLines: 2,
  maxResults: 2000,
});

// result.matches[i] = { path, line, column, text, matchStart, matchEnd, before, after }
// result.truncated — найдено больше, чем поместилось в лимит
// result.errors — каталоги, которые не удалось прочитать
```

```js
const sub = await tools.watch(projectPath, (changes) => {
  for (const { kind, path } of changes) {
    // kind: 'created' | 'modified' | 'removed' | 'accessed'
  }
}, { recursive: true, debounceMs: 120 });
ctx.subscriptions.add(sub);
```

События **пакетируются** по паузе тишины: сохранение одного файла даёт один вызов, а не четыре.

### 7.4. `pty` — терминал

```js
const proc = await pty.spawn({ cwd: projectPath, cols: 120, rows: 30 });

proc.onData((chunk) => term.write(chunk));
proc.onExit((code) => term.write(`\r\n[exit ${code}]\r\n`));

term.onData((data) => void proc.write(data));
void proc.resize(term.cols, term.rows);

ctx.subscriptions.add(proc);
const history = await proc.replay();   // последние ~512 КБ вывода
```

| Метод | |
|-------|---|
| `spawn(options?)` | `{ shell?, args?, cwd?, env?, cols?, rows? }` → `PtyProcess` |
| `list()` | `PtyInfo[]` |

`PtyProcess`: `id`, `pid`, `write(data)`, `resize(cols, rows)`, `kill()`, `replay()`, `onData`, `onExit`, `onError`, `dispose()`.

UTF-8 декодируется в ядре, поэтому русский текст и эмодзи не превращаются в «крякозябры», даже если символ разорван между чанками. `list()` возвращает и завершённые сессии (`alive: false`) — их вывод ещё доступен через `replay()`.

### 7.5. `proc` — процессы без PTY

Для сборки, линтеров и CLI-тулчейнов. Нет интерактивности, но есть код возврата.

```js
const build = await proc.spawn({
  program: 'cargo',
  args: ['build'],
  cwd: projectPath,
  shell: false,     // true — запустить через cmd /C или sh -c
  stdin: false,
});

build.onData((chunk) => output.append(chunk));
const code = await build.done;    // код возврата

if (!(await proc.which('cargo'))) {
  // компилятор не установлен — покажите это, а не os error 2
}
```

`stdout` и `stderr` сводятся в один поток: для сборки важен общий порядок.

`ProcHandle`: `id`, `pid`, `write(data)`, `kill()`, `replay()`, `done`, `onData`, `onExit`, `onError`, `dispose()`.

### 7.6. `serial` — платы и контроллеры

```js
const ports = await serial.listPorts();
// [{ name: 'COM3', kind: 'usb', manufacturer: 'Arduino', product, serialNumber, vid, pid }]

const port = await serial.open('COM3', {
  baudRate: 115200,
  dataBits: 8,
  parity: 'none',        // 'none' | 'odd' | 'even'
  stopBits: 1,           // 1 | 2
  flowControl: 'none',   // 'none' | 'hardware' | 'software'
  timeoutMs: 20,
});

port.onData((bytes) => { /* Uint8Array — протоколы МК бинарные */ });
await port.write(new Uint8Array([0x01, 0x02]));
await port.setSignals({ dtr: false, rts: true });   // сброс в загрузчик
ctx.subscriptions.add(port);
```

`SerialHandle`: `id`, `portName`, `write(Uint8Array)`, `setSignals({dtr?, rts?})`, `close()`, `onData`, `onExit`, `onError`, `dispose()`.

### 7.7. `vendor.xterm`

`{ Terminal, FitAddon }` из `@xterm/xterm` — чтобы плагин терминала не тащил свою копию.

---

## 8. IO между плагинами

- **`outputs`** — то, что плагин публикует (`publish`). Только объявленные в манифесте.
- **`inputs`** — то, что плагин принимает (`onInput`). Только объявленные в манифесте.
- **`subscribe` / `inject`** — кросс-плагин, проверяются на стороне цели.

`publish` возвращает `deliveredTo` — количество доставок. Если `0`, `code === 202`.

Падение одного слушателя не мешает остальным: ошибка логируется, доставка продолжается.

---

## 9. Capabilities

Capability — именованный контракт с версией. Провайдер публикует объект, потребитель получает handle.

```json
"provides": [{ "id": "editor.api", "version": "1.2.0", "description": "Управление редактором" }],
"requires": [{ "id": "editor.api", "version": "^1.0.0" }]
```

```js
await ctx.capabilities.provide('editor.api', { openFile, getCurrent });
const handle = await ctx.capabilities.find('editor.api');
handle.api.openFile('/a.ts');
```

`CapabilityHandle`: `pluginId`, `capabilityId`, `version`, `api`, `alive`, `onRemoved(fn)`, `dispose()`.

Обращение к `api` после исчезновения провайдера бросает исключение — проверяйте `alive` или подпишитесь на `onRemoved`.

### Известные capability

| Id | Кто даёт | Что внутри |
|---|---|---|
| `syntax.api` | `syntax` | реестр языков и файловых типов |
| `editor.api` | `editor` | открытие файлов, вкладки, `openView`, диагностика |
| `menu.api` | `menubar` | `addMenu`, `addItem`, `removeOwner` |
| `explorer.api` | `explorer` | `addMenuItem`, `addOpenHandler`, `rootPath` |

`explorer.api.addMenuItem(spec)` добавляет пункт в контекстное меню файла или
папки и возвращает `Disposable`:

```js
const handle = await ctx.capabilities.waitFor('explorer.api', { timeoutMs: 1500 });
ctx.subscriptions.add(
  handle.api.addMenuItem({
    label: 'Открыть превью',
    when: ({ isDir, name }) => !isDir && name.endsWith('.md'),
    run: ({ path }) => void openPreview(path),
  }),
);
```

`when` вызывается при каждом открытии меню и решает, показывать ли пункт.
Возврат `Disposable` обязателен: без него пункт останется в меню после
выгрузки плагина и упадёт при клике.

`explorer.api.addOpenHandler(handle)` перехватывает открытие файла — для
случаев, когда редактор не подходит (картинка, PDF, бинарь):

```js
ctx.subscriptions.add(
  handle.api.addOpenHandler(({ path, isDir }) => {
    if (isDir || !isImage(path)) return false;
    void openImage(path);   // открываем сами
    return true;            // редактор файл не получит
  }),
);
```

Обработчик вызывается **до** события `explorer:fileOpen`. Возврат `true`
означает «файл открыт мной»: редактор его не получит и не станет читать
бинарь как текст. Без этого перехвата клик по `.png` давал бы «не текстовый
файл».

> **Необязательная зависимость не сортирует активацию.** `optional: true`
> не блокирует плагин, но и не гарантирует, что провайдер уже есть.
> Используйте `waitFor`, а если провайдер может появиться позже —
> подпишитесь на `ctx.capabilities.onChange`.

---

## 10. Зависимости и порядок активации

Хост строит граф по `requires` → `provides` с проверкой semver.

- Плагины активируются в **топологическом порядке** (провайдеры раньше потребителей).
- **Циклы** — ошибка активации.
- **Неразрешённые зависимости** — плагин пропускается с предупреждением, остальные активируются.
- **`optional: true`** — не блокирует активацию.

При деактивации провайдера хост:

1. эмитит `plugin:dependencyLost` с `{ provider, dependents }`;
2. каскадно деактивирует зависимые плагины, потерявшие обязательную capability.

Ядро при этом не падает.

---

## 11. Версионирование в `requires`

```json
"requires": [{ "id": "editor.api", "version": "^2.0.0" }]
```

| Запись | Смысл |
|--------|-------|
| без `version` | любая доступная |
| `^1.2.3` | major совпадает, не меньше |
| `~1.2.3` | major и minor совпадают, не меньше |
| `>=1.0.0`, `>1.0.0`, `<=2.0.0`, `<2.0.0` | сравнения |
| `*`, `x`, `""` | любая |

---

## 12. Стили

Если рядом с `index.js` есть `style.css` (или файл из `style`), он вставляется в `<head>` как `<style data-plugin-id="my-plugin">` при активации и удаляется при деактивации.

Префиксуйте селекторы, чтобы не задеть чужие плагины:

```css
[data-plugin-id="my-plugin"] .my-button {
  color: var(--ide-fg);
}
```

---

## 13. Ограничения

- **Пакетов нет.** `import x from 'react'` отвергается: плагины грузятся без сборки и без `node_modules`. Многофайловость — через относительные пути (см. [§3.1](#31-многофайловые-плагины)).
- **Циклы импортов запрещены.** Загрузчик собирает модули по порядку; цикл разрешить нечем. Вынесите общий код в третий файл.
- **Sandboxed не поддерживается.** `trust: "sandboxed"` → ошибка активации.
- **`manifest` заморожен.** Не мутируйте; нужны дефолты — делайте копию.
- **Ошибки в командах и событиях не пробрасываются наружу** — ловятся и логируются.
- **При провале `activate`** — полный откат: стили, IO-выходы, capability, подписки, запись в реестре.
- **Доступ к файлам не ограничен каталогом проекта.** Плагин работает с тем, что даст ОС. Ставьте только те плагины, которым доверяете.

---

## 14. Полный пример

`plugins/counter/plugin.json`:

```json
{
  "id": "counter",
  "name": "Counter",
  "version": "1.0.0",
  "entry": "index.js",
  "inputs":  [{ "id": "increment" }],
  "outputs": [{ "id": "changed" }],
  "provides": [{ "id": "counter.api", "version": "1.0.0" }]
}
```

`plugins/counter/index.js`:

```js
export async function activate(ctx) {
  let value = (await ctx.storage.get('value', 0)) ?? 0;

  const publish = () => {
    void ctx.io.publish('changed', { value });
    ctx.events.emit('counter:changed', value);
  };

  // UI в сайдбар
  const slot = await ctx.ui.slot('sidebar');
  const btn = slot.create('button');
  btn.textContent = `Counter: ${value}`;
  btn.addEventListener('click', () => bump(1));
  slot.element.appendChild(btn);
  ctx.subscriptions.add(slot);

  // Команда
  ctx.subscriptions.add(
    ctx.commands.register('counter.get', () => value, 'Текущее значение')
  );

  // Входящий IO
  ctx.subscriptions.add(
    await ctx.io.onInput('increment', async (delta) => {
      bump(Number(delta) || 1);
      return { code: 200 };
    })
  );

  // Публичный API
  await ctx.capabilities.provide('counter.api', {
    get: () => value,
    onChanged: (fn) => ctx.events.on('counter:changed', fn),
  });

  async function bump(delta) {
    value += delta;
    btn.textContent = `Counter: ${value}`;
    await ctx.storage.set('value', value);
    publish();
  }
}
```

---

## 15. Чек-лист автора плагина

- [ ] Имя папки = `id` в манифесте.
- [ ] Все порты IO (`inputs`/`outputs`) объявлены в манифесте.
- [ ] Все предоставляемые capabilities (`provides`) объявлены.
- [ ] Все обязательные зависимости (`requires`) объявлены.
- [ ] `activate` не бросает необработанных исключений.
- [ ] Каждый `Disposable` отправлен в `ctx.subscriptions.add(...)`.
- [ ] Стили префиксованы `[data-plugin-id="<id>"]`.
- [ ] Entry — самодостаточный файл без относительных импортов.
- [ ] `trust: "trusted"` (sandboxed не поддерживается).
- [ ] Плагин корректно работает, если зависимость деактивирована (слушайте `handle.onRemoved` и `plugin:dependencyLost`).
- [ ] Ошибки сервисов обрабатываются по коду (`NOT_UTF8`, `NOT_FOUND`, …), а не «на всякий случай».
- [ ] Провайдер ждётся через `capabilities.waitFor`, а не `setTimeout`-циклом.
- [ ] Горячие клавиши — через `ctx.keybindings`, а не свой `keydown` на `document`.
- [ ] Диалоги — через `ctx.ui.confirm/prompt`, а не свой модальный слой.
- [ ] Логи — через `ctx.log`, а не `console.log` (в release консоли нет).
- [ ] Пути — через `ctx.env.platform`, а не своей склейкой строк.
- [ ] `npm run plugins:check` проходит без ошибок (`strict` + `checkJs`).
- [ ] `npm run test:plugins` проходит.

---

## 16. Отладка и тесты

### 16.1. Где смотреть причину

| Инструмент | Что показывает |
|------------|----------------|
| `plugins_diagnostics` (invoke) | почему плагин не попал в список |
| `core.logs` (команда) | последние записи лога с источником |
| `core.commands` | все команды с описанием и владельцем |
| `core.keybindings` | все сочетания; видно конфликты |
| `%LOCALAPPDATA%\com.aroma.ide\logs\last-work-table.log` | лог бэкенда с ротацией |

```js
// В DevTools или из другого плагина
await window.__TAURI__.core.invoke('plugins_diagnostics');
// [{ id: 'my-plugin', path: '…', error: 'файл входа не найден: index.js' }]
```

### 16.2. Типы в плагинах

Плагины проверяются в режиме `checkJs` + `strict`:

```bash
npm run plugins:check
```

Для контрактов известных capability есть готовые типы — используйте их вместо
`any`:

```js
/** @typedef {import('../../../../src/core/plugin/capabilities').SyntaxApi} SyntaxApi */
/** @typedef {import('../../../../src/core/plugin/capabilities').EditorApi} EditorApi */

const handle = await ctx.capabilities.waitFor('syntax.api');
if (!handle) return;
/** @type {SyntaxApi} */
const syntax = handle.api;
```

Доступны: `SyntaxApi`, `EditorApi`, `MenuApi`, `LanguageProvider`,
`SyntaxToken`, `SyntaxTokenType`, а также `CapabilityIds` с именами-константами.

### 16.3. Тесты плагина

`tests/harness.mjs` воспроизводит `PluginContext` целиком и минимальный DOM:
плагин можно активировать в Node без браузера.

```js
import { loadPlugins, bundledPluginsDir } from './harness.mjs';
import { join } from 'node:path';

const plugins = bundledPluginsDir();
const bundle = await loadPlugins([join(plugins, 'syntax'), join(plugins, 'syntax-rust')]);
const { api } = await bundle.capabilities.find('syntax.api');

const doc = api.open('main.rs', 'let x: u32 = 0xFF;');
console.log(doc.tokensOf(0));   // [{ start, end, type }, …]

await bundle.deactivate();
```

```bash
npm run test:plugins   # 203 теста: синтаксис, JSX, загрузчик, LSP, редактор, проводник, меню
npm test               # + тесты бэкенда (cargo test)
npm run check          # lint + types + tests
npm run test:browser   # загрузчик в настоящем браузере (9 проверок)
```

### 16.4. Встроенные плагины как примеры

| Плагин | Чему учит |
|--------|-----------|
| `syntax` | capability-провайдер, реестр, инкрементальные вычисления, многофайловость |
| `syntax-rust` | построчный токенизатор с состоянием, вложенные конструкции |
| `syntax-js` | контекстно-зависимая токенизация (`/` — деление или регулярка), JSX-режимы |
| `syntax-extra` | фабрика токенизаторов: один разбор на 20 языков вместо 20 копий |
| `editor` | `waitFor` чужой capability, деградация без неё, `textarea`-редактор, измерение каретки |
| `lsp` | JSON-RPC поверх stdio, фрейминг, перевод позиций UTF-16 |
| `plugins-manager` | установка из `.zip`, горячее включение, работа с сервисами |
| `environments` | отдельные наборы инструментов на проект, сборка `PATH` |
| `snowfall` | canvas-анимация, которая не мешает: `pointer-events: none`, `prefers-reduced-motion` |
| `hotkeys` | настройка сочетаний: перехват клавиш, переопределения, сброс |
| `history` | снимки файлов с хешами: отмена правки и файловых операций |
| `bitcoin` | виджет курса BTC: canvas-спарклайн, кэш, пометка устаревших данных |
| `explorer` | работа с ФС, контекстное меню, наблюдение за файлами |
| `terminal` | PTY, вкладки, перезапуск, `ResizeObserver` |
| `menubar` | публикация `menu.api`, регистрация меню из данных |

---

## 17. Автодополнение и LSP

### 17.1. Автодополнение работает всегда

Без установленного языкового сервера редактор дополняет **по словам
документа**: собирает идентификаторы из файла, сортирует по частоте и
предлагает по префиксу. Это закрывает основной случай — «повторить имя,
которое уже есть».

Если установлен LSP-сервер, его варианты добавляются сверху: типы, поля,
методы, параметры.

### 17.2. Подключить свой провайдер

`editor.api.setCompletionProvider` принимает функцию. Ошибка провайдера не
ломает редактор: он откатывается к словарному дополнению.

```js
const editor = await ctx.capabilities.waitFor('editor.api');
if (editor) {
  editor.api.setCompletionProvider(async (context) => {
    // context: { path, value, offset, line, column, word }
    return [{ label: 'mySymbol', detail: 'из моего индекса', kind: 'variable' }];
  });
}
```

`kind` — для иконки: `keyword`, `function`, `method`, `variable`, `field`,
`type`, `class`, `interface`, `module`, `property`, `constant`, `snippet`,
`text`.

### 17.3. Диагностика

Опубликуйте диагностику — редактор подчеркнёт её и покажет в статусбаре.

```js
const editor = await ctx.capabilities.waitFor('editor.api');
editor?.api.setDiagnostics('/project/main.ts', [
  {
    line: 3,          // 1-based
    column: 5,
    endLine: 3,
    endColumn: 12,
    message: 'Переменная не используется',
    severity: 'warning',   // 'error' | 'warning' | 'info'
  },
]);
```

Или событием — так делает LSP-плагин, не зная про редактор:

```js
ctx.events.emit('editor:diagnostics', { path, diagnostics });
```

### 17.4. Вкладка со своим содержимым

Иногда файл нужно показать не текстом: превью Markdown, картинка, таблица.
`editor.api.openView` открывает вкладку в общей ленте редактора:

```js
const editor = await ctx.capabilities.waitFor('editor.api');
editor?.api.openView(`preview:${path}`, `${name} · превью`, {
  tooltip: path,
  render: () => {
    const root = document.createElement('div');
    root.textContent = 'моё содержимое';
    return root;
  },
});
```

| Параметр | Что значит |
|---|---|
| `id` | ключ вкладки. Не обязан быть путём к файлу |
| `name` | подпись на вкладке |
| `render()` | создаёт DOM; вызывается один раз и кэшируется |
| `onDispose()` | убрать за собой: таймеры, подписки |
| `tooltip` | подсказка при наведении |

`id` держите отдельным от пути к файлу: `preview:C:\p\README.md` и сам файл —
две разные вкладки, иначе переключение на текст закрывало бы превью.

Вкладка-превью не участвует в сохранении и автосохранении, не показывает
язык и диагностики, и не восстанавливается после перезапуска IDE (её `id`
синтетический — открывать по нему нечего).

### 17.5. LSP-серверы

Плагин `lsp` запускает `rust-analyzer` и `typescript-language-server`, если они
есть в `PATH`. Настройка — командой `lsp.setServers`:

```js
await ctx.commands.execute('lsp.setServers', {
  servers: {
    rust: { command: 'rust-analyzer', args: [], rootMarkers: ['Cargo.toml'] },
  },
});
```

| Команда | Что делает |
|---|---|
| `lsp.state` | состояние серверов: `{ ready, error }` по языкам |
| `lsp.available` | какие программы найдены в `PATH` |
| `lsp.restart` | перезапустить сервер (все или по `languageId`) |

Если сервер не установлен — это не ошибка: плагин сообщает об этом, а
автодополнение продолжает работать по словам.

---

## Будущее

- Sandboxing (`trust: "sandboxed"`).
- Дополнительные регионы и сервисы.
- API стабилизируется; следите за `version` в манифесте и `requires` соседей.

Честный список того, что ещё не сделано, — в конце [api-audit.md](api-audit.md#часть-5-что-осталось-за-рамками).

---

## 18. Установка и управление плагинами

### 18.1. Менеджер плагинов

Панель «Плагины» в боковой области: список всех плагинов с версией,
источником и состоянием. Отсюда можно:

| Действие | Как |
|---|---|
| Установить из архива | «Установить из .zip» или `plugins.installZip` |
| Включить/отключить | переключатель — применяется сразу, без перезапуска |
| Удалить | только для установленных пользователем |
| Обновить список | «Обновить» или `plugins.rescan` |

Отключение **не удаляет файлы**: плагин остаётся на диске, но не грузится.
Состояние хранится в `disabled.json` в каталоге плагинов и переживает
перезапуск IDE.

### 18.2. Формат архива

```zip
my-plugin/
├── plugin.json     # обязателен
├── index.js        # обязателен
├── lib/…           # любые модули
└── style.css
```

Манифест может лежать и в корне архива — загрузчик найдёт его сам. Но если
`plugin.json` в архиве несколько, установка отвергается: неясно, какой
плагин ставить.

### 18.3. Что проверяется при установке

| Проверка | Почему |
|---|---|
| Путь без `..` и без абсолютных путей | иначе архив запишет файл вне каталога плагина |
| Размер до 64 МБ, распакованный до 256 МБ | защита от «zip-бомбы» |
| Не больше 5000 файлов | то же |
| `plugin.json` есть и валиден | иначе плагин установится и не загрузится |
| `id` совпадает с именем папки | этого требует сканер плагинов |
| `entry` существует | то же |

Ошибка называет конкретную причину, а не «не удалось установить».

### 18.4. Замена версии

Установка поверх существующего плагина атомарна: старая версия
переименовывается в резервную, новая встаёт на место, резервная удаляется.
Сбой посередине возвращает старую версию — пользователь не остаётся без
плагина.

---

## 19. Окружения проекта

### 19.1. Зачем

Один проект требует Node 18, другой — Node 22, третий — Python 3.11.
Глобальная установка ломает предыдущий проект при каждом переключении.

### 19.2. Как устроено

Окружение — это набор инструментов с путями. При активации его пути
добавляются **первыми** в `PATH`, поэтому локальный `node` перекрывает
глобальный, а системный `PATH` сохраняется — `git` и `cmd` продолжают
находиться.

```js
await ctx.commands.execute('env.create', {
  name: 'Node 22',
  tools: [{ id: 'node', version: '22.1.0', path: 'D:\\envs\\node22', bin: 'bin' }],
});

await ctx.commands.execute('env.activate', 'node-22');
// Терминал получает событие `environment:changed` и перезапускается.
```

| Команда | Что делает |
|---|---|
| `env.list` | окружения и активное |
| `env.create` | создать окружение |
| `env.addTool` | добавить инструмент (заменяет прежний с тем же `id`) |
| `env.activate` / `env.deactivate` | переключить |
| `env.remove` | удалить описание (файлы на диске остаются) |
| `env.envFor` | переменные окружения для активного набора |

### 19.3. Ограничение

Плагин **не скачивает** инструменты: загрузка Node/Python/JDK требует
зеркал, контрольных сумм и распаковки — это отдельная большая задача.
Он управляет тем, что уже лежит на диске. Главная проблема — переключение
между установленными наборами — этим решается.

---

## 20. Интеграция с проводником Windows

Пункт «Открыть в LAST WORK TABLE» в контекстном меню (ПКМ) по папкам и файлам.
В меню «Помощь» это пункт **«Добавить IDE в ПКМ…»**.

| Команда | Что делает |
|---|---|
| `menubar.shell.integrate` | прописать пункт в реестр |
| `menubar.shell.remove` | убрать пункт |
| `menubar.shell.toggle` | добавить или убрать (клик по пункту меню) |
| `menubar.shell.enabled` | добавлен ли пункт (галочка в меню) |

Запись идёт в `HKEY_CURRENT_USER\Software\Classes`, а не в `HKLM`: не нужны
права администратора, и пункт действует только для текущего пользователя.

Путь передаётся приложению аргументом. Если это папка — открывается как
проект; если файл — открывается проект его родителя и сам файл.

---

## 21. Горячие клавиши

### 21.1. Где живут сочетания

Ядро (`KeybindingService`) — единственная точка перехвата. Плагин не вешает
свой `keydown`: он регистрирует привязку, и она попадает в общий список.

Плагин `hotkeys` показывает этот список и позволяет переназначить любое
сочетание. Открывается из меню «Вид → Плагины…» нет — из «Вид» есть отдельный
пункт, а модалка называется «Горячие клавиши» (`hotkeys.open`).

### 21.2. Как назначается

Нажмите на поле сочетания и введите новое — оно захватится. `Backspace` или
`Escape` снимают переопределение и возвращают исходное.

Переопределение — это **новая** привязка с приоритетом, а не правка чужой
записи: снятие возвращает исходное сочетание, ничего не ломая.

| Команда | Что делает |
|---|---|
| `hotkeys.open` | открыть окно настройки |
| `hotkeys.list` | все сочетания с владельцем и описанием |
| `hotkeys.set` | назначить (`{ command, keys }`) |
| `hotkeys.reset` | снять переопределение (одно или все) |

### 21.3. Стандартные сочетания

| Клавиши | Действие |
|---|---|
| `Ctrl+S` | сохранить текущий файл |
| `Ctrl+Shift+S` | сохранить всё |
| `Ctrl+Z` | отменить (в редакторе — по символам, в проводнике — операцию) |
| `Ctrl+Y` | повторить |
| `Ctrl+X` / `Ctrl+C` / `Ctrl+V` | вырезать / копировать / вставить файл в проводнике |
| `Ctrl+D` | дублировать файл |
| `Ctrl+W` | закрыть таб |

---

## 22. История изменений файлов

### 22.1. Что умеет

`Ctrl+Z` отменяет:

- **в редакторе** — правку текущего таба (нативная отмена по символам);
- **в проводнике** — последнее файловое действие: удаление, переименование,
  создание.

Второе нативная отмена не умеет: удалённый файл ею не вернуть.

### 22.2. Почему хеши

Снимок каждого изменения — это полный текст файла. Сто шагов по файлу в
100 КБ дали бы 10 МБ на один файл, и IDE незаметно росла бы в памяти.

Здесь хранится **SHA-256** содержимого (для дедупликации: правка, не
изменившая текст, шага не создаёт) плюс сам текст. Буфер — кольцевой:
100 шагов на файл, не больше. Старые вытесняются.

### 22.3. Границы

Это отмена **на уровне файла**, а не посимвольная. Посимвольная уже есть в
`textarea` — подменять её нельзя, поэтому `history` перехватывает `Ctrl+Z`
только когда фокус в дереве.

| Команда | Что делает |
|---|---|
| `history.undo` | отменить по фокусу: таб или файловая операция |
| `history.undoOperation` | отменить именно файловую операцию |
| `history.stats` | сколько файлов и шагов в буфере |
| `history.clear` | очистить историю |

---

## 23. Иконки файлов

Проводник рисует иконку по типу: `main.rs` — 🦀, `style.css` — `#`,
`package.json` — 📦, `README.md` — 📖. Точное имя важнее расширения
(`package.json` — манифест npm, а не «просто json»), папка отличается от
открытой папки.

Цвет задаётся в `lib/icons.js` и наследуется от темы.
---

## 24. Отладка: почему плагин «работает, но не выглядит»

Подсветка отдаёт классы `tok-*`, а цвета для них живут в `style.css` плагина
`syntax`. Если стиль не подключён, разметка верная, а текст остаётся одного
цвета — снаружи это выглядит как «подсветка не работает».

Что проверять по порядку:

1. **Плагин включён.** `disabled.json` в каталоге плагинов; в логе —
   `плагин 'syntax' отключён`.
2. **`style` в манифесте.** `"style": "style.css"` и файл существует.
3. **Стиль доехал до DOM.** `document.head` содержит `<style data-plugin-id="syntax">`.
4. **Правило применяется.** Вычисленный цвет `.tok-keyword` отличается от
   цвета обычного текста.

Пункты 1–3 проверяются тестами (`tests/plugins.test.mjs`): «стили плагина
попадают в документ». Пункт 4 — браузерной проверкой («токен окрашен»),
потому что вычислить цвет можно только в настоящем браузере.

### Почему логи были нечитаемы

`tao` и `wry` пишут по строке на кадр окна (`RedrawEventsCleared emitted…`).
При `LevelFilter::Debug` эти строки забивают лог, и сообщения IDE в нём тонут.
Теперь отладочный вывод этих крейтов отфильтрован (`NOISY_TARGETS`), а
предупреждения и ошибки — остаются.

Логи фронтенда тоже пишутся в файл через команду `app_log`: пользователь не
открывает DevTools, а лог открыть может.

---

## 25. Группы плагинов

### 25.1. Зачем

Плагины конфликтуют не по отдельности, а наборами: «редактор + проводник +
терминал» для работы, «снег + биткоин» для скриншота, «только LSP» для
отладки языкового сервера. Выключать полтора десятка плагинов по одному —
это минута кликов и гарантированная ошибка «забыл один».

Группа — именованный список id. Активация группы **выключает всё, чего в
ней нет, и включает то, что есть**: в каждый момент работает ровно один
набор, без остатков от предыдущего.

### 25.2. Где хранится

В `ctx.storage` плагина `plugins-manager`, ключ `plugin-groups`:

```json
{
  "groups": [
    { "id": "group-1700000000000", "name": "Работа", "plugins": ["editor", "explorer"] }
  ],
  "activeTab": "group-1700000000000"
}
```

Ядро о группах не знает: это пользовательская раскладка, а не свойство
файлов на диске. Плагины, которых больше нет, вычищаются из групп при
первом же чтении списка — иначе группа «активировала» бы несуществующий
плагин и отчитывалась бы успехом.

### 25.3. Команды

| Команда | Что делает |
|---|---|
| `plugins.open` | открыть менеджер (`Ctrl+Shift+P`) |
| `plugins.activateGroup` | активировать группу по id, не открывая окно |
| `plugins.groups` | список групп: `[{ id, name, plugins }]` |
| `plugins.installZip` | установить плагин из `.zip` |

### 25.4. Две защиты от самоблокировки

1. **Менеджер не выключает сам себя.** Иначе окно исчезло бы посреди
   операции, а вернуть плагины было бы нечем: менеджер и есть единственный
   способ включить плагин обратно. В статусе это видно: «Менеджер плагинов
   оставлен включённым».
2. **У менеджера своя горячая клавиша.** Группа может не включать `menubar`,
   и тогда меню исчезает. `Ctrl+Shift+P` регистрируется самим менеджером,
   поэтому выход остаётся всегда.

---

## 26. Превью Markdown (`read_readme`)

### 26.1. Как попадает в меню

Через `explorer.api.addMenuItem()` — проводник не знает ни про Markdown, ни
про превью:

```js
const handle = await ctx.capabilities.waitFor('explorer.api', { timeoutMs: 1500 });
handle.api.addMenuItem({
  label: 'Открыть превью',
  when: ({ isDir, name }) => !isDir && /\.md$/i.test(name),
  run: ({ path }) => void openPreview(path),
});
```

`when` решает, показывать ли пункт, `run` получает путь. Возвращается
`Disposable`: при выгрузке плагина пункт исчезает вместе с ним, а не
остаётся «мёртвым» в меню.

### 26.2. Почему рендерер свой

Плагины грузятся без сборки и без `node_modules`: `import x from 'marked'`
не работает. Тащить бандл в плагин — значит потерять главное свойство
плагина (папка с текстом, которую можно прочитать). Поэтому
`lib/markdown.js` — свой разбор на 400 строк.

### 26.3. Безопасность

Текст файла — внешние данные: его могли написать в чужом репозитории.
Поэтому **весь** текст сначала экранируется, и только потом в него
вставляется разметка. HTML из файла не проходит никогда.

| Угроза | Что делается |
|---|---|
| `<script>` в README | экранируется, показывается текстом |
| `onerror=` в атрибуте | недостижим: тег экранирован целиком |
| `[x](javascript:…)` | схема отвергается, ссылка не создаётся |
| `java\nscript:` | схема проверяется по строке без пробелов |
| `data:` в ссылке | запрещён (разрешён только `data:image/…` для картинок) |
| внешняя ссылка | `target="_blank" rel="noreferrer"` |

### 26.4. Команды

| Команда | Что делает |
|---|---|
| `markdown.preview` | открыть превью по пути `{ path }` |
| `markdown.render` | Markdown → HTML, без окна |

---

## 27. Учебник проекта (`LearnLWT`)

### 27.1. Что это

Локальная вики: страницы Markdown в `.lwt/wiki/` внутри проекта.
Открывается из меню «Помощь → Учебник», читается и правится прямо в IDE.

### 27.2. Почему в проекте, а не в профиле IDE

Учебник — часть проекта, как README. Он должен ехать вместе с репозиторием:
новый человек в команде клонирует проект и сразу получает инструкции.
Хранилище в `%APPDATA%` этого не даёт — оно привязано к машине.

Папка названа `.lwt`, а не `docs`: `docs` занята в большинстве проектов, а
точка в начале прячет её из проводника (он скрывает каталоги с точкой),
поэтому вики не мешает навигации, но остаётся в репозитории.

### 27.3. Жизненный цикл

1. При первом открытии создаётся папка и `index.md` с шаблоном.
2. Существующие страницы **не перезаписываются**: правки пользователя
   важнее шаблона.
3. Список страниц — только `.md`, `index.md` всегда первым.
4. Смена проекта (`explorer:rootChanged`) сбрасывает список.

### 27.4. Команды

| Команда | Что делает |
|---|---|
| `wiki.open` | открыть учебник |
| `wiki.newPage` | создать страницу |
| `wiki.pages` | список страниц с путями |

---

## 28. Просмотр картинок (`image_viewer`)

### 28.1. Что это

PNG, JPG, GIF, BMP, WebP, ICO, AVIF и SVG открываются вкладкой как
изображение: вписывание в окно, масштаб, размер в пикселях. ПКМ в проводнике
даёт два пункта — «Открыть как картинку» и «Открыть как текст».

### 28.2. Зачем отдельный плагин

Редактор — это `textarea`: бинарь в нём не откроется, вместо картинки
пользователь получил бы «не текстовый файл». Идти за картинкой в Проводник
Windows — потеря контекста: IDE знает проект, а Проводник нет.

Второй пункт меню («как текст») нужен для SVG и файлов с неверным
расширением: иногда «картинка» — это XML, который надо прочитать.

### 28.3. Почему base64, а не `file://`

`img src="file:///…"` в webview запрещён политикой безопасности: CSP
разрешает только `self`, `data:` и `blob:`. Поэтому файл читается через
`fs.readBinary` (он отдаёт base64) и показывается как `data:`-URL с MIME по
расширению.

### 28.4. Перехват открытия

Клик по картинке в дереве не должен уходить в редактор. Для этого служит
`explorer.api.addOpenHandler`: проводник спрашивает обработчики **до**
события `explorer:fileOpen`, и `true` означает «файл открыт мной».

Подписка на `explorer:fileOpen` для этого не годится: событие уже
отправлено, и редактор его получит независимо от реакции плагина.

### 28.5. Команды

| Команда | Что делает |
|---|---|
| `image.open` | открыть картинку вкладкой |
| `image.openAsText` | открыть файл обычным редактором |
| `image.formats` | список поддерживаемых расширений |

### 28.6. Ограничения

- Файл больше 32 МБ не открывается: это уже не картинка для просмотра.
- Ошибка декодирования показывается текстом с подсказкой открыть как текст.
- Прозрачность видна благодаря клетчатому фону сцены.
