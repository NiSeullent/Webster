/**
 * `@webster/design/site` — everything a renderer of *site content* may use (design.md D-2.5):
 * the built-in `base` (as resolved by the compiler), mode selection, token → CSS / React Native, contrast,
 * canvas geometry, motion, typography scaling, font catalog and image helpers. Design *resolution* belongs to the
 * compiler (@webster/wview-lang); published builds carry resolved tables (WIR `design`).
 */
export * from './color.js';
export * from './tables.js';
export * from './css.js';
export * from './native.js';
export * from './canvas.js';
export * from './motion.js';
export * from './typography.js';
export * from './fonts.js';
export * from './images.js';
export * from './contrast.js';

import type { DesignModeKey, WirDesign, WirTokenTable } from '@webster/wir';
import { BASE_DESIGN } from './generated/base-design.js';
import { tableFor } from './tables.js';

/** A resolved design: the WIR design section and the full table of every emitted mode key. */
export interface ResolvedDesign {
  readonly wir: WirDesign;
  readonly tables: Readonly<Partial<Record<DesignModeKey, WirTokenTable>>>;
  /** Design diagnostics (WV40xx) the compiler reported while resolving it. */
  readonly diagnostics: readonly { readonly code: string; readonly severity: string; readonly message: string }[];
}

/** The mode keys a design emits (design.md §8.1): dark keys only when it supports dark. */
export function modeKeysOf(design: Pick<WirDesign, 'supports'>): DesignModeKey[] {
  return design.supports.dark ? ['light', 'highContrast', 'dark', 'dark+highContrast'] : ['light', 'highContrast'];
}

/** Wraps a WIR design section with its full per-key tables. */
export function resolvedFromWir(wir: WirDesign, diagnostics: ResolvedDesign['diagnostics'] = []): ResolvedDesign {
  const tables: Partial<Record<DesignModeKey, WirTokenTable>> = {};
  for (const k of modeKeysOf(wir)) tables[k] = tableFor(wir, k);
  return { wir, tables, diagnostics };
}

let base: ResolvedDesign | null = null;

/** `base` as resolved by the compiler (generated at build time from packages/wview-lang/stdlib/base.wdesign). */
export function resolvedBase(): ResolvedDesign {
  return (base ??= resolvedFromWir(BASE_DESIGN));
}

/** The resolved `base` as a WIR design section (renderer fallback for incomplete tables, runtime.md §3.2 / WR4003). */
export function baseWirDesign(): WirDesign {
  return BASE_DESIGN;
}
