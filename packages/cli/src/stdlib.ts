/**
 * Registers the official standard library with the compiler before any command analyses source: the ten design
 * themes of @webster/design under `@webster/themes/<name>` and `@webster/design/themes/<name>` (ADR-0451).
 * `@webster/base` is built into the compiler. The design font catalog is registered too (A07b).
 */
import { CATALOG_FAMILIES, THEME_STDLIB, THEME_STDLIB_DESIGN_PATHS } from '@webster/design';
import { listStdlib, registerFonts, registerStdlibModules } from '@webster/wview-lang';

let done = false;

export function registerOfficialStdlib(): void {
  if (done) return;
  done = true;
  const have = new Set(listStdlib());
  const map: Record<string, string> = {};
  for (const [path, src] of Object.entries({ ...THEME_STDLIB, ...THEME_STDLIB_DESIGN_PATHS })) {
    if (!have.has(path)) map[path] = src;
  }
  registerStdlibModules(map);
  // The @webster/design font catalog (fonts/catalog.json) extends the compiler's built-in subset (WV4035).
  registerFonts([...CATALOG_FAMILIES]);
}
