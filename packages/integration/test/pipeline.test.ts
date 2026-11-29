import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { compileProject, registerStdlibModules } from '@webster/wview-lang';
import { THEME_STDLIB, THEME_STDLIB_DESIGN_PATHS } from '@webster/design';
import { createRuntime } from '@webster/runtime';
import { WebsterPage } from '@webster/renderer-web';

registerStdlibModules({ ...THEME_STDLIB, ...THEME_STDLIB_DESIGN_PATHS });

const host: any = {
  invoke: async () => ({ ok: true }), navigatePage: async () => ({ ok: true }), openUrl: async () => ({ ok: true }),
  share: async () => ({ ok: true }), copy: async () => ({ ok: true }), toast() {}, assetUrl: (a: any) => '/a/' + (a?.id ?? a),
  getViewer: () => null, reportDiagnostic() {}, now: () => 0,
  getSiteContext: () => ({ siteId: 'sit_x', pageId: 'home', buildId: 'bld_x', ownerId: 'usr_x', kind: 'portfolio', mode: 'standalone' }),
};

describe('cross-package pipeline: source -> compiler -> .wvb -> runtime -> web SSR', () => {
  for (const name of Object.keys(THEME_STDLIB)) {
    it(`theme ${name} compiles with the real compiler`, () => {
      const dn = THEME_STDLIB[name]!.match(/design\s+([A-Za-z_][A-Za-z0-9_]*)/)![1];
      const src = `webster 1.0\nimport design ${dn} from "${name}"\nsite { title: "T"\n design: ${dn} }\npage home "Home" { Section(fill: viewport) { Heading(level: 1) { "Hello" } } }\n`;
      const r = compileProject({ files: { 'main.wview': src }, entry: 'main.wview' });
      expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    });
  }
  const root = new URL('../../conformance/cases/fixtures/', import.meta.url);
  for (const dir of readdirSync(root).filter((d) => !d.includes('.'))) {
    it(`fixture ${dir} renders every page`, () => {
      const files: Record<string, string> = {};
      let entry = '';
      for (const f of readdirSync(new URL(dir + '/input/', root))) {
        files[f] = readFileSync(new URL(dir + '/input/' + f, root), 'utf8');
        if (f.endsWith('.wview')) entry = f;
      }
      const r = compileProject({ files, entry });
      expect(r.ok).toBe(true);
      const rt = createRuntime({ bundle: r.bundle!, host, mode: 'standalone' } as any);
      for (const p of r.manifest!.pages) {
        const html = renderToStaticMarkup(createElement(WebsterPage as any, { instance: rt, pageKey: p.id }));
        expect(html).toContain('wv-');
        expect(html).not.toMatch(/<script/i);
      }
    });
  }
});
