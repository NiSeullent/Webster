/**
 * Browser side of `wv preview`: fetches /api/build, runs the WIR in @webster/runtime and renders it with
 * @webster/renderer-web inside the viewport engine's <ViewportHost> in preview mode. Reloads on /api/events.
 * Built by scripts/build.mjs into dist/preview-client.js (one ES module, React included).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Diagnostic, WirDocument } from '@webster/wir';
import { createRuntime } from '@webster/runtime';
import { STYLESHEET, WebsterCanvas, WebsterPage, webSupportsComponent } from '@webster/renderer-web';
import { ViewportHost, type EngineSite, type ViewportHandle } from '@webster/viewport/web';
import { createClient } from '@webster/sdk';
import { createApiPlatformHost } from '@webster/sdk/platform-host';

interface Build {
  version: number;
  ok: boolean;
  entry: string;
  diagnostics: Diagnostic[];
  wir?: WirDocument;
}

const DEVICES = { phone: { w: 390, h: 844 }, tablet: { w: 820, h: 1180 }, desktop: { w: 1280, h: 800 } } as const;
type Device = keyof typeof DEVICES;

function useBuild(): Build | null {
  const [b, setB] = useState<Build | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/build', { cache: 'no-store' })
        .then((r) => r.json() as Promise<Build>)
        .then((x) => alive && setB(x))
        .catch(() => undefined);
    void load();
    const es = new EventSource('/api/events');
    es.addEventListener('change', () => void load());
    return () => {
      alive = false;
      es.close();
    };
  }, []);
  return b;
}

function App(): ReactNode {
  const build = useBuild();
  const [good, setGood] = useState<Build | null>(null);
  useEffect(() => {
    if (build?.ok && build.wir) setGood(build);
  }, [build]);
  const [device, setDevice] = useState<Device>('phone');
  const [toast, setToast] = useState<string | null>(null);
  const page = useRef('home');
  const handle = useRef<ViewportHandle | null>(null);
  const wir = good?.wir;
  const site = useMemo<EngineSite | null>(
    () => (wir ? { siteId: 'preview', buildId: 'preview', title: wir.site.title, pages: wir.pages.map((p) => ({ id: p.id, title: p.title, slug: p.slug, ...(p.options?.hidden ? { hidden: true } : {}), ...(p.options?.transition ? { transition: p.options.transition } : {}) })) } : null),
    [wir],
  );
  const host = useMemo(
    () =>
      createApiPlatformHost({
        api: createClient({ baseUrl: location.origin, auth: { mode: 'none' } }),
        primaryOrigin: location.origin,
        getSiteContext: () => ({ siteId: 'preview', pageId: page.current, buildId: 'preview', ownerId: 'usr_00000000000000000000000000', kind: 'page', mode: 'preview', visibility: 'private', pageIndex: 0, pageCount: site?.pages.length ?? 1, storyId: null, shareUrl: location.origin }),
        getViewer: () => ({ authenticated: true, userId: null, handle: null, displayName: null, isOwner: true, relation: null, locale: navigator.language || 'en', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, appearance: { colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', highContrast: false, forcedColors: false, reducedMotion: false, reducedTransparency: false, textScale: 1 } as never, dataSaver: false, singleKeyShortcuts: true }),
        getPublicSite: () => null,
        navigatePage: async (t) => handle.current?.navigate(t, 'programmatic') ?? { ok: false, code: 'unavailable', message: 'not ready' },
        previewAssetUrl: (ref) => `/assets/${ref.replace(/^preview:/, '').split('/').map(encodeURIComponent).join('/')}`,
        ui: {
          requestSignIn: async () => false,
          share: async ({ url }) => (setToast(`Share: ${url}`), true),
          copyText: (t) => navigator.clipboard?.writeText(t) ?? Promise.resolve(),
          showToast: ({ message }) => setToast(message),
          confirmExternalUrl: async (info) => window.confirm(`Open ${info.url}?`),
          openExternal: (url) => void window.open(url, '_blank', 'noopener,noreferrer'),
          navigate: (t) => setToast(`Navigation (simulated): ${t.kind}`),
          openHandoff: () => undefined,
          openCommentSheet: () => setToast('Comments (simulated)'),
          openGuestbookSheet: () => setToast('Guestbook (simulated)'),
          openDmComposer: () => setToast('Message (simulated)'),
          pickCollection: async () => null,
          confirmBooking: async () => null,
          confirmCheckout: async () => null,
          onSimulated: (a, args) => setToast(`Simulated: ${a} ${JSON.stringify(args ?? {})}`),
        },
      }),
    [site],
  );
  const runtime = useMemo(() => (wir ? createRuntime({ wir, host, mode: 'preview', supportsComponent: webSupportsComponent, scheduleFrame: (cb) => requestAnimationFrame(() => cb()) }) : null), [wir, host]);
  useEffect(
    () => () => {
      runtime?.dispose();
    },
    [runtime],
  );
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(h);
  }, [toast]);

  const frame = DEVICES[device];
  const [vw, setVw] = useState({ w: innerWidth, h: innerHeight });
  useEffect(() => {
    const on = () => setVw({ w: innerWidth, h: innerHeight });
    addEventListener('resize', on);
    return () => removeEventListener('resize', on);
  }, []);
  const scale = Math.min(1, (vw.w - 32) / frame.w, (vw.h - 90) / frame.h);
  const errors = build && !build.ok ? build.diagnostics.filter((d) => d.severity === 'error') : [];

  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%' }}>
      <style>{STYLESHEET}</style>
      <header style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 12px', background: '#fff', borderBottom: '1px solid #ddd', flexWrap: 'wrap' }}>
        <strong>wv preview</strong>
        <span data-testid="title">{wir?.site.title ?? '…'}</span>
        {(Object.keys(DEVICES) as Device[]).map((d) => (
          <button key={d} type="button" aria-pressed={device === d} onClick={() => setDevice(d)}>
            {d}
          </button>
        ))}
        <span data-testid="status" style={{ marginLeft: 'auto', color: errors.length ? '#b91c1c' : '#047857' }}>
          {build ? (errors.length ? `${errors.length} error(s)` : `build ${build.version}`) : 'loading…'}
        </span>
      </header>
      <main style={{ display: 'grid', placeItems: 'center', overflow: 'hidden', position: 'relative' }}>
        <div style={{ width: frame.w * scale, height: frame.h * scale, borderRadius: 20, boxShadow: '0 0 0 6px #111', overflow: 'hidden', position: 'relative', background: '#fff' }}>
          <div style={{ width: frame.w, height: frame.h, transform: `scale(${scale})`, transformOrigin: '0 0' }} data-testid="frame">
            {runtime && site ? (
              <WebsterCanvas instance={runtime} pageKey={page.current} style={{ width: frame.w, height: frame.h }}>
                <ViewportHost
                  mode="preview"
                  site={site}
                  handleRef={handle}
                  onPageChange={(i) => {
                    if (i.pageId) page.current = i.pageId;
                  }}
                  renderPage={(p) => <WebsterPage instance={runtime} pageKey={p.pageId} inert={!p.current} />}
                />
              </WebsterCanvas>
            ) : (
              <p style={{ padding: 24 }}>{build ? 'Fix the errors to see the preview.' : 'Compiling…'}</p>
            )}
          </div>
        </div>
        {errors.length > 0 && (
          <div role="alert" data-testid="errors" style={{ position: 'absolute', left: 16, right: 16, bottom: 16, background: '#7f1d1d', color: '#fff', padding: 12, borderRadius: 8, maxHeight: '40%', overflow: 'auto' }}>
            {errors.map((d, i) => (
              <div key={i}>
                <code>{d.code}</code> {d.file}:{d.range.start.line}:{d.range.start.col} {d.message}
              </div>
            ))}
          </div>
        )}
        {toast && (
          <div role="status" style={{ position: 'absolute', top: 12, background: '#111', color: '#fff', padding: '6px 12px', borderRadius: 8 }}>
            {toast}
          </div>
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
