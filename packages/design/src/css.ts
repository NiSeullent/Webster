/**
 * Resolved token table → CSS custom properties (web renderer, Studio, service pages).
 *
 * Naming: `--wv-<category>-<kebab-name>`, e.g. `color.onPrimary` → `--wv-color-on-primary`.
 * Typography tokens expand to `-family`, `-size`, `-weight`, `-line`, `-tracking`, `-style` and a `font`
 * shorthand on the bare name (`--wv-type-body`). Shadows become `box-shadow` lists. Colors stay canonical
 * `#RRGGBBAA` (valid CSS Color 4) unless `colorFormat: 'rgb'` is requested.
 */
import type { LengthValue, ShadowLayerRecord, TypographyRecord, WirTokenTable, WirTokenValue } from '@webster/wir';
import { isCanonicalHex, toCssRgba, trimNumber } from './color.js';
import { cssFontStack, type CssStackOptions } from './fonts.js';
import { effectiveFontSize } from './typography.js';
import { isColorValue, isDurationValue, isLengthValue } from './tables.js';

export interface CssVarOptions extends CssStackOptions {
  /** Prefix without dashes. Default `wv`. */
  readonly prefix?: string;
  /** Viewer text scale (design.md §6.2) applied to typography sizes. Default 1. */
  readonly textScale?: number;
  /** `hex` (default, `#RRGGBBAA`) or `rgb` (`rgb(r g b / a)`). */
  readonly colorFormat?: 'hex' | 'rgb';
}

export function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/\./g, '-');
}

/** `color.onPrimary` → `--wv-color-on-primary`. */
export function cssVarName(key: string, prefix = 'wv'): string {
  return `--${prefix}-${kebab(key)}`;
}

/** `var(--wv-color-primary)` */
export function cssVar(key: string, prefix = 'wv'): string {
  return `var(${cssVarName(key, prefix)})`;
}

/**
 * Length → CSS. Canvas units map to container query units on the canvas root (design.md D-10.10):
 * `vw` → `cqw`, `vh`/`svh` → `cqh`. Values are rounded to 2 decimals.
 */
export function lengthToCss(v: LengthValue): string {
  const n = trimNumber(v.value, 2);
  switch (v.unit) {
    case 'vw':
      return `${n}cqw`;
    case 'vh':
    case 'svh':
      return `${n}cqh`;
    case 'fr':
      return `${n}fr`;
    case '%':
      return `${n}%`;
    case 'em':
      return `${trimNumber(v.value, 4)}em`;
    default:
      return v.value === 0 ? '0px' : `${n}px`;
  }
}

export function colorToCss(hex: string, format: 'hex' | 'rgb' = 'hex'): string {
  if (!isCanonicalHex(hex)) throw new Error(`not a canonical color: ${hex}`);
  return format === 'rgb' ? toCssRgba(hex) : hex;
}

export function shadowToCss(layers: readonly ShadowLayerRecord[], format: 'hex' | 'rgb' = 'hex'): string {
  if (layers.length === 0) return 'none';
  return layers
    .map((l) => `${lengthToCss(l.x)} ${lengthToCss(l.y)} ${lengthToCss(l.blur)} ${lengthToCss(l.spread)} ${colorToCss(l.color.hex, format)}`)
    .join(', ');
}

export function typographyToCss(t: TypographyRecord, opts: CssVarOptions = {}): {
  family: string;
  size: string;
  weight: string;
  line: string;
  tracking: string;
  style: string;
  font: string;
} {
  const size = effectiveFontSize(t.size.value, opts.textScale ?? 1);
  const family = cssFontStack(t.family, opts);
  const sizeCss = `${trimNumber(size, 2)}px`;
  const style = t.italic ? 'italic' : 'normal';
  return {
    family,
    size: sizeCss,
    weight: String(t.weight),
    line: trimNumber(t.line, 3),
    tracking: lengthToCss(t.tracking),
    style,
    font: `${style} ${t.weight} ${sizeCss}/${trimNumber(t.line, 3)} ${family}`,
  };
}

function isRecord(v: WirTokenValue): v is TypographyRecord {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && 'family' in v;
}

/** One table → ordered list of `[name, value]` custom properties. */
export function tokensToCssVars(table: WirTokenTable, opts: CssVarOptions = {}): [string, string][] {
  const prefix = opts.prefix ?? 'wv';
  const fmt = opts.colorFormat ?? 'hex';
  const out: [string, string][] = [];
  for (const key of Object.keys(table).sort()) {
    const v = table[key]!;
    const name = cssVarName(key, prefix);
    const cat = key.slice(0, key.indexOf('.'));
    if (cat === 'type' && isRecord(v)) {
      const t = typographyToCss(v, opts);
      out.push([name, t.font], [`${name}-family`, t.family], [`${name}-size`, t.size], [`${name}-weight`, t.weight], [`${name}-line`, t.line], [`${name}-tracking`, t.tracking], [`${name}-style`, t.style]);
      continue;
    }
    if (cat === 'shadow' && Array.isArray(v)) {
      out.push([name, shadowToCss(v as readonly ShadowLayerRecord[], fmt)]);
      continue;
    }
    if (cat === 'font' && Array.isArray(v)) {
      out.push([name, cssFontStack(v as readonly string[], opts)]);
      continue;
    }
    if (typeof v === 'number') {
      out.push([name, trimNumber(v, 4)]);
      continue;
    }
    if (typeof v === 'string') {
      out.push([name, v]); // easing (canonical `linear` / `cubic-bezier(a,b,c,d)`)
      continue;
    }
    if (isColorValue(v)) out.push([name, colorToCss(v.hex, fmt)]);
    else if (isLengthValue(v)) out.push([name, lengthToCss(v)]);
    else if (isDurationValue(v)) out.push([name, `${v.ms}ms`]);
  }
  return out;
}

/** CSS rule text: `selector{--wv-color-primary:#3451D1FF;…}`. */
export function tokensToCss(table: WirTokenTable, selector = ':root', opts: CssVarOptions = {}): string {
  const body = tokensToCssVars(table, opts)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
  return `${selector}{${body}}`;
}

/** Object form for React `style` props (custom properties are allowed as style keys). */
export function tokensToStyleObject(table: WirTokenTable, opts: CssVarOptions = {}): Record<string, string> {
  return Object.fromEntries(tokensToCssVars(table, opts));
}
