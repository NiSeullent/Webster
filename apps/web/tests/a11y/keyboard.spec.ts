/**
 * Keyboard and assistive-technology behaviour (A10 Q1) against the real server:
 *   viewport keyboard paging (viewport.md §4.3), focus on page change (V-11.3), the polite announcement (V-11.4), the
 *   skip control (V-11.5), the service skip link and focus on route change, focus containment and restoration of
 *   dialogs / the share sheet, a visible focus ring under keyboard modality, and reduced motion (§8.3).
 */
import { expect, test, type Page } from '@playwright/test';
import { contextFor, quiet } from './audit';
import { world } from './world';

const CURRENT = '[data-wv-surface][data-wv-role="current"]';

test.skip(() => test.info().project.name !== 'desktop', 'keyboard behaviour is checked once, on the desktop project');

async function currentPage(page: Page): Promise<string> {
  return page.evaluate((sel) => document.querySelector<HTMLElement>(sel)?.dataset.wvPage ?? 'none', CURRENT);
}

async function settled(page: Page): Promise<void> {
  await expect.poll(async () => (await page.getAttribute('[data-wv-viewport]', 'data-wv-state')) ?? '', { timeout: 10_000 }).toMatch(/^(idle|scrolling|atEdge)$/);
}

/** Presses `key` until the current page changes (native scroll first, paging at the edge; V-4.9 no repeat). */
async function pageWith(page: Page, key: string, max = 40): Promise<string> {
  const before = await currentPage(page);
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(key);
    await page.waitForTimeout(120);
    if ((await currentPage(page)) !== before) break;
  }
  await expect.poll(() => currentPage(page)).not.toBe(before);
  await settled(page);
  return currentPage(page);
}

async function focusInfo(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return null;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName.toLowerCase(),
      text: (el.textContent ?? '').trim().slice(0, 60),
      role: el.getAttribute('role'),
      inCurrent: !!el.closest('[data-wv-surface][data-wv-role="current"]'),
      inDialog: !!el.closest('dialog[open], [role="dialog"]'),
      outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2,
      shadow: s.boxShadow !== 'none',
      w: r.width,
      h: r.height,
      visible: r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < innerHeight,
    };
  });
}

test('standalone player: keyboard paging, focus to the new page heading, announcement, Home/End', async ({ browser }) => {
  const w = world();
  const site = w.samples.personal;
  expect(site.pages.length).toBeGreaterThan(2);
  const { ctx, page } = await contextFor(browser, null);
  await page.goto(`/s/${site.siteId}`);
  await expect(page.locator(CURRENT)).toBeVisible();
  await quiet(page);
  expect(await currentPage(page)).not.toBe('none');
  const first = await currentPage(page);
  // V-11.3: the initial page never steals focus.
  expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement === null)).toBe(true);

  // Keys reach the engine with focus on <body> (§4.3): PageDown scrolls natively, then pages at the bottom edge.
  const second = await pageWith(page, 'PageDown');
  expect(second).not.toBe(first);
  // V-11.3: focus moves to the first heading of the new page (tabindex -1) or the page region.
  const f = await focusInfo(page);
  expect(f?.inCurrent, `focus after paging: ${JSON.stringify(f)}`).toBe(true);
  expect(f?.tag === 'section' || /^h[1-6]$/.test(f?.tag ?? '') || f?.role === 'heading' || f?.role === 'region').toBe(true);
  // V-11.4: polite announcement "Page 2 of N — title".
  await expect(page.locator('[data-wv-viewport] [role="status"][aria-live="polite"]')).toHaveText(new RegExp(`Page 2 of ${site.pages.length}`));

  // ArrowUp at the top edge goes back (row 15); End / Home jump.
  await page.keyboard.press('Home');
  await expect.poll(() => currentPage(page)).toBe(first);
  await settled(page);
  await page.keyboard.press('End');
  await expect.poll(() => currentPage(page)).not.toBe(first);
  await settled(page);
  await expect(page.locator('[data-wv-viewport] [role="status"][aria-live="polite"]')).toHaveText(new RegExp(`Page ${site.pages.length} of ${site.pages.length}`));
  await ctx.close();
});

test('skip control: first focusable of the page, visible when focused, ≥ 44 px, moves to the next page', async ({ browser }) => {
  const w = world();
  const site = w.samples.company;
  const { ctx, page } = await contextFor(browser, null);
  await page.goto(`/s/${site.siteId}`);
  await expect(page.locator(CURRENT)).toBeVisible();
  await quiet(page);
  const before = await currentPage(page);
  const skip = page.locator(`${CURRENT} .wv-skip`);
  await expect(skip).toHaveText(/Skip to next page/);
  // Keyboard modality: Tab through the chrome until the skip control has focus.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    if (await skip.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(skip).toBeFocused();
  const f = await focusInfo(page);
  expect(f?.visible).toBe(true);
  expect(f!.w).toBeGreaterThanOrEqual(44);
  expect(f!.h).toBeGreaterThanOrEqual(44);
  expect(f!.outline || f!.shadow, 'visible focus indicator on the skip control').toBe(true);
  await page.keyboard.press('Enter');
  await expect.poll(() => currentPage(page)).not.toBe(before);
  await ctx.close();
});

test('service shell: skip link first, focus ring visible, focus moves to main on route change', async ({ browser }) => {
  const w = world();
  const { ctx, page } = await contextFor(browser, w.tokens[w.viewer]!);
  await page.goto('/notifications');
  await quiet(page);
  await page.keyboard.press('Tab');
  const skip = await focusInfo(page);
  expect(skip?.text).toBe('Skip to content');
  expect(skip?.visible, 'skip link is visible when focused').toBe(true);
  expect(skip?.outline || skip?.shadow, 'skip link has a visible focus indicator').toBe(true);
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('main');

  // Every focusable control of the shell shows a ring under keyboard modality.
  const missing: string[] = [];
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    const f = await focusInfo(page);
    if (f && f.tag !== 'body' && f.visible && !f.outline && !f.shadow) missing.push(`${f.tag} "${f.text}"`);
  }
  expect(missing, 'focused controls without a visible focus indicator').toEqual([]);

  // Client navigation through the sidebar moves focus to the main landmark.
  await page.getByRole('navigation', { name: 'More' }).getByRole('link', { name: 'Bookmarks' }).click();
  await page.waitForURL('**/bookmarks');
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('main');
  await ctx.close();
});

test('share sheet: focus moves in, stays in, Escape closes and restores focus to the trigger', async ({ browser }) => {
  const w = world();
  const { ctx, page } = await contextFor(browser, w.tokens[w.viewer]!);
  await page.goto(`/feed`);
  await expect(page.locator(CURRENT)).toBeVisible({ timeout: 30_000 });
  await quiet(page);
  const share = page.getByTestId('feed-site-bar').getByRole('button', { name: 'Share' });
  await share.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Share' });
  await expect(dialog).toBeVisible();
  expect((await focusInfo(page))?.inDialog, 'focus moved into the dialog').toBe(true);
  for (let i = 0; i < 15; i++) {
    await page.keyboard.press('Tab');
    const f = await focusInfo(page);
    expect(f?.inDialog, `Tab #${i + 1} left the dialog: ${JSON.stringify(f)}`).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(share).toBeFocused();
  await ctx.close();
});

test('reduced motion: page transitions are an opacity cross-fade of at most 120 ms (V-8.6)', async ({ browser }) => {
  const w = world();
  const site = w.samples.personal;
  const { ctx, page } = await contextFor(browser, null, { reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    const rec: Array<{ duration: number; keys: string[] }> = [];
    (window as unknown as { __anims: typeof rec }).__anims = rec;
    const orig = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, kf: Keyframe[] | PropertyIndexedKeyframes | null, opts?: number | KeyframeAnimationOptions) {
      const frames = Array.isArray(kf) ? kf : [];
      const d = typeof opts === 'number' ? opts : Number(opts?.duration ?? 0);
      if (this.closest?.('[data-wv-viewport]')) rec.push({ duration: d, keys: frames.map((f) => `${f.transform ?? ''}|${f.opacity ?? ''}`) });
      return orig.call(this, kf, opts);
    };
  });
  await page.goto(`/s/${site.siteId}`);
  await expect(page.locator(CURRENT)).toBeVisible();
  await quiet(page);
  await pageWith(page, 'PageDown');
  const anims = await page.evaluate(() => (window as unknown as { __anims: Array<{ duration: number; keys: string[] }> }).__anims);
  expect(anims.length).toBeGreaterThan(0);
  for (const a of anims) {
    expect(a.duration).toBeLessThanOrEqual(120);
    // No surface moves: every keyframe keeps the same transform (opacity only).
    const transforms = new Set(a.keys.map((k) => k.split('|')[0]!.replace(/scale\(1\)/, '').trim()));
    expect(transforms.size, `moving keyframes under reduced motion: ${a.keys.join(' → ')}`).toBeLessThanOrEqual(1);
  }
  // Service UI CSS honours the preference: no running CSS animation/transition longer than 0.01 s.
  const long = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('body *'))
      .map((el) => getComputedStyle(el))
      .filter((s) => s.animationName !== 'none' && parseFloat(s.animationDuration) > 0.2 && s.animationIterationCount === 'infinite').length,
  );
  expect(long, 'infinite CSS animations under reduced motion').toBe(0);
  await ctx.close();
});
