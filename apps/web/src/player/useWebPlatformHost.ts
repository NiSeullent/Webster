'use client';
/**
 * The web app's PlatformHost: `createApiPlatformHost` (@webster/sdk/platform-host, runtime.md §7.6) wired to the web
 * service UI. `usePlatformHostFactory()` returns a factory so the Feed player can build one host per mounted site
 * (each runtime needs its own SiteContext); `useWebPlatformHost(options)` is the single-site convenience hook.
 *
 * `share` opens the WEBSTER share sheet (copy link, QR code, send in a message, Web Share API) — HostDialogs.share.
 */
import { useRouter } from 'next/navigation';
import { useCallback, useMemo, useRef } from 'react';
import { createApiPlatformHost, type ApiPlatformHost, type ApiPlatformHostOptions, type NavigationTarget, type PlatformHostUi } from '@webster/sdk/platform-host';
import { useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useSession } from '@/lib/session';
import { useHostDialogs, type ShareRequest } from './HostDialogs';

export type WebPlatformHostOptions = Pick<ApiPlatformHostOptions, 'getSiteContext' | 'getViewer' | 'getPublicSite' | 'navigatePage' | 'reportDiagnostic' | 'previewAssetUrl' | 'subscribe'> & {
  /** Owner display name for toast attribution (design.md D-14.4). */
  ownerName?: () => string | undefined;
  /** Primary WEBSTER origin; pass the server's public origin so SSR and hydration build identical URLs. */
  origin?: string;
};

export function pathOf(t: NavigationTarget): string {
  switch (t.kind) {
    case 'site':
      return `/s/${t.siteId}${t.pageSlug ? `/${t.pageSlug}` : ''}`;
    case 'profile':
      return `/u/${t.userId}`;
    case 'story':
      return `/st/${t.storyId}`;
    case 'path':
      return t.path.startsWith('/') ? t.path : '/';
  }
}

/** Share target (for short links and DM shares) of a canonical WEBSTER URL. */
export function shareTargetOf(url: string, pages: ReadonlyArray<{ id: string; slug: string }> | undefined): ShareRequest['target'] {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const site = /^\/s\/(sit_[0-9A-Z]{26})(?:\/([a-z0-9-]+))?\/?$/.exec(path);
  if (site) {
    if (site[2]) {
      const page = pages?.find((p) => p.slug === site[2]);
      return page ? { type: 'page', id: page.id } : { type: 'site', id: site[1]! };
    }
    return { type: 'site', id: site[1]! };
  }
  const story = /^\/st\/(sto_[0-9A-Z]{26})\/?$/.exec(path);
  if (story) return { type: 'story', id: story[1]! };
  const user = /^\/u\/(usr_[0-9A-Z]{26})\/?$/.exec(path);
  if (user) return { type: 'profile', id: user[1]! };
  return null;
}

export type PlatformHostFactory = (options: WebPlatformHostOptions) => ApiPlatformHost;

export function usePlatformHostFactory(): PlatformHostFactory {
  const router = useRouter();
  const toast = useToast();
  const dialogs = useHostDialogs();
  const { viewer } = useSession();
  const signedIn = useRef(Boolean(viewer));
  signedIn.current = Boolean(viewer);

  return useCallback(
    (options: WebPlatformHostOptions) => {
      const opts = options;
      const origin = opts.origin ?? (typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
      const ui: PlatformHostUi = {
        async requestSignIn(action) {
          const go = await dialogs.confirm({ title: 'Sign in to continue', body: `Sign in to WEBSTER to use ${action.replace('webster.', '').replace('.', ' ')}.`, confirmLabel: 'Sign in' });
          if (go) router.push(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
          return false; // the action resumes after the round trip through /login (intent), not in place
        },
        share: ({ url, title, text }) => dialogs.share({ url, title, text, target: shareTargetOf(url, opts.getPublicSite()?.pages) }),
        copyText: (text) => navigator.clipboard.writeText(text),
        showToast: ({ message, tone, durationMs }) => toast({ message, tone, durationMs, source: opts.ownerName?.() }),
        confirmExternalUrl: (info) => dialogs.confirmExternalUrl(info),
        openExternal: (url) => void window.open(url, '_blank', 'noopener,noreferrer'),
        navigate: (t) => router.push(pathOf(t)),
        openHandoff: (url) => void window.open(url, '_blank', 'noopener'),
        openCommentSheet: (r) => router.push(`/engage/comments?target_type=${r.target_type}&target_id=${encodeURIComponent(r.target_id)}`),
        openGuestbookSheet: (r) => router.push(`/guestbook/${r.guestbook.id}`),
        openDmComposer: (r) => router.push(`/messages/new?user=${encodeURIComponent(r.userId)}${r.draft ? `&draft=${encodeURIComponent(r.draft)}` : ''}`),
        pickCollection: () => dialogs.pickCollection(),
        confirmBooking: (r) => dialogs.confirmBooking(r),
        async confirmCheckout() {
          return (await dialogs.confirm({ title: 'Check out', body: 'Place an order for the items in your cart?', confirmLabel: 'Place order' })) ? {} : null;
        },
        handlePaymentRedirect: (url) => {
          if (/^https:\/\//.test(url)) window.location.assign(url);
        },
      };
      const hostOpts: ApiPlatformHostOptions = {
        api: browserApi(),
        ui,
        getSiteContext: () => opts.getSiteContext(),
        getViewer: () => opts.getViewer(),
        getPublicSite: () => opts.getPublicSite(),
        isAuthenticated: () => signedIn.current,
        primaryOrigin: origin,
        // Same-origin relative media URLs (`/v1/media/…` through the rewrite): identical on the server and the client.
        mediaOrigin: '',
        navigatePage: (t) => (opts.navigatePage ? opts.navigatePage(t) : Promise.resolve({ ok: false, code: 'not_supported', message: 'Not available here.' })),
        reportDiagnostic: (d) => opts.reportDiagnostic?.(d),
        previewAssetUrl: (ref, o) => opts.previewAssetUrl?.(ref, o) ?? '',
      };
      if (opts.subscribe) hostOpts.subscribe = opts.subscribe;
      return createApiPlatformHost(hostOpts);
    },
    [router, toast, dialogs],
  );
}

export function useWebPlatformHost(options: WebPlatformHostOptions): ApiPlatformHost {
  const factory = usePlatformHostFactory();
  const opts = useRef(options);
  opts.current = options;
  return useMemo(
    () =>
      factory({
        getSiteContext: () => opts.current.getSiteContext(),
        getViewer: () => opts.current.getViewer(),
        getPublicSite: () => opts.current.getPublicSite(),
        navigatePage: (t) => (opts.current.navigatePage ? opts.current.navigatePage(t) : Promise.resolve({ ok: false, code: 'not_supported', message: 'Not available here.' })),
        reportDiagnostic: (d) => opts.current.reportDiagnostic?.(d),
        previewAssetUrl: (ref, o) => opts.current.previewAssetUrl?.(ref, o) ?? '',
        ownerName: () => opts.current.ownerName?.(),
      }),
    [factory],
  );
}
