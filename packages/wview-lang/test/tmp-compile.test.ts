import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'vitest';
import { compileProject } from '../src/index.js';
import { SUNSET, readFixtureSources, wirFixtures } from './helpers.js';

function strip(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === 'span') continue;
      o[k] = strip(x);
    }
    return o;
  }
  return v;
}

function diff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (out.length > 30) return;
  if (JSON.stringify(a) === JSON.stringify(b)) return;
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}/${k}`, out);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    a.forEach((x, i) => diff(x, b[i], `${path}/${i}`, out));
    return;
  }
  out.push(`${path}: got ${JSON.stringify(a)?.slice(0, 200)} expected ${JSON.stringify(b)?.slice(0, 200)}`);
}

it('show', () => {
  for (const n of ['profile-basic', 'portfolio-components', 'business-shop', 'story-three-pages']) {
    const files = { ...readFixtureSources(n), 'sunset.wdesign': SUNSET };
    const r2 = compileProject({ files, entry: 'main.wview' });
    const exp = JSON.parse(readFileSync(join(wirFixtures, 'valid', `${n}.wir.json`), 'utf8'));
    const got = strip(r2.wir) as Record<string, unknown>;
    const e = strip(exp) as Record<string, unknown>;
    delete got.design;
    delete e.design;
    const out: string[] = [];
    diff(got, e, '', out);
    console.log(n, out.join('\n'));
  }
});
