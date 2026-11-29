import { describe, expect, it } from 'vitest';
import {
  BundleCache,
  LruCache,
  TouchTracker,
  WheelGate,
  captureScrollEntry,
  computeRestoreScrollTop,
  createScrollRestoreStore,
  edgeIndicatorLabel,
  entryScrollTop,
  keyScrollDelta,
  landmarkLabel,
  pagingKeyFrom,
  parseScrollRestoreKey,
  screenReaderActions,
  scrollRestoreKey,
  skipControlLabel,
  type StorageLike,
} from '../src/index.js';

class MemStorage implements StorageLike {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

describe('scroll restoration (§9)', () => {
  it('keys are siteId:pageId:buildId', () => {
    expect(scrollRestoreKey('sit_A', 'home', 'bld_1')).toBe('sit_A:home:bld_1');
    expect(scrollRestoreKey('sit_A', 'home', 'preview')).toBe('sit_A:home:preview');
    expect(parseScrollRestoreKey('sit_A:home:bld_1')).toEqual({ siteId: 'sit_A', pageId: 'home', buildId: 'bld_1' });
    expect(parseScrollRestoreKey('a:b')).toBeNull();
  });
  it('a different build never restores', () => {
    const st = createScrollRestoreStore();
    st.save('sit_A:home:bld_1', captureScrollEntry({ scrollTop: 500, scrollHeight: 2000, clientHeight: 800 }, Date.now()));
    expect(st.load('sit_A:home:bld_1')?.scrollTop).toBe(500);
    expect(st.load('sit_A:home:bld_2')).toBeNull();
  });
  it('LRU of 256, session persistence under wv:scroll:<key>, 24 h TTL', () => {
    let now = 1_000_000;
    const storage = new MemStorage();
    const st = createScrollRestoreStore({ now: () => now, storage });
    for (let i = 0; i < 257; i++) st.save(`s:p${i}:b`, captureScrollEntry({ scrollTop: i, scrollHeight: 2000, clientHeight: 800 }, now));
    expect(st.size).toBe(256);
    expect(storage.getItem('wv:scroll:s:p0:b')).toBeNull(); // evicted from both
    expect(JSON.parse(storage.getItem('wv:scroll:s:p256:b')!)).toMatchObject({ scrollTop: 256, ratio: 256 / 1200, scrollHeight: 2000 });
    // a fresh store (page reload) reads session storage
    const st2 = createScrollRestoreStore({ now: () => now, storage });
    expect(st2.load('s:p10:b')?.scrollTop).toBe(10);
    now += 24 * 3600 * 1000 + 1;
    expect(st2.load('s:p11:b')).toBeNull();
    expect(storage.getItem('wv:scroll:s:p11:b')).toBeNull();
  });
  it('survives a throwing storage', () => {
    const bad: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    const st = createScrollRestoreStore({ storage: bad });
    st.save('a:b:c', captureScrollEntry({ scrollTop: 1, scrollHeight: 10, clientHeight: 5 }, Date.now()));
    expect(st.load('a:b:c')?.scrollTop).toBe(1);
    expect(st.load('x:y:z')).toBeNull();
  });
  it('V-9.5 algorithm: anchor, then ratio on > 10 % height change, else clamped scrollTop', () => {
    const e = captureScrollEntry({ scrollTop: 600, scrollHeight: 2000, clientHeight: 800 }, 0, { key: 's1/s0', offset: 30 });
    expect(e).toMatchObject({ ratio: 0.5, anchorKey: 's1/s0', anchorOffset: 30 });
    expect(computeRestoreScrollTop(e, { scrollTop: 0, scrollHeight: 2000, clientHeight: 800 }, (k) => (k === 's1/s0' ? 700 : null))).toBe(730);
    expect(computeRestoreScrollTop(e, { scrollTop: 0, scrollHeight: 2000, clientHeight: 800 }, () => null)).toBe(600);
    expect(computeRestoreScrollTop(e, { scrollTop: 0, scrollHeight: 2199, clientHeight: 800 })).toBe(600); // +9.95 %
    expect(computeRestoreScrollTop(e, { scrollTop: 0, scrollHeight: 2201, clientHeight: 800 })).toBeCloseTo(700.5, 5); // ratio
    expect(computeRestoreScrollTop({ ...e, anchorKey: undefined, scrollTop: 5000 }, { scrollTop: 0, scrollHeight: 2000, clientHeight: 800 })).toBe(1200);
    expect(entryScrollTop('bottom', { scrollTop: 0, scrollHeight: 2000, clientHeight: 800 })).toBe(1200);
    expect(entryScrollTop('top', { scrollTop: 900, scrollHeight: 2000, clientHeight: 800 })).toBe(0);
  });
});

describe('caches (§10)', () => {
  it('LRU evicts least recently used, respects pins', () => {
    const ev: string[] = [];
    const c = new LruCache<string, number>(3, (k) => ev.push(k));
    c.set('a', 1);
    c.set('b', 2);
    c.set('c', 3);
    c.get('a');
    c.set('d', 4);
    expect(ev).toEqual(['b']);
    c.pin('c');
    c.set('e', 5);
    expect(ev).toEqual(['b', 'a']);
    expect(c.keys()).toEqual(['c', 'd', 'e']);
    expect(() => new LruCache(0)).toThrow();
  });
  it('bundle cache: 8 decoded bundles, window pinned, 3 under memory pressure', () => {
    const evicted: string[] = [];
    const bc = new BundleCache<string>(undefined, (e) => evicted.push(e.buildId));
    expect(bc.capacity).toBe(8);
    for (let i = 0; i < 10; i++) bc.put({ buildId: `b${i}`, siteId: `s${i}`, bundle: `x${i}`, snapshot: null });
    expect(bc.size).toBe(8);
    expect(evicted).toEqual(['b0', 'b1']);
    bc.pinWindow('b2', 'b3', 'b4');
    bc.setMemoryPressure(true);
    expect(bc.buildIds().sort()).toEqual(['b2', 'b3', 'b4']);
    bc.saveSnapshot('b2', '{"state":1}');
    expect(bc.get('b2')?.snapshot).toBe('{"state":1}');
    bc.setMemoryPressure(false);
    expect(bc.capacity).toBe(8);
  });
});

describe('touch tracker (§4.1, §7.2)', () => {
  it('locks the axis after 8 px', () => {
    const t = new TouchTracker();
    t.start(0, 100, 500, { atTop: false, atBottom: false });
    expect(t.move(5, 104, 504, { atTop: false, atBottom: false }).axis).toBeNull();
    expect(t.move(10, 112, 503, { atTop: false, atBottom: false }).axis).toBe('x');
    expect(t.move(20, 112, 200, { atTop: false, atBottom: true }).overscroll).toBeNull(); // x-locked never overscrolls
  });
  it('measures raw travel beyond the edge from the moment the edge was reached', () => {
    const t = new TouchTracker();
    const mid = { atTop: false, atBottom: false };
    const bottom = { atTop: false, atBottom: true };
    t.start(0, 100, 600, mid);
    t.move(10, 100, 580, mid);
    expect(t.move(20, 100, 550, bottom).overscroll).toBeNull(); // edge reached here (anchor 550)
    expect(t.move(30, 100, 500, bottom).overscroll).toEqual({ edge: 'bottom', distancePx: 50 });
    expect(t.move(40, 100, 560, bottom).overscroll).toEqual({ edge: 'bottom', distancePx: 0 });
    expect(t.move(50, 100, 570, bottom).overscroll).toBeNull();
  });
  it('a non-scrollable page reports both directions from the start point', () => {
    const t = new TouchTracker();
    const both = { atTop: true, atBottom: true };
    t.start(0, 100, 400, both);
    expect(t.move(10, 100, 300, both).overscroll).toEqual({ edge: 'bottom', distancePx: 100 });
    const u = new TouchTracker();
    u.start(0, 100, 400, both);
    expect(u.move(10, 100, 480, both).overscroll).toEqual({ edge: 'top', distancePx: 80 });
  });
  it('consumed (nested scroller) and multi-pointer gestures never overscroll', () => {
    const t = new TouchTracker();
    t.start(0, 100, 400, { atTop: true, atBottom: true });
    t.consumed = true;
    expect(t.move(10, 100, 300, { atTop: true, atBottom: true }).overscroll).toBeNull();
    const m = new TouchTracker();
    m.start(0, 100, 400, { atTop: true, atBottom: true }, 390, 2);
    expect(m.move(10, 100, 300, { atTop: true, atBottom: true }).overscroll).toBeNull();
  });
  it('velocity over the last 100 ms, positive when the finger moves up', () => {
    const t = new TouchTracker();
    const e = { atTop: false, atBottom: false };
    t.start(0, 100, 800, e);
    t.move(100, 100, 700, e);
    t.move(150, 100, 650, e);
    t.move(200, 100, 560, e);
    expect(t.end(200)).toBeCloseTo((700 - 560) / 100, 10);
    const s = new TouchTracker();
    s.start(0, 0, 100, e);
    s.move(50, 0, 160, e);
    expect(s.end(60)).toBeCloseTo(-60 / 50, 10);
  });
  it('flags gestures starting in the OS back-gesture zone (V-4.4)', () => {
    const t = new TouchTracker();
    t.start(0, 10, 100, { atTop: false, atBottom: false }, 390);
    expect(t.inOsEdgeZone).toBe(true);
    t.start(0, 200, 100, { atTop: false, atBottom: false }, 390);
    expect(t.inOsEdgeZone).toBe(false);
  });
});

describe('wheel gate (V-4.8, V-7.5)', () => {
  it('a stream consumed by a nested scroller never pages, a new stream after ≥ 150 ms may', () => {
    const g = new WheelGate();
    expect(g.accept(0, true)).toBe(false);
    expect(g.accept(50, false)).toBe(false); // nested hit its edge mid-stream
    expect(g.accept(199, false)).toBe(false);
    expect(g.accept(349, false)).toBe(true); // gap 150 → new stream
    expect(g.accept(360, true)).toBe(false);
  });
});

describe('keyboard mapping', () => {
  it('maps keys and modifiers', () => {
    expect(pagingKeyFrom({ key: ' ' })).toBe('Space');
    expect(pagingKeyFrom({ key: ' ', shiftKey: true })).toBe('ShiftSpace');
    expect(pagingKeyFrom({ key: 'PageDown' })).toBe('PageDown');
    expect(pagingKeyFrom({ key: 'ArrowDown', ctrlKey: true })).toBeNull();
    expect(pagingKeyFrom({ key: 'j' })).toBe('j');
    expect(pagingKeyFrom({ key: 'J', shiftKey: true })).toBeNull();
    expect(pagingKeyFrom({ key: 'k', metaKey: true })).toBeNull();
    expect(pagingKeyFrom({ key: 'a' })).toBeNull();
    expect(keyScrollDelta('PageDown', 800)).toBe(700);
    expect(keyScrollDelta('ArrowUp', 800)).toBe(-40);
  });
});

describe('a11y model (§11)', () => {
  it('landmarks, skip control, actions and edge labels', () => {
    expect(landmarkLabel({ locale: 'en', linearPosition: 1, linearCount: 5, title: 'Work' })).toBe('Page 2 of 5 — Work');
    expect(landmarkLabel({ locale: 'ko-KR', linearPosition: 1, linearCount: 5, title: '작업' })).toBe('5페이지 중 2페이지 — 작업');
    expect(landmarkLabel({ locale: 'en', linearPosition: -1, linearCount: 5, title: 'Secret', hidden: true })).toBe('Secret');
    expect(skipControlLabel({ locale: 'en', mode: 'standalone', isLastPage: false, hasNextSite: false })).toBe('Skip to next page');
    expect(skipControlLabel({ locale: 'en', mode: 'standalone', isLastPage: true, hasNextSite: false })).toBe('Skip to end of site');
    expect(skipControlLabel({ locale: 'en', mode: 'feed', isLastPage: true, hasNextSite: true })).toBe('Skip to next site');
    expect(skipControlLabel({ locale: 'ko', mode: 'feed', isLastPage: false, hasNextSite: true })).toBe('다음 페이지로 건너뛰기');
    expect(screenReaderActions({ locale: 'en', mode: 'feed', canNext: true, canPrev: false, hasNextSite: true, hasPrevSite: true }).map((a) => a.label)).toEqual(['Next page', 'Next site', 'Previous site']);
    expect(screenReaderActions({ locale: 'en', mode: 'standalone', canNext: true, canPrev: true, hasNextSite: true, hasPrevSite: true }).map((a) => a.name)).toEqual(['nextPage', 'previousPage']);
    expect(edgeIndicatorLabel('ko', 'next', false)).toBe('다음 페이지');
    expect(edgeIndicatorLabel('en', 'prev', true)).toBe('Previous site');
  });
});
