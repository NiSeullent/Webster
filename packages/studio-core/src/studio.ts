/**
 * The Studio editor state: one project, one AST per file, shared by Visual Mode, Code Mode, AI Mode and the Simple
 * flow. Every change is a transaction on the same file set:
 *
 * - Code Mode replaces a file's text (`setSource`) and the file is re-parsed;
 * - Visual Mode and the Simple flow apply AST edits (`edit`, using the @webster/wview-lang edit API) whose printed
 *   source becomes the file's text (node ids of untouched nodes survive, so the selection stays put);
 * - AI Mode applies a reviewed patch (`applyPatch`).
 *
 * Undo/redo restores whole file states (text + AST) across modes. The server baseline (`saved`) drives dirty
 * tracking and autosave (autosave.ts). Framework-free: subscribe() + getState() fit React's useSyncExternalStore.
 */
import type { Diagnostic } from '@webster/wir';
import { LineMap, findNode, findNodeAt, finalizeDiagnostics, nodePath, parse, type AnyNode, type EditResult, type FileKind, type FileNode, type NodeId } from '@webster/wview-lang';
import { fileKindOf, isValidFilePath, selectEntry, sortPaths } from './files.js';

export type StudioMode = 'simple' | 'visual' | 'code' | 'ai';
export type EditOrigin = 'code' | 'visual' | 'ai' | 'simple' | 'system';

export interface StudioFile {
  readonly path: string;
  readonly kind: FileKind;
  readonly source: string;
  readonly ast: FileNode;
  /** Syntax diagnostics of this file (type errors come from the analysis / preview compile). */
  readonly parseDiagnostics: readonly Diagnostic[];
}

export interface SavedFile {
  /** Server revision (site_files.revision). */
  readonly revision: number;
  /** The content the server holds at that revision. */
  readonly source: string;
}

export interface Selection {
  readonly path: string;
  readonly nodeId: NodeId;
}

export interface StudioState {
  /** Increments on every change (used as cache key by the preview / language service). */
  readonly version: number;
  readonly files: Readonly<Record<string, StudioFile>>;
  /** Paths in display order (entry first). */
  readonly paths: readonly string[];
  readonly entry: string;
  readonly activePath: string;
  readonly mode: StudioMode;
  readonly selection: Selection | null;
  /** Server baseline per path. */
  readonly saved: Readonly<Record<string, SavedFile>>;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  /** Paths whose working text differs from the server (including new and locally deleted files). */
  readonly dirty: readonly string[];
}

interface FileSnap {
  source: string;
  ast: FileNode;
}

export interface Transaction {
  readonly label: string;
  readonly origin: EditOrigin;
  readonly at: number;
  /** null = the file did not exist. */
  readonly before: Record<string, FileSnap | null>;
  readonly after: Record<string, FileSnap | null>;
  readonly selBefore: Selection | null;
  readonly selAfter: Selection | null;
}

export interface PatchFile {
  path: string;
  /** New content; null deletes the file. */
  content: string | null;
}

export interface StudioOptions {
  /** Clock for transaction coalescing (tests). */
  now?: () => number;
  /** Code edits of the same file within this window merge into one undo step. Default 800 ms. */
  coalesceMs?: number;
  /** Maximum undo depth. Default 200. */
  historyLimit?: number;
}

export class StudioError extends Error {}

function parseFile(path: string, source: string): { ast: FileNode; diagnostics: Diagnostic[] } {
  const r = parse(path, source, { fileKind: fileKindOf(path) });
  const lm = new LineMap(source);
  return { ast: r.ast, diagnostics: finalizeDiagnostics(r.diagnostics, () => lm) };
}

function makeFile(path: string, source: string, ast?: FileNode, diagnostics?: readonly Diagnostic[]): StudioFile {
  if (ast) {
    // An edited AST from the edit API is the re-parse of `source`: keep it (ids preserved).
    return { path, kind: fileKindOf(path), source, ast, parseDiagnostics: diagnostics ?? parseFile(path, source).diagnostics };
  }
  const r = parseFile(path, source);
  return { path, kind: fileKindOf(path), source, ast: r.ast, parseDiagnostics: r.diagnostics };
}

export class Studio {
  private files: Record<string, StudioFile> = {};
  private saved: Record<string, SavedFile> = {};
  private undoStack: Transaction[] = [];
  private redoStack: Transaction[] = [];
  private listeners = new Set<() => void>();
  private state: StudioState;
  private version = 0;
  private activePath = 'main.wview';
  private mode: StudioMode = 'visual';
  private selection: Selection | null = null;
  private readonly now: () => number;
  private readonly coalesceMs: number;
  private readonly historyLimit: number;
  private lastCoalesce: { path: string; at: number } | null = null;

  constructor(opts: StudioOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.coalesceMs = opts.coalesceMs ?? 800;
    this.historyLimit = opts.historyLimit ?? 200;
    this.state = this.snapshot();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------------------------------------------

  getState(): StudioState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  file(path: string): StudioFile | undefined {
    return this.files[path];
  }

  /** `{ path: source }` of the working copy. */
  sources(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [p, f] of Object.entries(this.files)) out[p] = f.source;
    return out;
  }

  entry(): string {
    return selectEntry(Object.keys(this.files));
  }

  selectedNode(): AnyNode | undefined {
    const s = this.selection;
    if (!s) return undefined;
    const f = this.files[s.path];
    return f ? findNode(f.ast, s.nodeId) : undefined;
  }

  history(): { undo: readonly Transaction[]; redo: readonly Transaction[] } {
    return { undo: this.undoStack, redo: this.redoStack };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Loading and the server baseline
  // -------------------------------------------------------------------------------------------------------------

  /** Replace the whole project with the server's files (clears history). */
  load(files: readonly { path: string; content: string; revision: number }[]): void {
    this.files = {};
    this.saved = {};
    for (const f of files) {
      this.files[f.path] = makeFile(f.path, f.content);
      this.saved[f.path] = { revision: f.revision, source: f.content };
    }
    this.undoStack = [];
    this.redoStack = [];
    this.selection = null;
    this.lastCoalesce = null;
    this.activePath = this.files[this.activePath] ? this.activePath : this.entry();
    this.emit();
  }

  /** Record that the server now holds `source` at `revision` for `path` (after a successful save). */
  markSaved(path: string, revision: number, source: string): void {
    this.saved = { ...this.saved, [path]: { revision, source } };
    this.emit(false);
  }

  /** Record a server-side deletion. */
  markDeleted(path: string): void {
    const { [path]: _, ...rest } = this.saved;
    this.saved = rest;
    this.emit(false);
  }

  /**
   * Replace a file with the server's content (conflict resolution "take theirs", or a reload). The change is an
   * undoable `system` transaction so the user can get their text back.
   */
  acceptServerFile(path: string, content: string | null, revision: number | null, label = 'Load server version'): void {
    if (content === null) {
      this.commit(label, 'system', { [path]: null });
      this.markDeleted(path);
      return;
    }
    if (this.files[path]?.source !== content) this.commit(label, 'system', { [path]: { source: content } });
    if (revision !== null) this.markSaved(path, revision, content);
  }

  /** Keep the local text but rebase it on the server's current revision ("keep mine" after a conflict). */
  rebase(path: string, revision: number, serverSource: string): void {
    this.markSaved(path, revision, serverSource);
  }

  dirtyPaths(): string[] {
    const out = new Set<string>();
    for (const [p, f] of Object.entries(this.files)) if (this.saved[p]?.source !== f.source) out.add(p);
    for (const p of Object.keys(this.saved)) if (!this.files[p]) out.add(p);
    return [...out].sort();
  }

  isDirty(): boolean {
    return this.dirtyPaths().length > 0;
  }

  // -------------------------------------------------------------------------------------------------------------
  // UI state
  // -------------------------------------------------------------------------------------------------------------

  setMode(mode: StudioMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.lastCoalesce = null;
    this.emit(false);
  }

  setActivePath(path: string): void {
    if (!this.files[path]) throw new StudioError(`no file ${path}`);
    if (this.activePath === path) return;
    this.activePath = path;
    this.lastCoalesce = null;
    this.emit(false);
  }

  select(sel: Selection | null): void {
    if (sel && !this.files[sel.path]) sel = null;
    if (sel?.path === this.selection?.path && sel?.nodeId === this.selection?.nodeId) return;
    this.selection = sel;
    this.emit(false);
  }

  /** Select the innermost node at a UTF-16 offset (Code Mode cursor → Visual selection). */
  selectAt(path: string, offset: number, kinds: readonly string[] = ['Element', 'Page']): void {
    const f = this.files[path];
    if (!f) return;
    const n = findNodeAt(f.ast, offset);
    if (!n) return;
    // walk up to an allowed kind
    const p = pathTo(f.ast, n.id);
    const target = p?.reverse().find((x) => kinds.includes(x.kind));
    this.select(target ? { path, nodeId: target.id } : null);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Editing
  // -------------------------------------------------------------------------------------------------------------

  /** Code Mode: replace the text of a file (re-parsed). Consecutive typing in one file coalesces into one undo step. */
  setSource(path: string, source: string, opts: { coalesce?: boolean; label?: string } = {}): void {
    const cur = this.files[path];
    if (cur && cur.source === source) return;
    const coalesce = opts.coalesce ?? true;
    const t = this.now();
    const last = this.undoStack[this.undoStack.length - 1];
    if (coalesce && cur && last && last.origin === 'code' && this.lastCoalesce?.path === path && t - this.lastCoalesce.at <= this.coalesceMs && Object.keys(last.after).length === 1 && last.after[path]) {
      // merge into the previous code transaction
      const file = this.applyFile(path, { source });
      last.after[path] = file ? { source: file.source, ast: file.ast } : null;
      this.redoStack = [];
      this.lastCoalesce = { path, at: t };
      this.remapSelection(path, cur);
      this.emit();
      return;
    }
    this.commit(opts.label ?? 'Edit code', 'code', { [path]: { source } });
    this.remapSelection(path, cur);
    this.lastCoalesce = coalesce ? { path, at: t } : null;
  }

  /**
   * Visual Mode / Simple flow: run an AST edit (from @webster/wview-lang) on a file. On success the printed source
   * replaces the file text and, when the edit created a node, it becomes the selection.
   */
  edit(path: string, label: string, fn: (ast: FileNode) => EditResult, origin: EditOrigin = 'visual', opts: { select?: boolean } = {}): EditResult {
    const f = this.files[path];
    if (!f) throw new StudioError(`no file ${path}`);
    const r = fn(f.ast);
    if (!r.ok) return r;
    if (r.source === f.source) return r;
    const sel = opts.select !== false && r.nodeId !== undefined ? { path, nodeId: r.nodeId } : this.selection;
    this.commit(label, origin, { [path]: { source: r.source, ast: r.ast, diagnostics: r.diagnostics } }, sel);
    return r;
  }

  /** Several AST edits as one transaction (all-or-nothing). */
  editMany(path: string, label: string, fns: readonly ((ast: FileNode) => EditResult)[], origin: EditOrigin = 'visual'): EditResult {
    const f = this.files[path];
    if (!f) throw new StudioError(`no file ${path}`);
    let ast = f.ast;
    let last: EditResult | undefined;
    for (const fn of fns) {
      const r = fn(ast);
      if (!r.ok) return r;
      ast = r.ast;
      last = r;
    }
    if (!last || last.source === f.source) return last ?? { ok: true, ast: f.ast, source: f.source, diagnostics: [] };
    this.commit(label, origin, { [path]: { source: last.source, ast: last.ast, diagnostics: last.diagnostics } });
    return last;
  }

  /** AI Mode (and drafts): apply a multi-file patch as one transaction. Paths are validated. */
  applyPatch(files: readonly PatchFile[], label: string, origin: EditOrigin = 'ai'): void {
    const changes: Record<string, { source: string } | null> = {};
    for (const f of files) {
      if (!isValidFilePath(f.path)) throw new StudioError(`invalid file path ${f.path}`);
      if (f.content === null) {
        if (this.files[f.path]) changes[f.path] = null;
      } else if (this.files[f.path]?.source !== f.content) changes[f.path] = { source: f.content };
    }
    if (Object.keys(changes).length === 0) return;
    this.commit(label, origin, changes);
    if (!this.files[this.activePath]) this.activePath = this.entry();
  }

  createFile(path: string, content: string): void {
    if (!isValidFilePath(path)) throw new StudioError(`invalid file path ${path}`);
    if (this.files[path]) throw new StudioError(`${path} exists`);
    this.commit(`Create ${path}`, 'system', { [path]: { source: content } });
    this.activePath = path;
    this.emit(false);
  }

  deleteFile(path: string): void {
    if (!this.files[path]) return;
    this.commit(`Delete ${path}`, 'system', { [path]: null });
    if (this.activePath === path) this.activePath = this.entry();
    if (this.selection?.path === path) this.selection = null;
    this.emit(false);
  }

  /** Rename = delete + create in one transaction (the autosaver saves the new path and deletes the old one). */
  renameFile(from: string, to: string): void {
    const f = this.files[from];
    if (!f) throw new StudioError(`no file ${from}`);
    if (!isValidFilePath(to)) throw new StudioError(`invalid file path ${to}`);
    if (this.files[to]) throw new StudioError(`${to} exists`);
    this.commit(`Rename ${from}`, 'system', { [from]: null, [to]: { source: f.source } });
    if (this.activePath === from) this.activePath = to;
    this.emit(false);
  }

  undo(): boolean {
    const tx = this.undoStack.pop();
    if (!tx) return false;
    for (const [p, snap] of Object.entries(tx.before)) this.restore(p, snap);
    this.redoStack.push(tx);
    this.selection = this.validSel(tx.selBefore);
    this.lastCoalesce = null;
    if (!this.files[this.activePath]) this.activePath = this.entry();
    this.emit();
    return true;
  }

  redo(): boolean {
    const tx = this.redoStack.pop();
    if (!tx) return false;
    for (const [p, snap] of Object.entries(tx.after)) this.restore(p, snap);
    this.undoStack.push(tx);
    this.selection = this.validSel(tx.selAfter);
    this.lastCoalesce = null;
    if (!this.files[this.activePath]) this.activePath = this.entry();
    this.emit();
    return true;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------------------------

  private commit(label: string, origin: EditOrigin, changes: Record<string, { source: string; ast?: FileNode; diagnostics?: readonly Diagnostic[] } | null>, selAfter?: Selection | null): void {
    const before: Record<string, FileSnap | null> = {};
    const after: Record<string, FileSnap | null> = {};
    const selBefore = this.selection;
    for (const [p, ch] of Object.entries(changes)) {
      const cur = this.files[p];
      before[p] = cur ? { source: cur.source, ast: cur.ast } : null;
      const nf = this.applyFile(p, ch);
      after[p] = nf ? { source: nf.source, ast: nf.ast } : null;
    }
    if (selAfter !== undefined) this.selection = this.validSel(selAfter);
    else this.selection = this.validSel(this.selection);
    this.undoStack.push({ label, origin, at: this.now(), before, after, selBefore, selAfter: this.selection });
    if (this.undoStack.length > this.historyLimit) this.undoStack.shift();
    this.redoStack = [];
    if (origin !== 'code') this.lastCoalesce = null;
    this.emit();
  }

  private applyFile(path: string, ch: { source: string; ast?: FileNode; diagnostics?: readonly Diagnostic[] } | null): StudioFile | null {
    if (ch === null) {
      const { [path]: _, ...rest } = this.files;
      this.files = rest;
      return null;
    }
    const f = makeFile(path, ch.source, ch.ast, ch.diagnostics);
    this.files = { ...this.files, [path]: f };
    return f;
  }

  private restore(path: string, snap: FileSnap | null): void {
    if (snap === null) {
      const { [path]: _, ...rest } = this.files;
      this.files = rest;
      return;
    }
    this.files = { ...this.files, [path]: makeFile(path, snap.source, snap.ast) };
  }

  private validSel(sel: Selection | null): Selection | null {
    if (!sel) return null;
    const f = this.files[sel.path];
    return f && findNode(f.ast, sel.nodeId) ? sel : null;
  }

  /** After a re-parse (Code Mode) node ids change: keep the selection on the node at the same source position. */
  private remapSelection(path: string, prev: StudioFile | undefined): void {
    const sel = this.selection;
    if (!sel || sel.path !== path || !prev) return;
    const old = findNode(prev.ast, sel.nodeId);
    const f = this.files[path];
    if (!old || !f) {
      this.selection = null;
      return;
    }
    const n = findNodeAt(f.ast, old.span.start);
    const chain = n ? pathTo(f.ast, n.id) : undefined;
    const target = chain?.reverse().find((x) => x.kind === old.kind);
    this.selection = target ? { path, nodeId: target.id } : null;
    this.emit(false);
  }

  private snapshot(): StudioState {
    const paths = sortPaths(Object.keys(this.files), this.entry());
    const u = this.undoStack[this.undoStack.length - 1];
    const r = this.redoStack[this.redoStack.length - 1];
    return {
      version: this.version,
      files: this.files,
      paths,
      entry: this.entry(),
      activePath: this.activePath,
      mode: this.mode,
      selection: this.selection,
      saved: this.saved,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: u?.label ?? null,
      redoLabel: r?.label ?? null,
      dirty: this.dirtyPaths(),
    };
  }

  private emit(contentChanged = true): void {
    if (contentChanged) this.version++;
    this.state = this.snapshot();
    for (const l of [...this.listeners]) l();
  }
}

/** Root-to-node chain (inclusive). */
export function pathTo(ast: FileNode, id: NodeId): AnyNode[] | undefined {
  return nodePath(ast, id);
}
