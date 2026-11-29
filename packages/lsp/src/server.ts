/**
 * The Webster View language server: LSP 3.17 over stdio, wrapping the @webster/wview-lang language service.
 *
 * - Workspace model: a document belongs to the project rooted at the nearest ancestor directory that contains a
 *   `main.wview` (else its own directory); the project is every source file under that root (open documents win
 *   over disk). The entry follows the CLI rule (ADR-0650 §4). One `Analysis` per project and change generation.
 * - Diagnostics are pushed (`textDocument/publishDiagnostics`) for every file of a project after each change
 *   (debounced) and cleared for files that no longer have any.
 * - Positions: LSP lines/characters are 0-based UTF-16; the language service uses UTF-16 offsets
 *   (`LineMap.lspOffset/lspPosition`); compiler diagnostics use 1-based line / code-point column.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Diagnostic } from '@webster/wir';
import {
  LineMap,
  analyzeProject,
  format,
  getCompletions,
  getDefinition,
  getDocumentSymbols,
  getHover,
  getReferences,
  getSignatureHelp,
  rename,
  type Analysis,
  type CompletionKind,
  type DocumentSymbol,
  type Location,
  type Span,
} from '@webster/wview-lang';
import { ErrorCodes, MessageReader, MessageWriter, ResponseError, type Message } from './jsonrpc.js';
import { registerOfficialStdlib } from './stdlib.js';

export interface ServerOptions {
  input: Readable;
  output: Writable;
  /** Debounce of diagnostics after a change (ms). */
  diagnosticsDelayMs?: number;
  log?: (msg: string) => void;
  onExit?: (code: number) => void;
}

const SOURCE_RE = /\.(wview|wcomp|wdesign|wtemplate)$/;
const MAX_FILES = 500;

interface Pos {
  line: number;
  character: number;
}
interface Range {
  start: Pos;
  end: Pos;
}

// LSP enums
const CompletionItemKind: Record<CompletionKind, number> = {
  keyword: 14,
  component: 7,
  property: 10,
  event: 23,
  value: 6,
  enum: 20,
  token: 21,
  function: 3,
  action: 2,
  page: 9,
  type: 22,
  module: 9,
  snippet: 15,
};
const SymbolKindNum: Record<string, number> = {
  site: 2,
  import: 2,
  page: 3,
  component: 5,
  type: 26,
  const: 14,
  state: 13,
  action: 12,
  event: 24,
  slot: 7,
  design: 5,
  template: 5,
  category: 19,
  mode: 19,
  property: 7,
  token: 14,
  param: 13,
  prop: 7,
  local: 13,
  templateParam: 13,
  dataSlot: 13,
};

function walkSources(root: string, out: string[], depth = 0): void {
  if (depth > 9 || out.length >= MAX_FILES) return;
  let ents: string[];
  try {
    ents = readdirSync(root);
  } catch {
    return;
  }
  for (const name of ents.sort()) {
    if (name.startsWith('.') || name === 'node_modules' || name === 'dist') continue;
    const p = join(root, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walkSources(p, out, depth + 1);
    else if (SOURCE_RE.test(name)) out.push(p);
  }
}

function selectEntry(paths: readonly string[]): string {
  if (paths.includes('main.wview')) return 'main.wview';
  const v = paths.filter((p) => p.endsWith('.wview'));
  return v.length === 1 ? v[0]! : 'main.wview';
}

interface Project {
  root: string;
  files: Record<string, string>; // rel path → text
  entry: string;
  analysis: Analysis;
}

export class LspServer {
  private readonly writer: MessageWriter;
  private readonly docs = new Map<string, { text: string; version: number }>(); // abs path → doc
  private roots: string[] = [];
  private initialized = false;
  private shuttingDown = false;
  private generation = 0;
  private readonly cache = new Map<string, { gen: number; project: Project }>();
  private readonly published = new Map<string, Set<string>>(); // project root → abs paths with diagnostics
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly delay: number;

  constructor(private readonly opts: ServerOptions) {
    registerOfficialStdlib();
    this.writer = new MessageWriter(opts.output);
    this.delay = opts.diagnosticsDelayMs ?? 120;
    new MessageReader(opts.input, (m) => this.dispatch(m), (e) => this.log(`protocol error: ${e.message}`));
  }

  private log(s: string): void {
    this.opts.log?.(s);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Dispatch
  // -------------------------------------------------------------------------------------------------------------

  private dispatch(m: Message): void {
    if (m.method === undefined) return; // responses to server requests are not used
    const isRequest = m.id !== undefined && m.id !== null;
    try {
      if (!this.initialized && m.method !== 'initialize' && m.method !== 'exit') {
        if (isRequest) throw new ResponseError(ErrorCodes.ServerNotInitialized, 'server not initialized');
        return;
      }
      const result = this.handle(m.method, m.params as Record<string, unknown>);
      if (isRequest) this.writer.write({ jsonrpc: '2.0', id: m.id!, result: result ?? null });
    } catch (e) {
      if (!isRequest) {
        this.log(`notification ${m.method} failed: ${(e as Error).message}`);
        return;
      }
      const err = e instanceof ResponseError ? e : new ResponseError(ErrorCodes.InternalError, (e as Error).message);
      this.writer.write({ jsonrpc: '2.0', id: m.id!, error: { code: err.code, message: err.message } });
    }
  }

  private handle(method: string, p: Record<string, unknown>): unknown {
    switch (method) {
      case 'initialize':
        return this.initialize(p);
      case 'initialized':
        return undefined;
      case 'shutdown':
        this.shuttingDown = true;
        for (const t of this.timers.values()) clearTimeout(t);
        return null;
      case 'exit':
        this.opts.onExit?.(this.shuttingDown ? 0 : 1);
        return undefined;
      case 'textDocument/didOpen': {
        const td = p.textDocument as { uri: string; text: string; version: number };
        this.docs.set(this.pathOf(td.uri), { text: td.text, version: td.version });
        this.changed(this.pathOf(td.uri));
        return undefined;
      }
      case 'textDocument/didChange': {
        const td = p.textDocument as { uri: string; version: number };
        const path = this.pathOf(td.uri);
        const doc = this.docs.get(path) ?? { text: this.readDisk(path) ?? '', version: 0 };
        for (const ch of p.contentChanges as { range?: Range; text: string }[]) {
          if (!ch.range) doc.text = ch.text;
          else {
            const lm = new LineMap(doc.text);
            const a = lm.lspOffset(ch.range.start.line, ch.range.start.character);
            const b = lm.lspOffset(ch.range.end.line, ch.range.end.character);
            doc.text = doc.text.slice(0, a) + ch.text + doc.text.slice(b);
          }
        }
        doc.version = td.version;
        this.docs.set(path, doc);
        this.changed(path);
        return undefined;
      }
      case 'textDocument/didClose': {
        const path = this.pathOf((p.textDocument as { uri: string }).uri);
        this.docs.delete(path);
        this.changed(path);
        return undefined;
      }
      case 'textDocument/didSave':
        return undefined;
      case 'workspace/didChangeWatchedFiles': {
        this.generation++;
        for (const ch of (p.changes as { uri: string }[]) ?? []) this.changed(this.pathOf(ch.uri));
        return undefined;
      }
      case 'workspace/didChangeWorkspaceFolders': {
        const ev = p.event as { added: { uri: string }[]; removed: { uri: string }[] };
        const removed = new Set(ev.removed.map((f) => this.pathOf(f.uri)));
        this.roots = [...this.roots.filter((r) => !removed.has(r)), ...ev.added.map((f) => this.pathOf(f.uri))];
        this.generation++;
        return undefined;
      }
      case 'workspace/didChangeConfiguration':
        return undefined;
      case 'textDocument/completion':
        return this.completion(p);
      case 'textDocument/hover':
        return this.hover(p);
      case 'textDocument/definition':
        return this.locations(p, 'definition');
      case 'textDocument/references':
        return this.locations(p, 'references');
      case 'textDocument/documentSymbol':
        return this.symbols(p);
      case 'textDocument/signatureHelp':
        return this.signature(p);
      case 'textDocument/rename':
        return this.rename(p);
      case 'textDocument/prepareRename':
        return null;
      case 'textDocument/formatting':
        return this.formatting(p);
      case '$/cancelRequest':
      case '$/setTrace':
        return undefined;
      default:
        if (method.startsWith('$/')) return undefined;
        throw new ResponseError(ErrorCodes.MethodNotFound, `unhandled method ${method}`);
    }
  }

  private initialize(p: Record<string, unknown>): unknown {
    this.initialized = true;
    const folders = (p.workspaceFolders as { uri: string }[] | null | undefined) ?? [];
    this.roots = folders.map((f) => this.pathOf(f.uri));
    if (!this.roots.length && typeof p.rootUri === 'string') this.roots = [this.pathOf(p.rootUri)];
    if (!this.roots.length && typeof p.rootPath === 'string') this.roots = [resolve(p.rootPath)];
    return {
      capabilities: {
        positionEncoding: 'utf-16',
        textDocumentSync: { openClose: true, change: 2, save: { includeText: false } },
        completionProvider: { triggerCharacters: ['.', '$', '(', ',', ':', ' '], resolveProvider: false },
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        documentSymbolProvider: true,
        signatureHelpProvider: { triggerCharacters: ['(', ','], retriggerCharacters: [','] },
        renameProvider: true,
        documentFormattingProvider: true,
        workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
      },
      serverInfo: { name: 'webster-view-lsp', version: '1.0.0' },
    };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Projects
  // -------------------------------------------------------------------------------------------------------------

  private pathOf(uri: string): string {
    return uri.startsWith('file:') ? fileURLToPath(uri) : resolve(uri);
  }

  private uriOf(path: string): string {
    return pathToFileURL(path).href;
  }

  private readDisk(path: string): string | undefined {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  }

  private textOf(path: string): string | undefined {
    return this.docs.get(path)?.text ?? this.readDisk(path);
  }

  /** Project root of a file: nearest ancestor with main.wview (not above the workspace root), else its directory. */
  rootOf(path: string): string {
    const ws = this.roots.find((r) => path === r || path.startsWith(r.endsWith(sep) ? r : r + sep));
    let dir = dirname(path);
    for (;;) {
      if (existsSync(join(dir, 'main.wview')) || [...this.docs.keys()].some((d) => d === join(dir, 'main.wview'))) return dir;
      if ((ws && dir === ws) || dirname(dir) === dir) break;
      dir = dirname(dir);
    }
    return dirname(path);
  }

  private project(path: string): Project {
    const root = this.rootOf(path);
    const hit = this.cache.get(root);
    if (hit && hit.gen === this.generation) return hit.project;
    const abs: string[] = [];
    walkSources(root, abs);
    for (const d of this.docs.keys()) if (SOURCE_RE.test(d) && d.startsWith(root + sep) && !abs.includes(d)) abs.push(d);
    const files: Record<string, string> = {};
    for (const a of abs) {
      const t = this.textOf(a);
      if (t !== undefined) files[relative(root, a).split(sep).join('/')] = t;
    }
    const entry = selectEntry(Object.keys(files));
    const analysis = analyzeProject({ files, entry });
    const project = { root, files, entry, analysis };
    this.cache.set(root, { gen: this.generation, project });
    return project;
  }

  private rel(project: Project, path: string): string {
    return relative(project.root, path).split(sep).join('/');
  }

  private changed(path: string): void {
    this.generation++;
    if (!SOURCE_RE.test(path)) return;
    const root = this.rootOf(path);
    const t = this.timers.get(root);
    if (t) clearTimeout(t);
    this.timers.set(
      root,
      setTimeout(() => {
        this.timers.delete(root);
        if (!this.shuttingDown) this.publish(path);
      }, this.delay),
    );
  }

  private toRange(text: string, d: Diagnostic): Range {
    const lm = new LineMap(text);
    const a = lm.offsetAt(d.range.start.line, d.range.start.col);
    const b = Math.max(a, lm.offsetAt(d.range.end.line, d.range.end.col));
    return { start: lm.lspPosition(a), end: lm.lspPosition(b) };
  }

  private spanRange(text: string, s: Span): Range {
    const lm = new LineMap(text);
    return { start: lm.lspPosition(s.start), end: lm.lspPosition(s.end) };
  }

  publish(path: string): void {
    const project = this.project(path);
    const byFile = new Map<string, unknown[]>();
    for (const rel of Object.keys(project.files)) byFile.set(rel, []);
    for (const d of project.analysis.diagnostics) {
      const rel = d.file && project.files[d.file] !== undefined ? d.file : project.entry;
      const text = project.files[rel] ?? '';
      byFile.get(rel)?.push({
        range: this.toRange(text, d),
        severity: d.severity === 'error' ? 1 : d.severity === 'warning' ? 2 : 3,
        code: d.code,
        source: 'wview',
        message: d.hint ? `${d.message}\n${d.hint}` : d.message,
      });
    }
    const before = this.published.get(project.root) ?? new Set<string>();
    const now = new Set<string>();
    for (const [rel, diags] of byFile) {
      const abs = join(project.root, rel);
      if (diags.length || before.has(abs)) this.notify('textDocument/publishDiagnostics', { uri: this.uriOf(abs), version: this.docs.get(abs)?.version, diagnostics: diags });
      if (diags.length) now.add(abs);
    }
    for (const abs of before) if (!now.has(abs) && !byFile.has(this.rel(project, abs))) this.notify('textDocument/publishDiagnostics', { uri: this.uriOf(abs), diagnostics: [] });
    this.published.set(project.root, now);
  }

  private notify(method: string, params: unknown): void {
    this.writer.write({ jsonrpc: '2.0', method, params });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Features
  // -------------------------------------------------------------------------------------------------------------

  private at(p: Record<string, unknown>): { project: Project; rel: string; text: string; offset: number } {
    const td = p.textDocument as { uri: string };
    const pos = p.position as Pos | undefined;
    const path = this.pathOf(td.uri);
    const project = this.project(path);
    const rel = this.rel(project, path);
    const text = project.files[rel];
    if (text === undefined) throw new ResponseError(ErrorCodes.InvalidParams, `not a Webster View source file: ${td.uri}`);
    const offset = pos ? new LineMap(text).lspOffset(pos.line, pos.character) : 0;
    return { project, rel, text, offset };
  }

  private completion(p: Record<string, unknown>): unknown {
    const { project, rel, offset } = this.at(p);
    const items = getCompletions(project.analysis, rel, offset);
    return {
      isIncomplete: false,
      items: items.map((i) => ({
        label: i.label,
        kind: CompletionItemKind[i.kind],
        ...(i.detail ? { detail: i.detail } : {}),
        ...(i.documentation ? { documentation: { kind: 'markdown', value: i.documentation } } : {}),
        ...(i.insertText ? { insertText: i.insertText } : {}),
        ...(i.sortText ? { sortText: i.sortText } : {}),
      })),
    };
  }

  private hover(p: Record<string, unknown>): unknown {
    const { project, rel, text, offset } = this.at(p);
    const h = getHover(project.analysis, rel, offset);
    if (!h) return null;
    return { contents: { kind: 'markdown', value: h.contents }, range: this.spanRange(text, h.span) };
  }

  private toLocation(project: Project, l: Location): unknown | null {
    const text = project.files[l.file];
    if (text === undefined) return null; // standard library (no file on disk)
    return { uri: this.uriOf(join(project.root, l.file)), range: this.spanRange(text, l.span) };
  }

  private locations(p: Record<string, unknown>, kind: 'definition' | 'references'): unknown {
    const { project, rel, offset } = this.at(p);
    const include = ((p.context as { includeDeclaration?: boolean } | undefined)?.includeDeclaration ?? true) === true;
    const locs = kind === 'definition' ? getDefinition(project.analysis, rel, offset) : getReferences(project.analysis, rel, offset, include);
    return locs.map((l) => this.toLocation(project, l)).filter((x) => x !== null);
  }

  private symbols(p: Record<string, unknown>): unknown {
    const { project, rel, text } = this.at(p);
    const conv = (s: DocumentSymbol): unknown => ({
      name: s.name || '(anonymous)',
      kind: SymbolKindNum[s.kind] ?? 13,
      ...(s.detail ? { detail: s.detail } : {}),
      range: this.spanRange(text, s.span),
      selectionRange: this.spanRange(text, s.selectionSpan),
      children: s.children.map(conv),
    });
    return getDocumentSymbols(project.analysis, rel).map(conv);
  }

  private signature(p: Record<string, unknown>): unknown {
    const { project, rel, offset } = this.at(p);
    const sh = getSignatureHelp(project.analysis, rel, offset);
    if (!sh) return null;
    return {
      activeSignature: sh.activeSignature,
      activeParameter: sh.activeParameter,
      signatures: sh.signatures.map((s) => ({
        label: s.label,
        ...(s.documentation ? { documentation: s.documentation } : {}),
        parameters: s.parameters.map((x) => ({ label: x.label, ...(x.documentation ? { documentation: x.documentation } : {}) })),
      })),
    };
  }

  private rename(p: Record<string, unknown>): unknown {
    const { project, rel, offset } = this.at(p);
    const r = rename(project.analysis, rel, offset, String(p.newName ?? ''));
    if (!r.ok) throw new ResponseError(ErrorCodes.InvalidParams, r.error);
    const changes: Record<string, unknown[]> = {};
    for (const [file, edits] of Object.entries(r.edits)) {
      const text = project.files[file];
      if (text === undefined) continue;
      changes[this.uriOf(join(project.root, file))] = edits.map((e) => ({ range: this.spanRange(text, e.span), newText: e.newText }));
    }
    return { changes };
  }

  private formatting(p: Record<string, unknown>): unknown {
    const { rel, text } = this.at(p);
    const r = format(text, rel);
    if (!r.ok || !r.changed) return [];
    const lm = new LineMap(text);
    return [{ range: { start: { line: 0, character: 0 }, end: lm.lspPosition(text.length) }, newText: r.text }];
  }
}

/** Start a server on the given streams (stdio for `wv lsp` / `webster-lsp --stdio`). */
export function startServer(opts: ServerOptions): LspServer {
  return new LspServer(opts);
}
