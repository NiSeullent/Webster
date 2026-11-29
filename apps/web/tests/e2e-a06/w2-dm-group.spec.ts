/**
 * G3.DM.group + G3.DM.report (web E2E, W2): A creates a 3-member group through /messages/new; B, already on its inbox,
 * sees the group appear live and replies, and A sees the reply live; C reports B's message through Message actions,
 * and the report is listed in C's reports (listMyReports, /reports).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const BASE = `http://localhost:${process.env.A06_WEB_PORT ?? '13006'}`;
const MOBILE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 };
const run = Date.now().toString(36);

interface Account {
  id: string;
  handle: string;
  name: string;
  ctx: BrowserContext;
  page: Page;
}

async function account(browser: Browser, tag: string, name: string): Promise<Account> {
  const ctx = await browser.newContext({ ...MOBILE, baseURL: BASE });
  const handle = `${tag}_${run}`;
  for (let i = 0; ; i++) {
    const r = await ctx.request.post('/v1/auth/register', {
      data: { email: `${handle}@example.com`, password: 'correct horse battery', handle, display_name: name, client_kind: 'web' },
    });
    if (r.status() === 429 && i < 6) {
      await new Promise((res) => setTimeout(res, Number(r.headers()['retry-after'] ?? '10') * 1000));
      continue;
    }
    expect(r.status(), await r.text()).toBe(201);
    break;
  }
  const me = await (await ctx.request.get('/v1/auth/me')).json();
  const page = await ctx.newPage();
  return { id: me.id, handle, name, ctx, page };
}

async function online(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-realtime', 'open', { timeout: 15_000 });
}

test('group DM: created through /messages/new, B sees it live and replies; C reports a message', async ({ browser }) => {
  const a = await account(browser, 'gra', `Gina Ahn ${run}`);
  const b = await account(browser, 'grb', `Gary Baek ${run}`);
  const c = await account(browser, 'grc', `Gwen Cho ${run}`);
  const group = `Pottery club ${run}`;

  await b.page.goto('/messages');
  await expect(b.page.getByRole('heading', { level: 1, name: 'Messages' })).toBeVisible();
  await online(b.page);

  await a.page.goto('/messages/new');
  await expect(a.page.getByRole('heading', { level: 1, name: 'New group' })).toBeVisible();
  await a.page.getByLabel('People').fill(`@${b.handle}, @${c.handle}`);
  await a.page.getByLabel('Group name (optional)').fill(group);
  await a.page.getByLabel('First message (optional)').fill('Welcome to the club!');
  await a.page.getByRole('button', { name: 'Create' }).click();
  await expect(a.page).toHaveURL(/\/messages\/cnv_/);
  const convId = a.page.url().split('/').pop()!;
  await expect(a.page.getByTestId('thread')).toContainText('Welcome to the club!');
  await online(a.page);

  // The server holds a 3-member group.
  const conv = await (await a.ctx.request.get(`/v1/conversations/${convId}`)).json();
  expect(conv.kind).toBe('group');
  expect(conv.title).toBe(group);
  expect(conv.members.map((m: { user: { id: string } }) => m.user.id).sort()).toEqual([a.id, b.id, c.id].sort());

  // B's inbox shows the group live (no reload); B opens it and replies; A sees the reply live.
  const row = b.page.getByRole('link', { name: new RegExp(group) });
  await expect(row).toBeVisible();
  await row.click();
  await expect(b.page.getByTestId('thread')).toContainText('Welcome to the club!');
  await online(b.page);
  await b.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Thanks Gina!');
  await b.page.getByRole('button', { name: 'Send' }).click();
  await expect(a.page.getByTestId('thread')).toContainText('Thanks Gina!');

  // C reports B's message through Message actions.
  await c.page.goto(`/messages/${convId}`);
  const msg = c.page.getByTestId('message').filter({ hasText: 'Thanks Gina!' });
  await expect(msg).toBeVisible();
  const messageId = await msg.getAttribute('data-message-id');
  await msg.getByRole('button', { name: 'Message actions' }).click();
  await c.page.getByRole('menuitem', { name: 'Report' }).click();
  const sheet = c.page.getByRole('dialog', { name: 'Report message' });
  await sheet.getByRole('radio', { name: 'Harassment' }).click();
  const sent = c.page.waitForResponse((r) => r.url().includes(`/messages/${messageId}/report`) && r.request().method() === 'POST');
  await sheet.getByRole('button', { name: 'Report', exact: true }).click();
  expect((await sent).status()).toBe(201);
  await expect(sheet).toBeHidden();
  const mine = await (await c.ctx.request.get('/v1/me/reports')).json();
  expect(mine.items.map((r: { target_type: string; target_id: string }) => `${r.target_type}:${r.target_id}`)).toContain(`message:${messageId}`);
  await c.page.goto('/reports');
  await expect(c.page.getByRole('list', { name: 'Reports' }).getByText(/^Message · harassment$/)).toBeVisible();

  await a.ctx.close();
  await b.ctx.close();
  await c.ctx.close();
});
