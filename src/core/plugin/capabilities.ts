/**
 * Типы общеизвестных capability-контрактов.
 *
 * Зачем это в ядре: плагин, который берёт `syntax.api`, получает `unknown` и
 * вынужден либо приводить тип вручную, либо не иметь проверки вовсе. Здесь
 * лежит один источник правды для контрактов, которые делят несколько плагинов.
 *
 * Использование в JS-плагине (проверяется `npm run plugins:check`):
 *
 * ```js
 * /** @typedef {import('../../../../src/core/plugin/capabilities').SyntaxApi} SyntaxApi *\/
 * const handle = await ctx.capabilities.waitFor('syntax.api');
 * /** @type {SyntaxApi | null} *\/
 * const syntax = handle ? handle.api : null;
 * ```
 *
 * Важно: это **только типы**. Никакого рантайм-кода здесь нет и быть не может —
 * плагин грузится как отдельный модуль без импортов.
 */

import type { Disposable } from '../disposable';

// ---------------------------------------------------------------------------
// syntax.api — реестр языков и подсветка
// ---------------------------------------------------------------------------

export interface SyntaxToken {
  /** Смещение начала токена в символах строки. */
  readonly start: number;
  /** Смещение конца (исключая). */
  readonly end: number;
  readonly type: SyntaxTokenType;
}

export type SyntaxTokenType =
  | 'comment'
  | 'string'
  | 'template'
  | 'number'
  | 'keyword'
  | 'type'
  | 'namespace'
  | 'function'
  | 'variable'
  | 'property'
  | 'constant'
  | 'operator'
  | 'punctuation'
  | 'tag'
  | 'attribute'
  | 'decorator'
  | 'regexp'
  | 'macro'
  | 'lifetime'
  | 'invalid';

export interface TokenizeResult {
  readonly tokens: readonly SyntaxToken[];
  /** Состояние на конец строки. Сравнивается, чтобы не пересчитывать файл. */
  readonly state: unknown;
}

export interface LanguageProvider {
  readonly id: string;
  readonly name?: string;
  /** Расширения без точки, регистр не важен. */
  readonly extensions?: readonly string[];
  /** Точные имена файлов: `Cargo.toml`, `Dockerfile`. */
  readonly filenames?: readonly string[];
  readonly aliases?: readonly string[];
  /** Регулярное выражение для первой строки (shebang). */
  readonly firstLine?: RegExp;
  readonly startState?: () => unknown;
  readonly tokenizeLine: (line: string, state: unknown, lineIndex: number) => TokenizeResult;
  readonly languageConfiguration?: Record<string, unknown>;
}

export interface LanguageDescriptor {
  readonly id: string;
  readonly name: string;
  readonly extensions: readonly string[];
  readonly filenames: readonly string[];
}

export interface TokenizedDocument {
  readonly provider: LanguageProvider | null;
  readonly lineCount: number;
  setText(text: string, fromLine?: number): void;
  setProvider(provider: LanguageProvider | null): void;
  tokensOf(line: number): readonly SyntaxToken[];
  textOf(line: number): string;
  htmlOf(line: number): string;
}

export interface SyntaxApi {
  readonly version: string;
  readonly tokenTypes: readonly SyntaxTokenType[];
  readonly size: number;
  readonly helpers: Record<string, unknown>;
  register(provider: LanguageProvider): { ok: boolean; error?: string };
  unregister(id: string): boolean;
  get(id: string): LanguageProvider | null;
  list(): LanguageDescriptor[];
  detect(path: string, firstLine?: string): { id: string; name: string } | null;
  open(path: string, text: string, languageId?: string): TokenizedDocument;
  close(path: string): void;
  document(path: string): TokenizedDocument | null;
  setLanguage(path: string, languageId: string): boolean;
  html(path: string, line: number): string;
  tokens(path: string, line: number): readonly SyntaxToken[];
}

// ---------------------------------------------------------------------------
// editor.api — управление редактором
// ---------------------------------------------------------------------------

export interface EditorTabInfo {
  readonly path: string;
  readonly name: string;
  readonly dirty: boolean;
  readonly active: boolean;
}

/** Диагностика в координатах редактора (1-based). */
export interface EditorDiagnostic {
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly message: string;
  readonly severity: 'error' | 'warning' | 'info';
}

/** Контекст, который получает провайдер автодополнения. */
export interface CompletionContext {
  readonly path: string;
  readonly value: string;
  readonly offset: number;
  /** 1-based. */
  readonly line: number;
  /** 1-based. */
  readonly column: number;
  /** Префикс слова слева от курсора. */
  readonly word: string;
}

export interface CompletionItem {
  readonly label: string;
  readonly detail?: string;
  /** Текст для вставки; по умолчанию `label`. */
  readonly insertText?: string;
  readonly kind?: string;
}

export type CompletionProvider = (
  context: CompletionContext,
) => Promise<CompletionItem[]> | CompletionItem[];

export interface EditorApi {
  readonly version: string;
  open(path: string, options?: { name?: string; line?: number }): Promise<void>;
  close(path: string): Promise<void>;
  save(): Promise<boolean>;
  saveAll(): Promise<number>;
  reload(path: string): Promise<boolean>;
  getActive(): string | null;
  listTabs(): EditorTabInfo[];
  revealLine(path: string, line: number): void;
  setLanguage(path: string, languageId: string): boolean;
  /** Опубликовать диагностику для файла. */
  setDiagnostics(path: string, diagnostics: readonly EditorDiagnostic[]): void;
  getDiagnostics(path: string): readonly EditorDiagnostic[];
  /**
   * Подключить провайдер автодополнения (обычно LSP).
   *
   * Без провайдера редактор дополняет по словам документа — это работает
   * всегда и не требует установленного языкового сервера.
   */
  setCompletionProvider(provider: CompletionProvider | null): void;
}

// ---------------------------------------------------------------------------
// menu.api — верхнее меню
// ---------------------------------------------------------------------------

export interface MenuItemSpec {
  readonly label: string;
  readonly command?: string;
  readonly keys?: string;
  readonly checked?: boolean;
  /**
   * Команда, возвращающая `true`/`false` — состояние для галочки.
   *
   * Читается при каждом открытии меню. Нужна для переключателей вроде
   * «Автосохранение»: без неё галочка показывала бы состояние на момент
   * регистрации меню, то есть всегда исходное.
   */
  readonly state?: string;
  readonly enabled?: boolean;
  readonly submenu?: readonly MenuItemSpec[];
  readonly separator?: boolean;
}

export interface MenuSpec {
  readonly label: string;
  readonly items: readonly MenuItemSpec[];
}

export interface MenuApi {
  readonly version: string;
  addMenu(spec: MenuSpec, owner?: string): Disposable;
  addItem(label: string, item: MenuItemSpec, owner?: string): boolean;
  removeOwner(owner: string): void;
  open(label: string): boolean;
  closeAll(): void;
  list(): { label: string; itemCount: number }[];
}

// ---------------------------------------------------------------------------
// Реестр имён capability
// ---------------------------------------------------------------------------

/**
 * Имена capability, на которые можно безопасно завязываться.
 *
 * Строковые литералы в коде плагинов — источник опечаток: `syntax.ap` вместо
 * `syntax.api` даёт «плагин не нашёл провайдера» без внятной причины. Здесь
 * перечислены известные имена.
 */
export const CapabilityIds = {
  syntax: 'syntax.api',
  editor: 'editor.api',
  menu: 'menu.api',
} as const;

export type CapabilityId = (typeof CapabilityIds)[keyof typeof CapabilityIds];
