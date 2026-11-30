// Unit tests of the mobile player's pure modules (A10 W5): OS appearance → Viewer, the decoded-session LRU (V-10.5),
// story view recording, the action bar toggle reducer, persistent scroll storage (V-9.4) and the data saver
// preference. React Native APIs come from tests/rn-stub.ts.
import { describe, expect, it, vi } from 'vitest';
import type { ViewportSignal } from '@webster/wir';
import { emit, rnState } from './rn-stub';
import { createAppearanceSource } from '@/player/appearance';
import { viewerOf } from '@/player/viewer';
import { SessionCache } from '@/player/sessionCache';
import { createStoryViewRecorder } from '@/player/storyViews';
import { actionBarReducer, initialActionBar, labelOf } from '@/player/actionBar';
import { createPersistentScrollStorage, type AsyncKV } from '@/player/scrollStorage';
import { createPreference } from '@/player/prefs';

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const site = {
  id: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4',
  owner: { id: 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VX' },
  viewer: { is_owner: false, following_owner: true, reactions: ['like'], bookmarked: false },
} as never;

describe('appearance (A3.13, A8.5)', () => {
  it('takes textScale from PixelRatio.getFontScale(), the colour scheme and reduced motion, and follows changes', async () => {
    rnState.fontScale = 1.3;
    rnState.colorScheme = 'dark';
    rnState.reduceMotion = true;
    const src = createAppearanceSource();
    await flush();
    expect(src.get()).toMatchObject({ textScale: 1.3, colorScheme: 'dark', reducedMotion: true });
    const seen: number[] = [];
    const off = src.subscribe(() => seen.push(src.get().textScale));
    emit.fontScale(2);
    emit.colorScheme('light');
    emit.reduceMotion(false);
    expect(src.get()).toMatchObject({ textScale: 2, colorScheme: 'light', reducedMotion: false });
    expect(seen.length).toBeGreaterThanOrEqual(1);
    // Android reports a new font scale when the app returns to the foreground.
    rnState.fontScale = 0.9;
    emit.appState('change', 'active');
    expect(src.get().textScale).toBe(0.9);
    off();
    src.dispose();
  });

  it('the site viewer carries the OS text scale (mocked getFontScale = 1.3)', async () => {
    rnState.fontScale = 1.3;
    rnState.colorScheme = 'light';
    rnState.reduceMotion = false;
    const v = viewerOf(null, site);
    expect(v.appearance.textScale).toBe(1.3);
    expect(v.appearance.colorScheme).toBe('light');
    expect(v.authenticated).toBe(false);
    const me = { id: 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW', handle: 'v', display_name: 'V', locale: 'ko-KR', timezone: 'Asia/Seoul' } as never;
    expect(viewerOf(me, site)).toMatchObject({ authenticated: true, isOwner: false, locale: 'ko-KR', relation: { following: true } });
  });
});

interface FakeSession {
  siteId: string;
  restoredFrom: string | null;
  disposed: boolean;
}

function fakeCache(capacity?: number) {
  const disposed: string[] = [];
  let n = 0;
  const cache = new SessionCache<{ siteId: string }, FakeSession>({
    ...(capacity ? { capacity } : {}),
    create: async (entry, snapshotFor) => ({ siteId: entry.siteId, restoredFrom: snapshotFor(`bld_${entry.siteId}`), disposed: false }),
    keyOf: (s) => `bld_${s.siteId}`,
    snapshotOf: (s) => `state of ${s.siteId} #${++n}`,
    dispose: (s) => {
      s.disposed = true;
      disposed.push(s.siteId);
    },
  });
  return { cache, disposed };
}

describe('session cache (V-10.5, A3.10)', () => {
  it('keeps 8 decoded sites, never evicts prev/current/next, disposes evicted ones and restores their snapshot', async () => {
    const { cache, disposed } = fakeCache();
    for (let i = 0; i < 10; i++) {
      cache.push({ siteId: `s${i}` });
      cache.setPos(i);
      await cache.load(i);
      // Next site prefetched while on i.
      expect(cache.liveCount()).toBeLessThanOrEqual(8);
      for (const j of [i - 1, i]) if (j >= 0) expect(cache.sessionAt(j)).not.toBeNull();
    }
    expect(cache.liveCount()).toBe(8);
    expect(disposed).toEqual(['s0', 's1']);
    expect(cache.sessionAt(0)).toBeNull();
    // Back to the start of the stack: s0 is decoded again with the snapshot taken at eviction.
    cache.setPos(1);
    expect((await cache.load(1))!.restoredFrom).toMatch(/^state of s1 #/);
    const s0 = (await cache.load(0))!;
    expect(s0.restoredFrom).toMatch(/^state of s0 #/);
    expect(cache.liveCount()).toBe(8);
    for (const j of [0, 1, 2]) expect(cache.sessionAt(j)).not.toBeNull(); // pinned around pos 1
  });

  it('a memory warning shrinks the cache to the pinned set (prev, current, next)', async () => {
    const { cache, disposed } = fakeCache();
    for (let i = 0; i < 7; i++) {
      cache.push({ siteId: `s${i}` });
      await cache.load(i);
    }
    cache.setPos(3);
    expect(cache.liveCount()).toBe(7);
    cache.memoryWarning();
    expect(cache.liveCount()).toBe(3);
    expect([2, 3, 4].map((j) => cache.sessionAt(j)?.siteId)).toEqual(['s2', 's3', 's4']);
    expect(disposed.sort()).toEqual(['s0', 's1', 's5', 's6']);
    // Still low on memory: loading another site keeps the pinned set only.
    cache.setPos(4);
    await cache.load(5);
    expect(cache.liveCount()).toBe(3);
    cache.memoryRecovered();
    await cache.load(6);
    expect(cache.liveCount()).toBe(4);
  });

  it('drops the oldest back-stack entries and disposes everything on dispose', async () => {
    const { cache, disposed } = fakeCache();
    for (let i = 0; i < 4; i++) {
      cache.push({ siteId: `s${i}` });
      await cache.load(i);
    }
    cache.setPos(3);
    cache.dropFront(2);
    expect(cache.pos).toBe(1);
    expect(cache.entryAt(0)?.siteId).toBe('s2');
    cache.disposeAll();
    expect(disposed.sort()).toEqual(['s0', 's1', 's2', 's3']);
  });
});

const view = (pageIndex: number, pageCount: number): ViewportSignal =>
  ({ name: 'page_view', siteId: 'sit_x', buildId: 'bld_x', mode: 'standalone', visitId: 'v', at: 1, pageId: `p${pageIndex}`, pageIndex, pageCount, entry: 'next' }) as ViewportSignal;

describe('story view recording (G3.STORY, G8.5)', () => {
  const STORY = 'sto_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
  it('records page_index on each page view and completed on the last page', async () => {
    const call = vi.fn(async () => undefined);
    const rec = createStoryViewRecorder({ api: { call }, storyId: STORY, ownerId: 'usr_owner', viewerId: () => 'usr_viewer' });
    rec(view(0, 3));
    rec(view(0, 3)); // same page again (resume): not recorded twice in a row
    rec(view(1, 3));
    rec(view(2, 3));
    rec({ name: 'page_dwell_ms' } as ViewportSignal);
    await flush();
    expect(call.mock.calls).toEqual([
      ['recordStoryView', { path: { storyId: STORY }, body: { page_index: 0, completed: false } }],
      ['recordStoryView', { path: { storyId: STORY }, body: { page_index: 1, completed: false } }],
      ['recordStoryView', { path: { storyId: STORY }, body: { page_index: 2, completed: true } }],
    ]);
  });

  it('never records the owner or an anonymous viewer, and swallows API errors', async () => {
    const call = vi.fn(async () => {
      throw Object.assign(new Error('rate limited'), { status: 429 });
    });
    const owner = createStoryViewRecorder({ api: { call }, storyId: STORY, ownerId: 'usr_owner', viewerId: () => 'usr_owner' });
    owner(view(0, 1));
    const anon = createStoryViewRecorder({ api: { call }, storyId: STORY, ownerId: 'usr_owner', viewerId: () => null });
    anon(view(0, 1));
    expect(call).not.toHaveBeenCalled();
    const viewer = createStoryViewRecorder({ api: { call }, storyId: STORY, ownerId: 'usr_owner', viewerId: () => 'usr_viewer' });
    viewer(view(0, 1));
    await flush();
    expect(call).toHaveBeenCalledTimes(1);
  });
});

describe('action bar state (G8.2)', () => {
  it('starts from site.viewer, toggles optimistically both ways, settles from the server and rolls back on failure', () => {
    let s = initialActionBar({ following_owner: true, reactions: ['like'], bookmarked: false } as never);
    expect(s).toMatchObject({ following: true, liked: true, bookmarked: false });
    expect(labelOf('follow', s)).toBe('Following');
    s = actionBarReducer(s, { type: 'toggle', key: 'follow' });
    expect(s.following).toBe(false);
    expect(s.pending.follow).toBe(true); // previous value kept for rollback
    expect(actionBarReducer(s, { type: 'toggle', key: 'follow' })).toBe(s); // a second tap while pending is ignored
    s = actionBarReducer(s, { type: 'settle', key: 'follow', value: false });
    expect(s.following).toBe(false);
    expect(s.pending.follow).toBeUndefined();
    s = actionBarReducer(s, { type: 'toggle', key: 'follow' });
    expect(s.following).toBe(true);
    s = actionBarReducer(s, { type: 'settle', key: 'follow', value: true });
    // like → unlike fails: rolled back
    s = actionBarReducer(s, { type: 'toggle', key: 'like' });
    expect(s.liked).toBe(false);
    s = actionBarReducer(s, { type: 'rollback', key: 'like' });
    expect(s.liked).toBe(true);
    expect(s.pending.like).toBeUndefined();
    // save → saved; the server answer wins
    s = actionBarReducer(s, { type: 'toggle', key: 'bookmark' });
    expect([s.bookmarked, labelOf('bookmark', s)]).toEqual([true, 'Saved']);
    s = actionBarReducer(s, { type: 'settle', key: 'bookmark', value: true });
    s = actionBarReducer(s, { type: 'toggle', key: 'bookmark' });
    expect(labelOf('bookmark', s)).toBe('Save');
    expect(initialActionBar(null)).toMatchObject({ following: false, liked: false, bookmarked: false });
  });
});

function memoryKV(): AsyncKV & { data: Map<string, string>; getItem(k: string): Promise<string | null> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (k) => data.get(k) ?? null,
    getAllKeys: async () => [...data.keys()],
    multiGet: async (keys) => keys.map((k) => [k, data.get(k) ?? null] as [string, string | null]),
    setItem: async (k, v) => void data.set(k, v),
    removeItem: async (k) => void data.delete(k),
    multiRemove: async (keys) => keys.forEach((k) => data.delete(k)),
  };
}

describe('persistent scroll storage (A3.6, V-9.4)', () => {
  it('hydrates wv:scroll:* entries, drops those older than 24 h and writes through', async () => {
    const kv = memoryKV();
    const now = 10 * 86_400_000;
    kv.data.set('wv:scroll:sit_a:p0:bld_1', JSON.stringify({ scrollTop: 10, ratio: 0.1, savedAt: now - 1000 }));
    kv.data.set('wv:scroll:sit_a:p1:bld_1', JSON.stringify({ scrollTop: 10, ratio: 0.1, savedAt: now - 25 * 3_600_000 }));
    kv.data.set('other', 'x');
    const { storage, ready } = createPersistentScrollStorage(kv, () => now);
    expect(storage.getItem('wv:scroll:sit_a:p0:bld_1')).toBeNull(); // not hydrated yet
    await ready;
    expect(JSON.parse(storage.getItem('wv:scroll:sit_a:p0:bld_1')!)).toMatchObject({ scrollTop: 10 });
    expect(storage.getItem('wv:scroll:sit_a:p1:bld_1')).toBeNull();
    expect(kv.data.has('wv:scroll:sit_a:p1:bld_1')).toBe(false);
    expect(kv.data.get('other')).toBe('x');
    const fresh = JSON.stringify({ scrollTop: 5, ratio: 0, savedAt: now - 5 });
    storage.setItem('wv:scroll:sit_b:p0:bld_2', fresh);
    storage.removeItem('wv:scroll:sit_a:p0:bld_1');
    await flush();
    expect(kv.data.has('wv:scroll:sit_b:p0:bld_2')).toBe(true);
    expect(kv.data.has('wv:scroll:sit_a:p0:bld_1')).toBe(false);
    // A new process sees what the previous one saved.
    const again = createPersistentScrollStorage(kv, () => now);
    await again.ready;
    expect(again.storage.getItem('wv:scroll:sit_b:p0:bld_2')).toBe(fresh);
  });
});

describe('data saver preference', () => {
  it('defaults off, persists and notifies', async () => {
    const kv = memoryKV();
    const pref = createPreference('webster:player:dataSaver', false);
    await pref.attach(kv);
    expect(pref.get()).toBe(false);
    const seen: boolean[] = [];
    pref.subscribe(() => seen.push(pref.get()));
    pref.set(true);
    await flush();
    expect(seen).toEqual([true]);
    expect(kv.data.get('webster:player:dataSaver')).toBe('true');
    const next = createPreference('webster:player:dataSaver', false);
    await next.attach(kv);
    expect(next.get()).toBe(true);
  });
});
