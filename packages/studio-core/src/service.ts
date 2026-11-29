/**
 * Language-service protocol used by Code Mode and the live preview. The handler runs inside a Web Worker on the web
 * (`@webster/studio-core/worker`) so compiling never blocks typing; the same handler runs in-process elsewhere
 * (tests, mobile). One `Analysis` per project version (README of @webster/wview-lang).
 */
import type { Diagnostic } from '@webster/wir';
import {
  analyzeProject,
  format,
  getCompletions,
  getDefinition,
  getDiagnostics,
  getDocumentSymbols,
  getHover,
  getReferences,
  getSignatureHelp,
  rename,
  type Analysis,
  type CompletionItem,
  type DocumentSymbol,
  type Hover,
  type Location,
  type RenameResult,
  type SignatureHelp,
} from '@webster/wview-lang';
import { selectEntry } from './files.js';
import { compilePreview, type PreviewResult } from './preview.js';
import { registerOfficialStdlib } from './stdlib.js';

export type LsRequestBody =
  | { op: 'update'; files: Record<string, string>; version: number }
  | { op: 'compile' }
  | { op: 'diagnostics' }
  | { op: 'hover'; file: string; offset: number }
  | { op: 'completions'; file: string; offset: number }
  | { op: 'definition'; file: string; offset: number }
  | { op: 'references'; file: string; offset: number }
  | { op: 'signature'; file: string; offset: number }
  | { op: 'rename'; file: string; offset: number; newName: string }
  | { op: 'symbols'; file: string }
  | { op: 'format'; file: string };

export type LsRequest = LsRequestBody & { id: number };

export interface LsResults {
  update: { version: number };
  compile: PreviewResult & { version: number };
  diagnostics: { version: number; diagnostics: Diagnostic[] };
  hover: Hover | null;
  completions: CompletionItem[];
  definition: Location[];
  references: Location[];
  signature: SignatureHelp | null;
  rename: RenameResult;
  symbols: DocumentSymbol[];
  format: { text: string; ok: boolean; changed: boolean; diagnostics: Diagnostic[] };
}

export type LsResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

export interface LanguageService {
  handle(req: LsRequest): LsResponse;
}

export function createLanguageService(): LanguageService {
  registerOfficialStdlib();
  let files: Record<string, string> = {};
  let version = -1;
  let analysis: Analysis | null = null;
  let compiled: (PreviewResult & { version: number }) | null = null;
  const getAnalysis = (): Analysis => {
    if (!analysis) analysis = analyzeProject({ files: { ...files }, entry: selectEntry(Object.keys(files)) });
    return analysis;
  };
  const run = (b: LsRequestBody): unknown => {
    switch (b.op) {
      case 'update':
        files = { ...b.files };
        version = b.version;
        analysis = null;
        compiled = null;
        return { version };
      case 'compile':
        if (!compiled) compiled = { ...compilePreview(files), version };
        return compiled;
      case 'diagnostics':
        return { version, diagnostics: compiled ? compiled.diagnostics : getDiagnostics(getAnalysis()) };
      case 'hover':
        return getHover(getAnalysis(), b.file, b.offset) ?? null;
      case 'completions':
        return getCompletions(getAnalysis(), b.file, b.offset);
      case 'definition':
        return getDefinition(getAnalysis(), b.file, b.offset);
      case 'references':
        return getReferences(getAnalysis(), b.file, b.offset, true);
      case 'signature':
        return getSignatureHelp(getAnalysis(), b.file, b.offset) ?? null;
      case 'rename':
        return rename(getAnalysis(), b.file, b.offset, b.newName);
      case 'symbols':
        return getDocumentSymbols(getAnalysis(), b.file);
      case 'format': {
        const src = files[b.file];
        if (src === undefined) throw new Error(`no file ${b.file}`);
        return format(src, b.file);
      }
    }
  };
  return {
    handle(req) {
      try {
        return { id: req.id, ok: true, result: run(req) };
      } catch (e) {
        return { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}

/** Minimal Worker-like transport (a real `Worker`, or an in-process adapter). */
export interface LsTransport {
  postMessage(msg: LsRequest): void;
  addEventListener(type: 'message', fn: (ev: { data: LsResponse }) => void): void;
  terminate?(): void;
}

/** Promise-based client of the protocol. */
export class LanguageClient {
  private next = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor(private readonly transport: LsTransport) {
    transport.addEventListener('message', (ev) => {
      const p = this.pending.get(ev.data.id);
      if (!p) return;
      this.pending.delete(ev.data.id);
      if (ev.data.ok) p.resolve(ev.data.result);
      else p.reject(new Error(ev.data.error));
    });
  }

  request<K extends LsRequestBody['op']>(body: Extract<LsRequestBody, { op: K }>): Promise<LsResults[K]> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.transport.postMessage({ ...body, id } as LsRequest);
    });
  }

  dispose(): void {
    this.transport.terminate?.();
    for (const p of this.pending.values()) p.reject(new Error('language service stopped'));
    this.pending.clear();
  }
}

/** In-process transport (no worker): same protocol, asynchronous delivery. */
export function inProcessTransport(service: LanguageService = createLanguageService()): LsTransport {
  const listeners: ((ev: { data: LsResponse }) => void)[] = [];
  return {
    postMessage(msg) {
      const res = service.handle(msg);
      void Promise.resolve().then(() => listeners.forEach((l) => l({ data: res })));
    },
    addEventListener(_t, fn) {
      listeners.push(fn);
    },
  };
}
