/**
 * OpenAPI-shaped fixture builders for tests and the local stub API. Every builder returns an object that validates
 * against its schema in docs/api/openapi.yaml (checked by test/fixtures.test.ts).
 */
import type { Schema } from '../client.js';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Deterministic prefixed id: `fakeId('usr_', 1)` → `usr_00000000000000000000000001`. */
export function fakeId(prefix: string, n: number): string {
  let s = '';
  let x = Math.max(0, Math.floor(n));
  for (let i = 0; i < 26; i++) {
    s = CROCKFORD[x % 32] + s;
    x = Math.floor(x / 32);
  }
  return `${prefix}${s}`;
}

export function randomId(prefix: string): string {
  let s = '';
  for (let i = 0; i < 26; i++) s += CROCKFORD[Math.floor(Math.random() * 32)];
  return `${prefix}${s}`;
}

export function randomToken(): string {
  const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  let s = 'wst_';
  for (let i = 0; i < 43; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
}

const T0 = '2026-11-29T09:00:00.000Z';

export function userSummary(over: Partial<Schema<'UserSummary'>> = {}): Schema<'UserSummary'> {
  return { id: fakeId('usr_', 1), handle: 'jane', display_name: 'Jane Doe', avatar: null, verified: false, ...over };
}

export function me(over: Partial<Schema<'Me'>> = {}): Schema<'Me'> {
  const id = over.id ?? fakeId('usr_', 1);
  return {
    id,
    handle: 'jane',
    display_name: 'Jane Doe',
    avatar: null,
    verified: false,
    bio: '',
    pronouns: null,
    location: null,
    links: [],
    cover: null,
    profile_site_id: null,
    guestbook_id: fakeId('gbk_', 1),
    business_id: null,
    counts: { followers: 0, following: 0, friends: 0, sites: 0 },
    has_active_story: false,
    created_at: T0,
    relationship: null,
    redirected_from: null,
    restricted: false,
    email: 'jane@example.com',
    email_verified: false,
    locale: 'en',
    timezone: 'UTC',
    status: 'active',
    suspended_until: null,
    roles: [],
    ...over,
  } as Schema<'Me'>;
}

export function userProfile(over: Partial<Schema<'UserProfile'>> = {}): Schema<'UserProfile'> {
  return {
    id: fakeId('usr_', 1),
    handle: 'jane',
    display_name: 'Jane Doe',
    avatar: null,
    verified: false,
    bio: '',
    pronouns: null,
    location: null,
    links: [],
    cover: null,
    profile_site_id: null,
    guestbook_id: fakeId('gbk_', 1),
    business_id: null,
    counts: { followers: 0, following: 0, friends: 0, sites: 0 },
    has_active_story: false,
    created_at: T0,
    relationship: null,
    redirected_from: null,
    restricted: false,
    ...over,
  };
}

export function session(over: Partial<Schema<'Session'>> = {}): Schema<'Session'> {
  return {
    id: fakeId('ses_', 1),
    client_kind: 'web',
    user_agent: null,
    ip_hint: null,
    created_at: T0,
    last_seen_at: T0,
    expires_at: '2026-12-29T09:00:00.000Z',
    current: true,
    ...over,
  };
}

export function authResult(user: Schema<'Me'>, token = randomToken(), over: Partial<Schema<'AuthResult'>> = {}): Schema<'AuthResult'> {
  return { token, expires_at: '2026-12-29T09:00:00.000Z', session: session(), user, ...over };
}

export function sitePage(siteId: string, n: number, over: Partial<Schema<'SitePage'>> = {}): Schema<'SitePage'> {
  const key = n === 0 ? 'home' : `page${n}`;
  const slug = n === 0 ? 'home' : `page-${n}`;
  return {
    id: fakeId('pag_', n + 1),
    key,
    slug,
    title: n === 0 ? 'Home' : `Page ${n}`,
    position: n,
    hidden: false,
    url: `https://webster.app/s/${siteId}/${slug}`,
    ...over,
  };
}

export function publicSite(over: Partial<Schema<'PublicSite'>> = {}): Schema<'PublicSite'> {
  const id = over.id ?? fakeId('sit_', 1);
  return {
    id,
    kind: 'portfolio',
    title: 'Jane Doe — Product Designer',
    description: 'Seoul-based designer',
    lang: 'en',
    cover: null,
    owner: userSummary(),
    visibility: 'public',
    pages: [sitePage(id, 0), sitePage(id, 1)],
    build: {
      build_id: fakeId('bld_', 1),
      integrity: 'a'.repeat(64),
      bundle_url: `https://webster.app/v1/sites/${id}/builds/${fakeId('bld_', 1)}/bundle`,
      bytes: 1024,
      wir_version: '1.0',
    },
    tags: ['design'],
    category: null,
    published_at: T0,
    updated_at: T0,
    share_url: `https://webster.app/s/${id}`,
    guestbook_id: fakeId('gbk_', 1),
    business_id: null,
    comments_enabled: true,
    reactions_enabled: true,
    counts: { reactions: 0, comments: 0, bookmarks: 0 },
    story: null,
    viewer: null,
    ...over,
  };
}

export function openGraph(over: Partial<Schema<'OpenGraph'>> = {}): Schema<'OpenGraph'> {
  return {
    title: 'WEBSTER',
    description: 'Websites as short-form social content.',
    url: 'https://webster.app/',
    canonical_url: 'https://webster.app/',
    type: 'website',
    site_name: 'WEBSTER',
    locale: 'en',
    image: null,
    twitter_card: 'summary',
    robots: 'index',
    theme_color: null,
    app_links: {},
    ...over,
  };
}

export function page<T>(items: T[], next_cursor: string | null = null): { items: T[]; next_cursor: string | null } {
  return { items, next_cursor };
}
