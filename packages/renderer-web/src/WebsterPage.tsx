/**
 * `<WebsterPage instance pageKey />` renders one page's content. The paging / scroll container belongs to the
 * viewport engine (viewport.md, A03): this component works inside any externally provided scroll container and
 * exposes its root element through `ref` (React 19 ref-as-prop).
 *
 * `<WebsterCanvas>` is the optional canvas root: container query units (`cqw`/`cqh` = Webster `vw`/`vh`,
 * design.md D-10.10), clipping (R-10.8) and the containing block for in-canvas overlays (Sheet, Gallery viewer).
 */
import { useCallback, useLayoutEffect, useEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from 'react';
import type { AssetUrlOptions, AssetValue, RenderNode, RenderValue } from '@webster/wir';
import { cssFamilyName, cssFontFamily, t, type WebsterRuntime } from '@webster/runtime';
import { hashPath, type WebRenderCtx } from './context.js';
import { NodeBoundary, NodeView } from './render.js';
import { CANVAS_STYLES, STYLESHEET, rootVars } from './styles.js';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface WebsterPageProps {
  instance: WebsterRuntime;
  /** WIR page id (PageKey). */
  pageKey: string;
  /** Off-screen mounted page (viewport.md V-10.3/V-11.2): `inert`, hidden from AT, no events, media paused. */
  inert?: boolean;
  /** Canvas insets (design.md §10.2), logical px. */
  insets?: { top?: number; right?: number; bottom?: number; left?: number };
  /** Device pixel ratio for image requests (default `window.devicePixelRatio`, clamped by the host). */
  dpr?: number;
  /** Expose the page landmark `Page n of N — title` (viewport.md V-11.1). Default true. */
  landmark?: boolean;
  /** Called when a component captures a gesture in both axes (viewport.md V-7.2 `suppress(capture)`). */
  onGestureCapture?: (active: boolean) => void;
  /** Root element (the page content box inside the viewport's scroll container). */
  ref?: Ref<HTMLDivElement>;
}

function useCommit(instance: WebsterRuntime, pageKey: string) {
  const subscribe = useCallback((cb: () => void) => instance.subscribe(pageKey, () => cb()), [instance, pageKey]);
  const get = useCallback(() => instance.render(pageKey), [instance, pageKey]);
  return useSyncExternalStore(subscribe, get, get);
}

/**
 * The viewer appearance, re-read on every host change: a text-scale (or reduced-motion) change alone leaves the
 * render tree equal, so no commit is published, yet every text size changes (A3.13). The runtime's own host
 * listener runs first (it subscribed at creation), so the snapshot is already updated.
 */
function useViewerAppearance(instance: WebsterRuntime) {
  const subscribe = useCallback((cb: () => void) => instance.host.subscribe?.(() => cb()) ?? (() => {}), [instance]);
  const get = useCallback(() => instance.viewerAppearance, [instance]);
  return useSyncExternalStore(subscribe, get, get);
}

function hasLevel1(n: RenderNode): boolean {
  if (n.type === 'Heading' && n.a11y?.level === 1) return true;
  return n.children.some(hasLevel1);
}

export function WebsterPage({ instance, pageKey, inert = false, insets, dpr, landmark = true, onGestureCapture, ref }: WebsterPageProps): ReactNode {
  const commit = useCommit(instance, pageKey);
  const theme = instance.status === 'ready' || instance.status === 'suspended' ? instance.theme(pageKey) : null;
  const heights = useRef(new Map<string, number>()).current;
  const capture = useRef(onGestureCapture);
  capture.current = onGestureCapture;
  const top = insets?.top ?? 0;
  const right = insets?.right ?? 0;
  const bottom = insets?.bottom ?? 0;
  const left = insets?.left ?? 0;
  const appearance = useViewerAppearance(instance);
  const hasH1 = useMemo(() => hasLevel1(commit.root), [commit.root]);
  const buildId = instance.buildId;
  const ctx = useMemo<WebRenderCtx | null>(() => {
    if (!theme) return null;
    const fonts = new Set((instance.doc?.design.fonts ?? []).filter((f) => f.source === 'asset').map((f) => f.family));
    const devicePx = dpr ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    return {
      instance,
      pageKey,
      theme,
      appearance,
      uiLang: instance.uiLang,
      formatLang: instance.formatLang,
      inert,
      hasH1,
      idPrefix: `wv${hashPath(`${instance.siteId}:${buildId}:${pageKey}`)}`,
      insets: { top, right, bottom, left },
      heights,
      dispatch: (node: RenderNode, event: string, payload: Record<string, RenderValue> = {}, userGesture = true, path?: string) => {
        if (inert || instance.status !== 'ready') return; // R-8.7
        const h = node.handlers[event];
        if (!h) return;
        instance.dispatch({ handlerId: h.id, event, payload, userGesture, timestamp: instance.host.now(), ...(path ? { nodeKey: path } : {}) });
      },
      assetUrl: (asset: AssetValue, opts?: AssetUrlOptions) => {
        try {
          return instance.host.assetUrl(asset, { dpr: devicePx, ...opts });
        } catch {
          return '';
        }
      },
      now: () => instance.host.now(),
      scopeFont: (f: string) => (fonts.has(f) ? `wv-${buildId}-${f}` : f),
      onGestureCapture: (active: boolean) => capture.current?.(active),
      report: (code, path, detail) => instance.diagnostics.report(code, { pageId: pageKey, nodeKey: path, ...(detail ? { detail } : {}) }),
    };
  }, [instance, pageKey, theme, appearance, inert, hasH1, top, right, bottom, left, dpr, heights, buildId]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      rootRef.current = el;
      if (typeof ref === 'function') ref(el);
      else if (ref && typeof ref === 'object') (ref as { current: HTMLDivElement | null }).current = el;
    },
    [ref],
  );
  // Remember top-level child heights for error boundary placeholders (R-9.4).
  useIsoLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    for (const c of Array.from(el.children)) {
      const k = (c as HTMLElement).dataset?.wvKey;
      const h = (c as HTMLElement).offsetHeight;
      if (k && h > 0) heights.set(k, h);
    }
  });
  useEffect(() => {
    instance.setMounted(pageKey, true);
    return () => instance.setMounted(pageKey, false);
  }, [instance, pageKey]);

  if (!ctx || !theme) {
    // Failed instance: the service-UI site error card (R-3.10).
    const title = typeof commit.root.props.title === 'string' ? commit.root.props.title : t('siteUnavailable', instance.uiLang);
    return (
      <div ref={setRef} className="wv-root" data-wv-page={pageKey} data-wv-failed="">
        <style data-wv-styles="">{STYLESHEET}</style>
        <div className="wv-boundary" role="status" style={{ minHeight: '100cqh' }}>
          {title}
        </div>
      </div>
    );
  }
  const info = instance.pageInfo(pageKey);
  const label = info && landmark ? t('page', ctx.uiLang, { i: info.index + 1, n: info.count }) + (info.title ? ` — ${info.title}` : '') : undefined;
  const style = { ...rootVars(theme), background: theme.color('surface'), color: theme.color('onSurface'), minHeight: '100%', display: 'flex', flexDirection: 'column' } as CSSProperties;
  const cls = `wv-root wv-page${theme.highContrast ? ' wv-hc' : ''}${appearance.reducedMotion ? ' wv-rm' : ''}`;
  const kids = commit.root.type === 'Stack' ? commit.root.children : [commit.root];
  const fontFaces = fontFaceCss(instance, ctx);
  return (
    <div
      ref={setRef}
      className={cls}
      style={style}
      data-wv-page={pageKey}
      data-wv-revision={commit.revision}
      data-wv-theme={theme.key}
      {...(landmark ? { role: 'region', 'aria-label': label } : {})}
      {...(inert ? { inert: true, 'aria-hidden': true } : {})}
    >
      <style data-wv-styles="">{STYLESHEET + fontFaces}</style>
      {kids.map((c, i) => (
        <NodeBoundary key={c.key} ctx={ctx} path={c.key} minHeight={heights.get(c.key)}>
          <NodeView node={c} ctx={ctx} path={c.key} parentDir="column" top={{ index: i, count: kids.length }} />
        </NodeBoundary>
      ))}
    </div>
  );
}

/** @font-face rules for project font assets under scoped names (design.md D-4.19). */
function fontFaceCss(instance: WebsterRuntime, ctx: WebRenderCtx): string {
  const fonts = instance.doc?.design.fonts ?? [];
  const assets = instance.doc?.assets ?? [];
  let css = '';
  for (const f of fonts) {
    if (f.source !== 'asset' || !f.ref) continue;
    const a = assets.find((x) => x.id === f.ref);
    if (!a) continue;
    const ref = a.id.startsWith('ast_') ? a.id : `preview:${a.path}`;
    const url = ctx.assetUrl({ $t: 'asset', ref, kind: 'font' });
    if (!url) continue;
    const fam = cssFamilyName(ctx.scopeFont(f.family));
    for (const w of f.weights.length ? f.weights : [400]) {
      css += `@font-face{font-family:"${fam}";src:url("${encodeURI(url).replace(/"/g, '%22')}");font-weight:${Math.round(w)};font-style:${f.italic ? 'italic' : 'normal'};font-display:fallback}`;
    }
  }
  return css;
}

export interface WebsterCanvasProps {
  instance?: WebsterRuntime;
  pageKey?: string;
  children?: ReactNode;
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
}

/** The site's body font stack for a page (what `Text` uses), asset fonts under their build-scoped names. */
export function siteBodyFont(instance: WebsterRuntime, pageKey: string): string | undefined {
  if (instance.status === 'failed') return undefined;
  try {
    const fonts = new Set((instance.doc?.design.fonts ?? []).filter((f) => f.source === 'asset').map((f) => f.family));
    return cssFontFamily(instance.theme(pageKey).typography('body').family, (f) => (fonts.has(f) ? `wv-${instance.buildId}-${f}` : f));
  } catch {
    return undefined;
  }
}

/**
 * Canvas root: `container-type: size` (canvas units), clipping and overlay containment. Size it to the canvas W×H.
 * With `instance` + `pageKey` it also sets the site's own body font and text colour, and CANVAS_STYLES give the
 * canvas its own link colour, focus ring and selection, so the service UI's global rules never cascade into a site
 * (A8.1, design.md D-2.4).
 */
export function WebsterCanvas({ instance, pageKey, children, style, ref }: WebsterCanvasProps): ReactNode {
  const live = instance && pageKey && instance.status !== 'failed' ? instance : null;
  let bg: string | undefined;
  let font: string | undefined;
  let color: string | undefined;
  if (live && pageKey) {
    try {
      const th = live.theme(pageKey);
      bg = th.color('surface');
      color = th.color('onSurface');
      font = siteBodyFont(live, pageKey);
    } catch {
      bg = undefined;
    }
  }
  const vars = { ...(font ? { '--wv-canvas-font': font } : {}), ...(color ? { '--wv-canvas-color': color } : {}) } as CSSProperties;
  return (
    <div ref={ref} className="wv-canvas" data-wv-canvas="" style={{ position: 'relative', overflow: 'hidden', containerType: 'size', contain: 'paint', overscrollBehaviorY: 'none', background: bg, ...vars, ...style }}>
      <style data-wv-canvas-styles="">{CANVAS_STYLES}</style>
      {children}
    </div>
  );
}
