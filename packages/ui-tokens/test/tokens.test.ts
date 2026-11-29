import { describe, expect, it } from 'vitest';
import { colors, contrastRatio, cssVariables, themeStylesheet } from '../src/index.js';

describe('service UI tokens', () => {
  it('light and dark define the same color keys', () => {
    expect(Object.keys(colors.dark).sort()).toEqual(Object.keys(colors.light).sort());
  });

  for (const scheme of ['light', 'dark'] as const) {
    const c = colors[scheme];
    it(`${scheme}: text pairs meet WCAG AA`, () => {
      for (const bg of [c.bg, c.bgElevated, c.surface]) {
        expect(contrastRatio(c.text, bg)).toBeGreaterThanOrEqual(7);
        expect(contrastRatio(c.textSecondary, bg)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrastRatio(c.textTertiary, c.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.onAccent, c.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.onDanger, c.danger)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.accent, c.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.danger, c.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.success, c.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.warning, c.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.focusRing, c.bg)).toBeGreaterThanOrEqual(3);
    });
  }

  it('emits namespaced CSS variables', () => {
    expect(cssVariables('dark')['--wui-color-text-secondary']).toBe(colors.dark.textSecondary);
    const css = themeStylesheet();
    expect(css).toContain('prefers-color-scheme: dark');
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).not.toMatch(/\$color\./);
  });
});
