/**
 * Scroll position restoration (viewport.md §9): keys, entries, an LRU store with session persistence and
 * TTL, and the restore algorithm. Platform-neutral: persistence goes through a `StorageLike`
 * (web `sessionStorage`, native app-state persistence).
 */
import type { ScrollRestoreEntry, ScrollRestoreKey } from '@webster/wir';
import { LruCache } from './cache.js';

export const RESTORE_CAPACITY = 256;
export const RESTORE_TTL_MS = 24 * 60 * 60 * 1000;
export const RESTORE_STORAGE_PREFIX = 'wv:scroll:';
/** V-9.3: save 1 s after scrolling stops. */
export const RESTORE_IDLE_SAVE_MS = 1000;

/** `${siteId}:${pageId}:${buildId}`; buildId is `preview` in Preview Mode (V-9.1). */
export function scrollRestoreKey(siteId: string, pageId: string, buildId: string): ScrollRestoreKey {
  return `${siteId}:${pageId}:${buildId}`;
}

export function parseScrollRestoreKey(key: string): { siteId: string; pageId: string; buildId: string } | null {
  const parts = key.split(':');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) return null;
  return { siteId: parts[0]!, pageId: parts[1]!, buildId: parts[2]! };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Entry plus the scroll height at save time (needed by the ratio rule of V-9.5). */
export interface StoredScrollEntry extends ScrollRestoreEntry {
  readonly scrollHeight?: number;
}

export interface ScrollRestoreStore {
  load(key: ScrollRestoreKey): StoredScrollEntry | null;
  save(key: ScrollRestoreKey, entry: StoredScrollEntry): void;
  delete(key: ScrollRestoreKey): void;
  readonly size: number;
}

export interface ScrollRestoreStoreOptions {
  readonly now?: () => number;
  readonly storage?: StorageLike | null;
  readonly capacity?: number;
  readonly ttlMs?: number;
}

function isEntry(v: unknown): v is StoredScrollEntry {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Record<string, unknown>;
  return typeof e.scrollTop === 'number' && typeof e.ratio === 'number' && typeof e.savedAt === 'number';
}

/** In-memory LRU of 256 entries backed by session storage, 24 h TTL (V-9.4). */
export function createScrollRestoreStore(opts: ScrollRestoreStoreOptions = {}): ScrollRestoreStore {
  const now = opts.now ?? (() => Date.now());
  const ttl = opts.ttlMs ?? RESTORE_TTL_MS;
  const storage = opts.storage ?? null;
  const lru = new LruCache<string, StoredScrollEntry>(opts.capacity ?? RESTORE_CAPACITY, (key) => {
    try {
      storage?.removeItem(RESTORE_STORAGE_PREFIX + key);
    } catch {
      /* storage unavailable */
    }
  });
  const fresh = (e: StoredScrollEntry) => now() - e.savedAt <= ttl;
  return {
    load(key) {
      const hit = lru.get(key);
      if (hit) {
        if (fresh(hit)) return hit;
        lru.delete(key);
      }
      if (!storage) return null;
      try {
        const raw = storage.getItem(RESTORE_STORAGE_PREFIX + key);
        if (!raw) return null;
        const v: unknown = JSON.parse(raw);
        if (!isEntry(v) || !fresh(v)) {
          storage.removeItem(RESTORE_STORAGE_PREFIX + key);
          return null;
        }
        lru.set(key, v);
        return v;
      } catch {
        return null;
      }
    },
    save(key, entry) {
      lru.set(key, entry);
      try {
        storage?.setItem(RESTORE_STORAGE_PREFIX + key, JSON.stringify(entry));
      } catch {
        /* quota / private mode: memory only */
      }
    },
    delete(key) {
      lru.delete(key);
      try {
        storage?.removeItem(RESTORE_STORAGE_PREFIX + key);
      } catch {
        /* ignore */
      }
    },
    get size() {
      return lru.size;
    },
  };
}

export interface ScrollMeasure {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

/** Builds an entry from a measurement (V-9.2). */
export function captureScrollEntry(m: ScrollMeasure, savedAt: number, anchor?: { key: string; offset: number } | null): StoredScrollEntry {
  const range = m.scrollHeight - m.clientHeight;
  const ratio = range > 0 ? Math.min(1, Math.max(0, m.scrollTop / range)) : 0;
  const e: { -readonly [K in keyof StoredScrollEntry]: StoredScrollEntry[K] } = { scrollTop: m.scrollTop, ratio, savedAt, scrollHeight: m.scrollHeight };
  if (anchor) {
    e.anchorKey = anchor.key;
    e.anchorOffset = anchor.offset;
  }
  return e;
}

/**
 * V-9.5 restore algorithm: anchor if it resolves to a mounted node; else the ratio when the content height
 * changed by more than 10 %; else scrollTop, clamped.
 * `anchorTop(key)` returns the anchor node's offset from the content top, or null when not mounted.
 */
export function computeRestoreScrollTop(entry: StoredScrollEntry, now: ScrollMeasure, anchorTop?: (key: string) => number | null): number {
  const max = Math.max(0, now.scrollHeight - now.clientHeight);
  const clamp = (v: number) => Math.min(max, Math.max(0, v));
  if (entry.anchorKey && anchorTop) {
    const top = anchorTop(entry.anchorKey);
    if (top !== null) return clamp(top + (entry.anchorOffset ?? 0));
  }
  const saved = entry.scrollHeight;
  if (saved && saved > 0 && Math.abs(now.scrollHeight - saved) / saved > 0.1) return clamp(entry.ratio * max);
  return clamp(entry.scrollTop);
}

/** Direction rule for non-restore entries (V-5.1, V-9.5): next and jumps enter at the top, prev at the bottom. */
export function entryScrollTop(position: 'top' | 'bottom', m: ScrollMeasure): number {
  return position === 'top' ? 0 : Math.max(0, m.scrollHeight - m.clientHeight);
}
