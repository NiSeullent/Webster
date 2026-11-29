// Theme library: structure, resolution, contrast in every mode key (design.md §7), stdlib map.
//
// Note on verification depth: these tests parse and resolve every theme with this package's reference
// resolver (src/wdesign). Full compilation by the Webster View compiler (packages/wview-lang, A01) is verified
// at integration, once the compiler registers THEME_STDLIB; the structural check below only asserts the
// grammar shape of design.md §4.1 / language.md §3.3 on the raw text.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DesignModeKey } from '@webster/wir';
import {
  CATALOG_FAMILIES,
  THEME_SOURCES_FOR_TEST,
  THEME_STDLIB,
  THEME_STDLIB_DESIGN_PATHS,
  THEMES,
  contrastPairs,
  contrastRatio,
  isContentPair,
  parseDesignFile,
  registerThemes,
  resolveTheme,
} from './helpers.js';

const root = join(import.meta.dirname, '..');
const files = readdirSync(join(root, 'themes')).filter((f) => f.endsWith('.wdesign')).sort();
const KEYS: DesignModeKey[] = ['light', 'dark', 'highContrast', 'dark+highContrast'];
const CATEGORY = /^(color|space|radius|size|font|type|shadow|motion|opacity|z)$/;

/** A light structural check of the text against the grammar shape, independent of the parser. */
function structuralCheck(src: string): string[] {
  const errs: string[] = [];
  const noComments = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  if (!/^webster 1\.0\n/.test(src)) errs.push('header');
  const designs = [...noComments.matchAll(/\bdesign\s+([A-Za-z_][A-Za-z0-9_]*)\s+extends\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g)];
  if (designs.length !== 1) errs.push(`expected one design, found ${designs.length}`);
  if (designs[0] && !/^[A-Z]/.test(designs[0][1]!)) errs.push('design name must be PascalCase');
  if (designs[0] && designs[0][2] !== 'base') errs.push('must extend base');
  let depth = 0;
  for (const ch of noComments.replace(/"(?:[^"\\]|\\.)*"/g, '""')) {
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    if (ch === '}' || ch === ']' || ch === ')') depth--;
    if (depth < 0) errs.push('unbalanced');
  }
  if (depth !== 0) errs.push('unbalanced at EOF');
  if (!/\bmode dark\s*\{/.test(noComments)) errs.push('no mode dark');
  for (const m of noComments.matchAll(/\n\s*([a-z][A-Za-z]*)\s*\{/g)) {
    if (!CATEGORY.test(m[1]!) && m[1] !== 'mode') errs.push(`unknown block ${m[1]}`);
  }
  for (const m of noComments.matchAll(/\bmode\s+([A-Za-z]+)/g)) if (!['light', 'dark', 'highContrast'].includes(m[1]!)) errs.push(`mode ${m[1]}`);
  for (const m of noComments.matchAll(/\$([a-z]+)\./g)) if (!CATEGORY.test(m[1]!)) errs.push(`reference category ${m[1]}`);
  if (/\bimport\b/.test(noComments)) errs.push('themes are self-contained (no imports)');
  if (/[^\x09\x0A\x20-\x7E]/.test(noComments.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) errs.push('non-ASCII outside strings/comments');
  return errs;
}

describe('theme library', () => {
  it('ships at least 10 themes, one file each, all registered in THEMES', () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
    expect(THEMES.map((t) => `${t.id}.wdesign`).sort()).toEqual(files);
  });

  it('the generated source module is up to date with themes/*.wdesign', () => {
    for (const f of files) expect(THEME_SOURCES_FOR_TEST[f.replace('.wdesign', '')]).toBe(readFileSync(join(root, 'themes', f), 'utf8'));
  });

  it('stdlib maps: "@webster/themes/<name>" (and "@webster/design/themes/<name>") → source', () => {
    expect(Object.keys(THEME_STDLIB).sort()).toEqual(THEMES.map((t) => `@webster/themes/${t.id}`).sort());
    expect(Object.keys(THEME_STDLIB_DESIGN_PATHS).sort()).toEqual(THEMES.map((t) => `@webster/design/themes/${t.id}`).sort());
    const reg: [string, string][] = [];
    registerThemes((p, s) => reg.push([p, s]));
    expect(reg).toHaveLength(THEMES.length * 2);
    expect(new Map(reg).get('@webster/themes/sunset')).toBe(THEME_STDLIB['@webster/themes/sunset']);
  });

  const distinctPrimaries = new Set<string>();
  const fontSets = new Set<string>();

  for (const t of THEMES) {
    describe(t.id, () => {
      const src = THEME_STDLIB[`@webster/themes/${t.id}`]!;

      it('passes the structural grammar check and parses', () => {
        expect(structuralCheck(src)).toEqual([]);
        const f = parseDesignFile(src);
        expect(f.designs.map((d) => d.name)).toEqual([t.design]);
        expect(f.designs[0]!.extends).toBe('base');
      });

      const r = resolveTheme(t.id);

      it('resolves with no diagnostics at all (no errors, warnings or infos)', () => {
        expect(r.diagnostics.map((d) => `${d.code} ${d.message}`)).toEqual([]);
        expect(r.wir.chain).toEqual(['base', t.design]);
        expect(r.wir.supports.dark).toBe(true);
        expect(Object.keys(r.wir.modes).sort()).toEqual(['dark', 'dark+highContrast', 'highContrast']);
      });

      it('meets design.md §7.2 in every mode key (independent recomputation)', () => {
        for (const k of KEYS) {
          const table = r.tables[k]!;
          const colors = Object.keys(table).filter((x) => x.startsWith('color.')).map((x) => x.slice(6));
          const hexOf = (n: string) => (table[`color.${n}`] as { hex: string }).hex;
          for (const p of contrastPairs(colors)) {
            const fg = hexOf(p.fg);
            const bg = hexOf(p.bg);
            expect(fg.endsWith('FF') && bg.endsWith('FF'), `${t.id} ${k} ${p.fg}/${p.bg} opaque`).toBe(true);
            const ratio = contrastRatio(fg, bg);
            const need = p.kind === 'nonText' ? 3 : k.includes('ighContrast') && isContentPair(p.fg, p.bg) ? 7 : 4.5;
            expect(ratio, `${t.id} [${k}] ${p.fg} ${fg} on ${p.bg} ${bg}`).toBeGreaterThanOrEqual(need);
          }
        }
      });

      it('uses catalog fonts only and keeps readable type', () => {
        for (const f of r.wir.fonts) expect(CATALOG_FAMILIES.has(f.family), f.family).toBe(true);
        const body = r.wir.tokens['type.body'] as { size: { value: number }; line: number };
        expect(body.size.value).toBeGreaterThanOrEqual(16);
        expect(body.line).toBeGreaterThanOrEqual(1.45);
      });

      it('restyles the palette in both schemes', () => {
        const prim = (r.wir.tokens['color.primary'] as { hex: string }).hex;
        expect(prim).not.toBe('#3451D1FF');
        expect(r.wir.modes.dark!['color.surface']).toBeDefined();
        distinctPrimaries.add(prim);
        fontSets.add(JSON.stringify([r.wir.tokens['font.display'], r.wir.tokens['font.body']]));
      });
    });
  }

  it('themes are distinct from each other', () => {
    expect(distinctPrimaries.size).toBeGreaterThanOrEqual(9);
    expect(fontSets.size).toBeGreaterThanOrEqual(9);
  });
});
