/**
 * Handler execution (runtime.md §6, language.md §7/§11.4, ADR-0202).
 *
 * A handler run is a generator. It runs synchronously until it yields at an await point (`invoke`, or the share
 * call of ShareButton's default action). Each stretch between await points is one segment = one transaction:
 * writes go to a Transaction overlay, effects are queued; at the end of the segment the transaction commits and the
 * effects flush in program order (R-6.1). A statement fault rolls back the current segment and discards its effects
 * (R-6.2). Effects other than `toast` need user activation within 5 000 ms of the triggering event (R-6.7).
 */
import {
  RUNTIME_LIMITS,
  type PageTarget,
  type PlatformActionName,
  type PlatformResult,
  type RenderNode,
  type RuntimeEvent,
  type ShareTarget,
  type ToastTone,
  type WirAction,
  type WirStmt,
  type WirTarget,
} from '@webster/wir';
import { validateActionArgs } from './actions.js';
import { FORM_FIELD_COMPONENTS } from './components.js';
import { EvalFault, StmtFault, type DiagnosticSink, type WrCode } from './diagnostics.js';
import { bindLocal, evaluate, type EvalContext } from './eval.js';
import { t, type UiLang } from './i18n.js';
import type { AuthorHandler, BindRef, HandlerEntry, Instance, RenderEnv, SocialSnapshot } from './render.js';
import { PathError, Transaction, updateAtPath, type StateStore, type StoreKind } from './state.js';
import { checkShareUrl, checkUrl, type UrlPolicyOptions } from './url.js';
import { codePointLength, fromJson, isList, isRecord, strValue, valueEquals, type Value, type ValueRecord } from './values.js';

export const GESTURE_WINDOW_MS = 5000;
export const INVOKE_THROTTLE = { max: 10, windowMs: 10_000 } as const;

export type Effect =
  | { kind: 'navigate'; target: PageTarget }
  | { kind: 'open'; url: string; external: boolean }
  | { kind: 'share'; target: ShareTarget }
  | { kind: 'copy'; text: string }
  | { kind: 'toast'; message: string; tone?: ToastTone };

/** What a run waits for at an await point. */
type Await =
  | { kind: 'invoke'; action: PlatformActionName; args: Record<string, Value> }
  | { kind: 'share'; target: ShareTarget };

/** Services the executor needs from the runtime instance. */
export interface ExecServices {
  store: StateStore;
  diag: DiagnosticSink;
  url: UrlPolicyOptions;
  forms: ReadonlySet<string>;
  doc: import('@webster/wir').WirDocument;
  uiLang(): UiLang;
  now(): number;
  evalContext(pageId: string, state: Transaction, hooks: { step(): void; now(): number }): EvalContext;
  instance(pageId: string, compKey: string): Instance | undefined;
  /** Latest committed tree of a page (Form value collection). */
  tree(pageId: string): RenderNode | undefined;
  social(): SocialSnapshot;
  viewerFollowing(): boolean;
  invokeHost(action: PlatformActionName, args: Record<string, Value>, run: { gesture: boolean; nodeKey: string; event: string }): Promise<Value>;
  shareHost(target: ShareTarget): Promise<Value>;
  flush(effects: Effect[], pageId: string): void;
  committed(pageId: string, sync: boolean): void;
  isDisposed(): boolean;
}

interface Frame {
  result: Value | undefined;
}

interface Run {
  readonly entry: HandlerEntry;
  readonly event: RuntimeEvent;
  readonly gestureOk: () => boolean;
  tx: Transaction;
  effects: Effect[];
  stmts: number;
  evalSteps: number;
  ctx: EvalContext;
  segmentNow: number | undefined;
}

type Gen = Generator<Await, void, Value>;

const fail = (code: StmtFault['code'], msg: string): never => {
  throw new StmtFault(code, msg);
};

export class Executor {
  /** Handler ids whose run is awaiting (R-6.4). */
  readonly running = new Set<string>();

  constructor(private readonly svc: ExecServices) {}

  private report(code: WrCode, run: Run, detail?: string): void {
    this.svc.diag.report(code, { pageId: run.entry.pageId, nodeKey: run.entry.nodeKey, ...(detail ? { detail } : {}) });
  }

  /** Start a handler run; the first segment executes synchronously (R-8.3). */
  start(entry: HandlerEntry, event: RuntimeEvent): void {
    if (this.running.has(entry.id)) {
      this.svc.diag.report('WR3010', { pageId: entry.pageId, nodeKey: entry.nodeKey });
      return;
    }
    const ts = event.timestamp;
    const run: Run = {
      entry,
      event,
      gestureOk: () => event.userGesture === true && this.svc.now() - ts <= GESTURE_WINDOW_MS && this.svc.now() >= ts - 1000,
      tx: new Transaction(this.svc.store),
      effects: [],
      stmts: 0,
      evalSteps: 0,
      ctx: undefined as unknown as EvalContext,
      segmentNow: undefined,
    };
    const gen = this.body(run);
    this.segment(run, gen, undefined, true);
  }

  private newSegment(run: Run): void {
    run.tx = new Transaction(this.svc.store);
    run.effects = [];
    run.stmts = 0;
    run.evalSteps = 0;
    run.segmentNow = undefined;
    run.ctx = this.svc.evalContext(run.entry.pageId, run.tx, {
      step: () => {
        if (++run.evalSteps > RUNTIME_LIMITS.maxEvalStepsPerRender) throw new EvalFault('WR1100', 'evaluation step budget exceeded');
      },
      now: () => (run.segmentNow ??= this.svc.now()),
    });
  }

  private segment(run: Run, gen: Gen, input: Value | undefined, first: boolean): void {
    if (this.svc.isDisposed()) return;
    this.newSegment(run);
    let r: IteratorResult<Await, void>;
    try {
      r = first ? gen.next() : gen.next(input as Value);
    } catch (err) {
      run.tx.rollback();
      run.effects = [];
      this.running.delete(run.entry.id);
      if (!first && run.entry.type === 'Button') {
        const tx = new Transaction(this.svc.store);
        tx.write('ui', '', `${run.entry.pageId}|${run.entry.nodeKey}|busy`, null, run.entry.pageId);
        if (tx.commit()) this.svc.committed(run.entry.pageId, false);
      }
      if (err instanceof StmtFault || err instanceof EvalFault) this.report(err.code, run, err.message);
      else if (err instanceof PathError) this.report('WR2002', run, err.message);
      else this.report('WR1001', run, 'internal statement error');
      return;
    }
    // A Button whose handler awaits shows its loading state until the run ends (double-submit feedback).
    if (run.entry.type === 'Button') {
      const busyKey = `${run.entry.pageId}|${run.entry.nodeKey}|busy`;
      if (!r.done) run.tx.write('ui', '', busyKey, true, run.entry.pageId);
      else if (!first) run.tx.write('ui', '', busyKey, null, run.entry.pageId);
    }
    const changed = run.tx.commit();
    const effects = run.effects;
    run.effects = [];
    if (changed) this.svc.committed(run.entry.pageId, run.entry.action.kind === 'bind');
    if (effects.length) this.svc.flush(effects, run.entry.pageId);
    if (r.done) {
      this.running.delete(run.entry.id);
      return;
    }
    this.running.add(run.entry.id);
    const w = r.value;
    const p = w.kind === 'invoke' ? this.invoke(run, w.action, w.args) : this.share(run, w.target);
    p.then(
      (res) => this.segment(run, gen, res, false),
      () => this.segment(run, gen, { ok: false, code: 'internal' }, false),
    );
  }

  /* -- await points -------------------------------------------------------- */

  private async invoke(run: Run, action: PlatformActionName, raw: Record<string, Value>): Promise<Value> {
    const check = validateActionArgs(action, raw, this.svc.forms);
    if (!check.ok) {
      this.report('WR3001', run, `${action}: ${check.reason}`);
      return { ok: false, code: 'invalid_args' };
    }
    if (!run.gestureOk()) {
      this.report('WR3002', run, action);
      return { ok: false, code: 'gesture_required' };
    }
    return this.svc.invokeHost(action, check.args, { gesture: true, nodeKey: run.entry.nodeKey, event: run.entry.event });
  }

  private async share(run: Run, target: ShareTarget): Promise<Value> {
    if (!run.gestureOk()) {
      this.report('WR3002', run, 'share');
      return { ok: false, code: 'gesture_required' };
    }
    return this.svc.shareHost(target);
  }

  /* -- run bodies ----------------------------------------------------------- */

  private *body(run: Run): Gen {
    const a = run.entry.action;
    const payload = fromJson(run.event.payload);
    switch (a.kind) {
      case 'wir':
        yield* this.author(run, a.handler, payload);
        return;
      case 'bind':
        yield* this.bind(run, a, payload);
        return;
      case 'formSubmit':
        yield* this.formSubmit(run, a.formPath, a.formId, a.then);
        return;
      case 'default':
        yield* this.defaultAction(run, a.component, a.event, a.args, payload, a.then);
        return;
    }
  }

  private *author(run: Run, h: AuthorHandler, event: Value): Gen {
    const frame: Frame = { result: undefined };
    yield* this.stmts(run, h.stmts, { ...h.env, event }, h.owner, frame, 0);
  }

  private *bind(run: Run, a: Extract<HandlerEntry['action'], { kind: 'bind' }>, payload: Value): Gen {
    let value: Value;
    if (a.constValue !== undefined) value = a.constValue;
    else value = isRecord(payload) && a.meta.payload ? payload[a.meta.payload] ?? null : null;
    if (a.bind) {
      this.writeBind(run, a.bind, value);
      if (a.siblings && value === true) for (const s of a.siblings) if (s !== a.bind) this.writeBind(run, s, false);
    }
    if (a.then) yield* this.author(run, a.then, a.constValue !== undefined ? null : payload);
  }

  private writeBind(run: Run, ref: BindRef, value: Value): void {
    if (ref.kind === 'ui') {
      run.tx.write('ui', '', ref.key, value, ref.pageId);
      return;
    }
    this.writeTarget(run, ref.target, ref.env, () => value);
  }

  /** Resolve and write a state target (set/toggle/append/remove/bind). */
  private writeTarget(run: Run, target: WirTarget, env: RenderEnv | (RenderEnv & { event?: Value }), fn: (old: Value) => Value): void {
    let kind: StoreKind = 'site';
    let owner = '';
    switch (target.scope) {
      case 'site':
        kind = 'site';
        owner = '';
        break;
      case 'page':
        kind = 'page';
        owner = env.pageId;
        break;
      case 'comp':
        if (!env.compKey) return fail('WR2002', 'component state outside a component');
        kind = 'comp';
        owner = env.compKey;
        break;
    }
    const path: Array<string | number> = [];
    for (const seg of target.path ?? []) {
      if ('key' in seg) path.push(seg.key);
      else {
        const i = this.ev(run, seg.index, env);
        if (typeof i !== 'number' || !Number.isInteger(i)) fail('WR2002', 'index must be an int');
        path.push(i as number);
      }
    }
    const cur = run.tx.read(kind, owner, target.name);
    if (cur === undefined && !this.declared(target, env)) fail('WR2002', 'unknown state variable');
    let next: Value;
    try {
      next = updateAtPath(cur ?? null, path, fn);
    } catch (err) {
      if (err instanceof PathError) return fail('WR2002', err.message);
      throw err;
    }
    try {
      run.tx.write(kind, owner, target.name, next, env.pageId);
    } catch (err) {
      if (err instanceof EvalFault) return fail(err.code, err.message);
      throw err;
    }
  }

  private declared(target: WirTarget, env: RenderEnv): boolean {
    const doc = this.svc.doc;
    if (target.scope === 'site') return doc.state.some((s) => s.name === target.name);
    if (target.scope === 'page') return doc.pages.find((p) => p.id === env.pageId)?.state.some((s) => s.name === target.name) ?? false;
    return true;
  }

  private ev(run: Run, e: import('@webster/wir').WirExpr, env: RenderEnv & { event?: Value; result?: Value }): Value {
    try {
      return evaluate(e, env, run.ctx);
    } catch (err) {
      if (err instanceof EvalFault) throw new StmtFault(err.code, err.message);
      throw err;
    }
  }

  private queue(run: Run, eff: Effect): void {
    if (eff.kind !== 'toast' && !run.gestureOk()) {
      this.report('WR3002', run, eff.kind);
      return;
    }
    run.effects.push(eff);
  }

  /* -- statements ----------------------------------------------------------- */

  private *stmts(run: Run, list: readonly WirStmt[], env: RenderEnv & { event?: Value }, owner: Instance | null, frame: Frame, depth: number): Gen {
    for (const s of list) {
      if (++run.stmts > RUNTIME_LIMITS.maxStepsPerHandler) fail('WR2003', 'statement budget exceeded');
      const senv = frame.result === undefined ? env : { ...env, result: frame.result };
      switch (s.s) {
        case 'set': {
          const v = this.ev(run, s.value, senv);
          this.writeTarget(run, s.target, senv, () => v);
          break;
        }
        case 'toggle':
          this.writeTarget(run, s.target, senv, (old) => (typeof old === 'boolean' ? !old : fail('WR1001', 'toggle of a non-bool')));
          break;
        case 'append': {
          const v = this.ev(run, s.value, senv);
          this.writeTarget(run, s.target, senv, (old) => {
            if (!isList(old)) return fail('WR2002', 'append to a non-list');
            if (old.length + 1 > RUNTIME_LIMITS.maxListLength) return fail('WR1101', 'list too long');
            return [...old, v];
          });
          break;
        }
        case 'remove': {
          if (s.at !== undefined) {
            const at = this.ev(run, s.at, senv);
            if (typeof at !== 'number' || !Number.isInteger(at)) fail('WR1001', 'remove at: index must be an int');
            this.writeTarget(run, s.target, senv, (old) => {
              if (!isList(old)) return fail('WR2002', 'remove from a non-list');
              const i = (at as number) < 0 ? old.length + (at as number) : (at as number);
              if (i < 0 || i >= old.length) return old; // no-op
              return [...old.slice(0, i), ...old.slice(i + 1)];
            });
          } else {
            const v = this.ev(run, s.value!, senv);
            this.writeTarget(run, s.target, senv, (old) => {
              if (!isList(old)) return fail('WR2002', 'remove from a non-list');
              const i = old.findIndex((x) => valueEquals(x, v));
              return i < 0 ? old : [...old.slice(0, i), ...old.slice(i + 1)];
            });
          }
          break;
        }
        case 'navigate':
          this.queue(run, { kind: 'navigate', target: s.to === 'page' ? { pageId: s.page } : s.to });
          break;
        case 'open': {
          const u = this.ev(run, s.url, senv);
          this.openUrl(run, u);
          break;
        }
        case 'share': {
          if (s.target === 'url') {
            const u = this.ev(run, s.url, senv);
            const c = typeof u === 'string' ? checkShareUrl(u, this.svc.url) : ({ ok: false } as const);
            if (!c.ok) this.report('WR3020', run, 'share url');
            else this.queue(run, { kind: 'share', target: { kind: 'url', url: c.url } });
          } else if (s.target === 'page') this.queue(run, { kind: 'share', target: { kind: 'page', pageId: env.pageId } });
          else this.queue(run, { kind: 'share', target: { kind: s.target } });
          break;
        }
        case 'copy': {
          const v = strValue(this.ev(run, s.value, senv));
          if (v === undefined) fail('WR1001', 'copy of a non-printable value');
          this.queue(run, { kind: 'copy', text: truncate(v!, 10_000) });
          break;
        }
        case 'toast': {
          const v = strValue(this.ev(run, s.message, senv));
          if (v === undefined) fail('WR1001', 'toast of a non-printable value');
          this.queue(run, { kind: 'toast', message: truncate(v!, 140), ...(s.tone ? { tone: s.tone } : {}) });
          break;
        }
        case 'emit': {
          if (depth + 1 > RUNTIME_LIMITS.maxCallDepth) fail('WR2001', 'emit depth exceeded');
          const inst = env.compKey ? this.svc.instance(env.pageId, env.compKey) : undefined;
          const payload: Record<string, Value> = {};
          for (const [k, e] of Object.entries(s.payload)) payload[k] = this.ev(run, e, senv);
          const handler = inst?.parentOn[s.event];
          if (!inst || !handler) break; // no handler: no-op
          yield* this.stmts(run, handler, { ...inst.parentEnv, event: payload }, inst.parentOwner, { result: undefined }, depth + 1);
          break;
        }
        case 'call': {
          if (depth + 1 > RUNTIME_LIMITS.maxCallDepth) fail('WR2001', 'call depth exceeded');
          let action: WirAction | undefined;
          let aenv: RenderEnv;
          let aowner: Instance | null = null;
          if (s.scope === 'site') {
            action = this.svc.doc.actions.find((x) => x.name === s.action);
            aenv = { pageId: env.pageId, locals: null, props: null, compKey: null, outer: null, depth: 0 };
          } else if (s.scope === 'page') {
            action = this.svc.doc.pages.find((p) => p.id === env.pageId)?.actions.find((x) => x.name === s.action);
            aenv = { pageId: env.pageId, locals: null, props: null, compKey: null, outer: null, depth: 0 };
          } else {
            const inst = env.compKey ? this.svc.instance(env.pageId, env.compKey) : undefined;
            action = inst?.def.actions.find((x) => x.name === s.action);
            aenv = { pageId: env.pageId, locals: null, props: env.props, compKey: env.compKey, outer: null, depth: 0 };
            aowner = owner;
          }
          if (!action) fail('WR1001', 'unknown action');
          const args = s.args.map((a) => this.ev(run, a, senv));
          let locals = aenv.locals;
          action!.params.forEach((p, i) => {
            let v = args[i];
            if (v === undefined && p.default) v = this.ev(run, p.default, aenv);
            locals = bindLocal(locals, p.name, v ?? null);
          });
          yield* this.stmts(run, action!.body, { ...aenv, locals }, aowner, { result: undefined }, depth + 1);
          break;
        }
        case 'invoke': {
          const args: Record<string, Value> = {};
          for (const [k, e] of Object.entries(s.args)) args[k] = this.ev(run, e, senv);
          frame.result = yield { kind: 'invoke', action: s.action, args };
          break;
        }
        case 'if': {
          let done = false;
          for (const b of s.branches) {
            const c = this.ev(run, b.test, senv);
            if (typeof c !== 'boolean') fail('WR1001', 'condition must be bool');
            if (c) {
              yield* this.stmts(run, b.body, env, owner, frame, depth);
              done = true;
              break;
            }
          }
          if (!done && s.else) yield* this.stmts(run, s.else, env, owner, frame, depth);
          break;
        }
        default: {
          const never: never = s;
          fail('WR1001', `unknown statement ${JSON.stringify((never as { s?: string }).s)}`);
        }
      }
    }
  }

  private openUrl(run: Run, u: Value): void {
    if (typeof u !== 'string') {
      this.report('WR3020', run, 'open of a non-string');
      return;
    }
    const c = checkUrl(u, this.svc.url);
    if (!c.ok) {
      this.report('WR3020', run, c.reason);
      return;
    }
    this.queue(run, { kind: 'open', url: c.url, external: c.external });
  }

  /* -- Form ------------------------------------------------------------------ */

  /** Collect named field values under the Form at `formPath` from the latest committed tree. */
  collectForm(pageId: string, formPath: string): { values: Record<string, Value>; missing: string[]; fieldPaths: string[] } {
    const root = this.svc.tree(pageId);
    const values: Record<string, Value> = {};
    const missing: string[] = [];
    const fieldPaths: string[] = [];
    const form = root ? findByPath(root, formPath) : undefined;
    const walk = (n: RenderNode, path: string): void => {
      for (const c of n.children) {
        const p = `${path}/${c.key}`;
        if (c.type === 'Form') continue; // nested forms collect their own fields
        if (FORM_FIELD_COMPONENTS.has(c.type) && typeof c.props.name === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(c.props.name)) {
          fieldPaths.push(p);
          let v = c.props.value as Value | undefined;
          if (v === undefined) v = c.type === 'Toggle' || c.type === 'Checkbox' ? false : c.type === 'Slider' ? 0 : c.type === 'Select' ? null : '';
          const empty = v === null || v === '' || ((c.type === 'Checkbox' || c.type === 'Toggle') && v !== true);
          if (c.props.required === true && empty) missing.push(p);
          if (v !== null) values[c.props.name] = v;
        }
        walk(c, p);
      }
    };
    if (form) walk(form, formPath);
    return { values, missing, fieldPaths };
  }

  private *formSubmit(run: Run, formPath: string, formId: string, then: AuthorHandler | undefined): Gen {
    const pageId = run.entry.pageId;
    const { values, missing, fieldPaths } = this.collectForm(pageId, formPath);
    const lang = this.svc.uiLang();
    for (const p of fieldPaths) run.tx.write('ui', '', `${pageId}|${p}|$error`, missing.includes(p) ? t('required', lang) : null, pageId);
    if (missing.length) return; // submit blocked until required fields are filled
    const event: Value = { values };
    if (then) {
      yield* this.author(run, then, event);
      return;
    }
    const res = yield { kind: 'invoke', action: 'webster.form.submit', args: { formId, fields: values } };
    const ok = isRecord(res) && res.ok === true;
    const msg = ok ? t('sent', lang) : isRecord(res) && typeof res.message === 'string' && res.message ? res.message : t('failed', lang);
    this.queue(run, { kind: 'toast', message: truncate(msg, 140), tone: ok ? 'success' : 'danger' });
  }

  /* -- default actions --------------------------------------------------------- */

  private uiKey(run: Run, name: string): string {
    return `${run.entry.pageId}|${run.entry.nodeKey}|${name}`;
  }

  private *defaultAction(run: Run, component: string, event: string, args: ValueRecord, payload: Value, then: AuthorHandler | undefined): Gen {
    const pageId = run.entry.pageId;
    const setUi = (name: string, v: Value): void => run.tx.write('ui', '', this.uiKey(run, name), v, pageId);
    const ok = (r: Value): r is ValueRecord => isRecord(r) && r.ok === true;
    const data = (r: Value): ValueRecord => (isRecord(r) && isRecord(r.data) ? r.data : {});
    const raise = function* (this: Executor, ev: Value): Gen {
      if (then) yield* this.author(run, then, ev);
    }.bind(this);
    switch (component) {
      case 'FollowButton': {
        const override = run.tx.readUi(this.uiKey(run, 'following'));
        const following = typeof override === 'boolean' ? override : args.user === null ? this.svc.viewerFollowing() : false;
        setUi('busy', true);
        const userId = args.user;
        const res = yield { kind: 'invoke', action: following ? 'webster.unfollow' : 'webster.follow', args: userId === null || userId === undefined ? {} : { userId } };
        setUi('busy', null);
        if (ok(res)) {
          const d = data(res);
          const now = typeof d.following === 'boolean' ? d.following : !following;
          setUi('following', now);
          yield* raise({ following: now });
        }
        return;
      }
      case 'ShareButton': {
        let target: ShareTarget;
        if (args.target === 'url') {
          const c = typeof args.url === 'string' ? checkShareUrl(args.url, this.svc.url) : ({ ok: false } as const);
          if (!c.ok) {
            this.report('WR3020', run, 'share url');
            return;
          }
          target = { kind: 'url', url: c.url };
        } else if (args.target === 'page') target = { kind: 'page', pageId };
        else target = { kind: args.target === 'story' ? 'story' : 'site' };
        const res = yield { kind: 'share', target };
        if (ok(res)) yield* raise({ completed: data(res).completed === true });
        return;
      }
      case 'ReactionBar': {
        const kind = isRecord(payload) && typeof payload.kind === 'string' ? payload.kind : null;
        if (!kind) return;
        const res = yield { kind: 'invoke', action: 'webster.react', args: { kind, target: args.target ?? 'site' } };
        if (ok(res)) {
          const d = data(res);
          setUi('active', d.active === true ? (typeof d.kind === 'string' ? d.kind : kind) : null);
        }
        return;
      }
      case 'GuestbookWidget': {
        if (event === 'sign') {
          const message = isRecord(payload) && typeof payload.message === 'string' ? payload.message : '';
          const priv = isRecord(payload) && payload.private === true;
          setUi('busy', true);
          const res = yield { kind: 'invoke', action: 'webster.guestbook.sign', args: priv ? { message, private: true } : { message } };
          setUi('busy', null);
          if (ok(res)) yield* raise({ entryId: typeof data(res).entryId === 'string' ? data(res).entryId! : '' });
          return;
        }
        yield { kind: 'invoke', action: 'webster.guestbook.open', args: {} };
        return;
      }
      case 'CommentsWidget':
        yield { kind: 'invoke', action: 'webster.comment.open', args: { target: args.target ?? 'site' } };
        return;
      case 'StoryRing':
        yield { kind: 'invoke', action: 'webster.story.open', args: args.user === null || args.user === undefined ? {} : { userId: args.user } };
        return;
      case 'NextHint':
        this.queue(run, { kind: 'navigate', target: 'next' });
        return;
      case 'Link':
        if (typeof args.href === 'string') this.openUrl(run, args.href);
        else if (typeof args.page === 'string') {
          const target = args.page;
          if (this.svc.doc.pages.some((p) => p.id === target)) this.queue(run, { kind: 'navigate', target: { pageId: target } });
          else this.report('WR2010', run, 'unknown page');
        }
        return;
      case 'RichText':
      case 'SocialLinks': {
        const url = isRecord(payload) ? payload.url : null;
        this.openUrl(run, url ?? null);
        return;
      }
      case 'BuyButton': {
        setUi('busy', true);
        const a: Record<string, Value> = { productId: args.productId ?? null, quantity: args.quantity ?? 1 };
        if (args.variantId !== null && args.variantId !== undefined) a.variantId = args.variantId;
        const res = yield { kind: 'invoke', action: 'webster.cart.add', args: a };
        setUi('busy', null);
        if (ok(res)) {
          const d = data(res);
          yield* raise({ quantity: typeof d.quantity === 'number' ? d.quantity : 0, itemCount: typeof d.itemCount === 'number' ? d.itemCount : 0 });
        }
        return;
      }
      case 'BookingButton': {
        setUi('busy', true);
        const a: Record<string, Value> = { serviceId: args.serviceId ?? null };
        if (args.slot !== null && args.slot !== undefined) a.slot = args.slot;
        const res = yield { kind: 'invoke', action: 'webster.booking.request', args: a };
        setUi('busy', null);
        if (ok(res)) yield* raise({ status: typeof data(res).status === 'string' ? data(res).status! : 'requested' });
        return;
      }
      default:
        return;
    }
  }
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  // Truncate on a code point boundary.
  let out = '';
  for (const ch of s) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

export function findByPath(root: RenderNode, path: string): RenderNode | undefined {
  if (!path) return root;
  let n: RenderNode | undefined = root;
  for (const k of splitPath(path)) {
    n = n?.children.find((c) => c.key === k);
    if (!n) return undefined;
  }
  return n;
}

/** Split an identity path on `/` separators that are not inside a canonical JSON key. */
export function splitPath(path: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inStr = false;
  for (let i = 0; i < path.length; i++) {
    const ch = path[i]!;
    if (inStr) {
      cur += ch;
      if (ch === '\\') cur += path[++i] ?? '';
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    if (ch === '/') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

export { codePointLength as _cpl };
export type { PlatformResult };
