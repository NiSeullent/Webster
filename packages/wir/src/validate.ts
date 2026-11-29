/**
 * Zero-dependency WIR 1.0 validator (docs/spec/wir.md §8).
 *
 * Performs, in order:
 *  1. a generic JSON pass (plain JSON values only, depth and string-length limits);
 *  2. a structural pass over every object (exact shapes, no unknown properties);
 *  3. referential/semantic checks (scopes, names, pages, components, assets,
 *     tokens, builtin arity, platform actions, recursion) and size limits.
 *
 * It never throws for malformed input; it returns `{ ok, errors }`.
 */
import { BUILTINS } from './builtins.js';
import { WIR_LIMITS } from './limits.js';
import {
  BUILTIN_NAMES,
  WIR_LENGTH_UNITS,
  PAGE_TRANSITIONS,
  PLATFORM_ACTION_NAMES,
  SITE_KINDS,
  TOKEN_CATEGORIES,
  VISIBILITIES,
  WIR_BINARY_OPS,
  type TokenCategory,
  type ValidationError,
  type ValidationResult,
  type WirComponent,
  type WirDocument,
  type WirPage,
} from './types.js';


export interface ValidateOptions {
  /** Stop after this many errors (default 100). */
  maxErrors?: number;
  /** If provided, `el` node types are checked against it (e.g. isSystemComponent from @webster/components). */
  isSystemComponent?: (name: string) => boolean;
  /** Override limits (tests only). */
  limits?: Partial<Record<keyof typeof WIR_LIMITS, number>>;
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const COMPONENT_NAME_RE = /^[A-Z][A-Za-z0-9_]*$/;
/** Qualified names for consts/components imported from modules, e.g. "cards::palette". */
const QUALIFIED_RE = /^[A-Za-z_][A-Za-z0-9_]*(::[A-Za-z_][A-Za-z0-9_]*)*$/;
const COLOR_RE = /^#[0-9A-F]{8}$/;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const LANG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const VERSION_RE = /^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const ASSET_ID_RE = /^(?:ast_[0-9A-HJKMNP-TV-Z]{26}|a(?:0|[1-9][0-9]{0,5}))$/;
const MODE_KEYS = ['dark', 'highContrast', 'dark+highContrast'];
const EASING_RE = /^(?:linear|cubic-bezier\(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?\))$/;
const COLOR_MODES = ['auto', 'light', 'dark'] as const;
const TOAST_TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const;
const ALLOWED_URL_SCHEMES = ['http:', 'https:', 'mailto:', 'tel:', 'webster:'];
const RESERVED_PAGE_IDS = new Set(['next', 'prev', 'first', 'last']);
/** Page ids are identifiers of at most 64 characters (they are stored as site_pages.page_key, data-model.md D-2.5). */
const PAGE_ID_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** Author-declared form ids (`Form(id: …)`, `webster.form.submit.formId`; host.ts PlatformActionArgs). */
export const FORM_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
/** The system component whose constant `id` prop declares a form (wir.md §7.1, manifest.forms). */
export const FORM_COMPONENT = 'Form';

/**
 * Sorted, de-duplicated ids of the forms declared in a WIR document: the constant string `id` prop of every
 * `Form` element in pages and components (wir.md §7.1). Never throws; non-conforming nodes are ignored here
 * (validateWir reports them).
 */
export function declaredForms(wir: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (typeof v !== 'object' || v === null) return;
    const o = v as Record<string, unknown>;
    if (o.n === 'el' && o.type === FORM_COMPONENT && isObj(o.props)) {
      const id = (o.props as Record<string, unknown>).id;
      if (isObj(id) && id.k === 'lit' && id.t === 'string' && typeof id.v === 'string' && FORM_ID_RE.test(id.v)) out.add(id.v);
    }
    for (const x of Object.values(o)) walk(x);
  };
  if (isObj(wir)) {
    walk(wir.pages);
    walk(wir.components);
  }
  return [...out].sort();
}

const PRIMITIVE_TYPES = new Set([
  'bool', 'int', 'float', 'string', 'color', 'length', 'duration', 'angle', 'url', 'image',
  'video', 'audio', 'asset', 'shadow', 'textstyle', 'element', 'none',
]);

type Where =
  | 'const'
  | 'siteState'
  | 'siteAction'
  | 'pageState'
  | 'page'
  | 'compDefault'
  | 'compState'
  | 'component';

const SCOPES_BY_WHERE: Record<Where, readonly string[]> = {
  const: ['const'],
  siteState: ['const', 'site'],
  siteAction: ['const', 'site', 'local'],
  pageState: ['const', 'site', 'page'],
  page: ['const', 'site', 'page', 'local'],
  compDefault: ['const'],
  compState: ['const', 'prop', 'comp'],
  component: ['const', 'prop', 'comp', 'local'],
};

const TARGET_SCOPES_BY_WHERE: Partial<Record<Where, readonly string[]>> = {
  siteAction: ['site'],
  page: ['site', 'page'],
  component: ['comp'],
};

interface Ctx {
  where: Where;
  page?: WirPage;
  comp?: WirComponent;
  locals: ReadonlySet<string>;
  event: boolean;
  /** True inside statement lists (handlers and actions): `$result` is available. */
  stmt?: boolean;
  /** Number of consts visible (consts may only reference earlier consts). */
  constsVisible: number;
  /** While evaluating a state initializer: the earlier state variables of the same scope. */
  stateVisible?: ReadonlySet<string>;
}

class Stop extends Error {}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function ptr(path: string, seg: string | number): string {
  return `${path}/${String(seg).replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

export function isAllowedUrl(u: string): boolean {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(u);
  if (!m) return false;
  const scheme = m[1]!.toLowerCase() + ':';
  if (!ALLOWED_URL_SCHEMES.includes(scheme)) return false;
  if ((scheme === 'http:' || scheme === 'https:') && !/^https?:\/\/[^\s/?#]+/i.test(u)) return false;
  return !/[\s\u0000-\u001f\u007f]/.test(u);
}

class Validator {
  errors: ValidationError[] = [];
  readonly maxErrors: number;
  readonly limits: Record<keyof typeof WIR_LIMITS, number>;
  total = 0;
  doc!: WirDocument;
  consts = new Map<string, number>();
  siteState = new Set<string>();
  siteActions = new Map<string, number>();
  pageIds = new Set<string>();
  pageSlugs = new Set<string>();
  forms = new Set<string>();
  assetIds = new Set<string>();
  tokens = new Set<string>();
  componentNames = new Set<string>();
  useGraph = new Map<string, Set<string>>();
  currentComponent: string | null = null;

  constructor(private readonly opts: ValidateOptions) {
    this.maxErrors = opts.maxErrors ?? 100;
    this.limits = { ...WIR_LIMITS, ...(opts.limits ?? {}) };
  }

  err(path: string, message: string): void {
    this.errors.push({ path: path || '/', message });
    if (this.errors.length >= this.maxErrors) throw new Stop();
  }

  count(path: string): void {
    this.total++;
    if (this.total === this.limits.maxTotalNodes + 1) {
      this.err(path, `document exceeds ${this.limits.maxTotalNodes} total nodes/expressions/statements`);
    }
  }

  // -- generic JSON pass ----------------------------------------------------

  json(v: unknown, path: string, depth: number): boolean {
    if (depth > this.limits.maxJsonDepth) {
      this.err(path, `JSON nesting exceeds ${this.limits.maxJsonDepth}`);
      return false;
    }
    if (v === null || typeof v === 'boolean') return true;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) {
        this.err(path, 'number must be finite');
        return false;
      }
      return true;
    }
    if (typeof v === 'string') {
      if (v.length > this.limits.maxStringLength) {
        this.err(path, `string longer than ${this.limits.maxStringLength}`);
      }
      return true;
    }
    if (Array.isArray(v)) {
      let ok = true;
      for (let i = 0; i < v.length; i++) ok = this.json(v[i], ptr(path, i), depth + 1) && ok;
      return ok;
    }
    if (typeof v === 'object') {
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) {
        this.err(path, 'value is not a plain JSON object');
        return false;
      }
      let ok = true;
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (x === undefined) {
          this.err(ptr(path, k), 'undefined is not a JSON value');
          ok = false;
          continue;
        }
        ok = this.json(x, ptr(path, k), depth + 1) && ok;
      }
      return ok;
    }
    this.err(path, `${typeof v} is not a JSON value`);
    return false;
  }

  // -- shape helpers ----------------------------------------------------------

  shape(v: unknown, path: string, what: string, required: string[], optional: string[] = []): v is Record<string, unknown> {
    if (!isObj(v)) {
      this.err(path, `${what} must be an object`);
      return false;
    }
    for (const r of required) if (!(r in v)) this.err(ptr(path, r), `${what}: missing required property "${r}"`);
    for (const k of Object.keys(v)) {
      if (!required.includes(k) && !optional.includes(k)) this.err(ptr(path, k), `${what}: unknown property "${k}"`);
    }
    return true;
  }

  str(v: unknown, path: string, what: string, opts: { nonEmpty?: boolean; re?: RegExp; max?: number } = {}): v is string {
    if (typeof v !== 'string') {
      this.err(path, `${what} must be a string`);
      return false;
    }
    if (opts.nonEmpty && v.length === 0) this.err(path, `${what} must not be empty`);
    if (opts.re && !opts.re.test(v)) this.err(path, `${what} has invalid format: ${JSON.stringify(v.slice(0, 80))}`);
    if (opts.max !== undefined && v.length > opts.max) this.err(path, `${what} longer than ${opts.max}`);
    return true;
  }

  oneOf(v: unknown, path: string, what: string, values: readonly string[]): boolean {
    if (typeof v !== 'string' || !values.includes(v)) {
      this.err(path, `${what} must be one of ${values.map((x) => JSON.stringify(x)).join(', ')}`);
      return false;
    }
    return true;
  }

  int(v: unknown, path: string, what: string, min = -Number.MAX_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): boolean {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
      this.err(path, `${what} must be an integer in [${min}, ${max}]`);
      return false;
    }
    return true;
  }

  num(v: unknown, path: string, what: string): boolean {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      this.err(path, `${what} must be a finite number`);
      return false;
    }
    return true;
  }

  arr(v: unknown, path: string, what: string): v is unknown[] {
    if (!Array.isArray(v)) {
      this.err(path, `${what} must be an array`);
      return false;
    }
    return true;
  }

  rec(v: unknown, path: string, what: string): v is Record<string, unknown> {
    if (!isObj(v)) {
      this.err(path, `${what} must be an object`);
      return false;
    }
    return true;
  }

  // -- document -----------------------------------------------------------------

  document(d: unknown): void {
    if (!this.json(d, '', 0)) return;
    if (
      !this.shape(d, '', 'document', [
        'wir', 'lang', 'site', 'design', 'types', 'consts', 'state', 'actions', 'components', 'pages', 'assets',
      ], ['sources'])
    ) return;
    const doc = d as unknown as WirDocument;
    this.doc = doc;
    if (d.wir !== '1.0') this.err('/wir', `unsupported WIR version ${JSON.stringify(d.wir)}; expected "1.0"`);
    this.str(d.lang, '/lang', 'lang', { re: VERSION_RE });
    if (d.sources !== undefined && this.arr(d.sources, '/sources', 'sources')) {
      d.sources.forEach((s, i) => this.str(s, ptr('/sources', i), 'source path', { nonEmpty: true }));
    }

    // Collect symbol tables first (so forward references inside pages resolve).
    for (const f of declaredForms(d)) this.forms.add(f);
    if (this.arr(d.assets, '/assets', 'assets')) this.assets(d.assets);
    if (isObj(d.design)) this.design(d.design);
    else this.err('/design', 'design must be an object');
    if (isObj(d.types)) this.typesTable(d.types);
    else this.err('/types', 'types must be an object');
    if (this.arr(d.pages, '/pages', 'pages')) {
      if (d.pages.length === 0) this.err('/pages', 'a site must have at least one page');
      if (d.pages.length > this.limits.maxPages) this.err('/pages', `too many pages (${d.pages.length} > ${this.limits.maxPages})`);
      d.pages.forEach((p, i) => {
        if (isObj(p) && typeof p.id === 'string') {
          if (this.pageIds.has(p.id)) this.err(ptr(ptr('/pages', i), 'id'), `duplicate page id "${p.id}"`);
          this.pageIds.add(p.id);
        }
      });
    }
    if (isObj(d.components)) {
      const names = Object.keys(d.components);
      if (names.length > this.limits.maxComponents) this.err('/components', `too many components (${names.length} > ${this.limits.maxComponents})`);
      for (const n of names) this.componentNames.add(n);
    } else this.err('/components', 'components must be an object');

    this.site(d.site);

    // consts
    if (this.arr(d.consts, '/consts', 'consts')) {
      d.consts.forEach((c, i) => {
        const p = ptr('/consts', i);
        if (!this.shape(c, p, 'const', ['name', 'type', 'value'])) return;
        if (this.str(c.name, ptr(p, 'name'), 'const name', { re: QUALIFIED_RE })) {
          if (this.consts.has(c.name)) this.err(ptr(p, 'name'), `duplicate const "${c.name}"`);
        }
        this.type(c.type, ptr(p, 'type'));
        this.expr(c.value, ptr(p, 'value'), { where: 'const', locals: new Set(), event: false, constsVisible: i }, 0);
        if (typeof c.name === 'string' && !this.consts.has(c.name)) this.consts.set(c.name, i);
      });
    }
    const allConsts = this.consts.size;

    // site state
    if (this.arr(d.state, '/state', 'state')) {
      this.stateVars(d.state, '/state', { where: 'siteState', locals: new Set(), event: false, constsVisible: allConsts }, this.siteState);
    }
    // site actions: names first, then bodies
    if (this.arr(d.actions, '/actions', 'actions')) {
      d.actions.forEach((a, i) => {
        if (isObj(a) && typeof a.name === 'string') {
          if (this.siteActions.has(a.name)) this.err(ptr(ptr('/actions', i), 'name'), `duplicate action "${a.name}"`);
          this.siteActions.set(a.name, Array.isArray(a.params) ? a.params.length : 0);
        }
      });
      d.actions.forEach((a, i) =>
        this.action(a, ptr('/actions', i), { where: 'siteAction', locals: new Set(), event: false, constsVisible: allConsts }),
      );
    }

    if (isObj(d.components)) {
      for (const [name, c] of Object.entries(d.components)) this.component(name, c, ptr('/components', name));
      this.checkRecursion();
    }
    if (Array.isArray(d.pages)) d.pages.forEach((p, i) => this.page(p, ptr('/pages', i)));
  }

  site(s: unknown): void {
    const p = '/site';
    if (!this.shape(s, p, 'site', ['title', 'kind', 'lang'], ['description', 'visibility', 'cover', 'tags', 'template', 'storyHours'])) return;
    this.str(s.title, ptr(p, 'title'), 'site.title', { nonEmpty: true, max: 120 });
    if (s.description !== undefined) this.str(s.description, ptr(p, 'description'), 'site.description', { max: 500 });
    this.oneOf(s.kind, ptr(p, 'kind'), 'site.kind', SITE_KINDS);
    this.str(s.lang, ptr(p, 'lang'), 'site.lang', { re: LANG_RE });
    if (s.visibility !== undefined) this.oneOf(s.visibility, ptr(p, 'visibility'), 'site.visibility', VISIBILITIES);
    if (s.cover !== undefined) {
      if (this.shape(s.cover, ptr(p, 'cover'), 'site.cover', ['k', 'id'])) {
        if (s.cover.k !== 'asset') this.err(ptr(ptr(p, 'cover'), 'k'), 'site.cover must be an asset expression');
        if (typeof s.cover.id !== 'string' || !this.assetIds.has(s.cover.id)) this.err(ptr(ptr(p, 'cover'), 'id'), `unknown asset ${JSON.stringify(s.cover.id)}`);
      }
    }
    if (s.tags !== undefined && this.arr(s.tags, ptr(p, 'tags'), 'site.tags')) {
      if (s.tags.length > 10) this.err(ptr(p, 'tags'), 'at most 10 tags');
      s.tags.forEach((t, i) => {
        if (this.str(t, ptr(ptr(p, 'tags'), i), 'tag', { nonEmpty: true, max: 40 }) && (t !== t.toLowerCase() || /[\s#,/]/u.test(t))) {
          this.err(ptr(ptr(p, 'tags'), i), 'tag must be lowercase without whitespace, "#", "," or "/"');
        }
      });
    }
    if (s.template !== undefined && this.shape(s.template, ptr(p, 'template'), 'site.template', ['name', 'from'])) {
      this.str(s.template.name, ptr(ptr(p, 'template'), 'name'), 'template name', { re: IDENT_RE });
      this.str(s.template.from, ptr(ptr(p, 'template'), 'from'), 'template source', { nonEmpty: true });
    }
    if (s.storyHours !== undefined) {
      this.int(s.storyHours, ptr(p, 'storyHours'), 'site.storyHours', 1, 168);
      if (s.kind !== 'story') this.err(ptr(p, 'storyHours'), 'storyHours is only valid for kind "story"');
    }
  }

  assets(list: unknown[]): void {
    if (list.length > this.limits.maxAssets) this.err('/assets', `too many assets (${list.length} > ${this.limits.maxAssets})`);
    list.forEach((a, i) => {
      const p = ptr('/assets', i);
      if (!this.shape(a, p, 'asset', ['id', 'path', 'kind'], ['mime', 'sha256', 'bytes', 'width', 'height', 'alt', 'placeholder', 'dominant', 'durationMs'])) return;
      if (this.str(a.id, ptr(p, 'id'), 'asset id', { re: ASSET_ID_RE })) {
        if (this.assetIds.has(a.id)) this.err(ptr(p, 'id'), `duplicate asset id "${a.id}"`);
        this.assetIds.add(a.id);
      }
      if (this.str(a.path, ptr(p, 'path'), 'asset path', { nonEmpty: true, max: 512 })) {
        if (a.path.startsWith('/') || a.path.split('/').includes('..') || /^[a-z][a-z0-9+.-]*:/i.test(a.path)) {
          this.err(ptr(p, 'path'), 'asset path must be project-relative (no leading "/", no "..", no scheme)');
        }
      }
      this.oneOf(a.kind, ptr(p, 'kind'), 'asset kind', ['image', 'video', 'audio', 'font', 'file']);
      if (a.mime !== undefined) this.str(a.mime, ptr(p, 'mime'), 'mime', { re: /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i });
      if (a.sha256 !== undefined) this.str(a.sha256, ptr(p, 'sha256'), 'sha256', { re: SHA256_RE });
      if (a.bytes !== undefined) this.int(a.bytes, ptr(p, 'bytes'), 'bytes', 0);
      if (a.width !== undefined) this.int(a.width, ptr(p, 'width'), 'width', 1, 100000);
      if (a.height !== undefined) this.int(a.height, ptr(p, 'height'), 'height', 1, 100000);
      if (a.alt !== undefined) this.str(a.alt, ptr(p, 'alt'), 'alt', { max: 1000 });
      if (a.placeholder !== undefined) this.str(a.placeholder, ptr(p, 'placeholder'), 'placeholder', { max: 200 });
      if (a.dominant !== undefined) this.str(a.dominant, ptr(p, 'dominant'), 'dominant', { re: COLOR_RE });
      if (a.durationMs !== undefined) this.int(a.durationMs, ptr(p, 'durationMs'), 'durationMs', 0);
    });
  }

  design(d: Record<string, unknown>): void {
    const p = '/design';
    if (!this.shape(d, p, 'design', ['name', 'chain', 'baseVersion', 'supports', 'colorMode', 'tokens', 'modes', 'fonts'])) return;
    this.str(d.name, ptr(p, 'name'), 'design name', { re: IDENT_RE });
    if (this.arr(d.chain, ptr(p, 'chain'), 'design.chain')) {
      if (d.chain.length < 1 || d.chain.length > 9) this.err(ptr(p, 'chain'), 'design.chain must have 1..9 entries');
      d.chain.forEach((c, i) => this.str(c, ptr(ptr(p, 'chain'), i), 'design name', { re: IDENT_RE }));
      if (d.chain.length && d.chain[d.chain.length - 1] !== d.name) this.err(ptr(p, 'chain'), 'design.chain must end with design.name');
    }
    this.str(d.baseVersion, ptr(p, 'baseVersion'), 'design.baseVersion', { re: VERSION_RE });
    const supportsDark = isObj(d.supports) && d.supports.dark === true;
    if (this.shape(d.supports, ptr(p, 'supports'), 'design.supports', ['dark']) && typeof d.supports.dark !== 'boolean') {
      this.err(ptr(ptr(p, 'supports'), 'dark'), 'supports.dark must be a boolean');
    }
    this.oneOf(d.colorMode, ptr(p, 'colorMode'), 'design.colorMode', COLOR_MODES);
    if (this.arr(d.fonts, ptr(p, 'fonts'), 'design.fonts')) {
      d.fonts.forEach((f, i) => {
        const fp = ptr(ptr(p, 'fonts'), i);
        if (!this.shape(f, fp, 'font', ['family', 'source', 'weights', 'italic'], ['ref'])) return;
        this.str(f.family, ptr(fp, 'family'), 'family', { nonEmpty: true, max: 200 });
        if (this.oneOf(f.source, ptr(fp, 'source'), 'font source', ['catalog', 'asset']) && f.source === 'asset') {
          if (typeof f.ref !== 'string' || !this.assetIds.has(f.ref)) this.err(ptr(fp, 'ref'), 'asset fonts need a "ref" to a declared asset');
        }
        if (this.arr(f.weights, ptr(fp, 'weights'), 'weights')) f.weights.forEach((w, j) => this.int(w, ptr(ptr(fp, 'weights'), j), 'weight', 1, 1000));
        if (typeof f.italic !== 'boolean') this.err(ptr(fp, 'italic'), 'italic must be a boolean');
      });
    }
    let total = 0;
    if (this.rec(d.tokens, ptr(p, 'tokens'), 'design.tokens')) {
      for (const [k, v] of Object.entries(d.tokens)) {
        total++;
        if (this.tokenEntry(k, v, ptr(ptr(p, 'tokens'), k))) this.tokens.add(k);
      }
    }
    if (this.rec(d.modes, ptr(p, 'modes'), 'design.modes')) {
      for (const [mode, table] of Object.entries(d.modes)) {
        const mp = ptr(ptr(p, 'modes'), mode);
        if (!MODE_KEYS.includes(mode)) this.err(mp, `invalid mode key "${mode}"; expected one of ${MODE_KEYS.join(', ')}`);
        else if (mode.startsWith('dark') && !supportsDark) this.err(mp, `mode "${mode}" present but design.supports.dark is false`);
        if (!this.rec(table, mp, 'mode table')) continue;
        for (const [k, v] of Object.entries(table)) {
          total++;
          if (this.tokenEntry(k, v, ptr(mp, k)) && !this.tokens.has(k)) {
            this.err(ptr(mp, k), `mode "${mode}" overrides token "${k}" that is not in the base table`);
          }
        }
      }
    }
    if (total > this.limits.maxTokens) this.err(p, `too many tokens (${total} > ${this.limits.maxTokens})`);
  }

  colorValue(v: unknown, path: string, what: string): void {
    if (!this.shape(v, path, what, ['$t', 'hex'], ['token'])) return;
    if (v.$t !== 'color') this.err(ptr(path, '$t'), `${what}: $t must be "color"`);
    this.str(v.hex, ptr(path, 'hex'), `${what}.hex`, { re: COLOR_RE });
    if (v.token !== undefined) this.str(v.token, ptr(path, 'token'), 'token');
  }

  lengthValue(v: unknown, path: string, what: string): void {
    if (!this.shape(v, path, what, ['$t', 'value', 'unit'], ['token'])) return;
    if (v.$t !== 'length') this.err(ptr(path, '$t'), `${what}: $t must be "length"`);
    this.num(v.value, ptr(path, 'value'), `${what}.value`);
    this.oneOf(v.unit, ptr(path, 'unit'), `${what}.unit`, WIR_LENGTH_UNITS);
    if (v.token !== undefined) this.str(v.token, ptr(path, 'token'), 'token');
  }

  tokenEntry(key: string, v: unknown, path: string): boolean {
    const dot = key.indexOf('.');
    const cat = key.slice(0, dot) as TokenCategory;
    const name = key.slice(dot + 1);
    if (dot < 0 || !(TOKEN_CATEGORIES as readonly string[]).includes(cat) || !IDENT_RE.test(name)) {
      this.err(path, `invalid token key "${key}" (expected "<category>.<name>")`);
      return false;
    }
    const before = this.errors.length;
    switch (cat) {
      case 'color':
        this.colorValue(v, path, 'color token');
        break;
      case 'space':
      case 'radius':
      case 'size':
        this.lengthValue(v, path, `${cat} token`);
        break;
      case 'font':
        if (typeof v === 'string') this.str(v, path, 'font family', { nonEmpty: true, max: 200 });
        else if (this.arr(v, path, 'font token (family stack)')) {
          if (v.length === 0) this.err(path, 'font family stack must not be empty');
          v.forEach((f, i) => this.str(f, ptr(path, i), 'font family', { nonEmpty: true, max: 200 }));
        }
        break;
      case 'type':
        if (this.shape(v, path, 'type token', ['family', 'size', 'weight', 'line'], ['tracking', 'italic'])) {
          if (typeof v.family === 'string') this.str(v.family, ptr(path, 'family'), 'family', { nonEmpty: true });
          else if (this.arr(v.family, ptr(path, 'family'), 'family')) {
            if (v.family.length === 0) this.err(ptr(path, 'family'), 'family must not be empty');
            v.family.forEach((f, i) => this.str(f, ptr(ptr(path, 'family'), i), 'font family', { nonEmpty: true }));
          }
          this.lengthValue(v.size, ptr(path, 'size'), 'size');
          this.int(v.weight, ptr(path, 'weight'), 'weight', 1, 1000);
          this.num(v.line, ptr(path, 'line'), 'line');
          if (v.tracking !== undefined) this.lengthValue(v.tracking, ptr(path, 'tracking'), 'tracking');
          if (v.italic !== undefined && typeof v.italic !== 'boolean') this.err(ptr(path, 'italic'), 'italic must be a boolean');
        }
        break;
      case 'shadow':
        if (this.arr(v, path, 'shadow token (layer list)')) {
          if (v.length > 8) this.err(path, 'at most 8 shadow layers');
          v.forEach((l, i) => {
            const lp = ptr(path, i);
            if (!this.shape(l, lp, 'shadow layer', ['x', 'y', 'blur', 'spread', 'color'])) return;
            for (const f of ['x', 'y', 'blur', 'spread']) this.lengthValue(l[f], ptr(lp, f), f);
            this.colorValue(l.color, ptr(lp, 'color'), 'color');
          });
        }
        break;
      case 'motion':
        if (typeof v === 'string') this.str(v, path, 'easing', { re: EASING_RE });
        else if (this.shape(v, path, 'motion token', ['$t', 'ms'], ['token'])) {
          if (v.$t !== 'duration') this.err(ptr(path, '$t'), 'motion token: $t must be "duration"');
          this.int(v.ms, ptr(path, 'ms'), 'ms', 0, 600_000);
        }
        break;
      case 'opacity':
        if (this.num(v, path, 'opacity') && ((v as number) < 0 || (v as number) > 1)) this.err(path, 'opacity must be within [0, 1]');
        break;
      case 'z':
        this.int(v, path, 'z', -1000, 1000);
        break;
    }
    return this.errors.length === before;
  }

  typesTable(t: Record<string, unknown>): void {
    for (const [name, ty] of Object.entries(t)) {
      if (!QUALIFIED_RE.test(name)) this.err(ptr('/types', name), `invalid type alias name "${name}"`);
      this.type(ty, ptr('/types', name));
    }
    // alias cycles
    const state = new Map<string, number>();
    const visit = (name: string, path: string): void => {
      const s = state.get(name);
      if (s === 2) return;
      if (s === 1) {
        this.err(path, `recursive type alias "${name}"`);
        return;
      }
      state.set(name, 1);
      const refs: string[] = [];
      collectRefs(t[name], refs);
      for (const r of refs) if (r in t) visit(r, ptr('/types', r));
      state.set(name, 2);
    };
    for (const name of Object.keys(t)) visit(name, ptr('/types', name));
  }

  type(t: unknown, path: string, depth = 0): void {
    if (depth > 32) {
      this.err(path, 'type nesting too deep');
      return;
    }
    if (!isObj(t) || typeof t.t !== 'string') {
      this.err(path, 'type must be an object with a string "t"');
      return;
    }
    if (PRIMITIVE_TYPES.has(t.t)) {
      this.shape(t, path, 'type', ['t']);
      return;
    }
    switch (t.t) {
      case 'list':
      case 'map':
      case 'optional':
        if (this.shape(t, path, `${t.t} type`, ['t', 'of'])) this.type(t.of, ptr(path, 'of'), depth + 1);
        return;
      case 'record':
        if (this.shape(t, path, 'record type', ['t', 'fields']) && this.rec(t.fields, ptr(path, 'fields'), 'fields')) {
          for (const [f, ft] of Object.entries(t.fields)) {
            if (!IDENT_RE.test(f)) this.err(ptr(ptr(path, 'fields'), f), `invalid field name "${f}"`);
            this.type(ft, ptr(ptr(path, 'fields'), f), depth + 1);
          }
        }
        return;
      case 'union':
        if (this.shape(t, path, 'union type', ['t', 'members']) && this.arr(t.members, ptr(path, 'members'), 'members')) {
          if (t.members.length < 2) this.err(ptr(path, 'members'), 'a union needs at least 2 members');
          let nonLiteral = 0;
          t.members.forEach((m, i) => {
            this.type(m, ptr(ptr(path, 'members'), i), depth + 1);
            if (isObj(m) && m.t !== 'literal') nonLiteral++;
          });
          if (nonLiteral > 1) this.err(ptr(path, 'members'), 'a union may contain at most one non-literal member');
        }
        return;
      case 'literal':
        if (this.shape(t, path, 'literal type', ['t', 'value'])) this.str(t.value, ptr(path, 'value'), 'literal value');
        return;
      case 'ref':
        if (this.shape(t, path, 'type ref', ['t', 'name']) && this.str(t.name, ptr(path, 'name'), 'type name')) {
          if (isObj(this.doc.types) && !(t.name in this.doc.types)) this.err(ptr(path, 'name'), `unknown type "${t.name}"`);
        }
        return;
      default:
        this.err(ptr(path, 't'), `unknown type kind "${t.t}"`);
    }
  }

  stateVars(list: unknown[], path: string, ctx: Ctx, into: Set<string>): void {
    const seen = new Set<string>();
    list.forEach((s, i) => {
      const p = ptr(path, i);
      if (!this.shape(s, p, 'state variable', ['name', 'type', 'init'])) return;
      this.type(s.type, ptr(p, 'type'));
      // Initializers may read constants and *earlier* state of the same scope (runtime.md R-3.3).
      this.expr(s.init, ptr(p, 'init'), { ...ctx, stateVisible: new Set(seen) }, 0);
      if (this.str(s.name, ptr(p, 'name'), 'state name', { re: IDENT_RE })) {
        if (into.has(s.name)) this.err(ptr(p, 'name'), `duplicate state "${s.name}"`);
        into.add(s.name);
        seen.add(s.name);
      }
    });
  }

  params(list: unknown, path: string, ctx: Ctx | null): string[] {
    const names: string[] = [];
    if (!this.arr(list, path, 'params')) return names;
    list.forEach((prm, i) => {
      const p = ptr(path, i);
      if (!this.shape(prm, p, 'param', ['name', 'type'], ['default'])) return;
      if (this.str(prm.name, ptr(p, 'name'), 'param name', { re: IDENT_RE })) {
        if (names.includes(prm.name)) this.err(ptr(p, 'name'), `duplicate param "${prm.name}"`);
        names.push(prm.name);
      }
      this.type(prm.type, ptr(p, 'type'));
      if (prm.default !== undefined) {
        if (ctx) this.expr(prm.default, ptr(p, 'default'), ctx, 0);
        else this.err(ptr(p, 'default'), 'defaults are not allowed here');
      }
    });
    return names;
  }

  action(a: unknown, path: string, ctx: Ctx): void {
    if (!this.shape(a, path, 'action', ['name', 'params', 'body'])) return;
    this.str(a.name, ptr(path, 'name'), 'action name', { re: IDENT_RE });
    const names = this.params(a.params, ptr(path, 'params'), null);
    const locals = new Set([...ctx.locals, ...names]);
    this.stmts(a.body, ptr(path, 'body'), { ...ctx, locals, event: false, stmt: true });
  }

  component(name: string, c: unknown, path: string): void {
    if (!COMPONENT_NAME_RE.test(name) && !QUALIFIED_RE.test(name)) this.err(path, `invalid component name "${name}"`);
    if (!this.shape(c, path, 'component', ['name', 'params', 'events', 'slots', 'state', 'actions', 'body'], ['source'])) return;
    if (c.name !== name) this.err(ptr(path, 'name'), `component name "${String(c.name)}" does not match its key "${name}"`);
    const comp = c as unknown as WirComponent;
    this.currentComponent = name;
    this.useGraph.set(name, new Set());
    const allConsts = this.consts.size;
    this.params(c.params, ptr(path, 'params'), { where: 'compDefault', locals: new Set(), event: false, constsVisible: allConsts, comp });
    if (this.arr(c.events, ptr(path, 'events'), 'events')) {
      const seen = new Set<string>();
      c.events.forEach((e, i) => {
        const ep = ptr(ptr(path, 'events'), i);
        if (!this.shape(e, ep, 'event decl', ['name', 'params'])) return;
        if (this.str(e.name, ptr(ep, 'name'), 'event name', { re: IDENT_RE })) {
          if (seen.has(e.name)) this.err(ptr(ep, 'name'), `duplicate event "${e.name}"`);
          seen.add(e.name);
        }
        this.params(e.params, ptr(ep, 'params'), null);
      });
    }
    if (this.arr(c.slots, ptr(path, 'slots'), 'slots')) {
      const seen = new Set<string>();
      c.slots.forEach((s, i) => {
        if (this.str(s, ptr(ptr(path, 'slots'), i), 'slot name', { re: IDENT_RE })) {
          if (seen.has(s)) this.err(ptr(ptr(path, 'slots'), i), `duplicate slot "${s}"`);
          seen.add(s);
        }
      });
    }
    if (c.source !== undefined) this.int(c.source, ptr(path, 'source'), 'source index', 0);
    const compState = new Set<string>();
    if (this.arr(c.state, ptr(path, 'state'), 'state')) {
      this.stateVars(c.state, ptr(path, 'state'), { where: 'compState', locals: new Set(), event: false, constsVisible: allConsts, comp }, compState);
    }
    const ctx: Ctx = { where: 'component', comp, locals: new Set(), event: false, constsVisible: allConsts };
    if (this.arr(c.actions, ptr(path, 'actions'), 'actions')) {
      const seen = new Set<string>();
      c.actions.forEach((a, i) => {
        if (isObj(a) && typeof a.name === 'string') {
          if (seen.has(a.name)) this.err(ptr(ptr(ptr(path, 'actions'), i), 'name'), `duplicate action "${a.name}"`);
          seen.add(a.name);
        }
      });
      c.actions.forEach((a, i) => this.action(a, ptr(ptr(path, 'actions'), i), ctx));
    }
    this.nodes(c.body, ptr(path, 'body'), ctx, 0);
    this.currentComponent = null;
  }

  checkRecursion(): void {
    const state = new Map<string, number>();
    const visit = (n: string, stack: string[]): void => {
      const s = state.get(n);
      if (s === 2) return;
      if (s === 1) {
        this.err(ptr('/components', n), `recursive component use: ${[...stack, n].join(' -> ')}`);
        return;
      }
      state.set(n, 1);
      for (const m of this.useGraph.get(n) ?? []) visit(m, [...stack, n]);
      state.set(n, 2);
    };
    for (const n of this.useGraph.keys()) visit(n, []);
  }

  page(pg: unknown, path: string): void {
    if (!this.shape(pg, path, 'page', ['id', 'title', 'slug', 'state', 'actions', 'body'], ['options', 'span'])) return;
    if (this.str(pg.id, ptr(path, 'id'), 'page id (identifier, at most 64 characters)', { re: PAGE_ID_RE }) && RESERVED_PAGE_IDS.has(pg.id)) {
      this.err(ptr(path, 'id'), `page id "${pg.id}" is reserved`);
    }
    this.str(pg.title, ptr(path, 'title'), 'page title', { max: 120 });
    if (this.str(pg.slug, ptr(path, 'slug'), 'page slug', { re: SLUG_RE })) {
      if (this.pageSlugs.has(pg.slug)) this.err(ptr(path, 'slug'), `duplicate page slug "${pg.slug}"`);
      this.pageSlugs.add(pg.slug);
    }
    if (pg.options !== undefined && this.shape(pg.options, ptr(path, 'options'), 'page options', [], ['transition', 'colorMode', 'hidden'])) {
      const o = pg.options;
      if (o.transition !== undefined) this.oneOf(o.transition, ptr(ptr(path, 'options'), 'transition'), 'transition', PAGE_TRANSITIONS);
      if (o.colorMode !== undefined) this.oneOf(o.colorMode, ptr(ptr(path, 'options'), 'colorMode'), 'colorMode', COLOR_MODES);
      if (o.hidden !== undefined && typeof o.hidden !== 'boolean') this.err(ptr(ptr(path, 'options'), 'hidden'), 'hidden must be a boolean');
    }
    if (pg.span !== undefined) this.span(pg.span, ptr(path, 'span'));
    const page = pg as unknown as WirPage;
    const allConsts = this.consts.size;
    const pageState = new Set<string>();
    if (this.arr(pg.state, ptr(path, 'state'), 'state')) {
      this.stateVars(pg.state, ptr(path, 'state'), { where: 'pageState', page, locals: new Set(), event: false, constsVisible: allConsts }, pageState);
    }
    const ctx: Ctx = { where: 'page', page, locals: new Set(), event: false, constsVisible: allConsts };
    if (this.arr(pg.actions, ptr(path, 'actions'), 'actions')) {
      const seen = new Set<string>();
      pg.actions.forEach((a, i) => {
        if (isObj(a) && typeof a.name === 'string') {
          if (seen.has(a.name)) this.err(ptr(ptr(ptr(path, 'actions'), i), 'name'), `duplicate action "${a.name}"`);
          seen.add(a.name);
        }
      });
      pg.actions.forEach((a, i) => this.action(a, ptr(ptr(path, 'actions'), i), ctx));
    }
    this.nodes(pg.body, ptr(path, 'body'), ctx, 0);
  }

  span(s: unknown, path: string): void {
    if (!Array.isArray(s) || s.length !== 3 || !s.every((x) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0)) {
      this.err(path, 'span must be [fileIndex, line, col] of non-negative integers');
    }
  }

  // -- nodes ---------------------------------------------------------------------

  nodes(list: unknown, path: string, ctx: Ctx, depth: number): void {
    if (!this.arr(list, path, 'node list')) return;
    list.forEach((n, i) => this.node(n, ptr(path, i), ctx, depth + 1));
  }

  handlers(on: unknown, path: string, ctx: Ctx, allowed: ((name: string) => boolean) | null): void {
    if (!this.rec(on, path, 'handlers')) return;
    for (const [ev, body] of Object.entries(on)) {
      if (!IDENT_RE.test(ev)) this.err(ptr(path, ev), `invalid event name "${ev}"`);
      else if (allowed && !allowed(ev)) this.err(ptr(path, ev), `unknown event "${ev}"`);
      this.stmts(body, ptr(path, ev), { ...ctx, event: true, stmt: true });
    }
  }

  props(props: unknown, path: string, ctx: Ctx): void {
    if (!this.rec(props, path, 'props')) return;
    for (const [k, v] of Object.entries(props)) {
      const pp = ptr(path, k);
      if (!IDENT_RE.test(k)) this.err(pp, `invalid prop name "${k}"`);
      if (isObj(v) && v.k === 'bind') {
        if (this.shape(v, pp, 'bind', ['k', 'target'])) this.target(v.target, ptr(pp, 'target'), ctx);
      } else {
        this.expr(v, pp, ctx, 0);
      }
    }
  }

  node(n: unknown, path: string, ctx: Ctx, depth: number): void {
    this.count(path);
    if (depth > this.limits.maxNodeDepth) {
      this.err(path, `render tree deeper than ${this.limits.maxNodeDepth}`);
      return;
    }
    if (!isObj(n) || typeof n.n !== 'string') {
      this.err(path, 'node must be an object with a string "n"');
      return;
    }
    if (n.span !== undefined) this.span(n.span, ptr(path, 'span'));
    switch (n.n) {
      case 'el': {
        if (!this.shape(n, path, 'element node', ['n', 'type', 'props'], ['key', 'on', 'children', 'slots', 'span'])) return;
        if (this.str(n.type, ptr(path, 'type'), 'element type', { re: COMPONENT_NAME_RE })) {
          if (this.opts.isSystemComponent && !this.opts.isSystemComponent(n.type)) {
            this.err(ptr(path, 'type'), `"${n.type}" is not an official system component`);
          }
        }
        if (n.key !== undefined) this.expr(n.key, ptr(path, 'key'), ctx, 0);
        this.props(n.props, ptr(path, 'props'), ctx);
        if (n.type === FORM_COMPONENT && isObj(n.props)) {
          const id = n.props.id;
          if (!(isObj(id) && id.k === 'lit' && id.t === 'string' && typeof id.v === 'string' && FORM_ID_RE.test(id.v))) {
            this.err(ptr(ptr(path, 'props'), 'id'), 'Form id must be a constant string matching [a-zA-Z][a-zA-Z0-9_-]{0,63}');
          }
        }
        if (n.on !== undefined) this.handlers(n.on, ptr(path, 'on'), ctx, null);
        if (n.children !== undefined) this.nodes(n.children, ptr(path, 'children'), ctx, depth);
        if (n.slots !== undefined && this.rec(n.slots, ptr(path, 'slots'), 'slots')) {
          for (const [s, body] of Object.entries(n.slots)) {
            if (!IDENT_RE.test(s)) this.err(ptr(ptr(path, 'slots'), s), `invalid slot name "${s}"`);
            this.nodes(body, ptr(ptr(path, 'slots'), s), ctx, depth);
          }
        }
        return;
      }
      case 'use': {
        if (!this.shape(n, path, 'use node', ['n', 'component', 'props'], ['key', 'on', 'slots', 'span'])) return;
        let target: WirComponent | undefined;
        if (this.str(n.component, ptr(path, 'component'), 'component name')) {
          if (!this.componentNames.has(n.component)) this.err(ptr(path, 'component'), `unknown component "${n.component}"`);
          else {
            target = (this.doc.components as Record<string, WirComponent>)[n.component];
            if (this.currentComponent) this.useGraph.get(this.currentComponent)?.add(n.component);
          }
        }
        if (n.key !== undefined) this.expr(n.key, ptr(path, 'key'), ctx, 0);
        this.props(n.props, ptr(path, 'props'), ctx);
        if (target && isObj(n.props) && Array.isArray(target.params)) {
          const names = new Set(target.params.map((p) => p?.name));
          for (const k of Object.keys(n.props)) if (!names.has(k)) this.err(ptr(ptr(path, 'props'), k), `component "${target.name}" has no param "${k}"`);
          for (const prm of target.params) {
            if (isObj(prm) && prm.default === undefined && !(isObj(prm.type) && prm.type.t === 'optional') && !(prm.name in n.props)) {
              this.err(ptr(path, 'props'), `missing required param "${prm.name}" of component "${target.name}"`);
            }
          }
        }
        const evs = target && Array.isArray(target.events) ? new Set(target.events.map((e) => e?.name)) : null;
        if (n.on !== undefined) this.handlers(n.on, ptr(path, 'on'), ctx, evs ? (e) => evs.has(e) : null);
        if (n.slots !== undefined && this.rec(n.slots, ptr(path, 'slots'), 'slots')) {
          const slots = target && Array.isArray(target.slots) ? new Set(target.slots) : null;
          for (const [s, body] of Object.entries(n.slots)) {
            if (slots && !slots.has(s)) this.err(ptr(ptr(path, 'slots'), s), `component "${target!.name}" has no slot "${s}"`);
            this.nodes(body, ptr(ptr(path, 'slots'), s), ctx, depth);
          }
        }
        return;
      }
      case 'text':
        if (!this.shape(n, path, 'text node', ['n', 'value'], ['span'])) return;
        this.expr(n.value, ptr(path, 'value'), ctx, 0);
        return;
      case 'if':
        if (!this.shape(n, path, 'if node', ['n', 'branches'], ['else', 'span'])) return;
        if (this.arr(n.branches, ptr(path, 'branches'), 'branches')) {
          if (n.branches.length === 0) this.err(ptr(path, 'branches'), 'if needs at least one branch');
          n.branches.forEach((b, i) => {
            const bp = ptr(ptr(path, 'branches'), i);
            if (!this.shape(b, bp, 'branch', ['test', 'body'])) return;
            this.expr(b.test, ptr(bp, 'test'), ctx, 0);
            this.nodes(b.body, ptr(bp, 'body'), ctx, depth);
          });
        }
        if (n.else !== undefined) this.nodes(n.else, ptr(path, 'else'), ctx, depth);
        return;
      case 'for': {
        if (!this.shape(n, path, 'for node', ['n', 'each', 'as', 'body'], ['index', 'key', 'span'])) return;
        this.expr(n.each, ptr(path, 'each'), ctx, 0);
        const locals = new Set(ctx.locals);
        if (this.str(n.as, ptr(path, 'as'), 'loop variable', { re: IDENT_RE })) locals.add(n.as);
        if (n.index !== undefined && this.str(n.index, ptr(path, 'index'), 'index variable', { re: IDENT_RE })) {
          if (n.index === n.as) this.err(ptr(path, 'index'), 'index variable must differ from loop variable');
          locals.add(n.index);
        }
        const inner = { ...ctx, locals };
        if (n.key !== undefined) this.expr(n.key, ptr(path, 'key'), inner, 0);
        this.nodes(n.body, ptr(path, 'body'), inner, depth);
        return;
      }
      case 'slot':
        if (!this.shape(n, path, 'slot node', ['n', 'name'], ['fallback', 'span'])) return;
        if (ctx.where !== 'component' || !ctx.comp) this.err(path, 'slot outlets are only allowed inside component bodies');
        else if (typeof n.name === 'string' && Array.isArray(ctx.comp.slots) && !ctx.comp.slots.includes(n.name)) {
          this.err(ptr(path, 'name'), `slot "${n.name}" is not declared in component slots`);
        }
        this.str(n.name, ptr(path, 'name'), 'slot name', { re: IDENT_RE });
        if (n.fallback !== undefined) this.nodes(n.fallback, ptr(path, 'fallback'), ctx, depth);
        return;
      default:
        this.err(ptr(path, 'n'), `unknown node kind "${n.n}"`);
    }
  }

  // -- statements ---------------------------------------------------------------

  stmts(list: unknown, path: string, ctx: Ctx): void {
    if (!this.arr(list, path, 'statement list')) return;
    list.forEach((s, i) => this.stmt(s, ptr(path, i), ctx));
  }

  target(t: unknown, path: string, ctx: Ctx): void {
    if (!this.shape(t, path, 'target', ['scope', 'name'], ['path'])) return;
    const allowed = TARGET_SCOPES_BY_WHERE[ctx.where] ?? [];
    if (!this.oneOf(t.scope, ptr(path, 'scope'), 'target scope', ['site', 'page', 'comp'])) return;
    if (!allowed.includes(t.scope as string)) {
      this.err(ptr(path, 'scope'), `cannot assign to ${String(t.scope)} state here`);
    } else if (typeof t.name === 'string') {
      const known =
        t.scope === 'site'
          ? this.siteState.has(t.name)
          : t.scope === 'page'
            ? !!ctx.page?.state?.some((s) => s?.name === t.name)
            : !!ctx.comp?.state?.some((s) => s?.name === t.name);
      if (!known) this.err(ptr(path, 'name'), `unknown ${String(t.scope)} state "${t.name}"`);
    } else this.err(ptr(path, 'name'), 'target name must be a string');
    if (t.path !== undefined && this.arr(t.path, ptr(path, 'path'), 'target path')) {
      t.path.forEach((seg, i) => {
        const sp = ptr(ptr(path, 'path'), i);
        if (isObj(seg) && 'key' in seg) {
          if (this.shape(seg, sp, 'path segment', ['key'])) this.str(seg.key, ptr(sp, 'key'), 'key', { re: IDENT_RE });
        } else if (isObj(seg) && 'index' in seg) {
          if (this.shape(seg, sp, 'path segment', ['index'])) this.expr(seg.index, ptr(sp, 'index'), ctx, 0);
        } else this.err(sp, 'path segment must be {key} or {index}');
      });
    }
  }

  stmt(s: unknown, path: string, ctx: Ctx): void {
    this.count(path);
    if (!isObj(s) || typeof s.s !== 'string') {
      this.err(path, 'statement must be an object with a string "s"');
      return;
    }
    switch (s.s) {
      case 'set':
      case 'append':
        if (!this.shape(s, path, `${s.s} statement`, ['s', 'target', 'value'])) return;
        this.target(s.target, ptr(path, 'target'), ctx);
        this.expr(s.value, ptr(path, 'value'), ctx, 0);
        return;
      case 'toggle':
        if (!this.shape(s, path, 'toggle statement', ['s', 'target'])) return;
        this.target(s.target, ptr(path, 'target'), ctx);
        return;
      case 'remove':
        if (!this.shape(s, path, 'remove statement', ['s', 'target'], ['value', 'at'])) return;
        this.target(s.target, ptr(path, 'target'), ctx);
        if ((s.value === undefined) === (s.at === undefined)) this.err(path, 'remove needs exactly one of "value" or "at"');
        if (s.value !== undefined) this.expr(s.value, ptr(path, 'value'), ctx, 0);
        if (s.at !== undefined) this.expr(s.at, ptr(path, 'at'), ctx, 0);
        return;
      case 'navigate':
        if (s.to === 'page') {
          if (!this.shape(s, path, 'navigate statement', ['s', 'to', 'page'])) return;
          if (typeof s.page !== 'string' || !this.pageIds.has(s.page)) this.err(ptr(path, 'page'), `unknown page ${JSON.stringify(s.page)}`);
        } else {
          if (!this.shape(s, path, 'navigate statement', ['s', 'to'])) return;
          this.oneOf(s.to, ptr(path, 'to'), 'navigate target', ['page', 'next', 'prev', 'first', 'last']);
        }
        return;
      case 'open':
        if (!this.shape(s, path, 'open statement', ['s', 'url'])) return;
        this.expr(s.url, ptr(path, 'url'), ctx, 0);
        return;
      case 'share':
        if (s.target === 'url') {
          if (!this.shape(s, path, 'share statement', ['s', 'target', 'url'])) return;
          this.expr(s.url, ptr(path, 'url'), ctx, 0);
        } else {
          if (!this.shape(s, path, 'share statement', ['s', 'target'])) return;
          this.oneOf(s.target, ptr(path, 'target'), 'share target', ['site', 'page', 'story', 'url']);
        }
        return;
      case 'copy':
        if (!this.shape(s, path, 'copy statement', ['s', 'value'])) return;
        this.expr(s.value, ptr(path, 'value'), ctx, 0);
        return;
      case 'toast':
        if (!this.shape(s, path, 'toast statement', ['s', 'message'], ['tone'])) return;
        if (s.tone !== undefined) this.oneOf(s.tone, ptr(path, 'tone'), 'toast tone', TOAST_TONES);
        this.expr(s.message, ptr(path, 'message'), ctx, 0);
        return;
      case 'emit': {
        if (!this.shape(s, path, 'emit statement', ['s', 'event', 'payload'])) return;
        if (ctx.where !== 'component' || !ctx.comp) {
          this.err(path, 'emit is only allowed inside components');
        } else if (typeof s.event === 'string') {
          const decl = Array.isArray(ctx.comp.events) ? ctx.comp.events.find((e) => e?.name === s.event) : undefined;
          if (!decl) this.err(ptr(path, 'event'), `component "${ctx.comp.name}" declares no event "${s.event}"`);
          else if (isObj(s.payload) && Array.isArray(decl.params)) {
            const want = decl.params.map((p) => p?.name).sort();
            const got = Object.keys(s.payload).sort();
            if (want.join(',') !== got.join(',')) {
              this.err(ptr(path, 'payload'), `payload keys [${got.join(', ')}] do not match event params [${want.join(', ')}]`);
            }
          }
        }
        if (this.rec(s.payload, ptr(path, 'payload'), 'payload')) {
          for (const [k, v] of Object.entries(s.payload)) this.expr(v, ptr(ptr(path, 'payload'), k), ctx, 0);
        }
        return;
      }
      case 'call': {
        if (!this.shape(s, path, 'call statement', ['s', 'scope', 'action', 'args'])) return;
        let arity: number | undefined;
        const name = s.action;
        if (this.oneOf(s.scope, ptr(path, 'scope'), 'call scope', ['site', 'page', 'comp']) && typeof name === 'string') {
          const allowed = TARGET_SCOPES_BY_WHERE[ctx.where] ?? [];
          if (!allowed.includes(s.scope as string)) this.err(ptr(path, 'scope'), `cannot call ${String(s.scope)} actions here`);
          else if (s.scope === 'site') arity = this.siteActions.get(name);
          else {
            const list = s.scope === 'page' ? ctx.page?.actions : ctx.comp?.actions;
            const a = Array.isArray(list) ? list.find((x) => x?.name === name) : undefined;
            arity = a && Array.isArray(a.params) ? a.params.length : undefined;
          }
          if (allowed.includes(s.scope as string) && arity === undefined) this.err(ptr(path, 'action'), `unknown ${String(s.scope)} action "${name}"`);
        } else this.str(name, ptr(path, 'action'), 'action name');
        if (this.arr(s.args, ptr(path, 'args'), 'args')) {
          if (arity !== undefined && s.args.length !== arity) this.err(ptr(path, 'args'), `action "${String(name)}" expects ${arity} argument(s), got ${s.args.length}`);
          s.args.forEach((a, i) => this.expr(a, ptr(ptr(path, 'args'), i), ctx, 0));
        }
        return;
      }
      case 'invoke':
        if (!this.shape(s, path, 'invoke statement', ['s', 'action', 'args'])) return;
        this.oneOf(s.action, ptr(path, 'action'), 'platform action', PLATFORM_ACTION_NAMES);
        if (this.rec(s.args, ptr(path, 'args'), 'args')) {
          for (const [k, v] of Object.entries(s.args)) {
            if (!IDENT_RE.test(k)) this.err(ptr(ptr(path, 'args'), k), `invalid argument name "${k}"`);
            this.expr(v, ptr(ptr(path, 'args'), k), ctx, 0);
          }
          const formId = s.args.formId;
          if (s.action === 'webster.form.submit' && isObj(formId) && formId.k === 'lit' && formId.t === 'string') {
            if (typeof formId.v !== 'string' || !this.forms.has(formId.v)) {
              this.err(ptr(ptr(path, 'args'), 'formId'), `form ${JSON.stringify(formId.v)} is not declared by any Form element`);
            }
          }
        }
        return;
      case 'if':
        if (!this.shape(s, path, 'if statement', ['s', 'branches'], ['else'])) return;
        if (this.arr(s.branches, ptr(path, 'branches'), 'branches')) {
          if (s.branches.length === 0) this.err(ptr(path, 'branches'), 'if needs at least one branch');
          s.branches.forEach((b, i) => {
            const bp = ptr(ptr(path, 'branches'), i);
            if (!this.shape(b, bp, 'branch', ['test', 'body'])) return;
            this.expr(b.test, ptr(bp, 'test'), ctx, 0);
            this.stmts(b.body, ptr(bp, 'body'), ctx);
          });
        }
        if (s.else !== undefined) this.stmts(s.else, ptr(path, 'else'), ctx);
        return;
      default:
        this.err(ptr(path, 's'), `unknown statement kind "${s.s}"`);
    }
  }

  // -- expressions --------------------------------------------------------------

  expr(e: unknown, path: string, ctx: Ctx, depth: number): void {
    this.count(path);
    if (depth > this.limits.maxExprDepth) {
      this.err(path, `expression deeper than ${this.limits.maxExprDepth}`);
      return;
    }
    if (!isObj(e) || typeof e.k !== 'string') {
      this.err(path, 'expression must be an object with a string "k"');
      return;
    }
    const d = depth + 1;
    switch (e.k) {
      case 'lit':
        this.literal(e, path);
        return;
      case 'var': {
        if (!this.shape(e, path, 'var expression', ['k', 'scope', 'name'])) return;
        if (!this.oneOf(e.scope, ptr(path, 'scope'), 'scope', ['const', 'site', 'page', 'prop', 'comp', 'local'])) return;
        if (!this.str(e.name, ptr(path, 'name'), 'variable name', { re: QUALIFIED_RE })) return;
        const scope = e.scope as string;
        const name = e.name;
        if (!SCOPES_BY_WHERE[ctx.where].includes(scope)) {
          this.err(ptr(path, 'scope'), `scope "${scope}" is not accessible in ${ctx.where}`);
          return;
        }
        let ok: boolean;
        switch (scope) {
          case 'const': {
            const idx = this.consts.get(name);
            ok = idx !== undefined && idx < ctx.constsVisible;
            break;
          }
          case 'site':
            ok = ctx.where === 'siteState' ? !!ctx.stateVisible?.has(name) : this.siteState.has(name);
            break;
          case 'page':
            ok = ctx.where === 'pageState' ? !!ctx.stateVisible?.has(name) : !!ctx.page?.state?.some((s) => s?.name === name);
            break;
          case 'prop':
            ok = !!ctx.comp?.params?.some((p) => p?.name === name);
            break;
          case 'comp':
            ok = ctx.where === 'compState' ? !!ctx.stateVisible?.has(name) : !!ctx.comp?.state?.some((s) => s?.name === name);
            break;
          default:
            ok = ctx.locals.has(name);
        }
        if (!ok) this.err(ptr(path, 'name'), `unknown ${scope} variable "${name}"`);
        return;
      }
      case 'event':
        if (!this.shape(e, path, 'event expression', ['k'])) return;
        if (!ctx.event) this.err(path, '$event is only available inside event handlers');
        return;
      case 'result':
        if (!this.shape(e, path, 'result expression', ['k'])) return;
        if (!ctx.stmt) this.err(path, '$result is only available inside handler and action statements');
        return;
      case 'viewer':
      case 'siteinfo':
        if (!this.shape(e, path, `${e.k} expression`, ['k'])) return;
        if (ctx.where === 'const') this.err(path, `${e.k === 'viewer' ? '$viewer' : '$site'} is not available in constants`);
        return;
      case 'tok':
        if (!this.shape(e, path, 'token expression', ['k', 'cat', 'name'])) return;
        if (this.oneOf(e.cat, ptr(path, 'cat'), 'token category', TOKEN_CATEGORIES) && this.str(e.name, ptr(path, 'name'), 'token name', { re: IDENT_RE })) {
          if (!this.tokens.has(`${e.cat as string}.${e.name}`)) this.err(path, `unknown design token $${e.cat as string}.${e.name}`);
        }
        return;
      case 'asset':
        if (!this.shape(e, path, 'asset expression', ['k', 'id'])) return;
        if (typeof e.id !== 'string' || !this.assetIds.has(e.id)) this.err(ptr(path, 'id'), `unknown asset ${JSON.stringify(e.id)}`);
        return;
      case 'get':
        if (!this.shape(e, path, 'member expression', ['k', 'obj', 'key'], ['opt'])) return;
        this.str(e.key, ptr(path, 'key'), 'member key', { re: IDENT_RE });
        if (e.opt !== undefined && typeof e.opt !== 'boolean') this.err(ptr(path, 'opt'), 'opt must be a boolean');
        this.expr(e.obj, ptr(path, 'obj'), ctx, d);
        return;
      case 'idx':
        if (!this.shape(e, path, 'index expression', ['k', 'obj', 'index'])) return;
        this.expr(e.obj, ptr(path, 'obj'), ctx, d);
        this.expr(e.index, ptr(path, 'index'), ctx, d);
        return;
      case 'un':
        if (!this.shape(e, path, 'unary expression', ['k', 'op', 'x'])) return;
        this.oneOf(e.op, ptr(path, 'op'), 'unary operator', ['!', 'neg']);
        this.expr(e.x, ptr(path, 'x'), ctx, d);
        return;
      case 'bin':
        if (!this.shape(e, path, 'binary expression', ['k', 'op', 'l', 'r'])) return;
        this.oneOf(e.op, ptr(path, 'op'), 'binary operator', WIR_BINARY_OPS);
        this.expr(e.l, ptr(path, 'l'), ctx, d);
        this.expr(e.r, ptr(path, 'r'), ctx, d);
        return;
      case 'cond':
        if (!this.shape(e, path, 'conditional expression', ['k', 'test', 'then', 'else'])) return;
        this.expr(e.test, ptr(path, 'test'), ctx, d);
        this.expr(e.then, ptr(path, 'then'), ctx, d);
        this.expr(e.else, ptr(path, 'else'), ctx, d);
        return;
      case 'list':
        if (!this.shape(e, path, 'list expression', ['k', 'items'])) return;
        if (this.arr(e.items, ptr(path, 'items'), 'items')) e.items.forEach((x, i) => this.expr(x, ptr(ptr(path, 'items'), i), ctx, d));
        return;
      case 'rec':
        if (!this.shape(e, path, 'record expression', ['k', 'fields'])) return;
        if (this.rec(e.fields, ptr(path, 'fields'), 'fields')) {
          for (const [k, v] of Object.entries(e.fields)) this.expr(v, ptr(ptr(path, 'fields'), k), ctx, d);
        }
        return;
      case 'str':
        if (!this.shape(e, path, 'string expression', ['k', 'parts'])) return;
        if (this.arr(e.parts, ptr(path, 'parts'), 'parts')) {
          e.parts.forEach((p, i) => {
            if (typeof p !== 'string') this.expr(p, ptr(ptr(path, 'parts'), i), ctx, d);
          });
        }
        return;
      case 'call': {
        if (!this.shape(e, path, 'call expression', ['k', 'fn', 'args'])) return;
        if (!this.oneOf(e.fn, ptr(path, 'fn'), 'builtin', BUILTIN_NAMES)) return;
        const info = BUILTINS[e.fn as keyof typeof BUILTINS];
        if (this.arr(e.args, ptr(path, 'args'), 'args')) {
          if (e.args.length < info.minArgs || e.args.length > info.maxArgs) {
            this.err(ptr(path, 'args'), `${String(e.fn)}() takes ${info.minArgs === info.maxArgs ? info.minArgs : `${info.minArgs}..${info.maxArgs}`} argument(s), got ${e.args.length}`);
          }
          for (const li of info.literalArgs ?? []) {
            const a = e.args[li];
            if (a !== undefined && !(isObj(a) && a.k === 'lit' && a.t === 'string')) {
              this.err(ptr(ptr(path, 'args'), li), `${String(e.fn)}() argument ${li + 1} must be a string literal field name`);
            }
          }
          e.args.forEach((a, i) => this.expr(a, ptr(ptr(path, 'args'), i), ctx, d));
        }
        return;
      }
      case 'bind':
        this.err(path, 'bind is only allowed as a prop value');
        return;
      default:
        this.err(ptr(path, 'k'), `unknown expression kind "${e.k}"`);
    }
  }

  literal(e: Record<string, unknown>, path: string): void {
    const t = e.t;
    if (t === 'length') {
      if (!this.shape(e, path, 'length literal', ['k', 't', 'v', 'unit'])) return;
      this.num(e.v, ptr(path, 'v'), 'length value');
      this.oneOf(e.unit, ptr(path, 'unit'), 'unit', WIR_LENGTH_UNITS);
      return;
    }
    if (!this.shape(e, path, 'literal', ['k', 't', 'v'])) return;
    const vp = ptr(path, 'v');
    switch (t) {
      case 'none':
        if (e.v !== null) this.err(vp, 'none literal must have v: null');
        return;
      case 'bool':
        if (typeof e.v !== 'boolean') this.err(vp, 'bool literal must be true/false');
        return;
      case 'int':
        this.int(e.v, vp, 'int literal');
        return;
      case 'float':
      case 'duration':
      case 'angle':
        this.num(e.v, vp, `${t} literal`);
        return;
      case 'string':
        this.str(e.v, vp, 'string literal');
        return;
      case 'color':
        this.str(e.v, vp, 'color literal', { re: COLOR_RE });
        return;
      case 'url':
        if (this.str(e.v, vp, 'url literal')) {
          if (!isAllowedUrl(e.v)) this.err(vp, `url literal ${JSON.stringify(e.v.slice(0, 80))} has a disallowed or missing scheme`);
          else if (!/^(?:https?:\/\/|mailto:|tel:|webster:)/.test(e.v)) this.err(vp, 'url literal scheme must be lowercase');
        }
        return;
      case 'enum':
        this.str(e.v, vp, 'enum literal', { re: IDENT_RE });
        return;
      default:
        this.err(ptr(path, 't'), `unknown literal type ${JSON.stringify(t)}`);
    }
  }
}

function collectRefs(t: unknown, out: string[]): void {
  if (!isObj(t)) return;
  if (t.t === 'ref' && typeof t.name === 'string') out.push(t.name);
  if (isObj(t.of)) collectRefs(t.of, out);
  if (isObj(t.fields)) for (const f of Object.values(t.fields)) collectRefs(f, out);
  if (Array.isArray(t.members)) for (const m of t.members) collectRefs(m, out);
}

/** Validate an untrusted value as a WIR 1.0 document. */
export function validateWir(doc: unknown, opts: ValidateOptions = {}): ValidationResult {
  const v = new Validator(opts);
  try {
    v.document(doc);
  } catch (e) {
    if (!(e instanceof Stop)) {
      if (e instanceof RangeError) v.errors.push({ path: '/', message: 'document too deeply nested' });
      else throw e;
    }
  }
  return { ok: v.errors.length === 0, errors: v.errors };
}

/** Type guard form of validateWir. */
export function isWirDocument(doc: unknown, opts: ValidateOptions = {}): doc is WirDocument {
  return validateWir(doc, opts).ok;
}

export class WirValidationError extends Error {
  constructor(public readonly errors: ValidationError[]) {
    super(`invalid WIR document: ${errors.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join('; ')}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ''}`);
    this.name = 'WirValidationError';
  }
}

/** Throwing variant: returns the document typed as WirDocument or throws WirValidationError. */
export function assertWir(doc: unknown, opts: ValidateOptions = {}): WirDocument {
  const r = validateWir(doc, opts);
  if (!r.ok) throw new WirValidationError(r.errors);
  return doc as WirDocument;
}
