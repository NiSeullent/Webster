/**
 * Project-level API: `analyzeProject` (diagnostics + semantic index + unvalidated WIR) and `compileProject`
 * (validated WIR + deterministic `.wvb` bundle + manifest + stats).
 */
import { isSystemComponent } from '@webster/components';
import {
  BundleError,
  COMPILER_LIMITS,
  WIR_LIMITS,
  buildManifest,
  canonicalBytes,
  computeSourceHash,
  encodeBundle,
  validateWir,
  type BundleManifest,
  type Diagnostic,
  type WirDocument,
} from '@webster/wir';
import type * as A from './ast.js';
import { Checker, type AssetBinding, type CheckOptions } from './checker.js';
import type { ResolvedDesign } from './design.js';
import { DiagnosticBag, finalizeDiagnostics } from './diagnostics.js';
import { loadProject, type Module, type SourceInput } from './project.js';
import type { LineMap } from './source.js';
import type { SemanticIndex } from './symbols.js';

export const COMPILER_NAME = '@webster/wview-lang';
export const COMPILER_VERSION = '1.0.0';
/** Language version implemented by this compiler. */
export const SUPPORTED_LANGUAGE = { major: 1, minor: 0 } as const;

export interface CompileOptions {
  /** Emit WIR source spans (`span: [file, line, col]`) on pages and render nodes. Default false. */
  spans?: boolean;
  /** Compile timeout in ms (WV5009). Default 10 000. */
  timeoutMs?: number;
  /** Override the supported language version (tests / future minors). */
  languageVersion?: { major: number; minor: number };
  /** WIR version to produce; only `1.0` is supported (WV6006). */
  wirVersion?: string;
  /** gzip level for the bundle (default 9). */
  level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  /** Clock (ms) used for the deadline; defaults to Date.now. */
  now?: () => number;
  /** Test hooks for WV6004 / WV6005 (no deprecations or later-minor features exist in 1.0). */
  deprecations?: CheckOptions['deprecations'];
  featureVersions?: CheckOptions['featureVersions'];
}

export interface ProjectInput {
  /** Project files by project-relative path (`/` separators). Values are text or UTF-8 bytes. */
  files: Record<string, SourceInput>;
  /** Entry `.wview` file. */
  entry: string;
  /** Uploaded assets by path. When given, every `asset("…")` must be listed (WV4303). */
  assets?: Record<string, AssetBinding>;
  options?: CompileOptions;
}

export interface CompileInput extends ProjectInput {
  /** `sit_…` id written to the manifest (server builds). */
  siteId?: string;
  /** `bld_…` id written to the manifest (server builds). */
  buildId?: string;
  minRuntime?: string;
}

export interface ModuleInfo {
  path: string;
  kind: A.FileKind;
  ast: A.FileNode;
  source: string;
  lineMap: LineMap;
  isStdlib: boolean;
}

export interface Analysis {
  /** True when there are no error diagnostics. */
  ok: boolean;
  diagnostics: Diagnostic[];
  /** Generated WIR (not yet validated); absent when analysis failed early. */
  wir?: WirDocument;
  modules: Map<string, ModuleInfo>;
  entry?: string;
  index: SemanticIndex;
  design?: ResolvedDesign;
  forms: string[];
  sources: { path: string; content: string }[];
  stats: CompileStats;
}

export interface CompileStats {
  durationMs: number;
  sourceBytes: number;
  fileCount: number;
  nodeCount: number;
  pageCount: number;
  componentCount: number;
  assetCount: number;
  wirBytes: number;
  bundleBytes: number;
}

export interface CompileResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  wir?: WirDocument;
  bundle?: Uint8Array;
  manifest?: BundleManifest;
  stats: CompileStats;
}

/** Structural limits after which analysis stops (WV5002 files, WV5003 nesting, WV5004 AST nodes). */
const STRUCTURAL_LIMIT_CODES = new Set(['WV5002', 'WV5003', 'WV5004']);

function nowMs(): number {
  const p = (globalThis as { performance?: { now(): number } }).performance;
  return p ? p.now() : Date.now();
}

/** Analyse a project: parse, resolve, type-check and generate WIR. Never throws. */
export function analyzeProject(input: ProjectInput): Analysis {
  const t0 = nowMs();
  const opts = input.options ?? {};
  const diags = new DiagnosticBag();
  const clock = opts.now ?? (() => Date.now());
  const deadline = clock() + (opts.timeoutMs ?? COMPILER_LIMITS.compileTimeoutMs);
  const project = loadProject(input.files, input.entry, diags, opts.languageVersion ? { languageVersion: opts.languageVersion } : {});
  if (opts.wirVersion !== undefined && !/^1\.\d+$/.test(opts.wirVersion)) {
    diags.add('WV6006', project.entry?.path ?? input.entry, { start: 0, end: 0 }, `WIR version ${opts.wirVersion} is not supported`);
  }
  const checkOpts: CheckOptions = { deadline, now: clock };
  if (input.assets) checkOpts.assets = input.assets;
  if (opts.spans) checkOpts.spans = true;
  if (opts.deprecations) checkOpts.deprecations = opts.deprecations;
  if (opts.featureVersions) checkOpts.featureVersions = opts.featureVersions;
  const checker = new Checker(project, diags, checkOpts);
  let res;
  try {
    // A project over the structural limits (file count, AST depth, AST size) is not analysed further: the checker's
    // passes recurse over the tree, and the limit diagnostics are the answer (language.md §13; A10 ADR-0834).
    if (diags.items.some((d) => STRUCTURAL_LIMIT_CODES.has(d.code))) res = undefined;
    else res = checker.run();
  } catch (e) {
    diags.add('WV0001', project.entry?.path ?? input.entry, { start: 0, end: 0 }, `internal compiler error: ${e instanceof Error ? e.message : String(e)}`);
    res = undefined;
  }
  const modules = new Map<string, ModuleInfo>();
  for (const m of project.modules) modules.set(m.path, moduleInfo(m));
  const diagnostics = finalizeDiagnostics(diags.items, (f) => modules.get(f)?.lineMap ?? project.byPath.get(f)?.lineMap);
  const ok = !diagnostics.some((d) => d.severity === 'error');
  const userMods = project.modules.filter((m) => !m.isStdlib);
  const stats: CompileStats = {
    durationMs: 0,
    sourceBytes: userMods.reduce((n, m) => n + m.bytes, 0),
    fileCount: userMods.length,
    nodeCount: res?.stats.nodeCount ?? 0,
    pageCount: res?.stats.pageCount ?? 0,
    componentCount: res?.stats.componentCount ?? 0,
    assetCount: res?.stats.assetCount ?? 0,
    wirBytes: 0,
    bundleBytes: 0,
  };
  stats.durationMs = Math.round((nowMs() - t0) * 1000) / 1000;
  const out: Analysis = {
    ok,
    diagnostics,
    modules,
    index: res?.index ?? { symbols: [], refs: [], scopes: [], args: [], hovers: [] },
    forms: res?.forms ?? [],
    sources: res?.sources ?? [],
    stats,
  };
  if (res?.wir) out.wir = res.wir;
  if (project.entry) out.entry = project.entry.path;
  if (res?.design) out.design = res.design;
  return out;
}

function moduleInfo(m: Module): ModuleInfo {
  return { path: m.path, kind: m.kind, ast: m.ast, source: m.source, lineMap: m.lineMap, isStdlib: m.isStdlib };
}

const LIMIT_PATTERNS = /too many|nesting deeper|depth|limit|exceeds|longer than|more than/i;

/** Compile a project to validated WIR and a `.wvb` bundle. Never throws. */
export function compileProject(input: CompileInput): CompileResult {
  const t0 = nowMs();
  let a: Analysis;
  try {
    a = analyzeProject(input);
  } catch (e) {
    // Last line of the "never throws" contract (A10 fuzzing, ADR-0834): a crash anywhere in loading, lexing or
    // parsing becomes an internal-error diagnostic instead of an exception.
    const zero = { start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 1, offset: 0 } };
    const stats: CompileStats = { durationMs: Math.round((nowMs() - t0) * 1000) / 1000, sourceBytes: 0, fileCount: 0, nodeCount: 0,
      pageCount: 0, componentCount: 0, assetCount: 0, wirBytes: 0, bundleBytes: 0 };
    const message = `internal compiler error: ${e instanceof Error ? e.message : String(e)}`;
    return { ok: false, diagnostics: [{ code: 'WV0001', severity: 'error', message, file: input.entry, range: zero }], stats };
  }
  const diagnostics = [...a.diagnostics];
  const stats = { ...a.stats };
  const fail = (): CompileResult => {
    stats.durationMs = Math.round((nowMs() - t0) * 1000) / 1000;
    return { ok: false, diagnostics: sortDiags(diagnostics), stats, ...(a.wir ? { wir: a.wir } : {}) };
  };
  const zero = { start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 1, offset: 0 } };
  if (!a.ok || !a.wir) return fail();
  const wir = a.wir;
  const v = validateWir(wir, { isSystemComponent, maxErrors: 20 });
  if (!v.ok) {
    const limit = v.errors.filter((e) => LIMIT_PATTERNS.test(e.message));
    if (limit.length) {
      for (const e of limit) diagnostics.push({ code: 'WV5010', severity: 'error', message: `generated WIR exceeds WIR limits: ${e.message} (at ${e.path})`, file: a.entry ?? '', range: zero });
    } else {
      for (const e of v.errors.slice(0, 5)) diagnostics.push({ code: 'WV0001', severity: 'error', message: `internal compiler error: generated WIR failed validation at ${e.path}: ${e.message}`, file: a.entry ?? '', range: zero });
    }
    return fail();
  }
  const wirBytes = canonicalBytes(wir).length;
  stats.wirBytes = wirBytes;
  if (wirBytes > WIR_LIMITS.maxUncompressedBytes) {
    diagnostics.push({ code: 'WV5010', severity: 'error', message: `generated WIR exceeds 16 MiB (${wirBytes} bytes)`, file: a.entry ?? '', range: zero });
    return fail();
  }
  // wir.md §9.4: over **all** project source files handed in, reachable or not, so that manifest.sourceHash equals
  // site_versions/site_builds.source_hash (the server's compile cache key, compile.SourceHash) — ADR-0844.
  const { sourceHash, sourceBytes } = computeSourceHash(Object.entries(input.files).map(([path, content]) => ({ path, content })));
  const encOpts: Parameters<typeof encodeBundle>[1] = {
    compiler: { name: COMPILER_NAME, version: COMPILER_VERSION },
    sourceHash,
    sourceBytes,
    validate: { isSystemComponent },
    ...(input.siteId !== undefined ? { siteId: input.siteId } : {}),
    ...(input.buildId !== undefined ? { buildId: input.buildId } : {}),
    ...(input.minRuntime !== undefined ? { minRuntime: input.minRuntime } : {}),
    ...(input.options?.level !== undefined ? { level: input.options.level } : {}),
  };
  let bundle: Uint8Array;
  try {
    bundle = encodeBundle(wir, encOpts);
  } catch (e) {
    if (e instanceof BundleError && (e.code === 'too_large' || e.code === 'too_large_uncompressed')) {
      const m = /(\d+) bytes/.exec(e.message);
      diagnostics.push({
        code: e.code === 'too_large' ? 'WV5007' : 'WV5010',
        severity: 'error',
        message: e.code === 'too_large' ? `bundle is ${m?.[1] ?? '?'} bytes; the limit is 2 MiB` : `generated WIR exceeds 16 MiB`,
        file: a.entry ?? '',
        range: zero,
      });
    } else {
      diagnostics.push({ code: 'WV0001', severity: 'error', message: `internal compiler error: ${e instanceof Error ? e.message : String(e)}`, file: a.entry ?? '', range: zero });
    }
    return fail();
  }
  const manifest = buildManifest(wir, encOpts);
  stats.bundleBytes = bundle.length;
  stats.sourceBytes = sourceBytes;
  stats.durationMs = Math.round((nowMs() - t0) * 1000) / 1000;
  return { ok: true, diagnostics: sortDiags(diagnostics), wir, bundle, manifest, stats };
}

function sortDiags(d: Diagnostic[]): Diagnostic[] {
  return [...d].sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.range.start.offset - b.range.start.offset || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)));
}

export type { AssetBinding };
