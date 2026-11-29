/**
 * Layout regressions found by the Q1 review (A10), proved against the real server:
 *  - "Studio preview: Section(fill: viewport) with justify: center renders top-aligned." Reproduced with the hero
 *    pattern of the brief, language.md and every Studio Simple template,
 *    `Section(fill: viewport) { Stack(align: center, justify: center) { … } }`: the Stack was only as tall as its
 *    content, so its `justify: center` had no free space and the hero sat at the top of the canvas — in the Studio
 *    preview (where authors notice) and identically in the player. Root cause and fix in runtime `sectionGrowChild`
 *    + both renderers (ADR-0841). The form with `justify` on the Section itself was already centred and stays so.
 */
import { expect, test, type Locator } from '@playwright/test';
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
  Section(fill: viewport, padding: $space.lg) {
    Stack(gap: $space.md, align: center, justify: center) {
      Heading(level: 1) { "Stack hero" }
      Text { "The brief's hero: a centred Stack in a one-canvas Section." }
    }
  }
  Section(fill: viewport, justify: center, align: center, padding: $space.lg) {
    Heading(level: 2) { "Section hero" }
    Text { "justify on the Section itself." }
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

/** Per hero section: its height relative to the canvas and the heading's vertical centre (0 = top, 1 = bottom). */
async function heroes(scope: Locator) {
  await expect(scope.locator('section.wv-section').first()).toBeVisible({ timeout: 30_000 });
  return scope.evaluate((root) => {
    const canvas = root.querySelector('[data-wv-canvas]')!.getBoundingClientRect().height;
    const page = root.querySelector('[data-wv-surface][data-wv-role="current"] [data-wv-page]')!;
    return Array.from(page.querySelectorAll('section.wv-section')).map((s) => {
      const r = s.getBoundingClientRect();
      const h = s.querySelector('h1, h2')!.getBoundingClientRect();
      return { name: s.querySelector('h1, h2')!.textContent, tall: r.height / canvas, centre: (h.y + h.height / 2 - r.y) / r.height };
    });
  });
}

function expectCentred(list: Awaited<ReturnType<typeof heroes>>, where: string) {
  expect(list.length).toBe(2);
  for (const h of list) {
    expect(h.tall, `${where}: ${h.name} is one canvas tall`).toBeGreaterThan(0.99);
    // Heading + text are centred as a group: the heading's centre sits just above the middle.
    expect(Math.abs(h.centre - 0.5), `${where}: ${h.name} is vertically centred (heading at ${h.centre.toFixed(2)})`).toBeLessThan(0.12);
  }
}

test.describe('Section(fill: viewport) hero is vertically centred', () => {
  test.skip(() => test.info().project.name !== 'desktop', 'geometry is device independent; the device frames cover phone/tablet/desktop');

  test('in the player and in the Studio preview (phone, tablet, desktop frames; Simple, Visual, Code)', async ({ browser }) => {
    const siteId = await centredSite();
    const w = world();

    const pub = await contextFor(browser, null);
    await pub.page.goto(`/s/${siteId}`);
    expectCentred(await heroes(pub.page.locator('body')), 'player');
    await pub.ctx.close();

    const own = await contextFor(browser, w.tokens['juno.choi']!);
    await own.page.goto(`/studio/${siteId}`);
    const preview = own.page.getByTestId('studio-preview');
    await expect(preview).toBeVisible({ timeout: 30_000 });
    for (const mode of ['Simple', 'Visual', 'Code']) {
      await own.page.getByRole('radiogroup', { name: 'Editor mode' }).getByRole('radio', { name: mode }).click();
      for (const device of ['Phone', 'Tablet', 'Desktop']) {
        await own.page.getByRole('radiogroup', { name: 'Device' }).getByRole('radio', { name: device }).click();
        await own.page.waitForTimeout(300);
        expectCentred(await heroes(preview), `preview ${mode}/${device}`);
      }
    }
    await own.ctx.close();
  });
});
