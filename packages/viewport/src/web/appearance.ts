/**
 * The viewer's appearance in a browser (host.ts `ViewerAppearance`): media queries for scheme / contrast / motion /
 * transparency, the service UI's forced theme (`<html data-theme>`), and the text scale (A3.13). Browsers express
 * the user's text size as the default font size, which only reaches px-based layouts through the root computed
 * `font-size`: textScale = root font-size / 16 px, clamped like the runtime does (0.85 … 3).
 */
import type { ViewerAppearance } from '@webster/wir';

/** The slice of `window` this module reads (injectable for tests). */
export interface AppearanceWindow {
  matchMedia?: (query: string) => { matches: boolean };
  getComputedStyle?: (el: never) => { fontSize: string };
  document?: { documentElement?: { dataset?: Record<string, string | undefined> } };
}

export const DEFAULT_ROOT_FONT_PX = 16;

/** `getComputedStyle(documentElement).fontSize` → text scale (1 when unknown). */
export function textScaleFromRootFontSize(fontSize: string | null | undefined): number {
  const px = parseFloat(fontSize ?? '');
  if (!Number.isFinite(px) || px <= 0) return 1;
  const scale = Math.min(3, Math.max(0.85, px / DEFAULT_ROOT_FONT_PX));
  return Math.round(scale * 10000) / 10000;
}

export function browserAppearance(win: AppearanceWindow | undefined = typeof window !== 'undefined' ? (window as unknown as AppearanceWindow) : undefined): ViewerAppearance {
  const mq = (q: string) => {
    try {
      return Boolean(win?.matchMedia?.(q).matches);
    } catch {
      return false;
    }
  };
  const root = win?.document?.documentElement;
  const forced = root?.dataset?.theme;
  let fontSize: string | undefined;
  try {
    fontSize = root && win?.getComputedStyle ? win.getComputedStyle(root as never).fontSize : undefined;
  } catch {
    fontSize = undefined;
  }
  return {
    colorScheme: forced === 'dark' || forced === 'light' ? forced : mq('(prefers-color-scheme: dark)') ? 'dark' : 'light',
    highContrast: mq('(prefers-contrast: more)'),
    forcedColors: mq('(forced-colors: active)'),
    reducedMotion: mq('(prefers-reduced-motion: reduce)'),
    reducedTransparency: mq('(prefers-reduced-transparency: reduce)'),
    textScale: textScaleFromRootFontSize(fontSize),
  };
}
