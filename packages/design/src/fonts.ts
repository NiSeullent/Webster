/**
 * Webster font catalog and font-stack helpers (design.md D-4.17–D-4.20).
 * No function here fetches anything; `fontFaceCss` produces `@font-face` rules only for an explicitly
 * configured, WEBSTER-hosted base URL.
 */
import type { WirFont } from '@webster/wir';
import { FONT_CATALOG } from './generated/sources.js';

export type FontCategory = 'sans' | 'serif' | 'mono' | 'display' | 'handwriting';
export type FontPlatform = 'web' | 'ios' | 'android';

export interface CatalogFamily {
  readonly family: string;
  readonly category: FontCategory;
  readonly scripts: readonly string[];
  readonly weights: readonly number[];
  readonly italic: boolean;
  readonly variable: boolean;
  /** SPDX id of the license. */
  readonly license: 'OFL-1.1' | 'Apache-2.0';
  /** Reserved Font Name: served unmodified, never subset under the same name. */
  readonly rfn: boolean;
  /** Upstream project. */
  readonly source: string;
  /** Directory of the hosted files relative to the font base URL. */
  readonly files: string;
}

export interface FontCatalog {
  readonly version: number;
  readonly notes: readonly string[];
  readonly fallback: Readonly<Record<FontPlatform, { readonly sans: readonly string[]; readonly mono: readonly string[] }>>;
  readonly families: readonly CatalogFamily[];
}

export { FONT_CATALOG };

const BY_NAME = new Map<string, CatalogFamily>(FONT_CATALOG.families.map((f) => [f.family, f]));

export const CATALOG_FAMILIES: ReadonlySet<string> = new Set(BY_NAME.keys());

export function catalogFamily(name: string): CatalogFamily | undefined {
  return BY_NAME.get(name);
}

export function isCatalogFamily(name: string): boolean {
  return BY_NAME.has(name);
}

/** The platform fallback appended to every resolved stack (D-4.18). Mono when the first family is a catalog mono. */
export function fallbackStack(stack: readonly string[], platform: FontPlatform = 'web'): readonly string[] {
  const first = stack[0];
  const mono = first !== undefined && BY_NAME.get(first)?.category === 'mono';
  return FONT_CATALOG.fallback[platform][mono ? 'mono' : 'sans'];
}

const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-monospace', 'ui-serif', 'ui-sans-serif', 'ui-rounded', '-apple-system', 'emoji', 'math']);

/** Quotes and escapes one family name for CSS (runtime.md R-10.5). Generic keywords stay bare. */
export function cssFamily(name: string): string {
  if (GENERIC.has(name)) return name;
  return `"${name.replace(/[\\"]/g, (c) => `\\${c}`).replace(/[\u0000-\u001f\u007f]/g, '')}"`;
}

export interface CssStackOptions {
  /** Build id for asset fonts: they are registered as `wv-<buildId>-<family>` (D-4.19). */
  readonly buildId?: string;
  /** Families that come from project assets. */
  readonly assetFamilies?: ReadonlySet<string>;
}

/** Scoped family name of a project asset font (D-4.19). Never stored in WIR. */
export function scopedAssetFamily(buildId: string, family: string): string {
  return `wv-${buildId}-${family}`;
}

/** CSS `font-family` value: the resolved stack (asset families scoped) plus the web fallback. */
export function cssFontStack(stack: readonly string[], opts: CssStackOptions = {}): string {
  const fams = stack.map((f) => (opts.buildId && opts.assetFamilies?.has(f) ? scopedAssetFamily(opts.buildId, f) : f));
  return [...fams, ...fallbackStack(stack, 'web')].map(cssFamily).join(', ');
}

/**
 * React Native `fontFamily` for a stack: RN takes one family, so the first family that is available
 * (registered with expo-font or bundled) wins, otherwise `undefined` = the system font (iOS SF Pro +
 * Apple SD Gothic Neo, Android Roboto + Noto Sans CJK KR).
 */
export function nativeFontFamily(stack: readonly string[], available: (family: string) => boolean = () => true, opts: CssStackOptions = {}): string | undefined {
  for (const f of stack) {
    const name = opts.buildId && opts.assetFamilies?.has(f) ? scopedAssetFamily(opts.buildId, f) : f;
    if (available(name)) return name;
  }
  return undefined;
}

export interface FontFaceOptions {
  /** WEBSTER-hosted font base URL, e.g. `https://cdn.webster.example/fonts/`. Required: nothing is fetched without it. */
  readonly baseUrl: string;
  /** `font-display`. Default `optional`-like behaviour is implemented by the loader (D-4.20); CSS uses `swap` here. */
  readonly display?: 'swap' | 'optional' | 'fallback' | 'block';
}

/**
 * `@font-face` rules for the catalog fonts a design uses (WIR `design.fonts`, D-8.3). Asset fonts are
 * registered by the renderer from `host.assetUrl` and are skipped here. File naming convention on the CDN:
 * `<files><weight>[-italic].woff2`, or `<files>variable[-italic].woff2` for variable families.
 */
export function fontFaceCss(fonts: readonly WirFont[], opts: FontFaceOptions): string {
  const base = opts.baseUrl.endsWith('/') ? opts.baseUrl : `${opts.baseUrl}/`;
  if (!/^https:\/\//.test(base)) throw new Error('fontFaceCss: baseUrl must be an https URL of the WEBSTER font CDN');
  const rules: string[] = [];
  for (const f of fonts) {
    if (f.source !== 'catalog') continue;
    const cat = BY_NAME.get(f.family);
    if (!cat) continue;
    const styles = f.italic && cat.italic ? ['normal', 'italic'] : ['normal'];
    for (const style of styles) {
      const suffix = style === 'italic' ? '-italic' : '';
      if (cat.variable) {
        const lo = Math.min(...cat.weights);
        const hi = Math.max(...cat.weights);
        rules.push(
          `@font-face{font-family:${cssFamily(f.family)};font-style:${style};font-weight:${lo} ${hi};font-display:${opts.display ?? 'swap'};src:url("${base}${cat.files}variable${suffix}.woff2") format("woff2")}`,
        );
      } else {
        for (const w of f.weights) {
          const weight = nearestWeight(cat.weights, w);
          rules.push(
            `@font-face{font-family:${cssFamily(f.family)};font-style:${style};font-weight:${weight};font-display:${opts.display ?? 'swap'};src:url("${base}${cat.files}${weight}${suffix}.woff2") format("woff2")}`,
          );
        }
      }
    }
  }
  return [...new Set(rules)].join('\n');
}

/** Closest available weight (CSS font matching would do the same). */
export function nearestWeight(available: readonly number[], wanted: number): number {
  let best = available[0] ?? 400;
  for (const w of available) if (Math.abs(w - wanted) < Math.abs(best - wanted)) best = w;
  return best;
}

/** D-4.20: block ≤ 100 ms, then fallback; a font not ready within 1 500 ms is not swapped in for this page view. */
export const FONT_LOADING = { blockMs: 100, swapDeadlineMs: 1500 } as const;

/** Decides whether a font that became ready `readyAfterMs` after the page view started may be swapped in. */
export function maySwapFont(readyAfterMs: number): boolean {
  return readyAfterMs <= FONT_LOADING.swapDeadlineMs;
}
