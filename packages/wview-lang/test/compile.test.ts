import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeSourceHash, decodeBundle, validateWir } from '@webster/wir';
import { isSystemComponent } from '@webster/components';
import { analyzeProject, compileProject, diagnosticCodes, explainDiagnostic, listStdlib, registerStdlib, unregisterStdlib } from '../src/index.js';
import { BRIEF_PROJECT, here } from './helpers.js';

describe('compileProject (brief example, language.md Appendix A)', () => {
  const r = compileProject({ files: BRIEF_PROJECT, entry: 'main.wview' });
  it('compiles and validates', () => {
    expect(r.ok).toBe(true);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(validateWir(r.wir, { isSystemComponent }).ok).toBe(true);
  });
  it('emits the documented WIR shape', () => {
    const w = r.wir!;
    expect(w.site).toEqual({ title: 'Jane Doe — Product Designer', description: 'Seoul-based designer', kind: 'portfolio', lang: 'ko-KR' });
    expect(Object.keys(w.components)).toEqual(['cards::ProjectCard']);
    expect(Object.keys(w.types)).toEqual(['Project', 'cards::Project']);
    expect(w.consts.map((c) => c.name)).toEqual(['projects']);
    expect(w.state.map((s) => s.name)).toEqual(['liked', 'filter']);
    expect(w.pages.map((p) => [p.id, p.title, p.slug])).toEqual([['home', 'Home', 'home']]);
    expect(w.assets.map((a) => [a.id, a.path, a.kind])).toEqual([['a0', 'wave.jpg', 'image'], ['a1', 'me.jpg', 'image']]);
    expect(w.sources).toEqual(['main.wview', 'cards.wcomp']);
    const button = JSON.stringify(w.pages[0]!.body);
    expect(button).toContain('{"n":"use","component":"cards::ProjectCard"');
    expect(button).toContain('{"s":"toggle","target":{"scope":"site","name":"liked"}}');
  });
  it('produces a decodable, deterministic bundle and manifest', () => {
    const again = compileProject({ files: { 'sunset.wdesign': BRIEF_PROJECT['sunset.wdesign'], 'cards.wcomp': BRIEF_PROJECT['cards.wcomp'], 'main.wview': BRIEF_PROJECT['main.wview'] }, entry: './main.wview' });
    expect(Buffer.from(again.bundle!).equals(Buffer.from(r.bundle!))).toBe(true);
    const dec = decodeBundle(r.bundle!, { validate: { isSystemComponent } });
    expect(dec.manifest).toEqual(r.manifest);
    expect(dec.manifest.compiler).toEqual({ name: '@webster/wview-lang', version: '1.0.0' });
    expect(dec.manifest.forms).toEqual([]);
    expect(dec.manifest.components).toEqual(['Avatar', 'Badge', 'Button', 'Card', 'FollowButton', 'Grid', 'Heading', 'Image', 'Link', 'Row', 'Section', 'ShareButton', 'Stack', 'Text']);
    const sh = computeSourceHash(Object.entries(BRIEF_PROJECT).map(([path, content]) => ({ path, content })));
    expect(dec.manifest.sourceHash).toBe(sh.sourceHash);
    expect(r.stats.bundleBytes).toBe(r.bundle!.length);
    expect(r.stats.pageCount).toBe(1);
  });
  it('sourceHash covers every project file, also files the entry never imports (wir.md §9.4, ADR-0844)', () => {
    const files = { ...BRIEF_PROJECT, 'drafts/unused.wview': BRIEF_PROJECT['main.wview']!, 'old.wcomp': 'webster 1.0\n// not imported\n' };
    const withUnused = compileProject({ files, entry: 'main.wview' });
    expect(withUnused.ok).toBe(true);
    const all = computeSourceHash(Object.entries(files).map(([path, content]) => ({ path, content })));
    expect(withUnused.manifest!.sourceHash).toBe(all.sourceHash);
    expect(withUnused.manifest!.sizes.sources).toBe(all.sourceBytes);
    // An edit to an unused file changes the hash (the server's compile cache key does the same).
    const edited = compileProject({ files: { ...files, 'old.wcomp': 'webster 1.0\n// edited\n' }, entry: 'main.wview' });
    expect(edited.manifest!.sourceHash).not.toBe(withUnused.manifest!.sourceHash);
    expect(edited.manifest!.contentHash).toBe(withUnused.manifest!.contentHash);
  });
  it('writes siteId / buildId when given', () => {
    const s = compileProject({ files: BRIEF_PROJECT, entry: 'main.wview', siteId: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', buildId: 'bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C5' });
    expect(s.manifest).toMatchObject({ siteId: 'sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', buildId: 'bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C5' });
  });
  it('emits source spans on request', () => {
    const s = compileProject({ files: BRIEF_PROJECT, entry: 'main.wview', options: { spans: true } });
    expect(s.wir!.pages[0]!.span).toEqual([0, 24, 1]);
    expect((s.wir!.pages[0]!.body[0] as { span?: unknown }).span).toEqual([0, 25, 3]);
  });
  it('accepts UTF-8 bytes', () => {
    const files = Object.fromEntries(Object.entries(BRIEF_PROJECT).map(([k, v]) => [k, new TextEncoder().encode(v)]));
    const s = compileProject({ files, entry: 'main.wview' });
    expect(Buffer.from(s.bundle!).equals(Buffer.from(r.bundle!))).toBe(true);
  });
});

describe('analyzeProject', () => {
  it('never throws and reports missing entries', () => {
    const a = analyzeProject({ files: {}, entry: 'main.wview' });
    expect(a.ok).toBe(false);
    expect(a.diagnostics[0]!.code).toBe('WV3016');
  });
  it('compiles every packages/wir fixture source', () => {
    const dir = join(here, '..', '..', 'wir', 'fixtures', 'sources');
    for (const n of readdirSync(dir)) {
      if (n.endsWith('.md')) continue;
      const files: Record<string, string> = { 'sunset.wdesign': BRIEF_PROJECT['sunset.wdesign'] };
      for (const f of readdirSync(join(dir, n))) files[f] = readFileSync(join(dir, n, f), 'utf8');
      expect(analyzeProject({ files, entry: 'main.wview' }).ok, n).toBe(true);
    }
  });
});

describe('stdlib registry', () => {
  it('lets other packages add @webster/... modules without compiler changes', () => {
    registerStdlib(
      '@webster/templates/hello',
      'webster 1.0\n\ntemplate Hello(name: string) {\n  site { kind: profile }\n  page home "Home" { Section(fill: viewport) { Heading(level: 1) { "Hello {name}" } } }\n}\n',
    );
    registerStdlib('@webster/design/themes/night', 'webster 1.0\n\ndesign Night {\n  color { primary: #4C6FFF }\n  mode dark { color { primary: #9DB0FF } }\n}\n');
    expect(listStdlib()).toContain('@webster/templates/hello');
    const r = compileProject({
      files: {
        'main.wview':
          'webster 1.0\n\nimport template Hello from "@webster/templates/hello"\nimport design Night from "@webster/design/themes/night"\n\nsite {\n  title: "Hi"\n  template: Hello(name: "Jane")\n  design: Night\n}\n',
      },
      entry: 'main.wview',
    });
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.wir!.site.template).toEqual({ name: 'Hello', from: '@webster/templates/hello' });
    expect(r.wir!.site.kind).toBe('profile');
    expect(r.wir!.design.chain).toEqual(['base', 'Night']);
    expect(r.wir!.consts.map((c) => c.name)).toEqual(['webster::templates::hello::name']);
    unregisterStdlib('@webster/templates/hello');
    unregisterStdlib('@webster/design/themes/night');
    expect(() => registerStdlib('nope', '')).toThrow();
  });

  it('@webster/themes/<name> is a deprecated alias of @webster/design/themes/<name> (M-2, V-6: WV6004)', () => {
    registerStdlib('@webster/design/themes/night', 'webster 1.0\n\ndesign Night {\n  color { primary: #4C6FFF }\n  mode dark { color { primary: #9DB0FF } }\n}\n');
    const site = (from: string) =>
      compileProject({
        files: { 'main.wview': `webster 1.0\n\nimport design Night from "${from}"\n\nsite {\n  title: "Hi"\n  design: Night\n}\n\npage home { Section(fill: viewport) { Text { "x" } } }\n` },
        entry: 'main.wview',
      });
    const canonical = site('@webster/design/themes/night');
    const alias = site('@webster/themes/night');
    expect(canonical.diagnostics.filter((d) => d.code === 'WV6004')).toEqual([]);
    const dep = alias.diagnostics.filter((d) => d.code === 'WV6004');
    expect(dep).toHaveLength(1);
    expect(dep[0]!.severity).toBe('warning');
    expect(dep[0]!.message).toBe('`@webster/themes/…` is deprecated since 1.0 and will be removed in 2.0');
    expect(dep[0]!.hint).toBe('import from "@webster/design/themes/night" instead');
    expect(alias.ok).toBe(true);
    expect(alias.wir!.design).toEqual(canonical.wir!.design); // the same module, not a second copy
    expect(site('@webster/themes/nope').diagnostics.map((d) => d.code)).toContain('WV3016');
    unregisterStdlib('@webster/design/themes/night');
  });
});

describe('templates', () => {
  it('expands template pages, slots and fills at compile time', () => {
    const r = compileProject({
      entry: 'main.wview',
      files: {
        'main.wview': 'webster 1.0\n\nimport template T from "./t.wtemplate"\n\nsite {\n  title: "x"\n  template: T(name: "Jane")\n}\n\nfill intro { Text { "hi" } }\nfill items = ["a", "b"]\n\npage extra { Section { Text { "e" } } }\n',
        't.wtemplate': 'webster 1.0\n\ntemplate T(name: string) {\n  slot intro\n  slot items: list<string>\n  page home { Section(fill: viewport) { Heading(level: 1) { name } slot intro for i in items key i { Tag { i } } } }\n}\n',
      },
    });
    expect(r.ok).toBe(true);
    const w = r.wir!;
    expect(w.pages.map((p) => p.id)).toEqual(['home', 'extra']);
    expect(w.consts.map((c) => c.name)).toEqual(['t::name', 't::items']);
    const body = JSON.stringify(w.pages[0]!.body);
    expect(body).toContain('{"n":"text","value":{"k":"lit","t":"string","v":"hi"}}');
    expect(body).toContain('{"k":"var","scope":"const","name":"t::items"}');
  });
});

describe('diagnostic registry', () => {
  it('covers every code of language.md §14 and design.md §15', () => {
    const spec = readFileSync(join(here, '..', '..', '..', 'docs', 'spec', 'language.md'), 'utf8') + readFileSync(join(here, '..', '..', '..', 'docs', 'spec', 'design.md'), 'utf8');
    const codes = new Set([...spec.matchAll(/\| (WV\d{4}) \|/g)].map((m) => m[1]!));
    codes.delete('WV4050'); // retired
    const mine = new Set(diagnosticCodes());
    for (const c of codes) expect(mine.has(c), c).toBe(true);
    expect(explainDiagnostic('wv3005')?.severity).toBe('error');
    expect(explainDiagnostic('WV9999')).toBeUndefined();
  });
});

describe('core is platform-neutral', () => {
  it('src uses no Node built-ins', () => {
    const dir = join(here, '..', 'src');
    for (const f of readdirSync(dir)) {
      const t = readFileSync(join(dir, f), 'utf8');
      expect(/from ['"]node:|require\(|process\.|\bBuffer\b|__dirname/.test(t), f).toBe(false);
    }
  });
});
