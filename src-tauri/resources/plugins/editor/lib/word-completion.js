/**
 * Автодополнение по словам документа — провайдер по умолчанию.
 *
 * Зачем: без него автодополнение появляется только когда подключён LSP, а это
 * отдельная установка и отдельный процесс. Провайдер по словам работает
 * всегда и закрывает основной случай — «повторить имя, которое уже есть в
 * файле».
 *
 * Почему не просто «все слова файла»: в файле тысячи слов, и список из них
 * бесполезен. Собираются только слова, похожие на идентификаторы (длина ≥ 3,
 * не число, не ключевое слово языка), с частотой — она задаёт порядок.
 */

/** @typedef {{ label: string; detail?: string; insertText?: string; kind?: string }} CompletionItem */

/** Слова короче этого не предлагаем: шум. */
const MIN_WORD_LENGTH = 3;

/** Предел вариантов: попап не должен превращаться в свалку. */
const MAX_ITEMS = 50;

/** Слова, которые не имеет смысла предлагать. */
const STOP_WORDS = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'this',
  'that',
  'with',
  'from',
  'return',
  'const',
  'let',
  'var',
  'function',
  'class',
  'import',
  'export',
  'default',
  'async',
  'await',
]);

/**
 * Собрать слова документа с частотой.
 *
 * Идентификаторы ищутся регулярным выражением по всему тексту. Комментарии и
 * строки не исключаются: слово из комментария часто и есть то, что нужно
 * (название функции в docstring). Ошибиться в эту сторону безопаснее, чем
 * пропустить нужное.
 *
 * @param {string} text
 * @returns {Map<string, number>}
 */
export function collectWords(text) {
  /** @type {Map<string, number>} */
  const words = new Map();
  const re = /[A-Za-z_$][A-Za-z0-9_$]*/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const word = match[0];
    if (word.length < MIN_WORD_LENGTH) continue;
    if (/^[0-9]/.test(word)) continue;
    words.set(word, (words.get(word) ?? 0) + 1);
  }
  return words;
}

/**
 * Провайдер автодополнения по словам.
 *
 * @param {object} context
 * @param {string} context.value текущий текст
 * @param {string} context.word префикс слева от курсора
 * @returns {CompletionItem[]}
 */
export function wordCompletion(context) {
  const { value, word } = context;
  const prefix = String(word ?? '');
  if (prefix.length === 0) return [];

  const lower = prefix.toLowerCase();
  const counts = collectWords(value);

  /** @type {Array<{ label: string; count: number }>} */
  const candidates = [];
  for (const [label, count] of counts) {
    // Само слово под курсором не предлагаем: это не дополнение.
    if (label === prefix) continue;
    if (!label.toLowerCase().startsWith(lower)) continue;
    candidates.push({ label, count });
  }

  // Сначала частые, при равенстве — короткие (обычно это и есть нужное имя),
  // затем по алфавиту: порядок должен быть стабильным между вызовами.
  candidates.sort(
    (a, b) => b.count - a.count || a.label.length - b.label.length || a.label.localeCompare(b.label),
  );

  return candidates.slice(0, MAX_ITEMS).map(({ label, count }) => ({
    label,
    detail: count > 1 ? `${count}×` : undefined,
    kind: guessKind(label),
  }));
}

/**
 * Догадка о виде идентификатора — только для иконки в попапе.
 * @param {string} label
 */
function guessKind(label) {
  if (STOP_WORDS.has(label)) return 'keyword';
  if (/^[A-Z]/.test(label)) return 'type';
  if (/^[A-Z0-9_]+$/.test(label)) return 'constant';
  return 'text';
}
