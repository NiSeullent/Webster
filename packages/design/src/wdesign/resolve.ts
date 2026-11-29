/**
 * Reference resolver for `.wdesign` designs → WIR design section (design.md §4, §8).
 *
 * Implements: extends linearisation (D-4.6/4.7), leaf-wins base values with ownership (D-4.8),
 * scheme overrides filtered by ownership (D-4.10), the always-inherited highContrast layer (D-4.11),
 * dark support (D-4.12), late-bound aliases with cycle and depth detection (D-4.14–4.16),
 * the color functions (§3.3), canonicalisation (D-3.4), range checks (§3.1), font collection (D-8.3)
 * and the §7 readability/contrast checks (see check.ts).
 */
import type {
  ColorModeLock,
  DesignModeKey,
  DesignTokenCategory,
  ShadowLayerRecord,
  TypographyRecord,
  WirDesign,
  WirFont,
  WirTokenTable,
  WirTokenValue,
} from '@webster/wir';
import { canonicalHex, formatHex, mix, parseHex, withAlpha, type Rgba } from '../color.js';
import { diag, type DesignDiagnostic, type SourcePos } from './diagnostics.js';
import type { DExpr, DesignDecl, TokenDef } from './parser.js';
import { checkDesignTables } from './check.js';
import { isColorValue, isDurationValue, isLengthValue } from '../tables.js';

export const BASE_VERSION = '1.0';
export const MAX_CHAIN = 8;
export const MAX_ALIAS_HOPS = 16;
export const MODE_NAMES = ['light', 'dark', 'highContrast'] as const;

/** Internal typed value. */
type V =
  | { t: 'color'; c: Rgba }
  | { t: 'length'; value: number; unit: string }
  | { t: 'duration'; ms: number }
  | { t: 'easing'; text: string }
  | { t: 'number'; value: number }
  | { t: 'fonts'; families: string[]; assets: { family: string; ref: string }[] }
  | { t: 'type'; family: V & { t: 'fonts' }; size: number; weight: number; line: number; tracking: { value: number; unit: string }; italic: boolean }
  | { t: 'shadow'; layers: { x: number; y: number; blur: number; spread: number; color: Rgba }[] }
  | { t: 'bool'; value: boolean };

type Kind = V['t'];

const CATEGORY_KIND: Record<DesignTokenCategory, Kind[]> = {
  color: ['color'],
  space: ['length'],
  radius: ['length'],
  size: ['length'],
  font: ['fonts'],
  type: ['type'],
  shadow: ['shadow'],
  motion: ['duration', 'easing'],
  opacity: ['number'],
  z: ['number'],
};

const LENGTH_RANGE: Partial<Record<DesignTokenCategory, number>> = { space: 1000, radius: 999, size: 2000 };

export interface ResolveOptions {
  /** Site lock copied into `colorMode` (design.md D-8.4). Default `auto`. */
  colorMode?: ColorModeLock;
  /** Maps an `asset("file")` path in a font token to its asset id (default: the path itself). */
  assetRef?: (path: string) => string;
  /** Catalog family names (WV4035). When omitted, no catalog check is done. */
  catalogFamilies?: ReadonlySet<string>;
  /** Run the §7 checks (default true). */
  checks?: boolean;
}

export interface ResolvedDesign {
  /** The WIR design section (design.md §8.2). */
  readonly wir: WirDesign;
  /** Complete resolved table for every emitted mode key. */
  readonly tables: Readonly<Partial<Record<DesignModeKey, WirTokenTable>>>;
  readonly diagnostics: readonly DesignDiagnostic[];
}

interface RawDef {
  readonly key: string;
  readonly category: DesignTokenCategory;
  readonly expr: DExpr;
  readonly pos: SourcePos;
  readonly file?: string;
  /** Index of the defining design in the chain. */
  readonly level: number;
}

export interface DesignRegistry {
  /** Lookup by design name; must include the built-in `base`. */
  get(name: string): DesignDecl | undefined;
}

export function registryOf(decls: Iterable<DesignDecl>): DesignRegistry {
  const map = new Map<string, DesignDecl>();
  for (const d of decls) map.set(d.name, d);
  return { get: (n) => map.get(n) };
}

/** Linearises `[base, …, name]`. */
export function linearise(name: string, reg: DesignRegistry, diags: DesignDiagnostic[]): DesignDecl[] {
  const chain: DesignDecl[] = [];
  const seen = new Set<string>();
  let cur: string | null = name;
  while (cur !== null) {
    const d = reg.get(cur);
    if (!d) {
      diags.push(diag('WV4007', `unknown design "${cur}" in the extends chain of ${name}`));
      break;
    }
    if (seen.has(cur)) {
      diags.push(diag('WV4007', `extends cycle: ${[...chain.map((c) => c.name).reverse(), cur].reverse().join(' → ')}`, d.pos, d.file));
      break;
    }
    seen.add(cur);
    chain.unshift(d);
    cur = cur === 'base' ? null : (d.extends ?? 'base');
  }
  if (chain.length > MAX_CHAIN) diags.push(diag('WV4007', `extends chain of ${name} has ${chain.length} designs (max ${MAX_CHAIN} including base)`));
  if (chain[0]?.name !== 'base') {
    const b = reg.get('base');
    if (b && !chain.includes(b)) chain.unshift(b);
  }
  return chain;
}

function keyOf(category: string, name: string) {
  return `${category}.${name}`;
}

/** Zero value of a category (D-4.16). */
function zeroValue(category: DesignTokenCategory, motionKind?: Kind): V {
  switch (category) {
    case 'color':
      return { t: 'color', c: { r: 0, g: 0, b: 0, a: 0 } };
    case 'space':
    case 'radius':
    case 'size':
      return { t: 'length', value: 0, unit: 'px' };
    case 'font':
      return { t: 'fonts', families: [], assets: [] };
    case 'type':
      return { t: 'type', family: { t: 'fonts', families: [], assets: [] }, size: 16, weight: 400, line: 1.4, tracking: { value: 0, unit: 'em' }, italic: false };
    case 'shadow':
      return { t: 'shadow', layers: [] };
    case 'motion':
      return motionKind === 'easing' ? { t: 'easing', text: 'linear' } : { t: 'duration', ms: 0 };
    default:
      return { t: 'number', value: 0 };
  }
}

/**
 * Resolves design `name` (which may be `base`) using the registry.
 * `baseFallback` (resolved base tables) supplies fallback values for erroneous tokens (D-4.16).
 */
export function resolveDesign(
  name: string,
  reg: DesignRegistry,
  opts: ResolveOptions = {},
  baseFallback?: ResolvedDesign,
): ResolvedDesign {
  const diags: DesignDiagnostic[] = [];
  const chain = linearise(name, reg, diags);

  // --- base values, ownership, scheme overrides, hc layer -------------------------------------
  const B = new Map<string, RawDef>();
  const S: Record<'light' | 'dark', Map<string, RawDef>> = { light: new Map(), dark: new Map() };
  const H = new Map<string, RawDef>();
  const firstMotionKind = new Map<string, Kind>();

  chain.forEach((d, level) => {
    const scope = new Set<string>();
    for (const block of d.blocks) {
      for (const def of block.defs) {
        const key = keyOf(block.category, def.name);
        checkName(def, d, diags);
        if (scope.has(key)) diags.push(diag('WV4010', `token ${key} is defined twice in design ${d.name}`, def.pos, d.file));
        scope.add(key);
        const raw = mkRaw(key, block.category, def, level, d.file);
        B.set(key, raw);
        if (block.category === 'motion' && !firstMotionKind.has(key)) {
          const k = syntacticMotionKind(def.value);
          if (k) firstMotionKind.set(key, k);
        }
      }
    }
  });
  chain.forEach((d, level) => {
    const modeScopes = new Map<string, Set<string>>();
    for (const m of d.modes) {
      if (!(MODE_NAMES as readonly string[]).includes(m.name)) {
        diags.push(diag('WV4005', `unknown mode "${m.name}" (allowed: light, dark, highContrast)`, m.pos, d.file));
        continue;
      }
      const scope = modeScopes.get(m.name) ?? new Set<string>();
      modeScopes.set(m.name, scope);
      for (const block of m.blocks) {
        for (const def of block.defs) {
          const key = keyOf(block.category, def.name);
          if (scope.has(key)) diags.push(diag('WV4010', `token ${key} is defined twice in mode ${m.name} of ${d.name}`, def.pos, d.file));
          scope.add(key);
          const base = B.get(key);
          if (!base) {
            diags.push(diag('WV4011', `mode ${m.name} overrides ${key}, which has no base value in the chain`, def.pos, d.file));
            continue;
          }
          const raw = mkRaw(key, block.category, def, level, d.file);
          if (m.name === 'highContrast') H.set(key, raw); // D-4.11: most derived wins, no ownership filter
          else if (level >= base.level) S[m.name as 'light' | 'dark'].set(key, raw); // D-4.10 ownership
        }
      }
    }
  });
  // D-4.10: an override from an ancestor of the owner is discarded. Because we iterate root→leaf and only
  // accept level >= owner level, the surviving entry is the most derived qualifying one. An override recorded
  // before a descendant re-owned the token must be dropped as well:
  for (const m of ['light', 'dark'] as const) {
    for (const [key, raw] of S[m]) if (raw.level < (B.get(key)?.level ?? 0)) S[m].delete(key);
  }

  // D-4.12 dark support
  const ownerLevels = new Set<number>();
  for (const raw of B.values()) if (raw.category === 'color') ownerLevels.add(raw.level);
  const supportsDark = [...ownerLevels].every((lvl) => chain[lvl]!.modes.some((m) => m.name === 'dark'));

  const keys: DesignModeKey[] = supportsDark ? ['light', 'highContrast', 'dark', 'dark+highContrast'] : ['light', 'highContrast'];
  const tables: Partial<Record<DesignModeKey, WirTokenTable>> = {};
  const typed: Partial<Record<DesignModeKey, Map<string, V>>> = {};
  const reportedCycles = new Set<string>();

  for (const k of keys) {
    const dark = k.startsWith('dark');
    const hc = k.endsWith('highContrast') || k === 'highContrast';
    const raw = new Map(B);
    for (const [key, r] of S[dark ? 'dark' : 'light']) raw.set(key, r);
    if (hc) for (const [key, r] of H) raw.set(key, r);
    const fallbackTable = baseFallback?.tables[k] ?? baseFallback?.tables[dark ? 'dark' : 'light'] ?? baseFallback?.tables.light;
    const resolved = resolveTable(raw, k, diags, reportedCycles, firstMotionKind, opts, fallbackTable);
    typed[k] = resolved;
    tables[k] = encodeTable(resolved);
  }

  const light = tables.light!;
  const modes: Record<string, WirTokenTable> = {};
  for (const k of keys) {
    if (k === 'light') continue;
    const t = tables[k]!;
    const sparse: WirTokenTable = {};
    for (const key of Object.keys(t).sort()) {
      if (stableJson(t[key]) !== stableJson(light[key])) sparse[key] = t[key]!;
    }
    modes[k] = sparse;
  }

  // D-8.3 fonts
  const fonts = collectFonts(keys.map((k) => typed[k]!), opts);
  if (opts.catalogFamilies) {
    const seen = new Set<string>();
    for (const k of keys) {
      for (const [key, v] of typed[k]!) {
        const fam = v.t === 'fonts' ? v : v.t === 'type' ? v.family : null;
        if (!fam) continue;
        for (const f of fam.families) {
          if (seen.has(f) || opts.catalogFamilies.has(f) || fam.assets.some((a) => a.family === f)) continue;
          seen.add(f);
          diags.push(diag('WV4035', `font family "${f}" (${key}) is not in the Webster font catalog and not a project asset`));
        }
      }
    }
  }

  const colorMode = opts.colorMode ?? 'auto';
  const leaf = chain[chain.length - 1];
  if (!supportsDark && name !== 'base') {
    diags.push(diag('WV4040', `design ${name} is light-only: a design that owns colors declares no \`mode dark\``, leaf?.pos, leaf?.file));
    if (colorMode === 'dark') diags.push(diag('WV4041', `colorMode: dark but design ${name} does not support dark; the site renders light`));
  }

  // §7 findings are per mode key (D-7.2 names the key) and are not deduplicated across keys.
  const checks = opts.checks !== false ? checkDesignTables(tables) : [];

  const wir: WirDesign = {
    name,
    chain: chain.map((d) => d.name),
    baseVersion: BASE_VERSION,
    supports: { dark: supportsDark },
    colorMode,
    fonts,
    tokens: light,
    modes,
  };
  return { wir, tables, diagnostics: [...dedupe(diags), ...checks] };
}

function mkRaw(key: string, category: DesignTokenCategory, def: TokenDef, level: number, file?: string): RawDef {
  const r: { -readonly [K in keyof RawDef]: RawDef[K] } = { key, category, expr: def.value, pos: def.pos, level };
  if (file) r.file = file;
  return r;
}

function checkName(def: TokenDef, d: DesignDecl, diags: DesignDiagnostic[]) {
  if (!/^[a-z][A-Za-z0-9]*$/.test(def.name)) {
    diags.push(diag('WV4008', `token name "${def.name}" must be lowerCamelCase`, def.pos, d.file));
  }
}

function syntacticMotionKind(e: DExpr): Kind | null {
  if (e.k === 'dur' || (e.k === 'num' && e.value === 0)) return 'duration';
  if ((e.k === 'ident' && e.name === 'linear') || (e.k === 'call' && e.fn === 'cubic-bezier')) return 'easing';
  return null;
}

class ResolveError extends Error {
  constructor(
    readonly code: string,
    msg: string,
    readonly pos?: SourcePos,
    readonly file?: string,
  ) {
    super(msg);
  }
}

function resolveTable(
  raw: Map<string, RawDef>,
  modeKey: DesignModeKey,
  diags: DesignDiagnostic[],
  reportedCycles: Set<string>,
  firstMotionKind: Map<string, Kind>,
  opts: ResolveOptions,
  fallback: WirTokenTable | undefined,
): Map<string, V> {
  const done = new Map<string, V>();
  const visiting: string[] = [];
  const failed = new Set<string>();

  const fallbackFor = (key: string, category: DesignTokenCategory): V => {
    const fb = fallback?.[key];
    if (fb !== undefined) {
      const dec = decodeValue(category, fb);
      if (dec) return dec;
    }
    return zeroValue(category, firstMotionKind.get(key));
  };

  const resolveKey = (key: string, refPos?: SourcePos, refFile?: string): V => {
    const hit = done.get(key);
    if (hit) return hit;
    const def = raw.get(key);
    if (!def) throw new ResolveError('WV4001', `unknown token $${key}`, refPos, refFile);
    const idx = visiting.indexOf(key);
    if (idx >= 0) {
      const cycle = [...visiting.slice(idx), key];
      const id = [...new Set(cycle)].sort().join('|');
      for (const k of cycle) failed.add(k);
      if (!reportedCycles.has(id)) {
        reportedCycles.add(id);
        const first = raw.get(cycle[0]!);
        diags.push(diag('WV4003', `token alias cycle: ${cycle.join(' → ')}`, first?.pos, first?.file));
      }
      throw new CycleSignal();
    }
    if (visiting.length > MAX_ALIAS_HOPS) {
      const path = [...visiting, key];
      for (const k of path) failed.add(k);
      throw new ResolveError('WV4004', `alias chain deeper than ${MAX_ALIAS_HOPS} hops: ${path.join(' → ')}`, def.pos, def.file);
    }
    visiting.push(key);
    let v: V;
    try {
      v = evalExpr(def.expr, def.category, def, null);
      validateCategory(v, def);
      const mk = firstMotionKind.get(key);
      if (def.category === 'motion' && mk && mk !== v.t) {
        throw new ResolveError('WV4002', `motion token ${key} was first defined as a ${mk} and cannot become a ${v.t} (D-3.3)`, def.pos, def.file);
      }
    } finally {
      visiting.pop();
    }
    if (failed.has(key)) {
      v = fallbackFor(key, def.category);
    }
    done.set(key, v);
    return v;
  };

  const refValue = (e: DExpr & { k: 'ref' }, ctx: RawDef): V => {
    const key = keyOf(e.category, e.name);
    let v = resolveKey(key, e.pos, ctx.file);
    for (const m of e.path) v = member(v, m, e, ctx);
    return v;
  };

  const member = (v: V, m: string | number, e: DExpr, ctx: RawDef): V => {
    if (v.t === 'type' && typeof m === 'string') {
      switch (m) {
        case 'family':
          return v.family;
        case 'size':
          return { t: 'length', value: v.size, unit: 'px' };
        case 'weight':
          return { t: 'number', value: v.weight };
        case 'line':
          return { t: 'number', value: v.line };
        case 'tracking':
          return { t: 'length', ...v.tracking };
        case 'italic':
          return { t: 'bool', value: v.italic };
      }
    }
    if (v.t === 'shadow' && typeof m === 'number') {
      const layer = v.layers[m];
      if (layer) return { t: 'shadow', layers: [layer] };
    }
    if (v.t === 'shadow' && typeof m === 'string' && v.layers.length === 1) {
      const l = v.layers[0]!;
      if (m === 'color') return { t: 'color', c: l.color };
      if (m === 'x' || m === 'y' || m === 'blur' || m === 'spread') return { t: 'length', value: l[m], unit: 'px' };
    }
    throw new ResolveError('WV4001', `unknown member "${m}"`, e.pos, ctx.file);
  };

  const expectKind = (v: V, want: Kind[], e: DExpr, ctx: RawDef, what: string): V => {
    if (!want.includes(v.t)) throw new ResolveError('WV4002', `${what} expects ${want.join(' or ')}, got ${v.t}`, e.pos, ctx.file);
    return v;
  };

  const evalLength = (e: DExpr, ctx: RawDef, what: string, allowEm = false): { value: number; unit: string } => {
    if (e.k === 'num' && e.value === 0) return { value: 0, unit: 'px' };
    if (e.k === 'dim') {
      if (e.unit !== 'px' && !(allowEm && e.unit === 'em')) {
        throw new ResolveError('WV4008', `${what}: unit "${e.unit}" is not allowed in tokens (use px)`, e.pos, ctx.file);
      }
      // D-3.1: px values have at most 2 fractional digits (em tracking such as -0.015em is finer by nature).
      if (e.unit === 'px' && Math.abs(Math.round(e.value * 100) - e.value * 100) > 1e-9) {
        throw new ResolveError('WV4008', `${what}: at most 2 fractional digits`, e.pos, ctx.file);
      }
      return { value: e.value, unit: e.unit };
    }
    const v = expectKind(evalExpr(e, null, ctx, null), ['length'], e, ctx, what) as V & { t: 'length' };
    return { value: v.value, unit: v.unit };
  };

  const evalNumber = (e: DExpr, ctx: RawDef, what: string): number => {
    if (e.k === 'num') return e.value;
    if (e.k === 'dim' && e.unit === '%') return e.value / 100;
    const v = expectKind(evalExpr(e, null, ctx, null), ['number'], e, ctx, what) as V & { t: 'number' };
    return v.value;
  };

  const evalColor = (e: DExpr, ctx: RawDef): Rgba => {
    const v = expectKind(evalExpr(e, 'color', ctx, null), ['color'], e, ctx, 'color');
    return (v as V & { t: 'color' }).c;
  };

  const evalFonts = (e: DExpr, ctx: RawDef): V & { t: 'fonts' } => {
    if (e.k === 'str') return { t: 'fonts', families: [e.value], assets: [] };
    if (e.k === 'call' && e.fn === 'asset') {
      const a = e.args[0];
      if (!a || a.k !== 'str' || e.args.length !== 1) throw new ResolveError('WV4008', 'asset() takes one constant path string', e.pos, ctx.file);
      if (!/\.(woff2|otf|ttf)$/i.test(a.value)) throw new ResolveError('WV4008', 'font assets must be woff2, otf or ttf', a.pos, ctx.file);
      const fam = a.value.replace(/^.*\//, '').replace(/\.[^.]+$/, '');
      return { t: 'fonts', families: [fam], assets: [{ family: fam, ref: opts.assetRef ? opts.assetRef(a.value) : a.value }] };
    }
    if (e.k === 'list') {
      const fams: string[] = [];
      const assets: { family: string; ref: string }[] = [];
      for (const it of e.items) {
        const f = evalFonts(it, ctx);
        fams.push(...f.families);
        assets.push(...f.assets);
      }
      return { t: 'fonts', families: fams, assets };
    }
    return expectKind(evalExpr(e, null, ctx, null), ['fonts'], e, ctx, 'font stack') as V & { t: 'fonts' };
  };

  const evalExpr = (e: DExpr, category: DesignTokenCategory | null, ctx: RawDef, _hint: null): V => {
    if (e.k === 'ref') return refValue(e, ctx);
    switch (category) {
      case 'color': {
        if (e.k === 'color') return { t: 'color', c: parseHex(e.text) };
        if (e.k === 'ident' && e.name === 'transparent') return { t: 'color', c: { r: 0, g: 0, b: 0, a: 0 } };
        if (e.k === 'call' && e.fn === 'alpha') {
          if (e.args.length !== 2) throw new ResolveError('WV4008', 'alpha(c, a) takes two arguments', e.pos, ctx.file);
          const c = evalColor(e.args[0]!, ctx);
          const a = evalNumber(e.args[1]!, ctx, 'alpha');
          if (a < 0 || a > 1) throw new ResolveError('WV4009', `alpha ${a} is outside 0..1`, e.pos, ctx.file);
          return { t: 'color', c: withAlpha(c, a) };
        }
        if (e.k === 'call' && e.fn === 'mix') {
          if (e.args.length !== 3) throw new ResolveError('WV4008', 'mix(c1, c2, t) takes three arguments', e.pos, ctx.file);
          const t = evalNumber(e.args[2]!, ctx, 'mix');
          if (t < 0 || t > 1) throw new ResolveError('WV4009', `mix ratio ${t} is outside 0..1`, e.pos, ctx.file);
          return { t: 'color', c: mix(evalColor(e.args[0]!, ctx), evalColor(e.args[1]!, ctx), t) };
        }
        throw new ResolveError('WV4008', `invalid color value`, e.pos, ctx.file);
      }
      case 'space':
      case 'radius':
      case 'size': {
        const l = evalLength(e, ctx, ctx.key);
        return { t: 'length', ...l };
      }
      case 'font':
        return evalFonts(e, ctx);
      case 'type': {
        if (e.k !== 'record') throw new ResolveError('WV4008', 'a type token is a record { family, size, weight?, line?, tracking?, italic? }', e.pos, ctx.file);
        const f = new Map(e.fields.map((x) => [x.key, x] as const));
        for (const x of e.fields) {
          if (!['family', 'size', 'weight', 'line', 'tracking', 'italic'].includes(x.key)) {
            throw new ResolveError('WV4008', `unknown typography field "${x.key}"`, x.pos, ctx.file);
          }
        }
        const fam = f.get('family');
        const sz = f.get('size');
        if (!fam || !sz) throw new ResolveError('WV4008', 'a type token requires family and size', e.pos, ctx.file);
        const family = evalFonts(fam.value, ctx);
        const size = evalLength(sz.value, ctx, `${ctx.key}.size`);
        if (size.unit !== 'px') throw new ResolveError('WV4008', 'type size must be px', sz.pos, ctx.file);
        const weight = f.get('weight') ? evalNumber(f.get('weight')!.value, ctx, 'weight') : 400;
        let line = 1.4;
        const lf = f.get('line');
        if (lf) {
          if (lf.value.k === 'dim' && lf.value.unit === 'px') line = Math.round((lf.value.value / size.value) * 1000) / 1000;
          else line = evalNumber(lf.value, ctx, 'line');
        }
        const tracking = f.get('tracking') ? evalLength(f.get('tracking')!.value, ctx, 'tracking', true) : { value: 0, unit: 'em' };
        let italic = false;
        const it = f.get('italic');
        if (it) {
          if (it.value.k === 'ident' && (it.value.name === 'true' || it.value.name === 'false')) italic = it.value.name === 'true';
          else {
            const v = evalExpr(it.value, null, ctx, null);
            if (v.t !== 'bool') throw new ResolveError('WV4002', 'italic expects bool', it.pos, ctx.file);
            italic = v.value;
          }
        }
        return { t: 'type', family, size: size.value, weight, line, tracking, italic };
      }
      case 'shadow': {
        if (e.k === 'ident' && e.name === 'none') return { t: 'shadow', layers: [] };
        const recs = e.k === 'list' ? e.items : [e];
        if (recs.length > 4) throw new ResolveError('WV4009', 'a shadow has at most 4 layers', e.pos, ctx.file);
        const layers: (V & { t: 'shadow' })['layers'] = [];
        for (const r of recs) {
          if (r.k === 'ref') {
            const v = expectKind(refValue(r, ctx), ['shadow'], r, ctx, 'shadow layer') as V & { t: 'shadow' };
            layers.push(...v.layers);
            continue;
          }
          if (r.k !== 'record') throw new ResolveError('WV4008', 'a shadow layer is a record { x, y, blur, spread?, color }', r.pos, ctx.file);
          const f = new Map(r.fields.map((x) => [x.key, x.value] as const));
          for (const x of r.fields) {
            if (!['x', 'y', 'blur', 'spread', 'color'].includes(x.key)) throw new ResolveError('WV4008', `unknown shadow field "${x.key}"`, x.pos, ctx.file);
          }
          for (const req of ['x', 'y', 'blur', 'color']) {
            if (!f.has(req)) throw new ResolveError('WV4008', `shadow layer requires ${req}`, r.pos, ctx.file);
          }
          const len = (k: string) => (f.has(k) ? evalLength(f.get(k)!, ctx, `shadow ${k}`).value : 0);
          const layer = { x: len('x'), y: len('y'), blur: len('blur'), spread: len('spread'), color: evalColor(f.get('color')!, ctx) };
          if (layer.blur < 0) throw new ResolveError('WV4009', 'shadow blur must not be negative', r.pos, ctx.file);
          layers.push(layer);
        }
        if (layers.length > 4) throw new ResolveError('WV4009', 'a shadow has at most 4 layers', e.pos, ctx.file);
        return { t: 'shadow', layers };
      }
      case 'motion': {
        if (e.k === 'dur') return { t: 'duration', ms: e.ms };
        if (e.k === 'num' && e.value === 0) return { t: 'duration', ms: 0 };
        if (e.k === 'ident' && e.name === 'linear') return { t: 'easing', text: 'linear' };
        if (e.k === 'call' && e.fn === 'cubic-bezier') {
          if (e.args.length !== 4) throw new ResolveError('WV4008', 'cubic-bezier takes 4 numbers', e.pos, ctx.file);
          const n = e.args.map((a) => {
            if (a.k !== 'num') throw new ResolveError('WV4008', 'cubic-bezier arguments are numbers', a.pos, ctx.file);
            return a.value;
          });
          if (n[0]! < 0 || n[0]! > 1 || n[2]! < 0 || n[2]! > 1) throw new ResolveError('WV4009', 'cubic-bezier x1 and x2 must be in [0, 1]', e.pos, ctx.file);
          return { t: 'easing', text: `cubic-bezier(${n.map(shortNum).join(',')})` };
        }
        throw new ResolveError('WV4008', 'a motion token is a duration or an easing', e.pos, ctx.file);
      }
      case 'opacity':
        return { t: 'number', value: evalNumber(e, ctx, 'opacity') };
      case 'z':
        return { t: 'number', value: evalNumber(e, ctx, 'z') };
      default:
        // no category context: literal of any kind
        if (e.k === 'color') return { t: 'color', c: parseHex(e.text) };
        if (e.k === 'num') return { t: 'number', value: e.value };
        if (e.k === 'dim') return { t: 'length', value: e.value, unit: e.unit };
        if (e.k === 'dur') return { t: 'duration', ms: e.ms };
        if (e.k === 'ident' && (e.name === 'true' || e.name === 'false')) return { t: 'bool', value: e.name === 'true' };
        if (e.k === 'str') return { t: 'fonts', families: [e.value], assets: [] };
        throw new ResolveError('WV4008', 'invalid design value', e.pos, ctx.file);
    }
  };

  const validateCategory = (v: V, def: RawDef) => {
    const allowed = CATEGORY_KIND[def.category];
    if (!allowed.includes(v.t)) throw new ResolveError('WV4002', `${def.key} expects ${allowed.join(' or ')}, got ${v.t}`, def.pos, def.file);
    const max = LENGTH_RANGE[def.category];
    if (max !== undefined && v.t === 'length') {
      if (v.unit !== 'px') throw new ResolveError('WV4008', `${def.key}: unit "${v.unit}" is not allowed (use px)`, def.pos, def.file);
      if (v.value < 0 || v.value > max) throw new ResolveError('WV4009', `${def.key} = ${v.value}px is outside 0..${max}px`, def.pos, def.file);
    }
    if (def.category === 'motion' && v.t === 'duration' && (v.ms < 0 || v.ms > 10000)) {
      throw new ResolveError('WV4009', `${def.key} = ${v.ms}ms is outside 0..10000ms`, def.pos, def.file);
    }
    if (def.category === 'opacity' && v.t === 'number' && (v.value < 0 || v.value > 1)) {
      throw new ResolveError('WV4009', `${def.key} = ${v.value} is outside 0..1`, def.pos, def.file);
    }
    if (def.category === 'z' && v.t === 'number' && (!Number.isInteger(v.value) || v.value < 0 || v.value > 999)) {
      throw new ResolveError('WV4009', `${def.key} = ${v.value} must be an integer in 0..999`, def.pos, def.file);
    }
    if (def.category === 'font' && v.t === 'fonts' && (v.families.length < 1 || v.families.length > 4)) {
      throw new ResolveError('WV4009', `${def.key} must list 1–4 families`, def.pos, def.file);
    }
    if (v.t === 'type') {
      if (v.family.families.length < 1 || v.family.families.length > 4) throw new ResolveError('WV4009', `${def.key}.family must list 1–4 families`, def.pos, def.file);
      if (v.size < 8 || v.size > 160) throw new ResolveError('WV4009', `${def.key}.size ${v.size}px is outside 8..160px`, def.pos, def.file);
      if (v.weight < 100 || v.weight > 900 || v.weight % 100 !== 0) throw new ResolveError('WV4009', `${def.key}.weight ${v.weight} must be 100..900 in steps of 100`, def.pos, def.file);
      const em = v.tracking.unit === 'em' ? v.tracking.value : v.tracking.value / v.size;
      if (em < -0.1 - 1e-9 || em > 0.3 + 1e-9) throw new ResolveError('WV4009', `${def.key}.tracking is outside -0.1em..0.3em`, def.pos, def.file);
      if (v.line <= 0) throw new ResolveError('WV4009', `${def.key}.line must be positive`, def.pos, def.file);
    }
  };

  for (const key of [...raw.keys()].sort()) {
    const def = raw.get(key)!;
    try {
      resolveKey(key);
    } catch (err) {
      visiting.length = 0;
      if (err instanceof ResolveError) {
        diags.push(diag(err.code, `[${modeKey}] ${err.message}`, err.pos ?? def.pos, err.file ?? def.file));
      } else if (!(err instanceof CycleSignal)) {
        throw err;
      }
      // Everything still unresolved on the failing path gets its fallback.
      done.set(key, fallbackFor(key, def.category));
    }
  }
  // tokens that were marked failed after being memoised
  for (const key of failed) {
    const def = raw.get(key);
    if (def) done.set(key, fallbackFor(key, def.category));
  }
  return done;
}

class CycleSignal extends Error {}

function shortNum(n: number): string {
  return String(n);
}

// --- encoding ------------------------------------------------------------------------------------

function lengthValue(value: number, unit: string) {
  return { $t: 'length' as const, value: Object.is(value, -0) ? 0 : value, unit: unit as 'px' | 'em' };
}

function encodeValue(v: V): WirTokenValue {
  switch (v.t) {
    case 'color':
      return { $t: 'color', hex: formatHex(v.c) };
    case 'length':
      return lengthValue(v.value, v.unit);
    case 'duration':
      return { $t: 'duration', ms: v.ms };
    case 'easing':
      return v.text;
    case 'number':
      return v.value;
    case 'fonts':
      return [...v.families];
    case 'type': {
      const rec: TypographyRecord = {
        family: [...v.family.families],
        size: lengthValue(v.size, 'px'),
        weight: v.weight,
        line: v.line,
        tracking: lengthValue(v.tracking.value, v.tracking.unit),
        italic: v.italic,
      };
      return rec;
    }
    case 'shadow':
      return v.layers.map(
        (l): ShadowLayerRecord => ({
          x: lengthValue(l.x, 'px'),
          y: lengthValue(l.y, 'px'),
          blur: lengthValue(l.blur, 'px'),
          spread: lengthValue(l.spread, 'px'),
          color: { $t: 'color', hex: formatHex(l.color) },
        }),
      );
    case 'bool':
      return v.value ? 1 : 0;
  }
}

/** Decodes a canonical WIR token value back to the internal form (fallbacks). */
function decodeValue(category: DesignTokenCategory, w: WirTokenValue): V | null {
  if (category === 'color' && isColorValue(w)) return { t: 'color', c: parseHex(w.hex) };
  if ((category === 'space' || category === 'radius' || category === 'size') && isLengthValue(w)) {
    return { t: 'length', value: w.value, unit: w.unit };
  }
  if (category === 'motion') {
    if (typeof w === 'string') return { t: 'easing', text: w };
    if (isDurationValue(w)) return { t: 'duration', ms: w.ms };
  }
  if ((category === 'opacity' || category === 'z') && typeof w === 'number') return { t: 'number', value: w };
  if (category === 'font' && Array.isArray(w)) return { t: 'fonts', families: [...(w as string[])], assets: [] };
  if (category === 'shadow' && Array.isArray(w)) {
    return {
      t: 'shadow',
      layers: (w as ShadowLayerRecord[]).map((l) => ({ x: l.x.value, y: l.y.value, blur: l.blur.value, spread: l.spread.value, color: parseHex(l.color.hex) })),
    };
  }
  if (category === 'type' && typeof w === 'object' && !Array.isArray(w) && 'family' in w) {
    const r = w as TypographyRecord;
    return {
      t: 'type',
      family: { t: 'fonts', families: [...r.family], assets: [] },
      size: r.size.value,
      weight: r.weight,
      line: r.line,
      tracking: { value: r.tracking.value, unit: r.tracking.unit },
      italic: r.italic,
    };
  }
  return null;
}

function encodeTable(m: Map<string, V>): WirTokenTable {
  const out: WirTokenTable = {};
  for (const key of [...m.keys()].sort()) out[key] = encodeValue(m.get(key)!);
  return out;
}

function collectFonts(tables: Map<string, V>[], opts: ResolveOptions): WirFont[] {
  const acc = new Map<string, { weights: Set<number>; italic: boolean; ref?: string }>();
  for (const t of tables) {
    for (const [key, v] of t) {
      if (!key.startsWith('type.') || v.t !== 'type') continue;
      const fam = v.family.families[0];
      if (!fam) continue;
      const e = acc.get(fam) ?? { weights: new Set<number>(), italic: false };
      e.weights.add(v.weight);
      e.italic ||= v.italic;
      const asset = v.family.assets.find((a) => a.family === fam);
      if (asset) e.ref = asset.ref;
      acc.set(fam, e);
    }
  }
  void opts;
  return [...acc.keys()].sort().map((family) => {
    const e = acc.get(family)!;
    const f: WirFont = { family, source: e.ref ? 'asset' : 'catalog', weights: [...e.weights].sort((a, b) => a - b), italic: e.italic };
    if (e.ref) f.ref = e.ref;
    return f;
  });
}

/** Deterministic JSON with sorted object keys (structural equality, D-8.2). */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(',')}}`;
}

function dedupe(ds: DesignDiagnostic[]): DesignDiagnostic[] {
  const seen = new Set<string>();
  const out: DesignDiagnostic[] = [];
  for (const d of ds) {
    const id = `${d.code}|${d.message.replace(/^\[[^\]]+\] /, '')}|${d.pos?.line}:${d.pos?.col}|${d.file}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(d);
  }
  return out;
}

export { canonicalHex };
