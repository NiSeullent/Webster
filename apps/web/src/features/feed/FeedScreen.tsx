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
/** How long after the server made it a prime may still be used (ms); older ones re-ask the API. */
const PRIME_TTL_MS = 60_000;
/** Nonces of primes already used in this document: the router cache replays the same RSC payload on Back/Forward. */
const usedPrimes = new Set<string>();

/**
 * A prime is usable once per server render and only while fresh (A10 Q1 review): a replayed one would render a site
 * without asking the API, though it may have been made private or the viewer blocked since.
 */
function takePrime(prime: FeedPrime | null): FeedPrime | null {
  if (!prime) return null;
  if (typeof window === 'undefined') return prime; // the server render of the same request; the client takes it
  if (usedPrimes.has(prime.nonce)) return null;
  usedPrimes.add(prime.nonce);
  return Date.now() - prime.issuedAt <= PRIME_TTL_MS ? prime : null;
}

export function FeedScreen({ prime = null }: { prime?: FeedPrime | null }) {
  const params = useSearchParams();
  const key = params.toString();
  const primedKey = useRef(key);
  const taken = useRef<{ prime: FeedPrime | null } | null>(null);
  taken.current ??= { prime: takePrime(prime) };
  const usable = taken.current.prime && key === primedKey.current ? taken.current.prime : null;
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
