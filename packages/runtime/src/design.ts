/**
 * Design tables at runtime (design.md §5, §8, §9; ADR-0200).
 *
 * - `BASE_*`: the normative `base@1` theme (design.md §5), shipped so renderers can fall back for any base token a
 *   WIR table lacks (runtime.md §3.2, WR4003). Values use the WIR/RenderValue encodings.
 * - `selectModeKey`: mode selection (design.md §9, D-9.0 page lock, D-9.1 accessibility wins).
 * - `Theme`: the active table `tokens ⊕ modes[key]` with base fallback.
 */
import type { ColorModeLock, DesignModeKey, RenderValue, ViewerAppearance, WirDesign } from '@webster/wir';

const c = (hex: string): RenderValue => ({ $t: 'color', hex: hex.length === 7 ? `${hex}FF` : hex });
const px = (value: number): RenderValue => ({ $t: 'length', value, unit: 'px' });
const em = (value: number): RenderValue => ({ $t: 'length', value, unit: 'em' });
const ms = (value: number): RenderValue => ({ $t: 'duration', ms: value });

/** design.md §5.1.1: [token, light, dark?]. */
const BASE_COLORS: Array<[string, string, string | undefined]> = [
  ['primary', '#3451D1', '#9AAEFF'],
  ['onPrimary', '#FFFFFF', '#0E1A52'],
  ['secondary', '#4A4E5A', '#C5C8D2'],
  ['onSecondary', '#FFFFFF', '#1E2028'],
  ['accent', '#C2410C', '#FF9A6B'],
  ['onAccent', '#FFFFFF', '#3A1200'],
  ['surface', '#FFFFFF', '#121214'],
  ['onSurface', '#17171A', '#F2F2F5'],
  ['surfaceAlt', '#F4F4F6', '#1B1B1F'],
  ['onSurfaceAlt', '#17171A', '#F2F2F5'],
  ['surfaceRaised', '#FFFFFF', '#232328'],
  ['onSurfaceRaised', '#17171A', '#F2F2F5'],
  ['muted', '#5C5E66', '#A6A8B1'],
  ['outline', '#8A8C95', '#6F717B'],
  ['divider', '#E4E4E8', '#2C2C32'],
  ['link', '#3451D1', '#9AAEFF'],
  ['focus', '#3451D1', '#9AAEFF'],
  ['success', '#1E7A3A', '#62C985'],
  ['onSuccess', '#FFFFFF', '#04230F'],
  ['warning', '#F2B200', '#FFCC4D'],
  ['onWarning', '#231A00', '#2A1F00'],
  ['danger', '#C3262C', '#FF8E8E'],
  ['onDanger', '#FFFFFF', '#3D0004'],
  ['info', '#1B66C9', '#82B6FF'],
  ['onInfo', '#FFFFFF', '#00204A'],
  ['overlay', '#0000008C', '#000000B3'],
  ['shadow', '#0000001F', '#00000066'],
  ['transparent', '#00000000', undefined],
];

const FONT_BODY = ['Pretendard'];
const FONT_DISPLAY = ['Pretendard'];
const FONT_MONO = ['JetBrains Mono'];

/** design.md §6.1 [name, family, size, weight, line, tracking(em)]. */
const BASE_TYPE: Array<[string, string[], number, number, number, number]> = [
  ['display', FONT_DISPLAY, 52, 800, 1.05, -0.02],
  ['h1', FONT_DISPLAY, 40, 700, 1.1, -0.015],
  ['h2', FONT_DISPLAY, 30, 700, 1.2, -0.01],
  ['h3', FONT_DISPLAY, 24, 600, 1.25, 0],
  ['h4', FONT_BODY, 20, 600, 1.3, 0],
  ['lead', FONT_BODY, 18, 400, 1.5, 0],
  ['body', FONT_BODY, 16, 400, 1.5, 0],
  ['bodySm', FONT_BODY, 14, 400, 1.45, 0],
  ['label', FONT_BODY, 14, 600, 1.3, 0.01],
  ['caption', FONT_BODY, 12, 400, 1.4, 0.01],
  ['code', FONT_MONO, 14, 400, 1.5, 0],
];

function shadowLayers(layers: Array<[number, number, number, number]>, shadowHex: string): RenderValue {
  return layers.map(([x, y, blur, spread]) => ({ x: px(x), y: px(y), blur: px(blur), spread: px(spread), color: c(shadowHex) }));
}

function buildBase(scheme: 'light' | 'dark'): Record<string, RenderValue> {
  const t: Record<string, RenderValue> = {};
  for (const [name, light, dark] of BASE_COLORS) t[`color.${name}`] = c(scheme === 'dark' && dark ? dark : light);
  const space: Array<[string, number]> = [['none', 0], ['xxs', 2], ['xs', 4], ['sm', 8], ['md', 16], ['lg', 24], ['xl', 40], ['xxl', 64], ['gutter', 20], ['section', 48]];
  for (const [n, v] of space) t[`space.${n}`] = px(v);
  const radius: Array<[string, number]> = [['none', 0], ['xs', 4], ['sm', 6], ['md', 14], ['lg', 20], ['xl', 28], ['full', 999]];
  for (const [n, v] of radius) t[`radius.${n}`] = px(v);
  const size: Array<[string, number]> = [
    ['hairline', 1], ['border', 1], ['focusRing', 2], ['iconSm', 16], ['iconMd', 20], ['iconLg', 24],
    ['avatarXs', 24], ['avatarSm', 32], ['avatarMd', 48], ['avatarLg', 72], ['avatarXl', 112], ['touch', 44], ['control', 48],
  ];
  for (const [n, v] of size) t[`size.${n}`] = px(v);
  t['font.body'] = FONT_BODY;
  t['font.display'] = FONT_DISPLAY;
  t['font.mono'] = FONT_MONO;
  for (const [n, family, sz, weight, line, tracking] of BASE_TYPE) {
    t[`type.${n}`] = { family, size: px(sz), weight, line, tracking: em(tracking), italic: false };
  }
  const sh = scheme === 'dark' ? '#00000066' : '#0000001F';
  t['shadow.none'] = [];
  t['shadow.sm'] = shadowLayers([[0, 1, 3, 0]], sh);
  t['shadow.card'] = shadowLayers([[0, 4, 20, 0]], sh);
  t['shadow.lg'] = shadowLayers([[0, 12, 32, -4], [0, 2, 6, 0]], sh);
  t['shadow.overlay'] = shadowLayers([[0, 24, 48, 0]], sh);
  t['motion.instant'] = ms(0);
  t['motion.fast'] = ms(120);
  t['motion.base'] = ms(220);
  t['motion.slow'] = ms(400);
  t['motion.page'] = ms(320);
  t['motion.easeStandard'] = 'cubic-bezier(0.2,0,0,1)';
  t['motion.easeEnter'] = 'cubic-bezier(0,0,0,1)';
  t['motion.easeExit'] = 'cubic-bezier(0.3,0,1,1)';
  t['motion.easeLinear'] = 'linear';
  const opacity: Array<[string, number]> = [['disabled', 0.38], ['muted', 0.64], ['hover', 0.08], ['pressed', 0.12], ['scrim', 0.55]];
  for (const [n, v] of opacity) t[`opacity.${n}`] = v;
  const z: Array<[string, number]> = [['base', 0], ['raised', 10], ['sticky', 100], ['overlay', 500], ['top', 900]];
  for (const [n, v] of z) t[`z.${n}`] = v;
  return t;
}

/** `base@1` light table (complete). */
export const BASE_LIGHT: Readonly<Record<string, RenderValue>> = Object.freeze(buildBase('light'));
/** `base@1` dark table (complete). */
export const BASE_DARK: Readonly<Record<string, RenderValue>> = Object.freeze(buildBase('dark'));
/** design.md §5.1.3 highContrast layer: aliases resolved against the active table. */
export const BASE_HIGH_CONTRAST_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'color.muted': 'color.onSurface',
  'color.link': 'color.onSurface',
  'color.surfaceAlt': 'color.surface',
  'color.onSurfaceAlt': 'color.onSurface',
  'color.surfaceRaised': 'color.surface',
  'color.onSurfaceRaised': 'color.onSurface',
  'color.outline': 'color.onSurface',
  'color.divider': 'color.onSurface',
  'color.focus': 'color.onSurface',
});
export const BASE_VERSION = '1.0';

/** design.md §9 mode selection. `pageLock` is the page's `options.colorMode` (D-9.0). */
export function selectModeKey(
  design: Pick<WirDesign, 'colorMode' | 'supports'>,
  appearance: Pick<ViewerAppearance, 'colorScheme' | 'highContrast'>,
  pageLock?: ColorModeLock,
): DesignModeKey {
  const lock = pageLock && pageLock !== 'auto' ? pageLock : design.colorMode;
  let scheme = lock !== 'auto' ? lock : appearance.colorScheme;
  if (scheme === 'dark' && !design.supports.dark) scheme = 'light';
  const hc = appearance.highContrast;
  return scheme === 'dark' ? (hc ? 'dark+highContrast' : 'dark') : hc ? 'highContrast' : 'light';
}

export function isDarkKey(key: DesignModeKey): boolean {
  return key === 'dark' || key === 'dark+highContrast';
}
export function isHighContrastKey(key: DesignModeKey): boolean {
  return key === 'highContrast' || key === 'dark+highContrast';
}

function withToken(v: RenderValue, token: string): RenderValue {
  if (v !== null && typeof v === 'object' && !Array.isArray(v) && typeof (v as { $t?: unknown }).$t === 'string') {
    return { ...(v as object), token } as RenderValue;
  }
  return v;
}

/** The active token table of one mode key with base fallback. */
export class Theme {
  private readonly cache = new Map<string, RenderValue | undefined>();
  readonly scheme: 'light' | 'dark';
  readonly highContrast: boolean;

  constructor(
    readonly design: WirDesign,
    readonly key: DesignModeKey,
    /** Called once per (key, token) when a base fallback is used (WR4003). */
    private readonly onFallback: (token: string) => void = () => {},
  ) {
    this.scheme = isDarkKey(key) ? 'dark' : 'light';
    this.highContrast = isHighContrastKey(key);
  }

  /** Raw value (no `token` marker) of a token key such as `color.primary`, or undefined when unknown everywhere. */
  raw(tokenKey: string, depth = 0): RenderValue | undefined {
    if (this.cache.has(tokenKey)) return this.cache.get(tokenKey);
    let v: RenderValue | undefined;
    const mode = this.key === 'light' ? undefined : this.design.modes[this.key];
    if (mode && Object.prototype.hasOwnProperty.call(mode, tokenKey)) v = mode[tokenKey] as RenderValue;
    else if (Object.prototype.hasOwnProperty.call(this.design.tokens, tokenKey)) {
      v = this.design.tokens[tokenKey] as RenderValue;
      // A sparse highContrast table may lack a base alias the producer should have emitted: apply the base layer.
    } else {
      const alias = this.highContrast ? BASE_HIGH_CONTRAST_ALIASES[tokenKey] : undefined;
      if (alias && depth < 4) v = this.raw(alias, depth + 1);
      else if (tokenKey === 'size.focusRing' && this.highContrast) v = { $t: 'length', value: 3, unit: 'px' };
      else v = (this.scheme === 'dark' ? BASE_DARK : BASE_LIGHT)[tokenKey];
      if (v !== undefined) this.onFallback(tokenKey);
    }
    if (typeof v === 'string' && tokenKey.startsWith('font.')) v = [v];
    this.cache.set(tokenKey, v);
    return v;
  }

  /** Value with the debug `token` marker (R-4.2). */
  get(tokenKey: string): RenderValue | undefined {
    const v = this.raw(tokenKey);
    return v === undefined ? undefined : withToken(v, tokenKey);
  }

  /** Convenience accessors used by renderers. */
  color(name: string): string {
    const v = this.raw(`color.${name}`) as { hex?: string } | undefined;
    return v?.hex ?? '#000000FF';
  }
  px(key: string): number {
    const v = this.raw(key) as { value?: number; unit?: string } | undefined;
    return v && v.unit === 'px' && typeof v.value === 'number' ? v.value : 0;
  }
  ms(key: string): number {
    const v = this.raw(key) as { ms?: number } | undefined;
    return typeof v?.ms === 'number' ? v.ms : 0;
  }
  number(key: string): number {
    const v = this.raw(key);
    return typeof v === 'number' ? v : 0;
  }
  typography(name: string): { family: readonly string[]; size: number; weight: number; line: number; trackingEm: number; trackingPx: number; italic: boolean } {
    const v = (this.raw(`type.${name}`) ?? this.raw('type.body')) as Record<string, unknown> | undefined;
    const size = (v?.size as { value?: number } | undefined)?.value ?? 16;
    const tr = v?.tracking as { value?: number; unit?: string } | undefined;
    const fam = v?.family;
    return {
      family: Array.isArray(fam) ? (fam as string[]) : typeof fam === 'string' ? [fam] : FONT_BODY,
      size,
      weight: typeof v?.weight === 'number' ? v.weight : 400,
      line: typeof v?.line === 'number' ? v.line : 1.4,
      trackingEm: tr?.unit === 'em' ? tr.value ?? 0 : 0,
      trackingPx: tr?.unit === 'px' ? tr.value ?? 0 : 0,
      italic: v?.italic === true,
    };
  }
}
