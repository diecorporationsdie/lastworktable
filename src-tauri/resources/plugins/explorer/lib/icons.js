/**
 * Иконки файлов по типу.
 *
 * ## Зачем
 *
 * Раньше проводник рисовал `📄` для любого файла и `📁` для папки: в дереве
 * из `main.rs`, `package.json`, `style.css` и `README.md` все строки выглядели
 * одинаково, и файл приходилось искать по имени. Здесь тип определяется по
 * расширению (и по точному имени — `package.json` важнее `.json`), а цвет
 * помогает узнать файл до чтения подписи.
 *
 * ## Почему глифы, а не SVG
 *
 * Иконка должна работать без загрузки ресурсов и без сети. Текстовый глиф
 * наследует шрифт и не требует ни спрайта, ни `fetch`. Цвет задаётся классом,
 * поэтому тема может его переопределить.
 */

/**
 * @typedef {Object} FileIcon
 * @property {string} glyph
 * @property {string} color цвет в CSS-форме
 * @property {string} kind короткое имя типа (для `title`)
 */

/**
 * Точные имена: важнее расширения. `package.json` — это манифест npm, а не
 * «просто json», и узнавать его хочется сразу.
 * @type {Record<string, FileIcon>}
 */
const BY_NAME = {
  'package.json': { glyph: '📦', color: '#cb3837', kind: 'npm' },
  'package-lock.json': { glyph: '🔒', color: '#8a8a8a', kind: 'lock' },
  'tsconfig.json': { glyph: '⚙', color: '#3178c6', kind: 'typescript config' },
  'cargo.toml': { glyph: '📦', color: '#dea584', kind: 'cargo' },
  'cargo.lock': { glyph: '🔒', color: '#8a8a8a', kind: 'lock' },
  'dockerfile': { glyph: '🐳', color: '#2496ed', kind: 'docker' },
  'makefile': { glyph: '🔨', color: '#6d8086', kind: 'make' },
  '.gitignore': { glyph: '🌿', color: '#f14e32', kind: 'git' },
  '.gitattributes': { glyph: '🌿', color: '#f14e32', kind: 'git' },
  '.editorconfig': { glyph: '⚙', color: '#8a8a8a', kind: 'editorconfig' },
  '.env': { glyph: '🔑', color: '#ecd53f', kind: 'env' },
  'license': { glyph: '📜', color: '#d4a72c', kind: 'license' },
  'readme.md': { glyph: '📖', color: '#519aba', kind: 'markdown' },
  'vite.config.ts': { glyph: '⚡', color: '#bd34fe', kind: 'vite' },
  'tauri.conf.json': { glyph: '🦀', color: '#ffc131', kind: 'tauri' },
};

/**
 * Расширения → иконка.
 * @type {Record<string, FileIcon>}
 */
const BY_EXT = {
  // Языки
  rs: { glyph: '🦀', color: '#dea584', kind: 'Rust' },
  ts: { glyph: 'TS', color: '#3178c6', kind: 'TypeScript' },
  tsx: { glyph: 'TS', color: '#61dafb', kind: 'TSX' },
  js: { glyph: 'JS', color: '#f1e05a', kind: 'JavaScript' },
  mjs: { glyph: 'JS', color: '#f1e05a', kind: 'JavaScript' },
  cjs: { glyph: 'JS', color: '#f1e05a', kind: 'JavaScript' },
  jsx: { glyph: 'JS', color: '#61dafb', kind: 'JSX' },
  json: { glyph: '{}', color: '#cbcb41', kind: 'JSON' },
  py: { glyph: '🐍', color: '#3572a5', kind: 'Python' },
  go: { glyph: 'GO', color: '#00add8', kind: 'Go' },
  java: { glyph: '☕', color: '#b07219', kind: 'Java' },
  kt: { glyph: 'KT', color: '#a97bff', kind: 'Kotlin' },
  swift: { glyph: '🕊', color: '#f05138', kind: 'Swift' },
  c: { glyph: 'C', color: '#555555', kind: 'C' },
  h: { glyph: 'H', color: '#555555', kind: 'C header' },
  cpp: { glyph: 'C+', color: '#f34b7d', kind: 'C++' },
  cc: { glyph: 'C+', color: '#f34b7d', kind: 'C++' },
  hpp: { glyph: 'H+', color: '#f34b7d', kind: 'C++ header' },
  cs: { glyph: 'C#', color: '#178600', kind: 'C#' },
  rb: { glyph: '💎', color: '#701516', kind: 'Ruby' },
  php: { glyph: '🐘', color: '#4f5d95', kind: 'PHP' },
  lua: { glyph: '🌙', color: '#000080', kind: 'Lua' },
  sh: { glyph: '$_', color: '#89e051', kind: 'Shell' },
  bash: { glyph: '$_', color: '#89e051', kind: 'Shell' },
  zsh: { glyph: '$_', color: '#89e051', kind: 'Shell' },
  ps1: { glyph: 'PS', color: '#012456', kind: 'PowerShell' },
  sql: { glyph: '🗃', color: '#e38c00', kind: 'SQL' },

  // Веб
  html: { glyph: '🌐', color: '#e34c26', kind: 'HTML' },
  htm: { glyph: '🌐', color: '#e34c26', kind: 'HTML' },
  css: { glyph: '#', color: '#563d7c', kind: 'CSS' },
  scss: { glyph: '#', color: '#c6538c', kind: 'SCSS' },
  less: { glyph: '#', color: '#1d365d', kind: 'Less' },
  svg: { glyph: '🖼', color: '#ffb13b', kind: 'SVG' },
  xml: { glyph: '📐', color: '#8a8a8a', kind: 'XML' },

  // Данные и конфиги
  yml: { glyph: '⚙', color: '#cb171e', kind: 'YAML' },
  yaml: { glyph: '⚙', color: '#cb171e', kind: 'YAML' },
  toml: { glyph: '⚙', color: '#9c4221', kind: 'TOML' },
  ini: { glyph: '⚙', color: '#8a8a8a', kind: 'INI' },
  env: { glyph: '🔑', color: '#ecd53f', kind: 'env' },
  md: { glyph: '📖', color: '#519aba', kind: 'Markdown' },
  markdown: { glyph: '📖', color: '#519aba', kind: 'Markdown' },
  txt: { glyph: '📄', color: '#8a8a8a', kind: 'текст' },
  log: { glyph: '📋', color: '#8a8a8a', kind: 'лог' },
  diff: { glyph: '±', color: '#8a8a8a', kind: 'diff' },
  patch: { glyph: '±', color: '#8a8a8a', kind: 'patch' },

  // Медиа
  png: { glyph: '🖼', color: '#a074c4', kind: 'изображение' },
  jpg: { glyph: '🖼', color: '#a074c4', kind: 'изображение' },
  jpeg: { glyph: '🖼', color: '#a074c4', kind: 'изображение' },
  gif: { glyph: '🖼', color: '#a074c4', kind: 'изображение' },
  webp: { glyph: '🖼', color: '#a074c4', kind: 'изображение' },
  ico: { glyph: '🖼', color: '#a074c4', kind: 'иконка' },
  mp3: { glyph: '🎵', color: '#a074c4', kind: 'аудио' },
  wav: { glyph: '🎵', color: '#a074c4', kind: 'аудио' },
  mp4: { glyph: '🎬', color: '#a074c4', kind: 'видео' },
  pdf: { glyph: '📕', color: '#e5252a', kind: 'PDF' },

  // Архивы и бинарники
  zip: { glyph: '🗜', color: '#8a8a8a', kind: 'архив' },
  gz: { glyph: '🗜', color: '#8a8a8a', kind: 'архив' },
  tar: { glyph: '🗜', color: '#8a8a8a', kind: 'архив' },
  exe: { glyph: '⚙', color: '#8a8a8a', kind: 'программа' },
  dll: { glyph: '⚙', color: '#8a8a8a', kind: 'библиотека' },
  wasm: { glyph: '⚙', color: '#654ff0', kind: 'WebAssembly' },
};

/** Иконка по умолчанию. */
const DEFAULT_FILE = { glyph: '📄', color: '#8a8a8a', kind: 'файл' };
/** Иконка папки. */
const FOLDER = { glyph: '📁', color: '#dcb67a', kind: 'папка' };
/** Иконка открытой папки. */
const FOLDER_OPEN = { glyph: '📂', color: '#dcb67a', kind: 'папка' };

/**
 * Определить иконку для имени файла.
 *
 * @param {string} name
 * @param {{ isDir?: boolean; expanded?: boolean }} [options]
 * @returns {FileIcon}
 */
export function iconFor(name, options = {}) {
  if (options.isDir) return options.expanded ? FOLDER_OPEN : FOLDER;

  const lower = String(name).toLowerCase();

  // Точное имя важнее расширения: `package.json` — не «просто json».
  const byName = BY_NAME[lower];
  if (byName) return byName;

  // `Dockerfile.dev`, `Makefile.win`: имя без расширения тоже узнаваемо.
  const stem = lower.split('.')[0];
  if (stem && BY_NAME[stem]) return BY_NAME[stem];

  const dot = lower.lastIndexOf('.');
  if (dot > 0) {
    const ext = lower.slice(dot + 1);
    const byExt = BY_EXT[ext];
    if (byExt) return byExt;
  }

  return DEFAULT_FILE;
}

/**
 * HTML иконки.
 *
 * Глиф экранируется: имя файла приходит с диска, а `innerHTML` без
 * экранирования — это XSS из имени файла.
 *
 * @param {FileIcon} icon
 * @returns {string}
 */
export function iconHtml(icon) {
  const safe = icon.glyph.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
  return `<span class="explorer-icon" style="color:${icon.color}" title="${icon.kind}">${safe}</span>`;
}
