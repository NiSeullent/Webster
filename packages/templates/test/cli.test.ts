/**
 * The same starters through the `wv` CLI (`packages/cli/dist/wv.mjs`, which registers this package's stdlib):
 * `wv init --template <id>` then `wv compile --json`. Requires `pnpm --filter @webster/cli build` (the CLI depends on
 * this package, so it cannot be a declared dependency here); the test fails with a clear message when it is missing.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { STARTER_SOURCES, TEMPLATES } from '../src/index.js';
import { ROOT } from './helpers.js';

const WV = join(ROOT, '..', 'cli', 'dist', 'wv.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'wv-templates-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function wv(args: string[]): { code: number; out: string } {
  try {
    return { code: 0, out: execFileSync(process.execPath, [WV, ...args], { cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { code: err.status, out: err.stdout + err.stderr };
  }
}

describe('wv init + wv compile', () => {
  it('the CLI is built', () => {
    expect(existsSync(WV), `${WV} missing: run pnpm --filter @webster/cli build`).toBe(true);
  });

  it('lists every template as a starter', () => {
    const r = wv(['init', '--list']);
    expect(r.code).toBe(0);
    for (const t of TEMPLATES) expect(r.out.split('\n')).toContain(t.id);
  });

  for (const t of TEMPLATES) {
    it(t.id, () => {
      const dir = join(tmp, t.id);
      expect(wv(['init', dir, '--template', t.id]).code).toBe(0);
      expect(readFileSync(join(dir, 'main.wview'), 'utf8')).toBe(STARTER_SOURCES[t.id]);
      const r = wv(['compile', dir, '--json', '--out', join(dir, 'dist', 'site.wvb')]);
      const res = JSON.parse(r.out) as { ok: boolean; diagnostics: Array<{ severity: string; code: string; message: string }>; manifest: { pages: Array<{ id: string }> } };
      expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(res.ok).toBe(true);
      expect(r.code).toBe(0);
      expect(res.manifest.pages.map((p) => p.id)).toEqual([...t.pages]);
      expect(existsSync(join(dir, 'dist', 'site.wvb'))).toBe(true);
    });
  }
});
