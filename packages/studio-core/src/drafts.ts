/**
 * Local draft recovery: unsaved work is mirrored into a key-value store (localStorage on the web, AsyncStorage-like
 * stores on mobile) so a crash, a closed tab or a reload never loses edits that autosave had not written yet.
 */
import type { Studio } from './studio.js';

export interface DraftStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface Draft {
  siteId: string;
  savedAt: number;
  /** Working copy at the time (path → source); paths missing here were deleted locally. */
  files: Record<string, string>;
  /** Server revisions the draft was based on. */
  base: Record<string, number>;
}

export function draftKey(siteId: string): string {
  return `webster:studio:draft:${siteId}`;
}

export function memoryDraftStore(): DraftStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v), remove: (k) => void data.delete(k) };
}

export function readDraft(store: DraftStore, siteId: string): Draft | null {
  const raw = store.get(draftKey(siteId));
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Draft;
    if (d && d.siteId === siteId && typeof d.files === 'object') return d;
  } catch {
    /* corrupt */
  }
  store.remove(draftKey(siteId));
  return null;
}

/**
 * A draft worth offering: it differs from what the server holds now. `server` is the freshly loaded working copy.
 */
export function recoverableDraft(store: DraftStore, siteId: string, server: Readonly<Record<string, string>>): Draft | null {
  const d = readDraft(store, siteId);
  if (!d) return null;
  const paths = new Set([...Object.keys(d.files), ...Object.keys(server)]);
  for (const p of paths) {
    if (d.files[p] !== server[p]) return d;
  }
  store.remove(draftKey(siteId));
  return null;
}

/** Apply a recovered draft to the loaded project (one undoable transaction). */
export function applyDraft(studio: Studio, d: Draft): void {
  const cur = studio.sources();
  const patch = Object.entries(d.files).map(([path, content]) => ({ path, content }));
  for (const p of Object.keys(cur)) if (!(p in d.files)) patch.push({ path: p, content: null as unknown as string });
  studio.applyPatch(patch as { path: string; content: string | null }[], 'Recover unsaved draft', 'system');
}

/** Keeps the store in sync with the Studio: writes the draft while dirty, removes it when everything is saved. */
export class DraftKeeper {
  private readonly unsub: () => void;

  constructor(private readonly studio: Studio, private readonly store: DraftStore, private readonly siteId: string, private readonly now: () => number = () => Date.now()) {
    this.unsub = studio.subscribe(() => this.sync());
  }

  sync(): void {
    const s = this.studio.getState();
    try {
      if (!s.dirty.length) {
        this.store.remove(draftKey(this.siteId));
        return;
      }
      const base: Record<string, number> = {};
      for (const [p, f] of Object.entries(s.saved)) base[p] = f.revision;
      const d: Draft = { siteId: this.siteId, savedAt: this.now(), files: this.studio.sources(), base };
      this.store.set(draftKey(this.siteId), JSON.stringify(d));
    } catch {
      /* quota exceeded or storage disabled: drafts are best effort */
    }
  }

  discard(): void {
    this.store.remove(draftKey(this.siteId));
  }

  dispose(): void {
    this.unsub();
  }
}
