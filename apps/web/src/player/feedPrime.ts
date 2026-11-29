import 'server-only';
/**
 * Feed priming (A10 Q1, docs/ops/performance.md §5): the Feed page used to start with three serial client round trips
 * after hydration — getFeed → getPublicSite → bundle — before the first site could render (feed LCP 3.4 s under
 * 4× CPU + slow 4G). The server component now asks for the first feed page, the first site and its bundle (with the
 * viewer's cookie, so the same access checks apply) while it renders, and the client player starts from that data.
 * Any failure just leaves the client path as it was.
 */
import type { Schema } from '@webster/sdk';
import { serverApi } from '@/lib/api/server';
import { loadBundleForSsr } from './ssr';

export interface FeedPrime {
  seed: string;
  startSiteId: string | null;
  page: { items: Array<{ siteId: string }>; feedRequestId: string; nextCursor: string | null };
  first: { site: Schema<'PublicSite'>; bundle: string } | null;
}

export async function primeFeed(opts: { seed: string; startSiteId: string | null }): Promise<FeedPrime | null> {
  try {
    const api = await serverApi();
    const page = await api.call('getFeed', { query: { limit: 10, seed: opts.seed, ...(opts.startSiteId ? { start_site_id: opts.startSiteId } : {}) } });
    const items = page.items.map((it) => ({ siteId: it.site.id }));
    let first: FeedPrime['first'] = null;
    const head = page.items[0];
    if (head) {
      try {
        const site = await api.call('getPublicSite', { path: { siteId: head.site.id } });
        const bundle = await loadBundleForSsr(site.id, site.build);
        if (bundle) first = { site, bundle };
      } catch {
        first = null;
      }
    }
    return { seed: opts.seed, startSiteId: opts.startSiteId, page: { items, feedRequestId: page.feed_request_id, nextCursor: page.next_cursor }, first };
  } catch {
    return null;
  }
}
