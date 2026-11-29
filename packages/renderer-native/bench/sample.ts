/**
 * The render benchmark sample: every shipped sample site (`/samples`) and every official starter, compiled by the
 * real compiler (the self-contained `wv` CLI, `packages/cli/dist/wv.mjs` — build it first) and decoded with the
 * bundle verifier. Together they have ≥ 51 pages of real, varied content.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeBundle, type WirDocument } from '@webster/wir';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const WV = join(ROOT, 'packages', 'cli', 'dist', 'wv.mjs');

export interface SampleSite {
  name: string;
  wir: WirDocument;
}

function wv(args: string[], cwd: string): string {
  return execFileSync(process.execPath, [WV, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
}

export function compileSample(): SampleSite[] {
  if (!existsSync(WV)) throw new Error(`${WV} missing: run pnpm turbo run build --filter=@webster/cli`);
  const tmp = mkdtempSync(join(tmpdir(), 'wv-bench-'));
  try {
    const dirs: Array<[string, string]> = readdirSync(join(ROOT, 'samples')).map((s) => [`sample:${s}`, join(ROOT, 'samples', s)]);
    for (const line of wv(['init', '--list'], tmp).split('\n')) {
      const id = line.trim().split(/\s+/)[0];
      if (!id) continue;
      const dir = join(tmp, `starter-${id}`);
      wv(['init', dir, '--template', id], tmp);
      dirs.push([`starter:${id}`, dir]);
    }
    return dirs.map(([name, dir]) => {
      const out = join(tmp, `${name.replace(':', '-')}.wvb`);
      wv(['compile', dir, '--out', out], tmp);
      return { name, wir: decodeBundle(new Uint8Array(readFileSync(out))).wir };
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** p-th percentile (0–1) of a list of durations. */
export function percentile(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))]!;
}
