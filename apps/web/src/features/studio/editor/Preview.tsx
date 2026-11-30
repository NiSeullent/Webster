'use client';
/**
 * Live preview: the WIR from the worker compile runs in @webster/runtime, rendered by @webster/renderer-web inside
 * the real <ViewportHost> in **preview** mode (no real side effects: the PlatformHost simulates platform actions,
 * runtime.md §7.4). Device frames (phone / tablet / desktop), page navigation, an error overlay with diagnostics,
 * and — in Visual Mode — click-to-select through the RenderNode identity paths (`data-wv-key`).
 *
 * Preview tools (A3.15, viewport.md V-6.12): a debug overlay with the engine state, arm progress, the touch
 * threshold T, the wheel sum and the last transition; appearance switches (colour scheme, text scale, high
 * contrast) that reach the runtime as viewer changes; and a reduced-motion toggle for the viewport. Gesture capture
 * (`data-wv-gesture="xy"`, e.g. Slider) and scroll anchors (`data-wv-key`) are passed exactly like the player.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { Diagnostic, HostChange, PlatformActionName, Viewer, ViewerAppearance } from '@webster/wir';
import { createRuntime, type WebsterRuntime } from '@webster/runtime';
import { STYLESHEET, WebsterCanvas, WebsterPage, webSupportsComponent } from '@webster/renderer-web';
import { ViewportHost, type EngineSite, type PageKeyRef, type ViewportHandle } from '@webster/viewport/web';
import { createApiPlatformHost, type ApiPlatformHost } from '@webster/sdk/platform-host';
import type { PreviewResult } from '@webster/studio-core';
import { useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import s from './studio.module.css';

export type Device = 'phone' | 'tablet' | 'desktop';
export const DEVICES: Record<Device, { w: number; h: number; label: string }> = {
  phone: { w: 390, h: 844, label: 'Phone' },
  tablet: { w: 820, h: 1180, label: 'Tablet' },
  desktop: { w: 1280, h: 800, label: 'Desktop' },
};

export interface PreviewProps {
  result: PreviewResult | null;
  siteId: string;
  ownerId: string;
  device: Device;
  /** Visual Mode: clicks select elements instead of interacting. */
  selectMode: boolean;
  onSelect?: (pageId: string, key: string) => void;
  /** identity paths to outline (current selection), per page */
  highlight?: (pageId: string, el: HTMLElement) => boolean;
  highlightVersion?: unknown;
  page: string | null;
  onPageChange?: (pageId: string) => void;
  onDiagnostic?: (d: Diagnostic) => void;
  /** project asset path → media content URL (uploaded project assets) */
  assetUrls?: Record<string, string>;
  /** Fit the frame into this box (CSS px). */
  maxWidth?: number;
  maxHeight?: number;
  /** Preview tools state (debug overlay, appearance, reduced motion); default: all off. */
  toolState?: PreviewTools;
}

export interface PreviewTools {
  overlay: boolean;
  colorScheme: 'light' | 'dark';
  textScale: number;
  highContrast: boolean;
  reducedMotion: boolean;
}

export const DEFAULT_TOOLS: PreviewTools = { overlay: false, colorScheme: 'light', textScale: 1, highContrast: false, reducedMotion: false };

function appearanceOf(t: PreviewTools): ViewerAppearance {
  return { colorScheme: t.colorScheme, highContrast: t.highContrast, forcedColors: false, reducedMotion: t.reducedMotion, reducedTransparency: false, textScale: t.textScale };
}

function usePreviewHost(siteId: string, ownerId: string, site: EngineSite | null, pageRef: { current: string }, handle: { current: ViewportHandle | null }, assetUrls: Record<string, string> | undefined, onSimulated: (a: PlatformActionName, args: unknown) => void, appearance: ViewerAppearance): ApiPlatformHost {
  const toast = useToast();
  const appearanceRef = useRef(appearance);
  const listeners = useRef(new Set<(c: HostChange) => void>());
  const viewer = useCallback(
    (): Viewer => ({ authenticated: true, userId: ownerId, handle: null, displayName: null, isOwner: true, relation: null, locale: navigator.language || 'en', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, appearance: appearanceRef.current, dataSaver: false, singleKeyShortcuts: false }),
    [ownerId],
  );
  // Appearance switches reach the runtime as a viewer change (theme mode keys, text scale).
  useEffect(() => {
    if (appearanceRef.current === appearance) return;
    appearanceRef.current = appearance;
    const v = viewer();
    for (const l of listeners.current) l({ kind: 'viewer', viewer: v });
  }, [appearance, viewer]);
  const assets = useRef(assetUrls);
  assets.current = assetUrls;
  const siteRef = useRef(site);
  siteRef.current = site;
  const sim = useRef(onSimulated);
  sim.current = onSimulated;
  return useMemo(
    () =>
      createApiPlatformHost({
        api: browserApi(),
        primaryOrigin: typeof window !== 'undefined' ? window.location.origin : 'http://localhost',
        getSiteContext: () => {
          const st = siteRef.current;
          const pages = st?.pages.filter((p) => !p.hidden) ?? [];
          const idx = Math.max(0, pages.findIndex((p) => p.id === pageRef.current));
          return { siteId, pageId: pageRef.current, buildId: 'preview', ownerId, kind: 'page', mode: 'preview', visibility: 'private', pageIndex: idx, pageCount: pages.length, storyId: null, shareUrl: `${typeof window !== 'undefined' ? window.location.origin : ''}/s/${siteId}` };
        },
        getViewer: viewer,
        subscribe: (l) => {
          listeners.current.add(l);
          return () => listeners.current.delete(l);
        },
        getPublicSite: () => null,
        navigatePage: async (target) => handle.current?.navigate(target, 'programmatic') ?? { ok: false, code: 'unavailable', message: 'not ready' },
        previewAssetUrl: (ref) => assets.current?.[ref.replace(/^preview:/, '')] ?? '',
        ui: {
          requestSignIn: async () => false,
          share: async ({ url }) => {
            toast({ message: `Share (preview): ${url}`, tone: 'neutral' });
            return true;
          },
          copyText: (t) => navigator.clipboard?.writeText(t) ?? Promise.resolve(),
          showToast: ({ message, tone, durationMs }) => toast({ message, tone, durationMs, source: 'Preview' }),
          confirmExternalUrl: async (info) => window.confirm(`Open ${info.url}?`),
          openExternal: (url) => void window.open(url, '_blank', 'noopener,noreferrer'),
          navigate: (t) => toast({ message: `Navigation (simulated): ${t.kind}`, tone: 'neutral' }),
          openHandoff: () => undefined,
          openCommentSheet: () => toast({ message: 'Comments (simulated in preview)', tone: 'neutral' }),
          openGuestbookSheet: () => toast({ message: 'Guestbook (simulated in preview)', tone: 'neutral' }),
          openDmComposer: () => toast({ message: 'Message (simulated in preview)', tone: 'neutral' }),
          pickCollection: async () => null,
          confirmBooking: async () => null,
          confirmCheckout: async () => null,
          onSimulated: (action, args) => sim.current(action, args),
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [siteId, ownerId],
  );
}

/** Engine state shown by the debug overlay. */
interface DebugInfo {
  state: string;
  progress: number;
  threshold: number;
  wheel: number;
  page: string;
  transition: string;
}

function useEngineDebug(handle: { current: ViewportHandle | null }, on: boolean, deps: unknown): DebugInfo | null {
  const [info, setInfo] = useState<DebugInfo | null>(null);
  const lastTransition = useRef('none');
  useEffect(() => {
    if (!on) {
      setInfo(null);
      return;
    }
    let unsub: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const attach = () => {
      const c = handle.current?.controller;
      if (!c) {
        timer = setTimeout(attach, 50);
        return;
      }
      const read = () => {
        const snap = c.getSnapshot();
        const st = snap.state;
        if (snap.transition) lastTransition.current = `${snap.transition.style} ${Math.round(snap.transition.durationMs)}ms`;
        const T = Math.max(st.thresholds.touchOverscrollMinPx, st.thresholds.touchOverscrollViewportRatio * st.viewportHeight);
        const next: DebugInfo = {
          state: st.name,
          progress: Math.round(st.progress * 100) / 100,
          threshold: Math.round(T),
          wheel: Math.round(st.wheel.samples.reduce((a, x) => a + x.d, 0)),
          page: `${st.pageIndex + 1}/${st.pageCount}`,
          transition: lastTransition.current,
        };
        setInfo((cur) => (cur && JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      };
      read();
      unsub = c.subscribe(read);
    };
    attach();
    return () => {
      if (timer) clearTimeout(timer);
      unsub?.();
    };
  }, [handle, on, deps]);
  return info;
}

/** Preview tools bar (A3.15): debug overlay, colour scheme, text size, high contrast, reduced motion. */
export function PreviewToolbar({ tools, onChange }: { tools: PreviewTools; onChange: (t: PreviewTools) => void }): ReactNode {
  const set = (p: Partial<PreviewTools>) => onChange({ ...tools, ...p });
  return (
    <div className={s.previewTools} role="group" aria-label="Preview tools" data-testid="preview-tools">
      <label className={s.fieldInline}>
        <input type="checkbox" checked={tools.overlay} onChange={(e) => set({ overlay: e.target.checked })} data-testid="preview-tool-overlay" /> Debug
      </label>
      <select value={tools.colorScheme} onChange={(e) => set({ colorScheme: e.target.value === 'dark' ? 'dark' : 'light' })} data-testid="preview-tool-scheme" aria-label="Colour scheme">
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
      <select value={String(tools.textScale)} onChange={(e) => set({ textScale: Number(e.target.value) || 1 })} data-testid="preview-tool-text-scale" aria-label="Text size">
        <option value="0.85">Text 85%</option>
        <option value="1">Text 100%</option>
        <option value="1.25">Text 125%</option>
        <option value="1.5">Text 150%</option>
        <option value="2">Text 200%</option>
      </select>
      <label className={s.fieldInline}>
        <input type="checkbox" checked={tools.highContrast} onChange={(e) => set({ highContrast: e.target.checked })} data-testid="preview-tool-contrast" /> High contrast
      </label>
      <label className={s.fieldInline}>
        <input type="checkbox" checked={tools.reducedMotion} onChange={(e) => set({ reducedMotion: e.target.checked })} data-testid="preview-tool-motion" /> Reduce motion
      </label>
    </div>
  );
}

export function Preview(props: PreviewProps): ReactNode {
  const { result, device, selectMode } = props;
  const tools = props.toolState ?? DEFAULT_TOOLS;
  const appearance = useMemo(() => appearanceOf(tools), [tools]);
  const [lastGood, setLastGood] = useState<PreviewResult | null>(null);
  useEffect(() => {
    if (result?.ok && result.wir) setLastGood(result);
  }, [result]);
  const shown = result?.ok ? result : lastGood;
  const site = useMemo<EngineSite | null>(() => (shown?.site ? { siteId: props.siteId, buildId: 'preview', title: shown.site.title, pages: shown.site.pages.map((p) => ({ ...p })) } : null), [shown, props.siteId]);
  const pageRef = useRef<string>(props.page ?? site?.pages[0]?.id ?? 'home');
  const handle = useRef<ViewportHandle | null>(null);
  const [simulated, setSimulated] = useState<string | null>(null);
  const host = usePreviewHost(props.siteId, props.ownerId, site, pageRef, handle, props.assetUrls, (a, args) => setSimulated(`Simulated: ${a} ${JSON.stringify(args ?? {})}`), appearance);
  const runtime = useMemo<WebsterRuntime | null>(() => {
    if (!shown?.wir) return null;
    return createRuntime({ wir: shown.wir, host, mode: 'preview', supportsComponent: webSupportsComponent, scheduleFrame: (cb) => requestAnimationFrame(() => cb()) });
  }, [shown, host]);
  useEffect(
    () => () => {
      runtime?.dispose();
    },
    [runtime],
  );
  useEffect(() => {
    if (!simulated) return;
    const h = setTimeout(() => setSimulated(null), 4000);
    return () => clearTimeout(h);
  }, [simulated]);

  // external page selection (page list / outline)
  useEffect(() => {
    if (!props.page || props.page === pageRef.current || !handle.current) return;
    handle.current.navigate({ pageId: props.page }, 'a11y');
  }, [props.page]);

  const frame = DEVICES[device];
  const scale = Math.min(1, (props.maxWidth ?? frame.w) / frame.w, (props.maxHeight ?? frame.h) / frame.h);

  // highlight the selected element(s)
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const apply = () => {
      root.querySelectorAll('[data-studio-selected]').forEach((el) => el.removeAttribute('data-studio-selected'));
      if (!props.highlight) return;
      root.querySelectorAll<HTMLElement>('[data-studio-page]').forEach((pageEl) => {
        const pid = pageEl.dataset.studioPage!;
        pageEl.querySelectorAll<HTMLElement>('[data-wv-key]').forEach((el) => {
          if (props.highlight!(pid, el)) el.setAttribute('data-studio-selected', '');
        });
      });
    };
    apply();
    const mo = new MutationObserver(() => apply());
    mo.observe(root, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [props.highlight, props.highlightVersion, runtime]);

  function onClickCapture(e: MouseEvent<HTMLDivElement>) {
    if (!selectMode) return;
    const target = e.target as HTMLElement;
    const el = target.closest<HTMLElement>('[data-wv-key]');
    const pageEl = target.closest<HTMLElement>('[data-studio-page]');
    e.preventDefault();
    e.stopPropagation();
    if (el && pageEl) props.onSelect?.(pageEl.dataset.studioPage!, el.dataset.wvKey!);
  }

  const errors = result && !result.ok ? result.diagnostics.filter((d) => d.severity === 'error') : [];
  const debug = useEngineDebug(handle, tools.overlay, runtime);

  return (
    <div className={s.previewWrap}>
      <style>{STYLESHEET}</style>
      <div
        className={s.deviceFrame}
        data-testid="studio-preview"
        data-device={device}
        data-select-mode={selectMode ? 'on' : 'off'}
        data-color-scheme={tools.colorScheme}
        data-text-scale={tools.textScale}
        data-high-contrast={tools.highContrast ? 'on' : 'off'}
        data-reduced-motion={tools.reducedMotion ? 'on' : 'off'}
        style={{ width: frame.w * scale, height: frame.h * scale }}
      >
        <div ref={rootRef} onClickCapture={onClickCapture} className={s.deviceScreen} style={{ width: frame.w, height: frame.h, transform: `scale(${scale})` }}>
          {runtime && site ? (
            <WebsterCanvas instance={runtime} pageKey={pageRef.current} style={{ width: frame.w, height: frame.h }}>
              <ViewportHost
                key={props.siteId}
                mode="preview"
                site={site}
                initialPageId={pageRef.current && site.pages.some((p) => p.id === pageRef.current) ? pageRef.current : site.pages[0]!.id}
                handleRef={handle}
                ariaLabel={`Preview of ${site.title}`}
                // Same gesture capture and scroll anchors as the player (src/player): a Slider (`xy`) never pages.
                captureSelector='[data-wv-gesture="xy"],[data-wv-gesture="both"]'
                anchorAttribute="data-wv-key"
                {...(tools.reducedMotion ? { reducedMotion: true } : {})}
                onPageChange={(info) => {
                  if (info.pageId) {
                    pageRef.current = info.pageId;
                    props.onPageChange?.(info.pageId);
                  }
                }}
                renderPage={(page: PageKeyRef) => (
                  <div data-studio-page={page.pageId}>
                    <WebsterPage instance={runtime} pageKey={page.pageId} inert={!page.current} />
                  </div>
                )}
              />
            </WebsterCanvas>
          ) : (
            <div className={s.previewEmpty}>{result ? 'Fix the errors to see the preview.' : 'Compiling…'}</div>
          )}
        </div>
        {errors.length > 0 && (
          <div className={s.errorOverlay} role="alert" data-testid="preview-errors">
            <strong>{errors.length} error{errors.length === 1 ? '' : 's'} — showing the last working preview</strong>
            <ul>
              {errors.slice(0, 6).map((d, i) => (
                <li key={i}>
                  <button type="button" onClick={() => props.onDiagnostic?.(d)}>
                    <code>{d.code}</code> {d.file}:{d.range.start.line}:{d.range.start.col} {d.message}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {simulated && (
          <div className={s.simulated} role="status">
            {simulated}
          </div>
        )}
        {debug && (
          <dl className={s.debugOverlay} data-testid="preview-debug" data-state={debug.state} data-progress={debug.progress} data-page={debug.page} data-transition={debug.transition} aria-label="Viewport debug">
            <div>
              <dt>state</dt>
              <dd>{debug.state}</dd>
            </div>
            <div>
              <dt>progress</dt>
              <dd>{debug.progress.toFixed(2)}</dd>
            </div>
            <div>
              <dt>T</dt>
              <dd>{debug.threshold}px</dd>
            </div>
            <div>
              <dt>wheel Σ</dt>
              <dd>{debug.wheel}px</dd>
            </div>
            <div>
              <dt>page</dt>
              <dd>{debug.page}</dd>
            </div>
            <div>
              <dt>transition</dt>
              <dd>{debug.transition}</dd>
            </div>
          </dl>
        )}
      </div>
    </div>
  );
}
