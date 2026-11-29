/**
 * A06 E2E against the real Go API (playwright.a06.config.ts): two browser contexts as two users.
 *  1. A sends a DM; B sees it live, reads it (A sees "Seen"), types (A sees typing) and replies live; shared site
 *     cards and image attachments render for the recipient.
 *  2. A message request: D only admits followers → request inbox → accept → conversation.
 *  3. Guestbook: B switches to approval, A signs → B's notification badge updates live → B approves → visible to an
 *     anonymous visitor; A's private entry stays hidden from them.
 */
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const SHOTS = path.join(import.meta.dirname, '..', 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const BASE = `http://localhost:${process.env.A06_WEB_PORT ?? '13006'}`;
const MOBILE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 };
const run = Date.now().toString(36);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

interface Account {
  id: string;
  handle: string;
  name: string;
  ctx: BrowserContext;
  page: Page;
}

const csrf = { 'X-Webster-CSRF': '1', Origin: BASE };

async function account(browser: Browser, tag: string, name: string): Promise<Account> {
  const ctx = await browser.newContext({ ...MOBILE, baseURL: BASE });
  const handle = `${tag}_${run}`;
  const r = await ctx.request.post('/v1/auth/register', {
    data: { email: `${handle}@example.com`, password: 'correct horse battery', handle, display_name: name, client_kind: 'web' },
  });
  expect(r.status(), await r.text()).toBe(201);
  const me = await (await ctx.request.get('/v1/auth/me')).json();
  return { id: me.id, handle, name, ctx, page: await ctx.newPage() };
}

async function api(req: APIRequestContext, method: 'post' | 'put' | 'patch', url: string, data: unknown) {
  const r = await req[method](url, { data, headers: csrf });
  expect(r.ok(), `${method} ${url}: ${r.status()} ${await r.text()}`).toBeTruthy();
  return r.status() === 204 ? null : r.json();
}

async function online(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-realtime', 'open', { timeout: 15_000 });
}

function psql(sql: string) {
  execFileSync('psql', ['-h', 'localhost', '-U', 'webster', '-d', 'webster_a06', '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql], {
    env: { ...process.env, PGPASSWORD: 'webster' },
  });
}

/** A published public site of `owner` (fixture rows: the sites module ships with A07). */
function publishSite(owner: string, title: string): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const rnd = () => Array.from({ length: 26 }, () => alphabet[Math.floor(Math.random() * 32)]).join('');
  const sid = `sit_0${rnd().slice(1)}`;
  const bid = `bld_0${rnd().slice(1)}`;
  const h = 'd'.repeat(64);
  psql(`INSERT INTO sites (id, owner_id, kind, title, slug, visibility, description) VALUES ('${sid}', '${owner}', 'portfolio', '${title}', 'e2e-${run}-${sid.slice(-6).toLowerCase()}', 'public', 'E2E site');
        INSERT INTO site_builds (id, site_id, kind, source_hash, asset_bindings_hash, compiler_version) VALUES ('${bid}', '${sid}', 'release', '${h}', '${h}', '1.0.0');
        UPDATE sites SET state = 'published', published_build_id = '${bid}' WHERE id = '${sid}';`);
  return sid;
}

test('DM: A messages B, B sees it live, reads, types and replies; shares and attachments render', async ({ browser }) => {
  const a = await account(browser, 'ana', 'Ana Kim');
  const b = await account(browser, 'ben', 'Ben Park');

  await b.page.goto('/messages');
  await expect(b.page.getByRole('heading', { level: 1, name: 'Messages' })).toBeVisible();
  await online(b.page);
  await expect(b.page.getByText('No messages yet')).toBeVisible();

  if (process.env.A06_DEBUG_WS)
    for (const [who, p] of [['A', a.page], ['B', b.page]] as const)
      p.on('pageerror', (e) => console.log(`${who} PAGEERROR`, e.message, e.stack?.slice(0, 500))),
      p.on('websocket', (ws) => {
        ws.on('framereceived', (f) => console.log(`${who}<-`, String(f.payload).slice(0, 600)));
        ws.on('framesent', (f) => console.log(`${who}->`, String(f.payload).slice(0, 600)));
      });
  // A starts the conversation from the DM composer (webster.dm.open target).
  await a.page.goto(`/messages/new?user=${b.id}`);
  await a.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Hi Ben, it is Ana');
  await a.page.getByRole('button', { name: 'Send' }).click();
  await expect(a.page).toHaveURL(/\/messages\/cnv_/);
  const convUrl = a.page.url();
  await online(a.page);

  // B's inbox updates in real time (no reload).
  const row = b.page.getByRole('link', { name: /Ana Kim/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText('Hi Ben, it is Ana');
  await expect(row.getByLabel('1 unread')).toBeVisible();
  await b.page.screenshot({ path: path.join(SHOTS, 'a06-inbox-mobile.png') });

  // B opens it: reading marks it read, and A (subscribed) sees "Seen".
  await row.click();
  await expect(b.page.getByTestId('thread')).toContainText('Hi Ben, it is Ana');
  await expect(a.page.getByTestId('seen')).toHaveText('Seen');

  // Typing indicator from B to A, then B's reply arrives live on A's screen.
  await online(b.page);
  await b.page.getByRole('textbox', { name: 'Message', exact: true }).pressSequentially('Hey Ana', { delay: 30 });
  await expect(a.page.getByTestId('typing')).toHaveText('Ben Park is typing…');
  await b.page.getByRole('button', { name: 'Send' }).click();
  await expect(a.page.getByTestId('thread')).toContainText('Hey Ana');
  await expect(a.page.getByTestId('typing')).toHaveText('');

  // A shares a site by pasting its share URL: B gets a site card.
  const site = publishSite(a.id, 'Ana Portfolio');
  await a.page.getByRole('textbox', { name: 'Message', exact: true }).fill(`look at this ${BASE}/s/${site}`);
  await a.page.getByRole('button', { name: 'Send' }).click();
  const card = b.page.getByTestId('share-card').last();
  await expect(card).toBeVisible();
  await expect(card).toContainText('Ana Portfolio');
  await expect(card).toHaveAttribute('data-available', 'true');

  // A sends an image attachment; B sees the image.
  await a.page.getByTestId('attach-input').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
  await expect(b.page.locator('[data-kind="attachment"] img')).toHaveCount(1);
  await b.page.waitForTimeout(300);
  await b.page.screenshot({ path: path.join(SHOTS, 'a06-conversation-mobile.png'), fullPage: true });
  await a.page.screenshot({ path: path.join(SHOTS, 'a06-conversation-sender-mobile.png'), fullPage: true });

  // A deletes the first message: B sees the tombstone live.
  const first = a.page.getByTestId('message').filter({ hasText: 'Hi Ben, it is Ana' });
  await first.getByRole('button', { name: 'Message actions' }).click();
  await a.page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(b.page.getByTestId('thread')).toContainText('Message deleted');
  expect(a.page.url()).toBe(convUrl);
  await a.ctx.close();
  await b.ctx.close();
});

test('message request: a stranger lands in requests; accepting opens the conversation', async ({ browser }) => {
  const a = await account(browser, 'cat', 'Cat Lee');
  const d = await account(browser, 'dan', 'Dan Choi');
  await api(d.ctx.request, 'patch', '/v1/me/privacy', { who_can_dm: 'followers' });
  await d.page.goto('/messages/requests');
  await online(d.page);
  await expect(d.page.getByText('No requests')).toBeVisible();

  await a.page.goto(`/messages/new?user=${d.id}`);
  await a.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Can we talk?');
  await a.page.getByRole('button', { name: 'Send' }).click();
  await expect(a.page).toHaveURL(/\/messages\/cnv_/);

  // Requests are not pushed live into the inbox (realtime.md §4): reload the requests inbox.
  await d.page.reload();
  const req = d.page.getByTestId('message-request');
  await expect(req).toContainText('Cat Lee');
  await expect(req).toContainText('Can we talk?');
  await d.page.goto('/messages');
  await expect(d.page.getByText('No messages yet')).toBeVisible();
  await d.page.goto('/messages/requests');
  await d.page.screenshot({ path: path.join(SHOTS, 'a06-requests-mobile.png') });
  await d.page.getByRole('button', { name: 'Accept Cat Lee' }).click();
  await expect(d.page).toHaveURL(/\/messages\/cnv_/);
  await expect(d.page.getByTestId('thread')).toContainText('Can we talk?');
  await d.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Sure!');
  await d.page.getByRole('button', { name: 'Send' }).click();
  await online(a.page);
  await expect(a.page.getByTestId('thread')).toContainText('Sure!');
  await a.ctx.close();
  await d.ctx.close();
});

test('guestbook: sign → owner notified live → approve → visible publicly; private stays private', async ({ browser }) => {
  const owner = await account(browser, 'eve', 'Eve Han');
  const guest = await account(browser, 'gus', 'Gus Oh');

  // The owner switches the guestbook to approval mode in the settings sheet.
  await owner.page.goto('/guestbook');
  await expect(owner.page.getByRole('heading', { level: 1, name: 'My guestbook' })).toBeVisible();
  await online(owner.page);
  await owner.page.getByRole('button', { name: 'Settings' }).click();
  await owner.page.getByRole('radio', { name: 'Approve first' }).click();
  await owner.page.getByLabel('Prompt (optional)').fill('Say hi!');
  await owner.page.getByRole('button', { name: 'Save' }).click();
  await expect(owner.page.getByText('Say hi!')).toBeVisible();
  await expect(owner.page.getByRole('link', { name: 'Notifications' }).first()).toBeVisible();

  // The guest signs on the owner's profile guestbook route.
  await guest.page.goto(`/u/${owner.id}/guestbook`);
  await expect(guest.page.getByRole('heading', { level: 1, name: 'Eve Han’s guestbook' })).toBeVisible();
  await guest.page.getByLabel('Write something nice').fill('Lovely profile, Eve!');
  await guest.page.getByRole('button', { name: 'Sign' }).click();
  await expect(guest.page.getByText('Sent — it appears once the owner approves it.')).toBeVisible();
  await guest.page.getByLabel('Write something nice').fill('A secret for Eve');
  await guest.page.getByRole('radio', { name: 'Only the owner' }).click();
  await guest.page.getByRole('button', { name: 'Sign' }).click();
  await expect(guest.page.getByText('Sent — it appears once the owner approves it.').first()).toBeVisible();

  // The owner's badge updates live (notification.created; both entries aggregate into one guestbook notification).
  await expect(owner.page.getByRole('link', { name: 'Notifications, 1 unread' })).toBeVisible({ timeout: 15_000 });
  await owner.page.screenshot({ path: path.join(SHOTS, 'a06-guestbook-owner-badge-mobile.png') });
  await owner.page.getByRole('link', { name: 'Notifications, 1 unread' }).click();
  await expect(owner.page.getByRole('button', { name: /Gus Oh signed your guestbook/ })).toBeVisible();
  await owner.page.screenshot({ path: path.join(SHOTS, 'a06-notifications-mobile.png') });
  await owner.page.getByRole('button', { name: /Gus Oh signed your guestbook/ }).click();
  await expect(owner.page).toHaveURL(/\/guestbook\/gbk_/);
  await expect(owner.page.getByRole('link', { name: 'Notifications' }).first()).toBeVisible();

  // Pending tab → approve both.
  await owner.page.getByRole('radio', { name: /Pending/ }).click();
  const pending = owner.page.getByTestId('guestbook-entry');
  await expect(pending).toHaveCount(2);
  await owner.page.screenshot({ path: path.join(SHOTS, 'a06-guestbook-pending-mobile.png') });
  for (let i = 0; i < 2; i++) {
    await pending.first().getByRole('button', { name: 'Approve' }).click();
    await expect(pending).toHaveCount(1 - i);
  }

  // An anonymous visitor sees the public entry, not the private one.
  const anon = await browser.newContext({ ...MOBILE, baseURL: BASE });
  const ap = await anon.newPage();
  await ap.goto(`/u/${owner.id}/guestbook`);
  await expect(ap.getByTestId('guestbook-entry')).toHaveCount(1);
  await expect(ap.getByTestId('guestbook-entry')).toContainText('Lovely profile, Eve!');
  await expect(ap.getByText('A secret for Eve')).toHaveCount(0);
  await expect(ap.getByText('Sign in to write in this guestbook.')).toBeVisible();
  await ap.screenshot({ path: path.join(SHOTS, 'a06-guestbook-public-mobile.png') });
  // The author still sees their private entry.
  await guest.page.reload();
  await expect(guest.page.getByText('A secret for Eve')).toBeVisible();

  // Owner replies and pins; the visitor sees both after a reload.
  await owner.page.getByRole('radio', { name: 'Published' }).click();
  const pub = owner.page.getByTestId('guestbook-entry').filter({ hasText: 'Lovely profile' });
  await pub.getByRole('button', { name: 'Entry actions' }).click();
  await owner.page.getByRole('menuitem', { name: 'Reply' }).click();
  await owner.page.getByPlaceholder('Write a reply').fill('Thanks Gus!');
  await owner.page.getByRole('button', { name: 'Reply' }).click();
  await expect(pub).toContainText('Thanks Gus!');
  await ap.reload();
  await expect(ap.getByTestId('guestbook-entry')).toContainText('Thanks Gus!');
  await anon.close();
  await owner.ctx.close();
  await guest.ctx.close();
});
