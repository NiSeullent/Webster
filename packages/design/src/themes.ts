/**
 * `@webster/design/themes` — the official theme library as Webster View `.wdesign` sources.
 *
 * Every theme `extends base` and declares light and dark. The sources are meant for the compiler stdlib:
 *
 *   import { THEME_STDLIB } from '@webster/design/themes';
 *   for (const [path, source] of Object.entries(THEME_STDLIB)) registerStdlib(path, source);
 *
 * A site then writes `import design Sunset from "@webster/themes/sunset"`.
 * language.md M-2 names designs under `@webster/design/…`; `THEME_STDLIB_DESIGN_PATHS` carries the same
 * sources under `@webster/design/themes/<name>` for a compiler that follows M-2 literally.
 */
import { THEME_SOURCES } from './generated/sources.js';
import { resolveDesignSources, type ResolveOptions, type ResolvedDesign } from './wdesign/index.js';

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

export const THEME_PATH_PREFIX = '@webster/themes/';
export const THEME_DESIGN_PATH_PREFIX = '@webster/design/themes/';

/** Stdlib map `{ "@webster/themes/<name>": source }` for the compiler's `registerStdlib(path, source)`. */
export const THEME_STDLIB: Readonly<Record<string, string>> = themeStdlib(THEME_PATH_PREFIX);

/** The same sources under `@webster/design/themes/<name>` (language.md M-2 package namespace). */
export const THEME_STDLIB_DESIGN_PATHS: Readonly<Record<string, string>> = themeStdlib(THEME_DESIGN_PATH_PREFIX);

export function themeStdlib(prefix: string = THEME_PATH_PREFIX): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of THEMES) {
    const src = THEME_SOURCES[t.id];
    if (src === undefined) throw new Error(`theme source missing: ${t.id}`);
    out[`${prefix}${t.id}`] = src;
  }
  return out;
}

/** Registers every theme with a compiler stdlib hook (both path namespaces unless `prefixes` is given). */
export function registerThemes(registerStdlib: (path: string, source: string) => void, prefixes: readonly string[] = [THEME_PATH_PREFIX, THEME_DESIGN_PATH_PREFIX]): void {
  for (const p of prefixes) for (const [path, src] of Object.entries(themeStdlib(p))) registerStdlib(path, src);
}

export function themeSource(id: string): string | undefined {
  return THEME_SOURCES[id];
}

const cache = new Map<string, ResolvedDesign>();

/** Resolves a library theme with the reference resolver (design.md §8). */
export function resolveTheme(id: string, opts: ResolveOptions = {}): ResolvedDesign {
  const info = THEMES.find((t) => t.id === id);
  if (!info) throw new Error(`unknown theme ${id}`);
  const ck = `${id}|${opts.colorMode ?? 'auto'}`;
  const cacheable = Object.keys(opts).every((k) => k === 'colorMode');
  const hit = cacheable ? cache.get(ck) : undefined;
  if (hit) return hit;
  const res = resolveDesignSources({ [`${THEME_PATH_PREFIX}${id}`]: THEME_SOURCES[id]! }, info.design, opts);
  if (cacheable) cache.set(ck, res);
  return res;
}
