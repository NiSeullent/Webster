/**
 * Compile-time evaluation of constant WIR expressions (language.md §9.7). Used for site members, page options,
 * Form ids, static key checks, constant conditions and static prop values. The result MUST equal runtime evaluation;
 * whenever a value cannot be computed exactly the evaluator returns `undefined`.
 */
import type { WirExpr } from '@webster/wir';

export type CVal =
  | { t: 'none' }
  | { t: 'bool'; v: boolean }
  | { t: 'int'; v: number }
  | { t: 'float'; v: number }
  | { t: 'string'; v: string }
  | { t: 'url'; v: string }
  | { t: 'enum'; v: string }
  | { t: 'color'; v: string }
  | { t: 'length'; v: number; unit: string }
  | { t: 'duration'; v: number }
  | { t: 'angle'; v: number }
  | { t: 'list'; items: CVal[] }
  | { t: 'record'; fields: Record<string, CVal> }
  | { t: 'asset'; id: string }
  | { t: 'token'; cat: string; name: string };

export interface EvalEnv {
  consts: (name: string) => CVal | undefined;
  locals?: Map<string, CVal>;
}

const NONE: CVal = { t: 'none' };

function num(v: CVal | undefined): number | undefined {
  return v && (v.t === 'int' || v.t === 'float') ? v.v : undefined;
}
function strv(v: CVal | undefined): string | undefined {
  return v && (v.t === 'string' || v.t === 'url' || v.t === 'enum') ? v.v : undefined;
}
function mkNum(n: number, isInt: boolean): CVal | undefined {
  if (!Number.isFinite(n)) return undefined;
  if (isInt) {
    if (!Number.isSafeInteger(n)) return undefined;
    return { t: 'int', v: n };
  }
  return { t: 'float', v: n === 0 ? 0 : n };
}

/** §10.2 canonical text form. */
export function strOf(v: CVal): string | undefined {
  switch (v.t) {
    case 'none':
      return '';
    case 'bool':
      return v.v ? 'true' : 'false';
    case 'int':
    case 'float':
      return String(v.v);
    case 'string':
    case 'url':
    case 'enum':
      return v.v;
    case 'color':
      return v.v.endsWith('FF') ? v.v.slice(0, 7) : v.v;
    case 'length':
      return `${v.v}${v.unit}`;
    case 'duration':
      return `${v.v}ms`;
    case 'angle':
      return `${v.v}deg`;
    default:
      return undefined;
  }
}

export function cvalEquals(a: CVal, b: CVal): boolean {
  if ((a.t === 'int' || a.t === 'float') && (b.t === 'int' || b.t === 'float')) return a.v === b.v;
  if ((a.t === 'string' || a.t === 'enum' || a.t === 'url') && (b.t === 'string' || b.t === 'enum' || b.t === 'url')) return a.v === b.v;
  if (a.t !== b.t) return false;
  switch (a.t) {
    case 'none':
      return true;
    case 'bool':
    case 'color':
    case 'duration':
    case 'angle':
      return a.v === (b as typeof a).v;
    case 'length':
      return a.v === (b as typeof a).v && a.unit === (b as typeof a).unit;
    case 'list': {
      const bi = (b as typeof a).items;
      return a.items.length === bi.length && a.items.every((x, i) => cvalEquals(x, bi[i]!));
    }
    case 'record': {
      const bf = (b as typeof a).fields;
      const ka = Object.keys(a.fields).filter((k) => a.fields[k]!.t !== 'none');
      const kb = Object.keys(bf).filter((k) => bf[k]!.t !== 'none');
      return ka.length === kb.length && ka.every((k) => bf[k] !== undefined && cvalEquals(a.fields[k]!, bf[k]!));
    }
    case 'asset':
      return a.id === (b as typeof a).id;
    case 'token':
      return a.cat === (b as typeof a).cat && a.name === (b as typeof a).name;
    default:
      return false;
  }
}

/** Canonical JSON-ish key text for duplicate detection. */
export function cvalKey(v: CVal): string {
  switch (v.t) {
    case 'list':
      return `[${v.items.map(cvalKey).join(',')}]`;
    case 'record':
      return `{${Object.keys(v.fields)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + cvalKey(v.fields[k]!))
        .join(',')}}`;
    case 'int':
    case 'float':
      return String(v.v);
    case 'string':
    case 'enum':
    case 'url':
      return JSON.stringify(v.v);
    case 'none':
      return 'null';
    default:
      return JSON.stringify(v);
  }
}

function cmp(a: CVal, b: CVal): number | undefined {
  const x = num(a);
  const y = num(b);
  if (x !== undefined && y !== undefined) return x < y ? -1 : x > y ? 1 : 0;
  const s = strv(a);
  const t = strv(b);
  if (s !== undefined && t !== undefined) {
    const ca = [...s].map((c) => c.codePointAt(0)!);
    const cb = [...t].map((c) => c.codePointAt(0)!);
    for (let i = 0; i < Math.min(ca.length, cb.length); i++) if (ca[i] !== cb[i]) return ca[i]! < cb[i]! ? -1 : 1;
    return ca.length - cb.length;
  }
  if (a.t === b.t && (a.t === 'duration' || a.t === 'angle')) return a.v - (b as typeof a).v;
  if (a.t === 'length' && b.t === 'length' && a.unit === b.unit) return a.v - b.v;
  return undefined;
}

function roundHalfAway(x: number): number {
  return x < 0 ? -Math.round(-x) : Math.round(x);
}

export function evalWir(e: WirExpr, env: EvalEnv, depth = 0): CVal | undefined {
  if (depth > 200) return undefined;
  const ev = (x: WirExpr) => evalWir(x, env, depth + 1);
  switch (e.k) {
    case 'lit':
      switch (e.t) {
        case 'none':
          return NONE;
        case 'bool':
          return { t: 'bool', v: e.v };
        case 'int':
          return { t: 'int', v: e.v };
        case 'float':
          return { t: 'float', v: e.v };
        case 'string':
          return { t: 'string', v: e.v };
        case 'url':
          return { t: 'url', v: e.v };
        case 'enum':
          return { t: 'enum', v: e.v };
        case 'color':
          return { t: 'color', v: e.v };
        case 'length':
          return { t: 'length', v: e.v, unit: e.unit };
        case 'duration':
          return { t: 'duration', v: e.v };
        case 'angle':
          return { t: 'angle', v: e.v };
      }
      return undefined;
    case 'var':
      if (e.scope === 'const') return env.consts(e.name);
      if (e.scope === 'local') return env.locals?.get(e.name);
      return undefined;
    case 'tok':
      return { t: 'token', cat: e.cat, name: e.name };
    case 'asset':
      return { t: 'asset', id: e.id };
    case 'list': {
      const items: CVal[] = [];
      for (const x of e.items) {
        const v = ev(x);
        if (!v) return undefined;
        items.push(v);
      }
      return { t: 'list', items };
    }
    case 'rec': {
      const fields = Object.create(null) as Record<string, CVal>; // user keys (`constructor`, `__proto__`) are data
      for (const [k, x] of Object.entries(e.fields)) {
        const v = ev(x);
        if (!v) return undefined;
        fields[k] = v;
      }
      return { t: 'record', fields };
    }
    case 'str': {
      let s = '';
      for (const p of e.parts) {
        if (typeof p === 'string') s += p;
        else {
          const v = ev(p);
          const t = v && strOf(v);
          if (t === undefined) return undefined;
          s += t;
        }
      }
      return { t: 'string', v: s };
    }
    case 'get': {
      const o = ev(e.obj);
      if (!o) return undefined;
      if (o.t === 'none') return e.opt ? NONE : undefined;
      if (o.t === 'record') return o.fields[e.key] ?? NONE;
      return undefined;
    }
    case 'idx': {
      const o = ev(e.obj);
      const i = e.index && ev(e.index);
      if (!o || !i) return undefined;
      if (o.t === 'list' && i.t === 'int') {
        const k = i.v < 0 ? undefined : o.items[i.v];
        return k;
      }
      if (o.t === 'record' && (i.t === 'string' || i.t === 'enum')) return o.fields[i.v] ?? NONE;
      if (o.t === 'string' && i.t === 'int') {
        const cps = [...o.v];
        const c = cps[i.v];
        return c === undefined ? undefined : { t: 'string', v: c };
      }
      return undefined;
    }
    case 'un': {
      const x = ev(e.x);
      if (!x) return undefined;
      if (e.op === '!') return x.t === 'bool' ? { t: 'bool', v: !x.v } : undefined;
      if (x.t === 'int') return mkNum(-x.v, true);
      if (x.t === 'float') return mkNum(-x.v, false);
      if (x.t === 'length') return { t: 'length', v: -x.v, unit: x.unit };
      if (x.t === 'duration') return { t: 'duration', v: -x.v };
      if (x.t === 'angle') return { t: 'angle', v: -x.v };
      return undefined;
    }
    case 'cond': {
      const c = ev(e.test);
      if (!c || c.t !== 'bool') return undefined;
      return c.v ? ev(e.then) : ev(e.else);
    }
    case 'bin':
      return evalBin(e.op, e.l, e.r, ev);
    case 'call':
      return evalCall(e.fn, e.args, ev);
    default:
      return undefined;
  }
}

function evalBin(op: string, l: WirExpr, r: WirExpr, ev: (x: WirExpr) => CVal | undefined): CVal | undefined {
  if (op === '&&' || op === '||') {
    const a = ev(l);
    if (!a || a.t !== 'bool') return undefined;
    if (op === '&&' && !a.v) return a;
    if (op === '||' && a.v) return a;
    const b = ev(r);
    return b && b.t === 'bool' ? b : undefined;
  }
  if (op === '??') {
    const a = ev(l);
    if (!a) return undefined;
    return a.t === 'none' ? ev(r) : a;
  }
  const a = ev(l);
  const b = ev(r);
  if (!a || !b) return undefined;
  if (op === '==' || op === '!=') {
    if (a.t === 'token' || b.t === 'token') return undefined;
    const eq = cvalEquals(a, b);
    return { t: 'bool', v: op === '==' ? eq : !eq };
  }
  if (op === '<' || op === '<=' || op === '>' || op === '>=') {
    const c = cmp(a, b);
    if (c === undefined) return undefined;
    return { t: 'bool', v: op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0 };
  }
  const x = num(a);
  const y = num(b);
  if (x !== undefined && y !== undefined) {
    const bothInt = a.t === 'int' && b.t === 'int';
    switch (op) {
      case '+':
        return mkNum(x + y, bothInt);
      case '-':
        return mkNum(x - y, bothInt);
      case '*':
        return mkNum(x * y, bothInt);
      case '/':
        return y === 0 ? undefined : mkNum(x / y, false);
      case '%':
        return y === 0 ? undefined : mkNum(x % y, bothInt);
    }
    return undefined;
  }
  if (op === '+' && a.t === 'string' && b.t === 'string') return { t: 'string', v: a.v + b.v };
  if (a.t === 'length' && b.t === 'length' && a.unit === b.unit && (op === '+' || op === '-')) return { t: 'length', v: op === '+' ? a.v + b.v : a.v - b.v, unit: a.unit };
  if (a.t === 'duration' && b.t === 'duration' && (op === '+' || op === '-')) return { t: 'duration', v: op === '+' ? a.v + b.v : a.v - b.v };
  if (a.t === 'length' && y !== undefined && (op === '*' || op === '/')) return y === 0 && op === '/' ? undefined : { t: 'length', v: op === '*' ? a.v * y : a.v / y, unit: a.unit };
  if (b.t === 'length' && x !== undefined && op === '*') return { t: 'length', v: b.v * x, unit: b.unit };
  return undefined;
}

function evalCall(fn: string, argsW: WirExpr[], ev: (x: WirExpr) => CVal | undefined): CVal | undefined {
  if (fn === 'now' || fn === 'today' || fn === 'format_date' || fn === 'format_number') return undefined;
  const args: CVal[] = [];
  for (const a of argsW) {
    const v = ev(a);
    if (!v) return undefined;
    args.push(v);
  }
  const [a0, a1, a2] = args;
  const s0 = strv(a0);
  switch (fn) {
    case 'len':
      if (s0 !== undefined) return { t: 'int', v: [...s0].length };
      if (a0?.t === 'list') return { t: 'int', v: a0.items.length };
      if (a0?.t === 'record') return { t: 'int', v: Object.keys(a0.fields).length };
      return undefined;
    case 'upper':
      return s0 !== undefined ? { t: 'string', v: s0.toUpperCase() } : undefined;
    case 'lower':
      return s0 !== undefined ? { t: 'string', v: s0.toLowerCase() } : undefined;
    case 'trim':
      return s0 !== undefined ? { t: 'string', v: s0.trim() } : undefined;
    case 'str':
      return a0 ? (strOf(a0) !== undefined ? { t: 'string', v: strOf(a0)! } : undefined) : undefined;
    case 'concat':
      if (args.every((x) => strv(x) !== undefined)) return { t: 'string', v: args.map((x) => strv(x)!).join('') };
      if (args.every((x) => x.t === 'list')) return { t: 'list', items: args.flatMap((x) => (x as { items: CVal[] }).items) };
      return undefined;
    case 'join':
      if (a0?.t === 'list' && a0.items.every((x) => strv(x) !== undefined)) return { t: 'string', v: a0.items.map((x) => strv(x)!).join(strv(a1) ?? '') };
      return undefined;
    case 'contains':
      if (s0 !== undefined && strv(a1) !== undefined) return { t: 'bool', v: s0.includes(strv(a1)!) };
      if (a0?.t === 'list' && a1) return { t: 'bool', v: a0.items.some((x) => cvalEquals(x, a1)) };
      return undefined;
    case 'starts_with':
      return s0 !== undefined && strv(a1) !== undefined ? { t: 'bool', v: s0.startsWith(strv(a1)!) } : undefined;
    case 'ends_with':
      return s0 !== undefined && strv(a1) !== undefined ? { t: 'bool', v: s0.endsWith(strv(a1)!) } : undefined;
    case 'abs': {
      const n = num(a0);
      return n === undefined ? undefined : mkNum(Math.abs(n), a0!.t === 'int');
    }
    case 'floor':
    case 'ceil': {
      const n = num(a0);
      return n === undefined ? undefined : mkNum(fn === 'floor' ? Math.floor(n) : Math.ceil(n), true);
    }
    case 'round': {
      const n = num(a0);
      if (n === undefined) return undefined;
      if (a1 === undefined) return mkNum(roundHalfAway(n), true);
      const d = num(a1);
      if (d === undefined) return undefined;
      const f = 10 ** d;
      return mkNum(roundHalfAway(n * f) / f, false);
    }
    case 'min':
    case 'max': {
      const xs = args.length === 1 && a0?.t === 'list' ? a0.items : args;
      if (!xs.length) return NONE;
      const ns = xs.map(num);
      if (ns.some((x) => x === undefined)) return undefined;
      const allInt = xs.every((x) => x.t === 'int');
      const v = fn === 'min' ? Math.min(...(ns as number[])) : Math.max(...(ns as number[]));
      return mkNum(v, allInt);
    }
    case 'clamp': {
      const [x, lo, hi] = [num(a0), num(a1), num(a2)];
      if (x === undefined || lo === undefined || hi === undefined) return undefined;
      return mkNum(Math.min(Math.max(x, lo), hi), args.every((v) => v.t === 'int'));
    }
    case 'first':
      return a0?.t === 'list' ? (a0.items[0] ?? NONE) : undefined;
    case 'last':
      return a0?.t === 'list' ? (a0.items[a0.items.length - 1] ?? NONE) : undefined;
    case 'is_none':
      return a0 ? { t: 'bool', v: a0.t === 'none' } : undefined;
    case 'if_none':
      return a0 ? (a0.t === 'none' ? a1 : a0) : undefined;
    case 'reverse':
      if (s0 !== undefined) return { t: 'string', v: [...s0].reverse().join('') };
      if (a0?.t === 'list') return { t: 'list', items: [...a0.items].reverse() };
      return undefined;
    case 'px': {
      const n = num(a0);
      return n === undefined ? undefined : { t: 'length', v: n, unit: 'px' };
    }
    case 'range': {
      const ns = args.map(num);
      if (ns.some((x) => x === undefined)) return undefined;
      const [start, end, step] = ns.length === 1 ? [0, ns[0]!, 1] : [ns[0]!, ns[1]!, ns[2] ?? 1];
      if (step === 0) return undefined;
      const items: CVal[] = [];
      for (let i = start; step > 0 ? i < end : i > end; i += step) {
        items.push({ t: 'int', v: i });
        if (items.length > 10_000) return undefined;
      }
      return { t: 'list', items };
    }
    default:
      return undefined;
  }
}
