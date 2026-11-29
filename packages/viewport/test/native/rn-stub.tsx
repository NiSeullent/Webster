/**
 * Minimal stand-in for `react-native` used only by the native binding's unit test (Node cannot load the real
 * Flow-typed package). Host components are plain host elements so react-test-renderer can find them and
 * call their props; Animated timings complete synchronously. Behaviour on devices is NOT covered by this.
 */
import { Component, createElement, forwardRef, type ReactNode } from 'react';

export const log = {
  announcements: [] as string[],
  focused: [] as number[],
  appState: [] as ((s: string) => void)[],
  scrollTo: [] as { y: number }[],
  /** When true, Animated.parallel(...).start() keeps its completion callback in `held` (inspect mid-transition). */
  hold: false,
  held: [] as (() => void)[],
};

const host = (name: string) =>
  forwardRef<unknown, Record<string, unknown> & { children?: ReactNode }>(function Host(props, ref) {
    return createElement(name, { ...props, ref });
  });

export const View = host('View');
export const Text = host('Text');
export const Pressable = host('Pressable');

export class ScrollView extends Component<Record<string, unknown> & { children?: ReactNode }> {
  scrollTo(o: { y: number }) {
    log.scrollTo.push(o);
  }
  render() {
    return createElement('ScrollView', this.props);
  }
}

class Value {
  v: number;
  constructor(v: number) {
    this.v = v;
  }
  setValue(v: number) {
    this.v = v;
  }
}

const timing = (val: Value, cfg: { toValue: number }) => ({
  start(cb?: (r: { finished: boolean }) => void) {
    val.setValue(cfg.toValue);
    cb?.({ finished: true });
  },
});

export const Animated = {
  View: host('AnimatedView'),
  Value,
  add: (a: unknown, b: unknown) => ({ add: [a, b] }),
  timing,
  parallel: (anims: { start(cb?: () => void): void }[]) => ({
    start(cb?: (r: { finished: boolean }) => void) {
      for (const a of anims) a.start();
      if (log.hold) log.held.push(() => cb?.({ finished: true }));
      else cb?.({ finished: true });
    },
  }),
};

export const Easing = { bezier: () => (t: number) => t, linear: (t: number) => t };
export const StyleSheet = { create: <T,>(s: T) => s, absoluteFill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 } };
export const AccessibilityInfo = {
  isReduceMotionEnabled: async () => false,
  addEventListener: () => ({ remove() {} }),
  announceForAccessibility: (m: string) => log.announcements.push(m),
  setAccessibilityFocus: (n: number) => log.focused.push(n),
};
export const AppState = {
  addEventListener: (_: string, fn: (s: string) => void) => {
    log.appState.push(fn);
    return { remove() {} };
  },
};
export const findNodeHandle = () => 42;
