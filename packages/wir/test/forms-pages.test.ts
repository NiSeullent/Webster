/**
 * Integration rules added in the contract baseline (docs/adr/0001-contract-baseline.md):
 * page ids are at most 64 characters (site_pages.page_key), Form ids are constant strings,
 * literal webster.form.submit formIds must be declared, and the bundle manifest lists the forms.
 */
import { describe, expect, it } from 'vitest';
import { BundleError, decodeBundle, encodeBundle } from '../src/bundle.js';
import { canonicalStringify } from '../src/canonical.js';
import { sha256Hex } from '../src/sha256.js';
import type { WirDocument, WirElementNode, WirInvokeStmt } from '../src/types.js';
import { declaredForms, validateWir } from '../src/validate.js';
import { API_ERROR_TO_PLATFORM_ERROR, PLATFORM_ERROR_CODES } from '../src/host.js';
import { gunzipSync, gzipSync, strToU8, strFromU8 } from 'fflate';
import { clone, loadDir } from './helpers.js';

const valid = loadDir('valid');
const shop = valid.find((v) => v.name === 'business-shop')!.doc as WirDocument;
const opts = { compiler: { name: '@webster/wview-lang', version: '1.0.0' }, sourceHash: sha256Hex('src') };

function formNode(d: WirDocument): WirElementNode {
  const contact = d.pages.find((p) => p.id === 'contact')!;
  const section = contact.body[0] as WirElementNode;
  return section.children!.find((n) => n.n === 'el' && n.type === 'Form') as WirElementNode;
}

describe('page ids', () => {
  it('accepts a 64-character page id and rejects 65', () => {
    const ok = clone(shop);
    ok.pages[0]!.id = 'p'.repeat(64);
    expect(validateWir(ok).errors).toEqual([]);
    const bad = clone(shop);
    bad.pages[0]!.id = 'p'.repeat(65);
    expect(validateWir(bad).errors.some((e) => e.path === '/pages/0/id')).toBe(true);
  });
});

describe('site metadata limits match the API and DB (sites.title/description, tags)', () => {
  it('enforces title ≤ 120, description ≤ 500, ≤ 10 lowercase tags of ≤ 40 chars', () => {
    const ok = clone(shop);
    ok.site.title = 't'.repeat(120);
    ok.site.description = 'd'.repeat(500);
    ok.site.tags = ['커피', 'coffee', 'a'.repeat(40)];
    ok.pages[0]!.title = 'p'.repeat(120);
    expect(validateWir(ok).errors).toEqual([]);
    const bad = clone(shop);
    bad.site.title = 't'.repeat(121);
    bad.site.description = 'd'.repeat(501);
    bad.site.tags = ['Coffee', 'a b', 'x'.repeat(41)];
    bad.pages[0]!.title = 'p'.repeat(121);
    const paths = validateWir(bad).errors.map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(['/site/title', '/site/description', '/site/tags/0', '/site/tags/1', '/site/tags/2', '/pages/0/title']));
    const many = clone(shop);
    many.site.tags = Array.from({ length: 11 }, (_, i) => `t${i}`);
    expect(validateWir(many).errors.map((e) => e.path)).toContain('/site/tags');
  });
});

describe('forms', () => {
  it('collects declared form ids', () => {
    expect(declaredForms(shop)).toEqual(['contact']);
    expect(declaredForms({ pages: 'garbage' })).toEqual([]);
  });
  it('requires a constant, well-formed Form id', () => {
    const d = clone(shop);
    formNode(d).props.id = { k: 'var', scope: 'page', name: 'visitor' };
    expect(validateWir(d).errors.map((e) => e.path)).toContain('/pages/1/body/0/children/1/props/id');
    const e = clone(shop);
    formNode(e).props.id = { k: 'lit', t: 'string', v: '1bad id' };
    expect(validateWir(e).ok).toBe(false);
  });
  it('rejects a literal formId that no Form declares, accepts a dynamic one', () => {
    const d = clone(shop);
    const inv = formNode(d).on!.submit![0] as WirInvokeStmt;
    inv.args.formId = { k: 'lit', t: 'string', v: 'newsletter' };
    const r = validateWir(d);
    expect(r.errors.find((x) => x.path.endsWith('/args/formId'))?.message).toMatch(/not declared/);
    inv.args.formId = { k: 'var', scope: 'page', name: 'visitor' };
    expect(validateWir(d).errors).toEqual([]);
  });
  it('lists forms in the bundle manifest and verifies them on decode', () => {
    const bytes = encodeBundle(shop, opts);
    const out = decodeBundle(bytes);
    expect(out.manifest.forms).toEqual(['contact']);
    const env = JSON.parse(strFromU8(gunzipSync(bytes)));
    env.manifest.forms = [];
    let code = '';
    try {
      decodeBundle(gzipSync(strToU8(canonicalStringify(env))));
    } catch (e) {
      code = (e as BundleError).code;
    }
    expect(code).toBe('manifest_mismatch');
    delete env.manifest.forms;
    try {
      decodeBundle(gzipSync(strToU8(canonicalStringify(env))));
    } catch (e) {
      code = (e as BundleError).code;
    }
    expect(code).toBe('bad_envelope');
  });
});

describe('API error mapping', () => {
  it('maps only to PlatformErrorCodes and never remaps an identical name', () => {
    for (const [api, platform] of Object.entries(API_ERROR_TO_PLATFORM_ERROR)) {
      expect(PLATFORM_ERROR_CODES as readonly string[]).toContain(platform);
      expect(PLATFORM_ERROR_CODES as readonly string[]).not.toContain(api);
    }
  });
});
