import { expect, test, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';

/**
 * G8.4 (Art. 11, every API operation has a client): the read operations that only these screens call, driven through
 * the real web app (`next start`, 13005) against the real Go API (18005):
 *   getProduct (/products/<id>), getService (/services/<id>), getCart (cart re-read after a failed checkout),
 *   getPayment (/payments/<id>) and getRelationship (profile buttons re-read after Follow).
 * Each test waits for the browser's own request to the operation's path, so it fails if the screen stops calling it.
 */
const API = `http://localhost:${process.env.API_PORT ?? '18005'}`;
const WEB = `http://localhost:${process.env.WEB_PORT ?? '13005'}`;
const run = Date.now().toString(36).slice(-6);

interface Account {
  id: string;
  handle: string;
  token: string;
}

async function api<T = Record<string, unknown>>(token: string | null, method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(API + p, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

async function register(prefix: string, name: string): Promise<Account> {
  const handle = `${prefix}_${run}`;
  const r = await api<{ token: string; user: { id: string } }>(null, 'POST', '/v1/auth/register', {
    email: `${handle}@e2e.webster.test`,
    password: 'correct horse battery staple',
    handle,
    display_name: name,
    client_kind: 'web',
  });
  return { id: r.user.id, handle, token: r.token };
}

async function signedIn(browser: Browser, who: Account): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await ctx.addCookies([{ name: 'wst', value: who.token, url: WEB, httpOnly: true, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  return { ctx, page };
}

/** The browser's GET of exactly `path` (no sub-resource), e.g. /v1/products/prd_… but not /v1/products/prd_…/x. */
const getOf = (path: string) => (r: Request) => r.method() === 'GET' && new URL(r.url()).pathname === path;

async function noHorizontalOverflow(page: Page) {
  const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(m.scroll, `horizontal overflow on ${page.url()}`).toBeLessThanOrEqual(m.client);
}

test.describe.configure({ mode: 'serial' });

let seller: Account;
let buyer: Account;
let productId: string;
let serviceId: string;
const shop = `Corner Shop ${run}`;

test.beforeAll(async () => {
  seller = await register('shop', `Shop Owner ${run}`);
  buyer = await register('buyer', `Buyer ${run}`);
  await api(seller.token, 'PUT', '/v1/me/business', { name: shop, category: 'cafe', accepts_orders: true, accepts_bookings: true });
  productId = (await api<{ id: string }>(seller.token, 'POST', '/v1/me/business/products', { title: `Mug ${run}`, description: 'Stoneware, 350 ml.', price_amount: 12000, stock: 5, status: 'active' })).id;
  serviceId = (await api<{ id: string }>(seller.token, 'POST', '/v1/me/business/services', { title: `Pottery lesson ${run}`, description: 'Two people at the wheel.', duration_minutes: 90, price_amount: 30000, status: 'active' })).id;
});

test('product screen (getProduct) adds to the cart; a failed checkout re-reads the cart (getCart)', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser, buyer);
  const read = page.waitForRequest(getOf(`/v1/products/${productId}`));
  await page.goto(`/products/${productId}`);
  await read;
  await expect(page.getByRole('heading', { name: `Mug ${run}` })).toBeVisible();
  await expect(page.getByText('Stoneware, 350 ml.')).toBeVisible();
  await noHorizontalOverflow(page);
  await page.getByRole('button', { name: `Add Mug ${run} to cart` }).click();
  await expect(page.getByText(/in cart/)).toBeVisible();

  // The cart line links back to the product screen.
  await page.goto('/cart');
  await expect(page.getByRole('link', { name: `Mug ${run}` })).toHaveAttribute('href', `/products/${productId}`);

  // The seller sells out meanwhile: the checkout fails, and the cart is re-read from the server (getCart).
  await api(seller.token, 'PATCH', `/v1/products/${productId}`, { stock: 0 });
  const carts = await api<{ items: Array<{ id: string }> }>(buyer.token, 'GET', '/v1/carts');
  const cartId = carts.items[0]!.id;
  await page.getByRole('button', { name: 'Check out' }).click();
  const reread = page.waitForRequest(getOf(`/v1/carts/${cartId}`));
  await page.getByRole('button', { name: /Place order/ }).click();
  await reread;
  await expect(page.getByText('Not enough stock for this item.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText(/not available/)).toBeVisible();
  await ctx.close();
});

test('payment screen (getPayment) shows the settled payment of a checkout and links to the order', async ({ browser }) => {
  await api(seller.token, 'PATCH', `/v1/products/${productId}`, { stock: 5 });
  const carts = await api<{ items: Array<{ id: string }> }>(buyer.token, 'GET', '/v1/carts');
  const result = await api<{ order: { id: string }; payment: { id: string } }>(buyer.token, 'POST', '/v1/checkout', { cart_id: carts.items[0]!.id }, { 'Idempotency-Key': `e2e-${run}-pay` });
  const { ctx, page } = await signedIn(browser, buyer);
  const read = page.waitForRequest(getOf(`/v1/payments/${result.payment.id}`));
  await page.goto(`/payments/${result.payment.id}`);
  await read;
  await expect(page.getByText('succeeded')).toBeVisible();
  await expect(page.getByRole('link', { name: 'View order' })).toHaveAttribute('href', `/orders/${result.order.id}`);
  // The order's line links to the product screen.
  await page.getByRole('link', { name: 'View order' }).click();
  await expect(page.getByRole('link', { name: `Mug ${run}` })).toHaveAttribute('href', `/products/${productId}`);
  await ctx.close();
});

test('service screen (getService) opens the booking sheet; the booking row links back to it', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser, buyer);
  const read = page.waitForRequest(getOf(`/v1/services/${serviceId}`));
  await page.goto(`/services/${serviceId}`);
  await read;
  await expect(page.getByRole('heading', { name: `Pottery lesson ${run}` })).toBeVisible();
  await expect(page.getByText('90 min')).toBeVisible();
  await noHorizontalOverflow(page);
  await page.getByRole('button', { name: 'Book' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');

  await api(buyer.token, 'POST', `/v1/services/${serviceId}/bookings`, { note: 'e2e' });
  await page.goto('/orders');
  await page.getByRole('tab', { name: 'Bookings' }).or(page.getByRole('radio', { name: 'Bookings' })).first().click();
  await expect(page.getByRole('link', { name: new RegExp(`Pottery lesson ${run}`) })).toHaveAttribute('href', `/services/${serviceId}`);
  await expect(page.getByRole('button', { name: `Cancel booking of Pottery lesson ${run}` })).toBeVisible();
  await ctx.close();
});

test('profile buttons re-read the relationship after Follow (getRelationship)', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser, buyer);
  await page.goto(`/u/${seller.id}`);
  const reread = page.waitForRequest(getOf(`/v1/users/${seller.id}/relationship`));
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await reread;
  await expect(page.getByRole('button', { name: 'Following' })).toBeVisible();
  await ctx.close();
});
