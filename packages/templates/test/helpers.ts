import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProject, registerStdlibModules, registerFonts } from '@webster/wview-lang';
import { FONT_CATALOG, THEME_STDLIB, THEME_STDLIB_DESIGN_PATHS } from '@webster/design';
import { TEMPLATE_STDLIB } from '../src/index.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let registered = false;
/** Registers the official stdlib exactly like the `wv` CLI does: the themes, then the templates and libraries. */
export function registerOfficial(): void {
  if (registered) return;
  registered = true;
  registerStdlibModules({ ...THEME_STDLIB, ...THEME_STDLIB_DESIGN_PATHS });
  registerStdlibModules(TEMPLATE_STDLIB);
  registerFonts(FONT_CATALOG.families.map((f) => f.family));
}

export function fixture(name: string): string {
  return readFileSync(join(ROOT, 'test', 'fixtures', name), 'utf8');
}

export function compileMain(src: string) {
  registerOfficial();
  return compileProject({ files: { 'main.wview': src }, entry: 'main.wview' });
}

export function errors(r: ReturnType<typeof compileMain>) {
  return r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.file}:${d.range?.start?.line} ${d.message}`);
}
