/**
 * The WIR fixtures of packages/wir (fixtures/valid/*.wir.json) were hand-written from the plausible sources in
 * fixtures/sources/. Compiling those sources must reproduce the fixtures exactly, modulo these documented
 * differences (ADR-0001 §5, ADR-0107):
 *   1. `design.tokens`, `design.modes` and `design.fonts`: the fixtures abridge the tables; the compiler emits the
 *      complete resolved chain (design.md D-8.1). The design header (name, chain, baseVersion, supports, colorMode)
 *      must match.
 *   2. `sources`: always emitted by the compiler (optional in WIR; two fixtures omit it).
 *   3. `span`: emitted only with `options.spans` (the fixtures carry a few illustrative spans).
 * Asset metadata (mime, sizes, hashes) comes from the asset bindings of each case.json.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compileProject, type CompileInput } from '@webster/wview-lang';
import { decodeBundle, validateWir } from '@webster/wir';
import { isSystemComponent } from '@webster/components';
import { loadCases } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const wirFixtures = join(here, '..', '..', 'wir', 'fixtures', 'valid');

function normalize(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === 'span') continue;
      o[k] = normalize(x);
    }
    return o;
  }
  return v;
}

function comparable(doc: Record<string, unknown>): Record<string, unknown> {
  const d = normalize(doc) as Record<string, unknown>;
  const design = d.design as Record<string, unknown>;
  d.design = { name: design.name, chain: design.chain, baseVersion: design.baseVersion, supports: design.supports, colorMode: design.colorMode };
  delete d.sources;
  return d;
}

describe('packages/wir fixtures compile to their WIR', () => {
  const cases = loadCases().filter((c) => c.group === 'fixtures' && c.name !== 'fixtures/brief-example');
  it('has the four fixtures', () => expect(cases.map((c) => c.name).sort()).toEqual(['fixtures/business-shop', 'fixtures/portfolio-components', 'fixtures/profile-basic', 'fixtures/story-three-pages']));
  for (const c of cases) {
    it(c.name, () => {
      const name = c.name.split('/')[1]!;
      const r = compileProject({ files: c.files, entry: 'main.wview', ...(c.spec.assets ? { assets: c.spec.assets } : {}) } as unknown as CompileInput);
      expect(r.ok).toBe(true);
      const fixture = JSON.parse(readFileSync(join(wirFixtures, `${name}.wir.json`), 'utf8')) as Record<string, unknown>;
      expect(comparable(r.wir as unknown as Record<string, unknown>)).toEqual(comparable(fixture));
      expect(validateWir(r.wir, { isSystemComponent }).ok).toBe(true);
      const dec = decodeBundle(r.bundle!, { validate: { isSystemComponent } });
      expect(dec.manifest.forms).toEqual(name === 'business-shop' ? ['contact'] : []);
    });
  }
});
