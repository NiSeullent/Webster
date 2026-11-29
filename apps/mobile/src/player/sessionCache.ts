/**
 * Feed Mode decoded-site cache (viewport.md V-10.5, V-10.6): the back stack of feed entries with their decoded
 * sessions, at most `capacity` (8) decoded at once. The previous, current and next sites are pinned. An evicted
 * session's runtime snapshot (runtime.md §3.6) is kept by build id and handed to `create` when the site is decoded
 * again, so returning to it restores its state. After an OS memory warning the cache keeps only the pinned set until
 * `memoryRecovered()`.
 */
export interface SessionCacheOptions<E, S> {
  /** Decodes an entry (getPublicSite + bundle + runtime); null = unviewable. `snapshotFor(buildId)` → saved state. */
  create(entry: E, snapshotFor: (buildId: string) => string | null): Promise<S | null>;
  /** Build id of a session (snapshot key). */
  keyOf(s: S): string;
  snapshotOf(s: S): string | null;
  dispose(s: S): void;
  capacity?: number;
}

interface Slot<E, S> {
  entry: E;
  session: S | null;
  pending: Promise<S | null> | null;
}

export const SESSION_CACHE_SIZE = 8;
export const PINNED = 3;

export class SessionCache<E, S> {
  private readonly slots: Slot<E, S>[] = [];
  private readonly snapshots = new Map<string, string>();
  private readonly capacity: number;
  private low = false;
  pos = 0;

  constructor(private readonly opts: SessionCacheOptions<E, S>) {
    this.capacity = Math.max(PINNED, opts.capacity ?? SESSION_CACHE_SIZE);
  }

  get length(): number {
    return this.slots.length;
  }
  entryAt(i: number): E | null {
    return this.slots[i]?.entry ?? null;
  }
  sessionAt(i: number): S | null {
    return this.slots[i]?.session ?? null;
  }
  indexOf(pred: (e: E, s: S | null) => boolean): number {
    return this.slots.findIndex((sl) => pred(sl.entry, sl.session));
  }
  /** All decoded sessions, current/next/previous first. */
  sessions(): S[] {
    const order = [this.pos, this.pos + 1, this.pos - 1, ...this.slots.map((_, i) => i)];
    const out: S[] = [];
    for (const i of order) {
      const s = this.slots[i]?.session;
      if (s && !out.includes(s)) out.push(s);
    }
    return out;
  }
  liveCount(): number {
    return new Set(this.slots.map((s) => s.session).filter((s) => s !== null)).size;
  }

  push(entry: E): number {
    this.slots.push({ entry, session: null, pending: null });
    return this.slots.length - 1;
  }
  remove(i: number): void {
    const sl = this.slots[i];
    if (!sl) return;
    if (sl.session && !this.slots.some((o, j) => j !== i && o.session === sl.session)) this.opts.dispose(sl.session);
    this.slots.splice(i, 1);
    if (i < this.pos) this.pos--;
  }
  setPos(i: number): void {
    this.pos = Math.max(0, i);
  }

  /** Decodes slot `i` (or returns the decoded session), then trims the cache. */
  async load(i: number): Promise<S | null> {
    const sl = this.slots[i];
    if (!sl) return null;
    if (sl.session) return sl.session;
    if (!sl.pending) {
      sl.pending = this.opts.create(sl.entry, (k) => this.snapshots.get(k) ?? null).finally(() => {
        sl.pending = null;
      });
    }
    const s = await sl.pending;
    if (s && this.slots.includes(sl)) {
      sl.session = s;
      this.snapshots.delete(this.opts.keyOf(s));
      this.trim();
    }
    return s;
  }

  /** Evicts the decoded sessions farthest from the current position beyond the capacity; never prev/cur/next. */
  trim(): void {
    const cap = this.low ? PINNED : this.capacity;
    const pinned = new Set([this.pos - 1, this.pos, this.pos + 1]);
    const pinnedSessions = new Set([...pinned].map((i) => this.slots[i]?.session).filter((s): s is S => !!s));
    const live = this.slots.map((sl, i) => ({ sl, i })).filter(({ sl }) => sl.session !== null);
    let count = this.liveCount();
    const evictable = live.filter(({ i, sl }) => !pinned.has(i) && !pinnedSessions.has(sl.session!)).sort((a, b) => Math.abs(b.i - this.pos) - Math.abs(a.i - this.pos));
    for (const { sl } of evictable) {
      if (count <= cap) break;
      const s = sl.session!;
      const shared = this.slots.some((o) => o !== sl && o.session === s);
      sl.session = null;
      if (shared) continue;
      try {
        const snap = this.opts.snapshotOf(s);
        if (snap) this.snapshots.set(this.opts.keyOf(s), snap);
      } catch {
        /* a failed runtime has no snapshot */
      }
      this.opts.dispose(s);
      count--;
    }
  }

  /** OS memory warning (V-10.6): keep the pinned set only. */
  memoryWarning(): void {
    this.low = true;
    this.trim();
  }
  memoryRecovered(): void {
    this.low = false;
  }

  /** Bounds the back stack: drops the `n` oldest entries. */
  dropFront(n: number): void {
    for (let k = 0; k < n && this.slots.length; k++) this.remove(0);
  }

  disposeAll(): void {
    const seen = new Set<S>();
    for (const sl of this.slots) {
      if (sl.session && !seen.has(sl.session)) {
        seen.add(sl.session);
        this.opts.dispose(sl.session);
      }
      sl.session = null;
    }
  }
}
