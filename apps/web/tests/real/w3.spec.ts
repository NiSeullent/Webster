/**
 * Final conformance (A10 W3) on the real stack — the web player:
 *  - A8.1  service styles never leak into sites: the next-page hint uses the site's body font, a site <a> is not
 *          the service accent colour, the canvas root sets its own font / colour / focus ring (3 sample sites);
 *  - A3.13 the browser's default font size (20 px) scales site text 1.25× with no horizontal overflow at 390 px;
 *  - A3.8  viewport meta: interactive-widget=resizes-visual, pinch zoom allowed;
 *  - A3.12 the "Single-key shortcuts" switch (Settings → Appearance) turns j/k off in the Feed, persists, arrows work;
 *  - A9.6  More → Report on /s/<site> reports the site and the page (listMyReports);
 *  - G8.4  Feed More → Not interested calls postFeedFeedback and skips to the next site.
 */
import { expect, test, type Page } from '@playwright/test';
import { publish, register, type TestUser } from './api';
import { SITES } from './sites';

const CURRENT = '[data-wv-surface][data-wv-role="current"]';
const project = () => test.info().project.name;

let owner: TestUser;
let viewer: TestUser;
const sites: Array<{ siteId: string; pages: Array<{ id: string; key: string; slug: string }> }> = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  owner = await register('wowner');
  viewer = await register('wviewer');
  // Unlisted: reachable by link and by the injected feed source, but never recommended by getFeed, so the sites of
  // player.spec.ts (same database) keep being the only recommendations there.
  for (const s of SITES) sites.push(await publish(owner, s.files, { slug: s.slug, title: s.slug, visibility: 'unlisted' }));
});

async function signIn(page: Page, user: TestUser) {
  await page.context().addCookies([{ name: 'wst', value: user.token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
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

async function ready(page: Page) {
  await expect(page.locator(`${CURRENT} [data-wv-page]`)).toBeVisible({ timeout: 30_000 });
  await settled(page);
}

test('A3.8: viewport meta resizes the visual viewport only and keeps pinch zoom', async ({ page }) => {
  await page.goto(`/s/${sites[0]!.siteId}`);
  const content = (await page.locator('meta[name="viewport"]').getAttribute('content')) ?? '';
  expect(content).toContain('interactive-widget=resizes-visual');
  expect(content).toContain('width=device-width');
  expect(content).not.toMatch(/maximum-scale|user-scalable\s*=\s*(no|0)/);
});

test('A8.1: next-page hint in the site body font; site links and focus are not service-styled (3 sites)', async ({ page }) => {
  for (const [i, s] of sites.entries()) {
    await page.goto(`/s/${s.siteId}`);
    await ready(page);
    const r = await page.evaluate((sel) => {
      const hint = document.querySelector<HTMLElement>('.wv-indicator > span');
      const canvas = document.querySelector<HTMLElement>('[data-wv-canvas]');
      const pageRoot = document.querySelector<HTMLElement>(`${sel} [data-wv-page]`)!;
      const body = [...pageRoot.querySelectorAll<HTMLElement>('*')].find((el) => el.children.length === 0 && /Notes from the road|Travel notes|A club night|Field notes/.test(el.textContent ?? ''))!;
      // The service accent as the browser resolves it (outside the canvas).
      const probe = document.createElement('span');
      probe.style.color = 'var(--wui-color-accent)';
      document.body.appendChild(probe);
      const accent = getComputedStyle(probe).color;
      probe.remove();
      // A plain site anchor (no renderer class) inside the page: it must not pick up the service `a` rule.
      const a = document.createElement('a');
      a.href = '#x';
      a.textContent = 'link';
      pageRoot.appendChild(a);
      const linkColor = getComputedStyle(a).color;
      a.focus();
      const outline = getComputedStyle(a).outlineColor;
      a.remove();
      const serviceRing = (() => {
        const p = document.createElement('span');
        p.style.color = 'var(--wui-color-focus-ring)';
        document.body.appendChild(p);
        const c = getComputedStyle(p).color;
        p.remove();
        return c;
      })();
      return {
        hintFont: hint ? getComputedStyle(hint).fontFamily : '',
        canvasFont: canvas ? getComputedStyle(canvas).fontFamily : '',
        bodyFont: body ? getComputedStyle(body).fontFamily : '',
        canvasColor: canvas ? getComputedStyle(canvas).color : '',
        pageColor: getComputedStyle(pageRoot).color,
        serviceFont: getComputedStyle(document.body).fontFamily,
        accent,
        linkColor,
        outline,
        serviceRing,
      };
    }, CURRENT);
    expect(r.bodyFont, `site ${i} body text`).not.toBe('');
    expect(r.hintFont, `site ${i} hint font`).toBe(r.bodyFont);
    expect(r.canvasFont, `site ${i} canvas font`).toBe(r.bodyFont);
    expect(r.hintFont).not.toBe(r.serviceFont);
    expect(r.canvasColor).toBe(r.pageColor);
    expect(r.linkColor, `site ${i} link colour`).not.toBe(r.accent);
    expect(r.outline, `site ${i} focus ring`).not.toBe(r.serviceRing);
  }
});

test('A3.13: a 20 px browser default font size scales site text 1.25× without horizontal overflow', async ({ browser }) => {
  test.skip(project() !== 'mobile', 'one 390 px run is enough');
  const s = sites[0]!;
  const measure = async (standard: number | null) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    if (standard) {
      // The browser's "default font size" setting (Chrome: Settings → Appearance → Font size).
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Page.enable');
      await cdp.send('Page.setFontSizes', { fontSizes: { standard } });
    }
    await page.goto(`/s/${s.siteId}`);
    await ready(page);
    // the real appearance is applied after hydration
    await page.waitForTimeout(500);
    const m = await page.evaluate((sel) => {
      const pageRoot = document.querySelector<HTMLElement>(`${sel} [data-wv-page]`)!;
      const body = [...pageRoot.querySelectorAll<HTMLElement>('*')].find((el) => el.children.length === 0 && /Notes from the road/.test(el.textContent ?? ''))!;
      const scroller = document.querySelector<HTMLElement>(`${sel} [data-wv-scroller]`)!;
      return {
        root: parseFloat(getComputedStyle(document.documentElement).fontSize),
        text: parseFloat(getComputedStyle(body).fontSize),
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        canvasOverflow: scroller.scrollWidth - scroller.clientWidth,
      };
    }, CURRENT);
    await ctx.close();
    return m;
  };
  const base = await measure(null);
  const big = await measure(20);
  expect(base.root).toBe(16);
  expect(big.root).toBe(20);
  expect(big.text / base.text).toBeGreaterThan(1.2);
  expect(big.text / base.text).toBeLessThan(1.3);
  expect(big.docOverflow).toBeLessThanOrEqual(0);
  expect(big.canvasOverflow).toBeLessThanOrEqual(0);
});

test('A3.12: the Single-key shortcuts switch turns j/k off in the Feed and persists; arrows keep paging', async ({ page }) => {
  test.skip(project() !== 'desktop', 'keyboard');
  await signIn(page, viewer);
  const [a, b] = [sites[0]!.siteId, sites[1]!.siteId];
  // default on: j moves on
  await page.goto(`/feed?sites=${a},${b}`);
  await ready(page);
  expect(await current(page)).toBe(`${a}/home`);
  await page.keyboard.press('j');
  await expect.poll(() => current(page), { timeout: 10_000 }).toBe(`${a}/photos`);

  await page.goto('/settings/appearance');
  const sw = page.getByRole('switch', { name: 'Single-key shortcuts' });
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Single-key shortcuts' })).toHaveAttribute('aria-checked', 'false');

  await page.goto(`/feed?sites=${a},${b}`);
  await ready(page);
  expect(await current(page)).toBe(`${a}/home`);
  await page.keyboard.press('j');
  await page.waitForTimeout(800);
  expect(await current(page)).toBe(`${a}/home`);
  // Arrow keys / Page Down still scroll and page (at the bottom edge they move to the next page).
  for (let i = 0; i < 40 && (await current(page)) === `${a}/home`; i++) {
    await page.keyboard.press(i % 2 ? 'PageDown' : 'ArrowDown');
    await page.waitForTimeout(120);
  }
  await expect.poll(() => current(page), { timeout: 10_000 }).toBe(`${a}/photos`);
  await settled(page);
  await page.keyboard.press('j');
  await page.waitForTimeout(800);
  expect(await current(page)).toBe(`${a}/photos`);
  // back on
  await page.goto('/settings/appearance');
  await page.getByRole('switch', { name: 'Single-key shortcuts' }).click();
  await expect(page.getByRole('switch', { name: 'Single-key shortcuts' })).toHaveAttribute('aria-checked', 'true');
});

test('A9.6: More → Report on a site reports the site and the current page', async ({ page }) => {
  test.skip(project() !== 'desktop', 'one run creates the reports');
  await signIn(page, viewer);
  const s = sites[1]!;
  await page.goto(`/s/${s.siteId}`);
  await ready(page);
  const report = async (item: string) => {
    await page.getByRole('button', { name: 'More site actions' }).click();
    await page.getByRole('menuitem', { name: item }).click();
    const sheet = page.getByRole('dialog', { name: /^Report / });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('radio', { name: 'Spam' }).check();
    const done = page.waitForResponse((r) => r.url().endsWith('/v1/reports') && r.request().method() === 'POST');
    await sheet.getByRole('button', { name: 'Report', exact: true }).click();
    expect((await done).status()).toBe(201);
    await expect(sheet).toBeHidden();
  };
  await report('Report site');
  await report('Report this page');
  const mine = await viewer.api.call('listMyReports', { query: { limit: 20 } });
  const intro = s.pages.find((p) => p.key === 'intro')!;
  expect(mine.items.some((r) => r.target_type === 'site' && r.target_id === s.siteId)).toBe(true);
  expect(mine.items.some((r) => r.target_type === 'page' && r.target_id === intro.id)).toBe(true);
  // the owner sees no Report entry on their own site
  await page.context().clearCookies();
  await signIn(page, owner);
  await page.goto(`/s/${s.siteId}`);
  await ready(page);
  await page.getByRole('button', { name: 'More site actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Report site' })).toHaveCount(0);
});

test('G8.4: Feed More → Not interested sends postFeedFeedback and skips to the next site', async ({ page }) => {
  test.skip(project() !== 'desktop', 'one run');
  await signIn(page, viewer);
  const [a, b, c] = sites.map((s) => s.siteId) as [string, string, string];
  await page.goto(`/feed?sites=${a},${b},${c}`);
  await ready(page);
  expect(await current(page)).toBe(`${a}/home`);
  const sent = page.waitForRequest((r) => r.url().endsWith('/v1/feed/feedback') && r.method() === 'POST');
  await page.getByTestId('feed-site-bar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Not interested' }).click();
  const req = await sent;
  expect(req.postDataJSON()).toEqual({ target_type: 'site', target_id: a, kind: 'not_interested' });
  expect((await req.response())?.status()).toBeLessThan(300);
  await expect.poll(() => current(page), { timeout: 10_000 }).toBe(`${b}/intro`);
  await expect(page.getByTestId('feed-player')).toHaveAttribute('data-site-id', b);
});
