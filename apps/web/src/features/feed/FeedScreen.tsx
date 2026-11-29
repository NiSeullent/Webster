'use client';
import { useSearchParams } from 'next/navigation';
import { useMemo } from 'react';
import { FeedPlayer } from '@/player/FeedPlayer';
import { feedSourceFromQuery } from '@/player/feedSource';
import s from './feed.module.css';

/**
 * Feed: the Feed Mode player fills the area between the header and the tab bar (rail / sidebar on larger screens).
 * Source: getFeed (cursor + session seed); `?start=<siteId>` comes from "Open in WEBSTER feed"; `?sites=` and
 * `?user=` inject a source (see src/player/feedSource.ts).
 */
export function FeedScreen() {
  const params = useSearchParams();
  const key = params.toString();
  const source = useMemo(() => {
    const seed = Math.random().toString(36).slice(2, 12);
    return feedSourceFromQuery(new URLSearchParams(key), seed);
  }, [key]);
  return (
    <div className={s.feed}>
      <h1 className={s.vh}>Feed</h1>
      <FeedPlayer key={key} source={source} />
    </div>
  );
}
