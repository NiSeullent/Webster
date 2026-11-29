/**
 * Shared presentation model → React Native styles. Logical px are RN points/dp; `vw`/`vh` resolve against the canvas
 * (design.md D-10.10); colors are validated `#RRGGBBAA` (R-10.5).
 */
import type { TextStyle, ViewStyle, DimensionValue } from 'react-native';
import type { BoxStyle, Dim, ShadowLayer, TextStyle as WvTextStyle } from '@webster/runtime';
import { dimPx } from '@webster/runtime';
import type { NativeRenderCtx } from './context.js';

/** React Native's strict style types are readonly; renderers build styles incrementally. */
export type Mutable<T> = { -readonly [K in keyof T]: T[K] };
export type MViewStyle = Mutable<ViewStyle>;
export type MTextStyle = Mutable<TextStyle>;

export type ParentDir = 'row' | 'column' | 'layer';

export function dimValue(d: Dim | undefined, ctx: NativeRenderCtx, fontSize = 16): DimensionValue | undefined {
  if (!d) return undefined;
  switch (d.kind) {
    case 'pct':
      return `${d.v}%`;
    case 'fill':
      return '100%';
    case 'auto':
      return 'auto';
    default:
      return dimPx(d, ctx.canvas, 0, fontSize);
  }
}

export function boxShadow(layers: readonly ShadowLayer[] | undefined): string | undefined {
  if (!layers || !layers.length) return undefined;
  return layers.map((l) => `${l.x}px ${l.y}px ${l.blur}px ${l.spread}px ${l.color}`).join(', ');
}

export function sizeStyle(width: Dim | undefined, height: Dim | undefined, parentDir: ParentDir, ctx: NativeRenderCtx): MViewStyle {
  const s: MViewStyle = {};
  if (width) {
    if (width.kind === 'fill') {
      if (parentDir === 'row') {
        s.flexGrow = 1;
        s.flexShrink = 1;
        s.flexBasis = 0;
        s.minWidth = 0;
      } else s.alignSelf = 'stretch';
    } else if (width.kind !== 'auto') s.width = dimValue(width, ctx);
  }
  if (height) {
    if (height.kind === 'fill') {
      if (parentDir === 'column') {
        s.flexGrow = 1;
        s.flexShrink = 1;
        s.flexBasis = 0;
      } else s.alignSelf = 'stretch';
    } else if (height.kind !== 'auto') s.height = dimValue(height, ctx);
  }
  return s;
}

export function boxViewStyle(bs: BoxStyle, parentDir: ParentDir, ctx: NativeRenderCtx): MViewStyle {
  const n = (d: Dim | undefined): number | undefined => dimPx(d, ctx.canvas, 0);
  const s: MViewStyle = {
    flexDirection: bs.layered ? 'column' : bs.direction,
    alignItems: bs.align,
    justifyContent: bs.justify,
    flexWrap: bs.wrap ? 'wrap' : 'nowrap',
    minWidth: 0,
    ...sizeStyle(bs.width, bs.height, parentDir, ctx),
  };
  const pt = dimValue(bs.padding.top, ctx);
  const pr = dimValue(bs.padding.right, ctx);
  const pb = dimValue(bs.padding.bottom, ctx);
  const pl = dimValue(bs.padding.left, ctx);
  if (pt !== undefined) s.paddingTop = pt;
  if (pr !== undefined) s.paddingRight = pr;
  if (pb !== undefined) s.paddingBottom = pb;
  if (pl !== undefined) s.paddingLeft = pl;
  if (bs.gap) s.columnGap = s.rowGap = n(bs.gap);
  if (bs.rowGap) s.rowGap = n(bs.rowGap);
  if (bs.minHeight) s.minHeight = dimValue(bs.minHeight, ctx);
  if (bs.maxWidth) {
    s.maxWidth = dimValue(bs.maxWidth, ctx);
    s.alignSelf = 'center';
    s.width = s.width ?? '100%';
  }
  if (bs.background) s.backgroundColor = bs.background;
  if (bs.radius) s.borderRadius = bs.radius;
  const sh = boxShadow(bs.shadow);
  if (sh) s.boxShadow = sh;
  if (bs.borderWidth) {
    s.borderWidth = bs.borderWidth;
    if (bs.borderColor) s.borderColor = bs.borderColor;
  }
  if (bs.opacity !== undefined) s.opacity = bs.opacity;
  if (bs.backgroundImage || bs.radius) s.overflow = 'hidden';
  return s;
}

/** Text style with design.md §6.2 scaling already applied (renderers disable platform scaling, D-6.3). */
export function textStyle(ts: WvTextStyle, scopeFont?: (f: string) => string): MTextStyle {
  const fam = ts.family[0];
  const s: MTextStyle = {
    fontSize: ts.size,
    fontWeight: String(ts.weight) as TextStyle['fontWeight'],
    lineHeight: ts.lineHeight,
    textAlign: ts.align,
  };
  if (fam) s.fontFamily = scopeFont ? scopeFont(fam) : fam;
  if (ts.letterSpacing) s.letterSpacing = ts.letterSpacing;
  if (ts.italic) s.fontStyle = 'italic';
  if (ts.color) s.color = ts.color;
  return s;
}

/** Minimum 44×44 hit target via hitSlop (R-10.10). */
export function hitSlopFor(width: number, height: number, touch = 44): { top: number; bottom: number; left: number; right: number } | undefined {
  const dx = Math.max(0, (touch - width) / 2);
  const dy = Math.max(0, (touch - height) / 2);
  return dx || dy ? { top: dy, bottom: dy, left: dx, right: dx } : undefined;
}
