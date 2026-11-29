/**
 * WIR 1.0 — Webster Intermediate Representation.
 *
 * Normative description: docs/spec/wir.md. This file is the TypeScript mirror
 * of that spec; `schema.ts` is the JSON Schema mirror; `validate.ts` is the
 * zero-dependency validator. All three MUST agree.
 *
 * Conventions:
 *  - Expression objects are discriminated by `k`, statement objects by `s`,
 *    render-tree node objects by `n`, type objects by `t`.
 *  - Every object is plain JSON (no undefined values, no functions).
 *  - Optional properties are omitted, never `null`, unless stated otherwise.
 */
import {
  DESIGN_TOKEN_CATEGORIES,
  PLATFORM_ACTIONS,
  SITE_KINDS,
  VISIBILITIES,
  type ColorModeLock,
  type ColorValue,
  type DesignTokenCategory,
  type DurationValue,
  type LengthValue,
  type PlatformActionName,
  type ShadowLayerRecord,
  type SiteKind,
  type ToastTone,
  type TypographyRecord,
  type Visibility,
} from './host.js';

// Re-exported so that consumers importing from types.ts see one consistent set
// (the bindings are the same as host.ts's, so `export *` of both is unambiguous).
export { SITE_KINDS, VISIBILITIES };
export type { ColorModeLock, PlatformActionName, SiteKind, ToastTone, Visibility };

/** WIR format version produced by this package. */
export const WIR_VERSION = '1.0' as const;
export type WirVersion = typeof WIR_VERSION;

/** Highest Webster View language version this contract describes. */
export const LANGUAGE_VERSION = '1.0' as const;

// ---------------------------------------------------------------------------
// Shared enumerations (shared facts 3)
// ---------------------------------------------------------------------------

/** Token categories (same list and order as host.ts DESIGN_TOKEN_CATEGORIES). */
export const TOKEN_CATEGORIES = DESIGN_TOKEN_CATEGORIES;
export type TokenCategory = DesignTokenCategory;

/**
 * Length units legal in WIR length literals: the language units (px % vw vh svh fr)
 * plus `em`, which the language only accepts for letter spacing inside `type` tokens.
 */
export const WIR_LENGTH_UNITS = ['px', '%', 'vw', 'vh', 'svh', 'fr', 'em'] as const;
export type WirLengthUnit = (typeof WIR_LENGTH_UNITS)[number];

export const PAGE_TRANSITIONS = ['auto', 'none', 'slide', 'fade', 'zoom'] as const;
export type PageTransition = (typeof PAGE_TRANSITIONS)[number];

/** Closed set of platform actions (shared facts 1); the list itself is owned by host.ts. */
export const PLATFORM_ACTION_NAMES: readonly PlatformActionName[] = PLATFORM_ACTIONS;

// ---------------------------------------------------------------------------
// Source locations & diagnostics (shared with the compiler, LSP, CLI, server)
// ---------------------------------------------------------------------------

/** 1-based line and column (column counts Unicode code points), 0-based UTF-8 byte offset. */
export interface Position {
  line: number;
  col: number;
  offset: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export type Severity = 'error' | 'warning' | 'info';

export interface Diagnostic {
  /** `WV` + 4 digits, see docs/spec/language.md §12. */
  code: string;
  severity: Severity;
  message: string;
  /** Project-relative path of the source file (forward slashes), or "" if not file-specific. */
  file: string;
  range: Range;
  hint?: string;
}

/**
 * Compact source span carried by WIR nodes for runtime diagnostics:
 * [fileIndex into WirDocument.sources, line, col]. Optional everywhere.
 */
export type WirSpan = [number, number, number];

// ---------------------------------------------------------------------------
// Types (as emitted into WIR; used by runtime for prop/state checking)
// ---------------------------------------------------------------------------

export type WirPrimitiveTypeName =
  | 'bool'
  | 'int'
  | 'float'
  | 'string'
  | 'color'
  | 'length'
  | 'duration'
  | 'angle'
  | 'url'
  | 'image'
  | 'video'
  | 'audio'
  | 'asset'
  | 'shadow'
  | 'textstyle'
  | 'element'
  | 'none';

export type WirType =
  | { t: WirPrimitiveTypeName }
  | { t: 'list'; of: WirType }
  | { t: 'map'; of: WirType }
  | { t: 'record'; fields: Record<string, WirType> }
  | { t: 'optional'; of: WirType }
  | { t: 'union'; members: WirType[] }
  | { t: 'literal'; value: string }
  | { t: 'ref'; name: string };

// ---------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------

/** Variable scopes; see wir.md §6.3. */
export type WirScope =
  /** site-level `const` */
  | 'const'
  /** site-level `state` */
  | 'site'
  /** state of the enclosing page */
  | 'page'
  /** parameter (prop) of the enclosing user component */
  | 'prop'
  /** state of the enclosing user component instance */
  | 'comp'
  /** lexically bound local: loop variable, loop index, action parameter */
  | 'local';

export type WirLiteral =
  | { k: 'lit'; t: 'none'; v: null }
  | { k: 'lit'; t: 'bool'; v: boolean }
  | { k: 'lit'; t: 'int'; v: number }
  | { k: 'lit'; t: 'float'; v: number }
  | { k: 'lit'; t: 'string'; v: string }
  /** `#RRGGBBAA`, uppercase hex, always 8 digits. */
  | { k: 'lit'; t: 'color'; v: string }
  | { k: 'lit'; t: 'length'; v: number; unit: WirLengthUnit }
  /** milliseconds */
  | { k: 'lit'; t: 'duration'; v: number }
  /** degrees */
  | { k: 'lit'; t: 'angle'; v: number }
  /** absolute URL, already scheme-checked by the compiler */
  | { k: 'lit'; t: 'url'; v: string }
  /** bare identifier used as a string-literal-union member (e.g. `align: center`) */
  | { k: 'lit'; t: 'enum'; v: string };

export type WirLiteralType = WirLiteral['t'];

export interface WirVarExpr {
  k: 'var';
  scope: WirScope;
  name: string;
}

/** `$event` (handler payload). */
export interface WirEventExpr {
  k: 'event';
}

/** `$result`: result record of the most recent `invoke` in the current handler run (runtime.md §6.1). */
export interface WirResultExpr {
  k: 'result';
}

/** `$viewer`: privacy-preserving viewer projection (runtime.md R-5.4). */
export interface WirViewerExpr {
  k: 'viewer';
}

/** `$site`: site projection `{ kind, mode, pageIndex, pageCount }` (runtime.md R-5.4). */
export interface WirSiteInfoExpr {
  k: 'siteinfo';
}

/** `$category.name` design token reference, resolved at runtime against the active mode. */
export interface WirTokenExpr {
  k: 'tok';
  cat: TokenCategory;
  name: string;
}

/** Reference to an entry of WirDocument.assets by id. */
export interface WirAssetExpr {
  k: 'asset';
  id: string;
}

/** Member access `obj.key` or optional member access `obj?.key` (opt: true). */
export interface WirGetExpr {
  k: 'get';
  obj: WirExpr;
  key: string;
  opt?: boolean;
}

/** Index access `obj[index]`. */
export interface WirIndexExpr {
  k: 'idx';
  obj: WirExpr;
  index: WirExpr;
}

export type WirUnaryOp = '!' | 'neg';
export interface WirUnaryExpr {
  k: 'un';
  op: WirUnaryOp;
  x: WirExpr;
}

export type WirBinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '&&'
  | '||'
  | '??';
export const WIR_BINARY_OPS: readonly WirBinaryOp[] = [
  '+', '-', '*', '/', '%', '==', '!=', '<', '<=', '>', '>=', '&&', '||', '??',
];

export interface WirBinaryExpr {
  k: 'bin';
  op: WirBinaryOp;
  l: WirExpr;
  r: WirExpr;
}

export interface WirCondExpr {
  k: 'cond';
  test: WirExpr;
  then: WirExpr;
  else: WirExpr;
}

export interface WirListExpr {
  k: 'list';
  items: WirExpr[];
}

export interface WirRecordExpr {
  k: 'rec';
  fields: Record<string, WirExpr>;
}

/** Interpolated string: parts are literal text or expressions converted with `str()`. */
export interface WirStringExpr {
  k: 'str';
  parts: Array<string | WirExpr>;
}

/** Call of a builtin function (language.md §9). User functions do not exist. */
export interface WirCallExpr {
  k: 'call';
  fn: BuiltinName;
  args: WirExpr[];
}

export type WirExpr =
  | WirLiteral
  | WirVarExpr
  | WirEventExpr
  | WirResultExpr
  | WirViewerExpr
  | WirSiteInfoExpr
  | WirTokenExpr
  | WirAssetExpr
  | WirGetExpr
  | WirIndexExpr
  | WirUnaryExpr
  | WirBinaryExpr
  | WirCondExpr
  | WirListExpr
  | WirRecordExpr
  | WirStringExpr
  | WirCallExpr;

export type WirExprKind = WirExpr['k'];

export const BUILTIN_NAMES = [
  'len',
  'upper',
  'lower',
  'trim',
  'concat',
  'join',
  'split',
  'contains',
  'starts_with',
  'ends_with',
  'replace',
  'slice',
  'reverse',
  'min',
  'max',
  'abs',
  'round',
  'floor',
  'ceil',
  'clamp',
  'format_number',
  'format_date',
  'now',
  'today',
  'url',
  'rgba',
  'mix',
  'if_none',
  'is_none',
  'range',
  'keys',
  'values',
  'count',
  'sum',
  'sort',
  'sort_by',
  'filter_by',
  'first',
  'last',
  'str',
  'to_int',
  'to_float',
  'px',
] as const;
/**
 * Builtins that may appear in WIR `call` nodes. Note: `asset(...)` is resolved at
 * compile time into a WirAssetExpr and therefore never appears as a call.
 */
export type BuiltinName = (typeof BUILTIN_NAMES)[number];

// ---------------------------------------------------------------------------
// Assignment targets & statements
// ---------------------------------------------------------------------------

export type WirPathSegment = { key: string } | { index: WirExpr };

/** Assignable location: a state variable (site/page/comp scope) plus an optional path into it. */
export interface WirTarget {
  scope: 'site' | 'page' | 'comp';
  name: string;
  path?: WirPathSegment[];
}

export interface WirSetStmt {
  s: 'set';
  target: WirTarget;
  value: WirExpr;
}
export interface WirToggleStmt {
  s: 'toggle';
  target: WirTarget;
}
export interface WirAppendStmt {
  s: 'append';
  target: WirTarget;
  value: WirExpr;
}
/** Exactly one of `value` (remove first deep-equal element) or `at` (remove by index). */
export interface WirRemoveStmt {
  s: 'remove';
  target: WirTarget;
  value?: WirExpr;
  at?: WirExpr;
}
export type WirNavigateStmt =
  | { s: 'navigate'; to: 'page'; page: string }
  | { s: 'navigate'; to: 'next' | 'prev' | 'first' | 'last' };
export interface WirOpenStmt {
  s: 'open';
  url: WirExpr;
}
export type WirShareStmt =
  | { s: 'share'; target: 'site' | 'page' | 'story' }
  | { s: 'share'; target: 'url'; url: WirExpr };
export interface WirCopyStmt {
  s: 'copy';
  value: WirExpr;
}
export interface WirToastStmt {
  s: 'toast';
  message: WirExpr;
  tone?: ToastTone;
}
/** Raise a custom event declared by the enclosing user component. */
export interface WirEmitStmt {
  s: 'emit';
  event: string;
  payload: Record<string, WirExpr>;
}
/** Call a user-defined action declared in `scope`. Args are positional, matching the action's params. */
export interface WirCallStmt {
  s: 'call';
  scope: 'site' | 'page' | 'comp';
  action: string;
  args: WirExpr[];
}
/**
 * Delegate a platform action to the host (packages/wir/src/host.ts). The handler run awaits the
 * result; statements after it see `$result` = { ok, data?, code?, message? }.
 */
export interface WirInvokeStmt {
  s: 'invoke';
  action: PlatformActionName;
  args: Record<string, WirExpr>;
}
export interface WirIfStmt {
  s: 'if';
  branches: Array<{ test: WirExpr; body: WirStmt[] }>;
  else?: WirStmt[];
}

export type WirStmt =
  | WirSetStmt
  | WirToggleStmt
  | WirAppendStmt
  | WirRemoveStmt
  | WirNavigateStmt
  | WirOpenStmt
  | WirShareStmt
  | WirCopyStmt
  | WirToastStmt
  | WirEmitStmt
  | WirCallStmt
  | WirInvokeStmt
  | WirIfStmt;

export type WirStmtKind = WirStmt['s'];

/** An event handler is a statement list executed atomically (language.md §11.4). */
export type WirHandler = WirStmt[];

// ---------------------------------------------------------------------------
// Render tree nodes
// ---------------------------------------------------------------------------

/** Two-way binding `prop: bind target`. */
export interface WirBind {
  k: 'bind';
  target: WirTarget;
}

export type WirPropValue = WirExpr | WirBind;

/** Instance of an official system component (packages/components). */
export interface WirElementNode {
  n: 'el';
  type: string;
  key?: WirExpr;
  props: Record<string, WirPropValue>;
  on?: Record<string, WirHandler>;
  children?: WirNode[];
  /** Named slot fills for system components that declare slots (e.g. Card.media). */
  slots?: Record<string, WirNode[]>;
  span?: WirSpan;
}

/** Instance of a user component (WirDocument.components). */
export interface WirUseNode {
  n: 'use';
  component: string;
  key?: WirExpr;
  props: Record<string, WirPropValue>;
  /** Handlers for the component's declared custom events. */
  on?: Record<string, WirHandler>;
  /** Slot fills; the default slot is named "default". */
  slots?: Record<string, WirNode[]>;
  span?: WirSpan;
}

/** Text child (string literal, interpolation, or any printable expression). */
export interface WirTextNode {
  n: 'text';
  value: WirExpr;
  span?: WirSpan;
}

export interface WirIfNode {
  n: 'if';
  branches: Array<{ test: WirExpr; body: WirNode[] }>;
  else?: WirNode[];
  span?: WirSpan;
}

export interface WirForNode {
  n: 'for';
  each: WirExpr;
  as: string;
  index?: string;
  key?: WirExpr;
  body: WirNode[];
  span?: WirSpan;
}

/** Slot outlet inside a user component body. */
export interface WirSlotNode {
  n: 'slot';
  name: string;
  fallback?: WirNode[];
  span?: WirSpan;
}

export type WirNode = WirElementNode | WirUseNode | WirTextNode | WirIfNode | WirForNode | WirSlotNode;
export type WirNodeKind = WirNode['n'];

// ---------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------

export interface WirParam {
  name: string;
  type: WirType;
  /** Default value expression; params without default and with non-optional type are required. */
  default?: WirExpr;
}

export interface WirStateVar {
  name: string;
  type: WirType;
  init: WirExpr;
}

export interface WirConst {
  name: string;
  type: WirType;
  value: WirExpr;
}

export interface WirAction {
  name: string;
  params: WirParam[];
  body: WirStmt[];
}

export interface WirEventDecl {
  name: string;
  params: WirParam[];
}

export interface WirComponent {
  name: string;
  params: WirParam[];
  events: WirEventDecl[];
  /** Declared slot outlets; "default" for the unnamed outlet. */
  slots: string[];
  state: WirStateVar[];
  actions: WirAction[];
  body: WirNode[];
  /** Source file index (WirDocument.sources) the component came from. */
  source?: number;
}

export interface WirPageOptions {
  transition?: PageTransition;
  /** Forced colour mode for this page. */
  colorMode?: ColorModeLock;
  /**
   * Outside the linear page order (viewport.md V-1.6): excluded from next/prev/first/last, page counts and
   * indicators; reachable only via `navigate <id>`, deep links and `webster.site.open`.
   */
  hidden?: boolean;
}

export interface WirPage {
  /**
   * Page id: identifier from source, at most 64 characters, unique per site. This is the *page key*; the server maps it
   * to a stable `pag_` id per site (data-model.md D-2.5). Runtime/host APIs that say "pageId" mean this key unless
   * they say `pag_`.
   */
  id: string;
  title: string;
  /** URL slug used in share URLs (`/s/<siteId>/<slug>`); defaults to id. */
  slug: string;
  options?: WirPageOptions;
  state: WirStateVar[];
  actions: WirAction[];
  body: WirNode[];
  span?: WirSpan;
}

export interface WirSiteMeta {
  title: string;
  description?: string;
  kind: SiteKind;
  /** BCP 47 language tag of the content; drives format_number/format_date. Default "ko-KR". */
  lang: string;
  /** Default visibility requested by the author; the server's policy is authoritative. */
  visibility?: Visibility;
  cover?: WirAssetExpr;
  tags?: string[];
  /** Provenance of a template the site was expanded from (templates are expanded at compile time). */
  template?: { name: string; from: string };
  /** For kind story: lifetime in hours (default 24). */
  storyHours?: number;
}

/**
 * Resolved design token value, encoded exactly as the runtime's RenderValue
 * (host.ts / design.md §3). The category of the key determines the legal shape:
 *   color -> ColorValue; space, radius, size -> LengthValue; font -> string[] (family stack);
 *   type -> TypographyRecord; shadow -> ShadowLayerRecord[]; motion -> DurationValue or easing string;
 *   opacity -> number in [0,1]; z -> integer.
 */
export type WirTokenValue =
  | ColorValue
  | LengthValue
  | DurationValue
  | TypographyRecord
  | readonly ShadowLayerRecord[]
  | readonly string[]
  | string
  | number;

/** Table of resolved tokens keyed "category.name". */
export type WirTokenTable = Record<string, WirTokenValue>;

export interface WirFont {
  family: string;
  source: 'catalog' | 'asset';
  /** Asset id (`ast_…` or local `a<N>`) when source is "asset". */
  ref?: string;
  weights: number[];
  italic: boolean;
}

/** Resolved design (design.md §8.2 owns the semantics of every field). */
export interface WirDesign {
  name: string;
  /** Linearised extends chain, base first, e.g. ["base", "Sunset"]. */
  chain: string[];
  /** Version of the built-in base theme the design was resolved against ("MAJOR.MINOR"). */
  baseVersion: string;
  supports: { dark: boolean };
  /** Site appearance lock copied from `site { colorMode: … }`; "auto" follows the viewer. */
  colorMode: ColorModeLock;
  /** Fonts renderers preload. */
  fonts: WirFont[];
  /** Base (light/default) table, fully resolved (no references, extends applied). */
  tokens: WirTokenTable;
  /** Sparse per-mode override tables; keys are "dark", "highContrast", "dark+highContrast" ("light" = tokens). */
  modes: Record<string, WirTokenTable>;
}

export type WirAssetKind = 'image' | 'video' | 'audio' | 'font' | 'file';

export interface WirAsset {
  /**
   * Id referenced by WirAssetExpr: a server asset id `ast_<ULID>` (REQUIRED in published bundles)
   * or a compiler-local id `a<N>` (preview / unpublished builds; hosts resolve it via `path`).
   */
  id: string;
  /** Project-relative path as written in `asset("…")`. */
  path: string;
  kind: WirAssetKind;
  mime?: string;
  sha256?: string;
  bytes?: number;
  width?: number;
  height?: number;
  /** Asset-level default alt text (component `alt` prop wins). */
  alt?: string;
  /** BlurHash placeholder. */
  placeholder?: string;
  /** Dominant colour `#RRGGBBAA`. */
  dominant?: string;
  /** Duration of video/audio in ms. */
  durationMs?: number;
}

export interface WirDocument {
  wir: WirVersion;
  /** Effective source language version, "MAJOR.MINOR". */
  lang: string;
  site: WirSiteMeta;
  design: WirDesign;
  /** Named type aliases (`type X = …`) referenced by `{t:"ref"}`. */
  types: Record<string, WirType>;
  /** Site constants in dependency order (each may reference only earlier consts). */
  consts: WirConst[];
  state: WirStateVar[];
  actions: WirAction[];
  components: Record<string, WirComponent>;
  pages: WirPage[];
  assets: WirAsset[];
  /** Project-relative source file paths, indexed by WirSpan[0]. */
  sources?: string[];
}

// ---------------------------------------------------------------------------
// Bundle (.wvb)
// ---------------------------------------------------------------------------

export interface BundleManifest {
  /** WIR version of the payload. */
  wir: WirVersion;
  siteId?: string;
  /** Build id (`bld_…`), set when the server produced the bundle. */
  buildId?: string;
  /** Minimum runtime version ("MAJOR.MINOR.PATCH") required to run the bundle. */
  minRuntime?: string;
  /** Sorted, de-duplicated system component names used anywhere in `wir` (runtime.md §3.2 step 5). */
  components: string[];
  /**
   * Sorted, de-duplicated form ids declared by `Form(id: "…")` elements anywhere in `wir` (wir.md §7.1,
   * `declaredForms`). The server checks `webster.form.submit.formId` against it (runtime.md R-7.1).
   */
  forms: string[];
  compiler: { name: string; version: string };
  /** sha256 hex over the canonical source set (wir.md §9.4, computeSourceHash). */
  sourceHash: string;
  /** sha256 hex of the canonical JSON encoding of `wir`. */
  contentHash: string;
  sizes: {
    /** Byte length of canonical WIR JSON (UTF-8). */
    wir: number;
    /** Total byte length of all source files. */
    sources: number;
  };
  assets: Array<{ id: string; path: string; sha256?: string; mime?: string; bytes?: number }>;
  pages: Array<{ id: string; title: string }>;
}

export interface BundleEnvelope {
  format: 'wvb';
  version: 1;
  manifest: BundleManifest;
  wir: WirDocument;
}

// ---------------------------------------------------------------------------
// Validation result
// ---------------------------------------------------------------------------

export interface ValidationError {
  /** JSON Pointer (RFC 6901) to the offending value, e.g. "/pages/0/body/1/props/src". */
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationError[];
}
