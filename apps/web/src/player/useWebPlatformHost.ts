'use client';
/**
 * The web app's PlatformHost: `createApiPlatformHost` (@webster/sdk/platform-host, runtime.md §7.6) wired to the web
 * service UI. Agent 08b's player calls this hook and passes the result to the runtime.
 *
 * ```tsx
 * const host = useWebPlatformHost({ getSiteContext, getViewer, getPublicSite, navigatePage });
 * ```
 */
import { useRouter } from 'next/navigation';
import { useMemo, useRef } from 'react';
import { createApiPlatformHost, type ApiPlatformHost, type ApiPlatformHostOptions, type NavigationTarget, type PlatformHostUi } from '@webster/sdk/platform-host';
import { useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useSession } from '@/lib/session';
import { useHostDialogs } from './HostDialogs';

export type WebPlatformHostOptions = Pick<ApiPlatformHostOptions, 'getSiteContext' | 'getViewer' | 'getPublicSite' | 'navigatePage' | 'reportDiagnostic' | 'previewAssetUrl' | 'subscribe'> & {
  /** Owner display name for toast attribution (design.md D-14.4). */
  ownerName?: () => string | undefined;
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

export function useWebPlatformHost(options: WebPlatformHostOptions): ApiPlatformHost {
  const router = useRouter();
  const toast = useToast();
  const dialogs = useHostDialogs();
  const { viewer } = useSession();
  const opts = useRef(options);
  opts.current = options;
  const signedIn = useRef(Boolean(viewer));
  signedIn.current = Boolean(viewer);

  return useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    const ui: PlatformHostUi = {
      async requestSignIn(action) {
        const go = await dialogs.confirm({ title: 'Sign in to continue', body: `Sign in to WEBSTER to use ${action.replace('webster.', '').replace('.', ' ')}.`, confirmLabel: 'Sign in' });
        if (go) router.push(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
        return false; // the action resumes after the round trip through /login (intent), not in place
      },
      async share({ url, title, text }) {
        if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
          try {
            await navigator.share({ url, ...(title ? { title } : {}), ...(text ? { text } : {}) });
            return true;
          } catch (e) {
            if ((e as { name?: string })?.name === 'AbortError') return false;
          }
        }
        await navigator.clipboard.writeText(url);
        toast({ message: 'Link copied', tone: 'success' });
        return true;
      },
      copyText: (text) => navigator.clipboard.writeText(text),
      showToast: ({ message, tone, durationMs }) => toast({ message, tone, durationMs, source: opts.current.ownerName?.() }),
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
    return createApiPlatformHost({
      api: browserApi(),
      ui,
      getSiteContext: () => opts.current.getSiteContext(),
      getViewer: () => opts.current.getViewer(),
      getPublicSite: () => opts.current.getPublicSite(),
      isAuthenticated: () => signedIn.current,
      primaryOrigin: origin,
      mediaOrigin: origin,
      navigatePage: (t) => (opts.current.navigatePage ? opts.current.navigatePage(t) : Promise.resolve({ ok: false, code: 'not_supported', message: 'Not available here.' })),
      reportDiagnostic: (d) => opts.current.reportDiagnostic?.(d),
      previewAssetUrl: (ref, o) => opts.current.previewAssetUrl?.(ref, o) ?? '',
    });
  }, [router, toast, dialogs]);
}
