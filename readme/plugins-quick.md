# Плагины: быстрый старт

Пять минут — и работает. Полный справочник: [plugins.md](plugins.md).
Что изменилось в API: [api-audit.md](api-audit.md).

---

## Минимальный плагин

```
plugins/hello/
  plugin.json
  index.js
```

`plugin.json`:

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "1.0.0"
}
```

`index.js`:

```js
export function activate(ctx) {
  ctx.subscriptions.add(
    ctx.commands.register('hello.greet', () => 'привет')
  );
}
```

Всё. Плагин найдётся сам — перезапуск не нужен.

---

## Куда класть

| Тип | Путь |
|-----|------|
| пользовательский | `%APPDATA%\com.aroma.ide\plugins\<id>\` |
| встроенный | `src-tauri/resources/plugins/<id>/` |
| dev | `./plugins/<id>/` (только в `tauri dev`) |

Позже найденный перекрывает ранний: `bundled` → `exe_sibling` → `user` → `dev`.

**Имя папки = `id` в манифесте.** Иначе плагин отклоняется.

---

## Что можно делать

```js
export async function activate(ctx) {
  // 1. Команда
  ctx.subscriptions.add(
    ctx.commands.register('my.save', async () => { /* ... */ }, 'Сохранить')
  );

  // 2. События
  ctx.subscriptions.add(
    ctx.events.on('editor:saved', ({ path }) => ctx.log.debug('сохранён', path))
  );

  // 3. UI
  const slot = await ctx.ui.slot('sidebar');
  const btn = slot.create('button');
  btn.textContent = 'Нажми';
  slot.element.appendChild(btn);
  ctx.subscriptions.add(slot);

  // 4. Хранилище
  await ctx.storage.set('lastFile', '/a.ts');
  const last = await ctx.storage.get('lastFile');

  // 5. Файлы
  const fs = await ctx.services.get('core.fs');
  const file = await fs.readText('C:\\project\\main.ts');

  // 6. Терминал
  const pty = await ctx.services.get('pty');
  const proc = await pty.spawn({ cwd: '/project' });
  proc.onData((chunk) => term.write(chunk));
  ctx.subscriptions.add(proc);

  // 7. Уведомления и диалоги — общий слой ядра
  ctx.ui.notify('Плагин готов', { level: 'success' });
  const ok = await ctx.ui.confirm('Продолжить?');

  // 8. Горячие клавиши — без своего keydown-слушателя
  ctx.subscriptions.add(ctx.keybindings.register('Ctrl+Shift+M', 'my.save'));

  // 9. Логи — попадают в консоль и в диагностику
  ctx.log.info('активирован');

  // 10. Окружение
  ctx.log.info(`IDE ${ctx.env.app.version} на ${ctx.env.app.platform}`);
}
```

---

## Чужая возможность: дождаться провайдера

Плагины общаются через **capabilities**. Порядок активации не гарантирует, что
провайдер уже есть: не пишите `setTimeout`-цикл.

```js
export async function activate(ctx) {
  const handle = await ctx.capabilities.waitFor('syntax.api', { timeoutMs: 5000 });
  if (!handle) {
    ctx.log.warn('подсветки нет — работаю без неё');
    return;
  }

  const syntax = handle.api;
  ctx.log.info(`языков доступно: ${syntax.list().length}`);
}
```

Плагин обязан **деградировать**, а не падать: иначе установка одного плагина
ломает другой.

---

## Своя возможность: опубликовать API

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "provides": [{ "id": "my.api", "version": "1.0.0" }]
}
```

```js
const status = await ctx.capabilities.provide('my.api', {
  ping: () => 'pong',
});
if (status.code !== 200) throw new Error(status.message);
```

Потребитель:

```json
{ "requires": [{ "id": "my.api", "version": "^1.0.0" }] }
```

---

## Пример: свой язык подсветки

Файл типа — это тоже плагин. Редактор не знает ни одного языка: он спрашивает
`syntax.api`. Достаточно зарегистрировать провайдера.

```json
{
  "id": "syntax-python",
  "name": "Python Syntax",
  "version": "1.0.0",
  "requires": [{ "id": "syntax.api", "version": "^1.0.0" }]
}
```

```js
const KEYWORDS = new Set(['def', 'class', 'import', 'return', 'if', 'else']);

export async function activate(ctx) {
  const handle = await ctx.capabilities.waitFor('syntax.api');
  if (!handle) throw new Error('syntax.api недоступен');

  handle.api.register({
    id: 'python',
    name: 'Python',
    extensions: ['py'],
    startState: () => ({ block: false }),
    tokenizeLine(line, state) {
      const tokens = [];
      const re = /\b[A-Za-z_]\w*\b/g;
      let m;
      while ((m = re.exec(line)) !== null) {
        if (KEYWORDS.has(m[0])) {
          tokens.push({ start: m.index, end: m.index + m[0].length, type: 'keyword' });
        }
      }
      return { tokens, state };
    },
  });
}
```

Правила:

- `tokens` — `{ start, end, type }` в **символах строки**;
- `type` — только из `syntax.tokenTypes` (иначе токен станет `invalid`);
- `state` — произвольный объект; он передаётся в следующую строку, поэтому
  многострочные конструкции (строки, комментарии) работают без повторного
  чтения файла целиком;
- `startState()` вызывается один раз на документ.

---

## Главное правило

**Всё, что возвращает `Disposable`, кладите в `ctx.subscriptions`.**

```js
ctx.subscriptions.add(ctx.events.on('x', handler));
ctx.subscriptions.add(slot);
ctx.subscriptions.add(proc);
ctx.subscriptions.add(ctx.keybindings.register('Ctrl+S', 'my.save'));
```

Иначе не освободится при деактивации — и плагин будет течь.

---

## Два ограничения

1. **Пакетов нет.** `import x from 'react'` не работает: плагины грузятся без сборки и без `node_modules`. А вот **свои файлы** — можно: `import { x } from './lib/x.js'`, `import cfg from './config.json'`, `import tpl from './tpl.html?raw'`.
2. **`trust: "sandboxed"` не поддерживается.** Плагин работает с правами IDE.

Многофайловость: `index.js` может импортировать любые файлы внутри папки
плагина. Загрузчик собирает граф и подставляет URL. Циклы запрещены — вынесите
общий код в третий файл.

---

## Отладка

Если плагин не появился:

```js
await window.__TAURI__.core.invoke('plugins_diagnostics');
```

Возвращает список с причинами: битый манифест, несовпадение `id`, отсутствующий `entry`.

Лог: `%LOCALAPPDATA%\com.aroma.ide\logs\last-work-table.log`. Внутри плагина — `ctx.log`.

Правка `index.js` подхватывается на лету — перезапускать IDE не нужно.

---

## Проверка перед коммитом

```bash
npm run plugins:check   # типы плагинов (checkJs + strict)
npm run test:plugins    # тесты плагинов и интеграция
```

`tests/harness.mjs` позволяет активировать плагин в Node без браузера —
см. [plugins.md §16](plugins.md#16-отладка-и-тесты).

Загрузчик многофайловых плагинов проверяется отдельно — в настоящем браузере
(`npm run test:browser`): blob-URL и динамический `import()` в Node недоступны.

---

## Автодополнение и диагностика

Редактор дополняет по словам документа **всегда** — ничего настраивать не
нужно. Если нужен LSP, поставьте `rust-analyzer` или
`typescript-language-server`: плагин `lsp` найдёт их в `PATH` и подключится.

Свои варианты можно добавить через `editor.api`:

```js
const editor = await ctx.capabilities.waitFor('editor.api');
editor?.api.setCompletionProvider(async ({ word }) => [
  { label: 'mySymbol', detail: 'мой индекс', kind: 'variable' },
]);
```

Диагностика — тоже через `editor.api`:

```js
editor?.api.setDiagnostics(path, [
  { line: 3, column: 5, endLine: 3, endColumn: 12, message: '…', severity: 'warning' },
]);
```

Подробности — [plugins.md §17](plugins.md#17-автодополнение-и-lsp).

---

## Дальше

- [plugins.md](plugins.md) — манифест, IO, capabilities, зависимости, все методы сервисов.
- [api-audit.md](api-audit.md) — что изменилось в API и почему.
- [architecture.md](architecture.md) — как устроено ядро.