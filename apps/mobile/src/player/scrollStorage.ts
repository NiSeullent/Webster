/**
 * Persistent scroll-position storage for the native viewport (viewport.md V-9.4 "native app-state persistence"):
 * a synchronous `StorageLike` (what the viewport's restore store needs) over an asynchronous key-value store
 * (AsyncStorage). Entries live under `wv:scroll:<siteId>:<pageId>:<buildId>`; at start-up the store is hydrated and
 * entries older than 24 h are deleted. Writes go to memory at once and to the device in the background, so a
 * restarted process restores positions (V-9.5 process restoration).
 */
import type { StorageLike } from '@webster/viewport';

export interface AsyncKV {
  getAllKeys(): Promise<readonly string[]>;
  multiGet(keys: readonly string[]): Promise<readonly (readonly [string, string | null])[]>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  multiRemove(keys: readonly string[]): Promise<void>;
}

export const SCROLL_PREFIX = 'wv:scroll:';
export const SCROLL_TTL_MS = 24 * 60 * 60 * 1000;

export function createPersistentScrollStorage(kv: AsyncKV, now: () => number = Date.now): { storage: StorageLike; ready: Promise<void> } {
  const mem = new Map<string, string>();
  const touched = new Set<string>();
  const ready = (async () => {
    try {
      const keys = (await kv.getAllKeys()).filter((k) => k.startsWith(SCROLL_PREFIX));
      if (!keys.length) return;
      const stale: string[] = [];
      for (const [k, v] of await kv.multiGet(keys)) {
        if (touched.has(k) || v === null) continue;
        let savedAt = NaN;
        try {
          savedAt = (JSON.parse(v) as { savedAt?: number }).savedAt ?? NaN;
        } catch {
          /* corrupt */
        }
        if (!Number.isFinite(savedAt) || now() - savedAt > SCROLL_TTL_MS) stale.push(k);
        else mem.set(k, v);
      }
      if (stale.length) await kv.multiRemove(stale);
    } catch {
      /* storage unavailable: memory only */
    }
  })();
  const storage: StorageLike = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      touched.add(k);
      mem.set(k, v);
      void kv.setItem(k, v).catch(() => undefined);
    },
    removeItem: (k) => {
      touched.add(k);
      mem.delete(k);
      void kv.removeItem(k).catch(() => undefined);
    },
  };
  return { storage, ready };
}
