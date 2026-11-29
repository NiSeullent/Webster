/** Text scaling (design.md §6.2), identical on every platform. */

export const TEXT_SCALE_MIN = 0.85;
export const TEXT_SCALE_MAX = 3.0;

/** Damping factor k(s) for a base size s in px. */
export function textScaleDamping(size: number): number {
  if (size <= 20) return 1;
  if (size >= 40) return 0.5;
  return 1 - (0.5 * (size - 20)) / 20;
}

/** `effectiveSize(s) = s · (1 + (s' − 1) · k(s))` with `s' = clamp(textScale, 0.85, 3.0)`. */
export function effectiveFontSize(size: number, textScale: number): number {
  const s = Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, Number.isFinite(textScale) ? textScale : 1));
  return size * (1 + (s - 1) * textScaleDamping(size));
}

/** Web: the browser default font size ÷ 16 is the text scale (design.md §6.2). */
export function textScaleFromRootFontSize(px: number): number {
  return px > 0 ? px / 16 : 1;
}
