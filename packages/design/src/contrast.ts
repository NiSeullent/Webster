/**
 * Contrast evaluation on resolved tables (design.md §7.2) — runtime utilities for Studio and the theme-library
 * tests. The WV40xx design diagnostics themselves are reported only by the compiler (@webster/wview-lang), which owns
 * design resolution (integration backlog #4).
 */
import type { DesignModeKey, WirTokenTable } from '@webster/wir';
import { BLACK, WHITE, compositeOver, contrastRatio, formatHex, parseHex, type Rgba } from './color.js';
import { isColorValue } from './tables.js';

export const SURFACES = ['surface', 'surfaceAlt', 'surfaceRaised'] as const;

export type PairKind = 'text' | 'content' | 'nonText';

export interface ContrastPair {
  readonly fg: string;
  readonly bg: string;
  readonly kind: PairKind;
}

export interface ContrastResult extends ContrastPair {
  readonly modeKey: DesignModeKey;
  readonly fgHex: string;
  readonly bgHex: string;
  readonly ratio: number;
  /** Required minimum for this pair in this key (4.5, 7 or 3). */
  readonly required: number;
  readonly pass: boolean;
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The pair list of design.md §7.2 for a set of color token names. */
export function contrastPairs(colorNames: Iterable<string>): ContrastPair[] {
  const names = new Set(colorNames);
  const pairs: ContrastPair[] = [];
  const add = (fg: string, bg: string, kind: PairKind) => {
    if (names.has(fg) && names.has(bg)) pairs.push({ fg, bg, kind });
  };
  for (const x of [...names].sort()) add(`on${upperFirst(x)}`, x, 'text');
  for (const s of SURFACES) {
    add('muted', s, 'text');
    add('link', s, 'text');
    add('danger', s, 'text');
  }
  return pairs.concat(nonTextPairs(names));
}

function nonTextPairs(names: Set<string>): ContrastPair[] {
  const out: ContrastPair[] = [];
  for (const s of SURFACES) {
    for (const fg of ['outline', 'focus']) if (names.has(fg) && names.has(s)) out.push({ fg, bg: s, kind: 'nonText' });
  }
  return out;
}

const CONTENT = new Set([
  'onSurface|surface',
  'onSurfaceAlt|surfaceAlt',
  'onSurfaceRaised|surfaceRaised',
  ...SURFACES.flatMap((s) => [`muted|${s}`, `link|${s}`]),
]);

export function isContentPair(fg: string, bg: string): boolean {
  return CONTENT.has(`${fg}|${bg}`);
}

function colorOf(table: WirTokenTable, name: string): Rgba | null {
  const v = table[`color.${name}`];
  if (isColorValue(v)) return parseHex(v.hex);
  return null;
}

/** Evaluates every §7.2 pair of one resolved table. */
export function evaluateContrast(table: WirTokenTable, modeKey: DesignModeKey): ContrastResult[] {
  const names = Object.keys(table)
    .filter((k) => k.startsWith('color.'))
    .map((k) => k.slice(6));
  const dark = modeKey.startsWith('dark');
  const hc = modeKey.includes('ighContrast');
  const surface = colorOf(table, 'surface') ?? (dark ? BLACK : WHITE);
  const results: ContrastResult[] = [];
  for (const p of contrastPairs(names)) {
    const fg0 = colorOf(table, p.fg)!;
    let bg = colorOf(table, p.bg)!;
    // D-7.1: translucent backgrounds over the key's surface (or white/black when bg is the surface)
    if (bg.a < 255) bg = compositeOver(bg, p.bg === 'surface' ? (dark ? BLACK : WHITE) : surface.a < 255 ? compositeOver(surface, dark ? BLACK : WHITE) : surface);
    const fg = fg0.a < 255 ? compositeOver(fg0, bg) : fg0;
    const ratio = contrastRatio(fg, bg);
    const content = isContentPair(p.fg, p.bg);
    const required = p.kind === 'nonText' ? 3 : hc && content ? 7 : 4.5;
    results.push({
      fg: p.fg,
      bg: p.bg,
      kind: p.kind === 'text' && content ? 'content' : p.kind,
      modeKey,
      fgHex: formatHex(fg0),
      bgHex: formatHex(colorOf(table, p.bg)!),
      ratio,
      required,
      pass: ratio >= required,
    });
  }
  return results;
}

export type TypeRole = 'heading' | 'body' | 'ui';

const BASE_ROLES: Record<string, TypeRole> = {
  display: 'heading',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  lead: 'body',
  body: 'body',
  bodySm: 'body',
  label: 'ui',
  caption: 'ui',
  code: 'body',
};

/** Role class of a type token name (design.md D-6.2). */
export function typeRole(name: string): TypeRole {
  const b = BASE_ROLES[name];
  if (b) return b;
  if (/^h[0-9]/.test(name) || name === 'display' || name === 'title') return 'heading';
  if (['label', 'caption', 'overline', 'badge'].includes(name) || name.endsWith('Label')) return 'ui';
  return 'body';
}
