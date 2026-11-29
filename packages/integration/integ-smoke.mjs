import { compileProject, registerStdlibModules } from '@webster/wview-lang';
import { THEME_STDLIB, THEME_STDLIB_DESIGN_PATHS } from '@webster/design';
import { readFileSync } from 'node:fs';
import { createRuntime } from '@webster/runtime';
import { WebsterPage } from '@webster/renderer-web';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
registerStdlibModules({ ...THEME_STDLIB, ...THEME_STDLIB_DESIGN_PATHS });
let fails = 0;
for (const name of Object.keys(THEME_STDLIB)) {
  const theme = name.split('/').pop();
  const dn = THEME_STDLIB[name].match(/design\s+([A-Za-z_][A-Za-z0-9_]*)/)[1];
  const src = `webster 1.0\nimport design ${dn} from "${name}"\nsite { title: "Theme ${theme}"\n design: ${dn} }\npage home "Home" { Section(fill: viewport) { Heading(level: 1) { "Hello" } Text { "body" } } }\n`;
  const r = compileProject({ files: { 'main.wview': src }, entry: 'main.wview' });
  const errs = r.diagnostics.filter(d => d.severity === 'error');
  if (!r.ok) { fails++; console.log('THEME FAIL', theme, errs.slice(0,3).map(d=>d.code+' '+d.message)); }
  else console.log('theme ok', theme, 'warnings', r.diagnostics.length);
}
import { readdirSync } from 'node:fs';
const root = new URL('../conformance/cases/fixtures/', import.meta.url);
for (const dir of readdirSync(root).filter(d => !d.includes('.'))) {
  const files = {}; let entry;
  for (const f of readdirSync(new URL(dir + '/input/', root))) { files[f] = readFileSync(new URL(dir + '/input/' + f, root), 'utf8'); if (f.endsWith('.wview')) entry = f; }
  const r = compileProject({ files, entry });
  if (!r.ok) { fails++; console.log('FIXTURE FAIL', dir, r.diagnostics.filter(d=>d.severity==='error').slice(0,3)); continue; }
  const host = { invoke: async()=>({ok:true}), navigatePage: async()=>({ok:true}), openUrl: async()=>({ok:true}), share: async()=>({ok:true}), copy: async()=>({ok:true}), toast(){}, assetUrl: (a)=>'/a/'+(a?.id??a), getViewer: ()=>null, getSiteContext: ()=>({siteId:'sit_x',pageId:'home',buildId:'bld_x',ownerId:'usr_x',kind:'portfolio',mode:'standalone'}), reportDiagnostic(d){ console.log('  diag', d.code, d.message) }, now: ()=>Date.now() };
  const rt = createRuntime({ bundle: r.bundle, host, mode: 'standalone' });
  const pages = r.manifest.pages.map(p => p.id);
  for (const pk of pages) {
    const html = renderToStaticMarkup(createElement(WebsterPage, { instance: rt, pageKey: pk }));
    console.log('fixture', dir, 'page', pk, 'html', html.length, html.includes('wv-') ? 'wv-markup' : 'NO-MARKUP');
  }
}
process.exit(fails ? 1 : 0);
