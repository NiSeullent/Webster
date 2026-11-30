// Native binding conformance (A10 W5): nested scroll consumption and gesture capture (V-7.2–V-7.5), the visible
// next-site control, the next site's page 0 as the incoming surface (V-10.4), prefetch constraints (V-10.6), and
// anchor-based scroll restoration (V-9.2, V-9.5, V-9.6). Runs the real engine and controller against the
// react-native stub (rn-stub.tsx); device scroll physics are not covered.
import { act, type ReactNode } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';
import type { ViewportSignal } from '@webster/wir';
import { NativeViewportHost, useViewportGesture, type NativeViewportHandle, type ViewportGestureApi } from '../../src/native/index.js';
import type { StorageLike } from '../../src/restore.js';
import type { EngineSite } from '../../src/engine/types.js';
import { makeSite } from '../harness.js';
import { log } from './rn-stub.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
      t += ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > t) break;
        timers.shift();
        next.fn();
      }
    },
  };
}

const ev = (o: Record<string, unknown>) => ({ nativeEvent: o });
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function rootView(r: ReactTestRenderer): ReactTestInstance {
  return r.root.findAll((n) => typeof n.props.onLayout === 'function' && n.type === ('View' as never))[0]!;
}
function scrollOf(r: ReactTestRenderer, pageId: string): ReactTestInstance {
  return r.root.findByProps({ testID: `wv-page-${pageId}` }).findByType('ScrollView' as never);
}

/** Captures the per-page gesture API the host provides to page content (what renderer-native receives). */
const gestures = new Map<string, ViewportGestureApi>();
function Probe({ id }: { id: string }): ReactNode {
  gestures.set(id, useViewportGesture());
  return `content ${id}`;
}

type Clock = ReturnType<typeof fakeClock>;

/** Lays out the root (390×800) and puts page `pageId` at the bottom of a 2400 px scroll content. */
async function atBottom(r: ReactTestRenderer, clock: Clock, pageId: string) {
  await act(async () => rootView(r).props.onLayout(ev({ layout: { width: 390, height: 800 } })));
  const sv = scrollOf(r, pageId);
  await act(async () => {
    sv.props.onLayout(ev({ layout: { height: 800 } }));
    sv.props.onContentSizeChange(390, 2400);
    clock.advance(10);
    sv.props.onScroll(ev({ contentOffset: { y: 1600 }, contentSize: { height: 2400 }, layoutMeasurement: { height: 800 } }));
  });
  return sv;
}

/** A 150 px upward finger pull; `during` runs after the touch started (nested scroller / capture callbacks). */
async function pull(sv: ReactTestInstance, clock: Clock, during?: () => void, beforeEnd?: () => void) {
  await act(async () => {
    clock.advance(10);
    sv.props.onTouchStart(ev({ pageX: 200, pageY: 600, touches: [{}] }));
    during?.();
    for (let i = 1; i <= 10; i++) {
      clock.advance(20);
      sv.props.onTouchMove(ev({ pageX: 200, pageY: 600 - i * 15, touches: [{}] }));
    }
    clock.advance(20);
    beforeEnd?.();
    sv.props.onTouchEnd(ev({ touches: [] }));
  });
  await act(async () => clock.advance(400));
}

afterEach(() => {
  gestures.clear();
  log.hold = false;
  log.held.length = 0;
});

describe('nested scrollers and gesture capture (V-7.2–V-7.5)', () => {
  it('an overscroll that a nested vertical scroller consumed does not page; a fresh gesture at its edge does', async () => {
    const clock = fakeClock();
    const signals: ViewportSignal[] = [];
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(<NativeViewportHost mode="standalone" site={makeSite(3)} clock={clock} reducedMotion={false} renderPage={(p) => <Probe id={p.pageId} />} onSignal={(s) => signals.push(s)} />);
    });
    const sv = await atBottom(r, clock, 'p0');
    // The finger started inside a nested Scroll that moved during this gesture (renderer-native markNestedScroll).
    await pull(sv, clock, () => gestures.get('p0')!.markNestedScroll());
    expect(signals.filter((s) => s.name === 'page_view').map((s) => (s as { pageId: string }).pageId)).toEqual(['p0']);
    // A new gesture that starts at the nested scroller's edge (it does not move, so nothing is marked) pages.
    await pull(sv, clock);
    expect(signals.filter((s) => s.name === 'page_view').map((s) => (s as { pageId: string }).pageId)).toEqual(['p0', 'p1']);
    await act(async () => r.unmount());
  });

  it('a slider drag (capture in both axes) never pages, whichever release order the callbacks arrive in', async () => {
    const clock = fakeClock();
    const signals: ViewportSignal[] = [];
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(<NativeViewportHost mode="standalone" site={makeSite(3)} clock={clock} reducedMotion={false} renderPage={(p) => <Probe id={p.pageId} />} onSignal={(s) => signals.push(s)} />);
    });
    const sv = await atBottom(r, clock, 'p0');
    const g = () => gestures.get('p0')!;
    // Slider releases its capture before the page sees the touch end …
    await pull(sv, clock, () => g().setCapture(true), () => g().setCapture(false));
    // … or after it.
    await pull(sv, clock, () => g().setCapture(true));
    await act(async () => g().setCapture(false));
    const views = () => signals.filter((s) => s.name === 'page_view').length;
    expect(views()).toBe(1);
    expect(r.root.findByProps({ testID: 'wv-page-p0' }).props.accessibilityElementsHidden).toBe(false);
    await pull(sv, clock);
    expect(views()).toBe(2);
    await act(async () => r.unmount());
  });
});

const siteB: EngineSite = makeSite(2, { pages: [{ id: 'b0', title: 'B 0' }, { id: 'b1', title: 'B 1' }] }, 'sit_B', 'bld_2');

describe('next site (V-10.4, V-10.6) and the visible next-site control', () => {
  it('renders a visible 44 pt "Next site" button in Feed Mode that moves to the next site', async () => {
    const clock = fakeClock();
    const requested: number[] = [];
    const changes: string[] = [];
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(
        <NativeViewportHost
          mode="feed"
          site={makeSite(2)}
          clock={clock}
          reducedMotion
          renderPage={(p) => p.pageId}
          onRequestNextSite={async () => {
            requested.push(1);
            return { site: siteB, hasNextSite: true };
          }}
          onPageChange={(i) => changes.push(`${i.site.siteId}/${i.pageId}`)}
        />,
      );
    });
    const btn = r.root.findByProps({ testID: 'wv-next-site' });
    expect(btn.props.accessibilityRole).toBe('button');
    expect(btn.props.accessibilityLabel).toBe('Next site');
    expect(btn.props.style.minHeight).toBeGreaterThanOrEqual(44);
    expect(btn.props.style.minWidth).toBeGreaterThanOrEqual(44);
    expect(btn.findByType('Text' as never).props.children).toBe('Next site');
    await act(async () => btn.props.onPress());
    await act(async () => {
      await flush();
      clock.advance(400);
    });
    expect(requested.length).toBe(1);
    expect(changes.at(-1)).toBe('sit_B/b0');
    await act(async () => r.unmount());

    // Standalone never leaves the site: no control.
    await act(async () => {
      r = create(<NativeViewportHost mode="standalone" site={makeSite(2)} clock={clock} reducedMotion renderPage={(p) => p.pageId} />);
    });
    expect(r.root.findAllByProps({ testID: 'wv-next-site' })).toEqual([]);
    await act(async () => r.unmount());
  });

  it('slides in the prefetched next site page 0 (mounted inert), not the loading card', async () => {
    const clock = fakeClock();
    const rendered: string[] = [];
    const handle: { current: NativeViewportHandle | null } = { current: null };
    let requests = 0;
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(
        <NativeViewportHost
          mode="feed"
          site={makeSite(1)}
          clock={clock}
          reducedMotion={false}
          handleRef={handle}
          renderPage={(p) => {
            rendered.push(`${p.siteId}/${p.pageId}:${p.current ? 'current' : 'inert'}`);
            return p.pageId;
          }}
          onRequestNextSite={async () => {
            requests++;
            return { site: siteB, hasNextSite: true };
          }}
        />,
      );
    });
    await act(flush);
    expect(requests).toBe(1); // the only page is the last one: prefetch on entry (V-10.4)
    log.hold = true;
    await act(async () => {
      handle.current!.navigate('nextSite', 'a11y');
      await flush();
    });
    const incoming = r.root.findByProps({ testID: 'wv-page-b0' });
    expect(incoming.props.pointerEvents).toBe('none');
    expect(incoming.props.accessibilityElementsHidden).toBe(true);
    expect(incoming.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(rendered).toContain('sit_B/b0:inert');
    expect(r.root.findAllByProps({ testID: 'wv-loading' })).toEqual([]);
    await act(async () => {
      for (const f of log.held.splice(0)) f();
      clock.advance(400);
    });
    const now = r.root.findByProps({ testID: 'wv-page-b0' });
    expect(now.props.pointerEvents).toBe('auto');
    expect(requests).toBe(1);
    await act(async () => r.unmount());
  });

  for (const constraint of ['dataSaver', 'lowMemory'] as const) {
    it(`under ${constraint} skips the prefetch; the loading card shows until the next site resolves`, async () => {
      const clock = fakeClock();
      const handle: { current: NativeViewportHandle | null } = { current: null };
      let requests = 0;
      let prefetches = 0;
      let release!: () => void;
      let r!: ReactTestRenderer;
      await act(async () => {
        r = create(
          <NativeViewportHost
            mode="feed"
            site={makeSite(1)}
            clock={clock}
            reducedMotion={false}
            handleRef={handle}
            {...{ [constraint]: true }}
            renderPage={(p) => p.pageId}
            onPrefetchNextSite={() => prefetches++}
            onRequestNextSite={() => {
              requests++;
              return new Promise((res) => {
                release = () => res({ site: siteB, hasNextSite: true });
              });
            }}
          />,
        );
      });
      await act(async () => {
        await flush();
        clock.advance(2000);
      });
      expect(requests).toBe(0);
      expect(prefetches).toBe(0);
      log.hold = true;
      await act(async () => {
        handle.current!.navigate('nextSite', 'a11y');
        await flush();
      });
      expect(requests).toBe(1);
      expect(r.root.findAllByProps({ testID: 'wv-loading' }).length).toBeGreaterThan(0);
      expect(r.root.findAllByProps({ testID: 'wv-page-b0' })).toEqual([]);
      await act(async () => {
        release();
        await flush();
        for (const f of log.held.splice(0)) f();
        clock.advance(400);
      });
      expect(r.root.findByProps({ testID: 'wv-page-b0' }).props.pointerEvents).toBe('auto');
      await act(async () => r.unmount());
    });
  }
});

/** Anchors k0…k5 of `h` px each, as renderer-native reports them from its top-level Sections. */
function reportAnchors(api: ViewportGestureApi, h: number) {
  for (let i = 0; i < 6; i++) api.reportAnchor(`k${i}`, i * h, h);
}

function memoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

describe('anchor-based scroll restoration (V-9.2, V-9.5, V-9.6)', () => {
  it('measures the first visible anchor and keeps it in view across a width change', async () => {
    const clock = fakeClock();
    const storage = memoryStorage();
    const handle: { current: NativeViewportHandle | null } = { current: null };
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(<NativeViewportHost mode="standalone" site={makeSite(2)} clock={clock} reducedMotion scrollStorage={storage} handleRef={handle} renderPage={(p) => <Probe id={p.pageId} />} />);
    });
    await act(async () => rootView(r).props.onLayout(ev({ layout: { width: 390, height: 800 } })));
    const sv = scrollOf(r, 'p0');
    await act(async () => {
      reportAnchors(gestures.get('p0')!, 400);
      sv.props.onLayout(ev({ layout: { height: 800 } }));
      sv.props.onContentSizeChange(390, 2400);
      sv.props.onTouchStart(ev({ pageX: 200, pageY: 600, touches: [{}] }));
      sv.props.onScroll(ev({ contentOffset: { y: 1300 }, contentSize: { height: 2400 }, layoutMeasurement: { height: 800 } }));
      sv.props.onTouchEnd(ev({ touches: [] }));
      sv.props.onScrollEndDrag();
    });
    await act(async () => handle.current!.saveScroll());
    const saved = JSON.parse(storage.map.get('wv:scroll:sit_A:p0:bld_1')!);
    expect(saved).toMatchObject({ scrollTop: 1300, anchorKey: 'k3', anchorOffset: 100 });

    // Rotation / split view: the content reflows to 300 px per section; k3 now starts at 900.
    log.scrollTo.length = 0;
    await act(async () => {
      rootView(r).props.onLayout(ev({ layout: { width: 600, height: 800 } }));
      reportAnchors(gestures.get('p0')!, 300);
      sv.props.onContentSizeChange(600, 1800);
    });
    expect(log.scrollTo.at(-1)).toEqual({ y: 1000, animated: false });
    await act(async () => r.unmount());
  });

  it('restores by anchor after remounting with the same persistent storage (process restore)', async () => {
    const clock = fakeClock();
    const storage = memoryStorage();
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(<NativeViewportHost mode="standalone" site={makeSite(2)} clock={clock} reducedMotion scrollStorage={storage} renderPage={(p) => <Probe id={p.pageId} />} />);
    });
    await act(async () => rootView(r).props.onLayout(ev({ layout: { width: 390, height: 800 } })));
    let sv = scrollOf(r, 'p0');
    await act(async () => {
      reportAnchors(gestures.get('p0')!, 400);
      sv.props.onLayout(ev({ layout: { height: 800 } }));
      sv.props.onContentSizeChange(390, 2400);
      sv.props.onScroll(ev({ contentOffset: { y: 1300 }, contentSize: { height: 2400 }, layoutMeasurement: { height: 800 } }));
    });
    await act(async () => r.unmount()); // V-9.3: saved before unmount
    expect(JSON.parse(storage.map.get('wv:scroll:sit_A:p0:bld_1')!)).toMatchObject({ anchorKey: 'k3', anchorOffset: 100 });

    gestures.clear();
    log.scrollTo.length = 0;
    const signals: ViewportSignal[] = [];
    await act(async () => {
      r = create(<NativeViewportHost mode="standalone" site={makeSite(2)} clock={clock} reducedMotion scrollStorage={storage} onSignal={(s) => signals.push(s)} renderPage={(p) => <Probe id={p.pageId} />} />);
    });
    await act(async () => rootView(r).props.onLayout(ev({ layout: { width: 600, height: 800 } })));
    sv = scrollOf(r, 'p0');
    await act(async () => {
      sv.props.onLayout(ev({ layout: { height: 800 } }));
      reportAnchors(gestures.get('p0')!, 300);
      sv.props.onContentSizeChange(600, 1800);
    });
    expect(signals[0]).toMatchObject({ name: 'page_view', entry: 'restore' });
    expect(log.scrollTo.at(-1)).toEqual({ y: 1000, animated: false });
    await act(async () => r.unmount());
  });
});
