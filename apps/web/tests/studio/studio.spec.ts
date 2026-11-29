import { expect, test, type Page } from '@playwright/test';
import { decodeBundle } from '@webster/wir';

/**
 * Real end-to-end Studio flow against the Go API (:18007) and `next start` (:13007):
 * register → Simple flow from a template → Visual prop edit → visible in Code Mode → code edit → preview updates →
 * undo/redo → invalid code is rejected with a diagnostic → AI Mode (local provider) adds a section → Apply →
 * save a version → publish with explicit confirmation → the published build contains every change.
 */

const SHOTS = 'tests/screenshots';
const PASSWORD = 'correct horse battery staple';

async function register(page: Page, tag: string): Promise<void> {
  const id = `${tag}${Date.now().toString(36)}`;
  await page.goto('/register');
  await page.getByLabel('Name', { exact: true }).fill('Studio Tester');
  await page.getByLabel('Handle').fill(id);
  await page.getByLabel('Email').fill(`${id}@example.com`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /create account/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/register'));
}

const preview = (page: Page) => page.getByTestId('studio-preview');

async function mode(page: Page, name: 'Simple' | 'Visual' | 'Code' | 'AI'): Promise<void> {
  await page.getByRole('radiogroup', { name: 'Editor mode' }).getByRole('radio', { name }).click();
}

async function saved(page: Page): Promise<void> {
  await expect(page.getByTestId('save-status')).toHaveText('All changes saved', { timeout: 20_000 });
}

test('Studio: Simple → Visual → Code → AI → version → publish', async ({ page }) => {
  page.on('pageerror', (e) => console.log('pageerror', e.message, e.stack));
  await page.setViewportSize({ width: 1440, height: 900 });
  await register(page, 'st');

  // ---- Simple flow: template + texts → generated site
  await page.goto('/studio');
  await page.getByTestId('new-site').click();
  await page.getByTestId('template-business').check();
  await page.getByTestId('template-next').click();
  await page.getByTestId('field-title').fill('Haneul Coffee');
  await page.getByTestId('field-intro.headline').fill('Fresh coffee in Busan');
  await page.getByTestId('field-composition.heading').fill('Our menu');
  await page.getByTestId('field-component.cta').fill('Visit us');
  await page.getByTestId('create-site').click();
  await page.waitForURL(/\/studio\/sit_[0-9A-Z]{26}$/);
  const siteId = page.url().split('/').pop()!;
  await expect(page.getByRole('radiogroup', { name: 'Editor mode' }).getByRole('radio', { name: 'Simple' })).toBeChecked();
  await expect(preview(page).getByRole('heading', { name: 'Fresh coffee in Busan' })).toBeVisible();
  await expect(preview(page).getByRole('button', { name: 'Visit us' })).toBeVisible();

  // Simple field edit → preview
  const intro = page.getByTestId('simple-intro.bio');
  await intro.fill('Hand-roasted beans, open 9 to 18.');
  await intro.blur();
  await expect(preview(page).getByText('Hand-roasted beans, open 9 to 18.')).toBeVisible();
  await saved(page);
  await page.screenshot({ path: `${SHOTS}/studio-simple-desktop.png` });

  // ---- Visual Mode: click the button in the preview, edit its label prop in the inspector
  await mode(page, 'Visual');
  await preview(page).getByRole('button', { name: 'Visit us' }).click();
  const inspector = page.getByTestId('inspector');
  await expect(inspector.getByRole('heading', { name: /Button/ })).toBeVisible();
  const label = inspector.getByTestId('prop-label');
  await expect(label).toHaveValue('Visit us');
  await label.fill('Order now');
  await label.press('Enter');
  await expect(preview(page).getByRole('button', { name: 'Order now' })).toBeVisible();
  await expect(preview(page).locator('[data-studio-selected]')).toHaveCount(1);
  await page.getByTestId('visual-tab-design').click();
  await page.getByTestId('theme-ocean').click();
  await expect(page.getByTestId('theme-ocean')).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: `${SHOTS}/studio-visual-desktop.png` });

  // ---- Code Mode shows the same AST
  await mode(page, 'Code');
  const code = page.locator('.cm-content');
  await expect(code).toContainText('Button(label: "Order now"');
  await expect(code).toContainText('import design Ocean from "@webster/design/themes/ocean"');

  // edit code: Busan → Seoul (double-click selects the word)
  await page.locator('.cm-line', { hasText: 'Fresh coffee in Busan' }).first().click();
  await page.keyboard.press('End');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft'); // before `" }`
  await page.keyboard.press('Control+Shift+ArrowLeft'); // select "Busan"
  await page.keyboard.type('Seoul');
  await expect(code).toContainText('"Fresh coffee in Seoul"');
  await expect(preview(page).getByRole('heading', { name: 'Fresh coffee in Seoul' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/studio-code-desktop.png` });

  // ---- undo / redo across modes
  await page.getByTestId('undo').click();
  await expect(preview(page).getByRole('heading', { name: 'Fresh coffee in Busan' })).toBeVisible();
  await expect(code).toContainText('"Fresh coffee in Busan"');
  await page.getByTestId('redo').click();
  await expect(preview(page).getByRole('heading', { name: 'Fresh coffee in Seoul' })).toBeVisible();

  // ---- invalid code is rejected with a clear diagnostic (and the preview keeps the last good build)
  await page.locator('.cm-line', { hasText: 'Heading(level: 1)' }).first().click();
  await page.keyboard.press('Home');
  for (let i = 0; i < 'Heading(level: '.length; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight'); // select `1`
  await page.keyboard.type('"one"');
  await expect(page.getByTestId('problems')).toContainText(/WV\d{4}/);
  await expect(page.getByTestId('compile-status')).toContainText(/error/);
  await expect(page.getByTestId('preview-errors')).toBeVisible();
  await expect(preview(page).getByRole('heading', { name: 'Fresh coffee in Seoul' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/studio-code-error-desktop.png` });
  await page.getByTestId('undo').click();
  await expect(page.getByTestId('compile-status')).toContainText('Compiled');

  // ---- AI Mode (local provider, labelled as non-LLM): add a product section, review the diff, Apply
  await mode(page, 'AI');
  await expect(page.getByTestId('ai-provider')).toContainText('Not an LLM');
  await page.getByTestId('ai-prompt').fill('add a product section');
  await page.getByTestId('ai-send').click();
  await expect(page.getByTestId('ai-review')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('ai-diff')).toContainText('Products');
  // nothing applied before the click
  await expect(preview(page).getByRole('heading', { name: 'Products' })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/studio-ai-desktop.png` });
  await page.getByTestId('ai-apply').click();
  await expect(preview(page).getByRole('heading', { name: 'Products' })).toBeVisible();
  await saved(page);

  // ---- persisted: reload restores the same working copy from the server
  await page.reload();
  await expect(preview(page).getByRole('heading', { name: 'Products' })).toBeVisible();
  await expect(preview(page).getByRole('button', { name: 'Order now' })).toBeVisible();

  // ---- save a version
  await page.getByTestId('open-versions').click();
  await page.getByTestId('version-message').fill('First menu');
  await page.getByTestId('save-version').click();
  await expect(page.getByTestId('versions')).toContainText('v1');
  await expect(page.getByTestId('versions')).toContainText('First menu');
  await page.keyboard.press('Escape');

  // ---- publish only with explicit confirmation
  await page.getByTestId('open-publish').click();
  const dialog = page.getByTestId('publish-dialog');
  await expect(dialog.getByTestId('publish-checks')).toContainText('Ready', { timeout: 60_000 });
  const publishBtn = page.getByTestId('publish-confirm');
  await expect(publishBtn).toBeDisabled();
  await page.getByTestId('publish-visibility').selectOption('public');
  await page.screenshot({ path: `${SHOTS}/studio-publish-desktop.png` });
  await page.getByTestId('publish-checkbox').check();
  await expect(publishBtn).toBeEnabled();
  await publishBtn.click();
  await expect(page.getByTestId('publish-done')).toBeVisible({ timeout: 60_000 });
  const shareUrl = await page.getByTestId('share-url').textContent();
  expect(shareUrl).toContain(`/s/${siteId}`);

  // ---- the published build contains the change (08b's player is not on main: verify through the API)
  const st = await (await page.request.get(`/v1/studio/sites/${siteId}`)).json();
  expect(st.state).toBe('published');
  expect(st.visibility).toBe('public');
  const res = await page.request.get(`/v1/studio/sites/${siteId}/builds/${st.published_build_id}/bundle`);
  expect(res.status()).toBe(200);
  const bundle = decodeBundle(new Uint8Array(await res.body()));
  expect(bundle.manifest.siteId).toBe(siteId);
  const wir = JSON.stringify(bundle.wir);
  for (const s of ['Fresh coffee in Seoul', 'Order now', 'Products', 'Hand-roasted beans, open 9 to 18.', 'Our menu']) expect(wir).toContain(s);
  expect(bundle.wir.site.title).toBe('Haneul Coffee');
  const versions = await (await page.request.get(`/v1/studio/sites/${siteId}/versions`)).json();
  expect(versions.items.length).toBe(2); // "First menu" + the version published from the dialog
  expect(versions.items[0].published).toBe(true);

  // the share route answers; until 08b's share module/player are on main, getPublicSite is 501 and the route
  // shows its fallback — when they are, the player slot carries the published build id.
  const share = await page.goto(`/s/${siteId}`);
  expect(share!.status()).toBeLessThan(500);
  const slot = page.getByTestId('site-player-slot');
  if (await slot.count()) await expect(slot).toHaveAttribute('data-build-id', st.published_build_id);
  await page.screenshot({ path: `${SHOTS}/studio-share-route.png` });
});

test('Studio at phone width: Simple flow and preview toggle', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page, 'sm');
  await page.goto('/studio');
  await page.getByTestId('new-site').click();
  await page.getByTestId('template-profile').check();
  await page.getByTestId('template-next').click();
  await page.getByTestId('field-title').fill('Mina');
  await page.getByTestId('field-intro.name').fill('Mina Kim');
  await page.getByTestId('create-site').click();
  await page.waitForURL(/\/studio\/sit_/);
  await expect(page.getByTestId('simple-intro.name')).toHaveValue('Mina Kim');
  await page.screenshot({ path: `${SHOTS}/studio-simple-mobile.png` });
  const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(noOverflow).toBe(true);
  await page.getByRole('radiogroup', { name: 'Pane' }).getByRole('radio', { name: 'Preview' }).click();
  await expect(preview(page).getByRole('heading', { name: 'Mina Kim' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/studio-preview-mobile.png` });
  await mode(page, 'Visual');
  await preview(page).getByRole('heading', { name: 'Mina Kim' }).click();
  await page.getByRole('radiogroup', { name: 'Pane' }).getByRole('radio', { name: 'Edit' }).click();
  await expect(page.getByTestId('inspector')).toContainText('Heading');
  await page.screenshot({ path: `${SHOTS}/studio-visual-mobile.png` });
});

test('Studio recovers an unsaved local draft after a reload', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  await register(page, 'dr');
  await page.goto('/studio');
  await page.getByTestId('new-site').click();
  await page.getByTestId('template-page').check();
  await page.getByTestId('template-next').click();
  await page.getByTestId('field-title').fill('Draft test');
  await page.getByTestId('create-site').click();
  await page.waitForURL(/\/studio\/sit_/);
  const siteId = page.url().split('/').pop()!;
  await expect(preview(page).getByRole('heading', { name: 'Hello' })).toBeVisible();
  // simulate a crash: the edit reaches the draft store but the network save is blocked
  await page.route(`**/v1/studio/sites/${siteId}/files/**`, (r) => (r.request().method() === 'PUT' ? r.abort() : r.continue()));
  const f = page.getByTestId('simple-intro.headline');
  await f.fill('Not yet saved');
  await f.blur();
  await expect(preview(page).getByRole('heading', { name: 'Not yet saved' })).toBeVisible();
  await expect(page.getByTestId('save-status')).not.toHaveText('All changes saved');
  await page.unroute(`**/v1/studio/sites/${siteId}/files/**`);
  await page.evaluate(() => window.stop());
  await page.goto(`/studio/${siteId}`, { waitUntil: 'domcontentloaded' });
  const banner = page.getByTestId('draft-banner');
  // the beforeunload flush may have saved it; either way the edit must not be lost
  if (await banner.isVisible({ timeout: 5000 }).catch(() => false)) await banner.getByRole('button', { name: 'Recover' }).click();
  await expect(preview(page).getByRole('heading', { name: 'Not yet saved' })).toBeVisible();
  await saved(page);
});
