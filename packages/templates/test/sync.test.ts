import { describe, expect, it } from 'vitest';
import { STARTER_SOURCES, catalogBlock, catalogSlots, hasCatalogBlock, syncCatalog, wvString } from '../src/index.js';
import { compileMain, errors, fixture } from './helpers.js';

const PRODUCTS = [
  { id: 'prd_01JC0FFEE0000000000000000A', title: '달항아리 Moon jar', price: 48000, currency: 'KRW', compareAt: 52000, badge: 'NEW', description: '백자 18cm {한정} "수제" \\ 1점' },
  { id: 'prd_01JC0FFEE0000000000000000B', title: 'Tea cup', price: 18000, soldOut: true },
];
const SERVICES = [
  { id: 'svc_01JC0FFEE0000000000000000A', title: 'Wheel class', minutes: 120, price: 65000, description: 'Two hours at the wheel.' },
  { id: 'svc_01JC0FFEE0000000000000000B', title: 'Studio visit', minutes: 30, price: null },
];

describe('catalog sync', () => {
  it('produces the shared block format (fixture also checked by the Go seeder)', () => {
    expect(catalogBlock('products', PRODUCTS) + '\n' + catalogBlock('services', SERVICES) + '\n').toBe(fixture('catalog-block.wview'));
  });

  it('escapes strings so they never interpolate', () => {
    expect(wvString('a{b}"c\\d\ne')).toBe('"a\\{b\\}\\"c\\\\d e"');
    expect(wvString('x'.repeat(500)).length).toBe(202);
  });

  it('replaces the block in place and keeps the rest of the source', () => {
    const src = STARTER_SOURCES.shop!;
    expect(catalogSlots(src)).toEqual(['products']);
    const a = syncCatalog(src, { products: PRODUCTS });
    expect(a.changed).toBe(true);
    expect(a.appended).toEqual([]);
    expect(a.source).toContain('prd_01JC0FFEE0000000000000000A');
    expect(a.source.startsWith(src.slice(0, src.indexOf('// webster:catalog')))).toBe(true);
    const b = syncCatalog(a.source, { products: [] });
    expect(b.source).toBe(src);
    expect(syncCatalog(a.source, { products: PRODUCTS }).changed).toBe(false);
  });

  it('appends a missing block unless told not to', () => {
    const src = STARTER_SOURCES.gallery!;
    expect(hasCatalogBlock(src, 'products')).toBe(false);
    expect(syncCatalog(src, { products: PRODUCTS }, { append: false }).changed).toBe(false);
    const r = syncCatalog(STARTER_SOURCES.cafe!.replace(/\/\/ webster:catalog[\s\S]*$/, ''), { services: SERVICES });
    expect(r.appended).toEqual(['services']);
    expect(errors(compileMain(r.source))).toEqual([]);
  });

  it('synced shop, café, service and creator sites compile and carry the ids in the WIR', () => {
    for (const id of ['shop', 'creator']) {
      const r = compileMain(syncCatalog(STARTER_SOURCES[id]!, { products: PRODUCTS }).source);
      expect(errors(r), id).toEqual([]);
      expect(JSON.stringify(r.wir)).toContain('prd_01JC0FFEE0000000000000000A');
    }
    for (const id of ['cafe', 'service']) {
      const r = compileMain(syncCatalog(STARTER_SOURCES[id]!, { services: SERVICES }).source);
      expect(errors(r), id).toEqual([]);
      expect(JSON.stringify(r.wir)).toContain('svc_01JC0FFEE0000000000000000B');
    }
  });
});
