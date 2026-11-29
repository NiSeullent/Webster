'use client';
/**
 * Feed Mode player (viewport.md §6.1): continuous vertical consumption of recommended sites. After a site's last page
 * the viewer moves to the next site (never in Standalone). Sites come from a FeedSource (getFeed with cursor, or an
 * injected list); each one is resolved with getPublicSite, its bundle fetched + verified + decoded + instantiated
 * when the current site's last page becomes current (V-10.4 prefetch through `onRequestNextSite`), and kept in an LRU
 * of 8 decoded sites (current/previous/next pinned, snapshots kept on eviction, V-10.5). The back stack holds the
 * visited sites (≥ 50) with the page the viewer was on.
 *
 * The action column (follow, react, comment, share, bookmark, and a More menu with "Not interested" —
 * postFeedFeedback, then the next site — and Report site / page) uses the current site's PlatformHost (platform
 * actions → SDK), as a 56 px site bar over the canvas bottom on compact stages and beside the column otherwise.
 * j / k follow the viewer's "Single-key shortcuts" preference (A3.12); Arrow keys and Page Up / Down always page.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { isApiError, type Schema } from '@webster/sdk';
import { WebsterCanvas, WebsterPage } from '@webster/renderer-web';
import { ViewportHost, type EngineSite, type NextSiteResult, type PageChangeInfo, type PageKeyRef, type PrevSiteResult, type ViewportHandle } from '@webster/viewport/web';
import { Avatar, Button, EmptyState, Icon, Menu, useToast, type MenuItem } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { ReportSheet } from '@/features/moderation/ReportSheet';
import { useHostDialogs } from './HostDialogs';
import { useSingleKeyShortcuts } from './preferences';
import { reportTargets, type ReportTarget } from './report';
import type { FeedEntry, FeedSource } from './feedSource';
import { PlayerStage, useStage } from './PlayerStage';
import { browserAppearance, browserTimeZone, createSiteSession, fetchBundle, type SessionEnv, type SiteSession } from './session';
import { base64ToBytes } from './model';
import { createSignalUploader } from './signals';
import { usePlatformHostFactory } from './useWebPlatformHost';
import s from './player.module.css';

const CACHE_SIZE = 8;
const BACK_STACK = 100;

interface Slot {
  entry: FeedEntry;
  session: SiteSession | null;
  pending: Promise<SiteSession | null> | null;
  lastPageId?: string;
}

export interface FeedPlayerProps {
  source: FeedSource;
  /** First site + bundle (base64) primed by the server for the first feed entry (feedPrime.ts). */
  primed?: { site: Schema<'PublicSite'>; bundle: string } | null;
  /** Testing hook: overrides the stage label. */
  label?: string;
}

function envOf(): SessionEnv {
  return { locale: typeof navigator !== 'undefined' ? navigator.language || 'en' : 'en', timeZone: browserTimeZone(), origin: window.location.origin };
}

export function FeedPlayer({ source, label, primed = null }: FeedPlayerProps) {
  const primedRef = useRef(primed);
  const factory = usePlatformHostFactory();
  const factoryRef = useRef(factory);
  factoryRef.current = factory;
  const dialogs = useHostDialogs();
  const { viewer: me } = useSession();
  const meRef = useRef(me);
  meRef.current = me;
  const toast = useToast();
  const { ref: stageRef, geometry, side } = useStage(true);
  const handle = useRef<ViewportHandle | null>(null);
  const singleKey = useSingleKeyShortcuts();
  const singleKeyRef = useRef(singleKey);
  singleKeyRef.current = singleKey;
  const [report, setReport] = useState<ReportTarget | null>(null);

  const slots = useRef<Slot[]>([]);
  const pos = useRef(0);
  const snapshots = useRef(new Map<string, string>());
  const [first, setFirst] = useState<EngineSite | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');
  const [current, setCurrent] = useState<SiteSession | null>(null);
  const [hasPrev, setHasPrev] = useState(false);
  const [, bump] = useState(0);
  const uploader = useMemo(() => createSignalUploader(), []);

  const load = useCallback(async (slot: Slot): Promise<SiteSession | null> => {
    if (slot.session && !slot.session.disposed) return slot.session;
    if (slot.pending) return slot.pending;
    slot.pending = (async () => {
      try {
        const p = primedRef.current;
        primedRef.current = null; // used once: later visits re-check access with the API
        const usePrimed = p && p.site.id === slot.entry.siteId;
        const site = usePrimed ? p.site : await browserApi().call('getPublicSite', { path: { siteId: slot.entry.siteId } });
        const bytes = usePrimed ? base64ToBytes(p.bundle) : await fetchBundle(site.id, site.build.build_id);
        const sess = createSiteSession({
          site,
          bytes,
          mode: 'feed',
          me: meRef.current,
          env: envOf(),
          appearance: browserAppearance(),
          factory: (o) => factoryRef.current(o),
          snapshot: snapshots.current.get(site.build.build_id) ?? null,
          singleKeyShortcuts: singleKeyRef.current,
        });
        slot.session = sess;
        return sess;
      } catch (e) {
        // Unviewable (removed, made private, blocked since it was recommended): skip it.
        if ((isApiError(e) && (e.status === 404 || e.status === 410)) || (e as { status?: number })?.status === 404) return null;
        throw e;
      } finally {
        slot.pending = null;
      }
    })();
    return slot.pending;
  }, []);

  /** Keep at most CACHE_SIZE decoded sites; never evict previous/current/next. */
  const trim = useCallback(() => {
    const live = slots.current.map((sl, i) => ({ sl, i })).filter(({ sl }) => sl.session && !sl.session.disposed);
    if (live.length <= CACHE_SIZE) return;
    const pinned = new Set([pos.current - 1, pos.current, pos.current + 1]);
    const evictable = live.filter(({ i }) => !pinned.has(i)).sort((a, b) => Math.abs(b.i - pos.current) - Math.abs(a.i - pos.current));
    for (const { sl } of evictable.slice(0, live.length - CACHE_SIZE)) {
      const sess = sl.session!;
      const snap = sess.rt.snapshot();
      if (snap) snapshots.current.set(sess.buildId, snap);
      // Another slot may hold the same session (a site recommended twice).
      if (!slots.current.some((o, j) => o !== sl && o.session === sess && pinned.has(j))) sess.dispose();
      sl.session = null;
    }
  }, []);

  // Resolutions are serialised: the viewport may ask for the next site from the prefetch and from the transition
  // while the first request is still reading the source, and two concurrent reads would skip an entry.
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const resolveAt = useCallback(
    (i: number): Promise<SiteSession | null> => {
      const run = async (): Promise<SiteSession | null> => {
        for (let guard = 0; guard < 50; guard++) {
          let slot = slots.current[i];
          if (!slot) {
            if (slots.current.length < i) return null; // the back stack moved; the caller retries
            const entry = await source.next();
            if (!entry) return null;
            slot = { entry, session: null, pending: null };
            slots.current.push(slot);
          }
          const sess = await load(slot);
          if (sess) return sess;
          slots.current.splice(slots.current.indexOf(slot), 1); // unviewable: skip it
        }
        return null;
      };
      const p = chain.current.then(run, run);
      chain.current = p.catch(() => undefined);
      return p;
    },
    [source, load],
  );

  // First site.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setState('loading');
    resolveAt(0).then(
      (sess) => {
        if (cancelled) return;
        if (!sess) return setState('empty');
        pos.current = 0;
        setCurrent(sess);
        setFirst(sess.engine);
        setState('ready');
      },
      () => !cancelled && setState('error'),
    );
    return () => {
      cancelled = true;
    };
  }, [resolveAt, attempt]);

  useEffect(
    () => () => {
      uploader.dispose();
      for (const sl of slots.current) sl.session?.dispose();
    },
    [uploader],
  );

  // Signed-in state changes reach every live runtime.
  useEffect(() => {
    for (const sl of slots.current) sl.session?.setViewer({ me });
  }, [me]);
  useEffect(() => {
    for (const sl of slots.current) sl.session?.setViewer({ singleKeyShortcuts: singleKey });
  }, [singleKey]);

  /** "Not interested": tell the ranking (postFeedFeedback) and move on to the next site. */
  const notInterested = useCallback(
    async (sess: SiteSession) => {
      try {
        await browserApi().call('postFeedFeedback', { body: { target_type: 'site', target_id: sess.site.id, kind: 'not_interested' } });
        toast({ message: 'Got it — you’ll see fewer sites like this.', tone: 'success' });
        handle.current?.navigate('nextSite', 'a11y');
      } catch (e) {
        toast({ message: errorMessage(e), tone: 'danger' });
      }
    },
    [toast],
  );

  useEffect(() => {
    if (!current) return;
    current.bindNavigate((t) => handle.current?.navigate(t, 'programmatic') ?? { ok: false, code: 'not_supported', message: 'Not ready.' });
    return () => current.bindNavigate(null);
  }, [current]);

  /** Align `pos` with the engine's current site (the viewport may ask before onPageChange reported it). */
  const syncPos = useCallback((siteId: string | undefined) => {
    if (!siteId) return;
    const at = (i: number) => slots.current[i]?.session?.site.id === siteId || slots.current[i]?.entry.siteId === siteId;
    if (at(pos.current)) return;
    if (at(pos.current + 1)) pos.current += 1;
    else if (at(pos.current - 1)) pos.current -= 1;
  }, []);

  const onRequestNextSite = useCallback(async (): Promise<NextSiteResult | null> => {
    syncPos(handle.current?.getState().site.siteId);
    const sess = await resolveAt(pos.current + 1);
    trim();
    return sess ? { site: sess.engine, hasNextSite: true } : null;
  }, [resolveAt, trim, syncPos]);

  const onRequestPrevSite = useCallback(async (): Promise<PrevSiteResult | null> => {
    syncPos(handle.current?.getState().site.siteId);
    const i = pos.current - 1;
    const slot = slots.current[i];
    if (!slot) return null;
    const sess = await load(slot);
    if (!sess) return null;
    return { site: sess.engine, ...(slot.lastPageId ? { pageId: slot.lastPageId } : {}), hasPrevSite: i > 0 };
  }, [load, syncPos]);

  const onPageChange = useCallback(
    (info: PageChangeInfo) => {
      syncPos(info.site.siteId);
      // Bound the back stack (≥ 50 kept, V-6.2).
      if (pos.current > BACK_STACK) {
        const drop = pos.current - BACK_STACK;
        for (const sl of slots.current.slice(0, drop)) sl.session?.dispose();
        slots.current.splice(0, drop);
        pos.current -= drop;
      }
      const slot = slots.current[pos.current];
      const sess = slot?.session ?? null;
      if (slot && info.surface === 'page' && info.pageId) slot.lastPageId = info.pageId;
      for (const sl of slots.current) if (sl.session && sl.session !== sess) sl.session.suspend();
      if (sess) {
        sess.resume();
        if (info.pageId) sess.setPage(info.pageId);
      }
      setCurrent(sess);
      setHasPrev(pos.current > 0);
      bump((n) => n + 1);
      trim();
    },
    [trim, syncPos],
  );

  const sessionFor = (siteId: string): SiteSession | null => {
    for (const i of [pos.current, pos.current + 1, pos.current - 1]) {
      const sl = slots.current[i];
      if (sl?.session && !sl.session.disposed && sl.session.site.id === siteId) return sl.session;
    }
    return slots.current.find((sl) => sl.session && !sl.session.disposed && sl.session.site.id === siteId)?.session ?? null;
  };

  const renderPage = (p: PageKeyRef) => {
    const sess = sessionFor(p.siteId);
    if (!sess) return null;
    return <WebsterPage instance={sess.rt} pageKey={p.pageId} inert={!p.current} {...(geometry ? { insets: geometry.insets } : {})} />;
  };

  const feedRequestIdOf = (siteId: string) => slots.current.find((sl) => sl.entry.siteId === siteId)?.entry.feedRequestId ?? null;

  if (state === 'empty' || state === 'error') {
    return (
      <div className={s.fill} data-testid="feed-player" data-state={state}>
        <EmptyState
          icon="feed"
          title={state === 'empty' ? 'Nothing in your feed yet' : 'Can’t load the feed'}
          description={state === 'empty' ? 'New sites appear here as people publish them.' : 'Check your connection and try again.'}
          {...(state === 'error' ? { action: <Button onClick={() => setAttempt((a) => a + 1)}>Retry</Button> } : {})}
        />
      </div>
    );
  }

  let surface: string | null = null;
  if (current && current.rt.status !== 'failed') {
    try {
      surface = current.rt.theme(current.context().pageId).color('surface');
    } catch {
      surface = null;
    }
  }

  return (
    <PlayerStage
      stageRef={stageRef}
      geometry={geometry}
      side={side}
      surface={surface}
      label={label ?? (current ? `Feed: ${current.site.title}` : 'Feed')}
      attrs={{ 'data-testid': 'feed-player', 'data-state': state, 'data-site-id': current?.site.id ?? '', 'data-page': current?.context().pageId ?? '', 'data-position': String(pos.current), 'data-source': source.kind }}
      aside={
        current ? (
          <ActionColumn
            key={current.site.id}
            session={current}
            column={side}
            onChange={() => bump((n) => n + 1)}
            toast={toast}
            signedIn={Boolean(me)}
            onNotInterested={() => void notInterested(current)}
            onReport={setReport}
          />
        ) : null
      }
    >
      {report && <ReportSheet open onClose={() => setReport(null)} target={report.target} subject={report.subject} />}
      {first ? (
        <WebsterCanvas instance={current?.rt} pageKey={current?.context().pageId} style={{ width: '100%', height: '100%' }}>
          <ViewportHost
            mode="feed"
            site={first}
            renderPage={renderPage}
            handleRef={handle}
            locale={envOf().locale}
            hasPrevSite={hasPrev}
            hasNextSite
            modal={dialogs.open || report !== null}
            singleKeyShortcuts={singleKey}
            captureSelector='[data-wv-gesture="xy"],[data-wv-gesture="both"]'
            anchorAttribute="data-wv-key"
            onRequestNextSite={onRequestNextSite}
            onRequestPrevSite={onRequestPrevSite}
            onPageChange={onPageChange}
            onSignal={(sig) => uploader.push(sig, feedRequestIdOf(sig.siteId))}
            className={s.viewport}
          />
        </WebsterCanvas>
      ) : (
        <div className={s.errorCard} aria-busy="true">
          <p>Loading your feed…</p>
        </div>
      )}
    </PlayerStage>
  );
}

interface ActionColumnProps {
  session: SiteSession;
  column: boolean;
  onChange: () => void;
  toast: ReturnType<typeof useToast>;
  signedIn: boolean;
  onNotInterested: () => void;
  onReport: (t: ReportTarget) => void;
}

function ActionColumn({ session, column, onChange, toast, signedIn, onNotInterested, onReport }: ActionColumnProps) {
  const site = session.site;
  const [following, setFollowing] = useState(site.viewer?.following_owner ?? false);
  const [liked, setLiked] = useState(site.viewer?.reactions.includes('like') ?? false);
  const [bookmarked, setBookmarked] = useState(site.viewer?.bookmarked ?? false);
  const [busy, setBusy] = useState<string | null>(null);
  const isOwner = site.viewer?.is_owner ?? false;
  // Counts from the site's SocialSource (engage reaction summary, site stats), refreshed after social actions.
  const social = useSyncExternalStore(
    (l) => session.social.subscribe?.(l) ?? (() => {}),
    () => session.social.get(),
    () => session.social.get(),
  );
  const counts: Record<string, number | undefined> = { react: social.reactions?.like, comment: social.commentCount };
  const run = async (name: string, fn: () => Promise<{ ok: boolean; code?: string; message?: string } & Record<string, unknown>>) => {
    setBusy(name);
    try {
      const r = await fn();
      if (!r.ok && r.code !== 'cancelled' && r.code !== 'unauthenticated') toast({ message: r.message ?? 'Something went wrong.', tone: 'danger' });
      return r;
    } finally {
      setBusy(null);
      onChange();
    }
  };
  const ctx = () => ({ userGesture: true, site: session.context() });
  const actions = [
    !isOwner && {
      id: 'follow',
      label: following ? 'Following' : 'Follow',
      icon: 'users' as const,
      pressed: following,
      onClick: () =>
        run('follow', async () => {
          const r = following ? await session.host.invoke('webster.unfollow', {}, ctx()) : await session.host.invoke('webster.follow', {}, ctx());
          if (r.ok && r.data) setFollowing(r.data.following);
          return r as never;
        }),
    },
    site.reactions_enabled && {
      id: 'react',
      label: liked ? 'Liked' : 'Like',
      icon: 'heart' as const,
      pressed: liked,
      onClick: () =>
        run('react', async () => {
          const r = await session.host.invoke('webster.react', { kind: 'like' }, ctx());
          if (r.ok && r.data) setLiked(r.data.active);
          return r as never;
        }),
    },
    site.comments_enabled && {
      id: 'comment',
      label: 'Comments',
      icon: 'comment' as const,
      pressed: undefined,
      onClick: () => run('comment', async () => (await session.host.invoke('webster.comment.open', {}, ctx())) as never),
    },
    {
      id: 'share',
      label: 'Share',
      icon: 'share' as const,
      pressed: undefined,
      onClick: () => run('share', async () => (await session.host.share({ kind: 'site' })) as never),
    },
    {
      id: 'bookmark',
      label: bookmarked ? 'Saved' : 'Save',
      icon: 'bookmark' as const,
      pressed: bookmarked,
      onClick: () =>
        run('bookmark', async () => {
          const r = await session.host.invoke('webster.bookmark', {}, ctx());
          if (r.ok && r.data) setBookmarked(r.data.bookmarked);
          return r as never;
        }),
    },
  ].filter(Boolean) as { id: string; label: string; icon: 'users' | 'heart' | 'comment' | 'share' | 'bookmark'; pressed: boolean | undefined; onClick: () => void }[];
  const more: MenuItem[] = [
    ...(signedIn && !isOwner ? [{ key: 'not-interested', label: 'Not interested', icon: 'block' as const, onSelect: onNotInterested }] : []),
    ...(signedIn && !isOwner ? reportTargets(site, session.context().pageId, null).map((t) => ({ key: `report-${t.target.target_type}`, label: t.label, icon: 'flag' as const, danger: true, onSelect: () => onReport(t) })) : []),
    { key: 'open', label: 'Open site page', icon: 'external' as const, onSelect: () => window.open(site.share_url.replace(/^https?:\/\/[^/]+/, ''), '_blank', 'noopener') },
  ];

  return (
    <div className={s.siteBar} data-testid="feed-site-bar" role="group" aria-label={`${site.title} by ${site.owner.display_name}`}>
      <a href={`/u/${site.owner.id}`} aria-label={`${site.owner.display_name} (@${site.owner.handle})`} className={s.ownerLink}>
        <Avatar name={site.owner.display_name} src={site.owner.avatar?.url ?? null} size={32} decorative />
      </a>
      <div className={s.siteBarText}>
        <span className={s.siteBarTitle}>{site.title}</span>
        <span className={s.siteBarOwner}>@{site.owner.handle}</span>
      </div>
      <div className={s.actions}>
        {actions.map((a) => (
          <button
            key={a.id}
            type="button"
            className={s.actionBtn}
            // The name starts with the visible label and includes the visible count (WCAG 2.5.3 label in name).
            aria-label={typeof counts[a.id] === 'number' && counts[a.id]! > 0 ? `${a.label}, ${counts[a.id]}` : a.label}
            {...(a.pressed !== undefined ? { 'aria-pressed': a.pressed } : {})}
            aria-busy={busy === a.id || undefined}
            data-action={a.id}
            onClick={a.onClick}
          >
            <Icon name={a.icon} size={20} />
            {column && <span className={s.actionLabel}>{a.label}</span>}{' '}
            {typeof counts[a.id] === 'number' && counts[a.id]! > 0 && (
              <span className={s.actionCount} data-testid={`feed-count-${a.id}`}>
                {counts[a.id]}
              </span>
            )}
          </button>
        ))}
        <Menu label="More" items={more} />
      </div>
    </div>
  );
}
