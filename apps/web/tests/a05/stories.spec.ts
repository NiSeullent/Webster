import { expect, test, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';

/**
 * G3.STORY + G8.5 (web) and A9.6 (story report) on the real Go API through `next start` (a05 suite):
 * jiwoo posts a 3-page story; minseo (a follower) opens it at /st/<id> and pages through → the web player records a
 * story view per page (`page_index`) and `completed: true` on the last page → jiwoo's viewers list includes minseo,
 * getStory as minseo says seen, minseo's ring entry renders as seen. A viewer whose "Story views" privacy switch is
 * off is counted but not listed; the owner's own views are never recorded. minseo reports the story from the
 * player's More menu (listMyReports shows target_type story).
 */
const API = `http://localhost:${process.env.API_PORT ?? '18005'}`;
const WEB = `http://localhost:${process.env.WEB_PORT ?? '13005'}`;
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

const STORY = (title: string) => `webster 1.0

site {
  title: "${title}"
  kind: story
}

page one "One" {
  Section(fill: viewport) {
    Heading(level: 1) { "${title}: morning" }
  }
}

page two "Two" {
  Section(fill: viewport) {
    Heading(level: 1) { "Noon" }
  }
}

page three "Three" {
  Section(fill: viewport) {
    Heading(level: 1) { "Night" }
  }
}
`;

async function postStory(owner: Account, title: string): Promise<string> {
  const site = await api<{ id: string }>(owner.token, 'POST', '/v1/studio/sites', { kind: 'story', title, visibility: 'public' });
  await api(owner.token, 'PUT', `/v1/studio/sites/${site.id}/files/main.wview`, { content: STORY(title) });
  const ver = await api<{ id: string }>(owner.token, 'POST', `/v1/studio/sites/${site.id}/versions`, { message: 'story' });
  const story = await api<{ id: string }>(owner.token, 'POST', '/v1/stories', { site_id: site.id, version_id: ver.id, hours: 24 });
  return story.id;
}

async function signedIn(browser: Browser, who: Account): Promise<{ ctx: BrowserContext; page: Page; views: Array<Record<string, unknown>> }> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
  await ctx.addCookies([{ name: 'wst', value: who.token, url: WEB, httpOnly: true, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  const views: Array<Record<string, unknown>> = [];
  page.on('request', (r: Request) => {
    if (r.method() === 'POST' && /\/v1\/stories\/sto_[0-9A-Z]+\/views$/.test(r.url())) views.push((r.postDataJSON() as Record<string, unknown>) ?? {});
  });
  return { ctx, page, views };
}

/** Pages through the story with the keyboard until the end card (every page is one screen tall). */
async function pageThrough(page: Page, storyId: string) {
  await page.goto(`/st/${storyId}`);
  const slot = page.getByTestId('site-player-slot');
  await expect(slot).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
  await expect(slot).toHaveAttribute('data-story-id', storyId);
  for (const key of ['two', 'three']) {
    await page.waitForTimeout(400);
    await page.keyboard.press('PageDown');
    await expect(slot).toHaveAttribute('data-page', key, { timeout: 10_000 });
  }
  await page.waitForTimeout(400);
  await page.keyboard.press('PageDown');
  await expect(page.locator('[data-wv-surface="endCard"][data-wv-role="current"]')).toBeVisible({ timeout: 10_000 });
}

test.describe.configure({ mode: 'serial' });

let jiwoo: Account;
let minseo: Account;
let dahye: Account;
let storyId: string;

test.beforeAll(async () => {
  jiwoo = await register('jiwoo', `Jiwoo Kim ${run}`);
  minseo = await register('minseo', `Minseo Lee ${run}`);
  dahye = await register('dahye', `Dahye Choi ${run}`);
  for (const f of [minseo, dahye]) await api(f.token, 'PUT', `/v1/users/${jiwoo.id}/follow`);
  storyId = await postStory(jiwoo, `Jiwoo day ${run}`);
});

test('a follower pages through a story: views recorded, the owner lists them, the ring marks it seen', async ({ browser }) => {
  const m = await signedIn(browser, minseo);
  await m.page.goto('/');
  const ringEntry = m.page.getByRole('link', { name: new RegExp(`^${jiwoo.name}: 1 story`) });
  await expect(ringEntry).toHaveAccessibleName(`${jiwoo.name}: 1 story, new`);
  await expect(ringEntry).toHaveAttribute('data-unseen', 'true');

  await pageThrough(m.page, storyId);
  await expect.poll(() => m.views.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
  expect(m.views.map((v) => v.page_index)).toEqual(expect.arrayContaining([0, 1, 2]));
  expect(m.views.find((v) => v.page_index === 0)).toEqual({ page_index: 0, completed: false });
  expect(m.views.some((v) => v.page_index === 2 && v.completed === true)).toBe(true);

  // the owner's viewers list (listStoryViewers) and counters
  await expect
    .poll(async () => (await api<{ items: Array<{ user: { id: string }; completed: boolean }> }>(jiwoo.token, 'GET', `/v1/stories/${storyId}/viewers`)).items.map((v) => `${v.user.id}:${v.completed}`), { timeout: 10_000 })
    .toEqual([`${minseo.id}:true`]);
  const asOwner = await api<{ view_count: number }>(jiwoo.token, 'GET', `/v1/stories/${storyId}`);
  expect(asOwner.view_count).toBe(1);
  const asMinseo = await api<{ seen: boolean; view_count: number | null }>(minseo.token, 'GET', `/v1/stories/${storyId}`);
  expect(asMinseo.seen).toBe(true);
  expect(asMinseo.view_count).toBeNull();

  // minseo's ring entry renders as seen
  await m.page.goto('/');
  const seen = m.page.getByRole('link', { name: new RegExp(`^${jiwoo.name}: 1 story`) });
  await expect(seen).toHaveAccessibleName(`${jiwoo.name}: 1 story`);
  await expect(seen).toHaveAttribute('data-unseen', 'false');

  // the owner sees minseo in Stories → Your archive → views
  const j = await signedIn(browser, jiwoo);
  await j.page.goto('/stories');
  await j.page.getByRole('button', { name: /^1 views$/ }).click();
  await expect(j.page.getByRole('dialog', { name: 'Viewers' }).getByText(minseo.name)).toBeVisible();
  await j.ctx.close();
  await m.ctx.close();
});

test('the owner viewing their own story records nothing; the Story views privacy switch hides a viewer', async ({ browser }) => {
  const j = await signedIn(browser, jiwoo);
  await pageThrough(j.page, storyId);
  await j.page.waitForTimeout(1000);
  expect(j.views).toEqual([]);
  expect((await api<{ view_count: number }>(jiwoo.token, 'GET', `/v1/stories/${storyId}`)).view_count).toBe(1);
  await j.ctx.close();

  // dahye turns "Story views" off (Settings → Privacy, updatePrivacySettings), then watches: counted, not listed.
  await api(dahye.token, 'PATCH', '/v1/me/privacy', { show_story_views: false });
  const d = await signedIn(browser, dahye);
  await pageThrough(d.page, storyId);
  await expect.poll(() => d.views.some((v) => v.completed === true), { timeout: 10_000 }).toBe(true);
  await expect.poll(async () => (await api<{ view_count: number }>(jiwoo.token, 'GET', `/v1/stories/${storyId}`)).view_count, { timeout: 10_000 }).toBe(2);
  const viewers = await api<{ items: Array<{ user: { id: string } }> }>(jiwoo.token, 'GET', `/v1/stories/${storyId}/viewers`);
  expect(viewers.items.map((v) => v.user.id)).toEqual([minseo.id]);
  expect((await api<{ seen: boolean }>(dahye.token, 'GET', `/v1/stories/${storyId}`)).seen).toBe(true);
  await d.ctx.close();
});

test('A9.6: More → Report story on /st/<id> reports the story', async ({ browser }) => {
  const m = await signedIn(browser, minseo);
  await m.page.goto(`/st/${storyId}`);
  await expect(m.page.getByTestId('site-player-slot')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
  await m.page.getByRole('button', { name: 'More story actions' }).click();
  await m.page.getByRole('menuitem', { name: 'Report story' }).click();
  const sheet = m.page.getByRole('dialog', { name: 'Report this story' });
  await sheet.getByRole('radio', { name: 'Spam' }).check();
  const done = m.page.waitForResponse((r) => r.url().endsWith('/v1/reports') && r.request().method() === 'POST');
  await sheet.getByRole('button', { name: 'Report', exact: true }).click();
  expect((await done).status()).toBe(201);
  const mine = await api<{ items: Array<{ target_type: string; target_id: string }> }>(minseo.token, 'GET', '/v1/me/reports');
  expect(mine.items.some((r) => r.target_type === 'story' && r.target_id === storyId)).toBe(true);
  await m.ctx.close();
});
