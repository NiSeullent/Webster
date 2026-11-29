// Desktop Chromium (1280×800, column presentation): wheel, keyboard, focus, end card, feed, restoration, motion.
import { expect, test } from '@playwright/test';
import { CURRENT, CURRENT_SCROLLER, actions, current, expectCurrent, open, scrollerMetrics, setScrollTop, settled, signals } from './helpers.js';
import { shot } from './helpers.js';

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
});

/** Moves the mouse over the canvas and wheels in notches of `dy`. */
async function wheel(page: import('@playwright/test').Page, dy: number, times = 1, gapMs = 16, dx = 0) {
  const box = (await page.locator('[data-testid="canvas"]').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < times; i++) {
    await page.mouse.wheel(dx, dy);
    if (gapMs) await page.waitForTimeout(gapMs);
  }
}

test('column presentation: canvas 520 px centred on an ambient backdrop; landmarks and live region', async ({ page }) => {
  await open(page, 'mode=standalone');
  const box = (await page.locator('[data-testid="canvas"]').boundingBox())!;
  expect(box.width).toBe(520);
  expect(box.x).toBe(380);
  await expect(page.locator(CURRENT)).toHaveAttribute('aria-label', 'Page 1 of 3 — Welcome');
  await expect(page.locator(CURRENT)).toHaveAttribute('role', 'region');
  await page.screenshot({ path: shot('desktop-standalone.png') });
  // the next page is mounted (off-screen, inert, hidden from AT) once the scroll ratio reaches 0.5 (V-10.1)
  expect(await page.locator('[data-wv-surface][data-wv-role="offscreen"]').count()).toBe(0);
  await wheel(page, 120, 14, 30);
  await page.waitForTimeout(300);
  await expect(page.locator('[data-wv-surface][data-wv-role="offscreen"]').first()).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('[data-wv-surface][data-wv-role="offscreen"]').first()).toHaveAttribute('data-wv-page', 'short');
  const inert = await page.evaluate(() => [...document.querySelectorAll('[data-wv-surface]:not([data-wv-role="current"])')].every((e) => (e as HTMLElement).inert));
  expect(inert).toBe(true);
});

test('internal scroll does not page', async ({ page }) => {
  await open(page, 'mode=standalone');
  await wheel(page, 100, 8, 30);
  await page.waitForTimeout(400);
  const m = await scrollerMetrics(page);
  expect(m.top).toBeGreaterThan(300);
  expect(m.top).toBeLessThan(m.max);
  expect(await current(page)).toBe('sit_ALPHA/home');
});

test('wheel at the bottom: edge latch, accumulation ≥ 120 within 300 ms, then cooldown', async ({ page }) => {
  await open(page, 'mode=standalone');
  await setScrollTop(page, 'bottom');
  await page.waitForTimeout(300); // past the 200 ms edge latch
  await wheel(page, 100, 1, 0); // Σ = 100 < 120
  await page.waitForTimeout(400); // the 300 ms window expires
  await wheel(page, 100, 1, 0); // Σ restarts at 100
  await page.waitForTimeout(100);
  expect(await current(page)).toBe('sit_ALPHA/home');
  await wheel(page, 40, 1, 0); // Σ = 140 within 300 ms → commit
  await expectCurrent(page, 'sit_ALPHA/short');
  // The short page fits (edge both). During the 450 ms cooldown after transitionEnd wheel does not page.
  // settled() already waited 150 ms of settling; wheel immediately:
  await wheel(page, 200, 1, 0);
  await page.waitForTimeout(150);
  expect(await current(page)).toBe('sit_ALPHA/short');
  await page.waitForTimeout(600);
  await wheel(page, 130, 1, 0);
  await expectCurrent(page, 'sit_ALPHA/gallery');
  const s = await signals(page);
  expect(s.filter((x) => x.name === 'page_view').map((x) => x.pageId)).toEqual(['home', 'short', 'gallery']);
});

test('keyboard paging: PageDown scrolls, then pages at the bottom; Home / End; focus moves to the first heading', async ({ page }) => {
  await open(page, 'mode=standalone');
  await page.locator('body').click({ position: { x: 10, y: 10 } });
  let pages = 0;
  for (let i = 0; i < 20 && (await current(page)) === 'sit_ALPHA/home'; i++) {
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(450);
    pages++;
  }
  expect(pages).toBeGreaterThan(2); // it scrolled first
  await expectCurrent(page, 'sit_ALPHA/short');
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('A short page');
  await expect(page.locator('[role="status"][aria-live="polite"]')).toHaveText('Page 2 of 3 — Say hi');
  await page.keyboard.press('End');
  await expectCurrent(page, 'sit_ALPHA/gallery');
  await page.keyboard.press('Home');
  await expectCurrent(page, 'sit_ALPHA/home');
  // key repeat never pages (V-4.9): auto-repeat keydowns at the bottom edge are ignored
  await setScrollTop(page, 'bottom');
  await page.waitForTimeout(200);
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', repeat: true, bubbles: true, cancelable: true })));
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(300);
  expect(await current(page)).toBe('sit_ALPHA/home');
  await page.keyboard.press('PageDown'); // a fresh press does page
  await expectCurrent(page, 'sit_ALPHA/short');
});

test('ArrowUp at the top of page 2 enters page 1 at its bottom (V-5.1)', async ({ page }) => {
  await open(page, 'mode=standalone&page=short');
  await page.keyboard.press('ArrowUp');
  await expectCurrent(page, 'sit_ALPHA/home');
  const m = await scrollerMetrics(page);
  expect(m.max - m.top).toBeLessThanOrEqual(2);
});

test('a horizontal scroller does not page; a nested vertical scroller consumes its wheel stream', async ({ page }) => {
  await open(page, 'mode=standalone');
  const carousel = page.locator('[data-testid="carousel"]');
  const cb = (await carousel.boundingBox())!;
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(120, 0);
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(300);
  expect(await carousel.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
  expect(await current(page)).toBe('sit_ALPHA/home');

  await page.keyboard.press('End');
  await expectCurrent(page, 'sit_ALPHA/gallery');
  const nested = page.locator('[data-testid="nested"]');
  await nested.scrollIntoViewIfNeeded();
  const nb = (await nested.boundingBox())!;
  await page.mouse.move(nb.x + nb.width / 2, nb.y + nb.height / 2);
  for (let i = 0; i < 30; i++) {
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(300);
  const n = await nested.evaluate((e) => ({ top: e.scrollTop, max: e.scrollHeight - e.clientHeight }));
  expect(n.top).toBeGreaterThan(0);
  expect(await current(page)).toBe('sit_ALPHA/gallery');
});

test('a focused input suppresses paging; blurring it restores paging', async ({ page }) => {
  await open(page, 'mode=standalone&page=short');
  await page.locator('[data-testid="name-input"]').click();
  await page.keyboard.type('Jane');
  await page.waitForTimeout(300);
  await wheel(page, 200, 2, 50);
  await page.keyboard.press('PageDown');
  await page.waitForTimeout(500);
  expect(await current(page)).toBe('sit_ALPHA/short');
  await expect(page.locator('[data-testid="name-input"]')).toHaveValue('Jane');
  await page.locator('[data-testid="name-input"]').blur();
  await page.waitForTimeout(500);
  await wheel(page, 150, 1, 0);
  await expectCurrent(page, 'sit_ALPHA/gallery');
});

test('Standalone: the end card after the last page; Replay returns to page 1', async ({ page }) => {
  await open(page, 'mode=standalone&page=gallery');
  await setScrollTop(page, 'bottom');
  await page.waitForTimeout(300);
  await wheel(page, 150, 1, 0);
  await expectCurrent(page, 'endCard');
  await expect(page.locator(CURRENT)).toContainText('Sunset Travel');
  await expect(page.locator(CURRENT).getByRole('button', { name: 'Open in WEBSTER feed' })).toBeVisible();
  await expect(page.locator('[role="status"][aria-live="polite"]')).toHaveText('End of site');
  await page.screenshot({ path: shot('desktop-end-card.png') });
  // never auto-advances
  await page.waitForTimeout(1500);
  expect(await current(page)).toBe('endCard');
  await page.locator(CURRENT).getByRole('button', { name: 'Open in WEBSTER feed' }).click();
  expect(await actions(page)).toEqual(['openInFeed:sit_ALPHA']);
  const s = await signals(page);
  expect(s.filter((x) => x.name === 'site_complete')).toHaveLength(1);
  await page.locator(CURRENT).getByRole('button', { name: 'Replay' }).click();
  await expectCurrent(page, 'sit_ALPHA/home');
});

test('Feed: past the last page moves to the next recommended site, then to the feed end', async ({ page }) => {
  await open(page, 'mode=feed');
  await page.keyboard.press('End');
  await expectCurrent(page, 'sit_ALPHA/gallery');
  await setScrollTop(page, 'bottom');
  await page.waitForTimeout(300);
  await wheel(page, 150, 1, 0);
  await expectCurrent(page, 'sit_BRAVO/intro');
  await expect(page.locator('[role="status"][aria-live="polite"]')).toHaveText('Neon Nights, DJ Kim. Page 1 of 2 — Intro');
  const s = await signals(page);
  const names = s.map((x) => `${x.name}:${x.siteId}`);
  const i = names.indexOf('page_view:sit_BRAVO');
  expect(names.slice(i - 2, i + 1)).toEqual(['page_dwell_ms:sit_ALPHA', 'site_skip:sit_ALPHA', 'page_view:sit_BRAVO']);
  // j / k single-key shortcuts (Feed only)
  await page.keyboard.press('j');
  await expectCurrent(page, 'sit_BRAVO/lineup');
  await page.keyboard.press('j');
  await expectCurrent(page, 'sit_CHARLIE/only');
  await page.keyboard.press('j');
  await expectCurrent(page, 'endCard');
  await expect(page.locator(CURRENT)).toContainText("You're all caught up");
  await page.keyboard.press('k');
  await expectCurrent(page, 'sit_CHARLIE/only');
  await page.keyboard.press('Home');
  await settled(page);
  expect(await current(page)).toBe('sit_CHARLIE/only'); // single page: Home stays
});

test('scroll restoration on reload and on history back (V-9)', async ({ page }) => {
  await open(page, 'mode=standalone');
  await wheel(page, 100, 9, 30);
  await page.waitForTimeout(1400); // idle save after 1 s
  const before = (await scrollerMetrics(page)).top;
  expect(before).toBeGreaterThan(400);
  await page.reload();
  await page.waitForSelector(CURRENT);
  await settled(page);
  expect(Math.abs((await scrollerMetrics(page)).top - before)).toBeLessThanOrEqual(2);
  expect((await signals(page))[0]).toMatchObject({ name: 'page_view', entry: 'restore' });
  // history: leave the site, come back
  await page.goto('./?route=other');
  await expect(page.getByRole('heading', { name: 'Another page' })).toBeVisible();
  await page.goBack();
  await page.waitForSelector(CURRENT);
  await settled(page);
  expect(Math.abs((await scrollerMetrics(page)).top - before)).toBeLessThanOrEqual(2);
  expect(await current(page)).toBe('sit_ALPHA/home');
});

test('transitions animate transform only (320 ms); reduced motion cross-fades ≤ 120 ms', async ({ page }) => {
  await open(page, 'mode=standalone');
  await page.keyboard.press('End');
  const normal = await page.evaluate(() =>
    document.getAnimations().map((a) => ({ d: (a.effect as KeyframeEffect).getTiming().duration, props: Object.keys((a.effect as KeyframeEffect).getKeyframes()[0] ?? {}).filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)) })),
  );
  expect(normal.length).toBeGreaterThanOrEqual(2);
  for (const a of normal) {
    expect(a.d).toBe(320);
    expect(a.props).toEqual(['transform']);
  }
  await expectCurrent(page, 'sit_ALPHA/gallery');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(200); // the media query change reaches the engine (prefs event)
  await page.keyboard.press('Home');
  const reduced = await page.evaluate(() =>
    document.getAnimations().map((a) => ({ d: (a.effect as KeyframeEffect).getTiming().duration as number, props: Object.keys((a.effect as KeyframeEffect).getKeyframes()[0] ?? {}) })),
  );
  expect(reduced.length).toBeGreaterThanOrEqual(1);
  for (const a of reduced) {
    expect(a.d).toBeLessThanOrEqual(120);
    expect(a.props).toContain('opacity');
  }
  await expectCurrent(page, 'sit_ALPHA/home');
});

test('skip control: first focusable element, visible on focus, dispatches navigate (V-11.5)', async ({ page }) => {
  await open(page, 'mode=standalone');
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.evaluate((sel) => (document.querySelector(sel) as HTMLElement).focus(), `${CURRENT_SCROLLER} .wv-skip`);
  const skip = page.locator(`${CURRENT} .wv-skip`);
  await expect(skip).toHaveText('Skip to next page');
  const box = (await skip.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Enter');
  await expectCurrent(page, 'sit_ALPHA/short');
});

test('Korean labels', async ({ page }) => {
  await open(page, 'mode=standalone&lang=ko-KR');
  await expect(page.locator(CURRENT)).toHaveAttribute('aria-label', '3페이지 중 1페이지 — Welcome');
});
