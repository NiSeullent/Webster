// `pnpm --filter @webster/templates build [test] [typecheck]`
// 1. embed the sources (src/generated/sources.ts); 2. tsc → dist/; then, when given as extra arguments, the type check
// and the test suite (the CLI test needs `pnpm --filter @webster/cli build`).
import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });
const extra = new Set(process.argv.slice(2));
for (const a of extra) if (a !== 'test' && a !== 'typecheck') throw new Error(`unknown build step ${a}`);

run('node scripts/gen-sources.mjs');
rmSync(join(root, 'dist'), { recursive: true, force: true });
run('tsc -p tsconfig.build.json');
if (extra.has('typecheck')) run('node scripts/gen-sources.mjs --check && tsc -p tsconfig.json --noEmit');
if (extra.has('test')) run('vitest run');
