/**
 * @webster/wir — host.ts
 *
 * Runtime-host, viewport and design contract types shared by the compiler,
 * runtime, renderers (web + native), viewport engine and the apps.
 *
 * Normative prose lives in:
 *   - docs/spec/runtime.md   (RenderNode, PlatformHost, RuntimeInstance, diagnostics)
 *   - docs/spec/viewport.md  (ViewportState / ViewportEvent / ViewportSignal, thresholds)
 *   - docs/spec/design.md    (token categories, value encodings, appearance modes)
 *
 * This file is self-contained: it imports nothing and contains no runtime code
 * other than `as const` data (arrays and one frozen threshold record), so it
 * compiles on its own under `tsc --strict`.
 *
 * Owner: design/viewport/runtime contract author. Changes require an ADR in
 * docs/adr/02xx.
 */

/* ------------------------------------------------------------------------- */
/* Versioning                                                                */
/* ------------------------------------------------------------------------- */

/** Version of this host contract. Bumped (minor) on additive changes, (major) on breaking ones. */
export const HOST_CONTRACT_VERSION = '1.0' as const;
export type HostContractVersion = typeof HOST_CONTRACT_VERSION;

/* ------------------------------------------------------------------------- */
/* Shared enumerations (brief + shared facts 3)                               */
/* ------------------------------------------------------------------------- */

export const VIEWPORT_MODES = ['feed', 'standalone', 'preview', 'embed'] as const;
/** How a site is being consumed. See viewport.md §6. */
export type ViewportMode = (typeof VIEWPORT_MODES)[number];

export const SITE_KINDS = ['profile', 'story', 'portfolio', 'business', 'page'] as const;
export type SiteKind = (typeof SITE_KINDS)[number];

export const VISIBILITIES = ['public', 'unlisted', 'followers', 'friends', 'private'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/**
 * Server-generated id prefixes (shared facts 8). Every id is `<prefix><26-char ULID>`.
 * Listed here so hosts can cheaply sanity-check ids before calling the API; the
 * server remains the authority.
 */
export const ID_PREFIXES = [
  'usr_', 'sit_', 'pag_', 'sto_', 'ver_', 'bld_', 'ast_', 'cmt_', 'msg_', 'cnv_',
  'gbk_', 'gbe_', 'ntf_', 'col_', 'biz_', 'prd_', 'svc_', 'lst_', 'rpt_',
] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];
/** A prefixed id string, e.g. `usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW`. */
export type PrefixedId<P extends IdPrefix = IdPrefix> = `${P}${string}`;

export type UserId = PrefixedId<'usr_'>;
export type SiteId = PrefixedId<'sit_'>;
/** Server-side page id (`pag_`), stable per (site, WIR page id). Not to be confused with the WIR page id ("page key"). */
export type PageId = PrefixedId<'pag_'>;
/**
 * WIR page id ("page key"): the author's page identifier, e.g. `home` (`[A-Za-z_][A-Za-z0-9_]{0,63}`, wir.md §3.6).
 * Every runtime/viewport `pageId` in this file is a PageKey unless documented as `pag_`. The host maps it to the
 * `pag_` id through `PublicSite.pages[].key → id` (OpenAPI `getPublicSite`) when an API call needs one.
 */
export type PageKey = string;
export type StoryId = PrefixedId<'sto_'>;
export type BuildId = PrefixedId<'bld_'>;
export type AssetId = PrefixedId<'ast_'>;

/* ------------------------------------------------------------------------- */
/* Platform actions (shared facts 1)                                          */
/* ------------------------------------------------------------------------- */

/** The closed set of platform actions reachable through the `invoke` statement. */
export const PLATFORM_ACTIONS = [
  'webster.follow',
  'webster.unfollow',
  'webster.friend.request',
  'webster.react',
  'webster.bookmark',
  'webster.collection.add',
  'webster.comment.open',
  'webster.guestbook.open',
  'webster.guestbook.sign',
  'webster.dm.open',
  'webster.form.submit',
  'webster.cart.add',
  'webster.checkout',
  'webster.booking.request',
  'webster.site.open',
  'webster.profile.open',
  'webster.story.open',
] as const;
export type PlatformActionName = (typeof PLATFORM_ACTIONS)[number];

/**
 * Actions that require an authenticated viewer. For these the host MUST present
 * its own (service-UI) sign-in flow when the viewer is anonymous and MUST return
 * `{ ok: false, code: 'unauthenticated' }` if sign-in is not completed.
 * All other actions are read/navigation actions that work anonymously.
 */
export const AUTH_REQUIRED_PLATFORM_ACTIONS = [
  'webster.follow',
  'webster.unfollow',
  'webster.friend.request',
  'webster.react',
  'webster.bookmark',
  'webster.collection.add',
  'webster.guestbook.sign',
  'webster.dm.open',
  'webster.form.submit',
  'webster.cart.add',
  'webster.checkout',
  'webster.booking.request',
] as const satisfies readonly PlatformActionName[];
export type AuthRequiredPlatformAction = (typeof AUTH_REQUIRED_PLATFORM_ACTIONS)[number];

export const REACTION_KINDS = ['like', 'love', 'wow', 'fire', 'clap'] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];

/** Engagement target inside the current site. Omitted => `'site'`. */
export type EngagementTarget = 'site' | 'page';

/** A form field value accepted by `webster.form.submit`. */
export type FormFieldValue = string | number | boolean;

/**
 * Argument record of each platform action. Every argument record is a plain
 * JSON object; the runtime validates it (runtime.md §7.2) before calling the
 * host, the host validates it again, and the server re-validates everything.
 *
 * "Owner" below always means the owner of the site currently being viewed
 * (`SiteContext.ownerId`). Size limits are normative (runtime.md §7.3).
 */
export interface PlatformActionArgs {
  /** Follow a user. `userId` omitted => site owner. */
  'webster.follow': { userId?: string };
  /** Unfollow a user. `userId` omitted => site owner. */
  'webster.unfollow': { userId?: string };
  /** Send a friend request. `userId` omitted => site owner. `message` <= 200 chars. */
  'webster.friend.request': { userId?: string; message?: string };
  /**
   * Set the viewer's reaction on the target. Re-sending the kind that is already
   * active removes it (toggle). `target` omitted => `'site'`.
   */
  'webster.react': { kind: ReactionKind; target?: EngagementTarget };
  /** Bookmark the target. `value` true = add, false = remove, omitted = toggle. */
  'webster.bookmark': { target?: EngagementTarget; value?: boolean };
  /** Add the target to a collection. `collectionId` (col_) omitted => host shows its collection picker. */
  'webster.collection.add': { collectionId?: string; target?: EngagementTarget };
  /** Open the host comment sheet. `commentId` (cmt_) scrolls to / highlights a comment. */
  'webster.comment.open': { target?: EngagementTarget; commentId?: string };
  /** Open the owner's guestbook sheet. */
  'webster.guestbook.open': Record<string, never>;
  /** Sign the owner's guestbook. `message` 1..500 chars. `private` => visible to owner only. */
  'webster.guestbook.sign': { message: string; private?: boolean };
  /** Open the DM composer with a user. Never sends. `userId` omitted => owner. `draft` <= 1000 chars prefills the composer. */
  'webster.dm.open': { userId?: string; draft?: string };
  /**
   * Submit a site form to the owner. `formId` is the author-declared form id
   * ([a-zA-Z][a-zA-Z0-9_-]{0,63}). At most 50 fields; string values <= 5000 chars;
   * field names follow the same pattern as `formId`.
   */
  'webster.form.submit': { formId: string; fields: Record<string, FormFieldValue> };
  /** Add a product (prd_) to the viewer's cart for this business. `quantity` integer 1..99, default 1. */
  'webster.cart.add': { productId: string; quantity?: number; variantId?: string };
  /** Start the host-owned checkout flow for the viewer's cart with this business. */
  'webster.checkout': Record<string, never>;
  /**
   * Request a booking of a service (svc_). `slot` is an RFC 3339 date-time; omitted =>
   * host shows its slot picker. `note` <= 500 chars. The host MUST show a confirmation sheet.
   */
  'webster.booking.request': { serviceId: string; slot?: string; note?: string };
  /** Open another site (sit_), optionally at a page (pag_ id or page slug). */
  'webster.site.open': { siteId: string; pageId?: string };
  /** Open a profile. Exactly one of `userId` / `handle`; neither => owner. */
  'webster.profile.open': { userId?: string; handle?: string };
  /** Open a story (sto_). `storyId` omitted => owner's newest active story. */
  'webster.story.open': { storyId?: string; userId?: string };
}

/** Success payload returned by each platform action (`PlatformResult.data`). */
export interface PlatformActionData {
  'webster.follow': { following: boolean };
  'webster.unfollow': { following: boolean };
  'webster.friend.request': { status: 'pending' | 'friends' };
  'webster.react': { kind: ReactionKind; active: boolean };
  'webster.bookmark': { bookmarked: boolean };
  'webster.collection.add': { collectionId: string };
  'webster.comment.open': undefined;
  'webster.guestbook.open': undefined;
  'webster.guestbook.sign': { entryId: string };
  'webster.dm.open': undefined;
  'webster.form.submit': { accepted: true };
  'webster.cart.add': { quantity: number; itemCount: number };
  'webster.checkout': { status: 'completed' | 'pending' };
  'webster.booking.request': { status: 'requested' };
  'webster.site.open': undefined;
  'webster.profile.open': undefined;
  'webster.story.open': undefined;
}

/** Compile-time guard: both maps cover exactly the action set. */
export type PlatformActionCoverage = [PlatformActionName] extends [keyof PlatformActionArgs & keyof PlatformActionData]
  ? [keyof PlatformActionArgs | keyof PlatformActionData] extends [PlatformActionName]
    ? true
    : never
  : never;
/** Fails to compile if an action is missing from (or extra in) the args/data maps. */
export const PLATFORM_ACTION_COVERAGE: readonly [PlatformActionCoverage] = [true] as const;

/** Error codes a host may return. snake_case, aligned with backend error codes. */
export const PLATFORM_ERROR_CODES = [
  'unauthenticated',  // viewer not signed in (or declined sign-in)
  'forbidden',        // policy denied (visibility, block, owner settings)
  'not_found',        // target does not exist or is not visible
  'invalid_args',     // argument record failed validation
  'gesture_required', // invoked without a trusted user gesture
  'rate_limited',     // client or server rate limit
  'cancelled',        // viewer dismissed a host sheet / confirmation
  'conflict',         // e.g. following yourself, duplicate submission
  'blocked',          // URL scheme/host blocked, or viewer/owner block relation
  'not_supported',    // not available in this mode/platform (e.g. checkout in embed)
  'handoff',          // continued outside the canvas (embed opened WEBSTER in a new tab)
  'network',          // transport failure; safe to retry
  'unavailable',      // service temporarily unavailable
  'internal',         // unexpected host error
] as const;
export type PlatformErrorCode = (typeof PLATFORM_ERROR_CODES)[number];

/**
 * How a host maps a backend error code (OpenAPI `ErrorCode`, server-modules.md §4) to `PlatformResult.code`.
 * Codes listed here are collapsed to the given PlatformErrorCode; every other backend code whose name is a
 * PlatformErrorCode maps 1:1, and the remaining backend codes (e.g. `out_of_stock`, `slot_unavailable`,
 * `payment_failed`, `not_published`) are passed through unchanged so site code can branch on them.
 * HTTP transport failures map to 'network'.
 */
export const API_ERROR_TO_PLATFORM_ERROR = {
  session_expired: 'unauthenticated',
  invalid_credentials: 'unauthenticated',
  privacy_restricted: 'forbidden',
  csrf_failed: 'forbidden',
  account_suspended: 'forbidden',
  validation_failed: 'invalid_args',
  invalid_json: 'invalid_args',
  payload_too_large: 'invalid_args',
  already_exists: 'conflict',
  revision_conflict: 'conflict',
  idempotency_conflict: 'conflict',
  handle_taken: 'conflict',
  email_taken: 'conflict',
  gone: 'not_found',
} as const satisfies Readonly<Record<string, PlatformErrorCode>>;

/** Result of every asynchronous host call. */
export type PlatformResult<T = unknown> =
  | {
      ok: true;
      data?: T;
      /** True when the host only simulated the effect (Preview Mode). */
      simulated?: boolean;
    }
  | {
      ok: false;
      /** One of PLATFORM_ERROR_CODES, or a backend snake_case code passed through. */
      code: PlatformErrorCode | (string & {});
      /** Human-readable, already localized for the viewer. Never contains secrets. */
      message: string;
      /** Optional retry hint for 'rate_limited' / 'unavailable'. */
      retryAfterMs?: number;
    };

/** Context the runtime attaches to every `invoke`. */
export interface InvokeContext {
  /** True only when the call stems from a trusted renderer event (tap, submit, key activation). */
  userGesture: boolean;
  /** Key path of the RenderNode whose handler issued the call (diagnostics only). */
  nodeKey?: string;
  /** Event name that triggered the handler, e.g. 'tap'. */
  event?: string;
  /** Snapshot of the site context at dispatch time. */
  site: SiteContext;
}

/* ------------------------------------------------------------------------- */
/* Viewer, appearance and site context                                       */
/* ------------------------------------------------------------------------- */

export type ColorScheme = 'light' | 'dark';

/** Site-level appearance lock (`site { colorMode: ... }`). `auto` follows the viewer. */
export type ColorModeLock = 'auto' | 'light' | 'dark';

/**
 * Keys of the per-mode override tables in the WIR design section (design.md §8.2; selection §9).
 * `light` is the default (complete) table; the others are sparse overrides.
 */
export const DESIGN_MODE_KEYS = ['light', 'dark', 'highContrast', 'dark+highContrast'] as const;
export type DesignModeKey = (typeof DESIGN_MODE_KEYS)[number];

/** Viewer accessibility / appearance preferences, as reported by the OS or app settings. */
export interface ViewerAppearance {
  colorScheme: ColorScheme;
  /** iOS Increase Contrast, Android high-contrast text, web `prefers-contrast: more`. */
  highContrast: boolean;
  /** Web `forced-colors: active` (Windows High Contrast). Renderers defer to system colors. */
  forcedColors: boolean;
  /** iOS Reduce Motion, Android "Remove animations", web `prefers-reduced-motion: reduce`. */
  reducedMotion: boolean;
  /** iOS Reduce Transparency, web `prefers-reduced-transparency: reduce`. */
  reducedTransparency: boolean;
  /** OS text-size multiplier (Dynamic Type / font scale). 1 = default. */
  textScale: number;
}

/** Relationship between the viewer and the site owner. `null` for anonymous viewers. */
export interface ViewerRelation {
  following: boolean;
  followedBy: boolean;
  friends: boolean;
}

/**
 * The viewer as known to the host. The runtime exposes only a privacy-reduced
 * projection to site expressions (runtime.md §5.4): never ids or handles.
 */
export interface Viewer {
  authenticated: boolean;
  /** usr_ id; null when anonymous. */
  userId: string | null;
  handle: string | null;
  displayName: string | null;
  /** True when the viewer owns the current site. */
  isOwner: boolean;
  relation: ViewerRelation | null;
  /** BCP 47 locale, e.g. 'ko-KR'. */
  locale: string;
  /** IANA time zone, e.g. 'Asia/Seoul'. */
  timeZone: string;
  appearance: ViewerAppearance;
  /** Viewer asked to save data (OS data saver / app setting): limits preloading. */
  dataSaver: boolean;
  /** Viewer allows single-character keyboard shortcuts (j/k). WCAG 2.1.4. */
  singleKeyShortcuts: boolean;
}

/** Context of the site instance currently rendered. */
export interface SiteContext {
  siteId: string;
  /** WIR page id (PageKey) of the current page, e.g. 'home'. Not the `pag_` id. */
  pageId: string;
  /** bld_ id, or the sentinel 'preview' in Preview Mode. */
  buildId: string;
  ownerId: string;
  kind: SiteKind;
  mode: ViewportMode;
  visibility: Visibility;
  /** 0-based index of the current page. */
  pageIndex: number;
  pageCount: number;
  /** sto_ id when the site is a story, otherwise null. */
  storyId: string | null;
  /** Canonical share URL of the site (`https://<host>/s/<siteId>`). */
  shareUrl: string;
}

/* ------------------------------------------------------------------------- */
/* Statement payload types                                                   */
/* ------------------------------------------------------------------------- */

/** Target of the `navigate` statement and of `PlatformHost.navigatePage`. `pageId` is a WIR page id (PageKey). */
export type PageTarget = 'next' | 'prev' | 'first' | 'last' | { pageId: string };

/** Target of the `share` statement. */
export type ShareTarget =
  | { kind: 'site' }
  /** `pageId`: WIR page id (PageKey); omitted => current page. The host resolves the slug for the share URL. */
  | { kind: 'page'; pageId?: string }
  | { kind: 'story'; storyId?: string }
  | { kind: 'url'; url: string };

export interface ShareOptions {
  /** <= 120 chars. Defaults to the site/page title. */
  title?: string;
  /** <= 280 chars. */
  text?: string;
}

export type ToastTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface ToastOptions {
  tone?: ToastTone;
  /** Clamped by the host to [2000, 8000] ms. Default 3500. */
  durationMs?: number;
}

export interface OpenUrlOptions {
  /** Set by the runtime: true when the URL's host is not a WEBSTER origin. */
  external: boolean;
}

/* ------------------------------------------------------------------------- */
/* Render values (runtime output) — design.md §3, runtime.md §4              */
/* ------------------------------------------------------------------------- */

export const DESIGN_TOKEN_CATEGORIES = [
  'color', 'space', 'radius', 'size', 'font', 'type', 'shadow', 'motion', 'opacity', 'z',
] as const;
export type DesignTokenCategory = (typeof DESIGN_TOKEN_CATEGORIES)[number];
/** Flat token key as used in the WIR resolved table, e.g. 'color.primary'. */
export type TokenKey = `${DesignTokenCategory}.${string}`;

/** Canonical color: `#RRGGBBAA`, uppercase hex, sRGB, alpha last. */
export interface ColorValue {
  readonly $t: 'color';
  readonly hex: string;
  /** Originating token key, when the value came from a token (debugging / transitions). */
  readonly token?: string;
}

/**
 * Length units. `px` = logical pixel (CSS px / iOS pt / Android dp).
 * `vw` / `vh` = 1% of the *canvas* width / height (not the browser window), see design.md §11.
 * `svh` is accepted as a synonym of `vh` (the canvas height never changes with browser toolbars or the
 * software keyboard). `fr` only in Grid track lists; `em` only for letter spacing.
 * Same set as WIR_LENGTH_UNITS in types.ts.
 */
export const LENGTH_UNITS = ['px', '%', 'vw', 'vh', 'svh', 'fr', 'em'] as const;
export type LengthUnit = (typeof LENGTH_UNITS)[number];

export interface LengthValue {
  readonly $t: 'length';
  readonly value: number;
  readonly unit: LengthUnit;
  readonly token?: string;
}

export interface DurationValue {
  readonly $t: 'duration';
  /** Non-negative integer milliseconds. */
  readonly ms: number;
  readonly token?: string;
}

export const ASSET_KINDS = ['image', 'video', 'audio', 'font', 'file'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** Normalised focal point; (0,0) = top-left, (1,1) = bottom-right. */
export interface FocalPoint {
  readonly x: number;
  readonly y: number;
}

export interface AssetValue {
  readonly $t: 'asset';
  /** `ast_<ULID>` in published bundles; `preview:<path>` allowed only in Preview Mode. */
  readonly ref: string;
  readonly kind: AssetKind;
  /** Intrinsic size in physical pixels (images/video). Always present for images in published bundles. */
  readonly width?: number;
  readonly height?: number;
  readonly mime?: string;
  /** Author/asset-level alt text default; component `alt` prop wins. */
  readonly alt?: string;
  /** Asset-level focal point default; component `focal` prop wins. */
  readonly focal?: FocalPoint;
  /** BlurHash placeholder string. */
  readonly placeholder?: string;
  /** Dominant colour `#RRGGBBAA`, shown before the image decodes. */
  readonly dominant?: string;
  /** Media duration for video/audio. */
  readonly durationMs?: number;
}

/** A record value. Keys never start with `$` (reserved for tagged values). */
export interface RenderRecord {
  readonly [key: string]: RenderValue;
}

/**
 * Every value that can appear in RenderNode props and in the resolved token
 * table. Tagged values carry a `$t` discriminator; plain records never do.
 * Easing values are canonical strings `cubic-bezier(x1,y1,x2,y2)` or `linear`.
 */
export type RenderValue =
  | string
  | number
  | boolean
  | null
  | ColorValue
  | LengthValue
  | DurationValue
  | AssetValue
  | readonly RenderValue[]
  | RenderRecord;

/** Shape of a resolved `type.*` token (a RenderRecord). */
export interface TypographyRecord extends RenderRecord {
  readonly family: readonly string[];
  readonly size: LengthValue;
  readonly weight: number;
  /** Unitless line-height multiplier. */
  readonly line: number;
  /** Letter spacing, unit 'em' or 'px'. */
  readonly tracking: LengthValue;
  readonly italic: boolean;
}

/** Shape of one resolved shadow layer; a `shadow.*` token resolves to a list of these. */
export interface ShadowLayerRecord extends RenderRecord {
  readonly x: LengthValue;
  readonly y: LengthValue;
  readonly blur: LengthValue;
  readonly spread: LengthValue;
  readonly color: ColorValue;
}

/* ------------------------------------------------------------------------- */
/* RenderNode tree — runtime.md §4                                           */
/* ------------------------------------------------------------------------- */

/** Opaque reference to a runtime handler. Stable across commits for the same node + event. */
export interface HandlerRef {
  readonly id: string;
}

export const A11Y_ROLES = [
  'none', 'button', 'link', 'heading', 'image', 'text', 'list', 'listitem', 'region',
  'group', 'tab', 'tablist', 'tabpanel', 'switch', 'checkbox', 'radio', 'radiogroup',
  'slider', 'textbox', 'search', 'progressbar', 'alert', 'status', 'dialog', 'menu',
  'menuitem', 'toolbar', 'timer', 'summary',
] as const;
export type A11yRole = (typeof A11Y_ROLES)[number];

export interface RenderA11y {
  readonly role?: A11yRole;
  /** Accessible name. */
  readonly label?: string;
  /** Additional description (aria-describedby / accessibilityHint). */
  readonly hint?: string;
  /** Removed from the accessibility tree (decorative). */
  readonly hidden?: boolean;
  /** Heading level 1..6 when role = 'heading'. */
  readonly level?: number;
  readonly live?: 'off' | 'polite' | 'assertive';
  readonly state?: {
    readonly disabled?: boolean;
    readonly selected?: boolean;
    readonly checked?: boolean | 'mixed';
    readonly expanded?: boolean;
    readonly busy?: boolean;
    readonly invalid?: boolean;
    readonly required?: boolean;
  };
  readonly value?: {
    readonly min?: number;
    readonly max?: number;
    readonly now?: number;
    readonly text?: string;
  };
  /** Key path of the node labelling this one. */
  readonly labelledBy?: string;
}

/**
 * Reserved node type for a text run inside a text-bearing component.
 * `props.value` holds the string. It is the only non-component `type`.
 */
export const TEXT_NODE_TYPE = '#text' as const;

export interface RenderNode {
  /** Official system component name (packages/components), or '#text'. */
  readonly type: string;
  /** Unique among siblings; identity = (parent identity, key). runtime.md §4.2–4.3. */
  readonly key: string;
  readonly props: Readonly<Record<string, RenderValue>>;
  /** Event name -> handler, e.g. { tap: { id: 'h:12' } }. */
  readonly handlers: Readonly<Record<string, HandlerRef>>;
  readonly children: readonly RenderNode[];
  /** Named slot of the parent this node fills (component-defined slots), if any. */
  readonly slot?: string;
  readonly a11y?: RenderA11y;
}

/** A committed page tree. */
export interface RenderCommit {
  /** WIR page id (PageKey). */
  readonly pageId: string;
  /** Monotonic per instance. */
  readonly revision: number;
  readonly root: RenderNode;
}

/** Event dispatched by a renderer into the runtime. */
export interface RuntimeEvent {
  readonly handlerId: string;
  /** Component event name, e.g. 'tap', 'change', 'submit'. */
  readonly event: string;
  /** Event payload, exposed to WIR as `$event`. Shapes are defined per component in packages/components. */
  readonly payload: Readonly<Record<string, RenderValue>>;
  /** True only for events caused directly by viewer input (not timers, not focus moves). */
  readonly userGesture: boolean;
  /** Host clock (`PlatformHost.now()`). */
  readonly timestamp: number;
  readonly nodeKey?: string;
}

/* ------------------------------------------------------------------------- */
/* Diagnostics                                                               */
/* ------------------------------------------------------------------------- */

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface SourceSpan {
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  /** 1-based, UTF-16 code units. */
  readonly column: number;
  readonly endLine?: number;
  readonly endColumn?: number;
}

/** Runtime diagnostic. Codes are `WR` + 4 digits (runtime.md §9). */
export interface RuntimeDiagnostic {
  readonly code: `WR${number}`;
  readonly severity: DiagnosticSeverity;
  /** English message; no viewer data, no PII. */
  readonly message: string;
  readonly siteId?: string;
  readonly buildId?: string;
  readonly pageId?: string;
  readonly nodeKey?: string;
  readonly source?: SourceSpan;
  readonly data?: Readonly<Record<string, string | number | boolean>>;
}

/* ------------------------------------------------------------------------- */
/* PlatformHost — runtime.md §7                                              */
/* ------------------------------------------------------------------------- */

export interface AssetUrlOptions {
  /** Rendered width in logical px. */
  width?: number;
  /** Rendered height in logical px. */
  height?: number;
  /** Device pixel ratio; host clamps to [1, 3]. */
  dpr?: number;
  fit?: 'cover' | 'contain';
  focal?: FocalPoint;
  /** Preferred format; 'auto' lets the host negotiate (avif > webp > jpeg). */
  format?: 'auto' | 'avif' | 'webp' | 'jpeg' | 'png';
}

export type HostChange =
  | { readonly kind: 'viewer'; readonly viewer: Viewer }
  | { readonly kind: 'appearance'; readonly appearance: ViewerAppearance }
  | { readonly kind: 'site'; readonly site: SiteContext }
  | { readonly kind: 'visibility'; readonly visible: boolean };

export type Unsubscribe = () => void;

/**
 * Implemented by each app (web, mobile, Studio preview, embed). The runtime
 * calls it for every effect that leaves the sandbox. The host MUST treat every
 * argument as untrusted, MUST re-check authentication and MUST NOT assume the
 * server will accept the request: the server re-validates everything.
 */
export interface PlatformHost {
  /** Execute a platform action. Never throws; failures are `{ ok: false }`. */
  invoke<A extends PlatformActionName>(
    action: A,
    args: PlatformActionArgs[A],
    ctx: InvokeContext,
  ): Promise<PlatformResult<PlatformActionData[A]>>;

  /** Move to another page of the current site through the viewport engine. Never leaves the site. */
  navigatePage(target: PageTarget): Promise<PlatformResult<{ pageId: string; pageIndex: number }>>;

  /** Open a URL. Non-WEBSTER URLs MUST go through the host safety interstitial. */
  openUrl(url: string, options: OpenUrlOptions): Promise<PlatformResult<{ opened: boolean }>>;

  /** Share via the platform share sheet (or the host's fallback sheet). */
  share(target: ShareTarget, options?: ShareOptions): Promise<PlatformResult<{ completed: boolean }>>;

  /** Copy plain text to the clipboard (<= 10 000 chars). Host confirms with its own toast. */
  copy(text: string): Promise<PlatformResult>;

  /** Show a host-rendered (service-UI) toast attributed to the site. <= 140 chars. */
  toast(message: string, options?: ToastOptions): void;

  /** Resolve an asset to a fetchable URL. Synchronous, pure, never throws. */
  assetUrl(asset: AssetValue, options?: AssetUrlOptions): string;

  /** Current viewer snapshot. Synchronous. */
  getViewer(): Viewer;

  /** Current site context snapshot. Synchronous. */
  getSiteContext(): SiteContext;

  /** Report a runtime/renderer diagnostic. Fire-and-forget. */
  reportDiagnostic(diagnostic: RuntimeDiagnostic): void;

  /** Milliseconds since the Unix epoch. Deterministic (fake) clock in tests/preview replays. */
  now(): number;

  /** Optional change feed (viewer, appearance, site context, visibility). */
  subscribe?(listener: (change: HostChange) => void): Unsubscribe;
}

/* ------------------------------------------------------------------------- */
/* RuntimeInstance — what renderers and the viewport engine talk to          */
/* ------------------------------------------------------------------------- */

export type RuntimeInstanceStatus = 'loading' | 'ready' | 'suspended' | 'failed' | 'disposed';

export interface RuntimeInstance {
  readonly status: RuntimeInstanceStatus;
  readonly siteId: string;
  readonly buildId: string;
  /** WIR page ids (PageKey) in authored order. */
  readonly pageIds: readonly string[];
  /** Evaluate (or return the cached) tree for a page. */
  render(pageId: string): RenderCommit;
  /** Subscribe to commits of a mounted page. */
  subscribe(pageId: string, listener: (commit: RenderCommit) => void): Unsubscribe;
  /** Deliver a renderer event. Returns immediately; effects run asynchronously. */
  dispatch(event: RuntimeEvent): void;
  /** Mark a page as mounted / unmounted (drives `appear` / `disappear` events and memory). */
  setMounted(pageId: string, mounted: boolean): void;
  /** Stop timers and media; keep state. */
  suspend(): void;
  resume(): void;
  /** Serialise instance state for re-entry (<= 64 KiB) or null if not serialisable. */
  snapshot(): string | null;
  dispose(): void;
}

/* ------------------------------------------------------------------------- */
/* Viewport — viewport.md                                                    */
/* ------------------------------------------------------------------------- */

/** Normative thresholds (viewport.md §2). Logical px, ms, px/ms. */
export const VIEWPORT_THRESHOLDS = {
  /** Scroll offset within this distance of an edge counts as "at the edge". */
  edgeEpsilonPx: 1,
  /** Touch overscroll threshold = max(touchOverscrollMinPx, touchOverscrollViewportRatio * H). */
  touchOverscrollMinPx: 72,
  touchOverscrollViewportRatio: 0.12,
  /** Armed -> atEdge when overscroll drops below this fraction of the threshold. */
  disarmRatio: 0.85,
  /** Release velocity (in paging direction) that commits a transition from atEdge. */
  flingVelocityPxPerMs: 0.9,
  /** A fling commit additionally requires this much overscroll. */
  flingMinDistancePx: 24,
  /** Velocity is the average over the last N ms of pointer samples. */
  velocitySampleWindowMs: 100,
  /** Axis lock after this much movement. */
  axisLockSlopPx: 8,
  /** Wheel accumulation needed to commit. */
  wheelDeltaPx: 120,
  /** Sliding window for wheel accumulation. */
  wheelWindowMs: 300,
  /** Wheel deltas are discarded for this long after the edge was reached by scrolling. */
  wheelEdgeLatchMs: 200,
  /** Wheel paging is ignored until transitionEnd + this. */
  wheelCooldownMs: 450,
  /** Line-mode wheel deltas are multiplied by this. */
  wheelLinePx: 16,
  /** Duration of the settling state after transitionEnd. */
  settleMs: 150,
  /** Default slide duration (token motion.page). */
  transitionMs: 320,
  /** Reduced-motion cross-fade upper bound. */
  reducedMotionMaxMs: 120,
  /** Mount the next page once the current page's scroll ratio reaches this. */
  preloadScrollRatio: 0.5,
  /** Decoded bundle LRU size. */
  bundleCacheSize: 8,
  /** Mounted pages: current, previous, next. */
  mountedPages: 3,
  /** Last page must be current at least this long (and its bottom reached) for site_complete. */
  completeMinDwellMs: 1000,
  /** Dwell stops accruing after this long without any input. */
  dwellIdleCapMs: 600_000,
} as const;
export type ViewportThresholds = typeof VIEWPORT_THRESHOLDS;

export const VIEWPORT_STATES = ['idle', 'scrolling', 'atEdge', 'armed', 'transitioning', 'settling'] as const;
export type ViewportStateName = (typeof VIEWPORT_STATES)[number];

/** `both` = page content fits in the viewport (top and bottom edge at once). */
export type ViewportEdge = 'top' | 'bottom' | 'both';
export type PagingDirection = 'next' | 'prev';
export type PagingInput = 'touch' | 'wheel' | 'key' | 'programmatic' | 'a11y';

/** Destination of a committed transition. */
export type TransitionTarget =
  | { readonly kind: 'page'; readonly pageIndex: number; readonly entry: 'top' | 'bottom' | 'restore' }
  | { readonly kind: 'endCard' }
  | { readonly kind: 'nextSite' }
  | { readonly kind: 'prevSite' };

export const SUPPRESS_REASONS = [
  'textSelection', // non-collapsed selection or selection handles active
  'inputFocus',    // a text input / editable has focus (software keyboard may be open)
  'modal',         // host sheet, dialog or interstitial is open
  'pinch',         // multi-touch / zoom in progress
  'capture',       // a component captured the gesture (e.g. vertical Slider, Map)
] as const;
export type SuppressReason = (typeof SUPPRESS_REASONS)[number];

export interface ViewportState {
  readonly name: ViewportStateName;
  readonly mode: ViewportMode;
  readonly pageIndex: number;
  readonly pageCount: number;
  /** Edge the scroll position currently touches, or null. */
  readonly edge: ViewportEdge | null;
  /** Direction being armed / transitioned, or null. */
  readonly direction: PagingDirection | null;
  readonly input: PagingInput | null;
  /** Raw (un-rubber-banded) touch overscroll distance in px. */
  readonly overscrollPx: number;
  /** Arm progress 0..1 (overscroll / threshold or wheel accumulation / wheelDeltaPx). */
  readonly progress: number;
  /** Timestamp the current edge was reached (for the wheel edge latch). */
  readonly edgeSince: number | null;
  /** Wheel paging ignored while now < cooldownUntil. */
  readonly cooldownUntil: number;
  /** Active suppressions; paging is impossible while non-empty. */
  readonly suppressed: readonly SuppressReason[];
  /** Set while transitioning / settling. */
  readonly target: TransitionTarget | null;
  /** Canvas height H in logical px. */
  readonly viewportHeight: number;
  /** Feed Mode: a previous site exists in the feed back stack. Always false in other modes. */
  readonly hasPrevSite: boolean;
  /** Feed Mode: the feed may yield a next site (false only at a known end of feed). */
  readonly hasNextSite: boolean;
  /** True while the end-of-site card is the current surface (standalone, embed, preview). */
  readonly onEndCard: boolean;
}

export type PagingKey = 'PageDown' | 'PageUp' | 'Space' | 'ShiftSpace' | 'ArrowDown' | 'ArrowUp' | 'Home' | 'End' | 'j' | 'k';

export type ViewportEvent =
  | {
      readonly type: 'scroll';
      readonly t: number;
      readonly scrollTop: number;
      readonly scrollHeight: number;
      readonly clientHeight: number;
      /** 'momentum' = inertial scrolling after the finger/wheel stopped driving. */
      readonly source: 'user' | 'momentum' | 'programmatic';
    }
  | { readonly type: 'scrollEnd'; readonly t: number }
  | { readonly type: 'edge'; readonly t: number; readonly edge: ViewportEdge | null }
  | { readonly type: 'gestureStart'; readonly t: number; readonly pointers: number }
  | {
      readonly type: 'overscroll';
      readonly t: number;
      readonly edge: 'top' | 'bottom';
      /** Raw finger travel beyond the edge within the current gesture, >= 0. */
      readonly distancePx: number;
    }
  | {
      readonly type: 'release';
      readonly t: number;
      /** Signed: positive = toward next page (finger moving up). */
      readonly velocityPxPerMs: number;
    }
  | { readonly type: 'gestureCancel'; readonly t: number }
  | {
      readonly type: 'wheel';
      readonly t: number;
      /** Normalised to px (line mode x wheelLinePx, page mode x H). Positive = down. */
      readonly deltaY: number;
      readonly deltaX: number;
      readonly ctrlKey: boolean;
    }
  | {
      readonly type: 'key';
      readonly t: number;
      readonly key: PagingKey;
      readonly repeat: boolean;
      /** The focused element consumes this key (input, slider, button+Space...). */
      readonly consumedByTarget: boolean;
    }
  | {
      readonly type: 'navigate';
      readonly t: number;
      readonly target: PageTarget | 'nextSite' | 'prevSite';
      readonly input: 'programmatic' | 'a11y';
    }
  | { readonly type: 'transitionEnd'; readonly t: number }
  | { readonly type: 'suppress'; readonly t: number; readonly reason: SuppressReason; readonly active: boolean }
  | { readonly type: 'resize'; readonly t: number; readonly width: number; readonly height: number }
  | { readonly type: 'siteBounds'; readonly t: number; readonly hasPrev: boolean; readonly hasNext: boolean }
  /** The adapter could not resolve a site transition (feed loading failed / end of feed). */
  | { readonly type: 'transitionFailed'; readonly t: number; readonly reason: 'endOfFeed' | 'loadFailed' }
  | { readonly type: 'tick'; readonly t: number };

/** Effects the viewport engine asks its adapter to perform. */
export type ViewportEffect =
  | { readonly type: 'overscrollVisual'; readonly direction: PagingDirection; readonly progress: number }
  | {
      readonly type: 'startTransition';
      readonly direction: PagingDirection;
      readonly target: TransitionTarget;
      readonly input: PagingInput;
      /** Resolved from the page's WIR `transition` option (viewport.md §8.1). */
      readonly style: 'slide' | 'crossfade' | 'zoom' | 'none';
      readonly durationMs: number;
    }
  | { readonly type: 'mountPage'; readonly pageIndex: number }
  | { readonly type: 'unmountPage'; readonly pageIndex: number }
  | { readonly type: 'prefetchNextSite' }
  | { readonly type: 'focusPage'; readonly pageIndex: number }
  | { readonly type: 'announce'; readonly message: string }
  | { readonly type: 'saveScroll'; readonly key: ScrollRestoreKey }
  | { readonly type: 'signal'; readonly signal: ViewportSignal };

/** `${siteId}:${pageId}:${buildId}` with the WIR page id (PageKey); buildId is 'preview' in Preview Mode. */
export type ScrollRestoreKey = `${string}:${string}:${string}`;

export interface ScrollRestoreEntry {
  readonly scrollTop: number;
  /** scrollTop / (scrollHeight - clientHeight), 0 when not scrollable. */
  readonly ratio: number;
  /** Key path of the first node intersecting the top of the viewport. */
  readonly anchorKey?: string;
  /** Offset of the viewport top from the anchor's top, px. */
  readonly anchorOffset?: number;
  readonly savedAt: number;
}

/* --- Analytics signals (viewport.md §13) -------------------------------- */

export const VIEWPORT_SIGNAL_NAMES = ['page_view', 'page_dwell_ms', 'site_complete', 'site_skip'] as const;
export type ViewportSignalName = (typeof VIEWPORT_SIGNAL_NAMES)[number];

export type PageEntry = 'initial' | 'next' | 'prev' | 'jump' | 'restore' | 'resume';

export interface SignalBase {
  readonly siteId: string;
  readonly buildId: string;
  readonly mode: ViewportMode;
  /** Client-generated id of the contiguous site visit; dedupe key. */
  readonly visitId: string;
  /** Host clock. */
  readonly at: number;
}

export interface PageViewSignal extends SignalBase {
  readonly name: 'page_view';
  /** WIR page id (PageKey); uploaded as `page_id` (OpenAPI PageViewSignal, ADR-0302). */
  readonly pageId: string;
  readonly pageIndex: number;
  readonly pageCount: number;
  readonly entry: PageEntry;
}

export interface PageDwellSignal extends SignalBase {
  readonly name: 'page_dwell_ms';
  /** WIR page id (PageKey). */
  readonly pageId: string;
  readonly pageIndex: number;
  /** Foreground, visible, non-idle time on the page. */
  readonly value: number;
  /** Max scroll ratio reached, 0..1 (1 when not scrollable). */
  readonly maxScrollRatio: number;
}

export interface SiteCompleteSignal extends SignalBase {
  readonly name: 'site_complete';
  readonly pagesViewed: number;
  readonly totalDwellMs: number;
}

export interface SiteSkipSignal extends SignalBase {
  readonly name: 'site_skip';
  readonly direction: PagingDirection;
  readonly pagesViewed: number;
  readonly lastPageIndex: number;
  readonly totalDwellMs: number;
}

export type ViewportSignal = PageViewSignal | PageDwellSignal | SiteCompleteSignal | SiteSkipSignal;

/** Implemented by the app to back the viewport engine (feed sourcing, signals). */
export interface ViewportHost {
  readonly mode: ViewportMode;
  /** Feed only: resolve the next / previous site to show, or null at the end of the feed. */
  nextSite?(): Promise<{ siteId: string; buildId: string } | null>;
  previousSite?(): Promise<{ siteId: string; buildId: string; pageId?: string } | null>;
  /** Feed only: warm the next site's bundle (fetch, verify, decode). */
  prefetchNextSite?(): void;
  /** Standalone / embed end card: open this site in the WEBSTER feed. */
  openInFeed?(siteId: string): void;
  /** Receive analytics signals. The host batches and uploads them (not in Preview Mode). */
  signal(signal: ViewportSignal): void;
  /** Persisted scroll restoration store. */
  loadScroll(key: ScrollRestoreKey): ScrollRestoreEntry | null;
  saveScroll(key: ScrollRestoreKey, entry: ScrollRestoreEntry): void;
}
