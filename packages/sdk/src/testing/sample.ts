/**
 * Minimal valid instances of OpenAPI component schemas, generated from docs/api/openapi.yaml.
 * `await createSampler()` → `sample('Cart', { item_count: 2 })`. Nullable members are null, optional members are
 * omitted, enums take their first value, ids are deterministic. test/sample.test.ts validates every schema's sample.
 */
import { readFileSync } from 'node:fs';
import type { Schema, Schemas } from '../client.js';
import { fakeId } from './fixtures.js';
import { defaultSpecPath } from './spec-path.js';

type AnySchema = Record<string, unknown>;

const PATTERN_SAMPLES: Record<string, string> = {
  '^[a-z][a-z0-9_]{1,31}$': 'sample',
  '^[A-Za-z0-9_-]{8,64}$': 'sample_client_id',
  '^([01][0-9]|2[0-3]):[0-5][0-9]$': '09:00',
  '^([01][0-9]|2[0-4]):[0-5][0-9]$': '18:00',
  '^[0-9]+$': '1',
  '^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}/){0,8}[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}\\.(wview|wcomp|wdesign|wtemplate)$': 'main.wview',
  '^[A-Za-z0-9_./-]+$': 'img/sample.png',
  '^\\+?[0-9 ()-]{6,20}$': '+82 10 0000 0000',
  '^[0-9]+\\.[0-9]+\\.[0-9]+$': '1.0.0',
  '^[A-Z][A-Za-z0-9_]{0,63}$': 'Sample',
  '^[a-z0-9_](?:[a-z0-9_.]{1,28})[a-z0-9_]$': 'jane',
  '^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$': 'home',
  '^[A-Za-z_][A-Za-z0-9_]{0,63}$': 'home',
  '^[0-9a-f]{64}$': 'a'.repeat(64),
  '^[A-Z]{3}$': 'KRW',
  '^[0-9]+\\.[0-9]+$': '1.0',
  '^W[VR][0-9]{4}$': 'WV0001',
  '^[a-zA-Z][a-zA-Z0-9_-]{0,63}$': 'contact',
  '^#[0-9A-Fa-f]{6}$': '#000000',
  '^[0-9A-Za-z]{7,12}$': 'Ab3dE5g',
  '^[A-Z]{2}$': 'KR',
  '^[A-Za-z0-9_-][A-Za-z0-9_./-]{0,99}$': 'sample',
  '^wst_[A-Za-z0-9_-]{43,}$': `wst_${'A'.repeat(43)}`,
  '^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$': fakeId('sit_', 1),
};

export type Sampler = <N extends keyof Schemas & string>(name: N, overrides?: DeepPartial<Schema<N>>) => Schema<N>;
export type DeepPartial<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

function isPlain(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

export function deepMerge<T>(base: T, over: unknown): T {
  if (!isPlain(base) || !isPlain(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in out ? deepMerge(out[k], v) : v;
  return out as T;
}

export function createSampler(specPath = defaultSpecPath(), parse?: (s: string) => unknown): Promise<Sampler> {
  return (async () => {
    const p = parse ?? (await import('yaml')).parse;
    const doc = p(readFileSync(specPath, 'utf8')) as AnySchema;
    const schemas = (doc.components as AnySchema).schemas as Record<string, AnySchema>;

    const resolve = (s: AnySchema): AnySchema => {
      let cur = s;
      for (let i = 0; i < 20 && typeof cur?.$ref === 'string'; i++) {
        cur = schemas[(cur.$ref as string).split('/').pop()!]!;
      }
      return cur;
    };

    const gen = (raw: AnySchema, depth: number): unknown => {
      const s = resolve(raw);
      if (!s || depth > 25) return null;
      if ('const' in s) return s.const;
      if (Array.isArray(s.enum)) return s.enum.find((x) => x !== null) ?? s.enum[0];
      if (Array.isArray(s.allOf)) {
        let acc: unknown = {};
        for (const part of s.allOf as AnySchema[]) {
          const v = gen(part, depth + 1);
          acc = isPlain(acc) && isPlain(v) ? { ...acc, ...v } : v;
        }
        return Object.keys(s).some((k) => k === 'type' || k === 'properties') ? deepMerge(acc, gen({ ...s, allOf: undefined }, depth + 1)) : acc;
      }
      const branches = (s.anyOf ?? s.oneOf) as AnySchema[] | undefined;
      if (branches) {
        const nul = branches.find((b) => resolve(b)?.type === 'null');
        return nul ? null : gen(branches[0]!, depth + 1);
      }
      let type = s.type as string | string[] | undefined;
      if (Array.isArray(type)) type = type.includes('null') ? 'null' : type[0];
      if (!type) type = s.properties ? 'object' : s.items ? 'array' : 'string';
      switch (type) {
        case 'null':
          return null;
        case 'boolean':
          return false;
        case 'integer':
        case 'number': {
          if (typeof s.minimum === 'number') return s.minimum;
          if (typeof s.exclusiveMinimum === 'number') return type === 'integer' ? Math.floor(s.exclusiveMinimum) + 1 : s.exclusiveMinimum + 0.5;
          return 0;
        }
        case 'array': {
          const n = typeof s.minItems === 'number' ? s.minItems : 0;
          return Array.from({ length: n }, (_, i) => {
            const v = gen((s.items as AnySchema) ?? {}, depth + 1);
            return typeof v === 'string' && s.uniqueItems ? `${v}${i || ''}` : v;
          });
        }
        case 'object': {
          const out: Record<string, unknown> = {};
          const props = (s.properties ?? {}) as Record<string, AnySchema>;
          for (const k of (s.required as string[] | undefined) ?? []) out[k] = props[k] ? gen(props[k]!, depth + 1) : 'x';
          const minProps = typeof s.minProperties === 'number' ? s.minProperties : 0;
          for (const k of Object.keys(props)) {
            if (Object.keys(out).length >= minProps) break;
            if (!(k in out)) out[k] = gen(props[k]!, depth + 1);
          }
          return out;
        }
        default: {
          if (typeof s.pattern === 'string') {
            const id = /^\^([a-z]{3}_)\[0-9A-HJKMNP-TV-Z\]\{26\}\$$/.exec(s.pattern);
            if (id) return fakeId(id[1]!, 1);
            const known = PATTERN_SAMPLES[s.pattern];
            if (known !== undefined) return known;
          }
          switch (s.format) {
            case 'date-time':
              return '2026-11-29T09:00:00.000Z';
            case 'date':
              return '2026-11-29';
            case 'uri':
              return 'https://webster.app/';
            case 'email':
              return 'jane@example.com';
          }
          const min = typeof s.minLength === 'number' ? s.minLength : 0;
          return min > 0 ? 'x'.repeat(min) : '';
        }
      }
    };

    const sampler = (name: string, overrides?: unknown) => {
      const s = schemas[name];
      if (!s) throw new Error(`unknown schema ${name}`);
      return deepMerge(gen(s, 0), overrides);
    };
    return sampler as Sampler;
  })();
}
