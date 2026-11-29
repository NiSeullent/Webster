/**
 * Canvas geometry and presentation formulas shared by both renderers (design.md §6.2, §10, §13; ADR-0203).
 * Keeping them here guarantees Web and Native compute identical numbers (runtime.md §11.1 item 5).
 */
import { mixColors } from './builtins.js';

export interface CanvasGeometry {
  /** Canvas width W. */
  width: number;
  /** Canvas height H. */
  height: number;
  /** Left offset of the canvas inside the stage. */
  left: number;
  presentation: 'compact' | 'column';
}

/** design.md §10.1. */
export function canvasGeometry(stageWidth: number, stageHeight: number): CanvasGeometry {
  const Sw = Math.max(0, stageWidth);
  const W = Sw < 360 ? Sw : Math.min(520, Math.max(360, Sw));
  return { width: W, height: Math.max(0, stageHeight), left: Math.round((Sw - W) / 2), presentation: W === Sw ? 'compact' : 'column' };
}

/** design.md §6.2 text scaling with size-dependent damping. */
export function effectiveTextSize(size: number, textScale: number): number {
  const s1 = Math.min(3, Math.max(0.85, Number.isFinite(textScale) ? textScale : 1));
  const k = size <= 20 ? 1 : size >= 40 ? 0.5 : 1 - (0.5 * (size - 20)) / 20;
  return size * (1 + (s1 - 1) * k);
}

/** WCAG relative luminance of `#RRGGBB[AA]`. */
export function relativeLuminance(hex: string): number {
  const ch = (i: number): number => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** design.md §10.3 ambient backdrop: returns { base, edge } as `#RRGGBB`. */
export function backdropColors(surfaceHex: string): { base: string; edge: string } {
  const S = surfaceHex.length === 7 ? `${surfaceHex}FF` : surfaceHex;
  const B = (relativeLuminance(S) >= 0.18 ? mixColors(S, '#000000FF', 0.3) : mixColors(S, '#FFFFFFFF', 0.06)).slice(0, 7) + 'FF';
  const edge = mixColors(B, '#000000FF', 0.25);
  return { base: B.slice(0, 7), edge: edge.slice(0, 7) };
}

export const IMAGE_WIDTH_BUCKETS = [160, 240, 320, 480, 640, 750, 828, 1080, 1280, 1536, 2048] as const;

/** design.md D-13.5: requested pixel width for an image rendered `renderedWidth` px wide. */
export function imageRequestWidth(renderedWidth: number, dpr: number, opts: { dataSaver?: boolean; intrinsicWidth?: number } = {}): { width: number; dpr: number } {
  let d = Math.min(3, Math.max(1, Number.isFinite(dpr) ? dpr : 1));
  if (opts.dataSaver) d = Math.min(d, 2);
  const need = Math.ceil(Math.max(1, renderedWidth) * d);
  let w: number = IMAGE_WIDTH_BUCKETS.find((b) => b >= need) ?? 2048;
  if (opts.intrinsicWidth && opts.intrinsicWidth > 0) w = Math.min(w, opts.intrinsicWidth);
  return { width: w, dpr: d };
}

/** design.md D-13.4 focal-point cropping for `cover`: offset and drawn size. */
export function focalCrop(cw: number, ch: number, iw: number, ih: number, focal: { x: number; y: number } = { x: 0.5, y: 0.5 }): { x: number; y: number; width: number; height: number } {
  if (iw <= 0 || ih <= 0) return { x: 0, y: 0, width: cw, height: ch };
  const fx = Math.min(1, Math.max(0, focal.x));
  const fy = Math.min(1, Math.max(0, focal.y));
  const s = Math.max(cw / iw, ch / ih);
  const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
  const ox = clamp(cw / 2 - fx * iw * s, cw - iw * s, 0);
  const oy = clamp(ch / 2 - fy * ih * s, ch - ih * s, 0);
  return { x: ox, y: oy, width: iw * s, height: ih * s };
}

/** design.md D-10.12 auto column count. */
export function gridColumns(contentWidth: number, minItem: number, gap: number, maxColumns = 12): number {
  if (minItem <= 0) return 1;
  return Math.max(1, Math.min(maxColumns, Math.floor((contentWidth + gap) / (minItem + gap))));
}
