/** Minimal `react-native` stand-in for the vitest unit tests: the OS appearance APIs, controllable from tests. */
type Fn<T> = (v: T) => void;

export const rnState = {
  fontScale: 1,
  colorScheme: 'light' as 'light' | 'dark' | null,
  reduceMotion: false,
  reduceTransparency: false,
  appearance: new Set<Fn<{ colorScheme: 'light' | 'dark' | null }>>(),
  a11y: new Map<string, Set<Fn<boolean>>>(),
  appState: new Map<string, Set<Fn<string>>>(),
  dimensions: new Set<Fn<unknown>>(),
};

const sub = <T>(set: Set<Fn<T>>, fn: Fn<T>) => {
  set.add(fn);
  return { remove: () => set.delete(fn) };
};
const bucket = <T>(m: Map<string, Set<Fn<T>>>, k: string) => {
  let s = m.get(k);
  if (!s) m.set(k, (s = new Set()));
  return s;
};

export const PixelRatio = { getFontScale: () => rnState.fontScale, get: () => 3 };
export const Appearance = {
  getColorScheme: () => rnState.colorScheme,
  addChangeListener: (fn: Fn<{ colorScheme: 'light' | 'dark' | null }>) => sub(rnState.appearance, fn),
};
export const AccessibilityInfo = {
  isReduceMotionEnabled: async () => rnState.reduceMotion,
  isReduceTransparencyEnabled: async () => rnState.reduceTransparency,
  addEventListener: (name: string, fn: Fn<boolean>) => sub(bucket(rnState.a11y, name), fn),
};
export const AppState = {
  currentState: 'active',
  addEventListener: (name: string, fn: Fn<string>) => sub(bucket(rnState.appState, name), fn),
};
export const Dimensions = {
  get: () => ({ width: 390, height: 844, scale: 3, fontScale: rnState.fontScale }),
  addEventListener: (_: string, fn: Fn<unknown>) => sub(rnState.dimensions, fn),
};
export const Platform = { OS: 'ios' as const };

/** Test helpers: emit OS events. */
export const emit = {
  fontScale(v: number) {
    rnState.fontScale = v;
    for (const f of rnState.dimensions) f({ window: { fontScale: v } });
  },
  colorScheme(v: 'light' | 'dark') {
    rnState.colorScheme = v;
    for (const f of rnState.appearance) f({ colorScheme: v });
  },
  reduceMotion(v: boolean) {
    rnState.reduceMotion = v;
    for (const f of bucket(rnState.a11y, 'reduceMotionChanged')) f(v);
  },
  appState(name: string, v: string) {
    for (const f of bucket(rnState.appState, name)) f(v);
  },
};
