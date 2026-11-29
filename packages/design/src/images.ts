/**
 * Image fit, focal point, ratio and resolution helpers (design.md §13). Pure functions shared by both renderers.
 */
import type { AssetValue, FocalPoint } from '@webster/wir';

export const DEFAULT_FOCAL: FocalPoint = { x: 0.5, y: 0.5 };
export const WIDTH_BUCKETS = [160, 240, 320, 480, 640, 750, 828, 1080, 1280, 1536, 2048] as const;
export const MAX_REQUEST_WIDTH = 2048;

export type ImageFit = 'cover' | 'contain';

export interface ImagePlacement {
  /** Drawn image offset inside the container (px). */
  readonly x: number;
  readonly y: number;
  /** Drawn image size (px). */
  readonly width: number;
  readonly height: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Validates a focal point (WV4052 outside [0, 1]). */
export function isValidFocal(f: FocalPoint): boolean {
  return Number.isFinite(f.x) && Number.isFinite(f.y) && f.x >= 0 && f.x <= 1 && f.y >= 0 && f.y <= 1;
}

/** The prop overrides `asset.focal`; the default is (0.5, 0.5) (D-13.4). */
export function effectiveFocal(prop: FocalPoint | undefined, asset?: Pick<AssetValue, 'focal'>): FocalPoint {
  return prop ?? asset?.focal ?? DEFAULT_FOCAL;
}

/**
 * D-13.4 (cover):
 *   s  = max(cw / iw, ch / ih)
 *   ox = clamp(cw/2 − x·iw·s, cw − iw·s, 0)
 *   oy = clamp(ch/2 − y·ih·s, ch − ih·s, 0)
 * `contain` centres the scaled image (letterbox areas are transparent, D-13.3).
 */
export function placeImage(cw: number, ch: number, iw: number, ih: number, fit: ImageFit = 'cover', focal: FocalPoint = DEFAULT_FOCAL): ImagePlacement {
  if (iw <= 0 || ih <= 0 || cw <= 0 || ch <= 0) return { x: 0, y: 0, width: Math.max(0, cw), height: Math.max(0, ch) };
  if (fit === 'contain') {
    const s = Math.min(cw / iw, ch / ih);
    return { x: (cw - iw * s) / 2, y: (ch - ih * s) / 2, width: iw * s, height: ih * s };
  }
  const s = Math.max(cw / iw, ch / ih);
  const w = iw * s;
  const h = ih * s;
  const ox = clamp(cw / 2 - focal.x * w, cw - w, 0);
  const oy = clamp(ch / 2 - focal.y * h, ch - h, 0);
  return { x: ox, y: oy, width: w, height: h };
}

/** Web: `object-position: <ox>px <oy>px` for cover with a focal point. */
export function objectPosition(cw: number, ch: number, iw: number, ih: number, focal: FocalPoint = DEFAULT_FOCAL): string {
  const p = placeImage(cw, ch, iw, ih, 'cover', focal);
  return `${round2(p.x)}px ${round2(p.y)}px`;
}

/** Parses `ratio`: `"w:h"`, `"w/h"` or a number. Returns width/height or null. */
export function parseRatio(r: string | number | undefined | null): number | null {
  if (r === undefined || r === null) return null;
  if (typeof r === 'number') return Number.isFinite(r) && r > 0 ? r : null;
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*[:/]\s*([0-9]+(?:\.[0-9]+)?)\s*$/.exec(r);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return w > 0 && h > 0 ? w / h : null;
}

/** D-13.2: reserved ratio = prop ratio, else intrinsic ratio, else null (no reservation possible). */
export function reservedRatio(prop: string | number | undefined, asset?: Pick<AssetValue, 'width' | 'height'>): number | null {
  const p = parseRatio(prop);
  if (p) return p;
  if (asset?.width && asset.height) return asset.width / asset.height;
  return null;
}

/** WV4053: ratio outside 1:4 … 4:1. */
export function ratioOutOfRange(ratio: number): boolean {
  return ratio < 0.25 || ratio > 4;
}

/**
 * D-13.5: requested pixel width = ceil(renderedWidth · dpr) rounded **up** to the bucket list, capped at 2048
 * and at the intrinsic width; dpr clamped to [1, 3], and to 2 under data saver.
 */
export function requestWidth(renderedWidth: number, dpr: number, opts: { intrinsicWidth?: number; dataSaver?: boolean } = {}): number {
  const maxDpr = opts.dataSaver ? 2 : 3;
  const d = clamp(Number.isFinite(dpr) ? dpr : 1, 1, maxDpr);
  const px = Math.ceil(Math.max(0, renderedWidth) * d);
  let w: number = WIDTH_BUCKETS.find((b) => b >= px) ?? MAX_REQUEST_WIDTH;
  w = Math.min(w, MAX_REQUEST_WIDTH);
  if (opts.intrinsicWidth && opts.intrinsicWidth > 0) w = Math.min(w, opts.intrinsicWidth);
  return w;
}

/** D-13.5: dpr clamp used by `host.assetUrl`. */
export function clampDpr(dpr: number, dataSaver = false): number {
  return clamp(Number.isFinite(dpr) ? dpr : 1, 1, dataSaver ? 2 : 3);
}

/** D-13.6: color shown before decode: `asset.dominant`, else the active `color.surfaceAlt`. */
export function placeholderColor(asset: Pick<AssetValue, 'dominant'> | undefined, surfaceAltHex: string): string {
  const d = asset?.dominant;
  return d && /^#[0-9A-F]{8}$/.test(d) ? d : surfaceAltHex;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
