import { describe, expect, it } from 'vitest';
import { BUILTINS } from '../src/builtins.js';
import { PLATFORM_ACTIONS, DESIGN_TOKEN_CATEGORIES } from '../src/host.js';
import { COMPILER_LIMITS, WIR_LIMITS } from '../src/limits.js';
import { wirSchema } from '../src/schema.js';
import { BUILTIN_NAMES, PLATFORM_ACTION_NAMES, TOKEN_CATEGORIES, WIR_BINARY_OPS } from '../src/types.js';
import * as index from '../src/index.js';

const defs = wirSchema.$defs as unknown as Record<string, { oneOf?: Array<{ properties?: Record<string, { enum?: string[] }> }> }>;

function enumOf(def: string, kind: string, prop: string): string[] | undefined {
  for (const alt of defs[def]!.oneOf ?? []) {
    const p = alt.properties ?? {};
    const k = (p.k ?? p.s) as unknown as { const?: string } | undefined;
    if (k?.const === kind) return p[prop]?.enum;
  }
  return undefined;
}

describe('contract consistency', () => {
  it('builtin table covers exactly BUILTIN_NAMES and the schema enum', () => {
    expect(Object.keys(BUILTINS).sort()).toEqual([...BUILTIN_NAMES].sort());
    expect(enumOf('Expr', 'call', 'fn')!.sort()).toEqual([...BUILTIN_NAMES].sort());
    for (const [n, b] of Object.entries(BUILTINS)) {
      expect(b.minArgs, n).toBeLessThanOrEqual(b.maxArgs);
      expect(b.signatures.every((s) => s.startsWith(`${n}(`)), n).toBe(true);
    }
  });
  it('platform actions match host.ts and the schema', () => {
    expect([...PLATFORM_ACTION_NAMES]).toEqual([...PLATFORM_ACTIONS]);
    expect(enumOf('Stmt', 'invoke', 'action')).toEqual([...PLATFORM_ACTIONS]);
    expect(PLATFORM_ACTIONS).toHaveLength(17);
  });
  it('token categories match host.ts', () => {
    expect([...TOKEN_CATEGORIES]).toEqual([...DESIGN_TOKEN_CATEGORIES]);
  });
  it('binary operators match the schema', () => {
    expect(enumOf('Expr', 'bin', 'op')).toEqual([...WIR_BINARY_OPS]);
  });
  it('limits match the language spec numbers', () => {
    expect(COMPILER_LIMITS).toMatchObject({
      maxSourceBytes: 524288,
      maxFiles: 200,
      maxAstDepth: 64,
      maxAstNodes: 20000,
      maxPages: 50,
      maxStringLiteralBytes: 65536,
      maxListLiteralItems: 5000,
      compileTimeoutMs: 10000,
      maxStaticUnroll: 0,
    });
    expect(WIR_LIMITS.maxBundleBytes).toBe(2 * 1024 * 1024);
    expect(WIR_LIMITS.maxPages).toBe(COMPILER_LIMITS.maxPages);
  });
  it('index re-exports host.ts and the codec', () => {
    expect(index.PLATFORM_ACTIONS).toBe(PLATFORM_ACTIONS);
    expect(typeof index.encodeBundle).toBe('function');
    expect(typeof index.decodeBundle).toBe('function');
    expect(typeof index.validateWir).toBe('function');
    expect(index.SITE_KINDS).toEqual(['profile', 'story', 'portfolio', 'business', 'page']);
  });
});
