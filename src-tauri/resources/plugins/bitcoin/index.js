/**
 * Курс биткоина: мини-график в правом нижнем углу над редактором.
 *
 * ## Зачем
 *
 * Это не трейдинг-терминал. Смысл — видеть курс, не уходя из IDE и не
 * открывая вкладку браузера. Поэтому: маленький график, крупная цифра,
 * обновление раз в минуту.
 *
 * ## Откуда данные
 *
 * Публичный API CoinGecko: без ключа, без регистрации, CORS разрешён.
 * Если запрос не удался — показываем последнее известное значение и
 * приглушаем его: врать про «актуальный курс» нельзя.
 *
 * ## Почему canvas
 *
 * Спарклайн из 24 точек — это 24 элемента DOM с пересчётом стилей на каждом
 * обновлении. Canvas рисует их одной операцией.
 *
 * ## Куда монтируется
 *
 * Регион `overlay` + `position: fixed` в правом нижнем углу. Не `bottom`:
 * тот занимает место в раскладке, и график отнял бы высоту у терминала.
 *
 * Слоту НЕ передаётся `position: 'fixed'`: эта опция означает «центрированная
 * модалка». Такой слот сам становится containing block-ом для
 * `fixed`-потомков (его центрирует `transform`), и карточка привязывалась к
 * нулевому боксу слота, а не к окну, после чего срезалась его `overflow`.
 * Внешне это выглядело так: плагин включается, курс обновляется и пишется в
 * хранилище, а на экране ничего нет.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

const STORAGE_KEY = 'bitcoin-widget';
/** Как часто обновлять. CoinGecko просит не чаще раза в минуту. */
const REFRESH_MS = 60_000;
/** Сколько точек истории держать: сутки по минутам не нужны, хватит 60. */
const MAX_POINTS = 60;

/**
 * Публичный endpoint.
 *
 * `vs_currency=usd` — доллар; `sparkline=true` — история за 7 дней одной
 * точкой на час, её и рисуем.
 */
const API = 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_24hr_change=true';

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const saved = /** @type {any} */ (await ctx.storage.get(STORAGE_KEY, {})) ?? {};
  let visible = saved.visible !== false;

  /** @type {number | null} */
  let price = typeof saved.price === 'number' ? saved.price : null;
  /** @type {number | null} */
  let change = typeof saved.change === 'number' ? saved.change : null;
  /** @type {number[]} */
  let history = Array.isArray(saved.history) ? saved.history : [];
  /** Обновление не удалось — показываем приглушённо. */
  let stale = false;
  let lastUpdate = typeof saved.at === 'number' ? saved.at : 0;

  let timer = 0;

  // --- DOM ---------------------------------------------------------------

  // Разметку строим через `createElement`, а не `innerHTML`: так виджет
  // работает в любом DOM (включая тестовый), и в разметку не может попасть
  // ничего из внешних данных.
  const root = document.createElement('div');
  root.className = 'aroma-btc';

  const head = document.createElement('div');
  head.className = 'aroma-btc__head';

  const label = document.createElement('span');
  label.className = 'aroma-btc__label';
  label.textContent = 'BTC';

  const priceEl = document.createElement('span');
  priceEl.className = 'aroma-btc__price';
  priceEl.dataset.role = 'price';
  priceEl.textContent = '—';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aroma-btc__close';
  closeBtn.dataset.action = 'hide';
  closeBtn.title = 'Скрыть';
  closeBtn.textContent = '×';

  head.append(label, priceEl, closeBtn);

  const changeEl = document.createElement('div');
  changeEl.className = 'aroma-btc__change';
  changeEl.dataset.role = 'change';

  const canvas = /** @type {HTMLCanvasElement} */ (document.createElement('canvas'));
  canvas.className = 'aroma-btc__chart';
  canvas.dataset.role = 'chart';
  canvas.width = 220;
  canvas.height = 48;

  root.append(head, changeEl, canvas);

  /** Формат цены: разряды через пробел, без копеек — они тут шум. */
  /** @param {number | null} value */
  function formatPrice(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return `$${Math.round(value).toLocaleString('ru-RU').replace(/\u00A0/g, ' ')}`;
  }

  /** Виджет выгружен: запоздавший ответ не должен ничего рисовать. */
  let disposed = false;

  function render() {
    if (disposed) return;
    priceEl.textContent = formatPrice(price);

    if (typeof change === 'number' && Number.isFinite(change)) {
      const sign = change >= 0 ? '+' : '';
      changeEl.textContent = `${sign}${change.toFixed(2)}% за сутки`;
      changeEl.dataset.trend = change >= 0 ? 'up' : 'down';
    } else {
      changeEl.textContent = '';
      changeEl.dataset.trend = '';
    }

    // Устаревшие данные приглушаем: пользователь должен видеть, что курс
    // не обновился, а не принимать старое за текущее.
    root.dataset.stale = stale ? 'true' : 'false';
    root.title = lastUpdate
      ? `Обновлено: ${new Date(lastUpdate).toLocaleTimeString('ru-RU')}`
      : 'Данных ещё нет';

    drawChart();
  }

  /** Нарисовать спарклайн. */
  function drawChart() {
    const context = canvas.getContext('2d');
    if (!context) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssWidth = canvas.clientWidth || 220;
    const cssHeight = canvas.clientHeight || 48;
    canvas.width = Math.floor(cssWidth * dpr);
    canvas.height = Math.floor(cssHeight * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, cssWidth, cssHeight);

    if (history.length < 2) return;

    const min = Math.min(...history);
    const max = Math.max(...history);
    // Плоский график: рисуем линию посередине, иначе деление на ноль.
    const span = max - min || 1;
    const stepX = cssWidth / (history.length - 1);
    const pad = 2;

    /** @param {number} value */
    const yOf = (value) =>
      cssHeight - pad - ((value - min) / span) * (cssHeight - pad * 2);

    // Заливка под линией: даёт объём без лишних элементов.
    const up = (history.at(-1) ?? 0) >= (history[0] ?? 0);
    const color = up ? '#4ec9b0' : '#f48771';

    context.beginPath();
    context.moveTo(0, yOf(history[0]));
    for (let i = 1; i < history.length; i++) {
      context.lineTo(i * stepX, yOf(history[i]));
    }
    context.lineTo(cssWidth, cssHeight);
    context.lineTo(0, cssHeight);
    context.closePath();
    context.fillStyle = up ? 'rgba(78, 201, 176, 0.16)' : 'rgba(244, 135, 113, 0.16)';
    context.fill();

    // Сама линия.
    context.beginPath();
    context.moveTo(0, yOf(history[0]));
    for (let i = 1; i < history.length; i++) {
      context.lineTo(i * stepX, yOf(history[i]));
    }
    context.strokeStyle = color;
    context.lineWidth = 1.5;
    context.stroke();
  }

  // --- Данные ------------------------------------------------------------

  async function refresh() {
    try {
      const response = await fetch(API, { headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const data = await response.json();
      if (disposed) return null;
      const bitcoin = data?.bitcoin;
      if (!bitcoin || typeof bitcoin.usd !== 'number') {
        throw new Error('в ответе нет курса');
      }

      price = /** @type {number} */ (bitcoin.usd);
      change =
        typeof bitcoin.usd_24h_change === 'number' ? bitcoin.usd_24h_change : null;

      // История: храним свои точки, а не тянем отдельный endpoint.
      history = [...history, price].slice(-MAX_POINTS);
      lastUpdate = Date.now();
      stale = false;

      await ctx.storage.set(STORAGE_KEY, {
        visible,
        price,
        change,
        history,
        at: lastUpdate,
      });

      render();
      return price;
    } catch (error) {
      // Не удалось — оставляем прежние данные, но помечаем их устаревшими.
      stale = true;
      render();
      ctx.log.warn(`курс BTC не обновлён: ${String(error)}`);
      return null;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => void refresh(), REFRESH_MS);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = 0;
  }

  // --- Монтаж ------------------------------------------------------------

  // Регион `overlay` — единственный, который не занимает места в раскладке.
  //
  // Опцию `position: 'fixed'` НЕ передаём. У слота она означает не «поверх
  // окна», а «центрированная модалка»: слот получает `transform`, становится
  // containing block-ом для `fixed`-потомков и обрезает их своим `overflow`.
  // Карточка привязывалась к нулевому боксу слота вместо окна и исчезала:
  // плагин активировался, курс обновлялся и писался в хранилище, а на экране
  // не было ничего. Внешне это выглядело как «включается и выключается, но
  // ничего не показывает».
  const slot = await ctx.ui.slot('overlay', { scroll: false });
  slot.element.appendChild(root);

  // Правый нижний угол окна. `cssText` задаёт только позиционирование;
  // видимость — отдельным атрибутом, иначе скрытие через CSS `display:none`
  // нельзя отменить.
  //
  // `z-index` не задаём намеренно: у `fixed`-элемента с `z-index: auto` своя
  // ступень отрисовки, и модалки ядра (у них положительный `z-index` в том же
  // stacking context) окажутся выше. Курс не должен закрывать диалоги.
  root.style.cssText = [
    'position: fixed',
    'right: 16px',
    // Статусбар ~22px: график должен быть выше него, а не под ним.
    'bottom: 34px',
  ].join(';');

  /** Показать или скрыть виджет, не теряя данных. */
  function applyVisibility() {
    root.dataset.visible = visible ? 'true' : 'false';
  }

  applyVisibility();

  ctx.subscriptions.add(slot);

  root.addEventListener('click', (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    if (target.closest('[data-action="hide"]')) {
      visible = false;
      applyVisibility();
      void ctx.storage.set(STORAGE_KEY, { visible, price, change, history, at: lastUpdate });
      ctx.ui.notify('График BTC скрыт. Вернуть: команда «BTC: показать»', {
        level: 'info',
        timeoutMs: 2500,
      });
    }
  });

  const onResize = () => drawChart();
  window.addEventListener('resize', onResize);

  ctx.subscriptions.add(
    ctx.commands.register('bitcoin.toggle', async () => {
      visible = !visible;
      applyVisibility();
      await ctx.storage.set(STORAGE_KEY, { visible, price, change, history, at: lastUpdate });
      if (visible) void refresh();
      return visible;
    }, 'BTC: показать/скрыть график'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('bitcoin.refresh', () => refresh(), 'BTC: обновить курс'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('bitcoin.state', () => ({
      visible,
      price,
      change,
      points: history.length,
      stale,
      lastUpdate,
    }), 'BTC: состояние'),
  );

  ctx.subscriptions.add({
    dispose: () => {
      disposed = true;
      stop();
      window.removeEventListener('resize', onResize);
    },
  });

  render();

  // Первый запрос сразу: ждать минуту при старте незачем. Если данных ещё
  // нет, показываем «—» и обновляемся в фоне.
  void refresh();
  start();
}
