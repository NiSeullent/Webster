/**
 * Symbols, scopes and the semantic index used by the checker and the language service.
 */
import type { WirAction, WirComponent, WirExpr, WirScope } from '@webster/wir';
import type * as A from './ast.js';
import type { CVal } from './consteval.js';
import type { Module } from './project.js';
import type { Span } from './source.js';
import type { Type } from './types.js';

export type SymbolKind =
  | 'const'
  | 'state'
  | 'param'
  | 'prop'
  | 'local'
  | 'action'
  | 'type'
  | 'component'
  | 'event'
  | 'slot'
  | 'page'
  | 'design'
  | 'template'
  | 'templateParam'
  | 'dataSlot'
  | 'import'
  | 'token'
  | 'builtin'
  | 'systemComponent';

/** A symbol of the semantic index (language service). */
export interface SymbolInfo {
  id: number;
  kind: SymbolKind;
  name: string;
  /** File of the declaration ('' for builtins / system components). */
  file: string;
  /** Span of the declared name. */
  span: Span;
  /** One-line signature / type shown in hovers and completions. */
  detail: string;
  doc?: string;
  /** Name of the enclosing declaration (component, page, …). */
  container?: string;
  /** Rename is not possible (builtins, system components, tokens, stdlib symbols). */
  readonly?: boolean;
}

export interface RefEntry {
  file: string;
  span: Span;
  symbol: number;
  /** True for the declaration itself. */
  decl?: boolean;
}

export interface ScopeSnapshot {
  file: string;
  span: Span;
  names: { name: string; kind: SymbolKind; detail: string }[];
  actions: { name: string; detail: string }[];
  /** Kind of body: 'children' | 'statements' | 'top' */
  body: 'children' | 'statements' | 'top';
}

export interface ArgContext {
  file: string;
  /** Span of the argument list including the parentheses. */
  span: Span;
  component: string;
  user: boolean;
  present: string[];
}

export interface HoverEntry {
  file: string;
  span: Span;
  text: string;
}

export interface SemanticIndex {
  symbols: SymbolInfo[];
  refs: RefEntry[];
  scopes: ScopeSnapshot[];
  args: ArgContext[];
  hovers: HoverEntry[];
}

export interface ValueSym {
  info: SymbolInfo;
  scope: WirScope;
  wirName: string;
  type: Type;
  assignable: boolean;
  what: string;
  reads: number;
  /** For consts: lazily elaborated declaration. */
  constSym?: ConstSym;
  /** Template parameter / data slot (exempt from WV4401). */
  templateValue?: boolean;
  /** Builtin function name used as a value. */
  builtin?: boolean;
}

export interface ConstSym {
  name: string;
  wirName: string;
  module: Module;
  decl: A.ConstDecl | undefined;
  status: 'new' | 'busy' | 'done';
  type: import('./types.js').Type;
  wir?: WirExpr;
  value?: CVal;
  vsym: ValueSym;
  emitted: boolean;
  /** Pre-elaborated value (template parameters / data slots). */
  preset?: { wir: WirExpr; type: Type };
  /** For template consts: elaborate in this module scope. */
  scopeOwner?: unknown;
}

export interface TypeSym {
  name: string;
  wirName: string;
  module: Module;
  decl: A.TypeDecl;
  status: 'new' | 'busy' | 'done';
  type: Type;
  info: SymbolInfo;
  used: number;
}

export interface ParamSig {
  name: string;
  type: Type;
  required: boolean;
  default?: WirExpr;
  span: Span;
  info: SymbolInfo;
}

export interface EventSig {
  name: string;
  params: { name: string; type: Type }[];
  info: SymbolInfo;
}

export interface CompSym {
  name: string;
  wirName: string;
  module: Module;
  decl: A.ComponentDecl;
  info: SymbolInfo;
  sig?: { params: ParamSig[]; events: EventSig[]; slots: string[] };
  status: 'new' | 'busy' | 'done';
  wir?: WirComponent;
  uses: Set<CompSym>;
  used: number;
  /** Root system component (for checkChildren of parents). */
  root?: string;
  /** Static text / element facts for a11y of parents. */
  hasText?: boolean;
  templateOwned?: boolean;
}

export interface ActionSym {
  name: string;
  wirName: string;
  wirScope: 'site' | 'page' | 'comp';
  decl: A.ActionDecl;
  params: ParamSig[];
  info: SymbolInfo;
  wir?: WirAction;
  invokes: boolean;
  calls: ActionSym[];
  used: number;
  file: string;
}

export interface DesignSym {
  name: string;
  module: Module;
  decl: A.DesignDecl;
  info: SymbolInfo;
  used: number;
}

export interface TemplateSym {
  name: string;
  module: Module;
  decl: A.TemplateDecl;
  info: SymbolInfo;
  used: number;
}

export class Scope {
  readonly vars = new Map<string, ValueSym>();
  readonly actions = new Map<string, ActionSym>();
  constructor(
    readonly parent: Scope | undefined,
    readonly kind: 'module' | 'site' | 'page' | 'component' | 'template' | 'local' | 'action',
    readonly fallback?: (name: string) => ValueSym | undefined,
    /** Names served by `fallback` (for completion). */
    readonly enumerate?: () => ValueSym[],
  ) {}

  lookup(name: string): ValueSym | undefined {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      const v = s.vars.get(name);
      if (v) return v;
      if (s.fallback) {
        const f = s.fallback(name);
        if (f) return f;
      }
    }
    return undefined;
  }

  lookupAction(name: string): ActionSym | undefined {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      const a = s.actions.get(name);
      if (a) return a;
    }
    return undefined;
  }

  /** All visible value names (innermost first). */
  visible(): ValueSym[] {
    const seen = new Set<string>();
    const out: ValueSym[] = [];
    for (let s: Scope | undefined = this; s; s = s.parent) {
      for (const [n, v] of s.vars) {
        if (!seen.has(n)) {
          seen.add(n);
          out.push(v);
        }
      }
      for (const v of s.enumerate?.() ?? []) {
        if (!seen.has(v.info.name)) {
          seen.add(v.info.name);
          out.push(v);
        }
      }
    }
    return out;
  }

  visibleActions(): ActionSym[] {
    const seen = new Set<string>();
    const out: ActionSym[] = [];
    for (let s: Scope | undefined = this; s; s = s.parent) {
      for (const [n, a] of s.actions) {
        if (!seen.has(n)) {
          seen.add(n);
          out.push(a);
        }
      }
    }
    return out;
  }
}
