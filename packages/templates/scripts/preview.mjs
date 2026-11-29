#!/usr/bin/env node
// Development helper: renders starters (or sample projects) through the real compiler, runtime and renderer-web SSR
// into static HTML, one 390×844 canvas per page, and screenshots them with Chromium (deviceScaleFactor 1).
//   node scripts/preview.mjs <out-dir> [starter-name | path/to/project-dir]…
// Screenshots: <out-dir>/<name>-<page>-<n>.png (n = viewport index while scrolling the page).
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { compileProject, registerStdlibModules } from '@webster/wview-lang';
import { THEME_STDLIB, THEME_STDLIB_DESIGN_PATHS } from '@webster/design';
import { createRuntime } from '@webster/runtime';
import { WebsterCanvas, WebsterPage } from '@webster/renderer-web';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const map = { ...THEME_STDLIB, ...THEME_STDLIB_DESIGN_PATHS };
for (const f of readdirSync(join(root, 'templates'))) map[`@webster/templates/${f.replace(/\.wtemplate$/, '')}`] = { source: readFileSync(join(root, 'templates', f), 'utf8'), kind: 'wtemplate' };
for (const f of readdirSync(join(root, 'lib'))) map[`@webster/ui/${f.replace(/\.wcomp$/, '')}`] = { source: readFileSync(join(root, 'lib', f), 'utf8'), kind: 'wcomp' };
registerStdlibModules(map);

const [out, ...names] = process.argv.slice(2);
if (!out) throw new Error('usage: preview.mjs <out-dir> [names…]');
mkdirSync(out, { recursive: true });
const targets = names.length ? names : readdirSync(join(root, 'starters')).map((f) => f.replace(/\.wview$/, ''));

function project(name) {
  if (name.includes('/')) {
    const files = {};
    const walk = (d) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(wview|wcomp|wdesign|wtemplate)$/.test(f)) files[relative(name, p)] = readFileSync(p, 'utf8');
      }
    };
    walk(name);
    return { label: basename(name), files, entry: 'main.wview' };
  }
  return { label: name, files: { 'main.wview': readFileSync(join(root, 'starters', name + '.wview'), 'utf8') }, entry: 'main.wview' };
}

const host = {
  invoke: async () => ({ ok: true }), navigatePage: async () => ({ ok: true }), openUrl: async () => ({ ok: true }),
  share: async () => ({ ok: true }), copy: async () => ({ ok: true }), toast() {}, assetUrl: () => '', getViewer: () => null,
  getSiteContext: () => ({ siteId: 'sit_01JC0000000000000000000000', pageId: 'home', buildId: 'bld_01JC0000000000000000000000', ownerId: 'usr_01JC0000000000000000000000', kind: 'page', mode: 'standalone' }),
  reportDiagnostic(d) { if (d.severity === 'error') console.log('  runtime', d.code, d.message); }, now: () => Date.parse('2026-11-29T10:00:00Z'),
};

const shots = [];
for (const name of targets) {
  const p = project(name);
  const r = compileProject({ files: p.files, entry: p.entry });
  if (!r.ok) {
    console.log('FAIL', name, r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.file}:${d.range?.start?.line} ${d.message}`));
    continue;
  }
  const rt = createRuntime({ bundle: r.bundle, host, mode: 'standalone' });
  for (const pg of r.manifest.pages) {
    const page = createElement(WebsterPage, { instance: rt, pageKey: pg.id });
    const scroller = createElement('div', { id: 'scroller', style: { position: 'absolute', inset: 0, overflowY: 'auto' } }, page);
    const html = renderToStaticMarkup(createElement(WebsterCanvas, { instance: rt, pageKey: pg.id, style: { width: '390px', height: '844px' } }, scroller));
    const file = join(out, `${p.label}-${pg.id}.html`);
    writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}</style></head><body>${html}</body></html>`);
    shots.push({ file, base: join(out, `${p.label}-${pg.id}`) });
  }
  console.log('ok', name, r.manifest.pages.map((x) => x.id).join(','));
}

const require = createRequire(import.meta.url);
const { chromium } = require('/opt/node-tools/node_modules/playwright');
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const tab = await ctx.newPage();
for (const s of shots) {
  await tab.goto('file://' + s.file);
  const total = await tab.evaluate(() => document.getElementById('scroller').scrollHeight);
  for (let i = 0, y = 0; y < total && i < 6; i++, y += 844) {
    await tab.evaluate((yy) => { document.getElementById('scroller').scrollTop = yy; }, y);
    await tab.screenshot({ path: `${s.base}-${i}.png` });
  }
}
await browser.close();
console.log(`screenshots in ${out}`);
