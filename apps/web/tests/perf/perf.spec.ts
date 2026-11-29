/**
 * Performance timings against the real stack (A10 Q1, docs/ops/performance.md §3; budgets: perf-budgets.json).
 * Cold loads run with Chrome DevTools throttling: 4× CPU slowdown (viewport.md §12 reference "desktop Chrome with
 * 4× CPU throttling") and a slow-4G network (150 ms RTT, 1.6 Mbit/s down, 750 kbit/s up). Transitions run without
 * network throttling (bundles are preloaded per viewport.md V-10.1/V-10.4) but with the CPU slowdown.
 * Every measured value is written to tests/a11y/.results/perf-<project>.json and printed.
 */
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { contextFor } from '../a11y/audit';
import { world } from '../a11y/world';

const BUDGETS = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '..', 'perf-budgets.json'), 'utf8')).timingsMs as Record<string, number>;
const CURRENT = '[data-wv-surface][data-wv-role="current"]';
const results: Record<string, number> = {};

test.describe.configure({ mode: 'serial' });
test.afterAll(() => {
  const file = path.join(import.meta.dirname, '..', 'a11y', '.results', `perf-${test.info().project.name}.json`);
  writeFileSync(file, JSON.stringify(results, null, 2));
  console.log(`perf ${test.info().project.name}: ${JSON.stringify(results)}`);
});

async function throttle(page: Page, network: boolean): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  if (network) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
  }
  return cdp;
}

/** LCP / FCP / TTFB of the current document (buffered observers, read after the page settled). */
async function vitals(page: Page): Promise<{ lcp: number; fcp: number; ttfb: number }> {
  await page.waitForLoadState('load');
  await page.waitForTimeout(1500);
  return page.evaluate(
    () =>
      new Promise<{ lcp: number; fcp: number; ttfb: number }>((resolve) => {
        let lcp = 0;
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) lcp = Math.max(lcp, e.startTime);
        }).observe({ type: 'largest-contentful-paint', buffered: true });
        setTimeout(() => {
          const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
          const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0;
          resolve({ lcp: Math.round(lcp), fcp: Math.round(fcp), ttfb: Math.round(nav?.responseStart ?? 0) });
        }, 300);
      }),
  );
}

async function cold(browser: import('@playwright/test').Browser, url: string, token: string | null, ready: (p: Page) => Promise<void>) {
  const { ctx, page } = await contextFor(browser, token);
  await throttle(page, true);
  await page.goto(url);
  await ready(page);
  const v = await vitals(page);
  await ctx.close();
  return v;
}

test('LCP: feed, standalone site, service page (4× CPU, slow 4G)', async ({ browser }) => {
  const w = world();
  const feed = await cold(browser, '/feed', null, (p) => expect(p.locator(`${CURRENT} [data-wv-page]`)).toBeVisible({ timeout: 60_000 }));
  const site = await cold(browser, `/s/${w.samples.restaurant.siteId}`, null, (p) => expect(p.locator(`${CURRENT} [data-wv-page]`)).toBeVisible({ timeout: 60_000 }));
  const service = await cold(browser, '/notifications', w.tokens[w.viewer]!, (p) => expect(p.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 }));
  Object.assign(results, {
    feedLcp: feed.lcp,
    feedFcp: feed.fcp,
    feedTtfb: feed.ttfb,
    standaloneLcp: site.lcp,
    standaloneFcp: site.fcp,
    serviceLcp: service.lcp,
    serviceFcp: service.fcp,
  });
  expect.soft(feed.lcp, 'feed LCP').toBeLessThanOrEqual(BUDGETS.lcpFeedThrottled!);
  expect.soft(site.lcp, 'standalone LCP').toBeLessThanOrEqual(BUDGETS.lcpStandaloneThrottled!);
  expect.soft(service.lcp, 'service page LCP').toBeLessThanOrEqual(BUDGETS.lcpServiceThrottled!);
});

async function currentKey(page: Page): Promise<string> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    return el ? `${el.dataset.wvSite}/${el.dataset.wvPage ?? el.dataset.wvSurface}` : 'none';
  }, CURRENT);
}

/**
 * Activates the current page's skip control (navigate, input a11y) and returns `first`: the first animation frame in
 * which the transition runs (the incoming surface is mounted and moving — viewport.md §12 "first paint of the next
 * page after commit"), and `done`: when another surface is current and settled (includes the 320 ms slide).
 */
async function timeSkip(page: Page): Promise<{ first: number; done: number }> {
  const before = await currentKey(page);
  const t = await page.evaluate(
    ({ sel, before }) =>
      new Promise<{ first: number; done: number }>((resolve, reject) => {
        const start = performance.now();
        let first = -1;
        document.querySelector<HTMLButtonElement>(`${sel} .wv-skip`)!.click();
        const poll = () => {
          const el = document.querySelector<HTMLElement>(sel);
          const key = el ? `${el.dataset.wvSite}/${el.dataset.wvPage ?? el.dataset.wvSurface}` : 'none';
          const state = document.querySelector('[data-wv-viewport]')?.getAttribute('data-wv-state');
          if (first < 0 && (state === 'transitioning' || key !== before)) first = performance.now() - start;
          if (key !== before && state !== 'transitioning') resolve({ first, done: performance.now() - start });
          else if (performance.now() - start > 15_000) reject(new Error('no transition'));
          else requestAnimationFrame(poll);
        };
        requestAnimationFrame(poll);
      }),
    { sel: CURRENT, before },
  );
  await expect.poll(async () => (await page.getAttribute('[data-wv-viewport]', 'data-wv-state')) ?? '').toMatch(/^(idle|scrolling|atEdge)$/);
  return { first: Math.round(t.first), done: Math.round(t.done) };
}

test('transitions: next page (preloaded) and next site in the feed (prefetched), 4× CPU', async ({ browser }) => {
  const w = world();
  const { ctx, page } = await contextFor(browser, null);
  await throttle(page, false);
  await page.goto(`/s/${w.samples.personal.siteId}`);
  await expect(page.locator(`${CURRENT} [data-wv-page]`)).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1500); // next page mounted (V-10.1)
  const nextPage = await timeSkip(page);
  await ctx.close();

  // Feed: walk to the last page of the first site, wait for the prefetch, then skip to the next site.
  const f = await contextFor(browser, null);
  await throttle(f.page, false);
  await f.page.goto('/feed');
  await expect(f.page.locator(`${CURRENT} [data-wv-page]`)).toBeVisible({ timeout: 60_000 });
  const site0 = (await currentKey(f.page)).split('/')[0];
  for (let i = 0; i < 12; i++) {
    const label = await f.page.locator(`${CURRENT} .wv-skip`).textContent();
    if (/next site/i.test(label ?? '')) break;
    await timeSkip(f.page);
  }
  await expect(f.page.locator(`${CURRENT} .wv-skip`)).toHaveText(/next site/i);
  await f.page.waitForTimeout(2000); // V-10.4: next site fetched, verified, decoded and page 0 rendered
  const nextSite = await timeSkip(f.page);
  expect((await currentKey(f.page)).split('/')[0]).not.toBe(site0);
  await f.ctx.close();

  Object.assign(results, { nextPageFirstFrameMs: nextPage.first, nextPageDoneMs: nextPage.done, nextSiteFirstFrameMs: nextSite.first, nextSiteDoneMs: nextSite.done });
  expect.soft(nextPage.first, 'next page: first frame after commit').toBeLessThanOrEqual(BUDGETS.nextPageFirstFrame!);
  expect.soft(nextSite.first, 'next site: first frame after commit').toBeLessThanOrEqual(BUDGETS.nextSiteFirstFrame!);
  expect.soft(nextPage.done, 'next page: settled').toBeLessThanOrEqual(BUDGETS.transitionSettled!);
  expect.soft(nextSite.done, 'next site: settled').toBeLessThanOrEqual(BUDGETS.transitionSettled!);
});
