/**
 * Webster View conformance suite (language.md, wir.md, design.md).
 *
 * Layout: `cases/<group>/<name>/`
 *   - `input/`          source files (`*.wview`, `*.wcomp`, `*.wdesign`, `*.wtemplate`), sub-directories allowed
 *   - `case.json`       optional: `{ entry?, kind?: "compile" | "format", code?, description?, assets?, options? }`
 *   - `expected.wir.json`          exact canonical WIR (RFC 8785 JSON) of a successful compilation
 *   - `expected.diagnostics.json`  all diagnostics: `[{ code, severity, file, start: [line, col], end: [line, col] }]`
 *   - `expected/`       (format cases) the canonical formatting of every input file
 *
 * A negative case names its target `code`; the diagnostics MUST contain it. The runner is implementation-agnostic:
 * pass any `compile` function with the shape of `@webster/wview-lang`'s `compileProject`.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalStringify } from '@webster/wir';

export interface CaseSpec {
  entry?: string;
  kind?: 'compile' | 'format';
  /** Diagnostic code a negative case targets. */
  code?: string;
  description?: string;
  /** Asset bindings by path (passed to the compiler). */
  assets?: Record<string, Record<string, unknown>>;
  /** Compiler options. */
  options?: Record<string, unknown>;
  /**
   * Generated inputs (for limit cases): file path → `prefix + repeat×times + suffix`. In `repeat`, `{i}` is replaced
   * by the 0-based repetition index and `{r32}` by 32 pseudo-random (seeded, deterministic) letters.
   */
  synthesize?: Record<string, { prefix?: string; repeat: string; times: number; suffix?: string }>;
}

export interface ExpectedDiagnostic {
  code: string;
  severity: 'error' | 'warning' | 'info';
  file: string;
  start: [number, number];
  end: [number, number];
}

export interface ConformanceCase {
  /** `<group>/<name>` */
  name: string;
  group: string;
  dir: string;
  spec: CaseSpec;
  files: Record<string, string | Uint8Array>;
  expectedWir?: string;
  expectedDiagnostics?: ExpectedDiagnostic[];
  expectedFormat?: Record<string, string>;
}

export interface CompileInputLike {
  files: Record<string, string | Uint8Array>;
  entry: string;
  assets?: Record<string, Record<string, unknown>>;
  options?: Record<string, unknown>;
}

export interface DiagnosticLike {
  code: string;
  severity: 'error' | 'warning' | 'info';
  file: string;
  range: { start: { line: number; col: number }; end: { line: number; col: number } };
  message?: string;
}

export interface CompileOutputLike {
  ok: boolean;
  diagnostics: DiagnosticLike[];
  wir?: unknown;
}

export interface Implementation {
  compile: (input: CompileInputLike) => CompileOutputLike;
  /** Formatter (`wv fmt`); format cases are skipped when absent. */
  format?: (source: string, path: string) => { ok: boolean; text: string };
}

export interface CaseResult {
  name: string;
  pass: boolean;
  skipped?: boolean;
  failures: string[];
  diagnostics?: ExpectedDiagnostic[];
  wir?: string;
  formatted?: Record<string, string>;
}

export const DEFAULT_CASES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'cases');

function readTree(dir: string, base = dir, out: Record<string, string> = {}): Record<string, string> {
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) readTree(p, base, out);
    else out[relative(base, p).split('\\').join('/')] = readFileSync(p, 'utf8');
  }
  return out;
}

function synthesize(g: { prefix?: string; repeat: string; times: number; suffix?: string }): string {
  let seed = 0x2545f491;
  const rnd = (): string => {
    let out = '';
    for (let k = 0; k < 32; k++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      out += 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'[(seed >>> 16) % 52];
    }
    return out;
  };
  const parts: string[] = [g.prefix ?? ''];
  for (let i = 0; i < g.times; i++) parts.push(g.repeat.replace(/\{i\}/g, String(i)).replace(/\{r32\}/g, rnd));
  parts.push(g.suffix ?? '');
  return parts.join('');
}

/** Load all cases (sorted by name). */
export function loadCases(dir: string = DEFAULT_CASES_DIR): ConformanceCase[] {
  const out: ConformanceCase[] = [];
  for (const group of readdirSync(dir).sort()) {
    const gdir = join(dir, group);
    if (!statSync(gdir).isDirectory()) continue;
    for (const name of readdirSync(gdir).sort()) {
      const cdir = join(gdir, name);
      if (!statSync(cdir).isDirectory()) continue;
      // A case is a directory with input/ or a case.json (fully synthesized cases have no input files; git keeps no empty dirs).
      if (!existsSync(join(cdir, 'input')) && !existsSync(join(cdir, 'case.json'))) continue;
      const spec: CaseSpec = existsSync(join(cdir, 'case.json')) ? JSON.parse(readFileSync(join(cdir, 'case.json'), 'utf8')) : {};
      const files: Record<string, string | Uint8Array> = {};
      for (const [p, t] of Object.entries(existsSync(join(cdir, 'input')) ? readTree(join(cdir, 'input')) : {})) {
        if (p.endsWith('.b64')) files[p.slice(0, -4)] = Uint8Array.from(Buffer.from(t.trim(), 'base64'));
        else files[p] = t;
      }
      for (const [p, g] of Object.entries(spec.synthesize ?? {})) files[p] = synthesize(g);
      const c: ConformanceCase = { name: `${group}/${name}`, group, dir: cdir, spec, files };
      if (existsSync(join(cdir, 'expected.wir.json'))) c.expectedWir = readFileSync(join(cdir, 'expected.wir.json'), 'utf8').trim();
      if (existsSync(join(cdir, 'expected.diagnostics.json'))) c.expectedDiagnostics = JSON.parse(readFileSync(join(cdir, 'expected.diagnostics.json'), 'utf8'));
      if (existsSync(join(cdir, 'expected'))) c.expectedFormat = readTree(join(cdir, 'expected'));
      out.push(c);
    }
  }
  return out;
}

export function toExpected(d: DiagnosticLike): ExpectedDiagnostic {
  return { code: d.code, severity: d.severity, file: d.file, start: [d.range.start.line, d.range.start.col], end: [d.range.end.line, d.range.end.col] };
}

function diagKey(d: ExpectedDiagnostic): string {
  return `${d.code} ${d.severity} ${d.file}:${d.start[0]}:${d.start[1]}-${d.end[0]}:${d.end[1]}`;
}

/** Run one case. */
export function runCase(c: ConformanceCase, impl: Implementation): CaseResult {
  const failures: string[] = [];
  if (c.spec.kind === 'format') {
    if (!impl.format) return { name: c.name, pass: true, skipped: true, failures };
    const formatted: Record<string, string> = {};
    for (const [path, src] of Object.entries(c.files)) {
      if (typeof src !== 'string') continue;
      const r = impl.format(src, path);
      formatted[path] = r.text;
      if (!r.ok) failures.push(`${path}: formatter reported syntax errors`);
      const again = impl.format(r.text, path);
      if (again.text !== r.text) failures.push(`${path}: formatting is not idempotent`);
      const exp = c.expectedFormat?.[path];
      if (exp === undefined) failures.push(`${path}: no expected/ output`);
      else if (exp !== r.text) failures.push(`${path}: formatted output differs from expected/${path}`);
    }
    return { name: c.name, pass: failures.length === 0, failures, formatted };
  }
  const input: CompileInputLike = { files: c.files, entry: c.spec.entry ?? 'main.wview' };
  if (c.spec.assets) input.assets = c.spec.assets;
  if (c.spec.options) input.options = c.spec.options;
  let out: CompileOutputLike;
  try {
    out = impl.compile(input);
  } catch (e) {
    return { name: c.name, pass: false, failures: [`compiler threw: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const diags = out.diagnostics.map(toExpected);
  const wir = out.wir !== undefined && out.ok ? canonicalStringify(out.wir) : undefined;
  if (c.spec.code && !diags.some((d) => d.code === c.spec.code)) failures.push(`expected diagnostic ${c.spec.code}, got [${[...new Set(diags.map((d) => d.code))].join(', ')}]`);
  if (c.expectedDiagnostics) {
    const want = c.expectedDiagnostics.map(diagKey);
    const got = diags.map(diagKey);
    const missing = want.filter((w) => !got.includes(w));
    const extra = got.filter((g) => !want.includes(g));
    if (missing.length) failures.push(`missing diagnostics: ${missing.join('; ')}`);
    if (extra.length) failures.push(`unexpected diagnostics: ${extra.join('; ')}`);
  }
  if (c.expectedWir !== undefined) {
    if (!out.ok) failures.push(`expected a successful compilation, got errors: ${diags.filter((d) => d.severity === 'error').map(diagKey).join('; ')}`);
    else if (wir !== c.expectedWir) failures.push('generated WIR differs from expected.wir.json');
  }
  if (!c.expectedWir && !c.expectedDiagnostics && !c.spec.code) failures.push('case has no expectation');
  return { name: c.name, pass: failures.length === 0, failures, diagnostics: diags, ...(wir !== undefined ? { wir } : {}) };
}

export interface ConformanceReport {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  results: CaseResult[];
}

/** Run the whole suite against an implementation. */
export function runConformance(impl: Implementation, opts: { dir?: string; filter?: (c: ConformanceCase) => boolean } = {}): ConformanceReport {
  const cases = loadCases(opts.dir).filter(opts.filter ?? (() => true));
  const results = cases.map((c) => runCase(c, impl));
  const skipped = results.filter((r) => r.skipped).length;
  const passed = results.filter((r) => r.pass && !r.skipped).length;
  return { total: results.length, passed, failed: results.length - passed - skipped, skipped, results };
}

export { canonicalStringify };
