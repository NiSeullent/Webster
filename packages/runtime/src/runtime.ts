/**
 * RuntimeInstance (runtime.md §3, host.ts `RuntimeInstance`): lifecycle, verification, rendering, dispatch,
 * effects, snapshot/restore and host change handling.
 */
import {
  BundleError,
  decodeBundle,
  validateWir,
  type BundleManifest,
  type DesignModeKey,
  type PageTarget,
  type PlatformActionName,
  type PlatformHost,
  type RenderCommit,
  type RenderNode,
  type RuntimeEvent,
  type RuntimeInstance,
  type RuntimeInstanceStatus,
  type ShareTarget,
  type SiteContext,
  type Unsubscribe,
  type Viewer,
  type ViewerAppearance,
  type ViewportMode,
  type WirDocument,
  type WirPage,
  declaredForms,
  usedSystemComponents,
} from '@webster/wir';
import { isSystemComponent } from '@webster/components';
import { DiagnosticReporter, EvalFault, type WrCode } from './diagnostics.js';
import { Theme, selectModeKey } from './design.js';
import { buildAssets, evaluate, type EvalContext, type StateAccess } from './eval.js';
import { Executor, type Effect } from './exec.js';
import { formatLang, type FormatLang } from './format.js';
import { uiLang, type UiLang } from './i18n.js';
import { PageRenderer, deepEqualRender, type HandlerEntry, type Instance, type RenderStats, type SocialSnapshot } from './render.js';
import { StateStore, type Transaction } from './state.js';
import type { UrlPolicyOptions } from './url.js';
import { canonicalJson, fromJson, setField, utf8Length, type Value, type ValueRecord } from './values.js';

export const RUNTIME_VERSION = '1.0.0';
export const SNAPSHOT_MAX_BYTES = 64 * 1024;

export interface RuntimeTimers {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SocialSource {
  /** Current social data of the site (reaction counts, comment count, guestbook preview). */
  get(): SocialSnapshot;
  /** Notifies when the data changed. */
  subscribe?(listener: () => void): Unsubscribe;
}

export interface CreateRuntimeOptions {
  /** `.wvb` bytes (verified per runtime.md §3.2). */
  bundle?: Uint8Array;
  /** A WIR document (Studio preview, tests); validated with `validateWir`. */
  wir?: WirDocument;
  host: PlatformHost;
  /** Out-of-band expectations from the API build record (R-3.1). */
  expect?: { contentHash?: string; siteId?: string; buildId?: string };
  /** Overrides `SiteContext.mode`. */
  mode?: ViewportMode;
  /** Overrides parts of `Viewer.appearance` (Studio appearance switches, Embed `?theme=`). */
  viewerPrefs?: Partial<ViewerAppearance>;
  /** WEBSTER origins for the URL policy (R-7.5); the first is the primary origin. */
  websterOrigins?: readonly string[];
  /** A previous `snapshot()` (R-3.3 step 6). */
  snapshot?: string | null;
  /** Renderer capability check for §3.2 step 5 (default: every registry component). */
  supportsComponent?: (name: string) => boolean;
  /** Frame scheduler for coalesced re-renders (default: setTimeout 0). Renderers pass requestAnimationFrame. */
  scheduleFrame?: (cb: () => void) => void;
  timers?: RuntimeTimers;
  social?: SocialSource;
}

export interface RuntimeFailure {
  code: WrCode;
  message: string;
}

type CommitListener = (commit: RenderCommit) => void;

interface PageSlot {
  readonly page: WirPage;
  readonly renderer: PageRenderer;
  commit: RenderCommit | null;
  handlers: Map<string, HandlerEntry>;
  instances: Map<string, Instance>;
  stats: RenderStats | null;
  dirty: boolean;
  mounted: boolean;
  listeners: Set<CommitListener>;
  usesClock: boolean;
}

const defaultTimers = (): RuntimeTimers => {
  const g = globalThis as unknown as { setTimeout?: (cb: () => void, ms: number) => unknown; clearTimeout?: (h: unknown) => void };
  return {
    setTimeout: (cb, ms) => (g.setTimeout ? g.setTimeout(cb, ms) : (Promise.resolve().then(cb), 0)),
    clearTimeout: (h) => g.clearTimeout?.(h),
  };
};

const microtask = (cb: () => void): void => {
  void Promise.resolve().then(cb);
};

/** Map `decodeBundle` errors to WR5xxx (runtime.md §3.2). */
export function bundleErrorCode(e: BundleError): WrCode {
  switch (e.code) {
    case 'too_large':
    case 'too_large_uncompressed':
    case 'bad_gzip':
      return 'WR5004';
    case 'hash_mismatch':
      return 'WR5001';
    case 'unsupported_version':
      return 'WR5002';
    case 'manifest_mismatch':
      return /siteId|buildId/.test(e.message) ? 'WR5005' : 'WR5003';
    default:
      return 'WR5003';
  }
}

function cmpVersion(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1;
  return 0;
}

/** Create and instantiate a runtime instance. Never throws: verification failures yield `status: 'failed'`. */
export function createRuntime(opts: CreateRuntimeOptions): WebsterRuntime {
  return new WebsterRuntime(opts);
}

export class WebsterRuntime implements RuntimeInstance {
  status: RuntimeInstanceStatus = 'loading';
  failure: RuntimeFailure | null = null;
  doc: WirDocument | null = null;
  manifest: BundleManifest | null = null;
  readonly host: PlatformHost;
  readonly store = new StateStore();
  readonly diagnostics: DiagnosticReporter;
  readonly url: UrlPolicyOptions;
  private readonly timers: RuntimeTimers;
  private readonly scheduleFrame: (cb: () => void) => void;
  private readonly pages = new Map<string, PageSlot>();
  private readonly consts = new Map<string, Value>();
  private assets = new Map<string, Value>();
  private forms = new Set<string>();
  private viewer: Viewer;
  private site: SiteContext;
  private appearance: ViewerAppearance;
  private viewerProjection: ValueRecord = {};
  private readonly siteProjections = new Map<string, ValueRecord>();
  private readonly themes = new Map<DesignModeKey, Theme>();
  private executor: Executor | null = null;
  private frameScheduled = false;
  private hostUnsub: Unsubscribe | undefined;
  private socialUnsub: Unsubscribe | undefined;
  private socialVersion = 0;
  private readonly statusListeners = new Set<(s: RuntimeInstanceStatus) => void>();
  private readonly invokeTimes: number[] = [];
  private readonly toastQueue: Array<{ message: string; tone?: string }> = [];
  private lastToastAt = -Infinity;
  private toastTimer: unknown = null;
  private clockTimer: unknown = null;
  private revision = 0;
  private fmtLang: FormatLang = 'en';
  private visibleOrder: string[] = [];

  constructor(private readonly opts: CreateRuntimeOptions) {
    this.host = opts.host;
    this.timers = opts.timers ?? defaultTimers();
    this.scheduleFrame = opts.scheduleFrame ?? ((cb) => void this.timers.setTimeout(cb, 0));
    this.url = { websterOrigins: opts.websterOrigins ?? [] };
    this.diagnostics = new DiagnosticReporter(
      (d) => this.host.reportDiagnostic(d),
      () => ({ ...(this.siteIdOrUndef() ? { siteId: this.siteIdOrUndef()! } : {}), buildId: this.buildId }),
    );
    this.viewer = this.safe(() => this.host.getViewer(), null) ?? fallbackViewer();
    this.site = this.safe(() => this.host.getSiteContext(), null) ?? fallbackSite();
    this.appearance = { ...this.viewer.appearance, ...(opts.viewerPrefs ?? {}) };
    this.load();
  }

  /* -- RuntimeInstance identity --------------------------------------------- */

  get siteId(): string {
    return this.manifest?.siteId ?? this.site.siteId;
  }
  private siteIdOrUndef(): string | undefined {
    return this.manifest?.siteId ?? (this.site.siteId || undefined);
  }
  get buildId(): string {
    return this.manifest?.buildId ?? (this.site.buildId || 'preview');
  }
  get pageIds(): readonly string[] {
    return this.doc ? this.doc.pages.map((p) => p.id) : [];
  }
  get mode(): ViewportMode {
    return this.opts.mode ?? this.site.mode;
  }

  /* -- lifecycle -------------------------------------------------------------- */

  private safe<T>(fn: () => T, fallback: T): T {
    try {
      return fn();
    } catch {
      this.diagnostics?.report('WR3030', { detail: 'host threw' });
      return fallback;
    }
  }

  private fail(code: WrCode, message: string): void {
    this.status = 'failed';
    this.failure = { code, message };
    this.diagnostics.report(code, { detail: message });
  }

  private load(): void {
    const preview = this.mode === 'preview';
    let doc: WirDocument;
    let manifest: BundleManifest | null = null;
    if (this.opts.bundle) {
      try {
        const expect = this.opts.expect ?? {};
        const decoded = decodeBundle(this.opts.bundle, {
          ...(expect.contentHash !== undefined ? { expectContentHash: expect.contentHash } : {}),
          ...(!preview && expect.siteId !== undefined ? { expectSiteId: expect.siteId } : {}),
          ...(!preview && expect.buildId !== undefined ? { expectBuildId: expect.buildId } : {}),
          validate: { isSystemComponent },
        });
        doc = decoded.wir;
        manifest = decoded.manifest;
      } catch (e) {
        if (e instanceof BundleError) this.fail(bundleErrorCode(e), e.message);
        else this.fail('WR5003', 'bundle decoding failed');
        return;
      }
      if (manifest.minRuntime && cmpVersion(manifest.minRuntime, RUNTIME_VERSION) > 0) {
        this.fail('WR5002', `bundle requires runtime ${manifest.minRuntime}`);
        return;
      }
      const supports = this.opts.supportsComponent ?? isSystemComponent;
      const missing = manifest.components.filter((c) => !supports(c));
      if (missing.length) {
        this.fail('WR5006', `unsupported components: ${missing.join(', ')}`);
        return;
      }
    } else if (this.opts.wir) {
      const v = validateWir(this.opts.wir, { isSystemComponent });
      if (!v.ok) {
        this.fail('WR5003', `WIR failed validation: ${v.errors[0]?.path} ${v.errors[0]?.message}`);
        return;
      }
      if ((this.opts.wir as { wir?: string }).wir?.split('.')[0] !== '1') {
        this.fail('WR5002', 'unsupported WIR version');
        return;
      }
      doc = this.opts.wir;
      const supports = this.opts.supportsComponent ?? isSystemComponent;
      const missing = usedSystemComponents(doc).filter((c) => !supports(c));
      if (missing.length) {
        this.fail('WR5006', `unsupported components: ${missing.join(', ')}`);
        return;
      }
    } else {
      this.fail('WR5003', 'no bundle or WIR given');
      return;
    }
    this.doc = doc;
    this.manifest = manifest;
    this.instantiate(doc);
  }

  private instantiate(doc: WirDocument): void {
    // 1. host bound, viewer/site read (constructor). 2. design table selection is lazy per page key.
    this.fmtLang = formatLang(doc.site.lang);
    this.forms = new Set(this.manifest?.forms ?? declaredForms(doc));
    this.assets = buildAssets(doc);
    this.visibleOrder = doc.pages.filter((p) => !p.options?.hidden).map((p) => p.id);
    this.refreshProjections();
    // 3. constants (in dependency order).
    const ctx = this.evalContext('', this.store, { step: budget(), now: () => this.host.now() });
    const env = { pageId: doc.pages[0]?.id ?? '', locals: null, props: null, compKey: null };
    for (const c of doc.consts) {
      try {
        this.consts.set(c.name, evaluate(c.value, env, ctx));
      } catch (e) {
        this.diagnostics.report(e instanceof EvalFault ? e.code : 'WR1001', { nodeKey: `const:${c.name}` });
        this.consts.set(c.name, null);
      }
    }
    // 4. site state in declaration order.
    this.initSiteState(doc);
    // 5. components/handlers are registered on render. 6. snapshot.
    if (this.opts.snapshot) this.restore(this.opts.snapshot);
    for (const p of doc.pages) {
      this.pages.set(p.id, {
        page: p,
        renderer: new PageRenderer(this.renderServices(), p),
        commit: null,
        handlers: new Map(),
        instances: new Map(),
        stats: null,
        dirty: true,
        mounted: false,
        listeners: new Set(),
        usesClock: false,
      });
    }
    this.executor = new Executor(this.execServices());
    this.hostUnsub = this.safe(() => this.host.subscribe?.((ch) => this.onHostChange(ch)), undefined);
    this.socialUnsub = this.opts.social?.subscribe?.(() => {
      this.socialVersion++;
      this.invalidate();
    });
    this.setStatus('ready');
  }

  private initSiteState(doc: WirDocument): void {
    const ctx = this.evalContext(doc.pages[0]?.id ?? '', this.store, { step: budget(), now: () => this.host.now() });
    const env = { pageId: doc.pages[0]?.id ?? '', locals: null, props: null, compKey: null };
    for (const s of doc.state) {
      if (this.store.site.has(s.name)) continue;
      let v: Value = null;
      try {
        v = evaluate(s.init, env, ctx);
      } catch (e) {
        this.diagnostics.report(e instanceof EvalFault ? e.code : 'WR1001', { nodeKey: `state:${s.name}` });
      }
      this.store.site.set(s.name, v);
    }
  }

  private setStatus(s: RuntimeInstanceStatus): void {
    this.status = s;
    for (const l of this.statusListeners) {
      try {
        l(s);
      } catch {
        /* listener errors are ignored */
      }
    }
  }

  /** Observe status changes (renderers pause media while suspended, R-3.7). */
  onStatus(listener: (s: RuntimeInstanceStatus) => void): Unsubscribe {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  suspend(): void {
    if (this.status === 'ready') this.setStatus('suspended');
  }
  resume(): void {
    if (this.status === 'suspended') {
      this.setStatus('ready');
      this.scheduleClock();
    }
  }

  dispose(): void {
    if (this.status === 'disposed') return;
    this.hostUnsub?.();
    this.socialUnsub?.();
    if (this.toastTimer !== null) this.timers.clearTimeout(this.toastTimer);
    if (this.clockTimer !== null) this.timers.clearTimeout(this.clockTimer);
    for (const p of this.pages.values()) p.listeners.clear();
    this.statusListeners.forEach((l) => l('disposed'));
    this.statusListeners.clear();
    this.status = 'disposed';
  }

  /* -- projections, themes, contexts ---------------------------------------- */

  private refreshProjections(): void {
    const v = this.viewer;
    const doc = this.doc;
    const key = doc ? selectModeKey(doc.design, this.appearance) : 'light';
    this.viewerProjection = Object.freeze({
      signedIn: v.authenticated === true,
      isOwner: v.isOwner === true,
      following: v.relation?.following === true,
      followedBy: v.relation?.followedBy === true,
      friends: v.relation?.friends === true,
      locale: typeof v.locale === 'string' ? v.locale : 'en',
      colorScheme: key === 'dark' || key === 'dark+highContrast' ? 'dark' : 'light',
      reducedMotion: this.appearance.reducedMotion === true,
    });
    this.siteProjections.clear();
    this.themes.clear();
  }

  /** `$site` projection for a page (ADR-0403: pageIndex is the rendered page's position in the linear order). */
  private siteProjection(pageId: string): ValueRecord {
    let p = this.siteProjections.get(pageId);
    if (!p) {
      const pi = this.pageIndex(pageId);
      p = Object.freeze({ kind: this.doc?.site.kind ?? this.site.kind, mode: this.mode, pageIndex: pi.index, pageCount: pi.count });
      this.siteProjections.set(pageId, p);
    }
    return p;
  }

  pageIndex(pageId: string): { index: number; count: number; isLast: boolean } {
    const i = this.visibleOrder.indexOf(pageId);
    const count = this.visibleOrder.length;
    const index = i >= 0 ? i : this.site.pageIndex;
    return { index, count, isLast: i === count - 1 };
  }

  /** The active design table of a page (design.md §9, D-9.0 page lock). */
  theme(pageId: string): Theme {
    const doc = this.doc!;
    const page = doc.pages.find((p) => p.id === pageId);
    const key = selectModeKey(doc.design, this.appearance, page?.options?.colorMode);
    let t = this.themes.get(key);
    if (!t) {
      t = new Theme(doc.design, key, (tok) => this.diagnostics.report('WR4003', { nodeKey: `token:${tok}`, detail: `base fallback for ${tok}` }));
      this.themes.set(key, t);
    }
    return t;
  }

  /** Effective viewer appearance (renderers apply text scaling, reduced motion, forced colors). */
  get viewerAppearance(): ViewerAppearance {
    return this.appearance;
  }
  get dataSaver(): boolean {
    return this.viewer.dataSaver === true;
  }
  get uiLang(): UiLang {
    return uiLang(this.viewer.locale);
  }
  get formatLang(): FormatLang {
    return this.fmtLang;
  }
  get siteContext(): SiteContext {
    return this.site;
  }

  private evalContext(pageId: string, state: StateAccess, hooks: { step(): void; now(): number; track?(dep: string, v: Value): void }): EvalContext {
    const doc = this.doc!;
    const self = this;
    return {
      doc,
      state,
      consts: this.consts,
      assets: this.assets,
      lang: this.fmtLang,
      timeZone: this.viewer.timeZone || 'UTC',
      now: hooks.now,
      step: hooks.step,
      ...(hooks.track ? { track: hooks.track } : {}),
      theme: (pid) => self.theme(pid || pageId || doc.pages[0]!.id),
      viewer: () => self.viewerProjection,
      site: (pid) => self.siteProjection(pid || pageId),
      socialVersion: () => self.socialVersion,
    };
  }

  private renderServices(): import('./render.js').RenderServices {
    return {
      doc: this.doc!,
      store: this.store,
      diag: this.diagnostics,
      url: this.url,
      uiLang: () => this.uiLang,
      formatLang: this.fmtLang,
      mode: () => this.mode,
      reducedMotion: () => this.appearance.reducedMotion === true,
      dataSaver: () => this.dataSaver,
      pageIndex: (pid) => this.pageIndex(pid),
      social: () => this.opts.social?.get() ?? {},
      evalContext: (pid, hooks) => this.evalContext(pid, this.store, hooks),
      now: () => this.host.now(),
    };
  }

  private execServices(): import('./exec.js').ExecServices {
    return {
      store: this.store,
      diag: this.diagnostics,
      url: this.url,
      forms: this.forms,
      doc: this.doc!,
      uiLang: () => this.uiLang,
      now: () => this.host.now(),
      evalContext: (pid, tx: Transaction, hooks) => this.evalContext(pid, tx, hooks),
      instance: (pid, key) => this.pages.get(pid)?.instances.get(key),
      tree: (pid) => this.pages.get(pid)?.commit?.root,
      social: () => this.opts.social?.get() ?? {},
      viewerFollowing: () => this.viewerProjection.following === true,
      invokeHost: (a, args, run) => this.invokeHost(a, args, run),
      shareHost: (t) => this.shareHost(t),
      flush: (effects, pid) => microtask(() => this.flushEffects(effects, pid)),
      committed: (pid, sync) => this.onCommitted(pid, sync),
      isDisposed: () => this.status === 'disposed',
    };
  }

  /* -- rendering --------------------------------------------------------------- */

  private failureCommit(pageId: string): RenderCommit {
    const lang = this.uiLang;
    const title = this.failure?.code === 'WR5006' ? (lang === 'ko' ? 'WEBSTER를 업데이트해 주세요' : 'Update WEBSTER to view this site') : lang === 'ko' ? '이 사이트를 표시할 수 없어요' : "This site can't be shown";
    const root: RenderNode = { type: 'EmptyState', key: 'failed', props: { title, boundary: true }, handlers: {}, children: [], a11y: { role: 'status', label: title } };
    return { pageId, revision: 0, root };
  }

  render(pageId: string): RenderCommit {
    const slot = this.pages.get(pageId);
    if (!slot || !this.doc || this.status === 'failed' || this.status === 'loading') return this.failureCommit(pageId);
    if (slot.commit && !slot.dirty) return slot.commit;
    this.renderSlot(slot);
    return slot.commit!;
  }

  private renderSlot(slot: PageSlot): boolean {
    let res;
    try {
      res = slot.renderer.render();
    } catch (e) {
      // Never crash the host: an unexpected error renders the page-root boundary.
      this.diagnostics.report('WR4005', { pageId: slot.page.id, detail: (e as Error)?.message ?? 'render error' });
      slot.renderer.reset();
      const root: RenderNode = { type: 'Stack', key: slot.page.id, props: { width: 'fill' }, handlers: {}, children: [this.failureCommit(slot.page.id).root] };
      slot.commit = { pageId: slot.page.id, revision: ++this.revision, root };
      slot.dirty = false;
      return true;
    }
    slot.dirty = false;
    slot.handlers = res.handlers;
    slot.instances = res.instances;
    slot.stats = res.stats;
    slot.usesClock = res.usesClock;
    if (slot.usesClock) this.scheduleClock();
    const prev = slot.commit;
    if (prev && (prev.root === res.root || deepEqualRender(prev.root, res.root))) return false;
    slot.commit = { pageId: slot.page.id, revision: ++this.revision, root: res.root };
    return true;
  }

  /** Render statistics of the last pass (reactivity measurements). */
  stats(pageId: string): RenderStats | null {
    return this.pages.get(pageId)?.stats ?? null;
  }

  subscribe(pageId: string, listener: CommitListener): Unsubscribe {
    const slot = this.pages.get(pageId);
    if (!slot) return () => {};
    slot.listeners.add(listener);
    this.scheduleClock();
    return () => slot.listeners.delete(listener);
  }

  setMounted(pageId: string, mounted: boolean): void {
    const slot = this.pages.get(pageId);
    if (!slot) return;
    slot.mounted = mounted;
    if (mounted && slot.dirty) this.scheduleRender();
  }

  private isLive(slot: PageSlot): boolean {
    return slot.mounted || slot.listeners.size > 0;
  }

  private notify(slot: PageSlot): void {
    const c = slot.commit;
    if (!c) return;
    for (const l of [...slot.listeners]) {
      try {
        l(c);
      } catch {
        this.diagnostics.report('WR4005', { pageId: slot.page.id, detail: 'commit listener threw' });
      }
    }
  }

  /** Mark every page dirty (state changed outside a handler, e.g. Studio) and schedule a render. */
  invalidate(): void {
    for (const s of this.pages.values()) s.dirty = true;
    this.scheduleRender();
  }

  private onCommitted(pageId: string, sync: boolean): void {
    for (const s of this.pages.values()) s.dirty = true;
    if (sync) {
      const slot = this.pages.get(pageId);
      if (slot && this.isLive(slot) && this.renderSlot(slot)) this.notify(slot); // R-8.5: same task
    }
    this.scheduleRender();
  }

  private scheduleRender(): void {
    if (this.frameScheduled || this.status === 'disposed') return;
    this.frameScheduled = true;
    this.scheduleFrame(() => {
      this.frameScheduled = false;
      this.flush();
    });
  }

  /** Render every dirty live page now and notify subscribers of changed trees (also used by tests). */
  flush(): void {
    if (this.status === 'disposed' || this.status === 'failed') return;
    for (const slot of this.pages.values()) {
      if (slot.dirty && this.isLive(slot) && this.renderSlot(slot)) this.notify(slot);
    }
  }

  private scheduleClock(): void {
    if (this.clockTimer !== null || this.status !== 'ready') return;
    const anyClock = [...this.pages.values()].some((s) => this.isLive(s) && s.stats && this.slotUsesNow(s));
    if (!anyClock) return;
    this.clockTimer = this.timers.setTimeout(() => {
      this.clockTimer = null;
      if (this.status !== 'ready') return;
      for (const s of this.pages.values()) if (this.slotUsesNow(s)) s.dirty = true;
      this.flush();
      this.scheduleClock();
    }, 1000);
  }

  private slotUsesNow(s: PageSlot): boolean {
    return s.usesClock;
  }

  /* -- dispatch ----------------------------------------------------------------- */

  dispatch(event: RuntimeEvent): void {
    if (this.status !== 'ready' || !this.executor) return; // suspended: dropped (R-3.7)
    let entry: HandlerEntry | undefined;
    for (const slot of this.pages.values()) {
      if (!this.isLive(slot) && !slot.commit) continue;
      if (slot.dirty && slot.commit && this.isLive(slot)) {
        if (this.renderSlot(slot)) this.notify(slot);
      }
      entry = slot.handlers.get(event.handlerId);
      if (entry) break;
    }
    if (!entry || entry.event !== event.event) return; // stale (R-8.4)
    try {
      this.executor.start(entry, event);
    } catch (e) {
      this.diagnostics.report('WR1001', { pageId: entry.pageId, nodeKey: entry.nodeKey, detail: (e as Error)?.message });
    }
  }

  /* -- host calls --------------------------------------------------------------- */

  private async invokeHost(action: PlatformActionName, args: Record<string, Value>, run: { gesture: boolean; nodeKey: string; event: string }): Promise<Value> {
    const now = this.host.now();
    while (this.invokeTimes.length && now - this.invokeTimes[0]! >= 10_000) this.invokeTimes.shift();
    if (this.invokeTimes.length >= 10) {
      this.diagnostics.report('WR3003', { nodeKey: run.nodeKey });
      return { ok: false, code: 'rate_limited' };
    }
    this.invokeTimes.push(now);
    try {
      const res = await this.host.invoke(action, args as never, { userGesture: run.gesture, nodeKey: run.nodeKey, event: run.event, site: this.site });
      if (this.status === 'disposed') return { ok: false, code: 'internal' };
      if (!res || typeof res !== 'object' || typeof (res as { ok?: unknown }).ok !== 'boolean') {
        this.diagnostics.report('WR3030', { nodeKey: run.nodeKey, detail: 'invoke resolved to a non-result' });
        return { ok: false, code: 'internal' };
      }
      return resultValue(res);
    } catch {
      this.diagnostics.report('WR3030', { nodeKey: run.nodeKey, detail: 'invoke threw or rejected' });
      return { ok: false, code: 'internal' };
    }
  }

  private async shareHost(target: ShareTarget): Promise<Value> {
    try {
      const res = await this.host.share(target, this.shareOptions(target));
      return res && typeof res === 'object' ? resultValue(res) : { ok: false, code: 'internal' };
    } catch {
      this.diagnostics.report('WR3030', { detail: 'share threw' });
      return { ok: false, code: 'internal' };
    }
  }

  private shareOptions(target: ShareTarget): { title?: string } {
    const doc = this.doc!;
    if (target.kind === 'page') {
      const p = doc.pages.find((x) => x.id === target.pageId);
      return { title: `${doc.site.title} — ${p?.title ?? ''}`.slice(0, 120) };
    }
    return { title: doc.site.title.slice(0, 120) };
  }

  private flushEffects(effects: Effect[], _pageId: string): void {
    if (this.status === 'disposed') return;
    // R-6.6: the state change of the segment is on screen before a navigation starts.
    if (effects.some((e) => e.kind === 'navigate')) this.flush();
    for (const e of effects) {
      try {
        switch (e.kind) {
          case 'navigate': {
            const target: PageTarget = e.target;
            void this.host.navigatePage(target).then(
              (r) => {
                if (!r || r.ok !== true) this.diagnostics.report('WR2010', { detail: typeof target === 'string' ? target : target.pageId });
              },
              () => this.diagnostics.report('WR3030', { detail: 'navigatePage rejected' }),
            );
            break;
          }
          case 'open':
            void this.host.openUrl(e.url, { external: e.external }).catch(() => this.diagnostics.report('WR3030', { detail: 'openUrl rejected' }));
            break;
          case 'share':
            void this.host.share(e.target, this.shareOptions(e.target)).catch(() => this.diagnostics.report('WR3030', { detail: 'share rejected' }));
            break;
          case 'copy':
            void this.host.copy(e.text).catch(() => this.diagnostics.report('WR3030', { detail: 'copy rejected' }));
            break;
          case 'toast':
            this.toast(e.message, e.tone);
            break;
        }
      } catch {
        this.diagnostics.report('WR3030', { detail: `${e.kind} threw` });
      }
    }
  }

  /** Toasts: at most 1 per second per instance, 3 queued, extras dropped (runtime.md §7.1). */
  private toast(message: string, tone?: string): void {
    const now = this.host.now();
    if (this.toastQueue.length === 0 && now - this.lastToastAt >= 1000) {
      this.lastToastAt = now;
      this.host.toast(message, tone ? { tone: tone as never } : {});
      return;
    }
    if (this.toastQueue.length >= 3) return;
    this.toastQueue.push({ message, ...(tone ? { tone: tone as never } : {}) });
    if (this.toastTimer === null) this.pumpToasts();
  }

  private pumpToasts(): void {
    const wait = Math.max(0, 1000 - (this.host.now() - this.lastToastAt));
    this.toastTimer = this.timers.setTimeout(() => {
      this.toastTimer = null;
      const next = this.toastQueue.shift();
      if (!next || this.status === 'disposed') return;
      this.lastToastAt = this.host.now();
      try {
        this.host.toast(next.message, next.tone ? { tone: next.tone as never } : {});
      } catch {
        this.diagnostics.report('WR3030', { detail: 'toast threw' });
      }
      if (this.toastQueue.length) this.pumpToasts();
    }, wait);
  }

  /* -- host changes ------------------------------------------------------------- */

  private onHostChange(ch: import('@webster/wir').HostChange): void {
    if (this.status === 'disposed') return;
    switch (ch.kind) {
      case 'viewer':
        this.viewer = ch.viewer;
        this.appearance = { ...ch.viewer.appearance, ...(this.opts.viewerPrefs ?? {}) };
        break;
      case 'appearance':
        this.appearance = { ...ch.appearance, ...(this.opts.viewerPrefs ?? {}) };
        break;
      case 'site':
        this.site = ch.site;
        break;
      case 'visibility':
        if (ch.visible) this.resume();
        else this.suspend();
        return;
    }
    this.refreshProjections();
    this.invalidate();
  }

  /** Studio: force appearance (D-9.4). */
  setAppearance(prefs: Partial<ViewerAppearance>): void {
    this.appearance = { ...this.appearance, ...prefs };
    this.refreshProjections();
    this.invalidate();
  }

  /* -- snapshot ----------------------------------------------------------------- */

  snapshot(): string | null {
    if (!this.doc || this.status === 'failed' || this.status === 'disposed') return null;
    const obj = (m: Map<string, Value>): Record<string, Value> => {
      const o: Record<string, Value> = {};
      for (const [k, v] of m) if (!k.startsWith('\u0000')) setField(o, k, v);
      return o;
    };
    const pages: Record<string, Value> = {};
    for (const [k, m] of this.store.pages) pages[k] = obj(m);
    const comps: Record<string, Value> = {};
    for (const [k, m] of this.store.comps) comps[k] = obj(m);
    const ui: Record<string, Value> = {};
    for (const [k, v] of this.store.ui) if (v !== null) ui[k] = v;
    let text: string;
    try {
      text = canonicalJson({ buildId: this.buildId, v: 1, site: obj(this.store.site), pages, comps, ui } as unknown as Value);
    } catch {
      return null;
    }
    return utf8Length(text) > SNAPSHOT_MAX_BYTES ? null : text;
  }

  private restore(text: string): void {
    try {
      const raw = JSON.parse(text) as Record<string, unknown>;
      if (!raw || raw.v !== 1 || raw.buildId !== this.buildId) throw new Error('buildId');
      const val = (x: unknown): Value => this.snapshotValue(x);
      const site = raw.site as Record<string, unknown>;
      const names = new Set(this.doc!.state.map((s) => s.name));
      for (const [k, v] of Object.entries(site ?? {})) if (names.has(k)) this.store.site.set(k, val(v));
      for (const [pid, m] of Object.entries((raw.pages as Record<string, Record<string, unknown>>) ?? {})) {
        const page = this.doc!.pages.find((p) => p.id === pid);
        if (!page) continue;
        const pm = new Map<string, Value>();
        for (const [k, v] of Object.entries(m)) if (page.state.some((s) => s.name === k)) pm.set(k, val(v));
        this.store.pages.set(pid, pm);
      }
      for (const [ck, m] of Object.entries((raw.comps as Record<string, Record<string, unknown>>) ?? {})) {
        const cm = new Map<string, Value>();
        for (const [k, v] of Object.entries(m)) cm.set(k, val(v));
        this.store.comps.set(ck, cm);
      }
      for (const [k, v] of Object.entries((raw.ui as Record<string, unknown>) ?? {})) this.store.ui.set(k, val(v));
    } catch {
      this.diagnostics.report('WR5007', { detail: 'snapshot restore failed' });
      this.store.site.clear();
      this.store.pages.clear();
      this.store.comps.clear();
      this.store.ui.clear();
      this.initSiteState(this.doc!);
    }
  }

  private snapshotValue(x: unknown, depth = 0): Value {
    if (depth > 64) throw new Error('depth');
    if (Array.isArray(x)) return x.map((y) => this.snapshotValue(y, depth + 1));
    if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      if (o.$t === 'asset') return [...this.assets.values()].find((v) => (v as { ref?: string }).ref === o.ref) ?? null;
      if (typeof o.$t === 'string') return fromJson(o);
      const out: Record<string, Value> = {};
      for (const [k, v] of Object.entries(o)) if (!k.startsWith('$')) setField(out, k, this.snapshotValue(v, depth + 1));
      return out;
    }
    return fromJson(x);
  }

  /** Introspection for renderers: page metadata. */
  pageInfo(pageId: string): { id: string; title: string; slug: string; index: number; count: number; transition: string; hidden: boolean } | undefined {
    const p = this.doc?.pages.find((x) => x.id === pageId);
    if (!p) return undefined;
    const pi = this.pageIndex(pageId);
    return { id: p.id, title: p.title, slug: p.slug, index: pi.index, count: pi.count, transition: p.options?.transition ?? 'auto', hidden: p.options?.hidden === true };
  }
}

function budget(): () => void {
  let n = 0;
  return () => {
    if (++n > 100_000) throw new EvalFault('WR1100', 'evaluation step budget exceeded');
  };
}

function resultValue(res: { ok: boolean; data?: unknown; code?: unknown; message?: unknown }): Value {
  const out: Record<string, Value> = { ok: res.ok === true };
  if (res.ok === true) {
    if (res.data !== undefined) out.data = fromJson(res.data);
  } else {
    if (typeof res.code === 'string') out.code = res.code;
    if (typeof res.message === 'string') out.message = res.message;
  }
  return out;
}

function fallbackViewer(): Viewer {
  return {
    authenticated: false,
    userId: null,
    handle: null,
    displayName: null,
    isOwner: false,
    relation: null,
    locale: 'en',
    timeZone: 'UTC',
    appearance: { colorScheme: 'light', highContrast: false, forcedColors: false, reducedMotion: false, reducedTransparency: false, textScale: 1 },
    dataSaver: false,
    singleKeyShortcuts: true,
  };
}

function fallbackSite(): SiteContext {
  return { siteId: '', pageId: '', buildId: 'preview', ownerId: '', kind: 'page', mode: 'preview', visibility: 'public', pageIndex: 0, pageCount: 1, storyId: null, shareUrl: '' };
}
