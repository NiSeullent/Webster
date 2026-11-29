/**
 * Native site player: @webster/runtime + @webster/renderer-native inside @webster/viewport/native.
 *
 * - `StandalonePlayer` (deep links /s/<siteId>[/<pageSlug>], /st/<storyId>): one site, never leaves it; the end card
 *   offers Follow / Share / Replay / Open in WEBSTER feed. Native apps push no navigation entries per page (V-6.8).
 *   In story mode every page view is recorded with `recordStoryView` (storyViews.ts).
 * - `FeedPlayer` (Feed tab): continuous consumption of sites from a feed source (getFeed, falls back like the web
 *   app when the feed module answers 501). The next site is resolved and instantiated when the last page becomes
 *   current (V-10.4; skipped under data saver or low memory, V-10.6), decoded sessions live in an LRU of 8 with
 *   prev/current/next pinned and snapshots on eviction (sessionCache.ts, V-10.5), the back stack keeps 100 sites,
 *   and the action bar shows the viewer's follow / like / save state with optimistic toggles (actionBar.ts) plus a
 *   More menu (Report, Data saver).
 * Both pass the device shell to the viewport: persistent scroll positions (AsyncStorage, V-9.4), haptics (V-8.5),
 * modal state, memory warnings, data saver; page content reports gesture capture, nested scroll and anchors through
 * `useViewportGesture`. The OS text scale, colour scheme and reduced motion reach the runtime via viewer.ts and are
 * re-applied when they change.
 * Canvas: design.md §10.1 from the measured stage (W = min(Sw, 520), H = Sh).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { router } from 'expo-router';
import { computeCanvas, ambientBackdrop, type CanvasGeometry } from '@webster/design/site';
import { WebsterPage } from '@webster/renderer-native';
import type { WebsterRuntime } from '@webster/runtime';
import { ViewportHost, useViewportGesture, type EndCardFollow, type EngineSite, type NativePageKeyRef, type NativeViewportHandle, type NextSiteResult, type PageChangeInfo, type PrevSiteResult } from '@webster/viewport/native';
import { isApiError } from '@webster/sdk';
import type { ViewportSignal } from '@webster/wir';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button, EmptyState, Icon, Text, useTokens } from '@/ui';
import { actionBarReducer, initialActionBar, labelOf, valueOf, type ActionKey } from './actionBar';
import { createSiteSession, fetchBundle, type PublicSite, type SiteSession, type Story } from './host';
import { PlayerMenu, type ReportTarget } from './PlayerMenu';
import { playHaptic, playerStorage, useAppearanceVersion, useDataSaver, useLowMemory, usePlayerModal, usePlayerStorageReady } from './platform';
import { SessionCache } from './sessionCache';
import { createStoryViewRecorder } from './storyViews';

function useCanvas(feedSiteBar: boolean) {
  const [geometry, setGeometry] = useState<CanvasGeometry | null>(null);
  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const { width, height } = e.nativeEvent.layout;
      setGeometry(computeCanvas({ stageWidth: Math.round(width), stageHeight: Math.round(height), feedSiteBar }));
    },
    [feedSiteBar],
  );
  return { geometry, onLayout };
}

/** Signals are uploaded in batches of ≤ 200, at most every 10 s (viewport.md §13); 501 stops uploading. */
function useSignalUploader() {
  const queue = useRef<Record<string, unknown>[]>([]);
  const off = useRef(false);
  useEffect(() => {
    const t = setInterval(() => void flush(), 10_000);
    return () => {
      clearInterval(t);
      void flush();
    };
  }, []);
  async function flush() {
    if (off.current || queue.current.length === 0) return;
    const batch = queue.current.splice(0, 200);
    try {
      await api.call('postFeedSignals', { body: { signals: batch as never } });
    } catch (e) {
      if (isApiError(e) && e.status === 501) off.current = true;
    }
  }
  return useCallback((s: ViewportSignal) => {
    if (s.mode === 'preview' || off.current) return;
    const base = { site_id: s.siteId, build_id: s.buildId, mode: s.mode, visit_id: s.visitId, at: Math.round(s.at), name: s.name };
    const w =
      s.name === 'page_view'
        ? { ...base, page_id: s.pageId, page_index: s.pageIndex, page_count: s.pageCount, entry: s.entry }
        : s.name === 'page_dwell_ms'
          ? { ...base, page_id: s.pageId, page_index: s.pageIndex, value: Math.round(s.value), max_scroll_ratio: s.maxScrollRatio }
          : s.name === 'site_complete'
            ? { ...base, pages_viewed: s.pagesViewed, total_dwell_ms: Math.round(s.totalDwellMs) }
            : { ...base, direction: s.direction, pages_viewed: s.pagesViewed, last_page_index: s.lastPageIndex, total_dwell_ms: Math.round(s.totalDwellMs) };
    queue.current.push(w);
    if (queue.current.length >= 200) void flush();
  }, []);
}

/** The viewport-facing shell state every player passes to ViewportHost (A3.14). */
function useShell() {
  const dataSaver = useDataSaver();
  const modal = usePlayerModal();
  const storageReady = usePlayerStorageReady();
  const appearance = useAppearanceVersion();
  return { dataSaver, modal, storageReady, appearance, scrollStorage: playerStorage().storage };
}

function Stage({ geometry, onLayout, surface, children, overlay }: { geometry: CanvasGeometry | null; onLayout: (e: LayoutChangeEvent) => void; surface: string | null; children: ReactNode; overlay?: ReactNode }) {
  const { c } = useTokens();
  let bg: string = c.bg;
  if (surface && geometry?.presentation === 'column') {
    try {
      bg = ambientBackdrop(surface).color;
    } catch {
      bg = c.bg;
    }
  }
  return (
    <View testID="site-player-slot" style={{ flex: 1, backgroundColor: bg }} onLayout={onLayout}>
      {geometry ? (
        <View style={{ position: 'absolute', top: 0, left: geometry.left, width: geometry.width, height: geometry.height, overflow: 'hidden' }}>
          {children}
          {overlay}
        </View>
      ) : null}
    </View>
  );
}

/** One site page inside the viewport: gesture capture, nested scroll and anchors go to the page's viewport API. */
function PageView({ rt, page, geometry }: { rt: WebsterRuntime; page: NativePageKeyRef; geometry: CanvasGeometry }) {
  const g = useViewportGesture();
  return (
    <WebsterPage
      instance={rt}
      pageKey={page.pageId}
      inert={!page.current}
      canvas={{ width: geometry.width, height: geometry.height }}
      insets={geometry.insets}
      onGestureCapture={g.setCapture}
      onNestedScroll={g.markNestedScroll}
      onAnchorLayout={g.reportAnchor}
    />
  );
}

function useToast() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 3000);
    return () => clearTimeout(t);
  }, [msg]);
  return { msg, show: setMsg };
}

function ToastView({ msg }: { msg: string | null }) {
  const { c, radius } = useTokens();
  if (!msg) return null;
  return (
    <View accessibilityLiveRegion="polite" style={{ position: 'absolute', left: 16, right: 16, bottom: 72, padding: 12, borderRadius: radius.md, backgroundColor: c.text }}>
      <Text style={{ color: c.bg }}>{msg}</Text>
    </View>
  );
}

/** Report targets of the current position: the site, the current page (pag_ id) and, in story mode, the story. */
function reportTargets(session: SiteSession): ReportTarget[] {
  const out: ReportTarget[] = [];
  if (session.story) out.push({ type: 'story', id: session.story.id, label: 'Report story' });
  out.push({ type: 'site', id: session.site.id, label: 'Report site' });
  const page = session.site.pages.find((p) => p.key === session.context().pageId);
  if (page && session.site.pages.length > 1) out.push({ type: 'page', id: page.id, label: 'Report this page' });
  return out;
}

function MoreButton({ onPress, style }: { onPress: () => void; style?: object }) {
  return (
    <Pressable testID="player-more" accessibilityRole="button" accessibilityLabel="More" hitSlop={8} onPress={onPress} style={[{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, style]}>
      <Icon name="more" size={22} />
    </Pressable>
  );
}

/* ------------------------------------------------------------------------------------------------------------- */

export function StandalonePlayer({ site, story = null, initialPageSlug }: { site: PublicSite; story?: Story | null; initialPageSlug?: string | null }) {
  const { viewer: me } = useSession();
  const meRef = useRef(me);
  meRef.current = me;
  const { c } = useTokens();
  const { geometry, onLayout } = useCanvas(false);
  const toast = useToast();
  const upload = useSignalUploader();
  const shell = useShell();
  const lowMemory = useLowMemory();
  const handle = useRef<NativeViewportHandle | null>(null);
  const [session, setSession] = useState<SiteSession | null>(null);
  const [error, setError] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const build = story?.build ?? site.build;
  // End card Follow button: the viewer's relation to the owner (PublicSite.viewer), updated by the action's result.
  const [following, setFollowing] = useState(site.viewer?.following_owner ?? false);
  useEffect(() => setFollowing(site.viewer?.following_owner ?? false), [site.id, site.viewer?.following_owner]);
  const endCardFollow: EndCardFollow = site.viewer?.is_owner ? 'hidden' : following ? 'following' : 'follow';
  // G3.STORY: story views (page index, completion) for signed-in viewers other than the owner.
  const recordStory = useMemo(() => (story ? createStoryViewRecorder({ api, storyId: story.id, ownerId: story.owner.id, viewerId: () => meRef.current?.id ?? null }) : null), [story]);
  const onSignal = useCallback(
    (s: ViewportSignal) => {
      upload(s);
      recordStory?.(s);
    },
    [upload, recordStory],
  );

  useEffect(() => {
    let live = true;
    let created: SiteSession | null = null;
    setError(null);
    fetchBundle(site.id, build.build_id).then(
      (bytes) => {
        if (!live) return;
        created = createSiteSession({ site, story, bytes, mode: 'standalone', me, initialPageSlug: initialPageSlug ?? null, toast: toast.show });
        created.bindNavigate((t) => handle.current?.navigate(t, 'programmatic') ?? { ok: false, code: 'not_supported', message: 'Not ready.' });
        setSession(created);
      },
      (e: { status?: number }) => live && setError(e?.status ?? 0),
    );
    return () => {
      live = false;
      created?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [site.id, build.build_id, attempt]);

  // Sign-in changes, OS appearance (text scale, colour scheme, reduced motion) and data saver reach the runtime.
  useEffect(() => session?.setMe(me), [session, me, shell.appearance, shell.dataSaver]);

  const onPageChange = (info: PageChangeInfo) => {
    if (info.surface === 'page' && info.pageId) {
      session?.setPage(info.pageId);
      setPage(info.pageId);
    }
  };
  const renderPage = (p: NativePageKeyRef) => (session && geometry ? <PageView rt={session.rt} page={p} geometry={geometry} /> : null);

  const current = page ?? session?.context().pageId ?? '';
  let surface: string | null = null;
  if (session && session.rt.status !== 'failed' && current) surface = session.rt.theme(current).color('surface');

  if (error !== null) {
    return <EmptyState icon="alert" title="Can’t load this site" description={error === 404 ? 'It may have been removed or made private.' : 'Check your connection and try again.'} action={<Button title="Retry" onPress={() => setAttempt((a) => a + 1)} />} />;
  }
  const overlay = (
    <>
      {session ? <MoreButton onPress={() => setMenu(true)} style={{ position: 'absolute', top: 8, right: 8, borderRadius: 22, backgroundColor: c.surface }} /> : null}
      <ToastView msg={toast.msg} />
      {session ? <PlayerMenu open={menu} onClose={() => setMenu(false)} targets={reportTargets(session)} /> : null}
    </>
  );
  return (
    <Stage geometry={geometry} onLayout={onLayout} surface={surface} overlay={overlay}>
      {session && geometry && shell.storageReady ? (
        <ViewportHost
          mode="standalone"
          site={session.engine}
          initialPageId={session.context().pageId}
          renderPage={renderPage}
          handleRef={handle}
          locale={me?.locale ?? 'en'}
          scrollStorage={shell.scrollStorage}
          dataSaver={shell.dataSaver}
          modal={shell.modal}
          lowMemory={lowMemory}
          onHaptic={playHaptic}
          onPageChange={onPageChange}
          onSignal={onSignal}
          onOpenInFeed={(id) => router.push(`/feed?start=${encodeURIComponent(id)}` as never)}
          endCardFollow={endCardFollow}
          onEndCardAction={(a) => {
            if (a === 'share') void session.host.share({ kind: 'site' });
            else
              void session.host.invoke(a === 'unfollow' ? 'webster.unfollow' : 'webster.follow', {}, { userGesture: true, site: session.context() }).then((r) => {
                if (!r.ok) return toast.show(r.message);
                const now = r.data?.following ?? a === 'follow';
                setFollowing(now);
                toast.show(now ? `Following ${site.owner.display_name}` : `Unfollowed ${site.owner.display_name}`);
              });
          }}
        />
      ) : (
        <EmptyState icon="feed" title="Loading…" />
      )}
    </Stage>
  );
}

/* ------------------------------------------------------------------------------------------------------------- */

export interface MobileFeedSource {
  next(): Promise<{ siteId: string; feedRequestId: string | null } | null>;
  notice: string | null;
}

/** getFeed with cursor; on 501 (feed module not deployed) falls back to the start site only. */
export function apiFeedSource(startSiteId: string | null): MobileFeedSource {
  let buf: { siteId: string; feedRequestId: string | null }[] = [];
  let cursor: string | null | undefined;
  let fallback: string[] | null = null;
  const seed = Math.random().toString(36).slice(2, 12);
  const src: MobileFeedSource = {
    notice: null,
    async next() {
      if (fallback) return fallback.length ? { siteId: fallback.shift()!, feedRequestId: null } : null;
      while (buf.length === 0) {
        if (cursor === null) return null;
        try {
          const page = await api.call('getFeed', { query: { limit: 10, seed, ...(cursor ? { cursor } : {}), ...(!cursor && startSiteId ? { start_site_id: startSiteId } : {}) } });
          buf = page.items.map((it) => ({ siteId: it.site.id, feedRequestId: page.feed_request_id }));
          cursor = page.next_cursor;
          if (!buf.length && cursor === null) return null;
        } catch (e) {
          if (isApiError(e) && e.status === 501) {
            src.notice = 'Recommendations are coming soon.';
            fallback = startSiteId ? [startSiteId] : [];
            return src.next();
          }
          throw e;
        }
      }
      return buf.shift()!;
    },
  };
  return src;
}

interface FeedEntry {
  siteId: string;
  feedRequestId: string | null;
  lastPageId?: string;
}

const BACK_STACK = 100;

export function FeedPlayer({ source }: { source: MobileFeedSource }) {
  const { viewer: me } = useSession();
  const meRef = useRef(me);
  meRef.current = me;
  const { geometry, onLayout } = useCanvas(true);
  const toast = useToast();
  const toastRef = useRef(toast.show);
  toastRef.current = toast.show;
  const upload = useSignalUploader();
  const shell = useShell();
  const handle = useRef<NativeViewportHandle | null>(null);
  const cacheRef = useRef<SessionCache<FeedEntry, SiteSession> | null>(null);
  if (!cacheRef.current) {
    cacheRef.current = new SessionCache<FeedEntry, SiteSession>({
      create: async (entry, snapshotFor) => {
        try {
          const site = await api.call('getPublicSite', { path: { siteId: entry.siteId } });
          const bytes = await fetchBundle(site.id, site.build.build_id);
          return createSiteSession({ site, bytes, mode: 'feed', me: meRef.current, toast: (m) => toastRef.current(m), snapshot: snapshotFor(site.build.build_id) });
        } catch (e) {
          // Unviewable since it was recommended (removed, made private, blocked): skip it.
          if ((isApiError(e) && (e.status === 404 || e.status === 410)) || (e as { status?: number })?.status === 404) return null;
          throw e;
        }
      },
      keyOf: (s) => s.engine.buildId,
      snapshotOf: (s) => (s.rt.status === 'failed' ? null : s.rt.snapshot()),
      dispose: (s) => s.dispose(),
    });
  }
  const cache = cacheRef.current;
  // V-10.6: an OS memory warning shrinks the cache to the pinned set (and the mounted window, in the viewport).
  const lowMemory = useLowMemory(
    () => cache.memoryWarning(),
    () => cache.memoryRecovered(),
  );
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const [first, setFirst] = useState<EngineSite | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');
  const [current, setCurrent] = useState<SiteSession | null>(null);
  const [hasPrev, setHasPrev] = useState(false);
  const [menu, setMenu] = useState(false);

  // Resolutions are serialised: the viewport may ask for the next site from the prefetch and from the transition
  // while the first request is still reading the source, and two concurrent reads would skip an entry.
  const resolveAt = useCallback(
    (i: number): Promise<SiteSession | null> => {
      const run = async () => {
        for (let guard = 0; guard < 50; guard++) {
          if (i >= cache.length) {
            if (cache.length < i) return null;
            const e = await source.next();
            if (!e) return null;
            cache.push({ siteId: e.siteId, feedRequestId: e.feedRequestId });
          }
          const s = await cache.load(i);
          if (s) return s;
          cache.remove(i);
        }
        return null;
      };
      const p = chain.current.then(run, run);
      chain.current = p.catch(() => undefined);
      return p;
    },
    [source, cache],
  );

  useEffect(() => {
    let live = true;
    resolveAt(0).then(
      (s) => {
        if (!live) return;
        if (!s) return setState('empty');
        cache.setPos(0);
        setCurrent(s);
        setFirst(s.engine);
        setState('ready');
      },
      () => live && setState('error'),
    );
    return () => {
      live = false;
      cache.disposeAll();
    };
  }, [resolveAt, cache]);

  // Sign-in changes, OS appearance and data saver reach every live runtime.
  useEffect(() => {
    for (const s of cache.sessions()) s.setMe(me);
  }, [me, cache, shell.appearance, shell.dataSaver]);

  const syncPos = (siteId: string | undefined) => {
    const at = (i: number) => cache.entryAt(i)?.siteId === siteId;
    if (!siteId || at(cache.pos)) return;
    if (at(cache.pos + 1)) cache.setPos(cache.pos + 1);
    else if (at(cache.pos - 1)) cache.setPos(cache.pos - 1);
  };

  const onRequestNextSite = async (): Promise<NextSiteResult | null> => {
    syncPos(handle.current?.getState().site.siteId);
    const s = await resolveAt(cache.pos + 1);
    return s ? { site: s.engine, hasNextSite: true } : null;
  };
  const onRequestPrevSite = async (): Promise<PrevSiteResult | null> => {
    syncPos(handle.current?.getState().site.siteId);
    const i = cache.pos - 1;
    const entry = cache.entryAt(i);
    if (!entry) return null;
    const s = await cache.load(i);
    return s ? { site: s.engine, ...(entry.lastPageId ? { pageId: entry.lastPageId } : {}), hasPrevSite: i > 0 } : null;
  };
  const onPageChange = (info: PageChangeInfo) => {
    syncPos(info.site.siteId);
    if (cache.pos > BACK_STACK) cache.dropFront(cache.pos - BACK_STACK); // V-6.2: ≥ 50 kept
    const entry = cache.entryAt(cache.pos);
    if (entry && info.pageId) entry.lastPageId = info.pageId;
    const s = cache.sessionAt(cache.pos);
    for (const o of cache.sessions()) if (o !== s && o.rt.status === 'ready') o.rt.suspend();
    if (s && s.rt.status === 'suspended') s.rt.resume();
    if (s && info.pageId) s.setPage(info.pageId);
    s?.bindNavigate((t) => handle.current?.navigate(t, 'programmatic') ?? { ok: false, code: 'not_supported', message: 'Not ready.' });
    cache.trim();
    setCurrent(s);
    setHasPrev(cache.pos > 0);
  };
  const renderPage = (p: NativePageKeyRef) => {
    const s = cache.sessions().find((x) => x.site.id === p.siteId);
    return s && geometry ? <PageView rt={s.rt} page={p} geometry={geometry} /> : null;
  };

  if (state === 'empty' || state === 'error') {
    return <EmptyState icon="feed" title={state === 'empty' ? 'Nothing in your feed yet' : 'Can’t load the feed'} description={state === 'empty' ? (source.notice ?? 'New sites appear here as people publish them.') : 'Check your connection.'} />;
  }
  let surface: string | null = null;
  if (current && current.rt.status !== 'failed') surface = current.rt.theme(current.context().pageId).color('surface');
  const overlay = (
    <>
      {current && geometry ? <ActionBar key={current.site.id} session={current} toast={toast.show} onMore={() => setMenu(true)} /> : null}
      <ToastView msg={toast.msg} />
      {current ? <PlayerMenu open={menu} onClose={() => setMenu(false)} targets={reportTargets(current)} /> : null}
    </>
  );
  return (
    <Stage geometry={geometry} onLayout={onLayout} surface={surface} overlay={overlay}>
      {first && geometry && shell.storageReady ? (
        <ViewportHost
          mode="feed"
          site={first}
          renderPage={renderPage}
          handleRef={handle}
          locale={me?.locale ?? 'en'}
          hasPrevSite={hasPrev}
          hasNextSite
          scrollStorage={shell.scrollStorage}
          dataSaver={shell.dataSaver}
          modal={shell.modal}
          lowMemory={lowMemory}
          onHaptic={playHaptic}
          onRequestNextSite={onRequestNextSite}
          onRequestPrevSite={onRequestPrevSite}
          onPageChange={onPageChange}
          onSignal={upload}
        />
      ) : (
        <EmptyState icon="feed" title="Loading your feed…" />
      )}
    </Stage>
  );
}

/** G8.2: Follow / Like / Save with the viewer's state, optimistic toggles and rollback; Share; More (Report…). */
function ActionBar({ session, toast, onMore }: { session: SiteSession; toast: (m: string) => void; onMore: () => void }) {
  const { c } = useTokens();
  const site = session.site;
  const [st, dispatch] = useReducer(actionBarReducer, site.viewer, initialActionBar);
  const stRef = useRef(st);
  stRef.current = st;
  const isOwner = site.viewer?.is_owner ?? false;
  const toggle = async (key: ActionKey) => {
    if (stRef.current.pending[key] !== undefined) return;
    const was = valueOf(key, stRef.current);
    dispatch({ type: 'toggle', key });
    const ctx = { userGesture: true, site: session.context() };
    try {
      let r: { ok: boolean; code?: string; message?: string; data?: Record<string, unknown> };
      let value: boolean | undefined;
      if (key === 'follow') {
        r = (await session.host.invoke(was ? 'webster.unfollow' : 'webster.follow', {}, ctx)) as typeof r;
        value = r.data?.following as boolean | undefined;
      } else if (key === 'like') {
        r = (await session.host.invoke('webster.react', { kind: 'like' }, ctx)) as typeof r;
        value = r.data?.active as boolean | undefined;
      } else {
        r = (await session.host.invoke('webster.bookmark', { value: !was }, ctx)) as typeof r;
        value = r.data?.bookmarked as boolean | undefined;
      }
      if (r.ok) dispatch({ type: 'settle', key, value: value ?? !was });
      else {
        dispatch({ type: 'rollback', key });
        if (r.code !== 'cancelled' && r.code !== 'unauthenticated') toast(r.message ?? 'Something went wrong.');
      }
    } catch {
      dispatch({ type: 'rollback', key });
      toast('Something went wrong.');
    }
  };
  const keys: ActionKey[] = [...(isOwner ? [] : (['follow'] as const)), ...(site.reactions_enabled === false ? [] : (['like'] as const)), 'bookmark'];
  const icons = { follow: 'users', like: 'heart', bookmark: 'bookmark' } as const;
  const btn = { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' } as const;
  return (
    <View testID="feed-site-bar" accessibilityLabel={`${site.title} by ${site.owner.display_name}`} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 2, backgroundColor: c.surface, borderTopWidth: 1, borderTopColor: c.border }}>
      <Pressable accessibilityRole="link" accessibilityLabel={`${site.owner.display_name} (@${site.owner.handle})`} onPress={() => router.push(`/u/${site.owner.id}` as never)} style={{ flex: 1, minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 }}>
        <Text variant="footnote" numberOfLines={1} style={{ fontWeight: '700' }}>
          {site.title}
        </Text>
        <Text variant="caption" secondary numberOfLines={1}>
          @{site.owner.handle}
        </Text>
      </Pressable>
      {keys.map((key) => {
        const on = valueOf(key, st);
        return (
          <Pressable
            key={key}
            testID={`feed-action-${key}`}
            accessibilityRole="button"
            accessibilityLabel={labelOf(key, st)}
            accessibilityState={{ selected: on, busy: st.pending[key] !== undefined }}
            hitSlop={4}
            style={btn}
            onPress={() => void toggle(key)}
          >
            <Icon name={icons[key]} size={22} filled={on && key !== 'follow'} color={on ? (key === 'like' ? c.danger : c.accent) : undefined} />
          </Pressable>
        );
      })}
      <Pressable
        testID="feed-action-share"
        accessibilityRole="button"
        accessibilityLabel="Share"
        hitSlop={4}
        style={btn}
        onPress={async () => {
          const r = await session.host.share({ kind: 'site' });
          if (!r.ok && r.code !== 'cancelled') toast(r.message ?? 'Something went wrong.');
        }}
      >
        <Icon name="share" size={22} />
      </Pressable>
      <MoreButton onPress={onMore} />
    </View>
  );
}

export function useFeedSource(start: string | null): MobileFeedSource {
  return useMemo(() => apiFeedSource(start), [start]);
}
