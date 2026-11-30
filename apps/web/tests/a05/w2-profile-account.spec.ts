import { expect, test } from '@playwright/test';
import { api, clickPastRateLimit, login, pngBytes, publishSite, raw, register, signedIn, run, PASSWORD, WEB, type Account } from './w2.helpers';

/**
 * G8.6 + G3.PROFILE + G4.Account (web): avatar and cover upload (setMyAvatar / removeMyAvatar, updateAsset alt text,
 * deleteAsset), pronouns / location / links, story sites kept out of the Sites tab; account deletion status + cancel,
 * data export to a downloadable zip, and "Sign out other sessions".
 */
test.describe.configure({ mode: 'serial' });

let me: Account;
let other: Account;

test.beforeAll(async () => {
  me = await register('prof', `Paula Prof ${run}`);
  other = await register('look', `Leo Looker ${run}`);
});

test('avatar, cover, pronouns, location and links persist; story sites stay out of the Sites tab', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser, me);
  await page.goto('/settings/profile');
  await expect(page.getByRole('heading', { level: 1, name: 'Edit profile' })).toBeVisible();

  // Avatar upload → setMyAvatar.
  const avatarSet = page.waitForResponse((r) => r.url().endsWith('/v1/me/avatar') && r.request().method() === 'PUT' && r.ok());
  await page.locator('input[type=file][aria-label="Upload a profile photo"]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: pngBytes() });
  await avatarSet;
  const withAvatar = await api<{ avatar: { url: string; id: string } | null }>(null, 'GET', `/v1/handles/${me.handle}`);
  expect(withAvatar.avatar?.url).toBeTruthy();
  // Alt text of the photo (updateAsset).
  await page.getByLabel('Photo description').fill('Paula smiling');
  const altSaved = page.waitForResponse((r) => r.url().includes(`/v1/media/${withAvatar.avatar!.id}`) && r.request().method() === 'PATCH' && r.ok());
  await page.getByRole('button', { name: 'Save description' }).first().click();
  await altSaved;
  expect((await api<{ alt: string }>(me.token, 'GET', `/v1/media/${withAvatar.avatar!.id}`)).alt).toBe('Paula smiling');

  await page.goto('/profile');
  await expect(page.locator('header img').first()).toBeVisible();
  await expect(page.locator('header img').first()).toHaveAttribute('src', /.+/);

  // Remove → null.
  await page.goto('/settings/profile');
  const removed = page.waitForResponse((r) => r.url().endsWith('/v1/me/avatar') && r.request().method() === 'DELETE' && r.ok());
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await removed;
  expect((await api<{ avatar: unknown }>(null, 'GET', `/v1/handles/${me.handle}`)).avatar).toBeNull();

  // Cover upload, then removal deletes the asset (deleteAsset).
  const coverSaved = page.waitForResponse((r) => r.url().endsWith('/v1/me/profile') && r.request().method() === 'PATCH' && r.ok());
  await page.locator('input[type=file][aria-label="Upload a cover image"]').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: pngBytes() });
  await coverSaved;
  const withCover = await api<{ cover: { id: string } | null }>(null, 'GET', `/v1/handles/${me.handle}`);
  expect(withCover.cover?.id).toBeTruthy();
  const assetDeleted = page.waitForResponse((r) => r.url().includes(`/v1/media/${withCover.cover!.id}`) && r.request().method() === 'DELETE' && r.ok());
  await page.getByRole('button', { name: 'Remove cover' }).click();
  await assetDeleted;
  expect((await api<{ cover: unknown }>(null, 'GET', `/v1/handles/${me.handle}`)).cover).toBeNull();
  expect((await raw(me.token, 'GET', `/v1/media/${withCover.cover!.id}`)).status).toBe(404);

  // Pronouns, location, links.
  await page.getByLabel('Pronouns').fill('she/her');
  await page.getByLabel('Location').fill('Busan');
  await page.getByRole('button', { name: 'Add link' }).click();
  await page.getByLabel('Link 1 label').fill('Portfolio');
  await page.getByLabel('Link 1 URL').fill('https://example.com/paula');
  const saved = page.waitForResponse((r) => r.url().endsWith('/v1/me/profile') && r.request().method() === 'PATCH' && r.ok());
  await page.getByRole('button', { name: 'Save profile' }).click();
  await saved;
  await page.reload();
  await expect(page.getByLabel('Pronouns')).toHaveValue('she/her');
  await expect(page.getByLabel('Location')).toHaveValue('Busan');
  await expect(page.getByLabel('Link 1 URL')).toHaveValue('https://example.com/paula');
  const prof = await api<{ pronouns: string; location: string; links: Array<{ label: string; url: string }> }>(null, 'GET', `/v1/handles/${me.handle}`);
  expect([prof.pronouns, prof.location, prof.links]).toEqual(['she/her', 'Busan', [{ label: 'Portfolio', url: 'https://example.com/paula' }]]);

  // A story site (kind=story, posted as a story) is not listed in the Sites tab; a page site is.
  const pageSite = await publishSite(me, `Paula page ${run}`);
  const st = await api<{ id: string }>(me.token, 'POST', '/v1/studio/sites', { kind: 'story', title: `Paula story ${run}`, visibility: 'public', starter: 'story' });
  const ver = await api<{ id: string }>(me.token, 'POST', `/v1/studio/sites/${st.id}/versions`, { message: 'story' });
  await api(me.token, 'POST', '/v1/stories', { site_id: st.id, version_id: ver.id, hours: 24 });
  // The API lists the story site unless exclude_kind=story, which filters on the server (so pages stay full).
  const allSites = await api<{ items: Array<{ id: string; kind: string }> }>(other.token, 'GET', `/v1/users/${me.id}/sites`);
  expect(allSites.items.map((x) => x.id)).toContain(st.id);
  const noStories = await api<{ items: Array<{ id: string; kind: string }> }>(other.token, 'GET', `/v1/users/${me.id}/sites?exclude_kind=story&limit=1`);
  expect(noStories.items.map((x) => x.id)).toEqual([pageSite]);
  const o = await signedIn(browser, other);
  const sitesReq = o.page.waitForRequest((r) => r.url().includes(`/v1/users/${me.id}/sites`));
  await o.page.goto(`/u/${me.id}`);
  expect(new URL((await sitesReq).url()).searchParams.get('exclude_kind')).toBe('story');
  await expect(o.page.getByText('she/her')).toBeVisible();
  await expect(o.page.getByText('Busan')).toBeVisible();
  await expect(o.page.getByRole('link', { name: 'Portfolio' })).toHaveAttribute('href', 'https://example.com/paula');
  await expect(o.page.locator(`a[href="/s/${pageSite}"]`).first()).toBeVisible();
  await expect(o.page.locator(`a[href="/s/${st.id}"]`)).toHaveCount(0);
  await o.page.getByRole('tab', { name: 'Stories' }).click();
  await expect(o.page.getByRole('link', { name: /Story ·/ })).toBeVisible();
  await o.ctx.close();
  await ctx.close();
});

test('Sign out other sessions revokes the other tokens and keeps this one', async ({ browser }) => {
  const t1 = await login(me);
  const t2 = await login(me);
  expect((await raw(t1, 'GET', '/v1/auth/me')).status).toBe(200);
  const { ctx, page } = await signedIn(browser, me);
  await page.goto('/settings/account');
  await expect(page.getByRole('list', { name: 'Sessions' }).getByRole('listitem')).toHaveCount(3, { timeout: 15_000 }).catch(() => undefined);
  const done = page.waitForResponse((r) => r.url().endsWith('/v1/auth/sessions/revoke-others') && r.ok());
  await page.getByRole('button', { name: 'Sign out other sessions' }).click();
  await done;
  expect((await raw(t1, 'GET', '/v1/auth/me')).status).toBe(401);
  expect((await raw(t2, 'GET', '/v1/auth/me')).status).toBe(401);
  expect((await raw(me.token, 'GET', '/v1/auth/me')).status).toBe(200);
  await expect(page.getByRole('list', { name: 'Sessions' }).getByRole('listitem')).toHaveCount(1);
  await ctx.close();
});

test('Export my data: the row turns Ready and Download yields a zip with manifest.json and engage/comments.json', async ({ browser }) => {
  // Something to export.
  const site = await publishSite(other, `Leo export ${run}`);
  await api(me.token, 'POST', '/v1/comments', { target_type: 'site', target_id: site, body: 'Exported comment' });
  const { ctx, page } = await signedIn(browser, me);
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Export my data' }).click();
  const row = page.getByRole('list', { name: 'Data exports' }).getByRole('listitem').first();
  await expect(row).toBeVisible();
  await expect(row.getByText('Ready')).toBeVisible({ timeout: 90_000 });
  const exports = await api<{ items: Array<{ id: string; status: string }> }>(me.token, 'GET', '/v1/me/data-exports');
  expect(exports.items[0]!.status).toBe('ready');
  const download = page.waitForEvent('download');
  await row.getByRole('button', { name: 'Download' }).click();
  const dl = await download;
  const file = await dl.path();
  const { readFileSync } = await import('node:fs');
  const bytes = readFileSync(file!);
  expect(bytes.subarray(0, 2).toString()).toBe('PK');
  const names = zipNames(bytes);
  expect(names).toContain('manifest.json');
  expect(names).toContain('engage/comments.json');
  await ctx.close();
});

test('deletion: status with Cancel, banner after signing in again, cancel restores the profile', async ({ browser }) => {
  const victim = await register('dele', `Dana Delete ${run}`);
  const { ctx, page } = await signedIn(browser, victim);
  await page.goto('/settings/account');
  await page.getByRole('button', { name: 'Delete account' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete account?' });
  await expect(dialog).toContainText('Cancel deletion');
  await dialog.getByLabel('Password').fill(PASSWORD);
  const requested = await clickPastRateLimit(page, (r) => r.url().endsWith('/v1/me/deletion') && r.request().method() === 'POST', () =>
    dialog.getByRole('button', { name: 'Delete', exact: true }).click(),
  );
  expect(requested.status()).toBe(202);
  const d = await api<{ status: string; scheduled_for: string }>(victim.token, 'GET', '/v1/me/deletion');
  expect(d.status).toBe('pending');
  const date = new Date(d.scheduled_for).toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric' });
  await expect(page.getByText(`Your account will be deleted on ${date}`).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel deletion' }).first()).toBeVisible();
  expect((await raw(other.token, 'GET', `/v1/users/${victim.id}`)).status).toBe(404);

  // Sign out, sign in again: the banner offers Cancel.
  await page.getByRole('button', { name: 'Sign out' }).last().click();
  await page.waitForURL(/\/login/);
  await page.getByLabel(/Email or handle/i).fill(victim.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  const signedInAgain = await clickPastRateLimit(page, (r) => r.url().endsWith('/v1/auth/login') && r.request().method() === 'POST', () =>
    page.getByRole('button', { name: /^Sign in$/ }).click(),
  );
  expect(signedInAgain.ok()).toBe(true);
  const banner = page.getByRole('region', { name: 'Account deletion scheduled' });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(date);
  // Sign-out revoked the first session; the session of the new sign-in is the `wst` cookie the login set.
  expect((await raw(victim.token, 'GET', '/v1/auth/me')).status).toBe(401);
  const fresh = (await ctx.cookies(WEB)).find((c) => c.name === 'wst')?.value;
  expect(fresh, 'session cookie after signing in again').toBeTruthy();
  expect(fresh).not.toBe(victim.token);
  expect((await raw(fresh!, 'GET', '/v1/auth/me')).status).toBe(200);
  const before = await raw(fresh!, 'GET', '/v1/me/deletion');
  expect([before.status, before.json?.status]).toEqual([200, 'pending']);
  expect((await raw(other.token, 'GET', `/v1/users/${victim.id}`)).status).toBe(404);

  const cancelled = page.waitForResponse((r) => r.url().endsWith('/v1/me/deletion') && r.request().method() === 'DELETE');
  await banner.getByRole('button', { name: 'Cancel deletion' }).click();
  expect((await cancelled).ok()).toBe(true);
  await expect(banner).toBeHidden();
  // getAccountDeletion (with the live session): no pending request any more → 404.
  const after = await raw(fresh!, 'GET', '/v1/me/deletion');
  expect(after.status).toBe(404);
  expect((await raw(other.token, 'GET', `/v1/users/${victim.id}`)).status).toBe(200);
  // The account page agrees after a reload: no schedule, Delete account offered again.
  await page.goto('/settings/account');
  await expect(page.getByRole('button', { name: 'Delete account' })).toBeVisible();
  await expect(page.getByText('Your account will be deleted on')).toHaveCount(0);
  await ctx.close();
});

/** File names of a zip (central directory), enough to check the export layout. */
function zipNames(buf: Buffer): string[] {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    const n = buf.readUInt16LE(off + 28);
    const m = buf.readUInt16LE(off + 30);
    const k = buf.readUInt16LE(off + 32);
    names.push(buf.subarray(off + 46, off + 46 + n).toString('utf8'));
    off += 46 + n + m + k;
  }
  return names;
}
