// `pnpm --filter @webster/wview-lang build [test] [typecheck]`
// Generates the stdlib map, compiles src/ to dist/, and — when given as extra arguments — also runs the test suite
// and the type check (so the combined command used by CI/integrators works with pnpm's argument passing).
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });
const extra = new Set(process.argv.slice(2));
for (const a of extra) if (a !== 'test' && a !== 'typecheck') throw new Error(`unknown build step ${a}`);

run('node scripts/gen-stdlib.mjs');
run('tsc -p tsconfig.build.json');
if (extra.has('typecheck')) run('tsc -p tsconfig.json --noEmit');
if (extra.has('test')) run('vitest run');
