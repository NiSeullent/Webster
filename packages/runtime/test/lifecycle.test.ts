import { describe, expect, it } from 'vitest';
import { gunzipSync, gzipSync } from 'fflate';
import { canonicalBytes, encodeBundle, utf8Decode, type WirDocument } from '@webster/wir';
import jsQR from 'jsqr';
import {
  ICON_NAMES,
  canvasGeometry,
  backdropColors,
  checkUrl,
  checkShareUrl,
  createRuntime,
  effectiveTextSize,
  encodeQr,
  focalCrop,
  imageRequestWidth,
  parseRichText,
  validateActionArgs,
} from '../src/index.js';
import { FakeHost, L, doc, find, fixture, flushPromises, makeRuntime, page, tap } from './helpers.js';

const SRC = '0'.repeat(64);
const SITE = 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4';
const BUILD = 'bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C5';

function bundleOf(d: WirDocument, extra: Record<string, unknown> = {}): Uint8Array {
  return encodeBundle(d, { compiler: { name: 't', version: '1' }, sourceHash: SRC, siteId: SITE, buildId: BUILD, ...extra });
}

/** Re-encode a tampered envelope canonically. */
function tamper(bytes: Uint8Array, fn: (env: Record<string, any>) => void): Uint8Array {
  const env = JSON.parse(utf8Decode(gunzipSync(bytes)));
  fn(env);
  const gz = gzipSync(canonicalBytes(env));
  gz[4] = gz[5] = gz[6] = gz[7] = 0;
  return gz;
}

function load(bytes: Uint8Array, opts: Record<string, unknown> = {}) {
  const host = new FakeHost();
  const rt = createRuntime({ bundle: bytes, host, expect: { siteId: SITE, buildId: BUILD }, ...opts });
  return { rt, host };
}

describe('bundle verification (runtime.md §3.2, one tampered bundle per row)', () => {
  const good = bundleOf(fixture('profile-basic'));
  it('accepts a good bundle with matching out-of-band integrity', () => {
    const contentHash = JSON.parse(utf8Decode(gunzipSync(good))).manifest.contentHash;
    const { rt } = load(good, { expect: { siteId: SITE, buildId: BUILD, contentHash } });
    expect(rt.status).toBe('ready');
    expect(rt.siteId).toBe(SITE);
    expect(rt.buildId).toBe(BUILD);
  });
  it('step 1: oversize / bad gzip → WR5004', () => {
    expect(load(new Uint8Array(2 * 1024 * 1024 + 1)).rt.failure?.code).toBe('WR5004');
    expect(load(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19])).rt.failure?.code).toBe('WR5004');
  });
  it('step 2: content hash mismatch (payload or out-of-band) → WR5001', () => {
    const t = tamper(good, (e) => {
      e.wir.site.title = 'Evil';
    });
    expect(load(t).rt.failure?.code).toBe('WR5001');
    expect(load(good, { expect: { siteId: SITE, buildId: BUILD, contentHash: 'f'.repeat(64) } }).rt.failure?.code).toBe('WR5001');
  });
  it('step 3: unsupported WIR major or minRuntime → WR5002', () => {
    expect(load(tamper(good, (e) => (e.manifest.wir = '2.0'))).rt.failure?.code).toBe('WR5002');
    expect(load(bundleOf(fixture('profile-basic'), { minRuntime: '9.0.0' })).rt.failure?.code).toBe('WR5002');
  });
  it('step 4: site/build id mismatch → WR5005 (skipped in preview)', () => {
    expect(load(good, { expect: { siteId: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3ZZ', buildId: BUILD } }).rt.failure?.code).toBe('WR5005');
    expect(load(good, { expect: { siteId: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3ZZ' }, mode: 'preview' }).rt.status).toBe('ready');
  });
  it('step 5: component not implemented by the renderer → WR5006', () => {
    const { rt } = load(good, { supportsComponent: (n: string) => n !== 'FollowButton' });
    expect(rt.failure?.code).toBe('WR5006');
    expect(rt.render('home').root.props.title).toBe('WEBSTER를 업데이트해 주세요');
  });
  it('step 6: WIR validation / manifest disagreement → WR5003', () => {
    const bad = tamper(good, (e) => {
      e.wir.pages[0].body.push({ n: 'el', type: 'Script', props: {} });
    });
    const fixHash = tamper(bad, (e) => {
      // keep the hash consistent so the failure is validation, not integrity
      e.manifest.contentHash = sha(e.wir);
      e.manifest.sizes.wir = canonicalBytes(e.wir).length;
      e.manifest.components = [...e.manifest.components, 'Script'].sort();
    });
    expect(load(fixHash).rt.failure?.code).toBe('WR5003');
    const forms = tamper(good, (e) => (e.manifest.forms = ['nope']));
    expect(load(forms).rt.failure?.code).toBe('WR5003');
  });
  it('a failed instance never throws and renders the site error card (R-3.10)', () => {
    const { rt } = load(new Uint8Array(10));
    expect(rt.status).toBe('failed');
    expect(() => rt.dispatch({ handlerId: 'x', event: 'tap', payload: {}, userGesture: true, timestamp: 0 })).not.toThrow();
    expect(rt.render('home').root.props.title).toBe('이 사이트를 표시할 수 없어요');
    expect(rt.snapshot()).toBeNull();
  });
});

import { sha256Hex } from '@webster/wir';
function sha(v: unknown): string {
  return sha256Hex(canonicalBytes(v));
}

describe('snapshot / restore / dispose (R-3.8, R-3.9)', () => {
  it('round-trips site, page and component state for the same build', () => {
    const d = fixture('business-shop');
    const a = makeRuntime(d).rt;
    a.render('shop');
    a.store.pages.get('shop')!.set('cartCount', 3);
    a.store.site.forEach(() => {});
    const snap = a.snapshot()!;
    expect(snap.length).toBeLessThan(64 * 1024);
    const b = makeRuntime(d, { snapshot: snap }).rt;
    b.render('shop');
    expect(b.store.pages.get('shop')!.get('cartCount')).toBe(3);
  });
  it('rejects a snapshot of another build (WR5007) and resets state', () => {
    const d = fixture('profile-basic');
    const a = makeRuntime(d).rt;
    a.store.site.set('liked', true);
    const snap = a.snapshot()!.replace(BUILD, 'bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3ZZ');
    const host = new FakeHost();
    const b = makeRuntime(d, { snapshot: snap, host }).rt;
    expect(b.store.site.get('liked')).toBe(false);
    expect(host.codes()).toContain('WR5007');
  });
  it('returns null above 64 KiB', () => {
    const d = doc({ state: [{ name: 'a', type: { t: 'string' }, init: L.str('x'.repeat(40_000)) }, { name: 'b', type: { t: 'string' }, init: L.str('y'.repeat(40_000)) }], pages: [page('home', [])] });
    expect(makeRuntime(d).rt.snapshot()).toBeNull();
  });
  it('dispose is final; pending host promises resolve into nothing', async () => {
    const host = new FakeHost();
    let resolve!: (r: { ok: true }) => void;
    host.invokeImpl = () => new Promise((r) => (resolve = r));
    const { rt } = makeRuntime(fixture('profile-basic'), { host });
    const fb = find(rt.render('home').root, (n) => n.type === 'FollowButton')!;
    tap(rt, host, fb);
    rt.dispose();
    resolve({ ok: true });
    await flushPromises();
    expect(rt.status).toBe('disposed');
    rt.dispose();
    rt.suspend();
    expect(rt.status).toBe('disposed');
  });
});

describe('URL policy table (R-7.4)', () => {
  const o = { websterOrigins: ['https://webster.test'] };
  it.each([
    ['javascript:alert(1)', 'scheme'],
    ['JaVaScRiPt:alert(1)', 'scheme'],
    ['data:text/html,x', 'scheme'],
    ['blob:https://x/y', 'scheme'],
    ['file:///etc/passwd', 'scheme'],
    ['vbscript:x', 'scheme'],
    ['intent://x#Intent;end', 'scheme'],
    ['about:blank', 'scheme'],
    ['myapp://open', 'scheme'],
    ['https://user:pw@example.com/', 'userinfo'],
    ['https://example.com@evil.com/', 'userinfo'],
    [`https://e.com/${'a'.repeat(2050)}`, 'length'],
    ['/relative/path', 'malformed'],
    ['https://', 'malformed'],
    ['https://exa mple.com', 'malformed'],
  ])('blocks %s', (u, reason) => {
    const r = checkUrl(u, o);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe(reason);
  });
  it('allows and normalises the allow-list', () => {
    expect(checkUrl('HTTPS://Example.COM', o)).toMatchObject({ ok: true, url: 'https://example.com/', external: true });
    expect(checkUrl('https:\\\\evil.com\\x', o)).toMatchObject({ ok: true, url: 'https://evil.com/x' });
    expect(checkUrl('http://insecure.example/a?b#c', o)).toMatchObject({ ok: true, scheme: 'http', external: true });
    expect(checkUrl('https://webster.test/s/sit_1', o)).toMatchObject({ ok: true, external: false });
    expect(checkUrl('webster:/st/sto_1', o)).toMatchObject({ ok: true, url: 'https://webster.test/st/sto_1', external: false });
    expect(checkUrl('mailto:jane@example.com', o)).toMatchObject({ ok: true, external: true });
    expect(checkUrl('tel:+82-10-1234-5678', o)).toMatchObject({ ok: true });
    expect(checkShareUrl('http://x.y', o).ok).toBe(false);
    expect(checkShareUrl('https://x.y', o).ok).toBe(true);
  });
});

describe('URL policy: paths that normalise to //host (A10 S2 review, ADR-0831)', () => {
  const o = { websterOrigins: ['https://webster.test'] };
  it.each(['webster:/.\\/evil.example/x', 'webster:/a/..\\/evil.example/x', 'webster:/.//evil.example', 'webster:/a/..//evil.example', 'webster:/%2e//evil.example', 'webster:/x/%2E%2e//evil.example'])(
    'blocks %s',
    (u) => {
      expect(checkUrl(u, o)).toMatchObject({ ok: false, reason: 'malformed' });
    },
  );
  it.each(['https://webster.test//evil.example/x', 'https://webster.test/.\\/evil.example/x', 'https://webster.test/a/..//evil.example/x'])(
    'an on-site URL %s keeps a single leading slash',
    (u) => {
      const r = checkUrl(u, o);
      expect(r).toMatchObject({ ok: true, external: false, url: 'https://webster.test/evil.example/x' });
    },
  );
  it('ordinary paths are unchanged', () => {
    expect(checkUrl('webster:/s/sit_1/a/../b?x=//y#//z', o)).toMatchObject({ ok: true, url: 'https://webster.test/s/sit_1/b?x=//y#//z' });
    expect(checkUrl('https://evil.example//a', o)).toMatchObject({ ok: true, url: 'https://evil.example//a', external: true });
  });
});

describe('platform action argument validation (R-7.3, §7.3)', () => {
  const forms = new Set(['contact']);
  it.each([
    ['webster.follow', { userId: 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW' }, true],
    ['webster.follow', { userId: 'bob' }, false],
    ['webster.follow', { extra: 1 }, false],
    ['webster.friend.request', { message: 'x'.repeat(201) }, false],
    ['webster.react', { kind: 'fire' }, true],
    ['webster.react', { kind: 'angry' }, false],
    ['webster.react', {}, false],
    ['webster.guestbook.sign', { message: '   ' }, false],
    ['webster.guestbook.sign', { message: 'hi', private: true }, true],
    ['webster.dm.open', { draft: 'x'.repeat(1001) }, false],
    ['webster.form.submit', { formId: 'contact', fields: { name: 'a', n: 1, ok: true } }, true],
    ['webster.form.submit', { formId: 'other', fields: {} }, false],
    ['webster.form.submit', { formId: 'contact', fields: { 'bad name': 'a' } }, false],
    ['webster.form.submit', { formId: 'contact', fields: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`f${i}`, 'x'])) }, false],
    ['webster.form.submit', { formId: 'contact', fields: { a: 'x'.repeat(5001) } }, false],
    ['webster.cart.add', { productId: 'prd_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', quantity: 99 }, true],
    ['webster.cart.add', { productId: 'prd_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', quantity: 100 }, false],
    ['webster.cart.add', { productId: 'prd_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', quantity: 1.5 }, false],
    ['webster.booking.request', { serviceId: 'svc_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', slot: '2025-03-07T10:00:00+09:00' }, true],
    ['webster.booking.request', { serviceId: 'svc_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', slot: 'tomorrow' }, false],
    ['webster.site.open', { siteId: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', pageId: 'about-me' }, true],
    ['webster.profile.open', { userId: 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW', handle: 'jane' }, false],
    ['webster.checkout', {}, true],
  ])('%s #%# → %s', (action, args, ok) => {
    expect(validateActionArgs(action, args as never, forms).ok).toBe(ok);
  });
});

describe('shared renderer logic', () => {
  it('QR codes decode back to the input (jsQR)', () => {
    for (const text of ['https://webster.test/s/sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', '안녕하세요 WEBSTER', 'x'.repeat(300)]) {
      const qr = encodeQr(text)!;
      const scale = 4;
      const margin = 4;
      const n = (qr.size + margin * 2) * scale;
      const data = new Uint8ClampedArray(n * n * 4);
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const mx = Math.floor(x / scale) - margin;
          const my = Math.floor(y / scale) - margin;
          const dark = mx >= 0 && my >= 0 && mx < qr.size && my < qr.size && qr.modules[my]![mx]!;
          const i = (y * n + x) * 4;
          data[i] = data[i + 1] = data[i + 2] = dark ? 0 : 255;
          data[i + 3] = 255;
        }
      const res = jsQR(data, n, n);
      expect(res?.data).toBe(text);
    }
    expect(encodeQr('x'.repeat(3000))).toBeNull();
  });
  it('icon set has at least 60 icons', () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(60);
  });
  it('canvas geometry, text scaling, backdrop, image buckets and focal crop match design.md', () => {
    expect(canvasGeometry(390, 844)).toEqual({ width: 390, height: 844, left: 0, presentation: 'compact' });
    expect(canvasGeometry(1280, 800)).toEqual({ width: 520, height: 800, left: 380, presentation: 'column' });
    expect(canvasGeometry(320, 600).presentation).toBe('compact');
    expect(effectiveTextSize(16, 2)).toBe(32);
    expect(effectiveTextSize(40, 2)).toBe(60);
    expect(effectiveTextSize(30, 2)).toBeCloseTo(52.5);
    expect(effectiveTextSize(16, 10)).toBe(48);
    expect(backdropColors('#FFFFFF').base).toBe('#B3B3B3');
    expect(backdropColors('#FFF8F2').base).toBe('#B3AEA9');
    expect(backdropColors('#121214').base).toBe('#202022');
    expect(imageRequestWidth(390, 3)).toEqual({ width: 1280, dpr: 3 });
    expect(imageRequestWidth(390, 3, { dataSaver: true })).toEqual({ width: 828, dpr: 2 });
    expect(imageRequestWidth(390, 2, { intrinsicWidth: 600 }).width).toBe(600);
    expect(focalCrop(100, 100, 200, 100, { x: 0, y: 0.5 })).toEqual({ x: 0, y: 0, width: 200, height: 100 });
    expect(focalCrop(100, 100, 200, 100, { x: 1, y: 0.5 }).x).toBe(-100);
  });
  it('RichText subset parses to an AST and drops disallowed links', () => {
    const ast = parseRichText('## Hi\n\n**bold** and *it* `c` [ok](https://a.b) [bad](javascript:x)\n\n- one\n- two\n\n> quote', { websterOrigins: [] });
    expect(ast.map((b) => b.t)).toEqual(['h', 'p', 'ul', 'quote']);
    const p = ast[1] as { c: Array<{ t: string }> };
    expect(p.c.map((x) => x.t)).toEqual(['b', 'text', 'i', 'text', 'code', 'text', 'link', 'text', 'text']);
    expect(JSON.stringify(ast)).not.toContain('javascript');
    expect(parseRichText('<script>alert(1)</script>', { websterOrigins: [] })).toEqual([{ t: 'p', c: [{ t: 'text', v: '<script>alert(1)</script>' }] }]);
  });
});
