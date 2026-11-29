import { describe, expect, it } from 'vitest';
import * as A from '../src/ast.js';
import { LineMap, format, lex, parse, parseFragment, print, type Token } from '../src/index.js';
import { BRIEF_PROJECT, SUNSET, readFixtureSources } from './helpers.js';

const kinds = (src: string): string[] =>
  lex(src).tokens.map((t: Token) => (t.kind === 'punct' || t.kind === 'ident' ? t.value : t.kind === 'nl' ? 'NL' : t.kind));

describe('lexer', () => {
  it('inserts NL only between an end token and a non-continuation token (L-28)', () => {
    expect(kinds('a\nb')).toEqual(['a', 'NL', 'b', 'eof']);
    expect(kinds('a +\nb')).toEqual(['a', '+', 'b', 'eof']);
    expect(kinds('a\n+ b')).toEqual(['a', '+', 'b', 'eof']);
    expect(kinds('a\n- b')).toEqual(['a', 'NL', '-', 'b', 'eof']);
    expect(kinds('f(\na\n)')).toEqual(['f', '(', 'a', ')', 'eof']);
    expect(kinds('}\nelse {')).toEqual(['}', 'else', '{', 'eof']);
    expect(kinds('x ?\n')).toEqual(['x', '?', 'eof']);
    expect(kinds('a // c\n\n\nb')).toEqual(['a', 'NL', 'b', 'eof']);
    expect(kinds('if\nx')).toEqual(['if', 'x', 'eof']);
  });
  it('normalises literals', () => {
    const t = lex('#F0A #ff5a36 0.25s 120ms 45deg 16px 50% 1_000 2.5e3').tokens;
    expect(t[0]!.hex).toBe('#FF00AAFF');
    expect(t[1]!.hex).toBe('#FF5A36FF');
    expect(t[2]).toMatchObject({ kind: 'dim', num: 250, unit: 's' });
    expect(t[3]).toMatchObject({ kind: 'dim', num: 120, unit: 'ms' });
    expect(t[4]).toMatchObject({ kind: 'dim', num: 45, unit: 'deg' });
    expect(t[5]).toMatchObject({ kind: 'dim', num: 16, unit: 'px' });
    expect(t[6]).toMatchObject({ kind: 'dim', num: 50, unit: '%' });
    expect(t[7]).toMatchObject({ kind: 'int', num: 1000 });
    expect(t[8]).toMatchObject({ kind: 'float', num: 2500 });
  });
  it('lexes token references, ambients and composite members (L-13, L-25)', () => {
    expect(kinds('$shadow.card.0.color')).toEqual(['tokref', '.', 'int', '.', 'color', 'eof']);
    expect(kinds('$event.id')).toEqual(['ambient', '.', 'id', 'eof']);
    expect(lex('$color.primary').tokens[0]).toMatchObject({ cat: 'color', name: 'primary' });
  });
  it('treats cubic-bezier( as one identifier (L-9)', () => {
    expect(kinds('cubic-bezier(0.2, 0, 0, 1)')[0]).toBe('cubic-bezier');
    expect(kinds('cubic - bezier')).toEqual(['cubic', '-', 'bezier', 'eof']);
  });
  it('lexes interpolations into nested token lists', () => {
    const s = lex('"a {b + 1} c \\{"').tokens[0]!;
    expect(s.kind).toBe('string');
    expect(s.parts!.map((p) => p.kind)).toEqual(['text', 'interp', 'text']);
    expect((s.parts![2] as { value: string }).value).toBe(' c {');
  });
  it('keeps comments as trivia', () => {
    const r = lex('a // trailing\n// leading\nb');
    const [a, , b] = r.tokens;
    expect(a!.trailing.map((c) => c.text)).toEqual(['// trailing']);
    expect(b!.leading.map((c) => c.text)).toEqual(['// leading']);
    expect(r.comments.length).toBe(2);
  });
  it('reports positions as 1-based line / code-point column / UTF-8 byte offset (L-2)', () => {
    const src = 'webster 1.0\n\nsite { title: "한글 😀" }\nconst x: int = "y"\n';
    const lm = new LineMap(src);
    const off = src.indexOf('"y"');
    expect(lm.position(off)).toEqual({ line: 4, col: 16, offset: new TextEncoder().encode(src.slice(0, off)).length });
    const p = lm.position(src.indexOf('}'));
    expect(p.line).toBe(3);
    expect(p.col).toBe(22); // 😀 is one code point
    expect(lm.offsetOf(p)).toBe(src.indexOf('}'));
  });
});

describe('parser', () => {
  it('parses all four file kinds without diagnostics', () => {
    for (const [name, src] of Object.entries({ ...BRIEF_PROJECT, 'sunset.wdesign': SUNSET })) {
      expect(parse(name, src).diagnostics).toEqual([]);
    }
    const t = parse('t.wtemplate', 'webster 1.0\n\ntemplate T(a: int = 1) {\n  slot intro\n  slot data: list<int> = []\n  page home { Section(fill: viewport) { slot intro } }\n}\n');
    expect(t.diagnostics).toEqual([]);
    expect(t.ast.fileKind).toBe('wtemplate');
  });
  it('builds the precedence tree (§3.7)', () => {
    const e = parseFragment('expr', 'a + b * c ?? d || e && f == g').nodes[0] as A.BinaryExpr;
    expect(e.op).toBe('??');
    expect((e.left as A.BinaryExpr).op).toBe('+');
    expect(((e.left as A.BinaryExpr).right as A.BinaryExpr).op).toBe('*');
    const t = parseFragment('expr', 'a ? b : c ? d : e').nodes[0] as A.TernaryExpr;
    expect(t.else.kind).toBe('Ternary');
  });
  it('splits >= in type contexts (L-27)', () => {
    const r = parse('m.wview', 'webster 1.0\nsite { title: "t" }\nconst xs: list<int>= []\n');
    expect(r.diagnostics).toEqual([]);
  });
  it('assigns unique ids and spans', () => {
    const r = parse('main.wview', BRIEF_PROJECT['main.wview']);
    const ids = new Set<number>();
    A.walk(r.ast, (n) => {
      expect(ids.has(n.id)).toBe(false);
      ids.add(n.id);
      if (n.kind !== 'File') {
        expect(n.span.start).toBeGreaterThanOrEqual(0);
        expect(n.span.end).toBeGreaterThanOrEqual(n.span.start);
      }
    });
    expect(r.ast.nextId).toBeGreaterThan(Math.max(...ids));
  });
  it('recovers from errors and reports many diagnostics without throwing', () => {
    const src = 'webster 1.0\nsite { title: "t", , }\npage p { Section( { Text { "a" ) }\n  Box(x 1) }\nconst = \npage q { Text { "ok" } }\n';
    const r = parse('m.wview', src);
    expect(r.diagnostics.length).toBeGreaterThan(2);
    const r2 = parse('m.wview', 'webster 1.0\nconst = 1\nconst y: int = )\npage q { Section(fill: viewport) { Text { "ok" } } }\n');
    expect(r2.diagnostics.length).toBeGreaterThanOrEqual(2);
    expect(r2.ast.decls.some((d) => d.kind === 'Page' && d.name.name === 'q')).toBe(true);
  });
  it('never throws on mangled input (fuzz)', () => {
    const base = Object.values(BRIEF_PROJECT).join('\n') + Object.values(readFixtureSources('business-shop')).join('\n');
    let seed = 7;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 300; i++) {
      const chars = [...base];
      for (let k = 0; k < 12; k++) {
        const at = rnd(chars.length);
        const op = rnd(3);
        if (op === 0) chars.splice(at, 1);
        else if (op === 1) chars.splice(at, 0, '{}()[]",:=$#\n'[rnd(13)]!);
        else chars[at] = chars[rnd(chars.length)]!;
      }
      const src = chars.join('');
      expect(() => parse('f.wview', src)).not.toThrow();
      expect(() => format(src)).not.toThrow();
    }
  });
});

function shape(n: unknown): unknown {
  if (Array.isArray(n)) return n.map(shape);
  if (n && typeof n === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(n)) {
      if (['id', 'span', 'leading', 'trailing', 'dangling', 'blankBefore', 'blankAfterLeading', 'nextId', 'braced', 'raw', 'nlBefore'].includes(k)) continue;
      if (Array.isArray(v) && v.length === 0) continue; // `()` / `{}` are formatting-only
      o[k] = shape(v);
    }
    return o;
  }
  return n;
}

describe('printer / formatter (§16)', () => {
  const sources: Record<string, string> = { ...BRIEF_PROJECT, 'sunset.wdesign': SUNSET };
  for (const n of ['profile-basic', 'portfolio-components', 'business-shop', 'story-three-pages']) {
    for (const [f, s] of Object.entries(readFixtureSources(n))) sources[`${n}/${f}`] = s;
  }
  for (const [name, src] of Object.entries(sources)) {
    it(`is idempotent and AST-preserving: ${name}`, () => {
      const a = parse(name, src);
      const out = print(a.ast);
      const b = parse(name, out);
      expect(b.diagnostics).toEqual([]);
      expect(format(out, name).text).toBe(out);
      expect(shape(b.ast.decls)).toEqual(shape(a.ast.decls));
      expect(out.endsWith('\n') && !out.endsWith('\n\n')).toBe(true);
      expect(/[ \t]+$/m.test(out)).toBe(false);
    });
  }
  it('never drops comments', () => {
    const src = '// a\nwebster 1.0 // b\n/* c */\nsite {\n  title: "T" // d\n  // e\n}\nconst x: list<int> = [ // f\n  1, // g\n  // h\n  2,\n]\npage p {\n  Section(fill: viewport, /* i */ gap: 1px) { // j\n    Text { "{x[0] /* k */}" }\n    // l\n  }\n}\n// m\n';
    const out = format(src).text;
    for (const c of ['// a', '// b', '/* c */', '// d', '// e', '// f', '// g', '// h', '/* i */', '// j', '/* k */', '// l', '// m']) expect(out).toContain(c);
    expect(format(out).text).toBe(out);
  });
  it('applies F-4 / F-6 / F-7 layout rules', () => {
    const out = format('webster 1.0\nsite{title:"T"}\npage home{Section(fill:viewport){FollowButton()\nButton(label:"x",on tap:{toggle a})\nHeading(level:1){"Jane"}}}\n').text;
    expect(out).toContain('    FollowButton\n');
    expect(out).toContain('    Button(label: "x", on tap: toggle a)\n');
    expect(out).toContain('    Heading(level: 1) { "Jane" }\n');
  });
  it('does not touch files with syntax errors', () => {
    const r = format('webster 1.0\nsite { title: "x"\n');
    expect(r.ok).toBe(false);
    expect(r.changed).toBe(false);
  });
});
