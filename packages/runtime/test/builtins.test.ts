import { describe, expect, it } from 'vitest';
import { BUILTIN_NAMES, type BuiltinName, type WirExpr } from '@webster/wir';
import { callBuiltin, EvalFault, evaluate, formatDate, formatNumber, StateStore, Theme, type EvalContext, type Value } from '../src/index.js';
import { fixture } from './helpers.js';

const NOW = Date.UTC(2025, 2, 7, 6, 5, 0); // 2025-03-07T06:05:00Z = 15:05 in Seoul

function ctx(lang: 'ko' | 'en' = 'ko', tz = 'Asia/Seoul'): EvalContext {
  const doc = fixture('profile-basic');
  const theme = new Theme(doc.design, 'light');
  return {
    doc,
    state: new StateStore(),
    consts: new Map(),
    assets: new Map(),
    lang,
    timeZone: tz,
    now: () => NOW,
    step: () => {},
    theme: () => theme,
    viewer: () => ({}),
    site: () => ({}),
  };
}

const call = (fn: BuiltinName, ...args: Value[]): Value => callBuiltin(fn, args, ctx());
const callEn = (fn: BuiltinName, ...args: Value[]): Value => callBuiltin(fn, args, ctx('en'));
const faults = (fn: () => unknown, code: string): void => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(EvalFault);
    expect((e as EvalFault).code).toBe(code);
    return;
  }
  throw new Error('expected a fault');
};

const covered = new Set<string>();
const t = (fn: BuiltinName, body: () => void): void => {
  covered.add(fn);
  it(fn, body);
};

describe('builtins (language.md §10)', () => {
  t('len', () => {
    expect(call('len', '한글😀')).toBe(3);
    expect(call('len', [1, 2])).toBe(2);
    expect(call('len', { a: 1, b: 2 })).toBe(2);
    faults(() => call('len', 1), 'WR1001');
  });
  t('upper', () => expect(call('upper', 'straße é')).toBe('STRASSE É'));
  t('lower', () => expect(call('lower', 'İSTANBUL ABC')).toBe('i̇stanbul abc'));
  t('trim', () => {
    expect(call('trim', '　 hi \u0085')).toBe('hi');
    expect(call('trim', '﻿x')).toBe('﻿x'); // U+FEFF is not White_Space
  });
  t('concat', () => {
    expect(call('concat', 'a', 'b', 'c')).toBe('abc');
    expect(call('concat', [1], [2, 3])).toEqual([1, 2, 3]);
    faults(() => call('concat', 'a', [1]), 'WR1001');
  });
  t('join', () => {
    expect(call('join', ['a', 'b'])).toBe('ab');
    expect(call('join', ['a', 'b'], ', ')).toBe('a, b');
  });
  t('split', () => {
    expect(call('split', 'a,b,,c', ',')).toEqual(['a', 'b', '', 'c']);
    expect(call('split', '가😀', '')).toEqual(['가', '😀']);
  });
  t('contains', () => {
    expect(call('contains', 'hello', 'ell')).toBe(true);
    expect(call('contains', [{ a: 1 }], { a: 1 })).toBe(true);
    expect(call('contains', [1, 2], 2.0)).toBe(true);
    expect(call('contains', { k: 1 }, 'k')).toBe(true);
    expect(call('contains', { k: 1 }, 'z')).toBe(false);
  });
  t('starts_with', () => expect(call('starts_with', 'webster', 'web')).toBe(true));
  t('ends_with', () => expect(call('ends_with', 'webster', 'ter')).toBe(true));
  t('replace', () => {
    expect(call('replace', 'aaa', 'aa', 'b')).toBe('ba');
    expect(call('replace', 'abc', '', 'x')).toBe('abc');
  });
  t('slice', () => {
    expect(call('slice', 'abcdef', 1, 3)).toBe('bc');
    expect(call('slice', 'abcdef', -2)).toBe('ef');
    expect(call('slice', 'ab😀cd', 2, 3)).toBe('😀');
    expect(call('slice', [1, 2, 3, 4], 1, -1)).toEqual([2, 3]);
    expect(call('slice', [1, 2], 5, 9)).toEqual([]);
    expect(call('slice', 'abc', 0, null)).toBe('abc');
  });
  t('reverse', () => {
    expect(call('reverse', 'a😀b')).toBe('b😀a');
    expect(call('reverse', [1, 2, 3])).toEqual([3, 2, 1]);
  });
  t('min', () => {
    expect(call('min', 3, 1, 2)).toBe(1);
    expect(call('min', [4, 2.5])).toBe(2.5);
    expect(call('min', [])).toBe(null);
  });
  t('max', () => {
    expect(call('max', 3, 1, 2)).toBe(3);
    expect(call('max', [])).toBe(null);
  });
  t('abs', () => expect(call('abs', -2.5)).toBe(2.5));
  t('round', () => {
    expect(call('round', 2.5)).toBe(3);
    expect(call('round', -2.5)).toBe(-3);
    expect(call('round', 1.005, 2)).toBe(1.01); // decimal half away from zero, not binary
    expect(call('round', 1234.5678, 1)).toBe(1234.6);
  });
  t('floor', () => expect(call('floor', -1.5)).toBe(-2));
  t('ceil', () => expect(call('ceil', 1.2)).toBe(2));
  t('clamp', () => {
    expect(call('clamp', 5, 0, 3)).toBe(3);
    expect(call('clamp', -1, 0, 3)).toBe(0);
  });
  t('format_number', () => {
    expect(call('format_number', 1234.5)).toBe('1,234.5');
    expect(call('format_number', 1234.56789)).toBe('1,234.568');
    expect(call('format_number', 12345, 'compact')).toBe('1.2만');
    expect(call('format_number', 123456789, 'compact')).toBe('1.2억');
    expect(call('format_number', 99999, 'compact')).toBe('10만');
    expect(call('format_number', 999999999, 'compact')).toBe('10억');
    expect(call('format_number', 9999, 'compact')).toBe('9,999');
    expect(callEn('format_number', 1530, 'compact')).toBe('1.5K');
    expect(callEn('format_number', 999950, 'compact')).toBe('1M');
    expect(callEn('format_number', 2.5e12, 'compact')).toBe('2.5T');
    expect(call('format_number', 0.256, 'percent')).toBe('25.6%');
    expect(call('format_number', 4500, 'currency')).toBe('₩4,500');
    expect(call('format_number', -4500.5, 'currency', 'KRW')).toBe('-₩4,501');
    expect(call('format_number', 12.5, 'currency', 'USD')).toBe('$12.50');
    expect(call('format_number', 1000, 'currency', 'JPY')).toBe('¥1,000');
    expect(call('format_number', 3, 'currency', 'CHF')).toBe('CHF 3.00');
    expect(call('format_number', 1e21)).toBe('1,000,000,000,000,000,000,000');
    expect(call('format_number', -0.0001)).toBe('0');
  });
  t('format_date', () => {
    expect(call('format_date', NOW)).toBe('2025년 3월 7일');
    expect(callEn('format_date', NOW)).toBe('Mar 7, 2025');
    expect(call('format_date', NOW, 'time')).toBe('오후 3:05');
    expect(callEn('format_date', NOW, 'time')).toBe('3:05 PM');
    expect(call('format_date', NOW, 'datetime')).toBe('2025년 3월 7일 오후 3:05');
    expect(call('format_date', NOW, 'month_day')).toBe('3월 7일');
    expect(callEn('format_date', NOW, 'month_day')).toBe('Mar 7');
    expect(call('format_date', '2025-03-07T06:05:00Z', 'iso')).toBe('2025-03-07T06:05:00Z');
    expect(call('format_date', '2025-03-07T15:05:00+09:00', 'iso')).toBe('2025-03-07T06:05:00Z');
    expect(call('format_date', NOW - 30_000, 'relative')).toBe('방금');
    expect(call('format_date', NOW - 5 * 60_000, 'relative')).toBe('5분 전');
    expect(call('format_date', NOW + 2 * 3_600_000, 'relative')).toBe('2시간 후');
    expect(callEn('format_date', NOW - 3 * 86_400_000, 'relative')).toBe('3 d ago');
    expect(callEn('format_date', NOW - 10 * 86_400_000, 'relative')).toBe('Feb 25, 2025');
    faults(() => call('format_date', 'yesterday'), 'WR1001');
    // Midnight boundary in the viewer zone: 2025-03-06T15:30Z is already Mar 7 in Seoul.
    expect(call('format_date', Date.UTC(2025, 2, 6, 15, 30))).toBe('2025년 3월 7일');
    // Fallback: unknown zone → UTC.
    expect(formatDate(Date.UTC(2025, 2, 6, 15, 30), 'date', 'en', 'Not/AZone', NOW)).toBe('Mar 6, 2025');
  });
  t('now', () => expect(call('now')).toBe(NOW));
  t('today', () => expect(call('today')).toBe('2025-03-07'));
  t('url', () => {
    expect(call('url', 'HTTPS://example.com/a')).toBe('https://example.com/a');
    faults(() => call('url', 'javascript:alert(1)'), 'WR1001');
    faults(() => call('url', '/relative'), 'WR1001');
    faults(() => call('url', 'https://user@host/'), 'WR1001');
  });
  t('rgba', () => {
    expect(call('rgba', 255, 90, 54)).toEqual({ $t: 'color', hex: '#FF5A36FF' });
    expect(call('rgba', 300, -5, 0, 0.5)).toEqual({ $t: 'color', hex: '#FF000080' });
  });
  t('mix', () => {
    expect(call('mix', { $t: 'color', hex: '#FFFFFFFF' }, { $t: 'color', hex: '#000000FF' }, 0.3)).toEqual({ $t: 'color', hex: '#B3B3B3FF' });
    expect(call('mix', { $t: 'color', hex: '#FF0000FF' }, { $t: 'color', hex: '#0000FFFF' }, 2)).toEqual({ $t: 'color', hex: '#0000FFFF' });
  });
  t('if_none', () => {
    expect(call('if_none', null, 3)).toBe(3);
    expect(call('if_none', 0, 3)).toBe(0);
  });
  t('is_none', () => expect(call('is_none', null)).toBe(true));
  t('range', () => {
    expect(call('range', 3)).toEqual([0, 1, 2]);
    expect(call('range', 5, 0, -2)).toEqual([5, 3, 1]);
    expect(call('range', 2, 2)).toEqual([]);
    faults(() => call('range', 0, 5, 0), 'WR1002');
    faults(() => call('range', 0, 20_000), 'WR1101');
  });
  t('keys', () => expect(call('keys', { b: 1, B: 2, a: 3 })).toEqual(['B', 'a', 'b']));
  t('values', () => expect(call('values', { b: 1, a: 2 })).toEqual([2, 1]));
  t('count', () => {
    expect(call('count', [true, false, true])).toBe(2);
    expect(call('count', [{ s: 'a' }, { s: 'b' }, { s: 'a' }], 's', 'a')).toBe(2);
  });
  t('sum', () => {
    expect(call('sum', [1, 2.5])).toBe(3.5);
    expect(call('sum', [])).toBe(0);
    expect(call('sum', [{ p: 2 }, { p: 3 }], 'p')).toBe(5);
  });
  t('sort', () => {
    expect(call('sort', [3, 1, 2])).toEqual([1, 2, 3]);
    expect(call('sort', ['b', 'a', 'C'], 'desc')).toEqual(['b', 'a', 'C']);
    // code point order: U+FF5E (fullwidth tilde) sorts before U+1F600 (emoji) although its UTF-16 unit is larger
    expect(call('sort', ['😀', '～'])).toEqual(['～', '😀']);
  });
  t('sort_by', () => {
    const xs = [{ n: 'a', y: 2 }, { n: 'b', y: null }, { n: 'c', y: 1 }, { n: 'd', y: 2 }];
    expect((call('sort_by', xs, 'y') as Array<{ n: string }>).map((x) => x.n)).toEqual(['c', 'a', 'd', 'b']);
    expect((call('sort_by', xs, 'y', 'desc') as Array<{ n: string }>).map((x) => x.n)).toEqual(['a', 'd', 'c', 'b']);
  });
  t('filter_by', () => expect(call('filter_by', [{ k: 1 }, { k: 2 }, { k: 1.0 }], 'k', 1)).toEqual([{ k: 1 }, { k: 1 }]));
  t('first', () => {
    expect(call('first', [1, 2])).toBe(1);
    expect(call('first', [])).toBe(null);
  });
  t('last', () => expect(call('last', [1, 2])).toBe(2));
  t('str', () => {
    expect(call('str', true)).toBe('true');
    expect(call('str', 2.0)).toBe('2');
    expect(call('str', 0.1 + 0.2)).toBe('0.30000000000000004');
    expect(call('str', null)).toBe('');
    expect(call('str', { $t: 'color', hex: '#FF5A36FF' })).toBe('#FF5A36');
    expect(call('str', { $t: 'color', hex: '#FF5A3680' })).toBe('#FF5A3680');
    expect(call('str', { $t: 'length', value: 16, unit: 'px' })).toBe('16px');
    expect(call('str', { $t: 'duration', ms: 300 })).toBe('300ms');
    expect(call('str', { $t: 'angle', deg: 45 })).toBe('45deg');
    faults(() => call('str', [1]), 'WR1001');
  });
  t('to_int', () => {
    expect(call('to_int', '42')).toBe(42);
    expect(call('to_int', '-7')).toBe(-7);
    expect(call('to_int', '4.2')).toBe(null);
    expect(call('to_int', 3.9)).toBe(3);
    expect(call('to_int', -3.9)).toBe(-3);
    expect(call('to_int', 'x')).toBe(null);
  });
  t('to_float', () => {
    expect(call('to_float', '1.5e3')).toBe(1500);
    expect(call('to_float', 'abc')).toBe(null);
    expect(call('to_float', 2)).toBe(2);
  });
  t('px', () => expect(call('px', 12)).toEqual({ $t: 'length', value: 12, unit: 'px' }));

  it('covers every builtin of packages/wir', () => {
    expect([...BUILTIN_NAMES].filter((n) => !covered.has(n))).toEqual([]);
  });
});

describe('operators (language.md §8.5)', () => {
  const ev = (e: unknown): Value => evaluate(e as WirExpr, { pageId: 'home', locals: null, props: null, compKey: null }, ctx());
  const lit = (t: string, v: unknown, unit?: string) => ({ k: 'lit', t, v, ...(unit ? { unit } : {}) });
  const bin = (op: string, l: unknown, r: unknown) => ({ k: 'bin', op, l, r });
  it('arithmetic and faults', () => {
    expect(ev(bin('/', lit('int', 7), lit('int', 2)))).toBe(3.5);
    expect(ev(bin('%', lit('int', -7), lit('int', 3)))).toBe(-1);
    expect(() => ev(bin('/', lit('int', 1), lit('int', 0)))).toThrow(EvalFault);
    expect(() => ev(bin('*', lit('int', 2 ** 52), lit('int', 4)))).toThrow(/overflow/);
    expect(ev(bin('+', lit('length', 4, 'px'), lit('length', 8, 'px')))).toEqual({ $t: 'length', value: 12, unit: 'px' });
    expect(() => ev(bin('+', lit('length', 4, 'px'), lit('length', 8, '%')))).toThrow(EvalFault);
    expect(ev(bin('*', lit('duration', 100), lit('float', 1.5)))).toEqual({ $t: 'duration', ms: 150 });
    expect(ev(bin('+', lit('string', 'a'), lit('string', 'b')))).toBe('ab');
  });
  it('comparison, equality, short-circuit', () => {
    expect(ev(bin('==', lit('int', 1), lit('float', 1.0)))).toBe(true);
    expect(ev(bin('==', { k: 'rec', fields: { a: lit('int', 1) } }, { k: 'rec', fields: { a: lit('int', 1) } }))).toBe(true);
    expect(ev(bin('<', lit('string', 'a'), lit('string', 'b')))).toBe(true);
    expect(ev(bin('&&', lit('bool', false), { k: 'idx', obj: { k: 'list', items: [] }, index: lit('int', 3) }))).toBe(false);
    expect(ev(bin('??', lit('none', null), lit('int', 2)))).toBe(2);
    expect(() => ev(bin('&&', lit('int', 1), lit('bool', true)))).toThrow(EvalFault); // no truthiness
  });
  it('member/index access', () => {
    expect(ev({ k: 'get', obj: lit('none', null), key: 'a', opt: true })).toBe(null);
    expect(() => ev({ k: 'get', obj: lit('none', null), key: 'a' })).toThrow(/WR1003/);
    expect(ev({ k: 'idx', obj: lit('string', 'a😀'), index: lit('int', 1) })).toBe('😀');
    expect(() => ev({ k: 'idx', obj: { k: 'list', items: [] }, index: lit('int', 0) })).toThrow(/WR1003/);
    expect(ev({ k: 'idx', obj: { k: 'rec', fields: {} }, index: lit('string', 'x') })).toBe(null);
    expect(ev({ k: 'str', parts: ['n=', lit('int', 3), ' ', lit('bool', true)] })).toBe('n=3 true');
  });
  it('determinism of format_number does not depend on Intl', () => {
    const I = globalThis.Intl;
    try {
      (globalThis as { Intl?: unknown }).Intl = undefined;
      expect(formatNumber(1234567.891, 'decimal', 'KRW', 'en')).toBe('1,234,567.891');
    } finally {
      (globalThis as { Intl?: unknown }).Intl = I;
    }
  });
});
