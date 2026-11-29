/**
 * Autosave: debounced `putSiteFile` / `deleteSiteFile` of dirty files with optimistic concurrency. Each write sends
 * the server revision the edit was based on (`base_revision`, 0 = must not exist); a 409 `revision_conflict` stops
 * autosave for that file and surfaces a conflict the user resolves ("keep mine" rebases onto the server revision,
 * "take theirs" loads the server text as an undoable transaction).
 */
import type { Studio } from './studio.js';

export interface StudioBackend {
  /** putSiteFile; resolves the new revision. Rejects with an error recognised by `isConflict` on 409. */
  putFile(path: string, content: string, baseRevision: number): Promise<{ revision: number }>;
  /** deleteSiteFile with base_revision. */
  deleteFile(path: string, baseRevision: number): Promise<void>;
  /** getSiteFile (conflict resolution). null when the file does not exist on the server. */
  getFile(path: string): Promise<{ content: string; revision: number } | null>;
}

export type AutosaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error' | 'conflict';

export interface Conflict {
  path: string;
  /** Server revision now (null = deleted on the server). */
  serverRevision: number | null;
}

export interface AutosaveState {
  status: AutosaveStatus;
  lastSavedAt: number | null;
  error: string | null;
  conflicts: Conflict[];
}

export interface AutosaveOptions {
  delayMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (h: unknown) => void;
  now?: () => number;
  isConflict?: (e: unknown) => { serverRevision: number | null } | null;
  onChange?: (s: AutosaveState) => void;
}

/** Default conflict detection for @webster/sdk ApiError (`status 409, code revision_conflict`). */
export function sdkConflict(e: unknown): { serverRevision: number | null } | null {
  const x = e as { status?: number; code?: string; details?: { current_revision?: number | null } };
  if (x && x.status === 409 && x.code === 'revision_conflict') return { serverRevision: x.details?.current_revision ?? null };
  return null;
}

export class Autosaver {
  private timer: unknown = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  private st: AutosaveState = { status: 'idle', lastSavedAt: null, error: null, conflicts: [] };
  private readonly unsub: () => void;
  private readonly delayMs: number;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (h: unknown) => void;
  private readonly now: () => number;
  private readonly isConflict: (e: unknown) => { serverRevision: number | null } | null;
  private readonly onChange: ((s: AutosaveState) => void) | undefined;
  private lastVersion: number;

  constructor(private readonly studio: Studio, private readonly backend: StudioBackend, opts: AutosaveOptions = {}) {
    this.delayMs = opts.delayMs ?? 1200;
    const g = globalThis as unknown as { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
    this.schedule = opts.schedule ?? ((fn, ms) => g.setTimeout(fn, ms));
    this.cancel = opts.cancel ?? ((h) => g.clearTimeout(h));
    this.now = opts.now ?? (() => Date.now());
    this.isConflict = opts.isConflict ?? sdkConflict;
    this.onChange = opts.onChange;
    this.lastVersion = studio.getState().version;
    this.unsub = studio.subscribe(() => {
      const v = this.studio.getState().version;
      if (v === this.lastVersion) return;
      this.lastVersion = v;
      if (this.pendingPaths().length) this.kick();
    });
  }

  get state(): AutosaveState {
    return this.st;
  }

  dispose(): void {
    this.stopped = true;
    this.unsub();
    if (this.timer !== null) this.cancel(this.timer);
  }

  /** Dirty files that are not blocked by a conflict. */
  pendingPaths(): string[] {
    const blocked = new Set(this.st.conflicts.map((c) => c.path));
    return this.studio.dirtyPaths().filter((p) => !blocked.has(p));
  }

  /** Save everything now (before saving a version, publishing or leaving). Resolves when idle. */
  async flush(): Promise<void> {
    if (this.timer !== null) {
      this.cancel(this.timer);
      this.timer = null;
    }
    await this.run();
    if (this.st.status === 'error') throw new Error(this.st.error ?? 'save failed');
  }

  /** Resolve a conflict: keep the local text (overwrite the server) or take the server version. */
  async resolve(path: string, choice: 'mine' | 'theirs'): Promise<void> {
    const server = await this.backend.getFile(path);
    if (choice === 'theirs') {
      this.studio.acceptServerFile(path, server ? server.content : null, server ? server.revision : null, 'Take server version');
    } else if (server) {
      this.studio.rebase(path, server.revision, server.content);
    } else {
      // deleted on the server: our text becomes a new file
      this.studio.markDeleted(path);
    }
    this.set({ conflicts: this.st.conflicts.filter((c) => c.path !== path) });
    if (this.pendingPaths().length) await this.flush();
    else if (!this.st.conflicts.length) this.set({ status: 'saved' });
  }

  private kick(): void {
    if (this.stopped) return;
    if (this.st.status !== 'saving' && this.st.status !== 'conflict') this.set({ status: 'pending' });
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = this.schedule(() => {
      this.timer = null;
      void this.run();
    }, this.delayMs);
  }

  private run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.saveOnce();
      } while (this.again && !this.stopped);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async saveOnce(): Promise<void> {
    const paths = this.pendingPaths();
    if (!paths.length) {
      if (this.st.status === 'pending' || this.st.status === 'saving') this.set({ status: this.st.conflicts.length ? 'conflict' : 'saved' });
      return;
    }
    this.set({ status: 'saving', error: null });
    const conflicts = [...this.st.conflicts];
    let error: string | null = null;
    for (const path of paths) {
      const state = this.studio.getState();
      const file = state.files[path];
      const base = state.saved[path];
      try {
        if (!file) {
          if (base) {
            await this.backend.deleteFile(path, base.revision);
            this.studio.markDeleted(path);
          }
          continue;
        }
        const content = file.source;
        const r = await this.backend.putFile(path, content, base?.revision ?? 0);
        this.studio.markSaved(path, r.revision, content);
      } catch (e) {
        const c = this.isConflict(e);
        if (c) {
          conflicts.push({ path, serverRevision: c.serverRevision });
          continue;
        }
        error = e instanceof Error ? e.message : String(e);
        break;
      }
    }
    if (error) this.set({ status: 'error', error, conflicts });
    else if (conflicts.length) this.set({ status: 'conflict', conflicts });
    else {
      this.set({ status: 'saved', lastSavedAt: this.now(), conflicts });
      // edits made while saving
      if (this.pendingPaths().length) this.again = true;
    }
  }

  private set(p: Partial<AutosaveState>): void {
    this.st = { ...this.st, ...p };
    this.onChange?.(this.st);
  }
}
