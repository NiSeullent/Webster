// Shop focus (src/features/shop-focus.ts): Explore's product and service hits open `/b/<businessId>?focus=…`, and the
// shop page reads the parameter and shows the focused product or service first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseShopFocus, shopFocusRoute } from '../src/features/shop-focus.ts';

const BIZ = `biz_${'1'.repeat(26)}`;
const PRD = `prd_${'2'.repeat(26)}`;
const SVC = `svc_${'3'.repeat(26)}`;

test('route builder and parser round-trip product and service focus', () => {
  assert.equal(shopFocusRoute(BIZ, { kind: 'product', id: PRD }), `/b/${BIZ}?focus=product%3A${PRD}`);
  assert.equal(shopFocusRoute(BIZ), `/b/${BIZ}`);
  for (const f of [{ kind: 'product', id: PRD }, { kind: 'service', id: SVC }]) {
    const q = new URL(shopFocusRoute(BIZ, f), 'https://x').searchParams.get('focus');
    assert.deepEqual(parseShopFocus(q), f);
  }
  assert.deepEqual(parseShopFocus(`product:${PRD}`), { kind: 'product', id: PRD });
});

test('invalid focus values are ignored', () => {
  for (const v of [undefined, null, '', 'product', `service:${PRD}`, `product:${SVC}`, 'product:prd_short', `listing:${PRD}`, ['x']]) assert.equal(parseShopFocus(v), null, String(v));
});

test('explore uses the builder and b/[businessId] passes focus to the shop page', () => {
  const explore = readFileSync(new URL('../src/app/(tabs)/explore.tsx', import.meta.url), 'utf8');
  assert.match(explore, /shopFocusRoute\(h\.product!\.business_id, \{ kind: 'product'/);
  assert.match(explore, /shopFocusRoute\(h\.service!\.business_id, \{ kind: 'service'/);
  const route = readFileSync(new URL('../src/app/b/[businessId].tsx', import.meta.url), 'utf8');
  assert.match(route, /parseShopFocus\(focus\)/);
  const shop = readFileSync(new URL('../src/features/Commerce.tsx', import.meta.url), 'utf8');
  assert.match(shop, /'getProduct'/);
  assert.match(shop, /'getService'/);
  assert.match(shop, /'listServices'/);
});
