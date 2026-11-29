/**
 * Prop / event / children / slot checking against the registry, for use by
 * the compiler (packages/wview-lang) and the LSP. Diagnostic codes are those
 * of docs/spec/language.md §12.
 */
import { isAllowedUrl, type Severity, type TokenCategory } from '@webster/wir';
import { componentNames, getComponent } from './registry.js';
import type { ChildrenSpec, ComponentSpec, PropSpec } from './types.js';
import { isAssignable, literalMembers, parseType, type TypeNode } from './typesyntax.js';

/** Static description of one argument as seen by the compiler. */
export interface ArgInfo {
  /** Static type of the argument expression in Webster View syntax ("unknown" if not inferred). */
  type: string;
  /** Set when the argument is a bare identifier that is not otherwise resolved (candidate enum member). */
  ident?: string;
  /** Set when the argument is a compile-time literal. */
  literal?: string | number | boolean | null;
  /** True for `bind <target>` arguments. */
  bind?: boolean;
  /** Set when the argument is a design-token reference `$cat.name`. */
  token?: TokenCategory;
}

/** Shorthand: a JS primitive stands for a literal of the corresponding type. */
export type ArgInput = ArgInfo | string | number | boolean | null;

export interface PropIssue {
  code: string;
  severity: Severity;
  message: string;
  prop?: string;
  hint?: string;
}

export interface CheckResult {
  ok: boolean;
  issues: PropIssue[];
  /** How each provided prop was interpreted: as an enum literal or as an expression. */
  resolved: Record<string, 'enum' | 'expr' | 'bind'>;
}

/** Static type of a `$category.name` token reference. */
export const TOKEN_TYPES: Record<TokenCategory, string> = {
  color: 'color',
  space: 'length',
  radius: 'length',
  size: 'length',
  font: 'string',
  type: 'textstyle',
  shadow: 'shadow',
  motion: 'duration',
  opacity: 'float',
  z: 'int',
};

const typeCache = new Map<string, TypeNode>();
function typeOf(src: string): TypeNode {
  let t = typeCache.get(src);
  if (!t) {
    t = parseType(src);
    typeCache.set(src, t);
  }
  return t;
}

function normalize(a: ArgInput): ArgInfo {
  if (a === null) return { type: 'none', literal: null };
  if (typeof a === 'string') return { type: 'string', literal: a };
  if (typeof a === 'number') return { type: Number.isInteger(a) ? 'int' : 'float', literal: a };
  if (typeof a === 'boolean') return { type: 'bool', literal: a };
  return a;
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length]![b.length]!;
}

/** Closest candidate within edit distance 2, for "did you mean" hints. */
export function suggest(name: string, candidates: string[]): string | undefined {
  let best: string | undefined;
  let bestD = 3;
  for (const c of candidates) {
    const d = editDistance(name.toLowerCase(), c.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

function unknownComponent(name: string): CheckResult {
  const hint = suggest(name, componentNames());
  return {
    ok: false,
    issues: [{ code: 'WV3003', severity: 'error', message: `unknown component \`${name}\``, ...(hint ? { hint: `did you mean \`${hint}\`?` } : {}) }],
    resolved: {},
  };
}

/**
 * Check the named arguments of a system component instance.
 * `args` maps prop name -> ArgInfo (or a JS primitive literal shorthand).
 * Handlers (`on x:`) are checked with checkEvents, not here.
 */
export function checkProps(name: string, args: Record<string, ArgInput>): CheckResult {
  const spec = getComponent(name);
  if (!spec) return unknownComponent(name);
  const issues: PropIssue[] = [];
  const resolved: CheckResult['resolved'] = {};
  const byName = new Map(spec.props.map((p) => [p.name, p]));
  const info: Record<string, ArgInfo> = {};
  for (const [k, raw] of Object.entries(args)) info[k] = normalize(raw);

  for (const [k, a] of Object.entries(info)) {
    const p = byName.get(k);
    if (!p) {
      const hint = suggest(k, [...byName.keys()]);
      issues.push({ code: 'WV3006', severity: 'error', prop: k, message: `unknown property \`${k}\` on \`${name}\``, ...(hint ? { hint: `did you mean \`${hint}\`?` } : {}) });
      continue;
    }
    checkOne(spec, p, a, issues, resolved);
  }

  for (const p of spec.props) {
    if (p.required && !(p.name in info) && !(spec.a11y.requiredProps ?? []).includes(p.name)) {
      issues.push({ code: 'WV3007', severity: 'error', prop: p.name, message: `missing required property \`${p.name}\` on \`${name}\`` });
    }
  }

  // Accessibility-required props (with optional exemption).
  const exempt = spec.a11y.unless ? info[spec.a11y.unless.prop]?.literal === spec.a11y.unless.equals : false;
  for (const r of spec.a11y.requiredProps ?? []) {
    if (exempt) continue;
    const a = info[r];
    if (!a) {
      issues.push({
        code: spec.a11y.code ?? 'WV4102',
        severity: 'error',
        prop: r,
        message: `\`${name}\` requires \`${r}\`${spec.a11y.unless ? ` unless \`${spec.a11y.unless.prop}: ${String(spec.a11y.unless.equals)}\`` : ''}`,
      });
    } else if (r === 'alt' && a.literal === '') {
      issues.push({ code: 'WV4103', severity: 'warning', prop: r, message: `empty \`alt\` on \`${name}\`; use \`decorative: true\` for decorative media` });
    }
  }

  // Component-specific static rules.
  if (name === 'Video' && info.autoplay?.literal === true && info.muted?.literal !== true) {
    issues.push({ code: 'WV4105', severity: 'error', prop: 'autoplay', message: 'autoplaying `Video` must set `muted: true`' });
  }
  if (name === 'Link') {
    const n = (info.href ? 1 : 0) + (info.page ? 1 : 0);
    if (n > 1) issues.push({ code: 'WV3005', severity: 'error', prop: 'href', message: '`Link` takes either `href` or `page`, not both' });
  }
  if (name === 'ShareButton' && info.target?.ident === 'url' && !info.url) {
    issues.push({ code: 'WV3007', severity: 'error', prop: 'url', message: '`ShareButton(target: url)` requires `url`' });
  }

  return { ok: !issues.some((i) => i.severity === 'error'), issues, resolved };
}

function checkOne(spec: ComponentSpec, p: PropSpec, a: ArgInfo, issues: PropIssue[], resolved: CheckResult['resolved']): void {
  const target = typeOf(p.type);
  if (a.bind) {
    resolved[p.name] = 'bind';
    if (!p.bindable) {
      issues.push({ code: 'WV3033', severity: 'error', prop: p.name, message: `\`${spec.name}.${p.name}\` does not support \`bind\`` });
      return;
    }
    // A binding is two-way: the state type must equal the prop type (both directions assignable).
    const s = typeOf(a.type);
    if (!isAssignable(s, target) || !isAssignable(target, s)) {
      issues.push({ code: 'WV3033', severity: 'error', prop: p.name, message: `\`bind\` target of type \`${a.type}\` does not match \`${p.name}: ${p.type}\`` });
    }
    return;
  }
  const members = literalMembers(target);
  if (a.ident !== undefined) {
    if (members.includes(a.ident)) {
      resolved[p.name] = 'enum';
      return;
    }
    issues.push({
      code: members.length ? 'WV3008' : 'WV3001',
      severity: 'error',
      prop: p.name,
      message: members.length
        ? `invalid value \`${a.ident}\` for \`${p.name}\`; expected one of ${members.map((m) => `\`${m}\``).join(', ')}`
        : `unknown name \`${a.ident}\``,
    });
    return;
  }
  resolved[p.name] = 'expr';
  const srcType = a.token ? TOKEN_TYPES[a.token] : a.type;
  let s: TypeNode;
  try {
    s = typeOf(srcType);
  } catch {
    s = { kind: 'name', name: 'unknown' };
  }
  // A string literal whose value is an enum member is accepted (`align: "center"`), as is a valid URL literal for url props.
  let ok = isAssignable(s, target);
  if (!ok && typeof a.literal === 'string') {
    if (members.includes(a.literal)) ok = true;
    else if (containsName(target, 'url') && isAllowedUrl(a.literal)) ok = true;
  }
  if (!ok) {
    issues.push({ code: 'WV3005', severity: 'error', prop: p.name, message: `type mismatch for \`${p.name}\`: expected \`${p.type}\`, found \`${srcType}\`` });
    return;
  }
  if (p.range && typeof a.literal === 'number' && (a.literal < p.range[0] || a.literal > p.range[1])) {
    issues.push({ code: 'WV3042', severity: 'error', prop: p.name, message: `value ${a.literal} out of range [${p.range[0]}, ${p.range[1]}] for \`${p.name}\`` });
  }
  if (a.token && p.token && a.token !== p.token && TOKEN_TYPES[a.token] === TOKEN_TYPES[p.token]) {
    issues.push({ code: 'WV3043', severity: 'warning', prop: p.name, message: `\`${p.name}\` usually takes \`$${p.token}.*\` tokens, found \`$${a.token}.*\`` });
  }
}

function containsName(t: TypeNode, n: string): boolean {
  if (t.kind === 'name') return t.name === n;
  if (t.kind === 'optional') return containsName(t.inner, n);
  if (t.kind === 'union') return t.members.some((m) => containsName(m, n));
  return false;
}

/** Check `on <event>:` handler names of a system component. */
export function checkEvents(name: string, events: string[]): PropIssue[] {
  const spec = getComponent(name);
  if (!spec) return unknownComponent(name).issues;
  const known = spec.events.map((e) => e.name);
  return events
    .filter((e) => !known.includes(e))
    .map((e) => {
      const hint = suggest(e, known);
      return { code: 'WV3011', severity: 'error' as const, message: `unknown event \`${e}\` on \`${name}\``, ...(hint ? { hint: `did you mean \`${hint}\`?` } : {}) };
    });
}

/** Static description of an element's children for checkChildren. */
export interface ChildrenInfo {
  /** System component names of element children (user components: pass their root system component or omit). */
  elements: string[];
  /** True when there is at least one text child (string, interpolation or printable expression). */
  text: boolean;
  /** Named slot fills (`fill name { … }`). */
  slots?: Record<string, { elements: string[]; text: boolean }>;
}

function checkAgainst(spec: ChildrenSpec, owner: string, where: string, c: { elements: string[]; text: boolean }, out: PropIssue[]): void {
  if (spec === 'any') return;
  if (spec === 'none') {
    if (c.elements.length || c.text) out.push({ code: 'WV3026', severity: 'error', message: `\`${owner}\` does not accept ${where}` });
    return;
  }
  if (spec === 'text') {
    if (c.elements.length) out.push({ code: 'WV3026', severity: 'error', message: `\`${owner}\` accepts only text ${where}, found \`${c.elements[0]}\`` });
    return;
  }
  if (c.text) out.push({ code: 'WV3026', severity: 'error', message: `\`${owner}\` does not accept text ${where}` });
  for (const e of c.elements) {
    if (!spec.only.includes(e)) out.push({ code: 'WV3026', severity: 'error', message: `\`${e}\` is not allowed in \`${owner}\` ${where}; expected ${spec.only.map((x) => `\`${x}\``).join(', ')}` });
  }
}

/** Check children and slot fills of a system component instance. */
export function checkChildren(name: string, children: ChildrenInfo): PropIssue[] {
  const spec = getComponent(name);
  if (!spec) return unknownComponent(name).issues;
  const out: PropIssue[] = [];
  checkAgainst(spec.children, name, 'children', children, out);
  for (const [slot, c] of Object.entries(children.slots ?? {})) {
    const s = spec.slots?.find((x) => x.name === slot);
    if (!s) {
      out.push({ code: 'WV3025', severity: 'error', message: `\`${name}\` has no slot \`${slot}\`` });
      continue;
    }
    checkAgainst(s.children, name, `in slot \`${slot}\``, c, out);
  }
  return out;
}
