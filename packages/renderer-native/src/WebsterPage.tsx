/**
 * `<WebsterPage instance pageKey />` for React Native. The page scroller belongs to the viewport engine (A03); this
 * component renders the page content and exposes its root View through `ref`.
 *
 * In-canvas overlays (Sheet, Select picker, Gallery viewer) are handed to `onOverlays` when given, so the viewport can
 * draw them over the visible canvas; otherwise they are drawn absolutely at the top of the page content.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef, type ComponentType, type ReactNode, type Ref } from 'react';
import { Dimensions, Text, View } from 'react-native';
import type { AssetUrlOptions, AssetValue, RenderNode, RenderValue } from '@webster/wir';
import { canvasGeometry, effectiveTextSize, t, type WebsterRuntime } from '@webster/runtime';
import type { MediaPlayerProps, NativeRenderCtx } from './context.js';
import { NodeBoundary, NodeView } from './render.js';

export interface WebsterPageProps {
  instance: WebsterRuntime;
  pageKey: string;
  /** Off-screen mounted page (viewport.md V-10.3/V-11.2). */
  inert?: boolean;
  /** Canvas size W×H in logical px (default: design.md §10.1 geometry of the window). */
  canvas?: { width: number; height: number };
  insets?: { top?: number; right?: number; bottom?: number; left?: number };
  /** Pixel ratio for image requests (default 2). */
  dpr?: number;
  /** App-provided media players (e.g. expo-video / expo-audio wrappers). */
  media?: { Video?: ComponentType<MediaPlayerProps>; Audio?: ComponentType<MediaPlayerProps> };
  /** Receives the current in-canvas overlays (render them above the canvas). */
  onOverlays?: (overlays: ReactNode[]) => void;
  /** viewport.md V-7.2: a component captured the gesture in both axes (Slider drag, horizontal scrollers). */
  onGestureCapture?: (active: boolean) => void;
  /** viewport.md V-7.4: a nested vertical scroller consumed the current gesture (wire to `markNestedScroll`). */
  onNestedScroll?: () => void;
  /** viewport.md V-9.2: layout of the page's top-level Sections, the scroll anchors (wire to `reportAnchor`). */
  onAnchorLayout?: (key: string, top: number | null, height?: number) => void;
  /** Expose the page landmark label (viewport.md V-11.1). Default true. */
  landmark?: boolean;
  ref?: Ref<ComponentRef<typeof View>>;
}

function hasLevel1(n: RenderNode): boolean {
  if (n.type === 'Heading' && n.a11y?.level === 1) return true;
  return n.children.some(hasLevel1);
}

export function WebsterPage({ instance, pageKey, inert = false, canvas, insets, dpr = 2, media, onOverlays, onGestureCapture, onNestedScroll, onAnchorLayout, landmark = true, ref }: WebsterPageProps): ReactNode {
  const subscribe = useCallback((cb: () => void) => instance.subscribe(pageKey, () => cb()), [instance, pageKey]);
  const get = useCallback(() => instance.render(pageKey), [instance, pageKey]);
  const commit = useSyncExternalStore(subscribe, get, get);
  const ok = instance.status === 'ready' || instance.status === 'suspended';
  const theme = ok ? instance.theme(pageKey) : null;
  const [overlays, setOverlays] = useState<Record<string, ReactNode>>({});
  const capture = useRef(onGestureCapture);
  capture.current = onGestureCapture;
  const nested = useRef(onNestedScroll);
  nested.current = onNestedScroll;
  const anchor = useRef(onAnchorLayout);
  anchor.current = onAnchorLayout;
  const cv = useMemo(() => {
    if (canvas) return canvas;
    const w = Dimensions.get('window');
    const g = canvasGeometry(w.width, w.height);
    return { width: g.width, height: g.height };
  }, [canvas]);
  const hasH1 = useMemo(() => hasLevel1(commit.root), [commit.root]);
  const appearance = instance.viewerAppearance;
  const top = insets?.top ?? 0;
  const right = insets?.right ?? 0;
  const bottom = insets?.bottom ?? 0;
  const left = insets?.left ?? 0;
  const buildId = instance.buildId;
  const ctx = useMemo<NativeRenderCtx | null>(() => {
    if (!theme) return null;
    const fonts = new Set((instance.doc?.design.fonts ?? []).filter((f) => f.source === 'asset').map((f) => f.family));
    return {
      instance,
      pageKey,
      theme,
      appearance,
      uiLang: instance.uiLang,
      formatLang: instance.formatLang,
      inert,
      hasH1,
      canvas: cv,
      insets: { top, right, bottom, left },
      dpr,
      media,
      dispatch: (node: RenderNode, event: string, payload: Record<string, RenderValue> = {}, userGesture = true, path?: string) => {
        if (inert || instance.status !== 'ready') return; // R-8.7
        const h = node.handlers[event];
        if (!h) return;
        instance.dispatch({ handlerId: h.id, event, payload, userGesture, timestamp: instance.host.now(), ...(path ? { nodeKey: path } : {}) });
      },
      assetUrl: (asset: AssetValue, opts?: AssetUrlOptions) => {
        try {
          return instance.host.assetUrl(asset, { dpr, ...opts });
        } catch {
          return '';
        }
      },
      now: () => instance.host.now(),
      scopeFont: (f: string) => (fonts.has(f) ? `wv-${buildId}-${f}` : f),
      onGestureCapture: (a: boolean) => capture.current?.(a),
      markNestedScroll: () => nested.current?.(),
      reportAnchor: (key: string, top: number | null, height?: number) => anchor.current?.(key, top, height),
      report: (code, path, detail) => instance.diagnostics.report(code, { pageId: pageKey, nodeKey: path, ...(detail ? { detail } : {}) }),
      setOverlay: (key: string, el: unknown | null) =>
        setOverlays((o) => {
          if (el === null) {
            if (!(key in o)) return o;
            const { [key]: _gone, ...rest } = o;
            return rest;
          }
          return { ...o, [key]: el as ReactNode };
        }),
    };
  }, [instance, pageKey, theme, appearance, inert, hasH1, cv, top, right, bottom, left, dpr, media, buildId]);

  useEffect(() => {
    instance.setMounted(pageKey, true);
    return () => instance.setMounted(pageKey, false);
  }, [instance, pageKey]);
  const list = Object.entries(overlays).map(([k, el]) => (
    <View key={k} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: cv.height }}>
      {el}
    </View>
  ));
  useEffect(() => {
    onOverlays?.(Object.values(overlays));
  }, [overlays, onOverlays]);

  if (!ctx || !theme) {
    const title = typeof commit.root.props.title === 'string' ? commit.root.props.title : t('siteUnavailable', instance.uiLang);
    return (
      <View ref={ref} testID={`wv-page:${pageKey}`} accessibilityLiveRegion="polite" accessibilityLabel={title} style={{ minHeight: cv.height, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F2F2F5FF' }}>
        <Text allowFontScaling={false} style={{ color: '#5C5E66FF', fontSize: effectiveTextSize(15, instance.viewerAppearance.textScale) }}>
          {title}
        </Text>
      </View>
    );
  }
  const info = instance.pageInfo(pageKey);
  const label = info && landmark ? t('page', ctx.uiLang, { i: info.index + 1, n: info.count }) + (info.title ? ` — ${info.title}` : '') : undefined;
  const kids = commit.root.type === 'Stack' ? commit.root.children : [commit.root];
  return (
    <View
      ref={ref}
      testID={`wv-page:${pageKey}`}
      collapsable={false}
      accessibilityLabel={label}
      pointerEvents={inert ? 'none' : 'auto'}
      {...(inert ? { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const } : {})}
      style={{ backgroundColor: theme.color('surface'), minHeight: cv.height, overflow: 'hidden' }}
    >
      {kids.map((c, i) => (
        <NodeBoundary key={c.key} ctx={ctx} path={c.key}>
          <NodeView node={c} ctx={ctx} path={c.key} parentDir="column" top={{ index: i, count: kids.length }} />
        </NodeBoundary>
      ))}
      {onOverlays ? null : list}
    </View>
  );
}
