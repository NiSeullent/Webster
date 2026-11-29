/**
 * Runtime mode selection and table access (design.md §8.2, §9). Platform-neutral.
 */
import type {
  ColorModeLock,
  ColorScheme,
  ColorValue,
  DesignModeKey,
  DurationValue,
  LengthValue,
  ShadowLayerRecord,
  TypographyRecord,
  ViewerAppearance,
  WirDesign,
  WirTokenTable,
  WirTokenValue,
} from '@webster/wir';

export interface ModeSelectionInput {
  /** Site lock (`site { colorMode }`), from `design.colorMode`. */
  readonly siteColorMode: ColorModeLock;
  /** Page lock (`WirPageOptions.colorMode`), replaces the site lock while that page is current (D-9.0). */
  readonly pageColorMode?: ColorModeLock | undefined;
  /** `design.supports.dark`. */
  readonly supportsDark: boolean;
  /** Viewer preferences; only `colorScheme` and `highContrast` matter here. */
  readonly appearance: Pick<ViewerAppearance, 'colorScheme' | 'highContrast'>;
  /** Preview Mode may force any emitted key (D-9.4). */
  readonly forcedKey?: DesignModeKey | undefined;
}

export interface ModeSelection {
  readonly scheme: ColorScheme;
  readonly highContrast: boolean;
  readonly key: DesignModeKey;
}

/**
 * design.md §9: the site (or page) lock beats the viewer's scheme; the viewer's highContrast always wins;
 * dark falls back to light without dark support.
 */
export function selectModeKey(input: ModeSelectionInput): ModeSelection {
  const emitted: DesignModeKey[] = input.supportsDark ? ['light', 'dark', 'highContrast', 'dark+highContrast'] : ['light', 'highContrast'];
  if (input.forcedKey && emitted.includes(input.forcedKey)) {
    const key = input.forcedKey;
    return { key, scheme: key.startsWith('dark') ? 'dark' : 'light', highContrast: key === 'highContrast' || key === 'dark+highContrast' };
  }
  const lock = input.pageColorMode && input.pageColorMode !== 'auto' ? input.pageColorMode : input.siteColorMode;
  let scheme: ColorScheme = lock !== 'auto' ? lock : input.appearance.colorScheme;
  if (scheme === 'dark' && !input.supportsDark) scheme = 'light';
  const hc = input.appearance.highContrast;
  const key: DesignModeKey = scheme === 'dark' ? (hc ? 'dark+highContrast' : 'dark') : hc ? 'highContrast' : 'light';
  return { scheme, highContrast: hc, key };
}

/** `table := key = "light" ? tokens : tokens ⊕ modes[key]` (shallow merge; no alias resolution at runtime). */
export function tableFor(design: Pick<WirDesign, 'tokens' | 'modes'>, key: DesignModeKey): WirTokenTable {
  if (key === 'light') return design.tokens;
  const over = design.modes[key];
  if (!over) return design.tokens;
  return { ...design.tokens, ...over };
}

/** Convenience: select and merge in one step for a viewer. */
export function activeTable(
  design: Pick<WirDesign, 'tokens' | 'modes' | 'supports' | 'colorMode'>,
  appearance: Pick<ViewerAppearance, 'colorScheme' | 'highContrast'>,
  pageColorMode?: ColorModeLock,
): { table: WirTokenTable; selection: ModeSelection } {
  const selection = selectModeKey({ siteColorMode: design.colorMode, pageColorMode, supportsDark: design.supports.dark, appearance });
  return { table: tableFor(design, selection.key), selection };
}

/**
 * Fills keys missing from `table` with `fallback` values and reports them (runtime.md §3.2 / WR4003: renderers
 * use the shipped `base` for a base token the table lacks).
 */
export function withBaseFallback(table: WirTokenTable, fallback: WirTokenTable): { table: WirTokenTable; missing: string[] } {
  const missing = Object.keys(fallback).filter((k) => !(k in table));
  if (missing.length === 0) return { table, missing };
  const out: WirTokenTable = { ...table };
  for (const k of missing) out[k] = fallback[k]!;
  return { table: out, missing };
}

// --- typed getters -------------------------------------------------------------------------------

function isTagged(v: unknown, t: string): boolean {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && (v as { $t?: string }).$t === t;
}

export function isColorValue(v: unknown): v is ColorValue {
  return isTagged(v, 'color');
}

export function isLengthValue(v: unknown): v is LengthValue {
  return isTagged(v, 'length');
}

export function isDurationValue(v: unknown): v is DurationValue {
  return isTagged(v, 'duration');
}

export function colorToken(table: WirTokenTable, key: string): ColorValue | undefined {
  const v = table[key];
  return isTagged(v, 'color') ? (v as ColorValue) : undefined;
}

export function lengthToken(table: WirTokenTable, key: string): LengthValue | undefined {
  const v = table[key];
  return isTagged(v, 'length') ? (v as LengthValue) : undefined;
}

export function durationToken(table: WirTokenTable, key: string): DurationValue | undefined {
  const v = table[key];
  return isTagged(v, 'duration') ? (v as DurationValue) : undefined;
}

export function typeToken(table: WirTokenTable, key: string): TypographyRecord | undefined {
  const v = table[key];
  return typeof v === 'object' && v !== null && !Array.isArray(v) && 'family' in v ? (v as TypographyRecord) : undefined;
}

export function shadowToken(table: WirTokenTable, key: string): readonly ShadowLayerRecord[] | undefined {
  const v = table[key];
  return Array.isArray(v) && (v.length === 0 || typeof v[0] === 'object') ? (v as readonly ShadowLayerRecord[]) : undefined;
}

/** Category of a flat key (`color.primary` → `color`). */
export function categoryOf(key: string): string {
  const i = key.indexOf('.');
  return i < 0 ? key : key.slice(0, i);
}

/** Splits a table by category, preserving order. */
export function byCategory(table: WirTokenTable): Record<string, Record<string, WirTokenValue>> {
  const out: Record<string, Record<string, WirTokenValue>> = {};
  for (const key of Object.keys(table)) {
    const c = categoryOf(key);
    (out[c] ??= {})[key.slice(c.length + 1)] = table[key]!;
  }
  return out;
}
