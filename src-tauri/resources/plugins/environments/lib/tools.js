/**
 * Каталог инструментов: что можно добавить в окружение и какие версии бывают.
 *
 * ## Зачем отдельный модуль
 *
 * Список «что вообще ставят» — это данные, а не логика. Держать его в
 * `index.js` значит смешивать справочник с управлением окружениями: правка
 * версий выглядела бы как правка логики.
 *
 * ## Почему версии «популярные», а не «все»
 *
 * Полный список версий Node — это сотни строк, и половина из них не
 * поддерживается. Здесь — те, с которыми реально работают: последние LTS и
 * одна-две предыдущие. Полный список появится, когда плагин научится
 * скачивать инструменты и спрашивать реестр версий.
 */

/**
 * @typedef {Object} ToolVersion
 * @property {string} version
 * @property {string} [label] пояснение: «LTS», «стабильная»
 * @property {string} [bin] подкаталог с исполняемыми файлами
 * @property {string} [envKey] переменная, которую обычно ждут инструменты
 */

/**
 * @typedef {Object} ToolSpec
 * @property {string} id
 * @property {string} name
 * @property {string} icon
 * @property {string} description
 * @property {ToolVersion[]} versions
 * @property {string} [hint] куда обычно ставят
 */

/** @type {ToolSpec[]} */
export const TOOLS = [
  {
    id: 'node',
    name: 'Node.js',
    icon: '🟩',
    description: 'Среда выполнения JavaScript и npm',
    hint: 'D:\\envs\\node-22',
    versions: [
      { version: '22.11.0', label: 'LTS', bin: 'bin' },
      { version: '20.18.0', label: 'LTS', bin: 'bin' },
      { version: '18.20.4', label: 'LTS (поддержка до 2025)', bin: 'bin' },
    ],
  },
  {
    id: 'python',
    name: 'Python',
    icon: '🐍',
    description: 'Интерпретатор и pip',
    hint: 'D:\\envs\\python-3.12',
    versions: [
      { version: '3.13.0', label: 'стабильная', bin: 'Scripts' },
      { version: '3.12.7', label: 'стабильная', bin: 'Scripts' },
      { version: '3.11.10', label: 'стабильная', bin: 'Scripts' },
      { version: '3.10.15', label: 'стабильная', bin: 'Scripts' },
    ],
  },
  {
    id: 'rust',
    name: 'Rust (cargo)',
    icon: '🦀',
    description: 'Компилятор и cargo',
    hint: '%USERPROFILE%\\.cargo',
    versions: [
      { version: 'stable', label: 'стабильная', bin: 'bin' },
      { version: 'nightly', label: 'nightly', bin: 'bin' },
      { version: '1.82.0', label: 'зафиксированная', bin: 'bin' },
    ],
  },
  {
    id: 'go',
    name: 'Go',
    icon: '🔵',
    description: 'Компилятор и go-модули',
    hint: 'C:\\Go',
    versions: [
      { version: '1.23.3', label: 'стабильная', bin: 'bin' },
      { version: '1.22.9', label: 'стабильная', bin: 'bin' },
    ],
  },
  {
    id: 'java',
    name: 'Java (JDK)',
    icon: '☕',
    description: 'JDK для Java и Kotlin',
    hint: 'C:\\Program Files\\Java\\jdk-21',
    versions: [
      { version: '21', label: 'LTS', bin: 'bin' },
      { version: '17', label: 'LTS', bin: 'bin' },
      { version: '11', label: 'LTS', bin: 'bin' },
    ],
  },
  {
    id: 'dotnet',
    name: '.NET SDK',
    icon: '🟣',
    description: 'SDK для C# и F#',
    hint: 'C:\\Program Files\\dotnet',
    versions: [
      { version: '8.0', label: 'LTS', bin: '' },
      { version: '9.0', label: 'STS', bin: '' },
      { version: '6.0', label: 'LTS (поддержка до 2024)', bin: '' },
    ],
  },
  {
    id: 'android',
    name: 'Android SDK',
    icon: '🤖',
    description: 'Платформы, build-tools, эмулятор',
    hint: '%LOCALAPPDATA%\\Android\\Sdk',
    versions: [
      { version: '34 (Android 14)', bin: 'platform-tools' },
      { version: '35 (Android 15)', bin: 'platform-tools' },
      { version: '33 (Android 13)', bin: 'platform-tools' },
    ],
  },
  {
    id: 'flutter',
    name: 'Flutter',
    icon: '🐦',
    description: 'SDK Flutter и Dart',
    hint: 'C:\\src\\flutter',
    versions: [
      { version: 'stable', label: 'стабильная', bin: 'bin' },
      { version: 'beta', label: 'beta', bin: 'bin' },
    ],
  },
  {
    id: 'cmake',
    name: 'CMake',
    icon: '🔨',
    description: 'Система сборки для C/C++',
    hint: 'C:\\Program Files\\CMake',
    versions: [
      { version: '3.31', bin: 'bin' },
      { version: '3.29', bin: 'bin' },
    ],
  },
  {
    id: 'llvm',
    name: 'LLVM / Clang',
    icon: '⚙',
    description: 'Компилятор Clang и инструменты',
    hint: 'C:\\Program Files\\LLVM',
    versions: [
      { version: '19', bin: 'bin' },
      { version: '18', bin: 'bin' },
    ],
  },
  {
    id: 'git',
    name: 'Git',
    icon: '🌿',
    description: 'Система контроля версий',
    hint: 'C:\\Program Files\\Git',
    versions: [
      { version: '2.47', bin: 'cmd' },
      { version: '2.45', bin: 'cmd' },
    ],
  },
  {
    id: 'mysql',
    name: 'MySQL',
    icon: '🗃',
    description: 'Сервер и клиент MySQL',
    hint: 'C:\\Program Files\\MySQL',
    versions: [
      { version: '8.4', bin: 'bin' },
      { version: '8.0', bin: 'bin' },
    ],
  },
  {
    id: 'postgres',
    name: 'PostgreSQL',
    icon: '🐘',
    description: 'Сервер и psql',
    hint: 'C:\\Program Files\\PostgreSQL',
    versions: [
      { version: '17', bin: 'bin' },
      { version: '16', bin: 'bin' },
    ],
  },
];

/**
 * Найти инструмент по id.
 *
 * @param {string} id
 * @returns {ToolSpec | null}
 */
export function findTool(id) {
  return TOOLS.find((tool) => tool.id === id) ?? null;
}

/**
 * Подкаталог с бинарниками для конкретной версии.
 *
 * @param {string} toolId
 * @param {string} version
 * @returns {string | undefined}
 */
export function binFor(toolId, version) {
  const tool = findTool(toolId);
  return tool?.versions.find((v) => v.version === version)?.bin;
}
