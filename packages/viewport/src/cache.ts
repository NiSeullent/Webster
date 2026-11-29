/**
 * LRU caches (viewport.md §10): a generic LRU with pinning, and the decoded-bundle cache
 * (8 entries keyed by buildId, current/previous/next pinned, 3 under memory pressure).
 */
import { VIEWPORT_THRESHOLDS } from '@webster/wir';

export class LruCache<K, V> {
  private readonly map = new Map<K, V>();
  private readonly pins = new Set<K>();
  private cap: number;

  constructor(
    capacity: number,
    private readonly onEvict?: (key: K, value: V) => void,
  ) {
    if (!(capacity >= 1)) throw new Error('capacity must be >= 1');
    this.cap = Math.floor(capacity);
  }

  get capacity(): number {
    return this.cap;
  }

  get size(): number {
    return this.map.size;
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  /** Returns the value and marks it most recently used. */
  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined;
    const v = this.map.get(key)!;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  /** Reads without touching recency. */
  peek(key: K): V | undefined {
    return this.map.get(key);
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    this.trim();
  }

  delete(key: K): boolean {
    this.pins.delete(key);
    return this.map.delete(key);
  }

  /** Pinned entries are never evicted (they may push the size above capacity). */
  pin(key: K): void {
    this.pins.add(key);
  }

  unpin(key: K): void {
    this.pins.delete(key);
    this.trim();
  }

  setPins(keys: Iterable<K>): void {
    this.pins.clear();
    for (const k of keys) this.pins.add(k);
    this.trim();
  }

  isPinned(key: K): boolean {
    return this.pins.has(key);
  }

  resize(capacity: number): void {
    this.cap = Math.max(1, Math.floor(capacity));
    this.trim();
  }

  /** Keys from least to most recently used. */
  keys(): K[] {
    return [...this.map.keys()];
  }

  clear(): void {
    for (const [k, v] of this.map) this.onEvict?.(k, v);
    this.map.clear();
    this.pins.clear();
  }

  private trim(): void {
    if (this.map.size <= this.cap) return;
    for (const k of [...this.map.keys()]) {
      if (this.map.size <= this.cap) break;
      if (this.pins.has(k)) continue;
      const v = this.map.get(k)!;
      this.map.delete(k);
      this.onEvict?.(k, v);
    }
  }
}

/** One decoded bundle plus the runtime snapshot that lets a returning visit restore state (V-10.5). */
export interface BundleCacheEntry<B> {
  readonly buildId: string;
  readonly siteId: string;
  readonly bundle: B;
  /** `RuntimeInstance.snapshot()` (≤ 64 KiB) or null. */
  snapshot: string | null;
}

/**
 * Decoded bundle LRU keyed by buildId (V-10.5). The current, previous and next sites are pinned.
 * Under memory pressure the cache shrinks to 3 (V-10.6).
 */
export class BundleCache<B> {
  private readonly lru: LruCache<string, BundleCacheEntry<B>>;

  constructor(
    capacity: number = VIEWPORT_THRESHOLDS.bundleCacheSize,
    onEvict?: (entry: BundleCacheEntry<B>) => void,
  ) {
    this.lru = new LruCache(capacity, (_k, v) => onEvict?.(v));
  }

  get size(): number {
    return this.lru.size;
  }

  get capacity(): number {
    return this.lru.capacity;
  }

  get(buildId: string): BundleCacheEntry<B> | undefined {
    return this.lru.get(buildId);
  }

  put(entry: BundleCacheEntry<B>): void {
    this.lru.set(entry.buildId, entry);
  }

  saveSnapshot(buildId: string, snapshot: string | null): void {
    const e = this.lru.peek(buildId);
    if (e) e.snapshot = snapshot;
  }

  /** Pins exactly the current, previous and next site builds. */
  pinWindow(current: string | null, previous: string | null, next: string | null): void {
    this.lru.setPins([current, previous, next].filter((x): x is string => x !== null));
  }

  setMemoryPressure(active: boolean): void {
    this.lru.resize(active ? 3 : VIEWPORT_THRESHOLDS.bundleCacheSize);
  }

  buildIds(): string[] {
    return this.lru.keys();
  }
}
