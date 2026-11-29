import { describe, expect, it } from 'vitest';
import { parse, print } from '@webster/wview-lang';
import {
  Studio,
  addPage,
  buildFromTemplate,
  currentTheme,
  deleteNode,
  deletePage,
  inspectElement,
  insertComponent,
  listPages,
  movePage,
  outline,
  setDesign,
  setElementText,
  setPageTitle,
  setProp,
  setSiteString,
  siteFields,
  simpleFields,
  wrapElement,
  type OutlineNode,
} from '../src/index.js';

const SRC = buildFromTemplate('profile', {});

function load(src = SRC): Studio {
  let t = 1000;
  const s = new Studio({ now: () => (t += 100) });
  s.load([{ path: 'main.wview', content: src, revision: 1 }]);
  return s;
}

function find(nodes: readonly OutlineNode[], pred: (n: OutlineNode) => boolean): OutlineNode | undefined {
  for (const n of nodes) {
    if (pred(n)) return n;
    const c = find(n.children, pred);
    if (c) return c;
  }
  return undefined;
}

/** The invariant of "one project, one AST": the AST printed equals the parse of the source text. */
function consistent(s: Studio): void {
  for (const f of Object.values(s.getState().files)) {
    expect(print(f.ast)).toBe(print(parse(f.path, f.source).ast));
  }
}

describe('Studio: one project, one AST, three modes', () => {
  it('a Visual prop edit shows up in Code Mode, and a Code edit shows up in Visual Mode', () => {
    const s = load();
    const ast = s.file('main.wview')!.ast;
    const heading = find(outline(ast), (n) => n.component === 'Heading')!;
    s.setMode('visual');
    s.select({ path: 'main.wview', nodeId: heading.nodeId });
    expect(setProp(s, 'main.wview', heading.nodeId, 'level', 'number', 2).ok).toBe(true);
    consistent(s);
    s.setMode('code');
    expect(s.file('main.wview')!.source).toContain('Heading(level: 2) { "Your name" }');
    // selection survived the edit (ids of untouched nodes are preserved)
    expect(s.getState().selection?.nodeId).toBe(heading.nodeId);

    // Code edit: change the text, re-parsed into the AST the Visual Mode reads
    const code = s.file('main.wview')!.source.replace('{ "Your name" }', '{ "Mina Kim" }');
    s.setSource('main.wview', code);
    consistent(s);
    s.setMode('visual');
    const h2 = find(outline(s.file('main.wview')!.ast), (n) => n.component === 'Heading')!;
    expect(h2.detail).toBe('Mina Kim');
    const insp = inspectElement(s.file('main.wview')!.ast, h2.nodeId)!;
    expect(insp.fields.find((f) => f.name === 'level')!.value).toBe(2);
    expect(insp.text).toBe('Mina Kim');
    // Code edits remap the selection to the node at the same position
    expect(s.getState().selection).not.toBeNull();
  });

  it('undo/redo restores every mode change in order, with labels', () => {
    const s = load();
    const ast = s.file('main.wview')!.ast;
    const stack = find(outline(ast), (n) => n.component === 'Stack')!;
    const v0 = s.file('main.wview')!.source;
    insertComponent(s, 'main.wview', stack.nodeId, 0, 'Badge');
    const v1 = s.file('main.wview')!.source;
    expect(v1).toContain('Badge { "Text" }');
    s.setMode('code');
    s.setSource('main.wview', v1.replace('Badge { "Text" }', 'Badge { "New" }'));
    const v2 = s.file('main.wview')!.source;
    s.applyPatch([{ path: 'extra.wcomp', content: 'webster 1.0\n\ncomponent Hi() {\n  Text { "hi" }\n}\n' }], 'AI: add component', 'ai');
    expect(s.getState().undoLabel).toBe('AI: add component');
    expect(s.getState().paths).toEqual(['main.wview', 'extra.wcomp']);

    expect(s.undo()).toBe(true);
    expect(s.file('extra.wcomp')).toBeUndefined();
    expect(s.undo()).toBe(true);
    expect(s.file('main.wview')!.source).toBe(v1);
    expect(s.undo()).toBe(true);
    expect(s.file('main.wview')!.source).toBe(v0);
    expect(s.getState().canUndo).toBe(false);
    consistent(s);
    expect(s.redo()).toBe(true);
    expect(s.redo()).toBe(true);
    expect(s.file('main.wview')!.source).toBe(v2);
    expect(s.redo()).toBe(true);
    expect(s.file('extra.wcomp')).toBeDefined();
    expect(s.redo()).toBe(false);
    // a new edit clears the redo stack
    s.undo();
    setSiteString(s, 'main.wview', 'title', 'New title');
    expect(s.getState().canRedo).toBe(false);
    expect(siteFields(s.file('main.wview')!.ast).title).toBe('New title');
  });

  it('coalesces fast typing in Code Mode into one undo step', () => {
    let t = 0;
    const s = new Studio({ now: () => t });
    s.load([{ path: 'main.wview', content: SRC, revision: 1 }]);
    const base = s.file('main.wview')!.source;
    for (let i = 1; i <= 5; i++) {
      t += 100;
      s.setSource('main.wview', base + '//'.padEnd(2 + i, 'x') + '\n');
    }
    expect(s.history().undo.length).toBe(1);
    t += 5000;
    s.setSource('main.wview', base + '// later\n');
    expect(s.history().undo.length).toBe(2);
    s.undo();
    s.undo();
    expect(s.file('main.wview')!.source).toBe(base);
  });

  it('tracks dirty files against the server baseline', () => {
    const s = load();
    expect(s.getState().dirty).toEqual([]);
    setSiteString(s, 'main.wview', 'description', 'changed');
    expect(s.getState().dirty).toEqual(['main.wview']);
    s.markSaved('main.wview', 2, s.file('main.wview')!.source);
    expect(s.getState().dirty).toEqual([]);
    s.createFile('cards.wcomp', 'webster 1.0\n');
    s.deleteFile('main.wview');
    expect(s.getState().dirty).toEqual(['cards.wcomp', 'main.wview']);
    s.undo();
    s.undo();
    expect(s.getState().dirty).toEqual([]);
  });

  it('page operations: add, retitle, reorder, delete (never the last page)', () => {
    const s = load();
    expect(addPage(s, 'main.wview', 'Contact me').ok).toBe(true);
    let pages = listPages(s.file('main.wview')!.ast);
    expect(pages.map((p) => p.id)).toEqual(['home', 'about', 'contact_me']);
    expect(setPageTitle(s, 'main.wview', pages[2]!.nodeId, 'Contact').ok).toBe(true);
    expect(movePage(s, 'main.wview', listPages(s.file('main.wview')!.ast)[2]!.nodeId, 0).ok).toBe(true);
    pages = listPages(s.file('main.wview')!.ast);
    expect(pages.map((p) => `${p.id}:${p.title}`)).toEqual(['contact_me:Contact', 'home:Home', 'about:About']);
    consistent(s);
    expect(deletePage(s, 'main.wview', pages[0]!.nodeId).ok).toBe(true);
    expect(deletePage(s, 'main.wview', listPages(s.file('main.wview')!.ast)[0]!.nodeId).ok).toBe(true);
    const r = deletePage(s, 'main.wview', listPages(s.file('main.wview')!.ast)[0]!.nodeId);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/at least one page/);
  });

  it('wrap, delete, edit text, and the design picker', () => {
    const s = load();
    const ast = s.file('main.wview')!.ast;
    const text = find(outline(ast), (n) => n.component === 'Text')!;
    expect(wrapElement(s, 'main.wview', text.nodeId, 'Card').ok).toBe(true);
    expect(s.file('main.wview')!.source).toMatch(/\/\/ @field intro\.bio "Introduction" multiline\n\s+Card \{/);
    // the Simple field follows the wrapped element
    expect(simpleFields(s.file('main.wview')!.ast).find((f) => f.key === 'intro.bio')).toMatchObject({ value: 'A short introduction about you.', locked: false });
    expect(setElementText(s, 'main.wview', text.nodeId, 'Hello {world}').ok).toBe(true);
    expect(s.file('main.wview')!.source).toContain('"Hello \\{world\\}"');
    expect(currentTheme(s.file('main.wview')!.ast)).toBe('sunset');
    expect(setDesign(s, 'main.wview', 'noir').ok).toBe(true);
    expect(currentTheme(s.file('main.wview')!.ast)).toBe('noir');
    expect(s.file('main.wview')!.source).toContain('import design Noir from "@webster/design/themes/noir"');
    expect(siteFields(s.file('main.wview')!.ast).design).toBe('Noir');
    expect(deleteNode(s, 'main.wview', text.nodeId).ok).toBe(true);
    expect(s.file('main.wview')!.source).not.toContain('Hello \\{world');
    consistent(s);
  });

  it('rejects invalid inspector values without changing the project', () => {
    const s = load();
    const btn = find(outline(s.file('main.wview')!.ast), (n) => n.component === 'Button')!;
    const before = s.file('main.wview')!.source;
    const r = setProp(s, 'main.wview', btn.nodeId, 'label', 'number', 'abc');
    expect(r.ok).toBe(false);
    expect(s.file('main.wview')!.source).toBe(before);
    const insp = inspectElement(s.file('main.wview')!.ast, btn.nodeId)!;
    const variant = insp.fields.find((f) => f.name === 'variant')!;
    expect(variant.editor).toBe('enum');
    expect(variant.options!.length).toBeGreaterThan(1);
    expect(setProp(s, 'main.wview', btn.nodeId, 'variant', 'enum', variant.options![1]!).ok).toBe(true);
    expect(inspectElement(s.file('main.wview')!.ast, btn.nodeId)!.events.find((e) => e.name === 'tap')!.handler).toBe('navigate home');
  });
});
