/**
 * Platform actions as seen by the type checker (language.md §7.4, `PLATFORM_ACTIONS` / `PlatformActionArgs` /
 * `PlatformActionData` in `@webster/wir` host.ts).
 */
import { PLATFORM_ACTIONS, REACTION_KINDS, type PlatformActionName } from '@webster/wir';
import { T_BOOL, T_INT, T_STRING, lit, map, opt, record, union, type Type } from './types.js';

export interface ActionArgSpec {
  type: Type;
  required: boolean;
  /** Id prefix the constant value must carry (`prd_` + 26-char ULID …). */
  idPrefix?: string;
  /** Length limits (code points) for constant strings. */
  minLen?: number;
  maxLen?: number;
  /** Integer range for constants. */
  range?: [number, number];
  /** `pageId`: a `pag_` id or a slug. */
  pageRef?: boolean;
  /** RFC 3339 date-time. */
  dateTime?: boolean;
}

export interface ActionSpec {
  args: Record<string, ActionArgSpec>;
  /** Type of `$result.data` (undefined = `none`). */
  data?: Type;
  commerce?: boolean;
}

const TARGET = union([lit('site'), lit('page')]);
const s = (o: Partial<ActionArgSpec> = {}): ActionArgSpec => ({ type: opt(T_STRING), required: false, ...o });
const r = (type: Type, o: Partial<ActionArgSpec> = {}): ActionArgSpec => ({ type, required: true, ...o });

export const PLATFORM_ACTION_SPECS: Record<PlatformActionName, ActionSpec> = {
  'webster.follow': { args: { userId: s({ idPrefix: 'usr_' }) }, data: record({ following: T_BOOL }) },
  'webster.unfollow': { args: { userId: s({ idPrefix: 'usr_' }) }, data: record({ following: T_BOOL }) },
  'webster.friend.request': {
    args: { userId: s({ idPrefix: 'usr_' }), message: s({ maxLen: 200 }) },
    data: record({ status: union([lit('pending'), lit('friends')]) }),
  },
  'webster.react': {
    args: { kind: r(union(REACTION_KINDS.map(lit))), target: s({ type: opt(TARGET) }) },
    data: record({ kind: T_STRING, active: T_BOOL }),
  },
  'webster.bookmark': { args: { target: s({ type: opt(TARGET) }), value: s({ type: opt(T_BOOL) }) }, data: record({ bookmarked: T_BOOL }) },
  'webster.collection.add': { args: { collectionId: s({ idPrefix: 'col_' }), target: s({ type: opt(TARGET) }) }, data: record({ collectionId: T_STRING }) },
  'webster.comment.open': { args: { target: s({ type: opt(TARGET) }), commentId: s({ idPrefix: 'cmt_' }) } },
  'webster.guestbook.open': { args: {} },
  'webster.guestbook.sign': { args: { message: r(T_STRING, { minLen: 1, maxLen: 500 }), private: s({ type: opt(T_BOOL) }) }, data: record({ entryId: T_STRING }) },
  'webster.dm.open': { args: { userId: s({ idPrefix: 'usr_' }), draft: s({ maxLen: 1000 }) } },
  'webster.form.submit': { args: { formId: r(T_STRING), fields: r(map(T_STRING)) }, data: record({ accepted: T_BOOL }) },
  'webster.cart.add': {
    args: { productId: r(T_STRING, { idPrefix: 'prd_' }), quantity: s({ type: opt(T_INT), range: [1, 99] }), variantId: s() },
    data: record({ quantity: T_INT, itemCount: T_INT }),
    commerce: true,
  },
  'webster.checkout': { args: {}, data: record({ status: union([lit('completed'), lit('pending')]) }), commerce: true },
  'webster.booking.request': {
    args: { serviceId: r(T_STRING, { idPrefix: 'svc_' }), slot: s({ dateTime: true }), note: s({ maxLen: 500 }) },
    data: record({ status: T_STRING }),
    commerce: true,
  },
  'webster.site.open': { args: { siteId: r(T_STRING, { idPrefix: 'sit_' }), pageId: s({ pageRef: true }) } },
  'webster.profile.open': { args: { userId: s({ idPrefix: 'usr_' }), handle: s() } },
  'webster.story.open': { args: { storyId: s({ idPrefix: 'sto_' }), userId: s({ idPrefix: 'usr_' }) } },
};

export function isPlatformAction(name: string): name is PlatformActionName {
  return (PLATFORM_ACTIONS as readonly string[]).includes(name);
}

export const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Validate a constant argument value; returns a reason or undefined. */
export function checkConstActionArg(spec: ActionArgSpec, v: string | number | boolean): string | undefined {
  if (typeof v === 'string') {
    if (spec.idPrefix && !(v.startsWith(spec.idPrefix) && ULID_RE.test(v.slice(spec.idPrefix.length)))) {
      return `expected an id of the form \`${spec.idPrefix}<26-character ULID>\``;
    }
    if (spec.pageRef && !(v.startsWith('pag_') ? ULID_RE.test(v.slice(4)) : SLUG_RE.test(v))) return 'expected a `pag_` id or a page slug';
    if (spec.dateTime && !RFC3339_RE.test(v)) return 'expected an RFC 3339 date-time';
    const n = [...v].length;
    if (spec.minLen !== undefined && n < spec.minLen) return `must be at least ${spec.minLen} character(s)`;
    if (spec.maxLen !== undefined && n > spec.maxLen) return `must be at most ${spec.maxLen} characters`;
  }
  if (typeof v === 'number' && spec.range && (v < spec.range[0] || v > spec.range[1] || !Number.isInteger(v))) {
    return `must be an integer in [${spec.range[0]}, ${spec.range[1]}]`;
  }
  return undefined;
}
