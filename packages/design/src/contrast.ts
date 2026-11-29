/**
 * Readability and contrast checks on resolved tables (design.md §7). Pure functions shared by the
 * resolver, Studio and the theme-library tests.
 */
import type { DesignModeKey, TypographyRecord, WirTokenTable } from '@webster/wir';
import { BLACK, WHITE, compositeOver, contrastRatio, formatHex, formatRatio, parseHex, type Rgba } from '../color.js';
import { diag, type DesignDiagnostic } from './diagnostics.js';
import { isColorValue } from '../tables.js';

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

/** WV4020 / WV4021 / WV4022 for one table, messages per D-7.2. */
export function contrastDiagnostics(table: WirTokenTable, modeKey: DesignModeKey): DesignDiagnostic[] {
  const out: DesignDiagnostic[] = [];
  for (const r of evaluateContrast(table, modeKey)) {
    const head = `[${modeKey}] color.${r.fg} ${r.fgHex} on color.${r.bg} ${r.bgHex}: ${formatRatio(r.ratio)}:1`;
    if (r.kind === 'nonText') {
      if (r.ratio < 3) out.push(diag('WV4022', `${head} < 3:1 (non-text)`));
    } else if (r.ratio < 3) {
      out.push(diag('WV4021', `${head} < 3:1`));
    } else if (r.ratio < 4.5) {
      out.push(diag('WV4020', `${head} < 4.5:1`));
    } else if (r.required === 7 && r.ratio < 7) {
      out.push(diag('WV4020', `${head} < 7:1 (AAA, highContrast content pair)`));
    }
  }
  return out;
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

/** WV4030–WV4034 for one table (design.md §7.1). */
export function readabilityDiagnostics(table: WirTokenTable, modeKey: DesignModeKey): DesignDiagnostic[] {
  const out: DesignDiagnostic[] = [];
  for (const key of Object.keys(table).sort()) {
    if (!key.startsWith('type.')) continue;
    const rec = table[key] as TypographyRecord;
    const name = key.slice(5);
    const role = typeRole(name);
    const size = rec.size.value;
    if (size < 10) out.push(diag('WV4032', `[${modeKey}] ${key} size ${size}px is below the 10px minimum`));
    else if (size < 12) out.push(diag('WV4031', `[${modeKey}] ${key} size ${size}px is below 12px`));
    else if (role === 'body' && size < 14) out.push(diag('WV4030', `[${modeKey}] body text ${key} size ${size}px is below 14px`));
    if (rec.line < 1) out.push(diag('WV4034', `[${modeKey}] ${key} line-height ${rec.line} is below 1.0`));
    else if (role === 'body' && rec.line < 1.3) out.push(diag('WV4033', `[${modeKey}] body text ${key} line-height ${rec.line} is below 1.3`));
  }
  return out;
}

/** Runs all §7 checks on every emitted table. Messages that repeat across keys are kept per key. */
export function checkDesignTables(tables: Partial<Record<DesignModeKey, WirTokenTable>>): DesignDiagnostic[] {
  const out: DesignDiagnostic[] = [];
  const readSeen = new Set<string>();
  for (const k of Object.keys(tables) as DesignModeKey[]) {
    const t = tables[k]!;
    out.push(...contrastDiagnostics(t, k));
    for (const d of readabilityDiagnostics(t, k)) {
      // type tokens rarely differ per key; report each distinct finding once
      const id = d.code + d.message.replace(/^\[[^\]]+\] /, '');
      if (readSeen.has(id)) continue;
      readSeen.add(id);
      out.push(d);
    }
  }
  return out;
}
