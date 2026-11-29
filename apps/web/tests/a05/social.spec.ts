import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

/**
 * A05 end-to-end: two real accounts on the real Go API (18005) through `next start` (13005).
 * B publishes a site (API), A finds B in Explore, follows, sees B's site on Home, comments and reacts;
 * B blocks A → A no longer finds B. Screenshots (deviceScaleFactor 1) at mobile and desktop widths.
 */
const API = `http://localhost:${process.env.API_PORT ?? '18005'}`;
const WEB = `http://localhost:${process.env.WEB_PORT ?? '13005'}`;
const SHOTS = path.join(import.meta.dirname, '..', 'screenshots');
mkdirSync(SHOTS, { recursive: true });

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const run = Date.now().toString(36).slice(-6);

interface Account {
  id: string;
  handle: string;
  name: string;
  token: string;
}

async function api<T = Record<string, unknown>>(token: string | null, method: string, p: string, body?: unknown): Promise<T> {
  const res = await fetch(API + p, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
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
  return { id: r.user.id, handle, name, token: r.token };
}

const SOURCE = (title: string) => `webster 1.0

site {
  title: "${title}"
  description: "A garden diary in three short pages"
  kind: page
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { "${title}" }
    Text { "Seasonal notes from the garden." }
  }
}

page more "More" {
  Section(fill: viewport) {
    Heading(level: 1) { "More" }
  }
}
`;

/** Publishes a site through the real Studio API and the sandboxed compiler (ADR-0306). */
async function publishSite(owner: Account, title: string): Promise<string> {
  const site = await api<{ id: string }>(owner.token, 'POST', '/v1/studio/sites', { kind: 'page', title, visibility: 'public' });
  await api(owner.token, 'PUT', `/v1/studio/sites/${site.id}/files/main.wview`, { content: SOURCE(title) });
  await api(owner.token, 'PATCH', `/v1/studio/sites/${site.id}`, { tags: [`garden${run}`], category: 'lifestyle' });
  const ver = await api<{ id: string }>(owner.token, 'POST', `/v1/studio/sites/${site.id}/versions`, { message: 'e2e' });
  await api(owner.token, 'POST', `/v1/studio/sites/${site.id}/publish`, { version_id: ver.id, confirm: true });
  return site.id;
}

async function signedIn(browser: Browser, who: Account, viewport = MOBILE): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await ctx.addCookies([{ name: 'wst', value: who.token, url: WEB, httpOnly: true, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  page.on('dialog', (d) => void d.accept());
  return { ctx, page };
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(SHOTS, `a05-${name}.png`), fullPage: false });
}

async function noHorizontalOverflow(page: Page) {
  const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(m.scroll, `horizontal overflow on ${page.url()}`).toBeLessThanOrEqual(m.client);
}

const TYPE: Record<string, string> = { All: 'all', People: 'users', Sites: 'sites', Stories: 'stories', Tags: 'tags' };

/** Types the query in Explore, picks the result tab and waits for that search response. */
async function search(page: Page, q: string, tab = 'All') {
  await page.goto('/explore');
  const done = page.waitForResponse((r) => r.url().includes('/v1/explore/search') && r.url().includes(`type=${TYPE[tab]}`) && r.ok());
  await page.getByRole('searchbox', { name: 'Search WEBSTER' }).fill(q);
  if (tab !== 'All') await page.getByRole('tab', { name: tab }).click();
  await done;
}

test.describe.configure({ mode: 'serial' });

let A: Account;
let B: Account;
let siteId: string;
const siteTitle = `Bora's Garden ${run}`;

test.beforeAll(async () => {
  A = await register('alex', `Alex Kim ${run}`);
  B = await register('bora', `Bora Park ${run}`);
  siteId = await publishSite(B, siteTitle);
});

test('A finds B in Explore, follows, sees the site on Home, comments and reacts', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser, A);

  // Explore → People tab finds B (indexed by the explore-indexer after registration).
  await expect(async () => {
    await search(page, B.name, 'People');
    await expect(page.getByRole('link', { name: new RegExp(B.name) })).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await shot(page, 'explore-people-mobile');
  await noHorizontalOverflow(page);
  // The site is searchable too (Sites tab) and the tag is trending.
  await expect(async () => {
    await search(page, siteTitle, 'Sites');
    await expect(page.getByRole('link', { name: new RegExp(siteTitle) })).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });

  // Profile → Follow.
  await search(page, B.name, 'People');
  await page.getByRole('link', { name: new RegExp(B.name) }).click();
  await expect(page.getByRole('heading', { level: 1, name: B.name })).toBeVisible();
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Following' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add friend' })).toBeVisible();
  await shot(page, 'profile-mobile');
  await noHorizontalOverflow(page);

  // Home shows B's site (feed catalog consumer), with the engagement bar.
  const card = page.locator(`article[data-site-id="${siteId}"]`);
  await expect(async () => {
    await page.goto('/');
    await expect(card).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await expect(card.getByText('Following')).toBeVisible();
  await expect(card.getByRole('link', { name: new RegExp(siteTitle) })).toHaveAttribute('href', `/s/${siteId}`);

  // React (like) — persisted on the server.
  const like = card.getByRole('button', { name: /^Like/ });
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  await expect(like).toHaveAccessibleName('Like, 1');
  await shot(page, 'home-mobile');
  await noHorizontalOverflow(page);

  // Comment through the comments sheet.
  await card.getByRole('button', { name: /^Comments/ }).click();
  const sheet = page.getByRole('dialog', { name: new RegExp(`Comments · ${siteTitle}`) });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('textbox', { name: 'Add a comment' }).fill('Lovely tulips! 🌷');
  await sheet.getByRole('button', { name: 'Post' }).click();
  await expect(sheet.getByText('Lovely tulips! 🌷')).toBeVisible();
  await shot(page, 'comments-mobile');
  await page.keyboard.press('Escape');

  const comments = await api<{ items: Array<{ body: string; author: { id: string } }> }>(null, 'GET', `/v1/comments?target_type=site&target_id=${siteId}`);
  expect(comments.items.map((c) => [c.body, c.author.id])).toContainEqual(['Lovely tulips! 🌷', A.id]);
  const summary = await api<{ counts: { like: number } }>(null, 'GET', `/v1/reactions/summary?target_type=site&target_id=${siteId}`);
  expect(summary.counts.like).toBe(1);

  // Desktop layout of the same screens.
  await page.setViewportSize(DESKTOP);
  await page.goto('/');
  await expect(card).toBeVisible();
  await shot(page, 'home-desktop');
  await noHorizontalOverflow(page);
  await page.goto(`/u/${B.id}`);
  await expect(page.getByRole('heading', { level: 1, name: B.name })).toBeVisible();
  await shot(page, 'profile-desktop');
  await search(page, `garden${run}`);
  await expect(page.getByRole('link', { name: new RegExp(`garden${run}`) }).first()).toBeVisible();
  await shot(page, 'explore-all-desktop');
  await ctx.close();
});

test('friend request flow, bookmarks, collections and story creation', async ({ browser }) => {
  const a = await signedIn(browser, A);
  const b = await signedIn(browser, B);
  // A sends a friend request from B's profile; B accepts in Friends.
  await a.page.goto(`/u/${B.id}`);
  await a.page.getByRole('button', { name: 'Add friend' }).click();
  await expect(a.page.getByRole('button', { name: 'Requested' })).toBeVisible();
  await b.page.goto('/friends');
  await b.page.getByRole('tab', { name: /Requests/ }).click();
  await expect(b.page.getByText(A.name)).toBeVisible();
  await shot(b.page, 'friend-requests-mobile');
  await b.page.getByRole('button', { name: 'Accept' }).click();
  await b.page.getByRole('tab', { name: 'Friends' }).click();
  await expect(b.page.getByRole('link', { name: new RegExp(A.name) })).toBeVisible();
  await a.page.reload();
  await expect(a.page.getByText('Friend', { exact: true })).toBeVisible();

  // Bookmark from Home, then add to a new collection.
  await a.page.goto('/');
  const card = a.page.locator(`article[data-site-id="${siteId}"]`);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByRole('button', { name: 'Saved' })).toBeVisible();
  await card.getByRole('button', { name: 'Add to collection' }).click();
  const picker = a.page.getByRole('dialog', { name: 'Add to collection' });
  await picker.getByRole('textbox', { name: 'New collection' }).fill('Spring picks');
  await picker.getByRole('button', { name: 'Create and add' }).click();
  await expect(picker).toBeHidden();
  await a.page.goto('/bookmarks');
  await expect(a.page.locator(`article[data-site-id="${siteId}"]`)).toBeVisible();
  await a.page.goto('/collections');
  await a.page.getByRole('link', { name: /Spring picks/ }).click();
  await expect(a.page.locator(`article[data-site-id="${siteId}"]`)).toBeVisible();
  await shot(a.page, 'collection-mobile');
  await noHorizontalOverflow(a.page);

  // B posts a quick story (story starter → version → createStory); A sees it in the ring.
  await b.page.goto('/stories/new');
  await b.page.getByRole('textbox', { name: 'Title' }).fill(`Spring ${run}`);
  await shot(b.page, 'story-new-mobile');
  await b.page.getByRole('button', { name: 'Post story' }).click();
  await b.page.waitForURL(/\/st\/sto_/);
  await a.page.goto('/');
  await expect(a.page.getByRole('link', { name: new RegExp(`${B.name}: 1 story, new`) })).toBeVisible();
  await shot(a.page, 'home-ring-mobile');
  await a.ctx.close();
  await b.ctx.close();
});

test('B blocks A: A no longer finds B, and B’s site leaves A’s Home', async ({ browser }) => {
  const b = await signedIn(browser, B);
  await b.page.goto(`/u/${A.id}`);
  await b.page.getByRole('button', { name: 'More actions' }).click();
  await b.page.getByRole('menuitem', { name: 'Block' }).click();
  await expect(b.page.getByText(`You blocked @${A.handle}`)).toBeVisible();
  await expect(b.page.getByRole('button', { name: 'Unblock' })).toBeVisible();
  await shot(b.page, 'blocked-profile-mobile');
  await b.page.goto('/settings/blocked');
  await expect(b.page.getByText(A.name)).toBeVisible();

  const a = await signedIn(browser, A);
  // (Fuzzy matching may still list other accounts with similar names; B and B's site must be absent.)
  await search(a.page, B.name, 'People');
  await expect(a.page.locator(`a[href="/u/${B.id}"]`)).toHaveCount(0);
  await search(a.page, siteTitle, 'Sites');
  await expect(a.page.locator(`a[href="/s/${siteId}"]`)).toHaveCount(0);
  await search(a.page, B.handle, 'All');
  await expect(a.page.locator(`a[href="/u/${B.id}"], a[href="/s/${siteId}"]`)).toHaveCount(0);
  await shot(a.page, 'explore-blocked-mobile');
  await a.page.goto('/');
  await expect(a.page.locator(`article[data-site-id="${siteId}"]`)).toHaveCount(0);
  // B's profile is gone for A (404).
  const res = await fetch(`${API}/v1/users/${B.id}`, { headers: { Authorization: `Bearer ${A.token}` } });
  expect(res.status).toBe(404);
  await a.ctx.close();
  await b.ctx.close();
});
