/**
 * Registers the official standard library with the compiler before any command analyses source: the ten design
 * themes of @webster/design under `@webster/themes/<name>` and `@webster/design/themes/<name>` (ADR-0451), and the
 * official templates and component libraries of @webster/templates under `@webster/templates/<id>` and
 * `@webster/ui/<id>` (A09). `@webster/base` is built into the compiler.
 */
import { THEME_STDLIB, THEME_STDLIB_DESIGN_PATHS } from '@webster/design';
import { TEMPLATE_STDLIB } from '@webster/templates';
import { listStdlib, registerStdlibModules, type FileKind } from '@webster/wview-lang';

let done = false;

export function registerOfficialStdlib(): void {
  if (done) return;
  done = true;
  const have = new Set(listStdlib());
  const map: Record<string, string | { source: string; kind: FileKind }> = {};
  for (const [path, src] of Object.entries({ ...THEME_STDLIB, ...THEME_STDLIB_DESIGN_PATHS })) {
    if (!have.has(path)) map[path] = src;
  }
  for (const [path, e] of Object.entries(TEMPLATE_STDLIB)) {
    if (!have.has(path)) map[path] = { source: e.source, kind: e.kind };
  }
  registerStdlibModules(map);
}
