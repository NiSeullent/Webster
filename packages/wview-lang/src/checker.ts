/**
 * Semantic analysis and code generation (language.md §4–§13, wir.md §11).
 *
 * The checker elaborates the AST of a whole project in one pass: name resolution, type checking, static checks and
 * WIR generation happen together (each expression is checked once and produces its WIR). Templates are expanded at
 * compile time; user components are emitted once. A semantic index (symbols, references, scopes) is recorded for the
 * language service.
 */
import {
  checkChildren,
  checkEvents,
  checkProps,
  componentNames,
  getComponent,
  suggest,
  type ArgInfo,
  type ChildrenInfo,
  type ComponentSpec,
} from '@webster/components';
import {
  COMPILER_LIMITS,
  FORM_ID_RE,
  isAllowedUrl,
  type AssetKind,
  type BuiltinName,
  type ColorModeLock,
  type SiteKind,
  type ToastTone,
  type Visibility,
  type WirAction,
  type WirAsset,
  type WirComponent,
  type WirConst,
  type WirDesign,
  type WirDocument,
  type WirExpr,
  type WirNode,
  type WirPage,
  type WirPageOptions,
  type WirParam,
  type WirPropValue,
  type WirSiteMeta,
  type WirStateVar,
  type WirStmt,
  type WirTarget,
  type WirTokenValue,
  type WirType,
} from '@webster/wir';
import type * as A from './ast.js';
import { BUILTIN_SET, builtinArgExpect, builtinArity, builtinSignatures, isBuiltin, typeBuiltin, type BuiltinIssue } from './builtins.js';
import { cvalKey, evalWir, strOf, type CVal } from './consteval.js';
import { contrastRatio, composite, resolveDesign, type ChainEntry, type ResolvedDesign } from './design.js';
import { DiagnosticBag, snippet } from './diagnostics.js';
import { RESERVED_WORDS, TOKEN_CATEGORY_NAMES } from './lexer.js';
import { PLATFORM_ACTION_SPECS, SLUG_RE, checkConstActionArg, isPlatformAction } from './platform.js';
import { parse } from './parser.js';
import type { LoadedProject, Module } from './project.js';
import { getStdlib, stdlibGeneration } from './stdlib.js';
import type { Span } from './source.js';
import { utf8Length } from './source.js';
import {
  Scope,
  type ActionSym,
  type ArgContext,
  type CompSym,
  type ConstSym,
  type DesignSym,
  type EventSig,
  type HoverEntry,
  type ParamSig,
  type RefEntry,
  type ScopeSnapshot,
  type SemanticIndex,
  type SymbolInfo,
  type SymbolKind,
  type TemplateSym,
  type TypeSym,
  type ValueSym,
} from './symbols.js';
import {
  SHADOW_LAYER,
  SITEINFO_TYPE,
  TEXTSTYLE_FIELDS,
  T_ANGLE,
  T_ASSET,
  T_BOOL,
  T_COLOR,
  T_DURATION,
  T_ELEMENT,
  T_FLOAT,
  T_IMAGE,
  T_INT,
  T_LENGTH,
  T_NONE,
  T_STRING,
  T_UNKNOWN,
  T_URL,
  VIEWER_TYPE,
  assignable,
  containsPrim,
  isNumeric,
  isOptional,
  isPrim,
  isPrintable,
  isUnknown,
  list,
  lit,
  literalMembers,
  lub,
  map,
  nonOpt,
  opt,
  prim,
  record,
  resultType,
  specType,
  strip,
  toWirType,
  typeToString,
  union,
  type PrimName,
  type Type,
} from './types.js';

export interface AssetBinding {
  /** Server asset id `ast_<ULID>` (published builds); compiler-local `a<N>` when omitted. */
  id?: string;
  kind?: AssetKind;
  mime?: string;
  sha256?: string;
  bytes?: number;
  width?: number;
  height?: number;
  alt?: string;
  placeholder?: string;
  dominant?: string;
  durationMs?: number;
}

export interface CheckOptions {
  /** Uploaded assets by project-relative path. When given, `asset("…")` must name one of them (WV4303). */
  assets?: Record<string, AssetBinding>;
  /** Emit WIR source spans on pages and render nodes. */
  spans?: boolean;
  /** Wall-clock deadline (ms since epoch) for WV5009. */
  deadline?: number;
  /** Clock used for the deadline (defaults to Date.now). */
  now?: () => number;
  /** Deprecated features to warn about (WV6004), keyed by feature name (test hook; none in 1.0). */
  deprecations?: Record<string, { since: string; removal: string }>;
  /** Features introduced after 1.0, keyed by name → `MAJOR.MINOR` (test hook; none in 1.0). */
  featureVersions?: Record<string, string>;
}

class DeadlineExceeded extends Error {}

interface ER {
  wir: WirExpr;
  type: Type;
  konst: boolean;
  /** Constant string value (no interpolation). */
  str?: string;
  zero?: boolean;
  /** Unresolved bare identifier (deferred to the caller, e.g. checkProps). */
  bare?: string;
  /** Resolved as an enum literal. */
  enumIdent?: string;
  /** Design token category. */
  token?: string;
  /** References template parameters / data slots. */
  tmpl?: boolean;
  /** References a named constant. */
  named?: boolean;
}

interface PageInfo {
  id: string;
  index: number;
  linearIndex: number;
  linearCount: number;
  hidden: boolean;
  file: string;
  headings: { level: number; span: Span }[];
  h1: number;
  nodes: number;
}

interface Ctx {
  mod: Module;
  scope: Scope;
  /** Component lookup scope (template-local components). */
  comps?: Map<string, CompSym>;
  /** Requires compile-time constants; value is the description for WV3034. */
  constOnly?: string;
  comp?: CompSym;
  page?: PageInfo;
  event?: { name: string; payload: Type | undefined };
  inStmt?: boolean;
  /** `$result` data type of the nearest preceding invoke; undefined = none yet. */
  result?: Type;
  /** Inside an appear/disappear handler. */
  gestureless?: string;
  /** Inside an action body. */
  action?: ActionSym;
  /** Statically known background colors (token key or #hex) for WV4023. */
  bg?: string;
  /** Inside a template body. */
  template?: boolean;
  /** Text children allowed (for scope snapshots). */
  where: string;
}

const STMT_KEYWORDS = new Set(['set', 'toggle', 'append', 'remove', 'navigate', 'open', 'share', 'copy', 'toast', 'emit', 'call', 'invoke']);
const RESERVED_PAGE_IDS = new Set(['next', 'prev', 'first', 'last']);
const TOAST_TONES: readonly ToastTone[] = ['neutral', 'info', 'success', 'warning', 'danger'];
const FORBIDDEN_SCHEMES = new Set(['javascript', 'data', 'file', 'blob', 'vbscript']);
const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'webster']);
const LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const CAMEL_OR_SNAKE = /^(?:[a-z][A-Za-z0-9]*|[a-z][a-z0-9]*(?:_[a-z0-9]+)*)$/;
const CREDENTIAL_RE = /password|passwd|비밀번호|암호|\bpin\b|card\s*number|카드\s*번호|\bcvc\b|\bcvv\b/i;

const ASSET_EXT: Record<string, AssetKind> = {
  jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', avif: 'image', gif: 'image',
  mp4: 'video', webm: 'video', mov: 'video',
  mp3: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio', wav: 'audio',
  woff2: 'font', woff: 'font', otf: 'font', ttf: 'font',
  pdf: 'file', vtt: 'file',
};
const MIME_BY_EXT: Record<string, string> = {};

const SITE_KIND_T = union(['profile', 'story', 'portfolio', 'business', 'page'].map(lit));
const VISIBILITY_T = union(['public', 'unlisted', 'followers', 'friends', 'private'].map(lit));
const COLOR_MODE_T = union(['auto', 'light', 'dark'].map(lit));
const TRANSITION_T = union(['auto', 'none', 'slide', 'fade', 'zoom'].map(lit));
const INTERACTIVE = new Set(['Button', 'IconButton', 'Link', 'Tag', 'FollowButton', 'ShareButton', 'BuyButton', 'BookingButton', 'Toggle', 'Checkbox', 'Tab', 'NextHint', 'StoryRing']);
const INPUTS = new Set(['TextField', 'TextArea', 'Toggle', 'Checkbox', 'Select', 'Slider']);

function constStr(s: A.StringLit): string | undefined {
  if (s.parts.some((p) => p.kind === 'StrInterp')) return undefined;
  return s.parts.map((p) => (p.kind === 'StrText' ? p.value : '')).join('');
}

function cpLen(s: string): number {
  return [...s].length;
}

export interface CheckResult {
  wir?: WirDocument;
  index: SemanticIndex;
  design?: ResolvedDesign;
  forms: string[];
  /** Project-relative source files (for sourceHash): path → text. */
  sources: { path: string; content: string }[];
  stats: { pageCount: number; nodeCount: number; componentCount: number; assetCount: number };
}

export class Checker {
  readonly diags: DiagnosticBag;
  private readonly index: SemanticIndex = { symbols: [], refs: [], scopes: [], args: [], hovers: [] };
  private nextSym = 1;
  private readonly modScopes = new Map<Module, ModScope>();
  private design?: ResolvedDesign;
  private readonly assets = new Map<string, WirAsset>();
  private readonly assetOrder: string[] = [];
  private readonly forms = new Set<string>();
  private readonly formRefs: { id: string; file: string; span: Span }[] = [];
  private readonly emittedConsts: ConstSym[] = [];
  private readonly siteState: WirStateVar[] = [];
  private readonly siteActions: WirAction[] = [];
  private readonly allActions: ActionSym[] = [];
  private readonly allComps: CompSym[] = [];
  private readonly stateSyms: ValueSym[] = [];
  private readonly gestureChecks: { action: ActionSym; file: string; span: Span; event: string }[] = [];
  private siteKind: SiteKind = 'page';
  private pageIds: string[] = [];
  private pageLinear: string[] = [];
  private siteScope!: Scope;
  private entry?: Module;
  private sourceIndex = new Map<string, number>();
  private sources: string[] = [];
  private readonly now: () => number;
  private steps = 0;
  private templateSym?: TemplateSym;
  private templateFills = new Map<string, WirNode[]>();
  private constCache = new Map<string, CVal | undefined>();

  constructor(
    private readonly project: LoadedProject,
    diags: DiagnosticBag,
    private readonly opts: CheckOptions = {},
  ) {
    this.diags = diags;
    this.now = opts.now ?? (() => Date.now());
  }

  // ===================================================================== utilities

  private tick(): void {
    if (++this.steps % 256 === 0 && this.opts.deadline !== undefined && this.now() > this.opts.deadline) throw new DeadlineExceeded();
  }

  private err(code: string, file: string, span: Span, msg: string, hint?: string, severity?: 'error' | 'warning' | 'info'): void {
    const m = this.project.byPath.get(file);
    if (m?.isStdlib) return;
    const o: { hint?: string; severity?: 'error' | 'warning' | 'info' } = {};
    if (hint !== undefined) o.hint = hint;
    if (severity !== undefined) o.severity = severity;
    this.diags.add(code, file, span, msg, o);
  }

  private sym(kind: SymbolKind, name: string, file: string, span: Span, detail: string, container?: string, doc?: string): SymbolInfo {
    const info: SymbolInfo = { id: this.nextSym++, kind, name, file, span, detail };
    if (container) info.container = container;
    if (doc) info.doc = doc;
    if (file.startsWith('@webster/') || file === '') info.readonly = true;
    this.index.symbols.push(info);
    if (file) this.index.refs.push({ file, span, symbol: info.id, decl: true });
    return info;
  }

  private ref(file: string, span: Span, info: SymbolInfo | undefined): void {
    if (!info || !file) return;
    const r: RefEntry = { file, span, symbol: info.id };
    this.index.refs.push(r);
  }

  private hover(file: string, span: Span, text: string): void {
    this.index.hovers.push({ file, span, text } as HoverEntry);
  }

  private snapshot(c: Ctx, span: Span, body: ScopeSnapshot['body']): void {
    if (span.start < 0) return;
    const names = c.scope.visible().map((v) => ({ name: v.info.name, kind: v.info.kind, detail: v.info.detail }));
    const actions = c.scope.visibleActions().map((a) => ({ name: a.name, detail: a.info.detail }));
    this.index.scopes.push({ file: c.mod.path, span, names, actions, body });
  }

  private convention(name: string, file: string, span: Span, pascal: boolean): void {
    if (pascal ? PASCAL.test(name) : CAMEL_OR_SNAKE.test(name)) return;
    this.err('WV3040', file, span, `\`${name}\` should be ${pascal ? 'PascalCase' : 'lowerCamelCase or snake_case'}`);
  }

  /** WV6004 / WV6005 for a language feature (builtin, component or statement keyword). */
  private feature(name: string, c: Ctx, span: Span): void {
    const dep = this.opts.deprecations?.[name];
    if (dep) this.err('WV6004', c.mod.path, span, `\`${name}\` is deprecated since ${dep.since} and will be removed in ${dep.removal}`);
    const need = this.opts.featureVersions?.[name];
    const v = c.mod.version;
    if (need && v) {
      const [maj, min] = need.split('.').map(Number) as [number, number];
      if (v.major < maj || (v.major === maj && v.minor < min)) this.err('WV6005', c.mod.path, span, `\`${name}\` requires \`webster ${need}\` or later in the header`);
    }
  }

  private urlProblem(s: string): { code: string; msg: string } | undefined {
    const t = s.trim();
    const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(t);
    if (!m) return { code: 'WV4301', msg: 'URL scheme `(none)` is not allowed; use http, https, mailto, tel or webster' };
    const sch = m[1]!.toLowerCase();
    if (FORBIDDEN_SCHEMES.has(sch)) return { code: 'WV4302', msg: `\`${sch}:\` URLs are forbidden` };
    if (!ALLOWED_SCHEMES.has(sch)) return { code: 'WV4301', msg: `URL scheme \`${sch}\` is not allowed; use http, https, mailto, tel or webster` };
    if (!isAllowedUrl(t)) return { code: 'WV4301', msg: `malformed URL \`${snippet(t, 60)}\`` };
    return undefined;
  }

  private normalizeUrl(s: string): string {
    const t = s.trim();
    const i = t.indexOf(':');
    return t.slice(0, i).toLowerCase() + t.slice(i);
  }

  /** Constant value of a WIR expression (consts resolved lazily). */
  cval(e: WirExpr, locals?: Map<string, CVal>): CVal | undefined {
    return evalWir(e, { consts: (n) => this.constValueByWirName(n), ...(locals ? { locals } : {}) });
  }

  private constByWir = new Map<string, ConstSym>();
  private constValueByWirName(n: string): CVal | undefined {
    if (this.constCache.has(n)) return this.constCache.get(n);
    const cs = this.constByWir.get(n);
    if (!cs) return undefined;
    this.constCache.set(n, undefined);
    this.ensureConst(cs);
    const v = cs.wir ? this.cval(cs.wir) : undefined;
    this.constCache.set(n, v);
    return v;
  }

  private literalOf(er: ER): string | number | boolean | null | undefined {
    if (!er.konst) return undefined;
    const v = this.cval(er.wir);
    if (!v) return undefined;
    switch (v.t) {
      case 'none':
        return null;
      case 'bool':
      case 'int':
      case 'float':
      case 'string':
      case 'url':
        return v.v;
      default:
        return undefined;
    }
  }

  // ===================================================================== run

  run(): CheckResult {
    const project = this.project;
    const entry = project.entry;
    let wir: WirDocument | undefined;
    try {
      for (const m of project.modules) this.declareModule(m);
      for (const m of project.modules) this.bindImports(m);
      this.sources = project.modules.filter((m) => m.kind !== 'wdesign').map((m) => m.path);
      this.sources.forEach((p, i) => this.sourceIndex.set(p, i));
      if (entry) {
        this.entry = entry;
        wir = this.compileSite(entry);
      }
      // check everything that was not reached (components / consts / types of imported modules)
      for (const m of project.modules) this.checkRest(m);
      this.postChecks();
    } catch (e) {
      if (e instanceof DeadlineExceeded) {
        this.diags.add('WV5009', entry?.path ?? '', { start: 0, end: 0 }, 'compilation exceeded 10 s');
        wir = undefined;
      } else throw e;
    }
    const userSources = project.modules.filter((m) => !m.isStdlib).map((m) => ({ path: m.path, content: m.source }));
    return {
      ...(wir ? { wir } : {}),
      index: this.index,
      ...(this.design ? { design: this.design } : {}),
      forms: [...this.forms].sort(),
      sources: userSources,
      stats: {
        pageCount: wir?.pages.length ?? 0,
        nodeCount: project.modules.filter((m) => !m.isStdlib).reduce((n, m) => n + m.nodeCount, 0),
        componentCount: wir ? Object.keys(wir.components).length : 0,
        assetCount: this.assets.size,
      },
    };
  }

  // ===================================================================== modules

  private declareModule(m: Module): void {
    const ms = new ModScope(m);
    this.modScopes.set(m, ms);
    const file = m.path;
    const q = m.qualifier;
    const qual = (n: string): string => (q ? `${q}::${n}` : n);
    const dup = (name: string, span: Span, what: string): boolean => {
      if (ms.declared.has(`${what}:${name}`)) {
        this.err('WV3002', file, span, `\`${name}\` is already declared`);
        return true;
      }
      ms.declared.add(`${what}:${name}`);
      return false;
    };
    for (const d of m.ast.decls) {
      switch (d.kind) {
        case 'TypeDecl': {
          if (dup(d.name.name, d.name.span, 'type')) break;
          if (!m.isStdlib) this.convention(d.name.name, file, d.name.span, true);
          const info = this.sym('type', d.name.name, file, d.name.span, `type ${d.name.name}`);
          const ts: TypeSym = { name: d.name.name, wirName: qual(d.name.name), module: m, decl: d, status: 'new', type: T_UNKNOWN, info, used: 0 };
          ms.types.set(d.name.name, ts);
          break;
        }
        case 'Const': {
          if (dup(d.name.name, d.name.span, 'value')) break;
          this.declareConst(ms, d, qual(d.name.name));
          break;
        }
        case 'Component': {
          if (dup(d.name.name, d.name.span, 'component')) break;
          if (getComponent(d.name.name)) this.err('WV3002', file, d.name.span, `\`${d.name.name}\` conflicts with system component \`${d.name.name}\``);
          if (!m.isStdlib) this.convention(d.name.name, file, d.name.span, true);
          const cs = this.newComp(d, m, qual(d.name.name));
          ms.comps.set(d.name.name, cs);
          break;
        }
        case 'Design': {
          if (!m.isStdlib) this.convention(d.name.name, file, d.name.span, true);
          if (d.name.name === 'base' && !m.isStdlib) {
            this.err('WV4007', file, d.name.span, 'invalid design inheritance: `base` is the built-in design and cannot be redeclared');
            break;
          }
          if (dup(d.name.name, d.name.span, 'design')) break;
          const info = this.sym('design', d.name.name, file, d.name.span, `design ${d.name.name}${d.extends ? ` extends ${d.extends.name}` : ''}`);
          ms.designs.set(d.name.name, { name: d.name.name, module: m, decl: d, info, used: 0 });
          break;
        }
        case 'Template': {
          if (dup(d.name.name, d.name.span, 'template')) break;
          if (!m.isStdlib) this.convention(d.name.name, file, d.name.span, true);
          const info = this.sym('template', d.name.name, file, d.name.span, `template ${d.name.name}`);
          ms.templates.set(d.name.name, { name: d.name.name, module: m, decl: d, info, used: 0 });
          break;
        }
        default:
          break;
      }
    }
    // D-4.1 design names unique per project
    for (const [name, ds] of ms.designs) {
      for (const [om, oms] of this.modScopes) {
        if (om === m) continue;
        const other = oms.designs.get(name);
        if (other) this.err('WV4007', file, ds.decl.name.span, `invalid design inheritance: duplicate design name \`${name}\` (also in \`${om.path}\`)`);
      }
    }
  }

  private declareConst(ms: ModScope, d: A.ConstDecl, wirName: string): ConstSym {
    const m = ms.module;
    if (!m.isStdlib) this.convention(d.name.name, m.path, d.name.span, false);
    if (BUILTIN_SET.has(d.name.name)) this.err('WV3030', m.path, d.name.span, `\`${d.name.name}\` is a reserved name (builtin function)`);
    const info = this.sym('const', d.name.name, m.path, d.name.span, `const ${d.name.name}`);
    const vsym: ValueSym = { info, scope: 'const', wirName, type: T_UNKNOWN, assignable: false, what: 'constant', reads: 0 };
    const cs: ConstSym = { name: d.name.name, wirName, module: m, decl: d, status: 'new', type: T_UNKNOWN, vsym, emitted: false };
    vsym.constSym = cs;
    ms.consts.set(d.name.name, cs);
    this.constByWir.set(wirName, cs);
    return cs;
  }

  private newComp(d: A.ComponentDecl, m: Module, wirName: string, templateOwned = false): CompSym {
    const info = this.sym('component', d.name.name, m.path, d.name.span, `component ${d.name.name}`);
    const cs: CompSym = { name: d.name.name, wirName, module: m, decl: d, info, status: 'new', uses: new Set(), used: 0, templateOwned };
    this.allComps.push(cs);
    return cs;
  }

  private bindImports(m: Module): void {
    const ms = this.modScopes.get(m)!;
    for (const ri of m.imports) {
      const d = ri.decl;
      const target = ri.target ? this.modScopes.get(ri.target) : undefined;
      if (d.form === 'names') {
        for (const n of d.names) {
          const local = (n.alias ?? n.name).name;
          const span = (n.alias ?? n.name).span;
          if (!target) continue;
          const type = target.types.get(n.name.name);
          const cst = target.consts.get(n.name.name);
          const comp = target.comps.get(n.name.name);
          if (!type && !cst && !comp) {
            const all = [...target.types.keys(), ...target.consts.keys(), ...target.comps.keys()];
            const h = suggest(n.name.name, all);
            this.err('WV3017', m.path, n.name.span, `\`${n.name.name}\` is not declared in \`${target.module.path}\``, h ? `did you mean \`${h}\`?` : undefined);
            continue;
          }
          const info = this.sym('import', local, m.path, span, `import ${n.name.name} from "${target.module.path}"`);
          const imp: ImportBinding = { local, decl: n, span, info, used: 0 };
          if (type) {
            if (ms.types.has(local) || ms.importedTypes.has(local)) this.err('WV3002', m.path, span, `\`${local}\` is already declared`);
            else ms.importedTypes.set(local, { sym: type, imp });
            this.ref(m.path, n.name.span, type.info);
          }
          if (cst) {
            if (ms.consts.has(local) || ms.importedConsts.has(local)) this.err('WV3002', m.path, span, `\`${local}\` is already declared`);
            else ms.importedConsts.set(local, { sym: cst, imp });
            this.ref(m.path, n.name.span, cst.vsym.info);
          }
          if (comp) {
            if (getComponent(local)) this.err('WV3002', m.path, span, `\`${local}\` conflicts with system component \`${local}\``);
            else if (ms.comps.has(local) || ms.importedComps.has(local)) this.err('WV3002', m.path, span, `\`${local}\` is already declared`);
            else ms.importedComps.set(local, { sym: comp, imp });
            this.ref(m.path, n.name.span, comp.info);
          }
          ms.imports.push(imp);
        }
      } else if (d.name) {
        const local = d.name.name;
        if (!target) continue;
        const info = this.sym('import', local, m.path, d.name.span, `import ${d.form} ${local} from "${target.module.path}"`);
        const imp: ImportBinding = { local, decl: d, span: d.name.span, info, used: 0 };
        ms.imports.push(imp);
        if (d.form === 'design') {
          const ds = target.designs.get(local);
          if (!ds) {
            this.err('WV3017', m.path, d.name.span, `\`${local}\` is not declared in \`${target.module.path}\``, suggestHint(local, [...target.designs.keys()]));
            continue;
          }
          if (ms.designs.has(local) || ms.importedDesigns.has(local)) this.err('WV3002', m.path, d.name.span, `\`${local}\` is already declared`);
          else ms.importedDesigns.set(local, { sym: ds, imp });
          this.ref(m.path, d.name.span, ds.info);
        } else {
          const ts = target.templates.get(local);
          if (!ts) {
            this.err('WV3017', m.path, d.name.span, `\`${local}\` is not declared in \`${target.module.path}\``, suggestHint(local, [...target.templates.keys()]));
            continue;
          }
          if (ms.templates.has(local) || ms.importedTemplates.has(local)) this.err('WV3002', m.path, d.name.span, `\`${local}\` is already declared`);
          else ms.importedTemplates.set(local, { sym: ts, imp });
          this.ref(m.path, d.name.span, ts.info);
        }
      }
    }
  }

  // ----------------------------------------------------------------- lookups

  private lookupType(ms: ModScope, name: string): TypeSym | undefined {
    const t = ms.types.get(name);
    if (t) return t;
    const i = ms.importedTypes.get(name);
    if (i) {
      i.imp.used++;
      return i.sym;
    }
    return undefined;
  }

  private lookupConst(ms: ModScope, name: string): ConstSym | undefined {
    const c = ms.consts.get(name);
    if (c) return c;
    const i = ms.importedConsts.get(name);
    if (i) {
      i.imp.used++;
      return i.sym;
    }
    return undefined;
  }

  private lookupComp(c: Ctx, name: string): CompSym | undefined {
    const t = c.comps?.get(name);
    if (t) return t;
    const ms = this.modScopes.get(c.mod)!;
    const l = ms.comps.get(name);
    if (l) return l;
    const i = ms.importedComps.get(name);
    if (i) {
      i.imp.used++;
      return i.sym;
    }
    return undefined;
  }

  private lookupDesign(m: Module, name: string): DesignSym | undefined {
    const ms = this.modScopes.get(m)!;
    const d = ms.designs.get(name);
    if (d) return d;
    const i = ms.importedDesigns.get(name);
    if (i) {
      i.imp.used++;
      return i.sym;
    }
    if (name === 'base') return this.baseDesign();
    return undefined;
  }

  private baseDesign(): DesignSym | undefined {
    for (const [m, ms] of this.modScopes) if (m.path === '@webster/base') return ms.designs.get('base');
    return undefined;
  }

  private lookupTemplate(m: Module, name: string): TemplateSym | undefined {
    const ms = this.modScopes.get(m)!;
    const t = ms.templates.get(name);
    if (t) return t;
    const i = ms.importedTemplates.get(name);
    if (i) {
      i.imp.used++;
      return i.sym;
    }
    return undefined;
  }

  /** Root scope of a module: its constants (local and imported). */
  private moduleScope(m: Module): Scope {
    const ms = this.modScopes.get(m)!;
    if (ms.scope) return ms.scope;
    ms.scope = new Scope(
      undefined,
      'module',
      (name) => {
        const cs = this.lookupConst(ms, name);
        if (!cs) return undefined;
        return cs.vsym;
      },
      () => [...[...ms.consts.values()].map((c) => c.vsym), ...[...ms.importedConsts.entries()].map(([local, i]) => ({ ...i.sym.vsym, info: { ...i.sym.vsym.info, name: local } }))],
    );
    return ms.scope;
  }

  // ===================================================================== types

  private resolveTypeSym(ts: TypeSym): Type {
    if (ts.status === 'done') return ts.type;
    const alias: Type = { k: 'alias', name: ts.wirName, display: ts.name, target: T_UNKNOWN };
    if (ts.status === 'busy') {
      this.err('WV3028', ts.module.path, ts.decl.name.span, `cyclic definition: type \`${ts.name}\` refers to itself`);
      return T_UNKNOWN;
    }
    ts.status = 'busy';
    ts.type = alias;
    const target = this.typeOf(ts.decl.type, ts.module, 'alias');
    (alias as { target: Type }).target = target;
    ts.status = 'done';
    return alias;
  }

  /** Resolve a type expression. `use` describes the position for WV3037. */
  typeOf(t: A.TypeExpr, m: Module, use?: 'param' | 'state' | 'const' | 'alias' | 'event' | 'slot'): Type {
    const ms = this.modScopes.get(m)!;
    const file = m.path;
    const res = (x: A.TypeExpr): Type => {
      switch (x.kind) {
        case 'TypeName': {
          const n = x.name.name;
          if (n === 'list' || n === 'map') {
            if (!x.arg) {
              this.err('WV3004', file, x.span, `unknown type \`${n}\`; \`${n}\` takes a type argument (\`${n}<T>\`)`);
              return T_UNKNOWN;
            }
            const a = res(x.arg);
            return n === 'list' ? list(a) : map(a);
          }
          if (x.arg) this.err('WV3004', file, x.arg.span, `unknown type \`${n}<…>\`; only \`list\` and \`map\` take type arguments`);
          if (n === 'Element') return T_ELEMENT;
          if (n === 'none') return T_NONE;
          if (['bool', 'int', 'float', 'string', 'color', 'length', 'duration', 'angle', 'url', 'image', 'video', 'audio', 'asset', 'shadow', 'textstyle'].includes(n)) {
            return prim(n as PrimName);
          }
          const ts = this.lookupType(ms, n);
          if (ts) {
            ts.used++;
            this.ref(file, x.name.span, ts.info);
            return this.resolveTypeSym(ts);
          }
          const cands = [...ms.types.keys(), ...ms.importedTypes.keys(), 'bool', 'int', 'float', 'string', 'color', 'length', 'url', 'image', 'list', 'map'];
          this.err('WV3004', file, x.name.span, `unknown type \`${n}\``, suggestHint(n, cands));
          return T_UNKNOWN;
        }
        case 'TypeOptional':
          return opt(res(x.inner));
        case 'TypeParen':
          return res(x.inner);
        case 'TypeLiteral': {
          const s = constStr(x.value);
          if (s === undefined) {
            this.err('WV3034', file, x.span, '`string literal type` must be a compile-time constant');
            return T_UNKNOWN;
          }
          return lit(s);
        }
        case 'TypeRecord': {
          const f: Record<string, Type> = {};
          for (const fd of x.fields) {
            if (fd.name.name in f) this.err('WV3023', file, fd.name.span, `duplicate key \`${fd.name.name}\``);
            f[fd.name.name] = res(fd.type);
          }
          return record(f);
        }
        case 'TypeUnion': {
          const ms2 = x.members.map(res);
          const nonLit = ms2.filter((y) => {
            const s = strip(y);
            return !(s.k === 'lit' || (s.k === 'opt' && strip(s.of).k === 'lit'));
          });
          if (nonLit.length > 1) {
            this.err('WV3005', file, x.span, `type mismatch: a union may contain string literals and at most one other type, found \`${nonLit.map((y) => typeToString(y)).join('`, `')}\``);
          }
          const anyOpt = ms2.some((y) => strip(y).k === 'opt');
          const u = union(ms2.map((y) => nonOpt(y)));
          return anyOpt ? opt(u) : u;
        }
        case 'Error':
          return T_UNKNOWN;
      }
    };
    const out = res(t);
    if (use && use !== 'alias' && use !== 'slot' && containsElement(out)) {
      this.err('WV3037', file, t.span, `\`Element\` cannot be used as a ${use === 'event' ? 'event parameter' : use} type`);
    }
    return out;
  }

  // ===================================================================== constants

  private ensureConst(cs: ConstSym): void {
    if (cs.status === 'done') return;
    if (cs.status === 'busy') {
      const d = cs.decl;
      this.err('WV3028', cs.module.path, d ? d.name.span : { start: 0, end: 0 }, `cyclic definition: constant \`${cs.name}\` depends on itself`);
      cs.type = T_UNKNOWN;
      return;
    }
    cs.status = 'busy';
    if (cs.preset) {
      cs.wir = cs.preset.wir;
      cs.type = cs.preset.type;
    } else if (cs.decl) {
      const d = cs.decl;
      const m = cs.module;
      const declared = d.type ? this.typeOf(d.type, m, 'const') : undefined;
      const scope = (cs.scopeOwner as Scope | undefined) ?? this.moduleScope(m);
      const c: Ctx = { mod: m, scope, constOnly: d.name.name, where: 'const', template: !!cs.scopeOwner };
      const er = this.expr(d.value, c, declared);
      if (declared) {
        this.assign(er, declared, d.value.span, c);
        cs.type = declared;
      } else {
        if (needsAnnotation(er.type)) this.err('WV3019', m.path, d.name.span, `cannot infer the type of \`${d.name.name}\`; add a type annotation`);
        cs.type = er.type;
      }
      cs.wir = er.wir;
      if (!er.konst) this.err('WV3034', m.path, d.value.span, `\`${d.name.name}\` must be a compile-time constant`);
    }
    cs.vsym.type = cs.type;
    cs.vsym.info.detail = `const ${cs.name}: ${typeToString(cs.type)}`;
    cs.status = 'done';
    if (!cs.emitted && cs.wir) {
      cs.emitted = true;
      this.emittedConsts.push(cs);
    }
  }

  // ===================================================================== site

  private compileSite(m: Module): WirDocument | undefined {
    const ms = this.modScopes.get(m)!;
    const sites = m.ast.decls.filter((d): d is A.SiteDecl => d.kind === 'Site');
    const site = sites[0];
    if (!site) this.err('WV3007', m.path, m.ast.header?.span ?? { start: 0, end: 0 }, 'missing required property `site` on `main`: a `.wview` file needs a `site { … }` block');
    const members = new Map<string, A.SiteMember>();
    for (const mem of site?.members ?? []) {
      if (members.has(mem.key.name)) this.err('WV3023', m.path, mem.key.span, `duplicate key \`${mem.key.name}\``);
      else members.set(mem.key.name, mem);
    }
    // template (needed for defaults, design and pages)
    const tmplMember = members.get('template');
    let tsym: TemplateSym | undefined;
    let tmplArgs: A.CallArg[] = [];
    if (tmplMember) {
      const v = tmplMember.value;
      if (v.kind === 'CallExpr' && v.callee.kind === 'Name') {
        tsym = this.lookupTemplate(m, v.callee.name);
        if (!tsym) {
          this.err('WV3035', m.path, v.callee.span, `template \`${v.callee.name}\`: not found; import it with \`import template ${v.callee.name} from "…"\``);
        } else {
          tsym.used++;
          this.ref(m.path, v.callee.span, tsym.info);
          tmplArgs = v.args;
        }
      } else if (v.kind === 'Name') {
        tsym = this.lookupTemplate(m, v.name);
        if (tsym) {
          tsym.used++;
          this.ref(m.path, v.span, tsym.info);
        } else this.err('WV3035', m.path, v.span, `template \`${v.name}\`: not found`);
      } else {
        this.err('WV3005', m.path, v.span, 'type mismatch: expected a template instantiation `Template(name: value, …)`');
      }
    }
    this.templateSym = tsym;
    const tSite = tsym ? (tsym.decl.body.find((x) => x.kind === 'Site') as A.SiteDecl | undefined) : undefined;
    const tMembers = new Map<string, A.SiteMember>();
    for (const mem of tSite?.members ?? []) tMembers.set(mem.key.name, mem);

    // design (before anything that may reference tokens)
    const designMember = members.get('design');
    const colorModeMember = members.get('colorMode') ?? tMembers.get('colorMode');
    let colorMode: ColorModeLock = 'auto';
    if (colorModeMember && colorModeMember.value.kind === 'Name' && ['auto', 'light', 'dark'].includes(colorModeMember.value.name)) {
      colorMode = colorModeMember.value.name as ColorModeLock;
    }
    let designOwner: Module = m;
    let designName: A.Expr | undefined = designMember?.value;
    if (!designName && tsym) {
      const td = tMembers.get('design');
      if (td) {
        designName = td.value;
        designOwner = tsym.module;
      }
    }
    this.resolveSiteDesign(designOwner, designName, colorMode, designMember ?? colorModeMember);

    // site scope: site consts
    this.siteScope = new Scope(this.moduleScope(m), 'site');
    const siteCtx: Ctx = { mod: m, scope: this.siteScope, constOnly: 'site member', where: 'site' };

    // template instantiation (params, data slots, defaults) before site members (template provides defaults)
    let tmplScope: Scope | undefined;
    if (tsym) tmplScope = this.instantiateTemplate(tsym, tmplArgs, m, tmplMember!);

    // site members
    const meta = this.siteMeta(m, members, tMembers, tsym, tmplScope, siteCtx);
    this.siteKind = meta.kind;
    if (colorModeMember && colorMode === 'dark' && this.design && !this.design.supportsDark) {
      const file = members.get('colorMode') ? m.path : tsym!.module.path;
      this.err('WV4041', file, colorModeMember.value.span, `\`colorMode: dark\` but design \`${this.design.wir.name}\` does not support dark`);
    }

    // site constants of the entry module (all of them, in dependency order)
    for (const cs of ms.consts.values()) this.ensureConst(cs);
    for (const d of m.ast.decls) if (d.kind === 'TypeDecl') this.resolveTypeSym(ms.types.get(d.name.name)!);

    // site state
    const stateBlocks = m.ast.decls.filter((d): d is A.StateBlock => d.kind === 'State');
    for (const sb of stateBlocks) for (const sv of sb.vars) this.stateVar(sv, m, this.siteScope, 'site', this.siteState, this.siteScope);
    // template state & actions (site scope, mangled)
    if (tsym && tmplScope) this.templateStateAndActions(tsym, tmplScope);
    // site actions
    const siteActions = m.ast.decls.filter((d): d is A.ActionDecl => d.kind === 'Action');
    const syms = siteActions.map((a) => this.declareAction(a, m, this.siteScope, 'site', a.name.name, 'site'));
    for (const a of syms) this.siteActions.push(this.actionBody(a, m, this.siteScope));

    // top-level fill declarations
    const fills = m.ast.decls.filter((d): d is A.FillNode => d.kind === 'Fill');
    if (!tsym) for (const f of fills) this.err('WV3036', m.path, f.name.span, `invalid fill \`${f.name.name}\`: the site does not use a template`);

    // local components of the entry module
    this.snapshot({ mod: m, scope: this.siteScope, where: 'top' }, m.ast.span, 'top');

    // pages
    const pages = this.pages(m, tsym, tmplScope);

    // components: check all (entry first), emit reachable
    for (const cs of this.allComps) this.compBody(cs);
    const reach = new Set<CompSym>();
    const visit = (cs: CompSym): void => {
      if (reach.has(cs)) return;
      reach.add(cs);
      for (const u of cs.uses) visit(u);
    };
    for (const cs of this.pageUses) visit(cs);
    this.recursionCheck();
    const components: Record<string, WirComponent> = {};
    const emitComps = [...reach].filter((c) => c.wir).sort((a, b) => (a.wirName < b.wirName ? -1 : a.wirName > b.wirName ? 1 : 0));
    for (const c of emitComps) components[c.wirName] = c.wir!;
    const userComps = this.allComps.filter((x) => !x.module.isStdlib);
    if (userComps.length > COMPILER_LIMITS.maxComponents) {
      const over = userComps[COMPILER_LIMITS.maxComponents]!;
      this.err('WV5011', over.module.path, over.decl.name.span, `project has more than 500 components (${userComps.length})`);
    }

    if (!this.design) return undefined;
    const design: WirDesign = this.design.wir;
    const consts: WirConst[] = this.emittedConsts.filter((c) => c.wir).map((c) => ({ name: c.wirName, type: toWirType(c.type), value: c.wir! }));
    const doc: WirDocument = {
      wir: '1.0',
      lang: this.project.effectiveVersion,
      site: meta.meta,
      design,
      types: {},
      consts,
      state: this.siteState,
      actions: this.siteActions,
      components,
      pages,
      assets: this.assetOrder.map((p) => this.assets.get(p)!),
      sources: this.sources,
    };
    // types referenced by the document (+ all types of the entry module)
    const refs = new Set<string>();
    collectTypeRefs(doc, refs);
    for (const ts of ms.types.values()) if (ts.status === 'done') refs.add(ts.wirName);
    const allTypes = new Map<string, TypeSym>();
    for (const s of this.modScopes.values()) for (const t of s.types.values()) allTypes.set(t.wirName, t);
    const pending = [...refs];
    const types: Record<string, WirType> = {};
    while (pending.length) {
      const n = pending.pop()!;
      if (n in types) continue;
      const ts = allTypes.get(n);
      if (!ts) continue;
      const t = this.resolveTypeSym(ts);
      const w = toWirType(strip(t));
      types[n] = w;
      const more = new Set<string>();
      collectTypeRefs(w, more);
      for (const x of more) if (!(x in types)) pending.push(x);
    }
    doc.types = Object.fromEntries(Object.keys(types).sort().map((k) => [k, types[k]!]));
    return doc;
  }

  private resolveSiteDesign(owner: Module, nameExpr: A.Expr | undefined, colorMode: ColorModeLock, at: A.SiteMember | undefined): void {
    const chainSyms: DesignSym[] = [];
    let start: DesignSym | undefined;
    let ok = true;
    if (nameExpr) {
      if (nameExpr.kind !== 'Name') {
        this.err('WV3005', owner.path, nameExpr.span, 'type mismatch: expected a design name');
        ok = false;
      } else {
        start = this.lookupDesign(owner, nameExpr.name);
        if (!start) {
          const ms = this.modScopes.get(owner)!;
          this.err('WV4007', owner.path, nameExpr.span, `invalid design inheritance: unknown design \`${nameExpr.name}\``, suggestHint(nameExpr.name, [...ms.importedDesigns.keys(), 'base']));
          ok = false;
        } else {
          start.used++;
          this.ref(owner.path, nameExpr.span, start.info);
        }
      }
    }
    const base = this.baseDesign();
    if (!base) throw new Error('@webster/base is not registered');
    if (!start || !ok) start = base;
    const seen = new Set<DesignSym>();
    let cur: DesignSym | undefined = start;
    while (cur) {
      if (seen.has(cur)) {
        this.err('WV4007', cur.module.path, cur.decl.name.span, `invalid design inheritance: \`extends\` cycle through \`${cur.name}\``);
        break;
      }
      seen.add(cur);
      chainSyms.unshift(cur);
      if (cur === base) break;
      const ext: A.Ident | undefined = cur.decl.extends;
      let next: DesignSym | undefined;
      if (!ext) next = base;
      else {
        next = this.lookupDesign(cur.module, ext.name);
        if (!next) {
          this.err('WV4007', cur.module.path, ext.span, `invalid design inheritance: unknown design \`${ext.name}\``);
          next = base;
        } else {
          next.used++;
          this.ref(cur.module.path, ext.span, next.info);
        }
      }
      cur = next;
    }
    if (chainSyms[0] !== base) chainSyms.unshift(base);
    if (chainSyms.length > 8) {
      const leaf = chainSyms[chainSyms.length - 1]!;
      this.err('WV4007', leaf.module.path, leaf.decl.name.span, `invalid design inheritance: chain of ${chainSyms.length} designs is longer than 8`);
      chainSyms.splice(1, chainSyms.length - 8);
    }
    const chain: ChainEntry[] = chainSyms.map((d) => ({ name: d.name, decl: d.decl, file: d.module.path, trusted: d.module.isStdlib }));
    const reportAt = at ? { file: owner.path, span: at.value.span } : this.entry ? { file: this.entry.path, span: this.entry.ast.header?.span ?? { start: 0, end: 0 } } : undefined;
    this.design = resolveDesign(
      {
        chain,
        colorMode,
        diags: this.diags,
        registerAsset: (path, file, span) => this.registerAsset(path, file, span, 'font')?.id,
        ...(reportAt ? { reportAt } : {}),
      },
      baseTable(),
    );
    for (const k of this.design.tokenKeys()) {
      const def = this.design.definition(k);
      const v = this.design.tables.light?.get(k);
      const info = this.sym('token', `$${k}`, def && !def.file.startsWith('@webster/') ? def.file : '', def?.span ?? { start: 0, end: 0 }, `$${k}: ${tokenText(v)}`, def?.design);
      this.tokenSyms.set(k, info);
    }
  }

  private tokenSyms = new Map<string, SymbolInfo>();

  private siteMeta(
    m: Module,
    members: Map<string, A.SiteMember>,
    tMembers: Map<string, A.SiteMember>,
    tsym: TemplateSym | undefined,
    tmplScope: Scope | undefined,
    siteCtx: Ctx,
  ): { meta: WirSiteMeta; kind: SiteKind } {
    const known = new Set(['title', 'description', 'kind', 'design', 'template', 'lang', 'visibility', 'colorMode', 'cover', 'tags', 'storyHours']);
    const get = (key: string): { mem: A.SiteMember; ctx: Ctx; file: string } | undefined => {
      const s = members.get(key);
      if (s) return { mem: s, ctx: siteCtx, file: m.path };
      const t = tMembers.get(key);
      if (t && tsym && tmplScope) return { mem: t, ctx: { mod: tsym.module, scope: tmplScope, constOnly: 'site member', where: 'site', template: true }, file: tsym.module.path };
      return undefined;
    };
    for (const [k, mem] of [...members, ...tMembers]) {
      if (!known.has(k)) {
        const file = members.get(k) === mem ? m.path : tsym!.module.path;
        this.err('WV3006', file, mem.key.span, `unknown property \`${k}\` on \`site\``, suggestHint(k, [...known]));
      }
    }
    const value = (key: string, exp: Type): { er: ER; v: CVal | undefined; file: string; span: Span } | undefined => {
      const g = get(key);
      if (!g) return undefined;
      this.hover(g.file, g.mem.key.span, `site.${key}: ${typeToString(exp)}`);
      const er = this.expr(g.mem.value, g.ctx, exp);
      this.assign(er, exp, g.mem.value.span, g.ctx);
      if (!er.konst) {
        this.err('WV3034', g.file, g.mem.value.span, `\`site.${key}\` must be a compile-time constant`);
        return undefined;
      }
      return { er, v: this.cval(er.wir), file: g.file, span: g.mem.value.span };
    };
    const meta: WirSiteMeta = { title: '', kind: 'page', lang: 'ko-KR' };
    const title = value('title', T_STRING);
    if (!title && !members.get('title') && !tMembers.get('title')) {
      const site = m.ast.decls.find((d) => d.kind === 'Site');
      if (site) this.err('WV3007', m.path, { start: site.span.start, end: site.span.start + 4 }, 'missing required property `title` on `site`');
    }
    if (title?.v && title.v.t === 'string') {
      const n = cpLen(title.v.v);
      if (n < 1 || n > 120) this.err('WV3042', title.file, title.span, `value ${n} characters out of range [1, 120] for \`site.title\``);
      meta.title = title.v.v;
    }
    const desc = value('description', T_STRING);
    if (desc?.v && desc.v.t === 'string') {
      const n = cpLen(desc.v.v);
      if (n > 500) this.err('WV3042', desc.file, desc.span, `value ${n} characters out of range [0, 500] for \`site.description\``);
      meta.description = desc.v.v;
    }
    const kind = value('kind', SITE_KIND_T);
    if (kind?.v && (kind.v.t === 'enum' || kind.v.t === 'string')) meta.kind = kind.v.v as SiteKind;
    const lang = value('lang', T_STRING);
    if (lang?.v && lang.v.t === 'string') {
      if (!LANG_RE.test(lang.v.v)) this.err('WV3042', lang.file, lang.span, `value "${snippet(lang.v.v)}" out of range [BCP 47, BCP 47] for \`site.lang\``, 'use a BCP 47 language tag such as `ko-KR` or `en`');
      else meta.lang = lang.v.v;
    }
    const vis = value('visibility', VISIBILITY_T);
    if (vis?.v && (vis.v.t === 'enum' || vis.v.t === 'string')) meta.visibility = vis.v.v as Visibility;
    value('colorMode', COLOR_MODE_T);
    const cover = value('cover', T_IMAGE);
    if (cover && cover.er.wir.k === 'asset') meta.cover = { k: 'asset', id: cover.er.wir.id };
    else if (cover) this.err('WV3005', cover.file, cover.span, 'type mismatch: expected `asset("…")` for `site.cover`');
    const tags = value('tags', list(T_STRING));
    if (tags?.v && tags.v.t === 'list') {
      const out: string[] = [];
      if (tags.v.items.length > 10) this.err('WV3042', tags.file, tags.span, `value ${tags.v.items.length} tags out of range [0, 10] for \`site.tags\``);
      for (const it of tags.v.items) {
        if (it.t !== 'string') continue;
        const n = cpLen(it.v);
        if (n < 1 || n > 40 || /[\s#,/]/u.test(it.v) || it.v !== it.v.toLowerCase()) {
          this.err('WV3042', tags.file, tags.span, `value "${snippet(it.v)}" out of range for \`site.tags\`: tags are 1–40 lowercase characters without whitespace, \`#\`, \`,\` or \`/\``);
        }
        out.push(it.v);
      }
      if (out.length) meta.tags = out;
    }
    const hours = value('storyHours', T_INT);
    if (hours) {
      if (meta.kind !== 'story') {
        const g = get('storyHours')!;
        this.err('WV3006', g.file, g.mem.key.span, 'unknown property `storyHours` on `site`; it is only allowed for `kind: story`');
      } else if (hours.v && hours.v.t === 'int') {
        if (hours.v.v < 1 || hours.v.v > 168) this.err('WV3042', hours.file, hours.span, `value ${hours.v.v} out of range [1, 168] for \`site.storyHours\``);
        else meta.storyHours = hours.v.v;
      }
    }
    if (meta.kind === 'story' && meta.storyHours === undefined && !hours) meta.storyHours = 24;
    if (tsym) {
      const from = tsym.module.path;
      meta.template = { name: tsym.name, from };
    }
    return { meta, kind: meta.kind };
  }

  // ===================================================================== templates

  private tmplComps = new Map<string, CompSym>();
  private tmplElementSlots = new Set<string>();

  private instantiateTemplate(tsym: TemplateSym, args: A.CallArg[], site: Module, member: A.SiteMember): Scope {
    const tm = tsym.module;
    const tq = tm.qualifier;
    const scope = new Scope(this.moduleScope(tm), 'template');
    const siteCtx: Ctx = { mod: site, scope: this.siteScope, constOnly: 'template argument', where: 'site' };
    const given = new Map<string, A.CallArg>();
    for (const a of args) {
      if (!a.key) {
        this.err('WV3035', site.path, a.span, `template \`${tsym.name}\`: arguments must be named (\`name: value\`)`);
        continue;
      }
      if (given.has(a.key.name)) this.err('WV3023', site.path, a.key.span, `duplicate key \`${a.key.name}\``);
      given.set(a.key.name, a);
    }
    const params = tsym.decl.params ?? [];
    for (const g of given.keys()) {
      if (!params.some((p) => p.name.name === g)) {
        const a = given.get(g)!;
        this.err('WV3035', site.path, a.key!.span, `template \`${tsym.name}\`: unknown parameter \`${g}\``, suggestHint(g, params.map((p) => p.name.name)));
      }
    }
    const tmplCtx: Ctx = { mod: tm, scope, constOnly: 'template parameter default', where: 'const', template: true };
    for (const p of params) {
      const t = this.typeOf(p.type, tm, 'param');
      const a = given.get(p.name.name);
      let wir: WirExpr | undefined;
      if (a) {
        const er = this.expr(a.value, siteCtx, t);
        this.assign(er, t, a.value.span, siteCtx);
        if (!er.konst) this.err('WV3034', site.path, a.value.span, `\`template argument ${p.name.name}\` must be a compile-time constant`);
        wir = er.wir;
      } else if (p.default) {
        const er = this.expr(p.default, tmplCtx, t);
        this.assign(er, t, p.default.span, tmplCtx);
        wir = er.wir;
      } else if (isOptional(t)) {
        wir = { k: 'lit', t: 'none', v: null };
      } else {
        this.err('WV3035', site.path, member.value.span, `template \`${tsym.name}\`: missing required parameter \`${p.name.name}\``);
        wir = undefined;
      }
      this.templateValue(scope, tm, p.name, `${tq}::${p.name.name}`, t, wir, 'templateParam', 'template parameter');
    }
    // slots
    const slotDecls = tsym.decl.body.filter((x): x is A.SlotDecl => x.kind === 'SlotDecl');
    const fills = (site.ast.decls.filter((d) => d.kind === 'Fill') as A.FillNode[]);
    const fillByName = new Map<string, A.FillNode>();
    for (const f of fills) {
      if (fillByName.has(f.name.name)) {
        this.err('WV3036', site.path, f.name.span, `invalid fill \`${f.name.name}\`: duplicate fill`);
        continue;
      }
      fillByName.set(f.name.name, f);
      const sd = slotDecls.find((s) => s.name.name === f.name.name);
      if (!sd) {
        this.err('WV3036', site.path, f.name.span, `invalid fill \`${f.name.name}\`: template \`${tsym.name}\` has no slot \`${f.name.name}\``, suggestHint(f.name.name, slotDecls.map((s) => s.name.name)));
        continue;
      }
      if (!!sd.type !== !!f.value) {
        this.err('WV3036', site.path, f.name.span, `invalid fill \`${f.name.name}\`: \`${f.name.name}\` is ${sd.type ? 'a data slot; write `fill ' + f.name.name + ' = value`' : 'an element slot; write `fill ' + f.name.name + ' { … }`'}`);
      }
    }
    const seenSlot = new Set<string>();
    for (const sd of slotDecls) {
      if (seenSlot.has(sd.name.name)) this.err('WV3002', tm.path, sd.name.span, `\`${sd.name.name}\` is already declared`);
      seenSlot.add(sd.name.name);
      const f = fillByName.get(sd.name.name);
      if (sd.type) {
        const t = this.typeOf(sd.type, tm, 'slot');
        let wir: WirExpr | undefined;
        if (f && f.value) {
          const er = this.expr(f.value, { ...siteCtx, constOnly: 'data fill' }, t);
          this.assign(er, t, f.value.span, siteCtx);
          if (!er.konst) this.err('WV3034', site.path, f.value.span, `\`fill ${sd.name.name}\` must be a compile-time constant`);
          wir = er.wir;
        } else if (sd.default) {
          const er = this.expr(sd.default, tmplCtx, t);
          this.assign(er, t, sd.default.span, tmplCtx);
          wir = er.wir;
        } else {
          this.err('WV3035', site.path, member.value.span, `template \`${tsym.name}\`: data slot \`${sd.name.name}\` requires \`fill ${sd.name.name} = …\``);
        }
        this.templateValue(scope, tm, sd.name, `${tq}::${sd.name.name}`, t, wir, 'dataSlot', 'data slot');
      } else {
        this.tmplElementSlots.add(sd.name.name);
        const info = this.sym('slot', sd.name.name, tm.path, sd.name.span, `slot ${sd.name.name}`, tsym.name);
        if (f) this.ref(site.path, f.name.span, info);
        if (f && f.children) {
          const fc: Ctx = { mod: site, scope: this.siteScope, where: 'children' };
          this.templateFills.set(sd.name.name, this.children(f.children, fc, undefined).nodes);
        }
      }
    }
    // template body: types, consts, components
    const tms = this.modScopes.get(tm)!;
    for (const item of tsym.decl.body) {
      if (item.kind === 'TypeDecl') {
        if (tms.types.has(item.name.name)) this.err('WV3002', tm.path, item.name.span, `\`${item.name.name}\` is already declared`);
        else {
          const info = this.sym('type', item.name.name, tm.path, item.name.span, `type ${item.name.name}`);
          const ts: TypeSym = { name: item.name.name, wirName: `${tq}::${item.name.name}`, module: tm, decl: item, status: 'new', type: T_UNKNOWN, info, used: 0 };
          tms.types.set(item.name.name, ts);
        }
      } else if (item.kind === 'Component') {
        if (getComponent(item.name.name)) this.err('WV3002', tm.path, item.name.span, `\`${item.name.name}\` conflicts with system component \`${item.name.name}\``);
        const cs = this.newComp(item, tm, `${tq}::${item.name.name}`, true);
        this.tmplComps.set(item.name.name, cs);
      }
    }
    for (const item of tsym.decl.body) {
      if (item.kind === 'Const') {
        if (scope.vars.has(item.name.name)) {
          this.err('WV3002', tm.path, item.name.span, `\`${item.name.name}\` is already declared`);
          continue;
        }
        const cs = this.declareConst(tms, item, `${tq}::${item.name.name}`);
        tms.consts.delete(item.name.name);
        cs.scopeOwner = scope;
        cs.vsym.templateValue = true;
        scope.vars.set(item.name.name, cs.vsym);
      }
    }
    for (const v of scope.vars.values()) if (v.constSym) this.ensureConst(v.constSym);
    return scope;
  }

  private templateValue(scope: Scope, tm: Module, name: A.Ident, wirName: string, t: Type, wir: WirExpr | undefined, kind: SymbolKind, what: string): void {
    if (scope.vars.has(name.name)) {
      this.err('WV3002', tm.path, name.span, `\`${name.name}\` is already declared`);
      return;
    }
    const info = this.sym(kind, name.name, tm.path, name.span, `${what} ${name.name}: ${typeToString(t)}`);
    const vsym: ValueSym = { info, scope: 'const', wirName, type: t, assignable: false, what, reads: 0, templateValue: true };
    const cs: ConstSym = { name: name.name, wirName, module: tm, decl: undefined, status: 'new', type: t, vsym, emitted: false, preset: { wir: wir ?? { k: 'lit', t: 'none', v: null }, type: t } };
    vsym.constSym = cs;
    this.constByWir.set(wirName, cs);
    scope.vars.set(name.name, vsym);
    if (wir) this.ensureConst(cs);
  }

  private tmplScopeForPages?: Scope;

  private templateStateAndActions(tsym: TemplateSym, scope: Scope): void {
    const tm = tsym.module;
    const taken = new Set(this.siteState.map((s) => s.name));
    const entryState = this.entry ? this.entry.ast.decls.filter((d): d is A.StateBlock => d.kind === 'State').flatMap((b) => b.vars.map((v) => v.name.name)) : [];
    for (const n of entryState) taken.add(n);
    const mangle = (n: string): string => {
      let w = `${tsym.name}_${n}`;
      for (let i = 2; taken.has(w); i++) w = `${tsym.name}_${n}_${i}`;
      taken.add(w);
      return w;
    };
    for (const item of tsym.decl.body) {
      if (item.kind === 'State') for (const sv of item.vars) this.stateVar(sv, tm, scope, 'site', this.siteState, scope, mangle(sv.name.name));
    }
    const acts = tsym.decl.body.filter((x): x is A.ActionDecl => x.kind === 'Action');
    const syms = acts.map((a) => this.declareAction(a, tm, scope, 'site', mangle(a.name.name), 'template'));
    for (const a of syms) this.siteActions.push(this.actionBody(a, tm, scope));
    this.tmplScopeForPages = scope;
  }

  // ===================================================================== state & actions

  private stateVar(sv: A.StateVar, m: Module, initScope: Scope, wirScope: 'site' | 'page' | 'comp', out: WirStateVar[], declScope: Scope, wirName = sv.name.name): void {
    const name = sv.name.name;
    if (!m.isStdlib) this.convention(name, m.path, sv.name.span, false);
    if (BUILTIN_SET.has(name)) this.err('WV3030', m.path, sv.name.span, `\`${name}\` is a reserved name (builtin function)`);
    if (declScope.vars.has(name)) {
      this.err('WV3002', m.path, sv.name.span, `\`${name}\` is already declared`);
      return;
    }
    const declared = sv.type ? this.typeOf(sv.type, m, 'state') : undefined;
    const c: Ctx = { mod: m, scope: initScope, where: 'state' };
    const er = this.expr(sv.init, c, declared);
    let t: Type;
    if (declared) {
      this.assign(er, declared, sv.init.span, c);
      t = declared;
    } else {
      if (needsAnnotation(er.type)) this.err('WV3019', m.path, sv.name.span, `cannot infer the type of \`${name}\`; add a type annotation`);
      t = er.type;
    }
    const info = this.sym('state', name, m.path, sv.name.span, `state ${name}: ${typeToString(t)}`);
    const vs: ValueSym = { info, scope: wirScope, wirName, type: t, assignable: true, what: 'state', reads: 0 };
    declScope.vars.set(name, vs);
    this.stateSyms.push(vs);
    out.push({ name: wirName, type: toWirType(t), init: er.wir });
  }

  private declareAction(a: A.ActionDecl, m: Module, scope: Scope, wirScope: 'site' | 'page' | 'comp', wirName: string, container: string): ActionSym {
    const name = a.name.name;
    if (!m.isStdlib) this.convention(name, m.path, a.name.span, false);
    if (STMT_KEYWORDS.has(name)) this.err('WV3030', m.path, a.name.span, `\`${name}\` is a reserved name (statement keyword)`);
    if (scope.actions.has(name)) this.err('WV3002', m.path, a.name.span, `\`${name}\` is already declared`);
    const params = this.params(a.params, m, 'action parameter', container);
    const info = this.sym('action', name, m.path, a.name.span, `action ${name}(${params.map((p) => `${p.name}: ${typeToString(p.type)}`).join(', ')})`, container);
    const as: ActionSym = { name, wirName, wirScope, decl: a, params, info, invokes: false, calls: [], used: 0, file: m.path };
    if (!scope.actions.has(name)) scope.actions.set(name, as);
    this.allActions.push(as);
    return as;
  }

  private params(ps: A.Param[], m: Module, what: string, container: string): ParamSig[] {
    const out: ParamSig[] = [];
    const seen = new Set<string>();
    for (const p of ps) {
      const name = p.name.name;
      if (seen.has(name)) this.err('WV3002', m.path, p.name.span, `\`${name}\` is already declared`);
      seen.add(name);
      if (!m.isStdlib) this.convention(name, m.path, p.name.span, false);
      if (BUILTIN_SET.has(name)) this.err('WV3030', m.path, p.name.span, `\`${name}\` is a reserved name (builtin function)`);
      const t = this.typeOf(p.type, m, 'param');
      const sig: ParamSig = { name, type: t, required: !p.default && !isOptional(t), span: p.name.span, info: this.sym(what === 'parameter' ? 'prop' : 'param', name, m.path, p.name.span, `${name}: ${typeToString(t)}`, container) };
      if (p.default) {
        const c: Ctx = { mod: m, scope: this.moduleScope(m), constOnly: `default of \`${name}\``, where: 'const' };
        const er = this.expr(p.default, c, t);
        this.assign(er, t, p.default.span, c);
        if (!er.konst) this.err('WV3034', m.path, p.default.span, `\`default of ${name}\` must be a compile-time constant`);
        sig.default = er.wir;
      }
      out.push(sig);
    }
    return out;
  }

  private actionBody(a: ActionSym, m: Module, scope: Scope, comp?: CompSym, page?: PageInfo): WirAction {
    const local = new Scope(scope, 'action');
    for (const p of a.params) {
      const outer = scope.lookup(p.name);
      if (outer && (outer.what === 'state' || outer.what === 'constant')) this.err('WV3029', m.path, p.span, `\`${p.name}\` shadows ${outer.what} \`${p.name}\``);
      local.vars.set(p.name, { info: p.info, scope: 'local', wirName: p.name, type: p.type, assignable: false, what: 'action parameter', reads: 0 });
    }
    const c: Ctx = { mod: m, scope: local, inStmt: true, action: a, where: 'statements', ...(comp ? { comp } : {}), ...(page ? { page } : {}) };
    this.snapshot(c, a.decl.body.span, 'statements');
    const body = this.stmts(a.decl.body.stmts, c);
    // action parameter defaults are filled in at call sites (wir.md §6.2: `call` args are positional, arity = params)
    a.wir = { name: a.wirName, params: a.params.map((p) => ({ name: p.name, type: toWirType(p.type) })), body };
    return a.wir;
  }

  // ===================================================================== pages

  private pageUses: CompSym[] = [];

  private pages(m: Module, tsym: TemplateSym | undefined, tmplScope: Scope | undefined): WirPage[] {
    interface P {
      decl: A.PageDecl;
      mod: Module;
      template: boolean;
    }
    const sitePages = m.ast.decls.filter((d): d is A.PageDecl => d.kind === 'Page');
    const tPages = tsym ? tsym.decl.body.filter((x): x is A.PageDecl => x.kind === 'Page') : [];
    const order: P[] = [];
    const used = new Set<A.PageDecl>();
    const seenT = new Set<string>();
    for (const tp of tPages) {
      if (seenT.has(tp.name.name)) {
        this.err('WV3002', tsym!.module.path, tp.name.span, `\`${tp.name.name}\` is already declared`);
        continue;
      }
      seenT.add(tp.name.name);
      const override = sitePages.find((sp) => sp.name.name === tp.name.name);
      if (override) {
        used.add(override);
        this.err('WV4404', m.path, override.name.span, `page \`${override.name.name}\` overrides the template page`);
        order.push({ decl: override, mod: m, template: false });
      } else order.push({ decl: tp, mod: tsym!.module, template: true });
    }
    const seen = new Set<string>(order.map((p) => p.decl.name.name));
    for (const sp of sitePages) {
      if (used.has(sp)) continue;
      if (seen.has(sp.name.name)) {
        this.err('WV3002', m.path, sp.name.span, `\`${sp.name.name}\` is already declared`);
        continue;
      }
      seen.add(sp.name.name);
      order.push({ decl: sp, mod: m, template: false });
    }
    // options needed for the linear order (hidden pages)
    const hiddenOf = (p: A.PageDecl): boolean => {
      const h = p.options?.find((o) => o.key.name === 'hidden');
      return !!h && h.value.kind === 'Bool' && h.value.value;
    };
    this.pageIds = order.map((p) => p.decl.name.name);
    this.pageLinear = order.filter((p) => !hiddenOf(p.decl)).map((p) => p.decl.name.name);
    if (order.length === 0) {
      this.err('WV4202', m.path, m.ast.decls.find((d) => d.kind === 'Site')?.span ?? { start: 0, end: 0 }, 'site has no pages', undefined, 'error');
    }
    if (order.length > COMPILER_LIMITS.maxPages) this.err('WV5005', m.path, order[COMPILER_LIMITS.maxPages]!.decl.name.span, `site has more than 50 pages (${order.length})`);
    if (this.siteKind === 'story' && order.length > 30) this.err('WV4207', m.path, order[30]!.decl.name.span, 'stories should have at most 30 pages');
    const slugs = new Map<string, string>();
    const out: WirPage[] = [];
    order.forEach((p, i) => {
      this.tick();
      const parent = p.template ? (this.tmplScopeForPages ?? tmplScope ?? this.siteScope) : this.siteScope;
      const page = this.page(p.decl, p.mod, parent, i, p.template, slugs);
      if (page) out.push(page);
    });
    // WV4201: first page starts with Section(fill: viewport)
    const first = out.find((p) => !p.options?.hidden);
    if (first) {
      const n = first.body[0];
      const okFirst = n && n.n === 'el' && n.type === 'Section' && (() => {
        const f = n.props.fill;
        return !!f && 'k' in f && f.k === 'lit' && f.t === 'enum' && f.v === 'viewport';
      })();
      if (!okFirst) {
        const src = order.find((p) => p.decl.name.name === first.id)!;
        this.err('WV4201', src.mod.path, src.decl.name.span, 'the first page should start with `Section(fill: viewport)`');
      }
    }
    return out;
  }

  private page(d: A.PageDecl, m: Module, parent: Scope, index: number, template: boolean, slugs: Map<string, string>): WirPage | undefined {
    const id = d.name.name;
    const file = m.path;
    if (!m.isStdlib) this.convention(id, file, d.name.span, false);
    if (RESERVED_PAGE_IDS.has(id)) this.err('WV3030', file, d.name.span, `\`${id}\` is a reserved name (\`navigate ${id}\`)`);
    if (id.length > 64) this.err('WV3050', file, d.name.span, `page id \`${snippet(id)}\` is longer than 64 characters`);
    this.sym('page', id, file, d.name.span, `page ${id}${d.title ? ` "${constStr(d.title) ?? ''}"` : ''}`);
    let title = id;
    if (d.title) {
      const t = constStr(d.title);
      if (t === undefined) this.err('WV3034', file, d.title.span, '`page title` must be a compile-time constant');
      else {
        title = t;
        if (cpLen(t) > 120) this.err('WV3042', file, d.title.span, `value ${cpLen(t)} characters out of range [0, 120] for \`page title\``);
        if (t.trim() === '') this.err('WV4110', file, d.title.span, `page \`${id}\` has an empty title`);
      }
    }
    // options
    const options: WirPageOptions = {};
    let slug: string | undefined;
    const seenOpt = new Set<string>();
    const optCtx: Ctx = { mod: m, scope: parent, constOnly: 'page option', where: 'const' };
    for (const o of d.options ?? []) {
      const k = o.key.name;
      if (seenOpt.has(k)) this.err('WV3023', file, o.key.span, `duplicate key \`${k}\``);
      seenOpt.add(k);
      const exp = k === 'transition' ? TRANSITION_T : k === 'slug' ? T_STRING : k === 'colorMode' ? COLOR_MODE_T : k === 'hidden' ? T_BOOL : undefined;
      if (!exp) {
        this.err('WV3006', file, o.key.span, `unknown property \`${k}\` on \`page\``, suggestHint(k, ['transition', 'slug', 'colorMode', 'hidden']));
        continue;
      }
      const er = this.expr(o.value, optCtx, exp);
      this.assign(er, exp, o.value.span, optCtx);
      if (!er.konst) {
        this.err('WV3034', file, o.value.span, `\`page option ${k}\` must be a compile-time constant`);
        continue;
      }
      const v = this.cval(er.wir);
      if (!v) continue;
      if (k === 'transition' && (v.t === 'enum' || v.t === 'string')) options.transition = v.v as WirPageOptions['transition'] & string;
      if (k === 'colorMode' && (v.t === 'enum' || v.t === 'string')) {
        options.colorMode = v.v as ColorModeLock;
        if (v.v === 'dark' && this.design && !this.design.supportsDark) this.err('WV4041', file, o.value.span, `\`colorMode: dark\` but design \`${this.design.wir.name}\` does not support dark`);
      }
      if (k === 'hidden' && v.t === 'bool') options.hidden = v.v;
      if (k === 'slug' && v.t === 'string') {
        if (!SLUG_RE.test(v.v)) this.err('WV3042', file, o.value.span, `value "${snippet(v.v)}" out of range for \`slug\`: expected \`[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?\``);
        else {
          if (slugs.has(v.v)) this.err('WV3002', file, o.value.span, `\`${v.v}\` is already declared (slug of page \`${slugs.get(v.v)}\`)`);
          slug = v.v;
        }
      }
    }
    if (!slug) {
      let s = id.toLowerCase().replace(/_/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/g, '');
      if (!SLUG_RE.test(s)) s = 'page';
      let cand = s;
      for (let i = 2; slugs.has(cand); i++) cand = `${s.slice(0, 60)}-${i}`;
      slug = cand;
    }
    slugs.set(slug, id);
    const li = this.pageLinear.indexOf(id);
    const pinfo: PageInfo = {
      id,
      index,
      linearIndex: li,
      linearCount: this.pageLinear.length,
      hidden: li < 0,
      file,
      headings: [],
      h1: 0,
      nodes: 0,
    };
    const scope = new Scope(parent, 'page');
    const state: WirStateVar[] = [];
    for (const item of d.body) if (item.kind === 'State') for (const sv of item.vars) this.stateVar(sv, m, scope, 'page', state, scope);
    const acts = d.body.filter((x): x is A.ActionDecl => x.kind === 'Action').map((a) => this.declareAction(a, m, scope, 'page', a.name.name, id));
    const c: Ctx = { mod: m, scope, page: pinfo, where: 'children', ...(template ? { template: true, comps: this.tmplComps } : {}) };
    const actions = acts.map((a) => this.actionBody(a, m, scope, undefined, pinfo));
    this.snapshot(c, d.span, 'children');
    const kids = d.body.filter((x): x is A.Child => x.kind !== 'State' && x.kind !== 'Action');
    const body = this.children(kids, c, undefined).nodes;
    if (body.length === 0) this.err('WV4202', file, d.name.span, `page \`${id}\` has no content`);
    if (pinfo.nodes > 5000) this.err('WV4208', file, d.name.span, `page \`${id}\` renders more than 5 000 nodes`);
    const page: WirPage = { id, title, slug, state, actions, body };
    if (Object.keys(options).length) page.options = options;
    if (this.opts.spans) {
      const si = this.sourceIndex.get(file);
      if (si !== undefined) {
        const p = m.lineMap.position(d.span.start);
        page.span = [si, p.line, p.col];
      }
    }
    return page;
  }

  // ===================================================================== components

  private compSig(cs: CompSym): NonNullable<CompSym['sig']> {
    if (cs.sig) return cs.sig;
    const m = cs.module;
    const d = cs.decl;
    const params = this.params(d.params ?? [], m, 'parameter', cs.name);
    const events: EventSig[] = [];
    for (const item of d.body) {
      if (item.kind !== 'Event') continue;
      const name = item.name.name;
      if (events.some((e) => e.name === name)) this.err('WV3002', m.path, item.name.span, `\`${name}\` is already declared`);
      if (!m.isStdlib) this.convention(name, m.path, item.name.span, false);
      const ps = item.params.map((p) => ({ name: p.name.name, type: this.typeOf(p.type, m, 'event') }));
      const info = this.sym('event', name, m.path, item.name.span, `event ${name}(${ps.map((p) => `${p.name}: ${typeToString(p.type)}`).join(', ')})`, cs.name);
      events.push({ name, params: ps, info });
    }
    const slots: string[] = [];
    const scan = (items: readonly A.AnyNode[]): void => {
      for (const it of items) {
        if (it.kind === 'SlotOutlet') {
          const n = it.name?.name ?? 'default';
          if (!slots.includes(n)) {
            slots.push(n);
            this.sym('slot', n, m.path, it.name?.span ?? it.span, `slot ${n}`, cs.name);
          }
          if (it.fallback) scan(it.fallback);
        } else if (it.kind === 'Element') scan(it.children ?? []);
        else if (it.kind === 'IfChild') {
          for (const b of it.branches) scan(b.children);
          if (it.else) scan(it.else.children);
        } else if (it.kind === 'ForChild') scan(it.children);
        else if (it.kind === 'Fill') scan(it.children ?? []);
      }
    };
    scan(d.body);
    cs.sig = { params, events, slots };
    cs.info.detail = `component ${cs.name}(${params.map((p) => `${p.name}: ${typeToString(p.type)}${p.default ? ' = …' : ''}`).join(', ')})`;
    return cs.sig;
  }

  private compBody(cs: CompSym): void {
    if (cs.status !== 'new') return;
    cs.status = 'busy';
    const sig = this.compSig(cs);
    const m = cs.module;
    const propScope = new Scope(this.moduleScope(m), 'component');
    for (const p of sig.params) propScope.vars.set(p.name, { info: p.info, scope: 'prop', wirName: p.name, type: p.type, assignable: false, what: 'parameter', reads: 0 });
    const scope = new Scope(propScope, 'component');
    const state: WirStateVar[] = [];
    for (const item of cs.decl.body) if (item.kind === 'State') for (const sv of item.vars) this.stateVar(sv, m, scope, 'comp', state, scope);
    const acts = cs.decl.body.filter((x): x is A.ActionDecl => x.kind === 'Action').map((a) => this.declareAction(a, m, scope, 'comp', a.name.name, cs.name));
    const c: Ctx = { mod: m, scope, comp: cs, where: 'children', ...(cs.templateOwned ? { comps: this.tmplComps } : {}) };
    const actions = acts.map((a) => this.actionBody(a, m, scope, cs));
    this.snapshot(c, cs.decl.span, 'children');
    const kids = cs.decl.body.filter((x): x is A.Child => x.kind !== 'State' && x.kind !== 'Action' && x.kind !== 'Event');
    const r = this.children(kids, c, undefined);
    const body = r.nodes;
    const first = body.length === 1 ? body[0] : undefined;
    if (first && first.n === 'el') cs.root = first.type;
    cs.hasText = r.info.text;
    const wc: WirComponent = {
      name: cs.wirName,
      params: sig.params.map((p) => toWirParam(p)),
      events: sig.events.map((e) => ({ name: e.name, params: e.params.map((p) => ({ name: p.name, type: toWirType(p.type) })) })),
      slots: sig.slots,
      state,
      actions,
      body,
    };
    const si = this.sourceIndex.get(m.path);
    if (si !== undefined) wc.source = si;
    cs.wir = wc;
    cs.status = 'done';
  }

  private recursionCheck(): void {
    const state = new Map<CompSym, number>();
    const stack: CompSym[] = [];
    const reported = new Set<string>();
    const visit = (c: CompSym): void => {
      state.set(c, 1);
      stack.push(c);
      for (const u of c.uses) {
        const s = state.get(u) ?? 0;
        if (s === 1) {
          const cyc = [...stack.slice(stack.indexOf(u)), u];
          const key = cyc.map((x) => x.wirName).sort().join('|');
          if (!reported.has(key)) {
            reported.add(key);
            this.err('WV3027', u.module.path, u.decl.name.span, `component \`${u.name}\` uses itself: ${cyc.map((x) => x.name).join(' → ')}`);
          }
        } else if (s === 0) visit(u);
      }
      stack.pop();
      state.set(c, 2);
    };
    for (const c of this.allComps) if (!state.get(c)) visit(c);
  }

  private checkRest(m: Module): void {
    const ms = this.modScopes.get(m)!;
    for (const ts of ms.types.values()) this.resolveTypeSym(ts);
    for (const cs of ms.consts.values()) this.ensureConst(cs);
    for (const c of ms.comps.values()) this.compBody(c);
    if (m.kind === 'wview' && m !== this.entry) {
      this.err('WV3045', m.path, { start: 0, end: 0 }, `\`${m.path}\` is a \`.wview\` file; nothing can be imported from it`);
    }
  }

  // ===================================================================== children

  private children(items: readonly A.Child[], c: Ctx, parent: { name: string; spec?: ComponentSpec; user?: CompSym } | undefined): { nodes: WirNode[]; slots: Record<string, WirNode[]>; info: ChildrenInfo; fills: { name: string; span: Span }[] } {
    const nodes: WirNode[] = [];
    const slots: Record<string, WirNode[]> = {};
    const info: ChildrenInfo = { elements: [], text: false };
    const fills: { name: string; span: Span }[] = [];
    for (const ch of items) {
      this.tick();
      if (ch.kind === 'Fill') {
        if (!parent || (!parent.user && !(parent.spec?.slots?.length))) {
          this.err('WV3036', c.mod.path, ch.name.span, `invalid fill \`${ch.name.name}\`: \`fill\` is only allowed directly inside a component that declares slots`);
          continue;
        }
        const n = ch.name.name;
        if (slots[n]) this.err('WV3036', c.mod.path, ch.name.span, `invalid fill \`${n}\`: duplicate fill`);
        const r = this.children(ch.children ?? [], c, undefined);
        slots[n] = r.nodes;
        fills.push({ name: n, span: ch.name.span });
        info.slots = info.slots ?? {};
        info.slots[n] = { elements: r.info.elements, text: r.info.text };
        continue;
      }
      const ns = this.child(ch, c, info);
      nodes.push(...ns);
    }
    return { nodes, slots, info, fills };
  }

  private spanOf(c: Ctx, sp: Span): [number, number, number] | undefined {
    if (!this.opts.spans) return undefined;
    const si = this.sourceIndex.get(c.mod.path);
    if (si === undefined || sp.start < 0) return undefined;
    const p = c.mod.lineMap.position(sp.start);
    return [si, p.line, p.col];
  }

  private child(ch: A.Child, c: Ctx, info: ChildrenInfo): WirNode[] {
    if (c.page) c.page.nodes++;
    switch (ch.kind) {
      case 'Element':
        return this.element(ch, c, info);
      case 'Text': {
        const er = this.expr(ch.expr, c, undefined);
        if (!isPrintable(er.type)) this.err('WV3038', c.mod.path, ch.expr.span, `\`${typeToString(er.type)}\` cannot be converted to text`);
        info.text = true;
        const n: WirNode = { n: 'text', value: er.wir };
        const sp = this.spanOf(c, ch.span);
        if (sp) n.span = sp;
        return [n];
      }
      case 'IfChild': {
        const branches: { test: WirExpr; body: WirNode[] }[] = [];
        for (const b of ch.branches) {
          const er = this.expr(b.cond, c, T_BOOL);
          this.condition(er, b.cond.span, c);
          const r = this.children(b.children, c, undefined);
          mergeInfo(info, r.info);
          branches.push({ test: er.wir, body: r.nodes });
        }
        const n: WirNode = { n: 'if', branches };
        if (ch.else) {
          const r = this.children(ch.else.children, c, undefined);
          mergeInfo(info, r.info);
          n.else = r.nodes;
        }
        const sp = this.spanOf(c, ch.span);
        if (sp) n.span = sp;
        return [n];
      }
      case 'ForChild':
        return this.forChild(ch, c, info);
      case 'SlotOutlet': {
        const name = ch.name?.name ?? 'default';
        if (c.comp) {
          const n: WirNode = { n: 'slot', name };
          if (ch.fallback && ch.fallback.length) {
            const r = this.children(ch.fallback, c, undefined);
            n.fallback = r.nodes;
          }
          const sp = this.spanOf(c, ch.span);
          if (sp) n.span = sp;
          return [n];
        }
        if (c.template) {
          if (!this.tmplElementSlots.has(name)) {
            this.err('WV3025', c.mod.path, ch.name?.span ?? ch.span, `unknown slot \`${name}\` on \`${this.templateSym?.name ?? 'template'}\``, suggestHint(name, [...this.tmplElementSlots]));
            return [];
          }
          const fill = this.templateFills.get(name);
          if (fill) {
            info.elements.push(...fill.filter((x) => x.n === 'el').map((x) => (x as { type: string }).type));
            if (fill.some((x) => x.n === 'text')) info.text = true;
            return fill;
          }
          if (ch.fallback) return this.children(ch.fallback, c, undefined).nodes;
          return [];
        }
        this.err('WV3025', c.mod.path, ch.span, `unknown slot \`${name}\` on \`${c.page ? `page ${c.page.id}` : 'site'}\`: slot outlets are only allowed in components and templates`);
        return [];
      }
      case 'Fill':
        return [];
      case 'Error':
        return [];
    }
  }

  private condition(er: ER, span: Span, c: Ctx): void {
    if (!er.konst || er.tmpl) return;
    const v = this.cval(er.wir);
    if (v && v.t === 'bool') this.err('WV4401', c.mod.path, span, `condition is always ${v.v}`);
  }

  private forChild(ch: A.ForChild, c: Ctx, info: ChildrenInfo): WirNode[] {
    const file = c.mod.path;
    const iter = this.expr(ch.iter, c, undefined);
    const it = strip(iter.type);
    let elem: Type = T_UNKNOWN;
    if (it.k === 'list') elem = it.of;
    else if (!isUnknown(iter.type)) {
      if (isOptional(iter.type) && strip(nonOpt(iter.type)).k === 'list') this.err('WV3020', file, ch.iter.span, `\`${typeToString(nonOpt(iter.type))}?\` may be \`none\`; expected \`${typeToString(nonOpt(iter.type))}\` (use \`??\` or \`if_none\`)`);
      else this.err('WV3005', file, ch.iter.span, `type mismatch: expected \`list<T>\`, found \`${typeToString(iter.type)}\``);
    }
    const scope = new Scope(c.scope, 'local');
    const shadow = (name: string, sp: Span): void => {
      const outer = c.scope.lookup(name);
      if (outer && (outer.what === 'state' || outer.what === 'constant')) this.err('WV3029', file, sp, `\`${name}\` shadows ${outer.what} \`${name}\``);
      if (BUILTIN_SET.has(name)) this.err('WV3030', file, sp, `\`${name}\` is a reserved name (builtin function)`);
    };
    shadow(ch.item.name, ch.item.span);
    const itemInfo = this.sym('local', ch.item.name, file, ch.item.span, `${ch.item.name}: ${typeToString(elem)}`);
    scope.vars.set(ch.item.name, { info: itemInfo, scope: 'local', wirName: ch.item.name, type: elem, assignable: false, what: 'loop variable', reads: 0 });
    if (ch.index) {
      if (ch.index.name === ch.item.name) this.err('WV3002', file, ch.index.span, `\`${ch.index.name}\` is already declared`);
      shadow(ch.index.name, ch.index.span);
      const ii = this.sym('local', ch.index.name, file, ch.index.span, `${ch.index.name}: int`);
      scope.vars.set(ch.index.name, { info: ii, scope: 'local', wirName: ch.index.name, type: T_INT, assignable: false, what: 'index', reads: 0 });
    }
    const lc: Ctx = { ...c, scope };
    let key: ER | undefined;
    if (ch.key) {
      key = this.expr(ch.key, lc, undefined);
      if (!isPrintable(key.type)) this.err('WV3038', file, ch.key.span, `\`${typeToString(key.type)}\` cannot be converted to text`);
    } else if (strip(elem).k === 'record') {
      this.err('WV4402', file, ch.span.start >= 0 ? { start: ch.span.start, end: ch.span.start + 3 } : ch.span, '`for` without `key`; items are identified by position');
    }
    // WV4403: statically duplicated keys
    if (key && iter.konst) {
      const lv = this.cval(iter.wir);
      if (lv && lv.t === 'list') {
        const seen = new Set<string>();
        lv.items.forEach((item, i) => {
          const locals = new Map<string, CVal>([[ch.item.name, item]]);
          if (ch.index) locals.set(ch.index.name, { t: 'int', v: i });
          const kv = this.cval(key!.wir, locals);
          if (!kv) return;
          const k = cvalKey(kv);
          if (seen.has(k)) this.err('WV4403', file, ch.key!.span, `duplicate key ${snippet(strOf(kv) ?? k)}`);
          seen.add(k);
        });
      }
    }
    this.snapshot(lc, ch.span, 'children');
    const r = this.children(ch.children, lc, undefined);
    mergeInfo(info, r.info);
    const body = r.nodes;
    if (key && body.length === 1 && (body[0]!.n === 'el' || body[0]!.n === 'use')) {
      (body[0] as { key?: WirExpr }).key = key.wir;
    }
    const n: WirNode = { n: 'for', each: iter.wir, as: ch.item.name, body };
    if (ch.index) n.index = ch.index.name;
    if (key) n.key = key.wir;
    const sp = this.spanOf(c, ch.span);
    if (sp) n.span = sp;
    return [n];
  }

  // ----------------------------------------------------------------- elements

  private element(e: A.ElementNode, c: Ctx, info: ChildrenInfo): WirNode[] {
    const name = e.name.name;
    const file = c.mod.path;
    const spec = getComponent(name);
    this.feature(name, c, e.name.span);
    if (e.args) {
      // the argument list ends at the closing `)` after the last argument
      let end = e.args.length ? e.args[e.args.length - 1]!.span.end : e.name.span.end + 1;
      const src = c.mod.source;
      while (end < src.length && src[end] !== ')' && src[end] !== '{' && src[end] !== '\n') end++;
      if (src[end] === '\n') {
        const close = src.indexOf(')', end);
        if (close >= 0) end = close;
      }
      end++;
      const present = e.args.map((a) => (a.kind === 'OnArg' ? `on ${a.event.name}` : a.kind === 'PosArg' ? '' : a.key.name)).filter(Boolean);
      this.index.args.push({ file, span: { start: e.name.span.end, end: Math.max(end, e.name.span.end + 1) }, component: name, user: !spec, present } as ArgContext);
    }
    if (spec) {
      this.hover(file, e.name.span, `${name} — ${spec.summary}`);
      return [this.systemElement(e, spec, c, info)];
    }
    const cs = this.lookupComp(c, name);
    if (!cs) {
      const ms = this.modScopes.get(c.mod)!;
      const cands = [...componentNames(), ...ms.comps.keys(), ...ms.importedComps.keys(), ...(c.comps?.keys() ?? [])];
      this.err('WV3003', file, e.name.span, `unknown component \`${name}\``, suggestHint(name, cands));
      // still check children for errors
      if (e.children) this.children(e.children, c, undefined);
      return [];
    }
    return [this.userElement(e, cs, c, info)];
  }

  private systemElement(e: A.ElementNode, spec: ComponentSpec, c: Ctx, info: ChildrenInfo): WirNode {
    const name = spec.name;
    const file = c.mod.path;
    const props: Record<string, WirPropValue> = {};
    const on: Record<string, WirStmt[]> = {};
    const argInfo: Record<string, ArgInfo> = {};
    const argSpan = new Map<string, Span>();
    const consts = new Map<string, CVal | undefined>();
    const ers = new Map<string, ER>();
    const seen = new Set<string>();
    const events: string[] = [];
    const eventSpans = new Map<string, Span>();
    for (const a of e.args ?? []) {
      if (a.kind === 'PosArg') continue;
      const key = a.kind === 'OnArg' ? `on ${a.event.name}` : a.key.name;
      const keySpan = a.kind === 'OnArg' ? a.event.span : a.key.span;
      if (seen.has(key)) {
        this.err('WV3023', file, keySpan, `duplicate key \`${key}\``);
        continue;
      }
      seen.add(key);
      if (a.kind === 'OnArg') {
        events.push(a.event.name);
        eventSpans.set(a.event.name, a.event.span);
        const ev = spec.events.find((x) => x.name === a.event.name);
        if (ev) this.hover(file, a.event.span, `on ${ev.name}${ev.payload ? `: $event ${ev.payload}` : ''} — ${ev.description}`);
        const payload = ev?.payload ? specType(ev.payload) : undefined;
        on[a.event.name] = this.handler(a, c, payload);
        continue;
      }
      const prop = spec.props.find((p) => p.name === a.key.name);
      argSpan.set(a.key.name, a.span);
      if (prop) this.hover(file, a.key.span, `${name}.${prop.name}: ${prop.type}${prop.default !== undefined ? ` = ${prop.default}` : ''} — ${prop.description}`);
      const exp = prop ? specType(prop.type) : undefined;
      if (a.kind === 'BindArg') {
        const t = this.lvalue(a.target, c, true);
        if (t) {
          props[a.key.name] = { k: 'bind', target: t.target };
          argInfo[a.key.name] = { type: typeToString(t.type, true), bind: true };
          if (t.sym) t.sym.reads++;
        }
        continue;
      }
      const er = this.expr(a.value, c, exp, { defer: true });
      ers.set(a.key.name, er);
      props[a.key.name] = er.wir;
      if (er.bare !== undefined) {
        argInfo[a.key.name] = { type: 'string', ident: er.bare };
        continue;
      }
      if (er.enumIdent !== undefined) {
        argInfo[a.key.name] = { type: 'string', ident: er.enumIdent };
        continue;
      }
      const litv = this.literalOf(er);
      consts.set(a.key.name, er.konst ? this.cval(er.wir) : undefined);
      const ai: ArgInfo = { type: 'unknown' };
      if (litv !== undefined) ai.literal = litv;
      if (er.token && TOKEN_CATEGORY_NAMES.has(er.token)) ai.token = er.token as ArgInfo['token'] & string;
      if (exp) {
        const ok = this.isAssignable(er, exp);
        if (ok) ai.type = prop!.type;
        else if (isOptional(er.type) && this.isAssignable({ ...er, type: nonOpt(er.type) }, exp)) {
          this.err('WV3020', file, a.value.span, `\`${typeToString(nonOpt(er.type))}?\` may be \`none\`; expected \`${typeToString(exp)}\` (use \`??\` or \`if_none\`)`);
          ai.type = prop!.type;
        } else if (er.str !== undefined && containsPrim(exp, 'url') && this.urlProblem(er.str)) {
          ai.type = prop!.type; // reported by the URL checks
        } else ai.type = typeToString(er.type, true);
        if (ai.token && ok) ai.type = 'unknown';
      } else ai.type = typeToString(er.type, true);
      argInfo[a.key.name] = ai;
    }
    // registry checks
    const res = checkProps(name, argInfo);
    for (const iss of res.issues) {
      const sp = iss.prop && argSpan.has(iss.prop) ? argSpan.get(iss.prop)! : e.name.span;
      let msg = iss.message;
      if (iss.code === 'WV4101') msg = `\`${name}\` requires \`alt\` unless \`decorative: true\``;
      if (iss.code === 'WV4102') msg = `\`${name}\` requires an accessible name (\`${iss.prop}\`)`;
      if (iss.code === 'WV4104') msg = `\`${name}\` requires \`label\``;
      this.err(iss.code, file, sp, msg, iss.hint, iss.severity);
    }
    for (const iss of checkEvents(name, events)) {
      const evName = /`([^`]+)`/.exec(iss.message)?.[1] ?? '';
      this.err(iss.code, file, eventSpans.get(evName) ?? e.name.span, iss.message, iss.hint);
    }
    // children
    const kids = e.children ?? [];
    const bg = this.backgroundOf(props) ?? c.bg;
    const cc: Ctx = bg !== c.bg ? { ...c, ...(bg ? { bg } : {}) } : c;
    if (kids.length) this.snapshot(cc, e.span, 'children');
    const r = this.children(kids, cc, { name, spec });
    for (const iss of checkChildren(name, { elements: r.info.elements, text: r.info.text, ...(r.info.slots ? { slots: r.info.slots } : {}) })) {
      let sp = e.name.span;
      const slotName = /slot `([^`]+)`/.exec(iss.message)?.[1];
      if (slotName) sp = r.fills.find((f) => f.name === slotName)?.span ?? sp;
      const msg = iss.code === 'WV3025' && slotName ? `unknown slot \`${slotName}\` on \`${name}\`` : iss.message;
      this.err(iss.code, file, sp, msg);
    }
    this.staticRules(e, spec, c, props, consts, ers, argSpan, on, { ...r.info, text: r.info.text || hasTextDeep(r.nodes) });
    info.elements.push(name);
    const node: WirNode = { n: 'el', type: name, props };
    if (Object.keys(on).length) node.on = on;
    if (r.nodes.length) node.children = r.nodes;
    if (Object.keys(r.slots).length) node.slots = r.slots;
    const sp = this.spanOf(c, e.span);
    if (sp) node.span = sp;
    return node;
  }

  private backgroundOf(props: Record<string, WirPropValue>): string | undefined {
    const b = props.background;
    if (!b || !('k' in b)) return undefined;
    if (b.k === 'lit' && b.t === 'color') return b.v;
    if (b.k === 'tok' && b.cat === 'color') return `color.${b.name}`;
    return undefined;
  }

  private colorHex(ref: string, key: 'light' | 'dark' | 'highContrast' | 'dark+highContrast'): string | undefined {
    if (ref.startsWith('#')) return ref;
    const t = this.design?.tables[key];
    const v = t?.get(ref) as { hex?: string } | undefined;
    return v?.hex;
  }

  /** Static component rules not covered by the registry (§12, design.md §7, §12, §13). */
  private staticRules(
    e: A.ElementNode,
    spec: ComponentSpec,
    c: Ctx,
    props: Record<string, WirPropValue>,
    consts: Map<string, CVal | undefined>,
    ers: Map<string, ER>,
    argSpan: Map<string, Span>,
    on: Record<string, WirStmt[]>,
    kids: ChildrenInfo,
  ): void {
    const name = spec.name;
    const file = c.mod.path;
    const at = (p: string): Span => argSpan.get(p) ?? e.name.span;
    const cv = (p: string): CVal | undefined => consts.get(p);
    // Form ids (P-5)
    if (name === 'Form') {
      const idEr = ers.get('id');
      if (idEr) {
        if (!idEr.konst || idEr.str === undefined) {
          const v = cv('id');
          if (!v || v.t !== 'string') this.err('WV3034', file, at('id'), '`Form id` must be a compile-time constant');
          else this.formId(v.v, file, at('id'));
        } else this.formId(idEr.str, file, at('id'));
      }
    }
    // headings (WV4106 / WV4107)
    if (name === 'Heading' && c.page) {
      const lv = cv('level');
      if (lv && lv.t === 'int') {
        const hs = c.page.headings;
        const prev = hs[hs.length - 1];
        if (prev && lv.v > prev.level + 1) this.err('WV4106', file, at('level'), `heading level jumps from ${prev.level} to ${lv.v}`);
        hs.push({ level: lv.v, span: at('level') });
        if (lv.v === 1) {
          c.page.h1++;
          if (c.page.h1 === 2) this.err('WV4107', file, at('level'), `page \`${c.page.id}\` has more than one level-1 heading`);
        }
      }
    }
    // WV4108 tappable container without name
    if ((name === 'Box' || name === 'Card' || name === 'ListItem') && on.tap && !props.label && !kids.text) {
      this.err('WV4108', file, e.name.span, `tappable \`${name}\` has no accessible name`, 'add `label: "…"` or text content');
    }
    // WV4109 touch target / WV4204 width
    for (const dim of ['width', 'height']) {
      const v = cv(dim);
      if (v && v.t === 'length' && v.unit === 'px') {
        if ((on.tap || INTERACTIVE.has(name)) && v.v < 44) this.err('WV4109', file, at(dim), `touch target ${v.v}px is smaller than 44px`);
        if (dim === 'width' && v.v > 360) this.err('WV4204', file, at(dim), `width ${v.v}px exceeds the minimum canvas width (360px)`);
      }
    }
    // WV4203 vertical Scroll in a page
    if (name === 'Scroll') {
      const ax = props.axis;
      if (ax && 'k' in ax && ax.k === 'lit' && ax.v === 'vertical') this.err('WV4203', file, at('axis'), 'vertical `Scroll` inside a page conflicts with page paging');
    }
    // media sources must be assets (WV4304 handled in expr); focal / ratio (WV4052 / WV4053)
    if (name === 'Image' || name === 'Video' || name === 'Gallery') {
      const f = cv('focal');
      if (f && f.t === 'record') {
        const x = f.fields.x;
        const y = f.fields.y;
        const bad = [x, y].some((q) => q && (q.t === 'int' || q.t === 'float') && (q.v < 0 || q.v > 1));
        if (bad) this.err('WV4052', file, at('focal'), 'focal point outside [0, 1]');
      }
      const r = cv('ratio');
      if (r && (r.t === 'int' || r.t === 'float') && (r.v < 0.25 || r.v > 4)) this.err('WV4053', file, at('ratio'), `image ratio ${r.v} outside 1:4 … 4:1`);
    }
    // WV4061 autoplay without pause control
    if (name === 'Video') {
      const ap = cv('autoplay');
      const ctl = cv('controls');
      if (ap?.t === 'bool' && ap.v && ctl?.t === 'bool' && !ctl.v) this.err('WV4061', file, at('controls'), 'autoplay or looping content without a pause control');
    }
    if (name === 'Audio') {
      const ap = cv('autoplay');
      const lp = cv('loop');
      if (ap?.t === 'bool' && ap.v && lp?.t === 'bool' && lp.v) this.err('WV4061', file, at('loop'), 'autoplay or looping content without a pause control');
    }
    // WV4309 credential-like inputs
    if (INPUTS.has(name)) {
      for (const p of ['name', 'label', 'placeholder']) {
        const v = cv(p);
        if (v && v.t === 'string' && CREDENTIAL_RE.test(v.v)) {
          this.err('WV4309', file, at(p), `sites must not collect credentials or payment details (\`${snippet(v.v)}\`)`);
          break;
        }
      }
    }
    // WV4310 commerce components outside business
    if ((name === 'BuyButton' || name === 'BookingButton') && this.siteKind !== 'business') {
      this.err('WV4310', file, e.name.span, `\`${name}\` is meant for business sites`);
    }
    // WV4306 RichText links
    if (name === 'RichText') {
      for (const ch of e.children ?? []) {
        if (ch.kind !== 'Text' || ch.expr.kind !== 'String') continue;
        const s = constStr(ch.expr);
        if (s === undefined) continue;
        const re = /\]\(([^)\s]+)\)/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(s))) {
          if (this.urlProblem(m[1]!)) {
            this.err('WV4306', file, ch.expr.span, 'link with disallowed scheme in `RichText`');
            break;
          }
        }
      }
    }
    // WV4024 text over image without scrim
    if (props.backgroundImage && kids.text) {
      const b = props.background;
      const scrim = b && 'k' in b && b.k === 'tok' && b.name === 'overlay';
      if (!scrim) this.err('WV4024', file, at('backgroundImage'), 'text over an image or video background without a scrim', 'add `background: $color.overlay`');
    }
    // WV4023 use-site contrast
    const fg = props.color;
    if (fg && 'k' in fg && (fg.k === 'tok' || (fg.k === 'lit' && fg.t === 'color')) && ['Text', 'Heading', 'Quote', 'Link', 'RichText', 'Icon', 'Badge'].includes(name)) {
      const fref = fg.k === 'tok' ? `color.${fg.name}` : (fg.v as string);
      const bref = this.backgroundOf(props) ?? c.bg;
      if (bref && this.design) {
        let worst: { r: number; key: string; f: string; b: string } | undefined;
        for (const key of this.design.keys) {
          const f0 = this.colorHex(fref, key);
          const b0 = this.colorHex(bref, key);
          if (!f0 || !b0) continue;
          const bOpaque = b0.endsWith('FF') ? b0 : composite(b0, key.startsWith('dark') ? '#000000FF' : '#FFFFFFFF');
          const f = f0.endsWith('FF') ? f0 : composite(f0, bOpaque);
          const r = contrastRatio(f, bOpaque);
          if (!worst || r < worst.r) worst = { r, key, f: f0, b: b0 };
        }
        if (worst && worst.r < 4.5) {
          const show = (ref: string, hex: string): string => (ref.startsWith('#') ? hex : `${ref} ${hex}`);
          const msg = `[${worst.key}] foreground ${show(fref, worst.f)} on background ${show(bref, worst.b)}: ${worst.r.toFixed(2)}:1 < ${worst.r < 3 ? '3' : '4.5'}:1`;
          this.err('WV4023', file, at('color'), msg, undefined, worst.r < 3 ? 'error' : 'warning');
        }
      }
    }
  }

  private formId(id: string, file: string, span: Span): void {
    if (!FORM_ID_RE.test(id)) {
      this.err('WV3042', file, span, `value "${snippet(id)}" out of range for \`Form.id\`: expected \`[a-zA-Z][a-zA-Z0-9_-]{0,63}\``);
      return;
    }
    this.forms.add(id);
  }

  private userElement(e: A.ElementNode, cs: CompSym, c: Ctx, info: ChildrenInfo): WirNode {
    const file = c.mod.path;
    const sig = this.compSig(cs);
    cs.used++;
    this.ref(file, e.name.span, cs.info);
    this.hover(file, e.name.span, cs.info.detail);
    if (c.comp) {
      c.comp.uses.add(cs);
      if (c.comp === cs) {
        // direct recursion is reported by recursionCheck
      }
    } else this.pageUses.push(cs);
    const props: Record<string, WirPropValue> = {};
    const on: Record<string, WirStmt[]> = {};
    const seen = new Set<string>();
    for (const a of e.args ?? []) {
      if (a.kind === 'PosArg') continue;
      const key = a.kind === 'OnArg' ? `on ${a.event.name}` : a.key.name;
      const keySpan = a.kind === 'OnArg' ? a.event.span : a.key.span;
      if (seen.has(key)) {
        this.err('WV3023', file, keySpan, `duplicate key \`${key}\``);
        continue;
      }
      seen.add(key);
      if (a.kind === 'OnArg') {
        const ev = sig.events.find((x) => x.name === a.event.name);
        if (!ev) {
          this.err('WV3011', file, a.event.span, `unknown event \`${a.event.name}\` on \`${cs.name}\``, suggestHint(a.event.name, sig.events.map((x) => x.name)));
          this.handler(a, c, T_UNKNOWN);
          continue;
        }
        this.ref(file, a.event.span, ev.info);
        const payload = ev.params.length ? record(Object.fromEntries(ev.params.map((p) => [p.name, p.type]))) : undefined;
        on[a.event.name] = this.handler(a, c, payload);
        continue;
      }
      const p = sig.params.find((x) => x.name === a.key.name);
      if (!p) {
        this.err('WV3006', file, a.key.span, `unknown property \`${a.key.name}\` on \`${cs.name}\``, suggestHint(a.key.name, sig.params.map((x) => x.name)));
        if (a.kind === 'Arg') this.expr(a.value, c, undefined);
        continue;
      }
      this.ref(file, a.key.span, p.info);
      this.hover(file, a.key.span, `${cs.name}.${p.name}: ${typeToString(p.type)}`);
      if (a.kind === 'BindArg') {
        this.err('WV3033', file, a.span, `invalid \`bind\`: parameters of user components are read-only (\`${cs.name}.${p.name}\`)`);
        continue;
      }
      const er = this.expr(a.value, c, p.type);
      this.assign(er, p.type, a.value.span, c);
      props[p.name] = er.wir;
    }
    for (const p of sig.params) {
      if (p.required && !(p.name in props) && !seen.has(p.name)) this.err('WV3007', file, e.name.span, `missing required property \`${p.name}\` on \`${cs.name}\``);
    }
    const kids = e.children ?? [];
    if (kids.length) this.snapshot(c, e.span, 'children');
    const r = this.children(kids, c, { name: cs.name, user: cs });
    const slots: Record<string, WirNode[]> = { ...r.slots };
    for (const f of r.fills) {
      if (!sig.slots.includes(f.name)) this.err('WV3025', file, f.span, `unknown slot \`${f.name}\` on \`${cs.name}\``, suggestHint(f.name, sig.slots));
    }
    if (r.nodes.length) {
      if (!sig.slots.includes('default')) this.err('WV3025', file, e.name.span, `unknown slot \`default\` on \`${cs.name}\`: the component has no \`slot\` outlet for children`);
      slots.default = [...(slots.default ?? []), ...r.nodes];
    }
    if (cs.root) info.elements.push(cs.root);
    const node: WirNode = { n: 'use', component: cs.wirName, props };
    if (Object.keys(on).length) node.on = on;
    if (Object.keys(slots).length) node.slots = slots;
    const sp = this.spanOf(c, e.span);
    if (sp) node.span = sp;
    return node;
  }

  // ===================================================================== statements

  private handler(a: A.OnArg, c: Ctx, payload: Type | undefined): WirStmt[] {
    const gestureless = a.event.name === 'appear' || a.event.name === 'disappear' ? a.event.name : undefined;
    const hc: Ctx = { mod: c.mod, scope: c.scope, where: 'statements', event: { name: a.event.name, payload }, inStmt: true, ...(c.comp ? { comp: c.comp } : {}), ...(c.page ? { page: c.page } : {}), ...(gestureless ? { gestureless } : {}), ...(c.template ? { template: true } : {}) };
    if (a.braced) this.snapshot(hc, a.span, 'statements');
    else this.snapshot(hc, { start: a.event.span.end, end: a.span.end }, 'statements');
    return this.stmts(a.body, hc);
  }

  private stmts(list: readonly A.Stmt[], c: Ctx): WirStmt[] {
    const out: WirStmt[] = [];
    let cur = c;
    for (const s of list) {
      this.tick();
      const r = this.stmt(s, cur);
      if (r) {
        out.push(r.stmt);
        if (r.result !== undefined) cur = { ...cur, result: r.result };
      }
    }
    return out;
  }

  private stmt(s: A.Stmt, c: Ctx): { stmt: WirStmt; result?: Type } | undefined {
    const file = c.mod.path;
    if (s.kind !== 'Error') this.feature(s.kind === 'IfStmt' ? 'if' : s.kind.toLowerCase(), c, { start: s.span.start, end: s.span.start + (s.kind === 'IfStmt' ? 2 : s.kind.length) });
    switch (s.kind) {
      case 'Set': {
        const t = this.lvalue(s.target, c, false);
        const er = this.expr(s.value, c, t?.type);
        if (t) this.assign(er, t.type, s.value.span, c);
        return t ? { stmt: { s: 'set', target: t.target, value: er.wir } } : undefined;
      }
      case 'Toggle': {
        const t = this.lvalue(s.target, c, false);
        if (t && !isPrim(t.type, 'bool') && !isUnknown(t.type)) this.err('WV3005', file, s.target.span, `type mismatch: expected \`bool\`, found \`${typeToString(t.type)}\``);
        return t ? { stmt: { s: 'toggle', target: t.target } } : undefined;
      }
      case 'Append':
      case 'Remove': {
        const t = this.lvalue(s.target, c, false);
        let elem: Type = T_UNKNOWN;
        if (t) {
          const lt = strip(t.type);
          if (lt.k === 'list') elem = lt.of;
          else if (!isUnknown(t.type)) this.err('WV3005', file, s.target.span, `type mismatch: expected \`list<T>\`, found \`${typeToString(t.type)}\``);
        }
        if (s.kind === 'Append') {
          const er = this.expr(s.value, c, elem);
          this.assign(er, elem, s.value.span, c);
          return t ? { stmt: { s: 'append', target: t.target, value: er.wir } } : undefined;
        }
        if (s.at) {
          const er = this.expr(s.at, c, T_INT);
          this.assign(er, T_INT, s.at.span, c);
          return t ? { stmt: { s: 'remove', target: t.target, at: er.wir } } : undefined;
        }
        const er = this.expr(s.value!, c, elem);
        this.assign(er, elem, s.value!.span, c);
        return t ? { stmt: { s: 'remove', target: t.target, value: er.wir } } : undefined;
      }
      case 'Navigate': {
        const tgt = s.target.name;
        if (['next', 'prev', 'first', 'last'].includes(tgt)) {
          if (c.page && !c.page.hidden && !c.comp) {
            if (tgt === 'next' && c.page.linearIndex === c.page.linearCount - 1) this.err('WV4206', file, s.target.span, '`navigate next` on the last page has no effect');
            if (tgt === 'prev' && c.page.linearIndex === 0) this.err('WV4206', file, s.target.span, '`navigate prev` on the first page has no effect');
          }
          return { stmt: { s: 'navigate', to: tgt as 'next' | 'prev' | 'first' | 'last' } };
        }
        if (!this.pageIds.includes(tgt)) {
          this.err('WV3014', file, s.target.span, `unknown page \`${tgt}\``, suggestHint(tgt, this.pageIds));
          return undefined;
        }
        if (c.page && c.page.id === tgt && !c.comp) this.err('WV4205', file, s.target.span, `\`navigate ${tgt}\` targets the current page`);
        return { stmt: { s: 'navigate', to: 'page', page: tgt } };
      }
      case 'Open': {
        const er = this.urlExpr(s.url, c, 'open');
        return { stmt: { s: 'open', url: er.wir } };
      }
      case 'Share': {
        const t = s.target.name as 'site' | 'page' | 'story' | 'url';
        if (t === 'story' && this.siteKind !== 'story') this.err('WV3005', file, s.target.span, 'type mismatch: `share story` is only valid in `kind: story` sites');
        if (t === 'url') {
          const er = this.urlExpr(s.url!, c, 'share');
          return { stmt: { s: 'share', target: 'url', url: er.wir } };
        }
        return { stmt: { s: 'share', target: t } };
      }
      case 'Copy': {
        const er = this.expr(s.value, c, undefined);
        if (!isPrintable(er.type)) this.err('WV3038', file, s.value.span, `\`${typeToString(er.type)}\` cannot be converted to text`);
        return { stmt: { s: 'copy', value: er.wir } };
      }
      case 'Toast': {
        const er = this.expr(s.message, c, undefined);
        if (!isPrintable(er.type)) this.err('WV3038', file, s.message.span, `\`${typeToString(er.type)}\` cannot be converted to text`);
        const st: WirStmt = { s: 'toast', message: er.wir };
        if (s.tone) {
          if (!(TOAST_TONES as readonly string[]).includes(s.tone.name)) {
            this.err('WV3008', file, s.tone.span, `invalid value \`${s.tone.name}\` for \`tone\`; expected one of ${TOAST_TONES.map((x) => `\`${x}\``).join(', ')}`);
          } else st.tone = s.tone.name as ToastTone;
        }
        return { stmt: st };
      }
      case 'Emit':
        return this.emit(s, c);
      case 'Call':
        return this.call(s, c);
      case 'Invoke':
        return this.invoke(s, c);
      case 'IfStmt': {
        const branches: { test: WirExpr; body: WirStmt[] }[] = [];
        for (const b of s.branches) {
          const er = this.expr(b.cond, c, T_BOOL);
          this.assign(er, T_BOOL, b.cond.span, c);
          this.condition(er, b.cond.span, c);
          this.snapshot(c, b.body.span, 'statements');
          branches.push({ test: er.wir, body: this.stmts(b.body.stmts, c) });
        }
        const st: WirStmt = { s: 'if', branches };
        if (s.else) {
          this.snapshot(c, s.else.span, 'statements');
          st.else = this.stmts(s.else.stmts, c);
        }
        return { stmt: st };
      }
      case 'Error':
        return undefined;
    }
  }

  /** URL-typed statement operand (`open`, `share url`). */
  private urlExpr(e: A.Expr, c: Ctx, what: 'open' | 'share'): ER {
    const file = c.mod.path;
    const er = this.expr(e, c, T_URL);
    if (er.str !== undefined) {
      if (what === 'share' && !/^https:/i.test(er.str.trim()) && !this.urlProblem(er.str)) this.err('WV4307', file, e.span, '`share url` requires an https URL');
      return er;
    }
    this.assign(er, T_URL, e.span, c);
    if (er.konst) {
      const v = this.cval(er.wir);
      if (v && v.t === 'url' && what === 'share' && !/^https:/i.test(v.v)) this.err('WV4307', file, e.span, '`share url` requires an https URL');
    } else if (what === 'open') this.err('WV4305', file, e.span, 'URL is checked at runtime');
    return er;
  }

  private emit(s: A.EmitStmt, c: Ctx): { stmt: WirStmt } | undefined {
    const file = c.mod.path;
    const comp = c.comp;
    const name = s.event.name;
    if (!comp) {
      this.err('WV3049', file, s.event.span, `\`${name}\` is not a declared event of \`${c.page ? `page ${c.page.id}` : 'site'}\`: \`emit\` is only allowed inside a component`);
      for (const a of s.args) this.expr(a.value, c, undefined);
      return undefined;
    }
    const sig = this.compSig(comp);
    const ev = sig.events.find((x) => x.name === name);
    if (!ev) {
      this.err('WV3049', file, s.event.span, `\`${name}\` is not a declared event of \`${comp.name}\``, suggestHint(name, sig.events.map((x) => x.name)));
      for (const a of s.args) this.expr(a.value, c, undefined);
      return undefined;
    }
    this.ref(file, s.event.span, ev.info);
    const payload: Record<string, WirExpr> = {};
    const named = s.args.some((a) => a.key);
    if (named) {
      for (const a of s.args) {
        const p = ev.params.find((x) => x.name === a.key?.name);
        if (!p) {
          this.err('WV3006', file, a.key?.span ?? a.span, `unknown property \`${a.key?.name ?? '?'}\` on \`event ${name}\``);
          this.expr(a.value, c, undefined);
          continue;
        }
        const er = this.expr(a.value, c, p.type);
        this.assign(er, p.type, a.value.span, c);
        payload[p.name] = er.wir;
      }
      for (const p of ev.params) if (!(p.name in payload)) this.err('WV3012', file, s.event.span, `\`${name}\` expects ${ev.params.length} argument(s), got ${s.args.length}`);
    } else {
      if (s.args.length !== ev.params.length) this.err('WV3012', file, s.event.span, `\`${name}\` expects ${ev.params.length} argument(s), got ${s.args.length}`);
      s.args.forEach((a, i) => {
        const p = ev.params[i];
        const er = this.expr(a.value, c, p?.type);
        if (p) {
          this.assign(er, p.type, a.value.span, c);
          payload[p.name] = er.wir;
        }
      });
    }
    if (Object.keys(payload).length !== ev.params.length) return undefined;
    return { stmt: { s: 'emit', event: name, payload } };
  }

  private call(s: A.CallStmt, c: Ctx): { stmt: WirStmt } | undefined {
    const file = c.mod.path;
    const name = s.action.name;
    const a = c.scope.lookupAction(name);
    if (!a) {
      this.err('WV3015', file, s.action.span, `unknown action \`${name}\``, suggestHint(name, c.scope.visibleActions().map((x) => x.name)));
      for (const x of s.args) this.expr(x.value, c, undefined);
      return undefined;
    }
    a.used++;
    this.ref(file, s.action.span, a.info);
    this.hover(file, s.action.span, a.info.detail);
    if (c.action) c.action.calls.push(a);
    if (c.gestureless) this.gestureChecks.push({ action: a, file, span: s.action.span, event: c.gestureless });
    const args: WirExpr[] = [];
    const named = s.args.some((x) => x.key);
    if (named) {
      const byName = new Map<string, A.CallArg>();
      for (const x of s.args) {
        if (!x.key) continue;
        if (byName.has(x.key.name)) this.err('WV3023', file, x.key.span, `duplicate key \`${x.key.name}\``);
        byName.set(x.key.name, x);
        if (!a.params.some((p) => p.name === x.key!.name)) {
          this.err('WV3006', file, x.key.span, `unknown property \`${x.key.name}\` on \`action ${name}\``, suggestHint(x.key.name, a.params.map((p) => p.name)));
          this.expr(x.value, c, undefined);
        }
      }
      for (const p of a.params) {
        const x = byName.get(p.name);
        if (x) {
          const er = this.expr(x.value, c, p.type);
          this.assign(er, p.type, x.value.span, c);
          args.push(er.wir);
        } else if (p.default) args.push(p.default);
        else if (isOptional(p.type)) args.push({ k: 'lit', t: 'none', v: null });
        else this.err('WV3012', file, s.action.span, `\`${name}\` expects ${a.params.filter((q) => q.required).length}–${a.params.length} argument(s), got ${s.args.length} (missing \`${p.name}\`)`);
      }
    } else {
      const min = a.params.filter((p) => p.required).length;
      if (s.args.length < min || s.args.length > a.params.length) {
        this.err('WV3012', file, s.action.span, `\`${name}\` expects ${min === a.params.length ? min : `${min}–${a.params.length}`} argument(s), got ${s.args.length}`);
      }
      a.params.forEach((p, i) => {
        const x = s.args[i];
        if (x) {
          const er = this.expr(x.value, c, p.type);
          this.assign(er, p.type, x.value.span, c);
          args.push(er.wir);
        } else if (p.default) args.push(p.default);
        else args.push({ k: 'lit', t: 'none', v: null });
      });
      for (let i = a.params.length; i < s.args.length; i++) this.expr(s.args[i]!.value, c, undefined);
    }
    return { stmt: { s: 'call', scope: a.wirScope, action: a.wirName, args } };
  }

  private invoke(s: A.InvokeStmt, c: Ctx): { stmt: WirStmt; result: Type } | undefined {
    const file = c.mod.path;
    const name = s.path.map((p) => p.name).join('.');
    const span: Span = { start: s.path[0]?.span.start ?? s.span.start, end: s.path[s.path.length - 1]?.span.end ?? s.span.end };
    if (!isPlatformAction(name)) {
      this.err('WV3031', file, span, `unknown platform action \`${name}\``, suggestHint(name, Object.keys(PLATFORM_ACTION_SPECS)));
      for (const a of s.args) this.expr(a.value, c, undefined);
      return undefined;
    }
    const spec = PLATFORM_ACTION_SPECS[name];
    this.hover(file, span, `invoke ${name}(${Object.entries(spec.args).map(([k, v]) => `${k}${v.required ? '' : '?'}: ${typeToString(nonOpt(v.type))}`).join(', ')})`);
    if (c.gestureless) this.err('WV4308', file, span, `\`invoke\` is not allowed in \`${c.gestureless}\` handlers (requires a user gesture)`);
    if (spec.commerce && this.siteKind !== 'business') this.err('WV4310', file, span, `\`${name}\` is meant for business sites`);
    if (c.action) c.action.invokes = true;
    const args: Record<string, WirExpr> = {};
    const seen = new Set<string>();
    for (const a of s.args) {
      const an = a.key.name;
      if (seen.has(an)) this.err('WV3023', file, a.key.span, `duplicate key \`${an}\``);
      seen.add(an);
      const as = spec.args[an];
      if (!as) {
        this.err('WV3032', file, a.key.span, `invalid argument \`${an}\` for \`${name}\`: unknown argument`, suggestHint(an, Object.keys(spec.args)));
        this.expr(a.value, c, undefined);
        continue;
      }
      const er = this.expr(a.value, c, as.type);
      this.assign(er, as.type, a.value.span, c);
      args[an] = er.wir;
      if (er.konst) {
        const v = this.literalOf(er);
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          const why = checkConstActionArg(as, v);
          if (why) this.err('WV3032', file, a.value.span, `invalid argument \`${an}\` for \`${name}\`: ${why}`);
          if (name === 'webster.form.submit' && an === 'formId' && typeof v === 'string') this.formRefs.push({ id: v, file, span: a.value.span });
        }
      }
    }
    for (const [an, as] of Object.entries(spec.args)) {
      if (as.required && !seen.has(an)) this.err('WV3032', file, span, `invalid argument \`${an}\` for \`${name}\`: missing required argument`);
    }
    return { stmt: { s: 'invoke', action: name, args }, result: spec.data ?? T_NONE };
  }

  private lvalue(l: A.LValue, c: Ctx, bind: boolean): { target: WirTarget; type: Type; sym?: ValueSym } | undefined {
    const file = c.mod.path;
    const name = l.root.name;
    if (!name) return undefined;
    const v = c.scope.lookup(name);
    if (!v) {
      this.err('WV3001', file, l.root.span, `unknown name \`${name}\``, suggestHint(name, c.scope.visible().map((x) => x.info.name)));
      return undefined;
    }
    this.ref(file, l.root.span, v.info);
    if (!v.assignable) {
      const msg = `cannot assign to \`${name}\`: only state can be assigned (\`${name}\` is a ${v.what})`;
      if (bind) this.err('WV3033', file, l.root.span, `invalid \`bind\`: ${msg}`);
      else this.err('WV3013', file, l.root.span, msg);
      return undefined;
    }
    let t = v.type;
    const path: ({ key: string } | { index: WirExpr })[] = [];
    for (const seg of l.path) {
      const st = strip(t);
      if (seg.kind === 'LField') {
        if (st.k === 'record') {
          const ft = st.fields[seg.key.name];
          if (!ft) {
            this.err('WV3021', file, seg.key.span, `unknown field \`${seg.key.name}\` on \`${typeToString(t)}\``, suggestHint(seg.key.name, Object.keys(st.fields)));
            return undefined;
          }
          t = ft;
        } else if (!isUnknown(t)) {
          this.err(isOptional(t) ? 'WV3020' : 'WV3021', file, seg.key.span, isOptional(t) ? `\`${typeToString(nonOpt(t))}?\` may be \`none\`; expected \`${typeToString(nonOpt(t))}\` (use \`??\` or \`if_none\`)` : `unknown field \`${seg.key.name}\` on \`${typeToString(t)}\``);
          return undefined;
        }
        path.push({ key: seg.key.name });
      } else {
        if (st.k === 'list') {
          const ie = this.expr(seg.index, c, T_INT);
          this.assign(ie, T_INT, seg.index.span, c);
          path.push({ index: ie.wir });
          t = st.of;
        } else if (st.k === 'map') {
          const ie = this.expr(seg.index, c, T_STRING);
          this.assign(ie, T_STRING, seg.index.span, c);
          path.push({ index: ie.wir });
          t = st.of;
        } else {
          if (!isUnknown(t)) this.err('WV3005', file, seg.span, `type mismatch: expected \`list<T>\` or \`map<T>\`, found \`${typeToString(t)}\``);
          return undefined;
        }
      }
    }
    const target: WirTarget = { scope: v.scope as 'site' | 'page' | 'comp', name: v.wirName };
    if (path.length) target.path = path;
    return { target, type: t, sym: v };
  }

  // ===================================================================== expressions

  private isAssignable(er: ER, exp: Type): boolean {
    return assignable(er.type, exp, {
      ...(er.zero ? { zeroLiteral: true } : {}),
      ...(er.str !== undefined ? { constString: er.str } : {}),
      isUrl: (s) => !this.urlProblem(s),
    });
  }

  /** Check `er` against `exp` and report WV3005 / WV3020. */
  private assign(er: ER, exp: Type | undefined, span: Span, c: Ctx): boolean {
    if (!exp || er.bare !== undefined) return true;
    if (this.isAssignable(er, exp)) return true;
    if (er.str !== undefined && containsPrim(exp, 'url') && this.urlProblem(er.str)) return false;
    if (isOptional(er.type) && this.isAssignable({ ...er, type: nonOpt(er.type) }, exp)) {
      this.err('WV3020', c.mod.path, span, `\`${typeToString(nonOpt(er.type))}?\` may be \`none\`; expected \`${typeToString(exp)}\` (use \`??\` or \`if_none\`)`);
      return false;
    }
    this.err('WV3005', c.mod.path, span, `type mismatch: expected \`${typeToString(exp)}\`, found \`${typeToString(er.type)}\``);
    return false;
  }

  /** Result of an erroneous expression (already reported): unknown type, treated as constant to avoid cascades. */
  private unknown(wir: WirExpr = { k: 'lit', t: 'none', v: null }): ER {
    return { wir, type: T_UNKNOWN, konst: true };
  }

  expr(e: A.Expr, c: Ctx, exp?: Type, flags: { defer?: boolean; noEnum?: boolean } = {}): ER {
    this.tick();
    const file = c.mod.path;
    switch (e.kind) {
      case 'Int': {
        if (e.value === 0 && exp && !containsPrim(exp, 'int') && !containsPrim(exp, 'float')) {
          if (containsPrim(exp, 'length')) return { wir: { k: 'lit', t: 'length', v: 0, unit: 'px' }, type: T_LENGTH, konst: true };
          if (containsPrim(exp, 'duration')) return { wir: { k: 'lit', t: 'duration', v: 0 }, type: T_DURATION, konst: true };
          if (containsPrim(exp, 'angle')) return { wir: { k: 'lit', t: 'angle', v: 0 }, type: T_ANGLE, konst: true };
        }
        return { wir: { k: 'lit', t: 'int', v: e.value }, type: T_INT, konst: true, ...(e.value === 0 ? { zero: true } : {}) };
      }
      case 'Float':
        return { wir: { k: 'lit', t: 'float', v: e.value }, type: T_FLOAT, konst: true };
      case 'Dim': {
        const u = e.unit;
        if (u === 'ms' || u === 's') return { wir: { k: 'lit', t: 'duration', v: e.value }, type: T_DURATION, konst: true };
        if (u === 'deg') return { wir: { k: 'lit', t: 'angle', v: e.value }, type: T_ANGLE, konst: true };
        if (u === 'em' || u === 'fr') {
          this.err('WV3005', file, e.span, `type mismatch: \`${u}\` is only allowed ${u === 'em' ? 'for `tracking` in `.wdesign` type tokens' : 'in Grid track props that declare it'}`);
          return { wir: { k: 'lit', t: 'length', v: e.value, unit: u }, type: T_UNKNOWN, konst: true };
        }
        return { wir: { k: 'lit', t: 'length', v: e.value, unit: u }, type: T_LENGTH, konst: true };
      }
      case 'Color':
        return { wir: { k: 'lit', t: 'color', v: e.hex }, type: T_COLOR, konst: true };
      case 'Bool':
        return { wir: { k: 'lit', t: 'bool', v: e.value }, type: T_BOOL, konst: true };
      case 'None':
        return { wir: { k: 'lit', t: 'none', v: null }, type: T_NONE, konst: true };
      case 'String':
        return this.stringExpr(e, c, exp);
      case 'Name':
        return this.nameExpr(e, c, exp, flags);
      case 'TokenRef': {
        if (!e.name) return this.unknown();
        if (!TOKEN_CATEGORY_NAMES.has(e.category)) {
          this.err('WV4006', file, e.span, `unknown token category \`${e.category}\``, suggestHint(e.category, [...TOKEN_CATEGORY_NAMES]));
          return this.unknown();
        }
        const key = `${e.category}.${e.name}`;
        const t = this.design?.tokenType(key);
        const info = this.tokenSyms.get(key);
        if (!t) {
          const cands = (this.design?.tokenKeys() ?? []).filter((k) => k.startsWith(e.category + '.')).map((k) => k.slice(e.category.length + 1));
          this.err('WV4001', file, e.span, `unknown token \`$${key}\``, suggestHint(e.name, cands));
          return { wir: { k: 'tok', cat: e.category as 'color', name: e.name }, type: T_UNKNOWN, konst: true, token: e.category };
        }
        if (info) {
          this.ref(file, e.span, info);
          this.hover(file, e.span, info.detail);
        }
        return { wir: { k: 'tok', cat: e.category as 'color', name: e.name }, type: t, konst: true, token: e.category, named: true };
      }
      case 'Ambient':
        return this.ambient(e, c);
      case 'Paren':
        return this.expr(e.expr, c, exp, { noEnum: true });
      case 'List':
        return this.listExpr(e, c, exp);
      case 'Record':
        return this.recordExpr(e, c, exp);
      case 'Unary': {
        if (e.op === '!') {
          const x = this.expr(e.operand, c, T_BOOL);
          if (!isPrim(x.type, 'bool') && !isUnknown(x.type)) this.err('WV3039', file, e.span, `operator \`!\` is not defined for \`${typeToString(x.type)}\` and \`${typeToString(x.type)}\``);
          return { ...x, wir: { k: 'un', op: '!', x: x.wir }, type: T_BOOL, str: undefined, zero: false } as ER;
        }
        const x = this.expr(e.operand, c, exp);
        if (!isPrim(x.type, 'int', 'float', 'length', 'duration', 'angle') && !isUnknown(x.type)) this.err('WV3039', file, e.span, `operator \`-\` is not defined for \`${typeToString(x.type)}\` and \`${typeToString(x.type)}\``);
        return { wir: { k: 'un', op: 'neg', x: x.wir }, type: x.type, konst: x.konst, ...(x.tmpl ? { tmpl: true } : {}), ...(x.named ? { named: true } : {}) };
      }
      case 'Binary':
        return this.binary(e, c, exp);
      case 'Ternary': {
        const cond = this.expr(e.cond, c, T_BOOL);
        if (!isPrim(cond.type, 'bool') && !isUnknown(cond.type)) this.err('WV3005', file, e.cond.span, `type mismatch: expected \`bool\`, found \`${typeToString(cond.type)}\``);
        const a = this.expr(e.then, c, exp);
        const b = this.expr(e.else, c, exp);
        let t: Type | undefined = exp && this.isAssignable(a, exp) && this.isAssignable(b, exp) ? exp : lub(a.type, b.type);
        if (!t) {
          this.err('WV3005', file, e.else.span, `type mismatch: expected \`${typeToString(a.type)}\`, found \`${typeToString(b.type)}\``);
          t = T_UNKNOWN;
        }
        return { wir: { k: 'cond', test: cond.wir, then: a.wir, else: b.wir }, type: t, konst: cond.konst && a.konst && b.konst, ...(cond.tmpl || a.tmpl || b.tmpl ? { tmpl: true } : {}) };
      }
      case 'Member':
        return this.member(e, c);
      case 'Index':
        return this.indexExpr(e, c);
      case 'CallExpr':
        return this.callExpr(e, c, exp);
      case 'Error':
        return this.unknown();
    }
  }

  private stringExpr(e: A.StringLit, c: Ctx, exp?: Type): ER {
    const file = c.mod.path;
    const s = constStr(e);
    if (s !== undefined) {
      if (utf8Length(s) > COMPILER_LIMITS.maxStringLiteralBytes) this.err('WV5006', file, { start: e.span.start, end: e.span.start + 1 }, 'string literal larger than 64 KiB');
      if (exp) {
        const st = strip(nonOpt(exp));
        const members = literalMembers(exp);
        const wantsUrl = containsPrim(exp, 'url') && !containsPrim(exp, 'string');
        if (wantsUrl && !members.includes(s)) {
          const p = this.urlProblem(s);
          if (p) {
            this.err(p.code, file, e.span, p.msg);
            return { wir: { k: 'lit', t: 'string', v: s }, type: T_URL, konst: true, str: s };
          }
          return { wir: { k: 'lit', t: 'url', v: this.normalizeUrl(s) }, type: T_URL, konst: true, str: s };
        }
        if ((containsPrim(exp, 'image') || containsPrim(exp, 'video') || containsPrim(exp, 'audio') || containsPrim(exp, 'asset')) && !containsPrim(exp, 'string') && /^[A-Za-z][A-Za-z0-9+.-]*:/.test(s.trim())) {
          this.err('WV4304', file, e.span, 'external URL used as media source; upload the file and use `asset("…")`');
          return { wir: { k: 'lit', t: 'string', v: s }, type: T_UNKNOWN, konst: true, str: s };
        }
        void st;
        if (members.includes(s)) return { wir: { k: 'lit', t: 'string', v: s }, type: lit(s), konst: true, str: s };
      }
      return { wir: { k: 'lit', t: 'string', v: s }, type: T_STRING, konst: true, str: s };
    }
    const parts: (string | WirExpr)[] = [];
    let konst = true;
    let tmpl = false;
    let bytes = 0;
    for (const p of e.parts) {
      if (p.kind === 'StrText') {
        if (p.value) parts.push(p.value);
        bytes += utf8Length(p.value);
        continue;
      }
      const er = this.expr(p.expr, c, undefined);
      if (!isPrintable(er.type)) this.err('WV3038', file, p.expr.span, `\`${typeToString(er.type)}\` cannot be converted to text`);
      if (!er.konst) konst = false;
      if (er.tmpl) tmpl = true;
      parts.push(er.wir);
    }
    if (bytes > COMPILER_LIMITS.maxStringLiteralBytes) this.err('WV5006', file, { start: e.span.start, end: e.span.start + 1 }, 'string literal larger than 64 KiB');
    return { wir: { k: 'str', parts }, type: T_STRING, konst, ...(tmpl ? { tmpl } : {}) };
  }

  private nameExpr(e: A.NameExpr, c: Ctx, exp: Type | undefined, flags: { defer?: boolean; noEnum?: boolean }): ER {
    const file = c.mod.path;
    const name = e.name;
    if (!flags.noEnum && exp && literalMembers(exp).includes(name)) {
      const v = c.scope.lookup(name);
      if (v) this.err('WV3029', file, e.span, `\`${name}\` shadows ${v.what} \`${name}\`: it is an enum member here; write \`(${name})\` to use the ${v.what}`);
      return { wir: { k: 'lit', t: 'enum', v: name }, type: lit(name), konst: true, enumIdent: name, str: name };
    }
    const v = c.scope.lookup(name);
    if (v) {
      v.reads++;
      this.ref(file, e.span, v.info);
      if (v.constSym) {
        this.ensureConst(v.constSym);
        v.type = v.constSym.type;
      }
      this.hover(file, e.span, v.info.detail || `${name}: ${typeToString(v.type)}`);
      let konst = v.scope === 'const';
      if (c.constOnly && !konst) {
        this.err('WV3034', file, e.span, `\`${c.constOnly}\` must be a compile-time constant (\`${name}\` is a ${v.what})`);
        konst = true;
      }
      return {
        wir: { k: 'var', scope: v.scope, name: v.wirName },
        type: v.type,
        konst,
        named: true,
        ...(v.templateValue ? { tmpl: true } : {}),
      };
    }
    if (flags.defer) return { wir: { k: 'lit', t: 'enum', v: name }, type: T_UNKNOWN, konst: true, bare: name };
    if (RESERVED_WORDS.has(name)) return this.unknown(); // WV2001 reported by the parser
    const members = exp ? literalMembers(exp) : [];
    if (members.length) {
      this.err('WV3008', file, e.span, `invalid value \`${name}\`; expected one of ${members.map((m) => `\`${m}\``).join(', ')}`, suggestHint(name, members));
      return this.unknown();
    }
    if (isBuiltin(name)) {
      this.err('WV3001', file, e.span, `unknown name \`${name}\``, `\`${name}\` is a builtin function; call it as \`${name}(…)\``);
      return this.unknown();
    }
    const cands = c.scope.visible().map((x) => x.info.name);
    this.err('WV3001', file, e.span, `unknown name \`${name}\``, suggestHint(name, cands));
    return this.unknown();
  }

  private ambient(e: A.AmbientExpr, c: Ctx): ER {
    const file = c.mod.path;
    switch (e.name) {
      case 'event':
        if (!c.event) {
          this.err('WV3024', file, e.span, '`$event` is not available here');
          return this.unknown({ k: 'event' });
        }
        return { wir: { k: 'event' }, type: c.event.payload ?? T_NONE, konst: false };
      case 'result':
        if (!c.inStmt || c.result === undefined) {
          this.err('WV3044', file, e.span, '`$result` used before any `invoke`');
          return this.unknown({ k: 'result' });
        }
        return { wir: { k: 'result' }, type: resultType(isPrim(c.result, 'none') ? undefined : c.result), konst: false };
      case 'viewer':
      case 'site':
        if (c.constOnly) this.err('WV3034', file, e.span, `\`${c.constOnly}\` must be a compile-time constant (\`$${e.name}\` is not)`);
        return e.name === 'viewer' ? { wir: { k: 'viewer' }, type: VIEWER_TYPE, konst: !!c.constOnly } : { wir: { k: 'siteinfo' }, type: SITEINFO_TYPE, konst: !!c.constOnly };
    }
  }

  private listExpr(e: A.ListExpr, c: Ctx, exp?: Type): ER {
    const file = c.mod.path;
    if (e.items.length > COMPILER_LIMITS.maxListLiteralItems) this.err('WV5008', file, { start: e.span.start, end: e.span.start + 1 }, `list literal has more than 5 000 items (${e.items.length})`);
    const et = exp ? strip(nonOpt(exp)) : undefined;
    const elemExp = et && et.k === 'list' ? et.of : undefined;
    const items: WirExpr[] = [];
    let konst = true;
    let tmpl = false;
    let t: Type | undefined;
    let ok = true;
    for (const it of e.items) {
      const er = this.expr(it, c, elemExp);
      if (elemExp) {
        if (!this.assign(er, elemExp, it.span, c)) ok = false;
      } else {
        const l: Type | undefined = t === undefined ? er.type : lub(t, er.type);
        if (!l) {
          this.err('WV3005', file, it.span, `type mismatch: expected \`${typeToString(t!)}\`, found \`${typeToString(er.type)}\``);
          ok = false;
        } else t = l;
      }
      if (!er.konst) konst = false;
      if (er.tmpl) tmpl = true;
      items.push(er.wir);
    }
    const type = elemExp && ok ? list(elemExp) : list(t ?? T_UNKNOWN);
    return { wir: { k: 'list', items }, type, konst, ...(tmpl ? { tmpl } : {}) };
  }

  private recordExpr(e: A.RecordExpr, c: Ctx, exp?: Type): ER {
    const file = c.mod.path;
    const et = exp ? strip(nonOpt(exp)) : undefined;
    const recExp = et && et.k === 'record' ? et.fields : undefined;
    const mapExp = et && et.k === 'map' ? et.of : undefined;
    const fields: Record<string, WirExpr> = {};
    const types: Record<string, Type> = {};
    let konst = true;
    let tmpl = false;
    for (const f of e.fields) {
      let key: string;
      if (f.key.kind === 'Ident') key = f.key.name;
      else {
        const s = constStr(f.key);
        if (s === undefined) {
          this.err('WV3034', file, f.key.span, '`record key` must be a compile-time constant');
          continue;
        }
        key = s;
      }
      if (key in fields) {
        this.err('WV3023', file, f.key.span, `duplicate key \`${key}\``);
        continue;
      }
      let fexp: Type | undefined;
      if (recExp) {
        fexp = recExp[key];
        if (!fexp) this.err('WV3021', file, f.key.span, `unknown field \`${key}\` on \`${typeToString(exp!)}\``, suggestHint(key, Object.keys(recExp)));
      } else if (mapExp) fexp = mapExp;
      const er = this.expr(f.value, c, fexp);
      if (fexp) this.assign(er, fexp, f.value.span, c);
      if (!er.konst) konst = false;
      if (er.tmpl) tmpl = true;
      fields[key] = er.wir;
      types[key] = fexp && this.isAssignable(er, fexp) ? fexp : er.type;
    }
    if (recExp) {
      for (const [k, ft] of Object.entries(recExp)) {
        if (!(k in fields) && !isOptional(ft)) this.err('WV3022', file, e.span.start >= 0 ? { start: e.span.start, end: e.span.start + 1 } : e.span, `missing field \`${k}\` of \`${typeToString(exp!)}\``);
      }
    }
    // fields were checked against the expected record type (WV3021/WV3022/WV3005 reported there)
    const type = recExp ? nonOpt(exp!) : record(types);
    return { wir: { k: 'rec', fields }, type, konst, ...(tmpl ? { tmpl } : {}) };
  }

  private binary(e: A.BinaryExpr, c: Ctx, exp?: Type): ER {
    const file = c.mod.path;
    const op = e.op;
    let l: ER;
    let r: ER;
    if (op === '==' || op === '!=') {
      if (e.left.kind === 'Name' && e.right.kind !== 'Name') {
        r = this.expr(e.right, c, undefined);
        l = this.expr(e.left, c, r.type);
      } else {
        l = this.expr(e.left, c, undefined);
        r = this.expr(e.right, c, l.type);
      }
    } else if (op === '??') {
      l = this.expr(e.left, c, exp ? opt(exp) : undefined);
      r = this.expr(e.right, c, exp ?? nonOpt(l.type));
    } else if (op === '&&' || op === '||') {
      l = this.expr(e.left, c, T_BOOL);
      r = this.expr(e.right, c, T_BOOL);
    } else {
      l = this.expr(e.left, c, undefined);
      r = this.expr(e.right, c, undefined);
    }
    const konst = l.konst && r.konst;
    const tmpl = !!(l.tmpl || r.tmpl);
    const out = (type: Type): ER => ({ wir: { k: 'bin', op, l: l.wir, r: r.wir }, type, konst, ...(tmpl ? { tmpl } : {}), ...(l.named || r.named ? { named: true } : {}) });
    const lt = l.type;
    const rt = r.type;
    if (isUnknown(lt) || isUnknown(rt)) {
      if (['==', '!=', '<', '<=', '>', '>=', '&&', '||'].includes(op)) return out(T_BOOL);
      if (op === '??') return out(isUnknown(lt) ? rt : nonOpt(lt));
      return out(isUnknown(lt) ? rt : lt);
    }
    const bad = (): ER => {
      this.err('WV3039', file, e.span, `operator \`${op}\` is not defined for \`${typeToString(lt)}\` and \`${typeToString(rt)}\``);
      return out(T_UNKNOWN);
    };
    const num = (t: Type): boolean => isNumeric(t);
    const str = (t: Type): boolean => assignable(t, T_STRING) && !isPrim(t, 'none');
    const same = (n: PrimName): boolean => isPrim(lt, n) && isPrim(rt, n);
    switch (op) {
      case '&&':
      case '||':
        if (!isPrim(lt, 'bool') || !isPrim(rt, 'bool')) return bad();
        return out(T_BOOL);
      case '??': {
        if (!isOptional(lt)) return bad();
        const inner = nonOpt(lt);
        if (isPrim(lt, 'none')) return out(rt);
        if (isOptional(rt)) {
          const u = lub(inner, nonOpt(rt));
          return u ? out(opt(u)) : bad();
        }
        if (assignable(rt, inner) || this.isAssignable(r, inner)) return out(inner);
        const u = lub(inner, rt);
        return u ? out(u) : bad();
      }
      case '==':
      case '!=':
        if (assignable(lt, rt) || assignable(rt, lt) || lub(lt, rt) || this.isAssignable(r, lt) || this.isAssignable(l, rt)) return out(T_BOOL);
        return bad();
      case '<':
      case '<=':
      case '>':
      case '>=':
        if ((num(lt) && num(rt)) || (str(lt) && str(rt)) || same('length') || same('duration') || same('angle')) return out(T_BOOL);
        return bad();
      case '+':
        if (same('int')) return out(T_INT);
        if (num(lt) && num(rt)) return out(T_FLOAT);
        if (str(lt) && str(rt)) return out(T_STRING);
        if (same('length') || same('duration') || same('angle')) return out(lt);
        return bad();
      case '-':
        if (same('int')) return out(T_INT);
        if (num(lt) && num(rt)) return out(T_FLOAT);
        if (same('length') || same('duration') || same('angle')) return out(lt);
        return bad();
      case '*':
        if (same('int')) return out(T_INT);
        if (num(lt) && num(rt)) return out(T_FLOAT);
        if (isPrim(lt, 'length') && num(rt)) return out(T_LENGTH);
        if (num(lt) && isPrim(rt, 'length')) return out(T_LENGTH);
        if (isPrim(lt, 'duration') && num(rt)) return out(T_DURATION);
        return bad();
      case '/':
        if (num(lt) && num(rt)) return out(T_FLOAT);
        if (isPrim(lt, 'length') && num(rt)) return out(T_LENGTH);
        if (isPrim(lt, 'duration') && num(rt)) return out(T_DURATION);
        return bad();
      case '%':
        if (same('int')) return out(T_INT);
        if (num(lt) && num(rt)) return out(T_FLOAT);
        return bad();
    }
  }

  private fieldType(t: Type, name: string, span: Span, c: Ctx): Type {
    const s = strip(t);
    if (s.k === 'record') {
      const f = s.fields[name];
      if (f) return f;
      this.err('WV3021', c.mod.path, span, `unknown field \`${name}\` on \`${typeToString(t)}\``, suggestHint(name, Object.keys(s.fields)));
      return T_UNKNOWN;
    }
    if (s.k === 'prim' && s.name === 'textstyle') {
      const f = TEXTSTYLE_FIELDS[name];
      if (f) return f;
      this.err('WV3021', c.mod.path, span, `unknown field \`${name}\` on \`textstyle\``, suggestHint(name, Object.keys(TEXTSTYLE_FIELDS)));
      return T_UNKNOWN;
    }
    if (s.k === 'unknown') return T_UNKNOWN;
    this.err('WV3021', c.mod.path, span, `unknown field \`${name}\` on \`${typeToString(t)}\``, s.k === 'map' ? 'use `m["key"]` to read map entries' : undefined);
    return T_UNKNOWN;
  }

  private member(e: A.MemberExpr, c: Ctx): ER {
    const obj = this.expr(e.object, c, undefined);
    const file = c.mod.path;
    let base = obj.type;
    let optOut = false;
    if (isOptional(base) && !isUnknown(base)) {
      if (e.optional) optOut = true;
      else this.err('WV3020', file, e.name.span, `\`${typeToString(nonOpt(base))}?\` may be \`none\`; expected \`${typeToString(nonOpt(base))}\` (use \`?.\`, \`??\` or \`if_none\`)`);
      base = nonOpt(base);
    }
    const ft = this.fieldType(base, e.name.name, e.name.span, c);
    const type = optOut ? opt(ft) : ft;
    this.hover(file, e.name.span, `${e.name.name}: ${typeToString(type)}`);
    const wir: WirExpr = { k: 'get', obj: obj.wir, key: e.name.name };
    if (e.optional) wir.opt = true;
    return { wir, type, konst: obj.konst, ...(obj.tmpl ? { tmpl: true } : {}), ...(obj.named ? { named: true } : {}) };
  }

  private indexExpr(e: A.IndexExpr, c: Ctx): ER {
    const file = c.mod.path;
    const obj = this.expr(e.object, c, undefined);
    let t = obj.type;
    if (isOptional(t) && !isUnknown(t)) {
      this.err('WV3020', file, e.span, `\`${typeToString(nonOpt(t))}?\` may be \`none\`; expected \`${typeToString(nonOpt(t))}\` (use \`??\` or \`if_none\`)`);
      t = nonOpt(t);
    }
    const s = strip(t);
    let result: Type = T_UNKNOWN;
    let idxExp: Type | undefined;
    if (s.k === 'list') {
      result = s.of;
      idxExp = T_INT;
    } else if (s.k === 'map' || s.k === 'record') {
      result = s.k === 'map' ? opt(s.of) : T_UNKNOWN;
      idxExp = T_STRING;
    } else if (s.k === 'prim' && (s.name === 'string' || s.name === 'url')) {
      result = T_STRING;
      idxExp = T_INT;
    } else if (s.k === 'prim' && s.name === 'shadow') {
      result = SHADOW_LAYER;
      idxExp = T_INT;
    } else if (!isUnknown(t)) {
      this.err('WV3039', file, e.span, `operator \`[]\` is not defined for \`${typeToString(t)}\` and \`${e.dotted ? 'int' : '…'}\``);
    }
    const idx = this.expr(e.index, c, idxExp);
    if (idxExp) this.assign(idx, idxExp, e.index.span, c);
    if (s.k === 'record') {
      const k = idx.str;
      if (k !== undefined && s.fields[k]) result = s.fields[k]!;
    }
    return { wir: { k: 'idx', obj: obj.wir, index: idx.wir }, type: result, konst: obj.konst && idx.konst, ...(obj.tmpl || idx.tmpl ? { tmpl: true } : {}) };
  }

  private callExpr(e: A.CallExpr, c: Ctx, exp?: Type): ER {
    const file = c.mod.path;
    if (e.callee.kind !== 'Name') {
      const callee = this.expr(e.callee, c, undefined);
      void callee;
      this.err('WV3012', file, e.callee.span, '`expression` is not callable');
      for (const a of e.args) this.expr(a.value, c, undefined);
      return this.unknown();
    }
    const name = e.callee.name;
    if (name === 'asset') return this.assetCall(e, c, exp);
    if (!isBuiltin(name)) {
      const isAction = c.scope.lookupAction(name);
      const msg = isAction
        ? `\`${name}\` is not callable: actions are statements, not functions`
        : name === 'alpha' || name === 'cubic-bezier'
          ? `\`${name}\` is not callable here: it is only available in \`.wdesign\` values`
          : `\`${name}\` is not callable`;
      this.err('WV3012', file, e.callee.span, msg, suggestHint(name, [...BUILTIN_SET]));
      for (const a of e.args) this.expr(a.value, c, undefined);
      return this.unknown();
    }
    this.hover(file, e.callee.span, builtinSignatures(name).join('\n'));
    this.feature(name, c, e.callee.span);
    const ar = builtinArity(name);
    if (e.args.length && e.args.every((a) => a.key)) {
      this.err('WV3012', file, e.callee.span, `\`${name}\` takes positional arguments only`);
    }
    if (e.args.length < ar.min || e.args.length > ar.max) {
      this.err('WV3012', file, e.callee.span, `\`${name}\` expects ${ar.min === ar.max ? ar.min : `${ar.min}–${ar.max}`} argument(s), got ${e.args.length}`);
    }
    const args = e.args.map((a, i) => this.expr(a.value, c, builtinArgExpect(name, i)));
    const issues: BuiltinIssue[] = [];
    const fieldArg = (i: number): string | undefined => {
      const a = e.args[i];
      return a && a.value.kind === 'String' ? constStr(a.value) : undefined;
    };
    const type = typeBuiltin(name, args.map((a) => a.type), fieldArg, issues);
    for (const iss of issues) {
      const sp = iss.arg >= 0 && e.args[iss.arg] ? e.args[iss.arg]!.value.span : e.callee.span;
      this.err(iss.code, file, sp, iss.message);
    }
    if (name === 'url' && args[0]?.str !== undefined) {
      const p = this.urlProblem(args[0].str);
      if (p) this.err(p.code, file, e.args[0]!.value.span, p.msg);
    }
    let konst = args.every((a) => a.konst);
    if (name === 'now' || name === 'today') konst = false;
    if (name === 'format_date') {
      const st = args[1];
      if (!st || st.enumIdent === 'relative' || st.str === 'relative' || !st.konst) konst = false;
    }
    return { wir: { k: 'call', fn: name as BuiltinName, args: args.map((a) => a.wir) }, type, konst, ...(args.some((a) => a.tmpl) ? { tmpl: true } : {}) };
  }

  private assetCall(e: A.CallExpr, c: Ctx, exp?: Type): ER {
    const file = c.mod.path;
    if (e.args.length !== 1 || e.args[0]!.key) {
      this.err('WV3012', file, e.callee.span, `\`asset\` expects 1 argument(s), got ${e.args.length}`);
      return this.unknown();
    }
    const a = e.args[0]!.value;
    const p = a.kind === 'String' ? constStr(a) : undefined;
    if (p === undefined) {
      this.err('WV3034', file, a.span, '`asset path` must be a compile-time constant');
      return this.unknown();
    }
    const media = exp ? (['image', 'video', 'audio'] as const).find((m) => containsPrim(exp, m) && !containsPrim(exp, 'asset')) : undefined;
    const r = this.registerAsset(p, file, a.span, media);
    if (!r) return { wir: { k: 'lit', t: 'none', v: null }, type: exp ?? T_ASSET, konst: true };
    const type = r.kind === 'image' || r.kind === 'video' || r.kind === 'audio' ? prim(r.kind) : T_ASSET;
    return { wir: { k: 'asset', id: r.id }, type, konst: true };
  }

  registerAsset(path: string, file: string, span: Span, expected: 'image' | 'video' | 'audio' | 'font' | undefined): { id: string; kind: AssetKind } | undefined {
    const bad = (reason: string): undefined => {
      this.err('WV4303', file, span, `asset \`${snippet(path, 60)}\` is not part of the project (${reason})`);
      return undefined;
    };
    if (!path) return bad('empty path');
    if (path.startsWith('/')) return bad('absolute path');
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) return bad('URLs are not assets; upload the file');
    if (path.includes('\\')) return bad('backslash in path');
    if (path.split('/').some((s) => s === '..' || s === '.' || s === '')) return bad('`..`, `.` or empty path segments');
    if (utf8Length(path) > 512) return bad('path longer than 512 bytes');
    const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
    const kind = ext ? ASSET_EXT[ext] : undefined;
    if (!kind) return bad(`extension \`${ext ?? ''}\` is not allowed`);
    if (expected && kind !== expected) {
      const exts = Object.entries(ASSET_EXT).filter(([, k]) => k === expected).map(([e]) => e).join(', ');
      return bad(`expected ${expected === 'image' ? 'an' : 'a'} ${expected} (${exts})`);
    }
    const binding = this.opts.assets?.[path];
    if (this.opts.assets && !binding) return bad('not uploaded');
    const existing = this.assets.get(path);
    if (existing) return { id: existing.id, kind: existing.kind };
    const id = binding?.id ?? `a${this.assets.size}`;
    const asset: WirAsset = { id, path, kind: binding?.kind ?? kind };
    if (binding) {
      if (binding.mime !== undefined) asset.mime = binding.mime;
      if (binding.sha256 !== undefined) asset.sha256 = binding.sha256;
      if (binding.bytes !== undefined) asset.bytes = binding.bytes;
      if (binding.width !== undefined) asset.width = binding.width;
      if (binding.height !== undefined) asset.height = binding.height;
      if (binding.alt !== undefined) asset.alt = binding.alt;
      if (binding.placeholder !== undefined) asset.placeholder = binding.placeholder;
      if (binding.dominant !== undefined) asset.dominant = binding.dominant;
      if (binding.durationMs !== undefined) asset.durationMs = binding.durationMs;
    }
    void MIME_BY_EXT;
    this.assets.set(path, asset);
    this.assetOrder.push(path);
    return { id, kind: asset.kind };
  }

  // ===================================================================== post checks

  private postChecks(): void {
    // forms referenced by webster.form.submit
    for (const r of this.formRefs) {
      if (!this.forms.has(r.id)) this.err('WV3032', r.file, r.span, `invalid argument \`formId\` for \`webster.form.submit\`: no \`Form(id: "${snippet(r.id)}")\` is declared in the project`, suggestHint(r.id, [...this.forms]));
    }
    // invoke reachable from appear/disappear through actions
    const invokes = (a: ActionSym, seen = new Set<ActionSym>()): boolean => {
      if (a.invokes) return true;
      if (seen.has(a)) return false;
      seen.add(a);
      return a.calls.some((x) => invokes(x, seen));
    };
    for (const g of this.gestureChecks) {
      if (invokes(g.action)) this.err('WV4308', g.file, g.span, `\`invoke\` is not allowed in \`${g.event}\` handlers (requires a user gesture; \`${g.action.name}\` invokes a platform action)`);
    }
    // unused state / imports / declarations
    for (const s of this.stateSyms) if (s.reads === 0) this.err('WV4405', s.info.file, s.info.span, `state \`${s.info.name}\` is never read`);
    for (const ms of this.modScopes.values()) {
      if (ms.module.isStdlib) continue;
      for (const imp of ms.imports) if (imp.used === 0 && !this.importReferenced(imp)) this.err('WV4406', ms.module.path, imp.span, `unused import \`${imp.local}\``);
      if (ms.module === this.entry) {
        for (const cs of ms.consts.values()) if (cs.vsym.reads === 0) this.err('WV3041', ms.module.path, cs.vsym.info.span, `\`${cs.name}\` is declared but never used`);
        for (const ts of ms.types.values()) if (ts.used === 0) this.err('WV3041', ms.module.path, ts.info.span, `\`${ts.name}\` is declared but never used`);
        for (const c of ms.comps.values()) if (c.used === 0) this.err('WV3041', ms.module.path, c.info.span, `\`${c.name}\` is declared but never used`);
      }
    }
    for (const a of this.allActions) if (a.used === 0 && !a.file.startsWith('@webster/') && this.project.byPath.get(a.file) === this.entry) this.err('WV3041', a.file, a.info.span, `\`${a.name}\` is declared but never used`);
  }

  private importReferenced(imp: ImportBinding): boolean {
    return this.index.refs.some((r) => r.symbol === imp.info.id && !r.decl);
  }

  /** The semantic index (for tests). */
  get semanticIndex(): SemanticIndex {
    return this.index;
  }
}

// =========================================================================== helpers

interface ImportBinding {
  local: string;
  decl: A.ImportName | A.ImportDecl;
  span: Span;
  info: SymbolInfo;
  used: number;
}

class ModScope {
  readonly types = new Map<string, TypeSym>();
  readonly consts = new Map<string, ConstSym>();
  readonly comps = new Map<string, CompSym>();
  readonly designs = new Map<string, DesignSym>();
  readonly templates = new Map<string, TemplateSym>();
  readonly importedTypes = new Map<string, { sym: TypeSym; imp: ImportBinding }>();
  readonly importedConsts = new Map<string, { sym: ConstSym; imp: ImportBinding }>();
  readonly importedComps = new Map<string, { sym: CompSym; imp: ImportBinding }>();
  readonly importedDesigns = new Map<string, { sym: DesignSym; imp: ImportBinding }>();
  readonly importedTemplates = new Map<string, { sym: TemplateSym; imp: ImportBinding }>();
  readonly imports: ImportBinding[] = [];
  readonly declared = new Set<string>();
  scope?: Scope;
  constructor(readonly module: Module) {}
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0]!;
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const tmp = dp[i]!;
      dp[i] = Math.min(dp[i]! + 1, dp[i - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[a.length]!;
}

function suggestHint(name: string, cands: string[]): string | undefined {
  const s = suggest(name, cands);
  if (!s || s === name) return undefined;
  const max = name.length <= 4 ? 1 : 2;
  return editDistance(name.toLowerCase(), s.toLowerCase()) <= max ? `did you mean \`${s}\`?` : undefined;
}

function containsElement(t: Type, depth = 0): boolean {
  if (depth > 16) return false;
  switch (t.k) {
    case 'prim':
      return t.name === 'element';
    case 'list':
    case 'map':
    case 'opt':
      return containsElement(t.of, depth + 1);
    case 'record':
      return Object.values(t.fields).some((f) => containsElement(f, depth + 1));
    case 'union':
      return t.members.some((m) => containsElement(m, depth + 1));
    case 'alias':
      return containsElement(t.target, depth + 1);
    default:
      return false;
  }
}

function needsAnnotation(t: Type): boolean {
  const s = strip(t);
  if (s.k === 'unknown') return false;
  if (s.k === 'prim' && s.name === 'none') return true;
  if (s.k === 'list') {
    const e = strip(s.of);
    return e.k === 'unknown' || (e.k === 'prim' && e.name === 'none');
  }
  return false;
}

function toWirParam(p: ParamSig): WirParam {
  const w: WirParam = { name: p.name, type: toWirType(p.type) };
  if (p.default) w.default = p.default;
  return w;
}

/** Does a render tree contain text (directly or in descendants)? */
function hasTextDeep(nodes: readonly WirNode[]): boolean {
  for (const n of nodes) {
    if (n.n === 'text') return true;
    if (n.n === 'el' && (hasTextDeep(n.children ?? []) || ('label' in n.props))) return true;
    if (n.n === 'if' && (n.branches.some((b) => hasTextDeep(b.body)) || hasTextDeep(n.else ?? []))) return true;
    if (n.n === 'for' && hasTextDeep(n.body)) return true;
    if (n.n === 'use' && Object.values(n.slots ?? {}).some((x) => hasTextDeep(x))) return true;
  }
  return false;
}

function mergeInfo(into: ChildrenInfo, from: ChildrenInfo): void {
  into.elements.push(...from.elements);
  if (from.text) into.text = true;
}

function collectTypeRefs(v: unknown, out: Set<string>): void {
  const stack: unknown[] = [v];
  while (stack.length) {
    const x = stack.pop();
    if (Array.isArray(x)) {
      for (const y of x) stack.push(y);
      continue;
    }
    if (typeof x !== 'object' || x === null) continue;
    const o = x as Record<string, unknown>;
    if (o.t === 'ref' && typeof o.name === 'string') out.add(o.name);
    for (const y of Object.values(o)) if (typeof y === 'object' && y !== null) stack.push(y);
  }
}

function tokenText(v: WirTokenValue | undefined): string {
  if (v === undefined) return '?';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) {
    if (v.length && typeof v[0] === 'string') return (v as string[]).map((x) => JSON.stringify(x)).join(', ');
    return `shadow (${v.length} layer${v.length === 1 ? '' : 's'})`;
  }
  const o = v as unknown as Record<string, unknown>;
  if (o.$t === 'color') return String(o.hex);
  if (o.$t === 'length') return `${o.value}${o.unit}`;
  if (o.$t === 'duration') return `${o.ms}ms`;
  if ('family' in o) {
    const size = o.size as { value: number };
    return `textstyle ${(o.family as string[])[0] ?? ''} ${size.value}px/${o.line} ${o.weight}`;
  }
  return JSON.stringify(v);
}

// The resolved base table is used as the fallback for erroneous tokens (design.md D-4.16).
let baseCache: Map<string, WirTokenValue> | undefined;
let baseCacheGen = -1;
function baseTable(): Map<string, WirTokenValue> | undefined {
  if (baseCache && baseCacheGen === stdlibGeneration()) return baseCache;
  const s = getStdlib('@webster/base');
  if (!s) return undefined;
  const r = parse('@webster/base', s.source, { fileKind: 'wdesign', allowLowercaseDesign: true });
  const decl = r.ast.decls.find((d): d is A.DesignDecl => d.kind === 'Design');
  if (!decl) return undefined;
  const res = resolveDesign({ chain: [{ name: 'base', decl, file: '@webster/base', trusted: true }], colorMode: 'auto', diags: new DiagnosticBag(), registerAsset: () => undefined, checks: false });
  baseCache = res.tables.light;
  baseCacheGen = stdlibGeneration();
  return baseCache;
}

export { DeadlineExceeded };
