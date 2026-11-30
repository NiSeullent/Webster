/**
 * Player model helpers shared by the server (SSR first paint) and the client player: viewer / site-context
 * construction, the EngineSite the viewport needs (viewport.md), and bundle transport.
 */
import type { Schema } from '@webster/sdk';
import type { EngineSite, EnginePage } from '@webster/viewport/web';
import type { SiteContext, Viewer, ViewerAppearance, ViewportMode } from '@webster/wir';
import type { WebsterRuntime } from '@webster/runtime';

export type PublicSite = Schema<'PublicSite'>;
export type Story = Schema<'Story'>;
export type BundleRef = Schema<'BundleRef'>;
export type Me = Schema<'Me'>;

/** Appearance used for the server render and the hydration pass (the real one is applied after mount). */
export const SSR_APPEARANCE: ViewerAppearance = {
  colorScheme: 'light',
  highContrast: false,
  forcedColors: false,
  reducedMotion: false,
  reducedTransparency: false,
  textScale: 1,
};

/** Stable environment of the first render (server and hydration): locale from Accept-Language, UTC. */
export interface RenderEnv {
  locale: string;
  timeZone: string;
}

export function viewerOf(me: Me | null, site: PublicSite | null, env: RenderEnv, appearance: ViewerAppearance = SSR_APPEARANCE, extras: Partial<Viewer> = {}): Viewer {
  const ownerId = site?.owner.id ?? null;
  return {
    authenticated: Boolean(me),
    userId: me?.id ?? null,
    handle: me?.handle ?? null,
    displayName: me?.display_name ?? null,
    isOwner: Boolean(me && ownerId && me.id === ownerId),
    relation: me && site?.viewer ? { following: site.viewer.following_owner, followedBy: false, friends: false } : null,
    locale: env.locale || 'en',
    timeZone: env.timeZone || 'UTC',
    appearance,
    dataSaver: false,
    // The viewer's "Single-key shortcuts" preference (Settings → Appearance, src/player/preferences.tsx) arrives in
    // `extras` once known on the client; on by default (WCAG 2.1.4 lets the user turn j/k off, A3.12).
    singleKeyShortcuts: extras.singleKeyShortcuts ?? true,
    ...extras,
  };
}

export function siteContextOf(site: PublicSite, mode: Exclude<ViewportMode, 'preview'>, pageKey: string, story: Story | null): SiteContext {
  const linear = site.pages.filter((p) => !p.hidden);
  const idx = Math.max(0, site.pages.findIndex((p) => p.key === pageKey));
  return {
    siteId: site.id,
    pageId: pageKey,
    buildId: (story?.build ?? site.build).build_id,
    ownerId: site.owner.id,
    kind: site.kind,
    mode,
    visibility: site.visibility,
    pageIndex: idx,
    pageCount: linear.length || site.pages.length,
    storyId: story?.id ?? site.story?.story_id ?? null,
    shareUrl: story ? story.share_url : site.share_url,
  };
}

/** EngineSite from the runtime's page table (authored order, WIR options) merged with the API page index. */
export function engineSiteOf(site: PublicSite, rt: WebsterRuntime, buildId: string): EngineSite {
  const keys = rt.status === 'failed' ? [] : [...rt.pageIds];
  const pages: EnginePage[] = [];
  for (const key of keys) {
    const info = rt.pageInfo(key);
    const api = site.pages.find((p) => p.key === key);
    const page: { -readonly [K in keyof EnginePage]: EnginePage[K] } = {
      id: key,
      title: info?.title || api?.title || key,
      hidden: info?.hidden ?? api?.hidden ?? false,
      slug: api?.slug ?? info?.slug ?? key,
    };
    const tr = info?.transition;
    if (tr === 'none' || tr === 'slide' || tr === 'fade' || tr === 'zoom' || tr === 'auto') page.transition = tr;
    pages.push(page);
  }
  if (pages.length === 0) {
    // Failed bundle: one surface that shows the runtime's site error card (R-3.10).
    pages.push({ id: site.pages[0]?.key ?? 'home', title: site.title, slug: site.pages[0]?.slug ?? 'home' });
  }
  return { siteId: site.id, buildId, title: site.title, ownerName: site.owner.display_name, pages };
}

/** Page key of a deep-linked slug (null/unknown → first linear page). */
export function initialPageKey(site: PublicSite, slug: string | null | undefined): string {
  const bySlug = slug ? site.pages.find((p) => p.slug === slug) : undefined;
  return (bySlug ?? site.pages.find((p) => !p.hidden) ?? site.pages[0])?.key ?? 'home';
}

export function pageSlugOf(site: PublicSite, key: string): string | null {
  return site.pages.find((p) => p.key === key)?.slug ?? null;
}

/** Relative path of an absolute API URL (bundle_url is absolute on the public origin; the browser fetches same-origin). */
export function localApiPath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

export function bytesToBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return typeof btoa === 'function' ? btoa(s) : Buffer.from(b).toString('base64');
}

export function base64ToBytes(s: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(s, 'base64'));
}

/** Largest bundle inlined into the SSR payload (bigger ones are fetched by the client). */
export const INLINE_BUNDLE_MAX = 1024 * 1024;
