import { describe, expect, it } from 'vitest';
import * as A from '../src/ast.js';
import {
  addPage,
  findNode,
  findNodeAt,
  insertElement,
  moveNode,
  nodePath,
  parse,
  removeArgument,
  removeNode,
  removeSiteField,
  renamePage,
  replaceExpression,
  setArgument,
  setHandler,
  setSiteField,
  setText,
  wrapNode,
  type EditResult,
} from '../src/index.js';

const SRC = `webster 1.0

// the site
site {
  title: "Jane"
}

page home "Home" {
  Section(fill: viewport) {
    // greeting
    Heading(level: 1) { "Hi" }
    Text { "Body" }
    Button(label: "Go", on tap: navigate about)
  }
}

page about "About" {
  Section {
    Link(page: "about") { "self" }
  }
}
`;

const ast = parse('main.wview', SRC).ast;
const find = (a: A.FileNode, pred: (n: A.AnyNode) => boolean): A.AnyNode => {
  let found: A.AnyNode | undefined;
  A.walk(a, (n) => {
    if (!found && pred(n)) found = n;
  });
  return found!;
};
const el = (a: A.FileNode, name: string) => find(a, (n) => n.kind === 'Element' && n.name.name === name) as A.ElementNode;

function ok(r: EditResult): EditResult {
  expect(r.error).toBeUndefined();
  expect(r.ok).toBe(true);
  const re = parse('main.wview', r.source);
  expect(re.diagnostics).toEqual([]);
  // spans of the returned AST match the returned source
  A.walk(r.ast, (n) => {
    if (n.kind === 'Ident') expect(r.source.slice(n.span.start, n.span.end)).toBe(n.name);
  });
  return r;
}

describe('AST edit API', () => {
  it('findNodeAt / nodePath', () => {
    const off = SRC.indexOf('"Body"');
    const n = findNodeAt(ast, off + 1)!;
    expect(n.kind).toBe('String');
    const path = nodePath(ast, n.id)!;
    expect(path.map((p) => p.kind)).toEqual(['File', 'Page', 'Element', 'Element', 'Text', 'String']);
    expect(findNode(ast, path[3]!.id)).toBe(path[3]);
  });
  it('insertElement keeps ids of untouched nodes', () => {
    const section = el(ast, 'Section');
    const heading = el(ast, 'Heading');
    const r = ok(insertElement(ast, section.id, 1, 'Divider'));
    expect(r.source).toContain('    Heading(level: 1) { "Hi" }\n    Divider\n    Text { "Body" }');
    expect(el(r.ast, 'Heading').id).toBe(heading.id);
    expect(findNode(r.ast, r.nodeId!)!.kind).toBe('Element');
    expect(r.source).toContain('// greeting');
    expect(ast.decls.length).toBe(3); // input untouched
  });
  it('rejects invalid snippets', () => {
    const r = insertElement(ast, el(ast, 'Section').id, 0, 'Box(');
    expect(r.ok).toBe(false);
    expect(r.ast).toBe(ast);
  });
  it('removeNode', () => {
    const r = ok(removeNode(ast, el(ast, 'Text').id));
    expect(r.source).not.toContain('"Body"');
  });
  it('moveNode across containers', () => {
    const r = ok(moveNode(ast, el(ast, 'Text').id, el(ast, 'Link').id === 0 ? 0 : (find(ast, (n) => n.kind === 'Element' && n.name.name === 'Section' && !(n as A.ElementNode).args) as A.ElementNode).id, 0));
    const about = r.source.slice(r.source.indexOf('page about'));
    expect(about).toContain('Text { "Body" }');
    expect(moveNode(ast, el(ast, 'Section').id, el(ast, 'Heading').id, 0).ok).toBe(false);
  });
  it('setArgument / removeArgument / setHandler', () => {
    const h = el(ast, 'Heading');
    let r = ok(setArgument(ast, h.id, 'color', '$color.primary'));
    expect(r.source).toContain('Heading(level: 1, color: $color.primary) { "Hi" }');
    r = ok(setArgument(r.ast, el(r.ast, 'Heading').id, 'level', '2'));
    expect(r.source).toContain('Heading(level: 2, color: $color.primary)');
    r = ok(removeArgument(r.ast, el(r.ast, 'Heading').id, 'color'));
    expect(r.source).toContain('Heading(level: 2) { "Hi" }');
    r = ok(setHandler(r.ast, el(r.ast, 'Button').id, 'tap', 'toast "a"\nnavigate about'));
    expect(r.source).toContain('on tap: {\n');
    r = ok(removeArgument(r.ast, el(r.ast, 'Button').id, 'on tap'));
    expect(r.source).toContain('Button(label: "Go")');
    r = ok(setArgument(r.ast, el(r.ast, 'Text').id, 'value', 'bind name'));
    expect(r.source).toContain('Text(value: bind name)');
  });
  it('setText and replaceExpression', () => {
    let r = ok(setText(ast, el(ast, 'Text').id, 'New "quoted" {text}'));
    expect(r.source).toContain('Text { "New \\"quoted\\" \\{text\\}" }');
    const lvl = find(r.ast, (n) => n.kind === 'Int') as A.IntLit;
    r = ok(replaceExpression(r.ast, lvl.id, '3'));
    expect(r.source).toContain('Heading(level: 3)');
  });
  it('wrapNode moves leading comments to the wrapper', () => {
    const r = ok(wrapNode(ast, el(ast, 'Heading').id, 'Box(padding: $space.md)'));
    expect(r.source).toContain('    // greeting\n    Box(padding: $space.md) {\n      Heading(level: 1) { "Hi" }\n    }');
  });
  it('addPage / renamePage', () => {
    let r = ok(addPage(ast, 'contact', 'Contact'));
    expect(r.source).toContain('page contact "Contact" {\n  Section(fill: viewport)\n}');
    r = ok(renamePage(r.ast, 'about', 'info'));
    expect(r.source).toContain('page info "About"');
    expect(r.source).toContain('navigate info');
    expect(r.source).toContain('Link(page: "info")');
    expect(addPage(ast, 'next').ok).toBe(false);
    expect(addPage(ast, 'home').ok).toBe(false);
  });
  it('setSiteField / removeSiteField', () => {
    let r = ok(setSiteField(ast, 'kind', 'portfolio'));
    expect(r.source).toContain('site {\n  title: "Jane"\n  kind: portfolio\n}');
    expect(r.source).toContain('// the site\nsite');
    r = ok(setSiteField(r.ast, 'title', '"Jane Doe"'));
    expect(r.source).toContain('title: "Jane Doe"');
    r = ok(removeSiteField(r.ast, 'kind'));
    expect(r.source).toContain('site { title: "Jane Doe" }');
  });
});
