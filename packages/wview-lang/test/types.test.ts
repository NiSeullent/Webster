import { describe, expect, it } from 'vitest';
import {
  T_ASSET,
  T_BOOL,
  T_FLOAT,
  T_IMAGE,
  T_INT,
  T_LENGTH,
  T_NONE,
  T_STRING,
  T_URL,
  assignable,
  isPrintable,
  list,
  lit,
  lub,
  map,
  opt,
  record,
  specType,
  toWirType,
  typeToString,
  union,
} from '../src/index.js';

describe('assignability (§8.4)', () => {
  it('rules 1–11', () => {
    expect(assignable(T_INT, T_INT)).toBe(true); // 1
    expect(assignable(T_INT, T_FLOAT)).toBe(true); // 2
    expect(assignable(T_FLOAT, T_INT)).toBe(false);
    expect(assignable(T_NONE, opt(T_INT))).toBe(true); // 3
    expect(assignable(T_INT, opt(T_FLOAT))).toBe(true);
    expect(assignable(opt(T_INT), T_INT)).toBe(false);
    expect(assignable(T_IMAGE, T_ASSET)).toBe(true); // 4
    expect(assignable(lit('a'), union([lit('a'), lit('b')]))).toBe(true); // 5
    expect(assignable(lit('a'), T_STRING)).toBe(true);
    expect(assignable(T_STRING, union([lit('a'), lit('b')]))).toBe(false);
    expect(assignable(T_LENGTH, union([T_LENGTH, lit('auto')]))).toBe(true); // 6
    expect(assignable(T_STRING, T_URL, { constString: 'https://x.y', isUrl: () => true })).toBe(true); // 7
    expect(assignable(T_STRING, T_URL)).toBe(false);
    expect(assignable(T_INT, T_LENGTH, { zeroLiteral: true })).toBe(true); // 8
    expect(assignable(T_INT, T_LENGTH)).toBe(false);
    expect(assignable(list(T_INT), list(T_FLOAT))).toBe(true); // 9
    expect(assignable(record({ a: T_INT, b: T_STRING }), record({ a: T_FLOAT, c: opt(T_STRING) }))).toBe(true); // 10
    expect(assignable(record({ b: T_STRING }), record({ a: T_INT }))).toBe(false);
    expect(assignable(record({ a: T_INT, b: T_INT }), map(T_INT))).toBe(true); // 11
  });
  it('least upper bound (Y-6)', () => {
    expect(lub(T_INT, T_FLOAT)).toEqual(T_FLOAT);
    expect(lub(T_NONE, T_STRING)).toEqual(opt(T_STRING));
    expect(typeToString(lub(record({ a: T_INT }), record({ a: T_INT, b: T_STRING }))!)).toBe('{ a: int, b: string? }');
    expect(lub(T_BOOL, T_INT)).toBeUndefined();
  });
  it('printability (L-23)', () => {
    expect(isPrintable(opt(T_INT))).toBe(true);
    expect(isPrintable(union([lit('a'), lit('b')]))).toBe(true);
    expect(isPrintable(list(T_INT))).toBe(false);
    expect(isPrintable(T_IMAGE)).toBe(false);
  });
  it('component spec types and WIR conversion', () => {
    expect(typeToString(specType('length | "auto" | "fill"'))).toBe('length | "auto" | "fill"');
    expect(toWirType(opt(list(T_INT)))).toEqual({ t: 'optional', of: { t: 'list', of: { t: 'int' } } });
    expect(opt(opt(T_INT))).toEqual(opt(T_INT));
  });
});
