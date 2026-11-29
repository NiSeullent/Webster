import { describe, expect, it } from 'vitest';
import { Autosaver, DraftKeeper, Studio, applyDraft, buildFromTemplate, memoryDraftStore, recoverableDraft, setSiteString, type StudioBackend } from '../src/index.js';

class FakeServer implements StudioBackend {
  files = new Map<string, { content: string; revision: number }>();
  calls: string[] = [];
  failNext: Error | null = null;
  put(path: string, content: string): void {
    const cur = this.files.get(path);
    this.files.set(path, { content, revision: (cur?.revision ?? 0) + 1 });
  }
  async putFile(path: string, content: string, base: number): Promise<{ revision: number }> {
    this.calls.push(`put ${path}@${base}`);
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    const cur = this.files.get(path);
    if ((base === 0 && cur) || (base > 0 && cur?.revision !== base)) {
      throw Object.assign(new Error('The file changed since you loaded it.'), { status: 409, code: 'revision_conflict', details: { path, current_revision: cur?.revision ?? null } });
    }
    this.put(path, content);
    return { revision: this.files.get(path)!.revision };
  }
  async deleteFile(path: string, base: number): Promise<void> {
    this.calls.push(`delete ${path}@${base}`);
    const cur = this.files.get(path);
    if (cur?.revision !== base) throw Object.assign(new Error('conflict'), { status: 409, code: 'revision_conflict', details: { current_revision: cur?.revision ?? null } });
    this.files.delete(path);
  }
  async getFile(path: string) {
    return this.files.get(path) ?? null;
  }
}

/** Manual timers: tick() runs the pending debounce. */
function timers() {
  let pending: (() => void) | null = null;
  return {
    schedule: (fn: () => void) => {
      pending = fn;
      return 1;
    },
    cancel: () => {
      pending = null;
    },
    get armed() {
      return pending !== null;
    },
    tick() {
      const f = pending;
      pending = null;
      f?.();
    },
  };
}

const flushMicro = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const server = new FakeServer();
  server.put('main.wview', buildFromTemplate('page', {}));
  const studio = new Studio();
  studio.load([{ path: 'main.wview', content: server.files.get('main.wview')!.content, revision: 1 }]);
  const t = timers();
  const auto = new Autosaver(studio, server, { schedule: t.schedule, cancel: t.cancel });
  return { server, studio, t, auto };
}

describe('Autosaver', () => {
  it('debounces edits and saves with the base revision', async () => {
    const { server, studio, t, auto } = setup();
    setSiteString(studio, 'main.wview', 'title', 'A');
    setSiteString(studio, 'main.wview', 'title', 'AB');
    expect(auto.state.status).toBe('pending');
    expect(server.calls).toEqual([]);
    t.tick();
    await flushMicro();
    expect(server.calls).toEqual(['put main.wview@1']);
    expect(auto.state.status).toBe('saved');
    expect(studio.getState().saved['main.wview']!.revision).toBe(2);
    expect(studio.getState().dirty).toEqual([]);
    expect(server.files.get('main.wview')!.content).toContain('title: "AB"');
  });

  it('creates new files with base 0, deletes with the known revision, and flush() saves immediately', async () => {
    const { server, studio, auto } = setup();
    studio.createFile('cards.wcomp', 'webster 1.0\n');
    await auto.flush();
    expect(server.calls).toEqual(['put cards.wcomp@0']);
    studio.deleteFile('cards.wcomp');
    await auto.flush();
    expect(server.calls.at(-1)).toBe('delete cards.wcomp@1');
    expect(server.files.has('cards.wcomp')).toBe(false);
    expect(studio.getState().dirty).toEqual([]);
  });

  it('detects a conflict (someone else saved) and resolves it with "keep mine"', async () => {
    const { server, studio, auto } = setup();
    server.put('main.wview', server.files.get('main.wview')!.content + '// other tab\n'); // revision 2 elsewhere
    setSiteString(studio, 'main.wview', 'title', 'Mine');
    await auto.flush();
    expect(auto.state.status).toBe('conflict');
    expect(auto.state.conflicts).toEqual([{ path: 'main.wview', serverRevision: 2 }]);
    expect(studio.getState().dirty).toEqual(['main.wview']);
    // further edits do not retry the conflicting file
    setSiteString(studio, 'main.wview', 'title', 'Mine 2');
    await auto.flush();
    expect(server.calls.filter((c) => c.startsWith('put')).length).toBe(1);
    await auto.resolve('main.wview', 'mine');
    expect(server.calls.at(-1)).toBe('put main.wview@2');
    expect(server.files.get('main.wview')!.content).toContain('title: "Mine 2"');
    expect(auto.state.status).toBe('saved');
    expect(auto.state.conflicts).toEqual([]);
  });

  it('"take theirs" loads the server text as an undoable transaction', async () => {
    const { server, studio, auto } = setup();
    server.put('main.wview', server.files.get('main.wview')!.content.replace('title: "My page"', 'title: "Theirs"'));
    setSiteString(studio, 'main.wview', 'title', 'Mine');
    await auto.flush();
    await auto.resolve('main.wview', 'theirs');
    expect(studio.file('main.wview')!.source).toContain('title: "Theirs"');
    expect(studio.getState().dirty).toEqual([]);
    expect(studio.getState().undoLabel).toBe('Take server version');
    studio.undo();
    expect(studio.file('main.wview')!.source).toContain('title: "Mine"');
  });

  it('reports network errors and retries on the next edit', async () => {
    const { server, studio, auto } = setup();
    server.failNext = new Error('Network error');
    setSiteString(studio, 'main.wview', 'title', 'X');
    await expect(auto.flush()).rejects.toThrow('Network error');
    expect(auto.state.status).toBe('error');
    await auto.flush();
    expect(auto.state.status).toBe('saved');
    expect(server.files.get('main.wview')!.revision).toBe(2);
  });
});

describe('drafts', () => {
  it('keeps unsaved work in the store and offers it after a reload', () => {
    const store = memoryDraftStore();
    const studio = new Studio();
    const src = buildFromTemplate('page', {});
    studio.load([{ path: 'main.wview', content: src, revision: 1 }]);
    const keeper = new DraftKeeper(studio, store, 'sit_01');
    setSiteString(studio, 'main.wview', 'title', 'Unsaved');
    expect(store.data.size).toBe(1);
    keeper.dispose();

    // "reload": the server still has the old text
    const fresh = new Studio();
    fresh.load([{ path: 'main.wview', content: src, revision: 1 }]);
    const d = recoverableDraft(store, 'sit_01', fresh.sources());
    expect(d).not.toBeNull();
    applyDraft(fresh, d!);
    expect(fresh.file('main.wview')!.source).toContain('title: "Unsaved"');
    expect(fresh.getState().dirty).toEqual(['main.wview']);
    // saving clears it
    const k2 = new DraftKeeper(fresh, store, 'sit_01');
    fresh.markSaved('main.wview', 2, fresh.file('main.wview')!.source);
    expect(store.data.size).toBe(0);
    k2.dispose();
    expect(recoverableDraft(store, 'sit_01', fresh.sources())).toBeNull();
  });

  it('discards drafts equal to the server copy and corrupt entries', () => {
    const store = memoryDraftStore();
    store.set('webster:studio:draft:sit_x', '{not json');
    expect(recoverableDraft(store, 'sit_x', {})).toBeNull();
    expect(store.data.size).toBe(0);
    store.set('webster:studio:draft:sit_y', JSON.stringify({ siteId: 'sit_y', savedAt: 1, files: { 'main.wview': 'a' }, base: {} }));
    expect(recoverableDraft(store, 'sit_y', { 'main.wview': 'a' })).toBeNull();
  });
});
