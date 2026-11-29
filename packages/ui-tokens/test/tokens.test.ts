import { describe, expect, it } from 'vitest';
import { avatarColors, colors, contrastRatio, cssVariables, themeStylesheet } from '../src/index.js';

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

  // A10 Q1 (ADR-0838): every foreground/background pair the service UI actually draws — tone text on its soft
  // background (badges, banners), secondary/tertiary text on every surface, badge counts — meets WCAG 1.4.3 AA
  // (4.5:1). Found by axe on the real pages: success on successSoft was 4.49:1.
  for (const scheme of ['light', 'dark'] as const) {
    const c = colors[scheme];
    it(`${scheme}: every drawn pair meets 4.5:1`, () => {
      const pairs: Array<[string, string, string]> = [
        ['success', c.success, c.successSoft],
        ['danger', c.danger, c.dangerSoft],
        ['warning', c.warning, c.warningSoft],
        ['info', c.info, c.infoSoft],
        ['accent', c.accent, c.accentSoft],
        ['onBadge', c.onBadge, c.badge],
        ['textInverse', c.textInverse, c.text],
      ];
      for (const bg of ['bg', 'bgElevated', 'surface', 'surfaceAlt'] as const) {
        pairs.push([`textSecondary/${bg}`, c.textSecondary, c[bg]], [`textTertiary/${bg}`, c.textTertiary, c[bg]], [`accent/${bg}`, c.accent, c[bg]]);
        for (const tone of ['success', 'danger', 'warning', 'info'] as const) pairs.push([`${tone}/${bg}`, c[tone], c[bg]]);
      }
      const failing = pairs.filter(([, fg, bg]) => contrastRatio(fg, bg) < 4.5).map(([n, fg, bg]) => `${n} ${contrastRatio(fg, bg).toFixed(2)}`);
      expect(failing).toEqual([]);
    });
  }

  it('avatar fallback colors carry white initials at ≥ 4.5:1', () => {
    expect(avatarColors.length).toBeGreaterThanOrEqual(6);
    for (const bg of avatarColors) expect(contrastRatio('#FFFFFF', bg), bg).toBeGreaterThanOrEqual(4.5);
  });

  it('emits namespaced CSS variables', () => {
    expect(cssVariables('dark')['--wui-color-text-secondary']).toBe(colors.dark.textSecondary);
    const css = themeStylesheet();
    expect(css).toContain('prefers-color-scheme: dark');
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).not.toMatch(/\$color\./);
  });
});
