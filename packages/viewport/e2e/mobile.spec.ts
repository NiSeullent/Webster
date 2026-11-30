// Mobile emulation (Pixel 7: 412×839, touch, isMobile): real touch input through CDP Input.dispatchTouchEvent,
// which drives native scrolling exactly like a finger.
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { CURRENT, current, expectCurrent, open, scrollerMetrics, setScrollTop, signals } from './helpers.js';
import { shot } from './helpers.js';

async function cdp(page: Page): Promise<CDPSession> {
  const s = await page.context().newCDPSession(page);
  if (process.env.WV_CPU_THROTTLE) await s.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.WV_CPU_THROTTLE) });
  return s;
}

/** A finger drag from (x, y0) to (x1, y1) in `steps` moves over `ms`. */
async function drag(page: Page, s: CDPSession, from: [number, number], to: [number, number], ms = 300, steps = 15) {
  if (ms === 0) {
    // A fling: queue the whole gesture without a round trip per event (CDP keeps the order), so its speed is set by
    // the browser, not by how fast this machine answers CDP calls (a slow CI runner made 90 px take > 100 ms).
    const at = (i: number) => ({ x: from[0] + ((to[0] - from[0]) * i) / steps, y: from[1] + ((to[1] - from[1]) * i) / steps });
    await Promise.all([
      s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from[0], y: from[1] }] }),
      ...Array.from({ length: steps }, (_, i) => s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at(i + 1)] })),
      s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
    ]);
    return;
  }
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from[0], y: from[1] }] });
  for (let i = 1; i <= steps; i++) {
    const x = from[0] + ((to[0] - from[0]) * i) / steps;
    const y = from[1] + ((to[1] - from[1]) * i) / steps;
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    await page.waitForTimeout(ms / steps);
  }
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('compact presentation fills the screen; touch scroll inside a page never pages', async ({ page }) => {
  await open(page, 'mode=feed');
  const box = (await page.locator('[data-testid="canvas"]').boundingBox())!;
  expect(box.width).toBe(412);
  expect(box.x).toBe(0);
  const s = await cdp(page);
  await drag(page, s, [200, 700], [200, 250], 400);
  await page.waitForTimeout(800);
  expect((await scrollerMetrics(page)).top).toBeGreaterThan(200);
  expect(await current(page)).toBe('sit_ALPHA/home');
  await page.screenshot({ path: shot('mobile-feed.png') });
});

test('overscroll past the bottom by ≥ T pages; less than T springs back', async ({ page }) => {
  await open(page, 'mode=standalone');
  const s = await cdp(page);
  await setScrollTop(page, 'bottom');
  // T = max(72, 0.12 · 839) = 100.68 px. A slow 60 px pull does not page.
  await drag(page, s, [200, 600], [200, 540], 600, 20);
  await page.waitForTimeout(500);
  expect(await current(page)).toBe('sit_ALPHA/home');
  // A slow 200 px pull arms and pages on release.
  await drag(page, s, [200, 650], [200, 450], 600, 20);
  await expectCurrent(page, 'sit_ALPHA/short');
});

test('a quick flick from the edge (≥ 24 px, ≥ 0.9 px/ms) pages', async ({ page }) => {
  await open(page, 'mode=standalone&page=short');
  const s = await cdp(page);
  await page.waitForTimeout(500);
  // 90 px (< T = 100.68, ≥ 24) as fast as CDP can deliver: a fling, not an armed pull
  await drag(page, s, [200, 600], [200, 510], 0, 3);
  await expectCurrent(page, 'sit_ALPHA/gallery');
});

test('a horizontal swipe on the carousel scrolls it and never pages', async ({ page }) => {
  await open(page, 'mode=standalone');
  const s = await cdp(page);
  const cb = (await page.locator('[data-testid="carousel"]').boundingBox())!;
  const y = cb.y + cb.height / 2;
  await drag(page, s, [cb.x + cb.width - 20, y], [cb.x + 40, y + 10], 300);
  await page.waitForTimeout(600);
  expect(await page.locator('[data-testid="carousel"]').evaluate((e) => e.scrollLeft)).toBeGreaterThan(50);
  expect(await current(page)).toBe('sit_ALPHA/home');
});

test('upward pull at the top of page 2 returns to page 1, entered at its bottom', async ({ page }) => {
  await open(page, 'mode=standalone&page=short');
  const s = await cdp(page);
  await page.waitForTimeout(300);
  await drag(page, s, [200, 300], [200, 520], 600, 20);
  await expectCurrent(page, 'sit_ALPHA/home');
  const m = await scrollerMetrics(page);
  expect(m.max - m.top).toBeLessThanOrEqual(2);
});

test('Feed: pulling past the last page moves to the next site; the feed has no pull-to-refresh at the top', async ({ page }) => {
  await open(page, 'mode=feed');
  const s = await cdp(page);
  // pull down at the very top of the first site: rubber band only, no reload, no paging
  await drag(page, s, [200, 200], [200, 500], 500, 20);
  await page.waitForTimeout(600);
  expect(await current(page)).toBe('sit_ALPHA/home');
  expect(await page.evaluate(() => performance.getEntriesByType('navigation').length)).toBe(1);
  await page.evaluate(() => (window as unknown as { __wv: { handle: { navigate(t: string, i: string): unknown } } }).__wv.handle.navigate('last', 'a11y'));
  await expectCurrent(page, 'sit_ALPHA/gallery');
  await setScrollTop(page, 'bottom');
  await drag(page, s, [200, 650], [200, 450], 600, 20);
  await expectCurrent(page, 'sit_BRAVO/intro');
  const sig = await signals(page);
  expect(sig.some((x) => x.name === 'page_view' && x.siteId === 'sit_BRAVO')).toBe(true);
  await page.screenshot({ path: shot('mobile-feed-next-site.png') });
});

test('a focused input suppresses touch paging', async ({ page }) => {
  await open(page, 'mode=standalone&page=short');
  const s = await cdp(page);
  await page.locator('[data-testid="name-input"]').tap();
  await page.waitForTimeout(300);
  await drag(page, s, [200, 650], [200, 400], 600, 20);
  await page.waitForTimeout(600);
  expect(await current(page)).toBe('sit_ALPHA/short');
  await expect(page.locator(CURRENT)).toHaveAttribute('aria-label', 'Page 2 of 3 — Say hi');
});

test('reduced motion on touch: no drag-follow translation, cross-fade commit', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'mode=standalone&page=short');
  const s = await cdp(page);
  await page.waitForTimeout(300);
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 650 }] });
  for (let i = 1; i <= 10; i++) {
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 650 - i * 20 }] });
    await page.waitForTimeout(30);
  }
  const drag = await page.evaluate(() => getComputedStyle(document.querySelector('[data-wv-viewport]')!).getPropertyValue('--wv-drag').trim());
  expect(['', '0px']).toContain(drag);
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const anims = await page.evaluate(() => document.getAnimations().map((a) => (a.effect as KeyframeEffect).getTiming().duration as number));
  for (const d of anims) expect(d).toBeLessThanOrEqual(120);
  await expectCurrent(page, 'sit_ALPHA/gallery');
});
