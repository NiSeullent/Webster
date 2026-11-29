/**
 * Visual Mode operations: thin wrappers over the @webster/wview-lang AST edit API that run as Studio transactions,
 * plus the edits the edit API does not cover (page title, page order, design import).
 */
import {
  LineMap,
  addPage as addPageEdit,
  finalizeDiagnostics,
  insertElement,
  moveNode,
  parse,
  print,
  removeArgument,
  removeNode,
  renamePage as renamePageEdit,
  replaceExpression,
  setArgument,
  setHandler,
  setSiteField,
  setText,
  sortImports,
  transferIds,
  wrapNode,
  type EditResult,
  type FileNode,
  type ImportDecl,
  type NodeId,
  type PageDecl,
} from '@webster/wview-lang';
import { encodePropValue, listPages, snippetFor, type PropEditorKind } from './outline.js';
import { themeChoices } from './stdlib.js';
import type { Studio } from './studio.js';

/** Clone → mutate → print → re-parse (ids transferred), like the edit API's own `finish`. */
export function rewrite(ast: FileNode, mutate: (ed: FileNode) => string | void): EditResult {
  const ed = (globalThis as unknown as { structuredClone<T>(v: T): T }).structuredClone(ast);
  const err = mutate(ed);
  if (typeof err === 'string') return { ok: false, ast, source: print(ast), diagnostics: [], error: err };
  ed.imports = sortImports(ed.imports);
  const source = print(ed);
  const r = parse(ast.path, source, { fileKind: ast.fileKind });
  const lm = new LineMap(source);
  const diagnostics = finalizeDiagnostics(r.diagnostics, () => lm);
  if (diagnostics.some((d) => d.severity === 'error')) return { ok: false, ast, source: print(ast), diagnostics, error: 'the edit produced invalid source' };
  return { ok: true, ast: transferIds(ed, r.ast), source, diagnostics };
}

function fail(ast: FileNode, error: string): EditResult {
  return { ok: false, ast, source: print(ast), diagnostics: [], error };
}

export function insertComponent(studio: Studio, path: string, parentId: NodeId, index: number, name: string, opts: { assetPath?: string; snippet?: string } = {}): EditResult {
  const snippet = opts.snippet ?? snippetFor(name, opts.assetPath !== undefined ? { assetPath: opts.assetPath } : {});
  return studio.edit(path, `Insert ${name}`, (ast) => insertElement(ast, parentId, index, snippet));
}

export function setProp(studio: Studio, path: string, nodeId: NodeId, prop: string, editor: PropEditorKind, value: string | number | boolean): EditResult {
  let src: string;
  try {
    src = encodePropValue(editor, value);
  } catch (e) {
    const f = studio.file(path)!;
    return fail(f.ast, (e as Error).message);
  }
  return studio.edit(path, `Set ${prop}`, (ast) => setArgument(ast, nodeId, prop, src), 'visual', { select: false });
}

export function clearProp(studio: Studio, path: string, nodeId: NodeId, prop: string): EditResult {
  return studio.edit(path, `Clear ${prop}`, (ast) => removeArgument(ast, nodeId, prop), 'visual', { select: false });
}

export function setElementText(studio: Studio, path: string, nodeId: NodeId, text: string): EditResult {
  return studio.edit(path, 'Edit text', (ast) => setText(ast, nodeId, text), 'visual', { select: false });
}

export function setEventHandler(studio: Studio, path: string, nodeId: NodeId, event: string, statements: string): EditResult {
  if (!statements.trim()) return studio.edit(path, `Remove on ${event}`, (ast) => removeArgument(ast, nodeId, `on ${event}`), 'visual', { select: false });
  return studio.edit(path, `Set on ${event}`, (ast) => setHandler(ast, nodeId, event, statements), 'visual', { select: false });
}

export function deleteNode(studio: Studio, path: string, nodeId: NodeId): EditResult {
  const r = studio.edit(path, 'Delete element', (ast) => removeNode(ast, nodeId), 'visual', { select: false });
  if (r.ok) studio.select(null);
  return r;
}

export function moveElement(studio: Studio, path: string, nodeId: NodeId, newParentId: NodeId, index: number): EditResult {
  return studio.edit(path, 'Move element', (ast) => moveNode(ast, nodeId, newParentId, index));
}

export function wrapElement(studio: Studio, path: string, nodeId: NodeId, wrapper: string): EditResult {
  const snippet = /[({]/.test(wrapper) ? wrapper : snippetFor(wrapper).replace(/\s*\{\n\}$/, '');
  return studio.edit(path, `Wrap in ${wrapper.split('(')[0]}`, (ast) => wrapNode(ast, nodeId, snippet));
}

/** Move a child item one position up (-1) or down (+1) within its parent. */
export function nudgeElement(studio: Studio, path: string, parentId: NodeId, nodeId: NodeId, currentIndex: number, delta: -1 | 1): EditResult {
  const target = currentIndex + delta;
  if (target < 0) return fail(studio.file(path)!.ast, 'already first');
  return studio.edit(path, delta < 0 ? 'Move up' : 'Move down', (ast) => moveNode(ast, nodeId, parentId, target));
}

// ---------------------------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------------------------

/** A fresh, unused page id derived from a title (`About me` → `about_me`). */
export function pageIdFor(ast: FileNode, title: string): string {
  let base = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (!base || /^[0-9]/.test(base) || ['next', 'prev', 'first', 'last'].includes(base)) base = `page${base ? '_' + base : ''}`;
  const used = new Set(listPages(ast).map((p) => p.id));
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}_${i}`;
  return id;
}

export function addPage(studio: Studio, path: string, title: string, index?: number): EditResult {
  const ast = studio.file(path)!.ast;
  const id = pageIdFor(ast, title || 'page');
  const body = `Section(fill: viewport, padding: $space.lg) {\n  Heading(level: 1) { ${JSON.stringify(title || 'New page').replace(/[{}]/g, (c) => '\\' + c)} }\n}`;
  return studio.edit(path, `Add page ${title}`, (a) => addPageEdit(a, id, title || id, index, body));
}

export function renamePageId(studio: Studio, path: string, oldId: string, newId: string): EditResult {
  return studio.edit(path, `Rename page ${oldId}`, (ast) => renamePageEdit(ast, oldId, newId));
}

export function setPageTitle(studio: Studio, path: string, pageNodeId: NodeId, title: string): EditResult {
  return studio.edit(
    path,
    'Rename page',
    (ast) =>
      rewrite(ast, (ed) => {
        const p = ed.decls.find((d): d is PageDecl => d.kind === 'Page' && d.id === pageNodeId);
        if (!p) return 'no such page';
        if (title.length > 120) return 'page titles are limited to 120 characters';
        p.title = { kind: 'String', id: ed.nextId++, span: { start: -1, end: -1 }, parts: title ? [{ kind: 'StrText', value: title, span: { start: -1, end: -1 } }] : [] };
      }),
    'visual',
    { select: false },
  );
}

export function deletePage(studio: Studio, path: string, pageNodeId: NodeId): EditResult {
  const ast = studio.file(path)!.ast;
  if (listPages(ast).length <= 1) return fail(ast, 'a site needs at least one page');
  const r = studio.edit(path, 'Delete page', (a) => removeNode(a, pageNodeId), 'visual', { select: false });
  if (r.ok) studio.select(null);
  return r;
}

/** Move a page to position `to` among the pages. */
export function movePage(studio: Studio, path: string, pageNodeId: NodeId, to: number): EditResult {
  return studio.edit(
    path,
    'Reorder pages',
    (ast) =>
      rewrite(ast, (ed) => {
        const pageIdx = ed.decls.map((d, i) => (d.kind === 'Page' ? i : -1)).filter((i) => i >= 0);
        const from = ed.decls.findIndex((d) => d.kind === 'Page' && d.id === pageNodeId);
        if (from < 0) return 'no such page';
        const pages = pageIdx.map((i) => ed.decls[i]!);
        const cur = pages.indexOf(ed.decls[from]!);
        const target = Math.max(0, Math.min(to, pages.length - 1));
        if (cur === target) return 'unchanged';
        const [moved] = pages.splice(cur, 1);
        pages.splice(target, 0, moved!);
        pageIdx.forEach((di, k) => {
          ed.decls[di] = pages[k]!;
        });
      }),
    'visual',
    { select: false },
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Site and design
// ---------------------------------------------------------------------------------------------------------------

export function setSiteString(studio: Studio, path: string, key: 'title' | 'description', value: string, origin: 'visual' | 'simple' = 'visual'): EditResult {
  const lit = JSON.stringify(value).replace(/[{}]/g, (c) => '\\' + c);
  return studio.edit(path, `Set site ${key}`, (ast) => setSiteField(ast, key, lit), origin, { select: false });
}

export function setSiteKind(studio: Studio, path: string, kind: 'profile' | 'story' | 'portfolio' | 'business' | 'page'): EditResult {
  return studio.edit(path, 'Set site kind', (ast) => setSiteField(ast, 'kind', kind), 'visual', { select: false });
}

/** Switch the site design to a library theme: one `import design X from "@webster/design/themes/x"` + `site.design: X`. */
export function setDesign(studio: Studio, path: string, themeId: string): EditResult {
  const theme = themeChoices().find((t) => t.id === themeId);
  const f = studio.file(path)!;
  if (!theme) return fail(f.ast, `unknown theme ${themeId}`);
  return studio.edit(
    path,
    `Design: ${theme.title}`,
    (ast) => {
      const r = rewrite(ast, (ed) => {
        // drop library design imports (keep project .wdesign imports, which may be used elsewhere)
        ed.imports = ed.imports.filter((i) => !(i.form === 'design' && /^@webster\/(design\/)?themes\//.test(stringOf(i))));
        const imp: ImportDecl = {
          kind: 'Import',
          id: ed.nextId++,
          span: { start: -1, end: -1 },
          form: 'design',
          names: [],
          name: { kind: 'Ident', id: ed.nextId++, span: { start: -1, end: -1 }, name: theme.design },
          path: { kind: 'String', id: ed.nextId++, span: { start: -1, end: -1 }, parts: [{ kind: 'StrText', value: theme.path, span: { start: -1, end: -1 } }] },
        };
        ed.imports.push(imp);
      });
      if (!r.ok) return r;
      return setSiteField(r.ast, 'design', theme.design);
    },
    'visual',
    { select: false },
  );
}

function stringOf(i: ImportDecl): string {
  return i.path.parts.map((p) => (p.kind === 'StrText' ? p.value : '')).join('');
}

/** The theme id currently imported (library themes only). */
export function currentTheme(ast: FileNode): string | null {
  for (const i of ast.imports) {
    const m = /^@webster\/(?:design\/)?themes\/([a-z0-9_-]+)$/.exec(stringOf(i));
    if (i.form === 'design' && m) return m[1]!;
  }
  return null;
}

export { replaceExpression };
