/**
 * Layout regressions found by the Q1 review (A10), proved against the real server:
 *  - Studio preview: `Section(fill: viewport, justify: center)` must be one canvas tall with its content centred,
 *    exactly like the published site in the player (components.md Section, design.md D-10.10).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { call, world } from './world';
import { contextFor } from './audit';

const SOURCE = `webster 1.0

import design Paper from "@webster/design/themes/paper"

site {
  title: "Centred hero"
  kind: page
  lang: "en"
  design: Paper
}

page home "Home" {
  Section(fill: viewport, justify: center, align: center, padding: $space.lg) {
    Heading(level: 1) { "Centred" }
    Text { "This hero is vertically centred in one canvas." }
  }
  Section(padding: $space.lg) {
    Text { "Below the fold." }
  }
}
`;

async function centredSite(): Promise<string> {
  const w = world();
  const t = w.tokens['juno.choi']!;
  const site = await call<{ id: string }>(t, 'POST', '/v1/studio/sites', { kind: 'page', title: 'Centred hero', visibility: 'public', lang: 'en' });
  await call(t, 'PUT', `/v1/studio/sites/${site.id}/files/main.wview`, { content: SOURCE });
  const ver = await call<{ id: string }>(t, 'POST', `/v1/studio/sites/${site.id}/versions`, { message: 'centred' });
  await call(t, 'POST', `/v1/studio/sites/${site.id}/publish`, { version_id: ver.id, confirm: true });
  return site.id;
}

/** Geometry of the first section and its heading inside `scope`, in CSS px of the page (scale-independent ratios). */
async function hero(scope: Locator) {
  const section = scope.locator('section.wv-section').first();
  await expect(section).toBeVisible({ timeout: 30_000 });
  const heading = section.getByRole('heading', { level: 1 });
  await expect(heading).toBeVisible();
  const s = (await section.boundingBox())!;
  const h = (await heading.boundingBox())!;
  return { sectionHeight: s.height, headingCentre: (h.y + h.height / 2 - s.y) / s.height };
}

async function canvasHeight(page: Page, scope: Locator): Promise<number> {
  const c = scope.locator('[data-wv-canvas]').first();
  return (await c.boundingBox())!.height;
}

test.describe('Section(fill: viewport, justify: center)', () => {
  test.skip(() => test.info().project.name !== 'desktop', 'geometry is device independent; one project is enough');

  test('is centred in the player and in the Studio preview', async ({ browser }) => {
    const siteId = await centredSite();
    const w = world();

    // Published site in the player (Standalone Mode).
    const pub = await contextFor(browser, null);
    await pub.page.goto(`/s/${siteId}`);
    const body = pub.page.locator('body');
    const inPlayer = await hero(body);
    const playerCanvas = await canvasHeight(pub.page, body);
    expect(inPlayer.sectionHeight).toBeGreaterThanOrEqual(playerCanvas - 2);
    expect(Math.abs(inPlayer.headingCentre - 0.5)).toBeLessThan(0.1);
    await pub.ctx.close();

    // The same source in the Studio preview (phone frame).
    const own = await contextFor(browser, w.tokens['juno.choi']!);
    await own.page.goto(`/studio/${siteId}`);
    const preview = own.page.getByTestId('studio-preview');
    await expect(preview).toBeVisible({ timeout: 30_000 });
    const inPreview = await hero(preview);
    const previewCanvas = await canvasHeight(own.page, preview);
    expect(inPreview.sectionHeight, 'hero is one canvas tall in the preview').toBeGreaterThanOrEqual(previewCanvas - 2);
    expect(Math.abs(inPreview.headingCentre - 0.5), 'hero content is vertically centred in the preview').toBeLessThan(0.1);
    await own.ctx.close();
  });
});
