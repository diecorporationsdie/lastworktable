import { DisposableBase, toDisposable } from '../disposable';
import type { Disposable } from '../disposable';
import { PluginError } from '../errors';
import type { PluginManifest } from '../types';
import { satisfies } from '../util/semver';
import type { PluginModule } from './api';
import type { CapabilityRegistry } from './capability-registry';
import { PluginContextImpl } from './context';
import type { PluginContextDeps } from './context';
import type { PluginModuleLoader } from './module-loader';
import { PluginRegistry } from './registry';
import type { PluginSource } from './source';

export interface PluginHostDeps {
  readonly source: PluginSource;
  readonly loader: PluginModuleLoader;
  readonly contextDeps: PluginContextDeps;
}

export type ActivationEvent =
  | { readonly type: 'start'; readonly manifest: PluginManifest }
  | { readonly type: 'ok'; readonly manifest: PluginManifest }
  | { readonly type: 'error'; readonly manifest: PluginManifest; readonly error: unknown }
  | {
      readonly type: 'skipped';
      readonly manifest: PluginManifest;
      readonly reasons: readonly string[];
    };

export type ActivationProgress = (event: ActivationEvent) => void;

interface ActivePlugin {
  readonly manifest: PluginManifest;
  readonly module: PluginModule;
  readonly context: PluginContextImpl;
  readonly disposables: Disposable[];
}

interface ActivationOrder {
  readonly ordered: PluginManifest[];
  readonly missing: Map<string, string[]>;
}

export class PluginHost extends DisposableBase {
  private readonly registry = this._store.add(new PluginRegistry());
  private readonly active = new Map<string, ActivePlugin>();
  /** Последняя ошибка активации по id: причина нужна в диагностике. */
  private readonly failures = new Map<string, string>();

  constructor(private readonly deps: PluginHostDeps) {
    super();
  }

  get capabilities(): CapabilityRegistry {
    return this.deps.contextDeps.capabilities;
  }

  /** Кэш манифестов: `list()` источника может быть дорогим (скан диска). */
  private manifests: PluginManifest[] | null = null;

  /**
   * Очередь операций с жизненным циклом плагинов.
   *
   * Активация, выгрузка и перезагрузка меняют одни и те же коллекции
   * (`active`, `registry`, capabilities), поэтому идти параллельно они не
   * могут. Без сериализации получалась гонка: пока `activateAll` поднимал
   * плагины, пришедшее событие `plugins:changed` запускало `reloadMany`,
   * и `activate()` падал с «already active» — на сплэше это выглядело как
   * крестики у плагинов, которые на самом деле работали.
   */
  private lifecycle: Promise<unknown> = Promise.resolve();

  /**
   * Выполнить операцию эксклюзивно, после всех предыдущих.
   *
   * Очередь не «залипает» на ошибке: храним проглоченную копию, иначе одна
   * неудачная перезагрузка заблокировала бы все следующие.
   */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lifecycle.then(task, task);
    this.lifecycle = run.catch(() => undefined);
    return run;
  }

  async listAvailable(): Promise<PluginManifest[]> {
    if (!this.manifests) this.manifests = await this.deps.source.list();
    return this.manifests;
  }

  /** Сбросить кэш манифестов — после установки/удаления плагина. */
  invalidate(): void {
    this.manifests = null;
    this.deps.source.invalidate?.();
  }

  async activate(id: string): Promise<PluginManifest> {
    // Идемпотентность: повторная активация уже активного плагина — не ошибка.
    //
    // Раньше здесь бросался `already active`, и гонка между `activateAll` и
    // перезагрузкой превращала её в крестик на сплэше при живом плагине.
    // «Уже работает» и «не смог запустить» — разные вещи, и вторая не должна
    // маскироваться под первую.
    const existing = this.active.get(id);
    if (existing) return existing.manifest;

    let manifest = (await this.listAvailable()).find((m) => m.id === id);
    if (!manifest) {
      // Плагин могли только что установить: один повторный скан, не больше.
      this.invalidate();
      manifest = (await this.listAvailable()).find((m) => m.id === id);
    }
    if (!manifest) throw new PluginError(id, 'not found in source');

    this.assertRequirements(manifest);

    const entry = await this.deps.source.load(id);
    if (entry.manifest.trust === 'sandboxed') {
      throw new PluginError(id, 'sandboxed plugins are not supported yet');
    }

    const module = await this.deps.loader.load(entry);
    const context = new PluginContextImpl(entry.manifest, this.deps.contextDeps);
    const disposables: Disposable[] = [];

    if (entry.styleCode) disposables.push(this.injectStyle(id, entry.styleCode));
    else if (entry.manifest.style) {
      // Манифест обещает стили, но файл не прочитался. Молчать нельзя:
      // плагин будет работать, а выглядеть — нет (подсветка отдаёт классы
      // `tok-*`, а цвета для них не приехали).
      this.deps.contextDeps.log.scoped('plugins').warn(
        `плагин «` + id + `»: стиль «` + entry.manifest.style + `» объявлен, но не прочитан — оформление не применится`,
      );
    }
    for (const output of entry.manifest.outputs ?? []) {
      disposables.push(this.deps.contextDeps.io.declareOutput(id, output.id));
    }

    try {
      await module.activate?.(context);
    } catch (e) {
      for (const d of disposables) this.safeDispose(d);
      context.dispose();
      this.deps.contextDeps.io.dropPlugin(id);
      this.capabilities.dropPlugin(id);
      this.failures.set(id, describe(e));
      throw new PluginError(id, 'activate failed', e);
    }

    this.failures.delete(id);
    this.active.set(id, { manifest: entry.manifest, module, context, disposables });
    this.registry.register(id, () => void this.doDeactivate(id));
    this.deps.contextDeps.events.emit('plugin:activated', {
      id,
      version: entry.manifest.version,
    });
    return entry.manifest;
  }

  /**
   * Выгрузить плагин.
   *
   * Публичный вход идёт через очередь; внутренняя работа — в
   * `deactivateNow`, потому что её же вызывает `cascadeDependents` изнутри
   * уже занятой очереди. Вызов `deactivate` оттуда означал бы ожидание
   * задачи, которая ждёт саму себя, — взаимоблокировку.
   */
  async deactivate(id: string): Promise<void> {
    return this.enqueue(() => this.deactivateNow(id));
  }

  /** Выгрузка без постановки в очередь. Только для внутренних вызовов. */
  private async deactivateNow(id: string): Promise<void> {
    if (!this.active.has(id)) return;
    // Capabilities нужно зафиксировать ДО выгрузки: `doDeactivate` удаляет
    // запись из `active`, и после этого список уже не получить. Раньше каскад
    // из-за этого не срабатывал никогда.
    const provides = (this.active.get(id)?.manifest.provides ?? []).map((p) => p.id);
    await this.doDeactivate(id);
    this.registry.unregister(id);
    this.deps.contextDeps.events.emit('plugin:deactivated', { id });
    await this.cascadeDependents(id, provides);
  }

  /**
   * Перезагрузка одного плагина: выгрузить модуль и загрузить заново.
   *
   * Нужна для горячей перезагрузки при правке `index.js`. Зависимые плагины
   * не трогаем: их capabilities на время перезагрузки исчезают, но
   * `cascadeDependents` вызывается только при явном удалении.
   *
   * Если новая версия не активировалась, плагин остаётся неактивным, а причина
   * сохраняется в `failureReason()` — иначе правка `index.js` «тихо» ломала бы
   * IDE и пользователь видел бы только исчезнувшую панель.
   */
  async reload(id: string): Promise<void> {
    return this.enqueue(() => this.reloadNow(id));
  }

  /** Перезагрузка без постановки в очередь. Только для внутренних вызовов. */
  private async reloadNow(id: string): Promise<void> {
    const wasActive = this.active.has(id);
    if (wasActive) {
      await this.doDeactivate(id);
      this.registry.unregister(id);
    }
    try {
      await this.activate(id);
    } catch (e) {
      this.failures.set(id, describe(e));
      this.deps.contextDeps.events.emit('plugin:failed', { id, error: describe(e) });
      throw e;
    }
  }

  /** Перезагрузить несколько плагинов, сохранив порядок зависимостей. */
  async reloadMany(ids: readonly string[]): Promise<void> {
    // Через очередь: перезагрузка меняет те же коллекции, что и активация,
    // и не должна идти с ней параллельно.
    return this.enqueue(async () => {
      this.invalidate();
      const manifests = await this.listAvailable();
      const { ordered } = this.orderByDependencies(manifests);
      const wanted = new Set(ids);
      // Отключённые плагины в `listAvailable` не попадают, поэтому их нет в
      // `ordered` — но их надо именно выгрузить, а не «поднять после правки».
      const available = new Set(manifests.map((m) => m.id));

      for (const id of wanted) {
        if (available.has(id)) continue;
        // Плагин отключили (или удалили): снимаем его с работы. Иначе панель
        // оставалась бы на экране, а кнопка включения «терялась» — именно так
        // выглядел баг с исчезающим тумблером.
        if (this.active.has(id)) {
          await this.deactivateNow(id);
          continue;
        }
        // Плагин удалён целиком: его могло не быть в `ordered` и не быть активным.
        if (this.failures.delete(id)) continue;
      }

      // Порядок зависимостей сохраняем, но перезагружаем только изменившиеся.
      for (const manifest of ordered) {
        if (!wanted.has(manifest.id)) continue;
        try {
          await this.reloadNow(manifest.id);
        } catch (e) {
          console.error(`[plugin:${manifest.id}] reload failed`, e);
        }
      }
    });
  }

  isActive(id: string): boolean {
    return this.active.has(id);
  }

  listActive(): string[] {
    return this.registry.list();
  }

  /** Причина последнего провала активации/перезагрузки. */
  failureReason(id: string): string | undefined {
    return this.failures.get(id);
  }

  /** Манифест активного плагина. */
  manifestOf(id: string): PluginManifest | undefined {
    return this.active.get(id)?.manifest;
  }

  async activateAll(onProgress?: ActivationProgress): Promise<void> {
    return this.enqueue(async () => {
      this.invalidate();
      const manifests = await this.listAvailable();
      const { ordered, missing } = this.orderByDependencies(manifests);

      for (const [id, reasons] of missing) {
        const manifest = manifests.find((m) => m.id === id);
        this.failures.set(id, `пропущен: ${reasons.join('; ')}`);
        if (manifest) onProgress?.({ type: 'skipped', manifest, reasons });
        console.warn(`[plugin:${id}] skipped activation: ${reasons.join('; ')}`);
      }

      /** @type {PluginManifest[]} */
      const failed: PluginManifest[] = [];

      for (const m of ordered) {
        onProgress?.({ type: 'start', manifest: m });
        try {
          await this.activate(m.id);
          onProgress?.({ type: 'ok', manifest: m });
        } catch (e) {
          onProgress?.({ type: 'error', manifest: m, error: e });
          console.error(`[plugin:${m.id}] activation failed`, e);
          failed.push(m);
        }
      }

      // Второй проход по упавшим.
      //
      // Причина провала на первом проходе часто временная: плагин ждал
      // capability, который публикует сосед, активировавшийся позже. К этому
      // моменту все остальные уже поднялись, и повтор проходит. Без второго
      // прохода плагин оставался «крестиком» до перезапуска IDE, хотя
      // технически был готов работать.
      for (const m of failed) {
        if (this.active.has(m.id)) continue;
        try {
          await this.activate(m.id);
          this.failures.delete(m.id);
          onProgress?.({ type: 'ok', manifest: m });
          this.deps.contextDeps.log
            .scoped('plugins')
            .info(`«${m.id}» активирован со второй попытки`);
        } catch {
          // Вторая неудача — окончательная: причина уже записана выше.
        }
      }
    });
  }

  async shutdown(): Promise<void> {
    const ids = this.listActive();
    for (const id of [...ids].reverse()) await this.deactivate(id);
  }

  dispose(): void {
    for (const id of this.listActive()) void this.deactivate(id);
    super.dispose();
  }

  private assertRequirements(manifest: PluginManifest): void {
    const missing: string[] = [];
    for (const req of manifest.requires ?? []) {
      if (req.optional) continue;
      if (!this.capabilities.satisfiesRequirement(req.id, req.version)) {
        missing.push(`${req.id}${req.version ? `@${req.version}` : ''}`);
      }
    }
    if (missing.length > 0) {
      throw new PluginError(manifest.id, `missing required capabilities: ${missing.join(', ')}`);
    }
  }

  /**
   * Топологическая сортировка по `requires` → `provides`.
   *
   * Цикл — это локальная ошибка: раньше `visiting` не очищался при выбросе
   * исключения, поэтому один цикл «отравлял» соседние плагины, и они тоже
   * пропускались. Теперь стек обхода чистится всегда, а в `missing` попадают
   * только реальные участники цикла.
   */
  private orderByDependencies(manifests: PluginManifest[]): ActivationOrder {
    const byId = new Map(manifests.map((m) => [m.id, m]));
    const providers = new Map<string, string[]>();
    for (const m of manifests) {
      for (const p of m.provides ?? []) {
        const arr = providers.get(p.id) ?? [];
        arr.push(m.id);
        providers.set(p.id, arr);
      }
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const ordered: PluginManifest[] = [];
    const missing = new Map<string, string[]>();

    const visit = (id: string): string[] => {
      if (visited.has(id)) return [];
      if (visiting.has(id)) {
        return [`цикл зависимостей: ${id}`];
      }
      const manifest = byId.get(id);
      if (!manifest) return [];

      visiting.add(id);
      const unresolved: string[] = [];
      try {
        for (const req of manifest.requires ?? []) {
          if (req.optional) continue;
          const candidates = (providers.get(req.id) ?? []).filter((pid) => {
            const provider = byId.get(pid);
            const decl = provider?.provides?.find((p) => p.id === req.id);
            if (!decl) return false;
            return req.version ? satisfies(decl.version, req.version) : true;
          });
          if (candidates.length === 0) {
            unresolved.push(`${req.id}${req.version ? `@${req.version}` : ''}`);
            continue;
          }
          for (const pid of candidates) {
            for (const problem of visit(pid)) unresolved.push(problem);
          }
        }
      } finally {
        visiting.delete(id);
      }

      visited.add(id);

      if (unresolved.length > 0) {
        missing.set(id, unresolved);
        return unresolved;
      }
      ordered.push(manifest);
      return [];
    };

    for (const m of manifests) {
      const problems = visit(m.id);
      if (problems.length > 0 && !missing.has(m.id)) {
        missing.set(m.id, problems);
      }
    }

    return { ordered, missing };
  }

  private async cascadeDependents(
    removedId: string,
    goneCapabilities: readonly string[],
  ): Promise<void> {
    if (goneCapabilities.length === 0) return;
    const gone = new Set(goneCapabilities);

    const affected: string[] = [];
    for (const [id, plugin] of this.active) {
      if (id === removedId) continue;
      for (const req of plugin.manifest.requires ?? []) {
        if (req.optional) continue;
        if (!gone.has(req.id)) continue;
        if (!this.capabilities.satisfiesRequirement(req.id, req.version)) {
          affected.push(id);
          break;
        }
      }
    }

    if (affected.length === 0) return;

    this.deps.contextDeps.events.emit('plugin:dependencyLost', {
      provider: removedId,
      dependents: affected,
    });

    for (const id of affected) {
      console.warn(`[plugin:${id}] deactivating: lost required capability from ${removedId}`);
      this.failures.set(id, `зависимость от ${removedId} потеряна`);
      // `deactivateNow`, а не `deactivate`: мы уже внутри очереди, и
      // постановка новой задачи означала бы ожидание самих себя.
      await this.deactivateNow(id);
    }
  }

  private async doDeactivate(id: string): Promise<void> {
    const plugin = this.active.get(id);
    if (!plugin) return;
    this.active.delete(id);

    try {
      await plugin.module.deactivate?.();
    } catch (e) {
      console.error(`[plugin:${id}] deactivate failed`, e);
    }

    for (const d of plugin.disposables) this.safeDispose(d);
    plugin.context.dispose();
    this.deps.contextDeps.io.dropPlugin(id);
    this.capabilities.dropPlugin(id);
  }

  private safeDispose(d: Disposable): void {
    try {
      d.dispose();
    } catch (e) {
      console.error('[plugin] dispose failed', e);
    }
  }

  private injectStyle(id: string, css: string): Disposable {
    const el = document.createElement('style');
    el.dataset.pluginId = id;
    el.textContent = css;
    document.head.appendChild(el);
    return toDisposable(() => el.remove());
  }
}

function describe(e: unknown): string {
  if (e instanceof PluginError) {
    return e.cause === undefined ? e.message : `${e.message}: ${describe(e.cause)}`;
  }
  if (e instanceof Error) return e.message;
  return typeof e === 'string' ? e : JSON.stringify(e);
}
