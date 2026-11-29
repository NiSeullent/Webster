// `pnpm --filter @webster/cli build [test] [typecheck]`
// 1. generate src/templates.generated.ts; 2. tsc → dist/lib (library + declarations);
// 3. esbuild → dist/wv.mjs: ONE self-contained ES module (all workspace packages and fflate inlined, no
//    node_modules at runtime) so the server image and the compile sandbox can run `node wv.mjs`;
// then, when given as extra arguments, the type check and the test suite (they execute dist/wv.mjs).
import { execSync } from 'node:child_process';
import { chmodSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });
const extra = new Set(process.argv.slice(2));
for (const a of extra) if (a !== 'test' && a !== 'typecheck') throw new Error(`unknown build step ${a}`);

run('node scripts/gen-templates.mjs');
rmSync(join(root, 'dist'), { recursive: true, force: true });
run('tsc -p tsconfig.build.json');
const outfile = join(root, 'dist', 'wv.mjs');
await build({
  entryPoints: [join(root, 'src', 'bin.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Prefer ESM entry points; no Node-only conditions are needed (fflate's browser/ESM build is pure JS).
  conditions: ['import'],
  mainFields: ['module', 'main'],
  banner: { js: '#!/usr/bin/env node\n// wv — Webster View CLI (self-contained build; see packages/cli). Generated: do not edit.' },
  legalComments: 'none',
  sourcemap: false,
  minify: false,
  logLevel: 'warning',
});
chmodSync(outfile, 0o755);
console.log(`dist/wv.mjs ${statSync(outfile).size} bytes`);
if (extra.has('typecheck')) run('node scripts/gen-templates.mjs --check && tsc -p tsconfig.json --noEmit');
if (extra.has('test')) run('vitest run');
