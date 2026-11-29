/**
 * Public AST of Webster View (language.md §3). Shared by the compiler, the formatter, Studio's Visual Mode,
 * Code Mode and AI Mode.
 *
 * - Every node has a numeric `id` unique within its file (assigned in parse order; the edit API keeps the ids of
 *   untouched nodes and allocates new ids from `File.nextId`), a `kind` discriminator and a `span`
 *   (UTF-16 offsets `[start, end)` into the source text; synthetic nodes created by the edit API have `span`
 *   `{start: -1, end: -1}` until the result is re-parsed).
 * - Item nodes (declarations, members, children, statements, arguments, list/record items, token definitions) carry
 *   the comments of the source: `leading` (own-line comments before the item), `trailing` (comments after the item on
 *   the same line) and `blankBefore` (a blank line preceded the item). Containers carry `dangling` comments that sit
 *   before their closing delimiter. Comments found inside expressions are attached to the enclosing item as leading
 *   comments. Printing therefore never drops a comment (parse → print is lossless for comments).
 * - Formatting-only flags (`parens`, `braces`, `braced`) record the written form; the formatter canonicalises them.
 */
import type { Comment } from './lexer.js';
import type { Span } from './source.js';

export type { Comment, Span };
export type NodeId = number;

export interface NodeBase {
  id: NodeId;
  span: Span;
  leading?: Comment[];
  trailing?: Comment[];
  blankBefore?: boolean;
  /** A blank line separated the last leading comment from the item. */
  blankAfterLeading?: boolean;
}

export type FileKind = 'wview' | 'wcomp' | 'wdesign' | 'wtemplate';

export interface Ident extends NodeBase {
  kind: 'Ident';
  name: string;
}

// ---------------------------------------------------------------------------
// Files and declarations
// ---------------------------------------------------------------------------

export interface FileNode extends NodeBase {
  kind: 'File';
  fileKind: FileKind;
  path: string;
  header?: Header;
  imports: ImportDecl[];
  decls: TopDecl[];
  /** Comments after the last item of the file. */
  dangling: Comment[];
  /** Next free node id (used by the edit API). */
  nextId: NodeId;
}

export interface Header extends NodeBase {
  kind: 'Header';
  /** Version lexeme, e.g. `1.0`. */
  version: string;
  major: number;
  minor: number;
}

export interface ImportName extends NodeBase {
  kind: 'ImportName';
  name: Ident;
  alias?: Ident;
}

export interface ImportDecl extends NodeBase {
  kind: 'Import';
  form: 'names' | 'design' | 'template';
  names: ImportName[];
  /** For `import design X` / `import template X`. */
  name?: Ident;
  path: StringLit;
  dangling?: Comment[];
}

export type TopDecl =
  | SiteDecl
  | TypeDecl
  | ConstDecl
  | StateBlock
  | ActionDecl
  | PageDecl
  | ComponentDecl
  | FillNode
  | DesignDecl
  | TemplateDecl
  | SlotDecl
  | ErrorNode;

export interface SiteMember extends NodeBase {
  kind: 'SiteMember';
  key: Ident;
  value: Expr;
}

export interface SiteDecl extends NodeBase {
  kind: 'Site';
  members: SiteMember[];
  dangling?: Comment[];
}

export interface TypeDecl extends NodeBase {
  kind: 'TypeDecl';
  name: Ident;
  type: TypeExpr;
}

export interface ConstDecl extends NodeBase {
  kind: 'Const';
  name: Ident;
  type?: TypeExpr;
  value: Expr;
}

export interface StateVar extends NodeBase {
  kind: 'StateVar';
  name: Ident;
  type?: TypeExpr;
  init: Expr;
}

export interface StateBlock extends NodeBase {
  kind: 'State';
  vars: StateVar[];
  dangling?: Comment[];
}

export interface Param extends NodeBase {
  kind: 'Param';
  name: Ident;
  type: TypeExpr;
  default?: Expr;
}

export interface Block extends NodeBase {
  kind: 'Block';
  stmts: Stmt[];
  dangling?: Comment[];
}

export interface ActionDecl extends NodeBase {
  kind: 'Action';
  name: Ident;
  params: Param[];
  body: Block;
}

export type PageItem = StateBlock | ActionDecl | Child;

export interface PageDecl extends NodeBase {
  kind: 'Page';
  name: Ident;
  title?: StringLit;
  /** Page options (`(transition: fade)`); undefined when written without parentheses. */
  options?: Arg[];
  body: PageItem[];
  dangling?: Comment[];
}

export interface EventDecl extends NodeBase {
  kind: 'Event';
  name: Ident;
  params: Param[];
}

export type CompItem = StateBlock | ActionDecl | EventDecl | Child;

export interface ComponentDecl extends NodeBase {
  kind: 'Component';
  name: Ident;
  /** undefined when written without parentheses. */
  params?: Param[];
  body: CompItem[];
  dangling?: Comment[];
}

/** `fill x { … }` (element fill; top level or child) or `fill x = expr` (data fill, top level only). */
export interface FillNode extends NodeBase {
  kind: 'Fill';
  name: Ident;
  children?: Child[];
  value?: Expr;
  dangling?: Comment[];
}

export interface SlotDecl extends NodeBase {
  kind: 'SlotDecl';
  name: Ident;
  type?: TypeExpr;
  default?: Expr;
}

export type TemplateItem = SlotDecl | SiteDecl | TypeDecl | ConstDecl | StateBlock | ActionDecl | PageDecl | ComponentDecl;

export interface TemplateDecl extends NodeBase {
  kind: 'Template';
  name: Ident;
  params?: Param[];
  body: (TemplateItem | ErrorNode)[];
  dangling?: Comment[];
}

export interface TokenDef extends NodeBase {
  kind: 'TokenDef';
  name: Ident;
  value: Expr;
}

export interface CategoryBlock extends NodeBase {
  kind: 'Category';
  category: Ident;
  tokens: TokenDef[];
  dangling?: Comment[];
}

export interface ModeBlock extends NodeBase {
  kind: 'Mode';
  name: Ident;
  blocks: CategoryBlock[];
  dangling?: Comment[];
}

export interface DesignDecl extends NodeBase {
  kind: 'Design';
  name: Ident;
  extends?: Ident;
  body: (CategoryBlock | ModeBlock)[];
  dangling?: Comment[];
}

export interface ErrorNode extends NodeBase {
  kind: 'Error';
  /** Source text that could not be parsed (kept so that printing is lossless). */
  text: string;
}

// ---------------------------------------------------------------------------
// Children and arguments
// ---------------------------------------------------------------------------

export type Child = ElementNode | IfChild | ForChild | SlotOutlet | FillNode | TextChild | ErrorNode;

/** Named argument `key: expr`. */
export interface Arg extends NodeBase {
  kind: 'Arg';
  key: Ident;
  value: Expr;
}

/** `key: bind lvalue`. */
export interface BindArg extends NodeBase {
  kind: 'BindArg';
  key: Ident;
  target: LValue;
}

/** `on event: handler`. */
export interface OnArg extends NodeBase {
  kind: 'OnArg';
  event: Ident;
  body: Stmt[];
  /** True when written as a `{ … }` block. */
  braced: boolean;
  dangling?: Comment[];
}

/** A positional argument where named arguments are required (kept for error recovery; reported as WV2013). */
export interface PosArg extends NodeBase {
  kind: 'PosArg';
  value: Expr;
}

export type ElementArg = Arg | BindArg | OnArg | PosArg;

export interface ElementNode extends NodeBase {
  kind: 'Element';
  name: Ident;
  /** undefined when written without parentheses. */
  args?: ElementArg[];
  /** undefined when written without braces. */
  children?: Child[];
  dangling?: Comment[];
}

export interface IfBranch extends NodeBase {
  kind: 'IfBranch';
  cond: Expr;
  children: Child[];
  dangling?: Comment[];
}

export interface ElseBranch extends NodeBase {
  kind: 'ElseBranch';
  children: Child[];
  dangling?: Comment[];
}

export interface IfChild extends NodeBase {
  kind: 'IfChild';
  branches: IfBranch[];
  else?: ElseBranch;
}

export interface ForChild extends NodeBase {
  kind: 'ForChild';
  item: Ident;
  iter: Expr;
  key?: Expr;
  index?: Ident;
  children: Child[];
  dangling?: Comment[];
}

export interface SlotOutlet extends NodeBase {
  kind: 'SlotOutlet';
  name?: Ident;
  fallback?: Child[];
  dangling?: Comment[];
}

export interface TextChild extends NodeBase {
  kind: 'Text';
  expr: Expr;
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

export interface LField extends NodeBase {
  kind: 'LField';
  key: Ident;
}
export interface LIndex extends NodeBase {
  kind: 'LIndex';
  index: Expr;
}
export interface LValue extends NodeBase {
  kind: 'LValue';
  root: Ident;
  path: (LField | LIndex)[];
}

/** Call argument: positional (`key` undefined) or named. */
export interface CallArg extends NodeBase {
  kind: 'CallArg';
  key?: Ident;
  value: Expr;
}

export interface SetStmt extends NodeBase {
  kind: 'Set';
  target: LValue;
  value: Expr;
}
export interface ToggleStmt extends NodeBase {
  kind: 'Toggle';
  target: LValue;
}
export interface AppendStmt extends NodeBase {
  kind: 'Append';
  value: Expr;
  target: LValue;
}
export interface RemoveStmt extends NodeBase {
  kind: 'Remove';
  value?: Expr;
  at?: Expr;
  target: LValue;
}
export interface NavigateStmt extends NodeBase {
  kind: 'Navigate';
  target: Ident;
}
export interface OpenStmt extends NodeBase {
  kind: 'Open';
  url: Expr;
}
export interface ShareStmt extends NodeBase {
  kind: 'Share';
  target: Ident;
  url?: Expr;
}
export interface CopyStmt extends NodeBase {
  kind: 'Copy';
  value: Expr;
}
export interface ToastStmt extends NodeBase {
  kind: 'Toast';
  message: Expr;
  tone?: Ident;
}
export interface EmitStmt extends NodeBase {
  kind: 'Emit';
  event: Ident;
  args: CallArg[];
}
export interface CallStmt extends NodeBase {
  kind: 'Call';
  action: Ident;
  args: CallArg[];
  /** Written with the `call` keyword. */
  keyword: boolean;
}
export interface InvokeStmt extends NodeBase {
  kind: 'Invoke';
  /** Path segments, e.g. `webster`, `cart`, `add`. */
  path: Ident[];
  args: Arg[];
}
export interface IfStmtBranch extends NodeBase {
  kind: 'IfStmtBranch';
  cond: Expr;
  body: Block;
}
export interface IfStmt extends NodeBase {
  kind: 'IfStmt';
  branches: IfStmtBranch[];
  else?: Block;
}

export type Stmt =
  | SetStmt
  | ToggleStmt
  | AppendStmt
  | RemoveStmt
  | NavigateStmt
  | OpenStmt
  | ShareStmt
  | CopyStmt
  | ToastStmt
  | EmitStmt
  | CallStmt
  | InvokeStmt
  | IfStmt
  | ErrorNode;

// ---------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------

export interface IntLit extends NodeBase {
  kind: 'Int';
  value: number;
  raw: string;
}
export interface FloatLit extends NodeBase {
  kind: 'Float';
  value: number;
  raw: string;
}
export type DimensionUnit = 'px' | '%' | 'vw' | 'vh' | 'svh' | 'fr' | 'em' | 'ms' | 's' | 'deg';
/** Dimension, duration or angle literal. `value` is normalised (ms for durations, degrees for angles). */
export interface DimLit extends NodeBase {
  kind: 'Dim';
  value: number;
  unit: DimensionUnit;
  raw: string;
}
export interface ColorLit extends NodeBase {
  kind: 'Color';
  /** `#RRGGBBAA` uppercase. */
  hex: string;
  raw: string;
}
export interface StrText {
  kind: 'StrText';
  value: string;
  span: Span;
}
export interface StrInterp {
  kind: 'StrInterp';
  expr: Expr;
  span: Span;
}
export interface StringLit extends NodeBase {
  kind: 'String';
  parts: (StrText | StrInterp)[];
}
export interface BoolLit extends NodeBase {
  kind: 'Bool';
  value: boolean;
}
export interface NoneLit extends NodeBase {
  kind: 'None';
}
export interface NameExpr extends NodeBase {
  kind: 'Name';
  name: string;
}
export interface TokenRefExpr extends NodeBase {
  kind: 'TokenRef';
  category: string;
  name: string;
}
export interface AmbientExpr extends NodeBase {
  kind: 'Ambient';
  name: 'event' | 'result' | 'viewer' | 'site';
}
export interface ParenExpr extends NodeBase {
  kind: 'Paren';
  expr: Expr;
}
export interface ListExpr extends NodeBase {
  kind: 'List';
  items: Expr[];
  dangling?: Comment[];
}
export interface Field extends NodeBase {
  kind: 'Field';
  key: Ident | StringLit;
  value: Expr;
}
export interface RecordExpr extends NodeBase {
  kind: 'Record';
  fields: Field[];
  dangling?: Comment[];
}
export interface UnaryExpr extends NodeBase {
  kind: 'Unary';
  op: '!' | '-';
  operand: Expr;
}
export type BinaryOp = '+' | '-' | '*' | '/' | '%' | '==' | '!=' | '<' | '<=' | '>' | '>=' | '&&' | '||' | '??';
export interface BinaryExpr extends NodeBase {
  kind: 'Binary';
  op: BinaryOp;
  left: Expr;
  right: Expr;
}
export interface TernaryExpr extends NodeBase {
  kind: 'Ternary';
  cond: Expr;
  then: Expr;
  else: Expr;
}
export interface MemberExpr extends NodeBase {
  kind: 'Member';
  object: Expr;
  name: Ident;
  optional: boolean;
}
export interface IndexExpr extends NodeBase {
  kind: 'Index';
  object: Expr;
  index: Expr;
  /** Written as `x.N` (G-19). */
  dotted: boolean;
}
export interface CallExpr extends NodeBase {
  kind: 'CallExpr';
  callee: Expr;
  args: CallArg[];
}

export type Expr =
  | IntLit
  | FloatLit
  | DimLit
  | ColorLit
  | StringLit
  | BoolLit
  | NoneLit
  | NameExpr
  | TokenRefExpr
  | AmbientExpr
  | ParenExpr
  | ListExpr
  | RecordExpr
  | UnaryExpr
  | BinaryExpr
  | TernaryExpr
  | MemberExpr
  | IndexExpr
  | CallExpr
  | ErrorNode;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TypeName extends NodeBase {
  kind: 'TypeName';
  name: Ident;
  arg?: TypeExpr;
}
export interface TypeOptional extends NodeBase {
  kind: 'TypeOptional';
  inner: TypeExpr;
}
export interface TypeUnion extends NodeBase {
  kind: 'TypeUnion';
  members: TypeExpr[];
}
export interface TypeLiteral extends NodeBase {
  kind: 'TypeLiteral';
  value: StringLit;
}
export interface TypeField extends NodeBase {
  kind: 'TypeField';
  name: Ident;
  type: TypeExpr;
}
export interface TypeRecord extends NodeBase {
  kind: 'TypeRecord';
  fields: TypeField[];
  dangling?: Comment[];
}
export interface TypeParen extends NodeBase {
  kind: 'TypeParen';
  inner: TypeExpr;
}
export type TypeExpr = TypeName | TypeOptional | TypeUnion | TypeLiteral | TypeRecord | TypeParen | ErrorNode;

export type AnyNode =
  | FileNode
  | Header
  | ImportDecl
  | ImportName
  | Ident
  | TopDecl
  | SiteMember
  | StateVar
  | Param
  | Block
  | EventDecl
  | TokenDef
  | CategoryBlock
  | ModeBlock
  | Child
  | ElementArg
  | IfBranch
  | ElseBranch
  | LValue
  | LField
  | LIndex
  | CallArg
  | Stmt
  | IfStmtBranch
  | Expr
  | Field
  | TypeExpr
  | TypeField;

/** Names of the properties of a node that hold child nodes, in source order. */
const CHILD_KEYS: Record<string, readonly string[]> = {
  File: ['header', 'imports', 'decls'],
  Header: [],
  Import: ['names', 'name', 'path'],
  ImportName: ['name', 'alias'],
  Ident: [],
  Site: ['members'],
  SiteMember: ['key', 'value'],
  TypeDecl: ['name', 'type'],
  Const: ['name', 'type', 'value'],
  State: ['vars'],
  StateVar: ['name', 'type', 'init'],
  Param: ['name', 'type', 'default'],
  Block: ['stmts'],
  Action: ['name', 'params', 'body'],
  Page: ['name', 'title', 'options', 'body'],
  Event: ['name', 'params'],
  Component: ['name', 'params', 'body'],
  Fill: ['name', 'children', 'value'],
  SlotDecl: ['name', 'type', 'default'],
  Template: ['name', 'params', 'body'],
  TokenDef: ['name', 'value'],
  Category: ['category', 'tokens'],
  Mode: ['name', 'blocks'],
  Design: ['name', 'extends', 'body'],
  Error: [],
  Arg: ['key', 'value'],
  BindArg: ['key', 'target'],
  OnArg: ['event', 'body'],
  PosArg: ['value'],
  Element: ['name', 'args', 'children'],
  IfBranch: ['cond', 'children'],
  ElseBranch: ['children'],
  IfChild: ['branches', 'else'],
  ForChild: ['item', 'iter', 'key', 'index', 'children'],
  SlotOutlet: ['name', 'fallback'],
  Text: ['expr'],
  LField: ['key'],
  LIndex: ['index'],
  LValue: ['root', 'path'],
  CallArg: ['key', 'value'],
  Set: ['target', 'value'],
  Toggle: ['target'],
  Append: ['value', 'target'],
  Remove: ['value', 'at', 'target'],
  Navigate: ['target'],
  Open: ['url'],
  Share: ['target', 'url'],
  Copy: ['value'],
  Toast: ['message', 'tone'],
  Emit: ['event', 'args'],
  Call: ['action', 'args'],
  Invoke: ['path', 'args'],
  IfStmtBranch: ['cond', 'body'],
  IfStmt: ['branches', 'else'],
  Int: [],
  Float: [],
  Dim: [],
  Color: [],
  String: ['parts'],
  Bool: [],
  None: [],
  Name: [],
  TokenRef: [],
  Ambient: [],
  Paren: ['expr'],
  List: ['items'],
  Field: ['key', 'value'],
  Record: ['fields'],
  Unary: ['operand'],
  Binary: ['left', 'right'],
  Ternary: ['cond', 'then', 'else'],
  Member: ['object', 'name'],
  Index: ['object', 'index'],
  CallExpr: ['callee', 'args'],
  TypeName: ['name', 'arg'],
  TypeOptional: ['inner'],
  TypeUnion: ['members'],
  TypeLiteral: ['value'],
  TypeField: ['name', 'type'],
  TypeRecord: ['fields'],
  TypeParen: ['inner'],
};

function isNode(v: unknown): v is AnyNode {
  return typeof v === 'object' && v !== null && typeof (v as { id?: unknown }).id === 'number' && typeof (v as { kind?: unknown }).kind === 'string';
}

/** Direct child nodes of a node in source order (string interpolation expressions included). */
export function childNodes(n: AnyNode): AnyNode[] {
  const out: AnyNode[] = [];
  if (n.kind === 'String') {
    for (const p of n.parts) if (p.kind === 'StrInterp') out.push(p.expr);
    return out;
  }
  const keys = CHILD_KEYS[n.kind] ?? [];
  const rec = n as unknown as Record<string, unknown>;
  for (const k of keys) {
    const v = rec[k];
    if (Array.isArray(v)) {
      for (const x of v) if (isNode(x)) out.push(x);
    } else if (isNode(v)) out.push(v);
  }
  return out;
}

/** Depth-first pre-order walk. Return `false` from the visitor to skip a node's children. */
export function walk(n: AnyNode, visit: (node: AnyNode, parent: AnyNode | undefined) => boolean | void, parent?: AnyNode): void {
  if (visit(n, parent) === false) return;
  for (const c of childNodes(n)) walk(c, visit, n);
}

/** Child property names (exported for the edit API). */
export function childKeys(kind: string): readonly string[] {
  return CHILD_KEYS[kind] ?? [];
}
