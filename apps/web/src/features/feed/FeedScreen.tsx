'use client';
import { useSearchParams } from 'next/navigation';
import { useMemo, useRef } from 'react';
import { FeedPlayer } from '@/player/FeedPlayer';
import type { FeedPrime } from '@/player/feedPrime';
import { feedSourceFromQuery } from '@/player/feedSource';
import s from './feed.module.css';

/**
 * Feed: the Feed Mode player fills the area between the header and the tab bar (rail / sidebar on larger screens).
 * Source: getFeed (cursor + session seed); `?start=<siteId>` comes from "Open in WEBSTER feed"; `?sites=` and
 * `?user=` inject a source (see src/player/feedSource.ts); `?seed=` pins the session seed (a reproducible order, e.g. a
 * shared "feed from here" link or tests). `prime` (server, src/player/feedPrime.ts) carries the first getFeed page,
 * the first site and its bundle for the query the page was rendered with; client-side query changes start fresh.
 */
export function FeedScreen({ prime = null }: { prime?: FeedPrime | null }) {
  const params = useSearchParams();
  const key = params.toString();
  const primedKey = useRef(key);
  const usable = prime && key === primedKey.current ? prime : null;
  const source = useMemo(() => {
    const q = new URLSearchParams(key);
    const pinned = q.get('seed');
    const seed = usable?.seed ?? (pinned && /^[A-Za-z0-9_-]{1,32}$/.test(pinned) ? pinned : Math.random().toString(36).slice(2, 12));
    return feedSourceFromQuery(q, seed, usable?.page ?? null);
  }, [key, usable]);
  return (
    <div className={s.feed}>
      <h1 className={s.vh}>Feed</h1>
      <FeedPlayer key={key} source={source} primed={usable?.first ?? null} />
    </div>
  );
}
