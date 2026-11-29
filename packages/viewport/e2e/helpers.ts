import { expect, test, type Page } from '@playwright/test';

/**
 * Screenshot path: the committed evidence in e2e/screenshots/ is refreshed only with WV_SCREENSHOTS=1, otherwise
 * screenshots go to the (git-ignored) test output directory so test runs leave the tree clean.
 */
export function shot(name: string): string {
  return process.env.WV_SCREENSHOTS ? `e2e/screenshots/${name}` : test.info().outputPath(name);
}

export const CURRENT = '[data-wv-surface][data-wv-role="current"]';
export const CURRENT_SCROLLER = `${CURRENT} [data-wv-scroller]`;

export async function open(page: Page, query: string): Promise<void> {
  await page.goto(`./?${query}`);
  await page.waitForSelector(CURRENT);
  await settled(page);
}

/** Current surface as "siteId/pageId", "endCard" or "loading". */
export async function current(page: Page): Promise<string> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return 'none';
    if (el.dataset.wvSurface !== 'page') return el.dataset.wvSurface ?? 'none';
    return `${el.dataset.wvSite}/${el.dataset.wvPage}`;
  }, CURRENT);
}

export async function engineState(page: Page): Promise<string> {
  return (await page.getAttribute('[data-wv-viewport]', 'data-wv-state')) ?? '';
}

/** Waits until no transition runs and the settle period is over. */
export async function settled(page: Page): Promise<void> {
  await expect.poll(() => engineState(page), { timeout: 5000 }).toMatch(/^(idle|scrolling|atEdge)$/);
}

export async function expectCurrent(page: Page, value: string): Promise<void> {
  await expect.poll(() => current(page), { timeout: 5000 }).toBe(value);
  await settled(page);
}

export async function scrollerMetrics(page: Page): Promise<{ top: number; max: number }> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel)!;
    return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight };
  }, CURRENT_SCROLLER);
}

/** Programmatic jump of the current page scroller (setup only; tests then use real input). */
export async function setScrollTop(page: Page, top: number | 'bottom'): Promise<void> {
  await page.evaluate(
    ([sel, t]) => {
      const el = document.querySelector<HTMLElement>(sel as string)!;
      el.scrollTop = t === 'bottom' ? el.scrollHeight : (t as number);
    },
    [CURRENT_SCROLLER, top] as const,
  );
  await page.waitForTimeout(50);
}

export async function signals(page: Page): Promise<{ name: string; siteId: string; pageId?: string; entry?: string }[]> {
  return page.evaluate(() =>
    (window as unknown as { __wv: { signals: Record<string, string>[] } }).__wv.signals.map((s) => ({
      name: s.name!,
      siteId: s.siteId!,
      ...('pageId' in s ? { pageId: s.pageId } : {}),
      ...('entry' in s ? { entry: s.entry } : {}),
    })),
  );
}

export async function actions(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __wv: { actions: string[] } }).__wv.actions);
}
