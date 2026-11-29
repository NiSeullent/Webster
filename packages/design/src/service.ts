/**
 * `@webster/design/service` — the WEBSTER service UI design system (design.md §2): feed bar, sheets,
 * toasts, interstitials, end cards, Studio chrome. Namespace `wui.*`. These tokens are NOT addressable from
 * Webster View (D-2.1) and MUST NOT be imported by renderers of site content (D-2.5).
 */
import type { ColorScheme } from '@webster/wir';

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export interface ServiceTheme {
  readonly scheme: ColorScheme;
  readonly color: {
    readonly bg: string;
    readonly surface: string;
    readonly surfaceRaised: string;
    readonly text: string;
    readonly textMuted: string;
    readonly primary: string;
    readonly onPrimary: string;
    readonly danger: string;
    readonly success: string;
    readonly outline: string;
    readonly scrim: string;
    readonly focus: string;
  };
  readonly radius: { readonly sm: number; readonly md: number; readonly lg: number; readonly full: number };
  readonly space: { readonly xs: number; readonly sm: number; readonly md: number; readonly lg: number; readonly xl: number };
  readonly font: { readonly ui: string };
  readonly type: {
    readonly title: { readonly size: number; readonly weight: number; readonly line: number };
    readonly body: { readonly size: number; readonly weight: number; readonly line: number };
    readonly label: { readonly size: number; readonly weight: number; readonly line: number };
    readonly caption: { readonly size: number; readonly weight: number; readonly line: number };
  };
  readonly size: { readonly touch: number; readonly siteBar: number; readonly focusRing: number };
  readonly motion: { readonly fast: number; readonly base: number; readonly easing: string };
}

const common = {
  radius: { sm: 8, md: 12, lg: 20, full: 999 },
  space: { xs: 4, sm: 8, md: 16, lg: 24, xl: 40 },
  font: { ui: 'system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif' },
  type: {
    title: { size: 20, weight: 700, line: 1.3 },
    body: { size: 15, weight: 400, line: 1.45 },
    label: { size: 14, weight: 600, line: 1.3 },
    caption: { size: 12, weight: 400, line: 1.35 },
  },
  size: { touch: 44, siteBar: 56, focusRing: 2 },
  motion: { fast: 120, base: 220, easing: 'cubic-bezier(0.2,0,0,1)' },
} as const;

export const SERVICE_LIGHT: ServiceTheme = {
  scheme: 'light',
  color: {
    bg: '#F5F5F7FF',
    surface: '#FFFFFFFF',
    surfaceRaised: '#FFFFFFFF',
    text: '#111114FF',
    textMuted: '#55565EFF',
    primary: '#2F45C6FF',
    onPrimary: '#FFFFFFFF',
    danger: '#C3262CFF',
    success: '#1E7A3AFF',
    outline: '#8A8C95FF',
    scrim: '#00000099',
    focus: '#2F45C6FF',
  },
  ...common,
};

export const SERVICE_DARK: ServiceTheme = {
  scheme: 'dark',
  color: {
    bg: '#0B0B0DFF',
    surface: '#161619FF',
    surfaceRaised: '#202024FF',
    text: '#F3F3F6FF',
    textMuted: '#A7A8B0FF',
    primary: '#9AAEFFFF',
    onPrimary: '#0E1A52FF',
    danger: '#FF8E8EFF',
    success: '#62C985FF',
    outline: '#6F717BFF',
    scrim: '#000000B3',
    focus: '#9AAEFFFF',
  },
  ...common,
};

export function serviceTheme(scheme: ColorScheme): ServiceTheme {
  return scheme === 'dark' ? SERVICE_DARK : SERVICE_LIGHT;
}

/** `--wui-*` custom properties for a service theme. */
export function serviceCssVars(t: ServiceTheme): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(t.color)) out.push([`--wui-color-${kebab(k)}`, v]);
  for (const [k, v] of Object.entries(t.radius)) out.push([`--wui-radius-${k}`, `${v}px`]);
  for (const [k, v] of Object.entries(t.space)) out.push([`--wui-space-${k}`, `${v}px`]);
  out.push(['--wui-font-ui', t.font.ui]);
  for (const [k, v] of Object.entries(t.type)) {
    out.push([`--wui-type-${k}-size`, `${v.size}px`], [`--wui-type-${k}-weight`, String(v.weight)], [`--wui-type-${k}-line`, String(v.line)]);
  }
  for (const [k, v] of Object.entries(t.size)) out.push([`--wui-size-${kebab(k)}`, `${v}px`]);
  out.push(['--wui-motion-fast', `${t.motion.fast}ms`], ['--wui-motion-base', `${t.motion.base}ms`], ['--wui-motion-easing', t.motion.easing]);
  return out;
}

/** CSS text for both schemes: light on `selector`, dark under `prefers-color-scheme: dark` and `[data-wui-scheme=dark]`. */
export function serviceCss(selector = ':root'): string {
  const decl = (t: ServiceTheme) =>
    serviceCssVars(t)
      .map(([k, v]) => `${k}:${v}`)
      .join(';');
  return [
    `${selector}{${decl(SERVICE_LIGHT)}}`,
    `@media (prefers-color-scheme: dark){${selector}:not([data-wui-scheme=light]){${decl(SERVICE_DARK)}}}`,
    `${selector}[data-wui-scheme=dark]{${decl(SERVICE_DARK)}}`,
  ].join('\n');
}
