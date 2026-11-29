/**
 * In-site purchase E2E (A10 backlog #17): the seeded, published shop site (Yoon Ceramics, `@webster/templates/shop`,
 * real product ids synced by the seeder) in the player → the site's own BuyButton (`webster.cart.add` with
 * `via_site_id`) → the site's CheckoutBar (`webster.checkout`, host confirmation) → fake payment provider → a paid
 * order that the shop owner sees in the business dashboard.
 */
import { expect, test } from '@playwright/test';
import { CURRENT, SEED_PASSWORD, isTouch, loginApi, ok, registerApi, settled, shot, signedIn } from './helpers';

test('buyer purchases inside the published shop site; the owner sees the order', async ({ browser }) => {
  const run = `${test.info().project.name.slice(0, 1)}${Date.now().toString(36).slice(-6)}`;
  const view = isTouch() ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } };
  const owner = await loginApi('dohyun.yoon', SEED_PASSWORD);
  const buyer = await registerApi(`buyer_${run}`, `Buyer ${run}`);

  const sites = await ok<{ items: Array<{ id: string; kind: string; title: string }> }>(null, 'GET', `/v1/users/${owner.id}/sites`);
  const shop = sites.items.find((s) => s.kind === 'business');
  expect(shop, 'seeded shop site').toBeTruthy();
  const biz = await ok<{ id: string; accepts_orders: boolean }>(owner.token, 'GET', '/v1/me/business');
  expect(biz.accepts_orders).toBe(true);
  const ps = await ok<{ business_id: string | null; pages: Array<{ slug: string; key: string }> }>(buyer.token, 'GET', `/v1/sites/${shop!.id}`);
  expect(ps.business_id).toBe(biz.id);
  const shopPage = ps.pages.find((p) => p.key === 'shop')!;

  const { ctx, page } = await signedIn(browser, buyer, view);
  await page.goto(`/s/${shop!.id}/${shopPage.slug}`);
  const slot = page.getByTestId('site-player-slot');
  await expect(slot).toHaveAttribute('data-status', 'ready');
  await settled(page);
  const site = page.locator(`${CURRENT} [data-wv-scroller]`);

  // The site's BuyButton (ProductTile) → webster.cart.add through the platform host.
  const added = page.waitForResponse((r) => r.url().endsWith('/v1/cart/items') && r.request().method() === 'POST');
  const buy = site.getByRole('button', { name: '장바구니 담기' }).first();
  await buy.scrollIntoViewIfNeeded();
  await buy.click();
  const addRes = await added;
  expect(addRes.status()).toBe(200);
  expect(addRes.request().postDataJSON()).toMatchObject({ via_site_id: shop!.id });
  await expect(page.getByText('장바구니에 담았어요').first()).toBeVisible();
  await shot(page, '20-shop-added', { overflow: false });

  // The site's CheckoutBar → webster.checkout → host confirmation → checkout with the fake provider.
  const checkoutBtn = site.getByRole('button', { name: /Checkout/ });
  await checkoutBtn.scrollIntoViewIfNeeded();
  await checkoutBtn.click();
  const dialog = page.getByRole('dialog', { name: 'Check out' });
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(400); // sheet transition
  await shot(page, '21-shop-checkout-confirm', { overflow: false });
  const checkedOut = page.waitForResponse((r) => r.url().endsWith('/v1/checkout') && r.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Place order' }).click();
  const res = await checkedOut;
  expect(res.status(), await res.text()).toBeLessThan(300);
  const result = (await res.json()) as { order: { id: string; status: string }; payment: { status: string; provider: string } };
  expect(result.payment.provider).toBe('fake');
  expect(result.payment.status).toBe('succeeded');
  await expect(page.getByText('주문이 접수됐어요').first()).toBeVisible();
  // The player never left the shop site.
  await expect(slot).toHaveAttribute('data-site-id', shop!.id);

  // The buyer's orders and the owner's dashboard show the paid order.
  const mine = await ok<{ items: Array<{ id: string; status: string }> }>(buyer.token, 'GET', '/v1/orders');
  expect(mine.items.map((o) => [o.id, o.status])).toContainEqual([result.order.id, 'paid']);
  const sellerOrders = await ok<{ items: Array<{ id: string; status: string }> }>(owner.token, 'GET', '/v1/me/business/orders');
  expect(sellerOrders.items.map((o) => o.id)).toContain(result.order.id);
  await ctx.close();

  const o = await signedIn(browser, owner, view);
  await o.page.goto('/business');
  await o.page.getByRole('tab', { name: 'Orders' }).click();
  await expect(o.page.getByRole('link', { name: new RegExp(`Buyer ${run}`) })).toBeVisible();
  await shot(o.page, '22-owner-orders');
  await o.page.getByRole('link', { name: new RegExp(`Buyer ${run}`) }).click();
  await expect(o.page).toHaveURL(new RegExp(`/orders/${result.order.id}`));
  await expect(o.page.getByText('paid', { exact: true }).first()).toBeVisible();
  await shot(o.page, '23-owner-order');
  await o.ctx.close();
});
