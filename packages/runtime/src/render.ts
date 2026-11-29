/**
 * Page evaluation into RenderNode trees (runtime.md §4, language.md §11.2–11.7).
 *
 * - Keys and identity paths follow runtime.md §4.2 (ADR-0403 fixes the composition rules the table leaves open).
 * - User components are expanded in place; their state lives at the call-site identity path (R-4.11).
 * - Reactivity: every `el`/`use` expansion is memoised with the values it read (state cells, locals, props,
 *   ambients). A later pass reuses the previous RenderNode object when every dependency still has the same value
 *   (values are immutable, so `===` suffices). This gives structural sharing (R-4.13) and recomputes only the
 *   subtrees that depend on a change (E-3: the result always equals a fresh evaluation).
 * - Error policy E-8: expression faults fall back locally; budget faults and the node cap hit error boundaries at the
 *   page's top-level children and the page root (R-9.4).
 */
import {
  RUNTIME_LIMITS,
  TEXT_NODE_TYPE,
  type HandlerRef,
  type RenderNode,
  type RenderValue,
  type WirComponent,
  type WirDocument,
  type WirElementNode,
  type WirExpr,
  type WirNode,
  type WirPage,
  type WirPropValue,
  type WirStmt,
  type WirTarget,
  type WirUseNode,
} from '@webster/wir';
import { computeA11y, textContent } from './a11y.js';
import { BINDABLE, COMPONENT_META, DEFAULT_ACTIONS, FORM_FIELD_COMPONENTS, conforms, type BindableMeta } from './components.js';
import { EvalFault, type DiagnosticSink, type WrCode } from './diagnostics.js';
import { bindLocal, evaluate, readDep, MISSING, type Env, type EvalContext } from './eval.js';
import { parseIsoDate, type FormatLang } from './format.js';
import { t, type UiLang } from './i18n.js';
import { parseRichText } from './richtext.js';
import type { StateStore } from './state.js';
import { checkUrl, linkShimHref, type UrlPolicyOptions } from './url.js';
import { canonicalJson, fromJson, isRecord, strValue, toRenderValue, valueEquals, type Value, type ValueRecord } from './values.js';

/* ------------------------------------------------------------------------- */
/* Types                                                                     */
/* ------------------------------------------------------------------------- */

/** Render environment: an Env with lineage, so memo dependencies can be re-read at the same lexical level. */
export interface RenderEnv extends Env {
  readonly outer: RenderEnv | null;
  readonly depth: number;
}

/** A user component instance (call site). */
export interface Instance {
  readonly key: string;
  readonly def: WirComponent;
  /** Handlers the parent attached for the component's custom events. */
  readonly parentOn: Readonly<Record<string, WirStmt[]>>;
  readonly parentEnv: RenderEnv;
  readonly parentOwner: Instance | null;
}

export interface AuthorHandler {
  readonly stmts: WirStmt[];
  readonly env: RenderEnv;
  readonly owner: Instance | null;
}

/** Where a bindable prop's value lives. */
export type BindRef = { readonly kind: 'target'; readonly target: WirTarget; readonly env: RenderEnv } | { readonly kind: 'ui'; readonly key: string; readonly pageId: string };

export type HandlerAction =
  | { readonly kind: 'wir'; readonly handler: AuthorHandler }
  | {
      readonly kind: 'bind';
      readonly bind: BindRef | null;
      readonly meta: BindableMeta;
      readonly constValue?: boolean;
      readonly then?: AuthorHandler;
      /** Accordion(multiple: false): items closed when this one opens. */
      readonly siblings?: BindRef[];
    }
  | { readonly kind: 'default'; readonly component: string; readonly event: string; readonly args: ValueRecord; readonly then?: AuthorHandler }
  | { readonly kind: 'formSubmit'; readonly formPath: string; readonly formId: string; readonly then?: AuthorHandler };

export interface HandlerEntry {
  readonly id: string;
  readonly pageId: string;
  readonly nodeKey: string;
  readonly type: string;
  readonly event: string;
  readonly action: HandlerAction;
}

/** Host-supplied social data shown by social components (optional runtime extension, ADR-0402). */
export interface SocialSnapshot {
  reactions?: Partial<Record<string, number>>;
  viewerReaction?: string | null;
  commentCount?: number;
  guestbookEntries?: ReadonlyArray<{ author: string; body: string; at?: number }>;
  verified?: boolean;
}

export interface RenderServices {
  doc: WirDocument;
  store: StateStore;
  diag: DiagnosticSink;
  url: UrlPolicyOptions;
  uiLang(): UiLang;
  formatLang: FormatLang;
  mode(): string;
  reducedMotion(): boolean;
  dataSaver(): boolean;
  /** Linear (non-hidden) index and count of a page (R-5.4 `$site`, ADR-0403). */
  pageIndex(pageId: string): { index: number; count: number; isLast: boolean };
  social(): SocialSnapshot;
  /** Make an evaluation context for one render pass of a page (budget + tracking hooks are attached by the pass). */
  evalContext(pageId: string, hooks: { step(): void; track(dep: string, v: Value): void; now(): number }): EvalContext;
  now(): number;
}

interface Dep {
  h: number;
  k: string;
  v: Value;
}

interface MemoEntry {
  readonly wir: WirNode;
  readonly key: string;
  readonly out: readonly RenderNode[];
  readonly deps: readonly Dep[];
  readonly handlers: readonly HandlerEntry[];
  readonly instances: readonly Instance[];
  readonly alive: readonly string[];
  readonly nodes: number;
  readonly env: RenderEnv;
}

interface Collector {
  env: RenderEnv;
  deps: Map<string, Dep>;
  volatile: boolean;
  handlers: HandlerEntry[];
  instances: Instance[];
  alive: string[];
  nodes: number;
}

/** Context passed from a container to its direct children (Tabs, Accordion, Form). */
interface ParentCtx {
  readonly type: string;
  tabIndex?: number;
  tabSelected?: number;
  accordion?: { multiple: boolean; refs: BindRef[] };
  formPath?: string;
}

class NodeLimit extends Error {}

export interface PageRenderResult {
  root: RenderNode;
  /** The pass sampled the clock (now/today/relative dates): re-render periodically while mounted. */
  usesClock: boolean;
  handlers: Map<string, HandlerEntry>;
  instances: Map<string, Instance>;
  stats: RenderStats;
}

export interface RenderStats {
  /** Elements and component instances evaluated in this pass. */
  evaluated: number;
  /** Elements and component instances reused from the previous pass. */
  reused: number;
  steps: number;
  nodes: number;
}

const DEPTH_LIMIT = 200;

/* ------------------------------------------------------------------------- */
/* Static helpers                                                            */
/* ------------------------------------------------------------------------- */

const staticRefCache = new WeakMap<object, string[]>();

/** Locals and props referenced by handler code (captured at render; must be memo dependencies). */
function staticRefs(code: object): string[] {
  let r = staticRefCache.get(code);
  if (r) return r;
  const set = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (typeof v !== 'object' || v === null) return;
    const o = v as Record<string, unknown>;
    if (o.k === 'var' && (o.scope === 'local' || o.scope === 'prop') && typeof o.name === 'string') set.add(`${o.scope}:${o.name}`);
    for (const x of Object.values(o)) walk(x);
  };
  walk(code);
  r = [...set];
  staticRefCache.set(code, r);
  return r;
}

function up(env: RenderEnv, h: number): RenderEnv | null {
  let e: RenderEnv | null = env;
  for (let i = 0; i < h && e; i++) e = e.outer;
  return e;
}

/** Relation of `child` to `parent` env: d > 0 child is d levels below, d < 0 child is -d levels above. */
function relation(child: RenderEnv, parent: RenderEnv): number | null {
  if (child === parent) return 0;
  if (child.depth > parent.depth) return up(child, child.depth - parent.depth) === parent ? child.depth - parent.depth : null;
  if (child.depth < parent.depth) return up(parent, parent.depth - child.depth) === child ? child.depth - parent.depth : null;
  return null;
}

function isBind(v: WirPropValue | undefined): v is { k: 'bind'; target: WirTarget } {
  return typeof v === 'object' && v !== null && (v as { k?: string }).k === 'bind';
}

function textNode(key: string, value: string): RenderNode {
  return { type: TEXT_NODE_TYPE, key, props: { value }, handlers: {}, children: [] };
}

function shallowNodeEqual(a: RenderNode, b: RenderNode): boolean {
  return a === b || deepEqualRender(a as unknown as RenderValue, b as unknown as RenderValue);
}

/** Structural equality of RenderValues / RenderNodes (commit change detection, R-3.6). */
export function deepEqualRender(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqualRender(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!deepEqualRender((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

/* ------------------------------------------------------------------------- */
/* Page renderer                                                             */
/* ------------------------------------------------------------------------- */

/** Persistent per-page renderer: owns the memo between passes. */
export class PageRenderer {
  private memo = new Map<string, MemoEntry>();
  private prevRoot: RenderNode | null = null;
  private stateInitialised = false;

  constructor(
    private readonly svc: RenderServices,
    readonly page: WirPage,
  ) {}

  get pageId(): string {
    return this.page.id;
  }

  /** Drop the memo (appearance/viewer changes invalidate through deps; this is for tests and snapshot restore). */
  reset(): void {
    this.memo.clear();
  }

  render(): PageRenderResult {
    const pass = new RenderPass(this.svc, this.page, this.memo);
    if (!this.stateInitialised) {
      pass.initPageState();
      this.stateInitialised = true;
    }
    const root = pass.renderRoot(this.prevRoot);
    this.memo = pass.newMemo;
    this.prevRoot = root;
    pass.sweep();
    return { root, handlers: pass.handlers, instances: pass.instances, stats: pass.stats, usesClock: pass.usedClock };
  }

  /** True once page state exists (snapshot). */
  get initialised(): boolean {
    return this.stateInitialised;
  }
  markInitialised(): void {
    this.stateInitialised = true;
  }
}

class RenderPass {
  readonly handlers = new Map<string, HandlerEntry>();
  readonly instances = new Map<string, Instance>();
  readonly newMemo = new Map<string, MemoEntry>();
  readonly stats: RenderStats = { evaluated: 0, reused: 0, steps: 0, nodes: 0 };
  private readonly collectors: Collector[] = [];
  private readonly ctx: EvalContext;
  private readonly aliveComps = new Set<string>();
  private readonly aliveUi = new Set<string>();
  private nowSample: number | undefined;
  get usedClock(): boolean {
    return this.nowSample !== undefined;
  }
  private depth = 0;
  private readonly pageId: string;
  private warnedNodes = false;

  constructor(
    private readonly svc: RenderServices,
    private readonly page: WirPage,
    private readonly oldMemo: Map<string, MemoEntry>,
  ) {
    this.pageId = page.id;
    this.ctx = svc.evalContext(page.id, {
      step: () => {
        if (++this.stats.steps > RUNTIME_LIMITS.maxEvalStepsPerRender) throw new EvalFault('WR1100', 'evaluation step budget exceeded');
      },
      track: (dep, v) => this.track(dep, v),
      now: () => {
        if (this.nowSample === undefined) this.nowSample = svc.now();
        this.track('$now', this.nowSample);
        return this.nowSample;
      },
    });
  }

  private readonly reporter = (code: WrCode, nodeKey: string): void => this.report(code, nodeKey);

  private report(code: WrCode, nodeKey: string, detail?: string): void {
    this.svc.diag.report(code, { pageId: this.pageId, nodeKey, ...(detail ? { detail } : {}) });
  }

  /* -- dependency tracking ------------------------------------------------ */

  private noTrack = 0;

  private track(dep: string, v: Value): void {
    const c = this.collectors[this.collectors.length - 1];
    if (!c || this.noTrack > 0) return;
    if (dep.startsWith('comp:')) {
      // Component state is addressed by its stable instance key: a global dependency.
      if (!c.env.compKey) return;
      dep = `ck:${c.env.compKey}\u0001${dep.slice(5)}`;
    }
    const global = dep[0] === '$' || dep.startsWith('site:') || dep.startsWith('page:') || dep.startsWith('ui:') || dep.startsWith('ck:');
    const key = global ? dep : `0|${dep}`;
    if (!c.deps.has(key)) c.deps.set(key, { h: global ? -1 : 0, k: dep, v });
  }

  private trackUi(key: string, v: Value | undefined): Value | undefined {
    this.track(`ui:${key}`, v === undefined ? null : v);
    return v;
  }

  private push(env: RenderEnv): Collector {
    const c: Collector = { env, deps: new Map(), volatile: false, handlers: [], instances: [], alive: [], nodes: 0 };
    this.collectors.push(c);
    return c;
  }

  /** Merge a finished collector (or memo entry) into the parent collector. */
  private mergeInto(parent: Collector | undefined, child: { env: RenderEnv; deps: Iterable<Dep> | Map<string, Dep>; volatile?: boolean; handlers: readonly HandlerEntry[]; instances: readonly Instance[]; alive: readonly string[]; nodes: number }): void {
    if (!parent) return;
    for (const h of child.handlers) parent.handlers.push(h);
    for (const i of child.instances) parent.instances.push(i);
    for (const a of child.alive) parent.alive.push(a);
    parent.nodes += child.nodes;
    if (child.volatile) parent.volatile = true;
    const rel = relation(child.env, parent.env);
    if (rel === null) {
      parent.volatile = true;
      return;
    }
    const deps: Iterable<Dep> = child.deps instanceof Map ? child.deps.values() : child.deps;
    for (const d of deps) {
      if (d.h < 0) {
        if (!parent.deps.has(d.k)) parent.deps.set(d.k, d);
        continue;
      }
      const h = d.h - rel; // rel > 0: child below parent
      if (h < 0) continue; // bound between parent and child: derived from parent's own dependencies
      const key = `${h}|${d.k}`;
      if (!parent.deps.has(key)) parent.deps.set(key, { h, k: d.k, v: d.v });
    }
  }

  private memoValid(e: MemoEntry, env: RenderEnv): boolean {
    for (const d of e.deps) {
      const at = d.h < 0 ? env : up(env, d.h);
      if (!at) return false;
      let cur: Value | typeof MISSING;
      if (d.k === '$now') cur = this.nowSample ?? (this.nowSample = this.svc.now());
      else if (d.k.startsWith('ck:')) {
        const sep = d.k.indexOf('\u0001');
        cur = this.svc.store.readComp(d.k.slice(3, sep), d.k.slice(sep + 1));
      } else cur = readDep(d.k, at, this.ctx);
      if (cur === MISSING || cur !== d.v) return false;
    }
    return true;
  }

  /** Run `fn` as a memoised unit at `path`. */
  private memoized(wir: WirNode, key: string, path: string, env: RenderEnv, memoOk: boolean, fn: () => RenderNode[]): RenderNode[] {
    const parent = this.collectors[this.collectors.length - 1];
    const old = memoOk ? this.oldMemo.get(path) : undefined;
    if (old && old.wir === wir && old.key === key && this.memoValid(old, env)) {
      this.stats.reused++;
      this.newMemo.set(path, old);
      this.registerAll(old.handlers, old.instances, old.alive);
      this.addNodes(old.nodes);
      this.mergeInto(parent, { ...old, env });
      return old.out as RenderNode[];
    }
    this.stats.evaluated++;
    const c = this.push(env);
    let out: RenderNode[];
    try {
      out = fn();
    } finally {
      this.collectors.pop();
    }
    if (memoOk && !c.volatile) {
      const entry: MemoEntry = { wir, key, out, deps: [...c.deps.values()], handlers: c.handlers, instances: c.instances, alive: c.alive, nodes: c.nodes, env };
      this.newMemo.set(path, entry);
    }
    this.mergeInto(parent, c);
    return out;
  }

  private registerAll(handlers: readonly HandlerEntry[], instances: readonly Instance[], alive: readonly string[]): void {
    for (const h of handlers) this.handlers.set(h.id, h);
    for (const i of instances) this.instances.set(i.key, i);
    for (const a of alive) (a.startsWith('c|') ? this.aliveComps : this.aliveUi).add(a.slice(2));
  }

  private addNodes(n: number): void {
    this.stats.nodes += n;
    if (this.stats.nodes > 5000 && !this.warnedNodes) {
      this.warnedNodes = true;
      this.report('WR4004', '', `${this.stats.nodes} nodes`);
    }
    if (this.stats.nodes > RUNTIME_LIMITS.maxRenderNodes) throw new NodeLimit();
  }

  private countNode(): void {
    const c = this.collectors[this.collectors.length - 1];
    if (c) c.nodes++;
    this.addNodes(1);
  }

  private addHandler(h: HandlerEntry): HandlerRef {
    this.handlers.set(h.id, h);
    this.collectors[this.collectors.length - 1]?.handlers.push(h);
    return { id: h.id };
  }

  private markAlive(kind: 'c' | 'u', key: string): void {
    (kind === 'c' ? this.aliveComps : this.aliveUi).add(key);
    this.collectors[this.collectors.length - 1]?.alive.push(`${kind}|${key}`);
  }

  /* -- expression helpers ------------------------------------------------- */

  private eval(e: WirExpr, env: RenderEnv): Value {
    return evaluate(e, env, this.ctx);
  }

  /** Evaluate with the E-8 local fallback: returns MISSING on a non-budget fault (reported). */
  private tryEval(e: WirExpr, env: RenderEnv, nodeKey: string): Value | typeof MISSING {
    try {
      return this.eval(e, env);
    } catch (err) {
      if (err instanceof EvalFault && !err.isBudget) {
        this.report(err.code, nodeKey);
        return MISSING;
      }
      throw err;
    }
  }

  private readTarget(target: WirTarget, env: RenderEnv, nodeKey: string): Value | typeof MISSING {
    let v: Value;
    switch (target.scope) {
      case 'site':
        v = this.ctx.state.readSite(target.name);
        this.track(`site:${target.name}`, v);
        break;
      case 'page':
        v = this.ctx.state.readPage(env.pageId, target.name);
        this.track(`page:${target.name}`, v);
        break;
      case 'comp':
        if (!env.compKey) return MISSING;
        v = this.ctx.state.readComp(env.compKey, target.name);
        this.track(`comp:${target.name}`, v);
        break;
    }
    for (const seg of target.path ?? []) {
      if ('key' in seg) {
        if (!isRecord(v)) return MISSING;
        v = Object.prototype.hasOwnProperty.call(v, seg.key) ? v[seg.key]! : null;
      } else {
        const i = this.tryEval(seg.index, env, nodeKey);
        if (i === MISSING || typeof i !== 'number' || !Array.isArray(v) || i < 0 || i >= v.length) {
          this.report('WR1003', nodeKey);
          return MISSING;
        }
        v = (v as readonly Value[])[i]!;
      }
    }
    return v;
  }

  /* -- state initialisation ----------------------------------------------- */

  initPageState(): void {
    const store = this.svc.store;
    const env = this.rootEnv();
    for (const s of this.page.state) {
      if (store.pages.get(this.pageId)?.has(s.name)) continue;
      let v: Value = null;
      try {
        v = this.eval(s.init, env);
      } catch (err) {
        if (err instanceof EvalFault) this.report(err.code, `state:${s.name}`);
        else throw err;
      }
      store.write('page', this.pageId, s.name, v);
    }
  }

  private rootEnv(): RenderEnv {
    return { pageId: this.pageId, locals: null, props: null, compKey: null, outer: null, depth: 0 };
  }

  /* -- tree --------------------------------------------------------------- */

  renderRoot(prevRoot: RenderNode | null): RenderNode {
    const env = this.rootEnv();
    let children: RenderNode[];
    try {
      children = this.expandTop(this.page.body, env);
    } catch (err) {
      if (err instanceof NodeLimit || (err instanceof EvalFault && err.isBudget)) {
        this.report(err instanceof NodeLimit ? 'WR4004' : err.code, '', 'page root error boundary');
        children = [this.boundary('s0')];
      } else throw err;
    }
    const root: RenderNode = { type: 'Stack', key: this.pageId, props: { width: 'fill' }, handlers: {}, children };
    if (prevRoot && prevRoot.children.length === children.length && children.every((c, i) => c === prevRoot.children[i])) return prevRoot;
    return root;
  }

  private boundary(key: string): RenderNode {
    const title = t('partUnavailable', this.svc.uiLang());
    return { type: 'EmptyState', key, props: { title, boundary: true }, handlers: {}, children: [], a11y: { role: 'status', label: title } };
  }

  /** Top-level children: each is an error boundary (R-9.4). */
  private expandTop(nodes: readonly WirNode[], env: RenderEnv): RenderNode[] {
    const out: RenderNode[] = [];
    const alloc = new KeyAlloc(this.reporter, '');
    for (let i = 0; i < nodes.length; i++) {
      const mark = out.length;
      try {
        this.expandNode(nodes[i]!, i, env, '', alloc, out, null);
      } catch (err) {
        if (err instanceof EvalFault && err.isBudget) {
          this.report(err.code, `s${i}`);
          out.length = mark;
          out.push(this.boundary(alloc.take(`s${i}`)));
        } else throw err;
      }
    }
    return out;
  }

  /** Expand a block of WIR nodes into `out` (children of one parent). */
  private expandBlock(nodes: readonly WirNode[], env: RenderEnv, parentPath: string, alloc: KeyAlloc, out: RenderNode[], prefix: string | null, pctx: ParentCtx | null): void {
    const collapse = prefix !== null && nodes.length === 1 && (nodes[0]!.n === 'el' || nodes[0]!.n === 'text' || nodes[0]!.n === 'use');
    for (let i = 0; i < nodes.length; i++) {
      const local = `s${i}`;
      const base = prefix === null ? '' : collapse ? prefix : `${prefix}.`;
      this.expandNode(nodes[i]!, i, env, parentPath, alloc, out, pctx, collapse ? prefix! : base + local, base);
    }
  }

  /**
   * Expand one node. `fixedKey`, when given, is the key of an el/text/use node; `keyBase` prefixes nested positional
   * keys of if/for/slot nodes.
   */
  private expandNode(n: WirNode, i: number, env: RenderEnv, parentPath: string, alloc: KeyAlloc, out: RenderNode[], pctx: ParentCtx | null, fixedKey?: string, keyBase = ''): void {
    if (++this.depth > DEPTH_LIMIT) {
      this.depth--;
      throw new EvalFault('WR1100', 'render depth limit');
    }
    try {
      const posKey = fixedKey ?? `s${i}`;
      switch (n.n) {
        case 'text': {
          const key = alloc.take(posKey);
          const v = this.tryEval(n.value, env, join(parentPath, key));
          let s = '';
          if (v !== MISSING) {
            const t2 = strValue(v);
            if (t2 === undefined) this.report('WR1001', join(parentPath, key));
            else s = t2;
          }
          this.countNode();
          out.push(textNode(key, s));
          return;
        }
        case 'el': {
          let key = posKey;
          if (n.key && fixedKey === undefined) {
            const kv = this.tryEval(n.key, env, join(parentPath, posKey));
            if (kv !== MISSING) key = `k:${canonicalJson(kv)}`;
          }
          key = alloc.take(key);
          const path = join(parentPath, key);
          const memoOk = pctx === null;
          const res = this.memoized(n, key, path, env, memoOk, () => {
            const r = this.renderElement(n, env, key, path, pctx);
            return r ? [r] : [];
          });
          for (const r of res) out.push(r);
          return;
        }
        case 'use': {
          let key = posKey;
          if (n.key && fixedKey === undefined) {
            const kv = this.tryEval(n.key, env, join(parentPath, posKey));
            if (kv !== MISSING) key = `k:${canonicalJson(kv)}`;
          }
          key = alloc.take(key);
          const path = join(parentPath, key);
          const res = this.memoized(n, key, path, env, pctx === null, () => this.renderUse(n, env, key, parentPath, path, alloc));
          for (const r of res) out.push(r);
          return;
        }
        case 'if': {
          let chosen: { body: WirNode[]; tag: string } | null = null;
          for (let b = 0; b < n.branches.length; b++) {
            const br = n.branches[b]!;
            const v = this.tryEval(br.test, env, join(parentPath, `${keyBase}s${i}?${b}`));
            if (v === true) {
              chosen = { body: br.body, tag: String(b) };
              break;
            }
            if (v !== false && v !== MISSING) this.report('WR1001', join(parentPath, `${keyBase}s${i}`));
          }
          if (!chosen && n.else) chosen = { body: n.else, tag: 'e' };
          if (chosen) this.expandBlock(chosen.body, env, parentPath, alloc, out, `${keyBase}s${i}?${chosen.tag}`, pctx);
          return;
        }
        case 'for': {
          const src = this.tryEval(n.each, env, join(parentPath, `${keyBase}s${i}`));
          let items: readonly Value[] = [];
          if (src !== MISSING) {
            if (Array.isArray(src)) items = src as readonly Value[];
            else if (isRecord(src)) items = Object.keys(src).sort().map((k) => src[k]!);
            else this.report('WR1001', join(parentPath, `${keyBase}s${i}`));
          }
          if (items.length > RUNTIME_LIMITS.maxListLength) throw new EvalFault('WR1101', 'for over a list that is too long');
          for (let j = 0; j < items.length; j++) {
            let locals = bindLocal(env.locals, n.as, items[j]!);
            if (n.index) locals = bindLocal(locals, n.index, j);
            const itEnv: RenderEnv = { pageId: env.pageId, locals, props: env.props, compKey: env.compKey, outer: env, depth: env.depth + 1 };
            let k = `x${j}`;
            const keyExpr = n.key ?? (n.body.length === 1 && (n.body[0]!.n === 'el' || n.body[0]!.n === 'use') ? n.body[0]!.key : undefined);
            if (keyExpr) {
              this.push(itEnv);
              try {
                const kv = this.tryEval(keyExpr, itEnv, join(parentPath, k));
                if (kv !== MISSING) k = `k:${canonicalJson(kv)}`;
              } finally {
                this.mergeInto(this.collectors[this.collectors.length - 2], this.collectors.pop()!);
              }
            }
            this.push(itEnv);
            try {
              this.expandBlock(n.body, itEnv, parentPath, alloc, out, k, pctx);
            } finally {
              this.mergeInto(this.collectors[this.collectors.length - 2], this.collectors.pop()!);
            }
          }
          return;
        }
        case 'slot': {
          // Slot outlet inside a component body: fills are evaluated in the caller's environment.
          const inst = this.currentInstanceFills(env);
          const fill = inst?.fills[n.name];
          const prefix = `${keyBase}s${i}`;
          if (fill && fill.nodes.length) {
            this.push(fill.env);
            try {
              const nested = new KeyAllocPrefixed(alloc, `${prefix}.`);
              for (let j = 0; j < fill.nodes.length; j++) this.expandNode(fill.nodes[j]!, j, fill.env, parentPath, nested, out, pctx, undefined, `${prefix}.`);
            } finally {
              this.mergeInto(this.collectors[this.collectors.length - 2], this.collectors.pop()!);
            }
          } else if (n.fallback) this.expandBlock(n.fallback, env, parentPath, alloc, out, prefix, pctx);
          return;
        }
      }
    } finally {
      this.depth--;
    }
  }

  /* -- user components ---------------------------------------------------- */

  private readonly fillsByCompKey = new Map<string, { fills: Record<string, { nodes: WirNode[]; env: RenderEnv }> }>();

  private currentInstanceFills(env: RenderEnv): { fills: Record<string, { nodes: WirNode[]; env: RenderEnv }> } | undefined {
    return env.compKey ? this.fillsByCompKey.get(env.compKey) : undefined;
  }

  private renderUse(n: WirUseNode, env: RenderEnv, key: string, parentPath: string, path: string, _alloc: KeyAlloc): RenderNode[] {
    const def = this.svc.doc.components[n.component];
    if (!def) {
      this.report('WR1001', path, 'unknown component');
      return [];
    }
    const compKey = `${this.pageId}|${path}`;
    // Params: explicit props, then defaults (evaluated in const scope), required params must succeed.
    const props: Record<string, Value> = {};
    for (const p of def.params) {
      const pv = n.props[p.name];
      let v: Value | typeof MISSING = MISSING;
      if (pv !== undefined) {
        if (isBind(pv)) v = this.readTarget(pv.target, env, path);
        else v = this.tryEval(pv, env, path);
      }
      if (v === MISSING && p.default) v = this.tryEval(p.default, env, path);
      if (v === MISSING) {
        if (p.type.t === 'optional') v = null;
        else {
          this.report('WR1003', path, `required param ${p.name}`);
          return [];
        }
      }
      props[p.name] = v;
    }
    // Keep the props object identity stable when structurally unchanged (memo inside the component).
    const prev = this.svc.store.comps.get(compKey)?.get('\u0000props');
    const propsRec: ValueRecord = prev && valueEquals(prev, props) ? (prev as ValueRecord) : Object.freeze(props);
    const cenv: RenderEnv = { pageId: this.pageId, locals: null, props: propsRec, compKey, outer: env, depth: env.depth + 1 };
    // Handlers referencing caller locals are dependencies of the call site.
    for (const stmts of Object.values(n.on ?? {})) for (const ref of staticRefs(stmts)) this.touchRef(ref, env, path);
    // Component state: created on first render (R-3.4), kept while the identity lives (R-4.11).
    const store = this.svc.store;
    let st = store.comps.get(compKey);
    if (!st) {
      st = new Map();
      store.comps.set(compKey, st);
      this.noTrack++;
      try {
      for (const s of def.state) {
        let v: Value = null;
        try {
          v = evaluate(s.init, cenv, this.ctx);
        } catch (err) {
          if (err instanceof EvalFault && !err.isBudget) this.report(err.code, path);
          else throw err;
        }
        st.set(s.name, v);
      }
      } finally {
        this.noTrack--;
      }
    }
    st.set('\u0000props', propsRec);
    this.markAlive('c', compKey);
    const inst: Instance = { key: compKey, def, parentOn: n.on ?? {}, parentEnv: env, parentOwner: this.ownerOf(env) };
    this.instances.set(compKey, inst);
    this.collectors[this.collectors.length - 1]?.instances.push(inst);
    const fills: Record<string, { nodes: WirNode[]; env: RenderEnv }> = {};
    for (const [name, nodes] of Object.entries(n.slots ?? {})) {
      fills[name] = { nodes, env };
    }
    this.fillsByCompKey.set(compKey, { fills });
    // Roots of the component get keys `<call-site key>.<inner key>` (runtime.md §4.2).
    const out: RenderNode[] = [];
    const inner = new KeyAllocPrefixed(new KeyAlloc(this.reporter, path), `${key}.`);
    this.push(cenv);
    try {
      for (let i = 0; i < def.body.length; i++) this.expandNode(def.body[i]!, i, cenv, parentPath, inner, out, null);
    } finally {
      this.mergeInto(this.collectors[this.collectors.length - 2], this.collectors.pop()!);
    }
    return out;
  }

  private ownerOf(env: RenderEnv): Instance | null {
    return env.compKey ? this.instances.get(env.compKey) ?? null : null;
  }

  /** Record a dependency on a local/prop referenced by handler code. */
  private touchRef(ref: string, env: RenderEnv, _path: string): void {
    const i = ref.indexOf(':');
    const scope = ref.slice(0, i);
    const name = ref.slice(i + 1);
    const v = readDep(ref, env, this.ctx);
    if (v !== MISSING) this.track(`${scope}:${name}`, v);
  }

  /* -- system components -------------------------------------------------- */

  private renderElement(n: WirElementNode, env: RenderEnv, key: string, path: string, pctx: ParentCtx | null): RenderNode | null {
    const type = n.type;
    const meta = COMPONENT_META.get(type);
    this.countNode();
    if (!meta) {
      // Unknown type (cannot pass bundle verification step 5; guarded anyway). Renderers show a placeholder (WR4002).
      return { type, key, props: {}, handlers: {}, children: [] };
    }
    const props: Record<string, RenderValue> = {};
    const bindable = BINDABLE[type];
    let bindRef: BindRef | null = null;
    let controlled = false;
    // 1. Author props.
    for (const [name, pv] of Object.entries(n.props)) {
      const pm = meta.props.get(name);
      if (!pm) {
        this.report('WR4003', path, `unknown prop ${name}`);
        continue;
      }
      let v: Value | typeof MISSING;
      if (isBind(pv)) {
        v = this.readTarget(pv.target, env, path);
        if (bindable && bindable.prop === name) bindRef = { kind: 'target', target: pv.target, env };
      } else {
        v = this.tryEval(pv, env, path);
        if (bindable && bindable.prop === name) controlled = true;
      }
      if (v === MISSING) {
        if (pm.spec.required && pm.default === undefined) return null; // E-8: required prop failed -> render nothing
        continue;
      }
      if (!conforms(v, pm.type) || (pm.spec.range && typeof v === 'number' && (v < pm.spec.range[0] || v > pm.spec.range[1]))) {
        this.report('WR4003', path, `invalid value for ${name}`);
        if (pm.spec.required && pm.default === undefined) return null;
        continue;
      }
      props[name] = toRenderValue(v);
    }
    // 2. Uncontrolled bindable state (runtime-held so both renderers behave identically).
    const uncontrolled = bindable && !bindRef && !controlled && type !== 'Tag';
    if (bindable && uncontrolled) {
      const uiKey = `${this.pageId}|${path}|${bindable.prop}`;
      bindRef = { kind: 'ui', key: uiKey, pageId: this.pageId };
      this.markAlive('u', uiKey);
      const v = this.trackUi(uiKey, this.svc.store.readUi(uiKey));
      if (v !== undefined) props[bindable.prop] = toRenderValue(v);
    }
    // 3. Defaults. Section: `space.gutter` horizontal and `space.section` vertical padding (design.md §5.2).
    if (type === 'Section' && n.props.padding === undefined && n.props.paddingX === undefined && n.props.paddingY === undefined) {
      const theme = this.ctx.theme(this.pageId);
      this.track('$theme', theme as unknown as Value);
      const gutter = theme.get('space.gutter');
      const vertical = theme.get(n.props.fill !== undefined && props.fill === 'viewport' ? 'space.gutter' : 'space.section');
      if (gutter) props.paddingX = gutter;
      if (vertical) props.paddingY = vertical;
    }
    for (const [name, pm] of meta.props) {
      if (props[name] === undefined && pm.default !== undefined && pm.default !== null) props[name] = toRenderValue(pm.default);
      if (props[name] === undefined && pm.spec.required) {
        this.report('WR4003', path, `missing required prop ${name}`);
        return null;
      }
    }
    // 4. Handlers.
    const handlers: Record<string, HandlerRef> = {};
    const authored = (ev: string): AuthorHandler | undefined => {
      const stmts = n.on?.[ev];
      return stmts ? { stmts, env, owner: this.ownerOf(env) } : undefined;
    };
    for (const stmts of Object.values(n.on ?? {})) for (const ref of staticRefs(stmts)) this.touchRef(ref, env, path);
    if (bindRef?.kind === 'target') for (const ref of staticRefs(bindRef.target)) this.touchRef(ref, env, path);
    const hid = (ev: string): string => `${this.pageId}|${path}|${ev}`;
    const add = (ev: string, action: HandlerAction): void => {
      handlers[ev] = this.addHandler({ id: hid(ev), pageId: this.pageId, nodeKey: path, type, event: ev, action });
    };
    const handled = new Set<string>();
    // 4a. Bindable change events.
    if (bindable && (bindRef || type !== 'Tag')) {
      const accordion = type === 'AccordionItem' && pctx?.accordion && !pctx.accordion.multiple ? pctx.accordion : undefined;
      if (bindRef && accordion) accordion.refs.push(bindRef);
      add(bindable.event, { kind: 'bind', bind: bindRef, meta: bindable, ...(bindable.constValue !== undefined ? { constValue: bindable.constValue } : {}), ...(authored(bindable.event) ? { then: authored(bindable.event)! } : {}), ...(accordion ? { siblings: accordion.refs } : {}) });
      handled.add(bindable.event);
      if (bindable.alt) {
        add(bindable.alt.event, { kind: 'bind', bind: bindRef, meta: bindable, constValue: bindable.alt.constValue, ...(authored(bindable.alt.event) ? { then: authored(bindable.alt.event)! } : {}) });
        handled.add(bindable.alt.event);
      }
      if (type === 'Tag' && bindRef) props.toggle = true;
    }
    // 4b. Form submit.
    if (type === 'Form') {
      const formId = typeof props.id === 'string' ? props.id : '';
      add('submit', { kind: 'formSubmit', formPath: path, formId, ...(authored('submit') ? { then: authored('submit')! } : {}) });
      handled.add('submit');
    }
    // 4c. Default actions.
    const da = DEFAULT_ACTIONS[type];
    if (da && da.event !== 'submit' && !n.on?.[da.event]) {
      const args = this.defaultArgs(type, props);
      if (args) {
        const follow = FOLLOWUP_EVENT[type];
        const then = follow ? authored(follow) : undefined;
        add(da.event, { kind: 'default', component: type, event: da.event, args, ...(then ? { then } : {}) });
        handled.add(da.event);
        if (type === 'GuestbookWidget') add('sign', { kind: 'default', component: type, event: 'sign', args, ...(authored('signed') ? { then: authored('signed')! } : {}) });
      }
    }
    // 4d. Remaining author handlers.
    for (const ev of Object.keys(n.on ?? {})) {
      if (handled.has(ev) || (FOLLOWUP_EVENT[type] === ev && handlers[DEFAULT_ACTIONS[type]!.event])) continue;
      if (!meta.events.has(ev)) {
        this.report('WR4003', path, `unknown event ${ev}`);
        continue;
      }
      add(ev, { kind: 'wir', handler: authored(ev)! });
    }
    // 5. Computed props (ADR-0402).
    this.computedProps(type, props, path, env, pctx);
    // 6. Children and slots.
    const children: RenderNode[] = [];
    const alloc = new KeyAlloc(this.reporter, path);
    let childCtx: ParentCtx | null = null;
    if (type === 'Tabs') childCtx = { type, tabIndex: 0, tabSelected: typeof props.selected === 'number' ? props.selected : 0 };
    else if (type === 'Accordion') childCtx = { type, accordion: { multiple: props.multiple === true, refs: [] } };
    else if (type === 'Form') childCtx = { type, formPath: path };
    else if (pctx?.formPath && (pctx.type === 'Form' || pctx.type === 'FormDesc')) childCtx = { type: 'FormDesc', formPath: pctx.formPath };
    const skipChildren = type === 'Tab' && props.selected !== true;
    if (!skipChildren && n.children) this.expandBlock(n.children, env, path, alloc, children, null, childCtx);
    if (n.slots) {
      for (const [slot, nodes] of Object.entries(n.slots)) {
        const start = children.length;
        this.expandBlock(nodes, env, path, alloc, children, `${slot}:`, childCtx);
        for (let j = start; j < children.length; j++) children[j] = { ...children[j]!, slot };
      }
    }
    if (type === 'RichText') props.ast = richTextAst(children, this.svc.url);
    if (type === 'Form' && typeof props.submitLabel === 'string' && props.submitLabel) {
      const bkey = alloc.take('submit');
      const bpath = join(path, bkey);
      const bprops: Record<string, RenderValue> = { label: props.submitLabel, variant: 'primary', size: 'md', disabled: false, loading: false, full: true };
      const tap = this.addHandler({ id: `${this.pageId}|${bpath}|tap`, pageId: this.pageId, nodeKey: bpath, type: 'Button', event: 'tap', action: { kind: 'formSubmit', formPath: path, formId: typeof props.id === 'string' ? props.id : '', ...(authored('submit') ? { then: authored('submit')! } : {}) } });
      this.countNode();
      children.push({ type: 'Button', key: bkey, props: bprops, handlers: { tap }, children: [], a11y: { role: 'button', label: props.submitLabel, state: { disabled: false, busy: false } } });
    }
    // Form fields inside a Form: required-missing error after a submit attempt.
    if (FORM_FIELD_COMPONENTS.has(type) && pctx?.formPath && props.error === undefined) {
      const errKey = `${this.pageId}|${path}|$error`;
      const e = this.trackUi(errKey, this.svc.store.readUi(errKey));
      this.markAlive('u', errKey);
      if (typeof e === 'string') props.error = e;
    }
    const hasTap = handlers.tap !== undefined;
    const a11y = computeA11y(type, props, children, hasTap, { uiLang: this.svc.uiLang(), formatLang: this.svc.formatLang });
    const node: RenderNode = { type, key, props, handlers, children, ...(a11y ? { a11y } : {}) };
    return node;
  }

  /** Arguments captured for a default action, or null when the component has none in this configuration. */
  private defaultArgs(type: string, props: Record<string, RenderValue>): ValueRecord | null {
    const p = props as Record<string, Value>;
    switch (type) {
      case 'FollowButton':
      case 'StoryRing':
        return { user: p.user ?? null };
      case 'ShareButton':
        return { target: p.target ?? 'site', url: p.url ?? null };
      case 'ReactionBar':
      case 'CommentsWidget':
        return { target: p.target ?? 'site' };
      case 'GuestbookWidget':
        return {};
      case 'NextHint':
        return {};
      case 'Link':
        if (typeof p.href === 'string') return { href: p.href };
        if (typeof p.page === 'string') return { page: p.page };
        return null;
      case 'RichText':
      case 'SocialLinks':
        return {};
      case 'BuyButton':
        return { productId: p.productId ?? null, quantity: p.quantity ?? 1, variantId: p.variantId ?? null };
      case 'BookingButton':
        return { serviceId: p.serviceId ?? null, slot: p.slot ?? null };
      default:
        return null;
    }
  }

  private computedProps(type: string, props: Record<string, RenderValue>, path: string, env: RenderEnv, pctx: ParentCtx | null): void {
    const store = this.svc.store;
    const ui = (name: string): Value | undefined => {
      const k = `${this.pageId}|${path}|${name}`;
      this.markAlive('u', k);
      return this.trackUi(k, store.readUi(k));
    };
    switch (type) {
      case 'Tab': {
        if (pctx?.type === 'Tabs') {
          const idx = pctx.tabIndex!++;
          props.index = idx;
          props.selected = idx === pctx.tabSelected;
        } else {
          props.index = 0;
          props.selected = true;
        }
        return;
      }
      case 'FollowButton': {
        const override = ui('following');
        let following = false;
        if (typeof override === 'boolean') following = override;
        else if (props.user === undefined) {
          const v = this.ctx.viewer();
          this.track('$viewer', v);
          following = v.following === true;
        }
        props.following = following;
        props.busy = ui('busy') === true;
        return;
      }
      case 'ReactionBar': {
        this.track('$social', this.ctx.socialVersion?.() ?? 0);
        const s = this.svc.social();
        const active = ui('active');
        props.active = active !== undefined ? toRenderValue(active) : s.viewerReaction ?? null;
        if (s.reactions) props.counts = toRenderValue(fromJson(s.reactions));
        return;
      }
      case 'CommentsWidget': {
        this.track('$social', this.ctx.socialVersion?.() ?? 0);
        const s = this.svc.social();
        if (typeof s.commentCount === 'number') props.count = s.commentCount;
        return;
      }
      case 'GuestbookWidget': {
        this.track('$social', this.ctx.socialVersion?.() ?? 0);
        const s = this.svc.social();
        if (s.guestbookEntries) props.entries = toRenderValue(fromJson(s.guestbookEntries.slice(0, typeof props.limit === 'number' ? props.limit : 3)));
        props.busy = ui('busy') === true;
        return;
      }
      case 'ProfileHeader': {
        this.track('$social', this.ctx.socialVersion?.() ?? 0);
        // `verified` shows only when the host confirms verification.
        props.verified = props.verified === true && this.svc.social().verified === true;
        return;
      }
      case 'PageIndicator': {
        const pi = this.svc.pageIndex(this.pageId);
        props.pageIndex = pi.index;
        props.pageCount = pi.count;
        return;
      }
      case 'NextHint': {
        const pi = this.svc.pageIndex(this.pageId);
        props.hidden = pi.isLast && this.svc.mode() === 'standalone';
        if (props.label === undefined) props.label = t('next', this.svc.uiLang());
        return;
      }
      case 'Button':
        if (ui('busy') === true) props.loading = true;
        return;
      case 'BuyButton':
      case 'BookingButton':
        props.busy = ui('busy') === true;
        return;
      case 'Countdown': {
        const to = props.to;
        const target = typeof to === 'number' ? to : typeof to === 'string' ? parseIsoDate(to) ?? null : null;
        if (target === null) this.report('WR4003', path, 'Countdown.to is not a timestamp');
        props.target = target;
        return;
      }
      case 'Link': {
        if (typeof props.href === 'string') {
          const c = checkUrl(props.href, this.svc.url);
          if (!c.ok) {
            this.report('WR3020', path);
            delete props.href;
          } else {
            props.external = c.external;
            const shim = linkShimHref(c, this.svc.url);
            if (shim) props.linkHref = shim;
          }
        }
        return;
      }
      case 'RichText':
        return;
      case 'SocialLinks': {
        const links = props.links;
        if (Array.isArray(links)) {
          props.links = links
            .map((l) => l as Record<string, RenderValue>)
            .filter((l) => {
              const c = typeof l.url === 'string' ? checkUrl(l.url, this.svc.url) : { ok: false as const, reason: 'malformed' as const };
              if (!c.ok) this.report('WR3020', path);
              return c.ok;
            });
        }
        return;
      }
      case 'Image':
      case 'Avatar':
      case 'StoryRing': {
        const src = props.src as { alt?: string } | undefined;
        if (props.alt === undefined && props.decorative !== true && src && typeof src.alt === 'string') props.alt = src.alt;
        return;
      }
      case 'Video': {
        const allowed = props.autoplay === true && props.muted === true && !this.svc.reducedMotion() && !this.svc.dataSaver();
        props.autoplayAllowed = allowed;
        return;
      }
      default:
        void env;
        return;
    }
  }

  /** Post-process RichText children into an AST (after children are known). */
  sweep(): void {
    const store = this.svc.store;
    for (const k of [...store.comps.keys()]) if (k.startsWith(`${this.pageId}|`) && !this.aliveComps.has(k)) store.comps.delete(k);
    for (const k of [...store.ui.keys()]) if (k.startsWith(`${this.pageId}|`) && !this.aliveUi.has(k)) store.ui.delete(k);
  }
}

/** Follow-up events raised after a default action's host call succeeded. */
export const FOLLOWUP_EVENT: Readonly<Record<string, string>> = {
  FollowButton: 'change',
  ShareButton: 'shared',
  BuyButton: 'added',
  BookingButton: 'requested',
  GuestbookWidget: 'signed',
};

function join(parent: string, key: string): string {
  return parent ? `${parent}/${key}` : key;
}

/** Sibling key allocator with duplicate suffixing (R-4.7). */
class KeyAlloc {
  private readonly seen = new Map<string, number>();
  constructor(
    private readonly report: (code: WrCode, nodeKey: string) => void,
    private readonly parentPath: string,
  ) {}
  take(key: string): string {
    const n = this.seen.get(key) ?? 0;
    this.seen.set(key, n + 1);
    if (n === 0) return key;
    this.report('WR4001', join(this.parentPath, key));
    let k = `${key}#${n + 1}`;
    while (this.seen.has(k)) k = `${k}#`;
    this.seen.set(k, 1);
    return k;
  }
}

class KeyAllocPrefixed extends KeyAlloc {
  constructor(
    private readonly inner: KeyAlloc,
    private readonly prefix: string,
  ) {
    super(() => {}, '');
  }
  override take(key: string): string {
    return this.inner.take(key.startsWith(this.prefix) ? key : this.prefix + key);
  }
}

/** RichText AST post-processing used by the runtime when building RichText props. */
export function richTextAst(children: readonly RenderNode[], url: UrlPolicyOptions): RenderValue {
  return parseRichText(textContent(children), url) as unknown as RenderValue;
}

export { shallowNodeEqual };
