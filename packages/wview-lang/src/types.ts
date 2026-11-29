/**
 * Webster View static types (language.md §8): representation, assignability, least upper bound, printing and
 * conversion to WIR types.
 */
import { parseType as parseSpecType, type TypeNode } from '@webster/components';
import type { WirType } from '@webster/wir';

export type PrimName =
  | 'bool'
  | 'int'
  | 'float'
  | 'string'
  | 'color'
  | 'length'
  | 'duration'
  | 'angle'
  | 'url'
  | 'image'
  | 'video'
  | 'audio'
  | 'asset'
  | 'shadow'
  | 'textstyle'
  | 'element'
  | 'none';

export const PRIM_NAMES: ReadonlySet<string> = new Set<PrimName>([
  'bool', 'int', 'float', 'string', 'color', 'length', 'duration', 'angle', 'url', 'image', 'video', 'audio', 'asset',
  'shadow', 'textstyle', 'none',
]);

export type Type =
  | { k: 'prim'; name: PrimName }
  | { k: 'list'; of: Type }
  | { k: 'map'; of: Type }
  | { k: 'record'; fields: Record<string, Type> }
  | { k: 'opt'; of: Type }
  | { k: 'union'; members: Type[] }
  | { k: 'lit'; value: string }
  /** Type alias: `name` is the project-unique WIR name, `display` the source name. */
  | { k: 'alias'; name: string; display: string; target: Type }
  | { k: 'unknown' };

const primCache = new Map<PrimName, Type>();
export function prim(name: PrimName): Type {
  let t = primCache.get(name);
  if (!t) {
    t = { k: 'prim', name };
    primCache.set(name, t);
  }
  return t;
}
export const T_BOOL = prim('bool');
export const T_INT = prim('int');
export const T_FLOAT = prim('float');
export const T_STRING = prim('string');
export const T_COLOR = prim('color');
export const T_LENGTH = prim('length');
export const T_DURATION = prim('duration');
export const T_ANGLE = prim('angle');
export const T_URL = prim('url');
export const T_IMAGE = prim('image');
export const T_ASSET = prim('asset');
export const T_NONE = prim('none');
export const T_ELEMENT = prim('element');
export const T_SHADOW = prim('shadow');
export const T_TEXTSTYLE = prim('textstyle');
export const T_UNKNOWN: Type = { k: 'unknown' };

export function list(of: Type): Type {
  return { k: 'list', of };
}
export function map(of: Type): Type {
  return { k: 'map', of };
}
export function record(fields: Record<string, Type>): Type {
  return { k: 'record', fields: Object.assign(fieldMap<Type>(), fields) };
}

/**
 * A map keyed by user-chosen names (record fields, map keys). It has no prototype, so `constructor`, `toString` or
 * `__proto__` are ordinary keys: with `{}` they were found in Object.prototype (false WV3023 duplicates, WV0001 for
 * `r.constructor`) and `__proto__` was silently dropped (A10 S3-19).
 */
export function fieldMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}
export function lit(value: string): Type {
  return { k: 'lit', value };
}
/** `T?` (normalises `T??` to `T?`, `none?` to `none`). */
export function opt(of: Type): Type {
  const s = strip(of);
  if (s.k === 'opt' || (s.k === 'prim' && s.name === 'none') || s.k === 'unknown') return of;
  return { k: 'opt', of };
}
export function union(members: Type[]): Type {
  const flat: Type[] = [];
  for (const m of members) {
    const s = strip(m);
    if (s.k === 'union') flat.push(...s.members);
    else flat.push(m);
  }
  const uniq: Type[] = [];
  for (const m of flat) if (!uniq.some((u) => typeEquals(u, m))) uniq.push(m);
  return uniq.length === 1 ? uniq[0]! : { k: 'union', members: uniq };
}

/** Remove alias wrappers (top level). */
export function strip(t: Type): Type {
  let x = t;
  let guard = 0;
  while (x.k === 'alias' && guard++ < 64) x = x.target;
  return x;
}

export function isUnknown(t: Type): boolean {
  return strip(t).k === 'unknown';
}

export function isPrim(t: Type, ...names: PrimName[]): boolean {
  const s = strip(t);
  return s.k === 'prim' && names.includes(s.name);
}

export function isOptional(t: Type): boolean {
  const s = strip(t);
  if (s.k === 'opt') return true;
  if (s.k === 'prim' && s.name === 'none') return true;
  return false;
}

/** The non-optional part of a type. */
export function nonOpt(t: Type): Type {
  const s = strip(t);
  return s.k === 'opt' ? s.of : t;
}

export function typeEquals(a: Type, b: Type): boolean {
  const x = strip(a);
  const y = strip(b);
  if (x.k !== y.k) return false;
  switch (x.k) {
    case 'prim':
      return x.name === (y as typeof x).name;
    case 'list':
    case 'map':
    case 'opt':
      return typeEquals(x.of, (y as typeof x).of);
    case 'lit':
      return x.value === (y as typeof x).value;
    case 'record': {
      const yf = (y as typeof x).fields;
      const ka = Object.keys(x.fields);
      const kb = Object.keys(yf);
      return ka.length === kb.length && ka.every((k) => k in yf && typeEquals(x.fields[k]!, yf[k]!));
    }
    case 'union': {
      const ym = (y as typeof x).members;
      return x.members.length === ym.length && x.members.every((m) => ym.some((n) => typeEquals(m, n)));
    }
    case 'unknown':
      return true;
    case 'alias':
      return false;
  }
}

/** String-literal members of a type (through aliases, optionals and unions). */
export function literalMembers(t: Type): string[] {
  const s = strip(t);
  if (s.k === 'lit') return [s.value];
  if (s.k === 'opt') return literalMembers(s.of);
  if (s.k === 'union') return s.members.flatMap(literalMembers);
  return [];
}

/** Does the type (through optional/union) contain the given primitive? */
export function containsPrim(t: Type, name: PrimName): boolean {
  const s = strip(t);
  if (s.k === 'prim') return s.name === name;
  if (s.k === 'opt') return containsPrim(s.of, name);
  if (s.k === 'union') return s.members.some((m) => containsPrim(m, name));
  return false;
}

const MEDIA = new Set(['image', 'video', 'audio']);

export interface AssignOpts {
  /** The source expression is the literal `0` (L-17). */
  zeroLiteral?: boolean;
  /** The source is a constant string with this value (rule 7, url). */
  constString?: string;
  /** Predicate for rule 7 (allowed URL). */
  isUrl?: (s: string) => boolean;
}

/** §8.4 assignability `S → T`. `unknown` is assignable both ways (error recovery). */
export function assignable(s0: Type, t0: Type, o: AssignOpts = {}): boolean {
  const s = strip(s0);
  const t = strip(t0);
  if (s.k === 'unknown' || t.k === 'unknown') return true;
  if (s.k === 'union') return s.members.every((m) => assignable(m, t, o));
  if (t.k === 'opt') {
    if (s.k === 'prim' && s.name === 'none') return true;
    if (s.k === 'opt') return assignable(s.of, t.of, o);
    return assignable(s, t.of, o);
  }
  if (s.k === 'opt') return false;
  if (t.k === 'union') return t.members.some((m) => assignable(s, m, o));
  if (s.k === 'prim' && s.name === 'none') return t.k === 'prim' && t.name === 'none';
  if (t.k === 'lit') return s.k === 'lit' && s.value === t.value;
  if (s.k === 'lit') {
    if (t.k === 'prim' && t.name === 'string') return true;
    if (t.k === 'prim' && t.name === 'url' && o.constString !== undefined && o.isUrl) return o.isUrl(o.constString);
    return false;
  }
  if (s.k === 'prim' && t.k === 'prim') {
    if (s.name === t.name) return true;
    if (s.name === 'int' && t.name === 'float') return true;
    if (MEDIA.has(s.name) && t.name === 'asset') return true;
    if (o.zeroLiteral && s.name === 'int' && (t.name === 'length' || t.name === 'duration' || t.name === 'angle')) return true;
    if (s.name === 'string' && t.name === 'url' && o.constString !== undefined && o.isUrl) return o.isUrl(o.constString);
    return false;
  }
  if (s.k === 'list' && t.k === 'list') return assignable(s.of, t.of);
  if (s.k === 'map' && t.k === 'map') return assignable(s.of, t.of);
  if (s.k === 'record' && t.k === 'record') {
    for (const [f, ft] of Object.entries(t.fields)) {
      const sf = s.fields[f];
      if (!sf) {
        if (!isOptional(ft)) return false;
        continue;
      }
      if (!assignable(sf, ft)) return false;
    }
    return true;
  }
  if (s.k === 'record' && t.k === 'map') return Object.values(s.fields).every((f) => assignable(f, t.of));
  return false;
}

/** §8.2 Y-6 least upper bound; undefined when the types do not unify. */
export function lub(a: Type, b: Type): Type | undefined {
  const x = strip(a);
  const y = strip(b);
  if (x.k === 'unknown') return b;
  if (y.k === 'unknown') return a;
  if (typeEquals(a, b)) return a.k === 'alias' ? a : b.k === 'alias' ? b : a;
  if (x.k === 'prim' && x.name === 'none') return opt(b);
  if (y.k === 'prim' && y.name === 'none') return opt(a);
  if (x.k === 'opt' || y.k === 'opt') {
    const r = lub(nonOpt(a), nonOpt(b));
    return r ? opt(r) : undefined;
  }
  if (x.k === 'prim' && y.k === 'prim') {
    if ((x.name === 'int' && y.name === 'float') || (x.name === 'float' && y.name === 'int')) return T_FLOAT;
    if (MEDIA.has(x.name) && MEDIA.has(y.name)) return T_ASSET;
    if ((MEDIA.has(x.name) && y.name === 'asset') || (x.name === 'asset' && MEDIA.has(y.name))) return T_ASSET;
    return undefined;
  }
  if (x.k === 'lit' && y.k === 'lit') return T_STRING;
  if ((x.k === 'lit' && y.k === 'prim' && y.name === 'string') || (y.k === 'lit' && x.k === 'prim' && x.name === 'string')) return T_STRING;
  if (x.k === 'list' && y.k === 'list') {
    const r = lub(x.of, y.of);
    return r ? list(r) : undefined;
  }
  if (x.k === 'map' && y.k === 'map') {
    const r = lub(x.of, y.of);
    return r ? map(r) : undefined;
  }
  if (x.k === 'record' && y.k === 'record') {
    const ka = Object.keys(x.fields);
    const kb = Object.keys(y.fields);
    const all = [...new Set([...ka, ...kb])];
    const fields = fieldMap<Type>();
    for (const k of all) {
      const fa = x.fields[k];
      const fb = y.fields[k];
      if (fa && fb) {
        const r = lub(fa, fb);
        if (!r) return undefined;
        fields[k] = r;
      } else {
        // a field missing on one side unifies with `none`
        const f = (fa ?? fb)!;
        fields[k] = opt(f);
      }
    }
    return record(fields);
  }
  if (x.k === 'union' || y.k === 'union') {
    if (assignable(a, b)) return b;
    if (assignable(b, a)) return a;
  }
  return undefined;
}

/** L-23 printable types. */
export function isPrintable(t: Type): boolean {
  const s = strip(t);
  switch (s.k) {
    case 'unknown':
    case 'lit':
      return true;
    case 'prim':
      return ['bool', 'int', 'float', 'string', 'url', 'color', 'length', 'duration', 'angle', 'none'].includes(s.name);
    case 'opt':
      return isPrintable(s.of);
    case 'union':
      return s.members.every(isPrintable);
    default:
      return false;
  }
}

export function isNumeric(t: Type): boolean {
  return isPrim(t, 'int', 'float');
}

/** Webster View syntax of a type. `structural` expands aliases (used for @webster/components checks). */
export function typeToString(t: Type, structural = false, depth = 0): string {
  if (depth > 12) return '…';
  switch (t.k) {
    case 'prim':
      return t.name === 'element' ? 'Element' : t.name;
    case 'list':
      return `list<${typeToString(t.of, structural, depth + 1)}>`;
    case 'map':
      return `map<${typeToString(t.of, structural, depth + 1)}>`;
    case 'record': {
      const fs = Object.entries(t.fields).map(([k, v]) => `${k}: ${typeToString(v, structural, depth + 1)}`);
      return fs.length ? `{ ${fs.join(', ')} }` : '{}';
    }
    case 'opt': {
      const inner = typeToString(t.of, structural, depth + 1);
      return strip(t.of).k === 'union' ? `(${inner})?` : `${inner}?`;
    }
    case 'union':
      return t.members.map((m) => typeToString(m, structural, depth + 1)).join(' | ');
    case 'lit':
      return JSON.stringify(t.value);
    case 'alias':
      return structural ? typeToString(t.target, true, depth + 1) : t.display;
    case 'unknown':
      return 'unknown';
  }
}

/** Convert to a WIR type (aliases become refs). */
export function toWirType(t: Type): WirType {
  switch (t.k) {
    case 'prim':
      return { t: t.name };
    case 'list':
      return { t: 'list', of: toWirType(t.of) };
    case 'map':
      return { t: 'map', of: toWirType(t.of) };
    case 'record': {
      const fields: Record<string, WirType> = {};
      for (const [k, v] of Object.entries(t.fields)) fields[k] = toWirType(v);
      return { t: 'record', fields };
    }
    case 'opt':
      return { t: 'optional', of: toWirType(t.of) };
    case 'union':
      return { t: 'union', members: t.members.map(toWirType) };
    case 'lit':
      return { t: 'literal', value: t.value };
    case 'alias':
      return { t: 'ref', name: t.name };
    case 'unknown':
      return { t: 'none' };
  }
}

/** Visit alias names referenced by a type (for emitting `types`). */
export function aliasNames(t: Type, out: Set<string>, seen = new Set<Type>()): void {
  if (seen.has(t)) return;
  seen.add(t);
  switch (t.k) {
    case 'alias':
      if (!out.has(t.name)) {
        out.add(t.name);
        aliasNames(t.target, out, seen);
      }
      return;
    case 'list':
    case 'map':
    case 'opt':
      aliasNames(t.of, out, seen);
      return;
    case 'record':
      for (const f of Object.values(t.fields)) aliasNames(f, out, seen);
      return;
    case 'union':
      for (const m of t.members) aliasNames(m, out, seen);
      return;
    default:
      return;
  }
}

function fromNode(n: TypeNode): Type {
  switch (n.kind) {
    case 'name':
      if (n.name === 'Element') return T_ELEMENT;
      if (n.name === 'unknown') return T_UNKNOWN;
      if (PRIM_NAMES.has(n.name)) return prim(n.name as PrimName);
      return T_UNKNOWN;
    case 'generic':
      return n.name === 'list' ? list(fromNode(n.arg)) : map(fromNode(n.arg));
    case 'record': {
      const f = fieldMap<Type>();
      for (const [k, v] of Object.entries(n.fields)) f[k] = fromNode(v);
      return record(f);
    }
    case 'optional':
      return opt(fromNode(n.inner));
    case 'literal':
      return lit(n.value);
    case 'union':
      return union(n.members.map(fromNode));
  }
}

const specCache = new Map<string, Type>();
/** Type from a `@webster/components` spec string (prop types, event payloads). */
export function specType(s: string): Type {
  let t = specCache.get(s);
  if (!t) {
    try {
      t = fromNode(parseSpecType(s));
    } catch {
      t = T_UNKNOWN;
    }
    specCache.set(s, t);
  }
  return t;
}

/** Field types of `textstyle` (§8.3). */
export const TEXTSTYLE_FIELDS: Record<string, Type> = {
  family: T_STRING,
  size: T_LENGTH,
  weight: T_INT,
  line: T_FLOAT,
  tracking: T_LENGTH,
  italic: T_BOOL,
};
/** One shadow layer (§8.3). */
export const SHADOW_LAYER: Type = record({ x: T_LENGTH, y: T_LENGTH, blur: T_LENGTH, spread: T_LENGTH, color: T_COLOR });

export const VIEWER_TYPE: Type = record({
  signedIn: T_BOOL,
  isOwner: T_BOOL,
  following: T_BOOL,
  followedBy: T_BOOL,
  friends: T_BOOL,
  locale: T_STRING,
  colorScheme: union([lit('light'), lit('dark')]),
  reducedMotion: T_BOOL,
});

export const SITEINFO_TYPE: Type = record({
  kind: union(['profile', 'story', 'portfolio', 'business', 'page'].map(lit)),
  mode: union(['feed', 'standalone', 'preview', 'embed'].map(lit)),
  pageIndex: T_INT,
  pageCount: T_INT,
});

export function resultType(data: Type | undefined): Type {
  return record({ ok: T_BOOL, data: data ? opt(data) : T_NONE, code: opt(T_STRING), message: opt(T_STRING) });
}
