#!/usr/bin/env node
/**
 * First-load JS per route of the production build (A10 Q1, docs/ops/performance.md §2).
 *
 * Next 16 no longer prints sizes after `next build`, so this reads the build's own manifests: a route's first load
 * is `build-manifest.json` rootMainFiles + every chunk in `entryJSFiles` of the route's layouts and page
 * (`.next/server/app/<route>/page_client-reference-manifest.js`). Sizes are gzip -9 of each file, counted once.
 *
 *   node scripts/perf-bundles.mjs [--json] [--budgets perf-budgets.json]
 * Exit code 1 when a route exceeds its budget (the budgets file maps route patterns to KiB gzip).
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import vm from 'node:vm';

const web = path.join(import.meta.dirname, '..');
const next = path.join(web, '.next');
const args = process.argv.slice(2);
const json = args.includes('--json');
const budgetsFile = args.includes('--budgets') ? args[args.indexOf('--budgets') + 1] : path.join(web, 'perf-budgets.json');

if (!existsSync(path.join(next, 'build-manifest.json'))) {
  console.error('no production build: run `next build` in apps/web first');
  process.exit(2);
}
const build = JSON.parse(readFileSync(path.join(next, 'build-manifest.json'), 'utf8'));
// Polyfills are served with `nomodule`: evergreen browsers never download them, so they are not first-load JS.
const base = [...(build.rootMainFiles ?? [])];

const gz = new Map();
function size(file) {
  if (!gz.has(file)) {
    const p = path.join(next, file);
    gz.set(file, existsSync(p) ? gzipSync(readFileSync(p), { level: 9 }).length : 0);
  }
  return gz.get(file);
}

function manifests(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) manifests(p, out);
    else if (f === 'page_client-reference-manifest.js') out.push(p);
  }
  return out;
}

/** "/(app)/u/[userId]/page" → "/u/[userId]" */
const routeOf = (key) => key.replace(/\/page$/, '').replace(/\/\([^)]+\)/g, '') || '/';

const rows = [];
for (const file of manifests(path.join(next, 'server', 'app'))) {
  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(file, 'utf8'), sandbox);
  for (const [key, m] of Object.entries(sandbox.__RSC_MANIFEST ?? {})) {
    if (key.startsWith('/_')) continue;
    // Entries of this page's own segment chain (root layout, group layouts, the page).
    const segs = key.replace(/\/page$/, '').split('/').filter(Boolean);
    const chain = new Set(['[project]/apps/web/src/app/layout']);
    for (let i = 1; i <= segs.length; i++) chain.add(`[project]/apps/web/src/app/${segs.slice(0, i).join('/')}/layout`);
    chain.add(`[project]/apps/web/src/app${key}`);
    const files = new Set(base);
    for (const [entry, chunks] of Object.entries(m.entryJSFiles ?? {})) if (chain.has(entry)) for (const c of chunks) files.add(c);
    const total = [...files].reduce((a, f) => a + size(f), 0);
    rows.push({ route: routeOf(key), kib: Math.round((total / 1024) * 10) / 10, chunks: files.size });
  }
}
rows.sort((a, b) => b.kib - a.kib);

const budgets = existsSync(budgetsFile) ? JSON.parse(readFileSync(budgetsFile, 'utf8')).firstLoadJsKiB : {};
const budgetFor = (route) => {
  for (const [pattern, kib] of Object.entries(budgets)) {
    if (pattern === 'default') continue;
    if (new RegExp(`^${pattern}$`).test(route)) return kib;
  }
  return budgets.default;
};
let failed = 0;
for (const r of rows) {
  r.budget = budgetFor(r.route) ?? null;
  r.ok = r.budget == null || r.kib <= r.budget;
  if (!r.ok) failed++;
}
if (json) console.log(JSON.stringify(rows, null, 2));
else {
  console.log('route'.padEnd(36), 'first-load JS (KiB gzip)'.padStart(26), 'budget'.padStart(8));
  for (const r of rows) console.log(r.route.padEnd(36), String(r.kib).padStart(26), String(r.budget ?? '-').padStart(8), r.ok ? '' : '  OVER BUDGET');
}
process.exit(failed ? 1 : 0);
