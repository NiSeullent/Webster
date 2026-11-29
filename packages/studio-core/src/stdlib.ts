/**
 * Registers the official standard library (the ten @webster/design themes under `@webster/themes/<name>` and
 * `@webster/design/themes/<name>`) exactly like the `wv` CLI does (ADR-0650 §5), so Studio, the CLI and the server
 * sandbox resolve the same imports, and the @webster/design font catalog (so catalog fonts are not WV4035).
 */
import { CATALOG_FAMILIES, THEME_STDLIB, THEME_STDLIB_DESIGN_PATHS, THEMES } from '@webster/design';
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
  // A03's font catalog (fonts/catalog.json) extends the compiler's built-in subset (A01 README, WV4035).
  registerFonts([...CATALOG_FAMILIES]);
}

export interface ThemeChoice {
  id: string;
  /** Design name to import (`import design Sunset from "@webster/themes/sunset"`). */
  design: string;
  title: string;
  description: string;
  path: string;
  scheme: 'light' | 'dark';
}

/** The design picker's list (design.md theme library). */
export function themeChoices(): ThemeChoice[] {
  return THEMES.map((t) => ({ id: t.id, design: t.design, title: t.title, description: t.description, path: `@webster/themes/${t.id}`, scheme: t.primaryScheme }));
}
