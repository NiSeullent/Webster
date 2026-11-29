/**
 * Color math shared by the resolver, the contrast checker and the renderers (design.md §3.3, §7, §10.3).
 *
 * All colors are sRGB with straight (non-premultiplied) alpha. The canonical text form is uppercase
 * `#RRGGBBAA` (design.md D-3.4).
 */

export interface Rgba {
  /** 0..255 */
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** 0..255 (8-bit alpha, like the hex form). */
  readonly a: number;
}

const HEX_RE = /^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const CANONICAL_RE = /^#[0-9A-F]{8}$/;

/** True for `#RGB`, `#RGBA`, `#RRGGBB` and `#RRGGBBAA` (case-insensitive). */
export function isHexColor(text: string): boolean {
  return HEX_RE.test(text);
}

/** True for the canonical WIR form `#RRGGBBAA` (uppercase). Renderers validate with this (runtime.md R-10.5). */
export function isCanonicalHex(text: string): boolean {
  return CANONICAL_RE.test(text);
}

/** Parses any accepted hex form. Throws on malformed input. */
export function parseHex(text: string): Rgba {
  const m = HEX_RE.exec(text);
  if (!m) throw new Error(`invalid color ${JSON.stringify(text)}`);
  let h = m[1]!;
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
  if (h.length === 6) h += 'ff';
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
    a: parseInt(h.slice(6, 8), 16),
  };
}

function hex2(n: number): string {
  const v = Math.max(0, Math.min(255, Math.round(n)));
  return v.toString(16).toUpperCase().padStart(2, '0');
}

/** Formats as canonical `#RRGGBBAA`. Channels are rounded and clamped. */
export function formatHex(c: Rgba): string {
  return `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${hex2(c.a)}`;
}

/** Canonicalises any accepted hex form (`#F0A` → `#FF00AAFF`). */
export function canonicalHex(text: string): string {
  return formatHex(parseHex(text));
}

/** `alpha(c, a)`: replaces the alpha channel, `a` in 0..1. */
export function withAlpha(c: Rgba, a: number): Rgba {
  return { r: c.r, g: c.g, b: c.b, a: Math.round(clamp01(a) * 255) };
}

/**
 * `mix(c1, c2, t)`: per-channel linear interpolation in gamma-encoded sRGB, alpha included,
 * `round(c1·(1−t) + c2·t)` per 8-bit channel (design.md §3.3).
 */
export function mix(c1: Rgba, c2: Rgba, t: number): Rgba {
  const k = clamp01(t);
  const f = (x: number, y: number) => Math.round(x * (1 - k) + y * k);
  return { r: f(c1.r, c2.r), g: f(c1.g, c2.g), b: f(c1.b, c2.b), a: f(c1.a, c2.a) };
}

/** Composites `fg` over an opaque-or-not `bg` (source-over). The result's alpha is the combined coverage. */
export function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const fa = fg.a / 255;
  const ba = bg.a / 255;
  const oa = fa + ba * (1 - fa);
  if (oa === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const ch = (f: number, b: number) => (f * fa + b * ba * (1 - fa)) / oa;
  return { r: ch(fg.r, bg.r), g: ch(fg.g, bg.g), b: ch(fg.b, bg.b), a: oa * 255 };
}

function channelLinear(c8: number): number {
  const c = c8 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2.x relative luminance of the color's RGB channels (alpha ignored). */
export function relativeLuminance(c: Rgba | string): number {
  const v = typeof c === 'string' ? parseHex(c) : c;
  return 0.2126 * channelLinear(v.r) + 0.7152 * channelLinear(v.g) + 0.0722 * channelLinear(v.b);
}

/** WCAG 2.x contrast ratio `(L1 + 0.05) / (L2 + 0.05)`, unrounded. Both colors are treated as opaque. */
export function contrastRatio(a: Rgba | string, b: Rgba | string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

export const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 255 };
export const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 255 };

/**
 * Contrast of a foreground over a background following design.md D-7.1:
 * a translucent background is first composited over `under` (the key's `color.surface`, or
 * white/black when the background *is* the surface); then a translucent foreground is composited
 * over the resulting background.
 */
export function effectiveContrast(fg: Rgba | string, bg: Rgba | string, under: Rgba | string = WHITE): number {
  const f = typeof fg === 'string' ? parseHex(fg) : fg;
  let b = typeof bg === 'string' ? parseHex(bg) : bg;
  const u = typeof under === 'string' ? parseHex(under) : under;
  if (b.a < 255) b = compositeOver(b, u.a < 255 ? compositeOver(u, WHITE) : u);
  const ef = f.a < 255 ? compositeOver(f, b) : f;
  return contrastRatio(ef, b);
}

/** Rounds a ratio for display (`3.10`). Comparisons MUST use the unrounded value (design.md §7.2). */
export function formatRatio(ratio: number): string {
  return (Math.floor(ratio * 100 + 1e-9) / 100).toFixed(2);
}

/** CSS `rgba()` text for a canonical color (some older engines lack `#RRGGBBAA`). */
export function toCssRgba(c: Rgba | string): string {
  const v = typeof c === 'string' ? parseHex(c) : c;
  if (v.a === 255) return `rgb(${v.r} ${v.g} ${v.b})`;
  return `rgb(${v.r} ${v.g} ${v.b} / ${trimNumber(v.a / 255, 3)})`;
}

export function trimNumber(n: number, digits: number): string {
  return String(Number(n.toFixed(digits)));
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
