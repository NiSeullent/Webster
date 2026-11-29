/**
 * Canonical printer (language.md §16, ADR-0106/0109). `print(ast)` renders any AST (parsed or edited) in canonical
 * form; `format(source)` = parse + print, idempotent. Comments attached to nodes are always printed.
 */
import { isSystemComponent } from '@webster/components';
import type * as A from './ast.js';
import { finalizeDiagnostics } from './diagnostics.js';
import { group, hardline, hasHardBreak, ifBreak, indent, join, line, lineSuffix, render, renderFlat, softline, breakParent, type Doc } from './doc.js';
import type { Comment } from './lexer.js';
import { parse, type ParseOptions } from './parser.js';
import { LineMap } from './source.js';
import type { Diagnostic } from '@webster/wir';

export interface PrintOptions {
  /** Maximum line width (default 80, F-4). */
  width?: number;
}

const WIDTH = 80;

function commentDoc(c: Comment): Doc {
  return c.text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '');
}

/** Leading comments (own lines) + the item. */
function withComments(n: A.NodeBase, d: Doc): Doc {
  const parts: Doc[] = [];
  const lead = n.leading ?? [];
  lead.forEach((c, i) => {
    if (i > 0 && c.nlBefore >= 2) parts.push(hardline);
    parts.push(commentDoc(c), hardline);
  });
  if (lead.length && n.blankAfterLeading) parts.push(hardline);
  parts.push(d);
  for (const c of n.trailing ?? []) {
    if (c.kind === 'block' && !/[\r\n]/.test(c.text)) {
      // single-line block comments stay inline, directly after the item (before any separator)
      parts.push(' ', commentDoc(c));
      continue;
    }
    parts.push(lineSuffix(['  ', commentDoc(c)]), breakParent);
  }
  return parts;
}

function danglingDoc(cs: Comment[] | undefined): Doc[] {
  const out: Doc[] = [];
  (cs ?? []).forEach((c, i) => {
    if (i > 0 && c.nlBefore >= 2) out.push(hardline);
    out.push(hardline, commentDoc(c));
  });
  return out;
}

/** Block of items one per line with blank-line preservation (at most one). */
function bodyLines(items: A.NodeBase[], printItem: (n: A.NodeBase) => Doc, dangling?: Comment[], blankBetween = false): Doc {
  const parts: Doc[] = [];
  items.forEach((it, i) => {
    if (i > 0) {
      parts.push(hardline);
      if (blankBetween || it.blankBefore) parts.push(hardline);
    }
    parts.push(withComments(it, printItem(it)));
  });
  const dg = dangling ?? [];
  dg.forEach((c, i) => {
    if (parts.length) parts.push(hardline);
    if ((parts.length > 1 || i > 0) && c.nlBefore >= 2) parts.push(hardline);
    parts.push(commentDoc(c));
  });
  return parts;
}

/** `{` items `}` on separate lines (or `{}`). */
function braced(items: A.NodeBase[], printItem: (n: A.NodeBase) => Doc, dangling?: Comment[]): Doc {
  if (!items.length && !(dangling ?? []).length) return '{}';
  return ['{', indent([hardline, bodyLines(items, printItem, dangling)]), hardline, '}'];
}

/** F-4 delimited list: flat when it fits, else one per line with a trailing comma. */
function delimitedDoc(open: string, close: string, items: Doc[], spaced: boolean, dangling?: Comment[]): Doc {
  if (!items.length && !(dangling ?? []).length) return open + close;
  const sep = spaced ? line : softline;
  const dg = danglingDoc(dangling);
  if (!items.length) return [open, indent(dg), hardline, close];
  return group([open, indent([sep, join([',', line], items), ifBreak(','), ...dg]), dg.length ? hardline : sep, close]);
}

/** F-5 member blocks: one member per line without commas, or inline when one member fits. */
function memberBlock(prefix: Doc, members: A.NodeBase[], printItem: (n: A.NodeBase) => Doc, dangling?: Comment[]): Doc {
  if (!members.length && !(dangling ?? []).length) return [prefix, '{}'];
  const one = members.length === 1 && !(dangling ?? []).length;
  if (one) {
    const m = members[0]!;
    const d = withComments(m, printItem(m));
    if (!hasHardBreak(d) && !(m.leading ?? []).length) return group([prefix, '{', indent([line, d]), line, '}']);
  }
  return [prefix, '{', indent([hardline, bodyLines(members, printItem, dangling)]), hardline, '}'];
}

export function escapeString(s: string): string {
  let out = '';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    switch (ch) {
      case '"':
        out += '\\"';
        continue;
      case '\\':
        out += '\\\\';
        continue;
      case '\n':
        out += '\\n';
        continue;
      case '\t':
        out += '\\t';
        continue;
      case '{':
        out += '\\{';
        continue;
      case '}':
        out += '\\}';
        continue;
    }
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) {
      out += `\\u{${cp.toString(16).toUpperCase()}}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function printColor(n: A.ColorLit): string {
  return n.raw.toUpperCase();
}

export class Printer {
  constructor(private readonly fileKind: A.FileKind) {}

  file(f: A.FileNode): Doc {
    const parts: Doc[] = [];
    if (f.header) parts.push(withComments(f.header, ['webster ', f.header.version]));
    const imports = sortImports(f.imports);
    if (imports.length) {
      if (parts.length) parts.push(hardline, hardline);
      parts.push(bodyLines(imports, (n) => this.importDecl(n as A.ImportDecl)));
    }
    if (f.decls.length) {
      if (parts.length) parts.push(hardline, hardline);
      parts.push(bodyLines(f.decls, (n) => this.topDecl(n as A.TopDecl), undefined, true));
    }
    const dg = f.dangling;
    dg.forEach((c, i) => {
      if (parts.length) parts.push(hardline);
      if (parts.length > 1 && (i === 0 || c.nlBefore >= 2)) parts.push(hardline);
      parts.push(commentDoc(c));
    });
    parts.push(hardline);
    return parts;
  }

  importDecl(n: A.ImportDecl): Doc {
    const path = this.expr(n.path);
    if (n.form === 'names') {
      const names = n.names.map((x) => withComments(x, x.alias ? [x.name.name, ' as ', x.alias.name] : x.name.name));
      return ['import ', delimitedDoc('{', '}', names, true, n.dangling), ' from ', path];
    }
    return ['import ', n.form, ' ', n.name?.name ?? '', ' from ', path];
  }

  topDecl(d: A.TopDecl): Doc {
    switch (d.kind) {
      case 'Site':
        return memberBlock('site ', d.members, (m) => this.siteMember(m as A.SiteMember), d.dangling);
      case 'TypeDecl':
        return ['type ', d.name.name, ' = ', this.type(d.type)];
      case 'Const':
        return ['const ', d.name.name, d.type ? [': ', this.type(d.type)] : '', ' = ', this.expr(d.value)];
      case 'State':
        return this.stateBlock(d);
      case 'Action':
        return this.action(d);
      case 'Page':
        return this.page(d);
      case 'Component':
        return this.component(d);
      case 'Fill':
        return this.fill(d);
      case 'Design':
        return this.design(d);
      case 'Template':
        return this.template(d);
      case 'SlotDecl':
        return this.slotDecl(d);
      case 'Error':
        return d.text;
    }
  }

  siteMember(m: A.SiteMember): Doc {
    return [m.key.name, ': ', this.expr(m.value)];
  }

  stateBlock(s: A.StateBlock): Doc {
    return memberBlock('state ', s.vars, (v) => this.stateVar(v as A.StateVar), s.dangling);
  }

  stateVar(v: A.StateVar): Doc {
    return [v.name.name, v.type ? [': ', this.type(v.type)] : '', ' = ', this.expr(v.init)];
  }

  params(ps: A.Param[]): Doc {
    return delimitedDoc(
      '(',
      ')',
      ps.map((p) => withComments(p, this.param(p))),
      false,
    );
  }

  param(p: A.Param): Doc {
    return [p.name.name, ': ', this.type(p.type), p.default ? [' = ', this.expr(p.default)] : ''];
  }

  action(a: A.ActionDecl): Doc {
    return ['action ', a.name.name, this.params(a.params), ' ', this.block(a.body)];
  }

  block(b: A.Block): Doc {
    return this.stmtBlock(b.stmts, b.dangling);
  }

  /** F-7: a block with one statement that fits is printed inline. */
  stmtBlock(stmts: A.Stmt[], dangling?: Comment[]): Doc {
    if (!stmts.length && !(dangling ?? []).length) return '{}';
    if (stmts.length === 1 && !(dangling ?? []).length) {
      const s = stmts[0]!;
      const d = withComments(s, this.stmt(s));
      if (!hasHardBreak(d) && !(s.leading ?? []).length) {
        return group(ifBreak(['{', indent([hardline, d]), hardline, '}'], ['{ ', d, ' }']));
      }
    }
    return braced(stmts, (s) => this.stmt(s as A.Stmt), dangling);
  }

  page(p: A.PageDecl): Doc {
    const head: Doc[] = ['page ', p.name.name];
    if (p.title) head.push(' ', this.expr(p.title));
    if (p.options && p.options.length) head.push(' ', this.args(p.options));
    return [head, ' ', braced(p.body, (n) => this.pageItem(n as A.PageItem), p.dangling)];
  }

  pageItem(n: A.PageItem | A.EventDecl): Doc {
    switch (n.kind) {
      case 'State':
        return this.stateBlock(n);
      case 'Action':
        return this.action(n);
      case 'Event':
        return ['event ', n.name.name, this.params(n.params)];
      default:
        return this.child(n);
    }
  }

  component(c: A.ComponentDecl): Doc {
    return ['component ', c.name.name, c.params && c.params.length ? this.params(c.params) : '', ' ', braced(c.body, (n) => this.pageItem(n as A.CompItem), c.dangling)];
  }

  fill(f: A.FillNode): Doc {
    if (f.value) return ['fill ', f.name.name, ' = ', this.expr(f.value)];
    return ['fill ', f.name.name, ' ', braced(f.children ?? [], (n) => this.child(n as A.Child), f.dangling)];
  }

  slotDecl(s: A.SlotDecl): Doc {
    return ['slot ', s.name.name, s.type ? [': ', this.type(s.type), s.default ? [' = ', this.expr(s.default)] : ''] : ''];
  }

  template(t: A.TemplateDecl): Doc {
    return [
      'template ',
      t.name.name,
      t.params && t.params.length ? this.params(t.params) : '',
      ' ',
      braced(t.body, (n) => this.templateItem(n as A.TemplateItem | A.ErrorNode), t.dangling),
    ];
  }

  templateItem(n: A.TemplateItem | A.ErrorNode): Doc {
    if (n.kind === 'SlotDecl') return this.slotDecl(n);
    return this.topDecl(n);
  }

  design(d: A.DesignDecl): Doc {
    return [
      'design ',
      d.name.name,
      d.extends ? [' extends ', d.extends.name] : '',
      ' ',
      braced(d.body, (n) => ((n as A.ModeBlock | A.CategoryBlock).kind === 'Mode' ? this.mode(n as A.ModeBlock) : this.category(n as A.CategoryBlock)), d.dangling),
    ];
  }

  mode(m: A.ModeBlock): Doc {
    return ['mode ', m.name.name, ' ', braced(m.blocks, (n) => this.category(n as A.CategoryBlock), m.dangling)];
  }

  category(c: A.CategoryBlock): Doc {
    return memberBlock([c.category.name, ' '], c.tokens, (t) => [(t as A.TokenDef).name.name, ': ', this.expr((t as A.TokenDef).value)], c.dangling);
  }

  // ----------------------------------------------------------------------- children

  child(c: A.Child): Doc {
    switch (c.kind) {
      case 'Element':
        return this.element(c);
      case 'IfChild':
        return this.ifChild(c);
      case 'ForChild': {
        const head: Doc[] = ['for ', c.item.name, ' in ', this.expr(c.iter)];
        if (c.key) head.push(' key ', this.expr(c.key));
        if (c.index) head.push(' index ', c.index.name);
        return [head, ' ', braced(c.children, (n) => this.child(n as A.Child), c.dangling)];
      }
      case 'SlotOutlet': {
        const head: Doc = c.name ? ['slot ', c.name.name] : 'slot';
        if (c.fallback && (c.fallback.length || (c.dangling ?? []).length)) return [head, ' ', braced(c.fallback, (n) => this.child(n as A.Child), c.dangling)];
        return head;
      }
      case 'Fill':
        return this.fill(c);
      case 'Text':
        return this.expr(c.expr);
      case 'Error':
        return c.text;
    }
  }

  args(args: A.ElementArg[], dangling?: Comment[]): Doc {
    return delimitedDoc(
      '(',
      ')',
      args.map((a) => withComments(a, this.arg(a))),
      false,
      dangling,
    );
  }

  arg(a: A.ElementArg): Doc {
    switch (a.kind) {
      case 'Arg':
        return [a.key.name, ': ', this.expr(a.value)];
      case 'BindArg':
        return [a.key.name, ': bind ', this.lvalue(a.target)];
      case 'PosArg':
        return this.expr(a.value);
      case 'OnArg': {
        const head = ['on ', a.event.name, ': '];
        if (a.body.length === 1 && !(a.dangling ?? []).length) {
          const s = a.body[0]!;
          const d = withComments(s, this.stmt(s));
          if (!hasHardBreak(d) && !(s.leading ?? []).length) return group([head, ifBreak(['{', indent([hardline, d]), hardline, '}'], d)]);
        }
        if (!a.body.length && !(a.dangling ?? []).length) return [head, '{}'];
        return [head, braced(a.body, (s) => this.stmt(s as A.Stmt), a.dangling)];
      }
    }
  }

  element(e: A.ElementNode): Doc {
    const name = e.name.name;
    const args = e.args ?? [];
    const kids = e.children ?? [];
    const argDanglingOnly = !args.length && (e.dangling ?? []).length && !kids.length;
    const parts: Doc[] = [name];
    if (args.length || argDanglingOnly) parts.push(this.args(args, argDanglingOnly ? e.dangling : undefined));
    else if (!kids.length && !isSystemComponent(name)) parts.push('()');
    if (kids.length || (!argDanglingOnly && (e.dangling ?? []).length)) {
      const dangling = argDanglingOnly ? undefined : e.dangling;
      if (kids.length === 1 && kids[0]!.kind === 'Text' && !(dangling ?? []).length) {
        const k = kids[0]!;
        const d = withComments(k, this.child(k));
        if (!hasHardBreak(d) && !(k.leading ?? []).length) {
          parts.push(' ', group(['{', indent([line, d]), line, '}']));
          return parts;
        }
      }
      parts.push(' ', braced(kids, (n) => this.child(n as A.Child), dangling));
    }
    return parts;
  }

  ifChild(c: A.IfChild): Doc {
    if (c.branches.length === 1 && !c.else) {
      const b = c.branches[0]!;
      if (b.children.length === 1 && !(b.dangling ?? []).length) {
        const k = b.children[0]!;
        const d = withComments(k, this.child(k));
        if (!hasHardBreak(d) && !(k.leading ?? []).length) {
          return group(['if ', this.expr(b.cond), ' {', indent([line, d]), line, '}']);
        }
      }
    }
    const parts: Doc[] = [];
    c.branches.forEach((b, i) => {
      if (i > 0) parts.push(' else ');
      parts.push('if ', this.expr(b.cond), ' ', braced(b.children, (n) => this.child(n as A.Child), b.dangling));
    });
    if (c.else) parts.push(' else ', braced(c.else.children, (n) => this.child(n as A.Child), c.else.dangling));
    return parts;
  }

  // ----------------------------------------------------------------------- statements

  lvalue(l: A.LValue): Doc {
    const parts: Doc[] = [l.root.name];
    for (const p of l.path) {
      if (p.kind === 'LField') parts.push('.', p.key.name);
      else parts.push('[', this.expr(p.index), ']');
    }
    return parts;
  }

  callArgs(args: A.CallArg[]): Doc {
    return delimitedDoc(
      '(',
      ')',
      args.map((a) => withComments(a, a.key ? [a.key.name, ': ', this.expr(a.value)] : this.expr(a.value))),
      false,
    );
  }

  stmt(s: A.Stmt): Doc {
    switch (s.kind) {
      case 'Set':
        return ['set ', this.lvalue(s.target), ' = ', this.expr(s.value)];
      case 'Toggle':
        return ['toggle ', this.lvalue(s.target)];
      case 'Append':
        return ['append ', this.expr(s.value), ' to ', this.lvalue(s.target)];
      case 'Remove':
        return ['remove ', s.at ? ['at ', this.expr(s.at)] : s.value ? this.expr(s.value) : '', ' from ', this.lvalue(s.target)];
      case 'Navigate':
        return ['navigate ', s.target.name];
      case 'Open':
        return ['open ', this.expr(s.url)];
      case 'Share':
        return ['share ', s.target.name, s.url ? [' ', this.expr(s.url)] : ''];
      case 'Copy':
        return ['copy ', this.expr(s.value)];
      case 'Toast':
        return ['toast ', this.expr(s.message), s.tone ? [' tone ', s.tone.name] : ''];
      case 'Emit':
        return ['emit ', s.event.name, this.callArgs(s.args)];
      case 'Call':
        return [s.keyword ? 'call ' : '', s.action.name, this.callArgs(s.args)];
      case 'Invoke':
        return [
          'invoke ',
          s.path.map((p) => p.name).join('.'),
          delimitedDoc(
            '(',
            ')',
            s.args.map((a) => withComments(a, [a.key.name, ': ', this.expr(a.value)])),
            false,
          ),
        ];
      case 'IfStmt': {
        if (s.branches.length === 1 && !s.else) {
          const b = s.branches[0]!;
          return ['if ', this.expr(b.cond), ' ', this.block(b.body)];
        }
        const parts: Doc[] = [];
        s.branches.forEach((b, i) => {
          if (i > 0) parts.push(' else ');
          parts.push('if ', this.expr(b.cond), ' ', braced(b.body.stmts, (x) => this.stmt(x as A.Stmt), b.body.dangling));
        });
        if (s.else) parts.push(' else ', braced(s.else.stmts, (x) => this.stmt(x as A.Stmt), s.else.dangling));
        return parts;
      }
      case 'Error':
        return s.text;
    }
  }

  // ----------------------------------------------------------------------- expressions

  expr(e: A.Expr): Doc {
    switch (e.kind) {
      case 'Int':
      case 'Float':
      case 'Dim':
        return e.raw;
      case 'Color':
        return printColor(e);
      case 'String':
        return this.string(e);
      case 'Bool':
        return e.value ? 'true' : 'false';
      case 'None':
        return 'none';
      case 'Name':
        return e.name;
      case 'TokenRef':
        return `$${e.category}.${e.name}`;
      case 'Ambient':
        return `$${e.name}`;
      case 'Paren':
        return ['(', this.expr(e.expr), ')'];
      case 'List':
        return delimitedDoc(
          '[',
          ']',
          e.items.map((x) => withComments(x, this.expr(x))),
          false,
          e.dangling,
        );
      case 'Record':
        return delimitedDoc(
          '{',
          '}',
          e.fields.map((f) => withComments(f, [f.key.kind === 'Ident' ? f.key.name : this.string(f.key), ': ', this.expr(f.value)])),
          true,
          e.dangling,
        );
      case 'Unary':
        return [e.op, this.expr(e.operand)];
      case 'Binary':
        return [this.expr(e.left), ' ', e.op, ' ', this.expr(e.right)];
      case 'Ternary':
        return [this.expr(e.cond), ' ? ', this.expr(e.then), ' : ', this.expr(e.else)];
      case 'Member':
        return [this.expr(e.object), e.optional ? '?.' : '.', e.name.name];
      case 'Index':
        return e.dotted && e.index.kind === 'Int' ? [this.expr(e.object), '.', e.index.raw] : [this.expr(e.object), '[', this.expr(e.index), ']'];
      case 'CallExpr':
        return [this.expr(e.callee), this.callArgs(e.args)];
      case 'Error':
        return e.text;
    }
  }

  string(s: A.StringLit): string {
    let out = '"';
    for (const p of s.parts) {
      if (p.kind === 'StrText') out += escapeString(p.value);
      else out += '{' + renderFlat(this.expr(p.expr)) + '}';
    }
    return out + '"';
  }

  // ----------------------------------------------------------------------- types

  type(t: A.TypeExpr): Doc {
    switch (t.kind) {
      case 'TypeName':
        return t.arg ? [t.name.name, '<', this.type(t.arg), '>'] : t.name.name;
      case 'TypeOptional':
        return [this.type(t.inner), '?'];
      case 'TypeUnion':
        return join(' | ', t.members.map((m) => this.type(m)));
      case 'TypeLiteral':
        return this.string(t.value);
      case 'TypeRecord':
        return delimitedDoc(
          '{',
          '}',
          t.fields.map((f) => withComments(f, [f.name.name, ': ', this.type(f.type)])),
          true,
          t.dangling,
        );
      case 'TypeParen':
        return ['(', this.type(t.inner), ')'];
      case 'Error':
        return t.text;
    }
  }
}

function importSortKey(i: A.ImportDecl): [number, number, string] {
  const path = i.path.parts.map((p) => (p.kind === 'StrText' ? p.value : '')).join('');
  return [i.form === 'names' ? 0 : 1, path.startsWith('@webster/') ? 1 : 0, path];
}

/** F-2 import order: `import { }` before `import design/template`; relative paths before `@webster/` packages; by path. */
export function sortImports(imports: readonly A.ImportDecl[]): A.ImportDecl[] {
  return imports
    .map((imp, idx) => ({ imp, idx, k: importSortKey(imp) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || (a.k[2] < b.k[2] ? -1 : a.k[2] > b.k[2] ? 1 : 0) || a.idx - b.idx)
    .map((x) => x.imp);
}

/** Print an AST in canonical form. */
export function print(ast: A.FileNode, opts: PrintOptions = {}): string {
  const p = new Printer(ast.fileKind);
  return render(p.file(ast), opts.width ?? WIDTH);
}

/** Print a single node (child, statement, expression or type) in canonical form. */
export function printNode(n: A.AnyNode, fileKind: A.FileKind = 'wview', opts: PrintOptions = {}): string {
  const p = new Printer(fileKind);
  let d: Doc;
  switch (n.kind) {
    case 'Element':
    case 'IfChild':
    case 'ForChild':
    case 'SlotOutlet':
    case 'Text':
      d = p.child(n);
      break;
    case 'Set':
    case 'Toggle':
    case 'Append':
    case 'Remove':
    case 'Navigate':
    case 'Open':
    case 'Share':
    case 'Copy':
    case 'Toast':
    case 'Emit':
    case 'Call':
    case 'Invoke':
    case 'IfStmt':
      d = p.stmt(n);
      break;
    case 'TypeName':
    case 'TypeOptional':
    case 'TypeUnion':
    case 'TypeLiteral':
    case 'TypeRecord':
    case 'TypeParen':
      d = p.type(n);
      break;
    case 'File':
      return print(n, opts);
    default:
      d = isExprKind(n.kind) ? p.expr(n as A.Expr) : p.topDecl(n as A.TopDecl);
  }
  return render(withComments(n, d), opts.width ?? WIDTH);
}

const EXPR_KINDS = new Set(['Int', 'Float', 'Dim', 'Color', 'String', 'Bool', 'None', 'Name', 'TokenRef', 'Ambient', 'Paren', 'List', 'Record', 'Unary', 'Binary', 'Ternary', 'Member', 'Index', 'CallExpr']);
function isExprKind(k: string): boolean {
  return EXPR_KINDS.has(k);
}

export interface FormatResult {
  /** Formatted text (the input unchanged when it has syntax errors). */
  text: string;
  /** False when the source has lexical/syntax errors and was not formatted. */
  ok: boolean;
  changed: boolean;
  diagnostics: Diagnostic[];
}

/** Format a source file (`wv fmt`). Files with WV1xxx/WV2xxx errors are returned unchanged. */
export function format(source: string, path = 'main.wview', opts: PrintOptions & ParseOptions = {}): FormatResult {
  const r = parse(path, source, opts);
  const syntax = r.diagnostics.filter((d) => d.severity === 'error' && (d.code.startsWith('WV1') || d.code.startsWith('WV2') || d.code === 'WV5003'));
  const lm = new LineMap(source);
  const diagnostics = finalizeDiagnostics(syntax, () => lm);
  if (syntax.length) return { text: source, ok: false, changed: false, diagnostics };
  const text = print(r.ast, opts);
  return { text, ok: true, changed: text !== source, diagnostics };
}
