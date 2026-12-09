import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/**', 'dist-browser-test/**', 'node_modules/**', 'src-tauri/target/**'],
  },

  // --- Ядро: TypeScript с проверкой типов -----------------------------------
  //
  // `recommendedTypeChecked` включает правила, которым нужен type-checker
  // (`no-floating-promises`, `await-thenable`). Они ловят настоящие баги:
  // забытый `await` в плагине — это молча не выполненное действие.
  {
    files: ['src/**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
      'object-shorthand': 'error',
      // Ядро не должно писать в консоль: у него есть логгер с уровнями.
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },

  // --- Плагины: чистый JS с JSDoc-типами -----------------------------------
  //
  // Здесь нет type-checked правил: плагины проверяет `npm run plugins:check`
  // (`checkJs` + `strict`). Дублировать это в eslint незачем — TypeScript
  // уже знает типы, а eslint ловит то, что типы не видят: забытый `await`,
  // `==` вместо `===`, неиспользуемые переменные.
  //
  // Почему без `projectService`: `tsconfig.plugins.json` включает только
  // `resources/plugins`, и попытка использовать общий сервис проектов
  // заставила бы eslint ругаться на файлы вне проекта.
  {
    files: ['src-tauri/resources/plugins/**/*.js'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        // Браузерные API, которыми пользуются плагины.
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        Blob: 'readonly',
        URLSearchParams: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        performance: 'readonly',
        structuredClone: 'readonly',
        ResizeObserver: 'readonly',
        MutationObserver: 'readonly',
        IntersectionObserver: 'readonly',
        getComputedStyle: 'readonly',
        CustomEvent: 'readonly',
        Event: 'readonly',
        Node: 'readonly',
        HTMLElement: 'readonly',
        HTMLInputElement: 'readonly',
        HTMLTextAreaElement: 'readonly',
        HTMLCanvasElement: 'readonly',
        KeyboardEvent: 'readonly',
        MouseEvent: 'readonly',
        localStorage: 'readonly',
        matchMedia: 'readonly',
        devicePixelRatio: 'readonly',
        CSS: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        queueMicrotask: 'readonly',
        AbortController: 'readonly',
      },
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
      'object-shorthand': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // `console.warn`/`error` — единственный способ увидеть проблему в
      // плагине: у него нет отладчика IDE.
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // Ошибка в обработчике события не должна всплывать в чужой код.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // --- Тесты: `.mjs`, Node API, без проверки типов -------------------------
  //
  // Тесты пишутся на чистом JS и проверяют поведение, а не типы. Type-checked
  // правила здесь только мешают: `t.throws(() => ...)` намеренно передаёт
  // промис без `await`.
  {
    files: ['tests/**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        // Node.js
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        structuredClone: 'readonly',
        performance: 'readonly',
        URL: 'readonly',
        fetch: 'readonly',
        // Браузер (поддельный DOM в харнессе)
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        globalThis: 'readonly',
        HTMLElement: 'readonly',
        HTMLInputElement: 'readonly',
        HTMLTextAreaElement: 'readonly',
        HTMLButtonElement: 'readonly',
        HTMLCanvasElement: 'readonly',
        Node: 'readonly',
        Event: 'readonly',
        CustomEvent: 'readonly',
        KeyboardEvent: 'readonly',
        MouseEvent: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        getComputedStyle: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        queueMicrotask: 'readonly',
        CSS: 'readonly',
      },
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // --- Браузерные проверки: TypeScript без проверки типов ------------------
  //
  // Эти файлы исполняются браузером через Vite, а не проверяются tsc:
  // у них свой набор глобалов (fetch, document) и намеренно свободные
  // типы вокруг подставного контекста плагина.
  {
    files: ['tests/**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      parserOptions: { projectService: false },
      globals: {
        console: 'readonly',
        fetch: 'readonly',
        document: 'readonly',
        window: 'readonly',
        navigator: 'readonly',
        getComputedStyle: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        URL: 'readonly',
        Blob: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        structuredClone: 'readonly',
        performance: 'readonly',
      },
    },
    rules: {
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  // --- Логгер ядра: единственное место, где console — часть работы ------
  //
  // log.ts и есть обёртка над консолью: запрет console.debug внутри неё
  // означал бы, что отладочные сообщения некуда выводить.
  {
    files: ['src/core/log.ts'],
    rules: { 'no-console': 'off' },
  },

  // --- Конфиги сборки ------------------------------------------------------
  {
    files: ['*.config.{js,ts}', 'vite*.config.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      parserOptions: { projectService: false },
      globals: { process: 'readonly', console: 'readonly' },
    },
  },
);
