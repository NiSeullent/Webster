/**
 * Resolved token table → React Native theme object (plain data, no react-native import, Hermes-safe).
 *
 * Lengths are numbers in dp; colors stay `#RRGGBBAA` (supported by RN); typography is a ready-made
 * `TextStyle`-shaped record with `lineHeight` in dp (RN needs absolute line heights) and
 * `allowFontScaling: false` semantics applied through `effectiveFontSize` (design.md D-6.3).
 */
import type { ShadowLayerRecord, TypographyRecord, WirTokenTable } from '@webster/wir';
import { parseHex, trimNumber } from './color.js';
import { nativeFontFamily, type CssStackOptions } from './fonts.js';
import { effectiveFontSize } from './typography.js';
import { isColorValue, isDurationValue, isLengthValue } from './tables.js';

export type NativeFontWeight = '100' | '200' | '300' | '400' | '500' | '600' | '700' | '800' | '900';

export interface NativeTextStyle {
  readonly fontFamily?: string;
  readonly fontSize: number;
  readonly fontWeight: NativeFontWeight;
  readonly lineHeight: number;
  readonly letterSpacing: number;
  readonly fontStyle: 'normal' | 'italic';
}

export interface NativeShadowStyle {
  /** iOS / legacy props from the first (top) layer. */
  readonly shadowColor: string;
  readonly shadowOffset: { readonly width: number; readonly height: number };
  readonly shadowOpacity: number;
  readonly shadowRadius: number;
  /** Android legacy elevation approximation. */
  readonly elevation: number;
  /** RN ≥ 0.76 `boxShadow` string with every layer (New Architecture). */
  readonly boxShadow: string;
}

export interface NativeTheme {
  readonly colors: Readonly<Record<string, string>>;
  readonly space: Readonly<Record<string, number>>;
  readonly radius: Readonly<Record<string, number>>;
  readonly size: Readonly<Record<string, number>>;
  readonly fonts: Readonly<Record<string, readonly string[]>>;
  readonly type: Readonly<Record<string, NativeTextStyle>>;
  readonly shadow: Readonly<Record<string, NativeShadowStyle | null>>;
  /** Durations in ms. */
  readonly durations: Readonly<Record<string, number>>;
  /** Easings as `[x1, y1, x2, y2]` for `Easing.bezier`, or `'linear'`. */
  readonly easings: Readonly<Record<string, readonly [number, number, number, number] | 'linear'>>;
  readonly opacity: Readonly<Record<string, number>>;
  readonly z: Readonly<Record<string, number>>;
}

export interface NativeThemeOptions extends CssStackOptions {
  readonly textScale?: number;
  /** Whether a family is registered on the device (expo-font / bundled). Default: all available. */
  readonly fontAvailable?: (family: string) => boolean;
}

export function parseEasing(text: string): readonly [number, number, number, number] | 'linear' {
  if (text === 'linear') return 'linear';
  const m = /^cubic-bezier\(([^)]*)\)$/.exec(text);
  if (!m) return 'linear';
  const n = m[1]!.split(',').map(Number);
  return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 1, n[3] ?? 1];
}

export function typographyToNative(t: TypographyRecord, opts: NativeThemeOptions = {}): NativeTextStyle {
  const fontSize = round2(effectiveFontSize(t.size.value, opts.textScale ?? 1));
  const tracking = t.tracking.unit === 'em' ? t.tracking.value * fontSize : t.tracking.value;
  const family = nativeFontFamily(t.family, opts.fontAvailable, opts);
  const style: { -readonly [K in keyof NativeTextStyle]: NativeTextStyle[K] } = {
    fontSize,
    fontWeight: String(t.weight) as NativeFontWeight,
    lineHeight: round2(fontSize * t.line),
    letterSpacing: round2(tracking),
    fontStyle: t.italic ? 'italic' : 'normal',
  };
  if (family !== undefined) style.fontFamily = family;
  return style;
}

export function shadowToNative(layers: readonly ShadowLayerRecord[]): NativeShadowStyle | null {
  const top = layers[0];
  if (!top) return null;
  const c = parseHex(top.color.hex);
  return {
    shadowColor: top.color.hex.slice(0, 7),
    shadowOffset: { width: top.x.value, height: top.y.value },
    shadowOpacity: Number((c.a / 255).toFixed(3)),
    shadowRadius: top.blur.value / 2,
    elevation: Math.min(24, Math.round(Math.max(top.y.value, top.blur.value / 3))),
    boxShadow: layers
      .map((l) => `${trimNumber(l.x.value, 2)}px ${trimNumber(l.y.value, 2)}px ${trimNumber(l.blur.value, 2)}px ${trimNumber(l.spread.value, 2)}px ${l.color.hex}`)
      .join(', '),
  };
}

export function tokensToNativeTheme(table: WirTokenTable, opts: NativeThemeOptions = {}): NativeTheme {
  const colors: Record<string, string> = {};
  const space: Record<string, number> = {};
  const radius: Record<string, number> = {};
  const size: Record<string, number> = {};
  const fonts: Record<string, readonly string[]> = {};
  const type: Record<string, NativeTextStyle> = {};
  const shadow: Record<string, NativeShadowStyle | null> = {};
  const durations: Record<string, number> = {};
  const easings: Record<string, readonly [number, number, number, number] | 'linear'> = {};
  const opacity: Record<string, number> = {};
  const z: Record<string, number> = {};
  for (const key of Object.keys(table).sort()) {
    const dot = key.indexOf('.');
    const cat = key.slice(0, dot);
    const name = key.slice(dot + 1);
    const v = table[key]!;
    switch (cat) {
      case 'color':
        if (isColorValue(v)) colors[name] = v.hex;
        break;
      case 'space':
      case 'radius':
      case 'size':
        if (isLengthValue(v)) (cat === 'space' ? space : cat === 'radius' ? radius : size)[name] = v.value;
        break;
      case 'font':
        if (Array.isArray(v)) fonts[name] = v as readonly string[];
        break;
      case 'type':
        type[name] = typographyToNative(v as TypographyRecord, opts);
        break;
      case 'shadow':
        shadow[name] = shadowToNative(v as readonly ShadowLayerRecord[]);
        break;
      case 'motion':
        if (typeof v === 'string') easings[name] = parseEasing(v);
        else if (isDurationValue(v)) durations[name] = v.ms;
        break;
      case 'opacity':
        if (typeof v === 'number') opacity[name] = v;
        break;
      case 'z':
        if (typeof v === 'number') z[name] = v;
        break;
    }
  }
  return { colors, space, radius, size, fonts, type, shadow, durations, easings, opacity, z };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
