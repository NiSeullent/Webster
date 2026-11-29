/**
 * Mobile PlatformHost (runtime.md §7.6) and site sessions: `createApiPlatformHost` with React Native UI callbacks —
 * the share sheet (native `Share` API, copy link via expo-clipboard, QR code), toasts, the link-safety interstitial
 * (Alert), external links through expo-web-browser, navigation through expo-router.
 */
import { Alert, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as WebBrowser from 'expo-web-browser';
import { router } from 'expo-router';
import { createRuntime, type WebsterRuntime } from '@webster/runtime';
import { nativeSupportsComponent } from '@webster/renderer-native';
import { createApiPlatformHost, navigationPath, type ApiPlatformHost, type NavigationTarget, type PlatformHostUi } from '@webster/sdk/platform-host';
import type { Schema } from '@webster/sdk';
import type { EngineSite, EnginePage } from '@webster/viewport/native';
import type { HostChange, PageTarget, PlatformResult, SiteContext, Viewer, ViewportMode } from '@webster/wir';
import { api, tokenStore } from '@/lib/api';
import { API_ORIGIN, PUBLIC_ORIGIN } from '@/lib/config';
import { commentsRoute } from '@/features/comments/route';
import { collectionPicker, pickerRoute } from '@/features/collections/picker';
import { dmComposeRoute } from '@/features/dm-model';

export type PublicSite = Schema<'PublicSite'>;
export type Story = Schema<'Story'>;
export type Me = Schema<'Me'>;

/** What the share sheet needs (src/player/ShareSheet.tsx); set by the mounted provider. */
export interface ShareRequest {
  url: string;
  title?: string;
  target: { type: 'site' | 'page' | 'story' | 'profile'; id: string } | null;
}
let shareSheet: ((r: ShareRequest) => Promise<boolean>) | null = null;
export function setShareSheet(fn: ((r: ShareRequest) => Promise<boolean>) | null): void {
  shareSheet = fn;
}

/** Native share sheet (iOS/Android `Share`), the fallback when no in-app sheet is mounted. */
export async function nativeShare(url: string, title?: string): Promise<boolean> {
  const r = await Share.share({ url, message: title ? `${title} ${url}` : url, ...(title ? { title } : {}) });
  return r.action === Share.sharedAction;
}

/** In-app path of a navigation target; never protocol-relative (A10 S2, ADR-0831: `navigationPath`). */
export function pathOf(t: NavigationTarget): string {
  return navigationPath(t);
}

function targetOf(url: string, site: PublicSite | null): ShareRequest['target'] {
  const m = /\/s\/(sit_[0-9A-Z]{26})(?:\/([a-z0-9-]+))?\/?$/.exec(url);
  if (m) {
    const page = m[2] ? site?.pages.find((p) => p.slug === m[2]) : undefined;
    return page ? { type: 'page', id: page.id } : { type: 'site', id: m[1]! };
  }
  const st = /\/st\/(sto_[0-9A-Z]{26})\/?$/.exec(url);
  return st ? { type: 'story', id: st[1]! } : null;
}

function ui(site: () => PublicSite | null, toast: (m: string) => void): PlatformHostUi {
  return {
    async requestSignIn() {
      router.push('/login');
      return false;
    },
    share: ({ url, title }) => (shareSheet ? shareSheet({ url, ...(title ? { title } : {}), target: targetOf(url, site()) }) : nativeShare(url, title)),
    copyText: async (text) => {
      await Clipboard.setStringAsync(text);
    },
    showToast: ({ message }) => toast(message),
    confirmExternalUrl: (info) =>
      new Promise((resolve) =>
        Alert.alert('You’re leaving WEBSTER', `${info.registrableDomain || info.scheme}\n${info.url}${info.insecure ? '\n\nNot secure: this page doesn’t use HTTPS.' : ''}`, [
          { text: '취소 / Cancel', style: 'cancel', onPress: () => resolve(false) },
          { text: '계속 / Continue', onPress: () => resolve(true) },
        ]),
      ),
    openExternal: async (url) => {
      await WebBrowser.openBrowserAsync(url);
    },
    navigate: (t) => router.push(pathOf(t) as never),
    openHandoff: async (url) => {
      await WebBrowser.openBrowserAsync(url);
    },
    // webster.comment.open → the comments screen (listComments / replies / create / edit / delete / pin).
    openCommentSheet: (r) => router.push(commentsRoute({ target_type: r.target_type, target_id: r.target_id, site: r.site.siteId, highlight: r.highlight?.id ?? null }) as never),
    // webster.guestbook.open: the SDK resolved the guestbook (getUserGuestbook for profile sites, getSiteGuestbook otherwise).
    openGuestbookSheet: (r) => router.push(`/guestbook/${r.guestbook.id}` as never),
    openDmComposer: (r) => router.push(dmComposeRoute(r.userId, r.draft) as never),
    // webster.collection.add without a collectionId: the picker screen resolves the chosen col_ id (or null).
    pickCollection: (r) => {
      const { token, promise } = collectionPicker.begin();
      router.push(pickerRoute(r, token) as never);
      return promise;
    },
    confirmBooking: async () => null,
    confirmCheckout: async () => null,
  };
}

function viewerOf(me: Me | null, site: PublicSite): Viewer {
  return {
    authenticated: Boolean(me),
    userId: me?.id ?? null,
    handle: me?.handle ?? null,
    displayName: me?.display_name ?? null,
    isOwner: Boolean(me && me.id === site.owner.id),
    relation: me && site.viewer ? { following: site.viewer.following_owner, followedBy: false, friends: false } : null,
    locale: me?.locale ?? 'en',
    timeZone: me?.timezone ?? 'UTC',
    appearance: { colorScheme: 'light', highContrast: false, forcedColors: false, reducedMotion: false, reducedTransparency: false, textScale: 1 },
    dataSaver: false,
    singleKeyShortcuts: false,
  };
}

function contextOf(site: PublicSite, mode: Exclude<ViewportMode, 'preview'>, pageKey: string, story: Story | null): SiteContext {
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
    pageCount: site.pages.filter((p) => !p.hidden).length || site.pages.length,
    storyId: story?.id ?? site.story?.story_id ?? null,
    shareUrl: story ? story.share_url : site.share_url,
  };
}

export interface SiteSession {
  site: PublicSite;
  story: Story | null;
  rt: WebsterRuntime;
  host: ApiPlatformHost;
  engine: EngineSite;
  context(): SiteContext;
  setPage(key: string): void;
  setMe(me: Me | null): void;
  bindNavigate(fn: ((t: PageTarget) => PlatformResult<{ pageId: string; pageIndex: number }>) | null): void;
  dispose(): void;
}

/** GET the bundle with the bearer token (getSiteBundle applies the same access check as getPublicSite). */
export async function fetchBundle(siteId: string, buildId: string): Promise<Uint8Array> {
  const token = await tokenStore.get();
  const res = await fetch(`${API_ORIGIN}/v1/sites/${siteId}/builds/${buildId}/bundle`, token ? { headers: { authorization: `Bearer ${token}` } } : {});
  if (!res.ok) throw Object.assign(new Error(`bundle ${res.status}`), { status: res.status });
  return new Uint8Array(await res.arrayBuffer());
}

export function createSiteSession(opts: {
  site: PublicSite;
  story?: Story | null;
  bytes: Uint8Array;
  mode: Exclude<ViewportMode, 'preview'>;
  me: Me | null;
  initialPageSlug?: string | null;
  toast: (m: string) => void;
}): SiteSession {
  const { site, mode } = opts;
  const story = opts.story ?? null;
  const build = story?.build ?? site.build;
  const first = (opts.initialPageSlug ? site.pages.find((p) => p.slug === opts.initialPageSlug) : undefined) ?? site.pages.find((p) => !p.hidden) ?? site.pages[0];
  let ctx = contextOf(site, mode, first?.key ?? 'home', story);
  let viewer = viewerOf(opts.me, site);
  let navigate: ((t: PageTarget) => PlatformResult<{ pageId: string; pageIndex: number }>) | null = null;
  const listeners = new Set<(c: HostChange) => void>();
  const host = createApiPlatformHost({
    api,
    ui: ui(() => site, opts.toast),
    getSiteContext: () => ctx,
    getViewer: () => viewer,
    getPublicSite: () => site,
    isAuthenticated: () => viewer.authenticated,
    primaryOrigin: PUBLIC_ORIGIN,
    mediaOrigin: API_ORIGIN,
    navigatePage: async (t) => (navigate ? navigate(t) : { ok: false, code: 'not_supported', message: 'Not available here.' }),
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  });
  const rt = createRuntime({
    bundle: opts.bytes,
    host,
    expect: { contentHash: build.integrity, siteId: site.id, buildId: build.build_id },
    mode,
    websterOrigins: [PUBLIC_ORIGIN],
    supportsComponent: nativeSupportsComponent,
    scheduleFrame: (cb) => void requestAnimationFrame(cb),
  });
  const pages: EnginePage[] =
    rt.status === 'failed'
      ? [{ id: first?.key ?? 'home', title: site.title }]
      : rt.pageIds.map((key) => {
          const info = rt.pageInfo(key);
          const p = site.pages.find((x) => x.key === key);
          return { id: key, title: info?.title || p?.title || key, hidden: info?.hidden ?? p?.hidden ?? false, slug: p?.slug ?? key };
        });
  const engine: EngineSite = { siteId: site.id, buildId: build.build_id, title: site.title, ownerName: site.owner.display_name, pages };
  const emit = (c: HostChange) => listeners.forEach((l) => l(c));
  return {
    site,
    story,
    rt,
    host,
    engine,
    context: () => ctx,
    setPage(key) {
      if (key === ctx.pageId) return;
      ctx = contextOf(site, mode, key, story);
      emit({ kind: 'site', site: ctx });
    },
    setMe(me) {
      viewer = viewerOf(me, site);
      emit({ kind: 'viewer', viewer });
    },
    bindNavigate(fn) {
      navigate = fn;
    },
    dispose() {
      listeners.clear();
      try {
        rt.dispose();
      } catch {
        /* disposed */
      }
      host.dispose();
    },
  };
}
