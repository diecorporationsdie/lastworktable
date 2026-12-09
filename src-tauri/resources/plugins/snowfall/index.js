/**
 * Снег: ненавязчивые светящиеся снежинки, падающие сверху.
 *
 * ## Почему canvas, а не DOM
 *
 * Двести снежинок как `<div>` — это двести узлов, каждый со своим `transform`.
 * Браузер пересчитывает их стили на каждом кадре, и редактор начинает
 * подтормаживать при наборе текста. Canvas рисует всё одним вызовом и не
 * трогает DOM.
 *
 * ## Почему это не мешает работать
 *
 * - слой `pointer-events: none` — клики проходят сквозь;
 * - `z-index` ниже модальных окон и попапов;
 * - плотность намеренно низкая: снег — фон, а не аттракцион;
 * - `prefers-reduced-motion` полностью выключает анимацию.
 */

/** @typedef {import('../../../../src/core/plugin').PluginContext} PluginContext */

/** @typedef {{
 *   x: number; y: number;
 *   r: number; speed: number; drift: number;
 *   phase: number; alpha: number;
 * }} Flake */

/** Сколько снежинок на мегапиксель площади. Подобрано так, чтобы было видно,
 * но не мешало читать код. */
const DENSITY = 28;
/** Верхний предел: на 4K-мониторе иначе получается метель. */
const MAX_FLAKES = 180;

const DEFAULT_OPTIONS = {
  /** Основной цвет снежинки. */
  color: '190, 225, 255',
  /** Размер в пикселях: от и до. */
  minSize: 0.8,
  maxSize: 2.4,
  /** Скорость падения, px/кадр при 60 fps. */
  minSpeed: 0.15,
  maxSpeed: 0.75,
  /** Боковое покачивание, px. */
  drift: 0.35,
  /** Яркость свечения: 0 — без ореола. */
  glow: 6,
};

/** @param {PluginContext} ctx */
export async function activate(ctx) {
  const saved = /** @type {Partial<typeof DEFAULT_OPTIONS> & { enabled?: boolean }} */ (
    (await ctx.storage.get('snowfall', {})) ?? {}
  );
  const options = { ...DEFAULT_OPTIONS, ...saved };
  let enabled = saved.enabled !== false;

  // --- Слой --------------------------------------------------------------

  const canvas = document.createElement('canvas');
  canvas.className = 'aroma-snowfall';
  // Слой не должен перехватывать мышь: иначе он «съест» клики по редактору.
  canvas.style.cssText = [
    'position: fixed',
    'inset: 0',
    'width: 100%',
    'height: 100%',
    'pointer-events: none',
    // Ниже модальных окон (у них z-index 1000+) и попапов.
    'z-index: 40',
    'opacity: 0.85',
  ].join(';');
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);

  const context = /** @type {CanvasRenderingContext2D | null} */ (
    canvas.getContext('2d', { alpha: true })
  );
  if (!context) {
    ctx.log.warn('снег: canvas недоступен');
    canvas.remove();
    return;
  }
  // Сужаем тип один раз: в замыканиях TS не сохраняет проверку на null.
  const g = context;

  /** @type {Flake[]} */
  let flakes = [];
  let width = 0;
  let height = 0;
  let raf = 0;
  let lastTime = 0;

  function resize() {
    // devicePixelRatio: иначе на HiDPI снежинки выглядят размытыми пятнами.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    spawn();
  }

  function spawn() {
    const area = (width * height) / 1_000_000;
    const count = Math.min(MAX_FLAKES, Math.max(12, Math.round(area * DENSITY)));
    flakes = Array.from({ length: count }, () => makeFlake(true));
  }

  /** @param {boolean} anywhere `true` — разбросать по всему экрану. */
  function makeFlake(anywhere) {
    const r =
      options.minSize + Math.random() * (options.maxSize - options.minSize);
    return {
      x: Math.random() * width,
      y: anywhere ? Math.random() * height : -r * 4,
      r,
      speed: options.minSpeed + Math.random() * (options.maxSpeed - options.minSpeed),
      drift: (Math.random() - 0.5) * options.drift,
      phase: Math.random() * Math.PI * 2,
      // Крупные снежинки ярче: так появляется глубина.
      alpha: 0.25 + (r / options.maxSize) * 0.5,
    };
  }

  /**
   * @param {number} time миллисекунды
   */
  function frame(time) {
    if (!enabled) return;

    // Нормируем шаг к 60 fps: иначе на 144 Гц снег летит в 2.4 раза быстрее.
    const delta = lastTime ? Math.min((time - lastTime) / 16.67, 3) : 1;
    lastTime = time;

    g.clearRect(0, 0, width, height);
    g.shadowBlur = options.glow;
    g.shadowColor = `rgba(${options.color}, 0.9)`;

    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i];
      f.y += f.speed * delta;
      f.phase += 0.01 * delta;
      f.x += Math.sin(f.phase) * f.drift * delta;

      // Ушла за нижний край — возвращаем наверх со случайным сдвигом.
      if (f.y - f.r > height) {
        flakes[i] = makeFlake(false);
        continue;
      }
      // Боковое зацикливание: снежинка не «прилипает» к краю.
      if (f.x < -f.r * 2) f.x = width + f.r;
      else if (f.x > width + f.r * 2) f.x = -f.r;

      g.beginPath();
      g.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      g.fillStyle = `rgba(${options.color}, ${f.alpha})`;
      g.fill();
    }

    raf = requestAnimationFrame(frame);
  }

  function start() {
    if (raf) return;
    enabled = true;
    canvas.style.display = '';
    lastTime = 0;
    raf = requestAnimationFrame(frame);
  }

  function stop() {
    enabled = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    g.clearRect(0, 0, width, height);
    canvas.style.display = 'none';
  }

  // --- Настройки ---------------------------------------------------------

  /** @param {typeof options} next */
  async function apply(next) {
    Object.assign(options, next);
    await ctx.storage.set('snowfall', { ...options, enabled });
    spawn();
    if (enabled) {
      // Перерисовать сразу, не дожидаясь следующего кадра.
      lastTime = 0;
    }
  }

  // --- Жизненный цикл ----------------------------------------------------

  const onResize = () => resize();
  window.addEventListener('resize', onResize);

  // Уважаем системную настройку «уменьшить движение»: анимация на весь экран
  // для таких пользователей — не украшение, а раздражитель.
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const onReducedChange = () => {
    if (reduced.matches) stop();
    else if (enabled) start();
  };
  reduced.addEventListener('change', onReducedChange);

  resize();
  if (enabled && !reduced.matches) start();
  else stop();

  ctx.subscriptions.add(
    ctx.commands.register('snowfall.toggle', async () => {
      // Состояние сохраняется до возврата: иначе после перезапуска плагин
      // окажется включённым, хотя пользователь его выключил.
      if (enabled) {
        stop();
        await ctx.storage.set('snowfall', { ...options, enabled: false });
      } else {
        start();
        await ctx.storage.set('snowfall', { ...options, enabled: true });
      }
      return enabled;
    }, 'Снег: включить/выключить'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('snowfall.configure', (patch) => {
      // Команда может быть вызвана без аргумента — тогда просто отчёт.
      const raw = /** @type {any} */ (patch);
      if (!raw || typeof raw !== 'object') return { ...options, enabled };
      void apply({ ...options, ...raw });
      return { ...options, enabled };
    }, 'Снег: настроить'),
  );

  ctx.subscriptions.add(
    ctx.commands.register('snowfall.state', () => ({
      enabled,
      flakes: flakes.length,
      ...options,
    }), 'Снег: состояние'),
  );

  ctx.subscriptions.add({
    dispose() {
      window.removeEventListener('resize', onResize);
      reduced.removeEventListener('change', onReducedChange);
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      canvas.remove();
    },
  });
}
