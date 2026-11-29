/**
 * Site, page, component and uncontrolled-component state with segment transactions (runtime.md §6.2, R-6.1/R-6.2).
 *
 * Committed state lives in `StateStore`. A handler segment works on a `Transaction`: writes go to an overlay,
 * reads see the overlay first (read-your-writes), `commit()` applies the overlay atomically, `rollback()` discards it.
 * Values are immutable; path writes are copy-on-write so untouched values keep their identity (render memo).
 */
import { RUNTIME_LIMITS } from '@webster/wir';
import { EvalFault } from './diagnostics.js';
import type { StateAccess } from './eval.js';
import { isList, isRecord, setField, type Value } from './values.js';

export type StoreKind = 'site' | 'page' | 'comp' | 'ui';

/** Cell address: kind + owner (pageId / component key / ui key) + variable name. */
export function cellKey(kind: StoreKind, owner: string, name: string): string {
  return `${kind}\u0000${owner}\u0000${name}`;
}

export class StateStore implements StateAccess {
  readonly site = new Map<string, Value>();
  /** pageId -> state */
  readonly pages = new Map<string, Map<string, Value>>();
  /** component key (`<pageId>|<path>`) -> state */
  readonly comps = new Map<string, Map<string, Value>>();
  /** uncontrolled component values and builtin component state, keyed `<pageId>|<path>|<prop>` */
  readonly ui = new Map<string, Value>();
  /** Bumped on every commit that changed something. */
  version = 0;

  readSite(name: string): Value {
    return this.site.has(name) ? this.site.get(name)! : null;
  }
  readPage(pageId: string, name: string): Value {
    const m = this.pages.get(pageId);
    return m && m.has(name) ? m.get(name)! : null;
  }
  readComp(compKey: string, name: string): Value {
    const m = this.comps.get(compKey);
    return m && m.has(name) ? m.get(name)! : null;
  }
  readUi(key: string): Value | undefined {
    return this.ui.get(key);
  }

  read(kind: StoreKind, owner: string, name: string): Value | undefined {
    switch (kind) {
      case 'site':
        return this.site.get(name);
      case 'page':
        return this.pages.get(owner)?.get(name);
      case 'comp':
        return this.comps.get(owner)?.get(name);
      case 'ui':
        return this.ui.get(name);
    }
  }

  write(kind: StoreKind, owner: string, name: string, v: Value): void {
    switch (kind) {
      case 'site':
        this.site.set(name, v);
        return;
      case 'page': {
        let m = this.pages.get(owner);
        if (!m) this.pages.set(owner, (m = new Map()));
        m.set(name, v);
        return;
      }
      case 'comp': {
        let m = this.comps.get(owner);
        if (!m) this.comps.set(owner, (m = new Map()));
        m.set(name, v);
        return;
      }
      case 'ui':
        this.ui.set(name, v);
        return;
    }
  }
}

interface Pending {
  kind: StoreKind;
  owner: string;
  name: string;
  value: Value;
}

/** Overlay over a StateStore for one handler segment. */
export class Transaction implements StateAccess {
  private readonly writes = new Map<string, Pending>();
  /** Cells written (for the renderer's synchronous commit decision). */
  touchedPages = new Set<string>();
  constructor(readonly store: StateStore) {}

  get size(): number {
    return this.writes.size;
  }

  read(kind: StoreKind, owner: string, name: string): Value | undefined {
    const p = this.writes.get(cellKey(kind, owner, name));
    if (p) return p.value;
    return this.store.read(kind, owner, name);
  }
  readSite(name: string): Value {
    return this.read('site', '', name) ?? null;
  }
  readPage(pageId: string, name: string): Value {
    return this.read('page', pageId, name) ?? null;
  }
  readComp(compKey: string, name: string): Value {
    return this.read('comp', compKey, name) ?? null;
  }
  readUi(key: string): Value | undefined {
    return this.read('ui', '', key);
  }

  write(kind: StoreKind, owner: string, name: string, value: Value, pageId?: string): void {
    checkValueSize(value);
    this.writes.set(cellKey(kind, owner, name), { kind, owner, name, value });
    if (pageId) this.touchedPages.add(pageId);
  }

  /** Apply all writes atomically. Returns true when something changed. */
  commit(): boolean {
    let changed = false;
    for (const p of this.writes.values()) {
      const cur = this.store.read(p.kind, p.owner, p.name);
      if (cur !== p.value) {
        this.store.write(p.kind, p.owner, p.name, p.value);
        changed = true;
      }
    }
    this.writes.clear();
    if (changed) this.store.version++;
    return changed;
  }

  rollback(): void {
    this.writes.clear();
    this.touchedPages.clear();
  }
}

/** Reject state values that exceed the list/string/nesting limits (runtime.md R-5.6, WR1101). */
export function checkValueSize(v: Value, depth = 0): void {
  if (depth > 64) throw new EvalFault('WR1101', 'value nesting deeper than 64');
  if (typeof v === 'string') {
    if (v.length > RUNTIME_LIMITS.maxStringLength) throw new EvalFault('WR1101', 'string too long');
    return;
  }
  if (isList(v)) {
    if (v.length > RUNTIME_LIMITS.maxListLength) throw new EvalFault('WR1101', 'list too long');
    if (depth < 8 || v.length < 64) for (const x of v) if (x !== null && typeof x === 'object') checkValueSize(x, depth + 1);
    return;
  }
  if (isRecord(v)) for (const x of Object.values(v)) if (x !== null && typeof x === 'object') checkValueSize(x, depth + 1);
}

/** Copy-on-write update of `root` at `path` (keys and list indices). Throws on an invalid path (WR2002). */
export function updateAtPath(root: Value, path: ReadonlyArray<string | number>, fn: (old: Value) => Value): Value {
  if (path.length === 0) return fn(root);
  const [head, ...rest] = path;
  if (typeof head === 'number') {
    if (!isList(root)) throw new PathError('index into a non-list');
    if (!Number.isInteger(head) || head < 0 || head >= root.length) throw new PathError('index out of range');
    const copy = root.slice();
    copy[head] = updateAtPath(root[head]!, rest, fn);
    return copy;
  }
  if (!isRecord(root)) throw new PathError('field of a non-record');
  const copy: Record<string, Value> = { ...root };
  setField(copy, head!, updateAtPath(Object.prototype.hasOwnProperty.call(root, head!) ? root[head!]! : null, rest, fn));
  return copy;
}

export class PathError extends Error {}
