/**
 * Builtin functions (language.md §10, `BUILTINS` in packages/wir/src/builtins.ts). Every builtin is pure and
 * deterministic. Faults throw EvalFault (runtime.md R-5.3); the caller applies the language fallback.
 */
import { RUNTIME_LIMITS, type BuiltinName } from '@webster/wir';
import { EvalFault } from './diagnostics.js';
import { formatDate, formatNumber, parseIsoDate, roundHalfAway, todayText, type DateStyle, type FormatLang, type NumberStyle } from './format.js';
import {
  codePointLength,
  codePoints,
  color,
  isColor,
  isList,
  isRecord,
  length,
  strValue,
  utf8Length,
  valueEquals,
  type Value,
  type ValueRecord,
} from './values.js';

export interface BuiltinContext {
  lang: FormatLang;
  timeZone: string;
  /** `now()` sample for the current render pass / handler segment (R-5.5). */
  now(): number;
}

const fault = (code: 'WR1001' | 'WR1002' | 'WR1003' | 'WR1101', msg: string): never => {
  throw new EvalFault(code, msg);
};

export function checkString(s: string): string {
  if (s.length > RUNTIME_LIMITS.maxStringLength / 4 && utf8Length(s) > RUNTIME_LIMITS.maxStringLength) fault('WR1101', 'string exceeds 1 MiB');
  return s;
}
export function checkList<T>(xs: readonly T[]): readonly T[] {
  if (xs.length > RUNTIME_LIMITS.maxListLength) fault('WR1101', `list exceeds ${RUNTIME_LIMITS.maxListLength} elements`);
  return xs;
}

const num = (v: Value, fn: string): number => (typeof v === 'number' ? v : fault('WR1001', `${fn}: expected a number`));
const str = (v: Value, fn: string): string => (typeof v === 'string' ? v : fault('WR1001', `${fn}: expected a string`));
const list = (v: Value, fn: string): readonly Value[] => (isList(v) ? v : fault('WR1001', `${fn}: expected a list`));
const rec = (v: Value, fn: string): ValueRecord => (isRecord(v) ? v : fault('WR1001', `${fn}: expected a record`));
const int = (v: Value, fn: string): number => {
  const n = num(v, fn);
  return Number.isInteger(n) ? n : fault('WR1001', `${fn}: expected an int`);
};

/** Unicode White_Space (not the ECMAScript trim set, which includes U+FEFF and omits U+0085). */
const WS = '[\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000]';
const TRIM_RE = new RegExp(`^${WS}+|${WS}+$`, 'g');

/** Compare strings by Unicode code point (not UTF-16 code unit). */
export function compareCodePoints(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; ) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(i)!;
    if (ca !== cb) return ca < cb ? -1 : 1;
    i += ca > 0xffff ? 2 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

function compareSortable(a: Value, b: Value, fn: string): number {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'string' && typeof b === 'string') return compareCodePoints(a, b);
  return fault('WR1001', `${fn}: values are not comparable`);
}

function sliceIndices(len: number, start: number, end: number | null): [number, number] {
  const norm = (i: number): number => (i < 0 ? Math.max(0, len + i) : Math.min(len, i));
  const s = norm(start);
  const e = end === null ? len : norm(end);
  return [s, Math.max(s, e)];
}

function field(r: Value, f: string, fn: string): Value {
  const o = rec(r, fn);
  return Object.prototype.hasOwnProperty.call(o, f) ? o[f]! : null;
}

function minMax(args: Value[], fn: 'min' | 'max'): Value {
  let xs: readonly Value[];
  if (args.length === 1 && isList(args[0]!)) {
    xs = args[0] as readonly Value[];
    if (xs.length === 0) return null;
  } else xs = args;
  let best = num(xs[0]!, fn);
  for (let i = 1; i < xs.length; i++) {
    const v = num(xs[i]!, fn);
    if (fn === 'min' ? v < best : v > best) best = v;
  }
  return best;
}

function safeInt(n: number, fn: string): number {
  return Number.isSafeInteger(n) ? n : fault('WR1002', `${fn}: integer overflow`);
}

export function stableSort<T>(xs: readonly T[], cmp: (a: T, b: T) => number): T[] {
  return xs
    .map((v, i) => [v, i] as const)
    .sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1])
    .map((p) => p[0]);
}

const hex2 = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).toUpperCase().padStart(2, '0');

export function mixColors(a: string, b: string, t: number): string {
  const tt = Math.max(0, Math.min(1, t));
  let out = '#';
  for (let i = 1; i < 9; i += 2) {
    const ca = parseInt(a.slice(i, i + 2), 16);
    const cb = parseInt(b.slice(i, i + 2), 16);
    out += hex2(ca * (1 - tt) + cb * tt);
  }
  return out;
}

/** Evaluate a builtin. `args` are already evaluated (language.md E-1). */
export function callBuiltin(fn: BuiltinName, args: Value[], ctx: BuiltinContext): Value {
  const a0 = args[0] ?? null;
  const a1 = args[1] ?? null;
  const a2 = args[2] ?? null;
  switch (fn) {
    case 'len':
      if (typeof a0 === 'string') return codePointLength(a0);
      if (isList(a0)) return a0.length;
      if (isRecord(a0)) return Object.keys(a0).length;
      return fault('WR1001', 'len: expected string, list or map');
    case 'upper':
      return str(a0, fn).toUpperCase();
    case 'lower':
      return str(a0, fn).toLowerCase();
    case 'trim':
      return str(a0, fn).replace(TRIM_RE, '');
    case 'concat': {
      if (args.every((x) => typeof x === 'string')) return checkString((args as string[]).join(''));
      if (args.every(isList)) {
        let total = 0;
        for (const x of args) total += (x as readonly Value[]).length;
        if (total > RUNTIME_LIMITS.maxListLength) fault('WR1101', 'concat: list too long');
        return ([] as Value[]).concat(...(args as Value[][]));
      }
      return fault('WR1001', 'concat: mixed argument types');
    }
    case 'join': {
      const xs = list(a0, fn);
      const sep = args.length > 1 ? str(a1, fn) : '';
      return checkString(xs.map((x) => strValue(x) ?? fault('WR1001', 'join: non-printable element')).join(sep));
    }
    case 'split': {
      const s = str(a0, fn);
      const sep = str(a1, fn);
      return checkList(sep === '' ? codePoints(s) : s.split(sep));
    }
    case 'contains':
      if (typeof a0 === 'string') return a0.includes(str(a1, fn));
      if (isList(a0)) return a0.some((x) => valueEquals(x, a1));
      if (isRecord(a0)) return Object.prototype.hasOwnProperty.call(a0, str(a1, fn));
      return fault('WR1001', 'contains: expected string, list or map');
    case 'starts_with':
      return str(a0, fn).startsWith(str(a1, fn));
    case 'ends_with':
      return str(a0, fn).endsWith(str(a1, fn));
    case 'replace': {
      const s = str(a0, fn);
      const find = str(a1, fn);
      const w = str(a2, fn);
      if (find === '') return s;
      return checkString(s.split(find).join(w));
    }
    case 'slice': {
      const start = int(a1, fn);
      const end = args.length > 2 && a2 !== null ? int(a2, fn) : null;
      if (typeof a0 === 'string') {
        const cps = codePoints(a0);
        const [s, e] = sliceIndices(cps.length, start, end);
        return cps.slice(s, e).join('');
      }
      const xs = list(a0, fn);
      const [s, e] = sliceIndices(xs.length, start, end);
      return xs.slice(s, e);
    }
    case 'reverse':
      if (typeof a0 === 'string') return codePoints(a0).reverse().join('');
      return [...list(a0, fn)].reverse();
    case 'min':
    case 'max':
      return minMax(args, fn);
    case 'abs':
      return Math.abs(num(a0, fn));
    case 'round': {
      const x = num(a0, fn);
      if (args.length > 1) return roundHalfAway(x, int(a1, fn));
      return safeInt(roundHalfAway(x, 0), fn);
    }
    case 'floor':
      return safeInt(Math.floor(num(a0, fn)), fn);
    case 'ceil':
      return safeInt(Math.ceil(num(a0, fn)), fn);
    case 'clamp': {
      const x = num(a0, fn);
      const lo = num(a1, fn);
      const hi = num(a2, fn);
      return Math.min(Math.max(x, lo), hi);
    }
    case 'format_number': {
      const x = num(a0, fn);
      const style = (args.length > 1 ? str(a1, fn) : 'decimal') as NumberStyle;
      if (!['decimal', 'compact', 'percent', 'currency'].includes(style)) return fault('WR1001', 'format_number: unknown style');
      const cur = args.length > 2 ? str(a2, fn) : 'KRW';
      return formatNumber(x, style, cur, ctx.lang);
    }
    case 'format_date': {
      let t: number;
      if (typeof a0 === 'number') t = a0;
      else if (typeof a0 === 'string') t = parseIsoDate(a0) ?? fault('WR1001', 'format_date: not an ISO 8601 date-time');
      else return fault('WR1001', 'format_date: expected int or string');
      if (!Number.isFinite(t) || Math.abs(t) > 8.64e15) return fault('WR1001', 'format_date: time out of range');
      const style = (args.length > 1 ? str(a1, fn) : 'date') as DateStyle;
      if (!['date', 'time', 'datetime', 'month_day', 'relative', 'iso'].includes(style)) return fault('WR1001', 'format_date: unknown style');
      return formatDate(t, style, ctx.lang, ctx.timeZone, ctx.now());
    }
    case 'now':
      return ctx.now();
    case 'today':
      return todayText(ctx.now(), ctx.timeZone);
    case 'url': {
      const s = str(a0, fn);
      const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(s);
      const scheme = m?.[1]?.toLowerCase();
      if (!m || !['http', 'https', 'mailto', 'tel', 'webster'].includes(scheme!) || /[\s\u0000-\u001f\u007f]/.test(s) || s.length > 2048) {
        return fault('WR1001', 'url: invalid or disallowed URL');
      }
      if ((scheme === 'http' || scheme === 'https') && !/^https?:\/\/[^\s/?#@]+/i.test(s)) return fault('WR1001', 'url: invalid URL');
      return scheme + s.slice(m[1]!.length);
    }
    case 'rgba': {
      const r = num(a0, fn);
      const g = num(a1, fn);
      const b = num(a2, fn);
      const al = args.length > 3 ? num(args[3]!, fn) : 1;
      return color(`#${hex2(r)}${hex2(g)}${hex2(b)}${hex2(Math.max(0, Math.min(1, al)) * 255)}`);
    }
    case 'mix': {
      if (!isColor(a0) || !isColor(a1)) return fault('WR1001', 'mix: expected colors');
      return color(mixColors(a0.hex, a1.hex, num(a2, fn)));
    }
    case 'if_none':
      return a0 === null ? a1 : a0;
    case 'is_none':
      return a0 === null;
    case 'range': {
      let start = 0;
      let end: number;
      let step = 1;
      if (args.length === 1) end = int(a0, fn);
      else {
        start = int(a0, fn);
        end = int(a1, fn);
        if (args.length > 2) step = int(a2, fn);
      }
      if (step === 0) return fault('WR1002', 'range: step must not be 0');
      const n = Math.max(0, Math.ceil((end - start) / step));
      if (n > RUNTIME_LIMITS.maxListLength) return fault('WR1101', 'range: too many items');
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push(start + i * step);
      return out;
    }
    case 'keys':
      return Object.keys(rec(a0, fn)).sort();
    case 'values': {
      const o = rec(a0, fn);
      return Object.keys(o)
        .sort()
        .map((k) => o[k]!);
    }
    case 'count': {
      const xs = list(a0, fn);
      if (args.length === 1) return xs.filter((x) => x === true).length;
      const f = str(a1, fn);
      return xs.filter((x) => valueEquals(field(x, f, fn), a2)).length;
    }
    case 'sum': {
      const xs = list(a0, fn);
      let total = 0;
      if (args.length === 1) for (const x of xs) total += num(x, fn);
      else {
        const f = str(a1, fn);
        for (const x of xs) total += num(field(x, f, fn) ?? 0, fn);
      }
      if (Number.isInteger(total) && !Number.isSafeInteger(total)) return fault('WR1002', 'sum: integer overflow');
      return total;
    }
    case 'sort': {
      const xs = list(a0, fn);
      const desc = args.length > 1 && str(a1, fn) === 'desc';
      return stableSort(xs, (x, y) => (desc ? -1 : 1) * compareSortable(x, y, fn));
    }
    case 'sort_by': {
      const xs = list(a0, fn);
      const f = str(a1, fn);
      const desc = args.length > 2 && str(a2, fn) === 'desc';
      return stableSort(xs, (x, y) => {
        const fx = field(x, f, fn);
        const fy = field(y, f, fn);
        if (fx === null || fy === null) return fx === fy ? 0 : fx === null ? 1 : -1; // none sorts last
        return (desc ? -1 : 1) * compareSortable(fx, fy, fn);
      });
    }
    case 'filter_by': {
      const xs = list(a0, fn);
      const f = str(a1, fn);
      return xs.filter((x) => valueEquals(field(x, f, fn), a2));
    }
    case 'first': {
      const xs = list(a0, fn);
      return xs.length ? xs[0]! : null;
    }
    case 'last': {
      const xs = list(a0, fn);
      return xs.length ? xs[xs.length - 1]! : null;
    }
    case 'str': {
      const s = strValue(a0);
      return s === undefined ? fault('WR1001', 'str: value is not printable') : checkString(s);
    }
    case 'to_int': {
      if (typeof a0 === 'number') {
        const t = Math.trunc(a0);
        return Number.isSafeInteger(t) ? t : null;
      }
      const s = str(a0, fn);
      if (!/^[+-]?\d+$/.test(s)) return null;
      const n = Number(s);
      return Number.isSafeInteger(n) ? n : null;
    }
    case 'to_float': {
      if (typeof a0 === 'number') return a0;
      const s = str(a0, fn);
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
    case 'px':
      return length(num(a0, fn), 'px');
    default: {
      const never: never = fn;
      return fault('WR1001', `unknown builtin ${String(never)}`);
    }
  }
}
