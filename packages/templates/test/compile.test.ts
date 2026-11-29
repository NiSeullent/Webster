import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEMES } from '@webster/design';
import { LIBRARIES, LIBRARY_SOURCES, STARTER_SOURCES, TEMPLATES, TEMPLATE_SOURCES, TEMPLATE_STDLIB, catalogSlots, personalizeStarter } from '../src/index.js';
import { ROOT, compileMain, errors, fixture } from './helpers.js';
import { COMPONENTS } from '@webster/components';

const REGISTRY = new Map(COMPONENTS.map((c) => [c.name, { props: new Set(c.props.map((p) => p.name)), events: new Set(c.events.map((e) => e.name)) }]));

function registryViolations(wir: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string): void => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}/${i}`));
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.n === 'el' && typeof o.type === 'string') {
        const spec = REGISTRY.get(o.type);
        if (!spec) out.push(`${path}: unknown component ${o.type}`);
        else {
          for (const k of Object.keys((o.props as object) ?? {})) if (!spec.props.has(k)) out.push(`${path}: ${o.type}.${k}`);
          for (const k of Object.keys((o.on as object) ?? {})) if (!spec.events.has(k)) out.push(`${path}: ${o.type} on ${k}`);
        }
      }
      for (const [k, x] of Object.entries(o)) walk(x, `${path}/${k}`);
    }
  };
  walk(wir, '');
  return out;
}

describe('catalog', () => {
  it('has at least ten templates with distinct themes and three libraries', () => {
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(10);
    expect(new Set(TEMPLATES.map((t) => t.theme)).size).toBe(TEMPLATES.length);
    for (const t of TEMPLATES) expect(THEMES.some((x) => x.id === t.theme), t.id).toBe(true);
    expect(LIBRARIES.length).toBeGreaterThanOrEqual(3);
  });

  it('matches the files on disk', () => {
    const ids = (dir: string, ext: string) => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length)).sort();
    expect(ids('templates', '.wtemplate')).toEqual(TEMPLATES.map((t) => t.id).sort());
    expect(ids('starters', '.wview')).toEqual(TEMPLATES.map((t) => t.id).sort());
    expect(ids('lib', '.wcomp')).toEqual(LIBRARIES.map((l) => l.id).sort());
    expect(Object.keys(TEMPLATE_STDLIB).sort()).toEqual([
      ...LIBRARIES.map((l) => `@webster/ui/${l.id}`),
      ...TEMPLATES.map((t) => `@webster/templates/${t.id}`),
    ].sort());
  });

  it('declares each template and library component it lists', () => {
    for (const t of TEMPLATES) expect(TEMPLATE_SOURCES[t.id], t.id).toMatch(new RegExp(`^template ${t.template}\\b`, 'm'));
    for (const t of TEMPLATES) expect(TEMPLATE_SOURCES[t.id], t.id).toContain(`import design `);
    for (const l of LIBRARIES) {
      for (const c of l.components) expect(LIBRARY_SOURCES[l.id], `${l.id}.${c}`).toMatch(new RegExp(`^component ${c}\\b`, 'm'));
      for (const ty of l.types) expect(LIBRARY_SOURCES[l.id], `${l.id}.${ty}`).toMatch(new RegExp(`^type ${ty} =`, 'm'));
    }
  });

  it('starters mark the title argument and their catalog slots', () => {
    for (const t of TEMPLATES) {
      const s = STARTER_SOURCES[t.id]!;
      expect(s, t.id).toMatch(/\/\/ webster:title$/m);
      expect(s, t.id).toMatch(/^ {2}title: ".*"$/m);
      expect(s, t.id).toMatch(new RegExp(`^ {2}kind: ${t.kind}$`, 'm'));
      expect(s, t.id).toContain(`import template ${t.template} from "@webster/templates/${t.id}"`);
      expect(catalogSlots(s), t.id).toEqual([...t.catalog]);
    }
  });
});

describe('every starter compiles with the real compiler', () => {
  for (const t of TEMPLATES) {
    it(t.id, () => {
      const r = compileMain(STARTER_SOURCES[t.id]!);
      expect(errors(r)).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.diagnostics.filter((d) => d.severity === 'warning')).toEqual([]);
      expect(r.manifest!.pages.map((p) => p.id)).toEqual([...t.pages]);
      expect(r.manifest!.pages[0]!.id).toBe(t.thumbnailPage);
      expect([...r.manifest!.forms].sort()).toEqual([...t.forms].sort());
      expect(r.wir!.site.kind).toBe(t.kind);
      // The first page starts with a full-canvas Section (vertical-first, WV4201 never fires).
      expect(r.diagnostics.some((d) => d.code === 'WV4201')).toBe(false);
      // The compiler does not report diagnostics inside stdlib (template) code, so check the output directly: every
      // system component uses only registry props and events (the runtime drops others; the server's WIR
      // verification rejects them, ADR-0833). Found by A10: gallery's swatch Box had an unknown `label`.
      expect(registryViolations(r.wir)).toEqual([]);
    });
  }

  it('a personalized starter compiles and carries the title into the template', () => {
    for (const t of TEMPLATES) {
      const src = personalizeStarter(STARTER_SOURCES[t.id]!, 'Ünïcode "Q" {brace} 가게');
      expect(src).toContain('title: "Ünïcode \\"Q\\" \\{brace\\} 가게"');
      expect(src).toMatch(/: "Ünïcode \\"Q\\" \\\{brace\\\} 가게",?\s+\/\/ webster:title$/m);
      const r = compileMain(src);
      expect(errors(r), t.id).toEqual([]);
      expect(r.wir!.site.title).toBe('Ünïcode "Q" {brace} 가게');
    }
  });
});

describe('every component library compiles in a showcase site', () => {
  for (const l of LIBRARIES) {
    it(l.id, () => {
      const src = fixture(`lib-${l.id}.wview`);
      for (const c of l.components) expect(src, c).toContain(`${c}(`);
      const r = compileMain(src);
      expect(errors(r)).toEqual([]);
      expect(r.ok).toBe(true);
    });
  }
});

describe('starter copies', () => {
  it('packages/cli/templates and server/internal/sites/starters hold byte-identical copies', () => {
    for (const t of TEMPLATES) {
      for (const dir of [join(ROOT, '..', 'cli', 'templates'), join(ROOT, '..', '..', 'server', 'internal', 'sites', 'starters')]) {
        expect(readFileSync(join(dir, `${t.id}.wview`), 'utf8'), `${dir}/${t.id}.wview`).toBe(STARTER_SOURCES[t.id]);
      }
    }
  });
  it('starter images (starter-assets/) are copied byte-identically and every asset("…") of a starter is bundled', () => {
    const own = join(ROOT, 'starter-assets');
    const list = (d: string): string[] =>
      existsSync(d) ? readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(d, join(e.parentPath, e.name))).sort() : [];
    const mine = list(own);
    expect(mine.length).toBeGreaterThan(0);
    for (const dir of [join(ROOT, '..', 'cli', 'template-assets'), join(ROOT, '..', '..', 'server', 'internal', 'sites', 'starter_assets')]) {
      expect(list(dir), dir).toEqual(mine);
      for (const f of mine) expect(readFileSync(join(dir, f)).equals(readFileSync(join(own, f))), `${dir}/${f}`).toBe(true);
    }
    for (const [id, src] of Object.entries(STARTER_SOURCES)) {
      for (const m of src.matchAll(/asset\("([^"]+)"\)/g)) expect(mine, `${id}: ${m[1]}`).toContain(`${id}/${m[1]}`);
    }
    for (const f of mine) {
      const b = readFileSync(join(own, f));
      expect(b.length, f).toBeLessThan(64 * 1024); // small, bundled with the CLI and the server
      expect(b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])), f).toBe(true);
    }
  });
});

describe('template errors are reported against the template', () => {
  it('a missing required parameter is WV3035', () => {
    const r = compileMain('webster 1.0\nimport template Shop from "@webster/templates/shop"\nsite { title: "x", template: Shop() }\n');
    expect(r.ok).toBe(false);
    expect(r.diagnostics.some((d) => d.code === 'WV3035')).toBe(true);
  });
  it('a fill of the wrong type is rejected', () => {
    const r = compileMain('webster 1.0\nimport template Shop from "@webster/templates/shop"\nsite { title: "x", template: Shop(name: "x") }\nfill products = [{ id: 1 }]\n');
    expect(r.ok).toBe(false);
  });
  it('a site page overrides a template page (WV4404 info)', () => {
    const r = compileMain('webster 1.0\nimport template Shop from "@webster/templates/shop"\nsite { title: "x", template: Shop(name: "x") }\npage story "Story" { Section(fill: viewport) { Heading(level: 1) { "mine" } } }\n');
    expect(errors(r)).toEqual([]);
    expect(r.diagnostics.some((d) => d.code === 'WV4404')).toBe(true);
    expect(r.manifest!.pages.map((p) => p.id)).toEqual(['home', 'shop', 'story', 'contact']);
  });
});
