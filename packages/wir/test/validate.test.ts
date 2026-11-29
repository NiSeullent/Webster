import { describe, expect, it } from 'vitest';
import { validateWir, assertWir, WirValidationError, isAllowedUrl } from '../src/validate.js';
import { clone, loadDir } from './helpers.js';
import type { WirDocument } from '../src/types.js';

const valid = loadDir('valid');
const invalid = loadDir('invalid');

describe('valid fixtures', () => {
  it('has at least 4 valid fixtures', () => expect(valid.length).toBeGreaterThanOrEqual(4));
  for (const f of valid) {
    it(`${f.name} validates`, () => {
      const r = validateWir(f.doc);
      expect(r.errors).toEqual([]);
      expect(r.ok).toBe(true);
    });
  }
  it('covers the required site kinds and features', () => {
    const docs = valid.map((v) => v.doc as WirDocument);
    const kinds = docs.map((d) => d.site.kind);
    expect(kinds).toEqual(expect.arrayContaining(['profile', 'portfolio', 'business', 'story']));
    const json = JSON.stringify(docs);
    expect(json).toContain('"s":"toggle"');
    expect(json).toContain('"n":"for"');
    expect(json).toContain('"n":"use"');
    expect(json).toContain('"action":"webster.cart.add"');
    expect(docs.find((d) => d.site.kind === 'story')!.pages).toHaveLength(3);
  });
});

describe('invalid fixtures', () => {
  it('has at least 3 invalid fixtures', () => expect(invalid.length).toBeGreaterThanOrEqual(3));
  for (const f of invalid) {
    it(`${f.name} is rejected with the expected errors`, () => {
      const r = validateWir(f.doc);
      expect(r.ok).toBe(false);
      for (const ex of f.expect ?? []) {
        const hit = r.errors.find((e) => e.path === ex.path && e.message.includes(ex.contains));
        expect(hit, `expected error at ${ex.path} containing ${JSON.stringify(ex.contains)}; got:\n${r.errors.map((e) => `${e.path}: ${e.message}`).join('\n')}`).toBeTruthy();
      }
    });
  }
});

const base = valid.find((v) => v.name === 'profile-basic')!.doc as WirDocument;

describe('validator rules', () => {
  it('never throws on garbage input', () => {
    for (const g of [null, 1, 'x', [], {}, { wir: '1.0' }, { pages: 'x' }, { wir: '1.0', pages: [null] }]) {
      expect(validateWir(g).ok).toBe(false);
    }
  });
  it('rejects non-JSON values', () => {
    const d = clone(base) as unknown as Record<string, unknown>;
    (d.site as Record<string, unknown>).title = Number.NaN;
    expect(validateWir(d).errors[0]!.message).toMatch(/finite/);
  });
  it('enforces the node-depth limit', () => {
    const d = clone(base);
    let node: Record<string, unknown> = { n: 'el', type: 'Box', props: {} };
    for (let i = 0; i < 70; i++) node = { n: 'el', type: 'Box', props: {}, children: [node] };
    d.pages[0]!.body = [node as never];
    const r = validateWir(d);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => /render tree deeper than 64/.test(e.message))).toBe(true);
  });
  it('enforces the expression-depth limit', () => {
    const d = clone(base);
    let e: Record<string, unknown> = { k: 'lit', t: 'bool', v: true };
    for (let i = 0; i < 70; i++) e = { k: 'un', op: '!', x: e };
    d.pages[0]!.body = [{ n: 'text', value: e as never }];
    expect(validateWir(d).errors.some((x) => /expression deeper than 64/.test(x.message))).toBe(true);
  });
  it('enforces the total-node limit', () => {
    const d = clone(base);
    d.pages[0]!.body = Array.from({ length: 50 }, () => ({ n: 'text', value: { k: 'lit', t: 'string', v: 'x' } }) as never);
    const r = validateWir(d, { limits: { maxTotalNodes: 40 } });
    expect(r.errors.some((e) => /exceeds 40 total nodes/.test(e.message))).toBe(true);
  });
  it('enforces the page limit', () => {
    const d = clone(base);
    const p = d.pages[0]!;
    d.pages = Array.from({ length: 51 }, (_, i) => ({ ...clone(p), id: `p${i}`, slug: `p${i}` }));
    expect(validateWir(d).errors.some((e) => /too many pages/.test(e.message))).toBe(true);
  });
  it('checks system components when a registry predicate is given', () => {
    const r = validateWir(base, { isSystemComponent: (n) => n !== 'Avatar' });
    expect(r.ok).toBe(false);
    expect(r.errors[0]!.message).toContain('"Avatar" is not an official system component');
  });
  it('rejects reserved page ids and duplicate ids/slugs', () => {
    const d = clone(base);
    d.pages.push({ ...clone(d.pages[0]!) });
    d.pages.push({ ...clone(d.pages[0]!), id: 'next', slug: 'n' });
    const msgs = validateWir(d).errors.map((e) => e.message);
    expect(msgs).toEqual(expect.arrayContaining([expect.stringContaining('duplicate page id'), expect.stringContaining('duplicate page slug'), expect.stringContaining('reserved')]));
  });
  it('requires mode overrides to exist in the base token table', () => {
    const d = clone(base);
    d.design.modes.dark!['color.brandNew'] = { $t: 'color', hex: '#000000FF' };
    expect(validateWir(d).errors.some((e) => /not in the base table/.test(e.message))).toBe(true);
  });
  it('allows consts to reference only earlier consts', () => {
    const d = clone(base);
    d.consts.unshift({ name: 'first', type: { t: 'int' }, value: { k: 'call', fn: 'len', args: [{ k: 'var', scope: 'const', name: 'links' }] } });
    expect(validateWir(d).errors.some((e) => /unknown const variable "links"/.test(e.message))).toBe(true);
  });
  it('allows $event inside handlers and invoke continuations only', () => {
    const d = clone(base);
    const btn = { n: 'el', type: 'Button', props: { label: { k: 'lit', t: 'string', v: 'x' } }, on: { tap: [{ s: 'copy', value: { k: 'get', obj: { k: 'event' }, key: 'x' } }] } };
    d.pages[0]!.body.push(btn as never);
    expect(validateWir(d).ok).toBe(true);
  });
  it('rejects bind outside props and validates bind targets', () => {
    const d = clone(base);
    d.pages[0]!.body.push({ n: 'el', type: 'TextField', props: { value: { k: 'bind', target: { scope: 'site', name: 'nope' } } } } as never);
    d.pages[0]!.body.push({ n: 'text', value: { k: 'bind', target: { scope: 'site', name: 'liked' } } } as never);
    const msgs = validateWir(d).errors.map((e) => e.message);
    expect(msgs).toEqual(expect.arrayContaining([expect.stringContaining('unknown site state "nope"'), expect.stringContaining('bind is only allowed as a prop value')]));
  });
  it('rejects emit outside components and slot outlets outside components', () => {
    const d = clone(base);
    d.pages[0]!.body.push({ n: 'slot', name: 'default' } as never);
    d.state.push({ name: 'n', type: { t: 'int' }, init: { k: 'lit', t: 'int', v: 0 } });
    d.actions.push({ name: 'a', params: [], body: [{ s: 'emit', event: 'x', payload: {} }] });
    const msgs = validateWir(d).errors.map((e) => e.message);
    expect(msgs).toEqual(expect.arrayContaining([expect.stringContaining('slot outlets are only allowed'), expect.stringContaining('emit is only allowed inside components')]));
  });
  it('scopes $result to statements and $viewer/$site away from constants', () => {
    const d = clone(base);
    d.pages[0]!.body.push({ n: 'text', value: { k: 'result' } } as never);
    d.consts.push({ name: 'v', type: { t: 'bool' }, value: { k: 'get', obj: { k: 'viewer' }, key: 'signedIn' } });
    d.actions.push({ name: 'act', params: [], body: [{ s: 'copy', value: { k: 'get', obj: { k: 'result' }, key: 'message' } }] });
    const msgs = validateWir(d).errors.map((e) => `${e.path}: ${e.message}`);
    expect(msgs).toEqual([
      '/consts/1/value/obj: $viewer is not available in constants',
      '/pages/0/body/1/value: $result is only available inside handler and action statements',
    ]);
  });
  it('lets state initializers read earlier state of the same scope only', () => {
    const d = clone(base);
    d.state.push({ name: 'b', type: { t: 'bool' }, init: { k: 'un', op: '!', x: { k: 'var', scope: 'site', name: 'liked' } } });
    expect(validateWir(d).ok).toBe(true);
    d.state.unshift({ name: 'a', type: { t: 'bool' }, init: { k: 'var', scope: 'site', name: 'b' } });
    expect(validateWir(d).errors.map((e) => e.message)).toEqual(['unknown site variable "b"']);
  });
  it('validates design metadata (chain, mode keys, supports.dark, fonts)', () => {
    const d = clone(base);
    d.design.chain = ['base', 'Other'];
    d.design.supports.dark = false;
    (d.design.modes as Record<string, unknown>).sepia = {};
    d.design.fonts.push({ family: 'Mine', source: 'asset', weights: [400], italic: false });
    const msgs = validateWir(d).errors.map((e) => e.message);
    expect(msgs).toEqual(
      expect.arrayContaining([
        'design.chain must end with design.name',
        'mode "dark" present but design.supports.dark is false',
        expect.stringContaining('invalid mode key "sepia"'),
        'asset fonts need a "ref" to a declared asset',
      ]),
    );
  });
  it('checks url literals', () => {
    expect(isAllowedUrl('https://example.com/x')).toBe(true);
    expect(isAllowedUrl('mailto:a@b.c')).toBe(true);
    expect(isAllowedUrl('webster://s/sit_1')).toBe(true);
    expect(isAllowedUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedUrl('data:text/html,x')).toBe(false);
    expect(isAllowedUrl('https://')).toBe(false);
    expect(isAllowedUrl('https://a.b/ x')).toBe(false);
  });
  it('assertWir throws WirValidationError', () => {
    expect(() => assertWir({})).toThrow(WirValidationError);
    expect(assertWir(base)).toBe(base);
  });
  it('stops after maxErrors', () => {
    expect(validateWir(invalid[0]!.doc, { maxErrors: 2 }).errors).toHaveLength(2);
  });
});
