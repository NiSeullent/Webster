// Wiring test of the React Native binding against a react-native stub (see rn-stub.tsx): the real engine
// and controller run; touch / scroll / layout props of the rendered ScrollViews are invoked directly.
// Device behaviour (native scroll physics, VoiceOver/TalkBack) cannot be verified in this container.
import { act } from 'react';
import { create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import type { ViewportSignal } from '@webster/wir';
import { NativeViewportHost } from '../../src/native/index.js';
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

function currentScroll(r: ReactTestRenderer, pageId: string): ReactTestInstance {
  return r.root.findByProps({ testID: `wv-page-${pageId}` }).findByType('ScrollView' as never);
}

describe('NativeViewportHost', () => {
  it('pages on an overscroll pull, announces, emits signals and exposes a11y actions', async () => {
    const clock = fakeClock();
    const signals: ViewportSignal[] = [];
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(<NativeViewportHost mode="standalone" site={makeSite(3)} clock={clock} reducedMotion={false} renderPage={(p) => `content ${p.pageId}`} onSignal={(s) => signals.push(s)} newVisitId={() => 'v1'} />);
    });
    const root = r.root.findAll((n) => typeof n.props.onLayout === 'function' && n.type === ('View' as never))[0]!;
    await act(async () => root.props.onLayout(ev({ layout: { width: 390, height: 800 } })));
    expect(signals[0]).toMatchObject({ name: 'page_view', pageId: 'p0', entry: 'initial' });

    const sv = currentScroll(r, 'p0');
    await act(async () => {
      sv.props.onLayout(ev({ layout: { height: 800 } }));
      sv.props.onContentSizeChange(390, 2400);
      clock.advance(10);
      sv.props.onScroll(ev({ contentOffset: { y: 1600 }, contentSize: { height: 2400 }, layoutMeasurement: { height: 800 } }));
    });
    // pull up beyond the bottom edge: T = max(72, 96) = 96 px
    await act(async () => {
      clock.advance(10);
      sv.props.onTouchStart(ev({ pageX: 200, pageY: 600, touches: [{}] }));
      for (let i = 1; i <= 10; i++) {
        clock.advance(20);
        sv.props.onTouchMove(ev({ pageX: 200, pageY: 600 - i * 15, touches: [{}] }));
      }
      clock.advance(20);
      sv.props.onTouchEnd(ev({ touches: [] }));
    });
    await act(async () => clock.advance(200));
    expect(log.announcements).toContain('Page 2 of 3 — Page 1');
    expect(signals.map((s) => s.name)).toEqual(['page_view', 'page_dwell_ms', 'page_view']);
    const page1 = r.root.findByProps({ testID: 'wv-page-p1' });
    expect(page1.props.accessibilityLabel).toBe('Page 2 of 3 — Page 1');
    expect(page1.props.accessibilityElementsHidden).toBe(false);
    expect(page1.props.accessibilityActions.map((a: { name: string }) => a.name)).toEqual(['nextPage', 'previousPage']);
    const page0 = r.root.findByProps({ testID: 'wv-page-p0' });
    expect(page0.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(log.focused.length).toBeGreaterThan(0);

    // screen-reader action → previous page; entered at its bottom (scrollTo y = 1600)
    await act(async () => {
      page1.props.onAccessibilityAction(ev({ actionName: 'previousPage' }));
    });
    await act(async () => clock.advance(200));
    expect(log.scrollTo.some((o) => o.y === 1600)).toBe(true);
    expect(log.announcements.at(-1)).toBe('Page 1 of 3 — Page 0');
    await act(async () => r.unmount());
  });

  it('shows the Standalone end card after the last page and Replay returns to page 1', async () => {
    const clock = fakeClock();
    let r!: ReactTestRenderer;
    const actions: string[] = [];
    await act(async () => {
      r = create(<NativeViewportHost mode="standalone" site={makeSite(2)} initialPageId="p1" clock={clock} reducedMotion renderPage={(p) => p.pageId} onOpenInFeed={(id) => actions.push(id)} />);
    });
    const page = r.root.findByProps({ testID: 'wv-page-p1' });
    await act(async () => {
      page.props.onAccessibilityAction(ev({ actionName: 'nextPage' }));
    });
    await act(async () => clock.advance(200));
    const card = r.root.findByProps({ testID: 'wv-endCard' });
    expect(card.props.accessibilityElementsHidden).toBe(false);
    expect(log.announcements.at(-1)).toBe('End of site');
    const buttons = card.findAll((n) => n.type === ('Pressable' as never));
    const open = buttons.find((b) => b.props.accessibilityLabel === 'Open in WEBSTER feed')!;
    await act(async () => open.props.onPress());
    expect(actions).toEqual(['sit_A']);
    const replay = buttons.find((b) => b.props.accessibilityLabel === 'Replay')!;
    await act(async () => replay.props.onPress());
    await act(async () => clock.advance(200));
    expect(log.announcements.at(-1)).toBe('Page 1 of 2 — Page 0');
    await act(async () => r.unmount());
  });

  it('backgrounding emits page_dwell_ms and foregrounding page_view(resume)', async () => {
    const clock = fakeClock();
    const signals: ViewportSignal[] = [];
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(<NativeViewportHost mode="feed" site={makeSite(2)} clock={clock} reducedMotion renderPage={(p) => p.pageId} onSignal={(s) => signals.push(s)} />);
    });
    await act(async () => clock.advance(5000));
    const appState = log.appState.at(-1)!;
    await act(async () => appState('background'));
    await act(async () => clock.advance(5000));
    await act(async () => appState('active'));
    expect(signals.map((s) => s.name)).toEqual(['page_view', 'page_dwell_ms', 'page_view']);
    expect(signals[1]).toMatchObject({ value: 5000 });
    expect(signals[2]).toMatchObject({ entry: 'resume' });
    await act(async () => r.unmount());
  });
});
