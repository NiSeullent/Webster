import { expect, test } from '@playwright/test';
import { api, publishSite, raw, register, signedIn, run, type Account } from './w2.helpers';

/**
 * G4.Business + G4.Marketplace + G8.4 (web): Archive a product (deleteProduct, confirm) → getProduct 404 for others and gone
 * from /b/<id>, kept under Archived for the owner and restorable;
 * editing a service persists (updateService); the seller publishes a new listing version from /marketplace/sell and it
 * appears in the versions list, then withdraws a listing; a reviewer edits and deletes their own review; collection
 * items are reordered and annotated (updateCollectionItem); short links of a profile, collection and listing redirect.
 */
test.describe.configure({ mode: 'serial' });

let seller: Account;
let buyer: Account;
let cardA = '';

const CARD = (title: string) => `webster 1.0

template NameCard(name: string, tagline: string = "") {
  site { kind: page }
  page home "Home" {
    Section(fill: viewport, justify: center, gap: $space.md) {
      Heading(level: 1) { name }
      Text(variant: lead) { "${title}" }
    }
  }
}
`;

test.beforeAll(async () => {
  seller = await register('sell', `Seo Seller ${run}`);
  buyer = await register('buyr', `Bo Buyer ${run}`);
});

test('business: archive (deleteProduct) and restore a product, edit a service', async ({ browser }) => {
  const biz = await api<{ id: string }>(seller.token, 'PUT', '/v1/me/business', { name: `Seo Ceramics ${run}`, category: 'ceramics' });
  const product = await api<{ id: string }>(seller.token, 'POST', '/v1/me/business/products', { title: `Bowl ${run}`, price_amount: 12000 });
  const service = await api<{ id: string }>(seller.token, 'POST', '/v1/me/business/services', {
    title: `Wheel class ${run}`,
    duration_minutes: 60,
    capacity: 2,
    availability: { mon: [{ start: '10:00', end: '12:00' }] },
  });
  const { ctx, page } = await signedIn(browser, seller);
  await page.goto('/business');
  await page.getByRole('tab', { name: 'Products' }).click();
  await page.getByRole('button', { name: new RegExp(`Bowl ${run}`) }).click();
  const sheet = page.getByRole('dialog', { name: 'Edit product' });
  // deleteProduct is "Archive a product" (OpenAPI): the UI says Archive and explains what that means.
  const confirmText = new Promise<string>((resolve) => page.once('dialog', (d) => resolve(d.message())));
  const archived = page.waitForResponse((r) => r.url().endsWith(`/v1/products/${product.id}`) && r.request().method() === 'DELETE');
  await expect(sheet.getByRole('button', { name: 'Delete' })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Archive' }).click(); // the confirm() is accepted by the dialog handler
  expect(await confirmText).toMatch(/nobody else can open it.*Archived.*active again/s);
  expect((await archived).status()).toBe(204);
  await expect(sheet).toBeHidden();
  // Gone for everyone else (404, not listed); the owner keeps it as archived, listed only under Archived.
  expect((await raw(buyer.token, 'GET', `/v1/products/${product.id}`)).status).toBe(404);
  expect((await raw(null, 'GET', `/v1/products/${product.id}`)).status).toBe(404);
  const publicList = await api<{ items: Array<{ id: string }> }>(null, 'GET', `/v1/businesses/${biz.id}/products`);
  expect(publicList.items.map((x) => x.id)).not.toContain(product.id);
  expect((await api<{ status: string }>(seller.token, 'GET', `/v1/products/${product.id}`)).status).toBe('archived');
  const products = page.getByRole('list', { name: 'Products' });
  await expect(page.getByRole('button', { name: new RegExp(`Bowl ${run}`) })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Archived' }).click();
  await expect(products.getByRole('button', { name: new RegExp(`Bowl ${run}`) })).toBeVisible();
  const b = await signedIn(browser, buyer);
  await b.page.goto(`/b/${biz.id}`);
  await expect(b.page.getByRole('heading', { level: 1, name: `Seo Ceramics ${run}` })).toBeVisible();
  await expect(b.page.getByText(`Bowl ${run}`)).toHaveCount(0);

  // Archive is reversible: the owner makes it active again (updateProduct) and others can open it once more.
  await products.getByRole('button', { name: new RegExp(`Bowl ${run}`) }).click();
  await expect(sheet.getByRole('button', { name: 'Archive' })).toHaveCount(0); // already archived
  await sheet.getByRole('radio', { name: 'Active' }).click();
  const restored = page.waitForResponse((r) => r.url().endsWith(`/v1/products/${product.id}`) && r.request().method() === 'PATCH' && r.ok());
  await sheet.getByRole('button', { name: 'Save' }).click();
  await restored;
  expect((await api<{ status: string }>(buyer.token, 'GET', `/v1/products/${product.id}`)).status).toBe('active');
  await b.page.reload();
  await expect(b.page.getByText(`Bowl ${run}`).first()).toBeVisible();

  // Edit the service.
  await page.getByRole('tab', { name: 'Services' }).click();
  await page.getByRole('button', { name: `Edit Wheel class ${run}` }).click();
  const svc = page.getByRole('dialog', { name: 'Edit service' });
  await svc.getByLabel('Title').fill(`Wheel class II ${run}`);
  await svc.getByLabel('Duration (min)').fill('90');
  await svc.getByLabel('Price').fill('45000');
  await svc.getByRole('button', { name: 'tue' }).click();
  const saved = page.waitForResponse((r) => r.url().endsWith(`/v1/services/${service.id}`) && r.request().method() === 'PATCH' && r.ok());
  await svc.getByRole('button', { name: 'Save' }).click();
  await saved;
  const s = await api<{ title: string; duration_minutes: number; price: { amount: number } | null; availability: Record<string, unknown> }>(seller.token, 'GET', `/v1/services/${service.id}`);
  expect([s.title, s.duration_minutes, s.price?.amount]).toEqual([`Wheel class II ${run}`, 90, 45000]);
  expect(Object.keys(s.availability)).toEqual(expect.arrayContaining(['mon', 'tue']));
  await expect(page.getByText(`Wheel class II ${run}`)).toBeVisible();
  await b.ctx.close();
  await ctx.close();
});

test('marketplace: new version from /marketplace/sell, withdraw a listing, edit and delete a review', async ({ browser }) => {
  const proj = await api<{ id: string }>(seller.token, 'POST', '/v1/studio/sites', { kind: 'page', title: `Card project ${run}`, visibility: 'public' });
  await api(seller.token, 'PUT', `/v1/studio/sites/${proj.id}/files/tpl%2Fcard.wtemplate`, { content: CARD('first') });
  const main = `webster 1.0\n\nimport template NameCard from "./tpl/card.wtemplate"\n\nsite {\n  title: "Card ${run}"\n  template: NameCard(name: "Seo")\n}\n`;
  await api(seller.token, 'PUT', `/v1/studio/sites/${proj.id}/files/main.wview`, { content: main });
  const v1 = await api<{ id: string }>(seller.token, 'POST', `/v1/studio/sites/${proj.id}/versions`, { message: 'v1' });
  const mk = (title: string) =>
    api<{ id: string }>(seller.token, 'POST', '/v1/marketplace/listings', {
      kind: 'template',
      title,
      summary: 'Name card',
      source_site_id: proj.id,
      price_amount: 0,
      license: 'personal',
      first_version: { source_version_id: v1.id, version: '1.0.0', entry: 'NameCard' },
    });
  const listing = await mk(`Card A ${run}`);
  const doomed = await mk(`Card B ${run}`);
  cardA = listing.id;
  for (const l of [listing, doomed]) await api(seller.token, 'PATCH', `/v1/marketplace/listings/${l.id}`, { status: 'published' });
  // A second project version with a change.
  await api(seller.token, 'PUT', `/v1/studio/sites/${proj.id}/files/tpl%2Fcard.wtemplate`, { content: CARD('second') });
  await api(seller.token, 'POST', `/v1/studio/sites/${proj.id}/versions`, { message: 'v2' });

  const { ctx, page } = await signedIn(browser, seller);
  await page.goto('/marketplace/sell');
  await page.getByRole('button', { name: `New version of Card A ${run}` }).click();
  const sheet = page.getByRole('dialog', { name: `New version of Card A ${run}` });
  await sheet.getByRole('combobox', { name: 'Project', exact: true }).selectOption(proj.id);
  await expect(sheet.getByRole('combobox', { name: 'Project version' }).locator('option')).toHaveCount(3);
  await sheet.getByRole('combobox', { name: 'Project version' }).selectOption({ index: 1 });
  await expect(sheet.getByLabel('Version number')).toHaveValue('1.1.0');
  await sheet.getByLabel('Changelog').fill('Second tagline');
  const created = page.waitForResponse((r) => r.url().endsWith(`/v1/marketplace/listings/${listing.id}/versions`) && r.request().method() === 'POST');
  await sheet.getByRole('button', { name: 'Publish version' }).click();
  expect((await created).status()).toBe(201);
  await page.goto(`/marketplace/${listing.id}`);
  const versions = page.getByRole('list', { name: 'Versions' });
  await expect(versions.getByText('v1.1.0 (current)')).toBeVisible();
  await expect(versions.getByText('v1.0.0', { exact: true })).toBeVisible();
  const lv = await api<{ items: Array<{ version: string }> }>(null, 'GET', `/v1/marketplace/listings/${listing.id}/versions`);
  expect(lv.items.map((v) => v.version)).toEqual(expect.arrayContaining(['1.0.0', '1.1.0']));

  // Withdraw a listing from /marketplace/sell: it leaves the browse list.
  await page.goto('/marketplace/sell');
  const gone = page.waitForResponse((r) => r.url().endsWith(`/v1/marketplace/listings/${doomed.id}`) && r.request().method() === 'DELETE');
  await page.getByRole('button', { name: `Withdraw Card B ${run}` }).click();
  expect((await gone).status()).toBe(204);
  await expect(page.getByRole('link', { name: new RegExp(`Card B ${run}`) })).toHaveCount(0);
  const browse = await api<{ items: Array<{ id: string }> }>(null, 'GET', `/v1/marketplace/listings?q=${encodeURIComponent(`Card B ${run}`)}`);
  expect(browse.items.map((x) => x.id)).not.toContain(doomed.id);
  await ctx.close();

  // The buyer gets the listing, reviews it, edits, then deletes the review.
  await api(buyer.token, 'POST', `/v1/marketplace/listings/${listing.id}/acquire`, {});
  const b = await signedIn(browser, buyer);
  await b.page.goto(`/marketplace/${listing.id}`);
  const form = b.page.getByRole('form', { name: 'Write a review' });
  await form.getByRole('radio', { name: '4★' }).click();
  await form.getByLabel('Review').fill(`Nice card ${run}`);
  await form.getByRole('button', { name: 'Post review' }).click();
  const reviews = b.page.getByRole('list', { name: 'Reviews' });
  await expect(reviews.getByText(`Nice card ${run}`)).toBeVisible();
  await b.page.getByRole('button', { name: 'Edit review' }).click();
  await b.page.getByRole('radiogroup', { name: 'Edit rating' }).getByRole('radio', { name: '5★' }).click();
  await b.page.getByLabel('Edit review').fill(`Great card ${run}`);
  const upd = b.page.waitForResponse((r) => /\/v1\/marketplace\/reviews\/[^/]+$/.test(r.url()) && r.request().method() === 'PATCH' && r.ok());
  await b.page.getByRole('button', { name: 'Save review' }).click();
  await upd;
  await expect(reviews.getByText(`Great card ${run}`)).toBeVisible();
  let list = await api<{ items: Array<{ body: string; rating: number }> }>(null, 'GET', `/v1/marketplace/listings/${listing.id}/reviews`);
  expect(list.items.map((r) => [r.body, r.rating])).toContainEqual([`Great card ${run}`, 5]);
  const del = b.page.waitForResponse((r) => /\/v1\/marketplace\/reviews\/[^/]+$/.test(r.url()) && r.request().method() === 'DELETE');
  await b.page.getByRole('button', { name: 'Delete review' }).click();
  expect((await del).status()).toBe(204);
  await expect(reviews.getByText(`Great card ${run}`)).toHaveCount(0);
  list = await api(null, 'GET', `/v1/marketplace/listings/${listing.id}/reviews`);
  expect(list.items.map((r) => r.body)).not.toContain(`Great card ${run}`);
  await b.ctx.close();
});

test('collections: reorder and annotate items (updateCollectionItem); short links of a profile, collection and listing redirect', async ({ browser }) => {
  const s1 = await publishSite(seller, `First ${run}`);
  const s2 = await publishSite(seller, `Second ${run}`);
  const col = await api<{ id: string }>(buyer.token, 'POST', '/v1/collections', { title: `Mix ${run}`, visibility: 'public' });
  for (const s of [s1, s2]) await api(buyer.token, 'POST', `/v1/collections/${col.id}/items`, { target_type: 'site', target_id: s });
  const order = async () => (await api<{ items: Array<{ target_id: string; note: string | null }> }>(buyer.token, 'GET', `/v1/collections/${col.id}/items`)).items;
  const before = (await order()).map((i) => i.target_id);
  const { ctx, page } = await signedIn(browser, buyer);
  await page.goto(`/collections/${col.id}`);
  const lastTitle = before[1] === s1 ? `First ${run}` : `Second ${run}`;
  const moved = page.waitForResponse((r) => r.url().includes(`/v1/collections/${col.id}/items/site/`) && r.request().method() === 'PATCH' && r.ok());
  await page.getByRole('button', { name: `Move ${lastTitle} up` }).click();
  await moved;
  expect((await order()).map((i) => i.target_id)).toEqual([before[1], before[0]]);
  await page.getByRole('button', { name: `Note for ${lastTitle}` }).click();
  const dlg = page.getByRole('dialog', { name: 'Note' });
  await dlg.getByLabel('Note').fill('Best one');
  await dlg.getByRole('button', { name: 'Save note' }).click();
  await expect(dlg).toBeHidden();
  expect((await order())[0]!.note).toBe('Best one');
  await page.reload();
  await expect(page.getByText('Best one')).toBeVisible();
  await ctx.close();

  // A6.10b: short links of non-site targets redirect to their in-app pages.
  for (const [type, id, path] of [
    ['profile', seller.id, `/u/${seller.id}`],
    ['collection', col.id, `/collections/${col.id}`],
    ['listing', cardA, `/marketplace/${cardA}`],
  ] as const) {
    const link = await api<{ code: string }>(buyer.token, 'POST', '/v1/share/links', { target_type: type, target_id: id, channel: 'link' });
    const res = await fetch(`${process.env.WEB_ORIGIN ?? `http://localhost:${process.env.WEB_PORT ?? '13005'}`}/c/${link.code}`, { redirect: 'manual' });
    expect(res.status, `${type} short link`).toBe(307);
    expect(new URL(res.headers.get('location')!, 'http://x').pathname).toBe(path);
  }
});
