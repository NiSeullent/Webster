/**
 * axe (WCAG 2.1 AA) + layout checks on EVERY service page (A10 Q1), at mobile 390×844, tablet 820×1180 and desktop
 * 1440×900, signed in as a seeded account against the real server (world.ts). Each route is one test so a report
 * names the page; the screenshots land in tests/screenshots/a11y-<project>-<name>.png.
 */
import { expect, test, type Page } from '@playwright/test';
import { audit, contextFor, isTouchProject, quiet } from './audit';
import { world, type World } from './world';

interface Route {
  name: string;
  path: (w: World) => string;
  as?: string | null;
  /** Interaction after load (open a mode, a tab, a dialog), audited as its own state. */
  then?: (page: Page) => Promise<void>;
}

const studioMode = (label: string) => async (page: Page) => {
  await page.getByRole('radiogroup', { name: 'Editor mode' }).getByRole('radio', { name: label }).click();
  await page.waitForTimeout(600);
};

const ROUTES: Route[] = [
  { name: 'login', path: () => '/login', as: null },
  { name: 'register', path: () => '/register', as: null },
  { name: 'feed-anonymous', path: () => '/feed', as: null },
  { name: 'home', path: () => '/' },
  { name: 'feed', path: () => '/feed' },
  { name: 'explore', path: () => '/explore' },
  { name: 'explore-search', path: () => '/explore?q=cafe' },
  { name: 'explore-category', path: () => '/explore/categories/design' },
  { name: 'explore-tag', path: () => '/explore/tags/design' },
  { name: 'profile', path: () => '/profile' },
  { name: 'user-profile', path: (w) => `/u/${w.users['hana.lee']}` },
  { name: 'followers', path: (w) => `/u/${w.users['jiwoo.kim']}/followers` },
  { name: 'following', path: (w) => `/u/${w.users['jiwoo.kim']}/following` },
  { name: 'user-friends', path: (w) => `/u/${w.users['jiwoo.kim']}/friends` },
  { name: 'friends', path: () => '/friends' },
  { name: 'messages', path: () => '/messages' },
  { name: 'messages-thread', path: (w) => `/messages/${w.conversationId}` },
  { name: 'messages-requests', path: () => '/messages/requests' },
  { name: 'messages-new', path: () => '/messages/new' },
  { name: 'notifications', path: () => '/notifications' },
  { name: 'activity', path: () => '/activity' },
  { name: 'guestbook', path: () => '/guestbook' },
  { name: 'guestbook-book', path: (w) => `/guestbook/${w.guestbookId}` },
  { name: 'user-guestbook', path: (w) => `/u/${w.users['jiwoo.kim']}/guestbook` },
  { name: 'stories', path: () => '/stories' },
  { name: 'stories-new', path: () => '/stories/new' },
  { name: 'bookmarks', path: () => '/bookmarks' },
  { name: 'collections', path: () => '/collections' },
  { name: 'collection', path: (w) => `/collections/${w.collectionId}` },
  { name: 'engage-comments', path: (w) => `/engage/comments?target_type=site&target_id=${w.viewerSiteId}` },
  { name: 'engage-reactions', path: (w) => `/engage/reactions?target_type=site&target_id=${w.viewerSiteId}` },
  { name: 'share-links', path: () => '/share' },
  { name: 'settings', path: () => '/settings' },
  { name: 'settings-profile', path: () => '/settings/profile' },
  { name: 'settings-account', path: () => '/settings/account' },
  { name: 'settings-privacy', path: () => '/settings/privacy' },
  { name: 'settings-notifications', path: () => '/settings/notifications' },
  { name: 'settings-appearance', path: () => '/settings/appearance' },
  { name: 'settings-blocked', path: () => '/settings/blocked' },
  { name: 'settings-muted', path: () => '/settings/muted' },
  { name: 'reports', path: () => '/reports' },
  { name: 'business-dashboard', path: () => '/business', as: 'hana.lee' },
  { name: 'business-public', path: (w) => `/b/${w.businessId}` },
  { name: 'marketplace', path: () => '/marketplace' },
  { name: 'marketplace-listing', path: (w) => `/marketplace/${w.listingId}` },
  { name: 'marketplace-sell', path: () => '/marketplace/sell' },
  { name: 'marketplace-acquisitions', path: () => '/marketplace/acquisitions' },
  { name: 'cart', path: () => '/cart' },
  { name: 'orders', path: () => '/orders' },
  { name: 'studio', path: () => '/studio' },
  { name: 'studio-simple', path: (w) => `/studio/${w.viewerSiteId}`, then: studioMode('Simple') },
  { name: 'studio-visual', path: (w) => `/studio/${w.viewerSiteId}`, then: studioMode('Visual') },
  { name: 'studio-code', path: (w) => `/studio/${w.viewerSiteId}`, then: studioMode('Code') },
  { name: 'studio-ai', path: (w) => `/studio/${w.viewerSiteId}`, then: studioMode('AI') },
  { name: 'standalone', path: (w) => `/s/${w.samples.restaurant.siteId}`, as: null },
  { name: 'standalone-signed-in', path: (w) => `/s/${w.samples.restaurant.siteId}` },
  { name: 'short-link', path: (w) => `/c/${w.shortCode}`, as: null },
  { name: 'story-standalone', path: (w) => `/st/${w.storyId}` },
  { name: 'embed', path: (w) => `/embed/s/${w.samples.personal.siteId}`, as: null },
  { name: 'link-shim', path: () => `/l?u=${encodeURIComponent('https://example.com/menu')}`, as: null },
  { name: 'not-found', path: () => '/s/sit_00000000000000000000000000', as: null },
];

for (const r of ROUTES) {
  test(`${r.name}`, async ({ browser }) => {
    const w = world();
    const as = r.as === undefined ? w.viewer : r.as;
    const { ctx, page } = await contextFor(browser, as ? w.tokens[as]! : null);
    try {
      const res = await page.goto(r.path(w));
      expect(res?.status() ?? 200, `status of ${r.path(w)}`).toBeLessThan(r.name === 'not-found' ? 500 : 400);
      await quiet(page);
      if (r.then) {
        await r.then(page);
        await quiet(page);
      }
      await audit(page, r.name, { touch: isTouchProject() });
    } finally {
      await ctx.close();
    }
  });
}
