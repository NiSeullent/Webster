/**
 * Shared presentation model: typed RenderValues → platform-neutral style descriptions. Both renderers translate the
 * result 1:1 to CSS or React Native styles, so layout semantics cannot drift (runtime.md §11.1 items 5–6, R-10.5).
 *
 * Nothing here reads strings into styles except validated enums; colors pass the `^#[0-9A-F]{8}$` check.
 */
import type { AssetValue, LengthValue, RenderNode, RenderValue, ViewerAppearance } from '@webster/wir';
import { effectiveTextSize } from './canvas.js';
import type { Theme } from './design.js';

export type Dim =
  | { readonly kind: 'px'; readonly v: number }
  | { readonly kind: 'pct'; readonly v: number }
  | { readonly kind: 'vw'; readonly v: number }
  | { readonly kind: 'vh'; readonly v: number }
  | { readonly kind: 'em'; readonly v: number }
  | { readonly kind: 'fill' }
  | { readonly kind: 'auto' };

const HEX_RE = /^#[0-9A-F]{8}$/;

/** Validated color hex (`#RRGGBBAA`) of a ColorValue prop, else undefined. */
export function colorHex(v: RenderValue | undefined): string | undefined {
  if (v && typeof v === 'object' && !Array.isArray(v) && (v as { $t?: string }).$t === 'color') {
    const hex = (v as { hex?: unknown }).hex;
    if (typeof hex === 'string' && HEX_RE.test(hex)) return hex;
  }
  return undefined;
}

export function isLengthValue(v: RenderValue | undefined): v is LengthValue {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (v as { $t?: string }).$t === 'length' && typeof (v as LengthValue).value === 'number' && Number.isFinite((v as LengthValue).value);
}

export function isAssetValue(v: RenderValue | undefined): v is AssetValue {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (v as { $t?: string }).$t === 'asset' && typeof (v as AssetValue).ref === 'string';
}

/** Length / `auto` / `fill` → Dim. */
export function dim(v: RenderValue | undefined): Dim | undefined {
  if (v === 'fill') return { kind: 'fill' };
  if (v === 'auto') return { kind: 'auto' };
  if (!isLengthValue(v)) return undefined;
  switch (v.unit) {
    case 'px':
      return { kind: 'px', v: v.value };
    case '%':
      return { kind: 'pct', v: v.value };
    case 'vw':
      return { kind: 'vw', v: v.value };
    case 'vh':
    case 'svh':
      return { kind: 'vh', v: v.value };
    case 'em':
      return { kind: 'em', v: v.value };
    default:
      return undefined; // fr is only meaningful in grid tracks
  }
}

/** Resolve a Dim to logical px given the canvas and the containing size (native renderer, measurements). */
export function dimPx(d: Dim | undefined, canvas: { width: number; height: number }, container = 0, fontSize = 16): number | undefined {
  if (!d) return undefined;
  switch (d.kind) {
    case 'px':
      return d.v;
    case 'pct':
      return (d.v / 100) * container;
    case 'vw':
      return (d.v / 100) * canvas.width;
    case 'vh':
      return (d.v / 100) * canvas.height;
    case 'em':
      return d.v * fontSize;
    default:
      return undefined;
  }
}

export interface Insets {
  readonly top: Dim;
  readonly right: Dim;
  readonly bottom: Dim;
  readonly left: Dim;
}

export interface ShadowLayer {
  readonly x: number;
  readonly y: number;
  readonly blur: number;
  readonly spread: number;
  readonly color: string;
}

export interface BoxStyle {
  readonly direction: 'column' | 'row';
  readonly gap?: Dim;
  readonly rowGap?: Dim;
  readonly align: 'flex-start' | 'center' | 'flex-end' | 'stretch';
  readonly justify: 'flex-start' | 'center' | 'flex-end' | 'space-between' | 'space-around' | 'space-evenly';
  readonly wrap: boolean;
  readonly padding: Insets;
  readonly width?: Dim;
  readonly height?: Dim;
  readonly minHeight?: Dim;
  readonly maxWidth?: Dim;
  readonly background?: string;
  readonly backgroundImage?: AssetValue;
  readonly radius?: number;
  readonly shadow?: readonly ShadowLayer[];
  readonly borderWidth?: number;
  readonly borderColor?: string;
  readonly opacity?: number;
  /** Layer: children stacked on the z-axis. */
  readonly layered?: boolean;
}

const ALIGN: Record<string, BoxStyle['align']> = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch' };
const JUSTIFY: Record<string, BoxStyle['justify']> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  between: 'space-between',
  around: 'space-around',
  evenly: 'space-evenly',
};

const px0: Dim = { kind: 'px', v: 0 };

export function shadowLayers(v: RenderValue | undefined): ShadowLayer[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ShadowLayer[] = [];
  for (const l of v as readonly RenderValue[]) {
    const r = l as Record<string, RenderValue> | null;
    if (!r || typeof r !== 'object') continue;
    const n = (x: RenderValue | undefined): number => (isLengthValue(x) ? x.value : 0);
    const color = colorHex(r.color);
    if (!color) continue;
    out.push({ x: n(r.x), y: n(r.y), blur: Math.max(0, n(r.blur)), spread: n(r.spread), color });
    if (out.length >= 8) break;
  }
  return out;
}

const CONTAINERS = new Set(['Section', 'Box', 'Stack', 'Row', 'Grid', 'Layer', 'Scroll', 'Card']);

/** Box model of container components. */
export function boxStyle(type: string, props: Readonly<Record<string, RenderValue>>, theme: Theme): BoxStyle {
  const p = dim(props.padding) ?? px0;
  const px = dim(props.paddingX) ?? p;
  const py = dim(props.paddingY) ?? p;
  let direction: BoxStyle['direction'] = 'column';
  if (type === 'Row') direction = 'row';
  else if (type === 'Box' && props.direction === 'row') direction = 'row';
  else if (type === 'Scroll') direction = props.axis === 'vertical' ? 'column' : 'row';
  let background = colorHex(props.background);
  let shadow = shadowLayers(props.shadow);
  let borderWidth = isLengthValue(props.border) ? Math.max(0, props.border.value) : 0;
  let borderColor = colorHex(props.borderColor);
  if (type === 'Card') {
    const variant = props.variant ?? 'elevated';
    if (variant === 'elevated') {
      background ??= theme.color('surfaceRaised');
      shadow ??= shadowLayers(theme.raw('shadow.card'));
    } else if (variant === 'filled') background ??= theme.color('surfaceAlt');
    else if (variant === 'outlined' && borderWidth === 0) {
      borderWidth = theme.px('size.border') || 1;
      background ??= theme.color('surface');
    }
    // design.md §5.1.3: raised surfaces draw a 1px outline in highContrast.
    if (theme.highContrast && borderWidth === 0) borderWidth = 1;
  }
  if (borderWidth > 0 && !borderColor) borderColor = theme.highContrast ? theme.color('outline') : theme.color('muted');
  const radius = isLengthValue(props.radius) ? Math.max(0, props.radius.value) : undefined;
  const opacity = typeof props.opacity === 'number' ? Math.min(1, Math.max(0, props.opacity)) : undefined;
  const style: BoxStyle = {
    direction,
    ...(dim(props.gap) ? { gap: dim(props.gap)! } : {}),
    ...(dim(props.rowGap) ? { rowGap: dim(props.rowGap)! } : {}),
    align: ALIGN[String(props.align ?? 'stretch')] ?? 'stretch',
    justify: JUSTIFY[String(props.justify ?? 'start')] ?? 'flex-start',
    wrap: props.wrap === true,
    padding: { top: py, bottom: py, left: px, right: px },
    ...(dim(props.width) ? { width: dim(props.width)! } : {}),
    ...(dim(props.height) ? { height: dim(props.height)! } : {}),
    ...(dim(props.minHeight) ? { minHeight: dim(props.minHeight)! } : {}),
    ...(dim(props.maxWidth) ? { maxWidth: dim(props.maxWidth)! } : {}),
    ...(background ? { background } : {}),
    ...(isAssetValue(props.backgroundImage) ? { backgroundImage: props.backgroundImage } : {}),
    ...(radius !== undefined && radius > 0 ? { radius } : {}),
    ...(shadow && shadow.length ? { shadow } : {}),
    ...(borderWidth > 0 ? { borderWidth, ...(borderColor ? { borderColor } : {}) } : {}),
    ...(opacity !== undefined && opacity < 1 ? { opacity } : {}),
    ...(type === 'Layer' ? { layered: true } : {}),
  };
  if (type === 'Section' && props.fill === 'viewport') return { ...style, minHeight: { kind: 'vh', v: 100 } };
  return style;
}

export function isContainer(type: string): boolean {
  return CONTAINERS.has(type);
}

/**
 * components.md Section `fill: viewport` (A10 Q1, ADR-0841): when the section keeps the default `justify: start`
 * and its only child is a flow stack that asks to place its content along the canvas height — a `Stack` / column
 * `Box` with `justify` other than `start`, or a `Row` / row `Box` with `align: center | end` — and has no explicit
 * `height`, that child grows to the section's content height (at least one canvas), so its own placement has free
 * space: the hero pattern `Section(fill: viewport) { Stack(align: center, justify: center) { … } }` of the brief
 * and of every Studio Simple template. Never for `Card`, `Grid`, `Layer` or `Scroll` (their content would stretch
 * to the canvas), and never when the Section distributes its children itself (`justify: center | end | …`: growing
 * the child would take that free space away). Returns the key of that child, or null. Both renderers apply it (web
 * `flex: 1 0 auto`, native `flexGrow: 1`); a child taller than the canvas keeps its content height.
 */
export function sectionGrowChild(section: RenderNode): string | null {
  if (section.type !== 'Section' || section.props.fill !== 'viewport') return null;
  if ((section.props.justify ?? 'start') !== 'start') return null;
  const kids = section.children.filter((c) => !(c.type === '#text' && (typeof c.props.value !== 'string' || !c.props.value.trim())));
  if (kids.length !== 1) return null;
  const only = kids[0]!;
  // The runtime fills component defaults: `height: auto` is the absence of an explicit height.
  if (only.props.height !== undefined && only.props.height !== 'auto') return null;
  const row = only.type === 'Row' || (only.type === 'Box' && only.props.direction === 'row');
  const column = only.type === 'Stack' || (only.type === 'Box' && !row);
  if (column) return (only.props.justify ?? 'start') !== 'start' ? only.key : null;
  if (row) return only.props.align === 'center' || only.props.align === 'end' ? only.key : null;
  return null;
}

export interface TextStyle {
  readonly family: readonly string[];
  readonly size: number;
  readonly weight: number;
  /** Line height in px. */
  readonly lineHeight: number;
  /** Letter spacing in px. */
  readonly letterSpacing: number;
  readonly italic: boolean;
  readonly color?: string;
  readonly align: 'left' | 'center' | 'right';
  readonly maxLines?: number;
}

const TEXT_VARIANT: Record<string, string> = { body: 'body', lead: 'lead', caption: 'caption', label: 'label', small: 'bodySm', mono: 'code' };
const WEIGHT: Record<string, number> = { regular: 400, medium: 500, bold: 700 };

/** Typography token name used by a text-bearing component. */
export function typeTokenFor(type: string, props: Readonly<Record<string, RenderValue>>): string {
  switch (type) {
    case 'Heading': {
      const l = typeof props.level === 'number' ? Math.round(props.level) : 2;
      return l <= 1 ? 'h1' : l >= 4 ? 'h4' : `h${l}`;
    }
    case 'Text':
      return TEXT_VARIANT[String(props.variant ?? 'body')] ?? 'body';
    case 'Badge':
    case 'Tag':
    case 'Button':
    case 'Tab':
      return 'label';
    case 'Quote':
      return 'lead';
    case 'Stat':
      return 'h2';
    default:
      return 'body';
  }
}

/** Resolve text style: explicit `textStyle` token, else the component's type token, with design.md §6.2 scaling. */
export function textStyle(type: string, props: Readonly<Record<string, RenderValue>>, theme: Theme, appearance: Pick<ViewerAppearance, 'textScale'>, tokenOverride?: string): TextStyle {
  let base = theme.typography(tokenOverride ?? typeTokenFor(type, props));
  const ts = props.textStyle as Record<string, RenderValue> | undefined;
  if (ts && typeof ts === 'object' && !Array.isArray(ts) && isLengthValue(ts.size)) {
    const tr = ts.tracking as LengthValue | undefined;
    base = {
      family: Array.isArray(ts.family) ? (ts.family as string[]).filter((f) => typeof f === 'string') : typeof ts.family === 'string' ? [ts.family] : base.family,
      size: ts.size.value,
      weight: typeof ts.weight === 'number' ? ts.weight : base.weight,
      line: typeof ts.line === 'number' ? ts.line : base.line,
      trackingEm: isLengthValue(tr) && tr.unit === 'em' ? tr.value : 0,
      trackingPx: isLengthValue(tr) && tr.unit === 'px' ? tr.value : 0,
      italic: ts.italic === true,
    };
  }
  const size = effectiveTextSize(base.size, appearance.textScale);
  const weight = type === 'Text' && typeof props.weight === 'string' && WEIGHT[props.weight] ? WEIGHT[props.weight]! : base.weight;
  const align = props.textAlign === 'center' ? 'center' : props.textAlign === 'end' ? 'right' : 'left';
  const color = colorHex(props.color);
  return {
    family: base.family,
    size,
    weight: Math.min(900, Math.max(100, Math.round(weight / 100) * 100)),
    lineHeight: Math.round(size * base.line * 100) / 100,
    letterSpacing: Math.round((base.trackingEm * size + base.trackingPx) * 100) / 100,
    italic: base.italic,
    ...(color ? { color } : {}),
    align,
    ...(typeof props.maxLines === 'number' && props.maxLines >= 1 ? { maxLines: Math.floor(props.maxLines) } : {}),
  };
}

/** Semantic tone → background/foreground colors (Badge, Stat delta, Progress, Countdown, TimelineItem). */
export function toneColors(tone: RenderValue | undefined, theme: Theme): { bg: string; fg: string; soft: string } {
  const t = typeof tone === 'string' ? tone : 'neutral';
  const pair: Record<string, [string, string]> = {
    neutral: ['surfaceAlt', 'onSurfaceAlt'],
    info: ['info', 'onInfo'],
    success: ['success', 'onSuccess'],
    warning: ['warning', 'onWarning'],
    danger: ['danger', 'onDanger'],
    accent: ['accent', 'onAccent'],
  };
  const [bg, fg] = pair[t] ?? pair.neutral!;
  const bgHex = theme.color(bg);
  return { bg: bgHex, fg: theme.color(fg), soft: t === 'neutral' ? bgHex : mixHex(bgHex, theme.color('surface'), 0.85) };
}

/** Button-like variant colors. */
export function variantColors(variant: RenderValue | undefined, theme: Theme): { bg: string; fg: string; border?: string } {
  switch (variant) {
    case 'secondary':
      return { bg: theme.color('secondary'), fg: theme.color('onSecondary') };
    case 'ghost':
      return { bg: '#00000000', fg: theme.color('primary'), ...(theme.highContrast ? { border: theme.color('outline') } : {}) };
    case 'danger':
      return { bg: theme.color('danger'), fg: theme.color('onDanger') };
    default:
      return { bg: theme.color('primary'), fg: theme.color('onPrimary') };
  }
}

function mixHex(a: string, b: string, t: number): string {
  let out = '#';
  for (let i = 1; i < 9; i += 2) {
    const v = Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t);
    out += v.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

/** Size steps (`xs`…`xxl`) for Avatar/StoryRing/IconButton/SocialLinks/PriceTag. */
export function sizeStep(size: RenderValue | undefined, theme: Theme, kind: 'avatar' | 'icon' | 'control'): number {
  const s = typeof size === 'string' ? size : 'md';
  if (kind === 'avatar') {
    const map: Record<string, string> = { xs: 'avatarXs', sm: 'avatarSm', md: 'avatarMd', lg: 'avatarLg', xl: 'avatarXl' };
    if (s === 'xxl') return Math.round((theme.px('size.avatarXl') || 112) * 1.43);
    return theme.px(`size.${map[s] ?? 'avatarMd'}`) || 48;
  }
  if (kind === 'icon') return ({ xs: 14, sm: 16, md: 20, lg: 24, xl: 28, xxl: 32 } as Record<string, number>)[s] ?? 20;
  return ({ xs: 32, sm: 36, md: 44, lg: 52, xl: 60, xxl: 68 } as Record<string, number>)[s] ?? 44;
}

/** Button height per size step (md uses `size.control`). */
export function buttonHeight(size: RenderValue | undefined, theme: Theme): number {
  if (size === 'sm') return 36;
  if (size === 'lg') return 56;
  return theme.px('size.control') || 48;
}

/** design.md D-4.18 web fallback stacks. */
export const WEB_FALLBACK_SANS = 'system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif';
export const WEB_FALLBACK_MONO = 'ui-monospace, "SFMono-Regular", Menlo, monospace';
const MONO_FAMILIES = new Set(['JetBrains Mono', 'IBM Plex Mono', 'Fira Code', 'Source Code Pro', 'Roboto Mono']);

/** CSS font-family value: quoted, escaped families (R-10.5) plus the platform fallback. */
/**
 * A font family name safe inside a double-quoted CSS string: quotes, backslashes, control characters (a newline ends
 * a CSS string) and the rule/declaration/markup delimiters `<>;{}` are removed (A10 S2). Every renderer that writes
 * a family into CSS text (`font-family`, `@font-face`) goes through this.
 */
export function cssFamilyName(f: string): string {
  return f.replace(/[\\"]/g, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029<>;{}]/g, '');
}

export function cssFontFamily(family: readonly string[], scope?: (f: string) => string): string {
  const quoted = family
    .filter((f) => typeof f === 'string' && f.length > 0 && f.length <= 64)
    .map((f) => (scope ? scope(f) : f))
    .map((f) => `"${cssFamilyName(f)}"`);
  const mono = family.length > 0 && MONO_FAMILIES.has(family[0]!);
  return [...quoted, mono ? WEB_FALLBACK_MONO : WEB_FALLBACK_SANS].join(', ');
}

/** Price text for minor units (PriceTag, ProductCard, ServiceItem). */
export function minorUnitsToMajor(amount: number, currency: string): number {
  const zero = ['KRW', 'JPY'].includes(currency.toUpperCase());
  return zero ? amount : amount / 100;
}
