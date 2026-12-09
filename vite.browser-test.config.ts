import { defineConfig } from 'vite';

/**
 * Сборка страниц проверки в настоящем браузере.
 *
 * ## Зачем отдельная конфигурация
 *
 * `GraphModuleLoader` опирается на `Blob`, `URL.createObjectURL` и
 * динамический `import()` blob-URL. В Node этого нет, поэтому обычные тесты
 * проверяют только граф модулей. Здесь страница исполняется в настоящем
 * браузере и проверяет реальный путь загрузки.
 *
 * ## Две страницы
 *
 * - `index.html` — загрузчик: относительные импорты, `?raw`, `.json`, отказ
 *   от голых импортов и циклов;
 * - `plugins.html` — плагины: панель менеджера, canvas снега, панель
 *   окружений. Проверяется то, что видит пользователь, — разметка и стили,
 *   которых нет в поддельном DOM.
 *
 * ## Почему `publicDir` указывает на плагины
 *
 * Странице нужны настоящие файлы плагинов (`plugin.json`, `index.js`) —
 * те же, что в поставке. Копировать их в тесты значило бы проверять копию,
 * а не то, что реально грузится.
 *
 * Запуск:
 *
 * ```bash
 * npm run test:browser
 * ```
 */
export default defineConfig({
  root: 'tests/browser',
  // Плагины доступны по `/plugins/...` — тот же путь, что в приложении.
  publicDir: '../../src-tauri/resources/plugins',
  build: {
    outDir: '../../dist-browser-test',
    emptyOutDir: true,
    target: 'es2022',
    // Без минификации: разбирать вывод при падении проще.
    minify: false,
    sourcemap: true,
    rollupOptions: {
      input: {
        main: 'tests/browser/index.html',
        plugins: 'tests/browser/plugins.html',
      },
    },
  },
  server: {
    port: 1421,
    strictPort: true,
  },
});
