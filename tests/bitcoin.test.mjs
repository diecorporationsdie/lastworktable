/**
 * Тесты графика биткоина.
 *
 * Виджет обращается к внешнему API, поэтому проверяется не «пришёл ли курс»,
 * а поведение при разных ответах: успех, ошибка сети, мусор в ответе. Именно
 * эти ветки легко сломать незаметно.
 *
 * Запуск: `node --test tests/bitcoin.test.mjs`
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { FakeStorage, bundledPluginsDir, loadPlugin } from './harness.mjs';

const plugins = bundledPluginsDir();

/**
 * Загрузить виджет с подставным `fetch`.
 *
 * @param {(url: string) => Promise<unknown>} fetchImpl
 * @param {FakeStorage} [storage]
 */
async function load(fetchImpl, storage = new FakeStorage()) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url) => {
    const body = await fetchImpl(String(url));
    return {
      ok: true,
      status: 200,
      async json() {
        return body;
      },
    };
  });

  try {
    const plugin = await loadPlugin(join(plugins, 'bitcoin'), { storage });
    await plugin.activate();
    return plugin;
  } finally {
    // `fetch` восстанавливаем сразу: плагин уже сделал первый запрос.
    globalThis.fetch = original;
  }
}

/** Ответ CoinGecko как в реальности. */
const GOOD = { bitcoin: { usd: 67_432.18, usd_24h_change: 2.31 } };

// ---------------------------------------------------------------------------
// Данные
// ---------------------------------------------------------------------------

test('btc: курс и изменение сохраняются после запроса', async () => {
  const plugin = await load(async () => GOOD);
  // Первый запрос уходит при активации — даём ему завершиться.
  await new Promise((r) => setTimeout(r, 100));

  const state = await plugin.ctx.commands.execute('bitcoin.state');
  assert.equal(state.price, 67_432.18);
  assert.ok(Math.abs(state.change - 2.31) < 0.001);
  assert.equal(state.stale, false);
  assert.equal(state.points, 1);

  await plugin.deactivate();
});

test('btc: ошибка сети не роняет виджет и помечает данные устаревшими', async () => {
  const plugin = await load(async () => {
    throw new Error('нет сети');
  });
  await new Promise((r) => setTimeout(r, 100));

  const state = await plugin.ctx.commands.execute('bitcoin.state');
  assert.equal(state.price, null, 'курса нет');
  assert.equal(state.stale, true, 'данные помечены устаревшими');

  await plugin.deactivate();
});

test('btc: мусор в ответе не принимается за курс', async () => {
  const plugin = await load(async () => ({ bitcoin: {} }));
  await new Promise((r) => setTimeout(r, 100));

  const state = await plugin.ctx.commands.execute('bitcoin.state');
  assert.equal(state.price, null, 'пустой ответ — не цена');
  assert.equal(state.stale, true);

  await plugin.deactivate();
});

test('btc: история растёт с каждым обновлением', async () => {
  let price = 100;
  const plugin = await load(async () => {
    price += 10;
    return { bitcoin: { usd: price, usd_24h_change: 1 } };
  });
  await new Promise((r) => setTimeout(r, 100));

  await plugin.ctx.commands.execute('bitcoin.refresh');
  await plugin.ctx.commands.execute('bitcoin.refresh');

  const state = await plugin.ctx.commands.execute('bitcoin.state');
  assert.ok(state.points >= 2, `точек должно быть больше одной: ${state.points}`);

  await plugin.deactivate();
});

// ---------------------------------------------------------------------------
// Видимость
// ---------------------------------------------------------------------------

test('btc: команда toggle скрывает и показывает', async () => {
  const plugin = await load(async () => GOOD);
  await new Promise((r) => setTimeout(r, 80));

  const before = await plugin.ctx.commands.execute('bitcoin.state');
  const after = await plugin.ctx.commands.execute('bitcoin.toggle');

  assert.equal(after, !before.visible, 'состояние переключилось');

  await plugin.deactivate();
});

test('btc: видимость переживает перезагрузку', async () => {
  const storage = new FakeStorage();

  const first = await load(async () => GOOD, storage);
  await new Promise((r) => setTimeout(r, 80));
  await first.ctx.commands.execute('bitcoin.toggle');
  await first.deactivate();

  const second = await load(async () => GOOD, storage);
  const state = await second.ctx.commands.execute('bitcoin.state');
  assert.equal(state.visible, false, 'скрытое состояние сохранено');
  await second.deactivate();
});

test('btc: цена переживает перезагрузку', async () => {
  const storage = new FakeStorage();

  const first = await load(async () => GOOD, storage);
  await new Promise((r) => setTimeout(r, 80));
  await first.deactivate();

  // Второй запуск с сетью, которая падает: цена должна остаться из кэша.
  const second = await load(async () => {
    throw new Error('нет сети');
  }, storage);
  await new Promise((r) => setTimeout(r, 80));

  const state = await second.ctx.commands.execute('bitcoin.state');
  assert.equal(state.price, 67_432.18, 'последний известный курс сохранён');
  assert.equal(state.stale, true, 'но помечен устаревшим');

  await second.deactivate();
});

// ---------------------------------------------------------------------------
// Разметка
// ---------------------------------------------------------------------------

test('btc: виджет в правом нижнем углу и не занимает место в раскладке', async () => {
  const plugin = await load(async () => GOOD);
  await new Promise((r) => setTimeout(r, 80));

  const slot = plugin.ctx.ui.slots.at(-1);
  assert.ok(slot, 'слот создан');
  // `overlay` — единственный регион, который не отнимает высоту у редактора.
  assert.equal(slot.region, 'overlay', 'монтируется в overlay');
  // `position: 'fixed'` у слота означает «центрированная модалка»: такой слот
  // сам становится containing block-ом для `fixed`-потомков и обрезает их
  // своим `overflow`. Карточка привязывалась к нулевому боксу слота и
  // исчезала — плагин работал, а на экране ничего не было. Ровно этот баг.
  assert.equal(
    slot.element.dataset.position,
    'relative',
    'слот не должен быть модальным: иначе виджет обрезается',
  );

  const root = slot.element.querySelector('.aroma-btc');
  assert.ok(root, 'карточка отрисована');
  assert.match(root.style.cssText, /position:\s*fixed/);
  assert.match(root.style.cssText, /right:/);
  assert.match(root.style.cssText, /bottom:/);
  // Курс не должен закрывать диалоги: у модалок ядра положительный `z-index`,
  // поэтому у карточки его быть не должно.
  assert.doesNotMatch(root.style.cssText, /z-index/, 'виджет не перекрывает диалоги');

  await plugin.deactivate();
});
