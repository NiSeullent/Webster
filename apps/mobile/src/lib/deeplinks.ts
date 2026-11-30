/**
 * Deep-link path mapping (pure; unit-tested in tests/deeplinks.test.mjs). Share URLs map 1:1 onto routes
 * (`/s/<siteId>[/<pageSlug>]`, `/st/<storyId>`, `/c/<code>`, `/u/<userId>`); the vanity forms `/@<handle>` and
 * `/@<handle>/<slug>[/<page>]` become `/h/<handle>[/<slug>][?page=<page>]`, which resolve the id URL through the API
 * (resolveSite) like the web app.
 */
const HANDLE = '([a-z0-9_](?:[a-z0-9_.]{1,28})[a-z0-9_])';
const SLUG = '([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)';
const VANITY = new RegExp(`^/@${HANDLE}(?:/${SLUG}(?:/${SLUG})?)?/?$`, 'i');

function vanity(pathname: string): string | null {
  const m = VANITY.exec(pathname);
  if (!m) return null;
  const handle = m[1]!.toLowerCase();
  const slug = m[2]?.toLowerCase();
  const page = m[3]?.toLowerCase();
  if (!slug) return `/h/${handle}`;
  return `/h/${handle}/${slug}${page ? `?page=${page}` : ''}`;
}

export function mapIncomingPath(path: string): string {
  try {
    const url = new URL(path, 'https://webster.app');
    const p = url.pathname;
    const v = vanity(p);
    if (v) return v;
    if (/^\/(s|st|c|u|h)\//.test(p)) return p + url.search;
    return path;
  } catch {
    return '/';
  }
}

const CANONICAL: ReadonlyArray<[RegExp, (p: string) => string]> = [
  [/^\/s\/sit_[0-9A-HJKMNP-TV-Z]{26}(?:\/[a-z0-9-]{1,64})?$/, (p) => p],
  [/^\/st\/sto_[0-9A-HJKMNP-TV-Z]{26}$/, (p) => p],
  [/^\/u\/usr_[0-9A-HJKMNP-TV-Z]{26}$/, (p) => p],
  [/^\/collections\/col_[0-9A-HJKMNP-TV-Z]{26}$/, (p) => p],
  [/^\/marketplace\/lst_[0-9A-HJKMNP-TV-Z]{26}$/, (p) => p],
  [/^\/b\/biz_[0-9A-HJKMNP-TV-Z]{26}$/, (p) => p],
];

/**
 * The in-app route of a canonical share URL (`resolveShareLink().canonical_url`, used by `/c/<code>`): sites, pages,
 * stories, profiles, collections, marketplace listings, shops and vanity URLs; anything else opens Home.
 */
export function canonicalRoute(canonicalUrl: string): string {
  let pathname: string;
  try {
    pathname = new URL(canonicalUrl, 'https://webster.app').pathname.replace(/\/+$/, '') || '/';
  } catch {
    return '/';
  }
  if (!pathname.startsWith('/')) return '/';
  const v = vanity(pathname);
  if (v) return v;
  for (const [re, to] of CANONICAL) if (re.test(pathname)) return to(pathname);
  return '/';
}

/** Path prefixes claimed by the Android App Links filter and the iOS universal links (app.config.ts). */
export const LINK_PATH_PREFIXES = ['/s/', '/st/', '/@', '/c/'] as const;
