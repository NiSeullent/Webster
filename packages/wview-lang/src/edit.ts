/**
 * Pure AST edit API (Studio Visual Mode and AI Mode).
 *
 * Every edit takes a parsed `FileNode` and returns a new AST plus the canonical source text produced by `print`.
 * The input AST is never mutated. The returned AST is the re-parse of the printed text, so its spans match the
 * returned source; node ids of untouched nodes are preserved (new nodes get fresh ids from `FileNode.nextId`).
 * Values and elements are given as Webster View source snippets (`"Box(padding: $space.md)"`, `"$color.primary"`).
 */
import type { Diagnostic } from '@webster/wir';
import * as A from './ast.js';
import { finalizeDiagnostics } from './diagnostics.js';
import { parse, parseFragment } from './parser.js';
import { print, sortImports } from './printer.js';
import { LineMap } from './source.js';

export interface EditResult {
  ok: boolean;
  /** The edited AST (the original one when `ok` is false). */
  ast: A.FileNode;
  /** Canonical source of `ast`. */
  source: string;
  diagnostics: Diagnostic[];
  error?: string;
  /** Id of the node created by the edit (insertElement, wrapNode, addPage, setArgument …). */
  nodeId?: A.NodeId;
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

/** Innermost node whose span contains the offset (UTF-16). */
export function findNodeAt(ast: A.FileNode, offset: number, opts: { includeIdents?: boolean } = {}): A.AnyNode | undefined {
  let best: A.AnyNode | undefined;
  const visit = (n: A.AnyNode): void => {
    if (n.span.start > offset || n.span.end < offset) {
      if (n.kind !== 'File') return;
    }
    if (n.kind !== 'Ident' || opts.includeIdents) {
      if (n.kind !== 'File' && (!best || n.span.end - n.span.start <= best.span.end - best.span.start)) best = n;
    }
    for (const c of A.childNodes(n)) visit(c);
  };
  visit(ast);
  return best ?? ast;
}

/** Path from the root to the node with `id` (inclusive), or undefined. */
export function nodePath(ast: A.FileNode, id: A.NodeId): A.AnyNode[] | undefined {
  const path: A.AnyNode[] = [];
  const visit = (n: A.AnyNode): boolean => {
    path.push(n);
    if (n.id === id) return true;
    for (const c of A.childNodes(n)) if (visit(c)) return true;
    path.pop();
    return false;
  };
  return visit(ast) ? path : undefined;
}

export function findNode(ast: A.FileNode, id: A.NodeId): A.AnyNode | undefined {
  const p = nodePath(ast, id);
  return p?.[p.length - 1];
}

/** Child-list property of container nodes. */
function childListKey(n: A.AnyNode): string | undefined {
  switch (n.kind) {
    case 'Page':
    case 'Component':
      return 'body';
    case 'Element':
    case 'IfBranch':
    case 'ElseBranch':
    case 'ForChild':
    case 'Fill':
      return 'children';
    case 'SlotOutlet':
      return 'fallback';
    default:
      return undefined;
  }
}

function isChildNode(n: A.AnyNode): boolean {
  return ['Element', 'IfChild', 'ForChild', 'SlotOutlet', 'Fill', 'Text'].includes(n.kind);
}

/** Locate `node` inside its parent: property name and index (for arrays). */
function slotOf(parent: A.AnyNode, node: A.AnyNode): { key: string; index?: number } | undefined {
  const rec = parent as unknown as Record<string, unknown>;
  for (const key of A.childKeys(parent.kind)) {
    const v = rec[key];
    if (Array.isArray(v)) {
      const i = v.indexOf(node);
      if (i >= 0) return { key, index: i };
    } else if (v === node) return { key };
  }
  if (parent.kind === 'String') {
    for (const p of parent.parts) if (p.kind === 'StrInterp' && p.expr === node) return { key: 'parts' };
  }
  return undefined;
}

function finish(edited: A.FileNode, original: A.FileNode, nodeId?: A.NodeId): EditResult {
  edited.imports = sortImports(edited.imports);
  const source = print(edited);
  const r = parse(original.path, source, { fileKind: original.fileKind });
  const lm = new LineMap(source);
  const diagnostics = finalizeDiagnostics(r.diagnostics, () => lm);
  if (diagnostics.some((d) => d.severity === 'error' && (d.code.startsWith('WV1') || d.code.startsWith('WV2')))) {
    return { ok: false, ast: original, source: print(original), diagnostics, error: 'the edit produced invalid source' };
  }
  const ast = transferIds(edited, r.ast);
  const out: EditResult = { ok: true, ast, source, diagnostics };
  if (nodeId !== undefined) out.nodeId = nodeId;
  return out;
}

function fail(ast: A.FileNode, error: string, diagnostics: Diagnostic[] = []): EditResult {
  return { ok: false, ast, source: print(ast), diagnostics, error };
}

/** Copy node ids from `from` (edited AST) to the structurally identical `to` (re-parsed AST). */
export function transferIds(from: A.FileNode, to: A.FileNode): A.FileNode {
  const matched = new Set<A.AnyNode>();
  let maxId = from.nextId - 1;
  const walk = (a: A.AnyNode, b: A.AnyNode): void => {
    if (a.kind !== b.kind) return;
    b.id = a.id;
    matched.add(b);
    if (a.id > maxId) maxId = a.id;
    const ca = A.childNodes(a);
    const cb = A.childNodes(b);
    if (ca.length !== cb.length) {
      // match the common prefix only
      for (let i = 0; i < Math.min(ca.length, cb.length); i++) if (ca[i]!.kind === cb[i]!.kind) walk(ca[i]!, cb[i]!);
      return;
    }
    for (let i = 0; i < ca.length; i++) walk(ca[i]!, cb[i]!);
  };
  walk(from, to);
  let next = Math.max(maxId + 1, from.nextId);
  const used = new Set<number>();
  A.walk(to, (n) => {
    if (matched.has(n) && !used.has(n.id)) used.add(n.id);
    else {
      n.id = next++;
      used.add(n.id);
    }
  });
  to.nextId = next;
  return to;
}

function parseOne<K extends 'expr' | 'children' | 'statements'>(kind: K, src: string, ast: A.FileNode): { node?: A.AnyNode; nodes: A.AnyNode[]; diagnostics: Diagnostic[] } {
  const r = parseFragment(kind, src, ast.nextId, ast.fileKind);
  const lm = new LineMap(src);
  const diagnostics = finalizeDiagnostics(r.diagnostics, () => lm);
  ast.nextId = r.nextId;
  if (diagnostics.some((d) => d.severity === 'error')) return { nodes: [], diagnostics };
  return { ...(r.nodes[0] ? { node: r.nodes[0] } : {}), nodes: r.nodes, diagnostics };
}

/** Insert an element (source snippet or node) into a container at `index` (among its child items). */
export function insertElement(ast: A.FileNode, parentId: A.NodeId, index: number, element: string | A.Child): EditResult {
  const ed = clone(ast);
  const parent = findNode(ed, parentId);
  if (!parent) return fail(ast, `no node with id ${parentId}`);
  const key = childListKey(parent);
  if (!key) return fail(ast, `\`${parent.kind}\` cannot contain elements`);
  let child: A.Child;
  if (typeof element === 'string') {
    const r = parseOne('children', element, ed);
    if (r.nodes.length !== 1 || !r.node || !isChildNode(r.node)) return fail(ast, 'expected exactly one element', r.diagnostics);
    child = r.node as A.Child;
  } else child = clone(element);
  const rec = parent as unknown as Record<string, unknown>;
  const list = (rec[key] as A.AnyNode[] | undefined) ?? [];
  // `index` counts child items only (state blocks, actions and events of pages/components are skipped)
  const childPositions = list.map((n, i) => (isChildNode(n) ? i : -1)).filter((i) => i >= 0);
  const at = index >= childPositions.length ? list.length : index < 0 ? (childPositions[0] ?? list.length) : childPositions[index]!;
  list.splice(at, 0, child);
  rec[key] = list;
  return finish(ed, ast, child.id);
}

/** Remove a node from the list that contains it (children, arguments, members, declarations, statements …). */
export function removeNode(ast: A.FileNode, id: A.NodeId): EditResult {
  const ed = clone(ast);
  const path = nodePath(ed, id);
  if (!path || path.length < 2) return fail(ast, `no removable node with id ${id}`);
  const node = path[path.length - 1]!;
  const parent = path[path.length - 2]!;
  const s = slotOf(parent, node);
  if (!s || s.index === undefined) return fail(ast, `\`${node.kind}\` cannot be removed from \`${parent.kind}\``);
  ((parent as unknown as Record<string, A.AnyNode[]>)[s.key]!).splice(s.index, 1);
  return finish(ed, ast);
}

/** Move a child item to another container (or another position in the same one). */
export function moveNode(ast: A.FileNode, id: A.NodeId, newParentId: A.NodeId, index: number): EditResult {
  const ed = clone(ast);
  const path = nodePath(ed, id);
  if (!path || path.length < 2) return fail(ast, `no node with id ${id}`);
  const node = path[path.length - 1]!;
  if (!isChildNode(node)) return fail(ast, `\`${node.kind}\` is not a child item`);
  if (nodePath(ed, newParentId)?.some((n) => n.id === id)) return fail(ast, 'cannot move a node into itself');
  const parent = path[path.length - 2]!;
  const s = slotOf(parent, node);
  if (!s || s.index === undefined) return fail(ast, 'cannot move this node');
  ((parent as unknown as Record<string, A.AnyNode[]>)[s.key]!).splice(s.index, 1);
  const np = findNode(ed, newParentId);
  if (!np) return fail(ast, `no node with id ${newParentId}`);
  const key = childListKey(np);
  if (!key) return fail(ast, `\`${np.kind}\` cannot contain elements`);
  const rec = np as unknown as Record<string, unknown>;
  const list = (rec[key] as A.AnyNode[] | undefined) ?? [];
  const childPositions = list.map((n, i) => (isChildNode(n) ? i : -1)).filter((i) => i >= 0);
  const at = index >= childPositions.length ? list.length : index < 0 ? (childPositions[0] ?? list.length) : childPositions[index]!;
  list.splice(at, 0, node);
  rec[key] = list;
  return finish(ed, ast, node.id);
}

/**
 * Set a named argument of an element (or a page option). `value` is an expression snippet; `bind x` creates a
 * binding. Use `setHandler` for `on event:` handlers.
 */
export function setArgument(ast: A.FileNode, nodeId: A.NodeId, key: string, value: string): EditResult {
  const ed = clone(ast);
  const n = findNode(ed, nodeId);
  if (!n || (n.kind !== 'Element' && n.kind !== 'Page')) return fail(ast, 'setArgument expects an element or a page');
  let arg: A.Arg | A.BindArg;
  const bind = /^\s*bind\s+/.exec(value);
  if (bind) {
    if (n.kind === 'Page') return fail(ast, 'page options cannot be bound');
    const r = parseFragment('expr', value.slice(bind[0].length), ed.nextId, ed.fileKind);
    ed.nextId = r.nextId;
    const target = r.nodes[0];
    if (!target || r.diagnostics.length) return fail(ast, 'invalid binding target');
    const lv = toLValue(target, ed);
    if (!lv) return fail(ast, 'invalid binding target');
    arg = { kind: 'BindArg', id: ed.nextId++, span: { start: -1, end: -1 }, key: ident(ed, key), target: lv };
  } else {
    const r = parseOne('expr', value, ed);
    if (!r.node) return fail(ast, 'invalid value', r.diagnostics);
    arg = { kind: 'Arg', id: ed.nextId++, span: { start: -1, end: -1 }, key: ident(ed, key), value: r.node as A.Expr };
  }
  const list: A.ElementArg[] = n.kind === 'Element' ? (n.args ??= []) : ((n.options ??= []) as A.ElementArg[]);
  const i = list.findIndex((a) => (a.kind === 'Arg' || a.kind === 'BindArg') && a.key.name === key);
  if (i >= 0) {
    arg.leading = list[i]!.leading;
    arg.trailing = list[i]!.trailing;
    list[i] = arg;
  } else list.push(arg);
  return finish(ed, ast, arg.id);
}

function ident(ed: A.FileNode, name: string): A.Ident {
  return { kind: 'Ident', id: ed.nextId++, span: { start: -1, end: -1 }, name };
}

function toLValue(e: A.AnyNode, ed: A.FileNode): A.LValue | undefined {
  const path: (A.LField | A.LIndex)[] = [];
  let x = e;
  for (;;) {
    if (x.kind === 'Member' && !x.optional) {
      path.unshift({ kind: 'LField', id: ed.nextId++, span: { start: -1, end: -1 }, key: x.name });
      x = x.object;
    } else if (x.kind === 'Index') {
      path.unshift({ kind: 'LIndex', id: ed.nextId++, span: { start: -1, end: -1 }, index: x.index });
      x = x.object;
    } else break;
  }
  if (x.kind !== 'Name') return undefined;
  return { kind: 'LValue', id: ed.nextId++, span: { start: -1, end: -1 }, root: { kind: 'Ident', id: ed.nextId++, span: x.span, name: x.name }, path };
}

/** Set (or replace) an `on event:` handler from statement source (one or more statements). */
export function setHandler(ast: A.FileNode, elementId: A.NodeId, event: string, statements: string): EditResult {
  const ed = clone(ast);
  const n = findNode(ed, elementId);
  if (!n || n.kind !== 'Element') return fail(ast, 'setHandler expects an element');
  const r = parseOne('statements', statements, ed);
  if (!r.nodes.length) return fail(ast, 'invalid statements', r.diagnostics);
  const arg: A.OnArg = { kind: 'OnArg', id: ed.nextId++, span: { start: -1, end: -1 }, event: ident(ed, event), body: r.nodes as A.Stmt[], braced: r.nodes.length > 1 };
  const list = (n.args ??= []);
  const i = list.findIndex((a) => a.kind === 'OnArg' && a.event.name === event);
  if (i >= 0) list[i] = arg;
  else list.push(arg);
  return finish(ed, ast, arg.id);
}

/** Remove a named argument, binding or `on event` handler (`key` = `on tap` for handlers). */
export function removeArgument(ast: A.FileNode, nodeId: A.NodeId, key: string): EditResult {
  const ed = clone(ast);
  const n = findNode(ed, nodeId);
  if (!n || (n.kind !== 'Element' && n.kind !== 'Page')) return fail(ast, 'removeArgument expects an element or a page');
  const list: A.ElementArg[] = n.kind === 'Element' ? (n.args ?? []) : (n.options ?? []);
  const ev = /^on\s+(\w+)$/.exec(key)?.[1];
  const i = list.findIndex((a) => (ev ? a.kind === 'OnArg' && a.event.name === ev : (a.kind === 'Arg' || a.kind === 'BindArg') && a.key.name === key));
  if (i < 0) return fail(ast, `no argument \`${key}\``);
  list.splice(i, 1);
  return finish(ed, ast);
}

/** Replace the text of a text child, or of the single text child of an element (creating it if absent). */
export function setText(ast: A.FileNode, nodeId: A.NodeId, text: string): EditResult {
  const ed = clone(ast);
  const n = findNode(ed, nodeId);
  if (!n) return fail(ast, `no node with id ${nodeId}`);
  const lit: A.StringLit = { kind: 'String', id: ed.nextId++, span: { start: -1, end: -1 }, parts: text ? [{ kind: 'StrText', value: text, span: { start: -1, end: -1 } }] : [] };
  if (n.kind === 'Text') {
    n.expr = lit;
    return finish(ed, ast, n.id);
  }
  if (n.kind === 'Element') {
    const kids = n.children ?? [];
    const texts = kids.filter((k) => k.kind === 'Text');
    if (texts.length > 1 || kids.some((k) => k.kind !== 'Text')) return fail(ast, 'the element has non-text children');
    const t: A.TextChild = texts[0] ? (texts[0] as A.TextChild) : { kind: 'Text', id: ed.nextId++, span: { start: -1, end: -1 }, expr: lit };
    t.expr = lit;
    n.children = [t];
    return finish(ed, ast, t.id);
  }
  return fail(ast, `\`${n.kind}\` has no text`);
}

/** Wrap a child item in a new element, e.g. `wrapNode(ast, id, "Box(padding: $space.md)")`. */
export function wrapNode(ast: A.FileNode, id: A.NodeId, wrapper: string): EditResult {
  const ed = clone(ast);
  const path = nodePath(ed, id);
  if (!path || path.length < 2) return fail(ast, `no node with id ${id}`);
  const node = path[path.length - 1]!;
  if (!isChildNode(node)) return fail(ast, `\`${node.kind}\` is not a child item`);
  const parent = path[path.length - 2]!;
  const s = slotOf(parent, node);
  if (!s || s.index === undefined) return fail(ast, 'cannot wrap this node');
  const r = parseOne('children', wrapper, ed);
  if (r.nodes.length !== 1 || r.node?.kind !== 'Element') return fail(ast, 'the wrapper must be one element', r.diagnostics);
  const w = r.node as A.ElementNode;
  w.children = [...(w.children ?? []), node as A.Child];
  if (node.leading) w.leading = node.leading;
  delete node.leading;
  ((parent as unknown as Record<string, A.AnyNode[]>)[s.key]!)[s.index] = w;
  return finish(ed, ast, w.id);
}

/** Add a page `page <id> "<title>" { Section(fill: viewport) { … } }` at `index` among the pages (default: last). */
export function addPage(ast: A.FileNode, id: string, title?: string, index?: number, body = 'Section(fill: viewport) {\n}'): EditResult {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(id) || ['next', 'prev', 'first', 'last'].includes(id)) return fail(ast, `\`${id}\` is not a valid page id`);
  const ed = clone(ast);
  if (ed.decls.some((d) => d.kind === 'Page' && d.name.name === id)) return fail(ast, `page \`${id}\` already exists`);
  const t = title !== undefined ? ` ${JSON.stringify(title).replace(/[{}]/g, (c) => '\\' + c)}` : '';
  const src = `webster 1.0\npage ${id}${t} {\n${body}\n}\n`;
  const r = parse(ed.path, src, { fileKind: 'wview' });
  const page = r.ast.decls[0];
  if (!page || page.kind !== 'Page' || r.diagnostics.some((d) => d.severity === 'error')) return fail(ast, 'invalid page body');
  // re-number the parsed page into this AST
  A.walk(page, (n) => {
    n.id = ed.nextId++;
  });
  const pages = ed.decls.map((d, i) => (d.kind === 'Page' ? i : -1)).filter((i) => i >= 0);
  const at = index === undefined || index >= pages.length ? ed.decls.length : index < 0 ? (pages[0] ?? ed.decls.length) : pages[index]!;
  ed.decls.splice(at, 0, page);
  return finish(ed, ast, page.id);
}

/** Rename a page and update `navigate` statements and `Link(page: "…")` references in this file. */
export function renamePage(ast: A.FileNode, oldId: string, newId: string): EditResult {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(newId) || ['next', 'prev', 'first', 'last'].includes(newId)) return fail(ast, `\`${newId}\` is not a valid page id`);
  const ed = clone(ast);
  const page = ed.decls.find((d): d is A.PageDecl => d.kind === 'Page' && d.name.name === oldId);
  if (!page) return fail(ast, `no page \`${oldId}\``);
  if (ed.decls.some((d) => d.kind === 'Page' && d.name.name === newId)) return fail(ast, `page \`${newId}\` already exists`);
  page.name.name = newId;
  A.walk(ed, (n) => {
    if (n.kind === 'Navigate' && n.target.name === oldId) n.target.name = newId;
    if (n.kind === 'Element' && n.name.name === 'Link') {
      for (const a of n.args ?? []) {
        if (a.kind === 'Arg' && a.key.name === 'page' && a.value.kind === 'String' && a.value.parts.length === 1 && a.value.parts[0]!.kind === 'StrText' && a.value.parts[0]!.value === oldId) {
          a.value.parts[0]!.value = newId;
        }
      }
    }
  });
  return finish(ed, ast, page.id);
}

/** Set (add or replace) a member of the `site { }` block (created if absent). */
export function setSiteField(ast: A.FileNode, key: string, value: string): EditResult {
  const ed = clone(ast);
  const r = parseOne('expr', value, ed);
  if (!r.node) return fail(ast, 'invalid value', r.diagnostics);
  let site = ed.decls.find((d): d is A.SiteDecl => d.kind === 'Site');
  if (!site) {
    site = { kind: 'Site', id: ed.nextId++, span: { start: -1, end: -1 }, members: [] };
    ed.decls.unshift(site);
  }
  const mem: A.SiteMember = { kind: 'SiteMember', id: ed.nextId++, span: { start: -1, end: -1 }, key: ident(ed, key), value: r.node as A.Expr };
  const i = site.members.findIndex((m) => m.key.name === key);
  if (i >= 0) {
    mem.leading = site.members[i]!.leading;
    mem.trailing = site.members[i]!.trailing;
    site.members[i] = mem;
  } else site.members.push(mem);
  return finish(ed, ast, mem.id);
}

/** Remove a member of the `site { }` block. */
export function removeSiteField(ast: A.FileNode, key: string): EditResult {
  const ed = clone(ast);
  const site = ed.decls.find((d): d is A.SiteDecl => d.kind === 'Site');
  const i = site ? site.members.findIndex((m) => m.key.name === key) : -1;
  if (!site || i < 0) return fail(ast, `no site member \`${key}\``);
  site.members.splice(i, 1);
  return finish(ed, ast);
}

/** Replace any expression node (argument value, text child expression, condition …) with an expression snippet. */
export function replaceExpression(ast: A.FileNode, id: A.NodeId, value: string): EditResult {
  const ed = clone(ast);
  const path = nodePath(ed, id);
  if (!path || path.length < 2) return fail(ast, `no node with id ${id}`);
  const node = path[path.length - 1]!;
  const parent = path[path.length - 2]!;
  const r = parseOne('expr', value, ed);
  if (!r.node) return fail(ast, 'invalid expression', r.diagnostics);
  const s = slotOf(parent, node);
  if (!s) return fail(ast, 'cannot replace this node');
  const rec = parent as unknown as Record<string, unknown>;
  if (parent.kind === 'String') {
    for (const p of parent.parts) if (p.kind === 'StrInterp' && p.expr === node) p.expr = r.node as A.Expr;
  } else if (s.index !== undefined) (rec[s.key] as A.AnyNode[])[s.index] = r.node;
  else rec[s.key] = r.node;
  return finish(ed, ast, r.node.id);
}
