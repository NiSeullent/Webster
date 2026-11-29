/** The official standard library (design themes + font catalog), registered exactly like the `wv` CLI does (ADR-0650 §5). */
import { CATALOG_FAMILIES, THEME_STDLIB, THEME_STDLIB_DESIGN_PATHS } from '@webster/design';
import { listStdlib, registerFonts, registerStdlibModules } from '@webster/wview-lang';

let done = false;

export function registerOfficialStdlib(): void {
  if (done) return;
  done = true;
  const have = new Set(listStdlib());
  const map: Record<string, string> = {};
  for (const [path, src] of Object.entries({ ...THEME_STDLIB, ...THEME_STDLIB_DESIGN_PATHS })) if (!have.has(path)) map[path] = src;
  registerStdlibModules(map);
  registerFonts([...CATALOG_FAMILIES]);
}
