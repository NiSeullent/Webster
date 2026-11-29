/**
 * `<ViewportHost>` — the React DOM binding of the Webster viewport (viewport.md).
 *
 * It owns one vertical scroll container per mounted page (current, previous, next), binds touch, wheel,
 * keyboard, selection and focus input, performs transform-only transitions (Web Animations API; reduced
 * motion → ≤ 120 ms cross-fade), moves focus to the first heading after a transition, labels every page as a
 * region landmark, announces surfaces in a polite live region, renders the skip control, the end card and
 * the feed cards in service UI, and reports signals and page changes. Page content comes from
 * `renderPage` (the runtime + renderer of A02); this package does not depend on them. SSR-safe.
 */
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import type { PageTarget, PlatformResult, ViewportMode, ViewportSignal } from '@webster/wir';
import { edgeIndicatorLabel, landmarkLabel, skipControlLabel, strings, viewportLocale } from '../a11y.js';
import { ViewportController, type Clock, type NextSiteResult, type PageChangeInfo, type PrevSiteResult, type ViewportAdapter } from '../controller.js';
import { computeEdge, dragOffset, normaliseWheelDelta, siteKeyOf } from '../engine/engine.js';
import { isLastLinear, lastLinear, linearPosition, nextLinearAfter } from '../engine/nav.js';
import type { EndCardAction, EndCardFollow, EngineEffect, EngineSite, EngineState, SiteKey } from '../engine/types.js';
import { TouchTracker, WheelGate, keyScrollDelta, pagingKeyFrom } from '../input.js';
import { createScrollRestoreStore, type ScrollRestoreStore } from '../restore.js';
import {
  DEFAULT_ANCHOR_ATTRIBUTE,
  DEFAULT_CAPTURE_SELECTOR,
  DEFAULT_GESTURE_SELECTOR,
  anchorContentTop,
  canScrollInDirection,
  closestWithin,
  consumedByTarget,
  findAnchor,
  focusSurface,
  isTextEntry,
  nestedVerticalScroller,
  safeSessionStorage,
} from './dom.js';
import { VIEWPORT_CSS } from './styles.js';

/** Resting position of a surface; `--wv-drag` carries the drag-follow offset (V-8.4). */
function surfaceTransform(order: -1 | 0 | 1): string {
  return order === 0 ? 'translate3d(0, var(--wv-drag, 0px), 0)' : `translate3d(0, calc(${order * 100}% + var(--wv-drag, 0px)), 0)`;
}

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const EASING = 'cubic-bezier(0.2,0,0,1)';

/** Identity of one page surface handed to `renderPage`. */
export interface PageKeyRef {
  readonly siteId: string;
  readonly buildId: string;
  /** WIR page id (PageKey). */
  readonly pageId: string;
  /** Authored index. */
  readonly pageIndex: number;
  readonly site: EngineSite;
  /** The page is the current surface (others are mounted off-screen, inert, V-10.3). */
  readonly current: boolean;
}

export interface EndCardContext {
  readonly mode: ViewportMode;
  readonly site: EngineSite;
  readonly locale: string;
  /** Follow button state (`endCardFollow`). */
  readonly follow: EndCardFollow;
  replay(): void;
  openInFeed(): void;
  back(): void;
}

export interface ViewportHandle {
  /** `PlatformHost.navigatePage` for site code (`programmatic`), or host controls (`a11y`). */
  navigate(target: PageTarget | 'nextSite' | 'prevSite', input?: 'programmatic' | 'a11y'): PlatformResult<{ pageId: string; pageIndex: number }>;
  getState(): EngineState;
  /** Retry a failed feed site load. */
  retry(): void;
  /** Save the current scroll position now (before a route change). */
  saveScroll(): void;
  readonly controller: ViewportController;
}

export interface ViewportHostProps {
  readonly mode: ViewportMode;
  /** The site to show (Feed: the first site; later sites come from `onRequestNextSite`). */
  readonly site: EngineSite;
  /** Deep-linked page id. Default: the first linear page. */
  readonly initialPageId?: string;
  /**
   * `restore`: restore the saved position of the initial page (history back/forward, app restoration).
   * `auto` (default outside Feed): restore when this session has a position for the same build (V-6.6).
   */
  readonly initialEntry?: 'initial' | 'restore' | 'auto';
  /** Renders one page's content (A02 runtime + renderer). Called for current, previous and next pages. */
  readonly renderPage: (page: PageKeyRef) => ReactNode;

  /** Feed: a previous site exists in the back stack. */
  readonly hasPrevSite?: boolean;
  /** Feed: the feed may yield a next site. Default true. */
  readonly hasNextSite?: boolean;
  /** Feed: resolve the next recommended site (null = end of feed). Called early to prefetch (V-10.4). */
  readonly onRequestNextSite?: () => Promise<EngineSite | NextSiteResult | null>;
  /** Feed: resolve the previous site of the back stack, with the page the viewer was on. */
  readonly onRequestPrevSite?: () => Promise<PrevSiteResult | null>;
  /** Feed: warm the next site's bundle (images false under data saver). */
  readonly onPrefetchNextSite?: (opts: { images: boolean }) => void;

  /** Analytics signals (viewport.md §13). The host batches and uploads them (never in Preview). */
  readonly onSignal?: (signal: ViewportSignal) => void;
  /** The current surface changed (initial render included). Standalone hosts update the URL here (V-6.8). */
  readonly onPageChange?: (info: PageChangeInfo) => void;
  /** End card "Open in WEBSTER feed" (Standalone) / "Open in WEBSTER" (Embed). */
  readonly onOpenInFeed?: (siteId: string) => void;
  /** End card Follow / Unfollow / Share (service UI; the host performs the action and updates `endCardFollow`). */
  readonly onEndCardAction?: (action: EndCardAction, site: EngineSite) => void;
  /** End card Follow button state for the current site's owner. Default `follow`. */
  readonly endCardFollow?: EndCardFollow;
  /** Custom end card (service UI). */
  readonly renderEndCard?: (ctx: EndCardContext) => ReactNode;

  /** BCP 47 locale of the viewer (labels and announcements). Default `en`. */
  readonly locale?: string;
  /** Override the `prefers-reduced-motion` media query. */
  readonly reducedMotion?: boolean;
  /** `Viewer.singleKeyShortcuts` (j/k in Feed). Default true. */
  readonly singleKeyShortcuts?: boolean;
  /** Embed Mode wheel paging opt-in (`?wheel=1`). */
  readonly wheelPaging?: boolean;
  readonly dataSaver?: boolean;
  /** A host sheet / dialog / interstitial is open: `modal` suppression (§7.3). */
  readonly modal?: boolean;
  /** Elements that capture horizontal gestures (V-7.1). Default `[data-wv-gesture="x"]`. */
  readonly gestureSelector?: string;
  /** Elements that capture both axes while touched (V-7.2). Default `[data-wv-gesture="both"]`. */
  readonly captureSelector?: string;
  /** Attribute carrying the RenderNode identity path, used as the scroll anchor (V-9.2). Default `data-wv-node`. */
  readonly anchorAttribute?: string;
  /** Scroll restoration store. Default: in-memory LRU + sessionStorage. */
  readonly scrollStore?: ScrollRestoreStore;
  /** Show the Embed page control pill (V-6.16). Default: Embed only. */
  readonly showPageControl?: boolean;
  /** Injectable clock (tests). */
  readonly clock?: Clock;
  /** Visit id generator (default: crypto.randomUUID). */
  readonly newVisitId?: () => string;
  readonly handleRef?: Ref<ViewportHandle>;
  readonly className?: string;
  readonly style?: CSSProperties;
  /** Accessible name of the whole viewport. Default: the site title. */
  readonly ariaLabel?: string;
}

interface Structure {
  readonly key: string;
  readonly state: EngineState;
  readonly nextSite: EngineSite | null;
  readonly incomingSite: EngineSite | null;
  readonly transition: Extract<EngineEffect, { type: 'startTransition' }> | null;
  readonly loading: boolean;
  readonly loadError: boolean;
  readonly announcement: string;
}

function structureKey(c: ViewportController): string {
  const s = c.getSnapshot();
  const st = s.state;
  return [
    st.site.siteId,
    st.site.buildId,
    st.pageIndex,
    st.surface,
    st.name === 'transitioning' ? 'T' : st.name === 'settling' ? 'S' : 'R',
    st.mounted.join(','),
    s.nextSite?.siteId ?? '',
    s.incomingSite?.siteId ?? '',
    s.transition ? `${s.transition.direction}:${JSON.stringify(s.transition.target)}` : '',
    s.loading ? 1 : 0,
    s.loadError ? 1 : 0,
    s.announcement,
    st.hasNextSite ? 1 : 0,
    st.hasPrevSite ? 1 : 0,
    st.locale,
    st.pageCount,
  ].join('|');
}

/** Subscribes to structural changes only (not to every overscroll sample). */
function useStructure(c: ViewportController): Structure {
  const cache = useRef<Structure | null>(null);
  const get = useCallback((): Structure => {
    const key = structureKey(c);
    if (cache.current && cache.current.key === key) return cache.current;
    const s = c.getSnapshot();
    cache.current = { key, state: s.state, nextSite: s.nextSite, incomingSite: s.incomingSite, transition: s.transition, loading: s.loading, loadError: s.loadError, announcement: s.announcement };
    return cache.current;
  }, [c]);
  return useSyncExternalStore(useCallback((fn) => c.subscribe(fn), [c]), get, get);
}

function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (fn: () => void) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
      const mq = window.matchMedia(query);
      mq.addEventListener('change', fn);
      return () => mq.removeEventListener('change', fn);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false),
    () => false,
  );
}

type SurfaceKind = 'page' | 'endCard' | 'loading';

interface SurfaceDesc {
  readonly id: string;
  readonly kind: SurfaceKind;
  readonly siteKey: SiteKey | null;
  readonly site: EngineSite | null;
  readonly pageIndex: number;
  /** −1 above, 0 current, +1 below. */
  readonly order: -1 | 0 | 1;
  readonly role: 'current' | 'incoming' | 'offscreen';
}

export function ViewportHost(props: ViewportHostProps): ReactNode {
  const {
    mode,
    site,
    renderPage,
    locale = 'en',
    gestureSelector = DEFAULT_GESTURE_SELECTOR,
    captureSelector = DEFAULT_CAPTURE_SELECTOR,
    anchorAttribute = DEFAULT_ANCHOR_ATTRIBUTE,
  } = props;
  const prefersReduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const reducedMotion = props.reducedMotion ?? prefersReduced;

  const cb = useRef(props);
  cb.current = props;

  const [controller] = useState(() => {
    const store =
      props.scrollStore ??
      createScrollRestoreStore({ storage: typeof window !== 'undefined' ? safeSessionStorage() : null });
    const pageIndex = props.initialPageId !== undefined ? Math.max(0, site.pages.findIndex((p) => p.id === props.initialPageId)) : undefined;
    let entry: 'initial' | 'restore' = props.initialEntry === 'restore' ? 'restore' : 'initial';
    if ((props.initialEntry ?? (mode === 'feed' ? 'initial' : 'auto')) === 'auto') {
      const idx = pageIndex ?? site.pages.findIndex((p) => !p.hidden);
      const page = site.pages[Math.max(0, idx)];
      if (page && store.load(`${site.siteId}:${page.id}:${site.buildId}`)) entry = 'restore';
    }
    return new ViewportController({
      mode,
      site,
      ...(props.initialPageId !== undefined ? { pageId: props.initialPageId } : {}),
      entry,
      viewportHeight: 800,
      hasPrevSite: props.hasPrevSite ?? false,
      hasNextSite: props.hasNextSite ?? true,
      locale,
      prefs: { reducedMotion, singleKeyShortcuts: props.singleKeyShortcuts ?? true, wheelPaging: props.wheelPaging ?? false, dataSaver: props.dataSaver ?? false },
      store,
      ...(props.clock ? { clock: props.clock } : {}),
      host: {
        signal: (s) => cb.current.onSignal?.(s),
        pageChanged: (i) => cb.current.onPageChange?.(i),
        prefetchNextSite: (o) => cb.current.onPrefetchNextSite?.(o),
        ...(props.newVisitId ? { newVisitId: props.newVisitId } : {}),
        nextSite: async () => {
          const f = cb.current.onRequestNextSite;
          if (!f) return null;
          const r = await f();
          if (!r) return null;
          return 'pages' in r ? { site: r } : r;
        },
        previousSite: async () => (cb.current.onRequestPrevSite ? cb.current.onRequestPrevSite() : null),
      },
    });
  });

  const st = useStructure(controller);
  const state = st.state;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const surfaceEls = useRef(new Map<string, HTMLElement>());
  const scrollerEls = useRef(new Map<string, HTMLElement>());
  const indicatorRef = useRef<HTMLDivElement | null>(null);
  const pendingAnim = useRef<{ fx: Extract<EngineEffect, { type: 'startTransition' }>; done: () => void } | null>(null);
  const runningAnims = useRef<Animation[]>([]);
  const pendingFocus = useRef<{ surface: 'page' | 'endCard'; pageIndex: number } | null>(null);
  const programmaticScroll = useRef(new WeakSet<Element>());
  const tracker = useRef(new TouchTracker());
  const wheelGate = useRef(new WheelGate());
  const [animTick, setAnimTick] = useState(0);
  const [liveText, setLiveText] = useState('');
  const lastSiteTarget = useRef(false);
  const modality = useRef<'keyboard' | 'pointer'>('pointer');

  const surfaceId = (siteKey: SiteKey | null, kind: SurfaceKind, pageIndex: number) => (kind === 'page' ? `${siteKey}#${pageIndex}` : kind);

  // ---- surfaces -------------------------------------------------------------------------------
  const surfaces = useMemo<SurfaceDesc[]>(() => {
    const out: SurfaceDesc[] = [];
    const key = siteKeyOf(state.site);
    const cur = state.surface === 'page' ? state.pageIndex : Number.POSITIVE_INFINITY;
    const tgt = st.transition?.target ?? null;
    for (const i of state.mounted) {
      const isCur = state.surface === 'page' && i === state.pageIndex;
      const isTarget = tgt?.kind === 'page' && tgt.pageIndex === i;
      out.push({ id: surfaceId(key, 'page', i), kind: 'page', siteKey: key, site: state.site, pageIndex: i, order: isCur ? 0 : i < cur ? -1 : 1, role: isCur ? 'current' : isTarget ? 'incoming' : 'offscreen' });
    }
    if (state.surface === 'endCard' || tgt?.kind === 'endCard') {
      out.push({ id: 'endCard', kind: 'endCard', siteKey: null, site: state.site, pageIndex: -1, order: state.surface === 'endCard' ? 0 : 1, role: state.surface === 'endCard' ? 'current' : 'incoming' });
    }
    const siteTarget = tgt?.kind === 'nextSite' || tgt?.kind === 'prevSite';
    const next = st.nextSite ?? (tgt?.kind === 'nextSite' ? st.incomingSite : null);
    if (next && mode === 'feed') {
      const nk = siteKeyOf(next);
      out.push({ id: surfaceId(nk, 'page', 0), kind: 'page', siteKey: nk, site: next, pageIndex: next.pages.findIndex((p) => !p.hidden), order: 1, role: tgt?.kind === 'nextSite' ? 'incoming' : 'offscreen' });
    }
    if (siteTarget && (tgt?.kind === 'prevSite' || !next)) {
      out.push({ id: 'loading', kind: 'loading', siteKey: null, site: null, pageIndex: -1, order: tgt?.kind === 'prevSite' ? -1 : 1, role: 'incoming' });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st]);

  // ---- adapter ----------------------------------------------------------------------------------
  const H = () => rootRef.current?.clientHeight || state.viewportHeight;

  const currentSurfaceEl = (): HTMLElement | null => {
    const s = controller.getState();
    if (s.surface === 'endCard') return surfaceEls.current.get('endCard') ?? null;
    return surfaceEls.current.get(surfaceId(siteKeyOf(s.site), 'page', s.pageIndex)) ?? null;
  };
  const currentScroller = (): HTMLElement | null => {
    const s = controller.getState();
    if (s.surface !== 'page') return null;
    return scrollerEls.current.get(surfaceId(siteKeyOf(s.site), 'page', s.pageIndex)) ?? null;
  };

  const applyDragVisual = useCallback(
    (direction: 'next' | 'prev', progress: number) => {
      const ind = indicatorRef.current;
      const s = controller.getState();
      if (ind) {
        ind.dataset.dir = direction;
        ind.dataset.armed = progress >= 1 ? '1' : '0';
        ind.style.opacity = progress > 0 ? '1' : '0';
        const bar = ind.querySelector<HTMLElement>('i');
        if (bar) bar.style.transform = `scaleX(${Math.min(1, progress)})`;
        const label = ind.querySelector<HTMLElement>('span');
        const move = direction === 'next' ? !nextLinearAfter(s.site, s.pageIndex) && s.mode === 'feed' : s.mode === 'feed' && s.surface === 'page' && linearPosition(s.site, s.pageIndex) === 0;
        if (label) label.textContent = edgeIndicatorLabel(s.locale, direction, !!move);
      }
      // V-8.4 drag-follow translation (touch only, not under reduced motion): every surface follows the
      // finger through one custom property, so the incoming surface peeks from the edge.
      const root = rootRef.current;
      if (!root || pendingAnim.current || runningAnims.current.length) return;
      const off = s.input === 'touch' && !s.prefs.reducedMotion && progress > 0 ? dragOffset(tracker.current.overscrollDistance, H()) : 0;
      root.style.setProperty('--wv-drag', `${direction === 'next' ? -off : off}px`);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controller],
  );

  const adapter = useMemo<ViewportAdapter>(
    () => ({
      startTransition: (fx, done) => {
        pendingAnim.current = { fx, done };
        lastSiteTarget.current = fx.target.kind === 'nextSite' || fx.target.kind === 'prevSite';
        setAnimTick((n) => n + 1);
      },
      overscrollVisual: (d, p) => applyDragVisual(d, p),
      focus: (surface, pageIndex) => {
        pendingFocus.current = { surface, pageIndex };
      },
      announce: (m) => setLiveText((prev) => (prev === m ? `${m}​` : m)),
      measure: (siteKey, pageIndex) => {
        const el = scrollerEls.current.get(surfaceId(siteKey, 'page', pageIndex));
        if (!el) return null;
        return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, anchor: findAnchor(el, anchorAttribute) };
      },
      scrollTo: (siteKey, pageIndex, top) => {
        const el = scrollerEls.current.get(surfaceId(siteKey, 'page', pageIndex));
        if (!el) return;
        programmaticScroll.current.add(el);
        el.scrollTop = top;
      },
      anchorTop: (siteKey, pageIndex, key) => {
        const el = scrollerEls.current.get(surfaceId(siteKey, 'page', pageIndex));
        return el ? anchorContentTop(el, key, anchorAttribute) : null;
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controller, anchorAttribute],
  );

  // attach on mount (client only): flushes the initial page_view
  useIsoLayoutEffect(() => {
    const root = rootRef.current;
    if (root) controller.dispatch({ type: 'resize', t: controller.now(), width: root.clientWidth, height: root.clientHeight || 800 });
    controller.attach(adapter);
    // initial position: restore when requested / available
    const s = controller.getState();
    const key = siteKeyOf(s.site);
    const entry = controller.restoreEntry(s.site, s.pageIndex);
    const wantsRestore = (props.initialEntry ?? (mode === 'feed' ? 'initial' : 'auto')) !== 'initial';
    if (wantsRestore && entry) controller.positionIncoming(key, { kind: 'page', pageIndex: s.pageIndex, entry: 'restore' });
    measureCurrent('programmatic');
    return () => {
      controller.saveCurrentScroll();
      controller.detach();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, adapter]);

  // Dispose on real unmount only (StrictMode replays effect cleanups on a live component).
  const disposeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (disposeTimer.current) {
      clearTimeout(disposeTimer.current);
      disposeTimer.current = null;
    }
    return () => {
      disposeTimer.current = setTimeout(() => controller.dispose(), 0);
    };
  }, [controller]);

  // prop → engine
  useEffect(() => {
    controller.dispatch({ type: 'prefs', t: controller.now(), prefs: { reducedMotion, singleKeyShortcuts: props.singleKeyShortcuts ?? true, wheelPaging: props.wheelPaging ?? false, dataSaver: props.dataSaver ?? false }, locale });
  }, [controller, reducedMotion, props.singleKeyShortcuts, props.wheelPaging, props.dataSaver, locale]);
  useEffect(() => {
    if (mode !== 'feed') return;
    controller.dispatch({ type: 'siteBounds', t: controller.now(), hasPrev: props.hasPrevSite ?? controller.getState().hasPrevSite, hasNext: props.hasNextSite ?? true });
  }, [controller, mode, props.hasPrevSite, props.hasNextSite]);
  useEffect(() => {
    controller.dispatch({ type: 'suppress', t: controller.now(), reason: 'modal', active: !!props.modal });
  }, [controller, props.modal]);
  useEffect(() => {
    const s = controller.getState();
    // Same site, different build or page list (Preview hot reload, V-6.11). Compared structurally so a parent that
    // rebuilds the descriptor object on every render does not reset the viewport.
    const sig = (x: EngineSite) => JSON.stringify([x.buildId, x.title, x.pageMotionMs ?? null, x.pages]);
    if (site.siteId === s.site.siteId && site !== s.site && sig(site) !== sig(s.site)) {
      controller.dispatch({ type: 'replaceSite', t: controller.now(), site });
    }
  }, [controller, site]);

  useImperativeHandle(
    props.handleRef,
    () => ({
      navigate: (target, input = 'programmatic') => controller.navigate(target, input),
      getState: () => controller.getState(),
      retry: () => controller.retry(),
      saveScroll: () => controller.saveCurrentScroll(),
      controller,
    }),
    [controller],
  );

  // ---- measuring --------------------------------------------------------------------------------
  const measureCurrent = (source: 'user' | 'momentum' | 'programmatic') => {
    const el = currentScroller();
    if (!el) return;
    controller.dispatch({ type: 'scroll', t: controller.now(), scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, source });
  };

  // ---- transitions (Web Animations, transform/opacity only) --------------------------------------
  useIsoLayoutEffect(() => {
    const p = pendingAnim.current;
    if (!p) return;
    pendingAnim.current = null;
    const { fx, done } = p;
    const s = controller.getState();
    if (fx.target.kind === 'page') controller.positionIncoming(siteKeyOf(s.site), fx.target);
    const cur = currentSurfaceEl();
    const tgtId = fx.target.kind === 'page' ? surfaceId(siteKeyOf(s.site), 'page', fx.target.pageIndex) : fx.target.kind === 'endCard' ? 'endCard' : surfaces.find((x) => x.role === 'incoming')?.id;
    const tgt = tgtId ? surfaceEls.current.get(tgtId) : undefined;
    const h = H();
    const dir = fx.direction === 'next' ? 1 : -1;
    const root = rootRef.current;
    const drag = root ? parseFloat(root.style.getPropertyValue('--wv-drag') || '0') || 0 : 0;
    const curStart = `translate3d(0, ${drag}px, 0)`;
    const anims: Animation[] = [];
    const opts: KeyframeAnimationOptions = { duration: fx.durationMs, easing: EASING, fill: 'forwards' };
    if (fx.durationMs > 0 && typeof Element !== 'undefined' && 'animate' in Element.prototype) {
      if (fx.style === 'slide') {
        const startOff = drag;
        if (cur) anims.push(cur.animate([{ transform: curStart }, { transform: `translate3d(0, ${-dir * h}px, 0)` }], opts));
        if (tgt) anims.push(tgt.animate([{ transform: `translate3d(0, ${dir * h + startOff}px, 0)` }, { transform: 'translate3d(0,0,0)' }], opts));
      } else if (fx.style === 'crossfade' || fx.style === 'zoom') {
        if (tgt) {
          tgt.style.zIndex = '4';
          const from = fx.style === 'zoom' ? 'translate3d(0,0,0) scale(0.96)' : 'translate3d(0,0,0)';
          anims.push(tgt.animate([{ transform: from, opacity: 0 }, { transform: 'translate3d(0,0,0) scale(1)', opacity: 1 }], { ...opts, easing: fx.style === 'zoom' ? EASING : 'linear' }));
        }
        if (cur) anims.push(cur.animate([{ transform: curStart, opacity: 1 }, { transform: curStart, opacity: 0 }], { ...opts, easing: 'linear' }));
      }
    }
    runningAnims.current = anims;
    root?.style.setProperty('--wv-drag', '0px');
    if (anims.length === 0) {
      queueMicrotask(done);
      return;
    }
    let finished = 0;
    for (const a of anims) {
      a.onfinish = () => {
        finished++;
        if (finished === anims.length) done();
      };
      a.oncancel = () => {
        finished++;
        if (finished === anims.length) done();
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animTick]);

  // After the structure changes (settle, failure): drop finished animations so React's positions apply,
  // then move focus (V-11.3) and position a page entered from another site.
  useIsoLayoutEffect(() => {
    const s = st.state;
    if (s.name !== 'transitioning') {
      for (const a of runningAnims.current) {
        a.onfinish = null;
        a.oncancel = null;
        a.cancel();
      }
      runningAnims.current = [];
      for (const el of surfaceEls.current.values()) el.style.zIndex = '';
      rootRef.current?.style.setProperty('--wv-drag', '0px');
      if (indicatorRef.current) indicatorRef.current.style.opacity = '0';
    }
    if (s.name === 'settling' && lastSiteTarget.current && s.surface === 'page') {
      lastSiteTarget.current = false;
      const position = s.entryKind === 'restore' ? 'restore' : s.entryKind === 'prev' ? 'bottom' : 'top';
      controller.positionIncoming(siteKeyOf(s.site), { kind: 'page', pageIndex: s.pageIndex, entry: position });
      measureCurrent('programmatic');
    }
    const f = pendingFocus.current;
    if (f && s.name !== 'transitioning') {
      pendingFocus.current = null;
      const el = currentSurfaceEl();
      if (el) focusSurface(el, modality.current === 'keyboard');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st]);

  // ---- input binding ------------------------------------------------------------------------------
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const now = () => controller.now();
    let touching = false;
    let wheelAt = -Infinity;
    let scrollEndTimer: ReturnType<typeof setTimeout> | null = null;
    let nested: Element | null = null;
    let nestedChecked = false;
    let capture = false;
    let multi = false;
    let touchStartX = 0;
    let touchStartY = 0;

    const edgeOf = (el: HTMLElement | null) => {
      if (!el) return { atTop: true, atBottom: true }; // cards: not scrollable
      const e = computeEdge({ scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight });
      return { atTop: e === 'top' || e === 'both', atBottom: e === 'bottom' || e === 'both' };
    };

    // scroll: capture on the root catches every page scroller
    const onScroll = (ev: Event) => {
      const el = ev.target as HTMLElement;
      if (!el || !el.hasAttribute?.('data-wv-scroller')) return;
      if (el !== currentScroller()) return;
      const prog = programmaticScroll.current.has(el);
      if (prog) programmaticScroll.current.delete(el);
      const source = prog ? 'programmatic' : touching || now() - wheelAt < 120 ? 'user' : 'momentum';
      controller.dispatch({ type: 'scroll', t: now(), scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, source });
      if (scrollEndTimer) clearTimeout(scrollEndTimer);
      scrollEndTimer = setTimeout(() => controller.dispatch({ type: 'scrollEnd', t: now() }), 150);
    };

    const onTouchStart = (ev: TouchEvent) => {
      const t = now();
      if (ev.touches.length >= 2) {
        multi = true;
        tracker.current.addPointer();
        controller.dispatch({ type: 'gestureStart', t, pointers: ev.touches.length });
        controller.dispatch({ type: 'suppress', t, reason: 'pinch', active: true });
        return;
      }
      const touch = ev.touches[0]!;
      touching = true;
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
      nested = nestedVerticalScroller(ev.target, currentScroller() ?? root);
      if (nested?.hasAttribute('data-wv-scroller')) nested = null;
      nestedChecked = false;
      tracker.current.start(t, touch.clientX, touch.clientY, edgeOf(currentScroller()), window.innerWidth, 1);
      if (closestWithin(ev.target, captureSelector, root)) {
        capture = true;
        controller.dispatch({ type: 'suppress', t, reason: 'capture', active: true });
      }
      controller.dispatch({ type: 'gestureStart', t, pointers: 1 });
    };

    const onTouchMove = (ev: TouchEvent) => {
      if (!tracker.current.isActive || ev.touches.length !== 1) return;
      const touch = ev.touches[0]!;
      const t = now();
      const scroller = currentScroller();
      if (tracker.current.axis === null && nested && !nestedChecked) {
        // V-7.4: decide at axis lock whether a nested scroller owns the whole gesture. Content scrolls
        // opposite to the finger: finger up (dy < 0) scrolls content down (+1).
        const dy = touch.clientY - touchStartY;
        const dx = touch.clientX - touchStartX;
        if (Math.hypot(dx, dy) >= 8 && Math.abs(dy) >= Math.abs(dx)) {
          nestedChecked = true;
          if (canScrollInDirection(nested, dy < 0 ? 1 : -1)) tracker.current.consumed = true;
        }
      }
      const r = tracker.current.move(t, touch.clientX, touch.clientY, edgeOf(scroller));
      if (r.overscroll) controller.dispatch({ type: 'overscroll', t, edge: r.overscroll.edge, distancePx: r.overscroll.distancePx });
    };

    const onTouchEnd = (ev: TouchEvent) => {
      const t = now();
      if (ev.touches.length > 0) return;
      touching = false;
      if (multi) {
        multi = false;
        controller.dispatch({ type: 'suppress', t, reason: 'pinch', active: (window.visualViewport?.scale ?? 1) > 1.01 });
      }
      if (capture) {
        capture = false;
        controller.dispatch({ type: 'suppress', t, reason: 'capture', active: false });
      }
      if (!tracker.current.isActive) return;
      const v = tracker.current.end(t);
      if (ev.type === 'touchcancel') controller.dispatch({ type: 'gestureCancel', t });
      else controller.dispatch({ type: 'release', t, velocityPxPerMs: v });
    };

    const onWheel = (ev: WheelEvent) => {
      const t = now();
      wheelAt = t;
      const h = H();
      const dy = normaliseWheelDelta(ev.deltaY, ev.deltaMode, h);
      const dx = normaliseWheelDelta(ev.deltaX, ev.deltaMode, h);
      const scroller = currentScroller();
      const n = nestedVerticalScroller(ev.target, scroller ?? root);
      const nestedCan = !!n && !n.hasAttribute('data-wv-scroller') && dy !== 0 && canScrollInDirection(n, dy > 0 ? 1 : -1);
      if (!wheelGate.current.accept(t, nestedCan)) return;
      controller.dispatch({ type: 'wheel', t, deltaY: dy, deltaX: dx, ctrlKey: ev.ctrlKey });
    };

    const onPointerish = () => {
      modality.current = 'pointer';
    };
    const onKey = (ev: KeyboardEvent) => {
      modality.current = 'keyboard';
      if (ev.defaultPrevented) return;
      const key = pagingKeyFrom(ev);
      if (!key) return;
      const active = document.activeElement;
      const inside = active ? root.contains(active) : false;
      if (!inside && active !== document.body && active !== null) return;
      if (active && inside && closestWithin(active, '[role="dialog"]', root)) return;
      const consumed = consumedByTarget(inside ? active : null, key, root, gestureSelector);
      const fx = controller.dispatch({ type: 'key', t: now(), key, repeat: ev.repeat, consumedByTarget: consumed });
      if (fx.some((f) => f.type === 'startTransition')) {
        ev.preventDefault();
        return;
      }
      if (consumed) return;
      // Not a paging action: scroll the page scroller natively (focus may be on <body>, whose scroller is
      // not the page's). Home/End scroll to the page's own top/bottom.
      const el = currentScroller();
      if (!el) return;
      if (key === 'j' || key === 'k') return;
      ev.preventDefault();
      const smooth = controller.getState().prefs.reducedMotion ? 'auto' : 'smooth';
      if (key === 'Home') el.scrollTo({ top: 0, behavior: smooth });
      else if (key === 'End') el.scrollTo({ top: el.scrollHeight, behavior: smooth });
      else el.scrollBy({ top: keyScrollDelta(key, el.clientHeight), behavior: smooth });
    };

    const onSelection = () => {
      const sel = document.getSelection();
      const active = !!sel && !sel.isCollapsed && !!sel.anchorNode && root.contains(sel.anchorNode);
      controller.dispatch({ type: 'suppress', t: now(), reason: 'textSelection', active });
    };

    let inputFocused = false;
    const onFocusIn = (ev: FocusEvent) => {
      if (isTextEntry(ev.target as Element)) {
        inputFocused = true;
        controller.dispatch({ type: 'suppress', t: now(), reason: 'inputFocus', active: true });
      }
    };
    const onFocusOut = () => {
      queueMicrotask(() => {
        const still = isTextEntry(document.activeElement) && root.contains(document.activeElement);
        if (!still && inputFocused) {
          inputFocused = false;
          controller.dispatch({ type: 'suppress', t: now(), reason: 'inputFocus', active: false });
        }
      });
    };

    const vv = window.visualViewport;
    const onVV = () => {
      const zoomed = (vv?.scale ?? 1) > 1.01;
      if (!touching) controller.dispatch({ type: 'suppress', t: now(), reason: 'pinch', active: zoomed });
    };

    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          if (inputFocused) return; // V-7.6: the software keyboard never changes H
          controller.dispatch({ type: 'resize', t: now(), width: root.clientWidth, height: root.clientHeight });
        })
      : null;
    ro?.observe(root);

    const onVisibility = () => {
      controller.dispatch({ type: 'visibility', t: now(), foreground: true, visible: document.visibilityState === 'visible' });
    };
    const onPageHide = () => controller.saveCurrentScroll();

    let io: IntersectionObserver | null = null;
    if (mode === 'embed' && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        const e = entries[entries.length - 1];
        if (e) controller.dispatch({ type: 'embedVisibility', t: now(), ratio: e.intersectionRatio });
      }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
      io.observe(root);
    }

    root.addEventListener('scroll', onScroll, { capture: true, passive: true });
    root.addEventListener('touchstart', onTouchStart, { passive: true });
    root.addEventListener('touchmove', onTouchMove, { passive: true });
    root.addEventListener('touchend', onTouchEnd, { passive: true });
    root.addEventListener('touchcancel', onTouchEnd, { passive: true });
    root.addEventListener('wheel', onWheel, { passive: true });
    root.addEventListener('pointerdown', onPointerish, { passive: true });
    root.addEventListener('touchstart', onPointerish, { passive: true });
    root.addEventListener('wheel', onPointerish, { passive: true });
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    document.addEventListener('keydown', onKey);
    document.addEventListener('selectionchange', onSelection);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    vv?.addEventListener('resize', onVV);
    return () => {
      root.removeEventListener('scroll', onScroll, { capture: true });
      root.removeEventListener('touchstart', onTouchStart);
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('touchend', onTouchEnd);
      root.removeEventListener('touchcancel', onTouchEnd);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('pointerdown', onPointerish);
      root.removeEventListener('touchstart', onPointerish);
      root.removeEventListener('wheel', onPointerish);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('selectionchange', onSelection);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      vv?.removeEventListener('resize', onVV);
      ro?.disconnect();
      io?.disconnect();
      if (scrollEndTimer) clearTimeout(scrollEndTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, mode, gestureSelector, captureSelector]);

  // New page scrollers report their metrics once mounted (preload planner, edges).
  const registerScroller = useCallback(
    (id: string, el: HTMLElement | null) => {
      if (el) {
        const had = scrollerEls.current.get(id) === el;
        scrollerEls.current.set(id, el);
        if (!had) {
          const s = controller.getState();
          if (s.surface === 'page' && id === surfaceId(siteKeyOf(s.site), 'page', s.pageIndex) && s.name !== 'transitioning') {
            queueMicrotask(() => measureCurrent('programmatic'));
          }
        }
      } else scrollerEls.current.delete(id);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controller],
  );
  const registerSurface = useCallback((id: string, el: HTMLElement | null) => {
    if (el) surfaceEls.current.set(id, el);
    else surfaceEls.current.delete(id);
  }, []);

  // ---- render -------------------------------------------------------------------------------------
  const s = state;
  const L = strings(viewportLocale(s.locale));
  const showPill = props.showPageControl ?? mode === 'embed';
  const linPos = s.surface === 'page' ? linearPosition(s.site, s.pageIndex) : s.pageCount;
  const endCtx: EndCardContext = {
    mode,
    site: s.site,
    locale: s.locale,
    follow: props.endCardFollow ?? 'follow',
    replay: () => controller.navigate('first', 'a11y'),
    openInFeed: () => cb.current.onOpenInFeed?.(s.site.siteId),
    back: () => controller.navigate('prev', 'a11y'),
  };

  return (
    <div
      ref={rootRef}
      data-wv-viewport=""
      data-wv-mode={mode}
      data-wv-state={s.name}
      data-wv-chain={mode === 'embed' && !s.prefs.wheelPaging ? '1' : undefined}
      className={props.className}
      style={props.style}
      aria-label={props.ariaLabel ?? s.site.title}
      aria-roledescription="viewport"
    >
      <style>{VIEWPORT_CSS}</style>
      {surfaces.map((d) => {
        if (d.kind === 'page' && d.site) {
          const page = d.site.pages[d.pageIndex];
          if (!page) return null;
          const isCur = d.role === 'current';
          const pos = linearPosition(d.site, d.pageIndex);
          const label = landmarkLabel({ locale: s.locale, linearPosition: pos, linearCount: d.site.pages.filter((p) => !p.hidden).length, title: page.title, hidden: !!page.hidden });
          const last = isLastLinear({ site: d.site, pageIndex: d.pageIndex, surface: 'page' });
          return (
            <PageSurface
              key={d.id}
              id={d.id}
              site={d.site}
              pageIndex={d.pageIndex}
              order={d.order}
              role={d.role}
              label={label}
              current={isCur}
              skipLabel={skipControlLabel({ locale: s.locale, mode, isLastPage: last, hasNextSite: s.hasNextSite })}
              onSkip={() => controller.navigate('next', 'a11y')}
              renderPage={renderPage}
              registerSurface={registerSurface}
              registerScroller={registerScroller}
            />
          );
        }
        const isCur = d.role === 'current';
        return (
          <section
            key={d.id}
            ref={(el) => registerSurface(d.id, el)}
            data-wv-surface={d.kind}
            data-wv-role={d.role}
            role="region"
            aria-label={d.kind === 'endCard' ? (mode === 'feed' ? L.allCaughtUp : mode === 'preview' ? L.endOfSitePreview : L.endOfSite) : L.loadingNextSite}
            inert={!isCur}
            aria-hidden={isCur ? undefined : true}
            style={{ transform: surfaceTransform(d.order) }}
          >
            {d.kind === 'endCard' ? (props.renderEndCard ? props.renderEndCard(endCtx) : <DefaultEndCard ctx={endCtx} onAction={(a) => cb.current.onEndCardAction?.(a, s.site)} />) : <LoadingCard label={L.loadingNextSite} />}
          </section>
        );
      })}
      <div ref={indicatorRef} className="wv-indicator" data-dir="next" aria-hidden="true">
        <span>{L.nextPage}</span>
        <span className="wv-bar">
          <i />
        </span>
      </div>
      {showPill && s.pageCount > 0 ? (
        <nav className="wv-pill" aria-label={L.pageOf(Math.min(linPos, s.pageCount - 1) + 1, s.pageCount)}>
          <button type="button" aria-label={L.previousPage} onClick={() => controller.navigate('prev', 'a11y')}>
            ‹
          </button>
          <span aria-hidden="true">
            {s.surface === 'page' ? Math.max(0, linPos) + 1 : s.pageCount} / {s.pageCount}
          </span>
          <button type="button" aria-label={L.nextPage} onClick={() => controller.navigate('next', 'a11y')}>
            ›
          </button>
        </nav>
      ) : null}
      {st.loadError ? (
        <div className="wv-toast" role="alert">
          <span>{L.loadFailed}</span>
          <button type="button" className="wv-btn" onClick={() => controller.retry()}>
            {L.retry}
          </button>
        </div>
      ) : null}
      <div className="wv-vh" role="status" aria-live="polite" aria-atomic="true">
        {liveText}
      </div>
    </div>
  );
}

interface PageSurfaceProps {
  id: string;
  site: EngineSite;
  pageIndex: number;
  order: -1 | 0 | 1;
  role: 'current' | 'incoming' | 'offscreen';
  label: string;
  current: boolean;
  skipLabel: string;
  onSkip: () => void;
  renderPage: (p: PageKeyRef) => ReactNode;
  registerSurface: (id: string, el: HTMLElement | null) => void;
  registerScroller: (id: string, el: HTMLElement | null) => void;
}

const PageContent = memo(function PageContent(p: { site: EngineSite; pageIndex: number; current: boolean; renderPage: (p: PageKeyRef) => ReactNode }) {
  const page = p.site.pages[p.pageIndex]!;
  return <>{p.renderPage({ siteId: p.site.siteId, buildId: p.site.buildId, pageId: page.id, pageIndex: p.pageIndex, site: p.site, current: p.current })}</>;
});

function PageSurface(p: PageSurfaceProps): ReactNode {
  const page = p.site.pages[p.pageIndex]!;
  return (
    <section
      ref={(el) => p.registerSurface(p.id, el)}
      data-wv-surface="page"
      data-wv-role={p.role}
      data-wv-page={page.id}
      data-wv-site={p.site.siteId}
      role="region"
      aria-label={p.label}
      inert={!p.current}
      aria-hidden={p.current ? undefined : true}
      style={{ transform: surfaceTransform(p.order) }}
    >
      <div data-wv-scroller="" ref={(el) => p.registerScroller(p.id, el)}>
        <button type="button" className="wv-skip" onClick={p.onSkip}>
          {p.skipLabel}
        </button>
        <PageContent site={p.site} pageIndex={p.pageIndex} current={p.current} renderPage={p.renderPage} />
      </div>
    </section>
  );
}

export function DefaultEndCard({ ctx, onAction }: { ctx: EndCardContext; onAction: (a: EndCardAction) => void }): ReactNode {
  const L = strings(viewportLocale(ctx.locale));
  if (ctx.mode === 'feed') {
    return (
      <div className="wv-card" data-wv-card="feedEnd">
        <h2>{L.allCaughtUp}</h2>
      </div>
    );
  }
  if (ctx.mode === 'preview') {
    return (
      <div className="wv-card" data-wv-card="previewEnd">
        <h2>{L.endOfSitePreview}</h2>
        <div className="wv-actions">
          <button type="button" className="wv-btn" data-primary="" onClick={ctx.replay}>
            {L.replay}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="wv-card" data-wv-card="end">
      <h2>{ctx.site.title}</h2>
      {ctx.site.ownerName ? <p>{ctx.site.ownerName}</p> : null}
      <div className="wv-actions">
        {ctx.follow === 'hidden' ? null : (
          <button type="button" className="wv-btn" data-wv-follow={ctx.follow} aria-pressed={ctx.follow === 'following'} onClick={() => onAction(ctx.follow === 'following' ? 'unfollow' : 'follow')}>
            {ctx.follow === 'following' ? L.following : L.follow}
          </button>
        )}
        <button type="button" className="wv-btn" onClick={() => onAction('share')}>
          {L.share}
        </button>
      </div>
      <div className="wv-actions">
        <button type="button" className="wv-btn" onClick={ctx.replay}>
          {L.replay}
        </button>
        <button type="button" className="wv-btn" data-primary="" onClick={ctx.openInFeed}>
          {ctx.mode === 'embed' ? L.openInWebster : L.openInFeed}
        </button>
      </div>
    </div>
  );
}

function LoadingCard({ label }: { label: string }): ReactNode {
  return (
    <div className="wv-card" data-wv-card="loading" aria-busy="true">
      <span className="wv-vh">{label}</span>
      <div className="wv-skeleton" />
      <div className="wv-skeleton" style={{ width: '50%' }} />
    </div>
  );
}

export { lastLinear };
