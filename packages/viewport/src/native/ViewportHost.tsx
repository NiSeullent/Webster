/**
 * `<ViewportHost>` for React Native / Expo (core RN APIs only: ScrollView, Animated, AccessibilityInfo,
 * AppState, findNodeHandle). Same behaviour as the web binding, driven by the same headless engine
 * through `ViewportController`.
 *
 * Input mapping (viewport.md §4): page ScrollViews report `onScroll` (user drag / momentum / programmatic),
 * the raw finger travel beyond a paging edge is measured from non-responder `onTouch*` events with the
 * shared `TouchTracker`, and ScrollView bouncing is disabled at paging edges (V-4.2: `bounces={false}`,
 * `overScrollMode="never"`, no RefreshControl). Keyboard paging is not available on native (hardware keyboards:
 * deferred, see docs/status/A10.md).
 *
 * Page content talks to the host through `useViewportGesture()` (one API per mounted page): gesture capture (V-7.2),
 * nested scroll consumption (V-7.4) and scroll anchors (V-9.2: renderer-native reports the layout of its top-level
 * Sections by RenderNode key path, the native counterpart of the web `data-wv-key` anchors). Anchors drive
 * `measure` (saved entries carry `anchorKey`/`anchorOffset`), restore (V-9.5) and keeping the anchor in view when
 * the width changes (V-9.6). In Feed Mode the next site's page 0 is the incoming surface once it is resolved
 * (V-10.4); the loading card only shows when nothing was prefetched. Under `dataSaver` or `lowMemory` the next site
 * is not prefetched: it is requested when the viewer actually moves to it (V-10.6). A visible 44 pt "Next site"
 * control is the skip control of Feed Mode (V-11.5).
 */
import { createContext, memo, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import {
  AccessibilityInfo,
  Animated,
  AppState,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  findNodeHandle,
  type AccessibilityActionEvent,
  type HostInstance,
  type ScrollViewInstance,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import type { PageTarget, PlatformResult, ViewportMode, ViewportSignal } from '@webster/wir';
import { landmarkLabel, screenReaderActions, skipControlLabel, strings, viewportLocale } from '../a11y.js';
import { ViewportController, type Clock, type NextSiteResult, type PageChangeInfo, type PrevSiteResult, type ViewportAdapter } from '../controller.js';
import { computeEdge, dragOffset, siteKeyOf } from '../engine/engine.js';
import { firstLinear, isLastLinear, linearPosition, nextMove, prevMove } from '../engine/nav.js';
import type { EndCardAction, EndCardFollow, EngineEffect, EngineSite, EngineState, SiteKey } from '../engine/types.js';
import { TouchTracker } from '../input.js';
import { computeRestoreScrollTop, createScrollRestoreStore, scrollRestoreKey, type ScrollRestoreStore, type StorageLike, type StoredScrollEntry } from '../restore.js';

export interface NativePageKeyRef {
  readonly siteId: string;
  readonly buildId: string;
  readonly pageId: string;
  readonly pageIndex: number;
  readonly site: EngineSite;
  readonly current: boolean;
}

export interface NativeViewportHandle {
  navigate(target: PageTarget | 'nextSite' | 'prevSite', input?: 'programmatic' | 'a11y'): PlatformResult<{ pageId: string; pageIndex: number }>;
  getState(): EngineState;
  retry(): void;
  saveScroll(): void;
  readonly controller: ViewportController;
}

export interface NativeViewportHostProps {
  readonly mode: ViewportMode;
  readonly site: EngineSite;
  readonly initialPageId?: string;
  /** `auto` (default outside Feed Mode, like the web binding): restore when the store has an entry for the page. */
  readonly initialEntry?: 'initial' | 'restore' | 'auto';
  readonly renderPage: (page: NativePageKeyRef) => ReactNode;
  readonly hasPrevSite?: boolean;
  readonly hasNextSite?: boolean;
  readonly onRequestNextSite?: () => Promise<EngineSite | NextSiteResult | null>;
  readonly onRequestPrevSite?: () => Promise<PrevSiteResult | null>;
  readonly onPrefetchNextSite?: (opts: { images: boolean }) => void;
  readonly onSignal?: (signal: ViewportSignal) => void;
  readonly onPageChange?: (info: PageChangeInfo) => void;
  readonly onOpenInFeed?: (siteId: string) => void;
  readonly onEndCardAction?: (action: EndCardAction, site: EngineSite) => void;
  /** End card Follow button state for the current site's owner. Default `follow`. */
  readonly endCardFollow?: EndCardFollow;
  /** V-8.5: light haptic on arming and on commit (wire to expo-haptics; core RN has no impact haptics). */
  readonly onHaptic?: (kind: 'armed' | 'commit') => void;
  readonly locale?: string;
  /** Override AccessibilityInfo.isReduceMotionEnabled. */
  readonly reducedMotion?: boolean;
  readonly dataSaver?: boolean;
  readonly modal?: boolean;
  /** Persisted scroll store backing (app-state persistence); default in-memory. */
  readonly scrollStorage?: StorageLike;
  readonly scrollStore?: ScrollRestoreStore;
  readonly clock?: Clock;
  readonly newVisitId?: () => string;
  readonly handleRef?: Ref<NativeViewportHandle>;
  /** Memory warning from the OS (V-10.6). */
  readonly lowMemory?: boolean;
  /** Feed Mode: show the visible "Next site" control (V-11.5). Default true. */
  readonly skipControl?: boolean;
}

/** Lets components inside a page capture gestures (V-7.2) and report nested scroll consumption (V-7.4). */
export interface ViewportGestureApi {
  /** A component captured the gesture in both axes (slider thumb, map): suppress paging until released. */
  setCapture(active: boolean): void;
  /** A nested vertical ScrollView moved its content during this gesture (renderer-native calls it from onScroll). */
  markNestedScroll(): void;
  /**
   * Scroll anchor layout (V-9.2): `key` is the RenderNode key path, `top` its offset from the page content top and
   * `height` its height; `top: null` removes it.
   */
  reportAnchor(key: string, top: number | null, height?: number): void;
}

const NOOP_GESTURES: ViewportGestureApi = { setCapture: () => undefined, markNestedScroll: () => undefined, reportAnchor: () => undefined };
const GestureContext = createContext<ViewportGestureApi>(NOOP_GESTURES);

export function useViewportGesture(): ViewportGestureApi {
  return useContext(GestureContext);
}

interface Metrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

interface AnchorBox {
  top: number;
  height: number;
}

/** The anchor intersecting the top of the page viewport; the innermost (latest top) wins, like the web binding. */
function anchorAt(anchors: Map<string, AnchorBox> | undefined, scrollTop: number): { key: string; offset: number } | null {
  if (!anchors) return null;
  let best: { key: string; offset: number; top: number } | null = null;
  for (const [key, a] of anchors) {
    if (a.top <= scrollTop + 0.5 && a.top + a.height > scrollTop && (!best || a.top >= best.top)) best = { key, offset: scrollTop - a.top, top: a.top };
  }
  return best ? { key: best.key, offset: best.offset } : null;
}

function useReduceMotion(override: boolean | undefined): boolean {
  const [v, setV] = useState(false);
  useEffect(() => {
    if (override !== undefined) return;
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((x) => live && setV(x));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (x: boolean) => setV(x));
    return () => {
      live = false;
      sub.remove();
    };
  }, [override]);
  return override ?? v;
}

export function NativeViewportHost(props: NativeViewportHostProps): ReactNode {
  const { mode, site, renderPage, locale = 'en' } = props;
  const reducedMotion = useReduceMotion(props.reducedMotion);
  const cb = useRef(props);
  cb.current = props;
  /** V-10.6: a prefetch skipped under dataSaver/lowMemory parks the next-site request until it is needed. */
  const prefetchSkipped = useRef(false);
  const demand = useRef<(() => void) | null>(null);
  /** The resolved next site (prefetched or requested), drawn as the incoming surface (V-10.4). */
  const prefetched = useRef<NextSiteResult | null>(null);
  /** Initial restore entry (V-9.5), applied once the current page's content is laid out. */
  const initialRestore = useRef<StoredScrollEntry | null>(null);

  const [controller] = useState(() => {
    const store = props.scrollStore ?? createScrollRestoreStore({ storage: props.scrollStorage ?? null });
    const pageIndex = props.initialPageId !== undefined ? Math.max(0, site.pages.findIndex((p) => p.id === props.initialPageId)) : firstLinear(site);
    const page = site.pages[pageIndex];
    const want = props.initialEntry ?? (mode === 'feed' ? 'initial' : 'auto');
    const saved = want !== 'initial' && page ? store.load(scrollRestoreKey(site.siteId, page.id, site.buildId)) : null;
    initialRestore.current = saved;
    const entry: 'initial' | 'restore' = want === 'restore' || (want === 'auto' && saved) ? 'restore' : 'initial';
    return new ViewportController({
      mode,
      site,
      ...(props.initialPageId !== undefined ? { pageId: props.initialPageId } : {}),
      entry,
      viewportHeight: 800,
      hasPrevSite: props.hasPrevSite ?? false,
      hasNextSite: props.hasNextSite ?? true,
      locale,
      prefs: { reducedMotion, singleKeyShortcuts: false, wheelPaging: false, dataSaver: props.dataSaver ?? false },
      store,
      ...(props.clock ? { clock: props.clock } : {}),
      host: {
        signal: (s) => cb.current.onSignal?.(s),
        pageChanged: (i) => cb.current.onPageChange?.(i),
        prefetchNextSite: (o) => {
          if (cb.current.dataSaver || cb.current.lowMemory) prefetchSkipped.current = true;
          else cb.current.onPrefetchNextSite?.(o);
        },
        ...(props.newVisitId ? { newVisitId: props.newVisitId } : {}),
        nextSite: async () => {
          const f = cb.current.onRequestNextSite;
          if (!f) return null;
          if (prefetchSkipped.current) {
            prefetchSkipped.current = false;
            await new Promise<void>((resolve) => {
              demand.current = resolve;
            });
          }
          const r = await f();
          const out: NextSiteResult | null = !r ? null : 'pages' in r ? { site: r } : r;
          prefetched.current = out;
          return out;
        },
        previousSite: async () => (cb.current.onRequestPrevSite ? cb.current.onRequestPrevSite() : null),
      },
    });
  });
  const releaseDemand = () => {
    const d = demand.current;
    demand.current = null;
    d?.();
  };

  const snap = useSyncExternalStore(
    useCallback((fn: () => void) => controller.subscribe(fn), [controller]),
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const state = snap.state;
  const heightRef = useRef(state.viewportHeight);
  const metrics = useRef(new Map<string, Metrics>());
  const scrollRefs = useRef(new Map<string, ScrollViewInstance>());
  const surfaceRefs = useRef(new Map<string, HostInstance>());
  const offsets = useRef(new Map<string, Animated.Value>());
  const opacities = useRef(new Map<string, Animated.Value>());
  const drag = useRef(new Animated.Value(0)).current;
  const dragValue = useRef(0);
  const tracker = useRef(new TouchTracker());
  const dragging = useRef(false);
  const pendingFocus = useRef(false);
  const armedOnce = useRef(false);
  /** Anchor boxes per surface id (V-9.2). */
  const anchors = useRef(new Map<string, Map<string, AnchorBox>>());
  /** The anchor at the last scroll position per surface (the layout before a reflow). */
  const lastAnchor = useRef(new Map<string, { key: string; offset: number }>());
  /** A pending programmatic alignment of the current surface (width change V-9.6, initial restore V-9.5). */
  const align = useRef<{ id: string; anchor: { key: string; offset: number } | null; entry: StoredScrollEntry | null } | null>(null);
  const widthRef = useRef(0);
  const liveIds = useRef(new Set<string>());

  const idOf = (key: SiteKey | string, pageIndex: number) => `${key}#${pageIndex}`;
  const offsetFor = (id: string) => {
    let v = offsets.current.get(id);
    if (!v) {
      v = new Animated.Value(0);
      offsets.current.set(id, v);
    }
    return v;
  };
  const opacityFor = (id: string) => {
    let v = opacities.current.get(id);
    if (!v) {
      v = new Animated.Value(1);
      opacities.current.set(id, v);
    }
    return v;
  };
  const currentId = (): string => {
    const s = controller.getState();
    return s.surface === 'endCard' ? 'endCard' : idOf(siteKeyOf(s.site), s.pageIndex);
  };
  /** The next site's first page, once known (V-10.4). */
  const nextSiteSurface = (s: EngineState): { site: EngineSite; pageIndex: number; id: string } | null => {
    const snapNow = controller.getSnapshot();
    const tgtNow = snapNow.transition?.target ?? null;
    const candidate = snapNow.nextSite ?? (tgtNow?.kind === 'nextSite' ? (snapNow.incomingSite ?? prefetched.current?.site ?? null) : null);
    if (!candidate || mode !== 'feed' || candidate.siteId === s.site.siteId) return null;
    const pageIndex = firstLinear(candidate);
    return { site: candidate, pageIndex, id: idOf(siteKeyOf(candidate), pageIndex) };
  };
  /** Applies a pending alignment to surface `id` once its metrics and anchors allow it. */
  const applyAlign = (id: string) => {
    const a = align.current;
    if (!a || a.id !== id) return;
    const m = metrics.current.get(id);
    if (!m || m.scrollHeight <= 0) return;
    const boxes = anchors.current.get(id);
    let top: number | null = null;
    if (a.entry) top = computeRestoreScrollTop(a.entry, m, (k) => boxes?.get(k)?.top ?? null);
    else if (a.anchor) {
      const box = boxes?.get(a.anchor.key);
      if (box) top = Math.max(0, Math.min(Math.max(0, m.scrollHeight - m.clientHeight), box.top + a.anchor.offset));
    }
    if (top === null || Math.abs(top - m.scrollTop) < 0.5) return;
    scrollRefs.current.get(id)?.scrollTo({ y: top, animated: false });
    m.scrollTop = top;
    report(id, 'programmatic');
  };

  const adapter = useMemo<ViewportAdapter>(
    () => ({
      startTransition: (fx: Extract<EngineEffect, { type: 'startTransition' }>, done: () => void) => {
        cb.current.onHaptic?.('commit');
        const s = controller.getState();
        const H = heightRef.current;
        const dir = fx.direction === 'next' ? 1 : -1;
        const cur = currentId();
        let tgt = fx.target.kind === 'page' ? idOf(siteKeyOf(s.site), fx.target.pageIndex) : fx.target.kind === 'endCard' ? 'endCard' : 'incoming';
        if (fx.target.kind === 'nextSite') {
          releaseDemand(); // V-10.6: a parked next-site request is needed now
          tgt = nextSiteSurface(s)?.id ?? 'incoming';
        }
        const curOff = offsetFor(cur);
        const tgtOff = offsetFor(tgt);
        const easing = Easing.bezier(0.2, 0, 0, 1);
        const d = fx.durationMs;
        const anims: Animated.CompositeAnimation[] = [];
        const dragNow = dragValue.current;
        dragValue.current = 0;
        drag.setValue(0);
        if (fx.style === 'slide') {
          curOff.setValue(dragNow);
          tgtOff.setValue(dir * H + dragNow);
          anims.push(Animated.timing(curOff, { toValue: -dir * H, duration: d, easing, useNativeDriver: true }));
          anims.push(Animated.timing(tgtOff, { toValue: 0, duration: d, easing, useNativeDriver: true }));
        } else if (fx.style === 'crossfade' || fx.style === 'zoom') {
          tgtOff.setValue(0);
          opacityFor(tgt).setValue(0);
          anims.push(Animated.timing(opacityFor(tgt), { toValue: 1, duration: d, easing: Easing.linear, useNativeDriver: true }));
          anims.push(Animated.timing(opacityFor(cur), { toValue: 0, duration: d, easing: Easing.linear, useNativeDriver: true }));
        } else {
          tgtOff.setValue(0);
        }
        Animated.parallel(anims).start(() => done());
      },
      overscrollVisual: (direction, progress) => {
        const s = controller.getState();
        if (progress >= 1 && !armedOnce.current) {
          armedOnce.current = true;
          cb.current.onHaptic?.('armed');
        }
        if (progress < 1) armedOnce.current = false;
        const off = s.input === 'touch' && !s.prefs.reducedMotion && progress > 0 ? dragOffset(tracker.current.overscrollDistance, heightRef.current) : 0;
        dragValue.current = direction === 'next' ? -off : off;
        drag.setValue(dragValue.current);
      },
      focus: () => {
        pendingFocus.current = true;
      },
      announce: (m) => AccessibilityInfo.announceForAccessibility(m),
      measure: (siteKey, pageIndex) => {
        const id = idOf(siteKey, pageIndex);
        const m = metrics.current.get(id);
        return m ? { ...m, anchor: anchorAt(anchors.current.get(id), m.scrollTop) } : null;
      },
      anchorTop: (siteKey, pageIndex, key) => anchors.current.get(idOf(siteKey, pageIndex))?.get(key)?.top ?? null,
      scrollTo: (siteKey, pageIndex, top) => {
        const id = idOf(siteKey, pageIndex);
        scrollRefs.current.get(id)?.scrollTo({ y: top, animated: false });
        const m = metrics.current.get(id);
        if (m) m.scrollTop = top;
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controller],
  );

  useEffect(() => {
    controller.attach(adapter);
    if (initialRestore.current) align.current = { id: currentId(), anchor: null, entry: initialRestore.current };
    const sub = AppState.addEventListener('change', (st) => {
      const active = st === 'active';
      if (!active) controller.saveCurrentScroll();
      controller.dispatch({ type: 'visibility', t: controller.now(), foreground: active, visible: active });
    });
    return () => {
      sub.remove();
      controller.saveCurrentScroll();
      controller.detach();
    };
  }, [controller, adapter]);
  useEffect(() => () => controller.dispose(), [controller]);
  useEffect(() => {
    controller.dispatch({ type: 'prefs', t: controller.now(), prefs: { reducedMotion, dataSaver: props.dataSaver ?? false }, locale });
  }, [controller, reducedMotion, props.dataSaver, locale]);
  useEffect(() => {
    controller.dispatch({ type: 'suppress', t: controller.now(), reason: 'modal', active: !!props.modal });
  }, [controller, props.modal]);
  useEffect(() => {
    controller.dispatch({ type: 'memoryPressure', t: controller.now(), active: !!props.lowMemory });
  }, [controller, props.lowMemory]);
  useEffect(() => {
    // Constraints lifted: a parked next-site request may run now (V-10.6).
    if (!props.dataSaver && !props.lowMemory) releaseDemand();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.dataSaver, props.lowMemory]);
  useEffect(() => {
    if (mode === 'feed') controller.dispatch({ type: 'siteBounds', t: controller.now(), hasPrev: props.hasPrevSite ?? controller.getState().hasPrevSite, hasNext: props.hasNextSite ?? true });
  }, [controller, mode, props.hasPrevSite, props.hasNextSite]);

  useImperativeHandle(
    props.handleRef,
    () => ({
      navigate: (t, i = 'programmatic') => controller.navigate(t, i),
      getState: () => controller.getState(),
      retry: () => controller.retry(),
      saveScroll: () => controller.saveCurrentScroll(),
      controller,
    }),
    [controller],
  );

  // After a settle: reset animated values to the resting layout, move accessibility focus (V-11.3).
  useEffect(() => {
    if (state.name === 'transitioning') return;
    if (align.current && align.current.id !== currentId()) align.current = null;
    // Forget per-surface data of surfaces that are no longer mounted (long feed sessions).
    for (const m of [metrics.current, anchors.current, lastAnchor.current, gestureApis.current, offsets.current, opacities.current] as Map<string, unknown>[]) {
      for (const id of [...m.keys()]) if (!liveIds.current.has(id)) m.delete(id);
    }
    for (const v of offsets.current.values()) v.setValue(0);
    for (const v of opacities.current.values()) v.setValue(1);
    if (pendingFocus.current) {
      pendingFocus.current = false;
      const node = findNodeHandle(surfaceRefs.current.get(currentId()) ?? null);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.version, state.name]);

  /** One gesture API per mounted surface (anchors are per page). */
  const gestureApis = useRef(new Map<string, ViewportGestureApi>());
  const gestureApiFor = (id: string): ViewportGestureApi => {
    let api = gestureApis.current.get(id);
    if (!api) {
      api = {
        setCapture: (active) => {
          // V-7.2: the rest of this gesture belongs to the capturing component, whatever order the touch end and
          // the component's release arrive in.
          if (active) tracker.current.consumed = true;
          controller.dispatch({ type: 'suppress', t: controller.now(), reason: 'capture', active });
        },
        markNestedScroll: () => {
          tracker.current.consumed = true; // V-7.4: this gesture never chains to the page
        },
        reportAnchor: (key, top, height = 0) => {
          if (top === null) {
            // Deferred: the host's own unmount save (V-9.3) still sees the anchors of the unmounting page.
            void Promise.resolve().then(() => anchors.current.get(id)?.delete(key));
            return;
          }
          let boxes = anchors.current.get(id);
          if (!boxes) anchors.current.set(id, (boxes = new Map()));
          boxes.set(key, { top, height });
          applyAlign(id);
        },
      };
      gestureApis.current.set(id, api);
    }
    return api;
  };

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height: h } = e.nativeEvent.layout;
    heightRef.current = h;
    const prevWidth = widthRef.current;
    widthRef.current = width;
    if (prevWidth > 0 && Math.abs(width - prevWidth) >= 1 && !align.current) {
      // V-9.6: keep the anchor that was at the top before the reflow in view.
      const id = currentId();
      const m = metrics.current.get(id);
      const anchor = lastAnchor.current.get(id) ?? (m ? anchorAt(anchors.current.get(id), m.scrollTop) : null);
      if (anchor) align.current = { id, anchor, entry: null };
    }
    controller.dispatch({ type: 'resize', t: controller.now(), width, height: h });
  };

  // ---- per-page scroll and touch handlers ------------------------------------------------------
  const report = (id: string, source: 'user' | 'momentum' | 'programmatic') => {
    const m = metrics.current.get(id);
    if (!m || id !== currentId()) return;
    controller.dispatch({ type: 'scroll', t: controller.now(), scrollTop: m.scrollTop, scrollHeight: m.scrollHeight, clientHeight: m.clientHeight, source });
  };
  const momentum = useRef(false);
  const handlers = (id: string) => ({
    onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const n = e.nativeEvent;
      metrics.current.set(id, { scrollTop: n.contentOffset.y, scrollHeight: n.contentSize.height, clientHeight: n.layoutMeasurement.height });
      const a = anchorAt(anchors.current.get(id), n.contentOffset.y);
      if (a) lastAnchor.current.set(id, a);
      else lastAnchor.current.delete(id);
      report(id, dragging.current ? 'user' : momentum.current ? 'momentum' : 'programmatic');
    },
    onMomentumScrollBegin: () => {
      momentum.current = true;
    },
    onMomentumScrollEnd: () => {
      momentum.current = false;
      controller.dispatch({ type: 'scrollEnd', t: controller.now() });
    },
    onScrollEndDrag: () => {
      dragging.current = false;
    },
    onContentSizeChange: (_w: number, h: number) => {
      const m = metrics.current.get(id) ?? { scrollTop: 0, scrollHeight: h, clientHeight: heightRef.current };
      metrics.current.set(id, { ...m, scrollHeight: h });
      report(id, 'programmatic');
      applyAlign(id);
    },
    onLayout: (e: LayoutChangeEvent) => {
      const m = metrics.current.get(id) ?? { scrollTop: 0, scrollHeight: e.nativeEvent.layout.height, clientHeight: e.nativeEvent.layout.height };
      metrics.current.set(id, { ...m, clientHeight: e.nativeEvent.layout.height });
      report(id, 'programmatic');
      applyAlign(id);
    },
    onTouchStart: (e: GestureResponderEvent) => {
      const n = e.nativeEvent;
      const t = controller.now();
      if ((n.touches?.length ?? 1) >= 2) {
        tracker.current.addPointer();
        controller.dispatch({ type: 'gestureStart', t, pointers: n.touches.length });
        controller.dispatch({ type: 'suppress', t, reason: 'pinch', active: true });
        return;
      }
      dragging.current = true;
      align.current = null; // the viewer took over the scroll position
      const m = metrics.current.get(id);
      const edge = m ? computeEdge(m) : 'both';
      tracker.current.start(t, n.pageX, n.pageY, { atTop: edge === 'top' || edge === 'both', atBottom: edge === 'bottom' || edge === 'both' });
      controller.dispatch({ type: 'gestureStart', t, pointers: 1 });
    },
    onTouchMove: (e: GestureResponderEvent) => {
      const n = e.nativeEvent;
      if (!tracker.current.isActive || (n.touches?.length ?? 1) !== 1) return;
      const m = metrics.current.get(id);
      const edge = m ? computeEdge(m) : 'both';
      const r = tracker.current.move(controller.now(), n.pageX, n.pageY, { atTop: edge === 'top' || edge === 'both', atBottom: edge === 'bottom' || edge === 'both' });
      if (r.overscroll) controller.dispatch({ type: 'overscroll', t: controller.now(), edge: r.overscroll.edge, distancePx: r.overscroll.distancePx });
    },
    onTouchEnd: (e: GestureResponderEvent) => {
      if ((e.nativeEvent.touches?.length ?? 0) > 0) return;
      const t = controller.now();
      controller.dispatch({ type: 'suppress', t, reason: 'pinch', active: false });
      if (!tracker.current.isActive) return;
      controller.dispatch({ type: 'release', t, velocityPxPerMs: tracker.current.end(t) });
    },
    onTouchCancel: () => {
      tracker.current.cancel();
      controller.dispatch({ type: 'gestureCancel', t: controller.now() });
    },
  });

  // ---- surfaces ---------------------------------------------------------------------------------
  const L = strings(viewportLocale(state.locale));
  const key = siteKeyOf(state.site);
  const tgt = snap.transition?.target ?? null;
  const items: { id: string; kind: 'page' | 'endCard' | 'loading'; site: EngineSite | null; pageIndex: number; order: number; current: boolean }[] = [];
  const curIdx = state.surface === 'page' ? state.pageIndex : Number.POSITIVE_INFINITY;
  for (const i of state.mounted) items.push({ id: idOf(key, i), kind: 'page', site: state.site, pageIndex: i, order: i === curIdx ? 0 : i < curIdx ? -1 : 1, current: state.surface === 'page' && i === state.pageIndex });
  if (state.surface === 'endCard' || tgt?.kind === 'endCard') items.push({ id: 'endCard', kind: 'endCard', site: state.site, pageIndex: -1, order: state.surface === 'endCard' ? 0 : 1, current: state.surface === 'endCard' });
  // V-10.4: the next site's page 0 (mounted inert off-screen once known) is what slides in; the loading card only
  // stands in when nothing was prefetched (or for the previous site).
  const nextSurface = nextSiteSurface(state);
  if (nextSurface) items.push({ id: nextSurface.id, kind: 'page', site: nextSurface.site, pageIndex: nextSurface.pageIndex, order: 1, current: false });
  if (tgt?.kind === 'prevSite' || ((tgt?.kind === 'nextSite' || snap.loading) && !nextSurface)) items.push({ id: 'incoming', kind: 'loading', site: null, pageIndex: -1, order: tgt?.kind === 'prevSite' ? -1 : 1, current: false });
  const showSkip = mode === 'feed' && (props.skipControl ?? true) && state.hasNextSite && state.surface === 'page';
  liveIds.current = new Set(items.map((it) => it.id));

  const H = heightRef.current;
  const canNext = nextMove(state) !== null;
  const canPrev = prevMove(state) !== null;
  const actions = screenReaderActions({ locale: state.locale, mode, canNext, canPrev, hasNextSite: state.hasNextSite, hasPrevSite: state.hasPrevSite });

  return (
    <>
      <View style={styles.root} onLayout={onLayout} accessibilityLabel={state.site.title}>
        {items.map((it) => {
          const resting = it.order * H;
          const translateY = Animated.add(Animated.add(offsetFor(it.id), drag), new Animated.Value(resting));
          const common = {
            ref: (r: HostInstance | null) => {
              if (r) surfaceRefs.current.set(it.id, r);
              else surfaceRefs.current.delete(it.id);
            },
            style: [StyleSheet.absoluteFill, { transform: [{ translateY }], opacity: opacityFor(it.id) }],
            pointerEvents: it.current ? ('auto' as const) : ('none' as const),
            accessibilityElementsHidden: !it.current,
            importantForAccessibility: it.current ? ('auto' as const) : ('no-hide-descendants' as const),
          };
          if (it.kind === 'page' && it.site) {
            const page = it.site.pages[it.pageIndex]!;
            const linearCount = it.site === state.site ? state.pageCount : it.site.pages.filter((p) => !p.hidden).length;
            const label = landmarkLabel({ locale: state.locale, linearPosition: linearPosition(it.site, it.pageIndex), linearCount, title: page.title, hidden: !!page.hidden });
            const last = isLastLinear({ site: it.site, pageIndex: it.pageIndex, surface: 'page' });
            return (
              <Animated.View
                key={it.id}
                {...common}
                accessibilityLabel={label}
                accessibilityHint={skipControlLabel({ locale: state.locale, mode, isLastPage: last, hasNextSite: state.hasNextSite })}
                accessibilityActions={it.current ? actions.map((a) => ({ name: a.name, label: a.label })) : []}
                onAccessibilityAction={(e: AccessibilityActionEvent) => {
                  const a = actions.find((x) => x.name === e.nativeEvent.actionName);
                  if (a) controller.navigate(a.target, 'a11y');
                }}
                testID={`wv-page-${page.id}`}
              >
                <ScrollView
                  ref={(r) => {
                    if (r) scrollRefs.current.set(it.id, r);
                    else scrollRefs.current.delete(it.id);
                  }}
                  style={styles.fill}
                  scrollEventThrottle={16}
                  bounces={false}
                  overScrollMode="never"
                  {...handlers(it.id)}
                >
                  <GestureContext.Provider value={gestureApiFor(it.id)}>
                    <NativePage site={it.site} pageIndex={it.pageIndex} current={it.current} renderPage={renderPage} />
                  </GestureContext.Provider>
                </ScrollView>
              </Animated.View>
            );
          }
          return (
            <Animated.View key={it.id} {...common} accessibilityLabel={it.kind === 'endCard' ? (mode === 'feed' ? L.allCaughtUp : L.endOfSite) : L.loadingNextSite} testID={`wv-${it.kind}`}>
              {it.kind === 'endCard' ? (
                <NativeEndCard mode={mode} site={state.site} locale={state.locale} follow={props.endCardFollow ?? 'follow'} onReplay={() => controller.navigate('first', 'a11y')} onOpenInFeed={() => cb.current.onOpenInFeed?.(state.site.siteId)} onAction={(a) => cb.current.onEndCardAction?.(a, state.site)} />
              ) : (
                <View style={styles.card} accessibilityState={{ busy: true }} />
              )}
            </Animated.View>
          );
        })}
        {showSkip ? (
          <Pressable testID="wv-next-site" accessibilityRole="button" accessibilityLabel={L.nextSite} accessibilityHint={L.skipToNextSite} onPress={() => controller.navigate('nextSite', 'a11y')} hitSlop={4} style={styles.skip}>
            <Text style={styles.skipText}>{L.nextSite}</Text>
          </Pressable>
        ) : null}
        {snap.loadError ? (
          <View style={styles.toast} accessibilityRole="alert">
            <Text style={styles.toastText}>{L.loadFailed}</Text>
            <Pressable accessibilityRole="button" onPress={() => controller.retry()} hitSlop={8} style={styles.btn}>
              <Text style={styles.btnText}>{L.retry}</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </>
  );
}

const NativePage = memo(function NativePage(p: { site: EngineSite; pageIndex: number; current: boolean; renderPage: (r: NativePageKeyRef) => ReactNode }) {
  const page = p.site.pages[p.pageIndex]!;
  return <>{p.renderPage({ siteId: p.site.siteId, buildId: p.site.buildId, pageId: page.id, pageIndex: p.pageIndex, site: p.site, current: p.current })}</>;
});

export function NativeEndCard(p: { mode: ViewportMode; site: EngineSite; locale: string; follow: EndCardFollow; onReplay: () => void; onOpenInFeed: () => void; onAction: (a: EndCardAction) => void }): ReactNode {
  const L = strings(viewportLocale(p.locale));
  const Btn = (b: { label: string; onPress: () => void; primary?: boolean; pressed?: boolean }) => (
    <Pressable accessibilityRole="button" accessibilityLabel={b.label} {...(b.pressed !== undefined ? { accessibilityState: { selected: b.pressed } } : {})} onPress={b.onPress} style={[styles.btn, b.primary ? styles.btnPrimary : null]}>
      <Text style={[styles.btnText, b.primary ? styles.btnTextPrimary : null]}>{b.label}</Text>
    </Pressable>
  );
  if (p.mode === 'feed') {
    return (
      <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.title}>
          {L.allCaughtUp}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>
        {p.mode === 'preview' ? L.endOfSitePreview : p.site.title}
      </Text>
      {p.mode !== 'preview' && p.site.ownerName ? <Text style={styles.muted}>{p.site.ownerName}</Text> : null}
      {p.mode !== 'preview' ? (
        <View style={styles.row}>
          {p.follow === 'hidden' ? null : (
            <Btn label={p.follow === 'following' ? L.following : L.follow} pressed={p.follow === 'following'} onPress={() => p.onAction(p.follow === 'following' ? 'unfollow' : 'follow')} />
          )}
          <Btn label={L.share} onPress={() => p.onAction('share')} />
        </View>
      ) : null}
      <View style={styles.row}>
        <Btn label={L.replay} onPress={p.onReplay} primary={p.mode === 'preview'} />
        {p.mode !== 'preview' ? <Btn label={p.mode === 'embed' ? L.openInWebster : L.openInFeed} onPress={p.onOpenInFeed} primary /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, overflow: 'hidden' },
  fill: { flex: 1 },
  card: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16, backgroundColor: '#F5F5F7' },
  title: { fontSize: 22, fontWeight: '700', color: '#111114', textAlign: 'center' },
  muted: { fontSize: 15, color: '#55565E' },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', justifyContent: 'center' },
  btn: { minHeight: 44, minWidth: 44, paddingHorizontal: 18, borderRadius: 999, borderWidth: 1, borderColor: '#8A8C95', alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  btnPrimary: { backgroundColor: '#2F45C6', borderColor: '#2F45C6' },
  btnText: { fontSize: 14, fontWeight: '600', color: '#111114' },
  btnTextPrimary: { color: '#FFFFFF' },
  toast: { position: 'absolute', left: 16, right: 16, bottom: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 12, borderRadius: 12, backgroundColor: '#111114' },
  toastText: { color: '#F5F5F7', fontSize: 14 },
  skip: { position: 'absolute', top: 8, right: 8, minHeight: 44, minWidth: 44, paddingHorizontal: 14, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(17,17,20,0.72)' },
  skipText: { color: '#FFFFFF', fontSize: 14, fontWeight: '600' },
});
