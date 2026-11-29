/**
 * Player preferences kept on the device. `dataSaver` (viewport.md V-10.6, Viewer.dataSaver): no next-site prefetch,
 * no image prefetch; toggled from the player's More menu and persisted through the key-value store attached at
 * start-up (AsyncStorage, see persist.ts).
 */
export interface KV {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface Preference<T> {
  get(): T;
  set(v: T): void;
  subscribe(fn: () => void): () => void;
  /** Hydrates from and persists to `kv`. */
  attach(kv: KV): Promise<void>;
}

export function createPreference<T extends boolean | string | number>(key: string, initial: T): Preference<T> {
  let value = initial;
  let store: KV | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };
  return {
    get: () => value,
    set(v) {
      if (v === value) return;
      value = v;
      notify();
      void store?.setItem(key, JSON.stringify(v)).catch(() => undefined);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async attach(kv) {
      store = kv;
      try {
        const raw = await kv.getItem(key);
        if (raw === null) return;
        const v: unknown = JSON.parse(raw);
        if (typeof v === typeof initial && v !== value) {
          value = v as T;
          notify();
        }
      } catch {
        /* unreadable: keep the default */
      }
    },
  };
}

export const dataSaverPreference = createPreference<boolean>('webster:player:dataSaver', false);
