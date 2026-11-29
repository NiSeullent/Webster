/**
 * @webster/templates — the official Webster View templates and component libraries as compiler stdlib modules
 * (language.md M-2: `@webster/templates/<id>`, `@webster/ui/<id>`), their starter sites and the catalog.
 *
 *   import { registerStdlibModules } from '@webster/wview-lang';
 *   import { TEMPLATE_STDLIB } from '@webster/templates';
 *   registerStdlibModules(TEMPLATE_STDLIB);
 *
 * A site then writes `import template Shop from "@webster/templates/shop"` or
 * `import { ProductGrid } from "@webster/ui/commerce"`. Templates import the themes of `@webster/design`
 * (`@webster/design/themes/<id>`), so register those too (the `wv` CLI registers both libraries).
 *
 * No Node built-ins: the package runs in browsers, Hermes and Node.
 */
import { LIBRARY_SOURCES, STARTER_SOURCES, TEMPLATE_SOURCES } from './generated/sources.js';
import { LIBRARIES, LIBRARY_PATH_PREFIX, TEMPLATES, TEMPLATE_PATH_PREFIX } from './catalog.js';

export * from './catalog.js';
export * from './sync.js';
export { LIBRARY_SOURCES, STARTER_SOURCES, TEMPLATE_SOURCES };

export type StdlibEntry = { source: string; kind: 'wtemplate' | 'wcomp' };

function build(): Record<string, StdlibEntry> {
  const out: Record<string, StdlibEntry> = {};
  for (const t of TEMPLATES) {
    const source = TEMPLATE_SOURCES[t.id];
    if (source === undefined) throw new Error(`template source missing: ${t.id}`);
    out[TEMPLATE_PATH_PREFIX + t.id] = { source, kind: 'wtemplate' };
  }
  for (const l of LIBRARIES) {
    const source = LIBRARY_SOURCES[l.id];
    if (source === undefined) throw new Error(`library source missing: ${l.id}`);
    out[LIBRARY_PATH_PREFIX + l.id] = { source, kind: 'wcomp' };
  }
  return out;
}

/**
 * Stdlib map for the compiler's `registerStdlibModules(map)`: `@webster/templates/<id>` (kind `wtemplate`) and
 * `@webster/ui/<id>` (kind `wcomp`). The kind is explicit because a template file may start with a `type` alias.
 */
export const TEMPLATE_STDLIB: Readonly<Record<string, StdlibEntry>> = build();

/** Registers every template and library with a compiler stdlib hook. */
export function registerTemplates(register: (path: string, source: string, kind: 'wtemplate' | 'wcomp') => void): void {
  for (const [path, e] of Object.entries(TEMPLATE_STDLIB)) register(path, e.source, e.kind);
}

/** The starter `main.wview` of a template (createSite `starter`, `wv init --template`). */
export function starterSource(id: string): string | undefined {
  return STARTER_SOURCES[id];
}

/**
 * Writes the project title into a starter: the `site { title }` member and the template argument marked
 * `// webster:title`. Same rule as the server's createSite (server/internal/sites starterSource).
 */
export function personalizeStarter(source: string, title: string): string {
  const esc = title.replace(/[\\"{}]/g, (c) => '\\' + c).replace(/[\r\n\t]/g, ' ');
  return source
    .replace(/^ {2}title: ".*"$/m, `  title: "${esc}"`)
    .replace(/^(\s*[A-Za-z_][A-Za-z0-9_]*: )".*"(,?)(\s+)\/\/ webster:title$/m, (_m, a: string, c: string, sp: string) => `${a}"${esc}"${c}${sp}// webster:title`);
}
