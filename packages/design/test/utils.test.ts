import { describe, expect, it } from 'vitest';
import type { WirTokenTable } from '@webster/wir';
import {
  ambientBackdrop,
  ambientImageAllowed,
  autoGridColumns,
  autoplayAllowed,
  canonicalHex,
  canvasUnitToPx,
  canvasWidth,
  clampPageMotion,
  compositeOver,
  computeCanvas,
  contrastRatio,
  cssFamily,
  cssFontStack,
  cssVarName,
  effectiveContrast,
  effectiveFocal,
  effectiveFontSize,
  fallbackStack,
  fontFaceCss,
  formatRatio,
  isCanonicalHex,
  lengthToCss,
  mix,
  needsPauseControl,
  objectPosition,
  pageTransition,
  parseHex,
  parseRatio,
  placeImage,
  placeholderColor,
  ratioOutOfRange,
  relativeLuminance,
  requestWidth,
  resolveMotion,
  resolvedBase,
  scopedAssetFamily,
  sectionPadding,
  selectModeKey,
  shadowToCss,
  tableFor,
  textScaleDamping,
  tokensToCss,
  tokensToCssVars,
  tokensToNativeTheme,
  typeRole,
  withAlpha,
  withBaseFallback,
} from '../src/site.js';
import * as service from '../src/service.js';

describe('color', () => {
  it('parses and canonicalises every hex form', () => {
    expect(canonicalHex('#F0A')).toBe('#FF00AAFF');
    expect(canonicalHex('#f0a8')).toBe('#FF00AA88');
    expect(canonicalHex('#ff5a36')).toBe('#FF5A36FF');
    expect(canonicalHex('#FF5A3680')).toBe('#FF5A3680');
    expect(() => parseHex('#12')).toThrow();
    expect(isCanonicalHex('#FF5A36FF')).toBe(true);
    expect(isCanonicalHex('#ff5a36ff')).toBe(false);
  });
  it('mix and alpha follow §3.3 (gamma-encoded, rounded per channel)', () => {
    expect(mix(parseHex('#FFFFFF'), parseHex('#000000'), 0.3)).toEqual({ r: 179, g: 179, b: 179, a: 255 });
    expect(withAlpha(parseHex('#123456'), 0.5)).toEqual({ r: 0x12, g: 0x34, b: 0x56, a: 128 });
  });
  it('WCAG luminance and contrast', () => {
    expect(relativeLuminance('#FFFFFF')).toBeCloseTo(1, 10);
    expect(relativeLuminance('#000000')).toBe(0);
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 10);
    expect(contrastRatio('#777777', '#FFFFFF')).toBeCloseTo(4.478, 3);
    expect(contrastRatio('#767676', '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
  });
  it('compares unrounded and prints floored ratios (4.499 fails 4.5)', () => {
    expect(formatRatio(4.4999)).toBe('4.49');
    expect(formatRatio(3.1029)).toBe('3.10');
  });
  it('composites alpha per D-7.1', () => {
    const half = compositeOver(parseHex('#00000080'), parseHex('#FFFFFF'));
    expect(Math.round(half.r)).toBe(127);
    expect(effectiveContrast('#00000080', '#FFFFFF')).toBeCloseTo(contrastRatio('#7F7F7F', '#FFFFFF'), 1);
    expect(effectiveContrast('#FFFFFF', '#00000000', '#000000')).toBeCloseTo(21, 5);
  });
});

describe('mode selection (design.md §9)', () => {
  const ap = (colorScheme: 'light' | 'dark', highContrast = false) => ({ colorScheme, highContrast });
  it('viewer preference when the site is auto', () => {
    expect(selectModeKey({ siteColorMode: 'auto', supportsDark: true, appearance: ap('dark') }).key).toBe('dark');
    expect(selectModeKey({ siteColorMode: 'auto', supportsDark: true, appearance: ap('light') }).key).toBe('light');
  });
  it('site lock beats the viewer scheme; highContrast always wins (D-9.1)', () => {
    expect(selectModeKey({ siteColorMode: 'light', supportsDark: true, appearance: ap('dark') }).key).toBe('light');
    expect(selectModeKey({ siteColorMode: 'dark', supportsDark: true, appearance: ap('light') }).key).toBe('dark');
    expect(selectModeKey({ siteColorMode: 'light', supportsDark: true, appearance: ap('dark', true) }).key).toBe('highContrast');
    expect(selectModeKey({ siteColorMode: 'dark', supportsDark: true, appearance: ap('light', true) }).key).toBe('dark+highContrast');
  });
  it('dark falls back to light without dark support', () => {
    expect(selectModeKey({ siteColorMode: 'dark', supportsDark: false, appearance: ap('dark', true) }).key).toBe('highContrast');
    expect(selectModeKey({ siteColorMode: 'auto', supportsDark: false, appearance: ap('dark') }).key).toBe('light');
  });
  it('page lock replaces the site lock (D-9.0) and preview may force a key (D-9.4)', () => {
    expect(selectModeKey({ siteColorMode: 'light', pageColorMode: 'dark', supportsDark: true, appearance: ap('light') }).key).toBe('dark');
    expect(selectModeKey({ siteColorMode: 'dark', pageColorMode: 'auto', supportsDark: true, appearance: ap('light') }).key).toBe('dark');
    expect(selectModeKey({ siteColorMode: 'auto', supportsDark: true, appearance: ap('light'), forcedKey: 'dark+highContrast' }).key).toBe('dark+highContrast');
    expect(selectModeKey({ siteColorMode: 'auto', supportsDark: false, appearance: ap('light'), forcedKey: 'dark' }).key).toBe('light');
  });
  it('tableFor merges sparse modes; withBaseFallback fills missing base tokens (WR4003)', () => {
    const base = resolvedBase().wir;
    expect(tableFor(base, 'light')).toBe(base.tokens);
    expect((tableFor(base, 'dark')['color.surface'] as { hex: string }).hex).toBe('#121214FF');
    const partial: WirTokenTable = { 'color.primary': { $t: 'color', hex: '#000000FF' } };
    const { table, missing } = withBaseFallback(partial, base.tokens);
    expect(missing.length).toBe(Object.keys(base.tokens).length - 1);
    expect(table['color.primary']).toEqual({ $t: 'color', hex: '#000000FF' });
    expect(table['space.md']).toEqual(base.tokens['space.md']);
  });
});

describe('CSS custom properties', () => {
  const base = resolvedBase().wir;
  const vars = new Map(tokensToCssVars(base.tokens));
  it('names and values', () => {
    expect(cssVarName('color.onPrimary')).toBe('--wv-color-on-primary');
    expect(vars.get('--wv-color-primary')).toBe('#3451D1FF');
    expect(vars.get('--wv-space-md')).toBe('16px');
    expect(vars.get('--wv-motion-page')).toBe('320ms');
    expect(vars.get('--wv-motion-ease-standard')).toBe('cubic-bezier(0.2,0,0,1)');
    expect(vars.get('--wv-opacity-disabled')).toBe('0.38');
    expect(vars.get('--wv-z-overlay')).toBe('500');
    expect(vars.get('--wv-shadow-none')).toBe('none');
    expect(vars.get('--wv-shadow-lg')).toBe('0px 12px 32px -4px #0000001F, 0px 2px 6px 0px #0000001F');
    expect(vars.get('--wv-type-body-size')).toBe('16px');
    expect(vars.get('--wv-type-body-line')).toBe('1.5');
    expect(vars.get('--wv-type-h1-tracking')).toBe('-0.015em');
    expect(vars.get('--wv-type-body')).toBe('normal 400 16px/1.5 "Pretendard", system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif');
    expect(vars.get('--wv-font-mono')).toBe('"JetBrains Mono", ui-monospace, "SFMono-Regular", "Menlo", monospace');
  });
  it('applies text scale with damping and rgb formatting', () => {
    const scaled = new Map(tokensToCssVars(base.tokens, { textScale: 2, colorFormat: 'rgb' }));
    expect(scaled.get('--wv-type-body-size')).toBe('32px');
    expect(scaled.get('--wv-type-display-size')).toBe('78px'); // 52 · (1 + 1 · 0.5)
    expect(scaled.get('--wv-color-overlay')).toBe('rgb(0 0 0 / 0.549)');
  });
  it('rule text and canvas units', () => {
    expect(tokensToCss({ 'space.md': { $t: 'length', value: 16, unit: 'px' } }, '[data-wv-canvas]')).toBe('[data-wv-canvas]{--wv-space-md:16px}');
    expect(lengthToCss({ $t: 'length', value: 50, unit: 'vw' })).toBe('50cqw');
    expect(lengthToCss({ $t: 'length', value: 100, unit: 'vh' })).toBe('100cqh');
    expect(lengthToCss({ $t: 'length', value: 100, unit: 'svh' })).toBe('100cqh');
    expect(shadowToCss([])).toBe('none');
  });
  it('escapes font family names (R-10.5)', () => {
    expect(cssFamily('Evil"; } body { x')).toBe('"Evil\\"; } body { x"');
    expect(cssFamily('sans-serif')).toBe('sans-serif');
    expect(cssFontStack(['Brand'], { buildId: 'bld_1', assetFamilies: new Set(['Brand']) })).toMatch(/^"wv-bld_1-Brand", system-ui/);
    expect(scopedAssetFamily('bld_X', 'Brand')).toBe('wv-bld_X-Brand');
  });
});

describe('React Native theme', () => {
  const t = tokensToNativeTheme(resolvedBase().wir.tokens, { fontAvailable: (f) => f === 'Pretendard' });
  it('maps every category to plain numbers / strings', () => {
    expect(t.colors.primary).toBe('#3451D1FF');
    expect(t.space.md).toBe(16);
    expect(t.radius.full).toBe(999);
    expect(t.size.touch).toBe(44);
    expect(t.type.body).toEqual({ fontFamily: 'Pretendard', fontSize: 16, fontWeight: '400', lineHeight: 24, letterSpacing: 0, fontStyle: 'normal' });
    expect(t.type.h1!.letterSpacing).toBe(-0.6);
    expect(t.type.code!.fontFamily).toBeUndefined(); // JetBrains Mono not registered → system font
    expect(t.durations.page).toBe(320);
    expect(t.easings.easeStandard).toEqual([0.2, 0, 0, 1]);
    expect(t.easings.easeLinear).toBe('linear');
    expect(t.opacity.scrim).toBe(0.55);
    expect(t.z.top).toBe(900);
    expect(t.shadow.none).toBeNull();
    expect(t.shadow.card).toMatchObject({ shadowColor: '#000000', shadowOffset: { width: 0, height: 4 }, shadowRadius: 10, boxShadow: '0px 4px 20px 0px #0000001F' });
    expect(t.shadow.card!.shadowOpacity).toBeCloseTo(0.122, 3);
  });
});

describe('typography scaling (design.md §6.2)', () => {
  it('k(s) and effective sizes', () => {
    expect(textScaleDamping(16)).toBe(1);
    expect(textScaleDamping(20)).toBe(1);
    expect(textScaleDamping(30)).toBe(0.75);
    expect(textScaleDamping(40)).toBe(0.5);
    expect(effectiveFontSize(16, 1.5)).toBe(24);
    expect(effectiveFontSize(40, 2)).toBe(60);
    expect(effectiveFontSize(16, 5)).toBe(48); // clamped to 3
    expect(effectiveFontSize(16, 0.5)).toBeCloseTo(13.6, 10); // clamped to 0.85
  });
  it('role classes (D-6.2)', () => {
    expect(typeRole('h1')).toBe('heading');
    expect(typeRole('title')).toBe('heading');
    expect(typeRole('h7custom')).toBe('heading');
    expect(typeRole('badge')).toBe('ui');
    expect(typeRole('buttonLabel')).toBe('ui');
    expect(typeRole('quote')).toBe('body');
  });
});

describe('canvas geometry (design.md §10)', () => {
  it('width clamp and presentation', () => {
    expect(canvasWidth(320)).toBe(320);
    expect(canvasWidth(359)).toBe(359);
    expect(canvasWidth(360)).toBe(360);
    expect(canvasWidth(390)).toBe(390);
    expect(canvasWidth(520)).toBe(520);
    expect(canvasWidth(521)).toBe(520);
    expect(computeCanvas({ stageWidth: 390, stageHeight: 844 })).toMatchObject({ width: 390, height: 844, left: 0, presentation: 'compact' });
    expect(computeCanvas({ stageWidth: 1440, stageHeight: 900 })).toMatchObject({ width: 520, left: 460, presentation: 'column' });
    expect(computeCanvas({ stageWidth: 1441, stageHeight: 900 }).left).toBe(461); // round(460.5)
  });
  it('insets: safe area + feed site bar in compact; only intersecting safe area in column', () => {
    const c = computeCanvas({ stageWidth: 390, stageHeight: 844, safeArea: { top: 47, right: 0, bottom: 34, left: 0 }, feedSiteBar: true });
    expect(c.insets).toEqual({ top: 47, right: 0, bottom: 90, left: 0 });
    const col = computeCanvas({ stageWidth: 1000, stageHeight: 700, safeArea: { top: 0, right: 0, bottom: 20, left: 59 }, feedSiteBar: true });
    expect(col.insets).toEqual({ top: 0, right: 0, bottom: 20, left: 0 });
    expect(sectionPadding(c.insets, { first: true, last: false, fillViewport: false })).toEqual({ top: 47, right: 0, bottom: 0, left: 0 });
    expect(sectionPadding(c.insets, { first: false, last: false, fillViewport: true })).toEqual({ top: 47, right: 0, bottom: 90, left: 0 });
  });
  it('canvas units and auto grid', () => {
    expect(canvasUnitToPx(50, 'vw', { width: 520, height: 900 })).toBe(260);
    expect(canvasUnitToPx(100, 'svh', { width: 520, height: 900 })).toBe(900);
    expect(autoGridColumns(350, 160, 8)).toBe(2);
    expect(autoGridColumns(100, 160, 8)).toBe(1);
  });
  it('backdrop test vectors of §10.3', () => {
    expect(ambientBackdrop('#FFFFFF').color).toBe('#B3B3B3FF');
    expect(ambientBackdrop('#FFF8F2').color).toBe('#B3AEA9FF');
    expect(ambientBackdrop('#121214').color).toBe('#202022FF');
    const b = ambientBackdrop('#121214');
    expect(b.chrome).toBe('dark');
    expect(ambientBackdrop('#FFFFFF').chrome).toBe('light');
    expect(b.css).toBe(`radial-gradient(ellipse at 50% 50%, #202022FF 0%, #202022FF 55%, ${b.edge} 100%)`);
    expect(ambientImageAllowed({ reducedTransparency: false, dataSaver: false, forcedColors: false })).toBe(true);
    expect(ambientImageAllowed({ reducedTransparency: true, dataSaver: false, forcedColors: false })).toBe(false);
  });
});

describe('motion (design.md §12, viewport.md §8)', () => {
  it('reduced motion: 0 for transforms, opacity capped at 120, loops disabled', () => {
    expect(resolveMotion({ kind: 'transform', durationMs: 300 }, false)).toEqual({ durationMs: 300, enabled: true });
    expect(resolveMotion({ kind: 'transform', durationMs: 300 }, true)).toEqual({ durationMs: 0, enabled: true });
    expect(resolveMotion({ kind: 'opacity', durationMs: 300 }, true)).toEqual({ durationMs: 120, enabled: true });
    expect(resolveMotion({ kind: 'opacity', durationMs: 80 }, true)).toEqual({ durationMs: 80, enabled: true });
    expect(resolveMotion({ kind: 'color', durationMs: 220 }, true).durationMs).toBe(0);
    expect(resolveMotion({ kind: 'transform', durationMs: 3000, looping: true }, true).enabled).toBe(false);
    expect(resolveMotion({ kind: 'transform', durationMs: 300, scrollLinked: true }, true).enabled).toBe(false);
  });
  it('page transitions', () => {
    expect(clampPageMotion(100)).toBe(200);
    expect(clampPageMotion(900)).toBe(450);
    expect(clampPageMotion(undefined)).toBe(320);
    expect(pageTransition('auto', { reducedMotion: false, pageMotionMs: 340 })).toEqual({ style: 'slide', durationMs: 340 });
    expect(pageTransition('fade', { reducedMotion: false })).toEqual({ style: 'crossfade', durationMs: 320 });
    expect(pageTransition('zoom', { reducedMotion: false })).toEqual({ style: 'zoom', durationMs: 320 });
    expect(pageTransition('none', { reducedMotion: true })).toEqual({ style: 'none', durationMs: 0 });
    expect(pageTransition('slide', { reducedMotion: true })).toEqual({ style: 'crossfade', durationMs: 100 });
  });
  it('pause and autoplay rules', () => {
    expect(needsPauseControl(6000, false)).toBe(true);
    expect(needsPauseControl(4000, false)).toBe(false);
    expect(autoplayAllowed({ reducedMotion: false, dataSaver: false, muted: true, inView: true })).toBe(true);
    expect(autoplayAllowed({ reducedMotion: true, dataSaver: false, muted: true, inView: true })).toBe(false);
    expect(autoplayAllowed({ reducedMotion: false, dataSaver: false, muted: false, inView: true })).toBe(false);
  });
});

describe('images (design.md §13)', () => {
  it('focal point formula D-13.4', () => {
    // 4:3 image in a square container, focal at the right edge
    expect(placeImage(300, 300, 400, 300, 'cover', { x: 1, y: 0.5 })).toEqual({ x: -100, y: 0, width: 400, height: 300 });
    expect(placeImage(300, 300, 400, 300, 'cover', { x: 0.5, y: 0.5 })).toEqual({ x: -50, y: 0, width: 400, height: 300 });
    expect(placeImage(300, 300, 400, 300, 'cover', { x: 0, y: 0 })).toEqual({ x: 0, y: 0, width: 400, height: 300 });
    // tall image in a wide box, focal at 0.25 height
    const p = placeImage(400, 200, 1000, 2000, 'cover', { x: 0.5, y: 0.25 });
    expect(p.width).toBe(400);
    expect(p.height).toBe(800);
    expect(p.y).toBe(-100); // 100 − 0.25·800 = −100
    expect(objectPosition(400, 200, 1000, 2000, { x: 0.5, y: 0.25 })).toBe('0px -100px');
    expect(placeImage(300, 300, 400, 200, 'contain')).toEqual({ x: 0, y: 75, width: 300, height: 150 });
    expect(effectiveFocal(undefined, { focal: { x: 0.2, y: 0.8 } })).toEqual({ x: 0.2, y: 0.8 });
    expect(effectiveFocal({ x: 0.1, y: 0.1 }, { focal: { x: 0.2, y: 0.8 } })).toEqual({ x: 0.1, y: 0.1 });
  });
  it('ratios and request widths (D-13.2, D-13.5)', () => {
    expect(parseRatio('16:9')).toBeCloseTo(16 / 9, 10);
    expect(parseRatio('4/5')).toBe(0.8);
    expect(parseRatio(1.5)).toBe(1.5);
    expect(parseRatio('x')).toBeNull();
    expect(ratioOutOfRange(0.2)).toBe(true);
    expect(ratioOutOfRange(4)).toBe(false);
    expect(requestWidth(390, 3)).toBe(1280); // 1170 → 1280
    expect(requestWidth(390, 3, { dataSaver: true })).toBe(828); // dpr 2 → 780 → 828
    expect(requestWidth(100, 0.5)).toBe(160);
    expect(requestWidth(1000, 3)).toBe(2048);
    expect(requestWidth(390, 2, { intrinsicWidth: 600 })).toBe(600);
    expect(placeholderColor({ dominant: '#123456FF' }, '#F4F4F6FF')).toBe('#123456FF');
    expect(placeholderColor(undefined, '#F4F4F6FF')).toBe('#F4F4F6FF');
  });
});

describe('fonts', () => {
  it('fallback stacks (D-4.18) and @font-face generation', () => {
    expect(fallbackStack(['JetBrains Mono'])[0]).toBe('ui-monospace');
    expect(fallbackStack(['Inter'])[0]).toBe('system-ui');
    expect(fallbackStack(['Inter'], 'android')).toEqual(['Roboto', 'Noto Sans CJK KR']);
    const css = fontFaceCss(resolvedBase().wir.fonts, { baseUrl: 'https://cdn.webster.test/fonts' });
    expect(css).toContain('font-family:"Pretendard";font-style:normal;font-weight:100 900');
    expect(css).toContain('https://cdn.webster.test/fonts/pretendard/variable.woff2');
    expect(() => fontFaceCss([], { baseUrl: 'http://evil.test/' })).toThrow();
  });
});

describe('service UI tokens (design.md §2)', () => {
  it('keeps its own namespace and readable contrast in both schemes', () => {
    for (const t of [service.SERVICE_LIGHT, service.SERVICE_DARK]) {
      expect(contrastRatio(t.color.text, t.color.surface)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(t.color.textMuted, t.color.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.onPrimary, t.color.primary)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.color.outline, t.color.surface)).toBeGreaterThanOrEqual(3);
    }
    const css = service.serviceCss();
    expect(css).toContain('--wui-color-text:#111114FF');
    expect(css).toContain('@media (prefers-color-scheme: dark)');
    expect(css).not.toContain('--wv-');
  });
});
