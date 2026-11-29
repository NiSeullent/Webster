/**
 * The sample sites of /samples (Master Order Art. 12): every project compiles with the real compiler (with the
 * official stdlib registered exactly as `wv` does), renders every page through runtime + renderer-web SSR, and
 * compiles with the `wv` CLI. The server seeder publishes them through the sandbox (server/internal/business).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { compileProject } from '@webster/wview-lang';
import { createRuntime } from '@webster/runtime';
import { WebsterPage } from '@webster/renderer-web';
import type { PlatformHost } from '@webster/wir';
import { ROOT, registerOfficial } from './helpers.js';

const SAMPLES = join(ROOT, '..', '..', 'samples');
const WV = join(ROOT, '..', 'cli', 'dist', 'wv.mjs');

const EXPECTED: Record<string, { kind: string; pages: string[] }> = {
  personal: { kind: 'profile', pages: ['home', 'work', 'today', 'guestbook'] },
  company: { kind: 'business', pages: ['home', 'about', 'team', 'careers', 'contact', 'product'] },
  creator: { kind: 'portfolio', pages: ['home', 'releases', 'shows', 'merch'] },
  story: { kind: 'story', pages: ['start', 'warmup', 'race', 'finish', 'ahead'] },
  shop: { kind: 'business', pages: ['home', 'shop', 'story', 'contact'] },
  restaurant: { kind: 'business', pages: ['home', 'menu', 'visit', 'contact', 'class'] },
};

function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(wview|wcomp|wdesign|wtemplate)$/.test(f)) out[relative(dir, p)] = readFileSync(p, 'utf8'); // images are assets, not sources
    }
  };
  walk(dir);
  return out;
}

const host = {
  invoke: async () => ({ ok: true }), navigatePage: async () => ({ ok: true }), openUrl: async () => ({ ok: true }),
  share: async () => ({ ok: true }), copy: async () => ({ ok: true }), toast() {}, assetUrl: () => '', getViewer: () => null,
  getSiteContext: () => ({ siteId: 'sit_01JC0000000000000000000000', pageId: 'home', buildId: 'bld_01JC0000000000000000000000', ownerId: 'usr_01JC0000000000000000000000', kind: 'page', mode: 'standalone' }),
  reportDiagnostic() {}, now: () => Date.parse('2026-11-29T10:00:00Z'),
} as unknown as PlatformHost;

describe('sample sites', () => {
  it('are the six projects of Master Order Art. 12', () => {
    expect(readdirSync(SAMPLES).filter((d) => statSync(join(SAMPLES, d)).isDirectory()).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const [name, want] of Object.entries(EXPECTED)) {
    it(`${name} compiles, renders every page and uses a .wcomp or .wdesign or an official template`, () => {
      registerOfficial();
      const src = files(join(SAMPLES, name));
      expect(Object.keys(src)).toContain('main.wview');
      expect(Object.keys(src).some((p) => /\.(wcomp|wdesign)$/.test(p)) || /@webster\/templates\//.test(src['main.wview']!)).toBe(true);
      const r = compileProject({ files: src, entry: 'main.wview' });
      expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(r.diagnostics.filter((d) => d.severity === 'warning')).toEqual([]);
      expect(r.wir!.site.kind).toBe(want.kind);
      expect(r.manifest!.pages.map((p) => p.id)).toEqual(want.pages);
      const rt = createRuntime({ bundle: r.bundle!, host, mode: 'standalone' });
      for (const p of want.pages) {
        const html = renderToStaticMarkup(createElement(WebsterPage, { instance: rt, pageKey: p }));
        expect(html, p).toContain(`data-wv-page="${p}"`);
        expect(html, p).not.toContain('class="wv-boundary"');
      }
    });
  }

  it('compile with the wv CLI', () => {
    expect(existsSync(WV), `${WV} missing: run pnpm --filter @webster/cli build`).toBe(true);
    for (const name of Object.keys(EXPECTED)) {
      const out = execFileSync(process.execPath, [WV, 'check', join(SAMPLES, name)], { encoding: 'utf8' });
      expect(out, name).toMatch(/: ok/);
    }
  });
});
