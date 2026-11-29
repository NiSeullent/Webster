/**
 * `<ViewportHost>` for React Native / Expo (core RN APIs only: ScrollView, Animated, AccessibilityInfo,
 * AppState, findNodeHandle). Same behaviour as the web binding, driven by the same headless engine
 * through `ViewportController`.
 *
 * Input mapping (viewport.md §4): page ScrollViews report `onScroll` (user drag / momentum / programmatic),
 * the raw finger travel beyond a paging edge is measured from non-responder `onTouch*` events with the
 * shared `TouchTracker`, and ScrollView bouncing is disabled at paging edges (V-4.2: `bounces={false}`,
 * `overScrollMode="never"`, no RefreshControl). Keyboard paging is not available on native.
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
import { isLastLinear, linearPosition, nextMove, prevMove } from '../engine/nav.js';
import type { EndCardAction, EndCardFollow, EngineEffect, EngineSite, EngineState, SiteKey } from '../engine/types.js';
import { TouchTracker } from '../input.js';
import { createScrollRestoreStore, type ScrollRestoreStore, type StorageLike } from '../restore.js';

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
  readonly initialEntry?: 'initial' | 'restore';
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
}

/** Lets components inside a page capture gestures (V-7.2) and report nested scroll consumption (V-7.4). */
export interface ViewportGestureApi {
  /** A component captured the gesture in both axes (slider thumb, map): suppress paging until released. */
  setCapture(active: boolean): void;
  /** A nested vertical ScrollView started scrolling for this gesture (call from its onScrollBeginDrag). */
  markNestedScroll(): void;
}

const GestureContext = createContext<ViewportGestureApi>({ setCapture: () => undefined, markNestedScroll: () => undefined });

export function useViewportGesture(): ViewportGestureApi {
  return useContext(GestureContext);
}

interface Metrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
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

  const [controller] = useState(
    () =>
      new ViewportController({
        mode,
        site,
        ...(props.initialPageId !== undefined ? { pageId: props.initialPageId } : {}),
        entry: props.initialEntry ?? 'initial',
        viewportHeight: 800,
        hasPrevSite: props.hasPrevSite ?? false,
        hasNextSite: props.hasNextSite ?? true,
        locale,
        prefs: { reducedMotion, singleKeyShortcuts: false, wheelPaging: false, dataSaver: props.dataSaver ?? false },
        store: props.scrollStore ?? createScrollRestoreStore({ storage: props.scrollStorage ?? null }),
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
      }),
  );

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

  const adapter = useMemo<ViewportAdapter>(
    () => ({
      startTransition: (fx: Extract<EngineEffect, { type: 'startTransition' }>, done: () => void) => {
        cb.current.onHaptic?.('commit');
        const s = controller.getState();
        const H = heightRef.current;
        const dir = fx.direction === 'next' ? 1 : -1;
        const cur = currentId();
        const tgt = fx.target.kind === 'page' ? idOf(siteKeyOf(s.site), fx.target.pageIndex) : fx.target.kind === 'endCard' ? 'endCard' : 'incoming';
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
        const m = metrics.current.get(idOf(siteKey, pageIndex));
        return m ? { ...m, anchor: null } : null;
      },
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
    for (const v of offsets.current.values()) v.setValue(0);
    for (const v of opacities.current.values()) v.setValue(1);
    if (pendingFocus.current) {
      pendingFocus.current = false;
      const node = findNodeHandle(surfaceRefs.current.get(currentId()) ?? null);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.version, state.name]);

  const gestureApi = useMemo<ViewportGestureApi>(
    () => ({
      setCapture: (active) => controller.dispatch({ type: 'suppress', t: controller.now(), reason: 'capture', active }),
      markNestedScroll: () => {
        tracker.current.consumed = true;
      },
    }),
    [controller],
  );

  const onLayout = (e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    heightRef.current = h;
    controller.dispatch({ type: 'resize', t: controller.now(), width: e.nativeEvent.layout.width, height: h });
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
    },
    onLayout: (e: LayoutChangeEvent) => {
      const m = metrics.current.get(id) ?? { scrollTop: 0, scrollHeight: e.nativeEvent.layout.height, clientHeight: e.nativeEvent.layout.height };
      metrics.current.set(id, { ...m, clientHeight: e.nativeEvent.layout.height });
      report(id, 'programmatic');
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
  if (tgt?.kind === 'nextSite' || tgt?.kind === 'prevSite' || snap.loading) items.push({ id: 'incoming', kind: 'loading', site: null, pageIndex: -1, order: tgt?.kind === 'prevSite' ? -1 : 1, current: false });

  const H = heightRef.current;
  const canNext = nextMove(state) !== null;
  const canPrev = prevMove(state) !== null;
  const actions = screenReaderActions({ locale: state.locale, mode, canNext, canPrev, hasNextSite: state.hasNextSite, hasPrevSite: state.hasPrevSite });

  return (
    <GestureContext.Provider value={gestureApi}>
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
            const label = landmarkLabel({ locale: state.locale, linearPosition: linearPosition(it.site, it.pageIndex), linearCount: state.pageCount, title: page.title, hidden: !!page.hidden });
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
                  <NativePage site={it.site} pageIndex={it.pageIndex} current={it.current} renderPage={renderPage} />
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
        {snap.loadError ? (
          <View style={styles.toast} accessibilityRole="alert">
            <Text style={styles.toastText}>{L.loadFailed}</Text>
            <Pressable accessibilityRole="button" onPress={() => controller.retry()} hitSlop={8} style={styles.btn}>
              <Text style={styles.btnText}>{L.retry}</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </GestureContext.Provider>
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
});
