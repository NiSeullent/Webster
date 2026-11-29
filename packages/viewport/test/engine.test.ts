// viewport.md §14 conformance: every row of §3.3 and every threshold boundary (just below / at / above).
import { describe, expect, it } from 'vitest';
import { SUPPRESS_REASONS, VIEWPORT_THRESHOLDS } from '@webster/wir';
import { computeEdge, dragCommitDuration, dragOffset, normaliseWheelDelta, scrollRatio, touchThreshold } from '../src/engine/engine.js';
import { H, makeSite } from './harness.js';

describe('thresholds (§2)', () => {
  it('T = max(72, 0.12·H)', () => {
    expect(touchThreshold(600)).toBe(72);
    expect(touchThreshold(844)).toBeCloseTo(101.28, 10);
    expect(touchThreshold(500)).toBe(72);
  });
  it('edges with ε = 1 (§1.1)', () => {
    expect(computeEdge({ scrollTop: 1, scrollHeight: 2000, clientHeight: 800 })).toBe('top');
    expect(computeEdge({ scrollTop: 1.01, scrollHeight: 2000, clientHeight: 800 })).toBeNull();
    expect(computeEdge({ scrollTop: 1199, scrollHeight: 2000, clientHeight: 800 })).toBe('bottom');
    expect(computeEdge({ scrollTop: 1198.9, scrollHeight: 2000, clientHeight: 800 })).toBeNull();
    expect(computeEdge({ scrollTop: 0, scrollHeight: 800, clientHeight: 800 })).toBe('both');
    expect(scrollRatio({ scrollTop: 600, scrollHeight: 2000, clientHeight: 800 })).toBe(0.5);
    expect(scrollRatio({ scrollTop: 0, scrollHeight: 800, clientHeight: 800 })).toBe(1);
  });
  it('wheel normalisation (V-4.5)', () => {
    expect(normaliseWheelDelta(3, 0, 800)).toBe(3);
    expect(normaliseWheelDelta(3, 1, 800)).toBe(48);
    expect(normaliseWheelDelta(1, 2, 800)).toBe(800);
  });
  it('drag-follow and drag commit duration (V-8.3, V-8.4)', () => {
    expect(dragOffset(100, 800)).toBe(50);
    expect(dragOffset(1000, 800)).toBe(320);
    expect(dragCommitDuration(750, 0, 320)).toBe(320);
    expect(dragCommitDuration(750, 5, 320)).toBe(160);
    expect(dragCommitDuration(750, 3, 320)).toBe(250);
  });
  it('uses the host.ts constants', () => {
    expect(new H().s.thresholds).toEqual(VIEWPORT_THRESHOLDS);
  });
});

describe('rows 1–4: scroll and edges', () => {
  it('1: idle + scroll(edge=null) → scrolling; 3: scrollEnd → idle', () => {
    const h = new H();
    h.scroll(10, 300);
    expect(h.s.name).toBe('scrolling');
    h.ev({ type: 'scrollEnd', t: 20 });
    expect(h.s.name).toBe('idle');
  });
  it('2: idle/scrolling + scroll(edge) → atEdge with edgeSince', () => {
    const h = new H();
    h.scroll(5, 0);
    expect(h.s).toMatchObject({ name: 'atEdge', edge: 'top', edgeSince: 5 });
    const h2 = new H();
    h2.scroll(5, 300);
    h2.scroll(9, 'bottom');
    expect(h2.s).toMatchObject({ name: 'atEdge', edge: 'bottom', edgeSince: 9 });
  });
  it('4: atEdge + scroll(edge=null) → scrolling, progress reset', () => {
    const h = new H();
    h.toBottom(10);
    h.over(20, 'bottom', 30);
    h.release(25, 0);
    h.over(30, 'bottom', 20);
    h.scroll(40, 500);
    expect(h.s).toMatchObject({ name: 'scrolling', edge: null, edgeSince: null, progress: 0, overscrollPx: 0 });
    expect(h.fx).toContainEqual({ type: 'overscrollVisual', direction: 'next', progress: 0 });
  });
  it('scrollEnd at an edge keeps atEdge', () => {
    const h = new H();
    h.toBottom(10);
    h.ev({ type: 'scrollEnd', t: 20 });
    expect(h.s.name).toBe('atEdge');
  });
});

describe('rows 5–12: touch', () => {
  for (const [H0, T] of [
    [600, 72],
    [844, 101.28],
  ] as const) {
    it(`5: arms at exactly T and not at T − 0.01 (H = ${H0}, T = ${T})`, () => {
      const below = new H({ viewportHeight: H0 });
      below.toBottom(10);
      below.over(20, 'bottom', T - 0.01);
      expect(below.s.name).toBe('atEdge');
      expect(below.s.progress).toBeCloseTo((T - 0.01) / T, 10);
      expect(below.fx).toEqual([{ type: 'overscrollVisual', direction: 'next', progress: (T - 0.01) / T }]);
      const at = new H({ viewportHeight: H0 });
      at.toBottom(10);
      at.over(20, 'bottom', T);
      expect(at.s).toMatchObject({ name: 'armed', direction: 'next', input: 'touch', progress: 1, overscrollPx: T });
      const above = new H({ viewportHeight: H0 });
      above.toBottom(10);
      above.over(20, 'bottom', T + 0.01);
      expect(above.s.name).toBe('armed');
    });
  }

  it('5: upward overscroll at the top of page i > 0 arms prev', () => {
    const h = new H({ pageIndex: 1 });
    h.toTop(10);
    h.over(20, 'top', 96);
    expect(h.s).toMatchObject({ name: 'armed', direction: 'prev' });
  });

  it('5: overscroll toward an edge the scroller is not at is ignored', () => {
    const h = new H();
    h.toBottom(10);
    h.over(20, 'top', 200);
    expect(h.s).toMatchObject({ name: 'atEdge', progress: 0, direction: null });
    expect(h.fx).toEqual([]);
  });

  it('6: unavailable direction → rubber band only (page 0 prev in Standalone)', () => {
    const h = new H();
    h.toTop(10);
    h.over(20, 'top', 500);
    expect(h.s).toMatchObject({ name: 'atEdge', progress: 0 });
    expect(h.fx).toEqual([{ type: 'overscrollVisual', direction: 'prev', progress: 0 }]);
    h.release(30, -5);
    expect(h.transition()).toBeUndefined();
  });

  it('7/8: disarm hysteresis at 0.85·T', () => {
    const h = new H({ viewportHeight: 600 }); // T = 72, 0.85T = 61.2
    h.toBottom(10);
    h.over(20, 'bottom', 80);
    expect(h.s.name).toBe('armed');
    h.over(30, 'bottom', 61.2);
    expect(h.s.name).toBe('armed'); // row 8 (not below)
    expect(h.s.progress).toBe(1);
    h.over(40, 'bottom', 61.19);
    expect(h.s.name).toBe('atEdge'); // row 7
    expect(h.s.progress).toBeCloseTo(61.19 / 72, 10);
    h.over(50, 'bottom', 71.99);
    expect(h.s.name).toBe('atEdge'); // re-arming needs T again
    h.over(60, 'bottom', 72);
    expect(h.s.name).toBe('armed');
  });

  it('9: armed + release → transitioning; commit effects', () => {
    const h = new H();
    h.toBottom(10);
    h.over(20, 'bottom', 120);
    const fx = h.release(30, 0.2);
    expect(h.s).toMatchObject({ name: 'transitioning', direction: 'next', input: 'touch', target: { kind: 'page', pageIndex: 1, entry: 'top' } });
    expect(h.types(fx)).toEqual(['saveScroll', 'startTransition']);
    expect(fx[0]).toEqual({ type: 'saveScroll', key: 'sit_A:p0:bld_1', pageIndex: 0, siteKey: 'sit_A:bld_1' });
  });

  it('10: fling commits at v = 0.9 with dist = 24; not at v = 0.89 or dist = 23 (row 11)', () => {
    const ok = new H();
    ok.toBottom(10);
    ok.over(20, 'bottom', 24);
    ok.release(30, 0.9);
    expect(ok.s.name).toBe('transitioning');
    for (const [d, v] of [
      [24, 0.89],
      [23, 0.9],
      [23, 5],
      [24, -0.9],
    ] as const) {
      const h = new H();
      h.toBottom(10);
      h.over(20, 'bottom', d);
      const fx = h.release(30, v);
      expect(h.s.name, `${d}/${v}`).toBe('atEdge');
      expect(h.s.progress).toBe(0);
      expect(fx).toContainEqual({ type: 'overscrollVisual', direction: 'next', progress: 0 });
    }
    const up = new H({ pageIndex: 1 });
    up.toTop(10);
    up.over(20, 'top', 24);
    up.release(30, -0.9); // finger moving down = toward prev
    expect(up.s).toMatchObject({ name: 'transitioning', direction: 'prev', target: { kind: 'page', pageIndex: 0, entry: 'bottom' } });
  });

  it('V-3.2: momentum arrival at the edge followed by release never pages', () => {
    const h = new H();
    h.ev({ type: 'gestureStart', t: 0, pointers: 1 });
    h.scroll(10, 400, 2400, 800, 'user');
    h.release(20, 4); // fling, finger lifted
    h.scroll(100, 1000, 2400, 800, 'momentum');
    h.scroll(200, 'bottom', 2400, 800, 'momentum');
    expect(h.s.name).toBe('atEdge');
    h.release(210, 4);
    expect(h.s.name).toBe('atEdge');
    expect(h.transition(h.all)).toBeUndefined();
  });

  it('V-3.3: dragging content to the edge and on beyond may arm', () => {
    const h = new H();
    h.ev({ type: 'gestureStart', t: 0, pointers: 1 });
    h.scroll(10, 1000);
    h.scroll(20, 'bottom');
    h.over(30, 'bottom', 110);
    expect(h.s.name).toBe('armed');
  });

  it('12: gestureCancel or a second pointer resets', () => {
    for (const e of [
      { type: 'gestureCancel', t: 30 } as const,
      { type: 'gestureStart', t: 30, pointers: 2 } as const,
    ]) {
      const h = new H();
      h.toBottom(10);
      h.over(20, 'bottom', 200);
      const fx = h.ev(e);
      expect(h.s).toMatchObject({ name: 'atEdge', progress: 0, overscrollPx: 0 });
      expect(fx).toContainEqual({ type: 'overscrollVisual', direction: 'next', progress: 0 });
      h.release(40, 0);
      expect(h.s.name).toBe('atEdge');
    }
  });
});

describe('rows 13–14: wheel (§4.2)', () => {
  /** At the bottom since t = 0 (scroll arrived there at 0). */
  const atBottom = (cfg = {}) => {
    const h = new H(cfg);
    h.scroll(-5, 400);
    h.scroll(0, 'bottom');
    return h;
  };

  it('edge latch: deltas within 200 ms of reaching the edge are discarded', () => {
    const h = atBottom();
    h.wheel(50, 100);
    h.wheel(199, 100);
    expect(h.s.progress).toBe(0);
    expect(h.s.name).toBe('atEdge');
    h.wheel(200, 100); // t − edgeSince = 200 → eligible
    expect(h.s.progress).toBeCloseTo(100 / 120, 10);
  });

  it('13: commits when Σ ≥ 120 inside 300 ms; 14: progress below', () => {
    const h = atBottom();
    h.wheel(300, 60);
    expect(h.fx).toEqual([{ type: 'overscrollVisual', direction: 'next', progress: 0.5 }]);
    h.wheel(350, 59.99);
    expect(h.s.name).toBe('atEdge');
    h.wheel(360, 0.01);
    expect(h.s).toMatchObject({ name: 'transitioning', input: 'wheel' });
  });

  it('the 300 ms window slides', () => {
    const h = atBottom();
    h.wheel(300, 100);
    h.wheel(600, 19.99); // 300 → excluded (t − 300 = 300, window is (t−300, t])
    expect(h.s.name).toBe('atEdge');
    expect(h.s.progress).toBeCloseTo(19.99 / 120, 10);
    h.wheel(899, 100.01); // 600 still inside
    expect(h.s.name).toBe('transitioning');
  });

  it('an opposite delta resets the sum', () => {
    const h = new H({ pageIndex: 1 });
    h.short(0); // edge both: both directions are paging directions
    h.wheel(300, 100);
    h.wheel(310, -10);
    expect(h.s.direction).toBe('prev');
    h.wheel(320, 100);
    expect(h.s.name).toBe('atEdge');
    expect(h.s.progress).toBeCloseTo(100 / 120, 10);
  });

  it('cooldown: no wheel paging until transitionEnd + 450 ms; settling ignores wheel (row 24)', () => {
    const h = atBottom({ site: makeSite(4) });
    h.wheel(300, 120);
    expect(h.s.name).toBe('transitioning');
    h.end(1000);
    expect(h.s).toMatchObject({ name: 'settling', cooldownUntil: 1450, edgeSince: 1000 });
    h.wheel(1100, 500); // row 24
    expect(h.s.name).toBe('settling');
    expect(h.s.wheel.samples).toEqual([]);
    h.ev({ type: 'tick', t: 1150 });
    h.short(1151); // new page is short: edge both
    expect(h.s.name).toBe('atEdge');
    h.wheel(1449, 500);
    expect(h.s.name).toBe('atEdge');
    expect(h.s.progress).toBe(0);
    h.wheel(1450, 120);
    expect(h.s).toMatchObject({ name: 'transitioning', target: { kind: 'page', pageIndex: 2 } });
  });

  it('ignores ctrl (pinch), horizontal-dominant and zero deltas', () => {
    const h = atBottom();
    h.wheel(300, 500, { ctrlKey: true });
    h.wheel(310, 100, { deltaX: 101 });
    h.wheel(320, 0);
    expect(h.s.progress).toBe(0);
    expect(h.s.name).toBe('atEdge');
  });

  it('wheel away from the paging edge does nothing (native scroll)', () => {
    const h = atBottom();
    h.wheel(300, -500);
    expect(h.s.progress).toBe(0);
    expect(h.s.name).toBe('atEdge');
  });

  it('Embed: wheel paging is off by default and opt-in (V-6.14)', () => {
    const off = atBottom({ mode: 'embed' });
    off.wheel(300, 500);
    expect(off.s.name).toBe('atEdge');
    const on = atBottom({ mode: 'embed', prefs: { wheelPaging: true } });
    on.wheel(300, 500);
    expect(on.s.name).toBe('transitioning');
  });

  it('idle/scrolling wheel never pages', () => {
    const h = new H();
    h.scroll(0, 400);
    h.wheel(500, 1000);
    expect(h.s.name).toBe('scrolling');
  });
});

describe('rows 15–16: keyboard (§4.3)', () => {
  it('15: PageDown / Space / ArrowDown at the bottom edge page next', () => {
    for (const k of ['PageDown', 'Space', 'ArrowDown'] as const) {
      const h = new H();
      h.toBottom(10);
      h.key(20, k);
      expect(h.s, k).toMatchObject({ name: 'transitioning', input: 'key', direction: 'next' });
    }
  });
  it('15: PageUp / ShiftSpace / ArrowUp at the top edge page prev (entering the bottom)', () => {
    for (const k of ['PageUp', 'ShiftSpace', 'ArrowUp'] as const) {
      const h = new H({ pageIndex: 2 });
      h.toTop(10);
      h.key(20, k);
      expect(h.s, k).toMatchObject({ name: 'transitioning', direction: 'prev', target: { kind: 'page', pageIndex: 1, entry: 'bottom' } });
    }
  });
  it('edge keys not at the paging edge are not handled (native scroll)', () => {
    const h = new H();
    h.scroll(10, 500);
    h.key(20, 'PageDown');
    expect(h.s.name).toBe('scrolling');
    const t = new H({ pageIndex: 1 });
    t.toBottom(10);
    t.key(20, 'PageUp');
    expect(t.s.name).toBe('atEdge');
  });
  it('V-4.9: repeat never pages; consumedByTarget never pages', () => {
    const h = new H();
    h.toBottom(10);
    h.key(20, 'PageDown', { repeat: true });
    h.key(30, 'Space', { consumed: true });
    h.key(40, 'End', { consumed: true });
    expect(h.s.name).toBe('atEdge');
  });
  it('16: Home / End jump from idle, scrolling, atEdge, armed and settling', () => {
    const mk = (state: string) => {
      const h = new H({ site: makeSite(5), pageIndex: 2 });
      if (state === 'scrolling') h.scroll(10, 500);
      if (state === 'atEdge') h.toBottom(10);
      if (state === 'armed') {
        h.toBottom(10);
        h.over(15, 'bottom', 200);
      }
      if (state === 'settling') {
        h.toBottom(10);
        h.key(12, 'PageDown');
        h.end(400);
      }
      expect(h.s.name).toBe(state);
      return h;
    };
    for (const st of ['idle', 'scrolling', 'atEdge', 'armed', 'settling']) {
      const home = mk(st);
      home.key(500, 'Home');
      expect(home.s, st).toMatchObject({ name: 'transitioning', direction: 'prev', target: { kind: 'page', pageIndex: 0, entry: 'top' }, entryKind: 'jump' });
      const end = mk(st);
      end.key(500, 'End');
      expect(end.s, st).toMatchObject({ name: 'transitioning', direction: 'next', target: { kind: 'page', pageIndex: 4, entry: 'top' } });
    }
  });
  it('Home on page 0 and End on the last page are not handled', () => {
    const h = new H();
    h.scroll(10, 500);
    h.key(20, 'Home');
    expect(h.s.name).toBe('scrolling');
    const e = new H({ pageIndex: 2 });
    e.key(20, 'End');
    expect(e.s.name).toBe('idle');
  });
  it('j / k: Feed only, with singleKeyShortcuts, regardless of edge', () => {
    const feed = new H({ mode: 'feed', site: makeSite(3), pageIndex: 1 });
    feed.scroll(10, 500);
    feed.key(20, 'j');
    expect(feed.s).toMatchObject({ name: 'transitioning', target: { kind: 'page', pageIndex: 2 } });
    const k = new H({ mode: 'feed', site: makeSite(3), pageIndex: 1 });
    k.scroll(10, 500);
    k.key(20, 'k');
    expect(k.s).toMatchObject({ name: 'transitioning', target: { kind: 'page', pageIndex: 0, entry: 'bottom' } });
    const off = new H({ mode: 'feed', prefs: { singleKeyShortcuts: false } });
    off.key(20, 'j');
    expect(off.s.name).toBe('idle');
    const sa = new H({ mode: 'standalone' });
    sa.key(20, 'j');
    expect(sa.s.name).toBe('idle');
    const last = new H({ mode: 'feed', pageIndex: 2, hasNextSite: true });
    last.key(20, 'j');
    expect(last.s.target).toEqual({ kind: 'nextSite' });
    const first = new H({ mode: 'feed', hasPrevSite: true });
    first.key(20, 'k');
    expect(first.s.target).toEqual({ kind: 'prevSite' });
  });
});

describe('row 17–19: navigate and transitioning', () => {
  it('17: navigate from every non-transitioning state', () => {
    for (const st of ['idle', 'scrolling', 'atEdge', 'armed']) {
      const h = new H({ site: makeSite(4) });
      if (st === 'scrolling') h.scroll(10, 500);
      if (st === 'atEdge') h.toBottom(10);
      if (st === 'armed') {
        h.toBottom(10);
        h.over(12, 'bottom', 300);
      }
      h.ev({ type: 'navigate', t: 20, target: { pageId: 'p3' }, input: 'programmatic' });
      expect(h.s, st).toMatchObject({ name: 'transitioning', input: 'programmatic', target: { kind: 'page', pageIndex: 3, entry: 'top' } });
    }
  });
  it('navigate bypasses edges, thresholds and the wheel cooldown', () => {
    const h = new H({ site: makeSite(4) });
    h.toBottom(10);
    h.key(20, 'PageDown');
    h.end(400);
    h.ev({ type: 'navigate', t: 401, target: 'next', input: 'a11y' });
    expect(h.s).toMatchObject({ name: 'transitioning', input: 'a11y', target: { kind: 'page', pageIndex: 2 } });
  });
  it('18: navigate during transitioning is queued (latest wins) and replayed after settling', () => {
    const h = new H({ site: makeSite(5) });
    h.toBottom(10);
    h.key(20, 'PageDown');
    h.ev({ type: 'navigate', t: 30, target: 'last', input: 'programmatic' });
    h.ev({ type: 'navigate', t: 40, target: { pageId: 'p3' }, input: 'programmatic' });
    expect(h.s.queued).toMatchObject({ target: { pageId: 'p3' } });
    h.end(400);
    expect(h.s.pageIndex).toBe(1);
    h.ev({ type: 'tick', t: 549 });
    expect(h.s.name).toBe('settling');
    h.ev({ type: 'tick', t: 550 });
    expect(h.s).toMatchObject({ name: 'transitioning', target: { kind: 'page', pageIndex: 3 }, queued: null });
  });
  it('19: touch, wheel and key are ignored while transitioning', () => {
    const h = new H();
    h.toBottom(10);
    h.key(20, 'PageDown');
    const snap = h.s;
    h.over(30, 'bottom', 500);
    h.release(31, 9);
    h.wheel(40, 900);
    h.key(50, 'End');
    h.key(51, 'PageDown');
    expect(h.s.name).toBe('transitioning');
    expect(h.s.target).toEqual(snap.target);
    expect(h.all.filter((f) => f.type === 'startTransition')).toHaveLength(1);
  });
  it('programmatic navigate never leaves the site (§4.4)', () => {
    const feed = new H({ mode: 'feed', pageIndex: 2, hasNextSite: true });
    feed.ev({ type: 'navigate', t: 10, target: 'next', input: 'programmatic' });
    expect(feed.s.name).toBe('idle');
    expect(feed.fx).toEqual([{ type: 'navigateRefused', code: 'not_supported' }]);
    const feedEnd = new H({ mode: 'feed', pageIndex: 2, hasNextSite: false });
    feedEnd.ev({ type: 'navigate', t: 10, target: 'next', input: 'programmatic' });
    expect(feedEnd.fx).toEqual([{ type: 'navigateRefused', code: 'not_supported' }]);
    const site = new H({ mode: 'feed', hasNextSite: true });
    site.ev({ type: 'navigate', t: 10, target: 'nextSite', input: 'programmatic' });
    expect(site.fx).toEqual([{ type: 'navigateRefused', code: 'not_supported' }]);
    const sa = new H({ mode: 'standalone', pageIndex: 2 });
    sa.ev({ type: 'navigate', t: 10, target: 'next', input: 'programmatic' });
    expect(sa.s.target).toEqual({ kind: 'endCard' });
    const a11y = new H({ mode: 'feed', pageIndex: 2, hasNextSite: true });
    a11y.ev({ type: 'navigate', t: 10, target: 'next', input: 'a11y' });
    expect(a11y.s.target).toEqual({ kind: 'nextSite' });
    const unknown = new H();
    unknown.ev({ type: 'navigate', t: 10, target: { pageId: 'nope' }, input: 'programmatic' });
    expect(unknown.fx).toEqual([{ type: 'navigateRefused', code: 'not_found' }]);
  });
});

describe('rows 20–23: settle', () => {
  it('20: transitionEnd → settling with effects in V-13.2 order', () => {
    const h = new H({ site: makeSite(3) });
    h.toBottom(10);
    h.key(20, 'PageDown');
    const fx = h.end(400);
    expect(h.s).toMatchObject({ name: 'settling', pageIndex: 1, onEndCard: false, cooldownUntil: 850, edgeSince: 400, settleStart: 400 });
    expect(h.types(fx)).toEqual(['signal:page_dwell_ms', 'signal:page_view', 'focusPage', 'announce']);
    expect(fx[3]).toEqual({ type: 'announce', message: 'Page 2 of 3 — Page 1' });
  });
  it('23: tick before 150 ms stays settling; at 150 ms → atEdge (edge) or idle', () => {
    const h = new H();
    h.toBottom(10);
    h.key(20, 'PageDown');
    h.end(400);
    expect(h.s.wakeAt).toBe(550);
    h.ev({ type: 'tick', t: 549 });
    expect(h.s.name).toBe('settling');
    h.ev({ type: 'tick', t: 550 });
    expect(h.s.name).toBe('atEdge'); // entered at the top
    const i = new H();
    i.toBottom(10);
    i.key(20, 'PageDown');
    i.end(400);
    i.scroll(401, 300, 2400, 800, 'programmatic');
    i.ev({ type: 'tick', t: 550 });
    expect(i.s.name).toBe('idle');
  });
  it('21: transitionFailed(endOfFeed) → feed end card, hasNextSite false', () => {
    const h = new H({ mode: 'feed', pageIndex: 2, hasNextSite: true });
    h.toBottom(10);
    h.key(20, 'PageDown');
    expect(h.s.target).toEqual({ kind: 'nextSite' });
    const fx = h.ev({ type: 'transitionFailed', t: 100, reason: 'endOfFeed' });
    expect(h.s).toMatchObject({ name: 'settling', onEndCard: true, surface: 'endCard', hasNextSite: false });
    expect(h.types(fx)).toContain('announce');
    expect(fx.find((f) => f.type === 'announce')).toEqual({ type: 'announce', message: "You're all caught up" });
  });
  it('22: transitionFailed(loadFailed) → the site stays current with an announcement', () => {
    const h = new H({ mode: 'feed', pageIndex: 2, hasNextSite: true });
    h.toBottom(10);
    h.key(20, 'PageDown');
    const fx = h.ev({ type: 'transitionFailed', t: 100, reason: 'loadFailed' });
    expect(h.s).toMatchObject({ name: 'settling', pageIndex: 2, surface: 'page', target: null });
    expect(fx).toEqual([{ type: 'announce', message: "Couldn't load the next site" }]);
  });
});

describe('rows 25–26: bounds and suppressions', () => {
  it('25: siteBounds updates Feed bounds only', () => {
    const f = new H({ mode: 'feed' });
    f.ev({ type: 'siteBounds', t: 1, hasPrev: true, hasNext: false });
    expect(f.s).toMatchObject({ hasPrevSite: true, hasNextSite: false });
    const s = new H({ mode: 'standalone' });
    s.ev({ type: 'siteBounds', t: 1, hasPrev: true, hasNext: true });
    expect(s.s).toMatchObject({ hasPrevSite: false, hasNextSite: false });
  });
  it('26: suppress while armed → atEdge, visual reset', () => {
    const h = new H();
    h.toBottom(10);
    h.over(20, 'bottom', 300);
    const fx = h.ev({ type: 'suppress', t: 30, reason: 'textSelection', active: true });
    expect(h.s).toMatchObject({ name: 'atEdge', progress: 0, suppressed: ['textSelection'] });
    expect(fx).toEqual([{ type: 'overscrollVisual', direction: 'next', progress: 0 }]);
    h.release(40, 0);
    expect(h.s.name).toBe('atEdge');
  });
  for (const reason of SUPPRESS_REASONS) {
    it(`V-3.1: ${reason} blocks touch, wheel and key; navigate ${reason === 'modal' ? 'is refused' : 'still works'}`, () => {
      const h = new H({ site: makeSite(4) });
      h.scroll(-5, 400);
      h.scroll(0, 'bottom');
      h.ev({ type: 'suppress', t: 1, reason, active: true });
      h.over(10, 'bottom', 500);
      h.release(11, 5);
      h.wheel(300, 500);
      h.key(310, 'PageDown');
      h.key(311, 'End');
      expect(h.s.name).toBe('atEdge');
      expect(h.transition(h.all)).toBeUndefined();
      h.ev({ type: 'navigate', t: 320, target: 'next', input: 'programmatic' });
      if (reason === 'modal') {
        expect(h.s.name).toBe('atEdge');
        expect(h.fx).toEqual([{ type: 'navigateRefused', code: 'modal' }]);
      } else {
        expect(h.s.name).toBe('transitioning');
      }
      h.ev({ type: 'suppress', t: 330, reason, active: false });
      expect(h.s.suppressed).toEqual([]);
    });
  }
  it('suppressions stack', () => {
    const h = new H();
    h.ev({ type: 'suppress', t: 1, reason: 'pinch', active: true });
    h.ev({ type: 'suppress', t: 2, reason: 'inputFocus', active: true });
    h.ev({ type: 'suppress', t: 3, reason: 'pinch', active: false });
    expect(h.s.suppressed).toEqual(['inputFocus']);
  });
});

describe('modes, boundaries and the end card (§1.2, §5, §6)', () => {
  it('Standalone: after the last page `next` shows the end card; prev returns to the last page bottom', () => {
    const h = new H({ pageIndex: 2 });
    h.toBottom(10);
    h.over(20, 'bottom', 200);
    h.release(30);
    expect(h.s.target).toEqual({ kind: 'endCard' });
    const fx = h.end(400);
    expect(h.s).toMatchObject({ surface: 'endCard', onEndCard: true, edge: 'both' });
    expect(h.types(fx)).toEqual(['signal:page_dwell_ms', 'signal:site_complete', 'focusPage', 'announce', 'unmountPage']);
    expect(h.s.mounted).toEqual([2]); // only the last page stays mounted behind the card
    expect(fx.find((f) => f.type === 'announce')).toEqual({ type: 'announce', message: 'End of site' });
    h.ev({ type: 'tick', t: 550 });
    h.key(600, 'PageDown');
    expect(h.s.name).toBe('atEdge'); // next unavailable from the end card
    h.key(1000, 'ArrowUp');
    expect(h.s).toMatchObject({ name: 'transitioning', direction: 'prev', target: { kind: 'page', pageIndex: 2, entry: 'bottom' } });
  });
  it('Preview behaves like Standalone with the preview end card', () => {
    const h = new H({ mode: 'preview', pageIndex: 2 });
    h.ev({ type: 'navigate', t: 1, target: 'next', input: 'programmatic' });
    const fx = h.end(400);
    expect(fx.find((f) => f.type === 'announce')).toEqual({ type: 'announce', message: 'End of site — preview' });
  });
  it('Feed: page 0 prev is unavailable without hasPrevSite, moves to the previous site with it', () => {
    const no = new H({ mode: 'feed', hasPrevSite: false });
    no.toTop(10);
    no.over(20, 'top', 500);
    expect(no.fx).toEqual([{ type: 'overscrollVisual', direction: 'prev', progress: 0 }]);
    const yes = new H({ mode: 'feed', hasPrevSite: true });
    yes.toTop(10);
    yes.over(20, 'top', 500);
    yes.release(30);
    expect(yes.s.target).toEqual({ kind: 'prevSite' });
    expect(yes.transition(yes.fx)).toMatchObject({ style: 'slide', durationMs: 320 });
  });
  it('Feed: last page next → next site, or the feed end card when the feed is exhausted', () => {
    const h = new H({ mode: 'feed', pageIndex: 2, hasNextSite: false });
    h.toBottom(10);
    h.key(20, 'PageDown');
    expect(h.s.target).toEqual({ kind: 'endCard' });
  });
  it('Feed site handover: siteReady before or after transitionEnd; signals and new visit', () => {
    for (const order of ['readyFirst', 'endFirst']) {
      const h = new H({ mode: 'feed', site: makeSite(2), pageIndex: 1, hasNextSite: true });
      h.toBottom(10);
      h.key(20, 'PageDown');
      const B = makeSite(3, {}, 'sit_B', 'bld_9');
      const ready = { type: 'siteReady', t: 0, site: B, visitId: 'v2', hasPrevSite: true } as const;
      let fx;
      if (order === 'readyFirst') {
        h.ev({ ...ready, t: 100 });
        expect(h.s.name).toBe('transitioning');
        fx = h.end(400);
      } else {
        h.end(400);
        expect(h.s).toMatchObject({ name: 'transitioning', awaitingSite: true });
        fx = h.ev({ ...ready, t: 500 });
      }
      expect(h.s).toMatchObject({ name: 'settling', pageIndex: 0, visitId: 'v2', hasPrevSite: true, site: { siteId: 'sit_B' } });
      expect(h.types(fx), order).toEqual(['signal:page_dwell_ms', 'signal:site_skip', 'unmountPage', 'unmountPage', 'siteChanged', 'signal:page_view', 'focusPage', 'announce', 'mountPage']);
      const skip = h.signals(fx).find((s) => s.name === 'site_skip')!;
      expect(skip).toMatchObject({ siteId: 'sit_A', visitId: 'v1', direction: 'next', pagesViewed: 1, lastPageIndex: 1 });
      const view = h.signals(fx).find((s) => s.name === 'page_view')!;
      expect(view).toMatchObject({ siteId: 'sit_B', buildId: 'bld_9', visitId: 'v2', pageIndex: 0, pageCount: 3, entry: 'next' });
      expect(fx.find((f) => f.type === 'announce')).toEqual({ type: 'announce', message: 'Site sit_B, Jane. Page 1 of 3 — Page 0' });
    }
  });
  it('Feed previous site: restored page when given, else the bottom of its last page (V-5.2)', () => {
    const P = makeSite(3, {}, 'sit_P', 'bld_P');
    const a = new H({ mode: 'feed', hasPrevSite: true });
    a.ev({ type: 'navigate', t: 1, target: 'prevSite', input: 'a11y' });
    a.ev({ type: 'siteReady', t: 2, site: P, visitId: 'v3', pageId: 'p1' });
    let fx = a.end(400);
    expect(a.s).toMatchObject({ pageIndex: 1 });
    expect(a.signals(fx).find((s) => s.name === 'page_view')).toMatchObject({ entry: 'restore' });
    const b = new H({ mode: 'feed', hasPrevSite: true });
    b.ev({ type: 'navigate', t: 1, target: 'prevSite', input: 'a11y' });
    b.ev({ type: 'siteReady', t: 2, site: P, visitId: 'v3' });
    fx = b.end(400);
    expect(b.s).toMatchObject({ pageIndex: 2, edge: 'bottom' });
    expect(b.signals(fx).find((s) => s.name === 'page_view')).toMatchObject({ entry: 'prev' });
    expect(b.signals(fx).find((s) => s.name === 'site_skip')).toMatchObject({ direction: 'prev' });
  });
  it('hidden pages are outside the linear order (V-1.6)', () => {
    const site = makeSite(4, {
      pages: [
        { id: 'a', title: 'A' },
        { id: 'secret', title: 'Secret', hidden: true },
        { id: 'b', title: 'B' },
        { id: 'c', title: 'C' },
      ],
    });
    const h = new H({ site });
    expect(h.s.pageCount).toBe(3);
    h.toBottom(10);
    h.key(20, 'PageDown');
    expect(h.s.target).toMatchObject({ kind: 'page', pageIndex: 2 });
    const fx = h.end(400);
    expect(fx.find((f) => f.type === 'announce')).toEqual({ type: 'announce', message: 'Page 2 of 3 — B' });
    const hid = new H({ site, pageId: 'secret' });
    hid.toBottom(10);
    hid.key(20, 'PageDown');
    expect(hid.s.target).toMatchObject({ kind: 'page', pageIndex: 2 });
    const hid2 = new H({ site, pageId: 'secret' });
    hid2.toTop(10);
    hid2.key(20, 'PageUp');
    expect(hid2.s.target).toMatchObject({ kind: 'page', pageIndex: 0, entry: 'bottom' });
    const nav = new H({ site });
    nav.ev({ type: 'navigate', t: 1, target: { pageId: 'secret' }, input: 'programmatic' });
    expect(nav.end(400).find((f) => f.type === 'announce')).toEqual({ type: 'announce', message: 'Secret' });
  });
  it('localised announcements (ko)', () => {
    const h = new H({ locale: 'ko-KR' });
    h.ev({ type: 'navigate', t: 1, target: 'next', input: 'programmatic' });
    expect(h.end(400).find((f) => f.type === 'announce')).toEqual({ type: 'announce', message: '3페이지 중 2페이지 — Page 1' });
  });
});

describe('transition styles (§8.1)', () => {
  const go = (cfg: ConstructorParameters<typeof H>[0], input: 'key' | 'touch' = 'key', v = 0) => {
    const h = new H(cfg);
    h.toBottom(10);
    if (input === 'key') h.key(20, 'PageDown');
    else {
      h.over(20, 'bottom', 200);
      h.release(30, v);
    }
    return h.transition()!;
  };
  const withTransition = (t: 'auto' | 'none' | 'slide' | 'fade' | 'zoom', pageMotionMs?: number) =>
    makeSite(2, { pages: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B', transition: t }], ...(pageMotionMs !== undefined ? { pageMotionMs } : {}) });
  it('per-page style and the motion.page duration clamp', () => {
    expect(go({ site: withTransition('auto') })).toMatchObject({ style: 'slide', durationMs: 320 });
    expect(go({ site: withTransition('fade', 260) })).toMatchObject({ style: 'crossfade', durationMs: 260 });
    expect(go({ site: withTransition('zoom', 100) })).toMatchObject({ style: 'zoom', durationMs: 200 });
    expect(go({ site: withTransition('slide', 900) })).toMatchObject({ style: 'slide', durationMs: 450 });
    expect(go({ site: withTransition('none') })).toMatchObject({ style: 'none', durationMs: 0 });
  });
  it('reduced motion: every style becomes a ≤ 120 ms cross-fade, none stays instant (V-8.6)', () => {
    for (const t of ['auto', 'slide', 'fade', 'zoom'] as const) {
      const fx = go({ site: withTransition(t), prefs: { reducedMotion: true } });
      expect(fx).toMatchObject({ style: 'crossfade' });
      expect(fx.durationMs).toBeLessThanOrEqual(120);
    }
    expect(go({ site: withTransition('none'), prefs: { reducedMotion: true } })).toMatchObject({ style: 'none', durationMs: 0 });
  });
  it('touch commits use the drag duration formula; card transitions slide 320', () => {
    const fx = go({ site: withTransition('auto'), viewportHeight: 800 }, 'touch', 5);
    expect(fx.durationMs).toBe(160);
    const end = new H({ pageIndex: 2 });
    end.ev({ type: 'navigate', t: 1, target: 'next', input: 'programmatic' });
    expect(end.transition()).toMatchObject({ style: 'slide', durationMs: 320 });
  });
});

describe('preloading and mounting (§10)', () => {
  it('mounts the next page at r ≥ 0.5 exactly, not before', () => {
    const h = new H({ site: makeSite(4), viewportHeight: 800 }); // range 1600
    expect(h.types(h.all)).toContain('mountPage');
    h.scroll(10, 799.99);
    expect(h.fx.filter((f) => f.type === 'mountPage')).toEqual([]);
    h.scroll(20, 800);
    expect(h.fx).toContainEqual({ type: 'mountPage', pageIndex: 1, siteKey: 'sit_A:bld_1' });
    expect(h.s.mounted).toEqual([0, 1]);
    h.scroll(30, 1000);
    expect(h.fx.filter((f) => f.type === 'mountPage')).toEqual([]);
  });
  it('a non-scrollable page mounts the next immediately', () => {
    const h = new H();
    h.short(1);
    expect(h.fx).toContainEqual({ type: 'mountPage', pageIndex: 1, siteKey: 'sit_A:bld_1' });
  });
  it('keeps at most 3 mounted; the previous page is mounted lazily near the top (V-10.2)', () => {
    const h = new H({ site: makeSite(6) });
    for (let i = 0; i < 4; i++) {
      h.toBottom(1000 * i + 10);
      h.key(1000 * i + 20, 'PageDown');
      h.settle(1000 * i + 400);
      expect(h.s.mounted.length).toBeLessThanOrEqual(3);
    }
    expect(h.s.pageIndex).toBe(4);
    expect([...h.s.mounted].sort()).toEqual([3, 4]);
    h.toBottom(9000);
    expect([...h.s.mounted].sort()).toEqual([3, 4, 5]);
  });
  it('a jump mounts the target and unmounts the rest', () => {
    const h = new H({ site: makeSite(6) });
    h.scroll(10, 'bottom'); // mounts 1
    const fx = h.key(20, 'End');
    expect(h.types(fx)).toEqual(['saveScroll', 'unmountPage', 'mountPage', 'startTransition']);
    expect(h.s.mounted).toEqual([0, 5]);
    const after = h.end(400);
    expect(after).toContainEqual({ type: 'unmountPage', pageIndex: 0, siteKey: 'sit_A:bld_1' });
    expect(h.s.mounted).toEqual([5]);
    h.scroll(500, 300); // within 0.5·H of the top → prev lazily
    expect([...h.s.mounted].sort()).toEqual([4, 5]);
  });
  it('memory pressure shrinks the window to {current, next}', () => {
    const h = new H({ site: makeSite(4), pageIndex: 1 });
    h.scroll(10, 0);
    h.scroll(20, 'bottom');
    expect([...h.s.mounted].sort()).toEqual([0, 1, 2]);
    h.ev({ type: 'memoryPressure', t: 30, active: true });
    expect(h.fx).toEqual([{ type: 'unmountPage', pageIndex: 0, siteKey: 'sit_A:bld_1' }]);
    h.scroll(40, 0);
    expect([...h.s.mounted].sort()).toEqual([1, 2]);
  });
  it('Feed: prefetch the next site when the last page becomes current; mount it at r ≥ 0.5', () => {
    const h = new H({ mode: 'feed', site: makeSite(2), hasNextSite: true, prefs: { dataSaver: true } });
    h.toBottom(10);
    h.key(20, 'PageDown');
    const fx = h.end(400);
    expect(fx).toContainEqual({ type: 'prefetchNextSite', images: false });
    h.ev({ type: 'tick', t: 550 });
    h.scroll(600, 799);
    expect(h.types()).not.toContain('mountNextSite');
    h.scroll(610, 800);
    expect(h.types()).toContain('mountNextSite');
    h.scroll(620, 900);
    expect(h.types()).not.toContain('mountNextSite');
    const first = new H({ mode: 'feed', site: makeSite(1), hasNextSite: true });
    expect(first.types(first.all)).toContain('prefetchNextSite');
  });
});

describe('signals and dwell (§13)', () => {
  it('initial page_view; dwell accrues while current and visible, not while transitioning', () => {
    const h = new H({ site: makeSite(3) });
    expect(h.signals()).toEqual([{ name: 'page_view', siteId: 'sit_A', buildId: 'bld_1', mode: 'standalone', visitId: 'v1', at: 0, pageId: 'p0', pageIndex: 0, pageCount: 3, entry: 'initial' }]);
    h.scroll(1000, 400);
    h.scroll(2000, 'bottom');
    h.key(3000, 'PageDown');
    const fx = h.end(3400);
    const dwell = h.signals(fx).find((s) => s.name === 'page_dwell_ms')!;
    expect(dwell).toMatchObject({ pageId: 'p0', pageIndex: 0, value: 3000, maxScrollRatio: 1 });
  });
  it('restore entry on creation', () => {
    const h = new H({ entry: 'restore', pageId: 'p1' });
    expect(h.signals()[0]).toMatchObject({ entry: 'restore', pageId: 'p1', pageIndex: 1 });
  });
  it('hidden document: page_dwell_ms then page_view(resume); no accrual while hidden', () => {
    const h = new H();
    h.scroll(500, 300);
    let fx = h.ev({ type: 'visibility', t: 1000, foreground: true, visible: false });
    expect(h.types(fx)).toEqual(['signal:page_dwell_ms', 'saveScroll']);
    expect(h.signals(fx)[0]).toMatchObject({ value: 1000 });
    fx = h.ev({ type: 'visibility', t: 61000, foreground: true, visible: true });
    expect(h.signals(fx)[0]).toMatchObject({ name: 'page_view', entry: 'resume' });
    fx = h.ev({ type: 'dispose', t: 62000 });
    expect(h.signals(fx)[0]).toMatchObject({ name: 'page_dwell_ms', value: 1000 });
  });
  it('dwell stops after 10 min without input (dwellIdleCapMs)', () => {
    const h = new H();
    h.scroll(1000, 300);
    const fx = h.ev({ type: 'dispose', t: 1000 + 30 * 60_000 });
    expect(h.signals(fx)[0]).toMatchObject({ value: 1000 + 600_000 });
  });
  it('Embed: dwell accrues only while ≥ 50 % visible', () => {
    const h = new H({ mode: 'embed' });
    h.ev({ type: 'embedVisibility', t: 1000, ratio: 0.49 });
    h.ev({ type: 'embedVisibility', t: 5000, ratio: 0.5 });
    const fx = h.ev({ type: 'dispose', t: 6000 });
    expect(h.signals(fx)[0]).toMatchObject({ value: 2000 });
  });
  it('site_complete: last page current ≥ 1000 ms with its bottom reached, once per visit', () => {
    const h = new H({ site: makeSite(2), pageIndex: 1 });
    h.scroll(100, 400);
    h.scroll(200, 'bottom');
    expect(h.signals().filter((s) => s.name === 'site_complete')).toHaveLength(0);
    expect(h.s.wakeAt).toBe(1000);
    h.ev({ type: 'tick', t: 999 });
    expect(h.signals().filter((s) => s.name === 'site_complete')).toHaveLength(0);
    h.ev({ type: 'tick', t: 1000 });
    const c = h.signals().filter((s) => s.name === 'site_complete');
    expect(c).toEqual([{ name: 'site_complete', siteId: 'sit_A', buildId: 'bld_1', mode: 'standalone', visitId: 'v1', at: 1000, pagesViewed: 1, totalDwellMs: 1000 }]);
    h.ev({ type: 'tick', t: 2000 });
    h.ev({ type: 'navigate', t: 2100, target: 'next', input: 'programmatic' });
    h.end(2500);
    expect(h.signals().filter((s) => s.name === 'site_complete')).toHaveLength(1); // end card: already complete
  });
  it('site_complete when the end card is entered; pagesViewed counts distinct pages', () => {
    const h = new H({ site: makeSite(2) });
    h.ev({ type: 'navigate', t: 100, target: 'next', input: 'programmatic' });
    h.settle(500);
    h.ev({ type: 'navigate', t: 700, target: 'prev', input: 'programmatic' });
    h.settle(1000);
    h.ev({ type: 'navigate', t: 1200, target: 'next', input: 'programmatic' });
    h.settle(1500);
    h.ev({ type: 'navigate', t: 1700, target: 'next', input: 'programmatic' });
    const fx = h.end(2000);
    expect(h.types(fx)).toEqual(['signal:page_dwell_ms', 'signal:site_complete', 'focusPage', 'announce', 'unmountPage']);
    expect(h.signals(fx)[1]).toMatchObject({ name: 'site_complete', pagesViewed: 2 });
    const views = h.signals().filter((s) => s.name === 'page_view').map((s) => (s as { entry: string }).entry);
    expect(views).toEqual(['initial', 'next', 'prev', 'next']);
  });
  it('Feed: site_complete instead of site_skip when the site was completed', () => {
    const h = new H({ mode: 'feed', site: makeSite(1), hasNextSite: true });
    h.scroll(10, 'bottom');
    h.ev({ type: 'tick', t: 1500 });
    h.key(1600, 'PageDown');
    h.ev({ type: 'siteReady', t: 1700, site: makeSite(2, {}, 'sit_B'), visitId: 'v2' });
    const fx = h.end(2000);
    expect(h.types(fx).filter((x) => x.startsWith('signal'))).toEqual(['signal:page_dwell_ms', 'signal:page_view']);
    expect(h.signals().filter((s) => s.name === 'site_complete')).toHaveLength(1);
    expect(h.signals().filter((s) => s.name === 'site_skip')).toHaveLength(0);
  });
  it('Standalone never emits site_skip', () => {
    const h = new H({ site: makeSite(3) });
    for (let i = 0; i < 2; i++) {
      h.ev({ type: 'navigate', t: 100 + i * 1000, target: 'next', input: 'programmatic' });
      h.settle(500 + i * 1000);
    }
    expect(h.signals().some((s) => s.name === 'site_skip')).toBe(false);
  });
});

describe('misc events', () => {
  it('resize updates H and therefore T (V-3.4)', () => {
    const h = new H({ viewportHeight: 600 });
    h.ev({ type: 'resize', t: 1, width: 390, height: 844 });
    h.toBottom(10);
    h.over(20, 'bottom', 100);
    expect(h.s.name).toBe('atEdge');
    h.over(30, 'bottom', 101.28);
    expect(h.s.name).toBe('armed');
  });
  it('replaceSite keeps the page by id or the nearest index (V-6.11)', () => {
    const h = new H({ mode: 'preview', site: makeSite(3, {}, 'sit_A', 'preview'), pageIndex: 2 });
    h.ev({ type: 'replaceSite', t: 1, site: makeSite(2, {}, 'sit_A', 'preview') });
    expect(h.s.pageIndex).toBe(1);
    const k = new H({ mode: 'preview', site: makeSite(3, {}, 'sit_A', 'preview'), pageIndex: 1 });
    k.ev({ type: 'replaceSite', t: 1, site: { ...makeSite(3, {}, 'sit_A', 'preview'), pages: [{ id: 'new', title: 'N' }, { id: 'p0', title: 'Z' }, { id: 'p1', title: 'Y' }] } });
    expect(k.s.pageIndex).toBe(2);
  });
  it('prefs update reduced motion at runtime', () => {
    const h = new H();
    h.ev({ type: 'prefs', t: 1, prefs: { reducedMotion: true } });
    h.ev({ type: 'navigate', t: 2, target: 'next', input: 'programmatic' });
    expect(h.transition()).toMatchObject({ style: 'crossfade', durationMs: 100 });
  });
  it('the reducer is pure: the input state is never mutated', () => {
    const h = new H();
    const before = JSON.stringify(h.s);
    const s0 = h.s;
    h.toBottom(10);
    h.key(20, 'PageDown');
    expect(JSON.stringify(s0)).toBe(before);
  });
});
