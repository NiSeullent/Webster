import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderComponentsMarkdown } from '../src/docs.js';
import { COMPONENTS } from '../src/registry.js';

describe('generated docs', () => {
  const md = renderComponentsMarkdown();
  it('documents every component', () => {
    for (const c of COMPONENTS) expect(md).toContain(`### ${c.name}\n`);
  });
  it('docs/spec/components.md is up to date (run pnpm gen-docs)', () => {
    const file = readFileSync(join(import.meta.dirname, '..', '..', '..', 'docs', 'spec', 'components.md'), 'utf8');
    expect(file).toBe(md);
  });
});

describe('diagnostic codes used by the registry exist in language.md', () => {
  const lang = readFileSync(join(import.meta.dirname, '..', '..', '..', 'docs', 'spec', 'language.md'), 'utf8');
  const registered = new Set([...lang.matchAll(/^\| (WV\d{4}) \|/gm)].map((m) => m[1]));
  const sources = ['registry.ts', 'check.ts', 'docs.ts'].map((f) => readFileSync(join(import.meta.dirname, '..', 'src', f), 'utf8')).join('\n');
  const used = new Set([...sources.matchAll(/WV\d{4}/g)].map((m) => m[0]));
  for (const c of [...used].sort()) {
    it(c, () => expect(registered.has(c), `${c} missing from language.md §14.2`).toBe(true));
  }
});
