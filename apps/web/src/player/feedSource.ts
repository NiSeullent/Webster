'use client';
/**
 * Feed sources for Feed Mode. The recommendation API (`getFeed`, A05) is the real source; it may answer 501 on
 * branches where the feed module is not deployed. Injectable sources keep Feed Mode usable and testable:
 *  - `?sites=sit_a,sit_b` — an explicit list (deterministic tests, QA links);
 *  - `?user=usr_…` — the user's published sites (`listUserSites`, public API);
 *  - `?start=sit_…` — "Open in WEBSTER feed" from Standalone: that site first (getFeed `start_site_id`).
 */
import { isApiError } from '@webster/sdk';
import { browserApi } from '@/lib/api/browser';

export interface FeedEntry {
  siteId: string;
  /** Echoed in page_view signals for ranking attribution (getFeed only). */
  feedRequestId: string | null;
}

/** The first getFeed page as primed by the server (src/player/feedPrime.ts). */
export interface PrimedFeedPage {
  items: Array<{ siteId: string }>;
  feedRequestId: string;
  nextCursor: string | null;
}

export interface FeedSource {
  readonly kind: 'api' | 'list' | 'user' | 'start';
  /** The next entry, or null at the end of the feed. */
  next(): Promise<FeedEntry | null>;
  /** Set when the API source was unavailable (501) and the source fell back. */
  readonly notice?: string | null;
}

export function listFeedSource(ids: readonly string[], kind: FeedSource['kind'] = 'list'): FeedSource {
  let i = 0;
  return { kind, next: async () => (i < ids.length ? { siteId: ids[i++]!, feedRequestId: null } : null) };
}

export function userSitesFeedSource(userId: string): FeedSource {
  let buf: string[] = [];
  let cursor: string | null | undefined;
  return {
    kind: 'user',
    async next() {
      while (buf.length === 0) {
        if (cursor === null) return null;
        const page = await browserApi().call('listUserSites', { path: { userId }, query: { limit: 20, ...(cursor ? { cursor } : {}) } });
        buf = page.items.map((s) => s.id);
        cursor = page.next_cursor;
        if (buf.length === 0 && cursor === null) return null;
      }
      return { siteId: buf.shift()!, feedRequestId: null };
    },
  };
}

/** getFeed with cursor and a session seed (stable ordering across pages). Falls back to `start` only on 501. */
export function apiFeedSource(opts: { startSiteId?: string | null; seed: string; primed?: PrimedFeedPage | null }): FeedSource {
  // A server-primed first page (feedPrime.ts) replaces the first getFeed call.
  let buf: { siteId: string; feedRequestId: string }[] = opts.primed ? opts.primed.items.map((it) => ({ siteId: it.siteId, feedRequestId: opts.primed!.feedRequestId })) : [];
  let cursor: string | null | undefined = opts.primed ? opts.primed.nextCursor : undefined;
  let fallback: FeedSource | null = null;
  const src: { kind: FeedSource['kind']; notice: string | null; next(): Promise<FeedEntry | null> } = {
    kind: 'api',
    notice: null,
    async next() {
      if (fallback) return fallback.next();
      while (buf.length === 0) {
        if (cursor === null) return null;
        try {
          const page = await browserApi().call('getFeed', {
            query: { limit: 10, seed: opts.seed, ...(cursor ? { cursor } : {}), ...(!cursor && opts.startSiteId ? { start_site_id: opts.startSiteId } : {}) },
          });
          buf = page.items.map((it) => ({ siteId: it.site.id, feedRequestId: page.feed_request_id }));
          cursor = page.next_cursor;
          if (buf.length === 0 && cursor === null) return null;
        } catch (e) {
          if (isApiError(e) && e.status === 501) {
            src.notice = 'Recommendations are coming soon.';
            fallback = listFeedSource(opts.startSiteId ? [opts.startSiteId] : [], 'start');
            return fallback.next();
          }
          throw e;
        }
      }
      return buf.shift()!;
    },
  };
  return src;
}

export const SITE_ID_RE = /^sit_[0-9A-HJKMNP-TV-Z]{26}$/;
export const USER_ID_RE = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;

/** The source selected by the Feed page's query string. */
export function feedSourceFromQuery(q: URLSearchParams, seed: string, primed: PrimedFeedPage | null = null): FeedSource {
  const sites = (q.get('sites') ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => SITE_ID_RE.test(x));
  if (sites.length) return listFeedSource(sites);
  const user = q.get('user');
  if (user && USER_ID_RE.test(user)) return userSitesFeedSource(user);
  const start = q.get('start');
  return apiFeedSource({ startSiteId: start && SITE_ID_RE.test(start) ? start : null, seed, primed });
}
