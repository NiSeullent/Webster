/**
 * Deep-link path mapping (pure; unit-tested in tests/deeplinks.test.mjs). Share URLs map 1:1 onto routes
 * (`/s/<siteId>[/<pageSlug>]`, `/st/<storyId>`, `/c/<code>`, `/u/<userId>`); the vanity form `/@<handle>` becomes
 * `/h/<handle>`, which resolves the id URL through the API like the web app.
 */
export function mapIncomingPath(path: string): string {
  try {
    const url = new URL(path, 'https://webster.app');
    const p = url.pathname;
    const vanity = /^\/@([a-z0-9_.]{3,30})\/?$/i.exec(p);
    if (vanity) return `/h/${vanity[1]!.toLowerCase()}`;
    if (/^\/(s|st|c|u|h)\//.test(p)) return p + url.search;
    return path;
  } catch {
    return '/';
  }
}

/** Path prefixes claimed by the Android App Links filter and the iOS universal links (app.config.ts). */
export const LINK_PATH_PREFIXES = ['/s/', '/st/', '/@', '/c/'] as const;
