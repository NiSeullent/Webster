/**
 * `wv` — the Webster View command line. Contracts (JSON output, exit codes, entry rule): ADR-0650.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isSystemComponent } from '@webster/components';
import { BundleError, decodeBundle, type BundleManifest, type Diagnostic, type WirDocument } from '@webster/wir';
import {
  COMPILER_NAME,
  COMPILER_VERSION,
  analyzeProject,
  compileProject,
  diagnosticCodes,
  explainDiagnostic,
  format,
  type AssetBinding,
  type CompileInput,
} from '@webster/wview-lang';
import { has, parseArgs, str, type Parsed } from './args.js';
import { EXIT, type CompileJsonOutput, type CompileStdinInput, type ExitCode, type VerifyJsonOutput } from './contract.js';
import { formatDiagnostic, hasErrors, joinPath, summarize } from './diagfmt.js';
import { expandSourceFiles, loadTarget, selectEntry, UsageError, type LoadedDir } from './project.js';
import { registerOfficialStdlib } from './stdlib.js';
import { TEMPLATES } from './templates.generated.js';

export const CLI_VERSION = '1.0.0';

/** I/O of one invocation (injectable for tests). */
export interface Io {
  out(s: string): void;
  err(s: string): void;
  readStdin(): Promise<string>;
  color: boolean;
}

export function processIo(): Io {
  return {
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    readStdin: () =>
      new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let n = 0;
        process.stdin.on('data', (c: Buffer) => {
          n += c.length;
          if (n > 64 * 1024 * 1024) {
            reject(new UsageError('stdin exceeds 64 MiB'));
            process.stdin.destroy();
            return;
          }
          chunks.push(c);
        });
        process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        process.stdin.on('error', reject);
      }),
    color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
  };
}

const USAGE = `wv ${CLI_VERSION} — Webster View command line

Usage:
  wv check [paths...] [--entry <file>] [--json]           type-check projects (default: .)
  wv fmt [paths...] [--check | --write]                    format sources (no flag: print the formatted file)
  wv fmt --stdin [--path <name.wview>]                     format stdin to stdout
  wv compile [dir] [--out <file.wvb>] [--json]             compile a project to a .wvb bundle
  wv compile --stdin-json --out <file.wvb> --json          compile {files, entry?, assets?, siteId?, buildId?} from stdin
        [--entry <file>] [--assets <bindings.json>] [--site-id <sit_…>] [--build-id <bld_…>] [--spans]
  wv bundle verify <file.wvb> [--content-hash <hex>] [--site-id <id>] [--build-id <id>] [--json]
  wv bundle inspect <file.wvb> [--wir] [--json]
  wv init <dir> [--template <name>] [--force]              new project from a starter (blank, profile, portfolio,
                                                           business, story, and the official templates: shop, cafe, …)
  wv init --list                                           list the starters
  wv explain <code> [--json]                               explain a diagnostic code (e.g. WV4101)
  wv version [--json]

Exit codes: 0 ok, 1 diagnostics with errors (or verification failed), 2 usage, 3 internal error.
`;

export async function main(argv: readonly string[], io: Io = processIo()): Promise<ExitCode> {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        io.out(USAGE);
        return cmd === undefined ? EXIT.usage : EXIT.ok;
      case 'version':
      case '--version':
        return version(rest, io);
      case 'check':
        return check(rest, io);
      case 'fmt':
        return await fmt(rest, io);
      case 'compile':
        return await compile(rest, io);
      case 'bundle': {
        const [sub, ...args] = rest;
        if (sub === 'verify') return verify(args, io);
        if (sub === 'inspect') return inspect(args, io);
        throw new UsageError(sub ? `unknown bundle command "${sub}"` : 'missing bundle command (verify | inspect)');
      }
      case 'init':
        return init(rest, io);
      case 'explain':
        return explain(rest, io);
      default:
        throw new UsageError(`unknown command "${cmd}"`);
    }
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`wv: ${e.message}\nRun \`wv help\` for usage.\n`);
      return EXIT.usage;
    }
    io.err(`wv: internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return EXIT.internal;
  }
}

function useColor(p: Parsed, io: Io): boolean {
  if (has(p, 'no-color')) return false;
  if (has(p, 'color')) return true;
  return io.color;
}

function helpOnly(p: Parsed, io: Io): boolean {
  if (has(p, 'help')) {
    io.out(USAGE);
    return true;
  }
  return false;
}

function printDiagnostics(io: Io, ds: readonly Diagnostic[], files: Record<string, string>, root: string, color: boolean): void {
  for (const d of ds) io.err(formatDiagnostic(d, files[d.file], { color, root }) + '\n\n');
}

function exitFor(ds: readonly Diagnostic[]): ExitCode {
  if (ds.some((d) => d.code === 'WV0001')) return EXIT.internal;
  return hasErrors(ds) ? EXIT.diagnostics : EXIT.ok;
}

// ---------------------------------------------------------------------------------------------------------------
// version / explain
// ---------------------------------------------------------------------------------------------------------------

function version(argv: readonly string[], io: Io): ExitCode {
  const p = parseArgs(argv, { bool: ['json'] });
  const info = { cli: CLI_VERSION, compiler: { name: COMPILER_NAME, version: COMPILER_VERSION }, wir: '1.0', node: process.versions.node };
  if (has(p, 'json')) io.out(JSON.stringify(info) + '\n');
  else io.out(`wv ${CLI_VERSION} (${COMPILER_NAME} ${COMPILER_VERSION}, WIR 1.0, node ${process.versions.node})\n`);
  return EXIT.ok;
}

function explain(argv: readonly string[], io: Io): ExitCode {
  const p = parseArgs(argv, { bool: ['json', 'list'] });
  if (helpOnly(p, io)) return EXIT.ok;
  if (has(p, 'list')) {
    io.out(diagnosticCodes().join('\n') + '\n');
    return EXIT.ok;
  }
  const code = p.positional[0];
  if (!code || p.positional.length > 1) throw new UsageError('usage: wv explain <code>');
  const info = explainDiagnostic(code);
  if (!info) throw new UsageError(`unknown diagnostic code ${code} (see \`wv explain --list\`)`);
  if (has(p, 'json')) {
    io.out(JSON.stringify(info) + '\n');
    return EXIT.ok;
  }
  io.out(`${info.code} (${info.severity})\n  ${info.template}\n\n${info.explanation}\n\nRule: ${info.rule}\n`);
  return EXIT.ok;
}

// ---------------------------------------------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------------------------------------------

function check(argv: readonly string[], io: Io): ExitCode {
  const p = parseArgs(argv, { bool: ['json'], value: ['entry'] });
  if (helpOnly(p, io)) return EXIT.ok;
  registerOfficialStdlib();
  const targets = p.positional.length ? p.positional : ['.'];
  const entry = str(p, 'entry');
  if (entry && targets.length > 1) throw new UsageError('--entry needs exactly one project');
  const color = useColor(p, io);
  const projects: { root: string; entry: string; ok: boolean; diagnostics: Diagnostic[] }[] = [];
  let worst: ExitCode = EXIT.ok;
  for (const t of targets) {
    const proj = loadTarget(t, entry);
    const a = analyzeProject({ files: proj.files, entry: proj.entry });
    projects.push({ root: proj.root, entry: proj.entry, ok: a.ok, diagnostics: a.diagnostics });
    const code = exitFor(a.diagnostics);
    if (code > worst) worst = code;
    if (!has(p, 'json')) {
      printDiagnostics(io, a.diagnostics, proj.files, proj.root, color);
      const s = summarize(a.diagnostics);
      io.out(`${joinPath(proj.root, proj.entry)}: ${a.ok ? 'ok' : 'failed'}${s ? ` (${s})` : ''}\n`);
    }
  }
  if (has(p, 'json')) io.out(JSON.stringify({ ok: worst === EXIT.ok, projects }) + '\n');
  return worst;
}

// ---------------------------------------------------------------------------------------------------------------
// fmt
// ---------------------------------------------------------------------------------------------------------------

async function fmt(argv: readonly string[], io: Io): Promise<ExitCode> {
  const p = parseArgs(argv, { bool: ['check', 'write', 'stdin'], value: ['path'] });
  if (helpOnly(p, io)) return EXIT.ok;
  if (has(p, 'check') && has(p, 'write')) throw new UsageError('--check and --write are mutually exclusive');
  const color = useColor(p, io);
  if (has(p, 'stdin')) {
    if (p.positional.length || has(p, 'check') || has(p, 'write')) throw new UsageError('--stdin takes no paths, --check or --write');
    const src = await io.readStdin();
    const path = str(p, 'path') ?? 'main.wview';
    const r = format(src, path);
    if (!r.ok) {
      printDiagnostics(io, r.diagnostics, { [path]: src }, '', color);
      return EXIT.diagnostics;
    }
    io.out(r.text);
    return EXIT.ok;
  }
  const files = expandSourceFiles(p.positional.length ? p.positional : ['.']);
  const mode = has(p, 'check') ? 'check' : has(p, 'write') ? 'write' : 'print';
  if (mode === 'print' && files.length !== 1) {
    throw new UsageError(files.length ? 'printing needs exactly one file; use --check or --write for several' : 'no source files found');
  }
  let failed = false;
  let changed = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const r = format(src, f);
    if (!r.ok) {
      failed = true;
      printDiagnostics(io, r.diagnostics.map((d) => ({ ...d, file: f })), { [f]: src }, '', color);
      continue;
    }
    if (mode === 'print') {
      io.out(r.text);
      continue;
    }
    if (!r.changed) continue;
    changed++;
    if (mode === 'check') io.out(`${f}\n`);
    else {
      writeFileSync(f, r.text);
      io.out(`formatted ${f}\n`);
    }
  }
  if (mode === 'check' && changed) {
    io.err(`${changed} file${changed === 1 ? '' : 's'} not formatted (run \`wv fmt --write\`)\n`);
    return EXIT.diagnostics;
  }
  return failed ? EXIT.diagnostics : EXIT.ok;
}

// ---------------------------------------------------------------------------------------------------------------
// compile
// ---------------------------------------------------------------------------------------------------------------

const SITE_ID_RE = /^sit_[0-9A-HJKMNP-TV-Z]{26}$/;
const BUILD_ID_RE = /^bld_[0-9A-HJKMNP-TV-Z]{26}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseAssets(v: unknown, where: string): Record<string, AssetBinding> {
  if (!isRecord(v)) throw new UsageError(`${where}: assets must be an object of path → binding`);
  const out: Record<string, AssetBinding> = {};
  for (const [path, b] of Object.entries(v)) {
    if (!isRecord(b)) throw new UsageError(`${where}: asset ${JSON.stringify(path)} must be an object`);
    out[path] = b as AssetBinding;
  }
  return out;
}

/** Parse and check the --stdin-json document. */
export function parseStdinInput(text: string): CompileStdinInput {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new UsageError(`--stdin-json: invalid JSON: ${(e as Error).message}`);
  }
  if (!isRecord(v)) throw new UsageError('--stdin-json: expected an object');
  for (const k of Object.keys(v)) {
    if (!['files', 'entry', 'assets', 'siteId', 'buildId', 'spans'].includes(k)) throw new UsageError(`--stdin-json: unknown member "${k}"`);
  }
  if (!isRecord(v.files)) throw new UsageError('--stdin-json: files must be an object of path → content');
  for (const [k, c] of Object.entries(v.files)) {
    if (typeof c !== 'string') throw new UsageError(`--stdin-json: files[${JSON.stringify(k)}] must be a string`);
  }
  if (v.entry !== undefined && typeof v.entry !== 'string') throw new UsageError('--stdin-json: entry must be a string');
  if (v.siteId !== undefined && (typeof v.siteId !== 'string' || !SITE_ID_RE.test(v.siteId))) throw new UsageError('--stdin-json: siteId must be sit_<ULID>');
  if (v.buildId !== undefined && (typeof v.buildId !== 'string' || !BUILD_ID_RE.test(v.buildId))) throw new UsageError('--stdin-json: buildId must be bld_<ULID>');
  if (v.spans !== undefined && typeof v.spans !== 'boolean') throw new UsageError('--stdin-json: spans must be a boolean');
  const out: CompileStdinInput = { files: v.files as Record<string, string> };
  if (typeof v.entry === 'string') out.entry = v.entry;
  if (v.assets !== undefined) out.assets = parseAssets(v.assets, '--stdin-json');
  if (typeof v.siteId === 'string') out.siteId = v.siteId;
  if (typeof v.buildId === 'string') out.buildId = v.buildId;
  if (typeof v.spans === 'boolean') out.spans = v.spans;
  return out;
}

function sha256File(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function compile(argv: readonly string[], io: Io): Promise<ExitCode> {
  const p = parseArgs(argv, { bool: ['json', 'stdin-json', 'spans'], value: ['out', 'entry', 'assets', 'site-id', 'build-id'] });
  if (helpOnly(p, io)) return EXIT.ok;
  const t0 = performance.now();
  const cpu0 = process.cpuUsage();
  registerOfficialStdlib();
  const json = has(p, 'json');
  const color = useColor(p, io);

  let input: CompileInput;
  let proj: LoadedDir;
  let out = str(p, 'out');
  if (has(p, 'stdin-json')) {
    if (p.positional.length) throw new UsageError('--stdin-json takes no directory');
    if (!out) throw new UsageError('--stdin-json requires --out <file.wvb>');
    const s = parseStdinInput(await io.readStdin());
    const entry = str(p, 'entry') ?? s.entry ?? selectEntry(Object.keys(s.files));
    proj = { root: '', files: s.files, entry };
    input = { files: s.files, entry };
    if (s.assets) input.assets = s.assets;
    if (s.siteId) input.siteId = s.siteId;
    if (s.buildId) input.buildId = s.buildId;
    if (s.spans) input.options = { spans: true };
  } else {
    if (p.positional.length > 1) throw new UsageError('compile takes one project directory');
    proj = loadTarget(p.positional[0] ?? '.', str(p, 'entry'));
    input = { files: proj.files, entry: proj.entry };
    out ??= join(statSync(p.positional[0] ?? '.').isDirectory() ? (p.positional[0] ?? '.') : dirname(p.positional[0]!), 'dist', 'site.wvb');
  }
  const assetsFile = str(p, 'assets');
  if (assetsFile) {
    let text: string;
    try {
      text = readFileSync(assetsFile, 'utf8');
    } catch {
      throw new UsageError(`cannot read ${assetsFile}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new UsageError(`${assetsFile}: invalid JSON: ${(e as Error).message}`);
    }
    input.assets = parseAssets(parsed, assetsFile);
  }
  const siteId = str(p, 'site-id');
  if (siteId) {
    if (!SITE_ID_RE.test(siteId)) throw new UsageError('--site-id must be sit_<ULID>');
    input.siteId = siteId;
  }
  const buildId = str(p, 'build-id');
  if (buildId) {
    if (!BUILD_ID_RE.test(buildId)) throw new UsageError('--build-id must be bld_<ULID>');
    input.buildId = buildId;
  }
  if (has(p, 'spans')) input.options = { ...input.options, spans: true };

  const r = compileProject(input);
  const diagnostics = [...r.diagnostics];
  let bundle: CompileJsonOutput['bundle'];
  let ok = r.ok;
  if (r.ok && r.bundle && r.manifest) {
    try {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, r.bundle);
      bundle = { path: out, bytes: r.bundle.length, sha256: sha256File(r.bundle), contentHash: r.manifest.contentHash };
    } catch (e) {
      ok = false;
      const zero = { start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 1, offset: 0 } };
      diagnostics.push({ code: 'WV0001', severity: 'error', message: `internal compiler error: cannot write ${out}: ${(e as Error).message}`, file: '', range: zero });
    }
  }
  const cpu = process.cpuUsage(cpu0);
  const res: CompileJsonOutput = {
    ok,
    diagnostics,
    compiler: { name: COMPILER_NAME, version: COMPILER_VERSION },
    entry: input.entry,
    stats: {
      durationMs: Math.round((performance.now() - t0) * 1000) / 1000,
      cpuMs: Math.round((cpu.user + cpu.system) / 1000),
      peakRssBytes: process.resourceUsage().maxRSS * 1024,
      wirBytes: r.stats.wirBytes,
      bundleBytes: r.stats.bundleBytes,
      nodeCount: r.stats.nodeCount,
      pageCount: r.stats.pageCount,
      componentCount: r.stats.componentCount,
      assetCount: r.stats.assetCount,
      fileCount: r.stats.fileCount,
      sourceBytes: r.stats.sourceBytes,
    },
  };
  if (ok && bundle && r.manifest) {
    res.bundle = bundle;
    res.manifest = r.manifest;
  }
  const code = ok ? EXIT.ok : exitFor(diagnostics) === EXIT.ok ? EXIT.internal : exitFor(diagnostics);
  if (json) {
    io.out(JSON.stringify(res) + '\n');
    return code;
  }
  printDiagnostics(io, diagnostics, proj.files, proj.root, color);
  const s = summarize(diagnostics);
  if (ok && bundle) {
    io.out(`compiled ${joinPath(proj.root, proj.entry)} → ${out} (${r.stats.pageCount} page${r.stats.pageCount === 1 ? '' : 's'}, ${bundle.bytes} bytes${s ? `, ${s}` : ''})\n`);
  } else {
    io.out(`compile failed: ${joinPath(proj.root, proj.entry)}${s ? ` (${s})` : ''}\n`);
  }
  return code;
}

// ---------------------------------------------------------------------------------------------------------------
// bundle verify / inspect
// ---------------------------------------------------------------------------------------------------------------

function readBundle(path: string | undefined): Uint8Array {
  if (!path) throw new UsageError('missing bundle file');
  try {
    return new Uint8Array(readFileSync(path));
  } catch {
    throw new UsageError(`cannot read ${path}`);
  }
}

function verify(argv: readonly string[], io: Io): ExitCode {
  const p = parseArgs(argv, { bool: ['json'], value: ['content-hash', 'site-id', 'build-id'] });
  if (helpOnly(p, io)) return EXIT.ok;
  if (p.positional.length !== 1) throw new UsageError('usage: wv bundle verify <file.wvb>');
  const bytes = readBundle(p.positional[0]);
  const res: VerifyJsonOutput = { ok: false, bytes: bytes.length, sha256: sha256File(bytes) };
  try {
    const opts: Parameters<typeof decodeBundle>[1] = { validate: { isSystemComponent } };
    const ch = str(p, 'content-hash');
    const sid = str(p, 'site-id');
    const bid = str(p, 'build-id');
    if (ch) opts.expectContentHash = ch;
    if (sid) opts.expectSiteId = sid;
    if (bid) opts.expectBuildId = bid;
    const d = decodeBundle(bytes, opts);
    res.ok = true;
    res.manifest = d.manifest;
  } catch (e) {
    if (!(e instanceof BundleError)) throw e;
    res.error = { code: e.code, message: e.message };
  }
  if (has(p, 'json')) io.out(JSON.stringify(res) + '\n');
  else if (res.ok) io.out(`ok: ${p.positional[0]} (${res.bytes} bytes, contentHash ${res.manifest!.contentHash})\n`);
  else io.err(`invalid bundle ${p.positional[0]}: ${res.error!.message}\n`);
  return res.ok ? EXIT.ok : EXIT.diagnostics;
}

function pageRows(wir: WirDocument): { id: string; title: string; slug: string; hidden: boolean }[] {
  return wir.pages.map((pg) => ({ id: pg.id, title: pg.title, slug: pg.slug, hidden: pg.options?.hidden === true }));
}

function inspect(argv: readonly string[], io: Io): ExitCode {
  const p = parseArgs(argv, { bool: ['json', 'wir'] });
  if (helpOnly(p, io)) return EXIT.ok;
  if (p.positional.length !== 1) throw new UsageError('usage: wv bundle inspect <file.wvb>');
  const bytes = readBundle(p.positional[0]);
  let manifest: BundleManifest;
  let wir: WirDocument;
  try {
    const d = decodeBundle(bytes, { validate: { isSystemComponent } });
    manifest = d.manifest;
    wir = d.wir;
  } catch (e) {
    if (!(e instanceof BundleError)) throw e;
    if (has(p, 'json')) io.out(JSON.stringify({ ok: false, error: { code: e.code, message: e.message } }) + '\n');
    else io.err(`invalid bundle ${p.positional[0]}: ${e.message}\n`);
    return EXIT.diagnostics;
  }
  const pages = pageRows(wir);
  if (has(p, 'json')) {
    io.out(JSON.stringify({ ok: true, bytes: bytes.length, sha256: sha256File(bytes), manifest, site: wir.site, pages, ...(has(p, 'wir') ? { wir } : {}) }) + '\n');
    return EXIT.ok;
  }
  if (has(p, 'wir')) {
    io.out(JSON.stringify(wir, null, 2) + '\n');
    return EXIT.ok;
  }
  const lines = [
    `bundle      ${p.positional[0]} (${bytes.length} bytes, sha256 ${sha256File(bytes)})`,
    `site        ${wir.site.title} (${wir.site.kind}${manifest.siteId ? `, ${manifest.siteId}` : ''})`,
    `compiler    ${manifest.compiler.name} ${manifest.compiler.version}, WIR ${manifest.wir}${manifest.buildId ? `, build ${manifest.buildId}` : ''}`,
    `contentHash ${manifest.contentHash}`,
    `sourceHash  ${manifest.sourceHash}`,
    `sizes       wir ${manifest.sizes.wir} bytes, sources ${manifest.sizes.sources} bytes`,
    `pages       ${pages.length}`,
    ...pages.map((pg, i) => `  ${String(i + 1).padStart(2)}. ${pg.id} "${pg.title}" /${pg.slug}${pg.hidden ? ' (hidden)' : ''}`),
    `components  ${manifest.components.join(', ') || '-'}`,
    `forms       ${manifest.forms.join(', ') || '-'}`,
    `assets      ${manifest.assets.length}`,
    ...manifest.assets.map((a) => `  ${a.id} ${a.path}${a.mime ? ` ${a.mime}` : ''}${a.bytes !== undefined ? ` ${a.bytes} bytes` : ''}`),
  ];
  io.out(lines.join('\n') + '\n');
  return EXIT.ok;
}

// ---------------------------------------------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------------------------------------------

function init(argv: readonly string[], io: Io): ExitCode {
  const p = parseArgs(argv, { bool: ['force', 'list'], value: ['template'] });
  if (helpOnly(p, io)) return EXIT.ok;
  if (has(p, 'list')) {
    io.out(Object.keys(TEMPLATES).join('\n') + '\n');
    return EXIT.ok;
  }
  if (p.positional.length !== 1) throw new UsageError('usage: wv init <dir> [--template <name>]');
  const dir = p.positional[0]!;
  const name = str(p, 'template') ?? 'blank';
  const src = TEMPLATES[name];
  if (src === undefined) throw new UsageError(`unknown template "${name}" (${Object.keys(TEMPLATES).join(', ')})`);
  if (existsSync(dir)) {
    if (!statSync(dir).isDirectory()) throw new UsageError(`${dir} exists and is not a directory`);
    if (readdirSync(dir).length && !has(p, 'force')) throw new UsageError(`${dir} is not empty (use --force to write into it)`);
  }
  const main = join(dir, 'main.wview');
  if (existsSync(main) && !has(p, 'force')) throw new UsageError(`${main} exists`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(main, src);
  const gi = join(dir, '.gitignore');
  if (!existsSync(gi)) writeFileSync(gi, 'dist/\n');
  io.out(`created ${main} (template ${name})\n\nNext:\n  wv check ${dir}\n  wv compile ${dir}\n`);
  return EXIT.ok;
}
