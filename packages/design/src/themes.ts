/**
 * `@webster/design/themes` — the official theme library as Webster View `.wdesign` sources.
 *
 * Every theme `extends base` and declares light and dark. The sources are meant for the compiler stdlib:
 *
 *   import { THEME_STDLIB } from '@webster/design/themes';
 *   for (const [path, source] of Object.entries(THEME_STDLIB)) registerStdlib(path, source);
 *
 * A site then writes `import design Sunset from "@webster/design/themes/sunset"` (language.md M-2, ADR-0800).
 * The pre-M-2 path `@webster/themes/<name>` is a deprecated alias that the compiler itself maps to the canonical
 * path (warning WV6004); it is not registered separately.
 */
import type { ColorModeLock } from '@webster/wir';
import { THEME_SOURCES } from './generated/sources.js';
import { THEME_DESIGNS } from './generated/theme-designs.js';
import { resolvedFromWir, type ResolvedDesign } from './site.js';

export interface ThemeInfo {
  /** File / import name, e.g. `sunset`. */
  readonly id: string;
  /** Design name declared in the file, e.g. `Sunset`. */
  readonly design: string;
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
  /** Which scheme the theme was designed around. */
  readonly primaryScheme: 'light' | 'dark';
}

export const THEMES: readonly ThemeInfo[] = [
  { id: 'sunset', design: 'Sunset', title: 'Sunset', description: 'Warm coral and peach with a soft serif display.', tags: ['warm', 'friendly', 'profile', 'food', 'travel'], primaryScheme: 'light' },
  { id: 'ink', design: 'Ink', title: 'Ink', description: 'Editorial monochrome: black ink on newsprint with one vermilion accent.', tags: ['editorial', 'mono', 'serif', 'essay'], primaryScheme: 'light' },
  { id: 'neon', design: 'Neon', title: 'Neon', description: 'Dark-first nightlife: electric magenta and acid cyan on ink-blue black.', tags: ['dark', 'music', 'events', 'gaming'], primaryScheme: 'dark' },
  { id: 'forest', design: 'Forest', title: 'Forest', description: 'Moss, bark and lichen: calm and organic.', tags: ['nature', 'calm', 'wellness', 'craft'], primaryScheme: 'light' },
  { id: 'paper', design: 'Paper', title: 'Paper', description: 'Quiet minimalism: warm off-white, graphite text, hairline structure.', tags: ['minimal', 'notes', 'portfolio', 'docs'], primaryScheme: 'light' },
  { id: 'pop', design: 'Pop', title: 'Pop', description: 'Bold primaries with hard offset shadows and chunky type.', tags: ['bold', 'campaign', 'creator', 'launch'], primaryScheme: 'light' },
  { id: 'corporate', design: 'Corporate', title: 'Corporate', description: 'Trustworthy business: deep navy, steel and teal.', tags: ['business', 'b2b', 'services', 'finance'], primaryScheme: 'light' },
  { id: 'pastel', design: 'Pastel', title: 'Pastel', description: 'Story mode: lilac, peach and mint, round and soft.', tags: ['story', 'cute', 'diary', 'fan'], primaryScheme: 'light' },
  { id: 'noir', design: 'Noir', title: 'Noir', description: 'Cinematic black and white with a single blood-red cut.', tags: ['film', 'photo', 'fashion', 'dramatic'], primaryScheme: 'dark' },
  { id: 'ocean', design: 'Ocean', title: 'Ocean', description: 'Deep sea blues, surf teal and sand.', tags: ['fresh', 'travel', 'surf', 'cafe'], primaryScheme: 'light' },
];

/** Canonical theme import prefix (language.md M-2): `@webster/design/themes/<name>`. */
export const THEME_PATH_PREFIX = '@webster/design/themes/';
/** Same as THEME_PATH_PREFIX (kept for existing importers). */
export const THEME_DESIGN_PATH_PREFIX = THEME_PATH_PREFIX;
/**
 * @deprecated The pre-M-2 prefix `@webster/themes/`. Still accepted in sources: the compiler resolves it to
 * THEME_PATH_PREFIX with a WV6004 warning (ADR-0800). Never register modules under it.
 */
export const DEPRECATED_THEME_PATH_PREFIX = '@webster/themes/';

/** Stdlib map `{ "@webster/design/themes/<name>": source }` for the compiler's `registerStdlib(path, source)`. */
export const THEME_STDLIB: Readonly<Record<string, string>> = themeStdlib(THEME_PATH_PREFIX);

/** @deprecated Identical to THEME_STDLIB (both are keyed by the canonical `@webster/design/themes/<name>`). */
export const THEME_STDLIB_DESIGN_PATHS: Readonly<Record<string, string>> = THEME_STDLIB;

/** The canonical import path of a theme, e.g. `@webster/design/themes/sunset`. */
export function themeImportPath(id: string): string {
  return `${THEME_PATH_PREFIX}${id}`;
}

export function themeStdlib(prefix: string = THEME_PATH_PREFIX): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of THEMES) {
    const src = THEME_SOURCES[t.id];
    if (src === undefined) throw new Error(`theme source missing: ${t.id}`);
    out[`${prefix}${t.id}`] = src;
  }
  return out;
}

/** Registers every theme with a compiler stdlib hook (under the canonical prefix unless `prefixes` is given). */
export function registerThemes(registerStdlib: (path: string, source: string) => void, prefixes: readonly string[] = [THEME_PATH_PREFIX]): void {
  for (const p of prefixes) for (const [path, src] of Object.entries(themeStdlib(p))) registerStdlib(path, src);
}

export function themeSource(id: string): string | undefined {
  return THEME_SOURCES[id];
}

export interface ThemeResolveOptions {
  /** The site's `colorMode` lock (design.md D-8.4); only `wir.colorMode` depends on it. Default `auto`. */
  readonly colorMode?: ColorModeLock;
}

const cache = new Map<string, ResolvedDesign>();

/**
 * A library theme as resolved by the compiler (the single design resolver, @webster/wview-lang): exactly the WIR
 * `design` section a site with `design: <Theme>` compiles to. Generated at build time (scripts/gen-sources.mjs);
 * test/compiler-parity.test.ts pins it to a fresh compile of every theme.
 */
export function resolveTheme(id: string, opts: ThemeResolveOptions = {}): ResolvedDesign {
  const compiled = THEME_DESIGNS[id];
  if (!compiled || !THEMES.some((t) => t.id === id)) throw new Error(`unknown theme ${id}`);
  const colorMode = opts.colorMode ?? 'auto';
  const ck = `${id}|${colorMode}`;
  let hit = cache.get(ck);
  if (!hit) {
    hit = resolvedFromWir({ ...compiled.design, colorMode }, compiled.diagnostics);
    cache.set(ck, hit);
  }
  return hit;
}
