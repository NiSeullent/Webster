// design.md §16 (1): `base` resolves to exactly the values of §5 for all four mode keys.
// The expected values below are transcribed from design.md §5 independently of base.wdesign (which the compiler owns:
// packages/wview-lang/stdlib/base.wdesign; resolvedBase() is the compiler's output, see compiler-parity.test.ts).
import { describe, expect, it } from 'vitest';
import { baseWirDesign, evaluateContrast, resolvedBase, tableFor } from '../src/site.js';

const LIGHT_COLORS: Record<string, string> = {
  primary: '#3451D1', onPrimary: '#FFFFFF', secondary: '#4A4E5A', onSecondary: '#FFFFFF', accent: '#C2410C', onAccent: '#FFFFFF',
  surface: '#FFFFFF', onSurface: '#17171A', surfaceAlt: '#F4F4F6', onSurfaceAlt: '#17171A', surfaceRaised: '#FFFFFF',
  onSurfaceRaised: '#17171A', muted: '#5C5E66', outline: '#8A8C95', divider: '#E4E4E8', link: '#3451D1', focus: '#3451D1',
  success: '#1E7A3A', onSuccess: '#FFFFFF', warning: '#F2B200', onWarning: '#231A00', danger: '#C3262C', onDanger: '#FFFFFF',
  info: '#1B66C9', onInfo: '#FFFFFF', overlay: '#0000008C', shadow: '#0000001F', transparent: '#00000000',
};
const DARK_COLORS: Record<string, string> = {
  primary: '#9AAEFF', onPrimary: '#0E1A52', secondary: '#C5C8D2', onSecondary: '#1E2028', accent: '#FF9A6B', onAccent: '#3A1200',
  surface: '#121214', onSurface: '#F2F2F5', surfaceAlt: '#1B1B1F', onSurfaceAlt: '#F2F2F5', surfaceRaised: '#232328',
  onSurfaceRaised: '#F2F2F5', muted: '#A6A8B1', outline: '#6F717B', divider: '#2C2C32', link: '#9AAEFF', focus: '#9AAEFF',
  success: '#62C985', onSuccess: '#04230F', warning: '#FFCC4D', onWarning: '#2A1F00', danger: '#FF8E8E', onDanger: '#3D0004',
  info: '#82B6FF', onInfo: '#00204A', overlay: '#000000B3', shadow: '#00000066',
};
const px = (value: number) => ({ $t: 'length', value, unit: 'px' });
const em = (value: number) => ({ $t: 'length', value, unit: 'em' });
const SPACE = { none: 0, xxs: 2, xs: 4, sm: 8, md: 16, lg: 24, xl: 40, xxl: 64, gutter: 20, section: 48 };
const RADIUS = { none: 0, xs: 4, sm: 6, md: 14, lg: 20, xl: 28, full: 999 };
const SIZE = {
  hairline: 1, border: 1, focusRing: 2, iconSm: 16, iconMd: 20, iconLg: 24, avatarXs: 24, avatarSm: 32, avatarMd: 48, avatarLg: 72,
  avatarXl: 112, touch: 44, control: 48,
};
const TYPE: Record<string, [string, number, number, number, number]> = {
  display: ['display', 52, 800, 1.05, -0.02], h1: ['display', 40, 700, 1.1, -0.015], h2: ['display', 30, 700, 1.2, -0.01],
  h3: ['display', 24, 600, 1.25, 0], h4: ['body', 20, 600, 1.3, 0], lead: ['body', 18, 400, 1.5, 0], body: ['body', 16, 400, 1.5, 0],
  bodySm: ['body', 14, 400, 1.45, 0], label: ['body', 14, 600, 1.3, 0.01], caption: ['body', 12, 400, 1.4, 0.01], code: ['mono', 14, 400, 1.5, 0],
};
const FONT: Record<string, string[]> = { body: ['Pretendard'], display: ['Pretendard'], mono: ['JetBrains Mono'] };
const layer = (x: number, y: number, blur: number, spread: number, hex: string) => ({ x: px(x), y: px(y), blur: px(blur), spread: px(spread), color: { $t: 'color', hex } });

function expectedLight(): Record<string, unknown> {
  const t: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(LIGHT_COLORS)) t[`color.${k}`] = { $t: 'color', hex: (v.length === 7 ? v + 'FF' : v).toUpperCase() };
  for (const [k, v] of Object.entries(SPACE)) t[`space.${k}`] = px(v);
  for (const [k, v] of Object.entries(RADIUS)) t[`radius.${k}`] = px(v);
  for (const [k, v] of Object.entries(SIZE)) t[`size.${k}`] = px(v);
  for (const [k, v] of Object.entries(FONT)) t[`font.${k}`] = v;
  for (const [k, [fam, size, weight, line, tr]] of Object.entries(TYPE)) {
    t[`type.${k}`] = { family: FONT[fam], size: px(size), weight, line, tracking: em(tr), italic: false };
  }
  const sh = '#0000001F';
  t['shadow.none'] = [];
  t['shadow.sm'] = [layer(0, 1, 3, 0, sh)];
  t['shadow.card'] = [layer(0, 4, 20, 0, sh)];
  t['shadow.lg'] = [layer(0, 12, 32, -4, sh), layer(0, 2, 6, 0, sh)];
  t['shadow.overlay'] = [layer(0, 24, 48, 0, sh)];
  for (const [k, v] of Object.entries({ instant: 0, fast: 120, base: 220, slow: 400, page: 320 })) t[`motion.${k}`] = { $t: 'duration', ms: v };
  t['motion.easeStandard'] = 'cubic-bezier(0.2,0,0,1)';
  t['motion.easeEnter'] = 'cubic-bezier(0,0,0,1)';
  t['motion.easeExit'] = 'cubic-bezier(0.3,0,1,1)';
  t['motion.easeLinear'] = 'linear';
  for (const [k, v] of Object.entries({ disabled: 0.38, muted: 0.64, hover: 0.08, pressed: 0.12, scrim: 0.55 })) t[`opacity.${k}`] = v;
  for (const [k, v] of Object.entries({ base: 0, raised: 10, sticky: 100, overlay: 500, top: 900 })) t[`z.${k}`] = v;
  return t;
}

const hex8 = (v: string) => (v.length === 7 ? v + 'FF' : v);

describe('base (design.md §5)', () => {
  const base = resolvedBase();

  it('resolves without diagnostics', () => {
    expect(base.diagnostics).toEqual([]);
    expect(base.wir.chain).toEqual(['base']);
    expect(base.wir.supports.dark).toBe(true);
    expect(base.wir.baseVersion).toBe('1.0');
  });

  it('light table equals §5 exactly (every token, nothing else)', () => {
    const exp = expectedLight();
    expect(Object.keys(base.wir.tokens).sort()).toEqual(Object.keys(exp).sort());
    expect(base.wir.tokens).toEqual(exp);
  });

  it('dark table = light ⊕ the §5.1 dark column, shadows re-bound to dark color.shadow', () => {
    const dark = base.tables.dark!;
    for (const [k, v] of Object.entries(DARK_COLORS)) expect(dark[`color.${k}`], k).toEqual({ $t: 'color', hex: hex8(v) });
    expect(dark['color.transparent']).toEqual({ $t: 'color', hex: '#00000000' });
    expect(dark['shadow.card']).toEqual([layer(0, 4, 20, 0, '#00000066')]);
    expect(dark['shadow.lg']).toEqual([layer(0, 12, 32, -4, '#00000066'), layer(0, 2, 6, 0, '#00000066')]);
    // everything that is not a color or a shadow is unchanged
    for (const k of Object.keys(dark)) if (!k.startsWith('color.') && !k.startsWith('shadow.')) expect(dark[k]).toEqual(base.wir.tokens[k]);
  });

  // §5.1.3 is "aliases only": the ≥ 3 px focus ring in highContrast is a renderer obligation (runtime design.ts),
  // not a token of the layer. (The former duplicate base.wdesign of this package added `size { focusRing: 3px }`.)
  it('highContrast layers are the §5.1.3 aliases over the active scheme', () => {
    const hc = base.wir.modes.highContrast!;
    const on = { $t: 'color', hex: '#17171AFF' };
    expect(hc).toEqual({
      'color.divider': on,
      'color.focus': on,
      'color.link': on,
      'color.muted': on,
      'color.outline': on,
      'color.surfaceAlt': { $t: 'color', hex: '#FFFFFFFF' },
    });
    const dhc = base.tables['dark+highContrast']!;
    for (const k of ['muted', 'link', 'onSurfaceAlt', 'onSurfaceRaised', 'outline', 'divider', 'focus']) {
      expect(dhc[`color.${k}`], k).toEqual({ $t: 'color', hex: '#F2F2F5FF' });
    }
    expect(dhc['color.surfaceAlt']).toEqual({ $t: 'color', hex: '#121214FF' });
    expect(dhc['color.surfaceRaised']).toEqual({ $t: 'color', hex: '#121214FF' });
  });

  it('sparse modes contain only differing entries and merge back to the full tables', () => {
    const w = base.wir;
    for (const k of ['dark', 'highContrast', 'dark+highContrast'] as const) {
      for (const [key, v] of Object.entries(w.modes[k]!)) expect(v).not.toEqual(w.tokens[key]);
      expect(tableFor(w, k)).toEqual(base.tables[k]);
    }
  });

  it('fonts lists the first families of type.* with the weights used', () => {
    // Order of first appearance, as in the design.md §8.2 example (the compiler's order).
    expect(base.wir.fonts).toEqual([
      { family: 'Pretendard', source: 'catalog', weights: [400, 600, 700, 800], italic: false },
      { family: 'JetBrains Mono', source: 'catalog', weights: [400], italic: false },
    ]);
  });

  it('contrast claims of §5.1.1: light text 5.18–17.89, dark 6.60–16.75, non-text ≥ 3.05', () => {
    const range = (k: 'light' | 'dark') => {
      const r = evaluateContrast(base.tables[k]!, k);
      const text = r.filter((x) => x.kind !== 'nonText').map((x) => x.ratio);
      const non = r.filter((x) => x.kind === 'nonText').map((x) => x.ratio);
      return { lo: Math.min(...text), hi: Math.max(...text), non: Math.min(...non) };
    };
    const l = range('light');
    const d = range('dark');
    expect(l.lo.toFixed(2)).toBe('5.18');
    expect(l.hi.toFixed(2)).toBe('17.89');
    expect(d.lo.toFixed(2)).toBe('6.60');
    expect(d.hi.toFixed(2)).toBe('16.75');
    expect(Math.min(l.non, d.non).toFixed(2)).toBe('3.05');
  });

  it('baseWirDesign() is the resolved base section', () => {
    expect(baseWirDesign()).toBe(base.wir);
  });
});
