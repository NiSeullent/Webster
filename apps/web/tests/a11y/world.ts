/**
 * Seed-based test world of the accessibility / layout / performance suite (A10 Q1, playwright.a11y.config.ts).
 *
 * `webster seed` (docs/ops/seed.md) already publishes the six sample sites (samples/*) and the business and
 * marketplace demo rows. The global setup adds, through the real API, what the service pages need to show non-empty
 * states: a DM thread, notifications, guestbook entries, a story, bookmarks and a collection, a short link — and one
 * published site per official template of `@webster/templates` (createSite `starter: <template>` → publishSite).
 * The ids are written to `.world.json` (git-ignored) so every spec file reads the same world.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const API = `http://localhost:${process.env.API_PORT ?? '18015'}`;
export const WEB = `http://localhost:${process.env.WEB_PORT ?? '13015'}`;
export const SEED_PASSWORD = process.env.WEBSTER_SEED_PASSWORD ?? 'webster-demo-2026';
const FILE = path.join(import.meta.dirname, '.world.json');

/** Official templates of packages/templates (OpenAPI SiteCreate.starter, the last ten values). */
export const TEMPLATES = ['personal', 'linkinbio', 'gallery', 'creator', 'storybook', 'invitation', 'cafe', 'shop', 'service', 'company'] as const;
/** Seeded sample sites (samples/*, docs/ops/seed.md): sample → owner handle and site slug. */
export const SAMPLES = {
  personal: { handle: 'jiwoo.kim', slug: 'jiwoo' },
  company: { handle: 'juno.choi', slug: 'hanbit-robotics' },
  creator: { handle: 'yuna.han', slug: 'yuna' },
  story: { handle: 'taeyang.kang', slug: 'first-10k' },
  shop: { handle: 'dohyun.yoon', slug: 'yoon-ceramics' },
  restaurant: { handle: 'hana.lee', slug: 'hanas-kitchen' },
} as const;

export interface SiteRef {
  siteId: string;
  pages: string[];
}

export interface World {
  tokens: Record<string, string>;
  users: Record<string, string>;
  viewer: string;
  conversationId: string;
  guestbookId: string;
  storyId: string;
  collectionId: string;
  shortCode: string;
  businessId: string;
  listingId: string;
  orderId: string | null;
  viewerSiteId: string;
  samples: Record<keyof typeof SAMPLES, SiteRef>;
  templates: Record<string, SiteRef>;
}

export async function call<T = any>(token: string | null, method: string, p: string, body?: unknown): Promise<T> {
  const res = await fetch(API + p, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      'Idempotency-Key': `a11y-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (res.status >= 300) throw new Error(`${method} ${p} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

async function login(handle: string): Promise<{ token: string; id: string }> {
  const r = await call<{ token: string; user: { id: string } }>(null, 'POST', '/v1/auth/login', { login: handle, password: SEED_PASSWORD, client_kind: 'web' });
  return { token: r.token, id: r.user.id };
}

async function sitePages(siteId: string, token: string | null = null): Promise<string[]> {
  const r = await call<{ items: Array<{ slug: string }> }>(token, 'GET', `/v1/sites/${siteId}/pages`);
  return r.items.map((p) => p.slug);
}

async function siteBySlug(handle: string, slug: string): Promise<SiteRef> {
  const r = await call<{ site_id: string }>(null, "GET", `/v1/resolve?handle=${encodeURIComponent(handle)}&slug=${encodeURIComponent(slug)}`);
  const siteId = r.site_id;
  return { siteId, pages: await sitePages(siteId) };
}

async function publishStarter(token: string, starter: string, title: string, kind = 'page'): Promise<SiteRef & { versionId: string }> {
  const site = await call<{ id: string }>(token, 'POST', '/v1/studio/sites', { kind, title, starter, visibility: 'public', lang: 'en' });
  const ver = await call<{ id: string }>(token, 'POST', `/v1/studio/sites/${site.id}/versions`, { message: 'a11y' });
  await call(token, 'POST', `/v1/studio/sites/${site.id}/publish`, { version_id: ver.id, confirm: true });
  return { siteId: site.id, versionId: ver.id, pages: await sitePages(site.id) };
}

export async function buildWorld(): Promise<World> {
  const handles = ['jiwoo.kim', 'minseo.park', 'hana.lee', 'juno.choi', 'yuna.han', 'dohyun.yoon', 'taeyang.kang', 'sora.jung'];
  const tokens: Record<string, string> = {};
  const users: Record<string, string> = {};
  for (const h of handles) {
    const r = await login(h);
    tokens[h] = r.token;
    users[h] = r.id;
  }
  const jiwoo = tokens['jiwoo.kim']!;
  const minseo = tokens['minseo.park']!;

  const samples = {} as World['samples'];
  for (const [name, s] of Object.entries(SAMPLES)) samples[name as keyof typeof SAMPLES] = await siteBySlug(s.handle, s.slug);
  const viewerSiteId = samples.personal.siteId;

  // DM thread jiwoo ⇄ minseo (friends) with a few messages both ways.
  const conv = await call<{ id: string }>(jiwoo, 'POST', '/v1/conversations', { kind: 'direct', user_ids: [users['minseo.park']] });
  for (const [t, body] of [
    [jiwoo, 'Hi Minseo! Did you see the new café site?'],
    [minseo, 'Yes — the menu page is lovely. Coffee on Friday?'],
    [jiwoo, 'Friday works. 3 pm at Hana’s Kitchen.'],
  ] as const) {
    await call(t, 'POST', `/v1/conversations/${conv.id}/messages`, { client_id: `c${Math.random().toString(36).slice(2)}`, kind: 'text', body });
  }
  await call(minseo, 'POST', `/v1/conversations/${conv.id}/messages`, {
    client_id: `c${Math.random().toString(36).slice(2)}`,
    kind: 'site_share',
    share: { target_type: 'site', target_id: samples.restaurant.siteId },
  }).catch(() => undefined);

  // Notifications for jiwoo: reactions and comments on her profile site, a guestbook entry.
  for (const h of ['minseo.park', 'hana.lee', 'juno.choi']) {
    await call(tokens[h]!, 'POST', '/v1/reactions', { target_type: 'site', target_id: viewerSiteId, kind: 'like' }).catch(() => undefined);
  }
  await call(minseo, 'POST', '/v1/comments', { target_type: 'site', target_id: viewerSiteId, body: 'Love the new portfolio layout!' });
  await call(tokens['hana.lee']!, 'POST', '/v1/comments', { target_type: 'site', target_id: viewerSiteId, body: 'The project grid reads really well on mobile.' });
  const gb = await call<{ id: string }>(null, 'GET', `/v1/users/${users['jiwoo.kim']}/guestbook`);
  for (const [h, body] of [
    ['minseo.park', 'Stopped by to say hi — see you Friday!'],
    ['hana.lee', 'Thanks for visiting the café. Come again soon.'],
  ] as const) {
    await call(tokens[h]!, 'POST', `/v1/guestbooks/${gb.id}/entries`, { body }).catch(() => undefined);
  }

  // A story by minseo (jiwoo follows her): a story-kind site from the storybook template, then createStory.
  const storySite = await publishStarter(minseo, 'storybook', 'Minseo’s weekend', 'story');
  const story = await call<{ id: string }>(minseo, 'POST', '/v1/stories', { site_id: storySite.siteId, version_id: storySite.versionId, hours: 24 });

  // Bookmarks and a collection.
  await call(jiwoo, 'PUT', `/v1/bookmarks/site/${samples.restaurant.siteId}`);
  await call(jiwoo, 'PUT', `/v1/bookmarks/site/${samples.shop.siteId}`);
  const col = await call<{ id: string }>(jiwoo, 'POST', '/v1/collections', { title: 'Weekend spots', description: 'Cafés and shops to visit', visibility: 'public' });
  await call(jiwoo, 'POST', `/v1/collections/${col.id}/items`, { target_type: 'site', target_id: samples.restaurant.siteId, note: 'Brunch' });
  await call(jiwoo, 'POST', `/v1/collections/${col.id}/items`, { target_type: 'site', target_id: samples.shop.siteId });

  // A short link for the share / standalone pages.
  const link = await call<{ code: string }>(jiwoo, 'POST', '/v1/share/links', { target_type: 'site', target_id: samples.restaurant.siteId, channel: 'link' });

  const biz = await call<{ id: string }>(tokens['hana.lee']!, 'GET', '/v1/me/business');
  const listings = await call<{ items: Array<{ id: string }> }>(null, 'GET', '/v1/marketplace/listings');
  const orders = await call<{ items: Array<{ id: string }> }>(jiwoo, 'GET', '/v1/orders').catch(() => ({ items: [] }));

  // One published site per official template (rendered in the player).
  const templates: Record<string, SiteRef> = {};
  for (const t of TEMPLATES) {
    const r = await publishStarter(tokens['juno.choi']!, t, `Template ${t}`);
    templates[t] = { siteId: r.siteId, pages: r.pages };
  }

  return {
    tokens,
    users,
    viewer: 'jiwoo.kim',
    conversationId: conv.id,
    guestbookId: gb.id,
    storyId: story.id,
    collectionId: col.id,
    shortCode: link.code,
    businessId: biz.id,
    listingId: listings.items[0]!.id,
    orderId: orders.items[0]?.id ?? null,
    viewerSiteId,
    samples,
    templates,
  };
}

export function saveWorld(w: World): void {
  writeFileSync(FILE, JSON.stringify(w, null, 2));
}

export function world(): World {
  return JSON.parse(readFileSync(FILE, 'utf8')) as World;
}
