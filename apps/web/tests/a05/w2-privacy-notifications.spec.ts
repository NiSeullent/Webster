import { expect, test, type Page } from '@playwright/test';
import { api, axe, raw, register, publishSite, signedIn, run, type Account } from './w2.helpers';

/**
 * G4.Privacy + G4.Notifications (web): every PrivacySettings field is editable in /settings/privacy and its effect holds
 * for another account (server-side policy); per-category notification channels and quiet hours are stored, and an
 * engagement in_app switch turned off suppresses the notification of a new reaction.
 */
test.describe.configure({ mode: 'serial' });

let owner: Account;
let stranger: Account;

test.beforeAll(async () => {
  owner = await register('priv', `Pria Owner ${run}`);
  stranger = await register('strg', `Stan Ger ${run}`);
});

async function pick(page: Page, group: string, option: string) {
  const done = page.waitForResponse((r) => r.url().includes('/v1/me/privacy') && r.request().method() === 'PATCH' && r.ok());
  await page.getByRole('radiogroup', { name: group }).getByRole('radio', { name: option, exact: true }).click();
  await done;
  await expect(page.getByRole('radiogroup', { name: group }).getByRole('radio', { name: option, exact: true })).toHaveAttribute('aria-checked', 'true');
}

async function flip(page: Page, label: string) {
  const sw = page.getByRole('switch', { name: label });
  const before = await sw.getAttribute('aria-checked');
  const done = page.waitForResponse((r) => r.url().includes('/v1/me/privacy') && r.request().method() === 'PATCH' && r.ok());
  await sw.click();
  await done;
  await expect(sw).toHaveAttribute('aria-checked', before === 'true' ? 'false' : 'true');
}

test('every privacy field is set through /settings/privacy and enforced for a stranger', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser, owner);
  await page.goto('/settings/privacy');
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy' })).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Who can see my profile' })).toBeVisible();
  await axe(page);

  await pick(page, 'Who can see my profile', 'Friends');
  await pick(page, 'Who can see my followers and following', 'Only me');
  await pick(page, 'Who can message me', 'Followers');
  await pick(page, 'Who can comment', 'Friends');
  await pick(page, 'Who can send me friend requests', 'No one');
  await pick(page, 'Who can sign my guestbook', 'Followers');
  for (const sw of ['Show me in search', 'Show when I’m active', 'Read receipts', 'Story views', 'Personalized feed', 'Find me by email']) await flip(page, sw);

  const p = await api(owner.token, 'GET', '/v1/me/privacy');
  expect(p).toEqual({
    profile_visibility: 'friends',
    followers_list_visibility: 'private',
    who_can_dm: 'followers',
    who_can_comment: 'friends',
    who_can_friend_request: 'nobody',
    who_can_sign_guestbook: 'followers',
    searchable: false,
    show_presence: false,
    show_read_receipts: false,
    show_story_views: false,
    personalized_feed: false,
    discoverable_by_email: true,
  });

  // The page reads the stored values back after a reload.
  await page.reload();
  await expect(page.getByRole('radiogroup', { name: 'Who can see my profile' }).getByRole('radio', { name: 'Friends', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('switch', { name: 'Find me by email' })).toHaveAttribute('aria-checked', 'true');

  // Effects for another account.
  const followers = await raw(stranger.token, 'GET', `/v1/users/${owner.id}/followers`);
  expect(followers.status).toBe(403);
  const fr = await raw(stranger.token, 'POST', '/v1/friend-requests', { user_id: owner.id });
  expect(fr.status).toBe(403);
  const prof = await api<{ restricted: boolean; counts: unknown; bio: string }>(stranger.token, 'GET', `/v1/users/${owner.id}`);
  expect(prof.restricted).toBe(true);
  expect(prof.counts).toBeNull();
  const s = await signedIn(browser, stranger);
  await s.page.goto(`/u/${owner.id}`);
  await expect(s.page.getByText('This profile is private')).toBeVisible();
  await s.ctx.close();

  // Back to public: the stranger sees the profile again.
  await pick(page, 'Who can see my profile', 'Everyone');
  expect((await api<{ restricted: boolean }>(stranger.token, 'GET', `/v1/users/${owner.id}`)).restricted).toBe(false);
  await ctx.close();
});

test('per-category notification channels and quiet hours are stored; engagement in_app off suppresses a reaction', async ({ browser }) => {
  const siteId = await publishSite(owner, `Quiet garden ${run}`);
  const { ctx, page } = await signedIn(browser, owner);
  await page.goto('/settings/notifications');
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();

  const initial = await api(owner.token, 'GET', '/v1/notifications/settings');
  const put = () => page.waitForResponse((r) => r.url().includes('/v1/notifications/settings') && r.request().method() !== 'GET' && r.ok());
  let done = put();
  await page.getByRole('switch', { name: 'Likes, comments and mentions: in the app' }).click();
  await done;
  done = put();
  await page.getByRole('switch', { name: 'Marketplace: email' }).click();
  await done;

  // Quiet hours.
  await page.getByRole('switch', { name: 'Quiet hours' }).click();
  await page.getByLabel('From').fill('22:30');
  await page.getByLabel('Until').fill('07:15');
  await axe(page);
  done = put();
  await page.getByRole('button', { name: 'Save quiet hours' }).click();
  await done;

  const s = await api(owner.token, 'GET', '/v1/notifications/settings');
  expect(s.categories.engagement.in_app).toBe(false);
  expect(s.categories.marketplace.email).toBe(!initial.categories.marketplace.email);
  expect(s.quiet_hours).toEqual({ start: '22:30', end: '07:15' });
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Likes, comments and mentions: in the app' })).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByLabel('From')).toHaveValue('22:30');

  // A new reaction from someone else produces no notification for the owner (engagement in_app off).
  const before = await api<{ items: Array<{ kind: string; category: string }> }>(owner.token, 'GET', '/v1/notifications?limit=50');
  await api(stranger.token, 'POST', '/v1/reactions', { target_type: 'site', target_id: siteId, kind: 'like', op: 'set' });
  // Control: a follow (category social, still on) does arrive, so the pipeline ran.
  await api(stranger.token, 'PUT', `/v1/users/${owner.id}/follow`);
  await expect(async () => {
    const after = await api<{ items: Array<{ kind: string; category: string }> }>(owner.token, 'GET', '/v1/notifications?limit=50');
    expect(after.items.some((n) => n.category === 'social')).toBe(true);
  }).toPass({ timeout: 30_000 });
  const after = await api<{ items: Array<{ kind: string; category: string }> }>(owner.token, 'GET', '/v1/notifications?limit=50');
  expect(after.items.filter((n) => n.category === 'engagement').length).toBe(before.items.filter((n) => n.category === 'engagement').length);

  // Control: with engagement in_app back on, a reaction from a third account does notify.
  done = put();
  await page.getByRole('switch', { name: 'Likes, comments and mentions: in the app' }).click();
  await done;
  const fan = await register('fan', `Fay Fan ${run}`);
  await api(fan.token, 'POST', '/v1/reactions', { target_type: 'site', target_id: siteId, kind: 'like', op: 'set' });
  await expect(async () => {
    const n = await api<{ items: Array<{ category: string }> }>(owner.token, 'GET', '/v1/notifications?limit=50');
    expect(n.items.filter((x) => x.category === 'engagement').length).toBeGreaterThan(before.items.filter((x) => x.category === 'engagement').length);
  }).toPass({ timeout: 30_000 });

  // Clearing quiet hours stores null.
  await page.getByRole('switch', { name: 'Quiet hours' }).click();
  await expect(async () => expect((await api(owner.token, 'GET', '/v1/notifications/settings')).quiet_hours).toBeNull()).toPass({ timeout: 10_000 });
  await ctx.close();
});
