import { expect, test, type Page } from '@playwright/test';
import { api, axe, createAdmin, publishSite, raw, register, signedIn, run, type Account } from './w2.helpers';

/**
 * G4.Report + A9.6 (web): reporting content (comment, guestbook entry, collection, product, service, listing, review)
 * through the existing ReportSheet; the moderation console (/admin) for an admin made by `webster admin create-admin`:
 * report queue → resolve with remove_content (content 404 for others) → actions → Reverse (content back) → audit log
 * filtered by target → role grant / revoke; a normal user gets a 403 screen and no admin nav entry. Also the site
 * owner's Pin / Delete on /engage/comments (G4.Comments.owner-moderation).
 */
test.describe.configure({ mode: 'serial' });

let owner: Account; // jiwoo: owns the site, shop and listing
let reporter: Account; // minseo
let siteId: string;
let commentId: string;
let entryId: string;
let collectionId: string;
let productId: string;
let serviceId: string;
let listingId: string;
let reviewId: string;
let businessId: string;

const CARD_TEMPLATE = `webster 1.0

template NameCard(name: string, tagline: string = "") {
  site { kind: page }
  page home "Home" {
    Section(fill: viewport, justify: center, gap: $space.md) {
      Heading(level: 1) { name }
      Text(variant: lead) { tagline }
    }
  }
}
`;

async function report(page: Page, reason = 'Spam') {
  const sheet = page.getByRole('dialog', { name: /^Report / });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('radio', { name: reason }).check();
  const done = page.waitForResponse((r) => r.url().endsWith('/v1/reports') && r.request().method() === 'POST');
  await sheet.getByRole('button', { name: 'Report', exact: true }).click();
  const res = await done;
  expect(res.status(), await res.text()).toBe(201);
  await expect(sheet).toBeHidden();
}

test.beforeAll(async () => {
  owner = await register('jiwoo', `Jiwoo Kim ${run}`);
  reporter = await register('minseo', `Minseo Lee ${run}`);
  siteId = await publishSite(owner, `Jiwoo garden ${run}`);
  commentId = (await api<{ id: string }>(reporter.token, 'POST', '/v1/comments', { target_type: 'site', target_id: siteId, body: `Minseo was here ${run}` })).id;
  // Owner content for the report targets.
  const me = await api<{ guestbook_id: string }>(reporter.token, 'GET', '/v1/auth/me');
  entryId = (await api<{ id: string }>(owner.token, 'POST', `/v1/guestbooks/${me.guestbook_id}/entries`, { body: `Hello from Jiwoo ${run}` })).id;
  collectionId = (await api<{ id: string }>(owner.token, 'POST', '/v1/collections', { title: `Jiwoo picks ${run}`, visibility: 'public' })).id;
  businessId = (await api<{ id: string }>(owner.token, 'PUT', '/v1/me/business', { name: `Jiwoo Studio ${run}`, category: 'ceramics' })).id;
  productId = (await api<{ id: string }>(owner.token, 'POST', '/v1/me/business/products', { title: `Moon jar ${run}`, price_amount: 32000 })).id;
  serviceId = (
    await api<{ id: string }>(owner.token, 'POST', '/v1/me/business/services', { title: `Glaze class ${run}`, duration_minutes: 60, capacity: 2, availability: { mon: [{ start: '10:00', end: '12:00' }] } })
  ).id;
  const proj = await api<{ id: string }>(owner.token, 'POST', '/v1/studio/sites', { kind: 'page', title: `Name card ${run}`, visibility: 'public' });
  await api(owner.token, 'PUT', `/v1/studio/sites/${proj.id}/files/tpl%2Fcard.wtemplate`, { content: CARD_TEMPLATE });
  await api(owner.token, 'PUT', `/v1/studio/sites/${proj.id}/files/main.wview`, {
    content: `webster 1.0\n\nimport template NameCard from "./tpl/card.wtemplate"\n\nsite {\n  title: "Name card ${run}"\n  template: NameCard(name: "Jiwoo", tagline: "Hello")\n}\n`,
  });
  const v = await api<{ id: string }>(owner.token, 'POST', `/v1/studio/sites/${proj.id}/versions`, { message: 'v1' });
  listingId = (
    await api<{ id: string }>(owner.token, 'POST', '/v1/marketplace/listings', {
      kind: 'template',
      title: `Name Card ${run}`,
      summary: 'A one-page name card',
      source_site_id: proj.id,
      price_amount: 0,
      license: 'personal',
      first_version: { source_version_id: v.id, version: '1.0.0', entry: 'NameCard' },
    })
  ).id;
  await api(owner.token, 'PATCH', `/v1/marketplace/listings/${listingId}`, { status: 'published' });
  // A third account reviews the listing (the reporter reports the review).
  const fan = await register('revw', `Rae Viewer ${run}`);
  await api(fan.token, 'POST', `/v1/marketplace/listings/${listingId}/acquire`, {});
  reviewId = (await api<{ id: string }>(fan.token, 'POST', `/v1/marketplace/listings/${listingId}/reviews`, { rating: 2, body: `Meh ${run}` })).id;
});

test('the site owner gets Pin and Delete on other people’s comments in /engage/comments', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser, owner);
  await page.goto(`/engage/comments?target_type=site&target_id=${siteId}`);
  const item = page.locator(`li[data-comment-id="${commentId}"]`);
  await expect(item).toBeVisible();
  await expect(item.getByRole('button', { name: 'Delete' })).toBeVisible();
  await item.getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(item.getByText('Pinned')).toBeVisible();
  const c = await api<{ pinned: boolean }>(null, 'GET', `/v1/comments/${commentId}`);
  expect(c.pinned).toBe(true);

  // A page target: the owner is resolved through the page's site (comment.site_id), the same Pin / Delete.
  const site = await api<{ pages: Array<{ id: string }> }>(null, 'GET', `/v1/sites/${siteId}`);
  const pageId = site.pages[0]!.id;
  const onPage = (await api<{ id: string }>(reporter.token, 'POST', '/v1/comments', { target_type: 'page', target_id: pageId, body: `On the page ${run}` })).id;
  await page.goto(`/engage/comments?target_type=page&target_id=${pageId}`);
  const pageItem = page.locator(`li[data-comment-id="${onPage}"]`);
  await expect(pageItem.getByRole('button', { name: 'Delete' })).toBeVisible();
  await pageItem.getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(pageItem.getByText('Pinned')).toBeVisible();
  expect((await api<{ pinned: boolean }>(null, 'GET', `/v1/comments/${onPage}`)).pinned).toBe(true);

  // A story target: the owner comes from getStory.
  const st = await api<{ id: string }>(owner.token, 'POST', '/v1/studio/sites', { kind: 'story', title: `Jiwoo story ${run}`, visibility: 'public', starter: 'story' });
  const ver = await api<{ id: string }>(owner.token, 'POST', `/v1/studio/sites/${st.id}/versions`, { message: 'story' });
  const story = await api<{ id: string }>(owner.token, 'POST', '/v1/stories', { site_id: st.id, version_id: ver.id, hours: 24 });
  const onStory = (await api<{ id: string }>(reporter.token, 'POST', '/v1/comments', { target_type: 'story', target_id: story.id, body: `Nice story ${run}` })).id;
  await page.goto(`/engage/comments?target_type=story&target_id=${story.id}`);
  const storyItem = page.locator(`li[data-comment-id="${onStory}"]`);
  await expect(storyItem.getByRole('button', { name: 'Delete' })).toBeVisible();
  const del = page.waitForResponse((r) => r.url().endsWith(`/v1/comments/${onStory}`) && r.request().method() === 'DELETE');
  await storyItem.getByRole('button', { name: 'Delete' }).click();
  expect((await del).status()).toBe(204);
  await expect(storyItem).toHaveCount(0);
  await ctx.close();
});

test('content is reported through the UI and listed in listMyReports and /reports', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser, reporter);

  // Comment (comments panel). The reporter reports a comment of the owner on the owner's site.
  const ownerComment = (await api<{ id: string }>(owner.token, 'POST', '/v1/comments', { target_type: 'site', target_id: siteId, body: `Owner says hi ${run}` })).id;
  await page.goto(`/engage/comments?target_type=site&target_id=${siteId}`);
  await page.locator(`li[data-comment-id="${ownerComment}"]`).getByRole('button', { name: /^Report comment/ }).click();
  await report(page);

  // Guestbook entry (in the reporter's own guestbook, written by the owner).
  await page.goto(`/u/${reporter.id}/guestbook`);
  const entry = page.getByTestId('guestbook-entry').filter({ hasText: `Hello from Jiwoo ${run}` });
  await entry.getByRole('button', { name: 'Entry actions' }).click();
  await page.getByRole('menuitem', { name: 'Report' }).click();
  await report(page);

  // Collection.
  await page.goto(`/collections/${collectionId}`);
  await page.getByRole('button', { name: 'Report' }).click();
  await report(page);

  // Product and service on the shop page.
  await page.goto(`/b/${businessId}`);
  await page.getByRole('button', { name: `Report Moon jar ${run}` }).click();
  await report(page);
  await page.getByRole('button', { name: `Report Glaze class ${run}` }).click();
  await report(page);

  // Listing and review on the listing page.
  await page.goto(`/marketplace/${listingId}`);
  await page.getByRole('button', { name: 'Report listing' }).click();
  await report(page);
  await page.getByRole('button', { name: /^Report review by/ }).click();
  await report(page);

  const mine = await api<{ items: Array<{ target_type: string; target_id: string }> }>(reporter.token, 'GET', '/v1/me/reports?limit=50');
  const got = new Set(mine.items.map((r) => `${r.target_type}:${r.target_id}`));
  for (const t of [`comment:${ownerComment}`, `guestbook_entry:${entryId}`, `collection:${collectionId}`, `product:${productId}`, `service:${serviceId}`, `listing:${listingId}`, `review:${reviewId}`]) {
    expect(got, t).toContain(t);
  }
  await page.goto('/reports');
  for (const label of ['Comment', 'Guestbook entry', 'Collection', 'Product', 'Service', 'Listing', 'Review']) {
    await expect(page.getByRole('list', { name: 'Reports' }).getByText(new RegExp(`^${label} · spam$`))).toBeVisible();
  }
  await ctx.close();
});

test('admin console: resolve with remove_content, reverse, audit log, roles; normal users get 403', async ({ browser }) => {
  const admin = await createAdmin('admin');
  // A report on the owner's site.
  const siteReport = await api<{ id: string }>(reporter.token, 'POST', '/v1/reports', { target_type: 'site', target_id: siteId, reason: 'scam', details: `Fake shop ${run}` });

  const { ctx, page } = await signedIn(browser, admin, { width: 1440, height: 900 });
  await page.goto('/admin');
  await expect(page.getByRole('navigation', { name: 'More' }).getByRole('link', { name: 'Moderation' })).toBeVisible();
  await expect(page.getByText(/open$/)).toBeVisible();
  await axe(page);
  await page.getByRole('link', { name: /Reports/ }).first().click();
  await expect(page).toHaveURL(/\/admin\/reports/);
  const row = page.getByRole('listitem').filter({ hasText: `Fake shop ${run}` });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Review' }).click();
  const sheet = page.getByRole('dialog', { name: /^Report · site/ });
  await expect(sheet.getByLabel('Reason')).toBeVisible();
  await axe(page);
  await sheet.getByLabel('Action').selectOption('remove_content');
  await sheet.getByLabel('Reason').fill(`Scam site ${run}`);
  const resolved = page.waitForResponse((r) => r.url().includes('/resolve') && r.ok());
  await sheet.getByRole('button', { name: 'Resolve' }).click();
  await resolved;
  expect((await raw(reporter.token, 'GET', `/v1/sites/${siteId}`)).status).toBe(404);

  await page.goto(`/admin/actions?target_id=${siteId}`);
  const action = page.getByRole('listitem').filter({ hasText: 'remove_content' });
  await expect(action).toBeVisible();
  await action.getByRole('button', { name: 'Reverse' }).click();
  const rev = page.getByRole('dialog', { name: 'Reverse action' });
  await rev.getByLabel('Reason').fill('Appeal accepted');
  const reversed = page.waitForResponse((r) => r.url().includes('/reverse') && r.ok());
  await rev.getByRole('button', { name: 'Reverse', exact: true }).click();
  await reversed;
  await expect(action.getByText('Reversed')).toBeVisible();
  // The sites module restores the publication from the moderation.action_reversed event (outbox → consumer).
  await expect(async () => expect((await raw(reporter.token, 'GET', `/v1/sites/${siteId}`)).status).toBe(200)).toPass({ timeout: 30_000 });

  // Audit log filtered by target id: the resolution is recorded on the report, the action and its reversal on the site.
  await page.goto('/admin/audit');
  const audit = page.getByRole('list', { name: 'Audit log' });
  await page.getByLabel('Target id').fill(siteReport.id);
  await page.getByRole('button', { name: 'Filter' }).click();
  const resolveRow = audit.getByRole('listitem').filter({ hasText: 'moderation.report_resolve' });
  await expect(resolveRow).toBeVisible();
  await expect(resolveRow.getByText(`@${admin.handle}`)).toBeVisible();
  await page.getByLabel('Target id').fill(siteId);
  await page.getByRole('button', { name: 'Filter' }).click();
  await expect(audit.getByRole('listitem').filter({ hasText: 'moderation.report_resolve' })).toHaveCount(0);
  await expect(audit.getByRole('listitem').filter({ hasText: 'moderation.remove_content' })).toBeVisible();
  const reverseRow = audit.getByRole('listitem').filter({ hasText: 'moderation.action_reverse' });
  await expect(reverseRow).toBeVisible();
  await expect(reverseRow.getByText(`@${admin.handle}`)).toBeVisible();
  await axe(page);

  // Roles: grant moderator to the reporter, then revoke.
  await page.goto('/admin/roles');
  await page.getByLabel('Handle').fill(reporter.handle);
  await page.getByRole('button', { name: 'Find' }).click();
  await expect(page.getByText(reporter.name)).toBeVisible();
  await axe(page);
  const granted = page.waitForResponse((r) => r.url().includes(`/roles/moderator`) && r.request().method() === 'PUT' && r.ok());
  await page.getByRole('button', { name: 'Grant moderator' }).click();
  await granted;
  expect((await api<{ roles: string[] }>(reporter.token, 'GET', '/v1/auth/me')).roles).toContain('moderator');
  const revoked = page.waitForResponse((r) => r.url().includes(`/roles/moderator`) && r.request().method() === 'DELETE' && r.ok());
  await page.getByRole('button', { name: 'Revoke moderator' }).click();
  await revoked;
  expect((await api<{ roles: string[] }>(reporter.token, 'GET', '/v1/auth/me')).roles).not.toContain('moderator');
  await ctx.close();

  // A normal user: 403 screen, no admin nav entry.
  const n = await signedIn(browser, owner, { width: 1440, height: 900 });
  await n.page.goto('/admin');
  await expect(n.page.getByRole('heading', { name: '403 · Staff only' })).toBeVisible();
  await expect(n.page.getByRole('link', { name: 'Moderation' })).toHaveCount(0);
  await axe(n.page);
  await n.page.goto('/admin/reports');
  await expect(n.page.getByRole('heading', { name: '403 · Staff only' })).toBeVisible();
  expect((await raw(owner.token, 'GET', '/v1/admin/reports')).status).toBe(403);
  await n.ctx.close();
});
