/**
 * Normative resource limits (docs/spec/language.md §13, docs/spec/wir.md §10).
 * Shared by compiler (packages/wview-lang), runtime, CLI and the Go server
 * (which mirrors these numbers; keep server/internal/compile in sync).
 */

const KiB = 1024;
const MiB = 1024 * 1024;

/** Compiler (source-level) limits. Violations are WV5xxx errors. */
export const COMPILER_LIMITS = {
  /** WV5001: maximum size of one source file in bytes (UTF-8). */
  maxSourceBytes: 512 * KiB,
  /** WV5002: maximum number of source files in one project (all kinds, including imported). */
  maxFiles: 200,
  /** WV5003: maximum AST nesting depth (any node kind). */
  maxAstDepth: 64,
  /** WV5004: maximum number of AST nodes per project. */
  maxAstNodes: 20_000,
  /** WV5005: maximum number of pages of one site (after template expansion). */
  maxPages: 50,
  /** WV5006: maximum decoded byte length (UTF-8) of one string literal. */
  maxStringLiteralBytes: 64 * KiB,
  /** WV5008: maximum number of items in one list literal. */
  maxListLiteralItems: 5_000,
  /** WV5009: wall-clock compile timeout in milliseconds. */
  compileTimeoutMs: 10_000,
  /** WV5011: maximum number of user components per project. */
  maxComponents: 500,
  /** WV5012: maximum length of an identifier in code points. */
  maxIdentifierLength: 128,
  /**
   * Static loop unrolling: none. `for` loops are always executed by the runtime;
   * the compiler never unrolls them. Exposed as 0 for clarity.
   */
  maxStaticUnroll: 0,
} as const;

/** WIR / bundle limits. Enforced by encodeBundle/decodeBundle and validateWir. */
export const WIR_LIMITS = {
  /** WV5007: maximum size of a .wvb bundle file (gzip-compressed bytes). */
  maxBundleBytes: 2 * MiB,
  /** Maximum size of the decompressed bundle envelope (canonical JSON bytes); guards against gzip bombs. */
  maxUncompressedBytes: 16 * MiB,
  /** Maximum nesting depth of JSON objects/arrays in a WIR document. */
  maxJsonDepth: 256,
  /** Maximum render-tree nesting (el/use/if/for/slot nodes) along any path. */
  maxNodeDepth: 64,
  /** Maximum expression nesting depth along any path. */
  maxExprDepth: 64,
  /** Maximum total count of nodes + expressions + statements in a document. */
  maxTotalNodes: 200_000,
  /** Maximum number of pages (mirrors COMPILER_LIMITS.maxPages). */
  maxPages: 50,
  /** Maximum number of user components. */
  maxComponents: 500,
  /** Maximum number of assets referenced by one site. */
  maxAssets: 1_000,
  /** Maximum number of design tokens (base + all modes). */
  maxTokens: 2_000,
  /** Maximum length of a string value anywhere in WIR (UTF-16 code units). */
  maxStringLength: 64 * KiB,
} as const;

/** Runtime limits (docs/spec/language.md §11.7). Violations raise runtime diagnostics, never crash the host. */
export const RUNTIME_LIMITS = {
  /** Maximum statements executed per handler segment (runtime.md §6.1, WR2003). */
  maxStepsPerHandler: 10_000,
  /** Maximum nesting of `call` and `emit` combined (runtime.md §6.1, WR2001). */
  maxCallDepth: 32,
  /** Maximum length of any list value produced at runtime (range, append, concat…). */
  maxListLength: 10_000,
  /** Maximum length of any string value produced at runtime (bytes, runtime.md R-5.6). */
  maxStringLength: 1 * MiB,
  /** Maximum RenderNodes produced for one page (error boundary above; warning above 5 000). */
  maxRenderNodes: 20_000,
  /** Maximum expression evaluation steps per render pass of one page (runtime.md R-5.6). */
  maxEvalStepsPerRender: 100_000,
  /** Maximum number of `emit` re-entrancy levels (component -> parent -> …); shares the call budget. */
  maxEmitDepth: 32,
  /** Maximum in-flight `invoke` calls per page. */
  maxPendingInvokes: 8,
  /** Minimum interval for re-evaluating now()-dependent nodes (ms). */
  minClockTickMs: 1_000,
  /** Maximum interval for re-evaluating now()-dependent nodes while visible (ms). */
  maxClockTickMs: 60_000,
} as const;

export type CompilerLimits = typeof COMPILER_LIMITS;
export type WirLimits = typeof WIR_LIMITS;
export type RuntimeLimits = typeof RUNTIME_LIMITS;
