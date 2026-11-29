/**
 * Runtime-side validation of platform action arguments (runtime.md §7.2 R-7.3, limits §7.3).
 * The host and the server re-validate everything; this check keeps malformed calls from ever reaching the host.
 */
import { PLATFORM_ACTIONS, REACTION_KINDS, type PlatformActionName } from '@webster/wir';
import { codePointLength, isRecord, type Value } from './values.js';

const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
const idRe = (prefix: string): RegExp => new RegExp(`^${prefix}${ULID}$`);
const RE = {
  usr: idRe('usr_'),
  col: idRe('col_'),
  cmt: idRe('cmt_'),
  prd: idRe('prd_'),
  svc: idRe('svc_'),
  sit: idRe('sit_'),
  sto: idRe('sto_'),
  pag: idRe('pag_'),
  slug: /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/,
  handle: /^[A-Za-z0-9_.]{1,30}$/,
  variant: /^[A-Za-z0-9_-]{1,64}$/,
  form: /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/,
  rfc3339: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/,
};

type Check = (v: Value) => string | null;
const optional = (c: Check): { c: Check; required: false } => ({ c, required: false });
const required = (c: Check): { c: Check; required: true } => ({ c, required: true });

const id = (re: RegExp, what: string): Check => (v) => (typeof v === 'string' && re.test(v) ? null : `${what} must be a valid id`);
const target: Check = (v) => (v === 'site' || v === 'page' ? null : 'target must be site or page');
const bool: Check = (v) => (typeof v === 'boolean' ? null : 'must be a bool');
const text = (max: number, min = 0, trim = false): Check => (v) => {
  if (typeof v !== 'string') return 'must be a string';
  const n = codePointLength(trim ? v.trim() : v);
  return n < min || n > max ? `length must be ${min}..${max}` : null;
};

const SCHEMAS: Record<PlatformActionName, Record<string, { c: Check; required: boolean }>> = {
  'webster.follow': { userId: optional(id(RE.usr, 'userId')) },
  'webster.unfollow': { userId: optional(id(RE.usr, 'userId')) },
  'webster.friend.request': { userId: optional(id(RE.usr, 'userId')), message: optional(text(200)) },
  'webster.react': {
    kind: required((v) => (typeof v === 'string' && (REACTION_KINDS as readonly string[]).includes(v) ? null : 'unknown reaction kind')),
    target: optional(target),
  },
  'webster.bookmark': { target: optional(target), value: optional(bool) },
  'webster.collection.add': { collectionId: optional(id(RE.col, 'collectionId')), target: optional(target) },
  'webster.comment.open': { target: optional(target), commentId: optional(id(RE.cmt, 'commentId')) },
  'webster.guestbook.open': {},
  'webster.guestbook.sign': { message: required(text(500, 1, true)), private: optional(bool) },
  'webster.dm.open': { userId: optional(id(RE.usr, 'userId')), draft: optional(text(1000)) },
  'webster.form.submit': {
    formId: required((v) => (typeof v === 'string' && RE.form.test(v) ? null : 'formId is malformed')),
    fields: required((v) => {
      if (!isRecord(v)) return 'fields must be a map';
      const entries = Object.entries(v);
      if (entries.length > 50) return 'at most 50 fields';
      for (const [k, x] of entries) {
        if (!RE.form.test(k)) return 'field name is malformed';
        if (typeof x === 'string') {
          if (codePointLength(x) > 5000) return 'field value longer than 5000 chars';
        } else if (typeof x === 'number') {
          if (!Number.isFinite(x)) return 'field value must be finite';
        } else if (typeof x !== 'boolean') return 'field values must be string, number or bool';
      }
      return null;
    }),
  },
  'webster.cart.add': {
    productId: required(id(RE.prd, 'productId')),
    quantity: optional((v) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 99 ? null : 'quantity must be an int 1..99')),
    variantId: optional((v) => (typeof v === 'string' && RE.variant.test(v) ? null : 'variantId is malformed')),
  },
  'webster.checkout': {},
  'webster.booking.request': {
    serviceId: required(id(RE.svc, 'serviceId')),
    slot: optional((v) => (typeof v === 'string' && RE.rfc3339.test(v) ? null : 'slot must be an RFC 3339 date-time')),
    note: optional(text(500)),
  },
  'webster.site.open': {
    siteId: required(id(RE.sit, 'siteId')),
    pageId: optional((v) => (typeof v === 'string' && (RE.pag.test(v) || RE.slug.test(v)) ? null : 'pageId must be a pag_ id or slug')),
  },
  'webster.profile.open': {
    userId: optional(id(RE.usr, 'userId')),
    handle: optional((v) => (typeof v === 'string' && RE.handle.test(v.replace(/^@/, '')) ? null : 'handle is malformed')),
  },
  'webster.story.open': { storyId: optional(id(RE.sto, 'storyId')), userId: optional(id(RE.usr, 'userId')) },
};

export type ArgsCheck = { ok: true; args: Record<string, Value> } | { ok: false; reason: string };

/**
 * Validate an evaluated argument record. `none` values count as omitted. `forms` is `manifest.forms` (or the WIR's
 * declared forms in Preview); a `formId` outside it is `invalid_args` (runtime.md §7.3).
 */
export function validateActionArgs(action: string, raw: Record<string, Value>, forms: ReadonlySet<string>): ArgsCheck {
  if (!(PLATFORM_ACTIONS as readonly string[]).includes(action)) return { ok: false, reason: 'unknown action' };
  const schema = SCHEMAS[action as PlatformActionName]!;
  const args: Record<string, Value> = {};
  for (const [k, v] of Object.entries(raw)) if (v !== null) args[k] = v;
  for (const k of Object.keys(args)) if (!(k in schema)) return { ok: false, reason: `unknown argument ${k}` };
  for (const [k, s] of Object.entries(schema)) {
    if (!(k in args)) {
      if (s.required) return { ok: false, reason: `missing argument ${k}` };
      continue;
    }
    const err = s.c(args[k]!);
    if (err) return { ok: false, reason: `${k}: ${err}` };
  }
  if (action === 'webster.profile.open' && args.userId !== undefined && args.handle !== undefined) {
    return { ok: false, reason: 'give exactly one of userId and handle' };
  }
  if (action === 'webster.form.submit' && !forms.has(args.formId as string)) return { ok: false, reason: 'formId is not declared in the build' };
  return { ok: true, args };
}
