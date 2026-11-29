// Generates server/internal/ai/prompt_components.txt — the compact system-component registry embedded in the AI
// system prompt — from @webster/components (build it first: pnpm --filter @webster/components build).
// Run from the repository root:  node server/internal/ai/gen/components.mjs   (or `go generate ./internal/ai`)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { COMPONENTS } = await import(join(here, '../../../../packages/components/dist/index.js'));

const lines = [];
for (const c of COMPONENTS) {
  const props = c.props.map((p) => `${p.name}${p.required ? '*' : ''}: ${p.type}${p.default !== undefined ? ` = ${p.default}` : ''}`).join(', ');
  const events = c.events.map((e) => e.name).join(', ');
  const children = typeof c.children === 'string' ? c.children : `only ${c.children.only.join('|')}`;
  const slots = c.slots?.length ? `; slots: ${c.slots.map((s) => s.name).join(', ')}` : '';
  const a11y = c.a11y.requiredProps?.length ? `; a11y requires: ${c.a11y.requiredProps.join(', ')}` : '';
  lines.push(`${c.name} [${c.category}] ${c.summary} | props: ${props || '-'} | events: ${events || '-'} | children: ${children}${slots}${a11y}`);
}
writeFileSync(join(here, '..', 'prompt_components.txt'), lines.join('\n') + '\n');
console.log(`prompt_components.txt: ${lines.length} components`);
