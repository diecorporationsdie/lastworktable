/**
 * Тесты LSP: фрейминг JSON-RPC и преобразование позиций.
 *
 * Это те места, где ошибки тихие: сообщение «немного не разобралось» или
 * «подчёркнуто не то слово». Проверяются ровно они, без запуска сервера.
 *
 * Запуск: `node --test tests/lsp.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { encodeMessage, JsonRpcClient, LspStreamParser } from '../src-tauri/resources/plugins/lsp/lib/rpc.js';
import {
  editorToPosition,
  offsetOfLineColumn,
  offsetToPosition,
  positionToOffset,
  rangeToEditor,
  wordAt,
} from '../src-tauri/resources/plugins/lsp/lib/positions.js';
import { fromUri, toUri } from '../src-tauri/resources/plugins/lsp/lib/server.js';

// ---------------------------------------------------------------------------
// Фрейминг
// ---------------------------------------------------------------------------

/** Собрать все сообщения из потока. */
function parseAll(chunks) {
  const parser = new LspStreamParser();
  const messages = [];
  parser.onMessage((m) => messages.push(m));
  for (const chunk of chunks) parser.push(chunk);
  return messages;
}

test('rpc: сообщение кодируется с Content-Length по байтам', () => {
  const encoded = encodeMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.match(encoded, /^Content-Length: \d+\r\n\r\n/);
  const length = Number(/Content-Length: (\d+)/.exec(encoded)[1]);
  const body = encoded.slice(encoded.indexOf('\r\n\r\n') + 4);
  assert.equal(length, new TextEncoder().encode(body).length);
});

test('rpc: кириллица не ломает Content-Length', () => {
  // Длина в байтах ≠ длине в символах: русский текст в сообщении — обычное дело.
  const message = { jsonrpc: '2.0', method: 'x', params: { text: 'привет' } };
  const encoded = encodeMessage(message);
  const length = Number(/Content-Length: (\d+)/.exec(encoded)[1]);
  const body = encoded.slice(encoded.indexOf('\r\n\r\n') + 4);
  assert.equal(length, new TextEncoder().encode(body).length);
  assert.notEqual(length, body.length, 'для кириллицы байты и символы различаются');
});

test('rpc: одно сообщение в одном чанке', () => {
  const messages = parseAll([encodeMessage({ jsonrpc: '2.0', id: 1, result: { ok: true } })]);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].result, { ok: true });
});

test('rpc: заголовок и тело разорваны между чанками', () => {
  // Реальный случай: `proc:data` приходит кусками произвольного размера.
  const full = encodeMessage({ jsonrpc: '2.0', id: 2, result: 'ok' });
  const messages = parseAll([full.slice(0, 10), full.slice(10, 20), full.slice(20)]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].result, 'ok');
});

test('rpc: тело разорвано посередине JSON', () => {
  const full = encodeMessage({ jsonrpc: '2.0', id: 3, result: { nested: [1, 2, 3] } });
  const bodyStart = full.indexOf('\r\n\r\n') + 4;
  const messages = parseAll([full.slice(0, bodyStart + 5), full.slice(bodyStart + 5)]);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].result, { nested: [1, 2, 3] });
});

test('rpc: несколько сообщений в одном чанке', () => {
  const first = encodeMessage({ jsonrpc: '2.0', id: 1, result: 'a' });
  const second = encodeMessage({ jsonrpc: '2.0', id: 2, result: 'b' });
  const messages = parseAll([first + second]);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].result, 'a');
  assert.equal(messages[1].result, 'b');
});

test('rpc: несколько сообщений, разрезанных в случайных местах', () => {
  const stream =
    encodeMessage({ jsonrpc: '2.0', id: 1, result: 'a' }) +
    encodeMessage({ jsonrpc: '2.0', id: 2, result: 'b' }) +
    encodeMessage({ jsonrpc: '2.0', method: 'notify', params: { x: 1 } });

  // Режем по одному символу — худший случай.
  const messages = parseAll(stream.split(''));
  assert.equal(messages.length, 3);
  assert.equal(messages[2].method, 'notify');
});

test('rpc: битый JSON не роняет разбор остальных', () => {
  const bad = 'Content-Length: 5\r\n\r\n{bad}';
  const good = encodeMessage({ jsonrpc: '2.0', id: 1, result: 'ok' });
  const messages = parseAll([bad + good]);
  assert.equal(messages.length, 1, 'валидное сообщение после битого должно разобраться');
  assert.equal(messages[0].result, 'ok');
});

test('rpc: заголовок без Content-Length останавливает разбор', () => {
  // Рассинхронизация потока: продолжать бессмысленно.
  const messages = parseAll(['X-Unknown: 1\r\n\r\n{"jsonrpc":"2.0"}']);
  assert.equal(messages.length, 0);
});

// ---------------------------------------------------------------------------
// JSON-RPC клиент
// ---------------------------------------------------------------------------

test('rpc client: запрос получает ответ по id', async () => {
  /** @type {string[]} */
  const sent = [];
  const client = new JsonRpcClient((payload) => sent.push(payload));

  const promise = client.request('textDocument/completion', { x: 1 });
  assert.equal(sent.length, 1);

  // Сервер отвечает.
  client.feed(encodeMessage({ jsonrpc: '2.0', id: 1, result: { items: [] } }));
  assert.deepEqual(await promise, { items: [] });
});

test('rpc client: ошибка сервера отклоняет промис', async () => {
  const client = new JsonRpcClient(() => {});
  const promise = client.request('bad/method', null);
  client.feed(
    encodeMessage({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32601, message: 'Method not found' },
    }),
  );
  await assert.rejects(promise, /Method not found/);
});

test('rpc client: параллельные запросы не путают ответы', async () => {
  const client = new JsonRpcClient(() => {});
  const a = client.request('a', null);
  const b = client.request('b', null);

  // Ответы приходят в обратном порядке.
  client.feed(encodeMessage({ jsonrpc: '2.0', id: 2, result: 'B' }));
  client.feed(encodeMessage({ jsonrpc: '2.0', id: 1, result: 'A' }));

  assert.equal(await a, 'A');
  assert.equal(await b, 'B');
});

test('rpc client: таймаут отклоняет промис', async () => {
  const client = new JsonRpcClient(() => {});
  await assert.rejects(client.request('slow', null, 20), /нет ответа/);
});

test('rpc client: уведомления сервера доходят до подписчика', () => {
  const client = new JsonRpcClient(() => {});
  /** @type {unknown[]} */
  const received = [];
  client.onNotification('textDocument/publishDiagnostics', (params) => received.push(params));

  client.feed(
    encodeMessage({
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: { uri: 'file:///a.ts', diagnostics: [] },
    }),
  );

  assert.equal(received.length, 1);
});

test('rpc client: на запрос сервера приходит ответ', () => {
  /** @type {string[]} */
  const sent = [];
  const client = new JsonRpcClient((payload) => sent.push(payload));

  client.feed(
    encodeMessage({
      jsonrpc: '2.0',
      id: 99,
      method: 'workspace/configuration',
      params: { items: [{}, {}] },
    }),
  );

  assert.equal(sent.length, 1, 'клиент обязан ответить, иначе сервер ждёт');
  const body = sent[0].slice(sent[0].indexOf('\r\n\r\n') + 4);
  const response = JSON.parse(body);
  assert.equal(response.id, 99);
  assert.deepEqual(response.result, [null, null]);
});

test('rpc client: dispose отклоняет ожидающие запросы', async () => {
  const client = new JsonRpcClient(() => {});
  const promise = client.request('pending', null, 10000);
  client.dispose();
  await assert.rejects(promise, /закрыт/);
});

// ---------------------------------------------------------------------------
// Позиции
// ---------------------------------------------------------------------------

const TEXT = ['const a = 1;', 'function f() {', '  return 42;', '}'].join('\n');

test('positions: позиция → смещение и обратно', () => {
  // Строка 0, символ 0.
  assert.equal(positionToOffset(TEXT, { line: 0, character: 0 }), 0);
  // Строка 1, символ 0 — начало второй строки.
  assert.equal(positionToOffset(TEXT, { line: 1, character: 0 }), 13);
  // Обратно.
  assert.deepEqual(offsetToPosition(TEXT, 13), { line: 1, character: 0 });
});

test('positions: позиция за концом строки не выходит за неё', () => {
  // Сервер может прислать позицию на удалённой строке — clamp, а не падение.
  const offset = positionToOffset(TEXT, { line: 1, character: 999 });
  const pos = offsetToPosition(TEXT, offset);
  assert.equal(pos.line, 1);
  assert.equal(pos.character, 'function f() {'.length, 'зажата в конец строки');
});

test('positions: позиция за концом файла', () => {
  assert.equal(positionToOffset(TEXT, { line: 99, character: 0 }), TEXT.length);
});

test('positions: диапазон в 1-based вид для редактора', () => {
  const range = {
    start: { line: 2, character: 2 },
    end: { line: 2, character: 8 },
  };
  const editor = rangeToEditor(TEXT, range);
  assert.equal(editor.line, 3, 'строки в редакторе 1-based');
  assert.equal(editor.column, 3);
  assert.equal(editor.endLine, 3);
  assert.equal(editor.endColumn, 9);
});

test('positions: курсор редактора → позиция LSP', () => {
  assert.deepEqual(editorToPosition(TEXT, 1, 1), { line: 0, character: 0 });
  assert.deepEqual(editorToPosition(TEXT, 3, 3), { line: 2, character: 2 });
});

test('positions: offsetOfLineColumn', () => {
  assert.equal(offsetOfLineColumn(TEXT, 1, 1), 0);
  assert.equal(offsetOfLineColumn(TEXT, 2, 1), 13);
});

test('positions: wordAt находит слово под курсором', () => {
  const text = 'const value = other;';
  const offset = text.indexOf('value') + 2;
  const result = wordAt(text, offset);
  assert.equal(result.word, 'value');
  assert.equal(text.slice(result.start, result.end), 'value');
});

test('positions: wordAt на границе слова', () => {
  const text = 'const value;';
  const offset = text.indexOf('value');
  assert.equal(wordAt(text, offset).word, 'value');
});

// ---------------------------------------------------------------------------
// URI
// ---------------------------------------------------------------------------

test('uri: Windows-путь кодируется в file://', () => {
  assert.equal(toUri('C:\\project\\a.ts'), 'file:///C:/project/a.ts');
});

test('uri: пробелы кодируются', () => {
  assert.equal(toUri('C:\\My Projects\\a.ts'), 'file:///C:/My%20Projects/a.ts');
});

test('uri: обратное преобразование', () => {
  assert.equal(fromUri('file:///C:/project/a.ts'), 'C:/project/a.ts');
  assert.equal(fromUri('file:///C:/My%20Projects/a.ts'), 'C:/My Projects/a.ts');
});

test('uri: кириллица в пути', () => {
  const path = 'C:\\проекты\\файл.ts';
  const uri = toUri(path);
  // Кириллица в URI должна быть процентно-кодирована, иначе сервер не откроет
  // файл: `file://` требует ASCII.
  assert.match(uri, /^file:\/\/\//);
  assert.ok(!/[А-я]/.test(uri), `URI должен быть ASCII: ${uri}`);
  assert.match(uri, /%D0%BF/);
  // Обратное преобразование возвращает исходный путь.
  assert.equal(fromUri(uri), 'C:/проекты/файл.ts');
});

test('uri: roundtrip для вложенных путей', () => {
  for (const path of ['C:\\a\\b\\c.ts', '/home/user/a.ts', 'C:\\a b\\c d.ts']) {
    assert.equal(fromUri(toUri(path)), path.replace(/\\/g, '/'));
  }
});
