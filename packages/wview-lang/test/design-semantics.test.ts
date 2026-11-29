// design.md §16 (2)–(6) against THE resolver (the compiler's, src/design.ts): layering, aliasing, cycles, every §15
// diagnostic, the Sunset worked example, canonicalisation. Ported from the former duplicate reference resolver in
// @webster/design (packages/design/test/resolver.test.ts, removed by A10 — integration backlog #4) so that the
// normative cases keep running against the single source of truth.
import { describe, expect, it } from 'vitest';
import type { ColorModeLock, DesignModeKey, WirDesign, WirTokenTable } from '@webster/wir';
import { compileProject, registerFonts } from '../src/index.js';

interface Diag {
  code: string;
  severity: string;
  message: string;
  file: string;
  range?: { start: { line: number; col: number } };
}

const W = (body: string, name = 'T', ext = 'extends base') => `webster 1.0\n\ndesign ${name} ${ext} {\n${body}\n}\n`;

/**
 * Compiles a one-page site whose `design:` is `name`, with the given `.wdesign` files. A design file that extends a
 * design declared in another file gets the `import design` line the compiler's module resolution needs.
 */
function res(src: string | Record<string, string>, name = 'T', opts: { colorMode?: ColorModeLock; files?: Record<string, string> } = {}) {
  const designs: Record<string, string> = typeof src === 'string' ? { 't.wdesign': src } : src;
  const declaredIn = new Map<string, string>();
  for (const [f, text] of Object.entries(designs)) for (const m of text.matchAll(/\bdesign\s+([A-Za-z_][A-Za-z0-9_]*)/g)) if (!declaredIn.has(m[1]!)) declaredIn.set(m[1]!, f);
  const files: Record<string, string> = { ...opts.files };
  for (const [f, text] of Object.entries(designs)) {
    const imports = [...text.matchAll(/\bextends\s+([A-Za-z_][A-Za-z0-9_]*)/g)]
      .map((m) => m[1]!)
      .filter((p) => p !== 'base' && declaredIn.has(p) && declaredIn.get(p) !== f)
      .map((p) => `import design ${p} from "./${declaredIn.get(p)}"\n`);
    files[f] = imports.length ? text.replace(/^(webster [^\n]*\n)/, `$1\n${[...new Set(imports)].join('')}`) : text;
  }
  const from = declaredIn.get(name) ?? Object.keys(designs)[0]!;
  files['main.wview'] = `webster 1.0\n\nimport design ${name} from "./${from}"\n\nsite {\n  title: "T"\n  design: ${name}\n${opts.colorMode ? `  colorMode: ${opts.colorMode}\n` : ''}}\n\npage home { Section(fill: viewport) { Text { "x" } } }\n`;
  const r = compileProject({ files, entry: 'main.wview' });
  const diagnostics = r.diagnostics as unknown as Diag[];
  const wir = r.wir?.design as WirDesign | undefined;
  const tables: Partial<Record<DesignModeKey, WirTokenTable>> = {};
  if (wir) {
    const keys: DesignModeKey[] = wir.supports.dark ? ['light', 'highContrast', 'dark', 'dark+highContrast'] : ['light', 'highContrast'];
    for (const k of keys) tables[k] = k === 'light' ? wir.tokens : { ...wir.tokens, ...(wir.modes[k] ?? {}) };
  }
  return { wir: wir!, tables, diagnostics };
}
const codes = (ds: readonly Diag[]) => ds.map((d) => d.code);
const hex = (r: ReturnType<typeof res>, key: string, mode: DesignModeKey = 'light') => (r.tables[mode]![key] as { hex: string }).hex;

describe('layering (D-4.8, D-4.10, D-4.11, D-4.12, D-4.14)', () => {
  it('late binding: an alias in an ancestor follows the child override (D-4.14)', () => {
    const r = res({
      'p.wdesign': W('color { link: $color.primary, focus: $color.primary }\nmode dark { }', 'P'),
      'c.wdesign': W('color { primary: #2F6B3A }\nmode dark { color { primary: #8FD19C } }', 'C', 'extends P'),
    }, 'C');
    expect(r.wir.chain).toEqual(['base', 'P', 'C']);
    expect(hex(r, 'color.link')).toBe('#2F6B3AFF');
    expect(hex(r, 'color.link', 'dark')).toBe('#8FD19CFF');
  });

  it('ownership: a restyled token keeps its own value in dark; untouched tokens use base dark (D-4.10)', () => {
    const r = res(W('color { muted: #8A817C, surface: #FFF8F2 }\nmode dark { color { surface: #121110 } }'));
    expect(hex(r, 'color.muted', 'dark')).toBe('#8A817CFF'); // base dark #A6A8B1 discarded
    expect(hex(r, 'color.surface', 'dark')).toBe('#121110FF');
    expect(hex(r, 'color.surfaceAlt', 'dark')).toBe('#1B1B1FFF'); // base-owned → base dark
  });

  it('ownership: a scheme override from an ancestor of the owner is discarded', () => {
    const r = res({
      'p.wdesign': W('color { accent: #9A4D12 }\nmode dark { color { accent: #F0A06A } }', 'P'),
      'c.wdesign': W('color { accent: #1F7A5C }\nmode dark { }', 'C', 'extends P'),
    }, 'C');
    expect(hex(r, 'color.accent', 'dark')).toBe('#1F7A5CFF');
  });

  it('a descendant may override a token it does not own in a scheme', () => {
    const r = res({
      'p.wdesign': W('color { accent: #9A4D12 }\nmode dark { }', 'P'),
      'c.wdesign': W('mode dark { color { accent: #F0A06A } }', 'C', 'extends P'),
    }, 'C');
    expect(hex(r, 'color.accent', 'dark')).toBe('#F0A06AFF');
  });

  it('highContrast is always inherited and re-binds to the leaf palette (D-4.11)', () => {
    const r = res(W('color { onSurface: #1C1B1A, muted: #8A817C }\nmode dark { color { onSurface: #F4EEE9 } }'));
    expect(hex(r, 'color.muted', 'highContrast')).toBe('#1C1B1AFF');
    expect(hex(r, 'color.muted', 'dark+highContrast')).toBe('#F4EEE9FF');
    const own = res(W('color { muted: #8A817C }\nmode dark { }\nmode highContrast { color { muted: #000000 } }'));
    expect(hex(own, 'color.muted', 'highContrast')).toBe('#000000FF');
  });

  it('mode light applies to light and highContrast only (D-4.13)', () => {
    const r = res(W('color { accent: #9A4D12 }\nmode light { color { accent: #7A3D0E } }\nmode dark { }'));
    expect(hex(r, 'color.accent')).toBe('#7A3D0EFF');
    expect(hex(r, 'color.accent', 'highContrast')).toBe('#7A3D0EFF');
    expect(hex(r, 'color.accent', 'dark')).toBe('#9A4D12FF');
  });

  it('dark support needs every color owner to declare mode dark; an empty block opts in (D-4.12)', () => {
    const lightOnly = res(W('color { primary: #2F6B3A }'));
    expect(lightOnly.wir.supports.dark).toBe(false);
    expect(Object.keys(lightOnly.wir.modes)).toEqual(['highContrast']);
    expect(codes(lightOnly.diagnostics)).toContain('WV4040');
    const empty = res(W('color { primary: #2F6B3A }\nmode dark { }'));
    expect(empty.wir.supports.dark).toBe(true);
    expect(Object.keys(empty.wir.modes).sort()).toEqual(['dark', 'dark+highContrast', 'highContrast']);
    const noColors = res(W('space { md: 18px }'));
    expect(noColors.wir.supports.dark).toBe(true);
  });

  it('a design with no `extends` extends base (D-4.6)', () => {
    const r = res(W('space { md: 18px }', 'T', ''));
    expect(r.wir.chain).toEqual(['base', 'T']);
  });
});

describe('cycles and depth (D-4.16)', () => {
  it('2-cycle: WV4003 once with the full path, fallback to base values', () => {
    const r = res(W('color { primary: $color.accent, accent: $color.primary }\nmode dark { }'));
    const cyc = r.diagnostics.filter((d) => d.code === 'WV4003');
    expect(cyc).toHaveLength(1);
    expect(cyc[0]!.message).toMatch(/color\.(accent|primary) → color\.(primary|accent) → color\.(accent|primary)/);
    expect(hex(r, 'color.primary')).toBe('#3451D1FF');
    expect(hex(r, 'color.accent')).toBe('#C2410CFF');
  });

  it('3-cycle and self-reference', () => {
    const r3 = res(W('color { a: $color.b, b: $color.c, c: $color.a }'));
    const d3 = r3.diagnostics.filter((d) => d.code === 'WV4003');
    expect(d3).toHaveLength(1);
    expect(d3[0]!.message).toContain('color.a → color.b → color.c → color.a');
    expect(hex(r3, 'color.a')).toBe('#00000000'); // no base value: category zero value
    const self = res(W('color { a: $color.a }'));
    expect(self.diagnostics.filter((d) => d.code === 'WV4003')[0]!.message).toContain('color.a → color.a');
  });

  it('a 17-hop chain is WV4004, 16 hops are fine', () => {
    const chain = (n: number) => Array.from({ length: n }, (_, i) => `c${i}: $color.c${i + 1}`).concat(`c${n}: #102030`).join(', ');
    expect(codes(res(W(`color { ${chain(16)} }`)).diagnostics)).not.toContain('WV4004');
    const deep = res(W(`color { ${chain(17)} }`));
    expect(codes(deep.diagnostics)).toContain('WV4004');
  });
});

describe('diagnostics of design.md §15 (one failing fixture each)', () => {
  const cases: [string, string, string | Record<string, string>, string?][] = [
    ['WV4001', 'unknown token', W('color { a: $color.nope }')],
    ['WV4002', 'type mismatch', W('space { x: $color.primary }')],
    ['WV4002', 'motion kind redefined', W('motion { fast: linear }')],
    ['WV4003', 'cycle', W('color { a: $color.a }')],
    ['WV4004', 'depth', W(`color { ${Array.from({ length: 18 }, (_, i) => `d${i}: $color.d${i + 1}`).join(', ')}, d18: #000 }`)],
    ['WV4005', 'unknown mode', W('mode sepia { color { primary: #111111 } }')],
    ['WV4006', 'unknown category', W('wui { primary: #111111 }')],
    ['WV4006', 'service token reference', W('color { a: $wui.primary }')],
    ['WV4007', 'unknown parent', W('space { md: 1px }', 'T', 'extends Nope')],
    ['WV4007', 'extends cycle', { 'a.wdesign': W('', 'A', 'extends B'), 'b.wdesign': W('', 'B', 'extends A') }, 'A'],
    ['WV4007', 'chain too long', Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`d${i}.wdesign`, W('', `D${i}`, i === 0 ? 'extends base' : `extends D${i - 1}`)])), 'D8'],
    ['WV4008', 'invalid unit', W('space { x: 2vw }')],
    ['WV4008', 'non-constant', W('space { x: 1px + 2px }')],
    ['WV4008', 'three fractional px digits', W('space { x: 1.125px }')],
    ['WV4009', 'out of range z', W('z { x: 1000 }')],
    ['WV4009', 'out of range space', W('space { x: 1001px }')],
    ['WV4009', 'type weight', W('type { body: { family: "Inter", size: 16px, weight: 450 } }')],
    ['WV4010', 'duplicate in scope', W('color { a: #111111, a: #222222 }')],
    ['WV4011', 'override without base', W('mode dark { color { brandNew: #111111 } }')],
    ['WV4020', 'text contrast < 4.5', W('color { onPrimary: #FFFFFF, primary: #FF5A36 }\nmode dark { }')],
    ['WV4021', 'text contrast < 3', W('color { onPrimary: #FFFFFF, primary: #FFB199 }\nmode dark { }')],
    ['WV4022', 'non-text contrast', W('color { outline: #DDDDDD }\nmode dark { }')],
    ['WV4030', 'body < 14px', W('type { body: { family: "Inter", size: 13px } }')],
    ['WV4031', 'text < 12px', W('type { caption: { family: "Inter", size: 11px } }')],
    ['WV4032', 'text < 10px', W('type { caption: { family: "Inter", size: 9px } }')],
    ['WV4033', 'body line < 1.3', W('type { body: { family: "Inter", size: 16px, line: 1.2 } }')],
    ['WV4034', 'line < 1.0', W('type { h1: { family: "Inter", size: 40px, line: 0.9 } }')],
    ['WV4035', 'font not in catalog', W('font { body: "Comic Neue Pro X" }')],
    ['WV4040', 'light-only', W('color { primary: #2F6B3A }')],
  ];
  for (const [code, label, src, name] of cases) {
    it(`${code} ${label}`, () => {
      const r = res(src, name ?? 'T');
      const d = r.diagnostics.find((x) => x.code === code);
      expect(d, JSON.stringify(r.diagnostics)).toBeDefined();
      expect(d!.severity).toBe(code === 'WV4040' ? 'info' : ['WV4020', 'WV4022', 'WV4030', 'WV4031', 'WV4033', 'WV4035'].includes(code) ? 'warning' : 'error');
    });
  }

  it('WV4041 colorMode dark on a light-only design', () => {
    const r = res(W('color { primary: #2F6B3A }'), 'T', { colorMode: 'dark' });
    expect(codes(r.diagnostics)).toContain('WV4041');
  });

  it('syntax errors carry a position', () => {
    const r = res('webster 1.0\ndesign T {\n  color { a: #12 }\n}\n');
    const d = r.diagnostics.find((x) => x.file === 't.wdesign' && x.code === 'WV1007');
    expect(d, JSON.stringify(r.diagnostics)).toBeDefined();
    expect(d!.range!.start).toMatchObject({ line: 3, col: 14 });
  });
});

describe('Sunset worked example (design.md §7)', () => {
  const sunset = `webster 1.0

design Sunset extends base {
  color { primary: #FF5A36, onPrimary: #FFFFFF, surface: #FFF8F2, onSurface: #1C1B1A,
          muted: #8A817C, accent: $color.primary }
  space { xs: 4px, sm: 8px, md: 16px, lg: 24px, xl: 40px }
  radius { sm: 6px, md: 14px, full: 999px }
  font { body: "Inter", display: "Fraunces" }
  type { body: { family: $font.body, size: 16px, weight: 400, line: 1.5 },
         h1:   { family: $font.display, size: 40px, weight: 700, line: 1.1 } }
  shadow { card: { x: 0px, y: 4px, blur: 20px, spread: 0px, color: #00000014 } }
  motion { fast: 120ms, base: 220ms, slow: 400ms }
  mode dark { color { surface: #121110, onSurface: #F4EEE9 } }
}
`;
  registerFonts(['Inter', 'Fraunces']);
  const r = res({ 'sunset.wdesign': sunset }, 'Sunset');
  const msgs = r.diagnostics.map((d) => `${d.code} ${d.message}`);

  it('light: onPrimary/primary 3.10 and muted/surface 3.62 are WV4020', () => {
    expect(msgs.some((m) => m.startsWith('WV4020') && m.includes('[light]') && m.includes('color.onPrimary') && m.includes('3.10:1')), msgs.join('\n')).toBe(true);
    expect(msgs.some((m) => m.startsWith('WV4020') && m.includes('[light]') && m.includes('color.muted') && m.includes('3.62:1')), msgs.join('\n')).toBe(true);
  });

  it('dark: onSurface/surface passes, owned muted stays #8A817C, onPrimary/primary warns again', () => {
    expect(msgs.some((m) => m.includes('[dark] color.onSurface '))).toBe(false);
    expect(msgs.some((m) => m.includes('[dark] color.muted #8A817CFF on color.surface '))).toBe(false);
    expect(msgs.some((m) => m.startsWith('WV4020') && m.includes('[dark]') && m.includes('color.onPrimary') && m.includes('3.10:1'))).toBe(true);
    expect(hex(r, 'color.muted', 'dark')).toBe('#8A817CFF');
  });

  it('highContrast: muted becomes onSurface and passes; onPrimary/primary still WV4020', () => {
    expect(hex(r, 'color.muted', 'highContrast')).toBe('#1C1B1AFF');
    expect(msgs.some((m) => m.includes('[highContrast]') && m.includes('color.muted'))).toBe(false);
    expect(msgs.some((m) => m.startsWith('WV4020') && m.includes('[highContrast]') && m.includes('color.onPrimary'))).toBe(true);
  });

  it('WIR shape of §8.2: accent aliases primary, sparse modes, fonts', () => {
    expect(r.wir.tokens['color.accent']).toEqual({ $t: 'color', hex: '#FF5A36FF' });
    expect(r.wir.modes.dark!['color.surface']).toEqual({ $t: 'color', hex: '#121110FF' });
    expect(r.wir.modes.highContrast!['color.muted']).toEqual({ $t: 'color', hex: '#1C1B1AFF' });
    expect(r.wir.modes['dark+highContrast']!['color.muted']).toEqual({ $t: 'color', hex: '#F4EEE9FF' });
    // design.md §8.2 example order (first appearance), which the former duplicate resolver did not follow (it sorted).
    expect(r.wir.fonts).toEqual([
      { family: 'Inter', source: 'catalog', weights: [400, 600], italic: false },
      { family: 'Fraunces', source: 'catalog', weights: [600, 700, 800], italic: false },
      { family: 'JetBrains Mono', source: 'catalog', weights: [400], italic: false },
    ]);
  });
});

describe('canonicalisation (D-3.4)', () => {
  const r = res(W('color { a: #F0A, b: #ff5a36, c: alpha(#000000, 25%), d: mix(#FFFFFF, #000000, 0.5), e: transparent }\nmotion { m: 0.25s, e2: cubic-bezier(0.25, 0.1, 0.25, 1.0) }\ntype { body: { family: "Inter", size: 16px, line: 24px } }\nopacity { o: 40% }'));
  it('colors, durations, easings, px line heights, percent opacities', () => {
    expect(hex(r, 'color.a')).toBe('#FF00AAFF');
    expect(hex(r, 'color.b')).toBe('#FF5A36FF');
    expect(hex(r, 'color.c')).toBe('#00000040');
    expect(hex(r, 'color.d')).toBe('#808080FF');
    expect(hex(r, 'color.e')).toBe('#00000000');
    expect(r.wir.tokens['motion.m']).toEqual({ $t: 'duration', ms: 250 });
    expect(r.wir.tokens['motion.e2']).toBe('cubic-bezier(0.25,0.1,0.25,1)');
    expect((r.wir.tokens['type.body'] as { line: number }).line).toBe(1.5);
    expect(r.wir.tokens['opacity.o']).toBe(0.4);
  });
  it('member references into composites ($type.h1.size, $shadow.lg.1.color)', () => {
    const m = res(W('size { big: $type.h1.size }\ncolor { s: $shadow.lg.1.color }\nmode dark { }'));
    expect(m.wir.tokens['size.big']).toEqual({ $t: 'length', value: 40, unit: 'px' });
    expect(hex(m, 'color.s')).toBe('#0000001F');
    expect(hex(m, 'color.s', 'dark')).toBe('#00000066');
  });
  it('cross-category references with matching value types (D-3.7)', () => {
    const m = res(W('size { touch: $space.xxl }'));
    expect(m.wir.tokens['size.touch']).toEqual({ $t: 'length', value: 64, unit: 'px' });
    expect(m.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
});
