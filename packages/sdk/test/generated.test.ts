import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { generate, OUT_OPS, OUT_TYPES, SPEC_PATH } from '../scripts/gen.mjs';
import { OPERATIONS, OPERATION_COUNT } from '../src/generated/operations.js';
import { PLATFORM_ACTIONS } from '@webster/wir';

describe('generated files', () => {
  it('are up to date with docs/api/openapi.yaml (run `pnpm --filter @webster/sdk gen`)', async () => {
    const { types, operations } = await generate();
    expect(readFileSync(OUT_TYPES, 'utf8'), 'src/generated/openapi.ts is stale').toBe(types);
    expect(readFileSync(OUT_OPS, 'utf8'), 'src/generated/operations.ts is stale').toBe(operations);
  }, 60_000);

  it('index every operation of the spec', () => {
    const doc = parse(readFileSync(SPEC_PATH, 'utf8')) as { paths: Record<string, Record<string, { operationId?: string }>> };
    const ids = Object.values(doc.paths).flatMap((p) => Object.entries(p).filter(([m]) => ['get', 'put', 'post', 'patch', 'delete'].includes(m)).map(([, o]) => o.operationId));
    expect(ids.length).toBe(OPERATION_COUNT);
    expect(Object.keys(OPERATIONS).sort()).toEqual([...ids].sort());
  });

  it('cover all 17 platform actions with x-platform-action', () => {
    const covered = new Set(Object.values(OPERATIONS).map((o) => o.platformAction).filter(Boolean));
    for (const a of PLATFORM_ACTIONS) expect(covered.has(a), a).toBe(true);
  });
});
