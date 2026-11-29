// ViewportController: effects execution, timers (injectable clock), feed site resolution, scroll store.
import { describe, expect, it } from 'vitest';
import type { ViewportSignal } from '@webster/wir';
import { ViewportController, createScrollRestoreStore, type ViewportAdapter } from '../src/index.js';
import { makeSite } from './harness.js';

function fakeClock() {
  let t = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let id = 0;
  return {
    now: () => t,
    setTimeout: (fn: () => void, ms: number) => {
      timers.push({ at: t + ms, fn, id: ++id });
      return id;
    },
    clearTimeout: (h: unknown) => {
      const i = timers.findIndex((x) => x.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        t = Math.max(t, next.at);
        next.fn();
      }
      t = end;
    },
    get pending() {
      return timers.length;
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A headless adapter with fake scrollers. */
function fakeAdapter(heights: Record<string, number>, client = 800) {
  const tops = new Map<string, number>();
  const calls: string[] = [];
  const adapter: ViewportAdapter = {
    measure: (siteKey, i) => {
      const k = `${siteKey}#${i}`;
      const h = heights[k] ?? heights['*'] ?? 2400;
      return { scrollTop: tops.get(k) ?? 0, scrollHeight: h, clientHeight: client, anchor: null };
    },
    scrollTo: (siteKey, i, top) => {
      tops.set(`${siteKey}#${i}`, top);
      calls.push(`scrollTo ${siteKey}#${i} ${top}`);
    },
    focus: (surface, i) => calls.push(`focus ${surface} ${i}`),
    announce: (m) => calls.push(`announce ${m}`),
  };
  return { adapter, tops, calls };
}

describe('ViewportController', () => {
  it('defers creation effects until attach (SSR never emits signals)', () => {
    const signals: ViewportSignal[] = [];
    const c = new ViewportController({ mode: 'standalone', site: makeSite(2), viewportHeight: 800, clock: fakeClock(), host: { signal: (s) => signals.push(s), newVisitId: () => 'v' } });
    expect(signals).toEqual([]);
    c.attach({});
    expect(signals.map((s) => s.name)).toEqual(['page_view']);
  });

  it('runs a transition without an animating adapter (duration timer) and settles with a wake tick', () => {
    const clock = fakeClock();
    const c = new ViewportController({ mode: 'standalone', site: makeSite(3), viewportHeight: 800, clock });
    const { adapter, calls } = fakeAdapter({ '*': 2400 });
    c.attach(adapter);
    expect(c.navigate('next', 'programmatic')).toEqual({ ok: true, data: { pageId: 'p1', pageIndex: 1 } });
    expect(c.getState().name).toBe('transitioning');
    clock.advance(320);
    expect(c.getState()).toMatchObject({ name: 'settling', pageIndex: 1 });
    expect(calls).toContain('focus page 1');
    expect(calls).toContain('announce Page 2 of 3 — Page 1');
    clock.advance(150);
    expect(c.getState().name).toBe('atEdge'); // the programmatic measurement after settle found the top
  });

  it('navigate refusals map to PlatformResult codes', () => {
    const c = new ViewportController({ mode: 'feed', site: makeSite(2), pageIndex: 1, viewportHeight: 800, clock: fakeClock(), hasNextSite: true });
    c.attach({});
    expect(c.navigate('next')).toMatchObject({ ok: false, code: 'not_supported' });
    expect(c.navigate({ pageId: 'nope' })).toMatchObject({ ok: false, code: 'not_found' });
    expect(c.navigate({ pageId: 'p1' })).toEqual({ ok: true, data: { pageId: 'p1', pageIndex: 1 } });
  });

  it('positions the incoming page: prev at the bottom (V-5.1), restore from the store (V-9.5)', () => {
    const clock = fakeClock();
    const store = createScrollRestoreStore();
    const c = new ViewportController({ mode: 'standalone', site: makeSite(3), pageIndex: 1, viewportHeight: 800, clock, store });
    const { adapter, calls } = fakeAdapter({ '*': 2400 });
    c.attach(adapter);
    c.navigate('prev');
    expect(calls).toContain('scrollTo sit_A:bld_1#0 1600');
    store.save('sit_A:p2:bld_1', { scrollTop: 700, ratio: 0.4375, savedAt: Date.now(), scrollHeight: 2400 });
    c.positionIncoming('sit_A:bld_1', { kind: 'page', pageIndex: 2, entry: 'restore' });
    expect(calls).toContain('scrollTo sit_A:bld_1#2 700');
  });

  it('saves the outgoing page position on commit and 1 s after scrolling stops (V-9.3)', () => {
    const clock = fakeClock();
    const store = createScrollRestoreStore();
    const c = new ViewportController({ mode: 'standalone', site: makeSite(3), viewportHeight: 800, clock, store });
    const { adapter, tops } = fakeAdapter({ '*': 2400 });
    c.attach(adapter);
    tops.set('sit_A:bld_1#0', 500);
    c.dispatch({ type: 'scroll', t: clock.now(), scrollTop: 500, scrollHeight: 2400, clientHeight: 800, source: 'user' });
    c.dispatch({ type: 'scrollEnd', t: clock.now() });
    expect(store.load('sit_A:p0:bld_1')).toBeNull();
    clock.advance(1000);
    expect(store.load('sit_A:p0:bld_1')).toMatchObject({ scrollTop: 500 });
    tops.set('sit_A:bld_1#0', 900);
    c.navigate('next');
    expect(store.load('sit_A:p0:bld_1')).toMatchObject({ scrollTop: 900 });
  });

  it('Feed: prefetches the next site on the last page, then hands it over (siteChanged, new visit)', async () => {
    const clock = fakeClock();
    const B = makeSite(2, {}, 'sit_B', 'bld_B');
    let asked = 0;
    let prefetch = 0;
    const changes: string[] = [];
    let visit = 0;
    const c = new ViewportController({
      mode: 'feed',
      site: makeSite(1),
      viewportHeight: 800,
      clock,
      hasNextSite: true,
      host: {
        nextSite: async () => {
          asked++;
          return { site: B };
        },
        prefetchNextSite: () => prefetch++,
        pageChanged: (i) => changes.push(`${i.site.siteId}/${i.pageId}`),
        newVisitId: () => `v${++visit}`,
      },
    });
    c.attach(fakeAdapter({ '*': 800 }).adapter);
    expect(prefetch).toBe(1);
    await flush();
    expect(asked).toBe(1);
    c.navigate('nextSite', 'a11y');
    await flush();
    clock.advance(320);
    expect(c.getState()).toMatchObject({ site: { siteId: 'sit_B' }, visitId: 'v2', hasPrevSite: true, pageIndex: 0 });
    expect(asked).toBe(1); // the prefetched promise was reused
    expect(changes).toEqual(['sit_A/p0', 'sit_B/p0']);
  });

  it('Feed: end of feed → feed end card; load failure after 10 s → site stays, Retry', async () => {
    const clock = fakeClock();
    const end = new ViewportController({ mode: 'feed', site: makeSite(1), viewportHeight: 800, clock, hasNextSite: true, host: { nextSite: async () => null } });
    end.attach({});
    await flush();
    expect(end.getState().hasNextSite).toBe(false);
    end.navigate('next', 'a11y');
    expect(end.getState().target).toEqual({ kind: 'endCard' });

    const clock2 = fakeClock();
    let calls = 0;
    const hang = new ViewportController({
      mode: 'feed',
      site: makeSite(1),
      viewportHeight: 800,
      clock: clock2,
      hasNextSite: true,
      host: {
        nextSite: () => {
          calls++;
          return new Promise(() => undefined);
        },
      },
    });
    hang.attach({});
    hang.navigate('nextSite', 'a11y');
    clock2.advance(320);
    expect(hang.getSnapshot().loading).toBe(true);
    clock2.advance(10_000);
    expect(hang.getState()).toMatchObject({ surface: 'page', target: null, site: { siteId: 'sit_A' } });
    expect(['settling', 'idle', 'atEdge']).toContain(hang.getState().name);
    expect(hang.getSnapshot().loadError).toBe(true);
    hang.retry();
    expect(calls).toBe(2);
    expect(hang.getState().name).toBe('transitioning');
  });

  it('Feed previous site: restores the stored page when the store has it', async () => {
    const clock = fakeClock();
    const store = createScrollRestoreStore();
    const P = makeSite(3, {}, 'sit_P', 'bld_P');
    store.save('sit_P:p1:bld_P', { scrollTop: 300, ratio: 0.2, savedAt: Date.now(), scrollHeight: 2400 });
    const c = new ViewportController({ mode: 'feed', site: makeSite(1), viewportHeight: 800, clock, store, hasPrevSite: true, host: { previousSite: async () => ({ site: P, pageId: 'p1' }) } });
    c.attach(fakeAdapter({ '*': 2400 }).adapter);
    c.navigate('prevSite', 'a11y');
    await flush();
    clock.advance(320);
    expect(c.getState()).toMatchObject({ site: { siteId: 'sit_P' }, pageIndex: 1, entryKind: 'restore' });
  });

  it('dispose emits the final page_dwell_ms and stops timers', () => {
    const clock = fakeClock();
    const signals: ViewportSignal[] = [];
    const c = new ViewportController({ mode: 'standalone', site: makeSite(1), viewportHeight: 800, clock, host: { signal: (s) => signals.push(s) } });
    c.attach({});
    clock.advance(2500);
    c.dispose();
    expect(signals.at(-1)).toMatchObject({ name: 'page_dwell_ms', value: 2500 });
    expect(c.dispatch({ type: 'tick', t: 99999 })).toEqual([]);
  });
});
