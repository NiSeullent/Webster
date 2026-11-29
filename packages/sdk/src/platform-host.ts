/**
 * `createApiPlatformHost` — the API-backed implementation of `PlatformHost` (packages/wir/src/host.ts) shared by the
 * web and mobile apps. It implements runtime.md §7 exactly:
 *
 * - §7.1 obligations: argument re-validation (§7.3 limits), `gesture_required`, auth re-check at call time with the
 *   service-UI sign-in prompt (resume once), default targets (owner / `site`), `Idempotency-Key`, `via_site_id` /
 *   `via_build_id`, error mapping (`API_ERROR_TO_PLATFORM_ERROR`, R-7.6), client throttle (10 / 10 s).
 * - §7.4 modes: `feed`/`standalone` real effects, `preview` simulated in-memory fake, `embed` hand-off to a new tab.
 * - §7.5 URL policy for `openUrl` / `share(url)`.
 * - §7.6 the normative platform action → API mapping (17 actions).
 *
 * Everything that draws UI is a callback (`PlatformHostUi`), so web and mobile plug their own service UI.
 */
import {
  API_ERROR_TO_PLATFORM_ERROR,
  AUTH_REQUIRED_PLATFORM_ACTIONS,
  PLATFORM_ERROR_CODES,
  REACTION_KINDS,
  type AssetUrlOptions,
  type AssetValue,
  type HostChange,
  type InvokeContext,
  type OpenUrlOptions,
  type PageTarget,
  type PlatformActionArgs,
  type PlatformActionData,
  type PlatformActionName,
  type PlatformErrorCode,
  type PlatformHost,
  type PlatformResult,
  type RuntimeDiagnostic,
  type ShareOptions,
  type ShareTarget,
  type SiteContext,
  type ToastOptions,
  type ToastTone,
  type Unsubscribe,
  type Viewer,
} from '@webster/wir';
import type { Schema, WebsterClient } from './client.js';
import { isApiError, isNetworkError } from './errors.js';

export type PublicSite = Schema<'PublicSite'>;
export type EngageTargetType = Schema<'EngageTargetType'>;

/** In-app destinations the host asks the app to navigate to. */
export type NavigationTarget =
  | { kind: 'site'; siteId: string; pageSlug?: string; site?: PublicSite }
  | { kind: 'profile'; userId: string; handle?: string; profile?: Schema<'UserProfile'> }
  | { kind: 'story'; storyId: string; story?: Schema<'Story'> }
  /** Any other WEBSTER path (`/explore`, `/c/<code>` …). */
  | { kind: 'path'; path: string };

export interface ExternalUrlInfo {
  /** Normalised absolute URL (WHATWG serialisation). */
  url: string;
  scheme: string;
  /** ASCII host (punycode for IDNs), '' for mailto:/tel:. */
  host: string;
  /** Registrable domain shown prominently by the interstitial (heuristic eTLD+1). */
  registrableDomain: string;
  /** True for `http:` ("not secure"). */
  insecure: boolean;
}

export interface CommentSheetRequest {
  target_type: EngageTargetType;
  target_id: string;
  /** First page loaded by the host through `listComments`. */
  firstPage: Schema<'CommentPage'>;
  /** Highlighted comment (`getComment` when it is not on the first page). */
  highlight: Schema<'Comment'> | null;
  site: SiteContext;
}

export interface GuestbookSheetRequest {
  guestbook: Schema<'Guestbook'>;
  firstPage: Schema<'GuestbookEntryPage'>;
  site: SiteContext;
}

export interface DmComposerRequest {
  userId: string;
  draft: string;
  /** Sends the first message (only when the viewer presses send): `createConversation` `{ kind: direct }`. */
  send(body: string): Promise<Schema<'Conversation'>>;
}

export interface CollectionPickerRequest {
  target_type: EngageTargetType;
  target_id: string;
}

export interface BookingConfirmRequest {
  serviceId: string;
  /** Preselected slot (RFC 3339) or undefined: the UI shows its slot picker (`getServiceAvailability`). */
  slot?: string;
  note?: string;
}

export interface CheckoutSheetRequest {
  businessId: string;
  siteId: string;
}

/** UI hooks the app supplies. All of them render service UI (design.md D-2.3). */
export interface PlatformHostUi {
  /** Service-UI sign-in sheet. Resolve true when the viewer is now signed in. */
  requestSignIn(action: PlatformActionName): Promise<boolean>;
  /** Native share sheet / Web Share API / fallback sheet with "Copy link". Resolve false on dismiss. */
  share(payload: { url: string; title?: string; text?: string }): Promise<boolean>;
  /** Plain-text clipboard write. */
  copyText(text: string): Promise<void>;
  /** Service-UI toast inside the canvas bounds, attributed to the site owner. */
  showToast(toast: { message: string; tone: ToastTone; durationMs: number; site: SiteContext }): void;
  /** Link-safety interstitial ("계속 / Continue", "취소 / Cancel"). Resolve true to continue. */
  confirmExternalUrl(info: ExternalUrlInfo): Promise<boolean>;
  /** Opens an external URL (`noopener,noreferrer` / in-app browser without app cookies). */
  openExternal(url: string): void | Promise<void>;
  /** In-app navigation (service routes, other sites, profiles, stories). */
  navigate(target: NavigationTarget): void | Promise<void>;
  /** Embed hand-off: open the URL in a new tab (runtime.md §7.4). */
  openHandoff(url: string): void | Promise<void>;
  openCommentSheet(req: CommentSheetRequest): void | Promise<void>;
  openGuestbookSheet(req: GuestbookSheetRequest): void | Promise<void>;
  openDmComposer(req: DmComposerRequest): void | Promise<void>;
  /** Collection picker (`listMyCollections`, optionally `createCollection`). Resolve the col_ id, or null when dismissed. */
  pickCollection(req: CollectionPickerRequest): Promise<string | null>;
  /** Booking confirmation sheet (+ slot picker when `slot` is missing). Resolve null when cancelled. */
  confirmBooking(req: BookingConfirmRequest): Promise<{ slot?: string; note?: string } | null>;
  /** Host-owned checkout sheet. Resolve the extra checkout fields, or null when cancelled. */
  confirmCheckout(req: CheckoutSheetRequest): Promise<{ shipping?: Schema<'ShippingInfo'>; buyer_note?: string } | null>;
  /** `payment.next_action = redirect`: the host opens the provider page (returns to `return_url`). */
  handlePaymentRedirect?(url: string, result: Schema<'CheckoutResult'>): void | Promise<void>;
  /** Preview Mode: Studio chrome shows "Simulated: <action>" with the args. */
  onSimulated?(action: PlatformActionName, args: unknown, data: unknown): void;
}

export interface PlatformHostMessages {
  /** Localized message for an error code. Default: the server message, else an English fallback. */
  error?(code: string, serverMessage: string | undefined): string;
  copied?: string;
}

export interface ApiPlatformHostOptions {
  /** SDK client authenticated as the viewer (cookie on web, bearer on mobile). */
  api: WebsterClient;
  ui: PlatformHostUi;
  /** Snapshot of the current site context (siteId, pageId (PageKey), buildId, ownerId, mode …). */
  getSiteContext(): SiteContext;
  getViewer(): Viewer;
  /** The `getPublicSite` response of the current site, if loaded (needed for page targets, guestbook, business). */
  getPublicSite(): PublicSite | null | undefined;
  /**
   * Re-checks authentication at call time (runtime.md §7.1 (c)). Defaults to `getViewer().authenticated`.
   * Never cache this at load time.
   */
  isAuthenticated?(): boolean | Promise<boolean>;
  /** Primary WEBSTER origin, e.g. `https://webster.app` (share URLs, `webster:` URLs, hand-off). */
  primaryOrigin: string;
  /** Additional origins treated as WEBSTER (in-app routing, `external: false`). */
  websterOrigins?: string[];
  /** Media origin for `assetUrl` (default: `api.config.baseUrl`, else primaryOrigin). */
  mediaOrigin?: string;
  /** Preview Mode asset resolver for `preview:<path>` refs. */
  previewAssetUrl?(ref: string, options?: AssetUrlOptions): string;
  /** Viewport engine bridge for `navigatePage`. */
  navigatePage?(target: PageTarget): Promise<PlatformResult<{ pageId: string; pageIndex: number }>>;
  /** Diagnostics sink (never shown to viewers in production). */
  reportDiagnostic?(d: RuntimeDiagnostic): void;
  /** Change feed pass-through. */
  subscribe?(listener: (change: HostChange) => void): Unsubscribe;
  /** Return URL after a checkout redirect. Default `<primaryOrigin>/s/<siteId>`. */
  checkoutReturnUrl?(site: SiteContext): string;
  messages?: PlatformHostMessages;
  now?(): number;
}

const ID_RE = /^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$/;
const FORM_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const HANDLE_RE = /^[a-z0-9_.]{1,30}$/i;
const RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const ALLOWED_SCHEMES = new Set(['https:', 'http:', 'mailto:', 'tel:', 'webster:']);

/** Actions that embed mode hands off to a new tab, besides the auth-required ones (runtime.md §7.4). */
const EMBED_HANDOFF_EXTRA: readonly PlatformActionName[] = ['webster.comment.open', 'webster.guestbook.open', 'webster.checkout', 'webster.booking.request'];

const FALLBACK_MESSAGES: Record<string, string> = {
  unauthenticated: 'Sign in to continue.',
  forbidden: 'You can’t do that here.',
  not_found: 'This isn’t available.',
  invalid_args: 'Something is wrong with this request.',
  gesture_required: 'This needs a tap.',
  rate_limited: 'Too many requests. Try again in a moment.',
  cancelled: 'Cancelled.',
  conflict: 'That has already happened.',
  blocked: 'This link is blocked.',
  not_supported: 'Not available here.',
  handoff: 'Continued in WEBSTER.',
  network: 'Network error. Check your connection.',
  unavailable: 'This service is temporarily unavailable.',
  internal: 'Something went wrong.',
};

type Fail = { ok: false; code: string; message: string; retryAfterMs?: number };

function idOk(v: unknown, prefix: string): v is string {
  return typeof v === 'string' && v.startsWith(prefix) && ID_RE.test(v);
}

function onlyKeys(args: unknown, allowed: readonly string[]): args is Record<string, unknown> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return false;
  return Object.keys(args).every((k) => allowed.includes(k));
}

/** Host-side re-validation of an argument record (runtime.md §7.2/§7.3). Returns an error string or null. */
export function validatePlatformArgs(action: PlatformActionName, args: unknown): string | null {
  const a = args as Record<string, unknown>;
  const target = (k = 'target') => a[k] === undefined || a[k] === 'site' || a[k] === 'page';
  const optId = (k: string, p: string) => a[k] === undefined || idOk(a[k], p);
  const optStr = (k: string, max: number) => a[k] === undefined || (typeof a[k] === 'string' && (a[k] as string).length <= max);
  switch (action) {
    case 'webster.follow':
    case 'webster.unfollow':
      return onlyKeys(args, ['userId']) && optId('userId', 'usr_') ? null : 'userId must be a usr_ id';
    case 'webster.friend.request':
      return onlyKeys(args, ['userId', 'message']) && optId('userId', 'usr_') && optStr('message', 200) ? null : 'invalid friend request';
    case 'webster.react':
      return onlyKeys(args, ['kind', 'target']) && (REACTION_KINDS as readonly unknown[]).includes(a.kind) && target() ? null : 'invalid reaction';
    case 'webster.bookmark':
      return onlyKeys(args, ['target', 'value']) && target() && (a.value === undefined || typeof a.value === 'boolean') ? null : 'invalid bookmark';
    case 'webster.collection.add':
      return onlyKeys(args, ['collectionId', 'target']) && optId('collectionId', 'col_') && target() ? null : 'invalid collection';
    case 'webster.comment.open':
      return onlyKeys(args, ['target', 'commentId']) && target() && optId('commentId', 'cmt_') ? null : 'invalid comment target';
    case 'webster.guestbook.open':
    case 'webster.checkout':
      return onlyKeys(args ?? {}, []) ? null : 'no arguments expected';
    case 'webster.guestbook.sign': {
      if (!onlyKeys(args, ['message', 'private'])) return 'invalid guestbook entry';
      const m = typeof a.message === 'string' ? a.message.trim() : '';
      if (m.length < 1 || m.length > 500) return 'message must be 1–500 characters';
      return a.private === undefined || typeof a.private === 'boolean' ? null : 'private must be a boolean';
    }
    case 'webster.dm.open':
      return onlyKeys(args, ['userId', 'draft']) && optId('userId', 'usr_') && optStr('draft', 1000) ? null : 'invalid DM target';
    case 'webster.form.submit': {
      if (!onlyKeys(args, ['formId', 'fields'])) return 'invalid form';
      if (typeof a.formId !== 'string' || !FORM_NAME_RE.test(a.formId)) return 'invalid formId';
      const f = a.fields;
      if (!f || typeof f !== 'object' || Array.isArray(f)) return 'fields must be a record';
      const entries = Object.entries(f as Record<string, unknown>);
      if (entries.length > 50) return 'at most 50 fields';
      for (const [k, v] of entries) {
        if (!FORM_NAME_RE.test(k)) return `invalid field name ${k}`;
        if (typeof v === 'string') {
          if (v.length > 5000) return `field ${k} is too long`;
        } else if (typeof v === 'number') {
          if (!Number.isFinite(v)) return `field ${k} must be finite`;
        } else if (typeof v !== 'boolean') return `field ${k} has an invalid type`;
      }
      return null;
    }
    case 'webster.cart.add': {
      if (!onlyKeys(args, ['productId', 'quantity', 'variantId'])) return 'invalid cart item';
      if (!idOk(a.productId, 'prd_')) return 'productId must be a prd_ id';
      if (a.quantity !== undefined && !(Number.isInteger(a.quantity) && (a.quantity as number) >= 1 && (a.quantity as number) <= 99)) return 'quantity must be 1–99';
      if (a.variantId !== undefined && !(typeof a.variantId === 'string' && ID_RE.test(a.variantId))) return 'invalid variantId';
      return null;
    }
    case 'webster.booking.request':
      if (!onlyKeys(args, ['serviceId', 'slot', 'note'])) return 'invalid booking';
      if (!idOk(a.serviceId, 'svc_')) return 'serviceId must be a svc_ id';
      if (a.slot !== undefined && !(typeof a.slot === 'string' && RFC3339_RE.test(a.slot))) return 'slot must be RFC 3339';
      return optStr('note', 500) ? null : 'note is too long';
    case 'webster.site.open':
      return onlyKeys(args, ['siteId', 'pageId']) &&
        idOk(a.siteId, 'sit_') &&
        (a.pageId === undefined || idOk(a.pageId, 'pag_') || (typeof a.pageId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(a.pageId)))
        ? null
        : 'invalid site target';
    case 'webster.profile.open':
      if (!onlyKeys(args, ['userId', 'handle'])) return 'invalid profile target';
      if (a.userId !== undefined && a.handle !== undefined) return 'exactly one of userId / handle';
      return optId('userId', 'usr_') && (a.handle === undefined || (typeof a.handle === 'string' && HANDLE_RE.test(a.handle.replace(/^@/, ''))))
        ? null
        : 'invalid profile target';
    case 'webster.story.open':
      return onlyKeys(args, ['storyId', 'userId']) && optId('storyId', 'sto_') && optId('userId', 'usr_') ? null : 'invalid story target';
    default:
      return 'unknown action';
  }
}

/** Maps a backend error code to a PlatformResult code (R-7.6). */
export function mapApiErrorCode(code: string, status?: number): string {
  if (status === 501) return 'unavailable';
  const collapsed = (API_ERROR_TO_PLATFORM_ERROR as Record<string, PlatformErrorCode>)[code];
  if (collapsed) return collapsed;
  return code; // PlatformErrorCodes 1:1, all other backend codes pass through (e.g. out_of_stock)
}

/** Heuristic registrable domain (eTLD+1) for the link interstitial. */
export function registrableDomain(host: string): string {
  if (!host || /^\[|^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
  const labels = host.replace(/\.$/, '').split('.');
  if (labels.length <= 2) return labels.join('.');
  const sld = labels[labels.length - 2]!;
  const twoLevel = /^(co|com|net|org|ac|go|or|ne|gov|edu|mil)$/.test(sld) && labels[labels.length - 1]!.length === 2;
  return labels.slice(twoLevel ? -3 : -2).join('.');
}

export type UrlCheck =
  | { ok: true; url: URL; webster: boolean }
  | { ok: false; reason: string };

/** A (serialised) pathname that a browser would read as protocol-relative. */
const LEADING_SLASHES = /^\/[/\\]/;

/** URL policy R-7.4/R-7.5. `webster:` paths resolve against the primary origin. */
export function checkUrl(raw: string, primaryOrigin: string, websterOrigins: readonly string[] = []): UrlCheck {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return { ok: false, reason: 'length' };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'unparseable' };
  }
  if (!ALLOWED_SCHEMES.has(u.protocol)) return { ok: false, reason: 'scheme' };
  if (u.protocol === 'webster:') {
    // `webster:` URLs are paths on the primary origin. `//host`, `/\host` (`\` is `/` in special URLs) or an
    // authority (`webster://host`) would resolve protocol-relative to another origin (A10 S2): refuse them.
    if (u.host !== '' || /^[/\\]{2}/.test(u.pathname.replace(/%5c/gi, '\\'))) return { ok: false, reason: 'unparseable' };
    const path = (u.pathname.startsWith('/') ? u.pathname : `/${u.pathname}`) + u.search + u.hash;
    const primary = new URL(primaryOrigin).origin;
    try {
      u = new URL(path, primary);
    } catch {
      return { ok: false, reason: 'unparseable' };
    }
    // A dot segment or backslash can still normalise to `//host` here (`webster:/.\\/host`): refuse it too.
    if (u.origin !== primary || LEADING_SLASHES.test(u.pathname)) return { ok: false, reason: 'unparseable' };
    return { ok: true, url: u, webster: true };
  }
  if (u.username || u.password) return { ok: false, reason: 'userinfo' };
  const origins = new Set([new URL(primaryOrigin).origin, ...websterOrigins.map((o) => new URL(o).origin)]);
  const webster = (u.protocol === 'https:' || u.protocol === 'http:') && origins.has(u.origin);
  // `https://<primary>//host` is on-site, but its pathname used as a relative link is protocol-relative: collapse it.
  if (webster && LEADING_SLASHES.test(u.pathname)) u.pathname = u.pathname.replace(/^[/\\]+/, '/');
  return { ok: true, url: u, webster };
}

/** Parses an internal WEBSTER path into a navigation target (R-7.5). */
export function routeWebsterPath(pathname: string, search = ''): NavigationTarget {
  let m = /^\/s\/(sit_[0-9A-HJKMNP-TV-Z]{26})(?:\/([a-z0-9][a-z0-9-]{0,63}))?\/?$/.exec(pathname);
  if (m) return m[2] ? { kind: 'site', siteId: m[1]!, pageSlug: m[2] } : { kind: 'site', siteId: m[1]! };
  m = /^\/st\/(sto_[0-9A-HJKMNP-TV-Z]{26})\/?$/.exec(pathname);
  if (m) return { kind: 'story', storyId: m[1]! };
  m = /^\/u\/(usr_[0-9A-HJKMNP-TV-Z]{26})\/?$/.exec(pathname);
  if (m) return { kind: 'profile', userId: m[1]! };
  return { kind: 'path', path: internalPath(pathname + search) };
}

const PATH_BASE = 'https://webster.invalid';

/**
 * A same-origin relative path that is safe to hand to a router or an `<a href>` (A10 S2, ADR-0831): it starts with
 * exactly one `/`. A path is resolved (dot segments, `\` → `/`) and only then checked, because `/.\/host`,
 * `/a/..//host` or `//host` would otherwise become protocol-relative (`//host`) and leave the origin. Anything that is
 * not a path (no leading `/`, control characters, unparseable) becomes `/`.
 */
export function internalPath(raw: string): string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.length > 2048 || /[\u0000-\u001f\u007f]/.test(raw)) return '/';
  let u: URL;
  try {
    u = new URL(raw.replace(/^[/\\]+/, '/'), PATH_BASE);
  } catch {
    return '/';
  }
  if (u.origin !== PATH_BASE) return '/';
  // dot-segment removal can re-create a leading `//` (`/.//host`): collapse it after resolution
  return u.pathname.replace(/^\/+/, '/') + u.search + u.hash;
}

/** The in-app path of a navigation target; `path` targets always go through `internalPath`. */
export function navigationPath(t: NavigationTarget): string {
  switch (t.kind) {
    case 'site':
      return `/s/${t.siteId}${t.pageSlug ? `/${t.pageSlug}` : ''}`;
    case 'profile':
      return `/u/${t.userId}`;
    case 'story':
      return `/st/${t.storyId}`;
    case 'path':
      return internalPath(t.path);
  }
}

const WID = '[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}';
/**
 * Public content routes a site may open in-app with `open` (R-7.5): other sites, stories and profiles (routed by
 * `routeWebsterPath`) plus public browse pages. Everything else on a WEBSTER origin — settings, Studio, messages,
 * auth, cart/orders, the link shim, the API — is refused (`blocked`), so site code cannot drive the viewer's app out
 * of the content surfaces (A10, ADR-0835). Query strings are kept only where the page reads them for content.
 */
const IN_APP_PATHS: ReadonlyArray<{ re: RegExp; query: boolean }> = [
  { re: /^\/feed\/?$/, query: true },
  { re: /^\/explore(?:\/(?:tags|categories)\/[A-Za-z0-9_\-%.]{1,128})?\/?$/, query: true },
  { re: /^\/h\/[A-Za-z0-9_.]{1,30}(?:\/[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)?\/?$/, query: false },
  { re: new RegExp(`^/u/usr_[0-9A-HJKMNP-TV-Z]{26}/(?:followers|following|friends|guestbook)/?$`), query: false },
  { re: new RegExp(`^/b/${WID}/?$`), query: false },
  { re: new RegExp(`^/marketplace/${WID}/?$`), query: false },
  { re: /^\/c\/[A-Za-z0-9_-]{1,64}\/?$/, query: false },
];

/** The in-app navigation target for a WEBSTER URL a site asked to open, or null when it is not a content route. */
export function inAppTarget(url: URL): NavigationTarget | null {
  const target = routeWebsterPath(url.pathname, url.search);
  if (target.kind !== 'path') return target;
  const route = IN_APP_PATHS.find((r) => r.re.test(url.pathname));
  if (!route) return null;
  return { kind: 'path', path: url.pathname + (route.query ? url.search : '') };
}

const ASSET_BUCKETS = [160, 240, 320, 480, 640, 750, 828, 1080, 1280, 1536, 2048];

class Throttle {
  private stamps: number[] = [];
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}
  take(): boolean {
    const t = this.now();
    this.stamps = this.stamps.filter((s) => t - s < this.windowMs);
    if (this.stamps.length >= this.max) return false;
    this.stamps.push(t);
    return true;
  }
  retryAfter(): number {
    const t = this.now();
    const oldest = this.stamps[0];
    return oldest === undefined ? 0 : Math.max(0, this.windowMs - (t - oldest));
  }
}

export interface ApiPlatformHost extends PlatformHost {
  /** Drops queued toasts and timers. */
  dispose(): void;
}

export function createApiPlatformHost(options: ApiPlatformHostOptions): ApiPlatformHost {
  const { api, ui } = options;
  const now = options.now ?? (() => Date.now());
  const throttle = new Throttle(10, 10_000, now);
  const primaryOrigin = new URL(options.primaryOrigin).origin;
  const websterOrigins = options.websterOrigins ?? [];
  const mediaOrigin = (options.mediaOrigin ?? (api.config.baseUrl || primaryOrigin)).replace(/\/+$/, '');
  const bookmarkState = new Map<string, boolean>();
  const toastQueue: Array<{ message: string; tone: ToastTone; durationMs: number; site: SiteContext }> = [];
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let lastToastAt = -Infinity;
  const preview = createPreviewFake();

  function msg(code: string, server?: string): string {
    return options.messages?.error?.(code, server) ?? server ?? FALLBACK_MESSAGES[code] ?? FALLBACK_MESSAGES.internal!;
  }
  function fail(code: string, server?: string, retryAfterMs?: number): Fail {
    const r: Fail = { ok: false, code, message: msg(code, server) };
    if (retryAfterMs !== undefined) r.retryAfterMs = retryAfterMs;
    return r;
  }
  function fromError(e: unknown): Fail {
    if (isApiError(e)) {
      const code = mapApiErrorCode(e.code, e.status);
      const known = (PLATFORM_ERROR_CODES as readonly string[]).includes(code);
      return fail(code, known && code !== e.code ? undefined : e.message, e.retryAfterMs);
    }
    if (isNetworkError(e)) return fail('network');
    return fail('internal');
  }

  async function authed(): Promise<boolean> {
    try {
      return options.isAuthenticated ? await options.isAuthenticated() : options.getViewer().authenticated;
    } catch {
      return false;
    }
  }

  function via(site: SiteContext): { via_site_id: string; via_build_id?: string } {
    return /^bld_/.test(site.buildId) ? { via_site_id: site.siteId, via_build_id: site.buildId } : { via_site_id: site.siteId };
  }

  /** Engagement target per §7.6 (story sites: `site` → story). */
  function engageTarget(target: 'site' | 'page' | undefined, site: SiteContext): { target_type: EngageTargetType; target_id: string } | null {
    if ((target ?? 'site') === 'site') {
      return site.storyId ? { target_type: 'story', target_id: site.storyId } : { target_type: 'site', target_id: site.siteId };
    }
    const page = options.getPublicSite()?.pages.find((p) => p.key === site.pageId);
    return page ? { target_type: 'page', target_id: page.id } : null;
  }

  function idem(): string {
    return uuid();
  }

  // ---- per-action implementations (real effects) -------------------------------------------------------------
  type Impl<A extends PlatformActionName> = (args: PlatformActionArgs[A], site: SiteContext, key: string) => Promise<PlatformResult<PlatformActionData[A]>>;
  const impl: { [A in PlatformActionName]: Impl<A> } = {
    async 'webster.follow'(args, site, key) {
      const r = await api.call('followUser', { path: { userId: args.userId ?? site.ownerId }, body: via(site), idempotencyKey: key });
      return { ok: true, data: { following: r.following } };
    },
    async 'webster.unfollow'(args, site, key) {
      const r = await api.call('unfollowUser', { path: { userId: args.userId ?? site.ownerId }, idempotencyKey: key });
      return { ok: true, data: { following: r.following } };
    },
    async 'webster.friend.request'(args, site, key) {
      const body: Schema<'FriendRequestCreate'> = { user_id: args.userId ?? site.ownerId, via_site_id: site.siteId };
      if (args.message !== undefined) body.message = args.message;
      const r = await api.call('sendFriendRequest', { body, idempotencyKey: key });
      return { ok: true, data: { status: r.status } };
    },
    async 'webster.react'(args, site, key) {
      const t = engageTarget(args.target, site);
      if (!t) return fail('not_found');
      const body: Schema<'ReactionRequest'> = { target_type: t.target_type, target_id: t.target_id, kind: args.kind, op: 'toggle' };
      if (/^bld_/.test(site.buildId)) body.build_id = site.buildId;
      const r = await api.call('react', { body, idempotencyKey: key });
      return { ok: true, data: { kind: r.kind, active: r.active } };
    },
    async 'webster.bookmark'(args, site, key) {
      const t = engageTarget(args.target, site);
      if (!t) return fail('not_found');
      const sk = `${t.target_type}:${t.target_id}`;
      let add = args.value;
      if (add === undefined) {
        const known = bookmarkState.get(sk) ?? (t.target_type !== 'page' ? options.getPublicSite()?.viewer?.bookmarked : undefined) ?? false;
        add = !known;
      }
      const init = { path: { targetType: t.target_type, targetId: t.target_id }, idempotencyKey: key };
      const r = add ? await api.call('addBookmark', init) : await api.call('removeBookmark', init);
      bookmarkState.set(sk, r.bookmarked);
      return { ok: true, data: { bookmarked: r.bookmarked } };
    },
    async 'webster.collection.add'(args, site, key) {
      const t = engageTarget(args.target, site);
      if (!t) return fail('not_found');
      let collectionId = args.collectionId ?? null;
      if (!collectionId) {
        collectionId = await ui.pickCollection({ ...t });
        if (!collectionId) return fail('cancelled');
        if (!idOk(collectionId, 'col_')) return fail('invalid_args');
      }
      await api.call('addCollectionItem', { path: { collectionId }, body: { target_type: t.target_type, target_id: t.target_id }, idempotencyKey: key });
      return { ok: true, data: { collectionId } };
    },
    async 'webster.comment.open'(args, site) {
      const t = engageTarget(args.target, site);
      if (!t) return fail('not_found');
      const firstPage = await api.call('listComments', { query: { target_type: t.target_type, target_id: t.target_id } });
      let highlight: Schema<'Comment'> | null = null;
      if (args.commentId) {
        highlight = firstPage.items.find((c) => c.id === args.commentId) ?? null;
        if (!highlight) {
          try {
            highlight = await api.call('getComment', { path: { commentId: args.commentId } });
          } catch {
            highlight = null; // a deleted / invisible comment just opens the sheet without highlight
          }
        }
      }
      await ui.openCommentSheet({ ...t, firstPage, highlight, site });
      return { ok: true };
    },
    async 'webster.guestbook.open'(_args, site) {
      const guestbook =
        site.kind === 'profile'
          ? await api.call('getUserGuestbook', { path: { userId: site.ownerId } })
          : await api.call('getSiteGuestbook', { path: { siteId: site.siteId } });
      const firstPage = await api.call('listGuestbookEntries', { path: { guestbookId: guestbook.id } });
      await ui.openGuestbookSheet({ guestbook, firstPage, site });
      return { ok: true };
    },
    async 'webster.guestbook.sign'(args, site, key) {
      const ps = options.getPublicSite();
      if (!ps?.guestbook_id) return fail('not_found');
      const body: Schema<'GuestbookSignRequest'> = { body: args.message.trim(), visibility: args.private ? 'private' : 'public', ...via(site) };
      const r = await api.call('signGuestbook', { path: { guestbookId: ps.guestbook_id }, body, idempotencyKey: key });
      return { ok: true, data: { entryId: r.id } };
    },
    async 'webster.dm.open'(args, site) {
      const userId = args.userId ?? site.ownerId;
      await ui.openDmComposer({
        userId,
        draft: args.draft ?? '',
        send: (text: string) =>
          api.call('createConversation', {
            body: { kind: 'direct', user_ids: [userId], message: { client_id: uuid().replace(/-/g, ''), kind: 'text', body: text } },
          }) as Promise<Schema<'Conversation'>>,
      });
      return { ok: true };
    },
    async 'webster.form.submit'(args, site, key) {
      if (!/^bld_/.test(site.buildId)) return fail('not_supported');
      const r = await api.call('submitForm', {
        path: { siteId: site.siteId, formId: args.formId },
        body: { build_id: site.buildId, fields: args.fields },
        idempotencyKey: key,
      });
      return { ok: true, data: { accepted: r.accepted } };
    },
    async 'webster.cart.add'(args, site, key) {
      const body: Schema<'CartAddRequest'> = { product_id: args.productId, quantity: args.quantity ?? 1, via_site_id: site.siteId };
      if (args.variantId) body.variant_id = args.variantId;
      const r = await api.call('addCartItem', { body, idempotencyKey: key });
      return { ok: true, data: { quantity: r.quantity, itemCount: r.item_count } };
    },
    async 'webster.checkout'(_args, site, key) {
      const businessId = options.getPublicSite()?.business_id;
      if (!businessId) return fail('not_found');
      const extra = await ui.confirmCheckout({ businessId, siteId: site.siteId });
      if (!extra) return fail('cancelled');
      const body: Schema<'CheckoutRequest'> = {
        business_id: businessId,
        via_site_id: site.siteId,
        return_url: options.checkoutReturnUrl?.(site) ?? `${primaryOrigin}/s/${site.siteId}`,
        ...extra,
      };
      const r = await api.call('checkout', { body, idempotencyKey: key });
      const next = r.payment.next_action;
      if (next?.type === 'redirect' && next.url) await ui.handlePaymentRedirect?.(next.url, r);
      return { ok: true, data: { status: r.status } };
    },
    async 'webster.booking.request'(args, site, key) {
      const req: BookingConfirmRequest = { serviceId: args.serviceId };
      if (args.slot) req.slot = args.slot;
      if (args.note) req.note = args.note;
      const confirmed = await ui.confirmBooking(req);
      if (!confirmed) return fail('cancelled');
      const body: Schema<'BookingCreate'> = { via_site_id: site.siteId };
      const slot = confirmed.slot ?? args.slot;
      const note = confirmed.note ?? args.note;
      if (slot) body.slot = slot;
      if (note) body.note = note;
      const r = await api.call('requestBooking', { path: { serviceId: args.serviceId }, body, idempotencyKey: key });
      return { ok: true, data: { status: r.status } };
    },
    async 'webster.site.open'(args) {
      const ps = await api.call('getPublicSite', { path: { siteId: args.siteId } });
      const target: NavigationTarget = { kind: 'site', siteId: ps.id, site: ps };
      if (args.pageId) {
        const page = ps.pages.find((p) => p.id === args.pageId || p.slug === args.pageId);
        if (!page) return fail('not_found');
        target.pageSlug = page.slug;
      }
      await ui.navigate(target);
      return { ok: true };
    },
    async 'webster.profile.open'(args, site) {
      const profile = args.handle
        ? await api.call('getUserByHandle', { path: { handle: args.handle.replace(/^@/, '') } })
        : await api.call('getUser', { path: { userId: args.userId ?? site.ownerId } });
      await ui.navigate({ kind: 'profile', userId: profile.id, handle: profile.handle, profile });
      return { ok: true };
    },
    async 'webster.story.open'(args, site) {
      let story: Schema<'Story'> | undefined;
      if (args.storyId) {
        story = await api.call('getStory', { path: { storyId: args.storyId } });
      } else {
        const page = await api.call('listUserStories', { path: { userId: args.userId ?? site.ownerId } });
        story = page.items
          .filter((s) => !s.expired)
          .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))[0];
        if (!story) return fail('not_found');
      }
      await ui.navigate({ kind: 'story', storyId: story.id, story });
      return { ok: true };
    },
  };

  async function invoke<A extends PlatformActionName>(action: A, args: PlatformActionArgs[A], ctx: InvokeContext): Promise<PlatformResult<PlatformActionData[A]>> {
    try {
      if (!(action in impl)) return fail('invalid_args', 'unknown platform action') as PlatformResult<PlatformActionData[A]>;
      if (!ctx || ctx.userGesture !== true) return fail('gesture_required');
      const err = validatePlatformArgs(action, args ?? {});
      if (err) return fail('invalid_args');
      if (!throttle.take()) return fail('rate_limited', undefined, throttle.retryAfter());
      const site = options.getSiteContext();
      const needsAuth = (AUTH_REQUIRED_PLATFORM_ACTIONS as readonly string[]).includes(action);

      if (site.mode === 'preview') {
        const data = preview.run(action, args as never, site);
        ui.onSimulated?.(action, args, data);
        return { ok: true, simulated: true, data: data as PlatformActionData[A] };
      }
      if (site.mode === 'embed' && (needsAuth || EMBED_HANDOFF_EXTRA.includes(action))) {
        await ui.openHandoff(`${primaryOrigin}/s/${encodeURIComponent(site.siteId)}?intent=${encodeURIComponent(action)}`);
        return fail('handoff');
      }

      if (needsAuth && !(await authed())) {
        const signedIn = await ui.requestSignIn(action);
        if (!signedIn || !(await authed())) return fail('unauthenticated');
      }

      const key = idem();
      const run = impl[action] as Impl<A>;
      try {
        return await run(args ?? ({} as PlatformActionArgs[A]), options.getSiteContext(), key);
      } catch (e) {
        // 401 on an auth-required action: sign-in flow first, then resume once (R-7.6, §7.1 (c)).
        if (needsAuth && isApiError(e) && e.status === 401) {
          const signedIn = await ui.requestSignIn(action);
          if (!signedIn) return fail('unauthenticated');
          try {
            return await run(args ?? ({} as PlatformActionArgs[A]), options.getSiteContext(), key);
          } catch (e2) {
            return fromError(e2);
          }
        }
        return fromError(e);
      }
    } catch (e) {
      return fromError(e);
    }
  }

  function pumpToasts(): void {
    if (toastTimer || toastQueue.length === 0) return;
    const wait = Math.max(0, lastToastAt + 1000 - now());
    toastTimer = setTimeout(() => {
      toastTimer = null;
      const t = toastQueue.shift();
      if (t) {
        lastToastAt = now();
        try {
          ui.showToast(t);
        } catch {
          /* UI errors never reach the runtime */
        }
      }
      pumpToasts();
    }, wait);
  }

  const host: ApiPlatformHost = {
    invoke,

    async navigatePage(target) {
      if (!options.navigatePage) return fail('not_supported');
      try {
        return await options.navigatePage(target);
      } catch (e) {
        return fromError(e);
      }
    },

    async openUrl(url: string, _opts: OpenUrlOptions) {
      try {
        const c = checkUrl(url, primaryOrigin, websterOrigins);
        if (!c.ok) return fail('blocked');
        if (c.webster) {
          // WEBSTER URLs never reach the external interstitial: content routes open in-app, anything else is refused.
          const target = inAppTarget(c.url);
          if (!target) return fail('blocked');
          await ui.navigate(target);
          return { ok: true, data: { opened: true } };
        }
        const host = c.url.protocol === 'http:' || c.url.protocol === 'https:' ? c.url.hostname : '';
        const proceed = await ui.confirmExternalUrl({
          url: c.url.href,
          scheme: c.url.protocol.replace(/:$/, ''),
          host,
          registrableDomain: registrableDomain(host),
          insecure: c.url.protocol === 'http:',
        });
        if (!proceed) return { ok: true, data: { opened: false } };
        await ui.openExternal(c.url.href);
        return { ok: true, data: { opened: true } };
      } catch (e) {
        return fromError(e);
      }
    },

    async share(target: ShareTarget, opts?: ShareOptions) {
      try {
        const site = options.getSiteContext();
        const ps = options.getPublicSite();
        let url: string;
        let title = opts?.title;
        switch (target.kind) {
          case 'site':
            url = site.shareUrl || `${primaryOrigin}/s/${site.siteId}`;
            title ??= ps?.title;
            break;
          case 'page': {
            const key = target.pageId ?? site.pageId;
            const page = ps?.pages.find((p) => p.key === key);
            if (!page) return fail('not_found');
            url = `${primaryOrigin}/s/${site.siteId}/${page.slug}`;
            title ??= page.title || ps?.title;
            break;
          }
          case 'story': {
            const sid = target.storyId ?? site.storyId;
            if (!sid || !idOk(sid, 'sto_')) return fail('not_found');
            url = `${primaryOrigin}/st/${sid}`;
            break;
          }
          case 'url': {
            const c = checkUrl(target.url, primaryOrigin, websterOrigins);
            if (!c.ok || c.url.protocol !== 'https:') return fail('blocked');
            url = c.url.href;
            break;
          }
          default:
            return fail('invalid_args');
        }
        const payload: { url: string; title?: string; text?: string } = { url };
        if (title) payload.title = title.slice(0, 120);
        if (opts?.text) payload.text = opts.text.slice(0, 280);
        const completed = await ui.share(payload);
        return { ok: true, data: { completed } };
      } catch (e) {
        return fromError(e);
      }
    },

    async copy(text: string) {
      if (typeof text !== 'string' || text.length > 10_000) return fail('invalid_args');
      try {
        await ui.copyText(text);
        host.toast(options.messages?.copied ?? '복사했어요 / Copied', { tone: 'success' });
        return { ok: true };
      } catch (e) {
        return fromError(e);
      }
    },

    toast(message: string, opts?: ToastOptions) {
      if (typeof message !== 'string' || message.length === 0) return;
      if (toastQueue.length >= 3) return; // at most 3 queued, extras dropped
      const durationMs = Math.min(8000, Math.max(2000, opts?.durationMs ?? 3500));
      toastQueue.push({ message: message.slice(0, 140), tone: opts?.tone ?? 'neutral', durationMs, site: options.getSiteContext() });
      pumpToasts();
    },

    assetUrl(asset: AssetValue, opts?: AssetUrlOptions): string {
      try {
        const ref = asset?.ref;
        if (typeof ref !== 'string') return '';
        if (ref.startsWith('preview:')) {
          return options.getSiteContext().mode === 'preview' && options.previewAssetUrl ? options.previewAssetUrl(ref, opts) : '';
        }
        if (!idOk(ref, 'ast_')) return '';
        const q = new URLSearchParams();
        const viewer = options.getViewer();
        let dpr = Math.min(3, Math.max(1, opts?.dpr ?? 1));
        if (viewer.dataSaver) dpr = Math.min(dpr, 2);
        if (opts?.width && opts.width > 0) {
          let px = Math.ceil(opts.width * dpr);
          px = ASSET_BUCKETS.find((b) => b >= px) ?? 2048;
          if (asset.width && asset.width > 0) px = Math.min(px, asset.width);
          px = Math.max(16, px);
          q.set('w', String(px));
          if (opts.height && opts.height > 0) q.set('h', String(Math.max(16, Math.min(4096, Math.round((opts.height / opts.width) * px)))));
        } else if (opts?.height && opts.height > 0) {
          q.set('h', String(Math.max(16, Math.min(4096, Math.ceil(opts.height * dpr)))));
        }
        if (opts?.fit) q.set('fit', opts.fit);
        if (opts?.format && opts.format !== 'auto') q.set('format', opts.format);
        const qs = q.toString();
        return `${mediaOrigin}/v1/media/${ref}/content${qs ? `?${qs}` : ''}`;
      } catch {
        return '';
      }
    },

    getViewer: () => options.getViewer(),
    getSiteContext: () => options.getSiteContext(),
    reportDiagnostic(d) {
      try {
        options.reportDiagnostic?.(d);
      } catch {
        /* fire-and-forget */
      }
    },
    now,
    dispose() {
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = null;
      toastQueue.length = 0;
    },
  };
  if (options.subscribe) host.subscribe = options.subscribe;
  return host;
}

function uuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Preview Mode in-memory fake (runtime.md §7.4): plausible data, no side effects. */
function createPreviewFake() {
  const following = new Map<string, boolean>();
  const reactions = new Set<string>();
  const bookmarks = new Map<string, boolean>();
  let cart = 0;
  let seq = 0;
  const fakeId = (p: string) => `${p}${String(++seq).padStart(26, '0')}`;
  return {
    run(action: PlatformActionName, args: Record<string, unknown>, site: SiteContext): unknown {
      const user = (args.userId as string | undefined) ?? site.ownerId;
      const target = `${(args.target as string | undefined) ?? 'site'}`;
      switch (action) {
        case 'webster.follow':
          following.set(user, true);
          return { following: true };
        case 'webster.unfollow':
          following.set(user, false);
          return { following: false };
        case 'webster.friend.request':
          return { status: 'pending' };
        case 'webster.react': {
          const k = `${target}:${String(args.kind)}`;
          const active = !reactions.has(k);
          if (active) reactions.add(k);
          else reactions.delete(k);
          return { kind: args.kind, active };
        }
        case 'webster.bookmark': {
          const v = typeof args.value === 'boolean' ? args.value : !(bookmarks.get(target) ?? false);
          bookmarks.set(target, v);
          return { bookmarked: v };
        }
        case 'webster.collection.add':
          return { collectionId: (args.collectionId as string | undefined) ?? fakeId('col_') };
        case 'webster.guestbook.sign':
          return { entryId: fakeId('gbe_') };
        case 'webster.form.submit':
          return { accepted: true };
        case 'webster.cart.add': {
          const q = (args.quantity as number | undefined) ?? 1;
          cart += q;
          return { quantity: q, itemCount: cart };
        }
        case 'webster.checkout':
          cart = 0;
          return { status: 'pending' };
        case 'webster.booking.request':
          return { status: 'requested' };
        default:
          return undefined;
      }
    },
  };
}
