import { describe, expect, it } from 'vitest';
import type { WirTokenValue } from '@webster/wir';
import { compileProject, contrastRatio, getStdlib, luminance, typeRole } from '../src/index.js';
import { SUNSET } from './helpers.js';

const MIN_SITE = 'webster 1.0\n\nsite { title: "T" }\n\npage home { Section(fill: viewport) { Text { "x" } } }\n';

function compile(files: Record<string, string>) {
  return compileProject({ files, entry: 'main.wview' });
}

function withDesign(design: string, extra = '') {
  return compile({
    'main.wview': `webster 1.0\n\nimport design D from "./d.wdesign"\n\nsite {\n  title: "T"\n  design: D\n${extra}}\n\npage home { Section(fill: viewport) { Text { "x" } } }\n`,
    'd.wdesign': `webster 1.0\n\n${design}\n`,
  });
}

const hex = (v: WirTokenValue | undefined): string => (v as { hex: string }).hex;
const len = (v: WirTokenValue | undefined): number => (v as { value: number }).value;

// design.md §5.1.1 (light, dark)
const COLORS: [string, string, string | null][] = [
  ['primary', '#3451D1', '#9AAEFF'], ['onPrimary', '#FFFFFF', '#0E1A52'], ['secondary', '#4A4E5A', '#C5C8D2'],
  ['onSecondary', '#FFFFFF', '#1E2028'], ['accent', '#C2410C', '#FF9A6B'], ['onAccent', '#FFFFFF', '#3A1200'],
  ['surface', '#FFFFFF', '#121214'], ['onSurface', '#17171A', '#F2F2F5'], ['surfaceAlt', '#F4F4F6', '#1B1B1F'],
  ['onSurfaceAlt', '#17171A', '#F2F2F5'], ['surfaceRaised', '#FFFFFF', '#232328'], ['onSurfaceRaised', '#17171A', '#F2F2F5'],
  ['muted', '#5C5E66', '#A6A8B1'], ['outline', '#8A8C95', '#6F717B'], ['divider', '#E4E4E8', '#2C2C32'],
  ['link', '#3451D1', '#9AAEFF'], ['focus', '#3451D1', '#9AAEFF'], ['success', '#1E7A3A', '#62C985'],
  ['onSuccess', '#FFFFFF', '#04230F'], ['warning', '#F2B200', '#FFCC4D'], ['onWarning', '#231A00', '#2A1F00'],
  ['danger', '#C3262C', '#FF8E8E'], ['onDanger', '#FFFFFF', '#3D0004'], ['info', '#1B66C9', '#82B6FF'],
  ['onInfo', '#FFFFFF', '#00204A'], ['overlay', '#0000008C', '#000000B3'], ['shadow', '#0000001F', '#00000066'],
  ['transparent', '#00000000', null],
];
const full = (h: string): string => (h.length === 7 ? h + 'FF' : h);

describe('base theme (design.md §5)', () => {
  const r = compile({ 'main.wview': MIN_SITE });
  const d = r.wir!.design;
  it('compiles without diagnostics', () => {
    expect(r.ok).toBe(true);
    expect(r.diagnostics.filter((x) => x.code.startsWith('WV40'))).toEqual([]);
    expect(d.name).toBe('base');
    expect(d.chain).toEqual(['base']);
    expect(d.supports.dark).toBe(true);
    expect(d.baseVersion).toBe('1.0');
  });
  it('ships the stdlib source', () => {
    expect(getStdlib('@webster/base')?.kind).toBe('wdesign');
  });
  it('light and dark colors', () => {
    for (const [name, light, dark] of COLORS) {
      expect(hex(d.tokens[`color.${name}`]), name).toBe(full(light));
      const dv = d.modes.dark?.[`color.${name}`];
      if (dark && full(dark) !== full(light)) expect(hex(dv), `dark ${name}`).toBe(full(dark));
      else expect(dv, `dark ${name}`).toBeUndefined();
    }
  });
  it('highContrast layer (aliases, §5.1.3) in both schemes', () => {
    const hc = d.modes.highContrast!;
    for (const k of ['muted', 'link', 'outline', 'divider', 'focus']) expect(hex(hc[`color.${k}`])).toBe('#17171AFF');
    expect(hex(hc['color.surfaceAlt'])).toBe('#FFFFFFFF'); // surfaceAlt becomes surface
    expect(hc['color.surfaceRaised']).toBeUndefined(); // = surface, identical to light
  });
  it('dark+highContrast resolves aliases against the dark table (late binding)', () => {
    const dhc = d.modes['dark+highContrast']!;
    expect(hex(dhc['color.muted'])).toBe('#F2F2F5FF');
    expect(hex(dhc['color.surfaceRaised'])).toBe('#121214FF');
  });
  it('space, radius, size, opacity, z, motion', () => {
    const space = { none: 0, xxs: 2, xs: 4, sm: 8, md: 16, lg: 24, xl: 40, xxl: 64, gutter: 20, section: 48 };
    for (const [k, v] of Object.entries(space)) expect(len(d.tokens[`space.${k}`])).toBe(v);
    const radius = { none: 0, xs: 4, sm: 6, md: 14, lg: 20, xl: 28, full: 999 };
    for (const [k, v] of Object.entries(radius)) expect(len(d.tokens[`radius.${k}`])).toBe(v);
    const size = { hairline: 1, border: 1, focusRing: 2, iconSm: 16, iconMd: 20, iconLg: 24, avatarXs: 24, avatarSm: 32, avatarMd: 48, avatarLg: 72, avatarXl: 112, touch: 44, control: 48 };
    for (const [k, v] of Object.entries(size)) expect(len(d.tokens[`size.${k}`])).toBe(v);
    expect(d.tokens['opacity.disabled']).toBe(0.38);
    expect(d.tokens['opacity.scrim']).toBe(0.55);
    expect(d.tokens['z.top']).toBe(900);
    expect(d.tokens['motion.page']).toEqual({ $t: 'duration', ms: 320 });
    expect(d.tokens['motion.easeStandard']).toBe('cubic-bezier(0.2,0,0,1)');
    expect(d.tokens['motion.easeExit']).toBe('cubic-bezier(0.3,0,1,1)');
    expect(d.tokens['motion.easeLinear']).toBe('linear');
  });
  it('font and type scale (§6.1)', () => {
    expect(d.tokens['font.body']).toEqual(['Pretendard']);
    expect(d.tokens['font.mono']).toEqual(['JetBrains Mono']);
    expect(d.tokens['type.display']).toEqual({ family: ['Pretendard'], size: { $t: 'length', value: 52, unit: 'px' }, weight: 800, line: 1.05, tracking: { $t: 'length', value: -0.02, unit: 'em' }, italic: false });
    expect(d.tokens['type.code']).toMatchObject({ family: ['JetBrains Mono'], weight: 400, line: 1.5 });
    expect(d.tokens['type.caption']).toMatchObject({ size: { value: 12 }, tracking: { value: 0.01, unit: 'em' } });
    expect(d.fonts).toEqual([
      { family: 'Pretendard', source: 'catalog', weights: [400, 600, 700, 800], italic: false },
      { family: 'JetBrains Mono', source: 'catalog', weights: [400], italic: false },
    ]);
  });
  it('shadows reference color.shadow (late binding into dark)', () => {
    expect((d.tokens['shadow.lg'] as unknown[]).length).toBe(2);
    expect(d.tokens['shadow.none']).toEqual([]);
    expect(hex((d.modes.dark!['shadow.card'] as unknown as { color: WirTokenValue }[])[0]!.color)).toBe('#00000066');
  });
  it('base passes its own contrast pairs in all keys', () => {
    expect(r.diagnostics.filter((x) => x.code === 'WV4020' || x.code === 'WV4021' || x.code === 'WV4022')).toEqual([]);
  });
});

describe('Sunset worked example (design.md §7)', () => {
  const r = compile({
    'main.wview': 'webster 1.0\n\nimport design Sunset from "./sunset.wdesign"\n\nsite {\n  title: "T"\n  design: Sunset\n}\n\npage home { Section(fill: viewport) { Text { "x" } } }\n',
    'sunset.wdesign': SUNSET,
  });
  const msgs = r.diagnostics.filter((d) => d.code === 'WV4020').map((d) => d.message);
  it('light: onPrimary/primary 3.10 and muted/surface 3.62', () => {
    expect(msgs).toContain('[light] color.onPrimary #FFFFFFFF on color.primary #FF5A36FF: 3.10:1 < 4.5:1');
    expect(msgs).toContain('[light] color.muted #8A817CFF on color.surface #FFF8F2FF: 3.62:1 < 4.5:1');
  });
  it('dark: Sunset owns muted, which stays #8A817C and passes on #121110 (4.95)', () => {
    expect(msgs.some((m) => m.startsWith('[dark] color.muted') && m.includes('color.surface #'))).toBe(false);
    expect(contrastRatio('#8A817CFF', '#121110FF').toFixed(2)).toBe('4.95');
    expect(msgs).toContain('[dark] color.onPrimary #FFFFFFFF on color.primary #FF5A36FF: 3.10:1 < 4.5:1');
    const muted = r.wir!.design.modes.dark?.['color.muted'];
    expect(muted).toBeUndefined();
  });
  it('highContrast: muted becomes Sunset onSurface (inherited layer) and passes', () => {
    expect(hex(r.wir!.design.modes.highContrast!['color.muted'])).toBe('#1C1B1AFF');
    expect(msgs.some((m) => m.startsWith('[highContrast] color.muted'))).toBe(false);
    expect(msgs).toContain('[highContrast] color.onPrimary #FFFFFFFF on color.primary #FF5A36FF: 3.10:1 < 4.5:1');
  });
  it('fonts list matches design.md §8.2', () => {
    expect(r.wir!.design.fonts).toEqual([
      { family: 'Inter', source: 'catalog', weights: [400, 600], italic: false },
      { family: 'Fraunces', source: 'catalog', weights: [600, 700, 800], italic: false },
      { family: 'JetBrains Mono', source: 'catalog', weights: [400], italic: false },
    ]);
  });
});

describe('resolution rules', () => {
  it('late binding: overriding primary changes aliases (D-4.14)', () => {
    const r = withDesign('design D { color { primary: #1D4ED8, link: $color.primary } mode dark { color { primary: #93C5FD } } }');
    expect(hex(r.wir!.design.tokens['color.link'])).toBe('#1D4ED8FF');
    expect(hex(r.wir!.design.modes.dark!['color.link'])).toBe('#93C5FDFF');
  });
  it('ownership rule discards ancestor scheme overrides (D-4.10)', () => {
    const r = withDesign('design D { color { muted: #55565E } mode dark {} }');
    expect(r.wir!.design.modes.dark?.['color.muted']).toBeUndefined();
    expect(hex(r.wir!.design.tokens['color.muted'])).toBe('#55565EFF');
  });
  it('highContrast layer always inherited (D-4.11)', () => {
    const r = withDesign('design D { color { onSurface: #101010 } mode dark { color { onSurface: #EEEEEE } } }');
    expect(hex(r.wir!.design.modes.highContrast!['color.muted'])).toBe('#101010FF');
    expect(hex(r.wir!.design.modes['dark+highContrast']!['color.muted'])).toBe('#EEEEEEFF');
  });
  it('light-only designs: no dark keys, WV4040 info (D-4.12)', () => {
    const r = withDesign('design D { color { primary: #2B4AC8 } }');
    expect(r.wir!.design.supports.dark).toBe(false);
    expect(Object.keys(r.wir!.design.modes).sort()).toEqual(['highContrast']);
    expect(r.diagnostics.map((d) => d.code)).toContain('WV4040');
  });
  it('cycles: 2-cycle, 3-cycle, self-reference, depth-17 chain (D-4.16)', () => {
    const codes = (d: string) => withDesign(`design D { color { ${d} } mode dark {} }`).diagnostics.map((x) => `${x.code} ${x.message}`);
    expect(codes('a: $color.b, b: $color.a')).toContain('WV4003 token alias cycle: color.a → color.b → color.a');
    expect(codes('a: $color.b, b: $color.c, c: $color.a')).toContain('WV4003 token alias cycle: color.a → color.b → color.c → color.a');
    expect(codes('a: $color.a')).toContain('WV4003 token alias cycle: color.a → color.a');
    const chain = Array.from({ length: 17 }, (_, i) => `c${i}: $color.c${i + 1}`).join(', ') + ', c17: #000000';
    expect(codes(chain).some((c) => c.startsWith('WV4004'))).toBe(true);
    // 16 hops are fine
    const ok = Array.from({ length: 16 }, (_, i) => `c${i}: $color.c${i + 1}`).join(', ') + ', c16: #000000';
    expect(codes(ok).some((c) => c.startsWith('WV4004'))).toBe(false);
  });
  it('canonical forms (#F0A, 0.25s, line 24px → 1.5, %, alpha, mix)', () => {
    const r = withDesign('design D { color { a: #F0A, v: alpha(#000000, 50%), m: mix(#000000, #FFFFFF, 0.5) } motion { q: 0.25s } opacity { h: 50% } type { body: { family: $font.body, size: 16px, line: 24px } } mode dark {} }');
    const t = r.wir!.design.tokens;
    expect(hex(t['color.a'])).toBe('#FF00AAFF');
    expect(hex(t['color.v'])).toBe('#00000080');
    expect(hex(t['color.m'])).toBe('#808080FF');
    expect(t['motion.q']).toEqual({ $t: 'duration', ms: 250 });
    expect(t['opacity.h']).toBe(0.5);
    expect((t['type.body'] as { line: number }).line).toBe(1.5);
  });
  it('asset fonts resolve to the base name and a fonts entry (D-4.19)', () => {
    const r = withDesign('design D { font { display: asset("fonts/Brand.woff2") } mode dark {} }');
    expect(r.wir!.design.tokens['font.display']).toEqual(['Brand']);
    const f = r.wir!.design.fonts.find((x) => x.family === 'Brand')!;
    expect(f).toMatchObject({ source: 'asset', ref: 'a0' });
    expect(r.wir!.assets[0]).toMatchObject({ id: 'a0', path: 'fonts/Brand.woff2', kind: 'font' });
  });
  it('extends chain and leaf-wins merge', () => {
    const r = compile({
      'main.wview': 'webster 1.0\n\nimport design Leaf from "./leaf.wdesign"\n\nsite {\n  title: "T"\n  design: Leaf\n}\n\npage home { Section(fill: viewport) { Text { "x" } } }\n',
      'mid.wdesign': 'webster 1.0\n\ndesign Mid {\n  space { md: 18px }\n}\n',
      'leaf.wdesign': 'webster 1.0\n\nimport design Mid from "./mid.wdesign"\n\ndesign Leaf extends Mid {\n  space { md: 20px }\n}\n',
    });
    expect(r.wir!.design.chain).toEqual(['base', 'Mid', 'Leaf']);
    expect(len(r.wir!.design.tokens['space.md'])).toBe(20);
  });
  it('colorMode is copied from the site (D-8.4)', () => {
    const r = withDesign('design D { mode dark {} }', '  colorMode: dark\n');
    expect(r.wir!.design.colorMode).toBe('dark');
  });
});

describe('helpers', () => {
  it('luminance and contrast', () => {
    expect(luminance('#FFFFFFFF')).toBeCloseTo(1, 6);
    expect(contrastRatio('#000000FF', '#FFFFFFFF')).toBeCloseTo(21, 6);
  });
  it('type roles (D-6.2)', () => {
    expect(typeRole('h1')).toBe('heading');
    expect(typeRole('h7x')).toBe('heading');
    expect(typeRole('caption')).toBe('ui');
    expect(typeRole('buttonLabel')).toBe('ui');
    expect(typeRole('quote')).toBe('body');
  });
});
