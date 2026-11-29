export * from './diagnostics.js';
export { lex, type Tok, type TokKind } from './lexer.js';
export * from './parser.js';
export {
  BASE_VERSION,
  MAX_ALIAS_HOPS,
  MAX_CHAIN,
  MODE_NAMES,
  linearise,
  registryOf,
  resolveDesign,
  stableJson,
  type DesignRegistry,
  type ResolveOptions,
  type ResolvedDesign,
} from './resolve.js';
export * from './check.js';

import { BASE_SOURCE } from '../generated/sources.js';
import { CATALOG_FAMILIES } from '../fonts.js';
import { DesignSyntaxError, diag, type DesignDiagnostic } from './diagnostics.js';
import { parseDesignFile, type DesignDecl, type DesignFile } from './parser.js';
import { registryOf, resolveDesign, type ResolveOptions, type ResolvedDesign } from './resolve.js';

let baseDecl: DesignDecl | null = null;
let baseResolved: ResolvedDesign | null = null;

/** The parsed built-in `base` design. */
export function baseDesignDecl(): DesignDecl {
  if (!baseDecl) {
    const f = parseDesignFile(BASE_SOURCE, '@webster/base');
    const d = f.designs[0];
    if (!d || d.name !== 'base') throw new Error('base.wdesign must declare `design base`');
    baseDecl = d;
  }
  return baseDecl;
}

/** `base` resolved on its own (all four mode keys). Memoised. */
export function resolvedBase(): ResolvedDesign {
  if (!baseResolved) baseResolved = resolveDesign('base', registryOf([baseDesignDecl()]), { catalogFamilies: CATALOG_FAMILIES });
  return baseResolved;
}

export interface ParsedSources {
  readonly files: readonly DesignFile[];
  readonly diagnostics: readonly DesignDiagnostic[];
}

/** Parses several `.wdesign` sources (path → text). Syntax errors become diagnostics. */
export function parseDesignSources(sources: Readonly<Record<string, string>>): ParsedSources {
  const files: DesignFile[] = [];
  const diagnostics: DesignDiagnostic[] = [];
  for (const path of Object.keys(sources).sort()) {
    try {
      files.push(parseDesignFile(sources[path]!, path));
    } catch (e) {
      if (e instanceof DesignSyntaxError) diagnostics.push(e.diagnostic);
      else throw e;
    }
  }
  return { files, diagnostics };
}

/**
 * Resolves design `name` declared in any of `sources` against the built-in `base` (design.md §8.1).
 * Imports are resolved by name across the given sources (a project's whole design set), which is what the
 * compiler's module resolution yields for `.wdesign` imports.
 */
export function resolveDesignSources(
  sources: Readonly<Record<string, string>>,
  name: string,
  opts: ResolveOptions = {},
): ResolvedDesign {
  const parsed = parseDesignSources(sources);
  const decls: DesignDecl[] = [baseDesignDecl()];
  const seen = new Map<string, DesignDecl>();
  const dupes: DesignDiagnostic[] = [];
  for (const f of parsed.files) {
    for (const d of f.designs) {
      const prev = seen.get(d.name);
      if (prev || d.name === 'base') dupes.push(diag('WV4007', `duplicate design name "${d.name}"`, d.pos, d.file));
      else seen.set(d.name, d);
      decls.push(d);
    }
  }
  const reg = registryOf(decls.filter((d, i) => i === 0 || d.name !== 'base'));
  const res = resolveDesign(name, reg, { catalogFamilies: CATALOG_FAMILIES, ...opts }, resolvedBase());
  return { ...res, diagnostics: [...parsed.diagnostics, ...dupes, ...res.diagnostics] };
}
