/**
 * ViewportController: the imperative shell around the pure engine. Platform-neutral; used by the web and
 * native bindings. It owns the clock and timers (injectable), executes engine effects through a
 * `ViewportAdapter` (the binding), talks to the host (feed sourcing, signals, scroll store) and exposes a
 * subscribable snapshot for rendering.
 */
import type { PageTarget, PlatformResult, ScrollRestoreKey, TransitionTarget, ViewportSignal } from '@webster/wir';
import { createEngine, restoreKeyOf, siteKeyOf, step } from './engine/engine.js';
import { resolveNavigate } from './engine/nav.js';
import type { EngineConfig, EngineEffect, EngineEvent, EngineSite, EngineState, NavigateRefusal, SiteKey } from './engine/types.js';
import { captureScrollEntry, computeRestoreScrollTop, createScrollRestoreStore, RESTORE_IDLE_SAVE_MS, type ScrollMeasure, type ScrollRestoreStore, type StoredScrollEntry } from './restore.js';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

// Typed through globalThis so the core compiles without DOM or Node typings (web, Hermes, Node).
const g = globalThis as unknown as {
  performance?: { now(): number };
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
};

export const systemClock: Clock = {
  now: () => (g.performance ? g.performance.now() : Date.now()),
  setTimeout: (fn, ms) => g.setTimeout(fn, ms),
  clearTimeout: (h) => g.clearTimeout(h),
};

/** What the binding does for the controller. Every method is optional so headless use (tests) is possible. */
export interface ViewportAdapter {
  /** Run the transition animation and call `done()` when finished (transitionEnd). */
  startTransition?(fx: Extract<EngineEffect, { type: 'startTransition' }>, done: () => void): void;
  overscrollVisual?(direction: 'next' | 'prev', progress: number): void;
  mountChanged?(): void;
  focus?(surface: 'page' | 'endCard', pageIndex: number): void;
  announce?(message: string): void;
  /** Measure a mounted page scroller (for saveScroll); anchor = first node intersecting the top. */
  measure?(siteKey: SiteKey, pageIndex: number): (ScrollMeasure & { anchor?: { key: string; offset: number } | null }) | null;
  /** Position a page scroller. */
  scrollTo?(siteKey: SiteKey, pageIndex: number, top: number): void;
  /** Offset of an anchor node from the content top of a page, or null if not mounted (V-9.5). */
  anchorTop?(siteKey: SiteKey, pageIndex: number, anchorKey: string): number | null;
}

export interface NextSiteResult {
  readonly site: EngineSite;
  readonly hasNextSite?: boolean;
}

export interface PrevSiteResult {
  readonly site: EngineSite;
  /** Page the viewer was on (restored if the store has a position for it). */
  readonly pageId?: string;
  readonly hasPrevSite?: boolean;
}

export interface ControllerHost {
  signal?(signal: ViewportSignal): void;
  /** Feed: next recommended site, or null at the end of the feed. */
  nextSite?(): Promise<NextSiteResult | null>;
  /** Feed: previous site of the back stack, or null. */
  previousSite?(): Promise<PrevSiteResult | null>;
  /** Feed: warm the next site's bundle (images: false under data saver). */
  prefetchNextSite?(opts: { images: boolean }): void;
  /** Current surface changed (after settle, and initially). */
  pageChanged?(info: PageChangeInfo): void;
  /** A new visit id. Default: random. */
  newVisitId?(): string;
}

export interface PageChangeInfo {
  readonly site: EngineSite;
  readonly visitId: string;
  readonly surface: 'page' | 'endCard';
  readonly pageIndex: number;
  readonly pageId: string | null;
  readonly entry: 'initial' | 'next' | 'prev' | 'jump' | 'restore';
}

export interface ControllerOptions extends Omit<EngineConfig, 't' | 'visitId'> {
  readonly visitId?: string;
  readonly clock?: Clock;
  readonly store?: ScrollRestoreStore;
  readonly host?: ControllerHost;
  /** Feed site load timeout before the error card (V-6.3). Default 10 s. */
  readonly siteLoadTimeoutMs?: number;
}

export interface ViewportSnapshot {
  readonly state: EngineState;
  /** Surfaces to render: current site pages mounted + the incoming site page during a site transition. */
  readonly mounted: readonly { readonly siteKey: SiteKey; readonly site: EngineSite; readonly pageIndex: number }[];
  /** Feed: next site whose page 0 is mounted as the "next" surface (V-10.4), if resolved. */
  readonly nextSite: EngineSite | null;
  /** Site resolved for the running site transition (incoming), if any. */
  readonly incomingSite: EngineSite | null;
  /** Transition in progress, for rendering. */
  readonly transition: Extract<EngineEffect, { type: 'startTransition' }> | null;
  /** Current drag/wheel visual. */
  readonly visual: { readonly direction: 'next' | 'prev'; readonly progress: number } | null;
  /** Feed loading card is current (site not yet resolved after the animation). */
  readonly loading: boolean;
  /** Last site-load failure (service UI error card with Retry). */
  readonly loadError: boolean;
  readonly announcement: string;
  readonly version: number;
}

let visitCounter = 0;
function defaultVisitId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  visitCounter++;
  return `v-${Date.now().toString(36)}-${visitCounter}`;
}

export class ViewportController {
  private state: EngineState;
  private readonly clock: Clock;
  private readonly host: ControllerHost;
  readonly store: ScrollRestoreStore;
  private adapter: ViewportAdapter = {};
  private listeners = new Set<() => void>();
  private wakeHandle: unknown = null;
  private wakeAt: number | null = null;
  private idleSaveHandle: unknown = null;
  private pendingEffects: EngineEffect[] = [];
  private attached = false;
  private disposed = false;
  private version = 0;
  private transition: Extract<EngineEffect, { type: 'startTransition' }> | null = null;
  private visual: { direction: 'next' | 'prev'; progress: number } | null = null;
  private nextSitePromise: Promise<NextSiteResult | null> | null = null;
  private nextSiteResolved: NextSiteResult | null = null;
  private incomingSite: EngineSite | null = null;
  private loadError = false;
  private announcement = '';
  private readonly siteTimeout: number;
  private snapshotCache: ViewportSnapshot | null = null;
  private readonly sites = new Map<SiteKey, EngineSite>();
  private transitionToken = 0;

  constructor(opts: ControllerOptions) {
    this.clock = opts.clock ?? systemClock;
    this.host = opts.host ?? {};
    this.store = opts.store ?? createScrollRestoreStore({ now: () => Date.now() });
    this.siteTimeout = opts.siteLoadTimeoutMs ?? 10_000;
    const visitId = opts.visitId ?? this.newVisit();
    const { clock: _c, store: _s, host: _h, siteLoadTimeoutMs: _t, ...cfg } = opts;
    const r = createEngine({ ...cfg, visitId, t: this.clock.now() });
    this.state = r.state;
    this.sites.set(siteKeyOf(r.state.site), r.state.site);
    // Effects of creation run on attach (client only; SSR never emits signals).
    this.pendingEffects.push(...r.effects);
  }

  // ---------------------------------------------------------------------------------------------
  // lifecycle
  // ---------------------------------------------------------------------------------------------

  /** Binds the platform adapter and flushes the creation effects (initial page_view). */
  attach(adapter: ViewportAdapter): void {
    this.adapter = adapter;
    if (this.attached) return;
    this.attached = true;
    const fx = this.pendingEffects;
    this.pendingEffects = [];
    this.run(fx);
    this.host.pageChanged?.(this.pageInfo(this.state.entryKind === null ? 'initial' : 'next'));
    this.notify();
  }

  detach(): void {
    this.adapter = {};
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.attached) this.dispatch({ type: 'dispose', t: this.clock.now() });
    this.disposed = true;
    if (this.wakeHandle !== null) this.clock.clearTimeout(this.wakeHandle);
    if (this.idleSaveHandle !== null) this.clock.clearTimeout(this.idleSaveHandle);
    this.listeners.clear();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getState(): EngineState {
    return this.state;
  }

  getSnapshot = (): ViewportSnapshot => {
    if (this.snapshotCache && this.snapshotCache.version === this.version) return this.snapshotCache;
    const s = this.state;
    const mounted: { siteKey: SiteKey; site: EngineSite; pageIndex: number }[] = s.mounted.map((pageIndex) => ({ siteKey: siteKeyOf(s.site), site: s.site, pageIndex }));
    this.snapshotCache = {
      state: s,
      mounted,
      nextSite: s.nextSiteMounted && this.nextSiteResolved ? this.nextSiteResolved.site : null,
      incomingSite: this.incomingSite,
      transition: this.transition,
      visual: this.visual,
      loading: s.awaitingSite,
      loadError: this.loadError,
      announcement: this.announcement,
      version: this.version,
    };
    return this.snapshotCache;
  };

  now(): number {
    return this.clock.now();
  }

  // ---------------------------------------------------------------------------------------------
  // input
  // ---------------------------------------------------------------------------------------------

  /** Feeds one event to the engine and executes the resulting effects. Returns the effects. */
  dispatch(event: EngineEvent): readonly EngineEffect[] {
    if (this.disposed) return [];
    const before = this.state;
    const r = step(this.state, event);
    this.state = r.state;
    if (!this.attached) {
      this.pendingEffects.push(...r.effects);
      return r.effects;
    }
    this.run(r.effects);
    if (event.type === 'scrollEnd') this.scheduleIdleSave();
    this.scheduleWake();
    if (before !== this.state || r.effects.length > 0) this.notify();
    return r.effects;
  }

  /** `PlatformHost.navigatePage` and host page controls. Site code uses input `programmatic`. */
  navigate(target: PageTarget | 'nextSite' | 'prevSite', input: 'programmatic' | 'a11y' = 'programmatic'): PlatformResult<{ pageId: string; pageIndex: number }> {
    const s = this.state;
    if (s.name !== 'transitioning') {
      const r = resolveNavigate(s, target, input);
      if (!r.ok) {
        if (r.code === 'same') return { ok: true, data: { pageId: s.site.pages[s.pageIndex]?.id ?? '', pageIndex: s.pageIndex } };
        return { ok: false, code: refusalCode(r.code), message: refusalMessage(r.code) };
      }
    }
    this.dispatch({ type: 'navigate', t: this.clock.now(), target, input });
    const after = this.state;
    const tgt = after.target;
    const idx = tgt && tgt.kind === 'page' ? tgt.pageIndex : after.pageIndex;
    return { ok: true, data: { pageId: after.site.pages[idx]?.id ?? '', pageIndex: idx } };
  }

  /** Retry after a failed site load (error card). */
  retry(): void {
    this.loadError = false;
    this.nextSitePromise = null;
    this.notify();
    this.navigate('nextSite', 'a11y');
  }

  // ---------------------------------------------------------------------------------------------
  // effects
  // ---------------------------------------------------------------------------------------------

  private run(effects: readonly EngineEffect[]): void {
    let mountsChanged = false;
    for (const fx of effects) {
      switch (fx.type) {
        case 'signal':
          this.host.signal?.(fx.signal);
          break;
        case 'overscrollVisual':
          this.visual = fx.progress > 0 ? { direction: fx.direction, progress: fx.progress } : null;
          this.adapter.overscrollVisual?.(fx.direction, fx.progress);
          break;
        case 'saveScroll':
          this.saveScroll(fx.key, fx.siteKey, fx.pageIndex);
          break;
        case 'mountPage':
        case 'unmountPage':
          mountsChanged = true;
          break;
        case 'mountNextSite':
          mountsChanged = true;
          void this.ensureNextSite().then(() => this.notify());
          break;
        case 'prefetchNextSite':
          this.host.prefetchNextSite?.({ images: fx.images });
          void this.ensureNextSite().then(() => this.notify());
          break;
        case 'startTransition':
          this.startTransition(fx);
          break;
        case 'focusPage':
          this.adapter.focus?.(fx.surface, fx.pageIndex);
          break;
        case 'announce':
          this.announcement = fx.message;
          this.adapter.announce?.(fx.message);
          break;
        case 'siteChanged':
          this.sites.set(siteKeyOf(fx.site), fx.site);
          this.incomingSite = null;
          this.nextSiteResolved = null;
          this.nextSitePromise = null;
          break;
        case 'navigateRefused':
          break;
      }
    }
    if (mountsChanged) this.adapter.mountChanged?.();
    // After settling onto a page: report the change and measure the new scroller.
    for (const fx of effects) {
      if (fx.type === 'focusPage') {
        const s = this.state;
        this.host.pageChanged?.(this.pageInfo(s.entryKind ?? 'next'));
      }
    }
  }

  private pageInfo(entry: PageChangeInfo['entry']): PageChangeInfo {
    const s = this.state;
    return {
      site: s.site,
      visitId: s.visitId,
      surface: s.surface,
      pageIndex: s.surface === 'page' ? s.pageIndex : -1,
      pageId: s.surface === 'page' ? (s.site.pages[s.pageIndex]?.id ?? null) : null,
      entry,
    };
  }

  private startTransition(fx: Extract<EngineEffect, { type: 'startTransition' }>): void {
    this.transition = fx;
    this.visual = null;
    this.loadError = false;
    const token = ++this.transitionToken;
    const target = fx.target;
    if (target.kind === 'page') this.positionIncoming(siteKeyOf(this.state.site), target);
    if (target.kind === 'nextSite' || target.kind === 'prevSite') this.resolveSite(target, token);
    const done = () => {
      if (token !== this.transitionToken || this.disposed) return;
      this.transition = null;
      this.dispatch({ type: 'transitionEnd', t: this.clock.now() });
      this.afterSettle();
    };
    if (this.adapter.startTransition) this.adapter.startTransition(fx, done);
    else this.clock.setTimeout(done, fx.durationMs);
  }

  /** After a settle, the new current scroller is measured so the engine learns its edge (programmatic scroll). */
  private afterSettle(): void {
    const s = this.state;
    if (s.name !== 'settling' || s.surface !== 'page') return;
    const m = this.adapter.measure?.(siteKeyOf(s.site), s.pageIndex);
    if (m) this.dispatch({ type: 'scroll', t: this.clock.now(), scrollTop: m.scrollTop, scrollHeight: m.scrollHeight, clientHeight: m.clientHeight, source: 'programmatic' });
  }

  /** Sets the incoming page's scroll position before it animates in (V-5.1, V-9.5). */
  positionIncoming(siteKey: SiteKey, target: Extract<TransitionTarget, { kind: 'page' }>): void {
    const m = this.adapter.measure?.(siteKey, target.pageIndex);
    if (!m) return;
    let top = 0;
    if (target.entry === 'bottom') top = Math.max(0, m.scrollHeight - m.clientHeight);
    else if (target.entry === 'restore') {
      const site = this.sites.get(siteKey) ?? this.state.site;
      const e = this.store.load(restoreKeyOf(site, site.pages[target.pageIndex]?.id ?? ''));
      if (e) top = computeRestoreScrollTop(e, m, (k) => this.adapter.anchorTop?.(siteKey, target.pageIndex, k) ?? null);
      else top = Math.max(0, m.scrollHeight - m.clientHeight);
    }
    this.adapter.scrollTo?.(siteKey, target.pageIndex, top);
  }

  /** The stored restore entry of a page (V-9.5), for initial restore and history entries. */
  restoreEntry(site: EngineSite, pageIndex: number): StoredScrollEntry | null {
    return this.store.load(restoreKeyOf(site, site.pages[pageIndex]?.id ?? ''));
  }

  private ensureNextSite(): Promise<NextSiteResult | null> {
    if (!this.host.nextSite) return Promise.resolve(null);
    if (!this.nextSitePromise) {
      this.nextSitePromise = this.host.nextSite().then(
        (r) => {
          this.nextSiteResolved = r;
          if (r) this.sites.set(siteKeyOf(r.site), r.site);
          if (r === null) this.dispatch({ type: 'siteBounds', t: this.clock.now(), hasPrev: this.state.hasPrevSite, hasNext: false });
          return r;
        },
        (err: unknown) => {
          this.nextSitePromise = null;
          throw err;
        },
      );
      this.nextSitePromise.catch(() => undefined);
    }
    return this.nextSitePromise;
  }

  private resolveSite(target: TransitionTarget, token: number): void {
    let settled = false;
    const timer = this.clock.setTimeout(() => {
      if (settled || token !== this.transitionToken) return;
      settled = true;
      this.fail('loadFailed');
    }, this.siteTimeout);
    const finish = (fn: () => void) => {
      if (settled || token !== this.transitionToken || this.disposed) return;
      settled = true;
      this.clock.clearTimeout(timer);
      fn();
    };
    if (target.kind === 'nextSite') {
      this.ensureNextSite().then(
        (r) =>
          finish(() => {
            if (!r) return this.fail('endOfFeed');
            this.incomingSite = r.site;
            this.dispatch({ type: 'siteReady', t: this.clock.now(), site: r.site, visitId: this.newVisit(), hasPrevSite: true, ...(r.hasNextSite !== undefined ? { hasNextSite: r.hasNextSite } : {}) });
            this.afterSettle();
          }),
        () => finish(() => this.fail('loadFailed')),
      );
      return;
    }
    const prev = this.host.previousSite ? this.host.previousSite() : Promise.resolve(null);
    prev.then(
      (r) =>
        finish(() => {
          if (!r) return this.fail('loadFailed');
          this.sites.set(siteKeyOf(r.site), r.site);
          this.incomingSite = r.site;
          // Restore only when the store has a position for that page (V-5.2); else bottom of the last page.
          const has = r.pageId !== undefined && this.store.load(restoreKeyOf(r.site, r.pageId)) !== null;
          this.dispatch({
            type: 'siteReady',
            t: this.clock.now(),
            site: r.site,
            visitId: this.newVisit(),
            ...(has ? { pageId: r.pageId! } : {}),
            ...(r.hasPrevSite !== undefined ? { hasPrevSite: r.hasPrevSite } : {}),
            hasNextSite: true,
          });
          this.afterSettle();
        }),
      () => finish(() => this.fail('loadFailed')),
    );
  }

  private fail(reason: 'endOfFeed' | 'loadFailed'): void {
    if (reason === 'loadFailed') {
      this.loadError = true;
      this.nextSitePromise = null;
    }
    this.transition = null;
    this.incomingSite = null;
    this.transitionToken++;
    this.dispatch({ type: 'transitionFailed', t: this.clock.now(), reason });
    this.notify();
  }

  private saveScroll(key: ScrollRestoreKey, siteKey: SiteKey, pageIndex: number): void {
    const m = this.adapter.measure?.(siteKey, pageIndex);
    if (!m) return;
    this.store.save(key, captureScrollEntry(m, Date.now(), m.anchor ?? null));
  }

  private scheduleIdleSave(): void {
    if (this.idleSaveHandle !== null) this.clock.clearTimeout(this.idleSaveHandle);
    this.idleSaveHandle = this.clock.setTimeout(() => {
      this.idleSaveHandle = null;
      const s = this.state;
      if (s.surface !== 'page' || s.name === 'transitioning') return;
      this.saveScroll(restoreKeyOf(s.site, s.site.pages[s.pageIndex]?.id ?? ''), siteKeyOf(s.site), s.pageIndex);
    }, RESTORE_IDLE_SAVE_MS);
  }

  /** Saves the current page's position now (backgrounding, before unmount, V-9.3). */
  saveCurrentScroll(): void {
    const s = this.state;
    if (s.surface !== 'page') return;
    this.saveScroll(restoreKeyOf(s.site, s.site.pages[s.pageIndex]?.id ?? ''), siteKeyOf(s.site), s.pageIndex);
  }

  private scheduleWake(): void {
    const at = this.state.wakeAt;
    if (at === this.wakeAt) return;
    if (this.wakeHandle !== null) this.clock.clearTimeout(this.wakeHandle);
    this.wakeHandle = null;
    this.wakeAt = at;
    if (at === null) return;
    const delay = Math.max(0, at - this.clock.now());
    this.wakeHandle = this.clock.setTimeout(() => {
      this.wakeHandle = null;
      this.wakeAt = null;
      this.dispatch({ type: 'tick', t: Math.max(this.clock.now(), at) });
    }, delay);
  }

  private newVisit(): string {
    return this.host.newVisitId ? this.host.newVisitId() : defaultVisitId();
  }

  private notify(): void {
    this.version++;
    for (const l of [...this.listeners]) l();
  }

  /** Site descriptor for a site key known to the controller (current, incoming, next). */
  siteFor(key: SiteKey): EngineSite | undefined {
    return this.sites.get(key);
  }
}

function refusalCode(c: NavigateRefusal): 'not_supported' | 'not_found' {
  return c === 'not_found' ? 'not_found' : 'not_supported';
}

function refusalMessage(c: NavigateRefusal): string {
  switch (c) {
    case 'not_found':
      return 'No such page in this site.';
    case 'modal':
      return 'Navigation is not possible while a dialog is open.';
    default:
      return 'This navigation is not available here.';
  }
}
