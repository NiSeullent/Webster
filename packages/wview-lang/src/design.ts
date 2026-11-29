/**
 * `.wdesign` resolution into the WIR design section (design.md §4, §7, §8; ADR-0200).
 *
 * Input: the linearised extends chain (base first). Output: the complete resolved light table, sparse mode tables
 * for `dark`, `highContrast`, `dark+highContrast`, font preload list and all design diagnostics (WV40xx).
 */
import type { ColorModeLock, ColorValue, DurationValue, LengthValue, ShadowLayerRecord, TypographyRecord, WirDesign, WirFont, WirTokenValue } from '@webster/wir';
import type * as A from './ast.js';
import { DiagnosticBag } from './diagnostics.js';
import type { Span } from './source.js';
import { isCatalogFont } from './stdlib.js';
import { T_BOOL, T_COLOR, T_DURATION, T_FLOAT, T_INT, T_LENGTH, T_SHADOW, T_STRING, T_TEXTSTYLE, T_UNKNOWN, type Type } from './types.js';

export const BASE_VERSION = '1.0';
export const CATEGORIES = ['color', 'space', 'radius', 'size', 'font', 'type', 'shadow', 'motion', 'opacity', 'z'] as const;
export type Category = (typeof CATEGORIES)[number];
const CATEGORY_SET = new Set<string>(CATEGORIES);
export type ModeKey = 'light' | 'dark' | 'highContrast' | 'dark+highContrast';
const MODE_NAMES = new Set(['light', 'dark', 'highContrast']);

export interface ChainEntry {
  name: string;
  decl: A.DesignDecl;
  file: string;
  /** Built-in / registered library design: no diagnostics are reported inside it. */
  trusted: boolean;
}

export interface ResolveDesignInput {
  chain: ChainEntry[];
  colorMode: ColorModeLock;
  diags: DiagnosticBag;
  /** Register an asset referenced by `asset("…")` in a font token; returns its id. */
  registerAsset: (path: string, file: string, span: Span, expected: 'font') => string | undefined;
  /** Where to report diagnostics whose source is a trusted design (the site's `design:` member). */
  reportAt?: { file: string; span: Span };
  /** Run readability/contrast checks (default true). */
  checks?: boolean;
}

export interface TokenDefInfo {
  file: string;
  span: Span;
  design: string;
}

export interface ResolvedDesign {
  wir: WirDesign;
  tables: Partial<Record<ModeKey, Map<string, WirTokenValue>>>;
  supportsDark: boolean;
  keys: ModeKey[];
  /** Static type of `$cat.name` (language.md §8.3). */
  tokenType(key: string): Type | undefined;
  /** Definition site of a token (most derived base definition). */
  definition(key: string): TokenDefInfo | undefined;
  /** All token keys (light table), sorted. */
  tokenKeys(): string[];
}

interface Def {
  expr: A.Expr;
  file: string;
  idx: number;
  span: Span;
  nameSpan: Span;
  trusted: boolean;
  key: string;
}

type Kind = 'color' | 'length' | 'font' | 'type' | 'shadow' | 'motion' | 'number' | 'int' | 'bool' | 'layer';

function categoryKind(cat: string): Kind {
  switch (cat) {
    case 'color':
      return 'color';
    case 'space':
    case 'radius':
    case 'size':
      return 'length';
    case 'font':
      return 'font';
    case 'type':
      return 'type';
    case 'shadow':
      return 'shadow';
    case 'motion':
      return 'motion';
    case 'opacity':
      return 'number';
    default:
      return 'int';
  }
}

const ZERO: Record<string, WirTokenValue> = {
  color: { $t: 'color', hex: '#00000000' },
  space: { $t: 'length', value: 0, unit: 'px' },
  radius: { $t: 'length', value: 0, unit: 'px' },
  size: { $t: 'length', value: 0, unit: 'px' },
  font: ['system-ui'],
  type: {
    family: ['system-ui'],
    size: { $t: 'length', value: 16, unit: 'px' },
    weight: 400,
    line: 1.4,
    tracking: { $t: 'length', value: 0, unit: 'em' },
    italic: false,
  },
  shadow: [],
  motion: { $t: 'duration', ms: 0 },
  opacity: 0,
  z: 0,
};

function color(hex: string): ColorValue {
  return { $t: 'color', hex };
}
function px(value: number, unit: 'px' | 'em' = 'px'): LengthValue {
  return { $t: 'length', value: value === 0 ? 0 : value, unit };
}
function hexToRgba(hex: string): [number, number, number, number] {
  const h = hex.slice(1);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), parseInt(h.slice(6, 8), 16)];
}
function rgbaToHex(c: [number, number, number, number]): string {
  return '#' + c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).toUpperCase().padStart(2, '0')).join('');
}

function same(a: WirTokenValue | undefined, b: WirTokenValue | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function num(n: number): string {
  return String(n);
}

/** Role class of a type token (design.md D-6.2). */
export function typeRole(name: string): 'heading' | 'body' | 'ui' {
  const fixed: Record<string, 'heading' | 'body' | 'ui'> = {
    display: 'heading', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading',
    lead: 'body', body: 'body', bodySm: 'body', code: 'body', label: 'ui', caption: 'ui',
  };
  if (fixed[name]) return fixed[name]!;
  if (/^h\d/.test(name) || name === 'display' || name === 'title') return 'heading';
  if (['label', 'caption', 'overline', 'badge'].includes(name) || name.endsWith('Label')) return 'ui';
  return 'body';
}

/** WCAG relative luminance of an opaque sRGB color. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgba(hex);
  const ch = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

/** Composite `fg` (with alpha) over an opaque `bg`. */
export function composite(fg: string, bg: string): string {
  const f = hexToRgba(fg);
  const b = hexToRgba(bg);
  const a = f[3] / 255;
  return rgbaToHex([f[0] * a + b[0] * (1 - a), f[1] * a + b[1] * (1 - a), f[2] * a + b[2] * (1 - a), 255]);
}

export function contrastRatio(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

class Resolver {
  readonly diags: DiagnosticBag;
  /** Base definitions per chain index. */
  private readonly baseDefs: Map<string, Def>[] = [];
  /** Mode definitions: [chainIndex][mode] → defs. */
  private readonly modeDefs: Map<string, Map<string, Def>>[] = [];
  private readonly hasDark: boolean[] = [];
  /** owner(t) and its base def. */
  readonly B = new Map<string, Def>();
  readonly order: string[] = [];
  private readonly reportedCycles = new Set<string>();
  private readonly assetFamilies = new Map<string, string>();
  private readonly firstMotionKind = new Map<string, 'duration' | 'easing'>();

  constructor(private readonly input: ResolveDesignInput) {
    this.diags = input.diags;
  }

  private report(code: string, d: { file: string; span: Span; trusted: boolean }, msg: string, severity?: 'error' | 'warning' | 'info'): void {
    if (d.trusted) {
      if (!this.input.reportAt) return;
      this.diags.add(code, this.input.reportAt.file, this.input.reportAt.span, msg, severity ? { severity } : {});
      return;
    }
    this.diags.add(code, d.file, d.span, msg, severity ? { severity } : {});
  }

  gather(): void {
    const chain = this.input.chain;
    chain.forEach((entry, idx) => {
      const base = new Map<string, Def>();
      const modes = new Map<string, Map<string, Def>>();
      let dark = false;
      const addBlock = (blk: A.CategoryBlock, target: Map<string, Def>, scope: string): void => {
        const cat = blk.category.name;
        if (!CATEGORY_SET.has(cat)) return; // WV4006 reported by the parser
        for (const td of blk.tokens) {
          const key = `${cat}.${td.name.name}`;
          const def: Def = { expr: td.value, file: entry.file, idx, span: td.value.span, nameSpan: td.name.span, trusted: entry.trusted, key };
          if (!/^[a-z][A-Za-z0-9]*$/.test(td.name.name)) {
            this.report('WV4008', { file: entry.file, span: td.name.span, trusted: entry.trusted }, `invalid value for \`${key}\`: token names are lowerCamelCase (\`[a-z][A-Za-z0-9]*\`)`);
          }
          if (target.has(key)) {
            this.report('WV4010', { file: entry.file, span: td.name.span, trusted: entry.trusted }, `token \`${key}\` is defined twice${scope ? ` in \`mode ${scope}\`` : ''}`);
            continue;
          }
          target.set(key, def);
          if (cat === 'motion') {
            const k = motionKindOf(td.value);
            if (k && !this.firstMotionKind.has(key) && !scope) this.firstMotionKind.set(key, k);
          }
        }
      };
      for (const item of entry.decl.body) {
        if (item.kind === 'Category') addBlock(item, base, '');
        else if (item.kind === 'Mode') {
          const m = item.name.name;
          if (!MODE_NAMES.has(m)) {
            this.report('WV4005', { file: entry.file, span: item.name.span, trusted: entry.trusted }, `unknown mode \`${m}\`; expected light, dark or highContrast`);
            continue;
          }
          if (m === 'dark') dark = true;
          let mm = modes.get(m);
          if (!mm) {
            mm = new Map();
            modes.set(m, mm);
          }
          for (const blk of item.blocks) addBlock(blk, mm, m);
        }
      }
      this.baseDefs.push(base);
      this.modeDefs.push(modes);
      this.hasDark.push(dark);
    });
    // B: leaf wins; keep first-seen order (base order, then new tokens)
    for (const base of this.baseDefs) {
      for (const [k, d] of base) {
        if (!this.B.has(k)) this.order.push(k);
        this.B.set(k, d);
      }
    }
    // motion kind consistency (D-3.3)
    this.baseDefs.forEach((base) => {
      for (const [k, d] of base) this.checkMotionKind(k, d);
    });
    this.modeDefs.forEach((modes) => {
      for (const mm of modes.values()) for (const [k, d] of mm) this.checkMotionKind(k, d);
    });
    // WV4011
    this.modeDefs.forEach((modes) => {
      for (const [m, mm] of modes) {
        for (const [k, d] of mm) {
          if (!this.B.has(k)) this.report('WV4011', { file: d.file, span: d.nameSpan, trusted: d.trusted }, `mode override for \`${k}\` without a base value (in \`mode ${m}\`)`);
        }
      }
    });
  }

  private checkMotionKind(k: string, d: Def): void {
    if (!k.startsWith('motion.')) return;
    const first = this.firstMotionKind.get(k);
    const mine = motionKindOf(d.expr);
    if (first && mine && first !== mine) {
      this.report('WV4002', { file: d.file, span: d.span, trusted: d.trusted }, `token \`${k}\` has type \`${mine}\`; expected \`${first}\` (motion tokens keep the kind of their first definition)`);
    }
  }

  supportsDark(): boolean {
    const ownerIdx = new Set<number>();
    for (const [k, d] of this.B) if (k.startsWith('color.')) ownerIdx.add(d.idx);
    for (const i of ownerIdx) if (!this.hasDark[i]) return false;
    return true;
  }

  lightOnlyDesigns(): number[] {
    const ownerIdx = new Set<number>();
    for (const [k, d] of this.B) if (k.startsWith('color.')) ownerIdx.add(d.idx);
    return [...ownerIdx].filter((i) => !this.hasDark[i]).sort((a, b) => a - b);
  }

  /** raw_k per §8.1. */
  rawFor(key: ModeKey): Map<string, Def> {
    const raw = new Map(this.B);
    const scheme = key.startsWith('dark') ? 'dark' : 'light';
    for (const [t, owner] of this.B) {
      let pick: Def | undefined;
      for (let i = this.modeDefs.length - 1; i >= owner.idx; i--) {
        const d = this.modeDefs[i]!.get(scheme)?.get(t);
        if (d) {
          pick = d;
          break;
        }
      }
      if (pick) raw.set(t, pick);
    }
    if (key.endsWith('highContrast') || key === 'highContrast') {
      for (const t of this.B.keys()) {
        for (let i = this.modeDefs.length - 1; i >= 0; i--) {
          const d = this.modeDefs[i]!.get('highContrast')?.get(t);
          if (d) {
            raw.set(t, d);
            break;
          }
        }
      }
    }
    return raw;
  }

  baseFallback: Map<string, WirTokenValue> | undefined;

  fallback(key: string): WirTokenValue {
    const b = this.baseFallback?.get(key);
    if (b !== undefined) return b;
    return ZERO[key.slice(0, key.indexOf('.'))] ?? 0;
  }

  resolveKey(key: ModeKey): Map<string, WirTokenValue> {
    const raw = this.rawFor(key);
    const memo = new Map<string, { v: WirTokenValue; err: boolean }>();
    const visiting: string[] = [];
    const isDarkKey = key.startsWith('dark');
    const self = this;

    function evalToken(tk: string, hops: number, from: Def | undefined): { v: WirTokenValue | undefined; err: boolean } {
      const m = memo.get(tk);
      if (m) return m;
      const def = raw.get(tk);
      if (!def) return { v: undefined, err: false };
      const vi = visiting.indexOf(tk);
      if (vi >= 0) {
        const cyc = [...visiting.slice(vi), tk];
        const id = [...new Set(cyc)].sort().join('|');
        if (!self.reportedCycles.has(id)) {
          self.reportedCycles.add(id);
          const members = cyc.slice(0, -1).map((k) => raw.get(k)!).filter(Boolean);
          const first = members.filter((d) => !d.trusted).sort((a, b) => (a.file === b.file ? a.span.start - b.span.start : a.file < b.file ? -1 : 1))[0] ?? members[0] ?? def;
          self.report('WV4003', first, `token alias cycle: ${cyc.join(' → ')}`);
        }
        return { v: self.fallback(tk), err: true };
      }
      if (hops > 16) {
        const path = [...visiting.slice(-17), tk];
        self.report('WV4004', from ?? def, `token alias chain deeper than 16 hops: ${path.slice(0, 4).join(' → ')} → …`);
        return { v: self.fallback(tk), err: true };
      }
      visiting.push(tk);
      const cat = tk.slice(0, tk.indexOf('.'));
      const ctx: EvalCtx = { def, hops, isDarkKey, ref: (k2, h, d) => evalToken(k2, h, d) };
      const r = self.evalValue(def.expr, categoryKind(cat), cat, ctx);
      visiting.pop();
      const out = r.err || r.v === undefined ? { v: self.fallback(tk), err: true } : { v: r.v, err: false };
      if (out.v !== undefined && !r.err) {
        self.checkRange(tk, out.v, def);
      }
      memo.set(tk, out as { v: WirTokenValue; err: boolean });
      return out;
    }

    const table = new Map<string, WirTokenValue>();
    for (const tk of [...this.B.keys()].sort()) {
      const r = evalToken(tk, 0, undefined);
      table.set(tk, r.v ?? this.fallback(tk));
    }
    return table;
  }

  // ------------------------------------------------------------------- values

  evalValue(e: A.Expr, want: Kind, cat: string, ctx: EvalCtx): { v: WirTokenValue | undefined; err: boolean } {
    const fail = (msg: string, sp: Span = e.span, code = 'WV4008'): { v: undefined; err: boolean } => {
      this.report(code, { file: ctx.def.file, span: sp, trusted: ctx.def.trusted }, msg);
      return { v: undefined, err: true };
    };
    const key = ctx.def.key;
    if (e.kind === 'Paren') return this.evalValue(e.expr, want, cat, ctx);
    // token references (with optional member/index paths)
    const ref = refPath(e);
    if (ref) {
      const rk = `${ref.cat}.${ref.name}`;
      if (!CATEGORY_SET.has(ref.cat)) return fail(`unknown token category \`${ref.cat}\``, ref.span, 'WV4006');
      if (!this.B.has(rk)) return fail(`unknown token \`$${rk}\``, ref.span, 'WV4001');
      const r = ctx.ref(rk, ctx.hops + 1, ctx.def);
      if (r.err || r.v === undefined) return { v: r.v, err: true };
      let v: WirTokenValue | undefined = r.v;
      let kind: Kind = categoryKind(ref.cat);
      if (kind === 'motion') kind = typeof v === 'string' ? 'motion' : 'motion';
      for (const seg of ref.path) {
        const next = memberOf(v, kind, seg);
        if (!next) return fail(`invalid value for \`${key}\`: \`${refText(ref, seg)}\` does not exist`, ref.span, 'WV4001');
        v = next.v;
        kind = next.kind;
      }
      if (!kindCompatible(kind, want, v)) {
        return fail(`token \`$${rk}${ref.path.map((p) => (typeof p === 'number' ? `.${p}` : `.${p}`)).join('')}\` has type \`${kindName(kind, v)}\`; expected \`${kindName(want)}\``, ref.span, 'WV4002');
      }
      return { v: coerce(v, want), err: false };
    }
    switch (want) {
      case 'color': {
        if (e.kind === 'Color') return { v: color(e.hex), err: false };
        if (e.kind === 'Name' && e.name === 'transparent') return { v: color('#00000000'), err: false };
        if (e.kind === 'CallExpr' && e.callee.kind === 'Name' && (e.callee.name === 'alpha' || e.callee.name === 'mix')) {
          const fn = e.callee.name;
          const args = e.args.map((a) => a.value);
          if (fn === 'alpha') {
            if (args.length !== 2) return fail(`invalid value for \`${key}\`: \`alpha\` expects 2 arguments`);
            const c = this.evalValue(args[0]!, 'color', cat, ctx);
            if (c.err || !c.v) return { v: undefined, err: true };
            const a = this.fraction(args[1]!, ctx);
            if (a === undefined) return { v: undefined, err: true };
            const rgba = hexToRgba((c.v as ColorValue).hex);
            rgba[3] = Math.round(a * 255);
            return { v: color(rgbaToHex(rgba)), err: false };
          }
          if (args.length !== 3) return fail(`invalid value for \`${key}\`: \`mix\` expects 3 arguments`);
          const c1 = this.evalValue(args[0]!, 'color', cat, ctx);
          const c2 = this.evalValue(args[1]!, 'color', cat, ctx);
          if (c1.err || c2.err || !c1.v || !c2.v) return { v: undefined, err: true };
          let t = this.fraction(args[2]!, ctx);
          if (t === undefined) return { v: undefined, err: true };
          t = Math.max(0, Math.min(1, t));
          const a = hexToRgba((c1.v as ColorValue).hex);
          const b = hexToRgba((c2.v as ColorValue).hex);
          return { v: color(rgbaToHex([0, 1, 2, 3].map((i) => a[i]! * (1 - t!) + b[i]! * t!) as [number, number, number, number])), err: false };
        }
        return fail(`invalid value for \`${key}\`: expected a color`);
      }
      case 'length': {
        const n = this.lengthOf(e, ctx, key, cat === 'type' ? 'tracking' : 'px');
        return n ? { v: n, err: false } : { v: undefined, err: true };
      }
      case 'number': {
        if (cat === 'opacity' && e.kind === 'Dim' && e.unit === '%') return { v: round(e.value / 100, 6), err: false };
        const n = this.number(e);
        if (n === undefined) return fail(`invalid value for \`${key}\`: expected a number`);
        return { v: n, err: false };
      }
      case 'int': {
        const n = this.number(e);
        if (n === undefined || !Number.isInteger(n) || e.kind === 'Float') return fail(`invalid value for \`${key}\`: expected an integer`);
        return { v: n, err: false };
      }
      case 'bool':
        if (e.kind === 'Bool') return { v: e.value as unknown as WirTokenValue, err: false };
        return fail(`invalid value for \`${key}\`: expected \`true\` or \`false\``);
      case 'font': {
        if (e.kind === 'String') {
          const s = constString(e);
          if (s === undefined || !s.trim()) return fail(`invalid value for \`${key}\`: expected a font family name`);
          return { v: [s], err: false };
        }
        if (e.kind === 'List') {
          const fams: string[] = [];
          for (const it of e.items) {
            const r = this.evalValue(it, 'font', cat, ctx);
            if (r.err || !r.v) return { v: undefined, err: true };
            fams.push(...(r.v as string[]));
          }
          if (fams.length < 1 || fams.length > 4) return fail(`value ${fams.length} out of range for \`${key}\` (1–4 families)`, e.span, 'WV4009');
          return { v: fams, err: false };
        }
        if (e.kind === 'CallExpr' && e.callee.kind === 'Name' && e.callee.name === 'asset') {
          const p = e.args[0] && e.args.length === 1 && e.args[0].value.kind === 'String' ? constString(e.args[0].value) : undefined;
          if (p === undefined) return fail(`invalid value for \`${key}\`: \`asset\` takes one constant path`);
          const id = this.input.registerAsset(p, ctx.def.file, e.span, 'font');
          if (id === undefined) return { v: undefined, err: true };
          const base = p.split('/').pop()!.replace(/\.[^.]+$/, '');
          this.assetFamilies.set(base, id);
          return { v: [base], err: false };
        }
        return fail(`invalid value for \`${key}\`: expected a font family, a list of families or \`asset("…")\``);
      }
      case 'type':
        return this.typeRecord(e, ctx, key);
      case 'shadow': {
        if (e.kind === 'None') return { v: [], err: false };
        if (e.kind === 'List') {
          if (e.items.length > 4) return fail(`value ${e.items.length} out of range for \`${key}\` (at most 4 layers)`, e.span, 'WV4009');
          const layers: ShadowLayerRecord[] = [];
          for (const it of e.items) {
            const r = this.evalValue(it, 'layer', cat, ctx);
            if (r.err || !r.v) return { v: undefined, err: true };
            layers.push(...(r.v as ShadowLayerRecord[]));
          }
          return { v: layers, err: false };
        }
        return this.evalValue(e, 'layer', cat, ctx);
      }
      case 'layer': {
        if (e.kind !== 'Record') return fail(`invalid value for \`${key}\`: expected a shadow layer \`{ x, y, blur, spread, color }\``);
        const f = fieldsOf(e);
        for (const k of f.keys()) if (!['x', 'y', 'blur', 'spread', 'color'].includes(k)) return fail(`invalid value for \`${key}\`: unknown shadow field \`${k}\``, f.get(k)!.span);
        const len = (n: string, req: boolean): LengthValue | undefined | null => {
          const x = f.get(n);
          if (!x) {
            if (req) {
              this.report('WV4008', { file: ctx.def.file, span: e.span, trusted: ctx.def.trusted }, `invalid value for \`${key}\`: missing shadow field \`${n}\``);
              return null;
            }
            return px(0);
          }
          return this.lengthOf(x, ctx, key, 'px') ?? null;
        };
        const x = len('x', true);
        const y = len('y', true);
        const blur = len('blur', true);
        const spread = len('spread', false);
        const cx = f.get('color');
        if (!cx) return fail(`invalid value for \`${key}\`: missing shadow field \`color\``);
        const c = this.evalValue(cx, 'color', 'color', ctx);
        if (!x || !y || !blur || !spread || c.err || !c.v) return { v: undefined, err: true };
        if (blur.value < 0) return fail(`value ${blur.value}px out of range for \`${key}\` (blur ≥ 0)`, f.get('blur')!.span, 'WV4009');
        const layer: ShadowLayerRecord = { x, y, blur, spread, color: c.v as ColorValue };
        return { v: [layer], err: false };
      }
      case 'motion': {
        if (e.kind === 'Dim' && (e.unit === 'ms' || e.unit === 's')) {
          const d: DurationValue = { $t: 'duration', ms: e.value };
          return { v: d, err: false };
        }
        if (e.kind === 'Int' && e.value === 0) return { v: { $t: 'duration', ms: 0 } as DurationValue, err: false };
        if (e.kind === 'Name' && e.name === 'linear') return { v: 'linear', err: false };
        if (e.kind === 'CallExpr' && e.callee.kind === 'Name' && e.callee.name === 'cubic-bezier') {
          const ns = e.args.map((a) => this.number(a.value));
          if (ns.length !== 4 || ns.some((n) => n === undefined)) return fail(`invalid value for \`${key}\`: \`cubic-bezier\` takes 4 numbers`);
          const [x1, y1, x2, y2] = ns as number[];
          if (x1! < 0 || x1! > 1 || x2! < 0 || x2! > 1) return fail(`value cubic-bezier(${ns.join(', ')}) out of range for \`${key}\` (x1, x2 ∈ [0, 1])`, e.span, 'WV4009');
          return { v: `cubic-bezier(${num(x1!)},${num(y1!)},${num(x2!)},${num(y2!)})`, err: false };
        }
        return fail(`invalid value for \`${key}\`: expected a duration, \`linear\` or \`cubic-bezier(…)\``);
      }
    }
  }

  private number(e: A.Expr): number | undefined {
    if (e.kind === 'Int' || e.kind === 'Float') return e.value;
    if (e.kind === 'Unary' && e.op === '-') {
      const n = this.number(e.operand);
      return n === undefined ? undefined : -n;
    }
    if (e.kind === 'Paren') return this.number(e.expr);
    return undefined;
  }

  private fraction(e: A.Expr, ctx: EvalCtx): number | undefined {
    if (e.kind === 'Dim' && e.unit === '%') return e.value / 100;
    const ref = refPath(e);
    if (ref && ref.cat === 'opacity' && !ref.path.length) {
      const r = this.evalValue(e, 'number', 'opacity', ctx);
      return typeof r.v === 'number' ? r.v : undefined;
    }
    const n = this.number(e);
    if (n === undefined) {
      this.report('WV4008', { file: ctx.def.file, span: e.span, trusted: ctx.def.trusted }, `invalid value for \`${ctx.def.key}\`: expected a number in [0, 1] or a percentage`);
      return undefined;
    }
    return n;
  }

  private lengthOf(e: A.Expr, ctx: EvalCtx, key: string, mode: 'px' | 'tracking'): LengthValue | undefined {
    const ref = refPath(e);
    if (ref) {
      const r = this.evalValue(e, 'length', 'space', ctx);
      return r.err ? undefined : (r.v as LengthValue);
    }
    const bad = (msg: string): undefined => {
      this.report('WV4008', { file: ctx.def.file, span: e.span, trusted: ctx.def.trusted }, `invalid value for \`${key}\`: ${msg}`);
      return undefined;
    };
    let neg = false;
    let x = e;
    while (x.kind === 'Unary' && x.op === '-') {
      neg = !neg;
      x = x.operand;
    }
    if (x.kind === 'Paren') return this.lengthOf(x.expr, ctx, key, mode);
    if (x.kind === 'Int' && x.value === 0) return px(0, mode === 'tracking' ? 'em' : 'px');
    if (x.kind === 'Dim') {
      if (x.unit === 'px' || (x.unit === 'em' && mode === 'tracking')) {
        const v = neg ? -x.value : x.value;
        if (Math.round(v * 100) !== v * 100 && x.unit === 'px') return bad('lengths have at most 2 fractional digits');
        return px(v, x.unit);
      }
      return bad(`unit \`${x.unit}\` is not allowed in tokens; use \`px\`${mode === 'tracking' ? ' or `em`' : ''}`);
    }
    return bad('expected a length (`<n>px`)');
  }

  private typeRecord(e: A.Expr, ctx: EvalCtx, key: string): { v: WirTokenValue | undefined; err: boolean } {
    const fail = (msg: string, sp: Span = e.span, code = 'WV4008'): { v: undefined; err: boolean } => {
      this.report(code, { file: ctx.def.file, span: sp, trusted: ctx.def.trusted }, msg);
      return { v: undefined, err: true };
    };
    if (e.kind !== 'Record') return fail(`invalid value for \`${key}\`: expected a typography record \`{ family, size, … }\``);
    const f = fieldsOf(e);
    for (const k of f.keys()) if (!['family', 'size', 'weight', 'line', 'tracking', 'italic'].includes(k)) return fail(`invalid value for \`${key}\`: unknown typography field \`${k}\``, f.get(k)!.span);
    const fam = f.get('family');
    const sz = f.get('size');
    if (!fam) return fail(`invalid value for \`${key}\`: missing field \`family\``);
    if (!sz) return fail(`invalid value for \`${key}\`: missing field \`size\``);
    const family = this.evalValue(fam, 'font', 'font', ctx);
    const size = this.lengthOf(sz, ctx, key, 'px');
    if (family.err || !family.v || !size) return { v: undefined, err: true };
    let weight = 400;
    const wx = f.get('weight');
    if (wx) {
      const r = this.evalValue(wx, 'int', 'z', ctx);
      if (r.err) return { v: undefined, err: true };
      weight = r.v as number;
      if (weight < 100 || weight > 900 || weight % 100 !== 0) return fail(`value ${weight} out of range for \`${key}.weight\` (100–900, multiple of 100)`, wx.span, 'WV4009');
    }
    let lineH = 1.4;
    const lx = f.get('line');
    if (lx) {
      if (lx.kind === 'Dim' && lx.unit === 'px') lineH = round(lx.value / size.value, 3);
      else {
        const r = this.evalValue(lx, 'number', 'opacity', ctx);
        if (r.err) return { v: undefined, err: true };
        lineH = r.v as number;
      }
    }
    let tracking = px(0, 'em');
    const tx = f.get('tracking');
    if (tx) {
      const t = this.lengthOf(tx, ctx, key, 'tracking');
      if (!t) return { v: undefined, err: true };
      tracking = t;
      const em = t.unit === 'em' ? t.value : t.value / size.value;
      if (em < -0.1 - 1e-9 || em > 0.3 + 1e-9) return fail(`value ${t.value}${t.unit} out of range for \`${key}.tracking\` (−0.1em – 0.3em)`, tx.span, 'WV4009');
    }
    let italic = false;
    const ix = f.get('italic');
    if (ix) {
      const r = this.evalValue(ix, 'bool', 'z', ctx);
      if (r.err) return { v: undefined, err: true };
      italic = r.v as unknown as boolean;
    }
    const rec: TypographyRecord = { family: family.v as string[], size, weight, line: lineH, tracking, italic };
    return { v: rec, err: false };
  }

  checkRange(tk: string, v: WirTokenValue, def: Def): void {
    const cat = tk.slice(0, tk.indexOf('.'));
    const out = (val: string, range: string): void => this.report('WV4009', def, `value ${val} out of range for \`${tk}\` (${range})`);
    const lenRange: Record<string, number> = { space: 1000, radius: 999, size: 2000 };
    if (cat in lenRange) {
      const l = v as LengthValue;
      if (l.value < 0 || l.value > lenRange[cat]!) out(`${l.value}px`, `0–${lenRange[cat]}`);
    } else if (cat === 'opacity') {
      if ((v as number) < 0 || (v as number) > 1) out(String(v), '0–1');
    } else if (cat === 'z') {
      if ((v as number) < 0 || (v as number) > 999) out(String(v), '0–999');
    } else if (cat === 'motion' && typeof v === 'object' && !Array.isArray(v) && '$t' in v && v.$t === 'duration') {
      const ms = (v as DurationValue).ms;
      if (ms < 0 || ms > 10_000) out(`${ms}ms`, '0–10 000 ms');
      else if (ms > 2000) this.report('WV4060', def, `animation duration ${ms}ms is longer than 2 000 ms`);
    } else if (cat === 'type') {
      const t = v as TypographyRecord;
      if (t.size.value < 8 || t.size.value > 160) out(`${t.size.value}px`, '8–160 px');
    }
  }

  // ------------------------------------------------------------------- checks

  checks(key: ModeKey, table: Map<string, WirTokenValue>): void {
    const raw = this.rawFor(key);
    const hex = (k: string): string | undefined => {
      const v = table.get(`color.${k}`) as ColorValue | undefined;
      return v?.hex;
    };
    const isDark = key.startsWith('dark');
    const hc = key.endsWith('highContrast');
    const surfaceHex = hex('surface');
    const bgOpaque = (name: string): string | undefined => {
      const h = hex(name);
      if (!h) return undefined;
      if (h.endsWith('FF')) return h;
      if (name === 'surface' || !surfaceHex) return composite(h, isDark ? '#000000FF' : '#FFFFFFFF');
      const s = surfaceHex.endsWith('FF') ? surfaceHex : composite(surfaceHex, isDark ? '#000000FF' : '#FFFFFFFF');
      return composite(h, s);
    };
    const where = (fg: string, bg: string): Def => {
      const a = raw.get(`color.${fg}`)!;
      const b = raw.get(`color.${bg}`)!;
      const pick = [a, b].filter((d) => d && !d.trusted).sort((x, y) => y.idx - x.idx)[0];
      if (pick) return pick;
      const leaf = this.input.chain[this.input.chain.length - 1]!;
      return { ...a, file: leaf.file, span: leaf.decl.name.span, trusted: leaf.trusted };
    };
    const colors = [...table.keys()].filter((k) => k.startsWith('color.')).map((k) => k.slice(6));
    const surfaces = ['surface', 'surfaceAlt', 'surfaceRaised'];
    const textPairs: [string, string][] = [];
    const add = (p: [string, string], list: [string, string][]): void => {
      if (!list.some((q) => q[0] === p[0] && q[1] === p[1])) list.push(p);
    };
    for (const x of colors) {
      const on = 'on' + x.charAt(0).toUpperCase() + x.slice(1);
      if (colors.includes(on)) add([on, x], textPairs);
    }
    for (const fg of ['muted', 'link', 'danger']) for (const s of surfaces) if (colors.includes(fg) && colors.includes(s)) add([fg, s], textPairs);
    const content = new Set(['onSurface|surface', 'onSurfaceAlt|surfaceAlt', 'onSurfaceRaised|surfaceRaised', ...surfaces.flatMap((s) => [`muted|${s}`, `link|${s}`])]);
    for (const [fg, bg] of textPairs) {
      const b = bgOpaque(bg);
      const f0 = hex(fg);
      if (!b || !f0) continue;
      const f = f0.endsWith('FF') ? f0 : composite(f0, b);
      const r = contrastRatio(f, b);
      const msg = (thr: string): string => `[${key}] color.${fg} ${f0} on color.${bg} ${hex(bg)}: ${r.toFixed(2)}:1 < ${thr}`;
      if (r < 3) this.report('WV4021', where(fg, bg), msg('3:1'));
      else if (r < 4.5) this.report('WV4020', where(fg, bg), msg('4.5:1'));
      else if (hc && content.has(`${fg}|${bg}`) && r < 7) this.report('WV4020', where(fg, bg), msg('7:1 (AAA)'));
    }
    for (const fg of ['outline', 'focus']) {
      for (const bg of surfaces) {
        const b = bgOpaque(bg);
        const f0 = hex(fg);
        if (!b || !f0) continue;
        const f = f0.endsWith('FF') ? f0 : composite(f0, b);
        const r = contrastRatio(f, b);
        if (r < 3) this.report('WV4022', where(fg, bg), `[${key}] color.${fg} ${f0} on color.${bg} ${hex(bg)}: ${r.toFixed(2)}:1 < 3:1 (non-text)`);
      }
    }
    // §7.1 size and leading
    for (const [k, v] of table) {
      if (!k.startsWith('type.')) continue;
      const t = v as TypographyRecord;
      const name = k.slice(5);
      const def = raw.get(k);
      if (!def) continue;
      const role = typeRole(name);
      const size = t.size.value;
      if (size < 10) this.report('WV4032', def, `text size ${size}px is below 10px (\`${k}\`)`);
      else if (size < 12) this.report('WV4031', def, `text size ${size}px is below 12px (\`${k}\`)`);
      else if (role === 'body' && size < 14) this.report('WV4030', def, `\`${k}\`: body text size ${size}px is below 14px`);
      if (t.line < 1) this.report('WV4034', def, `\`${k}\`: line height ${t.line} is below 1.0`);
      else if (role === 'body' && t.line < 1.3) this.report('WV4033', def, `\`${k}\`: body line height ${t.line} is below 1.3`);
    }
    // D-4.17 fonts
    for (const [k, v] of table) {
      if (!k.startsWith('font.') && !k.startsWith('type.')) continue;
      const fams = k.startsWith('font.') ? (v as string[]) : (v as TypographyRecord).family;
      const def = raw.get(k);
      if (!def || (k.startsWith('type.') && def.trusted)) continue;
      for (const fam of fams) {
        if (!isCatalogFont(fam) && !this.assetFamilies.has(fam)) {
          this.report('WV4035', def, `font family \`${fam}\` is not in the font catalog and not a project asset`);
        }
      }
    }
  }

  fonts(tables: Map<string, WirTokenValue>[]): WirFont[] {
    const used = new Map<string, { weights: Set<number>; italic: boolean }>();
    for (const t of tables) {
      for (const [k, v] of t) {
        if (!k.startsWith('type.')) continue;
        const rec = v as TypographyRecord;
        const fam = rec.family[0];
        if (!fam) continue;
        let u = used.get(fam);
        if (!u) {
          u = { weights: new Set(), italic: false };
          used.set(fam, u);
        }
        u.weights.add(rec.weight);
        if (rec.italic) u.italic = true;
      }
    }
    // order: families of font tokens in definition order, then the rest alphabetically
    const order: string[] = [];
    for (const k of this.order) {
      if (!k.startsWith('font.')) continue;
      const v = tables[0]!.get(k) as string[] | undefined;
      const f = v?.[0];
      if (f && used.has(f) && !order.includes(f)) order.push(f);
    }
    for (const f of [...used.keys()].sort()) if (!order.includes(f)) order.push(f);
    return order.map((family) => {
      const u = used.get(family)!;
      const ref = this.assetFamilies.get(family);
      const font: WirFont = { family, source: ref ? 'asset' : 'catalog', weights: [...u.weights].sort((a, b) => a - b), italic: u.italic };
      if (ref) font.ref = ref;
      return font;
    });
  }
}

interface EvalCtx {
  def: Def;
  hops: number;
  isDarkKey: boolean;
  ref: (key: string, hops: number, from: Def) => { v: WirTokenValue | undefined; err: boolean };
}

function round(n: number, d: number): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

function constString(s: A.StringLit): string | undefined {
  if (s.parts.some((p) => p.kind === 'StrInterp')) return undefined;
  return s.parts.map((p) => (p.kind === 'StrText' ? p.value : '')).join('');
}

function fieldsOf(r: A.RecordExpr): Map<string, A.Expr> {
  const m = new Map<string, A.Expr>();
  for (const f of r.fields) {
    const k = f.key.kind === 'Ident' ? f.key.name : constString(f.key) ?? '';
    m.set(k, f.value);
  }
  return m;
}

function motionKindOf(e: A.Expr): 'duration' | 'easing' | undefined {
  if (e.kind === 'Dim' && (e.unit === 'ms' || e.unit === 's')) return 'duration';
  if (e.kind === 'Int' && e.value === 0) return 'duration';
  if (e.kind === 'Name' && e.name === 'linear') return 'easing';
  if (e.kind === 'CallExpr' && e.callee.kind === 'Name' && e.callee.name === 'cubic-bezier') return 'easing';
  return undefined;
}

interface RefPath {
  cat: string;
  name: string;
  path: (string | number)[];
  span: Span;
}

function refPath(e: A.Expr): RefPath | undefined {
  const path: (string | number)[] = [];
  let x: A.Expr = e;
  for (;;) {
    if (x.kind === 'Member' && !x.optional) {
      path.unshift(x.name.name);
      x = x.object;
    } else if (x.kind === 'Index' && x.index.kind === 'Int') {
      path.unshift(x.index.value);
      x = x.object;
    } else break;
  }
  if (x.kind !== 'TokenRef') return undefined;
  return { cat: x.category, name: x.name, path, span: e.span };
}

function refText(r: RefPath, seg: string | number): string {
  return `$${r.cat}.${r.name}…${typeof seg === 'number' ? `.${seg}` : `.${seg}`}`;
}

function memberOf(v: WirTokenValue, kind: Kind, seg: string | number): { v: WirTokenValue; kind: Kind } | undefined {
  if (kind === 'type' && typeof seg === 'string') {
    const t = v as TypographyRecord;
    switch (seg) {
      case 'family':
        return { v: t.family, kind: 'font' };
      case 'size':
        return { v: t.size, kind: 'length' };
      case 'weight':
        return { v: t.weight, kind: 'int' };
      case 'line':
        return { v: t.line, kind: 'number' };
      case 'tracking':
        return { v: t.tracking, kind: 'length' };
      case 'italic':
        return { v: t.italic as unknown as WirTokenValue, kind: 'bool' };
    }
    return undefined;
  }
  if (kind === 'shadow' && typeof seg === 'number') {
    const l = (v as ShadowLayerRecord[])[seg];
    return l ? { v: [l], kind: 'layer' } : undefined;
  }
  if (kind === 'layer' && typeof seg === 'string') {
    const l = (v as ShadowLayerRecord[])[0];
    if (!l) return undefined;
    const fv = l[seg as keyof ShadowLayerRecord];
    if (!fv) return undefined;
    return { v: fv as WirTokenValue, kind: seg === 'color' ? 'color' : 'length' };
  }
  return undefined;
}

function kindCompatible(have: Kind, want: Kind, v: WirTokenValue): boolean {
  if (have === want) return true;
  if (want === 'shadow' && have === 'layer') return true;
  if (want === 'layer' && have === 'shadow') return Array.isArray(v) && v.length === 1;
  if (want === 'number' && have === 'int') return true;
  return false;
}

function coerce(v: WirTokenValue, want: Kind): WirTokenValue {
  void want;
  return v;
}

function kindName(k: Kind, v?: WirTokenValue): string {
  switch (k) {
    case 'number':
      return 'float';
    case 'type':
      return 'textstyle';
    case 'font':
      return 'font stack';
    case 'layer':
      return 'shadow';
    case 'motion':
      return typeof v === 'string' ? 'easing' : 'duration';
    default:
      return k;
  }
}

/** Resolve a design chain (base first). Never throws. */
export function resolveDesign(input: ResolveDesignInput, baseFallback?: Map<string, WirTokenValue>): ResolvedDesign {
  const r = new Resolver(input);
  if (baseFallback) r.baseFallback = baseFallback;
  r.gather();
  const supportsDark = r.supportsDark();
  const keys: ModeKey[] = supportsDark ? ['light', 'highContrast', 'dark', 'dark+highContrast'] : ['light', 'highContrast'];
  const tables: Partial<Record<ModeKey, Map<string, WirTokenValue>>> = {};
  for (const k of keys) tables[k] = r.resolveKey(k);
  const light = tables.light!;
  if (input.checks !== false) for (const k of keys) r.checks(k, tables[k]!);
  const leaf = input.chain[input.chain.length - 1]!;
  if (!supportsDark) {
    for (const i of r.lightOnlyDesigns()) {
      const e = input.chain[i]!;
      if (!e.trusted) r.diags.add('WV4040', e.file, e.decl.name.span, `design \`${e.name}\` is light-only (no \`mode dark\`)`);
    }
  }
  const tokens: Record<string, WirTokenValue> = {};
  for (const k of [...light.keys()].sort()) tokens[k] = light.get(k)!;
  const modes: Record<string, Record<string, WirTokenValue>> = {};
  for (const k of keys) {
    if (k === 'light') continue;
    const t = tables[k]!;
    const diff: Record<string, WirTokenValue> = {};
    for (const key of [...t.keys()].sort()) if (!same(t.get(key), light.get(key))) diff[key] = t.get(key)!;
    if (Object.keys(diff).length) modes[k] = diff;
  }
  const wir: WirDesign = {
    name: leaf.name,
    chain: input.chain.map((c) => c.name),
    baseVersion: BASE_VERSION,
    supports: { dark: supportsDark },
    colorMode: input.colorMode,
    fonts: r.fonts(keys.map((k) => tables[k]!)),
    tokens,
    modes,
  };
  return {
    wir,
    tables,
    supportsDark,
    keys,
    tokenType(key: string): Type | undefined {
      const v = light.get(key);
      if (v === undefined) return undefined;
      const cat = key.slice(0, key.indexOf('.'));
      switch (cat) {
        case 'color':
          return T_COLOR;
        case 'space':
        case 'radius':
        case 'size':
          return T_LENGTH;
        case 'font':
          return T_STRING;
        case 'type':
          return T_TEXTSTYLE;
        case 'shadow':
          return T_SHADOW;
        case 'motion':
          return typeof v === 'string' ? T_STRING : T_DURATION;
        case 'opacity':
          return T_FLOAT;
        case 'z':
          return T_INT;
      }
      return T_UNKNOWN;
    },
    definition(key: string): TokenDefInfo | undefined {
      const d = r.B.get(key);
      return d ? { file: d.file, span: d.nameSpan, design: input.chain[d.idx]!.name } : undefined;
    },
    tokenKeys(): string[] {
      return [...light.keys()].sort();
    },
  };
}

export { T_BOOL };
