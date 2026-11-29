/**
 * Full-stack E2E against the real Go API + next start (playwright.real.config.ts): sites are published through the
 * Studio API (edit → sandboxed compile → publish), then consumed through the share routes and the Feed.
 * Runs on three projects: mobile (390×844, touch), tablet (820×1180), desktop (1440×900); screenshots at DPR 1.
 */
import { expect, test, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { publish, raw, register, setVisibility, type TestUser } from './api';
import { SITES } from './sites';

const SHOTS = path.join(import.meta.dirname, '..', 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const ROOT = path.join(import.meta.dirname, '..', '..', '..', '..');
const JSQR = readFileSync(path.join(ROOT, 'packages/runtime/node_modules/jsqr/dist/jsQR.js'), 'utf8');

const WEB = `http://localhost:${process.env.WEB_PORT ?? '13008'}`;
const RE_WEB = WEB.replace(/[.:/]/g, (c) => `\\${c}`);
const CURRENT = '[data-wv-surface][data-wv-role="current"]';
const CURRENT_SCROLLER = `${CURRENT} [data-wv-scroller]`;

type Published = { siteId: string; buildId: string; pages: Array<{ id: string; key: string; slug: string }> };

let owner: TestUser;
let other: TestUser;
const sites: Published[] = [];
const TITLES = ['Sunset Journal', 'Neon Nights', 'Forest Notes'];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  owner = await register('owner');
  other = await register('other');
  for (const [i, s] of SITES.entries()) {
    sites.push((await publish(owner, s.files, { slug: s.slug, title: TITLES[i]! })) as Published);
  }
});

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(SHOTS, `real-${test.info().project.name}-${name}.png`) });

async function signIn(context: BrowserContext, user: TestUser) {
  await context.addCookies([{ name: 'wst', value: user.token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
}

async function current(page: Page): Promise<string> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return 'none';
    if (el.dataset.wvSurface !== 'page') return el.dataset.wvSurface ?? 'none';
    return `${el.dataset.wvSite}/${el.dataset.wvPage}`;
  }, CURRENT);
}

async function settled(page: Page) {
  await expect.poll(async () => (await page.getAttribute('[data-wv-viewport]', 'data-wv-state')) ?? '', { timeout: 8000 }).toMatch(/^(idle|scrolling|atEdge)$/);
}

async function expectCurrent(page: Page, value: string) {
  await expect.poll(() => current(page), { timeout: 12_000 }).toBe(value);
  await settled(page);
}

async function scrollTop(page: Page): Promise<{ top: number; max: number }> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel)!;
    return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight };
  }, CURRENT_SCROLLER);
}

async function setScrollTop(page: Page, top: number | 'bottom') {
  await page.evaluate(
    ([sel, t]) => {
      const el = document.querySelector<HTMLElement>(sel as string)!;
      el.scrollTop = t === 'bottom' ? el.scrollHeight : (t as number);
    },
    [CURRENT_SCROLLER, top] as const,
  );
  await page.waitForTimeout(80);
}

const isTouch = () => test.info().project.name === 'mobile';

async function cdp(page: Page): Promise<CDPSession> {
  return page.context().newCDPSession(page);
}

async function drag(page: Page, s: CDPSession, from: [number, number], to: [number, number], ms = 300, steps = 15) {
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from[0], y: from[1] }] });
  for (let i = 1; i <= steps; i++) {
    const x = from[0] + ((to[0] - from[0]) * i) / steps;
    const y = from[1] + ((to[1] - from[1]) * i) / steps;
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    await page.waitForTimeout(ms / steps);
  }
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function canvasCenter(page: Page): Promise<[number, number]> {
  const box = (await page.locator('[data-wv-viewport]').boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Real input inside the page: a finger drag (mobile) or wheel notches (tablet/desktop). */
async function scrollInside(page: Page) {
  const [x, y] = await canvasCenter(page);
  if (isTouch()) {
    const s = await cdp(page);
    await drag(page, s, [x, y + 250], [x, y - 200], 400);
  } else {
    await page.mouse.move(x, y);
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, 100);
      await page.waitForTimeout(30);
    }
  }
  await page.waitForTimeout(700);
}

/** Overscroll past the bottom of the current page: a ≥ T pull (touch) or the wheel latch + Σ ≥ 120 (wheel). */
async function overscrollNext(page: Page) {
  await settled(page);
  await setScrollTop(page, 'bottom');
  const [x, y] = await canvasCenter(page);
  if (isTouch()) {
    const s = await cdp(page);
    await drag(page, s, [x, y + 200], [x, y - 60], 600, 20);
  } else {
    await page.mouse.move(x, y);
    await page.waitForTimeout(260); // edge latch (200 ms)
    await page.mouse.wheel(0, 100);
    await page.mouse.wheel(0, 60); // Σ = 160 ≥ 120 within 300 ms
  }
}

function idOf(i: number) {
  return sites[i]!.siteId;
}

test('standalone: SSR first paint, internal scroll, overscroll to the next page, URL per page, end card never leaves the site', async ({ page, request }) => {
  const id = idOf(0);
  // Server-rendered page HTML (crawlers, first paint) with OG tags.
  const html = await (await request.get(`/s/${id}`)).text();
  expect(html).toContain('Sunset Journal');
  expect(html).toContain('Notes from the road, part 1.');
  expect(html).toMatch(/<meta property="og:title" content="Sunset Journal"/);

  await page.goto(`/s/${id}`);
  await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-status', 'ready');
  await settled(page);
  expect(await current(page)).toBe(`${id}/home`);
  // V-6.8: the URL names the page.
  await expect(page).toHaveURL(new RegExp(`/s/${id}/home$`));
  // Canvas geometry (design.md §10.1).
  const vw = page.viewportSize()!.width;
  const box = (await page.locator('[data-wv-viewport]').boundingBox())!;
  expect(Math.round(box.width)).toBe(Math.min(vw, 520));
  expect(await page.getAttribute('[data-testid="site-player-slot"]', 'data-presentation')).toBe(vw > 520 ? 'column' : 'compact');
  await shot(page, 'standalone-home');

  // Internal scroll does not page.
  await scrollInside(page);
  const m = await scrollTop(page);
  expect(m.top).toBeGreaterThan(150);
  expect(m.top).toBeLessThan(m.max);
  expect(await current(page)).toBe(`${id}/home`);

  // Overscroll past the bottom → next page of the same site; the URL follows (replaceState).
  await overscrollNext(page);
  await expectCurrent(page, `${id}/photos`);
  await expect(page).toHaveURL(new RegExp(`/s/${id}/photos$`));
  await expect(page.locator(`${CURRENT} h1`)).toHaveText('Photos from the pier');
  await overscrollNext(page);
  await expectCurrent(page, `${id}/contact`);
  await expect(page).toHaveURL(new RegExp(`/s/${id}/contact$`));

  // After the last page: the end card (Standalone never leaves the site, no auto-advance).
  await overscrollNext(page);
  await expectCurrent(page, 'endCard');
  const card = page.locator(`${CURRENT} [data-wv-card="end"]`);
  await expect(card).toContainText('Sunset Journal');
  await expect(card.getByRole('button', { name: /Open in WEBSTER feed/ })).toBeVisible();
  await shot(page, 'standalone-end-card');
  await page.waitForTimeout(1500);
  expect(await current(page)).toBe('endCard');
  await expect(page).toHaveURL(new RegExp(`/s/${id}/contact$`));
  // Further input on the end card stays in the site.
  if (!isTouch()) {
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(600);
    expect(await current(page)).toBe('endCard');
  }
  // Replay → page 1.
  await card.getByRole('button', { name: /Replay/ }).click();
  await expectCurrent(page, `${id}/home`);

  // Deep link to a page slug.
  await page.goto(`/s/${id}/photos`);
  await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-page', 'photos');
  await expectCurrent(page, `${id}/photos`);
});

test('share sheet: copy link creates a short link, /c/<code> resolves, QR decodes to it; DM share', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const id = idOf(0);
  await page.goto(`/s/${id}`);
  await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-status', 'ready');
  await settled(page);
  // The site's own ShareButton → PlatformHost.share → the WEBSTER share sheet.
  await page.locator(`${CURRENT} [data-wv-scroller]`).getByRole('button', { name: /share|공유/i }).last().click();
  const sheet = page.getByTestId('share-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('share-url')).toContainText(`/s/${id}`);
  await sheet.getByTestId('share-copy').click();
  await expect(sheet.getByTestId('share-url')).toContainText('/c/');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(new RegExp(`^${RE_WEB}/c/[0-9A-Za-z]{7,12}$`));
  await shot(page, 'share-sheet');

  // QR code: rendered server-side (SVG, no external references) and decodable back to a short link.
  await sheet.getByTestId('share-qr').click();
  const img = sheet.getByTestId('share-qr-img');
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(240);
  await page.addScriptTag({ content: JSQR });
  const decoded = await img.evaluate((el: HTMLImageElement) => {
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 480;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 480, 480);
    g.drawImage(el, 40, 40, 400, 400);
    const d = g.getImageData(0, 0, 480, 480);
    return (window as unknown as { jsQR: (a: Uint8ClampedArray, w: number, h: number) => { data: string } | null }).jsQR(d.data, 480, 480)?.data ?? null;
  });
  expect(decoded).toMatch(new RegExp(`^${RE_WEB}/c/[0-9A-Za-z]{7,12}$`));
  await page.keyboard.press('Escape');

  // The copied short link resolves (and counts a click) to the immutable id URL.
  await page.goto(copied);
  await expect(page).toHaveURL(new RegExp(`/s/${id}(/home)?$`));
  await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-site-id', id);
  const code = copied.split('/c/')[1]!;
  const links = await owner.api.call('resolveShareLink', { path: { code } });
  expect(links.site_id).toBe(id);

  // Signed in: "Send in WEBSTER" sends a site_share through shareViaDm (the DM module is merged: the owner gets it).
  await signIn(context, other);
  await page.goto(`/s/${id}`);
  await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-status', 'ready');
  await page.locator(`${CURRENT} [data-wv-scroller]`).getByRole('button', { name: /share|공유/i }).last().click();
  await page.getByTestId('share-dm-open').click();
  const dm = page.getByTestId('share-dm');
  await expect(dm).toBeVisible();
  await dm.getByLabel('Send to').fill(`@${owner.handle}`);
  await dm.getByRole('button', { name: 'Add' }).click();
  await expect(dm.getByLabel('Recipients')).toContainText(`@${owner.handle}`);
  await dm.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Sent', { exact: true }).first()).toBeVisible();
  await shot(page, 'share-dm');
  const inbox = await owner.api.call('listConversations');
  expect(inbox.items.some((c) => c.last_message?.kind === 'site_share' && c.last_message.share?.target_id === id)).toBe(true);
  await context.clearCookies();
});

test('Open Graph: per-page tags, generated card image, canonical id URL', async ({ request }) => {
  const id = idOf(0);
  const html = await (await request.get(`/s/${id}/photos`)).text();
  const meta = (p: string) => html.match(new RegExp(`<meta (?:property|name)="${p}" content="([^"]*)"`))?.[1];
  expect(meta('og:title')).toBe('Photos · Sunset Journal');
  expect(meta('og:url')).toBe(`${WEB}/s/${id}/photos`);
  expect(meta('og:type')).toBe('website');
  expect(meta('twitter:card')).toBe('summary_large_image');
  expect(meta('theme-color') ?? '').toMatch(/^#[0-9A-F]{6}$|^$/);
  expect(html).toContain(`<link rel="canonical" href="${WEB}/s/${id}/photos"/>`);
  const image = meta('og:image')!;
  expect(image).toContain('/v1/og/image?path=');
  const png = await request.get(image);
  expect(png.status()).toBe(200);
  expect(png.headers()['content-type']).toBe('image/png');
  // The app association files are served on the web origin.
  const aasa = await request.get('/.well-known/apple-app-site-association');
  expect(aasa.headers()['content-type']).toBe('application/json');
  expect(JSON.stringify(await aasa.json())).toContain('"/s/*"');
  const al = await request.get('/.well-known/assetlinks.json');
  expect((await al.json())[0].target.package_name).toBe('app.webster.mobile');
});

test('private site: 404 for others, bundle not fetchable; the owner still sees it with private caching', async ({ page, context, request }) => {
  const s = sites[2]!;
  await setVisibility(owner, s.siteId, 'private');
  try {
    const anon = await request.get(`/s/${s.siteId}`);
    expect(anon.status()).toBe(404);
    expect(await anon.text()).not.toContain('Forest Notes');
    const og = await (await request.get(`/v1/og?path=${encodeURIComponent(`/s/${s.siteId}`)}`)).json();
    expect(og.title).toBe('WEBSTER');
    expect(og.robots).toBe('noindex');
    const b = await request.get(`/v1/sites/${s.siteId}/builds/${s.buildId}/bundle`);
    expect(b.status()).toBe(404);
    const direct = await raw(`/v1/sites/${s.siteId}/builds/${s.buildId}/bundle`, { headers: { authorization: `Bearer ${other.token}` } });
    expect(direct.status).toBe(404);
    // Signed-in non-owner.
    await signIn(context, other);
    expect((await page.goto(`/s/${s.siteId}`))!.status()).toBe(404);
    await context.clearCookies();
    // The owner.
    const own = await raw(`/v1/sites/${s.siteId}/builds/${s.buildId}/bundle`, { headers: { authorization: `Bearer ${owner.token}` } });
    expect(own.status).toBe(200);
    expect(own.headers.get('cache-control')).toBe('private, no-cache');
    await signIn(context, owner);
    expect((await page.goto(`/s/${s.siteId}`))!.status()).toBe(200);
    await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-status', 'ready');
    await context.clearCookies();
  } finally {
    await setVisibility(owner, s.siteId, 'public');
  }
  // Public again: shared caching (bounded, ADR-0821).
  const pub = await raw(`/v1/sites/${s.siteId}/builds/${s.buildId}/bundle`);
  expect(pub.headers.get('cache-control')).toBe('public, max-age=300'); // ADR-0821: short shared caching so removals and visibility changes propagate
});

test('feed: site 1 last page → site 2 (prefetched), signals batched in snake_case, action column', async ({ page }) => {
  const [a, b, c] = [idOf(0), idOf(1), idOf(2)];
  const batches: Array<Array<Record<string, unknown>>> = [];
  await page.route('**/v1/feed/signals', async (route) => {
    const body = route.request().postDataJSON() as { signals: Array<Record<string, unknown>> };
    batches.push(body.signals);
    await route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ accepted: body.signals.length, duplicates: 0, rejected: 0 }) });
  });
  const bundleRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/bundle')) bundleRequests.push(r.url());
  });
  // An injected source of the three published sites (deterministic order; the public listing API is checked below).
  const listed = await owner.api.call('listUserSites', { path: { userId: owner.id } });
  expect(listed.items.map((x) => x.id).sort()).toEqual([a, b, c].sort());
  await page.goto(`/feed?sites=${a},${b},${c}`);
  const player = page.getByTestId('feed-player');
  await expect(player).toHaveAttribute('data-state', 'ready');
  await expect(player).toHaveAttribute('data-site-id', a);
  await settled(page);
  expect(await current(page)).toBe(`${a}/home`);
  await expect(page.getByTestId('feed-site-bar')).toContainText('Sunset Journal');
  await shot(page, 'feed-site1');

  await overscrollNext(page);
  await expectCurrent(page, `${a}/photos`);
  expect(bundleRequests.some((u) => u.includes(b))).toBe(false); // not yet: the next site is prefetched on the last page
  await overscrollNext(page);
  await expectCurrent(page, `${a}/contact`);
  // V-10.4: entering the last page prefetches the next site's bundle.
  await expect.poll(() => bundleRequests.some((u) => u.includes(b)), { timeout: 8000 }).toBe(true);
  await overscrollNext(page);
  // Feed Mode leaves the site after its last page: next recommended site, page 1.
  await expectCurrent(page, `${b}/intro`);
  await expect(player).toHaveAttribute('data-site-id', b);
  await expect(page).toHaveURL(/\/feed\?sites=/);
  await expect(page.getByTestId('feed-site-bar')).toContainText('Neon Nights');
  await shot(page, 'feed-site2');

  // Upward from page 1 of site 2 returns to the previous site (back stack).
  if (!isTouch()) {
    await page.keyboard.press('k');
    await expectCurrent(page, `${a}/contact`);
    await page.keyboard.press('j');
    await expectCurrent(page, `${b}/intro`);
  }

  // Action column: Share opens the share sheet for the current site.
  await page.getByTestId('feed-site-bar').getByRole('button', { name: 'Share' }).click();
  await expect(page.getByTestId('share-sheet')).toBeVisible();
  await expect(page.getByTestId('share-url')).toContainText(`/s/${b}`);
  await page.keyboard.press('Escape');

  // Flush the batch (as on backgrounding) and check the wire form.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => batches.flat().length, { timeout: 8000 }).toBeGreaterThan(3);
  const all = batches.flat();
  const views = all.filter((x) => x.name === 'page_view');
  expect(views[0]).toMatchObject({ site_id: a, page_id: 'home', page_index: 0, entry: 'initial', mode: 'feed' });
  expect(views.some((v) => v.site_id === b && v.page_id === 'intro' && v.entry === 'next')).toBe(true);
  expect(all.some((x) => x.name === 'page_dwell_ms' && typeof x.max_scroll_ratio === 'number')).toBe(true);
  expect(all.some((x) => (x.name === 'site_complete' || x.name === 'site_skip') && x.site_id === a)).toBe(true);
  for (const x of all) {
    expect(Object.keys(x).every((k) => /^[a-z_]+$/.test(k))).toBe(true);
    expect(x.visit_id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  }
});

test('feed: open-in-feed from the standalone end card continues with getFeed recommendations', async ({ page }) => {
  const id = idOf(1);
  await page.goto(`/s/${id}/lineup`);
  await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-status', 'ready');
  await expectCurrent(page, `${id}/lineup`);
  await overscrollNext(page);
  await expectCurrent(page, 'endCard');
  await page.locator(`${CURRENT}`).getByRole('button', { name: /Open in WEBSTER feed/ }).click();
  await expect(page).toHaveURL(new RegExp(`/feed\\?start=${id}`));
  const player = page.getByTestId('feed-player');
  await expect(player).toHaveAttribute('data-site-id', id);
  // getFeed (A05, merged): the start site first, then the recommendations continue after its last page.
  await settled(page);
  await overscrollNext(page);
  await expectCurrent(page, `${id}/lineup`);
  await overscrollNext(page);
  await expect.poll(() => current(page), { timeout: 15_000 }).not.toBe(`${id}/lineup`);
  await settled(page);
  const after = await current(page);
  expect([idOf(0), idOf(2)].some((o) => after.startsWith(`${o}/`)) || after === 'endCard', `after the start site: ${after}`).toBe(true);
  // Without parameters: the real recommendation list.
  await page.goto('/feed');
  await expect(page.getByTestId('feed-player')).toHaveAttribute('data-state', 'ready');
});

test('/@handle keeps working after a handle change via the id-based URL; embed mode', async ({ page }) => {
  const profileSrc = readFileSync(path.join(ROOT, 'packages/cli/templates/profile.wview'), 'utf8');
  const prof = (await publish(owner, { 'main.wview': profileSrc }, { slug: `me-${Date.now().toString(36)}`, title: 'Owner profile', kind: 'profile' })) as Published;
  await owner.api.call('updateMyProfile', { body: { profile_site_id: prof.siteId } });
  const oldHandle = owner.handle;
  await page.goto(`/@${oldHandle}`);
  await expect(page).toHaveURL(new RegExp(`/s/${prof.siteId}(/home)?$`));
  await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-site-id', prof.siteId);

  const newHandle = `${oldHandle.slice(0, 26)}_n`;
  await owner.api.call('updateMyAccount', { body: { handle: newHandle } });
  owner.handle = newHandle;
  // The old vanity URL still resolves (handle history), the new one too, and the id URL never changed.
  await page.goto(`/@${oldHandle}`);
  await expect(page).toHaveURL(new RegExp(`/s/${prof.siteId}(/home)?$`));
  await page.goto(`/@${newHandle}`);
  await expect(page).toHaveURL(new RegExp(`/s/${prof.siteId}(/home)?$`));
  // Vanity site URLs follow the rename too (/@handle/<slug>).
  await page.goto(`/@${oldHandle}/sunset-journal`);
  await expect(page).toHaveURL(new RegExp(`/s/${idOf(0)}(/home)?$`));
  await page.goto(`/s/${prof.siteId}`);
  await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-status', 'ready');

  // Embed: framable player with the page pill; the end card opens WEBSTER in a new tab.
  const res = await page.goto(`/embed/s/${idOf(0)}`);
  expect(res!.headers()['x-frame-options']).toBeUndefined();
  await expect(page.locator('[data-testid="site-player-slot"]')).toHaveAttribute('data-mode', 'embed');
  await expect(page.locator('.wv-pill')).toBeVisible();
  await shot(page, 'embed');
});
