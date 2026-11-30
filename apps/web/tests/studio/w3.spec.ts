import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

/**
 * Final conformance (A10 W3) of Studio on the real stack (Go API :18007, `next start` :13007, AI provider `local`):
 *  - A5.7  an AI suggestion applied over a working copy the user changed afterwards is stale: Apply refuses, the
 *          headline the user typed stays, re-validation merges the AI change onto it and only then applies;
 *  - G8.4  a pending suggestion survives a reload (getAiSuggestion); Code Mode renames a file (renameSiteFile);
 *  - A3.15 Preview tools: debug overlay (engine state, progress, page), colour scheme / text size / high contrast,
 *          reduced motion (no slide), and a horizontal Slider drag (data-wv-gesture=xy) never pages;
 *  - G8.7  the owner reads in-site form submissions (mark read persists), sees stats and the build / publication
 *          history, unpublishes (404 for others) and deletes with a typed confirmation (gone from Studio, 404).
 */
const API = `http://localhost:${process.env.API_PORT ?? '18007'}`;
const WEB = `http://localhost:${process.env.WEB_PORT ?? '13007'}`;
const run = Date.now().toString(36).slice(-6);
let seq = 0;

interface Account {
  id: string;
  handle: string;
  name: string;
  token: string;
}

async function api<T = Record<string, unknown>>(token: string | null, method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(API + p, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
}

async function ok<T = Record<string, unknown>>(token: string | null, method: string, p: string, body?: unknown): Promise<T> {
  const r = await api<T>(token, method, p, body);
  if (r.status >= 300) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

async function account(prefix: string): Promise<Account> {
  const handle = `${prefix}${run}${++seq}`;
  const name = `${prefix[0]!.toUpperCase()}${prefix.slice(1)} ${run}`;
  const r = await ok<{ token: string; user: { id: string } }>(null, 'POST', '/v1/auth/register', { email: `${handle}@e2e.webster.test`, password: 'correct horse battery staple', handle, display_name: name, client_kind: 'web' });
  return { id: r.user.id, handle, name, token: r.token };
}

async function signedIn(browser: Browser, who: Account, viewport = { width: 1440, height: 900 }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await ctx.addCookies([{ name: 'wst', value: who.token, url: WEB, httpOnly: true, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  return { ctx, page };
}

async function createSite(owner: Account, title: string, source: string, publish = false): Promise<string> {
  const site = await ok<{ id: string }>(owner.token, 'POST', '/v1/studio/sites', { kind: 'page', title, visibility: 'public' });
  await ok(owner.token, 'PUT', `/v1/studio/sites/${site.id}/files/main.wview`, { content: source });
  if (publish) {
    const ver = await ok<{ id: string }>(owner.token, 'POST', `/v1/studio/sites/${site.id}/versions`, { message: 'e2e' });
    await ok(owner.token, 'POST', `/v1/studio/sites/${site.id}/publish`, { version_id: ver.id, confirm: true, visibility: 'public' });
  }
  return site.id;
}

const preview = (page: Page) => page.getByTestId('studio-preview');
const mode = (page: Page, name: 'Simple' | 'Visual' | 'Code' | 'AI') => page.getByRole('radiogroup', { name: 'Editor mode' }).getByRole('radio', { name }).click();
const saved = (page: Page) => expect(page.getByTestId('save-status')).toHaveText('All changes saved', { timeout: 20_000 });

test('A5.7: Apply over a changed headline is stale; re-validate keeps the edit; pending review survives a reload', async ({ browser }) => {
  const owner = await account('ai');
  const { ctx, page } = await signedIn(browser, owner);
  page.on('dialog', (d) => void d.accept());
  await page.goto('/studio');
  await page.getByTestId('new-site').click();
  await page.getByTestId('template-business').check();
  await page.getByTestId('template-next').click();
  await page.getByTestId('field-title').fill('Stale Coffee');
  await page.getByTestId('field-intro.headline').fill('Headline A');
  await page.getByTestId('create-site').click();
  await page.waitForURL(/\/studio\/sit_[0-9A-Z]{26}$/);
  const siteId = page.url().split('/').pop()!;
  await expect(preview(page).getByRole('heading', { name: 'Headline A' })).toBeVisible();
  await saved(page);

  // ask AI Mode for a change based on headline A
  await mode(page, 'AI');
  await page.getByTestId('ai-prompt').fill('add a product section');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-review')).toBeVisible({ timeout: 60_000 });
  const suggestionId = (await page.getByTestId('ai-review').getAttribute('data-suggestion-id'))!;
  expect(suggestionId).toMatch(/^aig_/);

  // G8.4: a reload restores the pending review through getAiSuggestion
  const restored = page.waitForResponse((r) => r.url().endsWith(`/ai/suggestions/${suggestionId}`) && r.request().method() === 'GET');
  await page.reload();
  await mode(page, 'AI');
  expect((await restored).status()).toBe(200);
  await expect(page.getByTestId('ai-review')).toHaveAttribute('data-suggestion-id', suggestionId);

  // the user edits the headline A → B after the suggestion was made
  await mode(page, 'Simple');
  const headline = page.getByTestId('simple-intro.headline');
  await headline.fill('Headline B');
  await headline.blur();
  await expect(preview(page).getByRole('heading', { name: 'Headline B' })).toBeVisible();

  // Apply: stale warning, nothing applied, B stays
  await mode(page, 'AI');
  await expect(page.getByTestId('ai-review')).toHaveAttribute('data-suggestion-id', suggestionId);
  await page.getByTestId('ai-apply').click();
  const stale = page.getByTestId('ai-stale');
  await expect(stale).toBeVisible();
  await expect(stale).toContainText('main.wview');
  await expect(stale.getByTestId('ai-revalidate')).toBeVisible();
  await expect(stale.getByTestId('ai-regenerate')).toBeVisible();
  await expect(preview(page).getByRole('heading', { name: 'Headline B' })).toBeVisible();
  await expect(preview(page).getByRole('heading', { name: 'Products' })).toHaveCount(0);
  // the server refuses a stale decision as well (stored working copy: the autosaved B)
  await saved(page);
  const refused = await api<{ error: { code: string } }>(owner.token, 'POST', `/v1/studio/sites/${siteId}/ai/suggestions/${suggestionId}/decision`, { decision: 'applied' });
  expect(refused.status).toBe(409);
  expect(refused.body.error.code).toBe('stale');

  // explicit re-validation: the merged change is validated again and reviewed; B is kept
  const reval = page.waitForResponse((r) => r.url().endsWith(`/ai/suggestions/${suggestionId}/revalidate`));
  await stale.getByTestId('ai-revalidate').click();
  expect((await reval).status()).toBe(201);
  const review = page.getByTestId('ai-review');
  await expect(review).not.toHaveAttribute('data-suggestion-id', suggestionId);
  await expect(page.getByTestId('ai-diff')).toContainText('Products');
  await expect(page.getByTestId('ai-diff')).not.toContainText('Headline A');
  await expect(preview(page).getByRole('heading', { name: 'Headline B' })).toBeVisible();
  await expect(preview(page).getByRole('heading', { name: 'Products' })).toHaveCount(0);
  await page.getByTestId('ai-apply').click();
  await expect(preview(page).getByRole('heading', { name: 'Products' })).toBeVisible();
  await expect(preview(page).getByRole('heading', { name: 'Headline B' })).toBeVisible();
  await saved(page);
  const file = await ok<{ content: string }>(owner.token, 'GET', `/v1/studio/sites/${siteId}/files/main.wview`);
  expect(file.content).toContain('Headline B');
  expect(file.content).not.toContain('Headline A');
  expect(file.content).toContain('Products');

  // G8.4: Code Mode renames a file through renameSiteFile
  await mode(page, 'Code');
  page.removeAllListeners('dialog');
  page.once('dialog', (d) => void d.accept('cards.wcomp'));
  await page.getByRole('button', { name: 'New file' }).click();
  await expect(page.getByRole('tab', { name: /cards\.wcomp/ })).toBeVisible();
  await saved(page);
  page.once('dialog', (d) => void d.accept('parts.wcomp'));
  const renamed = page.waitForRequest((r) => r.url().endsWith(`/v1/studio/sites/${siteId}/files/rename`) && r.method() === 'POST');
  await page.getByTestId('rename-file').click();
  expect((await renamed).postDataJSON()).toEqual({ from: 'cards.wcomp', to: 'parts.wcomp' });
  await expect(page.getByRole('tab', { name: /parts\.wcomp/ })).toBeVisible();
  await saved(page);
  const listed = await ok<{ items: Array<{ path: string }> }>(owner.token, 'GET', `/v1/studio/sites/${siteId}/files`);
  expect(listed.items.map((f) => f.path).sort()).toEqual(['main.wview', 'parts.wcomp']);
  await ctx.close();
});

const TOOLS_SITE = `webster 1.0

site {
  title: "Tools"
  kind: page
}

page one "One" {
  Section(fill: viewport, padding: $space.lg) {
    Heading(level: 1) { "Page one" }
    Text { "Slide the volume, then page down." }
    Slider(label: "Volume", value: 20.0, min: 0.0, max: 100.0, step: 1.0)
  }
}

page two "Two" {
  Section(fill: viewport, padding: $space.lg) {
    Heading(level: 1) { "Page two" }
  }
}

page three "Three" {
  Section(fill: viewport, padding: $space.lg) {
    Heading(level: 1) { "Page three" }
  }
}
`;

test('A3.15: preview debug overlay, appearance switches, reduced motion, Slider drag never pages', async ({ browser }) => {
  const owner = await account('pv');
  const siteId = await createSite(owner, 'Tools', TOOLS_SITE);
  const { ctx, page } = await signedIn(browser, owner);
  await page.goto(`/studio/${siteId}`);
  await mode(page, 'Code');
  await mode(page, 'Simple');
  await expect(preview(page).getByRole('heading', { name: 'Page one' })).toBeVisible({ timeout: 30_000 });

  // debug overlay
  await page.getByTestId('preview-tool-overlay').check();
  const dbg = page.getByTestId('preview-debug');
  await expect(dbg).toBeVisible();
  await expect(dbg).toHaveAttribute('data-page', '1/3');
  await expect(dbg).toHaveAttribute('data-state', /^(idle|atEdge)$/);
  await expect(dbg).toContainText('T');
  const box = (await preview(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.3);
  await page.waitForTimeout(300); // edge latch
  await page.mouse.wheel(0, 60); // Σ 60 of 120: armed, progress 0.5
  await expect.poll(async () => Number(await dbg.getAttribute('data-progress')), { timeout: 3000 }).toBeGreaterThan(0);
  await page.mouse.wheel(0, 100);
  await expect(dbg).toHaveAttribute('data-page', '2/3', { timeout: 10_000 });
  await expect(dbg).toHaveAttribute('data-transition', /^slide /);
  await expect(preview(page).getByRole('heading', { name: 'Page two' })).toBeVisible();

  // reduced motion: the slide is replaced by a short cross-fade
  await page.getByTestId('preview-tool-motion').check();
  await expect(preview(page)).toHaveAttribute('data-reduced-motion', 'on');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.3);
  await page.waitForTimeout(600); // wheel cooldown + edge latch
  await page.mouse.wheel(0, 100);
  await page.mouse.wheel(0, 60);
  await expect(dbg).toHaveAttribute('data-page', '3/3', { timeout: 10_000 });
  const tr = (await dbg.getAttribute('data-transition'))!;
  expect(tr).not.toMatch(/^slide/);
  expect(Number(/(\d+)ms/.exec(tr)?.[1] ?? '999')).toBeLessThanOrEqual(120);

  // appearance: colour scheme, text size, high contrast reach the runtime
  const pageRoot = preview(page).locator('[data-wv-surface][data-wv-role="current"] [data-wv-page]');
  const look = () => pageRoot.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, theme: el.getAttribute('data-wv-theme'), hc: el.classList.contains('wv-hc'), h1: parseFloat(getComputedStyle(el.querySelector('h1')!).fontSize) }));
  const before = await look();
  await page.getByTestId('preview-tool-scheme').selectOption('dark');
  await expect.poll(async () => (await look()).bg).not.toBe(before.bg);
  await page.getByTestId('preview-tool-text-scale').selectOption('1.5');
  await expect.poll(async () => (await look()).h1, { timeout: 5000 }).toBeGreaterThan(before.h1 * 1.2);
  await page.getByTestId('preview-tool-contrast').check();
  await expect.poll(async () => (await look()).hc).toBe(true);
  await page.getByTestId('preview-tool-scheme').selectOption('light');
  await page.getByTestId('preview-tool-text-scale').selectOption('1');
  await page.getByTestId('preview-tool-contrast').uncheck();
  await page.getByTestId('preview-tool-motion').uncheck();

  // back to page one. A mostly *vertical* touch drag that starts on the Slider (data-wv-gesture=xy) is captured by
  // the control and never pages; the identical drag started outside the Slider does page. The drag is steep (8 px
  // across, 30 px up per step) so the engine would not lock it to the horizontal axis: without captureSelector in
  // Preview it overscrolls and pages to 2/3 (verified by removing the prop).
  await page.getByTestId('preview-page').selectOption('one');
  await expect(dbg).toHaveAttribute('data-page', '1/3', { timeout: 10_000 });
  const slider = preview(page).getByRole('slider', { name: 'Volume' });
  await expect(slider).toBeVisible();
  await expect(slider.locator('xpath=ancestor-or-self::*[@data-wv-gesture="xy"]')).toHaveCount(1);
  const cdp = await ctx.newCDPSession(page);
  const steepDrag = async (from: { x: number; y: number }) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (let i = 1; i <= 15; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + i * 8, y: from.y - i * 30 }] });
      await page.waitForTimeout(20);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(800);
  };
  const sb = (await slider.boundingBox())!;
  await steepDrag({ x: sb.x + sb.width * 0.2, y: sb.y + sb.height / 2 });
  await expect(dbg).toHaveAttribute('data-page', '1/3');
  await expect(preview(page).getByRole('heading', { name: 'Page one' })).toBeVisible();

  // control: the same gesture from plain page content (no data-wv-gesture) pages, so the assertion above is not vacuous
  const plain = { x: box.x + box.width / 2, y: box.y + box.height * 0.75 };
  const plainHit = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return { inPreview: !!el?.closest('[data-testid="studio-preview"]'), gesture: !!el?.closest('[data-wv-gesture]') };
  }, plain);
  expect(plainHit).toEqual({ inPreview: true, gesture: false });
  await steepDrag(plain);
  await expect(dbg).toHaveAttribute('data-page', '2/3', { timeout: 10_000 });
  await ctx.close();
});

const FORM_SITE = (title: string) => `webster 1.0

site {
  title: "${title}"
  kind: business
}

page home "Home" {
  Section(fill: viewport, padding: $space.lg) {
    Heading(level: 1) { "${title}" }
    Form(id: "contact", submitLabel: "Send", gap: $space.md) {
      TextField(label: "Name", name: "name", required: true, maxLength: 80)
      TextArea(label: "Message", name: "message", rows: 3, maxLength: 1000)
    }
  }
}

page about "About" {
  Section(fill: viewport, padding: $space.lg) {
    Heading(level: 1) { "About us" }
  }
}
`;

test('G8.7: submissions (mark read persists), stats, history, unpublish → 404, typed delete → gone', async ({ browser }) => {
  const owner = await account('mgr');
  const visitor = await account('visitor');
  const title = `Form Shop ${run}`;
  const siteId = await createSite(owner, title, FORM_SITE(title), true);

  // another account submits the in-site form on /s/<id> (and its visit is counted)
  const v = await signedIn(browser, visitor, { width: 390, height: 844 });
  await v.page.goto(`/s/${siteId}`);
  await expect(v.page.getByTestId('site-player-slot')).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
  const cur = v.page.locator('[data-wv-surface][data-wv-role="current"]');
  await cur.getByLabel('Name').fill('Hana Visitor');
  await cur.getByLabel('Message').fill('Do you deliver on Sundays?');
  const submitted = v.page.waitForResponse((r) => r.url().includes(`/v1/sites/${siteId}/forms/contact/submissions`) && r.request().method() === 'POST');
  await cur.getByRole('button', { name: 'Send' }).click();
  expect((await submitted).status()).toBe(201);
  // backgrounding flushes the viewport signals (visit) like closing the tab would
  const flushed = v.page.waitForResponse((r) => r.url().endsWith('/v1/feed/signals') && r.request().method() === 'POST');
  await v.page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const fr = await flushed;
  expect(fr.status()).toBeLessThan(300);
  const accepted = (await fr.json()) as { accepted: number; rejected: number };
  expect(accepted.accepted, JSON.stringify(accepted)).toBeGreaterThan(0);
  await v.ctx.close();
  await expect
    .poll(async () => (await ok<{ lifetime: { visits: number } }>(owner.token, 'GET', `/v1/studio/sites/${siteId}/stats`)).lifetime.visits, { timeout: 30_000 })
    .toBeGreaterThan(0);

  const { ctx, page } = await signedIn(browser, owner);
  page.on('dialog', (d) => void d.accept());
  await page.goto(`/studio/${siteId}`);
  await page.getByTestId('open-manage').click();
  const manage = page.getByTestId('manage-sheet');
  const sub = manage.getByTestId('submission').first();
  await expect(sub).toContainText('Hana Visitor');
  await expect(sub).toContainText('Do you deliver on Sundays?');
  await expect(sub).toContainText(visitor.name);
  await expect(sub).toHaveAttribute('data-unread', 'true');
  const marked = page.waitForResponse((r) => /\/form-submissions\/[a-z]{3}_[0-9A-Z]{26}\/read$/.test(r.url()));
  await sub.getByTestId('mark-read').click();
  expect((await marked).status()).toBe(204);
  await expect(sub).toHaveAttribute('data-unread', 'false');
  // persisted
  const subs = await ok<{ items: Array<{ read_at: string | null }> }>(owner.token, 'GET', `/v1/studio/sites/${siteId}/form-submissions`);
  expect(subs.items.length).toBe(1);
  expect(subs.items[0]!.read_at).not.toBeNull();

  // stats and the published page index
  await manage.getByRole('tab', { name: 'Stats' }).click();
  const visits = manage.getByTestId('stat-visits');
  await expect(visits).toBeVisible();
  expect(Number(await visits.getAttribute('data-value'))).toBeGreaterThan(0);
  await expect(manage.getByTestId('published-pages')).toContainText('About');

  // build and publication history
  await manage.getByRole('tab', { name: 'History' }).click();
  await expect(manage.getByTestId('history-publications')).toContainText('current');
  const build = manage.getByTestId('history-builds').locator('li').first();
  await expect(build).toHaveAttribute('data-status', 'succeeded');
  const detail = page.waitForResponse((r) => /\/builds\/bld_[0-9A-Z]{26}$/.test(r.url()) && r.request().method() === 'GET');
  await build.getByTestId('build-details').click();
  expect((await detail).status()).toBe(200);
  await expect(manage.getByTestId('build-detail')).toContainText('page(s)');
  await page.keyboard.press('Escape');

  // unpublish → others get 404 on the share URL
  await page.getByTestId('open-settings').click();
  await page.getByTestId('unpublish-site').click();
  await expect(page.getByTestId('unpublish-site')).toHaveCount(0, { timeout: 20_000 });
  expect((await api(visitor.token, 'GET', `/v1/sites/${siteId}`)).status).toBe(404);
  const other = await signedIn(browser, visitor);
  expect((await other.page.goto(`/s/${siteId}`))!.status()).toBe(404);
  await other.ctx.close();

  // delete with a typed confirmation → back to the Studio list without it; getPublicSite 404
  const del = page.getByTestId('delete-site');
  await expect(del).toBeDisabled();
  await page.getByTestId('delete-confirm-text').fill('wrong');
  await expect(del).toBeDisabled();
  await page.getByTestId('delete-confirm-text').fill(title);
  await expect(del).toBeEnabled();
  await del.click();
  await page.waitForURL(/\/studio$/);
  await expect(page.getByRole('list', { name: 'Your sites' }).or(page.getByText('No sites yet'))).toBeVisible();
  await expect(page.getByText(title, { exact: true })).toHaveCount(0);
  expect((await api(null, 'GET', `/v1/sites/${siteId}`)).status).toBe(404);
  expect((await api(owner.token, 'GET', `/v1/sites/${siteId}`)).status).toBe(404);
  // restorable from Recently deleted
  await page.getByRole('radio', { name: 'Recently deleted' }).click();
  await expect(page.getByText(title, { exact: true })).toBeVisible();
  await ctx.close();
});
