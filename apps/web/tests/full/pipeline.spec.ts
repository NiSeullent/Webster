/**
 * THE full-pipeline E2E (Master Order Art. 11, A10 backlog #18) on one merged build: fresh database, real Go server
 * (sandboxed compiler, `webster seed`), `next start`. Runs at mobile (390×844, touch) and desktop (1440×900).
 *
 *   A registers → creates a site in Studio (Simple flow) → edits in Visual and Code Mode → publishes with confirmation
 *   → B sees it in /feed (Feed Mode moves from a seeded site to A's site) and in Explore search → B follows A → A's site
 *   is on B's Home → B reacts and comments → B shares: the short link /c/<code> opens Standalone Mode, which never
 *   leaves the site → OG tags → B sends A a DM with the site; A receives it live → B signs A's guestbook; A approves →
 *   friend request + accept → a friends-only site is visible to B and 404 for C → C, blocked by A, sees A nowhere.
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  CURRENT,
  PASSWORD,
  WEB,
  api,
  current,
  expectCurrent,
  isTouch,
  leaveSite,
  ok,
  overscrollNext,
  project,
  registerApi,
  settled,
  shot,
  signedIn,
  type Account,
} from './helpers';

test.describe.configure({ mode: 'serial' });

const SEEDED_HANDLES = ['jiwoo.kim', 'juno.choi', 'yuna.han', 'dohyun.yoon', 'hana.lee', 'taeyang.kang'];

let run = '';
let A: Account;
let B: Account;
let C: Account;
let aCtx: BrowserContext;
let aPage: Page;
let bCtx: BrowserContext;
let bPage: Page;
let siteId = '';
let siteTitle = '';
let shortUrl = '';
let friendsSiteId = '';

const viewportOf = () => (isTouch() ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });

test.beforeAll(async ({ browser }, info) => {
  run = `${info.project.name.slice(0, 1)}${Date.now().toString(36).slice(-6)}`;
  siteTitle = `Garden Diary ${run}`;
  B = await registerApi(`bora_${run}`, `Bora Park ${run}`);
  C = await registerApi(`chul_${run}`, `Chul Lee ${run}`);
  const b = await signedIn(browser, B, viewportOf());
  bCtx = b.ctx;
  bPage = b.page;
  await bCtx.grantPermissions(['clipboard-read', 'clipboard-write']);
});

test.afterAll(async () => {
  await aCtx?.close();
  await bCtx?.close();
});

const preview = (page: Page) => page.getByTestId('studio-preview');
const pane = async (page: Page, which: 'Edit' | 'Preview') => {
  if (isTouch()) await page.getByRole('radiogroup', { name: 'Pane' }).getByRole('radio', { name: which }).click();
};
const mode = (page: Page, name: 'Simple' | 'Visual' | 'Code') => page.getByRole('radiogroup', { name: 'Editor mode' }).getByRole('radio', { name }).click();

test('A registers and builds a site in Studio: Simple → Visual → Code → publish with confirmation', async ({ browser }) => {
  aCtx = await browser.newContext({ ...viewportOf(), deviceScaleFactor: 1, baseURL: WEB });
  aPage = await aCtx.newPage();
  const page = aPage;
  page.on('dialog', (d) => void d.accept());

  // ---- register through the UI
  const handle = `alex_${run}`;
  await page.goto('/register');
  await page.getByLabel('Name', { exact: true }).fill(`Alex Kim ${run}`);
  await page.getByLabel('Handle').fill(handle);
  await page.getByLabel('Email').fill(`${handle}@full.webster.test`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /create account/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/register'));
  const token = (await aCtx.cookies()).find((c) => c.name === 'wst')!.value;
  const me = await ok<{ id: string }>(token, 'GET', '/v1/auth/me');
  A = { id: me.id, handle, name: `Alex Kim ${run}`, token };

  // ---- Simple flow: template → texts → generated site
  await page.goto('/studio');
  await page.getByTestId('new-site').click();
  await page.getByTestId('template-page').check();
  await page.getByTestId('template-next').click();
  await page.getByTestId('field-title').fill(siteTitle);
  await page.getByTestId('field-intro.headline').fill(`Tulips ${run}`);
  await shot(page, '01-studio-simple-create');
  await page.getByTestId('create-site').click();
  await page.waitForURL(/\/studio\/sit_[0-9A-Z]{26}$/);
  siteId = page.url().split('/').pop()!;
  await expect(page.getByRole('radiogroup', { name: 'Editor mode' }).getByRole('radio', { name: 'Simple' })).toBeChecked();
  await page.getByTestId('simple-intro.bio').fill('Seasonal notes from a small garden.');
  await page.getByTestId('simple-intro.bio').blur();
  await pane(page, 'Preview');
  await expect(preview(page).getByRole('heading', { name: `Tulips ${run}` })).toBeVisible();
  await expect(preview(page).getByText('Seasonal notes from a small garden.')).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveText('All changes saved', { timeout: 20_000 });

  // ---- Visual Mode: select the button in the preview, change its label in the inspector
  await mode(page, 'Visual');
  await pane(page, 'Preview');
  await preview(page).getByRole('button', { name: 'Share' }).click();
  await pane(page, 'Edit');
  const label = page.getByTestId('inspector').getByTestId('prop-label');
  await expect(label).toHaveValue('Share');
  await label.fill('Share this page');
  await label.press('Enter');
  await pane(page, 'Preview');
  await expect(preview(page).getByRole('button', { name: 'Share this page' })).toBeVisible();
  await shot(page, '02-studio-visual');

  // ---- Code Mode: the same AST; edit a text literal by keyboard
  await mode(page, 'Code');
  await pane(page, 'Edit');
  const code = page.locator('.cm-content');
  await expect(code).toContainText('Button(label: "Share this page"');
  await page.locator('.cm-line', { hasText: 'Add more information here.' }).first().click();
  await page.keyboard.press('End');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft'); // before `." }`
  await page.keyboard.press('Control+Shift+ArrowLeft'); // select "here"
  await page.keyboard.type('in Code Mode');
  await expect(code).toContainText('"Add more information in Code Mode."');
  await shot(page, '03-studio-code');
  await pane(page, 'Preview');
  await expect(preview(page).getByText('Add more information in Code Mode.')).toBeVisible();
  await expect(page.getByTestId('save-status')).toHaveText('All changes saved', { timeout: 20_000 });

  // ---- publish only after the explicit confirmation
  await page.getByTestId('open-publish').click();
  await expect(page.getByTestId('publish-checks')).toContainText('Ready', { timeout: 60_000 });
  const publish = page.getByTestId('publish-confirm');
  await expect(publish).toBeDisabled();
  await page.getByTestId('publish-visibility').selectOption('public');
  await page.getByTestId('publish-checkbox').check();
  await shot(page, '04-studio-publish-dialog', { overflow: false });
  await expect(publish).toBeEnabled();
  await publish.click();
  await expect(page.getByTestId('publish-done')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('share-url')).toContainText(`/s/${siteId}`);
  await page.keyboard.press('Escape');
  // Studio status follows build.completed frames over /v1/ws (no polling).
  await expect(page.getByTestId('server-check')).toHaveAttribute('data-status', 'succeeded', { timeout: 20_000 });
  const st = await ok<{ state: string; visibility: string; last_build: { status: string } | null }>(A.token, 'GET', `/v1/studio/sites/${siteId}`);
  expect(st.state).toBe('published');
  expect(st.visibility).toBe('public');
  await expect.poll(async () => (await ok<{ last_build: { status: string } | null }>(A.token, 'GET', `/v1/studio/sites/${siteId}`)).last_build?.status).toBe('succeeded');
});

test('B sees the site in Feed Mode after a seeded site, and in Explore search', async () => {
  const page = bPage;
  // The feed catalog consumer lists the new site; pick a seeded start site and a seed whose order puts A's site next.
  type FeedPage = { items: Array<{ site: { id: string; page_count: number; owner: { handle: string } } }> };
  await expect.poll(async () => (await ok<FeedPage>(B.token, 'GET', '/v1/feed?limit=30')).items.some((i) => i.site.id === siteId), { timeout: 60_000 }).toBe(true);
  const all = (await ok<FeedPage>(B.token, 'GET', '/v1/feed?limit=30')).items.filter((i) => SEEDED_HANDLES.includes(i.site.owner.handle));
  expect(all.length, 'seeded sites in the feed').toBeGreaterThan(0);
  // Ranking has seeded jitter: look for a (seeded start site, seed) whose next recommendation is A's site; otherwise a
  // seed whose plain feed has a seeded site immediately before A's site (then the player walks there site by site).
  const starts = all.sort((x, y) => x.site.page_count - y.site.page_count).map((i) => i.site.id);
  let start = '';
  let seed = '';
  let path: string[] = []; // sites shown before the seeded predecessor (no-start mode)
  for (const s0 of starts) {
    for (let i = 0; i < 60 && !seed; i++) {
      const f = await ok<FeedPage>(B.token, 'GET', `/v1/feed?limit=5&start_site_id=${s0}&seed=full${i}`);
      if (f.items[0]?.site.id === s0 && f.items[1]?.site.id === siteId) [start, seed] = [s0, `full${i}`];
    }
    if (seed) break;
  }
  for (let i = 0; i < 200 && !seed; i++) {
    const f = await ok<FeedPage>(B.token, 'GET', `/v1/feed?limit=10&seed=free${i}`);
    const j = f.items.findIndex((x) => x.site.id === siteId);
    if (j > 0 && j <= 4 && SEEDED_HANDLES.includes(f.items[j - 1]!.site.owner.handle)) {
      seed = `free${i}`;
      start = f.items[j - 1]!.site.id;
      path = f.items.slice(0, j - 1).map((x) => x.site.id);
    }
  }
  expect(seed, 'a feed order with a seeded site right before A’s site').not.toBe('');

  await page.goto(seed.startsWith('free') ? `/feed?seed=${seed}` : `/feed?start=${start}&seed=${seed}`);
  const player = page.getByTestId('feed-player');
  await expect(player).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  for (const before of path) {
    await expect(player).toHaveAttribute('data-site-id', before);
    await settled(page);
    await leaveSite(page, before);
  }
  await expect(player).toHaveAttribute('data-site-id', start);
  await settled(page);
  await shot(page, '05-feed-seeded-site', { overflow: false });
  const next = await leaveSite(page, start);
  expect(next.startsWith(`${siteId}/`), `feed moved to ${next}`).toBe(true);
  await expect(player).toHaveAttribute('data-site-id', siteId);
  await expect(page.getByTestId('feed-site-bar')).toContainText(siteTitle);
  await expect(page.locator(`${CURRENT} h1`)).toHaveText(`Tulips ${run}`);
  await shot(page, '06-feed-a-site', { overflow: false });

  // Explore → Sites tab finds it (explore-indexer).
  await expect(async () => {
    await page.goto('/explore');
    const done = page.waitForResponse((r) => r.url().includes('/v1/explore/search') && r.url().includes('type=sites') && r.ok());
    await page.getByRole('searchbox', { name: 'Search WEBSTER' }).fill(siteTitle);
    await page.getByRole('tab', { name: 'Sites' }).click();
    await done;
    await expect(page.locator(`a[href="/s/${siteId}"]`).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await shot(page, '07-explore-sites');
});

test('B follows A, sees the site on Home, reacts and comments', async () => {
  const page = bPage;
  await page.goto(`/u/${A.id}`);
  await expect(page.getByRole('heading', { level: 1, name: A.name })).toBeVisible();
  await page.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Following' })).toBeVisible();

  const card = page.locator(`article[data-site-id="${siteId}"]`);
  await expect(async () => {
    await page.goto('/');
    await expect(card).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  const like = card.getByRole('button', { name: /^Like/ });
  await like.click();
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  await expect(like).toHaveAccessibleName('Like, 1');
  await card.getByRole('button', { name: /^Comments/ }).click();
  const sheet = page.getByRole('dialog', { name: new RegExp(`Comments · ${siteTitle}`) });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('textbox', { name: 'Add a comment' }).fill(`Lovely tulips ${run}!`);
  await sheet.getByRole('button', { name: 'Post' }).click();
  await expect(sheet.getByText(`Lovely tulips ${run}!`)).toBeVisible();
  await shot(page, '08-home-comment', { overflow: false });
  await page.keyboard.press('Escape');
  const summary = await ok<{ counts: { like?: number } }>(null, 'GET', `/v1/reactions/summary?target_type=site&target_id=${siteId}`);
  expect(summary.counts.like).toBe(1);
  // The player shows the viewer's engagement state (PublicSite.viewer from engage).
  const ps = await ok<{ viewer: { reactions: string[]; following_owner: boolean } }>(B.token, 'GET', `/v1/sites/${siteId}`);
  expect(ps.viewer.reactions).toContain('like');
  expect(ps.viewer.following_owner).toBe(true);
  // Feed Mode's action column shows the viewer state and the counts (player SocialSource → engage).
  await expect(async () => {
    await page.goto(`/feed?sites=${siteId}`);
    const bar = page.getByTestId('feed-site-bar');
    await expect(bar.getByRole('button', { name: 'Following' })).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });
    await expect(bar.getByRole('button', { name: 'Liked' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('feed-count-react')).toHaveText('1');
    await expect(page.getByTestId('feed-count-comment')).toHaveText('1');
  }).toPass({ timeout: 45_000 });
  await shot(page, '08b-feed-action-counts', { overflow: false });
});

test('B shares: short link opens Standalone Mode that never leaves the site; OG tags; DM to A arrives live', async ({ request }) => {
  const page = bPage;
  // A waits in the inbox with a live socket.
  await aPage.goto('/messages');
  await expect(aPage.locator('html')).toHaveAttribute('data-realtime', 'open', { timeout: 20_000 });

  await page.goto(`/s/${siteId}`);
  const slot = page.getByTestId('site-player-slot');
  await expect(slot).toHaveAttribute('data-status', 'ready');
  await settled(page);
  // The site's own share button (renamed in Visual Mode) → PlatformHost.share → the WEBSTER share sheet.
  await page.locator(`${CURRENT} [data-wv-scroller]`).getByRole('button', { name: 'Share this page' }).click();
  const sheet = page.getByTestId('share-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByTestId('share-copy').click();
  await expect(sheet.getByTestId('share-url')).toContainText('/c/');
  shortUrl = ((await sheet.getByTestId('share-url').textContent()) ?? '').trim();
  expect(shortUrl).toMatch(new RegExp(`^${WEB}/c/[0-9A-Za-z]{7,12}$`));
  await shot(page, '09-share-sheet', { overflow: false });

  // Send in WEBSTER → A.
  await sheet.getByTestId('share-dm-open').click();
  const dm = page.getByTestId('share-dm');
  await dm.getByLabel('Send to').fill(`@${A.handle}`);
  await dm.getByRole('button', { name: 'Add' }).click();
  await expect(dm.getByLabel('Recipients')).toContainText(`@${A.handle}`);
  await dm.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Sent').first()).toBeVisible();
  // A's inbox updates without a reload; the conversation shows the site card.
  const row = aPage.getByRole('link', { name: new RegExp(B.name) });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row.getByLabel('1 unread')).toBeVisible();
  await shot(aPage, '10-a-inbox-live');
  await row.click();
  const card = aPage.getByTestId('share-card').last();
  await expect(card).toContainText(siteTitle);
  await expect(card).toHaveAttribute('data-available', 'true');
  await shot(aPage, '11-a-conversation-share');
  await page.keyboard.press('Escape');

  // The short link: Standalone Mode on the immutable id URL, never leaving the site after its last page.
  await page.goto(shortUrl);
  await expect(page).toHaveURL(new RegExp(`/s/${siteId}(/home)?$`));
  await expect(slot).toHaveAttribute('data-site-id', siteId);
  await expect(slot).toHaveAttribute('data-mode', 'standalone');
  await settled(page);
  expect(await current(page)).toBe(`${siteId}/home`);
  await overscrollNext(page);
  await expectCurrent(page, 'endCard');
  await expect(page.locator(`${CURRENT} [data-wv-card="end"]`)).toContainText(siteTitle);
  await shot(page, '12-standalone-end-card', { overflow: false });
  await page.waitForTimeout(1500);
  expect(await current(page)).toBe('endCard');
  await overscrollNext(page);
  await page.waitForTimeout(1200);
  expect(await current(page)).toBe('endCard');
  expect(page.url()).not.toContain('/feed');
  await expect(slot).toHaveAttribute('data-site-id', siteId);

  // Open Graph tags in the server-rendered HTML of the id URL and of the short link.
  const meta = (html: string, p: string) => html.match(new RegExp(`<meta (?:property|name)="${p}" content="([^"]*)"`))?.[1];
  const html = await (await request.get(`/s/${siteId}`)).text();
  expect(meta(html, 'og:title')).toBe(siteTitle);
  expect(meta(html, 'og:url')).toMatch(new RegExp(`/s/${siteId}`));
  expect(meta(html, 'og:image')).toContain('/v1/og/image?path=');
  expect(meta(html, 'twitter:card')).toBe('summary_large_image');
  const og = await ok<{ title: string; url: string; canonical_url: string }>(null, 'GET', `/v1/og?path=${encodeURIComponent(new URL(shortUrl).pathname)}`);
  expect(og.title).toBe(siteTitle);
  expect(og.url).toBe(shortUrl);
  expect(og.canonical_url).toBe(`${WEB}/s/${siteId}`);
});

test('B signs A’s guestbook; A approves it', async () => {
  // A switches the guestbook to approval mode.
  await aPage.goto('/guestbook');
  await expect(aPage.getByRole('heading', { level: 1, name: 'My guestbook' })).toBeVisible();
  await aPage.getByRole('button', { name: 'Settings' }).click();
  await aPage.getByRole('radio', { name: 'Approve first' }).click();
  await aPage.getByRole('button', { name: 'Save' }).click();
  await expect(aPage.getByRole('dialog')).toBeHidden();

  await bPage.goto(`/u/${A.id}/guestbook`);
  await bPage.getByLabel('Write something nice').fill(`Beautiful garden, Alex! ${run}`);
  await bPage.getByRole('button', { name: 'Sign' }).click();
  await expect(bPage.getByText('Sent — it appears once the owner approves it.')).toBeVisible();

  await aPage.goto('/guestbook');
  await aPage.getByRole('radio', { name: /Pending/ }).click();
  const pending = aPage.getByTestId('guestbook-entry').filter({ hasText: `Beautiful garden, Alex! ${run}` });
  await expect(pending).toHaveCount(1);
  await shot(aPage, '13-guestbook-pending');
  await pending.getByRole('button', { name: 'Approve' }).click();
  await expect(pending).toHaveCount(0);
  // Visible to everyone now.
  const gb = await ok<{ id: string }>(null, 'GET', `/v1/users/${A.id}/guestbook`);
  const entries = await ok<{ items: Array<{ body: string; status: string }> }>(null, 'GET', `/v1/guestbooks/${gb.id}/entries`);
  expect(entries.items.map((e) => e.body)).toContain(`Beautiful garden, Alex! ${run}`);
});

test('friend request + accept; a friends-only site is visible to B and 404 for C', async () => {
  await bPage.goto(`/u/${A.id}`);
  await bPage.getByRole('button', { name: 'Add friend' }).click();
  await expect(bPage.getByRole('button', { name: 'Requested' })).toBeVisible();
  await aPage.goto('/friends');
  await aPage.getByRole('tab', { name: /Requests/ }).click();
  await expect(aPage.getByText(B.name)).toBeVisible();
  await aPage.getByRole('button', { name: 'Accept' }).click();
  await aPage.getByRole('tab', { name: 'Friends' }).click();
  await expect(aPage.getByRole('link', { name: new RegExp(B.name) })).toBeVisible();
  await shot(aPage, '14-friends');

  // A publishes a friends-only site (through the Studio API and the sandboxed compiler).
  const s = await ok<{ id: string }>(A.token, 'POST', '/v1/studio/sites', { kind: 'page', title: `Friends corner ${run}`, visibility: 'friends', starter: 'blank' });
  friendsSiteId = s.id;
  const v = await ok<{ id: string }>(A.token, 'POST', `/v1/studio/sites/${s.id}/versions`, { message: 'friends' });
  await ok(A.token, 'POST', `/v1/studio/sites/${s.id}/publish`, { version_id: v.id, confirm: true, visibility: 'friends' });

  const res = await bPage.goto(`/s/${friendsSiteId}`);
  expect(res!.status()).toBe(200);
  await expect(bPage.getByTestId('site-player-slot')).toHaveAttribute('data-status', 'ready');
  await shot(bPage, '15-friends-only-b', { overflow: false });

  const c = await signedIn(bPage.context().browser()!, C, viewportOf());
  const cres = await c.page.goto(`/s/${friendsSiteId}`);
  expect(cres!.status()).toBe(404);
  expect((await api(C.token, 'GET', `/v1/sites/${friendsSiteId}`)).status).toBe(404);
  await c.ctx.close();
});

test('C, blocked by A, cannot see A anywhere', async ({ browser }) => {
  // C first follows A and can see A's public site.
  await ok(C.token, 'PUT', `/v1/users/${A.id}/follow`);
  expect((await api(C.token, 'GET', `/v1/sites/${siteId}`)).status).toBe(200);

  await aPage.goto(`/u/${C.id}`);
  await aPage.getByRole('button', { name: 'More actions' }).click();
  await aPage.getByRole('menuitem', { name: 'Block' }).click();
  await expect(aPage.getByText(`You blocked @${C.handle}`)).toBeVisible();

  const { ctx, page } = await signedIn(browser, C, viewportOf());
  // Profile, site, short link and guestbook: not found.
  await page.goto(`/u/${A.id}`);
  await expect(page.getByText('Not found')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Sites' })).toHaveCount(0);
  await shot(page, '16-blocked-profile');
  expect((await page.goto(`/s/${siteId}`))!.status()).toBe(404);
  const linkRes = await page.goto(shortUrl);
  expect(page.url()).not.toContain(`/s/${siteId}`);
  expect(linkRes!.status()).toBe(404);
  for (const p of [`/v1/users/${A.id}`, `/v1/sites/${siteId}`, `/v1/users/${A.id}/guestbook`, `/v1/share/links/${new URL(shortUrl).pathname.split('/').pop()}`]) {
    expect((await api(C.token, 'GET', p)).status, p).toBe(404);
  }
  // Feed, Home and search no longer return A or A's sites.
  const feed = await ok<{ items: Array<{ site: { id: string; owner: { id: string } } }> }>(C.token, 'GET', '/v1/feed?limit=50');
  expect(feed.items.some((i) => i.site.owner.id === A.id)).toBe(false);
  const home = await ok<{ items: Array<{ site?: { owner: { id: string } } }> }>(C.token, 'GET', '/v1/home?limit=50');
  expect(home.items.some((i) => i.site?.owner.id === A.id)).toBe(false);
  await page.goto('/explore');
  const done = page.waitForResponse((r) => r.url().includes('/v1/explore/search') && r.ok());
  await page.getByRole('searchbox', { name: 'Search WEBSTER' }).fill(A.handle);
  await done;
  await page.waitForTimeout(500);
  await expect(page.locator(`a[href="/u/${A.id}"], a[href="/s/${siteId}"]`)).toHaveCount(0);
  const search = await ok<{ items: Array<{ user?: { id: string }; site?: { id: string } }> }>(C.token, 'GET', `/v1/explore/search?q=${encodeURIComponent(siteTitle)}&type=all`);
  expect(search.items.some((h) => h.user?.id === A.id || h.site?.id === siteId)).toBe(false);
  // A DM to A is refused.
  expect((await api(C.token, 'POST', '/v1/conversations', { kind: 'direct', user_ids: [A.id] })).status).toBe(404);
  await shot(page, '17-blocked-search');
  await ctx.close();
  expect(project()).toMatch(/mobile|desktop/);
});
