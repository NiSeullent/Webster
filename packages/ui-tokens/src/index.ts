/**
 * @webster/ui-tokens — the WEBSTER **service UI** design tokens (namespace `wui.*`).
 *
 * design.md §2: WEBSTER has two strictly separated design systems. These tokens style WEBSTER's own chrome (tab bar,
 * navigation, sheets, toasts, the link interstitial, Studio) on web and mobile. They are never exposed to Webster
 * View (D-2.1) and never style site content (D-2.4). User-site tokens live in `@webster/design/site` (A03).
 *
 * When `@webster/design/service` (A03) lands, it may re-export these values; until then this package is the source
 * of truth for the apps (ADR-0702).
 */

export { ICON_PATHS, ICON_STROKE_WIDTH, type ServiceIconName } from './icons.js';

export type ServiceColorScheme = 'light' | 'dark';

export interface ServiceColors {
  bg: string;
  bgElevated: string;
  surface: string;
  surfaceAlt: string;
  surfacePressed: string;
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textTertiary: string;
  textInverse: string;
  accent: string;
  accentHover: string;
  accentSoft: string;
  onAccent: string;
  danger: string;
  dangerSoft: string;
  onDanger: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  info: string;
  infoSoft: string;
  focusRing: string;
  overlay: string;
  chrome: string;
  skeleton: string;
  badge: string;
  onBadge: string;
}

export const colors: Record<ServiceColorScheme, ServiceColors> = {
  light: {
    bg: '#FFFFFF',
    bgElevated: '#FFFFFF',
    surface: '#F5F5F7',
    surfaceAlt: '#EDEDF1',
    surfacePressed: '#E4E4EA',
    border: '#E4E4EA',
    borderStrong: '#C8C8D2',
    text: '#111116',
    textSecondary: '#55555F',
    textTertiary: '#65656F',
    textInverse: '#FFFFFF',
    accent: '#4F46E5',
    accentHover: '#4338CA',
    accentSoft: '#EEEDFD',
    onAccent: '#FFFFFF',
    danger: '#C62828',
    dangerSoft: '#FDECEC',
    onDanger: '#FFFFFF',
    success: '#117A3A',
    successSoft: '#E7F6EC',
    warning: '#975600',
    warningSoft: '#FFF3E0',
    info: '#1D5FD6',
    infoSoft: '#E8F0FE',
    focusRing: '#4F46E5',
    overlay: 'rgba(12, 12, 18, 0.48)',
    chrome: 'rgba(255, 255, 255, 0.92)',
    skeleton: '#ECECF1',
    badge: '#E5243B',
    onBadge: '#FFFFFF',
  },
  dark: {
    bg: '#0B0B10',
    bgElevated: '#16161D',
    surface: '#1A1A22',
    surfaceAlt: '#24242E',
    surfacePressed: '#2E2E3A',
    border: '#2A2A35',
    borderStrong: '#3E3E4B',
    text: '#F3F3F6',
    textSecondary: '#AEAEBA',
    textTertiary: '#8C8C98',
    textInverse: '#0B0B10',
    accent: '#8D87FF',
    accentHover: '#A39EFF',
    accentSoft: '#24234A',
    onAccent: '#0B0B10',
    danger: '#FF7A7A',
    dangerSoft: '#3A1C1F',
    onDanger: '#0B0B10',
    success: '#4ADE80',
    successSoft: '#163323',
    warning: '#FBBF24',
    warningSoft: '#3A2E12',
    info: '#7AB2FF',
    infoSoft: '#172A47',
    focusRing: '#A39EFF',
    overlay: 'rgba(0, 0, 0, 0.64)',
    chrome: 'rgba(14, 14, 20, 0.92)',
    skeleton: '#22222B',
    badge: '#FF4D5E',
    onBadge: '#0B0B10',
  },
};

/**
 * Background colors of the initials avatar fallback (white initials on top, both schemes). Every entry keeps white
 * text at ≥ 4.5:1 (WCAG 1.4.3; ADR-0838) — the former `hsl(<hue> 55% 45%)` gave 2.7:1 on green/teal hues.
 */
export const avatarColors: readonly string[] = ['#34257E', '#25617E', '#1F6B53', '#7E5225', '#7E2552', '#61257E', '#7E3425', '#256B25'];

/** Deterministic avatar fallback color for a display name. */
export function avatarColor(name: string): string {
  return avatarColors[Array.from(name).reduce((a, c) => a + c.codePointAt(0)!, 0) % avatarColors.length]!;
}

/** Spacing scale in logical px. */
export const space = { none: 0, xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32, huge: 48 } as const;

/** Corner radii in logical px. */
export const radius = { xs: 6, sm: 8, md: 12, lg: 16, xl: 24, full: 9999 } as const;

/** System font stacks (no web font download; Hangul-friendly). */
export const fontFamily = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", Roboto, "Helvetica Neue", Arial, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
} as const;

/** Type ramp: size / line height in logical px, weight. */
export const typography = {
  caption: { size: 12, line: 16, weight: 500 },
  footnote: { size: 13, line: 18, weight: 400 },
  body: { size: 15, line: 22, weight: 400 },
  bodyStrong: { size: 15, line: 22, weight: 600 },
  callout: { size: 16, line: 24, weight: 500 },
  title3: { size: 18, line: 24, weight: 650 },
  title2: { size: 22, line: 28, weight: 700 },
  title1: { size: 28, line: 34, weight: 750 },
} as const;

export const motion = {
  fast: 120,
  normal: 200,
  slow: 320,
  easing: 'cubic-bezier(0.2, 0, 0, 1)',
} as const;

/** Elevation shadows (web CSS syntax; mobile maps them to platform shadows). */
export const shadow: Record<ServiceColorScheme, { sm: string; md: string; lg: string }> = {
  light: {
    sm: '0 1px 2px rgba(17, 17, 22, 0.06)',
    md: '0 4px 16px rgba(17, 17, 22, 0.08)',
    lg: '0 16px 48px rgba(17, 17, 22, 0.16)',
  },
  dark: {
    sm: '0 1px 2px rgba(0, 0, 0, 0.4)',
    md: '0 4px 16px rgba(0, 0, 0, 0.5)',
    lg: '0 16px 48px rgba(0, 0, 0, 0.6)',
  },
};

/** Shell layout metrics and responsive breakpoints (logical px). */
export const layout = {
  headerHeight: 56,
  tabBarHeight: 56,
  railWidth: 80,
  sidebarWidth: 248,
  contentMaxWidth: 680,
  wideContentMaxWidth: 1080,
  minTouchTarget: 44,
  /** < tablet: bottom tab bar; tablet..desktop: icon rail; >= desktop: labelled sidebar. */
  breakpoints: { tablet: 768, desktop: 1200 },
} as const;

export const zIndex = { header: 20, tabBar: 30, sheet: 50, toast: 60, overlay: 40 } as const;

export const serviceTokens = { colors, space, radius, fontFamily, typography, motion, shadow, layout, zIndex } as const;
export type ServiceTokens = typeof serviceTokens;

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** CSS custom properties (`--wui-*`) for one color scheme, e.g. for `:root` / `[data-theme=dark]`. */
export function cssVariables(scheme: ServiceColorScheme): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(colors[scheme])) out[`--wui-color-${kebab(k)}`] = v;
  for (const [k, v] of Object.entries(shadow[scheme])) out[`--wui-shadow-${k}`] = v;
  return out;
}

/** Scheme-independent CSS custom properties. */
export function cssStaticVariables(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(space)) out[`--wui-space-${kebab(k)}`] = `${v}px`;
  for (const [k, v] of Object.entries(radius)) out[`--wui-radius-${kebab(k)}`] = `${v}px`;
  for (const [k, v] of Object.entries(typography)) {
    out[`--wui-type-${kebab(k)}-size`] = `${v.size}px`;
    out[`--wui-type-${kebab(k)}-line`] = `${v.line}px`;
    out[`--wui-type-${kebab(k)}-weight`] = String(v.weight);
  }
  out['--wui-font-sans'] = fontFamily.sans;
  out['--wui-font-mono'] = fontFamily.mono;
  out['--wui-motion-fast'] = `${motion.fast}ms`;
  out['--wui-motion-normal'] = `${motion.normal}ms`;
  out['--wui-motion-slow'] = `${motion.slow}ms`;
  out['--wui-motion-easing'] = motion.easing;
  for (const [k, v] of Object.entries(layout)) if (typeof v === 'number') out[`--wui-layout-${kebab(k)}`] = `${v}px`;
  for (const [k, v] of Object.entries(zIndex)) out[`--wui-z-${kebab(k)}`] = String(v);
  return out;
}

function block(selector: string, vars: Record<string, string>): string {
  return `${selector}{${Object.entries(vars)
    .map(([k, v]) => `${k}:${v}`)
    .join(';')}}`;
}

/**
 * Complete theme stylesheet: light by default, dark under `prefers-color-scheme: dark` unless the document forces a
 * theme with `data-theme="light"|"dark"` on `<html>`.
 */
export function themeStylesheet(): string {
  return [
    block(':root', { ...cssStaticVariables(), ...cssVariables('light'), 'color-scheme': 'light' }),
    `@media (prefers-color-scheme: dark){${block(':root:not([data-theme="light"])', { ...cssVariables('dark'), 'color-scheme': 'dark' })}}`,
    block(':root[data-theme="dark"]', { ...cssVariables('dark'), 'color-scheme': 'dark' }),
    block(':root[data-theme="light"]', { ...cssVariables('light'), 'color-scheme': 'light' }),
  ].join('\n');
}

/** WCAG 2.x relative luminance contrast ratio of two `#RRGGBB` colors. */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = hex.replace('#', '');
    const c = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
