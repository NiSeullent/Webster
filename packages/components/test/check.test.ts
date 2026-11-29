import { describe, expect, it } from 'vitest';
import { checkChildren, checkEvents, checkProps } from '../src/check.js';
import { isAssignable, parseType, typeToString } from '../src/typesyntax.js';

const codes = (r: { issues: Array<{ code: string }> }) => r.issues.map((i) => i.code);

describe('type syntax', () => {
  it('parses and prints type expressions', () => {
    for (const s of ['int', 'list<string>', 'map<list<int>>', '{ a: int, b: string? }', 'length | "auto" | "fill"', 'image?', '"a" | "b"', '(int | string)?']) {
      expect(typeToString(parseType(s))).toBe(s);
    }
    expect(() => parseType('list<int')).toThrow();
    expect(() => parseType('int int')).toThrow();
  });
  it('implements assignability', () => {
    const a = (s: string, t: string) => isAssignable(parseType(s), parseType(t));
    expect(a('int', 'float')).toBe(true);
    expect(a('float', 'int')).toBe(false);
    expect(a('none', 'string?')).toBe(true);
    expect(a('none', 'string')).toBe(false);
    expect(a('string', 'string?')).toBe(true);
    expect(a('string?', 'string')).toBe(false);
    expect(a('image', 'asset')).toBe(true);
    expect(a('"auto"', 'length | "auto"')).toBe(true);
    expect(a('string', '"a" | "b"')).toBe(false);
    expect(a('"a"', 'string')).toBe(true);
    expect(a('length', 'length | "auto" | "fill"')).toBe(true);
    expect(a('list<int>', 'list<float>')).toBe(true);
    expect(a('{ a: int, b: string, c: bool }', '{ a: float, b: string }')).toBe(true);
    expect(a('{ a: int }', '{ a: int, b: string }')).toBe(false);
    expect(a('{ a: int }', '{ a: int, b: string? }')).toBe(true);
    expect(a('{ a: int, b: int }', 'map<int>')).toBe(true);
    expect(a('unknown', 'color')).toBe(true);
    expect(a('int | float', 'float')).toBe(true);
  });
});

describe('checkProps', () => {
  it('accepts the brief example elements', () => {
    expect(checkProps('Section', { fill: { type: 'unknown', ident: 'viewport' }, background: { type: 'color', token: 'color' } }).ok).toBe(true);
    expect(checkProps('Stack', { gap: { type: 'length', token: 'space' }, align: { type: 'unknown', ident: 'center' }, justify: { type: 'unknown', ident: 'center' } }).ok).toBe(true);
    expect(checkProps('Avatar', { src: { type: 'image' }, size: { type: 'unknown', ident: 'xl' }, alt: 'Jane' }).ok).toBe(true);
    expect(checkProps('Heading', { level: 1 }).ok).toBe(true);
    expect(checkProps('Text', { variant: { type: 'unknown', ident: 'lead' } }).ok).toBe(true);
    expect(checkProps('FollowButton', {}).ok).toBe(true);
    expect(checkProps('ShareButton', { target: { type: 'unknown', ident: 'site' } }).ok).toBe(true);
    expect(checkProps('Button', { label: { type: 'string' } }).ok).toBe(true);
    expect(checkProps('Grid', { columns: 2, gap: { type: 'length', token: 'space' } }).ok).toBe(true);
    expect(checkProps('Badge', { tone: { type: 'unknown', ident: 'success' } }).ok).toBe(true);
    expect(checkProps('TextField', { label: 'Name', value: { type: 'string', bind: true } }).ok).toBe(true);
  });
  it('reports the resolution of each prop', () => {
    const r = checkProps('Section', { fill: { type: 'unknown', ident: 'viewport' }, padding: { type: 'length' } });
    expect(r.resolved).toEqual({ fill: 'enum', padding: 'expr' });
  });
  it('rejects unknown components and props with suggestions', () => {
    const r = checkProps('Buton', {});
    expect(codes(r)).toEqual(['WV3003']);
    expect(r.issues[0]!.hint).toContain('Button');
    const p = checkProps('Stack', { gapp: { type: 'length' } });
    expect(codes(p)).toEqual(['WV3006']);
    expect(p.issues[0]!.hint).toContain('gap');
  });
  it('reports missing required props', () => {
    expect(codes(checkProps('Stat', { value: '1' }))).toEqual(['WV3007']);
  });
  it('reports invalid enum values', () => {
    const r = checkProps('Stack', { align: { type: 'unknown', ident: 'middle' } });
    expect(codes(r)).toEqual(['WV3008']);
    expect(r.issues[0]!.message).toContain('`center`');
    expect(checkProps('Stack', { align: 'center' }).ok).toBe(true);
    expect(codes(checkProps('Stack', { align: 'middle' }))).toEqual(['WV3005']);
  });
  it('reports type mismatches and range errors', () => {
    expect(codes(checkProps('Grid', { columns: 'two' }))).toEqual(['WV3005']);
    expect(codes(checkProps('Grid', { columns: 9 }))).toEqual(['WV3042']);
    expect(codes(checkProps('Heading', { level: 7 }))).toEqual(['WV3042']);
    expect(checkProps('Slider', { label: 'x', value: 1 }).ok).toBe(true); // int widens to float
    expect(codes(checkProps('Stack', { gap: { type: 'color', token: 'color' } }))).toEqual(['WV3005']);
  });
  it('warns on a token category mismatch of the same type', () => {
    const r = checkProps('Stack', { gap: { type: 'length', token: 'radius' } });
    expect(r.ok).toBe(true);
    expect(codes(r)).toEqual(['WV3043']);
  });
  it('accepts URL string literals for url props and rejects unsafe ones', () => {
    expect(checkProps('Link', { href: 'https://example.com' }).ok).toBe(true);
    expect(codes(checkProps('Link', { href: 'javascript:alert(1)' }))).toEqual(['WV3005']);
    expect(codes(checkProps('Link', { href: 'https://a.b', page: 'about' }))).toEqual(['WV3005']);
  });
  it('enforces accessibility requirements', () => {
    expect(codes(checkProps('Image', { src: { type: 'image' } }))).toEqual(['WV4101']);
    expect(checkProps('Image', { src: { type: 'image' }, decorative: true }).ok).toBe(true);
    expect(codes(checkProps('Image', { src: { type: 'image' }, alt: '' }))).toEqual(['WV4103']);
    expect(codes(checkProps('IconButton', { icon: 'heart' }))).toEqual(['WV4102']);
    expect(codes(checkProps('TextField', {}))).toEqual(['WV4104']);
    expect(codes(checkProps('Video', { src: { type: 'video' }, alt: 'clip', autoplay: true }))).toEqual(['WV4105']);
    expect(checkProps('Video', { src: { type: 'video' }, alt: 'clip', autoplay: true, muted: true }).ok).toBe(true);
  });
  it('validates bind usage', () => {
    expect(codes(checkProps('Text', { maxLines: { type: 'int', bind: true } }))).toEqual(['WV3033']);
    expect(codes(checkProps('Toggle', { label: 'x', value: { type: 'string', bind: true } }))).toEqual(['WV3033']);
    expect(checkProps('Toggle', { label: 'x', value: { type: 'bool', bind: true } }).ok).toBe(true);
  });
  it('requires url when sharing a URL', () => {
    expect(codes(checkProps('ShareButton', { target: { type: 'unknown', ident: 'url' } }))).toEqual(['WV3007']);
  });
});

describe('checkEvents / checkChildren', () => {
  it('checks event names', () => {
    expect(checkEvents('Button', ['tap'])).toEqual([]);
    const r = checkEvents('Button', ['tab']);
    expect(r[0]!.code).toBe('WV3011');
    expect(r[0]!.hint).toContain('tap');
  });
  it('checks children kinds', () => {
    expect(checkChildren('Heading', { elements: [], text: true })).toEqual([]);
    expect(checkChildren('Heading', { elements: ['Image'], text: false })[0]!.code).toBe('WV3026');
    expect(checkChildren('Image', { elements: [], text: true })[0]!.code).toBe('WV3026');
    expect(checkChildren('Tabs', { elements: ['Tab', 'Tab'], text: false })).toEqual([]);
    expect(checkChildren('Tabs', { elements: ['Text'], text: false })[0]!.code).toBe('WV3026');
    expect(checkChildren('Section', { elements: ['Text', 'Image'], text: true })).toEqual([]);
  });
  it('checks slots', () => {
    expect(checkChildren('Card', { elements: [], text: false, slots: { media: { elements: ['Image'], text: false } } })).toEqual([]);
    expect(checkChildren('Card', { elements: [], text: false, slots: { media: { elements: ['Text'], text: false } } })[0]!.code).toBe('WV3026');
    expect(checkChildren('Card', { elements: [], text: false, slots: { header: { elements: [], text: true } } })[0]!.code).toBe('WV3025');
  });
});
