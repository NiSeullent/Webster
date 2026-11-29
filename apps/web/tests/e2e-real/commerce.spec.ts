import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

/**
 * A09 real end-to-end flows (playwright.real.config.ts): business owner → shop from the official template →
 * products → catalog published into the site (sandbox compile); buyer → cart → checkout (fake provider) → owner sees
 * and fulfils the order; seller lists a template on the marketplace → buyer acquires, installs, publishes.
 */
const SHOTS = path.join(import.meta.dirname, '..', 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const WEB = `http://localhost:${process.env.WEB_PORT ?? '13009'}`;
const run = Date.now().toString(36);
const CSRF = { 'X-Webster-CSRF': '1', Origin: WEB };

async function shot(page: Page, name: string) {
  await page.waitForLoadState('networkidle');
  // Mobile-first: nothing on these screens may scroll horizontally at 390 px.
  const m = await page.evaluate(() => {
    const client = document.documentElement.clientWidth;
    const wide = Array.from(document.querySelectorAll<HTMLElement>('body *'))
      .filter((el) => el.getBoundingClientRect().right > client + 0.5 && getComputedStyle(el).position !== 'fixed' && !el.closest('dialog'))
      .slice(0, 3)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`);
    return { scroll: document.documentElement.scrollWidth, client, wide };
  });
  expect(m.scroll, `horizontal overflow on ${name}: ${m.wide.join(', ')}`).toBeLessThanOrEqual(m.client);
  await page.screenshot({ path: path.join(SHOTS, `a09-${name}.png`), fullPage: true });
}

async function register(browser: Browser, who: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto('/register');
  await page.getByLabel('Name').fill(`${who} ${run}`);
  await page.getByLabel('Handle').fill(`${who}_${run}`);
  await page.getByLabel('Email').fill(`${who}.${run}@example.com`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  return page;
}

async function api<T = Record<string, unknown>>(req: APIRequestContext, method: string, url: string, data?: unknown): Promise<T> {
  const res = await req.fetch(url, { method, headers: { ...CSRF, 'Content-Type': 'application/json' }, data: data === undefined ? undefined : JSON.stringify(data) });
  const body = await res.text();
  expect(res.status(), `${method} ${url}: ${body}`).toBeLessThan(300);
  return (body ? JSON.parse(body) : {}) as T;
}

test.describe.configure({ mode: 'serial' });

let ownerPage: Page;
let buyerPage: Page;
let businessId = '';
let siteId = '';

test('owner sets up a shop from the shop template, adds products and publishes the catalog', async ({ browser }) => {
  ownerPage = await register(browser, 'owner');
  const page = ownerPage;
  await page.goto('/business');
  await expect(page.getByRole('heading', { name: 'Set up your business' })).toBeVisible();
  await page.getByLabel('Business name').fill(`Glaze Lab ${run}`);
  await page.getByLabel('Category').selectOption('ceramics');
  await page.getByRole('button', { name: 'Create business' }).click();
  await expect(page.getByRole('tab', { name: 'Products' })).toBeVisible();
  const me = await api<{ id: string }>(page.request, 'GET', '/v1/me/business');
  businessId = me.id;

  await page.getByRole('tab', { name: 'Products' }).click();
  for (const [title, price, stock] of [['Moon jar', '32000', '5'], ['Tea cup', '18000', '']] as const) {
    await page.getByRole('button', { name: 'Add product' }).click();
    const sheet = page.getByRole('dialog', { name: 'New product' });
    await sheet.getByLabel('Title').fill(title);
    await sheet.getByLabel('Price (KRW)').fill(price);
    if (stock) await sheet.getByLabel('Stock').fill(stock);
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('button', { name: new RegExp(title) })).toBeVisible();
  }
  await shot(page, '01-owner-products');

  await page.getByRole('tab', { name: 'Overview' }).click();
  await page.getByRole('button', { name: 'Use Online shop' }).click();
  await expect(page.getByText(/is live/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Publish catalog to site' })).toBeVisible();
  const biz = await api<{ site_id: string }>(page.request, 'GET', '/v1/me/business');
  siteId = biz.site_id;
  expect(siteId).toMatch(/^sit_/);
  const site = await api<{ state: string; title: string }>(page.request, 'GET', `/v1/studio/sites/${siteId}`);
  expect(site.state).toBe('published');
  const file = await api<{ content: string }>(page.request, 'GET', `/v1/studio/sites/${siteId}/files/main.wview`);
  expect(file.content).toContain('@webster/templates/shop');
  expect(file.content).toContain(`name: "Glaze Lab ${run}"`);
  const products = await api<{ items: Array<{ id: string; title: string }> }>(page.request, 'GET', `/v1/businesses/${businessId}/products`);
  for (const p of products.items) expect(file.content).toContain(p.id);
  await shot(page, '02-owner-overview-site');

  // A price change is republished into the site.
  const tea = products.items.find((p) => p.title === 'Tea cup')!;
  await api(page.request, 'PATCH', `/v1/products/${tea.id}`, { price_amount: 19000 });
  await page.getByRole('button', { name: 'Publish catalog to site' }).click();
  await expect(page.getByText('Catalog published to your site')).toBeVisible({ timeout: 60_000 });
  const file2 = await api<{ content: string }>(page.request, 'GET', `/v1/studio/sites/${siteId}/files/main.wview`);
  expect(file2.content).toContain('price: 19000');
});

test('buyer adds to cart from the shop page and checks out; the owner sees and fulfils the order', async ({ browser }) => {
  buyerPage = await register(browser, 'buyer');
  const page = buyerPage;
  await page.goto(`/b/${businessId}`);
  await expect(page.getByRole('heading', { level: 1, name: `Glaze Lab ${run}` })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Visit site' })).toHaveAttribute('href', `/s/${siteId}`);
  await shot(page, '03-buyer-shop-page');
  await page.getByRole('button', { name: 'Add Moon jar to cart' }).click();
  await expect(page.getByText(/Added “Moon jar” · 1 in cart/)).toBeVisible();
  // webster.cart.add exactly as a site's BuyButton invokes it (runtime.md §7.6): POST /v1/cart/items with via_site_id.
  const products = await api<{ items: Array<{ id: string; title: string }> }>(page.request, 'GET', `/v1/businesses/${businessId}/products`);
  const tea = products.items.find((p) => p.title === 'Tea cup')!;
  const added = await api<{ quantity: number; item_count: number }>(page.request, 'POST', '/v1/cart/items', { product_id: tea.id, quantity: 1, via_site_id: siteId });
  expect(added.item_count).toBe(2);
  // Out of stock (5 Moon jars in stock).
  const oos = await page.request.fetch('/v1/cart/items', { method: 'POST', headers: { ...CSRF, 'Content-Type': 'application/json' }, data: JSON.stringify({ product_id: products.items.find((p) => p.title === 'Moon jar')!.id, quantity: 9 }) });
  expect(oos.status()).toBe(422);
  expect((await oos.json()).error.code).toBe('out_of_stock');

  await page.goto('/cart');
  await expect(page.getByRole('heading', { level: 2, name: `Glaze Lab ${run}` })).toBeVisible();
  await page.getByRole('button', { name: 'More Moon jar' }).click();
  await expect(page.getByLabel('Quantity of Moon jar')).toHaveText('2');
  await expect(page.getByText('Total · 3 items')).toBeVisible();
  await shot(page, '04-buyer-cart');
  await page.getByRole('button', { name: 'Check out' }).click();
  const dialog = page.getByRole('dialog', { name: 'Check out' });
  await dialog.getByLabel('Recipient name (optional)').fill('Buyer Kim');
  await dialog.getByLabel('Note to the seller (optional)').fill('Gift wrap, please');
  await dialog.getByRole('button', { name: /Place order/ }).click();
  await expect(page).toHaveURL(/\/orders\/ord_/);
  await expect(page.getByText('paid', { exact: true })).toBeVisible();
  await expect(page.getByText('Moon jar × 2')).toBeVisible();
  const orderId = page.url().split('/').pop()!;
  await shot(page, '05-buyer-order-paid');

  const owner = ownerPage;
  await owner.goto('/business');
  await owner.getByRole('tab', { name: 'Orders' }).click();
  await expect(owner.getByRole('link', { name: new RegExp(`buyer ${run}`) })).toBeVisible();
  await shot(owner, '06-owner-orders');
  await owner.getByRole('link', { name: new RegExp(`buyer ${run}`) }).click();
  await expect(owner).toHaveURL(new RegExp(`/orders/${orderId}`));
  await expect(owner.getByText('Note: “Gift wrap, please”')).toBeVisible();
  await owner.getByRole('button', { name: 'Mark fulfilled' }).click();
  await expect(owner.getByText('fulfilled', { exact: true })).toBeVisible();
  await shot(owner, '07-owner-order-fulfilled');
  // Stock was reserved by the checkout: 5 − 2.
  const moon = await api<{ stock: number }>(owner.request, 'GET', `/v1/products/${products.items.find((p) => p.title === 'Moon jar')!.id}`);
  expect(moon.stock).toBe(3);
});

const CARD_TEMPLATE = `webster 1.0

template NameCard(name: string, tagline: string = "") {
  site { kind: page }
  page home "Home" {
    Section(fill: viewport, justify: center, gap: $space.md) {
      Heading(level: 1) { name }
      Text(variant: lead) { tagline }
      FollowButton()
    }
  }
}
`;

test('seller lists a template; buyer acquires, installs it into a new project, publishes, and reviews it', async () => {
  const seller = ownerPage;
  // The seller's project uses the template (the listing's demo); Studio's editor is A07b's, so files go through the API.
  const proj = await api<{ id: string }>(seller.request, 'POST', '/v1/studio/sites', { kind: 'page', title: `Name card ${run}`, visibility: 'public' });
  await api(seller.request, 'PUT', `/v1/studio/sites/${proj.id}/files/tpl%2Fcard.wtemplate`, { content: CARD_TEMPLATE });
  await api(seller.request, 'PUT', `/v1/studio/sites/${proj.id}/files/main.wview`, {
    content: `webster 1.0\n\nimport template NameCard from "./tpl/card.wtemplate"\n\nsite {\n  title: "Name card ${run}"\n  template: NameCard(name: "Glaze Lab", tagline: "Hello")\n}\n`,
  });
  await api(seller.request, 'POST', `/v1/studio/sites/${proj.id}/versions`, { message: 'v1' });

  await seller.goto('/marketplace/sell');
  await seller.getByRole('button', { name: 'New listing' }).click();
  const sheet = seller.getByRole('dialog', { name: 'New listing' });
  await sheet.getByLabel('Project').selectOption(proj.id);
  await expect(sheet.getByLabel('Version').locator('option')).toHaveCount(2);
  await sheet.getByLabel('Version').selectOption({ index: 1 });
  await sheet.getByLabel('Entry').fill('NameCard');
  await sheet.getByLabel('Title').fill(`Name Card ${run}`);
  await sheet.getByLabel('Summary').fill('A one-page name card with a follow button');
  await shot(seller, '08-seller-new-listing');
  await sheet.getByRole('button', { name: 'Create listing' }).click();
  await expect(seller).toHaveURL(/\/marketplace\/lst_/, { timeout: 60_000 });
  const listingId = seller.url().split('/').pop()!;
  await expect(seller.getByRole('heading', { level: 1, name: `Name Card ${run}` })).toBeVisible();
  await expect(seller.getByText('entry')).toBeVisible();

  const buyer = buyerPage;
  await buyer.goto('/marketplace');
  await buyer.getByLabel('Search the marketplace').fill(`Name Card ${run}`);
  await buyer.getByRole('button', { name: 'Search' }).click();
  await expect(buyer.getByRole('link', { name: new RegExp(`Name Card ${run}`) })).toBeVisible();
  await shot(buyer, '09-buyer-marketplace');
  await buyer.getByRole('link', { name: new RegExp(`Name Card ${run}`) }).click();
  await buyer.getByRole('button', { name: 'Get for free' }).click();
  await expect(buyer.getByText('Added to your library')).toBeVisible();

  // Install into an existing project, then use it and publish (sandbox compile).
  const mine = await api<{ id: string }>(buyer.request, 'POST', '/v1/studio/sites', { kind: 'page', title: `My card ${run}`, visibility: 'public' });
  await buyer.reload();
  await buyer.getByRole('button', { name: 'Install into a project' }).click();
  const inst = buyer.getByRole('dialog', { name: 'Install into a project' });
  await inst.getByLabel('Project').selectOption(mine.id);
  await inst.getByRole('button', { name: 'Install' }).click();
  await expect(inst.getByText(/vendor\/name-card-/).first()).toBeVisible();
  await shot(buyer, '10-buyer-installed');
  const files = await api<{ items: Array<{ path: string }> }>(buyer.request, 'GET', `/v1/studio/sites/${mine.id}/files`);
  const tpl = files.items.find((f) => f.path.endsWith('tpl/card.wtemplate'))!;
  expect(tpl).toBeTruthy();
  await api(buyer.request, 'PUT', `/v1/studio/sites/${mine.id}/files/main.wview`, {
    content: `webster 1.0\n\nimport template NameCard from "./${tpl.path}"\n\nsite {\n  title: "My card ${run}"\n  template: NameCard(name: "Buyer ${run}")\n}\n`,
  });
  const v = await api<{ id: string }>(buyer.request, 'POST', `/v1/studio/sites/${mine.id}/versions`, { message: 'uses the template' });
  const pub = await api<{ pages: Array<{ key: string }> }>(buyer.request, 'POST', `/v1/studio/sites/${mine.id}/publish`, { version_id: v.id, confirm: true });
  expect(pub.pages.map((p) => p.key)).toEqual(['home']);
  await inst.getByRole('link', { name: 'Open in Studio' }).click();
  await expect(buyer).toHaveURL(new RegExp(`/studio/${mine.id}`));

  // "New site from this": createSite.from_acquisition_id copies the listing with its demo; it publishes as-is.
  await buyer.goto(`/marketplace/${listingId}`);
  await buyer.getByRole('button', { name: 'New site from this' }).click();
  await expect(buyer).toHaveURL(/\/studio\/sit_/);
  const fromAcq = buyer.url().split('/').pop()!;
  const v2 = await api<{ id: string }>(buyer.request, 'POST', `/v1/studio/sites/${fromAcq}/versions`, { message: 'from the marketplace' });
  await api(buyer.request, 'POST', `/v1/studio/sites/${fromAcq}/publish`, { version_id: v2.id, confirm: true });

  // Review.
  await buyer.goto(`/marketplace/${listingId}`);
  await buyer.getByRole('radio', { name: '5★' }).click();
  await buyer.getByRole('textbox', { name: 'Review' }).fill('Simple and it compiled on the first try.');
  await buyer.getByRole('button', { name: 'Post review' }).click();
  await expect(buyer.getByText('Thanks for the review')).toBeVisible();
  await expect(buyer.getByText('Simple and it compiled on the first try.')).toBeVisible();
  await expect(buyer.getByRole('button', { name: 'Post review' })).toHaveCount(0);
  await shot(buyer, '11-buyer-listing-reviewed');
});

test('seeded demo content: marketplace, shop and business dashboards', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email or handle').fill('dohyun.yoon');
  await page.getByLabel('Password').fill('webster-demo-2026');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  await page.goto('/business');
  await expect(page.getByRole('heading', { level: 2, name: 'Yoon Ceramics' })).toBeVisible();
  await shot(page, '12-seeded-business');
  await page.getByRole('tab', { name: 'Orders' }).click();
  await expect(page.getByRole('link', { name: /김지우/ })).toBeVisible();
  const biz = await api<{ id: string }>(page.request, 'GET', '/v1/me/business');
  await page.goto(`/b/${biz.id}`);
  await expect(page.getByRole('heading', { level: 3, name: '달항아리 Moon jar (S)' })).toBeVisible();
  await shot(page, '13-seeded-shop');
  await page.goto('/marketplace');
  await expect(page.getByRole('link', { name: /Sage & Clay design/ })).toBeVisible();
  await shot(page, '14-seeded-marketplace');
});
