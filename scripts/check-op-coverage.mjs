#!/usr/bin/env node
// Lists the OpenAPI operations (docs/api/openapi.yaml) that no client calls: an operation counts as covered when its
// operationId appears as a string literal ('op' or "op") in the web app, the mobile app, the CLI, Studio core or the
// SDK's PlatformHost/realtime code (generated SDK files are excluded: they mention every operation).
//
//   node scripts/check-op-coverage.mjs                 # print uncovered operations (exit 0)
//   node scripts/check-op-coverage.mjs --json          # machine-readable
//   node scripts/check-op-coverage.mjs --require a,b   # exit 1 when any of the named operations is uncovered
//   node scripts/check-op-coverage.mjs --where op      # show which files call an operation
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['apps/web/src', 'apps/mobile/src', 'packages/cli/src', 'packages/studio-core/src', 'packages/sdk/src'];
const SKIP_DIR = new Set(['node_modules', 'dist', '.next', 'generated', '__generated__', 'testing', 'tests', '__tests__']);
const EXT = /\.(ts|tsx|mts|mjs|js)$/;
const GENERATED = /(^|\/)(openapi|schema|operations)\.gen\.ts$|\.generated\.ts$/;

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] ?? '') : null;
};

const spec = readFileSync(path.join(root, 'docs/api/openapi.yaml'), 'utf8');
const ops = [...spec.matchAll(/^\s+operationId:\s*([A-Za-z0-9_]+)\s*$/gm)].map((m) => m[1]);

function* files(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP_DIR.has(e)) continue;
    const p = path.join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) yield* files(p);
    else if (EXT.test(e) && !GENERATED.test(p.replaceAll(path.sep, '/'))) yield p;
  }
}

const callers = new Map(ops.map((o) => [o, []]));
for (const r of ROOTS) {
  for (const f of files(path.join(root, r))) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/['"`]([A-Za-z][A-Za-z0-9_]{2,})['"`]/g)) {
      const list = callers.get(m[1]);
      const rel = path.relative(root, f);
      if (list && !list.includes(rel)) list.push(rel);
    }
  }
}

const where = flag('--where');
if (where) {
  console.log((callers.get(where) ?? []).join('\n') || `${where}: no caller`);
  process.exit(0);
}
const uncovered = ops.filter((o) => callers.get(o).length === 0);
if (args.includes('--json')) console.log(JSON.stringify({ total: ops.length, uncovered }, null, 2));
else {
  console.log(`${ops.length - uncovered.length}/${ops.length} operations have a client caller.`);
  if (uncovered.length) console.log(`Uncovered (${uncovered.length}):\n  ${uncovered.join('\n  ')}`);
}
const required = flag('--require');
if (required) {
  const missing = required.split(',').map((s) => s.trim()).filter((o) => o && (!callers.has(o) || callers.get(o).length === 0));
  if (missing.length) {
    console.error(`missing callers: ${missing.join(', ')}`);
    process.exit(1);
  }
}
