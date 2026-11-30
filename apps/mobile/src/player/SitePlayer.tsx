/**
 * Native site player: @webster/runtime + @webster/renderer-native inside @webster/viewport/native.
 *
 * - `StandalonePlayer` (deep links /s/<siteId>[/<pageSlug>], /st/<storyId>): one site, never leaves it; the end card
 *   offers Follow / Share / Replay / Open in WEBSTER feed. Native apps push no navigation entries per page (V-6.8).
 * - `FeedPlayer` (Feed tab): continuous consumption of sites from a feed source (getFeed, falls back like the web
 *   app when the feed module answers 501), the next site resolved and instantiated when the last page becomes
 *   current, a back stack, and the action column (follow, like, share, bookmark) through platform actions.
 * Canvas: design.md §10.1 from the measured stage (W = min(Sw, 520), H = Sh).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { router, Stack } from 'expo-router';
import { computeCanvas, ambientBackdrop, type CanvasGeometry } from '@webster/design/site';
import { WebsterPage } from '@webster/renderer-native';
import { ViewportHost, type EndCardFollow, type EngineSite, type NativePageKeyRef, type NativeViewportHandle, type NextSiteResult, type PageChangeInfo, type PrevSiteResult } from '@webster/viewport/native';
import { isApiError } from '@webster/sdk';
import type { ViewportSignal } from '@webster/wir';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button, EmptyState, Icon, showActions, Text, useTokens } from '@/ui';
import { createSiteSession, fetchBundle, type PublicSite, type SiteSession, type Story } from './host';
import { playerReportActions } from '@/features/report/model';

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
    // The engine clock is monotonic (performance.now); the wire format is epoch ms (else the server rejects it).
    const perf = (globalThis as { performance?: { now(): number } }).performance;
    const at = s.at > 1e12 ? s.at : Date.now() - ((perf ? perf.now() : 0) - s.at);
    const base = { site_id: s.siteId, build_id: s.buildId, mode: s.mode, visit_id: s.visitId, at: Math.max(0, Math.round(at)), name: s.name };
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

/**
 * The player's "More" menu (Feed bar and Standalone header): Report this story / site / page → `/report`
 * (createReport). Hidden for signed-out viewers and the site owner.
 */
function MoreButton({ title, actions, size = 22 }: { title: string; actions: () => ReturnType<typeof playerReportActions>; size?: number }) {
  // Read when pressed: the current page can change without re-rendering the bar.
  if (actions().length === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="More options"
      hitSlop={8}
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      onPress={() => showActions(title, actions().map((a) => ({ text: a.label, style: 'destructive' as const, onPress: () => router.push(a.route as never) })))}
    >
      <Icon name="more" size={size} />
    </Pressable>
  );
}

/* ------------------------------------------------------------------------------------------------------------- */

export function StandalonePlayer({ site, story = null, initialPageSlug }: { site: PublicSite; story?: Story | null; initialPageSlug?: string | null }) {
  const { viewer: me } = useSession();
  const { geometry, onLayout } = useCanvas(false);
  const toast = useToast();
  const upload = useSignalUploader();
  const handle = useRef<NativeViewportHandle | null>(null);
  const [session, setSession] = useState<SiteSession | null>(null);
  const [error, setError] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<string | null>(null);
  const build = story?.build ?? site.build;
  // End card Follow button: the viewer's relation to the owner (PublicSite.viewer), updated by the action's result.
  const [following, setFollowing] = useState(site.viewer?.following_owner ?? false);
  useEffect(() => setFollowing(site.viewer?.following_owner ?? false), [site.id, site.viewer?.following_owner]);
  const endCardFollow: EndCardFollow = site.viewer?.is_owner ? 'hidden' : following ? 'following' : 'follow';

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

  useEffect(() => session?.setMe(me), [session, me]);

  const onPageChange = (info: PageChangeInfo) => {
    if (info.surface === 'page' && info.pageId) {
      session?.setPage(info.pageId);
      setPage(info.pageId);
    }
  };
  const renderPage = (p: NativePageKeyRef) =>
    session && geometry ? <WebsterPage instance={session.rt} pageKey={p.pageId} inert={!p.current} canvas={{ width: geometry.width, height: geometry.height }} insets={geometry.insets} /> : null;

  const current = page ?? session?.context().pageId ?? '';
  let surface: string | null = null;
  if (session && session.rt.status !== 'failed' && current) surface = session.rt.theme(current).color('surface');

  // Report entries for the open site and page; a story's route (/st) puts its own Report in the header.
  const reportActions = () => playerReportActions({ site, pageKey: session?.context().pageId ?? null, viewerId: me?.id ?? null });
  const header = story ? null : <Stack.Screen options={{ headerRight: () => <MoreButton title={site.title} actions={reportActions} /> }} />;

  if (error !== null) {
    return (
      <>
        {header}
        <EmptyState icon="alert" title="Can’t load this site" description={error === 404 ? 'It may have been removed or made private.' : 'Check your connection and try again.'} action={<Button title="Retry" onPress={() => setAttempt((a) => a + 1)} />} />
      </>
    );
  }
  return (
    <Stage geometry={geometry} onLayout={onLayout} surface={surface} overlay={<>{header}<ToastView msg={toast.msg} /></>}>
      {session && geometry ? (
        <ViewportHost
          mode="standalone"
          site={session.engine}
          initialPageId={session.context().pageId}
          renderPage={renderPage}
          handleRef={handle}
          locale={me?.locale ?? 'en'}
          onPageChange={onPageChange}
          onSignal={upload}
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
            src.notice = 'Recommendations aren’t available on this server.';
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

interface Slot {
  siteId: string;
  session: SiteSession | null;
  lastPageId?: string;
}

export function FeedPlayer({ source }: { source: MobileFeedSource }) {
  const { viewer: me } = useSession();
  const { c } = useTokens();
  const { geometry, onLayout } = useCanvas(true);
  const toast = useToast();
  const upload = useSignalUploader();
  const handle = useRef<NativeViewportHandle | null>(null);
  const slots = useRef<Slot[]>([]);
  const pos = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const [first, setFirst] = useState<EngineSite | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');
  const [current, setCurrent] = useState<SiteSession | null>(null);
  const [hasPrev, setHasPrev] = useState(false);

  const load = useCallback(
    async (slot: Slot): Promise<SiteSession | null> => {
      if (slot.session) return slot.session;
      try {
        const site = await api.call('getPublicSite', { path: { siteId: slot.siteId } });
        const bytes = await fetchBundle(site.id, site.build.build_id);
        slot.session = createSiteSession({ site, bytes, mode: 'feed', me, toast: toast.show });
        return slot.session;
      } catch (e) {
        if ((isApiError(e) && e.status === 404) || (e as { status?: number })?.status === 404) return null;
        throw e;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const resolveAt = useCallback(
    (i: number): Promise<SiteSession | null> => {
      const run = async () => {
        for (let guard = 0; guard < 50; guard++) {
          let slot = slots.current[i];
          if (!slot) {
            if (slots.current.length < i) return null;
            const e = await source.next();
            if (!e) return null;
            slot = { siteId: e.siteId, session: null };
            slots.current.push(slot);
          }
          const s = await load(slot);
          if (s) return s;
          slots.current.splice(slots.current.indexOf(slot), 1);
        }
        return null;
      };
      const p = chain.current.then(run, run);
      chain.current = p.catch(() => undefined);
      return p;
    },
    [source, load],
  );

  useEffect(() => {
    let live = true;
    resolveAt(0).then(
      (s) => {
        if (!live) return;
        if (!s) return setState('empty');
        setCurrent(s);
        setFirst(s.engine);
        setState('ready');
      },
      () => live && setState('error'),
    );
    return () => {
      live = false;
      for (const sl of slots.current) sl.session?.dispose();
    };
  }, [resolveAt]);

  useEffect(() => {
    for (const sl of slots.current) sl.session?.setMe(me);
  }, [me]);

  const syncPos = (siteId: string | undefined) => {
    const at = (i: number) => slots.current[i]?.siteId === siteId;
    if (!siteId || at(pos.current)) return;
    if (at(pos.current + 1)) pos.current += 1;
    else if (at(pos.current - 1)) pos.current -= 1;
  };

  const onRequestNextSite = async (): Promise<NextSiteResult | null> => {
    syncPos(handle.current?.getState().site.siteId);
    const s = await resolveAt(pos.current + 1);
    return s ? { site: s.engine, hasNextSite: true } : null;
  };
  const onRequestPrevSite = async (): Promise<PrevSiteResult | null> => {
    syncPos(handle.current?.getState().site.siteId);
    const slot = slots.current[pos.current - 1];
    if (!slot) return null;
    const s = await load(slot);
    return s ? { site: s.engine, ...(slot.lastPageId ? { pageId: slot.lastPageId } : {}), hasPrevSite: pos.current - 1 > 0 } : null;
  };
  const onPageChange = (info: PageChangeInfo) => {
    syncPos(info.site.siteId);
    const slot = slots.current[pos.current];
    if (slot && info.pageId) slot.lastPageId = info.pageId;
    const s = slot?.session ?? null;
    for (const sl of slots.current) if (sl.session && sl.session !== s && sl.session.rt.status === 'ready') sl.session.rt.suspend();
    if (s && s.rt.status === 'suspended') s.rt.resume();
    if (s && info.pageId) s.setPage(info.pageId);
    s?.bindNavigate((t) => handle.current?.navigate(t, 'programmatic') ?? { ok: false, code: 'not_supported', message: 'Not ready.' });
    setCurrent(s);
    setHasPrev(pos.current > 0);
  };
  const renderPage = (p: NativePageKeyRef) => {
    const s = slots.current.find((sl) => sl.session && sl.session.site.id === p.siteId)?.session;
    return s && geometry ? <WebsterPage instance={s.rt} pageKey={p.pageId} inert={!p.current} canvas={{ width: geometry.width, height: geometry.height }} insets={geometry.insets} /> : null;
  };

  if (state === 'empty' || state === 'error') {
    return <EmptyState icon="feed" title={state === 'empty' ? 'Nothing in your feed yet' : 'Can’t load the feed'} description={state === 'empty' ? (source.notice ?? 'New sites appear here as people publish them.') : 'Check your connection.'} />;
  }
  const bar =
    current && geometry ? (
      <View testID="feed-site-bar" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8, backgroundColor: c.surface, borderTopWidth: 1, borderTopColor: c.border }}>
        <View style={{ flex: 1 }}>
          <Text variant="footnote" numberOfLines={1} style={{ fontWeight: '700' }}>
            {current.site.title}
          </Text>
          <Text variant="caption" secondary numberOfLines={1}>
            @{current.site.owner.handle}
          </Text>
        </View>
        {(
          [
            ['users', 'Follow', () => current.host.invoke('webster.follow', {}, { userGesture: true, site: current.context() })],
            ['heart', 'Like', () => current.host.invoke('webster.react', { kind: 'like' }, { userGesture: true, site: current.context() })],
            ['share', 'Share', () => current.host.share({ kind: 'site' })],
            ['bookmark', 'Save', () => current.host.invoke('webster.bookmark', {}, { userGesture: true, site: current.context() })],
          ] as const
        ).map(([icon, label, run]) => (
          <Pressable
            key={label}
            accessibilityRole="button"
            accessibilityLabel={label}
            hitSlop={8}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
            onPress={async () => {
              const r = (await run()) as { ok: boolean; message?: string; code?: string };
              if (!r.ok && r.code !== 'cancelled' && r.code !== 'unauthenticated') toast.show(r.message ?? 'Something went wrong.');
            }}
          >
            <Icon name={icon} size={22} />
          </Pressable>
        ))}
        <MoreButton title={current.site.title} actions={() => playerReportActions({ site: current.site, pageKey: current.context().pageId, viewerId: me?.id ?? null })} />
      </View>
    ) : null;
  let surface: string | null = null;
  if (current && current.rt.status !== 'failed') surface = current.rt.theme(current.context().pageId).color('surface');
  return (
    <Stage geometry={geometry} onLayout={onLayout} surface={surface} overlay={<>{bar}<ToastView msg={toast.msg} /></>}>
      {first && geometry ? (
        <ViewportHost
          mode="feed"
          site={first}
          renderPage={renderPage}
          handleRef={handle}
          locale={me?.locale ?? 'en'}
          hasPrevSite={hasPrev}
          hasNextSite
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

export function useFeedSource(start: string | null): MobileFeedSource {
  return useMemo(() => apiFeedSource(start), [start]);
}
