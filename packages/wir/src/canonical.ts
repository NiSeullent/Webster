/**
 * Canonical JSON (wir.md §9.1): RFC 8785 (JCS) compatible for every value WIR permits.
 *  - object keys sorted by UTF-16 code units (Array.prototype.sort default order);
 *  - no insignificant whitespace;
 *  - strings escaped as by JSON.stringify (ECMAScript), which is what JCS mandates;
 *  - numbers in ECMAScript Number::toString form; -0 is written as 0;
 *    NaN/Infinity are rejected;
 *  - `undefined` object members are omitted; `undefined`, functions, symbols,
 *    bigint and non-plain objects anywhere else are rejected.
 */
import { utf8Encode } from './sha256.js';
import { sha256Hex } from './sha256.js';

export class CanonicalJsonError extends Error {
  constructor(
    message: string,
    public readonly path: string,
  ) {
    super(`${message} at ${path || '/'}`);
    this.name = 'CanonicalJsonError';
  }
}

function esc(seg: string): string {
  return seg.replace(/~/g, '~0').replace(/\//g, '~1');
}

function write(v: unknown, path: string, out: string[], depth: number, maxDepth: number): void {
  if (depth > maxDepth) throw new CanonicalJsonError(`nesting deeper than ${maxDepth}`, path);
  if (v === null) {
    out.push('null');
    return;
  }
  switch (typeof v) {
    case 'boolean':
      out.push(v ? 'true' : 'false');
      return;
    case 'number':
      if (!Number.isFinite(v)) throw new CanonicalJsonError('non-finite number', path);
      out.push(Object.is(v, -0) ? '0' : String(v));
      return;
    case 'string':
      out.push(JSON.stringify(v));
      return;
    case 'object': {
      if (Array.isArray(v)) {
        out.push('[');
        for (let i = 0; i < v.length; i++) {
          if (i) out.push(',');
          const item = v[i];
          if (item === undefined) throw new CanonicalJsonError('undefined array element', `${path}/${i}`);
          write(item, `${path}/${i}`, out, depth + 1, maxDepth);
        }
        out.push(']');
        return;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) {
        throw new CanonicalJsonError('non-plain object', path);
      }
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
      out.push('{');
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i]!;
        if (i) out.push(',');
        out.push(JSON.stringify(k), ':');
        write(obj[k], `${path}/${esc(k)}`, out, depth + 1, maxDepth);
      }
      out.push('}');
      return;
    }
    default:
      throw new CanonicalJsonError(`unsupported value of type ${typeof v}`, path);
  }
}

/** Serialize to canonical JSON text. */
export function canonicalStringify(value: unknown, opts: { maxDepth?: number } = {}): string {
  const out: string[] = [];
  write(value, '', out, 0, opts.maxDepth ?? 512);
  return out.join('');
}

/** Canonical JSON as UTF-8 bytes. */
export function canonicalBytes(value: unknown, opts: { maxDepth?: number } = {}): Uint8Array {
  return utf8Encode(canonicalStringify(value, opts));
}

/** sha256 hex of the canonical JSON encoding of `value` (used for manifest.contentHash). */
export function canonicalHash(value: unknown): string {
  return sha256Hex(canonicalBytes(value));
}
