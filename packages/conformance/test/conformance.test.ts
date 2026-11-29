/**
 * Runs every case of the suite against @webster/wview-lang. With `UPDATE_CONFORMANCE=1` the expected files are
 * (re)written from the compiler output (review the diff before committing).
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileProject, format, type CompileInput } from '@webster/wview-lang';
import { loadCases, runCase, type Implementation } from '../src/index.js';

const UPDATE = process.env.UPDATE_CONFORMANCE === '1';

export const impl: Implementation = {
  compile: (input) => compileProject(input as unknown as CompileInput),
  format: (src, path) => format(src, path),
};

const cases = loadCases();

describe('conformance', () => {
  it('has at least 250 cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(250);
  });
  for (const c of cases) {
    it(c.name, () => {
      const r = runCase(c, impl);
      if (UPDATE) {
        if (c.spec.kind === 'format') {
          for (const [p, t] of Object.entries(r.formatted ?? {})) {
            const f = join(c.dir, 'expected', p);
            mkdirSync(dirname(f), { recursive: true });
            writeFileSync(f, t);
          }
        } else {
          const wirFile = join(c.dir, 'expected.wir.json');
          const diagFile = join(c.dir, 'expected.diagnostics.json');
          if (r.wir !== undefined && !c.spec.code) writeFileSync(wirFile, r.wir + '\n');
          else if (existsSync(wirFile)) rmSync(wirFile);
          if ((r.diagnostics ?? []).length || c.spec.code) writeFileSync(diagFile, JSON.stringify(r.diagnostics ?? [], null, 1).replace(/\[\n\s+(\d+),\n\s+(\d+)\n\s+\]/g, '[$1, $2]') + '\n');
          else if (existsSync(diagFile)) rmSync(diagFile);
        }
        if (c.spec.code) expect(r.diagnostics?.map((d) => d.code)).toContain(c.spec.code);
        return;
      }
      expect(r.failures).toEqual([]);
    });
  }
});
