'use client';
/**
 * Standalone / Embed site player (viewport.md §6.2, §6.4): one site, never leaves it. The bundle bytes arrive with
 * the server render (src/player/ssr.ts), so the runtime is created synchronously and the first paint is real page
 * HTML; the client hydrates the same tree, then applies the viewer's real appearance and time zone.
 *
 * - URL follows the page (`history.replaceState` to `/s/<siteId>/<pageSlug>`, V-6.8) — not for stories (`/st/…`).
 * - End card: Follow / Share / Replay / "Open in WEBSTER feed" (`/feed?start=<siteId>`; Embed opens a new tab).
 * - Signals are batched and uploaded (never in preview); `?intent=` hand-offs resume after a confirmation.
 * - Stories (`/st/<id>`): every story page view is recorded (recordStoryView, completed on the last page), never for
 *   the owner (storyViews.ts).
 * - Standalone: a More menu in the share-page header (Share, Report site / page / story → ReportSheet).
 */
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { WebsterCanvas, WebsterPage } from '@webster/renderer-web';
import { ViewportHost, type EndCardAction, type EndCardFollow, type PageChangeInfo, type PageKeyRef, type ViewportHandle } from '@webster/viewport/web';
import type { PlatformActionName } from '@webster/wir';
import { Button, Menu, useToast, type MenuItem } from '@/ui';
import { useSession } from '@/lib/session';
import { ReportSheet } from '@/features/moderation/ReportSheet';
import { useHostDialogs } from './HostDialogs';
import { reportTargets, type ReportTarget } from './report';
import { createStoryViewRecorder } from './storyViews';
import { base64ToBytes, initialPageKey, pageSlugOf, type PublicSite, type Story } from './model';
import { PlayerStage, useStage } from './PlayerStage';
import { browserAppearance, browserTimeZone, claim, createSiteSession, fetchBundle, scheduleDispose, type SessionEnv, type SiteSession } from './session';
import { createSignalUploader } from './signals';
import { usePlatformHostFactory } from './useWebPlatformHost';
import s from './player.module.css';

/** `?intent=` actions that can resume with no arguments (runtime.md §7.4 hand-off). */
const RESUMABLE: Partial<Record<PlatformActionName, string>> = {
  'webster.follow': 'Follow',
  'webster.bookmark': 'Bookmark this site',
  'webster.comment.open': 'Open comments',
  'webster.guestbook.open': 'Open the guestbook',
  'webster.friend.request': 'Send a friend request',
};

export interface SitePlayerProps {
  mode: 'standalone' | 'embed';
  site: PublicSite;
  story?: Story | null;
  initialPageSlug?: string | null;
  intent?: PlatformActionName | null;
  /** Base64 bundle bytes from the server render (null: fetched by the client). */
  bundle?: string | null;
  env: SessionEnv;
  label?: string;
  wheelPaging?: boolean;
}

export function SitePlayer({ mode, site, story = null, initialPageSlug, intent, bundle, env, label, wheelPaging }: SitePlayerProps) {
  const router = useRouter();
  const toast = useToast();
  const dialogs = useHostDialogs();
  const { viewer: me } = useSession();
  const factory = usePlatformHostFactory();
  const factoryRef = useRef(factory);
  factoryRef.current = factory;
  const build = story?.build ?? site.build;
  const [bytes, setBytes] = useState<Uint8Array | null>(() => (bundle ? base64ToBytes(bundle) : null));
  const [loadError, setLoadError] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pageKey, setPageKey] = useState<string | null>(null);
  const [, setVersion] = useState(0);
  const handle = useRef<ViewportHandle | null>(null);
  const { ref: stageRef, geometry } = useStage(false);
  const [report, setReport] = useState<ReportTarget | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setActionsSlot(mode === 'standalone' ? document.getElementById('wv-player-actions') : null), [mode]);
  const storyViews = useMemo(
    () => (story && typeof window !== 'undefined' ? createStoryViewRecorder(story.id, { viewerId: me?.id ?? null, ownerId: story.owner.id }) : null),
    [story, me?.id],
  );

  const session = useMemo<SiteSession | null>(
    () =>
      bytes
        ? createSiteSession({ site, story, bytes, mode, me, env, initialPageSlug: initialPageSlug ?? null, factory: (o) => factoryRef.current(o) })
        : null,
    // The session lives as long as the build: viewer changes are pushed with setViewer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bytes, build.build_id],
  );

  const initialKey = useMemo(() => session?.context().pageId ?? null, [session]);

  // Client fallback: the server did not inline the bundle (too large / unavailable).
  useEffect(() => {
    if (bytes) return;
    const ctrl = new AbortController();
    setLoadError(null);
    fetchBundle(site.id, build.build_id, ctrl.signal)
      .then(setBytes)
      .catch((e: { status?: number; name?: string }) => {
        if (e?.name !== 'AbortError') setLoadError(e?.status ?? 0);
      });
    return () => ctrl.abort();
  }, [bytes, site.id, build.build_id, attempt]);

  useEffect(() => {
    if (!session) return;
    claim(session);
    return () => scheduleDispose(session);
  }, [session]);

  // After hydration: real appearance, time zone and session viewer; follow system changes.
  useEffect(() => {
    if (!session) return;
    const apply = () => {
      session.setViewer({ appearance: browserAppearance(), timeZone: browserTimeZone(), me });
      setVersion((v) => v + 1);
    };
    apply();
    const mqs = ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)', '(prefers-contrast: more)'].map((q) => window.matchMedia(q));
    mqs.forEach((m) => m.addEventListener('change', apply));
    return () => mqs.forEach((m) => m.removeEventListener('change', apply));
  }, [session, me]);

  // Navigation for site code (`navigate` statements → PlatformHost.navigatePage).
  useEffect(() => {
    if (!session) return;
    session.bindNavigate((t) => handle.current?.navigate(t, 'programmatic') ?? { ok: false, code: 'not_supported', message: 'Not ready.' });
    return () => session.bindNavigate(null);
  }, [session]);

  const uploader = useMemo(() => (typeof window !== 'undefined' ? createSignalUploader() : null), []);
  useEffect(() => () => uploader?.dispose(), [uploader]);

  // `?intent=<action>` from an embed hand-off: confirm, then run it once.
  const intentDone = useRef(false);
  useEffect(() => {
    if (!session || !intent || intentDone.current || mode !== 'standalone') return;
    intentDone.current = true;
    const what = RESUMABLE[intent];
    const url = new URL(window.location.href);
    url.searchParams.delete('intent');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    if (!what) return;
    void (async () => {
      const ok = await dialogs.confirm({ title: 'Continue from the embedded site', body: `${what} — ${site.title} by ${site.owner.display_name}?`, confirmLabel: what });
      if (!ok) return;
      const r = await session.host.invoke(intent, {} as never, { userGesture: true, site: session.context() });
      if (!r.ok && r.code !== 'cancelled') toast({ message: r.message, tone: 'danger' });
      else if (r.ok) toast({ message: 'Done', tone: 'success' });
    })();
  }, [session, intent, mode, dialogs, site.title, site.owner.display_name, toast]);

  const onPageChange = useCallback(
    (info: PageChangeInfo) => {
      if (!session) return;
      if (storyViews) {
        if (info.surface === 'endCard') storyViews.end();
        else if (info.pageId) {
          const linear = info.site.pages.filter((p) => !p.hidden);
          const i = linear.findIndex((p) => p.id === info.pageId);
          if (i >= 0) storyViews.page(i, linear.length);
        }
      }
      if (info.surface === 'page' && info.pageId) {
        session.setPage(info.pageId);
        setPageKey(info.pageId);
        if (mode === 'standalone' && !story) {
          const slug = pageSlugOf(site, info.pageId);
          const path = `/s/${site.id}${slug ? `/${slug}` : ''}`;
          if (window.location.pathname !== path) window.history.replaceState(window.history.state, '', path + window.location.search);
        }
      }
    },
    [session, mode, story, site, storyViews],
  );

  const renderPage = useCallback(
    (p: PageKeyRef) =>
      session ? <WebsterPage instance={session.rt} pageKey={p.pageId} inert={!p.current} {...(geometry ? { insets: geometry.insets } : {})} /> : null,
    [session, geometry],
  );

  const openInFeed = useCallback(
    (siteId: string) => {
      if (mode === 'embed') window.open(`${env.origin}/feed?start=${encodeURIComponent(siteId)}`, '_blank', 'noopener');
      else router.push(`/feed?start=${encodeURIComponent(siteId)}`);
    },
    [mode, router, env.origin],
  );

  // End card Follow button: the viewer's relation to the owner (PublicSite.viewer), updated by the action's result.
  const [following, setFollowing] = useState(site.viewer?.following_owner ?? false);
  useEffect(() => setFollowing(site.viewer?.following_owner ?? false), [site.id, site.viewer?.following_owner]);
  const endCardFollow: EndCardFollow = site.viewer?.is_owner ? 'hidden' : following ? 'following' : 'follow';
  const onEndCardAction = useCallback(
    (action: EndCardAction) => {
      if (!session) return;
      if (action === 'share') void session.host.share({ kind: 'site' });
      else
        void session.host.invoke(action === 'unfollow' ? 'webster.unfollow' : 'webster.follow', {}, { userGesture: true, site: session.context() }).then((r) => {
          if (r.ok) {
            const now = r.data?.following ?? action === 'follow';
            setFollowing(now);
            toast({ message: now ? `Following ${site.owner.display_name}` : `Unfollowed ${site.owner.display_name}`, tone: 'success' });
          } else if (r.code !== 'unauthenticated' && r.code !== 'cancelled') toast({ message: r.message, tone: 'danger' });
        });
    },
    [session, toast, site.owner.display_name],
  );

  const current = pageKey ?? initialKey ?? initialPageKey(site, initialPageSlug);
  let surface: string | null = null;
  if (session && session.rt.status !== 'failed' && current) {
    try {
      surface = session.rt.theme(current).color('surface');
    } catch {
      surface = null;
    }
  }
  const attrs = {
    'data-testid': 'site-player-slot',
    'data-mode': mode,
    'data-site-id': site.id,
    'data-build-id': build.build_id,
    'data-page': current,
    'data-story-id': story?.id ?? '',
    'data-intent': intent ?? '',
    'data-status': session ? session.rt.status : loadError !== null ? 'error' : 'loading',
  };

  const more: MenuItem[] = [
    { key: 'share', label: story ? 'Share story' : 'Share', icon: 'share', onSelect: () => void session?.host.share(story ? { kind: 'story' } : { kind: 'site' }) },
    ...(me && !site.viewer?.is_owner
      ? reportTargets(site, current, story).map((t) => ({ key: `report-${t.target.target_type}`, label: t.label, icon: 'flag' as const, danger: true, onSelect: () => setReport(t) }))
      : !me
        ? [{ key: 'sign-in', label: 'Sign in to report', icon: 'flag' as const, onSelect: () => router.push(`/login?next=${encodeURIComponent(window.location.pathname)}`) }]
        : []),
  ];

  return (
    <PlayerStage stageRef={stageRef} geometry={geometry} surface={surface} label={label ?? `Site: ${site.title}`} attrs={attrs} className={mode === 'embed' ? s.embed : undefined}>
      {actionsSlot && createPortal(<Menu label={story ? 'More story actions' : 'More site actions'} items={more} />, actionsSlot)}
      {report && <ReportSheet open onClose={() => setReport(null)} target={report.target} subject={report.subject} />}
      {session ? (
        <WebsterCanvas instance={session.rt} pageKey={current} style={{ width: '100%', height: '100%' }}>
          <ViewportHost
            mode={mode}
            site={session.engine}
            {...(initialKey ? { initialPageId: initialKey } : {})}
            renderPage={renderPage}
            handleRef={handle}
            locale={env.locale}
            modal={dialogs.open || report !== null}
            wheelPaging={Boolean(wheelPaging)}
            captureSelector='[data-wv-gesture="xy"],[data-wv-gesture="both"]'
            anchorAttribute="data-wv-key"
            onPageChange={onPageChange}
            onSignal={(sig) => uploader?.push(sig)}
            onOpenInFeed={openInFeed}
            onEndCardAction={onEndCardAction}
            endCardFollow={endCardFollow}
            className={s.viewport}
            ariaLabel={site.title}
          />
        </WebsterCanvas>
      ) : loadError !== null ? (
        <div className={s.errorCard} role="alert">
          <h2>Can’t load this site</h2>
          <p>{loadError === 404 ? 'It may have been removed or made private.' : 'Check your connection and try again.'}</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="primary" onClick={() => setAttempt((a) => a + 1)}>
              Retry
            </Button>
            <Button icon="share" onClick={() => void dialogs.share({ url: site.share_url, title: site.title, target: { type: 'site', id: site.id } })}>
              Share
            </Button>
          </div>
        </div>
      ) : (
        <div className={s.errorCard} aria-busy="true">
          <p>Loading…</p>
        </div>
      )}
    </PlayerStage>
  );
}
