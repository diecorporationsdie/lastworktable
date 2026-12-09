# Сборка и отладка

## Требования

| Инструмент | Версия | Зачем |
|------------|--------|-------|
| Node.js | ≥ 20 | frontend toolchain |
| Rust (rustup) | **≥ 1.90** | Tauri-ядро и `tauri-plugin-single-instance` |
| VS Build Tools | 2022, workload «Desktop development with C++» | MSVC линкер |
| WebView2 | — | на Win10/11 уже есть |

### Версии Tauri должны совпадать

CLI отказывается собирать, если npm-пакет и Rust-крейт разошлись по minor:

```
Error Found version mismatched Tauri packages:
tauri (v2.13.0) : @tauri-apps/api (v2.12.5)
```

Три версии должны быть одинаковыми: крейт `tauri` в `src-tauri/Cargo.toml`
(фактическая — в `Cargo.lock`), `@tauri-apps/api` и `@tauri-apps/cli` в
`package.json`. Поэтому они закреплены точными версиями, без `^`:

```json
"@tauri-apps/cli": "2.13.0",
"@tauri-apps/api": "2.13.0",
```

Проверить согласованность:

```bash
node -e "const r=n=>require('./node_modules/@tauri-apps/'+n+'/package.json').version; console.log('api',r('api'),'cli',r('cli'))"
grep -A1 'name = \"tauri\"' src-tauri/Cargo.lock | head -2
```

Если разошлись — выровнять по версии крейта:

```bash
npm install --save-exact @tauri-apps/api@2.13.0 @tauri-apps/cli@2.13.0
```

### Инсталлятор и сеть

`npm run tauri build` собирает **NSIS**-инсталлятор: он не требует ничего
скачивать сверх того, что уже закешировано.

MSI требует WiX, который CLI тянет с GitHub при первой сборке. Если сети нет
или GitHub недоступен, сборка падает на `failed to bundle project: timeout`:

```bash
npm run build:nsis   # только NSIS (по умолчанию)
npm run build:msi    # только MSI, нужен WiX
```

Сам бинарник при этом уже собран — падает только упаковка.

Проверка:

```bash
node --version
rustc --version
cargo --version
```

## Установка

```bash
npm install
```

## Команды

| Команда | Назначение |
|---------|-----------|
| `npm run tauri dev` | окно Tauri + hot reload фронта |
| `npm run dev` | фронт в браузере без Tauri (FS/PTY/процессы/порты недоступны) |
| `npm run tauri build` | релизный `.exe` + NSIS-инсталлятор |
| `npm run build:nsis` | только NSIS (не требует сети) |
| `npm run build:msi` | только MSI (нужен WiX) |
| `npm run build` | `tsc --noEmit` + Vite production build |
| `npm run lint` | ESLint: ядро (type-aware), плагины, тесты, конфиги |
| `npm run lint:fix` | ESLint + автофиксы |
| `npm run plugins:check` | типы встроенных плагинов (`checkJs` + `strict`) |
| `npm run test:plugins` | тесты плагинов, загрузчика, LSP (Node test runner) |
| `npm run test:backend` | тесты бэкенда (`cargo test`) |
| `npm run test:browser` | загрузчик и плагины в настоящем браузере |
| `npm test` | тесты плагинов + бэкенда |
| `npm run check` | lint + типы + тесты плагинов (перед коммитом) |

Первый `tauri build` — 5–15 минут (компиляция крейтов), дальше инкрементально.

## Что проверяет линт

ESLint разбит на четыре набора, потому что это четыре разных типа кода:

| Набор | Правила | Почему так |
|---|---|---|
| `src/**/*.ts` | type-aware (`no-floating-promises`, `await-thenable`) | ядро на TypeScript, у него есть type-checker |
| `resources/plugins/**/*.js` | базовые + `eqeqeq`, `prefer-const`, `no-unused-vars` | плагины — чистый JS; типы проверяет `plugins:check` |
| `tests/**/*.mjs` | базовые, без типов | тесты проверяют поведение, а не типы |
| `tests/**/*.ts` | без type-aware | браузерные проверки исполняет Vite, а не `tsc` |

Type-aware правила в плагинах **не** включены намеренно: их проверяет
`tsc` с `checkJs` + `strict`, и дублировать это в ESLint значило бы
поддерживать две конфигурации типов.

Отдельно разрешён `console` в `src/core/log.ts`: этот файл и есть обёртка
над консолью.

Раньше плагины и тесты были в `ignores` — и 12 плагинов с 8 тестовыми
файлами не линтовались вообще. При включении нашлось 29 ошибок, среди них
мёртвый код в LSP (`didChange` не отправлялся) и неиспользуемые переменные.

## Артефакты

```
src-tauri/target/release/LAST WORK TABLE.exe
src-tauri/target/release/bundle/msi/*.msi
src-tauri/target/release/bundle/nsis/*-setup.exe
```

## Тесты бэкенда

```bash
cd src-tauri
cargo test                  # 87 тестов
cargo clippy --all-targets
```

Тесты включают интеграционные: реальный запуск PTY и процессов, коды возврата, запись в stdin, вытеснение истории сессий. Временные каталоги создаются в `src-tauri/target/test-tmp`, а не в `%TEMP%`: на машинах с ограниченным `%TEMP%` весь набор иначе падал бы с `PermissionDenied` при исправном коде.

## Тесты плагинов

```bash
npm run test:plugins        # 250 тестов
npm run test:browser        # 72 проверки в настоящем браузере (9 загрузчик + 63 плагины)
```

`tests/harness.mjs` воспроизводит `PluginContext` целиком и минимальный DOM, поэтому плагин активируется в Node без браузера. Проверяются токенизаторы Rust и JS (включая JSX), редактор, проводник, меню, LSP-клиент (с поддельным языковым сервером) и интеграция с порядком активации.

**Зачем отдельно браузерные тесты.** `GraphModuleLoader` опирается на `Blob`, `URL.createObjectURL` и динамический `import()` blob-URL — в Node этого нет. `tests/browser/` исполняется в настоящем браузере и проверяет реальный путь загрузки многофайловых плагинов: относительные импорты, `?raw`, `.json`, отвержение голых импортов и циклов, свежий код при перезагрузке. Вторая страница (`plugins.html`) проверяет то, что видит пользователь: панель менеджера плагинов отрисована, canvas снега создан и не перехватывает мышь, панель окружений показывает наборы. Поддельный DOM в Node не разбирает `innerHTML` и не умеет canvas — поэтому эти проверки возможны только здесь.

```bash
npm run test:browser:build   # только собрать страницу проверки
npm run test:browser         # собрать и поднять preview на :1422
```

## Где что лежит

| Что | Путь |
|-----|------|
| логи | `%LOCALAPPDATA%\com.aroma.ide\logs\last-work-table.log` |
| настройки | `%APPDATA%\com.aroma.ide\storage\*.json` |
| плагины пользователя | `%APPDATA%\com.aroma.ide\plugins\<id>\` |
| учебник проекта | `<проект>\.lwt\wiki\` |
| встроенные плагины | `<папка .exe>\plugins\` или ресурсы приложения |

Логи ротируются (2 МБ, хранится 2 файла). Ошибки и предупреждения дублируются событием `app:log`.

## Отладка плагина

Плагин не появился в списке — причина не в тишине, её можно получить:

```js
await window.__TAURI__.core.invoke('plugins_diagnostics');
```

Возвращает `[{ id, path, error }]`. Частые причины:

- имя папки не совпадает с `id` в манифесте;
- битый `plugin.json`;
- файл из `entry` не существует;
- `trust: "sandboxed"` (не поддерживается).

Правка `index.js` подхватывается на лету — перезапуск не нужен. В `tauri dev` дополнительно ищется `./plugins/` рядом с `src-tauri/`.

## Типовые проблемы

**Терминал пустой.** Проверь лог: строка `pty '<id>': запущен`. Если процесс завершился мгновенно, вывод всё равно доступен через `pty_replay` — сессия хранит последние ~512 КБ.

**Порт не открывается.** COM-порт уже занят другим процессом (монитор порта Arduino, PuTTY). `serial_list_ports` покажет, что видит система.

**Языковой сервер не отвечает.** Проверьте `lsp.available` — найдена ли программа в `PATH`. Если нет, автодополнение продолжает работать по словам документа: это ожидаемое поведение, а не поломка.

**Плагин не грузится после добавления модулей.** Сообщение называет файл и причину: «не найден модуль», «циклический импорт», «голый импорт». Пакеты (`react`, `lodash`) не поддерживаются — плагины грузятся без сборки.

**`npm run dev` в браузере.** FS, PTY, процессы и порты недоступны — это ожидаемо: вне Tauri нет моста к ОС.

**Сборка падает на линковке.** Нужен MSVC: VS Build Tools 2022 с workload «Desktop development with C++».

**WebView2 падает с ERROR_BUSY.**
при переносе проекта на другую машину нужно удалить сгенерированное (включая target, dist, node_modules), иначе WebView2 падает с ERROR_BUSY
### Один экземпляр приложения

`tauri-plugin-single-instance` обязателен: «Открыть в LAST WORK TABLE» из проводника
запускает новый процесс. Без плагина второй экземпляр пытался бы занять тот же
профиль WebView2 и падал (`0x800700AA`), а Windows открывал бы файл браузером
по умолчанию — снаружи это выглядело как «пункт меню открывает Edge».

Теперь второй процесс передаёт путь первому и завершается: окно поднимается и
открывает проект (`app:launch-path` → `explorer`). Требует Rust **≥ 1.90**.

### Пункт в контекстном меню проводника

Ставится **установщиком** (`src-tauri/windows/hooks.nsh`, макрос
`NSIS_HOOK_POSTINSTALL`): `Directory\shell`, `Directory\Background\shell`,
`*\shell`. При удалении ключи снимаются, чтобы не оставалось пунктов со
ссылкой на удалённый exe.

Страховка для портативной сборки — `shell::auto_integrate` при первом запуске.
Маркер `shell-integration.json` не даёт вернуть пункт после ручного выключения.
