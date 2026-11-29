// A3.13 (web): the viewer's text scale comes from the browser's default font size (the root computed font-size),
// so a 20 px browser default scales site text 1.25× like a 125 % OS text size does on native.
import { describe, expect, it } from 'vitest';
import { browserAppearance, textScaleFromRootFontSize, type AppearanceWindow } from '../src/web/appearance.js';

function fakeWindow(opts: { rootFontSize: string; matches?: string[]; theme?: string }): AppearanceWindow {
  return {
    matchMedia: (q: string) => ({ matches: (opts.matches ?? []).includes(q) }),
    getComputedStyle: () => ({ fontSize: opts.rootFontSize }),
    document: { documentElement: { dataset: opts.theme ? { theme: opts.theme } : {} } },
  };
}

describe('browserAppearance', () => {
  it('derives textScale from the root computed font-size (20px → 1.25)', () => {
    expect(browserAppearance(fakeWindow({ rootFontSize: '20px' })).textScale).toBe(1.25);
    expect(browserAppearance(fakeWindow({ rootFontSize: '16px' })).textScale).toBe(1);
    expect(browserAppearance(fakeWindow({ rootFontSize: '24px' })).textScale).toBe(1.5);
  });

  it('falls back to 1 for unusable values and clamps extremes', () => {
    expect(textScaleFromRootFontSize('')).toBe(1);
    expect(textScaleFromRootFontSize('abc')).toBe(1);
    expect(textScaleFromRootFontSize('0px')).toBe(1);
    expect(textScaleFromRootFontSize('9px')).toBe(0.85);
    expect(textScaleFromRootFontSize('96px')).toBe(3);
    expect(textScaleFromRootFontSize('17px')).toBe(1.0625);
  });

  it('reads the media queries and the forced service theme', () => {
    const a = browserAppearance(fakeWindow({ rootFontSize: '16px', matches: ['(prefers-color-scheme: dark)', '(prefers-contrast: more)', '(prefers-reduced-motion: reduce)'] }));
    expect(a).toEqual({ colorScheme: 'dark', highContrast: true, forcedColors: false, reducedMotion: true, reducedTransparency: false, textScale: 1 });
    expect(browserAppearance(fakeWindow({ rootFontSize: '16px', matches: ['(prefers-color-scheme: dark)'], theme: 'light' })).colorScheme).toBe('light');
  });

  it('is the SSR default without a window', () => {
    expect(browserAppearance(undefined).textScale).toBe(1);
  });
});
