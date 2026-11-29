// Integration backlog #4: the compiler (@webster/wview-lang) is the single source of truth for design resolution and
// for base.wdesign. This package ships the compiler's output (src/generated/{base,theme}-design(s).ts, written by
// scripts/gen-sources.mjs); here every theme and `base` are compiled afresh and must equal what the package returns,
// for every colorMode lock, together with the per-key tables and the compiler's design diagnostics.
import { describe, expect, it } from 'vitest';
import type { ColorModeLock, DesignModeKey } from '@webster/wir';
import { compileProject, getStdlib, registerFonts, registerStdlibModules } from '@webster/wview-lang';
import { FONT_CATALOG, THEME_STDLIB, THEMES, baseWirDesign, resolveTheme, resolvedBase, tableFor } from './helpers.js';

registerStdlibModules({ ...THEME_STDLIB });
registerFonts(FONT_CATALOG.families.map((f) => f.family));

function compileWith(design: { name: string; from: string } | null, colorMode?: ColorModeLock) {
  const imp = design ? `import design ${design.name} from "${design.from}"\n\n` : '';
  const members = (design ? `  design: ${design.name}\n` : '') + (colorMode ? `  colorMode: ${colorMode}\n` : '');
  const r = compileProject({
    files: { 'main.wview': `webster 1.0\n\n${imp}site {\n  title: "T"\n${members}}\n\npage home { Section(fill: viewport) { Text { "x" } } }\n` },
    entry: 'main.wview',
  });
  expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
  return {
    design: r.wir!.design,
    diagnostics: r.diagnostics.filter((d) => d.code.startsWith('WV40')).map((d) => ({ code: d.code, severity: d.severity, message: d.message })),
  };
}

const KEYS = (dark: boolean): DesignModeKey[] => (dark ? ['light', 'highContrast', 'dark', 'dark+highContrast'] : ['light', 'highContrast']);

describe('design package output = compiler output', () => {
  it('base.wdesign lives in the compiler stdlib only', () => {
    expect(getStdlib('@webster/base')?.kind).toBe('wdesign');
  });

  it('base', () => {
    const c = compileWith(null);
    expect(baseWirDesign()).toEqual(c.design);
    const b = resolvedBase();
    expect(b.wir).toEqual(c.design);
    expect(b.diagnostics).toEqual(c.diagnostics);
    for (const k of KEYS(c.design.supports.dark)) expect(b.tables[k], k).toEqual(tableFor(c.design, k));
    expect(Object.keys(b.tables).sort()).toEqual(KEYS(c.design.supports.dark).sort());
  });

  for (const t of THEMES) {
    for (const mode of [undefined, 'auto', 'light', 'dark'] as const) {
      it(`${t.id} (colorMode ${mode ?? 'default'})`, () => {
        const c = compileWith({ name: t.design, from: `@webster/design/themes/${t.id}` }, mode);
        const r = resolveTheme(t.id, mode ? { colorMode: mode } : {});
        expect(r.wir).toEqual(c.design);
        expect(r.diagnostics).toEqual(c.diagnostics);
        for (const k of KEYS(c.design.supports.dark)) expect(r.tables[k], k).toEqual(tableFor(c.design, k));
        expect(Object.keys(r.tables).sort()).toEqual(KEYS(c.design.supports.dark).sort());
      });
    }
  }
});
