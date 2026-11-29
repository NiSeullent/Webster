// `pnpm --filter @webster/cli build [test] [typecheck]`
// 1. generate src/templates.generated.ts; 2. tsc → dist/lib (library + declarations);
// 3. esbuild → dist/wv.mjs: ONE self-contained ES module (all workspace packages and fflate inlined, no
//    node_modules at runtime) so the server image and the compile sandbox can run `node wv.mjs`;
// then, when given as extra arguments, the type check and the test suite (they execute dist/wv.mjs).
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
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

// 4. `wv preview` browser client: one ES module with React, the runtime, renderer-web, the viewport engine and the
//    SDK's PlatformHost. Every `react`/`react-dom` import resolves to this package's copy (the workspace packages
//    carry their own dev copies for tests; two Reacts in one page would break hooks).
const req = createRequire(join(root, 'package.json'));
const oneReact = {
  name: 'one-react',
  setup(b) {
    b.onResolve({ filter: /^react(-dom)?(\/.*)?$/ }, (args) => ({ path: req.resolve(args.path) }));
  },
};
const client = join(root, 'dist', 'preview-client.js');
await build({
  entryPoints: [join(root, 'src', 'preview', 'client.tsx')],
  outfile: client,
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  minify: true,
  conditions: ['import', 'browser'],
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [oneReact],
  legalComments: 'none',
  logLevel: 'warning',
});
console.log(`dist/preview-client.js ${statSync(client).size} bytes`);

// 5. dist/wv.sources.json: SHA-256 of every source file wv.mjs is built from (this package and the workspace packages
//    it depends on, transitively; the same file selection as server/internal/compile/clicheck.go). The Go test kit
//    compares mtimes first and, for files newer than wv.mjs, these hashes, so a touched-but-unchanged file (git
//    checkout, turbo cache hit that leaves dist/ untouched) is not reported as stale.
writeFileSync(join(root, 'dist', 'wv.sources.json'), JSON.stringify({ files: sourceHashes() }, null, 1) + '\n');
if (extra.has('typecheck')) run('node scripts/gen-templates.mjs --check && tsc -p tsconfig.json --noEmit && tsc -p tsconfig.client.json --noEmit');
if (extra.has('test')) run('vitest run');

function sourceHashes() {
  const ws = join(root, '..', '..');
  const pkgs = new Map();
  for (const d of readdirSync(join(ws, 'packages'))) {
    let pj;
    try { pj = JSON.parse(readFileSync(join(ws, 'packages', d, 'package.json'), 'utf8')); } catch { continue; }
    const deps = Object.entries({ ...pj.dependencies, ...pj.devDependencies })
      .filter(([, v]) => String(v).startsWith('workspace:')).map(([n]) => n);
    pkgs.set(pj.name, { dir: join(ws, 'packages', d), deps });
  }
  const seen = new Set();
  const visit = (n) => { const p = pkgs.get(n); if (!p || seen.has(n)) return; seen.add(n); p.deps.forEach(visit); };
  visit('@webster/cli');
  const ignored = new Set(['node_modules', 'dist', '.turbo', 'coverage', 'test', 'tests', '__tests__', 'e2e', 'demo', 'test-results', 'playwright-report']);
  const out = {};
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!ignored.has(e.name) && !e.name.startsWith('.')) walk(p);
      } else if (e.isFile() && !e.name.includes('.test.') && !e.name.includes('.spec.') && !e.name.startsWith('.') && !e.name.endsWith('.tsbuildinfo')) {
        out[relative(ws, p).split(sep).join('/')] = createHash('sha256').update(readFileSync(p)).digest('hex');
      }
    }
  };
  for (const n of [...seen].sort()) walk(pkgs.get(n).dir);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}
