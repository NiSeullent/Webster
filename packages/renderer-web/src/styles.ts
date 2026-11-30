/**
 * Styling helpers. Site design is isolated from the WEBSTER service UI:
 *  - one static stylesheet whose every selector is scoped under `.wv-root` and every class is `wv-` prefixed
 *    (no element/global selectors leak out of the canvas);
 *  - dynamic values are inline style objects computed from typed RenderValues (R-10.5); no string prop is ever
 *    interpolated into CSS;
 *  - token-derived CSS custom properties (`--wv-*`) are set on the page root only.
 */
import type { CSSProperties } from 'react';
import type { BoxStyle, Dim, ShadowLayer, TextStyle, Theme } from '@webster/runtime';
import { cssFontFamily } from '@webster/runtime';

export function cssDim(d: Dim | undefined): string | undefined {
  if (!d) return undefined;
  switch (d.kind) {
    case 'px':
      return `${d.v}px`;
    case 'pct':
      return `${d.v}%`;
    case 'vw':
      return `${d.v}cqw`; // canvas units (design.md D-10.10)
    case 'vh':
      return `${d.v}cqh`;
    case 'em':
      return `${d.v}em`;
    case 'fill':
      return '100%';
    case 'auto':
      return 'auto';
  }
}

export function cssColor(hex: string | undefined): string | undefined {
  return hex && /^#[0-9A-F]{8}$/.test(hex) ? hex : undefined;
}

export function cssShadow(layers: readonly ShadowLayer[] | undefined): string | undefined {
  if (!layers || !layers.length) return undefined;
  return layers.map((l) => `${l.x}px ${l.y}px ${l.blur}px ${l.spread}px ${l.color}`).join(', ');
}

export type ParentDir = 'row' | 'column' | 'layer';

/** Translate a shared BoxStyle into CSS. `assetUrl` resolves background images through the host. */
export function boxCss(bs: BoxStyle, parentDir: ParentDir, bgUrl?: string): CSSProperties {
  const s: CSSProperties = {
    display: bs.layered ? 'grid' : 'flex',
    flexDirection: bs.direction,
    alignItems: bs.align,
    justifyContent: bs.justify,
    flexWrap: bs.wrap ? 'wrap' : 'nowrap',
    boxSizing: 'border-box',
    minWidth: 0,
  };
  if (bs.layered) {
    s.gridTemplateAreas = '"layer"';
    s.justifyItems = bs.justify === 'center' ? 'center' : bs.justify === 'flex-end' ? 'end' : 'stretch';
    s.alignItems = bs.align === 'flex-end' ? 'end' : bs.align === 'center' ? 'center' : bs.align === 'stretch' ? 'stretch' : 'start';
  }
  if (bs.gap) s.gap = cssDim(bs.gap);
  if (bs.rowGap) s.rowGap = cssDim(bs.rowGap);
  s.paddingTop = cssDim(bs.padding.top);
  s.paddingBottom = cssDim(bs.padding.bottom);
  s.paddingLeft = cssDim(bs.padding.left);
  s.paddingRight = cssDim(bs.padding.right);
  Object.assign(s, sizeCss(bs.width, bs.height, parentDir));
  if (bs.minHeight) s.minHeight = cssDim(bs.minHeight);
  if (bs.maxWidth) {
    s.maxWidth = cssDim(bs.maxWidth);
    s.marginLeft = 'auto';
    s.marginRight = 'auto';
    s.width = s.width ?? '100%';
  }
  if (bs.background) s.backgroundColor = bs.background;
  if (bgUrl) {
    s.backgroundImage = `url("${encodeURI(bgUrl).replace(/"/g, '%22')}")`;
    s.backgroundSize = 'cover';
    s.backgroundPosition = 'center';
  }
  if (bs.radius) s.borderRadius = `min(${bs.radius}px, 50%)`;
  const sh = cssShadow(bs.shadow);
  if (sh) s.boxShadow = sh;
  if (bs.borderWidth) {
    s.borderWidth = bs.borderWidth;
    s.borderStyle = 'solid';
    if (bs.borderColor) s.borderColor = bs.borderColor;
  }
  if (bs.opacity !== undefined) s.opacity = bs.opacity;
  return s;
}

/** width/height `fill` depends on the parent's main axis. */
export function sizeCss(width: Dim | undefined, height: Dim | undefined, parentDir: ParentDir): CSSProperties {
  const s: CSSProperties = {};
  if (width) {
    if (width.kind === 'fill') {
      if (parentDir === 'row') {
        s.flex = '1 1 0';
        s.minWidth = 0;
      } else {
        s.alignSelf = 'stretch';
        s.width = '100%';
      }
    } else if (width.kind !== 'auto') s.width = cssDim(width);
  }
  if (height) {
    if (height.kind === 'fill') {
      if (parentDir === 'column') {
        s.flex = '1 1 0';
        s.minHeight = 0;
      } else s.alignSelf = 'stretch';
    } else if (height.kind !== 'auto') s.height = cssDim(height);
  }
  return s;
}

export function textCss(ts: TextStyle, scopeFont?: (f: string) => string): CSSProperties {
  const s: CSSProperties = {
    fontFamily: cssFontFamily(ts.family, scopeFont),
    fontSize: `${ts.size}px`,
    fontWeight: ts.weight,
    lineHeight: `${ts.lineHeight}px`,
    letterSpacing: ts.letterSpacing ? `${ts.letterSpacing}px` : undefined,
    fontStyle: ts.italic ? 'italic' : undefined,
    textAlign: ts.align,
    margin: 0,
    overflowWrap: 'anywhere',
  };
  if (ts.color) s.color = ts.color;
  if (ts.maxLines) {
    s.display = '-webkit-box';
    s.WebkitLineClamp = ts.maxLines;
    s.WebkitBoxOrient = 'vertical';
    s.overflow = 'hidden';
  }
  return s;
}

/** Token custom properties set on the page root. */
export function rootVars(theme: Theme): Record<string, string> {
  return {
    '--wv-surface': theme.color('surface'),
    '--wv-on-surface': theme.color('onSurface'),
    '--wv-primary': theme.color('primary'),
    '--wv-on-primary': theme.color('onPrimary'),
    '--wv-muted': theme.color('muted'),
    '--wv-outline': theme.color('outline'),
    '--wv-divider': theme.color('divider'),
    '--wv-link': theme.color('link'),
    '--wv-focus': theme.color('focus'),
    '--wv-focus-w': `${theme.px('size.focusRing') || 2}px`,
    '--wv-raised': theme.color('surfaceRaised'),
    '--wv-alt': theme.color('surfaceAlt'),
    '--wv-overlay': theme.color('overlay'),
    '--wv-touch': `${theme.px('size.touch') || 44}px`,
    '--wv-fast': `${theme.ms('motion.fast')}ms`,
    '--wv-base': `${theme.ms('motion.base')}ms`,
  };
}

/**
 * Canvas root rules (A8.1): the canvas paints its own font, colour, link colour, focus ring and selection, so the
 * host page's global `a`, `:focus-visible` and `::selection` rules (service UI) never reach site content. Values
 * come from the current page's tokens (`--wv-*` on the page root) or the canvas root (`--wv-canvas-*`).
 */
export const CANVAS_STYLES = `
.wv-canvas{font-family:var(--wv-canvas-font,system-ui,-apple-system,"Apple SD Gothic Neo","Noto Sans KR",sans-serif);color:var(--wv-canvas-color,inherit);font-size:16px;line-height:1.4;font-weight:400;font-style:normal;letter-spacing:normal;text-align:start;text-transform:none}
.wv-canvas :where(a){color:inherit}
.wv-canvas :where(:focus-visible){outline:var(--wv-focus-w,2px) solid var(--wv-focus,currentColor);outline-offset:2px}
.wv-canvas ::selection{background:color-mix(in srgb,var(--wv-primary,currentColor) 30%,transparent);color:inherit}
`.trim();

/** The single scoped stylesheet (hoisted once by React 19 `<style href precedence>`). */
export const STYLESHEET = `
.wv-root{position:relative;color:var(--wv-on-surface);-webkit-text-size-adjust:100%;text-size-adjust:100%;forced-color-adjust:auto;box-sizing:border-box;min-width:0}
.wv-root *,.wv-root *::before,.wv-root *::after{box-sizing:border-box}
.wv-root :where(h1,h2,h3,h4,h5,h6,p,blockquote,figure,ul,ol,dl,hr){margin:0}
.wv-root :where(ul,ol){padding-left:1.4em}
.wv-root :where(button){font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
.wv-root :where(button:disabled){cursor:default}
.wv-root :where(input,textarea,select){font:inherit;color:inherit}
.wv-root :where(img,svg,video){display:block;max-width:100%}
.wv-root :focus{outline:none}
.wv-root :focus-visible{outline:var(--wv-focus-w) solid var(--wv-focus);outline-offset:2px}
.wv-root .wv-sr{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.wv-root .wv-hit{position:relative}
.wv-root .wv-hit::before{content:"";position:absolute;left:50%;top:50%;width:max(100%,var(--wv-touch));height:max(100%,var(--wv-touch));transform:translate(-50%,-50%)}
.wv-root .wv-tap{cursor:pointer}
.wv-root .wv-link{color:var(--wv-link);cursor:pointer}
.wv-root.wv-hc .wv-link{text-decoration:underline}
.wv-root .wv-scroll-x{overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.wv-root .wv-scroll-x::-webkit-scrollbar{display:none}
.wv-root .wv-scroll-y{overflow-y:auto;overscroll-behavior:contain}
.wv-root .wv-snap{scroll-snap-type:x mandatory}
.wv-root .wv-snap>*{scroll-snap-align:start}
.wv-root .wv-layer>*{grid-area:layer}
.wv-root .wv-fade{transition:opacity var(--wv-fast) linear}
.wv-root .wv-spin{animation:wv-spin 0.9s linear infinite}
.wv-root .wv-shimmer{animation:wv-shimmer 1.4s ease-in-out infinite}
.wv-root .wv-sheet-backdrop{position:absolute;inset:0;background:var(--wv-overlay)}
.wv-root .wv-dialog-layer{position:absolute;inset:0;z-index:500;display:flex;flex-direction:column;justify-content:flex-end}
.wv-root .wv-boundary{display:flex;align-items:center;justify-content:center;background:#F2F2F5;color:#5C5E66;font:14px/1.4 system-ui,-apple-system,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;text-align:center;padding:16px}
.wv-root .wv-input{width:100%;min-height:var(--wv-touch);border:1px solid var(--wv-outline);border-radius:8px;padding:10px 12px;background:var(--wv-surface)}
.wv-root .wv-input[aria-invalid="true"]{border-color:#C3262C}
.wv-root .wv-input::placeholder{color:var(--wv-muted);opacity:1}
.wv-root .wv-range{width:100%;accent-color:var(--wv-primary);min-height:var(--wv-touch)}
@keyframes wv-spin{to{transform:rotate(360deg)}}
@keyframes wv-shimmer{0%,100%{opacity:1}50%{opacity:.45}}
@media (prefers-reduced-motion: reduce){.wv-root .wv-spin,.wv-root .wv-shimmer{animation:none}.wv-root .wv-fade{transition:none}}
.wv-root.wv-rm .wv-spin,.wv-root.wv-rm .wv-shimmer{animation:none}
.wv-root.wv-rm .wv-fade{transition:none}
`.trim();
