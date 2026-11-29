import { describe, expect, it } from 'vitest';
import {
  analyzeProject,
  explainDiagnostic,
  getCompletions,
  getDefinition,
  getDiagnostics,
  getDocumentSymbols,
  getHover,
  getReferences,
  getSignatureHelp,
  rename,
} from '../src/index.js';
import { BRIEF_PROJECT } from './helpers.js';

const main = BRIEF_PROJECT['main.wview'];
const a = analyzeProject({ files: BRIEF_PROJECT, entry: 'main.wview' });
const at = (needle: string, delta = 0, file = main): number => {
  const i = file.indexOf(needle);
  if (i < 0) throw new Error(`not found: ${needle}`);
  return i + delta;
};

/** Analyse a modified main file with a cursor marker `|`. */
function withCursor(src: string): { a: ReturnType<typeof analyzeProject>; off: number } {
  const off = src.indexOf('|');
  const text = src.slice(0, off) + src.slice(off + 1);
  return { a: analyzeProject({ files: { ...BRIEF_PROJECT, 'main.wview': text }, entry: 'main.wview' }), off };
}

describe('language service', () => {
  it('getDiagnostics filters by file', () => {
    expect(getDiagnostics(a, 'main.wview').every((d) => d.file === 'main.wview')).toBe(true);
    expect(getDiagnostics(a).length).toBeGreaterThan(getDiagnostics(a, 'main.wview').length);
  });
  it('hover: state, props, tokens, components', () => {
    expect(getHover(a, 'main.wview', at('liked ?', 1))?.contents).toBe('state liked: bool');
    expect(getHover(a, 'main.wview', at('gap: $space.md', 1))?.contents).toContain('Stack.gap: length');
    expect(getHover(a, 'main.wview', at('$space.md', 3))?.contents).toBe('$space.md: 16px');
    expect(getHover(a, 'main.wview', at('ProjectCard(project', 2))?.contents).toContain('component ProjectCard(project: Project');
    expect(getHover(a, 'main.wview', at('Avatar(', 1))?.contents).toContain('Avatar —');
    expect(getHover(a, 'main.wview', at('len(projects)', 1))?.contents).toContain('len(x: string) -> int');
  });
  it('definition and references across files', () => {
    const def = getDefinition(a, 'main.wview', at('ProjectCard(project', 3));
    expect(def).toHaveLength(1);
    expect(def[0]!.file).toBe('cards.wcomp');
    expect(def[0]!.range.start.line).toBe(5);
    const refs = getReferences(a, 'main.wview', at('liked ?', 0));
    expect(refs.map((r) => r.range.start.line)).toEqual([20, 33, 33, 43]);
    expect(getReferences(a, 'main.wview', at('liked ?', 0), false)).toHaveLength(3);
  });
  it('rename updates every reference', () => {
    const r = rename(a, 'main.wview', at('liked ?', 0), 'isLiked');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.edits['main.wview']!.map((e) => e.range.start.line)).toEqual([20, 33, 33, 43]);
    const comp = rename(a, 'main.wview', at('ProjectCard(project', 0), 'WorkCard');
    expect(comp.ok && Object.keys(comp.edits).sort()).toEqual(['cards.wcomp', 'main.wview']);
    expect(rename(a, 'main.wview', at('liked ?', 0), 'if').ok).toBe(false);
    expect(rename(a, 'main.wview', at('$space.md', 2), 'x').ok).toBe(false);
  });
  it('document symbols', () => {
    const syms = getDocumentSymbols(a, 'main.wview');
    expect(syms.map((s) => `${s.kind}:${s.name}`)).toEqual(['import:ProjectCard', 'import:Sunset', 'site:site', 'type:Project', 'const:projects', 'state:liked', 'state:filter', 'page:home']);
    const cards = getDocumentSymbols(a, 'cards.wcomp');
    expect(cards[1]!.children.map((c) => `${c.kind}:${c.name}`)).toEqual(['prop:project', 'prop:compact', 'event:select']);
    const sunset = getDocumentSymbols(a, 'sunset.wdesign');
    expect(sunset[0]!.kind).toBe('design');
  });
  it('completions: tokens', () => {
    const { a: b, off } = withCursor(main.replace('$color.surface', '$color.su|'));
    const labels = getCompletions(b, 'main.wview', off).map((c) => c.label);
    expect(labels).toContain('surface');
    expect(labels).toContain('surfaceAlt');
    const cats = getCompletions(a, 'main.wview', at('$space.md', 1)).map((c) => c.label);
    expect(cats).toContain('color');
    expect(cats).toContain('viewer');
  });
  it('completions: props, events and enum values in argument lists', () => {
    const { a: b, off } = withCursor(main.replace('Avatar(src: asset("me.jpg"), size: xl, alt: "Jane")', 'Avatar(src: asset("me.jpg"), alt: "Jane", |)'));
    const items = getCompletions(b, 'main.wview', off);
    expect(items.find((i) => i.label === 'size')?.detail).toContain('"xs" | "sm"');
    expect(items.some((i) => i.label === 'on tap')).toBe(true);
    expect(items.some((i) => i.label === 'alt')).toBe(false);
    const { a: c, off: o2 } = withCursor(main.replace('size: xl', 'size: |'));
    const vals = getCompletions(c, 'main.wview', o2).map((i) => i.label);
    expect(vals.slice(0, 6)).toEqual(['xs', 'sm', 'md', 'lg', 'xl', 'xxl']);
  });
  it('completions: children and statements', () => {
    const { a: b, off } = withCursor(main.replace('      Heading(level: 1) { "Jane Doe" }', '      |\n      Heading(level: 1) { "Jane Doe" }'));
    const labels = getCompletions(b, 'main.wview', off).map((i) => i.label);
    expect(labels).toEqual(expect.arrayContaining(['Section', 'ProjectCard', 'if', 'for', 'liked', 'projects', 'len']));
    const { a: c, off: o2 } = withCursor(main.replace('on tap: toggle liked', 'on tap: |'));
    const st = getCompletions(c, 'main.wview', o2).map((i) => i.label);
    expect(st).toEqual(expect.arrayContaining(['set', 'toggle', 'invoke', 'navigate']));
    const { a: d, off: o3 } = withCursor(main.replace('on tap: toggle liked', 'on tap: invoke webster.|'));
    expect(getCompletions(d, 'main.wview', o3).map((i) => i.label)).toContain('webster.cart.add');
    const { a: e, off: o4 } = withCursor(main.replace('on tap: toggle liked', 'on tap: navigate |'));
    expect(getCompletions(e, 'main.wview', o4).map((i) => i.label)).toEqual(expect.arrayContaining(['home', 'next']));
  });
  it('completions: top level', () => {
    const { a: b, off } = withCursor(main + '\n|');
    expect(getCompletions(b, 'main.wview', off).map((i) => i.label)).toEqual(expect.arrayContaining(['page', 'component', 'const']));
  });
  it('signature help', () => {
    const s = getSignatureHelp(a, 'main.wview', at('size: xl', 7));
    expect(s?.signatures[0]!.label.startsWith('Avatar(src: image?')).toBe(true);
    expect(s?.signatures[0]!.parameters[s.activeParameter]!.label).toBe('size: "xs" | "sm" | "md" | "lg" | "xl" | "xxl"');
    const b = getSignatureHelp(a, 'main.wview', at('len(projects)', 4));
    expect(b?.signatures.map((x) => x.label)).toContain('len(x: list<T>) -> int');
    const { a: c, off } = withCursor(main.replace('on tap: toggle liked', 'on tap: invoke webster.cart.add(productId: "x", |)'));
    expect(getSignatureHelp(c, 'main.wview', off)?.signatures[0]!.label).toContain('quantity?: int');
  });
  it('explainDiagnostic', () => {
    expect(explainDiagnostic('WV4101')?.template).toContain('requires `alt`');
    const h = getHover(a, 'main.wview', at('filter', 1));
    expect(h?.contents).toBeDefined();
  });
});
