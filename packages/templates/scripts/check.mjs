#!/usr/bin/env node
// Development helper: compiles every starter (and therefore every template and library) with the real compiler and
// prints all diagnostics. `node scripts/check.mjs [name…]`. Tests do the same with assertions.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProject, registerStdlibModules } from '@webster/wview-lang';
import { THEME_STDLIB, THEME_STDLIB_DESIGN_PATHS } from '@webster/design';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const map = { ...THEME_STDLIB, ...THEME_STDLIB_DESIGN_PATHS };
for (const f of readdirSync(join(root, 'templates'))) map[`@webster/templates/${f.replace(/\.wtemplate$/, '')}`] = { source: readFileSync(join(root, 'templates', f), 'utf8'), kind: 'wtemplate' };
for (const f of readdirSync(join(root, 'lib'))) map[`@webster/ui/${f.replace(/\.wcomp$/, '')}`] = { source: readFileSync(join(root, 'lib', f), 'utf8'), kind: 'wcomp' };
registerStdlibModules(map);

const only = process.argv.slice(2);
let bad = 0;
for (const f of readdirSync(join(root, 'starters')).sort()) {
  const name = f.replace(/\.wview$/, '');
  if (only.length && !only.includes(name)) continue;
  const t0 = performance.now();
  const r = compileProject({ files: { 'main.wview': readFileSync(join(root, 'starters', f), 'utf8') }, entry: 'main.wview' });
  const ms = Math.round(performance.now() - t0);
  const errs = r.diagnostics.filter((d) => d.severity === 'error');
  if (!r.ok) bad++;
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${name} ${ms}ms pages=${r.manifest?.pages.length ?? '-'} bytes=${r.bundle?.length ?? '-'} errors=${errs.length} other=${r.diagnostics.length - errs.length}`);
  for (const d of r.diagnostics) console.log(`   ${d.severity} ${d.code} ${d.file}:${d.range?.start?.line ?? ''}:${d.range?.start?.column ?? ''} ${d.message}`);
}
process.exit(bad ? 1 : 0);
