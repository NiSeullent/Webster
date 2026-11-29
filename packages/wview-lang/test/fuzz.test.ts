/**
 * Robustness properties of the compiler (A10 S3, ADR-0834): for pathological and randomly generated or mutated
 * input, `compileProject`
 *  - never throws and never reports an internal compiler error (WV0001 = a caught crash),
 *  - returns within a time budget far below the 10 s compile deadline,
 *  - always returns well-formed diagnostics, and at least one error when it fails,
 *  - only produces WIR that passes `validateWir` and uses only registry props/events of system components.
 * The generator is seeded (mulberry32), so every failure is reproducible from the printed seed and case.
 */
import { describe, expect, it } from 'vitest';
import { validateWir, type WirDocument } from '@webster/wir';
import { COMPONENTS, isSystemComponent } from '@webster/components';
import { analyzeProject, compileProject, DiagnosticBag, MAX_DIAGNOSTICS, type CompileResult } from '../src/index.js';
import { BRIEF_PROJECT, readFixtureSources } from './helpers.js';

const BUDGET_MS = 4000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REGISTRY = new Map(COMPONENTS.map((c) => [c.name, { props: new Set(c.props.map((p) => p.name)), events: new Set(c.events.map((e) => e.name)) }]));

/** Every `el` node uses only props and events its registry entry declares (the runtime drops anything else). */
function registryViolations(wir: WirDocument): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string): void => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}/${i}`));
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.n === 'el' && typeof o.type === 'string') {
        const spec = REGISTRY.get(o.type);
        if (!spec) out.push(`${path}: unknown component ${o.type}`);
        else {
          for (const k of Object.keys((o.props as object) ?? {})) if (!spec.props.has(k)) out.push(`${path}: ${o.type}.${k}`);
          for (const k of Object.keys((o.on as object) ?? {})) if (!spec.events.has(k)) out.push(`${path}: ${o.type} on ${k}`);
        }
      }
      for (const [k, x] of Object.entries(o)) walk(x, `${path}/${k}`);
    }
  };
  walk(wir.pages, '/pages');
  walk(wir.components, '/components');
  return out;
}

function check(label: string, files: Record<string, string | Uint8Array>, entry = 'main.wview'): CompileResult {
  let r: CompileResult | undefined;
  const t0 = performance.now();
  try {
    r = compileProject({ files, entry });
  } catch (e) {
    throw new Error(`${label}: compileProject threw ${(e as Error).stack ?? e}`);
  }
  const ms = performance.now() - t0;
  expect(ms, `${label}: took ${ms.toFixed(0)} ms`).toBeLessThan(BUDGET_MS);
  expect(Array.isArray(r.diagnostics), label).toBe(true);
  for (const d of r.diagnostics) {
    expect(d.code, `${label}: ${JSON.stringify(d)}`).toMatch(/^WV\d{4}$/);
    expect(['error', 'warning', 'info']).toContain(d.severity);
    expect(typeof d.message).toBe('string');
    expect(d.range.start.line).toBeGreaterThanOrEqual(1);
  }
  const internal = r.diagnostics.filter((d) => d.code === 'WV0001');
  expect(internal, `${label}: internal compiler error`).toEqual([]);
  if (!r.ok) expect(r.diagnostics.some((d) => d.severity === 'error'), `${label}: failed without an error`).toBe(true);
  else {
    const v = validateWir(r.wir, { isSystemComponent });
    expect(v.errors, `${label}: invalid WIR`).toEqual([]);
    expect(registryViolations(r.wir!), `${label}: registry`).toEqual([]);
  }
  return r;
}

const HEAD = 'webster 1.0\nsite {\n  title: "F"\n  kind: page\n}\n';
const page = (body: string): string => `${HEAD}page home "Home" {\n  Section(fill: viewport) {\n${body}\n  }\n}\n`;

describe('pathological inputs', () => {
  const cases: Array<[string, Record<string, string | Uint8Array>]> = [
    ['empty file', { 'main.wview': '' }],
    ['only a BOM', { 'main.wview': '﻿' }],
    ['NUL bytes', { 'main.wview': `${HEAD}\u0000\u0000page home "H" { }` }],
    ['invalid UTF-8', { 'main.wview': new Uint8Array([0x77, 0x65, 0xff, 0xfe, 0xc0, 0x80, 0xed, 0xa0, 0x80]) }],
    ['lone surrogate in a string', { 'main.wview': page('Text { "a\uD800b" }') }],
    ['10 000 open parentheses', { 'main.wview': page(`Text { ${'('.repeat(10_000)}1 }`) }],
    ['10 000 open brackets', { 'main.wview': `${HEAD}const x = ${'['.repeat(10_000)}` }],
    ['10 000 open braces', { 'main.wview': `${HEAD}const x = ${'{'.repeat(10_000)}` }],
    ['balanced deep brackets', { 'main.wview': `${HEAD}const x = ${'['.repeat(3000)}1${']'.repeat(3000)}` }],
    ['deep unary chain', { 'main.wview': page(`Text { str(${'!'.repeat(20_000)}true) }`) }],
    ['deep minus chain', { 'main.wview': page(`Text { str(${'- '.repeat(20_000)}1) }`) }],
    ['long binary chain', { 'main.wview': page(`Text { str(${Array.from({ length: 20_000 }, () => '1').join(' + ')}) }`) }],
    ['long ?? chain', { 'main.wview': page(`Text { str(${Array.from({ length: 20_000 }, () => 'none').join(' ?? ')}) }`) }],
    ['deep conditional', { 'main.wview': page(`Text { str(${'true ? '.repeat(5000)}1${' : 2'.repeat(5000)}) }`) }],
    ['deep member chain', { 'main.wview': `${HEAD}const a = { b: 1 }\nconst x = a${'.b'.repeat(50_000)}\n` }],
    ['deep call nesting', { 'main.wview': page(`Text { ${'upper('.repeat(5000)}"x"${')'.repeat(5000)} }`) }],
    ['deep element nesting', { 'main.wview': page(`${'Box { '.repeat(2000)}${'} '.repeat(2000)}`) }],
    ['deep if nesting', { 'main.wview': page(`${'if true { '.repeat(2000)}Text { "x" }${' }'.repeat(2000)}`) }],
    ['deep for nesting', { 'main.wview': page(`${'for x in [1] { '.repeat(2000)}Text { "x" }${' }'.repeat(2000)}`) }],
    ['deep interpolation', { 'main.wview': page(`Text { ${'"{'.repeat(2000)}1${'}"'.repeat(2000)} }`) }],
    ['huge integer', { 'main.wview': page(`Text { str(${'9'.repeat(100_000)}) }`) }],
    ['huge float exponent', { 'main.wview': page('Text { str(1e999999999) }') }],
    ['huge length', { 'main.wview': page('Box(width: 1e400px) { Text { "x" } }') }],
    ['many decimals', { 'main.wview': page(`Text { str(0.${'0'.repeat(100_000)}1) }`) }],
    ['long identifier', { 'main.wview': `${HEAD}const ${'a'.repeat(100_000)} = 1\n` }],
    ['identifier at the limit + 1', { 'main.wview': `${HEAD}const ${'a'.repeat(129)} = 1\n` }],
    ['zero-width joiner in an identifier', { 'main.wview': `${HEAD}const a‍b = 1\n` }],
    ['zero-width space in an identifier', { 'main.wview': `${HEAD}const a​b = 1\n` }],
    ['bidi override in an identifier', { 'main.wview': `${HEAD}const a‮b = 1\n` }],
    ['bidi isolate in a string', { 'main.wview': page('Text { "safe⁦evil⁩" }') }],
    ['bidi override in a comment', { 'main.wview': `${HEAD}// ‮}\npage home "H" { Section(fill: viewport) { Text { "x" } } }\n` }],
    ['homoglyph identifier', { 'main.wview': `${HEAD}const а = 1\nconst a = а\n` }],
    ['non-BMP identifier', { 'main.wview': `${HEAD}const \u{1D49C} = 1\n` }],
    ['unterminated string', { 'main.wview': `${HEAD}const x = "abc` }],
    ['unterminated block comment', { 'main.wview': `${HEAD}/* ${'x'.repeat(100_000)}` }],
    ['many nested block comments', { 'main.wview': `${HEAD}${'/* '.repeat(20_000)}` }],
    ['string at the size limit', { 'main.wview': page(`Text { "${'x'.repeat(64 * 1024 + 1)}" }`) }],
    ['list literal over the limit', { 'main.wview': `${HEAD}const xs = [${Array.from({ length: 5001 }, (_, i) => i).join(',')}]\n` }],
    ['file over the size limit', { 'main.wview': `${HEAD}${'// pad\n'.repeat(80_000)}` }],
    ['CR-only line endings', { 'main.wview': page('Text { "x" }').replace(/\n/g, '\r') }],
    ['javascript: in a url prop', { 'main.wview': page('Link(href: "javascript:alert(1)") { "x" }') }],
    ['escaped javascript: url', { 'main.wview': page('Link(href: "\\u{6A}avascript:alert(1)") { "x" }') }],
    ['interpolated javascript: url', { 'main.wview': `${HEAD}const s = "javascript"\npage home "H" { Section(fill: viewport) { Link(href: url("{s}:alert(1)")) { "x" } } }\n` }],
    ['data: in open', { 'main.wview': page('Button(label: "x") { on tap: open "data:text/html,<script>alert(1)</script>" }') }],
    ['unknown platform action', { 'main.wview': page('Button(label: "x") { on tap: invoke webster.admin.delete() }') }],
    ['many pages', { 'main.wview': HEAD + Array.from({ length: 60 }, (_, i) => `page p${i} "P" { Section { Text { "x" } } }`).join('\n') }],
    ['many components', { 'main.wview': HEAD + Array.from({ length: 600 }, (_, i) => `component C${i}() { Text { "x" } }`).join('\n') + '\npage home "H" { Section(fill: viewport) { C0() } }\n' }],
    ['self-recursive component', { 'main.wview': `${HEAD}component Loop() { Box { Loop() } }\npage home "H" { Section(fill: viewport) { Loop() } }\n` }],
    ['mutually recursive components', { 'main.wview': `${HEAD}component A() { Box { B() } }\ncomponent B() { Box { A() } }\npage home "H" { Section(fill: viewport) { A() } }\n` }],
    ['recursion through a slot', { 'main.wview': `${HEAD}component W() { Box { slot } }\ncomponent R() { W() { R() } }\npage home "H" { Section(fill: viewport) { R() } }\n` }],
    [
      'import cycle',
      {
        'main.wview': `webster 1.0\nimport { A } from "./a.wcomp"\nsite {\n  title: "F"\n  kind: page\n}\npage home "H" { Section(fill: viewport) { A() } }\n`,
        'a.wcomp': 'webster 1.0\nimport { B } from "./b.wcomp"\ncomponent A() { B() }\n',
        'b.wcomp': 'webster 1.0\nimport { A } from "./a.wcomp"\ncomponent B() { A() }\n',
      },
    ],
    ['import of itself', { 'main.wview': `webster 1.0\nimport { X } from "./main.wview"\n${HEAD.slice(12)}` }],
    ['import path traversal', { 'main.wview': `webster 1.0\nimport { X } from "../../../etc/passwd"\n${HEAD.slice(12)}` }],
    ['import of an absolute path', { 'main.wview': `webster 1.0\nimport { X } from "/etc/passwd"\n${HEAD.slice(12)}` }],
    ['import of a URL', { 'main.wview': `webster 1.0\nimport { X } from "https://evil.example/x.wcomp"\n${HEAD.slice(12)}` }],
    ['too many files', Object.fromEntries([['main.wview', page('Text { "x" }')], ...Array.from({ length: 205 }, (_, i) => [`c${i}.wcomp`, 'webster 1.0\n'])])],
    ['recursive type alias', { 'main.wview': `${HEAD}type T = list<T>\nconst x: T = []\n` }],
    ['const cycle', { 'main.wview': `${HEAD}const a = b\nconst b = a\n` }],
    ['range over a huge count', { 'main.wview': page('for i in range(1000000000) { Text { str(i) } }') }],
    // Diagnostic floods: one diagnostic per token on one line (A10 S3-14: the column scan was O(line length) per
    // diagnostic, 20 000 chained `<` took 6–8 s with JIT and hit the sandbox CPU/memory limits under --jitless).
    ['chained < flood', { 'main.wview': page(`Text { str(${Array.from({ length: 20_000 }, () => '1').join(' < ')}) }`) }],
    ['chained == flood', { 'main.wview': page(`Text { str(${Array.from({ length: 20_000 }, () => '1').join(' == ')}) }`) }],
    ['chained flood over many lines', { 'main.wview': page(`Text { str(${Array.from({ length: 20_000 }, () => '1').join(' <\n')}) }`) }],
    ['bad character flood', { 'main.wview': page(`Text { "x" } ${'` '.repeat(40_000)}`) }],
    ['bad escape flood', { 'main.wview': page(`Text { "${'\\q'.repeat(30_000)}" }`) }],
    ['duplicate key flood', { 'main.wview': `${HEAD}const r = { ${Array.from({ length: 6000 }, () => 'a: 1').join(', ')} }\n` }],
  ];
  for (const [label, files] of cases) {
    it(label, () => {
      check(label, files);
    });
  }
  it('diagnostic floods are capped (WV5013) and stay linear', () => {
    const flood = (n: number): CompileResult =>
      check(`flood ${n}`, { 'main.wview': page(`Text { str(${Array.from({ length: n }, () => '1').join(' < ')}) }`) });
    const r = flood(20_000);
    expect(r.ok).toBe(false);
    expect(r.diagnostics.length).toBeLessThanOrEqual(MAX_DIAGNOSTICS + 1);
    const cap = r.diagnostics.filter((d) => d.code === 'WV5013');
    expect(cap).toHaveLength(1);
    expect(cap[0]!.severity).toBe('error');
    expect(JSON.stringify(r.diagnostics).length).toBeLessThan(512 * 1024);
    // The cap is per compilation, not per file (each file is parsed into its own bag first).
    const many: Record<string, string> = {
      'main.wview': `webster 1.0\n${Array.from({ length: 10 }, (_, i) => `import { C${i} } from "./c${i}.wcomp"`).join('\n')}\n${HEAD.slice(12)}page home "H" { Section(fill: viewport) { C0() } }\n`,
    };
    for (let i = 0; i < 10; i++) many[`c${i}.wcomp`] = `webster 1.0\ncomponent C${i}() { Text { str(${Array.from({ length: 900 }, () => '1').join(' < ')}) } }\n`;
    const m = check('flood in 10 files', many);
    expect(m.diagnostics.length).toBeLessThanOrEqual(MAX_DIAGNOSTICS + 1);
    expect(m.diagnostics.find((d) => d.code === 'WV5013')?.message).toMatch(/^too many diagnostics; \d{4} more not reported$/);
    // Below the cap every diagnostic is still reported (language.md §14.1).
    const small = flood(400);
    expect(small.diagnostics.filter((d) => d.code === 'WV2009')).toHaveLength(398);
    expect(small.diagnostics.some((d) => d.code === 'WV5013')).toBe(false);
  });
  it('the summary is a warning unless an error was dropped', () => {
    const bag = new DiagnosticBag();
    for (let i = 0; i < MAX_DIAGNOSTICS + 500; i++) bag.add('WV6004', 'main.wview', { start: i, end: i + 1 }, `w${i}`);
    expect(bag.items).toHaveLength(MAX_DIAGNOSTICS + 1);
    const summary = bag.items.find((d) => d.code === 'WV5013')!;
    expect(summary.severity).toBe('warning');
    expect(summary.message).toBe('too many diagnostics; 500 more not reported');
    expect(bag.hasErrors).toBe(false); // a warning flood never fails a compilation
    bag.add('WV2009', 'main.wview', { start: 9999, end: 10000 }, 'e');
    expect(summary.severity).toBe('error');
    expect(bag.hasErrors).toBe(true);
  });
  it('the analysis service caps diagnostic floods too', () => {
    const src = page(`Text { str(${Array.from({ length: 20_000 }, () => '1').join(' < ')}) }`);
    const t0 = performance.now();
    const a = analyzeProject({ files: { 'main.wview': src }, entry: 'main.wview' });
    expect(performance.now() - t0).toBeLessThan(BUDGET_MS);
    expect(a.diagnostics.length).toBeLessThanOrEqual(MAX_DIAGNOSTICS + 1);
  });
  it('Object.prototype names are ordinary record fields and map keys', () => {
    // Before (A10 S3-19): `{}`-based field maps found these names in Object.prototype — valid programs failed with a
    // false WV3023, `r.constructor` was an internal compiler error (WV0001) and a `__proto__` key vanished silently.
    const prog = (decls: string): Record<string, string> => ({ 'main.wview': `${HEAD}${decls}\n${page('Text { "x" }').slice(HEAD.length)}` });
    for (const k of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) {
      const m = check(`map key ${k}`, prog(`const m: map<int> = { "${k}": 1, "b": 2 }\nconst n = len(keys(m))\nconst v = m["${k}"]`));
      expect(m.ok, `${k}: ${JSON.stringify(m.diagnostics)}`).toBe(true);
      const fields = (m.wir!.consts!.find((c) => c.name === 'm')!.value as { fields: Record<string, unknown> }).fields;
      expect(Object.keys(fields).sort()).toEqual([k, 'b'].sort());
      if (k !== '__proto__') {
        const r = check(`record field ${k}`, prog(`const r = { ${k}: 1 }\nconst x = r.${k} + 1`));
        expect(r.ok, `${k}: ${JSON.stringify(r.diagnostics)}`).toBe(true);
      }
      const miss = check(`missing field ${k}`, prog(`const r = { a: 1 }\nconst x = r.${k === '__proto__' ? 'constructor' : k}`));
      expect(miss.diagnostics.map((d) => d.code)).toContain('WV3021');
    }
  });
  it('limits are reported as diagnostics, not crashes', () => {
    expect(check('big', { 'main.wview': `${HEAD}${'// pad\n'.repeat(80_000)}` }).diagnostics.map((d) => d.code)).toContain('WV5001');
    expect(check('deep', { 'main.wview': page(`${'Box { '.repeat(200)}${'} '.repeat(200)}`) }).diagnostics.some((d) => d.code.startsWith('WV5'))).toBe(true);
    expect(check('ident', { 'main.wview': `${HEAD}const ${'a'.repeat(129)} = 1\n` }).diagnostics.map((d) => d.code)).toContain('WV5012');
    expect(check('list', { 'main.wview': `${HEAD}const xs = [${Array.from({ length: 5001 }, (_, i) => i).join(',')}]\n` }).diagnostics.map((d) => d.code)).toContain('WV5008');
    const js = check('js', { 'main.wview': page('Link(href: "javascript:alert(1)") { "x" }') });
    expect(js.ok).toBe(false);
    const esc = check('esc', { 'main.wview': page('Link(href: "\\u{6A}avascript:alert(1)") { "x" }') });
    expect(esc.ok).toBe(false);
  });
});

const VOCAB = [
  'webster 1.0', 'site', 'page', 'component', 'template', 'design', 'import', 'from', 'const', 'state', 'action', 'type',
  'event', 'emit', 'on', 'tap', 'if', 'else', 'for', 'in', 'key', 'slot', 'fill', 'set', 'toggle', 'append', 'remove', 'at',
  'to', 'navigate', 'next', 'open', 'share', 'copy', 'toast', 'invoke', 'webster.follow', 'webster.cart.add', 'bind',
  'true', 'false', 'none', '$viewer', '$site', '$event', '$result', '$color.primary', '$space.md', 'asset("x.png")',
  'Section', 'Box', 'Text', 'Button', 'Link', 'Image', 'Form', 'TextField', 'Card', 'Stack', 'Row', 'Grid',
  '(', ')', '{', '}', '[', ']', ',', ':', '.', '?.', '?', '??', '=', '==', '!=', '+', '-', '*', '/', '%', '!', '&&', '||',
  '<', '>', '<=', '>=', '->', '"x"', '"{1}"', '"a{b}c"', '1', '0', '-1', '1.5', '1e9', '16px', '50%', '100svh', '1fr',
  '0.3s', '45deg', '#FF5A36', '#fff', 'x', 'y', 'items', 'title:', 'kind:', 'label:', 'href:', 'fill: viewport',
  '"https://example.com"', '"javascript:x"', 'len', 'upper', 'range', 'url', '\n', '\n', '\n', '  ', '//c\n', '/* c */',
];

describe('seeded random token soup', () => {
  const seed = 0x5eed5;
  const rnd = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  it('300 programs', () => {
    for (let i = 0; i < 300; i++) {
      const n = 5 + Math.floor(rnd() * 200);
      const toks: string[] = ['webster 1.0\n'];
      for (let j = 0; j < n; j++) toks.push(pick(VOCAB));
      check(`soup seed=${seed} #${i}`, { 'main.wview': toks.join(' ') });
    }
  });
});

describe('seeded mutations of valid projects', () => {
  const corpora: Array<Record<string, string>> = [
    BRIEF_PROJECT,
    readFixtureSources('profile-basic'),
    readFixtureSources('portfolio-components'),
    readFixtureSources('business-shop'),
    readFixtureSources('story-three-pages'),
  ];
  const seed = 0xc0ffee;
  const rnd = mulberry32(seed);
  const int = (n: number): number => Math.floor(rnd() * n);
  const SPICE = ['{', '}', '(', ')', '"', '\\', '{{', '$', '‮', '​', '\u0000', '\uD800', '9'.repeat(400), 'é', '\r\n', '/*', '*/', '//', '..', '::'];
  function mutate(src: string): string {
    let s = src;
    const k = 1 + int(4);
    for (let i = 0; i < k; i++) {
      const at = int(s.length + 1);
      switch (int(6)) {
        case 0: // delete a range
          s = s.slice(0, at) + s.slice(Math.min(s.length, at + 1 + int(40)));
          break;
        case 1: // duplicate a range
          s = s.slice(0, at) + s.slice(at, at + int(200)) + s.slice(at);
          break;
        case 2: // insert spice
          s = s.slice(0, at) + SPICE[int(SPICE.length)] + s.slice(at);
          break;
        case 3: // swap two ranges
          {
            const b = int(s.length + 1);
            const [x, y] = at < b ? [at, b] : [b, at];
            s = s.slice(0, x) + s.slice(y, y + 20) + s.slice(x + 20, y) + s.slice(x, x + 20) + s.slice(y + 20);
          }
          break;
        case 4: // flip a character
          s = s.slice(0, at) + String.fromCharCode(32 + int(95)) + s.slice(at + 1);
          break;
        default: // truncate
          s = s.slice(0, at);
      }
    }
    return s;
  }
  it('400 mutants', () => {
    for (let i = 0; i < 400; i++) {
      const base = corpora[i % corpora.length]!;
      const files = { ...base };
      const keys = Object.keys(files);
      const f = keys[int(keys.length)]!;
      files[f] = mutate(files[f]!);
      const entry = keys.includes('main.wview') ? 'main.wview' : keys.find((k) => k.endsWith('.wview'))!;
      check(`mutant seed=${seed} #${i} (${f})`, files, entry);
    }
  });
});
