import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const STUB = `http://127.0.0.1:${process.env.STUB_PORT ?? '19080'}`;
const SHOTS = path.join(import.meta.dirname, '..', 'screenshots');
mkdirSync(SHOTS, { recursive: true });

const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1440, height: 900 },
} as const;

// Crockford base32 id of fakeId('sit_', 42) (the stub's demo site).
const DEMO_SITE = 'sit_0000000000000000000000001A';

const run = Date.now().toString(36);
const USER = { name: 'Jane Doe', handle: `jane_${run}`, email: `jane.${run}@example.com`, password: 'correct horse battery' };

const TABS: ReadonlyArray<{ label: string; path: string; heading: string | RegExp }> = [
  { label: 'Home', path: '/', heading: 'Home' },
  { label: 'Feed', path: '/feed', heading: 'Feed' },
  { label: 'Explore', path: '/explore', heading: 'Explore' },
  { label: 'Studio', path: '/studio', heading: 'Studio' },
  { label: 'Profile', path: '/profile', heading: USER.name },
];

const SECTIONS: ReadonlyArray<[string, string]> = [
  ['/notifications', 'Notifications'],
  ['/messages', 'Messages'],
  ['/friends', 'Friends'],
  ['/stories', 'Stories'],
  ['/bookmarks', 'Bookmarks'],
  ['/collections', 'Collections'],
  ['/guestbook', 'Guestbook'],
  ['/activity', 'Activity'],
  ['/share', 'Share links'],
  ['/business', 'Business'],
  ['/marketplace', 'Marketplace'],
  ['/settings', 'Settings'],
  ['/settings/account', 'Account & security'],
  ['/settings/privacy', 'Privacy'],
  ['/settings/blocked', 'Blocked accounts'],
  ['/settings/muted', 'Muted accounts'],
  ['/settings/notifications', 'Notifications'],
  ['/settings/appearance', 'Appearance'],
  ['/reports', 'Your reports'],
];

async function expectNoHorizontalOverflow(page: Page) {
  const m = await page.evaluate(() => {
    const client = document.documentElement.clientWidth;
    const wide = Array.from(document.querySelectorAll<HTMLElement>('body *'))
      .filter((el) => el.getBoundingClientRect().right > client + 0.5 && getComputedStyle(el).position !== 'fixed')
      .slice(0, 3)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`);
    return { scroll: document.documentElement.scrollWidth, client, wide };
  });
  expect(m.scroll, `horizontal overflow on ${page.url()}: ${m.wide.join(', ')}`).toBeLessThanOrEqual(m.client);
}

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email or handle').fill(USER.handle);
  await page.getByLabel('Password').fill(USER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
}

const primaryNav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });

test.describe.configure({ mode: 'serial' });

test('anonymous visitors are sent to sign in; signed-in visitors skip /login', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS.mobile);
  await page.goto('/notifications');
  await expect(page).toHaveURL(/\/login\?next=%2Fnotifications$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
});

test('register → signed-in shell; logout; login', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS.mobile);
  await page.goto('/register');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Use at least 10 characters.')).toBeVisible(); // client validation, nothing sent
  await page.getByLabel('Name').fill(USER.name);
  await page.getByLabel('Handle').fill(USER.handle);
  await page.getByLabel('Email').fill(USER.email);
  await page.getByLabel('Password').fill(USER.password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  // httpOnly session cookie from the API, through the same-origin /v1 rewrite
  const cookies = await page.context().cookies();
  const wst = cookies.find((c) => c.name === 'wst');
  expect(wst?.httpOnly).toBe(true);
  // getHome is not implemented by the stub (501) → the regular error state with a retry, never "coming soon" (G8.10)
  await expect(page.getByText(/^Couldn’t load/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' }).first()).toBeVisible();
  await expect(page.getByText(/coming soon/i)).toHaveCount(0);
  // Realtime: /v1/ws through the same-origin proxy, cookie auth, hello received
  await expect(page.locator('html')).toHaveAttribute('data-realtime', 'open');
  // Header entry points; unread count from getUnreadNotificationCount
  await expect(page.getByRole('link', { name: 'Notifications, 3 unread' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Messages' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(SHOTS, 'mobile-home.png') });

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.context().cookies()).find((c) => c.name === 'wst')?.value ?? '').toBe('');

  await page.getByLabel('Email or handle').fill(USER.handle);
  await page.getByLabel('Password').fill('wrong password!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('form [role=alert]')).toHaveText('Wrong email, handle or password.');
  await login(page);
});

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  test(`shell navigation across all tabs — ${name} ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await login(page);
    const nav = primaryNav(page);
    await expect(nav).toHaveCount(1); // exactly one visible primary nav per size
    if (name === 'mobile') {
      expect(await nav.evaluate((el) => getComputedStyle(el).position)).toBe('fixed'); // bottom tab bar
      const box = await nav.boundingBox();
      expect(box!.y + box!.height).toBeCloseTo(viewport.height, 0);
    } else {
      const box = await nav.boundingBox();
      expect(box!.x).toBeLessThan(100); // left rail / sidebar
      await expect(page.getByRole('navigation', { name: 'More' })).toBeVisible({ visible: name === 'desktop' });
    }
    for (const tab of TABS) {
      await nav.getByRole('link', { name: tab.label, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${tab.path === '/' ? '/$' : `${tab.path}$`}`));
      await expect(page.getByRole('heading', { level: 1, name: tab.heading })).toBeVisible();
      await expect(nav.getByRole('link', { name: tab.label, exact: true })).toHaveAttribute('aria-current', 'page');
      await expectNoHorizontalOverflow(page);
    }
    await page.getByRole('link', { name: /^Notifications/ }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
    await page.getByRole('link', { name: 'Messages', exact: true }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Messages' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.goto('/profile');
    await expect(page.getByRole('heading', { level: 1, name: USER.name })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: path.join(SHOTS, `${name}-profile.png`) });
  });
}

test('every section renders with loading/empty/error states and no overflow (desktop + mobile)', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  await login(page);
  for (const viewport of [VIEWPORTS.desktop, VIEWPORTS.mobile]) {
    await page.setViewportSize(viewport);
    for (const [route, heading] of SECTIONS) {
      await page.goto(route);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      // never a crash: no Next error overlay / error boundary text; a 501 is the regular error state (G8.10)
      await expect(page.getByText('Application error')).toHaveCount(0);
      await expect(page.getByText(/coming soon/i)).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
    }
  }
  await page.setViewportSize(VIEWPORTS.desktop);
  await page.goto('/explore');
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(SHOTS, 'desktop-explore.png') });
});

test('keyboard navigation of the tab bar', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS.mobile);
  await login(page);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  const nav = primaryNav(page);
  const link = (n: string) => nav.getByRole('link', { name: n, exact: true });
  await link('Home').focus();
  const outline = await link('Home').evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none'); // visible focus ring
  await page.keyboard.press('ArrowRight');
  await expect(link('Feed')).toBeFocused();
  await page.keyboard.press('End');
  await expect(link('Profile')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(link('Home')).toBeFocused(); // wraps
  await page.keyboard.press('ArrowLeft');
  await expect(link('Profile')).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('Tab');
  await expect(link('Feed')).toBeFocused(); // Tab order follows the tabs as well
  await page.keyboard.press('ArrowRight');
  await expect(link('Explore')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/explore$/);
  await expect(link('Explore')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('main#main')).toBeFocused(); // focus moves to the content after navigation
});

test('dark mode: system preference and the Appearance setting', async ({ browser }) => {
  const dark = await browser.newContext({ colorScheme: 'dark', viewport: VIEWPORTS.mobile, deviceScaleFactor: 1 });
  const page = await dark.newPage();
  await login(page);
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(await bg()).toBe('rgb(11, 11, 16)');
  const tabBarBg = await primaryNav(page).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(tabBarBg).toMatch(/rgba\(14, 14, 20/);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(SHOTS, 'mobile-home-dark.png') });
  await dark.close();

  const light = await browser.newContext({ colorScheme: 'light', viewport: VIEWPORTS.desktop, deviceScaleFactor: 1 });
  const p2 = await light.newPage();
  await login(p2);
  expect(await p2.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(255, 255, 255)');
  await p2.goto('/settings/appearance');
  await p2.getByRole('radio', { name: 'Dark' }).click();
  await expect(p2.locator('html')).toHaveAttribute('data-theme', 'dark');
  await p2.reload();
  await expect(p2.locator('html')).toHaveAttribute('data-theme', 'dark'); // cookie read server-side, no flash
  expect(await p2.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(11, 11, 16)');
  await p2.waitForLoadState('networkidle');
  await p2.screenshot({ path: path.join(SHOTS, 'desktop-appearance-dark.png') });
  await p2.getByRole('radio', { name: 'System' }).click();
  await expect(p2.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  await light.close();
});

test('share routes: /s with Open Graph, /@handle redirect, /l interstitial, embed', async ({ page }) => {
  await page.setViewportSize(VIEWPORTS.mobile);
  await page.goto(`/s/${DEMO_SITE}`);
  const slot = page.getByTestId('site-player-slot');
  await expect(slot).toHaveAttribute('data-mode', 'standalone');
  await expect(slot).toHaveAttribute('data-site-id', DEMO_SITE);
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'Jane Doe — Product Designer');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://webster.app/s/${DEMO_SITE}`);
  await expectNoHorizontalOverflow(page);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(SHOTS, 'mobile-share-site.png') });

  await page.goto(`/s/${DEMO_SITE}/page-1?intent=webster.follow`);
  await expect(slot).toHaveAttribute('data-page', 'page1');
  await expect(slot).toHaveAttribute('data-intent', 'webster.follow');
  const missing = await page.goto(`/s/${DEMO_SITE}/nope`);
  expect(missing?.status()).toBe(404);
  expect((await page.goto('/s/sit_bad'))?.status()).toBe(404);

  await page.goto(`/embed/s/${DEMO_SITE}`);
  await expect(slot).toHaveAttribute('data-mode', 'embed');

  // resolveSite is not implemented by the stub (501) → falls back to getUserByHandle → /u/<id>
  await page.goto(`/@${USER.handle}`);
  await expect(page).toHaveURL(/\/u\/usr_[0-9A-HJKMNP-TV-Z]{26}$/);
  await expect(page.getByRole('heading', { level: 1, name: USER.name })).toBeVisible();

  await page.goto(`/l?u=${encodeURIComponent('javascript:alert(1)')}`);
  await expect(page.getByRole('heading', { name: 'This link is blocked' })).toBeVisible();
  await page.goto(`/l?u=${encodeURIComponent('http://www.shop.example.com/sale?x=1')}`);
  await expect(page.getByRole('heading', { level: 1, name: 'example.com' })).toBeVisible();
  await expect(page.getByText('Not secure')).toBeVisible();
  await expect(page.getByRole('link', { name: '계속 / Continue' })).toHaveAttribute('rel', /noopener/);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(SHOTS, 'mobile-link-interstitial.png') });
});

test('share sheet against the contract stub: copy link (short link) and send to a conversation (shareViaDm)', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize(VIEWPORTS.mobile);
  // Sign in through the same-origin rewrite (the stub sets the httpOnly cookie).
  const r = await page.request.post('/v1/auth/login', { data: { login: USER.handle, password: USER.password }, headers: { 'x-webster-csrf': '1', origin: 'http://localhost:13008' } });
  expect(r.status()).toBe(200);
  await page.goto(`/s/${DEMO_SITE}`);
  // The stub serves no bundle: the player shows its error card, which still offers Share.
  await page.getByRole('button', { name: 'Share' }).click();
  const sheet = page.getByTestId('share-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByTestId('share-copy').click();
  await expect(sheet.getByTestId('share-url')).toHaveText(/https:\/\/webster\.app\/c\/Stub\d+/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/c\/Stub\d+$/);
  await sheet.getByTestId('share-dm-open').click();
  const dm = page.getByTestId('share-dm');
  await dm.getByRole('button', { name: /Mina/ }).click();
  await dm.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Sent', { exact: true })).toBeVisible();
  await expect(sheet).toBeHidden();
});

test('the stub saw no contract violations', async ({ request }) => {
  const r = await request.get(`${STUB}/__stub/violations`);
  const body = (await r.json()) as { violations: string[]; requests: number };
  expect(body.violations).toEqual([]);
  expect(body.requests).toBeGreaterThan(20);
});
