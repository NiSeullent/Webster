import type { Metadata } from 'next';
import { Suspense } from 'react';
import { FeedScreen } from '@/features/feed/FeedScreen';
import { primeFeed } from '@/player/feedPrime';

// Same patterns as src/player/feedSource.ts (a client module: not imported into this server component).
const SITE_ID_RE = /^sit_[0-9A-HJKMNP-TV-Z]{26}$/;
const USER_ID_RE = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;

export const metadata: Metadata = { title: 'Feed' };

type Search = Promise<Record<string, string | string[] | undefined>>;

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);

/**
 * The recommended feed (getFeed) is primed on the server — first page, first site, its bundle — so the client player
 * does not start with three serial round trips (src/player/feedPrime.ts). Injected sources (`?sites=`, `?user=`)
 * keep the client path.
 */
export default async function Page({ searchParams }: { searchParams: Search }) {
  const q = await searchParams;
  const injected = (one(q.sites) ?? '').split(',').some((x) => SITE_ID_RE.test(x.trim())) || USER_ID_RE.test(one(q.user) ?? '');
  const pinned = one(q.seed);
  const seed = pinned && /^[A-Za-z0-9_-]{1,32}$/.test(pinned) ? pinned : Math.random().toString(36).slice(2, 12);
  const start = one(q.start);
  const prime = injected ? null : await primeFeed({ seed, startSiteId: start && SITE_ID_RE.test(start) ? start : null });
  return (
    <Suspense fallback={null}>
      <FeedScreen prime={prime} />
    </Suspense>
  );
}
