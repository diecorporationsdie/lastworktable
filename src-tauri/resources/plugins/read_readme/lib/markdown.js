/**
 * Markdown → HTML без зависимостей.
 *
 * ## Почему свой парсер, а не библиотека
 *
 * Плагины грузятся без сборки и без `node_modules`: `import x from 'marked'`
 * не работает. Тащить бандл в плагин — значит потерять главное свойство
 * плагина (папка с текстом, которую можно прочитать).
 *
 * ## Безопасность
 *
 * Текст файла — внешние данные: его могли написать в чужом репозитории.
 * Поэтому **весь** текст сначала экранируется, и только потом в него
 * вставляется разметка. HTML из файла не проходит никогда: `<script>` в
 * README останется текстом. Ссылки дополнительно проверяются на схему —
 * `javascript:` не должен стать кликабельным.
 *
 * ## Что поддерживается
 *
 * Заголовки `#`…`######`, абзацы, **жирный**, *курсив*, `код`,
 * ~~зачёркнутый~~, блоки кода с языком, списки (маркированные и
 * нумерованные, с вложенностью), цитаты, горизонтальные линии, ссылки,
 * картинки, таблицы, чек-листы `- [x]`, экранирование `\*`.
 */

/**
 * Маркер плейсхолдера.
 *
 * Частные символы Unicode (область для внутреннего использования) выбраны
 * вместо `\u0000`: управляющие символы в регулярках запрещены линтером, и
 * они же ломают буфер обмена, если строка случайно туда попадёт.
 */
const PH_OPEN = '\uE000';
const PH_CLOSE = '\uE001';

/** Экранирование HTML: единственная защита от разметки внутри файла. */
/** @param {string} text */
export function escapeHtml(text) {
  return String(text).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

/**
 * Безопасный URL для ссылки или картинки.
 *
 * `javascript:` и `data:` в ссылке — это исполнение кода по клику.
 * `data:` разрешён только для картинок: так вставляют небольшие иконки.
 *
 * @param {string} raw
 * @param {boolean} [allowData]
 */
function safeUrl(raw, allowData = false) {
  const url = raw.trim();
  // Пробелы и переводы строк внутри `java\nscript:` — известный обход
  // фильтров. Схему проверяем по «сжатой» строке, а отдаём исходную.
  const compact = url.replace(/\s/g, '');
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(compact);
  if (!scheme) return url; // относительный путь — как есть
  const name = scheme[1].toLowerCase();
  if (name === 'http' || name === 'https' || name === 'mailto') return url;
  if (allowData && name === 'data' && /^data:image\//i.test(compact)) return url;
  return '';
}

/** Встроенная разметка: код, жирный, курсив, зачёркнутый, ссылки, картинки. */
/** @param {string} text @param {{ links?: boolean }} [options] */
export function inline(text, options = {}) {
  const links = options.links !== false;

  // Код внутри абзаца выделяем первым: внутри него разметка не работает.
  // Заменяем на плейсхолдеры, чтобы последующие проходы его не тронули.
  /** @type {string[]} */
  const codes = [];
  let out = text.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return `${PH_OPEN}CODE${codes.length - 1}${PH_CLOSE}`;
  });

  out = escapeHtml(out);

  // Экранирование Markdown: `\*` — это звёздочка, а не курсив.
  out = out.replace(
    /\\([\\`*_{}[\]()#+\-.!|~])/g,
    (_, ch) => `${PH_OPEN}ESC${ch.charCodeAt(0)}${PH_CLOSE}`,
  );

  // Картинки: до ссылок, иначе `![alt](src)` разберётся как ссылка.
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (match, alt, src, title) => {
    const url = safeUrl(src, true);
    if (!url) return escapeHtml(match);
    const t = title ? ` title="${escapeHtml(title)}"` : '';
    return `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"${t} loading="lazy" />`;
  });

  if (links) {
    // Автоссылки `<https://…>` разбираются до обычных ссылок.
    out = out.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, (_, url) => {
      const safe = safeUrl(url);
      return safe
        ? `<a href="${escapeHtml(safe)}" target="_blank" rel="noreferrer">${escapeHtml(url)}</a>`
        : escapeHtml(url);
    });

    out = out.replace(
      /\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
      (match, label, href, title) => {
        const url = safeUrl(href);
        if (!url) return escapeHtml(match);
        const t = title ? ` title="${escapeHtml(title)}"` : '';
        return `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer"${t}>${label}</a>`;
      },
    );
  }

  out = out
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');

  // Возвращаем код и экранированные символы.
  out = out.replace(
    new RegExp(`${PH_OPEN}CODE(\\d+)${PH_CLOSE}`, 'g'),
    (_, i) => `<code>${escapeHtml(codes[Number(i)])}</code>`,
  );
  out = out.replace(
    new RegExp(`${PH_OPEN}ESC(\\d+)${PH_CLOSE}`, 'g'),
    (_, i) => escapeHtml(String.fromCharCode(Number(i))),
  );

  return out;
}

/** Строка — начало блока кода? Возвращает язык или `null`. */
/** @param {string} line */
function fenceOf(line) {
  const match = /^\s*(`{3,}|~{3,})\s*([^\s`]*)\s*$/.exec(line);
  if (!match) return null;
  return { marker: match[1], lang: match[2] ?? '' };
}

/**
 * Разобрать таблицу, начинающуюся со строки `index`.
 *
 * Признак таблицы GitHub: строка заголовка, затем разделитель из `---` с
 * двоеточиями. Без разделителя это обычный текст с `|`.
 *
 * @param {string[]} lines
 * @param {number} index
 * @returns {{ html: string; next: number } | null}
 */
function parseTable(lines, index) {
  const header = lines[index];
  const divider = lines[index + 1];
  if (divider === undefined) return null;
  if (!header.includes('|') || !/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(divider)) return null;
  if (!divider.includes('-')) return null;

  /** @param {string} row */
  const cells = (row) =>
    row
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .split('|')
      .map((c) => c.trim());

  const head = cells(header);
  // Выравнивание из разделителя: `:--` влево, `:-:` по центру, `--:` вправо.
  const align = cells(divider).map((c) => {
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return '';
  });

  let next = index + 2;
  /** @type {string[]} */
  const rows = [];
  while (next < lines.length && lines[next].includes('|') && lines[next].trim() !== '') {
    rows.push(lines[next]);
    next++;
  }

  const th = head
    .map((c, i) => `<th${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(c)}</th>`)
    .join('');
  const body = rows
    .map((row) => {
      const cols = cells(row);
      // Дополняем короткие строки: иначе таблица «ломается» на краю.
      while (cols.length < head.length) cols.push('');
      return `<tr>${cols
        .slice(0, head.length)
        .map((c, i) => `<td${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(c)}</td>`)
        .join('')}</tr>`;
    })
    .join('');

  return {
    html: `<table><thead><tr>${th}</tr></thead>${body ? `<tbody>${body}</tbody>` : ''}</table>`,
    next,
  };
}

/**
 * Собрать список с вложенностью.
 *
 * Вложенность считается по отступу: два пробела или табуляция на уровень.
 * Без этого вложенные списки схлопывались бы в один плоский — а в README
 * они встречаются постоянно.
 *
 * @param {string[]} lines
 * @param {number} index
 * @returns {{ html: string; next: number } | null}
 */
function parseList(lines, index) {
  /** @param {string} line */
  const itemOf = (line) => {
    const match = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (!match) return null;
    return {
      indent: match[1].replace(/\t/g, '    ').length,
      ordered: /\d/.test(match[2]),
      start: parseInt(match[2], 10) || 1,
      text: match[3],
    };
  };

  const first = itemOf(lines[index]);
  if (!first) return null;

  const baseIndent = first.indent;
  const ordered = first.ordered;

  /** @type {Array<{ text: string; children: string[]; indent: number }>} */
  const items = [];
  let i = index;

  while (i < lines.length) {
    const item = itemOf(lines[i]);
    if (!item) {
      // Пустая строка внутри списка — часть пункта, если дальше снова пункт.
      if (lines[i].trim() === '' && i + 1 < lines.length && itemOf(lines[i + 1])) {
        i++;
        continue;
      }
      break;
    }
    if (item.indent < baseIndent) break;
    if (item.indent === baseIndent && item.ordered !== ordered) break;

    if (item.indent > baseIndent) {
      // Вложенный список: отдаём его пункту-родителю целиком.
      const nested = parseList(lines, i);
      if (nested && items.length > 0) {
        items[items.length - 1].children.push(nested.html);
        i = nested.next;
        continue;
      }
    }

    items.push({ text: item.text, children: [], indent: item.indent });
    i++;
  }

  const html = items
    .map((item) => {
      // Чек-лист `- [ ]` / `- [x]` — как в GitHub.
      const check = /^\[([ xX])\]\s+(.*)$/.exec(item.text);
      if (check) {
        const checked = check[1].toLowerCase() === 'x';
        const content = `<input type="checkbox" disabled${checked ? ' checked' : ''} /> ${inline(
          check[2],
        )}`;
        return `<li class="md-task">${content}${item.children.join('')}</li>`;
      }
      return `<li>${inline(item.text)}${item.children.join('')}</li>`;
    })
    .join('');

  const start = ordered && first.start !== 1 ? ` start="${first.start}"` : '';
  const tag = ordered ? 'ol' : 'ul';
  return { html: `<${tag}${start}>${html}</${tag}>`, next: i };
}

/** Жёсткий перенос строки: два пробела в конце. */
const HARD_BREAK = `${PH_OPEN}BR${PH_CLOSE}`;

/**
 * Разобрать Markdown в HTML.
 *
 * @param {string} source
 * @returns {string}
 */
export function renderMarkdown(source) {
  // Нормализуем переводы строк и BOM: файл мог прийти из Windows.
  const text = String(source ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');

  const lines = text.split('\n');
  /** @type {string[]} */
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // --- Блок кода ---
    const fence = fenceOf(line);
    if (fence) {
      const marker = fence.marker[0];
      const body = [];
      i++;
      while (i < lines.length) {
        const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[i]);
        if (close && close[1][0] === marker) {
          i++;
          break;
        }
        body.push(lines[i]);
        i++;
      }
      // Язык — только как класс: подсветку делает плагин `syntax`, а не мы.
      const lang = fence.lang ? ` class="language-${escapeHtml(fence.lang)}"` : '';
      out.push(`<pre><code${lang}>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    // --- Пустая строка ---
    if (line.trim() === '') {
      i++;
      continue;
    }

    // --- Горизонтальная линия ---
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      out.push('<hr />');
      i++;
      continue;
    }

    // --- Заголовок ---
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const id = slug(heading[2]);
      out.push(`<h${level} id="${escapeHtml(id)}">${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    // --- Цитата ---
    if (/^\s*>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      // Внутри цитаты может быть своя разметка — разбираем рекурсивно.
      out.push(`<blockquote>${renderMarkdown(body.join('\n'))}</blockquote>`);
      continue;
    }

    // --- Таблица ---
    const table = parseTable(lines, i);
    if (table) {
      out.push(table.html);
      i = table.next;
      continue;
    }

    // --- Список ---
    const list = parseList(lines, i);
    if (list) {
      out.push(list.html);
      i = list.next;
      continue;
    }

    // --- Абзац ---
    // Строки подряд — один абзац: в Markdown одиночный перенос не рвёт его.
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !fenceOf(lines[i]) &&
      !/^#{1,6}\s/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) &&
      !/^\s*([-*_])\s*(\1\s*){2,}$/.test(lines[i]) &&
      !parseTable(lines, i)
    ) {
      para.push(lines[i]);
      i++;
    }
    if (para.length > 0) {
      // Два пробела в конце строки — жёсткий перенос, как в спецификации.
      const joined = para
        .map((l) => l.replace(/\s+$/, (m) => (m.length >= 2 ? HARD_BREAK : '')))
        .join('\n');
      out.push(
        `<p>${inline(joined)
          .replace(/\n/g, ' ')
          .replace(new RegExp(HARD_BREAK, 'g'), '<br />')}</p>`,
      );
      continue;
    }

    // Ничего не подошло — выводим как текст, чтобы не потерять содержимое.
    out.push(`<p>${inline(line)}</p>`);
    i++;
  }

  return out.join('\n');
}

/**
 * Якорь заголовка: `## Раздел 1. Тест` → `раздел-1-тест`.
 *
 * Нужен для оглавления и для ссылок `#anchor` внутри документа.
 * @param {string} text
 */
export function slug(text) {
  return String(text)
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

/**
 * Вытащить заголовки для оглавления.
 *
 * @param {string} source
 * @returns {Array<{ level: number; text: string; id: string }>}
 */
export function outline(source) {
  const text = String(source ?? '').replace(/\r\n?/g, '\n');
  const result = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (fenceOf(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (match) {
      result.push({ level: match[1].length, text: match[2], id: slug(match[2]) });
    }
  }
  return result;
}
