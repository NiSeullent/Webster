/**
 * Demo harness: synthetic multi-page sites of varying heights rendered inside the real <ViewportHost>,
 * themed with the @webster/design theme library, laid out with the design canvas geometry (column
 * presentation + ambient backdrop on wide stages). Used by the Playwright suite in ../e2e.
 *
 * URL parameters: mode=feed|standalone|embed|preview, page=<pageId>, reduced=1, wheel=1, theme=<id>,
 * route=other (a non-viewport page, to test history back).
 */
import { StrictMode, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { ViewportMode, ViewportSignal } from '@webster/wir';
import { ViewportHost, type EngineSite, type PageChangeInfo, type PageKeyRef, type ViewportHandle } from '@webster/viewport/web';
import { ambientBackdrop, computeCanvas, tableFor, tokensToCss } from '@webster/design/site';
import { resolveTheme } from '@webster/design/themes';

type Block =
  | { k: 'h'; level: 1 | 2; text: string }
  | { k: 'p'; text: string; repeat?: number }
  | { k: 'carousel'; items: number }
  | { k: 'input'; label: string }
  | { k: 'nested'; lines: number }
  | { k: 'spacer'; vh: number };

interface DemoPage {
  id: string;
  title: string;
  blocks: Block[];
  transition?: 'auto' | 'fade' | 'zoom' | 'none';
}

interface DemoSite {
  site: EngineSite;
  theme: string;
  content: Record<string, DemoPage>;
}

const LOREM =
  'Webster pages scroll natively inside one vertical viewport. Overscrolling past the bottom edge moves to the next page of the same site; the feed continues with the next recommended site.';

function mkSite(siteId: string, title: string, owner: string, theme: string, pages: DemoPage[]): DemoSite {
  return {
    site: { siteId, buildId: `bld_${siteId.slice(4)}1`, title, ownerName: owner, pages: pages.map((p) => ({ id: p.id, title: p.title, ...(p.transition ? { transition: p.transition } : {}) })), pageMotionMs: 320 },
    theme,
    content: Object.fromEntries(pages.map((p) => [p.id, p])),
  };
}

const SITES: DemoSite[] = [
  mkSite('sit_ALPHA', 'Sunset Travel', 'Jane Doe', 'sunset', [
    { id: 'home', title: 'Welcome', blocks: [{ k: 'h', level: 1, text: 'Welcome to Sunset Travel' }, { k: 'p', text: LOREM, repeat: 3 }, { k: 'carousel', items: 8 }, { k: 'p', text: LOREM, repeat: 10 }] },
    { id: 'short', title: 'Say hi', blocks: [{ k: 'h', level: 2, text: 'A short page' }, { k: 'p', text: 'This page fits in the viewport.' }, { k: 'input', label: 'Your name' }] },
    { id: 'gallery', title: 'Gallery', blocks: [{ k: 'h', level: 2, text: 'Gallery' }, { k: 'p', text: LOREM, repeat: 2 }, { k: 'nested', lines: 40 }, { k: 'p', text: LOREM, repeat: 8 }] },
  ]),
  mkSite('sit_BRAVO', 'Neon Nights', 'DJ Kim', 'neon', [
    { id: 'intro', title: 'Intro', blocks: [{ k: 'h', level: 1, text: 'Neon Nights' }, { k: 'p', text: LOREM, repeat: 8 }] },
    { id: 'lineup', title: 'Line-up', transition: 'fade', blocks: [{ k: 'h', level: 2, text: 'Line-up' }, { k: 'p', text: LOREM, repeat: 6 }] },
  ]),
  mkSite('sit_CHARLIE', 'Forest Notes', 'Min Park', 'forest', [{ id: 'only', title: 'Notes', blocks: [{ k: 'h', level: 1, text: 'Forest Notes' }, { k: 'p', text: LOREM, repeat: 2 }] }]),
];

const params = new URLSearchParams(location.search);
const mode = (params.get('mode') ?? 'standalone') as ViewportMode;
const reduced = params.get('reduced') === '1' ? true : undefined;

declare global {
  interface Window {
    __wv: {
      signals: ViewportSignal[];
      changes: PageChangeInfo[];
      actions: string[];
      handle: ViewportHandle | null;
      nextSiteDelayMs: number;
    };
  }
}
window.__wv = { signals: [], changes: [], actions: [], handle: null, nextSiteDelayMs: Number(params.get('delay') ?? 30) };

function themeCss(theme: string): string {
  const r = resolveTheme(theme);
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  return tokensToCss(tableFor(r.wir, dark ? 'dark' : 'light'), `[data-demo-theme="${theme}"]`);
}

function PageView({ ds, page }: { ds: DemoSite; page: PageKeyRef }): ReactNode {
  const p = ds.content[page.pageId]!;
  return (
    <div data-demo-theme={ds.theme} style={{ minHeight: '100%', boxSizing: 'border-box', padding: '48px 20px 64px', background: 'var(--wv-color-surface)', color: 'var(--wv-color-on-surface)', font: 'var(--wv-type-body)' }}>
      {p.blocks.map((b, i) => {
        const key = `s${i}`;
        switch (b.k) {
          case 'h':
            return b.level === 1 ? (
              <h1 key={key} data-wv-node={key} style={{ font: 'var(--wv-type-h1)', margin: '0 0 16px' }}>
                {b.text}
              </h1>
            ) : (
              <h2 key={key} data-wv-node={key} style={{ font: 'var(--wv-type-h2)', margin: '0 0 16px' }}>
                {b.text}
              </h2>
            );
          case 'p':
            return (
              <div key={key} data-wv-node={key}>
                {Array.from({ length: b.repeat ?? 1 }, (_, j) => (
                  <p key={j} data-wv-node={`${key}/s${j}`} style={{ margin: '0 0 16px' }}>
                    {b.text} ({j + 1})
                  </p>
                ))}
              </div>
            );
          case 'carousel':
            return (
              <div key={key} data-wv-node={key} data-wv-gesture="x" data-testid="carousel" style={{ display: 'flex', gap: 12, overflowX: 'auto', overscrollBehaviorX: 'contain', padding: '8px 0 16px', scrollSnapType: 'x mandatory' }}>
                {Array.from({ length: b.items }, (_, j) => (
                  <div key={j} style={{ flex: '0 0 70%', height: 180, borderRadius: 'var(--wv-radius-md)', background: j % 2 ? 'var(--wv-color-primary)' : 'var(--wv-color-accent)', color: 'var(--wv-color-on-primary)', display: 'grid', placeItems: 'center', scrollSnapAlign: 'start', font: 'var(--wv-type-h3)' }}>
                    Card {j + 1}
                  </div>
                ))}
              </div>
            );
          case 'input':
            return (
              <label key={key} data-wv-node={key} style={{ display: 'grid', gap: 8, marginTop: 16 }}>
                <span style={{ font: 'var(--wv-type-label)' }}>{b.label}</span>
                <input data-testid="name-input" style={{ font: 'var(--wv-type-body)', padding: 12, borderRadius: 'var(--wv-radius-sm)', border: '1px solid var(--wv-color-outline)', background: 'var(--wv-color-surface-raised)', color: 'var(--wv-color-on-surface-raised)' }} />
              </label>
            );
          case 'nested':
            return (
              <div key={key} data-wv-node={key} data-testid="nested" style={{ height: 220, overflowY: 'auto', overscrollBehavior: 'contain', border: '1px solid var(--wv-color-outline)', borderRadius: 'var(--wv-radius-sm)', padding: 12, margin: '16px 0', background: 'var(--wv-color-surface-alt)' }}>
                {Array.from({ length: b.lines }, (_, j) => (
                  <div key={j} style={{ padding: '4px 0' }}>
                    Nested line {j + 1}
                  </div>
                ))}
              </div>
            );
          case 'spacer':
            return <div key={key} style={{ height: `${b.vh}cqh` }} />;
        }
      })}
    </div>
  );
}

function useStage(): { w: number; h: number } {
  const [s, set] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = () => set({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return s;
}

function App(): ReactNode {
  const stage = useStage();
  const canvas = computeCanvas({ stageWidth: stage.w, stageHeight: stage.h, feedSiteBar: false });
  const handle = useRef<ViewportHandle | null>(null);
  const feedIndex = useRef(0);
  const [current, setCurrent] = useState<DemoSite>(SITES[0]!);
  const byId = useMemo(() => new Map(SITES.map((s) => [s.site.siteId, s])), []);
  const css = useMemo(() => SITES.map((s) => themeCss(s.theme)).join('\n'), []);
  const backdrop = ambientBackdrop((resolveTheme(current.theme).wir.tokens['color.surface'] as { hex: string }).hex);

  useEffect(() => {
    window.__wv.handle = handle.current;
  });

  if (params.get('route') === 'other') {
    return (
      <main style={{ padding: 24 }}>
        <h1>Another page</h1>
        <a href="?mode=standalone">Back to the site</a>
      </main>
    );
  }

  const renderPage = (page: PageKeyRef) => <PageView ds={byId.get(page.siteId)!} page={page} />;

  return (
    <div data-testid="stage" style={{ position: 'fixed', inset: 0, background: canvas.presentation === 'column' ? backdrop.css : undefined }}>
      <style>{css}</style>
      <div data-testid="canvas" style={{ position: 'absolute', top: 0, left: canvas.left, width: canvas.width, height: canvas.height }}>
        <ViewportHost
          mode={mode}
          site={SITES[0]!.site}
          {...(params.get('page') ? { initialPageId: params.get('page')! } : {})}
          renderPage={renderPage}
          handleRef={handle}
          locale={params.get('lang') ?? 'en'}
          {...(reduced !== undefined ? { reducedMotion: reduced } : {})}
          wheelPaging={params.get('wheel') === '1'}
          hasPrevSite={false}
          hasNextSite
          onSignal={(s) => window.__wv.signals.push(s)}
          onPageChange={(info) => {
            window.__wv.changes.push(info);
            const ds = byId.get(info.site.siteId);
            if (ds && ds !== current) setCurrent(ds);
            if (mode === 'standalone' && info.pageId) {
              const u = new URL(location.href);
              u.searchParams.set('page', info.pageId);
              history.replaceState(null, '', u); // V-6.8: Back leaves the site, not the page
            }
          }}
          onRequestNextSite={() =>
            new Promise((res) =>
              setTimeout(() => {
                feedIndex.current++;
                const ds = SITES[feedIndex.current];
                res(ds ? ds.site : null);
              }, window.__wv.nextSiteDelayMs),
            )
          }
          onRequestPrevSite={async () => {
            if (feedIndex.current === 0) return null;
            feedIndex.current--;
            return { site: SITES[feedIndex.current]!.site };
          }}
          onOpenInFeed={(id) => window.__wv.actions.push(`openInFeed:${id}`)}
          onEndCardAction={(a, s) => window.__wv.actions.push(`${a}:${s.siteId}`)}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
