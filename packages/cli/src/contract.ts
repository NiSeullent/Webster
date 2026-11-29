/**
 * The machine-readable contracts of `wv` (ADR-0650). These are TypeScript-side contracts and therefore camelCase
 * (ADR-0001 §3.1); the Go compile module maps `stats` to the snake_case OpenAPI `BuildStats`.
 */
import type { BundleManifest, Diagnostic } from '@webster/wir';

/** Process exit codes of every `wv` command. */
export const EXIT = {
  /** Success (warnings and infos allowed). */
  ok: 0,
  /** At least one error diagnostic (including WV5xxx limit errors), a failed verification, or `fmt --check` found unformatted files. */
  diagnostics: 1,
  /** Usage error: unknown command or flag, missing argument, unreadable input path. */
  usage: 2,
  /** Internal error: an exception escaped, WV0001, or the output could not be written. */
  internal: 3,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** `stats` of `wv compile --json`. Every member is a non-negative integer except durationMs (milliseconds, may be fractional). */
export interface CompileStatsJson {
  durationMs: number;
  /** User + system CPU time of the CLI process (process.cpuUsage). */
  cpuMs: number;
  /** Peak resident set size of the CLI process (process.resourceUsage().maxRSS × 1024). */
  peakRssBytes: number;
  wirBytes: number;
  bundleBytes: number;
  nodeCount: number;
  pageCount: number;
  componentCount: number;
  assetCount: number;
  fileCount: number;
  sourceBytes: number;
}

/** stdout of `wv compile --json`: exactly one JSON object followed by a newline. */
export interface CompileJsonOutput {
  ok: boolean;
  /** Sorted by file, then offset (compiler order). */
  diagnostics: Diagnostic[];
  /** The compiler that produced the result (also present when compilation failed). */
  compiler: { name: string; version: string };
  /** Entry file that was compiled (project-relative). */
  entry: string;
  /** Present iff ok: the bundle written to --out. */
  bundle?: {
    /** Path as given in --out. */
    path: string;
    bytes: number;
    /** sha256 hex of the .wvb bytes. */
    sha256: string;
    /** manifest.contentHash (out-of-band integrity). */
    contentHash: string;
  };
  /** Present iff ok. */
  manifest?: BundleManifest;
  stats: CompileStatsJson;
}

/** One asset binding accepted by `--assets <file>` and the `assets` member of `--stdin-json`. */
export interface AssetBindingJson {
  id?: string;
  kind?: 'image' | 'video' | 'audio' | 'font' | 'file';
  mime?: string;
  sha256?: string;
  bytes?: number;
  width?: number;
  height?: number;
  alt?: string;
  placeholder?: string;
  durationMs?: number;
}

/** stdin of `wv compile --stdin-json` (used by the server sandbox: no input files are read). */
export interface CompileStdinInput {
  /** Project files by project-relative path. */
  files: Record<string, string>;
  /** Entry .wview file; default per ADR-0650 (main.wview, else the only .wview file). */
  entry?: string;
  /** Asset bindings by project path. When given, every asset("…") must be listed (WV4303). */
  assets?: Record<string, AssetBindingJson>;
  siteId?: string;
  buildId?: string;
  /** Emit WIR source spans. */
  spans?: boolean;
}

/** stdout of `wv bundle verify --json`. */
export interface VerifyJsonOutput {
  ok: boolean;
  /** BundleError code when ok is false (`too_large`, `bad_gzip`, `not_canonical`, `hash_mismatch`, …). */
  error?: { code: string; message: string };
  manifest?: BundleManifest;
  bytes: number;
  sha256: string;
}
