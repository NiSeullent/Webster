/**
 * Runtime value model.
 *
 * Values are immutable plain JSON-like data, encoded exactly like host.ts `RenderValue` so they can be handed to
 * renderers without conversion:
 *
 *   none -> null; bool; int/float -> number; string/url/enum -> string; list -> array; record/map -> plain object;
 *   color/length/duration/asset -> tagged objects ({ $t }); angle -> { $t: 'angle', deg } internally (rendered as a
 *   number of degrees, host.ts has no angle encoding).
 *
 * Because values are never mutated, reference equality implies structural equality; the reactive memo (render.ts)
 * relies on this.
 */
import type { AssetValue, ColorValue, DurationValue, LengthValue, RenderValue } from '@webster/wir';

export interface AngleValue {
  readonly $t: 'angle';
  readonly deg: number;
}

export type Tagged = ColorValue | LengthValue | DurationValue | AssetValue | AngleValue;
export interface ValueRecord {
  readonly [key: string]: Value;
}
export type Value = null | boolean | number | string | readonly Value[] | ValueRecord | Tagged;

export function isTagged(v: unknown): v is Tagged {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { $t?: unknown }).$t === 'string';
}
/**
 * Sets an own field. Keys come from WIR and data (JSON.parse makes "__proto__" an own key); a plain assignment of
 * "__proto__" would instead replace the record's prototype and lose the field (A10 S3-19).
 */
export function setField<T>(o: Record<string, T>, k: string, v: T): void {
  if (k === '__proto__') Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
  else o[k] = v;
}

export function isRecord(v: unknown): v is ValueRecord {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && (v as { $t?: unknown }).$t === undefined;
}
export function isList(v: unknown): v is readonly Value[] {
  return Array.isArray(v);
}
export function isColor(v: unknown): v is ColorValue {
  return isTagged(v) && v.$t === 'color';
}
export function isLength(v: unknown): v is LengthValue {
  return isTagged(v) && v.$t === 'length';
}
export function isDuration(v: unknown): v is DurationValue {
  return isTagged(v) && v.$t === 'duration';
}
export function isAngle(v: unknown): v is AngleValue {
  return isTagged(v) && v.$t === 'angle';
}
export function isAsset(v: unknown): v is AssetValue {
  return isTagged(v) && v.$t === 'asset';
}

export const COLOR_HEX_RE = /^#[0-9A-F]{8}$/;

export function color(hex: string, token?: string): ColorValue {
  return token ? { $t: 'color', hex, token } : { $t: 'color', hex };
}
export function length(value: number, unit: LengthValue['unit'], token?: string): LengthValue {
  const u = (unit as string) === 'svh' ? 'vh' : unit; // ADR-0102: svh is a synonym of vh
  return token ? { $t: 'length', value, unit: u, token } : { $t: 'length', value, unit: u };
}
export function duration(ms: number, token?: string): DurationValue {
  return token ? { $t: 'duration', ms, token } : { $t: 'duration', ms };
}

/** Structural equality (language.md §8.5 `==`): int/float compare numerically, records/lists deep, tags by payload. */
export function valueEquals(a: Value | undefined, b: Value | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!valueEquals(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ta = (a as { $t?: string }).$t;
  const tb = (b as { $t?: string }).$t;
  if (ta !== tb) return false;
  if (ta !== undefined) {
    switch (ta) {
      case 'color':
        return (a as ColorValue).hex === (b as ColorValue).hex;
      case 'length':
        return (a as LengthValue).value === (b as LengthValue).value && normUnit((a as LengthValue).unit) === normUnit((b as LengthValue).unit);
      case 'duration':
        return (a as DurationValue).ms === (b as DurationValue).ms;
      case 'angle':
        return (a as AngleValue).deg === (b as AngleValue).deg;
      case 'asset':
        return (a as AssetValue).ref === (b as AssetValue).ref;
      default:
        return false;
    }
  }
  const ra = a as ValueRecord;
  const rb = b as ValueRecord;
  const ka = Object.keys(ra);
  const kb = Object.keys(rb);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(rb, k)) return false;
    if (!valueEquals(ra[k], rb[k])) return false;
  }
  return true;
}

function normUnit(u: string): string {
  return u === 'svh' ? 'vh' : u;
}

/** Shortest round-trip number text (ECMAScript Number::toString), `-0` -> `0`. */
export function numberText(n: number): string {
  if (Object.is(n, -0)) return '0';
  return String(n);
}

/** Canonical text form `str()` (language.md §10.2). Returns undefined for non-printable values. */
export function strValue(v: Value): string | undefined {
  if (v === null) return '';
  switch (typeof v) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      return numberText(v);
    case 'string':
      return v;
    default:
      break;
  }
  if (isColor(v)) return v.hex.endsWith('FF') ? v.hex.slice(0, 7) : v.hex;
  if (isLength(v)) return numberText(v.value) + v.unit;
  if (isDuration(v)) return `${numberText(v.ms)}ms`;
  if (isAngle(v)) return `${numberText(v.deg)}deg`;
  return undefined;
}

/** Strip debug `token` markers so canonical keys do not depend on whether a value came from a token. */
export function stripTokens(v: Value): Value {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(stripTokens);
  if (isTagged(v)) {
    if ('token' in v && (v as { token?: string }).token !== undefined) {
      const { token: _t, ...rest } = v as Tagged & { token?: string };
      return rest as Tagged;
    }
    return v;
  }
  const out: Record<string, Value> = {};
  for (const [k, x] of Object.entries(v)) setField(out, k, stripTokens(x));
  return out;
}

/** Canonical JSON (sorted keys, no whitespace) of a value, used for `for` keys (runtime.md §4.2). */
export function canonicalJson(v: Value): string {
  const w = (x: Value): string => {
    if (x === null) return 'null';
    if (typeof x === 'number') return numberText(x);
    if (typeof x === 'string' || typeof x === 'boolean') return JSON.stringify(x);
    if (Array.isArray(x)) return `[${x.map(w).join(',')}]`;
    const o = x as Record<string, Value>;
    const keys = Object.keys(o)
      .filter((k) => k !== 'token' || !isTagged(x))
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${w(o[k]!)}`).join(',')}}`;
  };
  return w(v);
}

/** Convert a runtime value to the RenderValue encoding (angles become degrees). */
export function toRenderValue(v: Value): RenderValue {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    let changed = false;
    const out = v.map((x) => {
      const r = toRenderValue(x);
      if (r !== x) changed = true;
      return r;
    });
    return changed ? out : (v as readonly RenderValue[]);
  }
  if (isAngle(v)) return v.deg;
  if (isTagged(v)) return v as RenderValue;
  let changed = false;
  const out: Record<string, RenderValue> = {};
  for (const [k, x] of Object.entries(v)) {
    const r = toRenderValue(x);
    if (r !== x) changed = true;
    setField(out, k, r);
  }
  return changed ? out : (v as RenderValue);
}

/**
 * Convert untrusted JSON (host results, event payloads, snapshots) into a Value: drops non-finite numbers,
 * `undefined`, functions and record keys starting with `$` unless they form a well-formed tagged value.
 */
export function fromJson(v: unknown, depth = 0): Value {
  if (depth > 64) return null;
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case 'boolean':
    case 'string':
      return v;
    case 'number':
      return Number.isFinite(v) ? v : null;
    case 'object':
      break;
    default:
      return null;
  }
  if (Array.isArray(v)) return v.map((x) => fromJson(x, depth + 1));
  const o = v as Record<string, unknown>;
  if (typeof o.$t === 'string') {
    switch (o.$t) {
      case 'color':
        return typeof o.hex === 'string' && COLOR_HEX_RE.test(o.hex) ? color(o.hex) : null;
      case 'length':
        return typeof o.value === 'number' && Number.isFinite(o.value) && typeof o.unit === 'string' && ['px', '%', 'vw', 'vh', 'svh', 'fr', 'em'].includes(o.unit)
          ? length(o.value, o.unit as LengthValue['unit'])
          : null;
      case 'duration':
        return typeof o.ms === 'number' && Number.isFinite(o.ms) ? duration(o.ms) : null;
      case 'angle':
        return typeof o.deg === 'number' && Number.isFinite(o.deg) ? { $t: 'angle', deg: o.deg } : null;
      default:
        return null;
    }
  }
  const out: Record<string, Value> = {};
  for (const [k, x] of Object.entries(o)) {
    if (k.startsWith('$') || x === undefined) continue;
    setField(out, k, fromJson(x, depth + 1));
  }
  return out;
}

/** Number of Unicode code points. */
export function codePointLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

export function codePoints(s: string): string[] {
  return Array.from(s);
}

/** Byte length of a string in UTF-8 (used for the 1 MiB string budget). */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

export function typeName(v: Value): string {
  if (v === null) return 'none';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if (typeof v === 'string') return 'string';
  if (Array.isArray(v)) return 'list';
  if (isTagged(v)) return v.$t;
  return 'record';
}
