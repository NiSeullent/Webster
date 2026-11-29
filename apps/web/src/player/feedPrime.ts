import 'server-only';
/**
 * Feed priming (A10 Q1, docs/ops/performance.md §5): the Feed page used to start with three serial client round trips
 * after hydration — getFeed → getPublicSite → bundle — before the first site could render (feed LCP 3.4 s under
 * 4× CPU + slow 4G). The server component now asks for the first feed page, the first site and its bundle (with the
 * viewer's cookie, so the same access checks apply) while it renders, and the client player starts from that data.
 * Any failure just leaves the client path as it was.
 */
import { randomUUID } from 'node:crypto';
import type { Schema } from '@webster/sdk';
import { serverApi } from '@/lib/api/server';
import { loadBundleForSsr } from './ssr';

/** Server budget for priming: past it the page renders without a prime and the client loads the feed itself. */
const PRIME_BUDGET_MS = 1_500;

export interface FeedPrime {
  /**
   * One server render = one prime. The RSC payload of /feed is replayed by the Next router cache on Back/Forward;
   * the client accepts a nonce once (FeedScreen), so a replayed prime never renders a site without a fresh access
   * check (A10 Q1 review: a site made private meanwhile was shown again from the cache).
   */
  nonce: string;
  /** Server clock (ms) when the prime was made. */
  issuedAt: number;
  seed: string;
  startSiteId: string | null;
  page: { items: Array<{ siteId: string }>; feedRequestId: string; nextCursor: string | null };
  first: { site: Schema<'PublicSite'>; bundle: string } | null;
}

export async function primeFeed(opts: { seed: string; startSiteId: string | null }): Promise<FeedPrime | null> {
  const signal = AbortSignal.timeout(PRIME_BUDGET_MS);
  try {
    const api = await serverApi();
    const page = await api.call('getFeed', { query: { limit: 10, seed: opts.seed, ...(opts.startSiteId ? { start_site_id: opts.startSiteId } : {}) }, signal });
    const items = page.items.map((it) => ({ siteId: it.site.id }));
    let first: FeedPrime['first'] = null;
    const head = page.items[0];
    if (head) {
      try {
        const site = await api.call('getPublicSite', { path: { siteId: head.site.id }, signal });
        const bundle = await loadBundleForSsr(site.id, site.build, signal);
        if (bundle) first = { site, bundle };
      } catch {
        first = null;
      }
    }
    return { nonce: randomUUID(), issuedAt: Date.now(), seed: opts.seed, startSiteId: opts.startSiteId, page: { items, feedRequestId: page.feed_request_id, nextCursor: page.next_cursor }, first };
  } catch {
    return null;
  }
}
