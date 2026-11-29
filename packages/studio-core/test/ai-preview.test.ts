import { describe, expect, it } from 'vitest';
import { createRuntime, type WebsterRuntime } from '@webster/runtime';
import { sha256Hex, utf8Encode, type PlatformHost, type RenderNode } from '@webster/wir';
import { parse } from '@webster/wview-lang';
import {
  LanguageClient,
  Studio,
  applySuggestion,
  buildFromTemplate,
  compilePreview,
  currentFileHashes,
  diffFiles,
  diffLines,
  hunks,
  inProcessTransport,
  nodeAtPosition,
  resolveRenderKey,
  reviewSuggestion,
  spanLocation,
  staleFiles,
  type AiSuggestionLike,
} from '../src/index.js';

const SRC = buildFromTemplate('business', {});

describe('AI patch application', () => {
  const suggestion = (files: AiSuggestionLike['files'], status: AiSuggestionLike['status'] = 'ready'): AiSuggestionLike => ({ id: 'aig_1', status, summary: 'Add a product section', files });

  it('shows a diff against the working copy, applies on demand as one undoable ai transaction', () => {
    const s = new Studio();
    s.load([{ path: 'main.wview', content: SRC, revision: 3 }]);
    const next = SRC.replace('page contact "Contact" {', 'page products "Products" {\n  Section(padding: $space.lg) {\n    Heading(level: 2) { "Products" }\n  }\n}\n\npage contact "Contact" {');
    const sug = suggestion([
      { path: 'main.wview', content: next, change: 'modified' },
      { path: 'parts.wcomp', content: 'webster 1.0\n', change: 'added' },
    ]);
    const review = reviewSuggestion(s, sug);
    expect(review.map((d) => `${d.path}:${d.status}`)).toEqual(['main.wview:modified', 'parts.wcomp:added']);
    expect(review[0]!.added).toBe(6);
    expect(review[0]!.removed).toBe(0);
    // nothing changed before Apply
    expect(s.file('main.wview')!.source).toBe(SRC);
    applySuggestion(s, sug);
    expect(s.file('main.wview')!.source).toBe(next);
    expect(s.file('parts.wcomp')).toBeDefined();
    expect(s.history().undo.at(-1)).toMatchObject({ origin: 'ai', label: 'AI: Add a product section' });
    expect(s.getState().dirty).toEqual(['main.wview', 'parts.wcomp']);
    expect(compilePreview(s.sources()).ok).toBe(true);
    s.undo();
    expect(s.file('main.wview')!.source).toBe(SRC);
    expect(s.file('parts.wcomp')).toBeUndefined();
  });

  it('is stale over a working copy that changed since the suggestion was made, and does not overwrite it (A5.7)', () => {
    const s = new Studio();
    s.load([{ path: 'main.wview', content: SRC, revision: 3 }]);
    const next = SRC.replace('page contact "Contact" {', 'page products "Products" {\n  Section {\n    Heading(level: 2) { "Products" }\n  }\n}\n\npage contact "Contact" {');
    const sug = suggestion([
      { path: 'main.wview', content: next, change: 'modified', base_hash: sha256Hex(utf8Encode(SRC)) },
      { path: 'parts.wcomp', content: 'webster 1.0\n', change: 'added', base_hash: null },
    ]);
    expect(staleFiles(s, sug)).toEqual([]);
    expect(currentFileHashes(s, sug)).toEqual([
      { path: 'main.wview', hash: sha256Hex(utf8Encode(SRC)) },
      { path: 'parts.wcomp', hash: null },
    ]);
    // the user edits the headline after the suggestion was made
    const edited = SRC.replace('page contact "Contact" {', 'page contact "Contact us" {');
    s.applyPatch([{ path: 'main.wview', content: edited }], 'edit', 'code');
    const undoDepth = s.history().undo.length;
    expect(staleFiles(s, sug)).toEqual(['main.wview']);
    const r = applySuggestion(s, sug);
    expect(r).toEqual({ ok: false, reason: 'stale', paths: ['main.wview'] });
    expect(s.file('main.wview')!.source).toBe(edited);
    expect(s.file('parts.wcomp')).toBeUndefined();
    expect(s.history().undo.length).toBe(undoDepth);
    // an added file that now exists is stale too
    s.createFile('parts.wcomp', 'webster 1.0\n// mine\n');
    expect(staleFiles(s, sug)).toEqual(['main.wview', 'parts.wcomp']);
    // suggestions without base hashes (stored before A5.7) are not checked
    expect(applySuggestion(s, suggestion([{ path: 'main.wview', content: next, change: 'modified' }]))).toEqual({ ok: true });
  });

  it('refuses rejected suggestions and invalid paths', () => {
    const s = new Studio();
    s.load([{ path: 'main.wview', content: SRC, revision: 1 }]);
    expect(() => applySuggestion(s, suggestion([], 'rejected'))).toThrow(/rejected/);
    expect(() => applySuggestion(s, suggestion([{ path: '../etc/passwd.wview', content: 'x', change: 'added' }]))).toThrow(/invalid path/);
    expect(s.history().undo.length).toBe(0);
  });
});

describe('diff', () => {
  it('produces minimal line diffs and compact hunks', () => {
    const a = 'a\nb\nc\nd\ne\nf\ng\nh\n';
    const b = 'a\nb\nX\nd\ne\nf\ng\nh\nI\n';
    const d = diffLines(a, b);
    expect(d.filter((l) => l.op !== 'eq').map((l) => `${l.op}:${l.text}`)).toEqual(['del:c', 'add:X', 'add:I']);
    const h = hunks(d, 1);
    expect(h.some((x) => x.op === 'skip')).toBe(true);
    expect(diffFiles({ 'a.wview': 'x' }, { 'b.wview': 'y' }).map((f) => f.status)).toEqual(['removed', 'added']);
  });
});

describe('preview: click-to-select through RenderNode identity paths', () => {
  const host = new Proxy({}, { get: () => () => Promise.resolve({ ok: true }) }) as unknown as PlatformHost;

  function render(src: string): { rt: WebsterRuntime; keys: { page: string; key: string; type: string }[]; wir: NonNullable<ReturnType<typeof compilePreview>['wir']> } {
    const r = compilePreview({ 'main.wview': src });
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const rt = createRuntime({ wir: r.wir!, host, mode: 'preview' });
    const keys: { page: string; key: string; type: string }[] = [];
    for (const p of r.wir!.pages) {
      const commit = rt.render(p.id);
      const walk = (n: RenderNode, path: string): void => {
        for (const c of n.children) {
          const k = path ? `${path}/${c.key}` : c.key;
          if (c.type !== '#text') keys.push({ page: p.id, key: k, type: c.type });
          walk(c, k);
        }
      };
      walk(commit.root, '');
    }
    return { rt, keys, wir: r.wir! };
  }

  it('maps every rendered element of the templates back to its source element', () => {
    const src = `webster 1.0

site { title: "T" }

const items: list<string> = ["a", "b"]

state { shown: bool = true }

page home "Home" {
  Section(fill: viewport) {
    Stack(gap: $space.md) {
      Heading(level: 1) { "Hi" }
      if shown {
        Badge { "on" }
        Text { "two" }
      } else {
        Text { "off" }
      }
      for it in items key it {
        Card {
          Text { it }
        }
      }
      Card {
        Text { "x" }
      }
    }
  }
}
`;
    for (const source of [src, SRC, buildFromTemplate('profile', {})]) {
      const { keys, wir } = render(source);
      expect(keys.length).toBeGreaterThan(5);
      const ast = parse('main.wview', source).ast;
      for (const k of keys) {
        const node = resolveRenderKey(wir, k.page, k.key);
        expect(node, `${k.page} ${k.key}`).toBeDefined();
        // renderer-synthesised children (e.g. a Form's submit button) resolve to their element
        if (node!.n === 'el' && !/\/[a-z]+$/.test(k.key)) expect(node!.type, k.key).toBe(k.type);
        const loc = spanLocation(wir, node!.span)!;
        expect(loc.file).toBe('main.wview');
        const id = nodeAtPosition(ast, source, loc.line, loc.col);
        expect(id, k.key).toBeDefined();
      }
    }
  });
});

describe('language service protocol', () => {
  it('serves compile, diagnostics, hover, completions and format through the worker protocol', async () => {
    const c = new LanguageClient(inProcessTransport());
    await c.request({ op: 'update', files: { 'main.wview': SRC }, version: 7 });
    const comp = await c.request({ op: 'compile' });
    expect(comp.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(comp.version).toBe(7);
    expect(comp.site!.pages.map((p) => p.id)).toEqual(['home', 'services', 'contact']);
    const off = SRC.indexOf('Heading') + 2;
    const hover = await c.request({ op: 'hover', file: 'main.wview', offset: off });
    expect(hover?.contents).toMatch(/Heading/);
    const at = SRC.indexOf('Heading(level: 1)') + 'Heading('.length;
    const items = await c.request({ op: 'completions', file: 'main.wview', offset: at });
    expect(items.some((i) => i.label === 'textAlign')).toBe(true);
    expect(items.some((i) => i.label === 'level')).toBe(false); // already set
    await c.request({ op: 'update', files: { 'main.wview': SRC.replace('alt', 'alt').replace('Heading(level: 1)', 'Heading(level: "one")') }, version: 8 });
    const diag = await c.request({ op: 'diagnostics' });
    expect(diag.diagnostics.some((d) => d.severity === 'error')).toBe(true);
    await c.request({ op: 'update', files: { 'main.wview': 'webster 1.0\nsite {title:"x"}\npage home {Text{"a"}}\n' }, version: 9 });
    const f = await c.request({ op: 'format', file: 'main.wview' });
    expect(f.text).toContain('site { title: "x" }');
    expect(f.changed).toBe(true);
    await expect(c.request({ op: 'format', file: 'nope.wview' })).rejects.toThrow(/no file/);
  });
});
