/**
 * `@webster/design/site` — everything a renderer of *site content* may use (design.md D-2.5):
 * the built-in `base`, the reference resolver, mode selection, token → CSS / React Native, contrast,
 * canvas geometry, motion, typography scaling, font catalog and image helpers.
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
export * from './wdesign/index.js';
export { BASE_SOURCE } from './generated/sources.js';

import type { WirDesign } from '@webster/wir';
import { resolvedBase } from './wdesign/index.js';

/** The resolved `base` as a WIR design section (renderer fallback for incomplete tables, runtime.md §3.2 / WR4003). */
export function baseWirDesign(): WirDesign {
  return resolvedBase().wir;
}
