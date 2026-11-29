/**
 * Generates docs/spec/components.md from the registry.
 *   pnpm --filter @webster/components gen-docs        (tsx, from sources)
 *   pnpm --filter @webster/components gen-docs --check
 * Pass --check to fail (exit 1) instead of writing when the file is stale.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderComponentsMarkdown } from '../src/docs.js';

const target = fileURLToPath(new URL('../../../docs/spec/components.md', import.meta.url));
const md = renderComponentsMarkdown();
if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    /* missing */
  }
  if (current !== md) {
    console.error(`${target} is out of date; run pnpm --filter @webster/components gen-docs`);
    process.exit(1);
  }
  console.log(`${target} is up to date`);
} else {
  writeFileSync(target, md);
  console.log(`wrote ${target} (${md.length} bytes)`);
}
