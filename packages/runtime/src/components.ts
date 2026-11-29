/**
 * System component metadata derived from `@webster/components` (the registry is the single source of truth):
 * parsed prop types, parsed defaults, value conformance (R-10.2), bindable props and their change events, and the
 * component default actions (ADR-0001 §7 open question 3, ADR-0402).
 */
import { COMPONENTS, parseType, type ComponentSpec, type PropSpec, type TypeNode } from '@webster/components';
import { isAsset, isColor, isDuration, isLength, isList, isRecord, isTagged, length, type Value } from './values.js';

export interface PropMeta {
  readonly spec: PropSpec;
  readonly type: TypeNode;
  /** Parsed default (`undefined` when the prop has no default; `null` = none). */
  readonly default: Value | undefined;
}

export interface ComponentMeta {
  readonly spec: ComponentSpec;
  readonly props: ReadonlyMap<string, PropMeta>;
  readonly events: ReadonlySet<string>;
  readonly slots: ReadonlySet<string>;
}

/** Parse a registry default (Webster View source text) into a value. */
export function parseDefault(src: string): Value {
  const s = src.trim();
  if (s === 'none') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s.startsWith('"')) return JSON.parse(s) as string;
  if (s.startsWith('[')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTop(inner).map(parseDefault);
  }
  const m = /^(-?\d+(?:\.\d+)?)(px|%|vw|vh|svh|fr|em|ms|s|deg)?$/.exec(s);
  if (m) {
    const n = Number(m[1]);
    switch (m[2]) {
      case undefined:
        return n;
      case 'ms':
        return { $t: 'duration', ms: n };
      case 's':
        return { $t: 'duration', ms: Math.round(n * 1000) };
      case 'deg':
        return { $t: 'angle', deg: n };
      default:
        return length(n, m[2] as 'px');
    }
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) return s; // enum literal
  throw new Error(`unparseable default ${JSON.stringify(src)}`);
}

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inStr = false;
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) {
      cur += ch;
      if (ch === '\\') cur += s[++i] ?? '';
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    if (ch === '[' || ch === '{') depth++;
    if (ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Does a runtime value conform to a registry type (language.md §8 shapes)? */
export function conforms(v: Value, t: TypeNode): boolean {
  switch (t.kind) {
    case 'optional':
      return v === null || conforms(v, t.inner);
    case 'union':
      return t.members.some((m) => conforms(v, m));
    case 'literal':
      return v === t.value;
    case 'generic':
      if (t.name === 'list') return isList(v) && v.every((x) => conforms(x, t.arg));
      return isRecord(v) && Object.values(v).every((x) => conforms(x, t.arg));
    case 'record':
      if (!isRecord(v)) return false;
      for (const [f, ft] of Object.entries(t.fields)) {
        const fv = Object.prototype.hasOwnProperty.call(v, f) ? v[f]! : null;
        if (!conforms(fv, ft)) return false;
      }
      return true;
    case 'name':
      switch (t.name) {
        case 'unknown':
          return true;
        case 'none':
          return v === null;
        case 'bool':
          return typeof v === 'boolean';
        case 'int':
          return typeof v === 'number' && Number.isInteger(v);
        case 'float':
          return typeof v === 'number' && Number.isFinite(v);
        case 'string':
        case 'url':
          return typeof v === 'string';
        case 'color':
          return isColor(v) && /^#[0-9A-F]{8}$/.test(v.hex);
        case 'length':
          return isLength(v) && Number.isFinite(v.value);
        case 'duration':
          return isDuration(v) && Number.isFinite(v.ms);
        case 'angle':
          return isTagged(v) && v.$t === 'angle';
        case 'image':
        case 'video':
        case 'audio':
          return isAsset(v) && v.kind === t.name;
        case 'asset':
          return isAsset(v);
        case 'shadow':
          return isList(v) && v.every((l) => isRecord(l) && isLength(l.x) && isLength(l.y) && isLength(l.blur) && isColor(l.color));
        case 'textstyle':
          return isRecord(v) && isLength(v.size) && (isList(v.family) || typeof v.family === 'string');
        case 'Element':
          return false;
        default:
          return false;
      }
  }
}

function buildMeta(spec: ComponentSpec): ComponentMeta {
  const props = new Map<string, PropMeta>();
  for (const p of spec.props) {
    props.set(p.name, { spec: p, type: parseType(p.type), default: p.default !== undefined ? parseDefault(p.default) : undefined });
  }
  return {
    spec,
    props,
    events: new Set(spec.events.map((e) => e.name)),
    slots: new Set((spec.slots ?? []).map((s) => s.name)),
  };
}

export const COMPONENT_META: ReadonlyMap<string, ComponentMeta> = new Map(COMPONENTS.map((c) => [c.name, buildMeta(c)]));
export const SYSTEM_COMPONENT_NAMES: readonly string[] = COMPONENTS.map((c) => c.name);

export function componentMeta(name: string): ComponentMeta | undefined {
  return COMPONENT_META.get(name);
}

/**
 * Bindable props and the event that reports a viewer change of them (components.md §1 item 5). `payload` names the
 * `$event` field carrying the new value; `const` events set a constant (Sheet open/close).
 */
export interface BindableMeta {
  prop: string;
  event: string;
  payload?: string;
  constValue?: boolean;
  /** Second event that writes the same prop (Sheet: close). */
  alt?: { event: string; constValue: boolean };
}
export const BINDABLE: Readonly<Record<string, BindableMeta>> = {
  Tag: { prop: 'selected', event: 'change', payload: 'value' },
  Tabs: { prop: 'selected', event: 'change', payload: 'index' },
  AccordionItem: { prop: 'open', event: 'toggle', payload: 'open' },
  Sheet: { prop: 'open', event: 'open', constValue: true, alt: { event: 'close', constValue: false } },
  TextField: { prop: 'value', event: 'change', payload: 'value' },
  TextArea: { prop: 'value', event: 'change', payload: 'value' },
  Toggle: { prop: 'value', event: 'change', payload: 'value' },
  Checkbox: { prop: 'value', event: 'change', payload: 'value' },
  Select: { prop: 'value', event: 'change', payload: 'value' },
  Slider: { prop: 'value', event: 'change', payload: 'value' },
};

/** Input components whose named values a Form collects (`$event.values`). */
export const FORM_FIELD_COMPONENTS: ReadonlySet<string> = new Set(['TextField', 'TextArea', 'Toggle', 'Checkbox', 'Select', 'Slider']);

/** Components with a default action on their primary event (components.md §1 item 6). */
export const DEFAULT_ACTIONS: Readonly<Record<string, { event: string; summary: string }>> = {
  FollowButton: { event: 'tap', summary: 'invoke webster.follow / webster.unfollow (userId: user), then raise change{following}' },
  ShareButton: { event: 'tap', summary: 'share <target> (url when target: url), then raise shared{completed}' },
  ReactionBar: { event: 'react', summary: 'invoke webster.react(kind, target), then raise react{kind, active}' },
  GuestbookWidget: { event: 'tap', summary: 'invoke webster.guestbook.open; sign: invoke webster.guestbook.sign then raise signed{entryId}' },
  CommentsWidget: { event: 'tap', summary: 'invoke webster.comment.open(target)' },
  StoryRing: { event: 'tap', summary: 'invoke webster.story.open(userId: user)' },
  NextHint: { event: 'tap', summary: 'navigate next' },
  Link: { event: 'tap', summary: 'open href (URL policy) or navigate page' },
  RichText: { event: 'link', summary: 'open the link URL (URL policy)' },
  SocialLinks: { event: 'open', summary: 'open the link URL (URL policy)' },
  Form: { event: 'submit', summary: 'invoke webster.form.submit(formId: id, fields: $event.values) and toast the result' },
  BuyButton: { event: 'tap', summary: 'invoke webster.cart.add(productId, quantity, variantId), then raise added{quantity, itemCount}' },
  BookingButton: { event: 'tap', summary: 'invoke webster.booking.request(serviceId, slot), then raise requested{status}' },
};
