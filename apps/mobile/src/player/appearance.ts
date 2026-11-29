/**
 * The viewer's OS appearance for sites (runtime.md ViewerAppearance, design.md §6.2 / D-9): text scale from
 * `PixelRatio.getFontScale()` (Dynamic Type / Android font scale), the colour scheme from `Appearance`, reduced motion
 * and reduced transparency from `AccessibilityInfo`. Renderers disable platform font scaling (D-6.3) and apply this
 * text scale themselves, so the same site reads the same on web and native.
 *
 * Changes are pushed to subscribers: the colour scheme and accessibility events directly, the font scale through
 * `Dimensions` change events and whenever the app returns to the foreground (Android applies a new font scale then).
 */
import { AccessibilityInfo, AppState, Appearance, Dimensions, PixelRatio } from 'react-native';
import type { ViewerAppearance } from '@webster/wir';

export interface AppearanceSource {
  get(): ViewerAppearance;
  subscribe(fn: () => void): () => void;
  dispose(): void;
}

function fontScale(): number {
  try {
    const s = PixelRatio.getFontScale();
    return Number.isFinite(s) && s > 0 ? s : 1;
  } catch {
    return 1;
  }
}

export function createAppearanceSource(): AppearanceSource {
  const listeners = new Set<() => void>();
  let reducedMotion = false;
  let reducedTransparency = false;
  let last = '';
  const read = (): ViewerAppearance => ({
    colorScheme: Appearance.getColorScheme() === 'dark' ? 'dark' : 'light',
    highContrast: false,
    forcedColors: false,
    reducedMotion,
    reducedTransparency,
    textScale: fontScale(),
  });
  const changed = () => {
    const key = JSON.stringify(read());
    if (key === last) return;
    last = key;
    for (const l of [...listeners]) l();
  };
  last = JSON.stringify(read());
  void AccessibilityInfo.isReduceMotionEnabled().then(
    (v) => {
      reducedMotion = v;
      changed();
    },
    () => undefined,
  );
  void AccessibilityInfo.isReduceTransparencyEnabled?.().then(
    (v) => {
      reducedTransparency = v;
      changed();
    },
    () => undefined,
  );
  const subs = [
    Appearance.addChangeListener(() => changed()),
    AccessibilityInfo.addEventListener('reduceMotionChanged', (v: boolean) => {
      reducedMotion = v;
      changed();
    }),
    AccessibilityInfo.addEventListener('reduceTransparencyChanged', (v: boolean) => {
      reducedTransparency = v;
      changed();
    }),
    Dimensions.addEventListener('change', () => changed()),
    AppState.addEventListener('change', (st: string) => {
      if (st === 'active') changed();
    }),
  ];
  return {
    get: read,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      listeners.clear();
      for (const s of subs) s?.remove();
    },
  };
}

let shared: AppearanceSource | null = null;

/** The app-wide appearance source (created on first use). */
export function appearanceSource(): AppearanceSource {
  shared ??= createAppearanceSource();
  return shared;
}
