/**
 * A SiteSession is one mounted site: its verified runtime instance (A02), its PlatformHost (one per site, so every
 * runtime sees its own SiteContext), the EngineSite for the viewport and a change feed for viewer / page updates.
 * Created synchronously from the bundle bytes, so the server render and the hydration pass produce the same tree.
 */
import { createRuntime, type WebsterRuntime } from '@webster/runtime';
import { webSupportsComponent } from '@webster/renderer-web';
import type { ApiPlatformHost } from '@webster/sdk/platform-host';
import type { EngineSite } from '@webster/viewport/web';
import type { HostChange, PageTarget, PlatformResult, SiteContext, Viewer, ViewerAppearance, ViewportMode } from '@webster/wir';
import { engineSiteOf, initialPageKey, siteContextOf, viewerOf, type Me, type PublicSite, type RenderEnv, type Story } from './model';
import type { PlatformHostFactory } from './useWebPlatformHost';
import { browserApi } from '@/lib/api/browser';
import { SOCIAL_ACTIONS, createPlayerSocial, type PlayerSocial } from './social';

export interface SessionEnv extends RenderEnv {
  /** Primary WEBSTER origin (URL policy, share URLs): the same on the server and the client. */
  origin: string;
}

export interface SiteSession {
  readonly site: PublicSite;
  readonly story: Story | null;
  readonly rt: WebsterRuntime;
  readonly host: ApiPlatformHost;
  readonly engine: EngineSite;
  readonly buildId: string;
  /** Engagement data shown by ReactionBar / CommentsWidget / GuestbookWidget (runtime SocialSource, ADR-0402). */
  readonly social: PlayerSocial;
  /** Current page (kept in the SiteContext). */
  setPage(pageKey: string): void;
  /** Real viewer data after mount (appearance, time zone, data saver). */
  setViewer(patch: { appearance?: ViewerAppearance; timeZone?: string; me?: Me | null; dataSaver?: boolean }): void;
  context(): SiteContext;
  /** The viewport handle's navigate, wired once the host is mounted. */
  bindNavigate(fn: ((t: PageTarget) => PlatformResult<{ pageId: string; pageIndex: number }>) | null): void;
  suspend(): void;
  resume(): void;
  dispose(): void;
  readonly disposed: boolean;
}

export interface SessionInit {
  site: PublicSite;
  story?: Story | null;
  bytes: Uint8Array;
  mode: Exclude<ViewportMode, 'preview'>;
  me: Me | null;
  env: SessionEnv;
  appearance?: ViewerAppearance;
  initialPageSlug?: string | null;
  factory: PlatformHostFactory;
  reportDiagnostic?: (d: unknown) => void;
  /** A previous `rt.snapshot()` of the same build (Feed bundle cache, viewport.md V-10.5). */
  snapshot?: string | null;
}

const raf: ((cb: () => void) => void) | undefined =
  typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function' ? (cb) => void window.requestAnimationFrame(cb) : undefined;

export function createSiteSession(init: SessionInit): SiteSession {
  const { site, mode, env } = init;
  const story = init.story ?? null;
  const build = story?.build ?? site.build;
  let ctx = siteContextOf(site, mode, initialPageKey(site, init.initialPageSlug), story);
  let me = init.me;
  let extras: Partial<Viewer> = {};
  let appearance = init.appearance;
  let viewer = viewerOf(me, site, env, appearance, extras);
  const listeners = new Set<(c: HostChange) => void>();
  let navigate: ((t: PageTarget) => PlatformResult<{ pageId: string; pageIndex: number }>) | null = null;
  let disposed = false;

  const social = createPlayerSocial(site, typeof window !== 'undefined' ? browserApi : null);
  const baseHost = init.factory({
    getSiteContext: () => ctx,
    getViewer: () => viewer,
    getPublicSite: () => site,
    ownerName: () => site.owner.display_name,
    navigatePage: async (t) => (navigate ? navigate(t) : { ok: false, code: 'not_supported', message: 'Not available here.' }),
    reportDiagnostic: (d) => init.reportDiagnostic?.(d),
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    origin: env.origin,
  });
  // Social actions refresh the counts the widgets show (the runtime keeps the optimistic UI state meanwhile).
  const host: ApiPlatformHost = {
    ...baseHost,
    invoke: async (action, args, c) => {
      const r = await baseHost.invoke(action, args, c);
      if (r.ok && SOCIAL_ACTIONS.has(action)) social.refresh();
      return r;
    },
  };

  const rt = createRuntime({
    bundle: init.bytes,
    host,
    expect: { contentHash: build.integrity, siteId: site.id, buildId: build.build_id },
    mode,
    websterOrigins: [env.origin],
    supportsComponent: webSupportsComponent,
    social,
    ...(init.snapshot ? { snapshot: init.snapshot } : {}),
    ...(raf ? { scheduleFrame: raf } : {}),
  });
  const engine = engineSiteOf(site, rt, build.build_id);
  const emit = (c: HostChange) => {
    for (const l of listeners) {
      try {
        l(c);
      } catch {
        /* a listener never breaks the host */
      }
    }
  };

  return {
    site,
    story,
    rt,
    host,
    engine,
    buildId: build.build_id,
    social,
    setPage(pageKey) {
      if (pageKey === ctx.pageId) return;
      ctx = siteContextOf(site, mode, pageKey, story);
      emit({ kind: 'site', site: ctx });
    },
    setViewer(patch) {
      if (patch.me !== undefined) me = patch.me;
      if (patch.appearance) appearance = patch.appearance;
      if (patch.timeZone) extras = { ...extras, timeZone: patch.timeZone };
      if (patch.dataSaver !== undefined) extras = { ...extras, dataSaver: patch.dataSaver };
      viewer = viewerOf(me, site, env, appearance, extras);
      emit({ kind: 'viewer', viewer });
    },
    context: () => ctx,
    bindNavigate(fn) {
      navigate = fn;
    },
    suspend() {
      if (rt.status === 'ready') rt.suspend();
    },
    resume() {
      if (rt.status === 'suspended') rt.resume();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      try {
        rt.dispose();
      } catch {
        /* already disposed */
      }
      social.dispose();
      host.dispose();
    },
    get disposed() {
      return disposed;
    },
  };
}

/** The viewer's actual appearance (media queries), applied after hydration. */
export function browserAppearance(): ViewerAppearance {
  const mq = (q: string) => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(q).matches;
  const forced = document.documentElement.dataset.theme;
  return {
    colorScheme: forced === 'dark' || forced === 'light' ? forced : mq('(prefers-color-scheme: dark)') ? 'dark' : 'light',
    highContrast: mq('(prefers-contrast: more)'),
    forcedColors: mq('(forced-colors: active)'),
    reducedMotion: mq('(prefers-reduced-motion: reduce)'),
    reducedTransparency: mq('(prefers-reduced-transparency: reduce)'),
    textScale: 1,
  };
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Fetch a bundle same-origin (cookie auth through the /v1 rewrite; getSiteBundle re-checks access). */
export async function fetchBundle(siteId: string, buildId: string, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(`/v1/sites/${encodeURIComponent(siteId)}/builds/${encodeURIComponent(buildId)}/bundle`, {
    credentials: 'include',
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw Object.assign(new Error(`bundle ${res.status}`), { status: res.status });
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Dispose a session after the current task unless it is re-claimed first (React StrictMode runs effect cleanups and
 * re-mounts with the same memoised value in development).
 */
const pendingDispose = new WeakMap<SiteSession, ReturnType<typeof setTimeout>>();
export function scheduleDispose(s: SiteSession): void {
  pendingDispose.set(s, setTimeout(() => s.dispose(), 0));
}
export function claim(s: SiteSession): void {
  const t = pendingDispose.get(s);
  if (t) clearTimeout(t);
  pendingDispose.delete(s);
}
