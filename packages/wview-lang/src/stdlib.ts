/**
 * Registry of official library modules (`@webster/...`, language.md M-2) and of the Webster font catalog
 * (design.md D-4.17).
 *
 * The compiler ships `@webster/base` (stdlib/base.wdesign). Other packages add their modules at integration time
 * without touching compiler code: `registerStdlib('@webster/design/themes/sunset', source)` or by importing their generated
 * map and calling `registerStdlibModules(map)`. Registered modules are versioned with the compiler and never fetched
 * from the network.
 */
import type { FileKind } from './ast.js';
import { fileKindOf } from './parser.js';
import { STDLIB_SOURCES } from './stdlib.generated.js';

export interface StdlibModule {
  /** Module path, e.g. `@webster/base`. */
  path: string;
  kind: FileKind;
  source: string;
}

const modules = new Map<string, StdlibModule>();
let generation = 0;

function inferKind(path: string, source: string): FileKind {
  const byExt = fileKindOf(path);
  if (byExt) return byExt;
  const m = /^\s*(design|template|component|type|const)\b/m.exec(source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ''));
  if (m?.[1] === 'design') return 'wdesign';
  if (m?.[1] === 'template') return 'wtemplate';
  return 'wcomp';
}

/**
 * Register (or replace) an official library module. `path` must start with `@webster/`. The file kind is taken
 * from `kind`, the path extension, or the first declaration of the source.
 */
export function registerStdlib(path: string, source: string, kind?: FileKind): void {
  if (!path.startsWith('@webster/') || path.length <= 9 || /[\\\s]|\.\./.test(path)) {
    throw new Error(`invalid stdlib module path ${JSON.stringify(path)}`);
  }
  modules.set(path, { path, kind: kind ?? inferKind(path, source), source });
  generation++;
}

/** Register several modules at once (e.g. a generated `{ path: { source } }` map from another package). */
export function registerStdlibModules(map: Record<string, string | { source: string; kind?: FileKind }>): void {
  for (const [p, v] of Object.entries(map)) {
    if (typeof v === 'string') registerStdlib(p, v);
    else registerStdlib(p, v.source, v.kind);
  }
}

export function unregisterStdlib(path: string): void {
  if (path === '@webster/base') return;
  if (modules.delete(path)) generation++;
}

export function getStdlib(path: string): StdlibModule | undefined {
  return modules.get(path);
}

export function listStdlib(): string[] {
  return [...modules.keys()].sort();
}

/** Changes whenever the registry changes (cache key for parsed stdlib modules). */
export function stdlibGeneration(): number {
  return generation;
}

for (const [p, v] of Object.entries(STDLIB_SOURCES)) registerStdlib(p, v.source, fileKindOf(v.file));

// ---------------------------------------------------------------------------------------------------------------
// Font catalog
// ---------------------------------------------------------------------------------------------------------------

/**
 * Families of the Webster font catalog known to the compiler (subset of `@webster/design/site` `fonts/catalog.json`,
 * ADR-0001 open question 6). Generic CSS families are always accepted in fallback positions.
 */
const fontCatalog = new Set<string>([
  'Pretendard',
  'Inter',
  'Fraunces',
  'JetBrains Mono',
  'Noto Sans KR',
  'Noto Serif KR',
  'Nanum Myeongjo',
  'Nanum Gothic',
  'Gowun Batang',
  'Gowun Dodum',
  'IBM Plex Sans KR',
  'IBM Plex Mono',
  'Roboto',
  'Roboto Mono',
  'Lora',
  'Playfair Display',
  'DM Sans',
  'DM Serif Display',
  'Space Grotesk',
  'Work Sans',
  'Source Serif 4',
  'Manrope',
]);
export const GENERIC_FONT_FAMILIES = new Set(['system-ui', 'sans-serif', 'serif', 'monospace', 'ui-monospace', 'ui-sans-serif', 'ui-serif', 'cursive']);

/** Add families to the font catalog (A03 ships the full catalog). */
export function registerFonts(families: Iterable<string>): void {
  for (const f of families) fontCatalog.add(f);
  generation++;
}

export function isCatalogFont(family: string): boolean {
  return fontCatalog.has(family) || GENERIC_FONT_FAMILIES.has(family);
}

export function catalogFonts(): string[] {
  return [...fontCatalog].sort();
}
