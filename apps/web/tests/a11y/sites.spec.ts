/**
 * axe (WCAG 2.1 AA) + layout checks of every sample site (samples/*, published by `webster seed`) and every official
 * template of packages/templates (published from `starter: <template>`, world.ts), rendered by the real player in
 * Standalone Mode (/s/<siteId>/<page>), every page, at mobile / tablet / desktop. Site content is authored code, so
 * a finding here is fixed in the component renderer (renderer-web), the design tokens (@webster/design themes) or
 * the template/sample source.
 */
import { expect, test } from '@playwright/test';
import { audit, contextFor, quiet } from './audit';
import { SAMPLES, TEMPLATES, world } from './world';

const SITES: Array<{ name: string; ref: (w: ReturnType<typeof world>) => { siteId: string; pages: string[] } }> = [
  ...Object.keys(SAMPLES).map((n) => ({ name: `sample-${n}`, ref: (w: ReturnType<typeof world>) => w.samples[n as keyof typeof SAMPLES] })),
  ...TEMPLATES.map((t) => ({ name: `template-${t}`, ref: (w: ReturnType<typeof world>) => w.templates[t]! })),
];

for (const site of SITES) {
  test(site.name, async ({ browser }) => {
    const w = world();
    const ref = site.ref(w);
    expect(ref.pages.length).toBeGreaterThan(0);
    const { ctx, page } = await contextFor(browser, null);
    try {
      for (const slug of ref.pages) {
        await page.goto(`/s/${ref.siteId}/${slug}`);
        await expect(page.locator('[data-wv-surface][data-wv-role="current"] [data-wv-page]')).toBeVisible({ timeout: 30_000 });
        await quiet(page);
        // Only the current page is audited: mounted neighbours are inert + aria-hidden (V-11.2), which axe skips.
        await audit(page, `${site.name}-${slug}`);
      }
    } finally {
      await ctx.close();
    }
  });
}
