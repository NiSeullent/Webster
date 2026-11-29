/**
 * Expression evaluator (wir.md §5, language.md §8.5/§11.2, runtime.md §5).
 *
 * Pure and total from the caller's point of view: faults throw `EvalFault`, which callers convert into the
 * language fallback (E-8) or a statement abort (E-9). Every evaluation step is counted against the per-pass budget
 * (R-5.6). Reads of variables and ambients are reported to the active dependency collector (render.ts memo).
 */
import type { WirAsset, WirDocument, WirExpr } from '@webster/wir';
import { callBuiltin, checkList, checkString, compareCodePoints, type BuiltinContext } from './builtins.js';
import type { Theme } from './design.js';
import { EvalFault } from './diagnostics.js';
import {
  codePoints,
  duration,
  isAngle,
  isDuration,
  isLength,
  isList,
  isRecord,
  isTagged,
  length,
  setField,
  strValue,
  valueEquals,
  type Value,
  type ValueRecord,
} from './values.js';

/** Lexical locals: loop variables, loop indices, action parameters. */
export interface LocalFrame {
  readonly name: string;
  readonly value: Value;
  readonly next: LocalFrame | null;
}

export function bindLocal(frame: LocalFrame | null, name: string, value: Value): LocalFrame {
  return { name, value, next: frame };
}

export function lookupLocal(frame: LocalFrame | null, name: string): { found: boolean; value: Value } {
  for (let f = frame; f; f = f.next) if (f.name === name) return { found: true, value: f.value };
  return { found: false, value: null };
}

/** Evaluation environment. */
export interface Env {
  readonly pageId: string;
  readonly locals: LocalFrame | null;
  /** Evaluated params of the enclosing user component instance. */
  readonly props: ValueRecord | null;
  /** Identity of the enclosing user component instance (`<pageId>|<path>`), for `comp` state. */
  readonly compKey: string | null;
  /** `$event` (handlers only). */
  readonly event?: Value;
  /** `$result` (statements after an invoke). */
  readonly result?: Value;
}

/** Access to state (render reads committed state; handlers read the transaction overlay). */
export interface StateAccess {
  readSite(name: string): Value;
  readPage(pageId: string, name: string): Value;
  readComp(compKey: string, name: string): Value;
  /** Uncontrolled component values and builtin component state. */
  readUi?(key: string): Value | undefined;
}

/** Per-evaluation context shared by all expressions of one render pass or handler segment. */
export interface EvalContext extends BuiltinContext {
  doc: WirDocument;
  state: StateAccess;
  theme(pageId: string): Theme;
  viewer(): ValueRecord;
  site(pageId: string): ValueRecord;
  consts: ReadonlyMap<string, Value>;
  assets: ReadonlyMap<string, Value>;
  /** Step budget: called once per evaluated expression node. Throws WR1100 when exhausted. */
  step(): void;
  /** Dependency tracking hook (render only). */
  track?(dep: string, value: Value): void;
  /** Version of host-provided social data (render memo dependency). */
  socialVersion?(): number;
}

const fault = (code: 'WR1001' | 'WR1002' | 'WR1003' | 'WR1101', msg: string): never => {
  throw new EvalFault(code, msg);
};

const MAX_INT = Number.MAX_SAFE_INTEGER;

function intCheck(n: number, a: number, b: number): number {
  if (Number.isInteger(a) && Number.isInteger(b) && Number.isInteger(n) && Math.abs(n) > MAX_INT) fault('WR1002', 'integer overflow');
  if (!Number.isFinite(n)) fault('WR1002', 'non-finite result');
  return n;
}

function arith(op: '+' | '-' | '*' | '/' | '%', l: Value, r: Value): Value {
  if (typeof l === 'number' && typeof r === 'number') {
    switch (op) {
      case '+':
        return intCheck(l + r, l, r);
      case '-':
        return intCheck(l - r, l, r);
      case '*':
        return intCheck(l * r, l, r);
      case '/':
        if (r === 0) return fault('WR1002', 'division by zero');
        return intCheck(l / r, 0.5, 0.5);
      case '%':
        if (r === 0) return fault('WR1002', 'modulo by zero');
        return l % r;
    }
  }
  if (op === '+' && typeof l === 'string' && typeof r === 'string') return checkString(l + r);
  if (isLength(l) && isLength(r) && (op === '+' || op === '-')) {
    if (unitOf(l.unit) !== unitOf(r.unit)) return fault('WR1001', 'length units differ');
    return length(op === '+' ? l.value + r.value : l.value - r.value, l.unit);
  }
  if (isDuration(l) && isDuration(r) && (op === '+' || op === '-')) return duration(op === '+' ? l.ms + r.ms : l.ms - r.ms);
  if (isAngle(l) && isAngle(r) && (op === '+' || op === '-')) return { $t: 'angle', deg: op === '+' ? l.deg + r.deg : l.deg - r.deg };
  if (op === '*' || op === '/') {
    if (isLength(l) && typeof r === 'number') {
      if (op === '/' && r === 0) return fault('WR1002', 'division by zero');
      return length(op === '*' ? l.value * r : l.value / r, l.unit);
    }
    if (op === '*' && typeof l === 'number' && isLength(r)) return length(l * r.value, r.unit);
    if (isDuration(l) && typeof r === 'number') {
      if (op === '/' && r === 0) return fault('WR1002', 'division by zero');
      return duration(Math.round(op === '*' ? l.ms * r : l.ms / r));
    }
    if (op === '*' && typeof l === 'number' && isDuration(r)) return duration(Math.round(l * r.ms));
  }
  return fault('WR1001', `operator ${op} not defined for operands`);
}

function unitOf(u: string): string {
  return u === 'svh' ? 'vh' : u;
}

function compare(op: '<' | '<=' | '>' | '>=', l: Value, r: Value): boolean {
  let c: number;
  if (typeof l === 'number' && typeof r === 'number') c = l < r ? -1 : l > r ? 1 : 0;
  else if (typeof l === 'string' && typeof r === 'string') c = compareCodePoints(l, r);
  else if (isLength(l) && isLength(r) && unitOf(l.unit) === unitOf(r.unit)) c = Math.sign(l.value - r.value);
  else if (isDuration(l) && isDuration(r)) c = Math.sign(l.ms - r.ms);
  else if (isAngle(l) && isAngle(r)) c = Math.sign(l.deg - r.deg);
  else return fault('WR1001', `operator ${op} not defined for operands`);
  switch (op) {
    case '<':
      return c < 0;
    case '<=':
      return c <= 0;
    case '>':
      return c > 0;
    default:
      return c >= 0;
  }
}

/** Build the AssetValue map of a document (W-5: local `a<N>` ids resolve through `preview:<path>`). */
export function buildAssets(doc: WirDocument): Map<string, Value> {
  const out = new Map<string, Value>();
  for (const a of doc.assets) out.set(a.id, assetValue(a));
  return out;
}

export function assetValue(a: WirAsset): Value {
  const ref = a.id.startsWith('ast_') ? a.id : `preview:${a.path}`;
  const v: Record<string, Value> = { $t: 'asset', ref, kind: a.kind } as never;
  if (a.width !== undefined) v.width = a.width;
  if (a.height !== undefined) v.height = a.height;
  if (a.mime !== undefined) v.mime = a.mime;
  if (a.alt !== undefined) v.alt = a.alt;
  if (a.placeholder !== undefined) v.placeholder = a.placeholder;
  if (a.dominant !== undefined) v.dominant = a.dominant;
  if (a.durationMs !== undefined) v.durationMs = a.durationMs;
  return Object.freeze(v) as unknown as Value;
}

/** Evaluate an expression. */
export function evaluate(e: WirExpr, env: Env, ctx: EvalContext): Value {
  ctx.step();
  switch (e.k) {
    case 'lit':
      switch (e.t) {
        case 'length':
          return length(e.v, e.unit);
        case 'duration':
          return duration(e.v);
        case 'angle':
          return { $t: 'angle', deg: e.v };
        case 'color':
          return { $t: 'color', hex: e.v };
        default:
          return e.v;
      }
    case 'var':
      return readVar(e.scope, e.name, env, ctx);
    case 'event':
      if (env.event === undefined) return fault('WR1001', '$event outside a handler');
      return env.event;
    case 'result':
      return env.result === undefined ? null : env.result;
    case 'viewer': {
      const v = ctx.viewer();
      ctx.track?.('$viewer', v);
      return v;
    }
    case 'siteinfo': {
      const v = ctx.site(env.pageId);
      ctx.track?.('$site', v);
      return v;
    }
    case 'tok': {
      const theme = ctx.theme(env.pageId);
      ctx.track?.(`$theme`, theme as unknown as Value);
      const v = theme.get(`${e.cat}.${e.name}`);
      return v === undefined ? fault('WR1001', 'unknown token') : (v as Value);
    }
    case 'asset': {
      const v = ctx.assets.get(e.id);
      return v === undefined ? fault('WR1001', 'unknown asset') : v;
    }
    case 'get': {
      const o = evaluate(e.obj, env, ctx);
      if (o === null) return e.opt ? null : fault('WR1003', 'member access on none');
      if (isRecord(o) || (isTagged(o) && e.key !== '$t')) {
        const r = o as ValueRecord;
        return Object.prototype.hasOwnProperty.call(r, e.key) ? r[e.key]! : null;
      }
      return fault('WR1001', 'member access on a non-record');
    }
    case 'idx': {
      const o = evaluate(e.obj, env, ctx);
      const i = evaluate(e.index, env, ctx);
      if (isList(o)) {
        if (typeof i !== 'number' || !Number.isInteger(i)) return fault('WR1001', 'list index must be an int');
        if (i < 0 || i >= o.length) return fault('WR1003', 'index out of range');
        return o[i]!;
      }
      if (typeof o === 'string') {
        if (typeof i !== 'number' || !Number.isInteger(i)) return fault('WR1001', 'string index must be an int');
        const cps = codePoints(o);
        if (i < 0 || i >= cps.length) return fault('WR1003', 'index out of range');
        return cps[i]!;
      }
      if (isRecord(o)) {
        if (typeof i !== 'string') return fault('WR1001', 'map key must be a string');
        return Object.prototype.hasOwnProperty.call(o, i) ? o[i]! : null;
      }
      if (o === null) return fault('WR1003', 'index on none');
      return fault('WR1001', 'index on a non-indexable value');
    }
    case 'un': {
      const x = evaluate(e.x, env, ctx);
      if (e.op === '!') return typeof x === 'boolean' ? !x : fault('WR1001', '! expects bool');
      if (typeof x === 'number') return x === 0 ? 0 : -x;
      if (isLength(x)) return length(-x.value, x.unit);
      if (isDuration(x)) return duration(-x.ms);
      if (isAngle(x)) return { $t: 'angle', deg: -x.deg };
      return fault('WR1001', 'negation of a non-number');
    }
    case 'bin': {
      switch (e.op) {
        case '&&': {
          const l = evaluate(e.l, env, ctx);
          if (typeof l !== 'boolean') return fault('WR1001', '&& expects bool');
          if (!l) return false;
          const r = evaluate(e.r, env, ctx);
          return typeof r === 'boolean' ? r : fault('WR1001', '&& expects bool');
        }
        case '||': {
          const l = evaluate(e.l, env, ctx);
          if (typeof l !== 'boolean') return fault('WR1001', '|| expects bool');
          if (l) return true;
          const r = evaluate(e.r, env, ctx);
          return typeof r === 'boolean' ? r : fault('WR1001', '|| expects bool');
        }
        case '??': {
          const l = evaluate(e.l, env, ctx);
          return l !== null ? l : evaluate(e.r, env, ctx);
        }
        default:
          break;
      }
      const l = evaluate(e.l, env, ctx);
      const r = evaluate(e.r, env, ctx);
      switch (e.op) {
        case '==':
          return valueEquals(l, r);
        case '!=':
          return !valueEquals(l, r);
        case '<':
        case '<=':
        case '>':
        case '>=':
          return compare(e.op, l, r);
        default:
          return arith(e.op, l, r);
      }
    }
    case 'cond': {
      const t = evaluate(e.test, env, ctx);
      if (typeof t !== 'boolean') return fault('WR1001', 'condition must be bool');
      return evaluate(t ? e.then : e.else, env, ctx);
    }
    case 'list': {
      checkList(e.items);
      return e.items.map((x) => evaluate(x, env, ctx));
    }
    case 'rec': {
      const out: Record<string, Value> = {};
      for (const [k, x] of Object.entries(e.fields)) setField(out, k, evaluate(x, env, ctx));
      return out;
    }
    case 'str': {
      let s = '';
      for (const p of e.parts) {
        if (typeof p === 'string') s += p;
        else {
          const t = strValue(evaluate(p, env, ctx));
          if (t === undefined) return fault('WR1001', 'value is not printable');
          s += t;
        }
        if (s.length > 262_144) checkString(s);
      }
      return s;
    }
    case 'call': {
      const args = e.args.map((a) => evaluate(a, env, ctx));
      return callBuiltin(e.fn, args, ctx);
    }
    default: {
      const never: never = e;
      return fault('WR1001', `unknown expression kind ${JSON.stringify((never as { k?: string }).k)}`);
    }
  }
}

export function readVar(scope: string, name: string, env: Env, ctx: EvalContext): Value {
  let v: Value;
  switch (scope) {
    case 'const': {
      v = ctx.consts.has(name) ? ctx.consts.get(name)! : fault('WR1001', 'unknown const');
      return v; // constants never change: no dependency
    }
    case 'site':
      v = ctx.state.readSite(name);
      ctx.track?.(`site:${name}`, v);
      return v;
    case 'page':
      v = ctx.state.readPage(env.pageId, name);
      ctx.track?.(`page:${name}`, v);
      return v;
    case 'comp':
      if (env.compKey === null) return fault('WR1001', 'component state outside a component');
      v = ctx.state.readComp(env.compKey, name);
      ctx.track?.(`comp:${name}`, v);
      return v;
    case 'prop': {
      if (!env.props) return fault('WR1001', 'prop outside a component');
      v = Object.prototype.hasOwnProperty.call(env.props, name) ? env.props[name]! : null;
      ctx.track?.(`prop:${name}`, v);
      return v;
    }
    case 'local': {
      const r = lookupLocal(env.locals, name);
      if (!r.found) return fault('WR1001', 'unknown local');
      ctx.track?.(`local:${name}`, r.value);
      return r.value;
    }
    default:
      return fault('WR1001', 'unknown scope');
  }
}

/** Re-read a tracked dependency in a (new) environment; used by the render memo. */
export function readDep(dep: string, env: Env, ctx: EvalContext): Value | typeof MISSING {
  const i = dep.indexOf(':');
  if (dep[0] === '$') {
    if (dep === '$viewer') return ctx.viewer();
    if (dep === '$site') return ctx.site(env.pageId);
    if (dep === '$theme') return ctx.theme(env.pageId) as unknown as Value;
    if (dep === '$now') return ctx.now();
    if (dep === '$social') return ctx.socialVersion?.() ?? 0;
    return MISSING;
  }
  const scope = dep.slice(0, i);
  const name = dep.slice(i + 1);
  switch (scope) {
    case 'site':
      return ctx.state.readSite(name);
    case 'page':
      return ctx.state.readPage(env.pageId, name);
    case 'comp':
      return env.compKey === null ? MISSING : ctx.state.readComp(env.compKey, name);
    case 'prop':
      return env.props && Object.prototype.hasOwnProperty.call(env.props, name) ? env.props[name]! : env.props ? null : MISSING;
    case 'local': {
      const r = lookupLocal(env.locals, name);
      return r.found ? r.value : MISSING;
    }
    case 'ui': {
      const u = ctx.state.readUi?.(name);
      return u === undefined ? null : u;
    }
    default:
      return MISSING;
  }
}

export const MISSING: unique symbol = Symbol('missing');
