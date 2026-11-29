import { gunzipSync, gzipSync, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { BundleError, decodeBundle, encodeBundle } from '../src/bundle.js';
import { canonicalHash, canonicalStringify } from '../src/canonical.js';
import { WIR_LIMITS } from '../src/limits.js';
import { sha256Hex } from '../src/sha256.js';
import type { WirDocument } from '../src/types.js';
import { clone, loadDir } from './helpers.js';

const opts = { compiler: { name: '@webster/wview-lang', version: '1.0.0' }, sourceHash: sha256Hex('sources'), sourceBytes: 1234 };
const valid = loadDir('valid');

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof BundleError) return e.code;
    throw e;
  }
  return 'no-error';
}

function rezip(obj: unknown): Uint8Array {
  return gzipSync(strToU8(canonicalStringify(obj)));
}

describe('bundle round-trip', () => {
  for (const f of valid) {
    it(`${f.name}: encode -> decode returns an identical document`, () => {
      const doc = f.doc as WirDocument;
      const bytes = encodeBundle(doc, { ...opts, siteId: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4' });
      expect(bytes.length).toBeLessThan(WIR_LIMITS.maxBundleBytes);
      const out = decodeBundle(bytes, { expectSiteId: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4' });
      expect(out.wir).toEqual(doc);
      expect(out.manifest.contentHash).toBe(canonicalHash(doc));
      expect(out.manifest.pages).toEqual(doc.pages.map((p) => ({ id: p.id, title: p.title })));
      expect(out.manifest.sizes.sources).toBe(1234);
      expect(out.bundleHash).toBe(sha256Hex(bytes));
    });
  }
  it('is deterministic (byte-identical output, independent of key order and clock)', async () => {
    const doc = valid[0]!.doc as WirDocument;
    const a = encodeBundle(doc, opts);
    await new Promise((r) => setTimeout(r, 1100));
    const shuffled = JSON.parse(JSON.stringify(doc, Object.keys(doc).reverse())) as WirDocument;
    const b = encodeBundle({ ...shuffled, ...doc }, opts);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    expect(Array.from(a.slice(4, 8))).toEqual([0, 0, 0, 0]);
  });
  it('payload is canonical JSON of the envelope', () => {
    const doc = valid[0]!.doc as WirDocument;
    const text = new TextDecoder().decode(gunzipSync(encodeBundle(doc, opts)));
    const env = JSON.parse(text);
    expect(Object.keys(env)).toEqual(['format', 'manifest', 'version', 'wir']);
    expect(canonicalStringify(env)).toBe(text);
  });
});

describe('bundle verification', () => {
  const doc = valid[0]!.doc as WirDocument;
  const good = encodeBundle(doc, opts);
  const env = JSON.parse(new TextDecoder().decode(gunzipSync(good)));

  it('refuses to encode invalid WIR', () => {
    expect(code(() => encodeBundle({ ...clone(doc), pages: [] }, opts))).toBe('invalid_wir');
    expect(code(() => encodeBundle(doc, { ...opts, sourceHash: 'x' }))).toBe('bad_envelope');
  });
  it('detects tampering via contentHash', () => {
    const t = clone(env);
    t.wir.site.title = 'Evil';
    expect(code(() => decodeBundle(rezip(t)))).toBe('hash_mismatch');
  });
  it('rejects an unexpected contentHash / siteId', () => {
    expect(code(() => decodeBundle(good, { expectContentHash: '0'.repeat(64) }))).toBe('hash_mismatch');
    expect(code(() => decodeBundle(good, { expectSiteId: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4' }))).toBe('manifest_mismatch');
  });
  it('rejects non-canonical payloads (whitespace, key order, duplicate keys)', () => {
    expect(code(() => decodeBundle(gzipSync(strToU8(JSON.stringify(env, null, 1)))))).toBe('not_canonical');
    const text = canonicalStringify(env).replace('{"format":"wvb",', '{"format":"wvb","format":"wvb",');
    expect(code(() => decodeBundle(gzipSync(strToU8(text))))).toBe('not_canonical');
  });
  it('rejects bad gzip, bad UTF-8 and bad JSON', () => {
    expect(code(() => decodeBundle(new Uint8Array(40)))).toBe('bad_gzip');
    const trunc = good.slice(0, good.length - 30);
    expect(['bad_gzip', 'too_large_uncompressed']).toContain(code(() => decodeBundle(trunc)));
    expect(code(() => decodeBundle(gzipSync(new Uint8Array([0x7b, 0xff, 0x7d]))))).toBe('bad_utf8');
    expect(code(() => decodeBundle(gzipSync(strToU8('{"a":'))))).toBe('bad_json');
  });
  it('rejects oversize bundles and gzip bombs', () => {
    expect(code(() => decodeBundle(new Uint8Array(WIR_LIMITS.maxBundleBytes + 1)))).toBe('too_large');
    const bomb = gzipSync(new Uint8Array(WIR_LIMITS.maxUncompressedBytes + 10));
    expect(bomb.length).toBeLessThan(WIR_LIMITS.maxBundleBytes);
    expect(code(() => decodeBundle(bomb))).toBe('too_large_uncompressed');
    // lying ISIZE trailer: streaming limit still applies
    const liar = bomb.slice();
    liar.set([1, 0, 0, 0], liar.length - 4);
    expect(code(() => decodeBundle(liar))).toBe('too_large_uncompressed');
  });
  it('rejects wrong format/version and unknown envelope fields', () => {
    expect(code(() => decodeBundle(rezip({ ...env, format: 'zip' })))).toBe('bad_envelope');
    expect(code(() => decodeBundle(rezip({ ...env, version: 2 })))).toBe('unsupported_version');
    expect(code(() => decodeBundle(rezip({ ...env, extra: 1 })))).toBe('bad_envelope');
    expect(code(() => decodeBundle(rezip({ ...env, manifest: { ...env.manifest, wir: '9.0' } })))).toBe('unsupported_version');
  });
  it('rejects manifest/WIR disagreement', () => {
    const t = clone(env);
    t.manifest.pages = [{ id: 'other', title: 'x' }];
    expect(code(() => decodeBundle(rezip(t)))).toBe('manifest_mismatch');
    const u = clone(env);
    u.manifest.sizes.wir += 1;
    expect(code(() => decodeBundle(rezip(u)))).toBe('manifest_mismatch');
  });
  it('lists used system components in the manifest and verifies them', () => {
    expect(env.manifest.components).toEqual(['Button', 'BuyButton', 'Form', 'Heading', 'ProductCard', 'Section', 'Stack', 'TextArea', 'TextField']);
    const t = clone(env);
    t.manifest.components = ['Section'];
    expect(code(() => decodeBundle(rezip(t)))).toBe('manifest_mismatch');
  });
  it('carries and checks buildId', () => {
    const b = encodeBundle(doc, { ...opts, buildId: 'bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', minRuntime: '1.0.0' });
    expect(decodeBundle(b, { expectBuildId: 'bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4' }).manifest.minRuntime).toBe('1.0.0');
    expect(code(() => decodeBundle(b, { expectBuildId: 'bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C5' }))).toBe('manifest_mismatch');
  });
  it('rejects hash-consistent but invalid WIR', () => {
    const t = clone(env);
    t.wir.pages[0].body.push({ n: 'html' });
    t.manifest.contentHash = canonicalHash(t.wir);
    t.manifest.sizes.wir = new TextEncoder().encode(canonicalStringify(t.wir)).length;
    expect(code(() => decodeBundle(rezip(t)))).toBe('invalid_wir');
  });
});

describe('computeSourceHash', () => {
  it('is order independent and matches the documented algorithm', async () => {
    const { computeSourceHash } = await import('../src/bundle.js');
    const a = computeSourceHash([
      { path: 'main.wview', content: 'webster 1.0\n' },
      { path: 'cards.wcomp', content: new TextEncoder().encode('webster 1.0\n') },
    ]);
    const b = computeSourceHash([
      { path: 'cards.wcomp', content: 'webster 1.0\n' },
      { path: 'main.wview', content: 'webster 1.0\n' },
    ]);
    expect(a).toEqual(b);
    expect(a.sourceBytes).toBe(24);
    const h = sha256Hex('webster 1.0\n');
    expect(a.sourceHash).toBe(sha256Hex(`[{"path":"cards.wcomp","sha256":"${h}"},{"path":"main.wview","sha256":"${h}"}]`));
    expect(() => computeSourceHash([{ path: 'a', content: '' }, { path: 'a', content: 'x' }])).toThrow(BundleError);
  });
});
