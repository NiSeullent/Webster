import { describe, expect, it } from 'vitest';
import { canonicalHash, canonicalStringify } from '../src/canonical.js';

describe('canonical JSON', () => {
  it('sorts keys by UTF-16 code units and removes whitespace', () => {
    expect(canonicalStringify({ b: 1, a: [true, null, { z: 'x', Z: 'y', é: 1 }], '': 0 })).toBe(
      '{"":0,"a":[true,null,{"Z":"y","z":"x","é":1}],"b":1}',
    );
  });
  it('matches RFC 8785 number and string serialization', () => {
    expect(canonicalStringify([1e21, 1e-7, 0.1, -0, 100, 4.5, 333333333.33333329])).toBe(
      '[1e+21,1e-7,0.1,0,100,4.5,333333333.3333333]',
    );
    expect(canonicalStringify(' "\\\n\u0001€')).toBe('" \\"\\\\\\n\\u0001€"');
  });
  it('omits undefined members and rejects non-JSON values', () => {
    expect(canonicalStringify({ a: undefined, b: 2 })).toBe('{"b":2}');
    expect(() => canonicalStringify({ a: NaN })).toThrow(/non-finite/);
    expect(() => canonicalStringify([undefined])).toThrow(/undefined/);
    expect(() => canonicalStringify({ d: new Date() })).toThrow(/non-plain/);
    expect(() => canonicalStringify({ f: () => 1 })).toThrow(/unsupported/);
  });
  it('is insensitive to key insertion order', () => {
    expect(canonicalHash({ a: 1, b: { c: 2, d: 3 } })).toBe(canonicalHash({ b: { d: 3, c: 2 }, a: 1 }));
  });
  it('enforces max depth', () => {
    let v: unknown = 1;
    for (let i = 0; i < 20; i++) v = [v];
    expect(() => canonicalStringify(v, { maxDepth: 10 })).toThrow(/deeper/);
  });
});
