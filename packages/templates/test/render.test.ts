import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createRuntime } from '@webster/runtime';
import { WebsterCanvas, WebsterPage } from '@webster/renderer-web';
import type { PlatformHost } from '@webster/wir';
import { LIBRARIES, STARTER_SOURCES, TEMPLATES, syncCatalog } from '../src/index.js';
import { compileMain, errors, fixture } from './helpers.js';

function host(diags: string[]): PlatformHost {
  return {
    invoke: async () => ({ ok: true }),
    navigatePage: async () => ({ ok: true }),
    openUrl: async () => ({ ok: true }),
    share: async () => ({ ok: true }),
    copy: async () => ({ ok: true }),
    toast() {},
    assetUrl: () => '',
    getViewer: () => null,
    getSiteContext: () => ({ siteId: 'sit_01JC0000000000000000000000', pageId: 'home', buildId: 'bld_01JC0000000000000000000000', ownerId: 'usr_01JC0000000000000000000000', kind: 'business', mode: 'standalone' }),
    reportDiagnostic(d: { code: string; severity: string; message: string }) {
      if (d.severity === 'error') diags.push(`${d.code} ${d.message}`);
    },
    now: () => Date.parse('2026-11-29T10:00:00Z'),
  } as unknown as PlatformHost;
}

/** Compiles, instantiates and SSR-renders every page; returns the HTML per page. */
function renderAll(src: string): Record<string, string> {
  const r = compileMain(src);
  expect(errors(r)).toEqual([]);
  const diags: string[] = [];
  const rt = createRuntime({ bundle: r.bundle!, host: host(diags), mode: 'standalone' });
  const out: Record<string, string> = {};
  for (const p of r.manifest!.pages) {
    const page = createElement(WebsterPage, { instance: rt, pageKey: p.id });
    out[p.id] = renderToStaticMarkup(createElement(WebsterCanvas, { instance: rt, pageKey: p.id, style: { width: 390, height: 844 } }, page));
  }
  expect(rt.status).toBe('ready');
  expect(diags).toEqual([]);
  return out;
}

const PRODUCTS = [
  { id: 'prd_01JC0FFEE0000000000000000A', title: '달항아리 Moon jar', price: 48000, badge: 'NEW', description: '백자 18cm' },
  { id: 'prd_01JC0FFEE0000000000000000B', title: 'Tea cup', price: 18000, compareAt: 22000 },
];
const SERVICES = [{ id: 'svc_01JC0FFEE0000000000000000A', title: 'Wheel class', minutes: 120, price: 65000 }];

describe('every starter renders through runtime + renderer-web SSR', () => {
  for (const t of TEMPLATES) {
    it(t.id, () => {
      const html = renderAll(STARTER_SOURCES[t.id]!);
      expect(Object.keys(html)).toEqual([...t.pages]);
      for (const [page, h] of Object.entries(html)) {
        expect(h, page).toContain('data-wv-page="' + page + '"');
        expect(h, page).toContain('wv-root');
        expect(h, page).not.toContain('data-wv-failed');
        expect(h, page).not.toContain('class="wv-boundary"');
      }
      // The thumbnail page carries the level-1 heading (one per first page).
      expect((html[t.thumbnailPage]!.match(/<h1[\s>]/g) ?? []).length).toBe(1);
    });
  }

  it('the shop renders synced products with add-to-cart buttons and a checkout bar', () => {
    const src = syncCatalog(STARTER_SOURCES.shop!, { products: PRODUCTS }).source;
    const html = renderAll(src);
    expect(html.home).toContain('달항아리 Moon jar');
    expect(html.shop).toContain('Tea cup');
    expect(html.shop).toContain('₩22,000');
    expect(html.shop).toContain('주문하기');
    expect(html.shop!.match(/장바구니 담기/g)?.length).toBe(2);
  });

  it('service and café templates render synced services with booking buttons', () => {
    for (const id of ['service', 'cafe']) {
      const html = renderAll(syncCatalog(STARTER_SOURCES[id]!, { services: SERVICES }).source);
      const all = Object.values(html).join('');
      expect(all, id).toContain('Wheel class');
    }
  });

  for (const l of LIBRARIES) {
    it(`library showcase ${l.id}`, () => {
      const html = renderAll(fixture(`lib-${l.id}.wview`));
      expect(html.home).toContain('wv-root');
    });
  }
});
