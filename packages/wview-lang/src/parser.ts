/**
 * Recursive-descent parser for Webster View (language.md §3). Never throws: syntax errors are reported as WV2xxx
 * diagnostics and the parser re-synchronises on separators and closing delimiters, producing `Error` nodes that keep
 * the skipped source text.
 */
import type * as A from './ast.js';
import { DiagnosticBag, type RawDiagnostic } from './diagnostics.js';
import { HARD_KEYWORDS, Lexer, RESERVED_WORDS, TOKEN_CATEGORY_NAMES, type Comment, type Token } from './lexer.js';
import type { Span } from './source.js';

export interface ParseOptions {
  /** File kind; derived from the path extension when omitted. */
  fileKind?: A.FileKind;
  /** Allow lowercase design names (only the built-in `base` stdlib module). */
  allowLowercaseDesign?: boolean;
}

export interface ParseResult {
  ast: A.FileNode;
  diagnostics: RawDiagnostic[];
  /** All comments of the file. */
  comments: Comment[];
}

const MAX_RECURSION = 220;

class DepthOverflow extends Error {}

export function fileKindOf(path: string): A.FileKind | undefined {
  const m = /\.(wview|wcomp|wdesign|wtemplate)$/.exec(path);
  return m ? (m[1] as A.FileKind) : undefined;
}

interface IdGen {
  next: number;
}

type Sink = Comment[];

const DECL_ALLOWED: Record<A.FileKind, ReadonlySet<string>> = {
  wview: new Set(['site', 'type', 'const', 'state', 'action', 'page', 'component', 'fill']),
  wcomp: new Set(['type', 'const', 'component']),
  wdesign: new Set(['design']),
  wtemplate: new Set(['type', 'template']),
};

const STATEMENT_KEYWORDS = new Set(['set', 'toggle', 'append', 'remove', 'navigate', 'open', 'share', 'copy', 'toast', 'emit', 'call', 'invoke', 'if']);

export class Parser {
  private i = 0;
  private lastEnd = 0;
  private readonly sinks: Sink[] = [];
  private carry: Comment[] = [];
  private depth = 0;
  private lastErrorAt = -1;
  readonly orphanComments: Comment[] = [];

  constructor(
    private toks: Token[],
    private readonly src: string,
    private readonly file: string,
    private readonly diags: DiagnosticBag,
    private readonly ids: IdGen,
    private readonly kind: A.FileKind,
    private readonly opts: ParseOptions = {},
  ) {}

  // ----------------------------------------------------------------------- tokens

  private get tok(): Token {
    return this.toks[this.i]!;
  }
  private peek(k = 1): Token {
    return this.toks[Math.min(this.i + k, this.toks.length - 1)]!;
  }
  private atP(v: string): boolean {
    return this.tok.kind === 'punct' && this.tok.value === v;
  }
  private atId(v?: string): boolean {
    return this.tok.kind === 'ident' && (v === undefined || this.tok.value === v);
  }
  private atNL(): boolean {
    return this.tok.kind === 'nl';
  }
  private atEOF(): boolean {
    return this.tok.kind === 'eof';
  }
  private atSep(): boolean {
    return this.atNL() || this.atP(',');
  }

  private sinkPush(cs: Comment[]): void {
    if (!cs.length) return;
    const s = this.sinks[this.sinks.length - 1];
    if (s) s.push(...cs);
    else this.orphanComments.push(...cs);
  }

  private next(): Token {
    const t = this.tok;
    if (this.i < this.toks.length - 1) this.i++;
    if (t.kind !== 'eof') {
      this.sinkPush(t.leading);
      if (t.kind === 'punct' && (t.value === '{' || t.value === '(' || t.value === '[')) this.carry.push(...t.trailing);
      else this.sinkPush(t.trailing);
      if (t.kind !== 'nl') this.lastEnd = t.end;
    }
    return t;
  }

  private error(code: string, span: Span, msg: string, hint?: string): void {
    if (span.start === this.lastErrorAt && code.startsWith('WV2')) return;
    this.lastErrorAt = span.start;
    this.diags.add(code, this.file, span, msg, hint !== undefined ? { hint } : {});
  }

  private describe(t: Token): string {
    if (t.kind === 'eof') return 'end of file';
    if (t.kind === 'nl') return 'line break';
    if (t.kind === 'string') return 'string';
    const v = t.value.length > 20 ? t.value.slice(0, 19) + '…' : t.value;
    return v;
  }

  private unexpected(expected: string, t: Token = this.tok, hint?: string): void {
    let h = hint;
    if (h === undefined && t.kind === 'ident' && RESERVED_WORDS.has(t.value)) {
      h = t.value === 'null' ? 'use `none`' : `\`${t.value}\` is reserved for future versions`;
    }
    this.error('WV2001', { start: t.start, end: Math.max(t.end, t.start) }, `unexpected \`${this.describe(t)}\`; expected ${expected}`, h);
  }

  private expectP(v: string, expected = `\`${v}\``): boolean {
    if (this.atP(v)) {
      this.next();
      return true;
    }
    this.unexpected(expected);
    return false;
  }

  private span(start: number): Span {
    return { start, end: Math.max(start, this.lastEnd) };
  }

  private mk<T extends A.AnyNode>(start: number, props: Omit<T, 'id' | 'span'>): T {
    const n = { id: this.ids.next++, span: this.span(start), ...props } as T;
    return n;
  }

  private ident(t: Token): A.Ident {
    return { kind: 'Ident', id: this.ids.next++, span: { start: t.start, end: t.end }, name: t.value };
  }

  private enter(): void {
    if (++this.depth > MAX_RECURSION) throw new DepthOverflow();
  }
  private leave(): void {
    this.depth--;
  }

  // ----------------------------------------------------------------------- comments / items

  private beginItem(): { sink: Sink; blank: boolean; carried: number } {
    const sink: Sink = [];
    const carried = this.carry.length;
    if (this.carry.length) {
      sink.push(...this.carry);
      this.carry = [];
    }
    const t = this.tok;
    const firstNl = t.leading.length ? t.leading[0]!.nlBefore : t.nlBefore;
    this.sinks.push(sink);
    return { sink, blank: carried === 0 && firstNl >= 2, carried };
  }

  private endItem<T extends A.NodeBase>(mark: { sink: Sink; blank: boolean }, node: T, firstTok?: Token): T {
    const sink = this.sinks.pop()!;
    if (sink !== mark.sink) throw new Error('comment sink mismatch');
    const leading: Comment[] = [];
    const trailing: Comment[] = [];
    for (const c of sink) {
      if (c.start >= node.span.end && node.span.end >= 0) trailing.push(c);
      else leading.push(c);
    }
    if (leading.length) node.leading = [...(node.leading ?? []), ...leading];
    if (trailing.length) node.trailing = [...(node.trailing ?? []), ...trailing];
    if (mark.blank) node.blankBefore = true;
    if (firstTok && firstTok.leading.length && firstTok.nlBefore >= 2) node.blankAfterLeading = true;
    return node;
  }

  /** Wrap an item parser with comment attachment. */
  private item<T extends A.NodeBase>(fn: () => T | undefined): T | undefined {
    const first = this.tok;
    const mark = this.beginItem();
    let n: T | undefined;
    try {
      n = fn();
    } finally {
      if (!n) {
        // keep the comments: hand them to the enclosing sink
        const sink = this.sinks.pop()!;
        this.sinkPush(sink);
      }
    }
    if (!n) return undefined;
    return this.endItem(mark, n, first);
  }

  /** Comments before a closing delimiter (plus carried comments after the opening one). */
  private takeDangling(): Comment[] {
    const out = [...this.carry, ...this.tok.leading];
    this.carry = [];
    this.tok.leading = [];
    return out;
  }

  // ----------------------------------------------------------------------- recovery

  /** Skip tokens until a separator / closing delimiter at depth 0 (not consumed). Returns the skipped span. */
  private skip(stopAtSep = true): Span {
    const start = this.tok.start;
    let depth = 0;
    let end = start;
    while (!this.atEOF()) {
      const t = this.tok;
      if (t.kind === 'punct') {
        if (t.value === '(' || t.value === '[' || t.value === '{') depth++;
        else if (t.value === ')' || t.value === ']' || t.value === '}') {
          if (depth === 0) break;
          depth--;
        } else if (t.value === ',' && depth === 0 && stopAtSep) break;
      } else if (t.kind === 'nl' && depth === 0 && stopAtSep) break;
      end = t.end;
      this.next();
    }
    return { start, end: Math.max(start, end) };
  }

  private errorNode(sp: Span): A.ErrorNode {
    return { kind: 'Error', id: this.ids.next++, span: sp, text: this.src.slice(sp.start, sp.end) };
  }

  // ----------------------------------------------------------------------- lists and bodies

  /** Delimited list (L-30): items separated by exactly one SEP, optional trailing SEP. Opening token consumed. */
  private delimited<T extends A.NodeBase>(close: string, openTok: Token, item: () => T | undefined, what: string): { items: T[]; dangling: Comment[] } {
    const items: T[] = [];
    let lastWasSep = true;
    let first = true;
    for (;;) {
      if (this.atP(close)) break;
      if (this.atEOF() || (this.tok.kind === 'punct' && (this.tok.value === ')' || this.tok.value === ']' || this.tok.value === '}') && this.tok.value !== close)) {
        const lm = lineCol(this.src, openTok.start);
        this.error('WV2004', { start: openTok.start, end: openTok.end }, `unclosed \`${openTok.value}\` opened at ${lm.line}:${lm.col}`);
        return { items, dangling: this.takeDangling() };
      }
      if (this.atSep()) {
        if (lastWasSep && !first) this.unexpected(what === 'argument' ? 'an argument' : `a ${what}`, this.tok, 'items are separated by exactly one `,` or line break');
        else if (first) this.unexpected(`a ${what}`);
        this.next();
        lastWasSep = true;
        continue;
      }
      if (!lastWasSep) {
        const prev = items[items.length - 1];
        this.error('WV2005', { start: this.tok.start, end: this.tok.end }, `missing separator between ${prev ? 'items' : 'item'} and \`${this.describe(this.tok)}\``, 'separate items with `,` or a line break');
      }
      const before = this.i;
      const n = this.item(item);
      first = false;
      if (n) items.push(n);
      if (!n || this.i === before) {
        this.skip(true);
        if (this.i === before && !this.atP(close)) this.next();
      }
      lastWasSep = false;
      if (this.atP(',')) {
        const comma = this.tok;
        this.next();
        // trailing comments of the comma belong to the item before it
        if (n && comma.trailing.length) {
          const sink = this.sinks[this.sinks.length - 1] ?? this.orphanComments;
          for (const c of comma.trailing) {
            const k = sink.indexOf(c);
            if (k >= 0) sink.splice(k, 1);
          }
          n.trailing = [...(n.trailing ?? []), ...comma.trailing];
        }
        lastWasSep = true;
      } else if (this.atNL()) {
        this.next();
        lastWasSep = true;
      }
    }
    const dangling = this.takeDangling();
    this.next(); // close
    return { items, dangling };
  }

  /** Body (L-31): items separated by zero or more SEP. Opening `{` consumed; consumes the closing `}`. */
  private body<T extends A.NodeBase>(item: () => T | undefined, openTok: Token | undefined, recover: (t: Token) => void): { items: T[]; dangling: Comment[] } {
    const items: T[] = [];
    for (;;) {
      while (this.atSep()) this.next();
      if (openTok ? this.atP('}') : this.atEOF()) break;
      if (this.atEOF()) {
        const lm = lineCol(this.src, openTok!.start);
        this.error('WV2004', { start: openTok!.start, end: openTok!.end }, `unclosed \`{\` opened at ${lm.line}:${lm.col}`);
        return { items, dangling: this.takeDangling() };
      }
      if (this.atP(')') || this.atP(']') || (!openTok && this.atP('}'))) {
        this.unexpected('an item');
        const t = this.next();
        const e = this.errorNode({ start: t.start, end: t.end });
        items.push(e as unknown as T);
        continue;
      }
      const before = this.i;
      const n = this.item(item);
      if (n) items.push(n);
      if (this.i === before) {
        recover(this.tok);
        const sp = this.skip(true);
        if (this.i === before) this.next();
        items.push(this.errorNode(sp.end > sp.start ? sp : { start: this.toks[before]!.start, end: this.toks[before]!.end }) as unknown as T);
      }
    }
    const dangling = this.takeDangling();
    if (openTok) this.next();
    return { items, dangling };
  }

  // ----------------------------------------------------------------------- file

  parseFile(path: string): A.FileNode {
    const start = this.tok.start;
    const file: A.FileNode = {
      kind: 'File',
      id: this.ids.next++,
      span: { start: 0, end: this.src.length },
      fileKind: this.kind,
      path,
      imports: [],
      decls: [],
      dangling: [],
      nextId: 0,
    };
    void start;
    try {
      // header
      if (this.atId('webster')) {
        const h = this.item(() => this.header());
        if (h) file.header = h;
      } else {
        this.error('WV2002', { start: this.tok.start, end: this.tok.end }, 'missing header; files must start with `webster 1.0`');
      }
      let sawDecl = false;
      let sawSite = false;
      let sawState = false;
      const allowed = DECL_ALLOWED[this.kind];
      for (;;) {
        while (this.atSep()) this.next();
        if (this.atEOF()) break;
        const t = this.tok;
        if (this.atId('import')) {
          const imp = this.item(() => this.importDecl());
          if (imp) {
            if (sawDecl) this.error('WV2008', imp.span, 'imports must come before declarations');
            file.imports.push(imp);
          }
          continue;
        }
        if (this.atId('webster') && this.peek().kind === 'float') {
          this.error('WV2001', { start: t.start, end: t.end }, 'unexpected `webster`; the header must be the first line of the file');
          const sp = this.skip(true);
          file.decls.push(this.errorNode(sp));
          continue;
        }
        const before = this.i;
        const d = this.item(() => this.topDecl());
        if (d) {
          sawDecl = true;
          const k = declKeyword(d);
          if (k && !allowed.has(k)) {
            this.error('WV2006', { start: d.span.start, end: Math.min(d.span.end, d.span.start + k.length) }, `\`${k}\` is not allowed in a \`.${this.kind}\` file`);
          }
          if (d.kind === 'Site') {
            if (sawSite) this.error('WV2007', { start: d.span.start, end: d.span.start + 4 }, 'duplicate `site` block');
            sawSite = true;
          }
          if (d.kind === 'State') {
            if (sawState) this.error('WV2007', { start: d.span.start, end: d.span.start + 5 }, 'duplicate `state` block');
            sawState = true;
          }
          file.decls.push(d);
        }
        if (this.i === before) {
          this.unexpected('a declaration');
          const sp = this.skip(true);
          if (this.i === before) this.next();
          file.decls.push(this.errorNode(sp.end > sp.start ? sp : { start: t.start, end: t.end }));
        }
      }
      file.dangling = [...this.takeDangling(), ...this.orphanComments];
    } catch (e) {
      if (!(e instanceof DepthOverflow)) throw e;
      this.diags.add('WV5003', this.file, { start: this.tok.start, end: this.tok.end }, 'nesting deeper than 64');
      // keep remaining comments so nothing is lost
      while (!this.atEOF()) this.next();
      file.dangling = [...this.takeDangling(), ...this.orphanComments];
      while (this.sinks.length) file.dangling.push(...this.sinks.pop()!);
    }
    file.dangling.sort((a, b) => a.start - b.start);
    file.nextId = this.ids.next;
    return file;
  }

  private header(): A.Header | undefined {
    const start = this.tok.start;
    this.next(); // webster
    const v = this.tok;
    let version = '';
    let major = 0;
    let minor = 0;
    let ok = false;
    if (v.kind === 'float' || v.kind === 'int') {
      this.next();
      version = v.value;
      const m = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(v.value);
      if (m && v.kind === 'float') {
        ok = true;
        major = Number(m[1]);
        minor = Number(m[2]);
      }
    }
    if (!this.atNL() && !this.atEOF()) {
      ok = false;
      while (!this.atNL() && !this.atEOF()) {
        version += this.src.slice(this.lastEnd, this.tok.end);
        this.next();
      }
    }
    if (!ok) {
      const text = this.src.slice(start, this.lastEnd);
      this.error('WV2003', { start, end: Math.max(this.lastEnd, start + 7) }, `malformed header \`${text}\``, 'write `webster 1.0`');
    }
    return this.mk<A.Header>(start, { kind: 'Header', version, major, minor });
  }

  private importDecl(): A.ImportDecl | undefined {
    const start = this.tok.start;
    this.next(); // import
    let form: A.ImportDecl['form'] = 'names';
    const names: A.ImportName[] = [];
    let name: A.Ident | undefined;
    let dangling: Comment[] | undefined;
    if (this.atP('{')) {
      const open = this.next();
      const r = this.delimited('}', open, () => this.importName(), 'name');
      names.push(...r.items);
      if (r.dangling.length) dangling = r.dangling;
    } else if (this.atId('design') || this.atId('template')) {
      form = this.tok.value as 'design' | 'template';
      this.next();
      if (this.atId() && !HARD_KEYWORDS.has(this.tok.value)) name = this.ident(this.next());
      else this.unexpected(`a ${form} name`);
    } else {
      this.unexpected('`{`, `design` or `template`');
      this.skip(true);
      return undefined;
    }
    let path: A.StringLit;
    if (this.atId('from')) this.next();
    else this.unexpected('`from`');
    if (this.tok.kind === 'string') path = this.stringLit(this.next());
    else {
      this.unexpected('an import path string');
      path = { kind: 'String', id: this.ids.next++, span: { start: this.tok.start, end: this.tok.start }, parts: [] };
      this.skip(true);
    }
    const n = this.mk<A.ImportDecl>(start, { kind: 'Import', form, names, path });
    if (name) n.name = name;
    if (dangling) n.dangling = dangling;
    return n;
  }

  private importName(): A.ImportName | undefined {
    if (!this.atId() || HARD_KEYWORDS.has(this.tok.value)) {
      this.unexpected('an imported name');
      return undefined;
    }
    const start = this.tok.start;
    const name = this.ident(this.next());
    let alias: A.Ident | undefined;
    if (this.atId('as')) {
      this.next();
      if (this.atId() && !HARD_KEYWORDS.has(this.tok.value)) alias = this.ident(this.next());
      else this.unexpected('an alias name');
    }
    const n = this.mk<A.ImportName>(start, { kind: 'ImportName', name });
    if (alias) n.alias = alias;
    return n;
  }

  private topDecl(): A.TopDecl | undefined {
    const t = this.tok;
    if (t.kind !== 'ident') return undefined;
    const nx = this.peek();
    switch (t.value) {
      case 'site':
        if (nx.kind === 'punct' && nx.value === '{') return this.siteDecl();
        break;
      case 'type':
        return this.typeDecl();
      case 'const':
        return this.constDecl();
      case 'state':
        if (nx.kind === 'punct' && nx.value === '{') return this.stateBlock();
        break;
      case 'action':
        return this.actionDecl();
      case 'page':
        return this.pageDecl();
      case 'component':
        return this.componentDecl();
      case 'fill':
        return this.fillDecl(true);
      case 'design':
        return this.designDecl();
      case 'template':
        return this.templateDecl();
      case 'slot':
        if (this.kind === 'wtemplate') {
          this.error('WV2006', { start: t.start, end: t.end }, '`slot` declarations are only allowed inside a `template`');
          return this.slotDecl();
        }
        break;
    }
    return undefined;
  }

  // ----------------------------------------------------------------------- declarations

  /** Expect a name token; `upper` requires an uppercase initial (grammar `Name`). */
  private declName(what: string, upper: boolean): A.Ident | undefined {
    const t = this.tok;
    if (t.kind !== 'ident' || HARD_KEYWORDS.has(t.value)) {
      this.unexpected(what);
      return undefined;
    }
    if (RESERVED_WORDS.has(t.value)) this.unexpected(what);
    if (upper && !/^[A-Z]/.test(t.value) && !(this.opts.allowLowercaseDesign && what === 'a design name')) {
      this.error('WV2001', { start: t.start, end: t.end }, `unexpected \`${t.value}\`; expected ${what} starting with an uppercase letter`);
    }
    return this.ident(this.next());
  }

  private siteDecl(): A.SiteDecl {
    const start = this.tok.start;
    this.next();
    const open = this.next();
    const r = this.delimited('}', open, () => this.siteMember(), 'site member');
    const n = this.mk<A.SiteDecl>(start, { kind: 'Site', members: r.items });
    if (r.dangling.length) n.dangling = r.dangling;
    return n;
  }

  private keyName(): A.Ident | undefined {
    const t = this.tok;
    if (t.kind !== 'ident') return undefined;
    return this.ident(this.next());
  }

  private siteMember(): A.SiteMember | undefined {
    const start = this.tok.start;
    const key = this.keyName();
    if (!key) {
      this.unexpected('a site member name');
      return undefined;
    }
    if (!this.expectP(':')) return undefined;
    const value = this.expr();
    return this.mk<A.SiteMember>(start, { kind: 'SiteMember', key, value });
  }

  private typeDecl(): A.TypeDecl | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('a type name', true);
    if (!name) return undefined;
    let type: A.TypeExpr;
    if (this.expectP('=')) type = this.typeExpr();
    else type = this.errorNode({ start: this.tok.start, end: this.tok.start });
    return this.mk<A.TypeDecl>(start, { kind: 'TypeDecl', name, type });
  }

  private constDecl(): A.ConstDecl | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('a constant name', false);
    if (!name) return undefined;
    let type: A.TypeExpr | undefined;
    if (this.atP(':')) {
      this.next();
      type = this.typeExpr();
    }
    let value: A.Expr;
    if (this.expectP('=')) value = this.expr();
    else value = this.errorNode({ start: this.tok.start, end: this.tok.start });
    const n = this.mk<A.ConstDecl>(start, { kind: 'Const', name, value });
    if (type) n.type = type;
    return n;
  }

  private stateBlock(): A.StateBlock {
    const start = this.tok.start;
    this.next();
    const open = this.next();
    const r = this.delimited('}', open, () => this.stateVar(), 'state variable');
    const n = this.mk<A.StateBlock>(start, { kind: 'State', vars: r.items });
    if (r.dangling.length) n.dangling = r.dangling;
    return n;
  }

  private stateVar(): A.StateVar | undefined {
    const start = this.tok.start;
    const name = this.declName('a state variable name', false);
    if (!name) return undefined;
    let type: A.TypeExpr | undefined;
    if (this.atP(':')) {
      this.next();
      type = this.typeExpr();
    }
    let init: A.Expr;
    if (this.expectP('=', '`=` and an initial value')) init = this.expr();
    else init = this.errorNode({ start: this.tok.start, end: this.tok.start });
    const n = this.mk<A.StateVar>(start, { kind: 'StateVar', name, init });
    if (type) n.type = type;
    return n;
  }

  private params(withDefaults: boolean): A.Param[] {
    const open = this.next(); // (
    return this.delimited(')', open, () => this.param(withDefaults), 'parameter').items;
  }

  private param(withDefaults: boolean): A.Param | undefined {
    const start = this.tok.start;
    const name = this.declName('a parameter name', false);
    if (!name) return undefined;
    let type: A.TypeExpr;
    if (this.expectP(':', '`:` and a type')) type = this.typeExpr();
    else type = this.errorNode({ start: this.tok.start, end: this.tok.start });
    const n = this.mk<A.Param>(start, { kind: 'Param', name, type });
    if (this.atP('=')) {
      const eq = this.tok;
      this.next();
      n.default = this.expr();
      n.span = this.span(start);
      if (!withDefaults) this.error('WV2001', { start: eq.start, end: eq.end }, 'unexpected `=`; event parameters have no defaults');
    }
    return n;
  }

  private actionDecl(): A.ActionDecl | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('an action name', false);
    if (!name) return undefined;
    let params: A.Param[] = [];
    if (this.atP('(')) params = this.params(true);
    else this.unexpected('`(`');
    const body = this.atP('{') ? this.block() : (this.unexpected('`{`'), this.emptyBlock());
    return this.mk<A.ActionDecl>(start, { kind: 'Action', name, params, body });
  }

  private emptyBlock(): A.Block {
    return { kind: 'Block', id: this.ids.next++, span: { start: this.tok.start, end: this.tok.start }, stmts: [] };
  }

  private pageDecl(): A.PageDecl | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('a page id', false);
    if (!name) return undefined;
    let title: A.StringLit | undefined;
    if (this.tok.kind === 'string') title = this.stringLit(this.next());
    let options: A.Arg[] | undefined;
    if (this.atP('(')) {
      const open = this.next();
      const r = this.delimited(')', open, () => this.namedArg('page'), 'page option');
      options = [];
      for (const a of r.items) {
        if (a.kind === 'Arg') options.push(a);
        else if (a.kind === 'PosArg') this.error('WV2020', a.span, 'page options must be named arguments');
        else this.error('WV2020', a.span, 'page options must be named arguments');
      }
    }
    let body: A.PageItem[] = [];
    let dangling: Comment[] = [];
    if (this.atP('{')) {
      const open = this.next();
      const r = this.body(() => this.pageItem(), open, (t) => this.badChild(t));
      body = r.items;
      dangling = r.dangling;
    } else this.unexpected('`{`');
    const n = this.mk<A.PageDecl>(start, { kind: 'Page', name, body });
    if (title) n.title = title;
    if (options) n.options = options;
    if (dangling.length) n.dangling = dangling;
    return n;
  }

  private pageItem(): A.PageItem | undefined {
    if (this.atId('state') && this.peek().kind === 'punct' && this.peek().value === '{') return this.stateBlock();
    if (this.atId('action') && this.peek().kind === 'ident') return this.actionDecl();
    return this.child();
  }

  private componentDecl(): A.ComponentDecl | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('a component name', true);
    if (!name) return undefined;
    let params: A.Param[] | undefined;
    if (this.atP('(')) params = this.params(true);
    let body: A.CompItem[] = [];
    let dangling: Comment[] = [];
    if (this.atP('{')) {
      const open = this.next();
      const r = this.body(() => this.compItem(), open, (t) => this.badChild(t));
      body = r.items;
      dangling = r.dangling;
    } else this.unexpected('`{`');
    const n = this.mk<A.ComponentDecl>(start, { kind: 'Component', name, body });
    if (params) n.params = params;
    if (dangling.length) n.dangling = dangling;
    return n;
  }

  private compItem(): A.CompItem | undefined {
    if (this.atId('event') && this.peek().kind === 'ident') return this.eventDecl();
    return this.pageItem();
  }

  private eventDecl(): A.EventDecl | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('an event name', false);
    if (!name) return undefined;
    let params: A.Param[] = [];
    if (this.atP('(')) params = this.params(false);
    else this.unexpected('`(`');
    return this.mk<A.EventDecl>(start, { kind: 'Event', name, params });
  }

  private fillDecl(topLevel: boolean): A.FillNode | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('a slot name', false);
    if (!name) return undefined;
    if (this.atP('{')) {
      const open = this.next();
      const r = this.body(() => this.child(), open, (t) => this.badChild(t));
      const n = this.mk<A.FillNode>(start, { kind: 'Fill', name, children: r.items });
      if (r.dangling.length) n.dangling = r.dangling;
      return n;
    }
    if (this.atP('=')) {
      const eq = this.next();
      const value = this.expr();
      if (!topLevel) this.error('WV2001', { start: eq.start, end: eq.end }, 'unexpected `=`; data fills are only allowed at the top level');
      return this.mk<A.FillNode>(start, { kind: 'Fill', name, value });
    }
    this.unexpected(topLevel ? '`{` or `=`' : '`{`');
    return this.mk<A.FillNode>(start, { kind: 'Fill', name, children: [] });
  }

  private slotDecl(): A.SlotDecl | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('a slot name', false);
    if (!name) return undefined;
    const n = this.mk<A.SlotDecl>(start, { kind: 'SlotDecl', name });
    if (this.atP(':')) {
      this.next();
      n.type = this.typeExpr();
      if (this.atP('=')) {
        this.next();
        n.default = this.expr();
      }
      n.span = this.span(start);
    }
    return n;
  }

  private templateDecl(): A.TemplateDecl | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('a template name', true);
    if (!name) return undefined;
    let params: A.Param[] | undefined;
    if (this.atP('(')) params = this.params(true);
    let body: (A.TemplateItem | A.ErrorNode)[] = [];
    let dangling: Comment[] = [];
    if (this.atP('{')) {
      const open = this.next();
      const r = this.body(() => this.templateItem(), open, (t) => this.unexpected('a template item', t));
      body = r.items;
      dangling = r.dangling;
    } else this.unexpected('`{`');
    const n = this.mk<A.TemplateDecl>(start, { kind: 'Template', name, body });
    if (params) n.params = params;
    if (dangling.length) n.dangling = dangling;
    return n;
  }

  private templateItem(): A.TemplateItem | undefined {
    const t = this.tok;
    if (t.kind !== 'ident') return undefined;
    const nx = this.peek();
    switch (t.value) {
      case 'slot':
        return this.slotDecl();
      case 'site':
        if (nx.kind === 'punct' && nx.value === '{') return this.siteDecl();
        return undefined;
      case 'type':
        return this.typeDecl();
      case 'const':
        return this.constDecl();
      case 'state':
        if (nx.kind === 'punct' && nx.value === '{') return this.stateBlock();
        return undefined;
      case 'action':
        return this.actionDecl();
      case 'page':
        return this.pageDecl();
      case 'component':
        return this.componentDecl();
    }
    return undefined;
  }

  private designDecl(): A.DesignDecl | undefined {
    const start = this.tok.start;
    this.next();
    const name = this.declName('a design name', true);
    if (!name) return undefined;
    let ext: A.Ident | undefined;
    if (this.atId('extends')) {
      this.next();
      if (this.atId() && !HARD_KEYWORDS.has(this.tok.value)) ext = this.ident(this.next());
      else this.unexpected('a design name');
    }
    let body: (A.CategoryBlock | A.ModeBlock)[] = [];
    let dangling: Comment[] = [];
    if (this.atP('{')) {
      const open = this.next();
      const r = this.body(() => this.designItem(true), open, (t) => this.unexpected('a token category block or `mode`', t));
      body = r.items;
      dangling = r.dangling;
    } else this.unexpected('`{`');
    const n = this.mk<A.DesignDecl>(start, { kind: 'Design', name, body });
    if (ext) n.extends = ext;
    if (dangling.length) n.dangling = dangling;
    return n;
  }

  private designItem(allowMode: boolean): A.CategoryBlock | A.ModeBlock | undefined {
    const t = this.tok;
    if (t.kind !== 'ident') return undefined;
    const nx = this.peek();
    if (allowMode && t.value === 'mode' && nx.kind === 'ident') {
      const start = t.start;
      this.next();
      const name = this.ident(this.next());
      let blocks: A.CategoryBlock[] = [];
      let dangling: Comment[] = [];
      if (this.atP('{')) {
        const open = this.next();
        const r = this.body(() => {
          const b = this.designItem(false);
          return b && b.kind === 'Category' ? b : undefined;
        }, open, (tt) => this.unexpected('a token category block', tt));
        blocks = r.items;
        dangling = r.dangling;
      } else this.unexpected('`{`');
      const n = this.mk<A.ModeBlock>(start, { kind: 'Mode', name, blocks });
      if (dangling.length) n.dangling = dangling;
      return n;
    }
    if (nx.kind === 'punct' && nx.value === '{') {
      const start = t.start;
      const category = this.ident(this.next());
      if (!TOKEN_CATEGORY_NAMES.has(t.value)) {
        this.diags.add('WV4006', this.file, { start: t.start, end: t.end }, `unknown token category \`${t.value}\``);
      }
      const open = this.next();
      const r = this.delimited('}', open, () => this.tokenDef(), 'token definition');
      const n = this.mk<A.CategoryBlock>(start, { kind: 'Category', category, tokens: r.items });
      if (r.dangling.length) n.dangling = r.dangling;
      return n;
    }
    return undefined;
  }

  private tokenDef(): A.TokenDef | undefined {
    const start = this.tok.start;
    if (!this.atId()) {
      this.unexpected('a token name');
      return undefined;
    }
    const name = this.ident(this.next());
    if (!this.expectP(':')) return undefined;
    const value = this.expr();
    return this.mk<A.TokenDef>(start, { kind: 'TokenDef', name, value });
  }

  // ----------------------------------------------------------------------- children

  private badChild(t: Token): void {
    this.error('WV2011', { start: t.start, end: t.end }, 'invalid child; expected an element, `if`, `for`, `slot`, `fill` or a text expression');
  }

  child(): A.Child | undefined {
    this.enter();
    try {
      const t = this.tok;
      if (t.kind === 'ident') {
        if (/^[A-Z]/.test(t.value)) return this.element();
        switch (t.value) {
          case 'if':
            return this.ifChild();
          case 'for':
            return this.forChild();
          case 'slot':
            return this.slotOutlet();
          case 'fill':
            if (this.peek().kind === 'ident') return this.fillDecl(false);
            break;
          case 'else': {
            this.error('WV2010', { start: t.start, end: t.end }, '`else` without a preceding `if` block');
            this.next();
            if (this.atId('if')) return this.ifChild();
            if (this.atP('{')) {
              const open = this.next();
              this.body(() => this.child(), open, (x) => this.badChild(x));
            }
            return this.errorNode(this.span(t.start));
          }
        }
      }
      if (!this.canStartExpr()) return undefined;
      const start = this.tok.start;
      const expr = this.expr();
      return this.mk<A.TextChild>(start, { kind: 'Text', expr });
    } finally {
      this.leave();
    }
  }

  private canStartExpr(): boolean {
    const t = this.tok;
    switch (t.kind) {
      case 'int':
      case 'float':
      case 'dim':
      case 'color':
      case 'string':
      case 'tokref':
      case 'ambient':
        return true;
      case 'ident':
        return !HARD_KEYWORDS.has(t.value) || t.value === 'true' || t.value === 'false' || t.value === 'none';
      case 'punct':
        return t.value === '(' || t.value === '[' || t.value === '{' || t.value === '!' || t.value === '-';
      default:
        return false;
    }
  }

  private element(): A.ElementNode {
    const start = this.tok.start;
    const name = this.ident(this.next());
    const n: A.ElementNode = { kind: 'Element', id: this.ids.next++, span: { start, end: name.span.end }, name };
    if (this.atP('(')) {
      const open = this.next();
      const r = this.delimited(')', open, () => this.namedArg('element'), 'argument');
      n.args = r.items;
      for (const a of r.items) if (a.kind === 'PosArg') this.error('WV2013', a.span, 'elements take named arguments only');
      if (r.dangling.length) n.dangling = r.dangling;
    }
    if (this.atP('{')) {
      const open = this.next();
      const r = this.body(() => this.child(), open, (t) => this.badChild(t));
      n.children = r.items;
      if (r.dangling.length) n.dangling = [...(n.dangling ?? []), ...r.dangling];
    }
    n.span = this.span(start);
    return n;
  }

  private namedArg(where: 'element' | 'page' | 'invoke'): A.ElementArg | undefined {
    const start = this.tok.start;
    const t = this.tok;
    const nx = this.peek();
    if (t.kind === 'ident' && t.value === 'on' && nx.kind === 'ident' && where === 'element') {
      this.next();
      const event = this.ident(this.next());
      if (!this.atP(':')) {
        this.error('WV2018', { start: this.tok.start, end: this.tok.end }, `expected \`:\` after \`on ${event.name}\``);
        return this.mk<A.OnArg>(start, { kind: 'OnArg', event, body: [], braced: false });
      }
      this.next();
      return this.handler(start, event);
    }
    if (t.kind === 'ident' && nx.kind === 'punct' && nx.value === ':') {
      const key = this.ident(this.next());
      this.next(); // :
      if (this.atId('bind')) {
        const b = this.tok;
        this.next();
        if (where !== 'element') this.error('WV2015', { start: b.start, end: b.end }, '`bind` is only allowed as a named argument value');
        const target = this.lvalue();
        return this.mk<A.BindArg>(start, { kind: 'BindArg', key, target });
      }
      const value = this.expr();
      return this.mk<A.Arg>(start, { kind: 'Arg', key, value });
    }
    if (!this.canStartExpr()) {
      this.unexpected('a named argument `name: value`');
      return undefined;
    }
    const value = this.expr();
    return this.mk<A.PosArg>(start, { kind: 'PosArg', value });
  }

  private handler(start: number, event: A.Ident): A.OnArg {
    if (this.atP('{')) {
      const open = this.next();
      const r = this.body(() => this.statement(), open, (t) => this.badStatement(t));
      const n = this.mk<A.OnArg>(start, { kind: 'OnArg', event, body: r.items, braced: true });
      if (r.dangling.length) n.dangling = r.dangling;
      return n;
    }
    if (!this.atId() || (HARD_KEYWORDS.has(this.tok.value) && this.tok.value !== 'if')) {
      this.error('WV2017', { start: this.tok.start, end: this.tok.end }, `expected a statement or \`{ … }\` block after \`on ${event.name}:\``);
      return this.mk<A.OnArg>(start, { kind: 'OnArg', event, body: [], braced: false });
    }
    const s = this.item(() => this.statement());
    return this.mk<A.OnArg>(start, { kind: 'OnArg', event, body: s ? [s] : [], braced: false });
  }

  private ifChild(): A.IfChild {
    const start = this.tok.start;
    const branches: A.IfBranch[] = [];
    let elseBranch: A.ElseBranch | undefined;
    const branch = (bStart: number): void => {
      const cond = this.expr();
      let children: A.Child[] = [];
      let dangling: Comment[] = [];
      if (this.atP('{')) {
        const open = this.next();
        const r = this.body(() => this.child(), open, (t) => this.badChild(t));
        children = r.items;
        dangling = r.dangling;
      } else this.unexpected('`{`');
      const b = this.mk<A.IfBranch>(bStart, { kind: 'IfBranch', cond, children });
      if (dangling.length) b.dangling = dangling;
      branches.push(b);
    };
    this.next(); // if
    branch(start);
    while (this.atId('else')) {
      const eStart = this.tok.start;
      this.next();
      if (this.atId('if')) {
        this.next();
        branch(eStart);
        continue;
      }
      let children: A.Child[] = [];
      let dangling: Comment[] = [];
      if (this.atP('{')) {
        const open = this.next();
        const r = this.body(() => this.child(), open, (t) => this.badChild(t));
        children = r.items;
        dangling = r.dangling;
      } else this.unexpected('`{` or `if`');
      elseBranch = this.mk<A.ElseBranch>(eStart, { kind: 'ElseBranch', children });
      if (dangling.length) elseBranch.dangling = dangling;
      break;
    }
    const n = this.mk<A.IfChild>(start, { kind: 'IfChild', branches });
    if (elseBranch) n.else = elseBranch;
    return n;
  }

  private forChild(): A.ForChild | undefined {
    const start = this.tok.start;
    this.next(); // for
    if (!this.atId() || HARD_KEYWORDS.has(this.tok.value)) {
      this.unexpected('a loop variable');
      return undefined;
    }
    const item = this.ident(this.next());
    if (this.atId('in')) this.next();
    else this.unexpected('`in`');
    const iter = this.expr();
    let key: A.Expr | undefined;
    let index: A.Ident | undefined;
    for (;;) {
      if (this.atId('key')) {
        const kt = this.next();
        if (key) this.error('WV2016', { start: kt.start, end: kt.end }, 'duplicate `key` clause in `for`');
        if (index) this.error('WV2001', { start: kt.start, end: kt.end }, 'unexpected `key`; `key` must come before `index`');
        key = this.expr();
        continue;
      }
      if (this.atId('index')) {
        const it = this.next();
        if (index) this.error('WV2016', { start: it.start, end: it.end }, 'duplicate `index` clause in `for`');
        if (this.atId() && !HARD_KEYWORDS.has(this.tok.value)) index = this.ident(this.next());
        else this.unexpected('an index variable name');
        continue;
      }
      break;
    }
    let children: A.Child[] = [];
    let dangling: Comment[] = [];
    if (this.atP('{')) {
      const open = this.next();
      const r = this.body(() => this.child(), open, (t) => this.badChild(t));
      children = r.items;
      dangling = r.dangling;
    } else this.unexpected('`{`');
    const n = this.mk<A.ForChild>(start, { kind: 'ForChild', item, iter, children });
    if (key) n.key = key;
    if (index) n.index = index;
    if (dangling.length) n.dangling = dangling;
    return n;
  }

  private slotOutlet(): A.SlotOutlet {
    const start = this.tok.start;
    this.next();
    const n: A.SlotOutlet = { kind: 'SlotOutlet', id: this.ids.next++, span: { start, end: this.lastEnd } };
    if (this.atId() && !HARD_KEYWORDS.has(this.tok.value) && !/^[A-Z]/.test(this.tok.value)) n.name = this.ident(this.next());
    if (this.atP('{')) {
      const open = this.next();
      const r = this.body(() => this.child(), open, (t) => this.badChild(t));
      n.fallback = r.items;
      if (r.dangling.length) n.dangling = r.dangling;
    }
    n.span = this.span(start);
    return n;
  }

  // ----------------------------------------------------------------------- statements

  private badStatement(t: Token): void {
    this.unexpected('a statement', t);
  }

  private block(): A.Block {
    const start = this.tok.start;
    const open = this.next();
    const r = this.body(() => this.statement(), open, (t) => this.badStatement(t));
    const n = this.mk<A.Block>(start, { kind: 'Block', stmts: r.items });
    if (r.dangling.length) n.dangling = r.dangling;
    return n;
  }

  statement(): A.Stmt | undefined {
    this.enter();
    try {
      return this.statementInner();
    } finally {
      this.leave();
    }
  }

  private statementInner(): A.Stmt | undefined {
    const t = this.tok;
    if (t.kind !== 'ident') return undefined;
    const start = t.start;
    const nx = this.peek();
    switch (t.value) {
      case 'set': {
        this.next();
        const target = this.lvalue();
        let value: A.Expr;
        if (this.expectP('=')) value = this.expr();
        else value = this.errorNode({ start: this.tok.start, end: this.tok.start });
        return this.mk<A.SetStmt>(start, { kind: 'Set', target, value });
      }
      case 'toggle': {
        this.next();
        return this.mk<A.ToggleStmt>(start, { kind: 'Toggle', target: this.lvalue() });
      }
      case 'append': {
        this.next();
        const value = this.expr();
        if (this.atId('to')) this.next();
        else this.unexpected('`to`');
        return this.mk<A.AppendStmt>(start, { kind: 'Append', value, target: this.lvalue() });
      }
      case 'remove': {
        this.next();
        const n: A.RemoveStmt = { kind: 'Remove', id: this.ids.next++, span: { start, end: start }, target: undefined as unknown as A.LValue };
        if (this.atId('at')) {
          this.next();
          n.at = this.expr();
        } else n.value = this.expr();
        if (this.atId('from')) this.next();
        else this.unexpected('`from`');
        n.target = this.lvalue();
        n.span = this.span(start);
        return n;
      }
      case 'navigate': {
        this.next();
        if (!this.atId() || HARD_KEYWORDS.has(this.tok.value)) {
          this.unexpected('a page id or `next`, `prev`, `first`, `last`');
          return this.errorNode(this.span(start));
        }
        return this.mk<A.NavigateStmt>(start, { kind: 'Navigate', target: this.ident(this.next()) });
      }
      case 'open': {
        this.next();
        return this.mk<A.OpenStmt>(start, { kind: 'Open', url: this.expr() });
      }
      case 'share': {
        this.next();
        const tt = this.tok;
        if (tt.kind === 'ident' && ['site', 'page', 'story', 'url'].includes(tt.value)) {
          const target = this.ident(this.next());
          const n = this.mk<A.ShareStmt>(start, { kind: 'Share', target });
          if (target.name === 'url') {
            n.url = this.expr();
            n.span = this.span(start);
          }
          return n;
        }
        this.unexpected('`site`, `page`, `story` or `url`');
        return this.errorNode(this.span(start));
      }
      case 'copy': {
        this.next();
        return this.mk<A.CopyStmt>(start, { kind: 'Copy', value: this.expr() });
      }
      case 'toast': {
        this.next();
        const message = this.expr();
        const n = this.mk<A.ToastStmt>(start, { kind: 'Toast', message });
        if (this.atId('tone')) {
          this.next();
          if (this.atId() && !HARD_KEYWORDS.has(this.tok.value)) n.tone = this.ident(this.next());
          else this.unexpected('a tone name');
          n.span = this.span(start);
        }
        return n;
      }
      case 'emit': {
        this.next();
        if (!this.atId() || HARD_KEYWORDS.has(this.tok.value)) {
          this.unexpected('an event name');
          return this.errorNode(this.span(start));
        }
        const event = this.ident(this.next());
        const args = this.atP('(') ? this.callArgs() : (this.unexpected('`(`'), []);
        return this.mk<A.EmitStmt>(start, { kind: 'Emit', event, args });
      }
      case 'call': {
        if (nx.kind === 'ident') {
          this.next();
          const action = this.ident(this.next());
          const args = this.atP('(') ? this.callArgs() : (this.unexpected('`(`'), []);
          return this.mk<A.CallStmt>(start, { kind: 'Call', action, args, keyword: true });
        }
        break;
      }
      case 'invoke': {
        this.next();
        const path: A.Ident[] = [];
        if (this.atId()) path.push(this.ident(this.next()));
        else this.unexpected('a platform action name');
        while (this.atP('.')) {
          this.next();
          if (this.atId()) path.push(this.ident(this.next()));
          else {
            this.unexpected('a name');
            break;
          }
        }
        let args: A.Arg[] = [];
        if (this.atP('(')) {
          const open = this.next();
          const r = this.delimited(')', open, () => this.namedArg('invoke'), 'argument');
          for (const a of r.items) {
            if (a.kind === 'Arg') args.push(a);
            else if (a.kind === 'PosArg') this.error('WV2014', a.span, 'platform action arguments must be named (`name: value`)');
          }
        } else this.unexpected('`(`');
        return this.mk<A.InvokeStmt>(start, { kind: 'Invoke', path, args });
      }
      case 'if':
        return this.ifStmt();
      case 'else': {
        this.error('WV2010', { start: t.start, end: t.end }, '`else` without a preceding `if` block');
        this.next();
        if (this.atId('if')) return this.ifStmt();
        if (this.atP('{')) this.block();
        return this.errorNode(this.span(start));
      }
    }
    if (nx.kind === 'punct' && nx.value === '(' && !HARD_KEYWORDS.has(t.value)) {
      const action = this.ident(this.next());
      const args = this.callArgs();
      return this.mk<A.CallStmt>(start, { kind: 'Call', action, args, keyword: false });
    }
    return undefined;
  }

  private ifStmt(): A.IfStmt {
    const start = this.tok.start;
    const branches: A.IfStmtBranch[] = [];
    let elseBlock: A.Block | undefined;
    this.next(); // if
    const branch = (bStart: number): void => {
      const cond = this.expr();
      const body = this.atP('{') ? this.block() : (this.unexpected('`{`'), this.emptyBlock());
      branches.push(this.mk<A.IfStmtBranch>(bStart, { kind: 'IfStmtBranch', cond, body }));
    };
    branch(start);
    while (this.atId('else')) {
      const eStart = this.tok.start;
      this.next();
      if (this.atId('if')) {
        this.next();
        branch(eStart);
        continue;
      }
      elseBlock = this.atP('{') ? this.block() : (this.unexpected('`{` or `if`'), this.emptyBlock());
      break;
    }
    const n = this.mk<A.IfStmt>(start, { kind: 'IfStmt', branches });
    if (elseBlock) n.else = elseBlock;
    return n;
  }

  lvalue(): A.LValue {
    const start = this.tok.start;
    let root: A.Ident;
    if (this.atId() && !HARD_KEYWORDS.has(this.tok.value)) root = this.ident(this.next());
    else {
      this.error('WV2012', { start: this.tok.start, end: this.tok.end }, 'invalid assignment target');
      root = { kind: 'Ident', id: this.ids.next++, span: { start: this.tok.start, end: this.tok.start }, name: '' };
      if (this.canStartExpr()) {
        // consume a parenthesised/other expression for recovery
        this.expr();
      }
    }
    const path: (A.LField | A.LIndex)[] = [];
    for (;;) {
      if (this.atP('.')) {
        const s = this.tok.start;
        this.next();
        if (this.atId()) {
          const key = this.ident(this.next());
          path.push(this.mk<A.LField>(s, { kind: 'LField', key }));
        } else if (this.tok.kind === 'int') {
          const it = this.next();
          const index: A.IntLit = { kind: 'Int', id: this.ids.next++, span: { start: it.start, end: it.end }, value: it.num ?? 0, raw: it.value };
          path.push(this.mk<A.LIndex>(s, { kind: 'LIndex', index }));
        } else {
          this.error('WV2012', { start: this.tok.start, end: this.tok.end }, 'invalid assignment target');
          break;
        }
        continue;
      }
      if (this.atP('[')) {
        const s = this.tok.start;
        this.next();
        const index = this.expr();
        this.expectP(']');
        path.push(this.mk<A.LIndex>(s, { kind: 'LIndex', index }));
        continue;
      }
      if (this.atP('?.') || this.atP('(')) {
        this.error('WV2012', { start: this.tok.start, end: this.tok.end }, 'invalid assignment target');
        this.skip(true);
      }
      break;
    }
    return this.mk<A.LValue>(start, { kind: 'LValue', root, path });
  }

  private callArgs(): A.CallArg[] {
    const open = this.next(); // (
    const r = this.delimited(')', open, () => this.callArg(), 'argument');
    const named = r.items.filter((a) => a.key).length;
    if (named > 0 && named < r.items.length) {
      const first = r.items.find((a) => !a.key) ?? r.items[0]!;
      this.error('WV2014', first.span, 'do not mix positional and named arguments');
    }
    return r.items;
  }

  private callArg(): A.CallArg | undefined {
    const start = this.tok.start;
    if (this.tok.kind === 'ident' && this.peek().kind === 'punct' && this.peek().value === ':') {
      const key = this.ident(this.next());
      this.next();
      if (this.atId('bind')) {
        const b = this.next();
        this.error('WV2015', { start: b.start, end: b.end }, '`bind` is only allowed as a named argument value');
      }
      const value = this.expr();
      return this.mk<A.CallArg>(start, { kind: 'CallArg', key, value });
    }
    if (this.atId('bind')) {
      const b = this.next();
      this.error('WV2015', { start: b.start, end: b.end }, '`bind` is only allowed as a named argument value');
    }
    if (!this.canStartExpr()) {
      this.unexpected('an argument');
      return undefined;
    }
    const value = this.expr();
    return this.mk<A.CallArg>(start, { kind: 'CallArg', value });
  }

  // ----------------------------------------------------------------------- expressions

  expr(): A.Expr {
    this.enter();
    try {
      return this.ternary();
    } finally {
      this.leave();
    }
  }

  private ternary(): A.Expr {
    const start = this.tok.start;
    const cond = this.coalesce();
    if (this.atP('?')) {
      this.next();
      const then = this.expr();
      let els: A.Expr;
      if (this.expectP(':', '`:` of the conditional expression')) els = this.expr();
      else els = this.errorNode({ start: this.tok.start, end: this.tok.start });
      return this.mk<A.TernaryExpr>(start, { kind: 'Ternary', cond, then, else: els });
    }
    return cond;
  }

  private binLeft(ops: readonly string[], sub: () => A.Expr): A.Expr {
    const start = this.tok.start;
    let left = sub();
    while (this.tok.kind === 'punct' && ops.includes(this.tok.value)) {
      const op = this.next().value as A.BinaryOp;
      this.enter();
      try {
        const right = sub();
        left = this.mk<A.BinaryExpr>(start, { kind: 'Binary', op, left, right });
      } finally {
        this.leave();
      }
    }
    return left;
  }

  private coalesce(): A.Expr {
    return this.binLeft(['??'], () => this.or());
  }
  private or(): A.Expr {
    return this.binLeft(['||'], () => this.and());
  }
  private and(): A.Expr {
    return this.binLeft(['&&'], () => this.eq());
  }
  private nonAssoc(ops: readonly string[], sub: () => A.Expr): A.Expr {
    const start = this.tok.start;
    let left = sub();
    let count = 0;
    while (this.tok.kind === 'punct' && ops.includes(this.tok.value)) {
      const opTok = this.next();
      if (count > 0) this.error('WV2009', { start: opTok.start, end: opTok.end }, `\`${opTok.value}\` cannot be chained; add parentheses`);
      count++;
      this.enter();
      try {
        const right = sub();
        left = this.mk<A.BinaryExpr>(start, { kind: 'Binary', op: opTok.value as A.BinaryOp, left, right });
      } finally {
        this.leave();
      }
    }
    return left;
  }
  private eq(): A.Expr {
    return this.nonAssoc(['==', '!='], () => this.rel());
  }
  private rel(): A.Expr {
    return this.nonAssoc(['<', '<=', '>', '>='], () => this.add());
  }
  private add(): A.Expr {
    return this.binLeft(['+', '-'], () => this.mul());
  }
  private mul(): A.Expr {
    return this.binLeft(['*', '/', '%'], () => this.unary());
  }

  private unary(): A.Expr {
    if (this.atP('!') || this.atP('-')) {
      const start = this.tok.start;
      const op = this.next().value as '!' | '-';
      this.enter();
      try {
        const operand = this.unary();
        return this.mk<A.UnaryExpr>(start, { kind: 'Unary', op, operand });
      } finally {
        this.leave();
      }
    }
    return this.postfix();
  }

  private postfix(): A.Expr {
    const start = this.tok.start;
    let e = this.primary();
    let n = 0;
    for (;;) {
      if (this.atP('.') || this.atP('?.')) {
        const optional = this.tok.value === '?.';
        this.next();
        if (this.tok.kind === 'int' && !optional) {
          const it = this.next();
          const index: A.IntLit = { kind: 'Int', id: this.ids.next++, span: { start: it.start, end: it.end }, value: it.num ?? 0, raw: it.value };
          e = this.mk<A.IndexExpr>(start, { kind: 'Index', object: e, index, dotted: true });
        } else if (this.tok.kind === 'ident') {
          const name = this.ident(this.next());
          e = this.mk<A.MemberExpr>(start, { kind: 'Member', object: e, name, optional });
        } else {
          this.unexpected('a member name');
          break;
        }
      } else if (this.atP('[')) {
        this.next();
        const index = this.expr();
        this.expectP(']');
        e = this.mk<A.IndexExpr>(start, { kind: 'Index', object: e, index, dotted: false });
      } else if (this.atP('(')) {
        const args = this.callArgs();
        e = this.mk<A.CallExpr>(start, { kind: 'CallExpr', callee: e, args });
      } else break;
      if (++n % 16 === 0) {
        this.enter();
        this.leave();
      }
    }
    return e;
  }

  private primary(): A.Expr {
    const t = this.tok;
    const start = t.start;
    switch (t.kind) {
      case 'int':
        this.next();
        return this.mk<A.IntLit>(start, { kind: 'Int', value: t.num ?? 0, raw: t.value });
      case 'float':
        this.next();
        return this.mk<A.FloatLit>(start, { kind: 'Float', value: t.num ?? 0, raw: t.value });
      case 'dim':
        this.next();
        return this.mk<A.DimLit>(start, { kind: 'Dim', value: t.num ?? 0, unit: t.unit ?? 'px', raw: t.value });
      case 'color':
        this.next();
        return this.mk<A.ColorLit>(start, { kind: 'Color', hex: t.hex ?? '#00000000', raw: t.value });
      case 'string':
        this.next();
        return this.stringLit(t);
      case 'tokref':
        this.next();
        return this.mk<A.TokenRefExpr>(start, { kind: 'TokenRef', category: t.cat ?? '', name: t.name ?? '' });
      case 'ambient':
        this.next();
        return this.mk<A.AmbientExpr>(start, { kind: 'Ambient', name: t.value as A.AmbientExpr['name'] });
      case 'ident': {
        if (t.value === 'true' || t.value === 'false') {
          this.next();
          return this.mk<A.BoolLit>(start, { kind: 'Bool', value: t.value === 'true' });
        }
        if (t.value === 'none') {
          this.next();
          return this.mk<A.NoneLit>(start, { kind: 'None' });
        }
        if (HARD_KEYWORDS.has(t.value)) {
          this.unexpected('an expression');
          return this.errorNode({ start, end: start });
        }
        if (RESERVED_WORDS.has(t.value)) this.unexpected('an expression');
        this.next();
        return this.mk<A.NameExpr>(start, { kind: 'Name', name: t.value });
      }
      case 'punct':
        if (t.value === '(') {
          this.next();
          const expr = this.expr();
          this.expectP(')');
          return this.mk<A.ParenExpr>(start, { kind: 'Paren', expr });
        }
        if (t.value === '[') {
          const open = this.next();
          const r = this.delimited(']', open, () => this.expr(), 'list item');
          const n = this.mk<A.ListExpr>(start, { kind: 'List', items: r.items });
          if (r.dangling.length) n.dangling = r.dangling;
          return n;
        }
        if (t.value === '{') {
          const open = this.next();
          const r = this.delimited('}', open, () => this.field(), 'record field');
          const n = this.mk<A.RecordExpr>(start, { kind: 'Record', fields: r.items });
          if (r.dangling.length) n.dangling = r.dangling;
          return n;
        }
        break;
    }
    this.unexpected('an expression');
    return this.errorNode({ start, end: start });
  }

  private field(): A.Field | undefined {
    const start = this.tok.start;
    let key: A.Ident | A.StringLit;
    if (this.tok.kind === 'ident') key = this.ident(this.next());
    else if (this.tok.kind === 'string') key = this.stringLit(this.next());
    else {
      this.unexpected('a field name');
      return undefined;
    }
    if (!this.expectP(':')) return undefined;
    const value = this.expr();
    return this.mk<A.Field>(start, { kind: 'Field', key, value });
  }

  stringLit(t: Token): A.StringLit {
    const parts: (A.StrText | A.StrInterp)[] = [];
    for (const p of t.parts ?? []) {
      if (p.kind === 'text') parts.push({ kind: 'StrText', value: p.value, span: { start: p.start, end: p.end } });
      else {
        const sub = new Parser(p.tokens, this.src, this.file, this.diags, this.ids, this.kind, this.opts);
        sub.depth = this.depth;
        sub.sinks.push([]);
        let expr: A.Expr;
        if (sub.atEOF()) expr = this.errorNode({ start: p.start + 1, end: p.start + 1 });
        else {
          expr = sub.expr();
          if (!sub.atEOF()) {
            sub.unexpected('`}` closing the interpolation');
          }
        }
        // comments inside interpolations are attached to the enclosing item
        this.sinkPush(sub.sinks[0] ?? []);
        this.sinkPush(sub.orphanComments);
        parts.push({ kind: 'StrInterp', expr, span: { start: p.start, end: p.end } });
      }
    }
    return { kind: 'String', id: this.ids.next++, span: { start: t.start, end: t.end }, parts };
  }

  // ----------------------------------------------------------------------- types

  typeExpr(): A.TypeExpr {
    this.enter();
    try {
      const start = this.tok.start;
      const first = this.optType();
      if (!this.atP('|')) return first;
      const members = [first];
      while (this.atP('|')) {
        this.next();
        members.push(this.optType());
      }
      return this.mk<A.TypeUnion>(start, { kind: 'TypeUnion', members });
    } finally {
      this.leave();
    }
  }

  private optType(): A.TypeExpr {
    const start = this.tok.start;
    let t = this.primType();
    while (this.atP('?')) {
      this.next();
      t = this.mk<A.TypeOptional>(start, { kind: 'TypeOptional', inner: t });
    }
    return t;
  }

  private primType(): A.TypeExpr {
    const t = this.tok;
    const start = t.start;
    if (t.kind === 'ident' && !HARD_KEYWORDS.has(t.value)) {
      const name = this.ident(this.next());
      if (this.atP('<')) {
        this.next();
        const arg = this.typeExpr();
        this.closeAngle();
        return this.mk<A.TypeName>(start, { kind: 'TypeName', name, arg });
      }
      return this.mk<A.TypeName>(start, { kind: 'TypeName', name });
    }
    if (t.kind === 'ident' && t.value === 'none') {
      const name = this.ident(this.next());
      return this.mk<A.TypeName>(start, { kind: 'TypeName', name });
    }
    if (t.kind === 'string') {
      const value = this.stringLit(this.next());
      return this.mk<A.TypeLiteral>(start, { kind: 'TypeLiteral', value });
    }
    if (this.atP('{')) {
      const open = this.next();
      const r = this.delimited('}', open, () => this.typeField(), 'field type');
      const n = this.mk<A.TypeRecord>(start, { kind: 'TypeRecord', fields: r.items });
      if (r.dangling.length) n.dangling = r.dangling;
      return n;
    }
    if (this.atP('(')) {
      this.next();
      const inner = this.typeExpr();
      this.expectP(')');
      return this.mk<A.TypeParen>(start, { kind: 'TypeParen', inner });
    }
    this.unexpected('a type');
    return this.errorNode({ start, end: start });
  }

  /** `>` closing a type argument; splits `>=` into `>` `=` (L-27). */
  private closeAngle(): void {
    const t = this.tok;
    if (t.kind === 'punct' && t.value === '>') {
      this.next();
      return;
    }
    if (t.kind === 'punct' && t.value === '>=') {
      const eq: Token = { ...t, value: '=', start: t.start + 1, leading: [], trailing: t.trailing };
      this.lastEnd = t.start + 1;
      this.toks = [...this.toks.slice(0, this.i), eq, ...this.toks.slice(this.i + 1)];
      return;
    }
    this.unexpected('`>`');
  }

  private typeField(): A.TypeField | undefined {
    const start = this.tok.start;
    if (this.tok.kind !== 'ident') {
      this.unexpected('a field name');
      return undefined;
    }
    const name = this.ident(this.next());
    let type: A.TypeExpr;
    if (this.expectP(':')) type = this.typeExpr();
    else type = this.errorNode({ start: this.tok.start, end: this.tok.start });
    return this.mk<A.TypeField>(start, { kind: 'TypeField', name, type });
  }

  /** Used by fragment parsers. */
  atEnd(): boolean {
    while (this.atSep()) this.next();
    return this.atEOF();
  }
  currentToken(): Token {
    return this.tok;
  }
  beginFragment(): void {
    this.sinks.push([]);
  }
  endFragment(): Comment[] {
    return this.sinks.pop() ?? [];
  }
}

function declKeyword(d: A.TopDecl): string | undefined {
  switch (d.kind) {
    case 'Site':
      return 'site';
    case 'TypeDecl':
      return 'type';
    case 'Const':
      return 'const';
    case 'State':
      return 'state';
    case 'Action':
      return 'action';
    case 'Page':
      return 'page';
    case 'Component':
      return 'component';
    case 'Fill':
      return 'fill';
    case 'Design':
      return 'design';
    case 'Template':
      return 'template';
    case 'SlotDecl':
      return 'slot';
    default:
      return undefined;
  }
}

function lineCol(src: string, off: number): { line: number; col: number } {
  let line = 1;
  let last = 0;
  for (let i = 0; i < off && i < src.length; i++) {
    const c = src.charCodeAt(i);
    if (c === 10 || (c === 13 && src.charCodeAt(i + 1) !== 10)) {
      line++;
      last = i + 1;
    }
  }
  return { line, col: [...src.slice(last, off)].length + 1 };
}

/** Parse one source file. Never throws. */
export function parse(path: string, source: string, opts: ParseOptions = {}): ParseResult {
  const diags = new DiagnosticBag();
  const kind = opts.fileKind ?? fileKindOf(path) ?? 'wview';
  const lx = new Lexer(source, path, diags).lex();
  const ids = { next: 1 };
  const p = new Parser(lx.tokens, source, path, diags, ids, kind, opts);
  const ast = p.parseFile(path);
  return { ast, diagnostics: diags.items, comments: lx.comments };
}

type FragmentKind = 'expr' | 'children' | 'statements' | 'type';

/** Parse a source fragment (used by the edit API and tests). Ids start at `firstId`. */
export function parseFragment(
  kind: FragmentKind,
  source: string,
  firstId = 1,
  fileKind: A.FileKind = 'wview',
): { nodes: A.AnyNode[]; diagnostics: RawDiagnostic[]; nextId: number } {
  const diags = new DiagnosticBag();
  const lx = new Lexer(source, '<fragment>', diags).lex();
  const ids = { next: firstId };
  const p = new Parser(lx.tokens, source, '<fragment>', diags, ids, fileKind);
  const nodes: A.AnyNode[] = [];
  try {
    p.beginFragment();
    while (!p.atEnd()) {
      const before = p.currentToken();
      let n: A.AnyNode | undefined;
      if (kind === 'expr') n = p.expr();
      else if (kind === 'type') n = p.typeExpr();
      else if (kind === 'children') n = p.child();
      else n = p.statement();
      if (n) nodes.push(n);
      if (p.currentToken() === before) {
        diags.add('WV2001', '<fragment>', { start: before.start, end: before.end }, `unexpected \`${before.value}\``);
        break;
      }
      if (kind === 'expr' || kind === 'type') {
        if (!p.atEnd()) {
          const t = p.currentToken();
          diags.add('WV2001', '<fragment>', { start: t.start, end: t.end }, `unexpected \`${t.value}\` after the expression`);
        }
        break;
      }
    }
    const cs = p.endFragment();
    if (cs.length && nodes[0]) (nodes[0] as A.NodeBase).leading = cs;
  } catch {
    diags.add('WV5003', '<fragment>', { start: 0, end: 0 }, 'nesting deeper than 64');
  }
  return { nodes, diagnostics: diags.items, nextId: ids.next };
}
