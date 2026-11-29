/**
 * Site canvas geometry (design.md §10, ADR 0203). Pure functions shared by web and native hosts.
 */
import { BLACK, WHITE, formatHex, mix, parseHex, relativeLuminance, type Rgba } from './color.js';

export const CANVAS_MIN_WIDTH = 360;
export const CANVAS_MAX_WIDTH = 520;
/** Studio device frames (D-10.3). */
export const DEVICE_FRAMES = [
  { name: 'compact-360', width: 360, height: 780 },
  { name: 'phone-390', width: 390, height: 844 },
  { name: 'phone-430', width: 430, height: 932 },
  { name: 'column-520', width: 520, height: 900 },
] as const;

/** Feed Mode site bar height above the bottom safe area (viewport.md V-6.4). */
export const SITE_BAR_HEIGHT = 56;

export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const ZERO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

export type Presentation = 'compact' | 'column';

export interface CanvasGeometry {
  /** Canvas width W. */
  readonly width: number;
  /** Canvas height H. */
  readonly height: number;
  /** Left offset of the canvas inside the stage. */
  readonly left: number;
  readonly presentation: Presentation;
  /** Insets applied as content padding (D-10.5–D-10.7). */
  readonly insets: Insets;
}

export interface CanvasInput {
  /** Stage width Sw in logical px. */
  readonly stageWidth: number;
  /** Stage height Sh in logical px. */
  readonly stageHeight: number;
  /** OS safe-area insets of the stage (relative to the stage edges). */
  readonly safeArea?: Insets;
  /** Host chrome overlaying the canvas, e.g. the Feed site bar in compact presentation. */
  readonly overlay?: Partial<Insets>;
  /** Shortcut: Feed Mode on compact presentation adds the 56 px site bar to `insets.bottom` (V-6.4). */
  readonly feedSiteBar?: boolean;
}

/**
 * design.md §10.1:
 *   W = Sw if Sw < 360, else clamp(360, Sw, 520); H = Sh; left = round((Sw − W) / 2);
 *   presentation = compact if W = Sw, else column.
 */
export function canvasWidth(stageWidth: number): number {
  if (stageWidth < CANVAS_MIN_WIDTH) return Math.max(0, stageWidth);
  return Math.min(CANVAS_MAX_WIDTH, Math.max(CANVAS_MIN_WIDTH, stageWidth));
}

export function computeCanvas(input: CanvasInput): CanvasGeometry {
  const width = canvasWidth(input.stageWidth);
  const height = Math.max(0, input.stageHeight);
  const left = Math.round((input.stageWidth - width) / 2);
  const presentation: Presentation = width === input.stageWidth ? 'compact' : 'column';
  const sa = input.safeArea ?? ZERO_INSETS;
  const right = left + width;
  // Only the parts of the OS safe area that intersect the canvas count (D-10.7).
  const intersectL = Math.max(0, sa.left - left);
  const intersectR = Math.max(0, sa.right - (input.stageWidth - right));
  let insets: Insets = { top: sa.top, right: intersectR, bottom: sa.bottom, left: intersectL };
  const o = input.overlay ?? {};
  insets = {
    top: insets.top + (o.top ?? 0),
    right: insets.right + (o.right ?? 0),
    bottom: insets.bottom + (o.bottom ?? 0) + (input.feedSiteBar && presentation === 'compact' ? SITE_BAR_HEIGHT : 0),
    left: insets.left + (o.left ?? 0),
  };
  return { width, height, left, presentation, insets };
}

/** Canvas-relative units (design.md §10.4, §11): `vw`/`vh`/`svh` are 1 % of W/H. */
export function canvasUnitToPx(value: number, unit: 'px' | 'vw' | 'vh' | 'svh', canvas: { width: number; height: number }): number {
  switch (unit) {
    case 'vw':
      return (value * canvas.width) / 100;
    case 'vh':
    case 'svh':
      return (value * canvas.height) / 100;
    default:
      return value;
  }
}

/** D-10.6: which insets a Section adds as padding. */
export function sectionPadding(insets: Insets, opts: { first: boolean; last: boolean; fillViewport: boolean }): Insets {
  return {
    left: insets.left,
    right: insets.right,
    top: opts.first || opts.fillViewport ? insets.top : 0,
    bottom: opts.last || opts.fillViewport ? insets.bottom : 0,
  };
}

/** `Grid(columns: auto, minItem, gap)`: `max(1, floor((contentWidth + g) / (minItem + g)))` (D-10.12). */
export function autoGridColumns(contentWidth: number, minItem: number, gap: number): number {
  if (minItem + gap <= 0) return 1;
  return Math.max(1, Math.floor((contentWidth + gap) / (minItem + gap)));
}

export interface Backdrop {
  /** B, opaque `#RRGGBBAA`. */
  readonly color: string;
  /** Vignette edge `mix(B, #000000, 0.25)`. */
  readonly edge: string;
  /** CSS background value. */
  readonly css: string;
  /** Service chrome appearance on the backdrop (D-10.9). */
  readonly chrome: 'dark' | 'light';
}

/**
 * Ambient backdrop of column presentation (design.md §10.3):
 *   B = mix(S, #000, 0.30) if L(S) ≥ 0.18, else mix(S, #FFF, 0.06); alpha 1;
 *   radial-gradient(ellipse at the column centre, B 0%, B 55%, mix(B, #000, 0.25) 100%).
 */
export function ambientBackdrop(surface: string | Rgba): Backdrop {
  const s = typeof surface === 'string' ? parseHex(surface) : surface;
  const opaque: Rgba = { r: s.r, g: s.g, b: s.b, a: 255 };
  const b0 = relativeLuminance(opaque) >= 0.18 ? mix(opaque, BLACK, 0.3) : mix(opaque, WHITE, 0.06);
  const b: Rgba = { ...b0, a: 255 };
  const edge: Rgba = { ...mix(b, BLACK, 0.25), a: 255 };
  const color = formatHex(b);
  const edgeHex = formatHex(edge);
  return {
    color,
    edge: edgeHex,
    css: `radial-gradient(ellipse at 50% 50%, ${color} 0%, ${color} 55%, ${edgeHex} 100%)`,
    chrome: relativeLuminance(b) < 0.18 ? 'dark' : 'light',
  };
}

export interface AmbientImagePolicy {
  readonly reducedTransparency: boolean;
  readonly dataSaver: boolean;
  readonly forcedColors: boolean;
}

/** D-10.8: the blurred ambient image is omitted under reduced transparency, data saver or forced colors. */
export function ambientImageAllowed(p: AmbientImagePolicy): boolean {
  return !p.reducedTransparency && !p.dataSaver && !p.forcedColors;
}

/** D-10.8 constants. */
export const AMBIENT_IMAGE = { blurSigmaPx: 48, opacity: 0.35 } as const;
