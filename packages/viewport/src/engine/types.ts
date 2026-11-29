/**
 * Engine-level types. They extend the frozen host.ts contract (`ViewportState`, `ViewportEvent`,
 * `ViewportEffect`) additively: every host event and effect is accepted / produced unchanged, and the
 * engine adds the few events and effect fields a complete adapter needs (site handover in Feed Mode,
 * visibility for dwell, preferences, memory pressure, hot reload).
 */
import type {
  ColorModeLock,
  PageEntry,
  PageTarget,
  PageTransition,
  PagingDirection,
  PagingInput,
  ScrollRestoreKey,
  TransitionTarget,
  ViewportEffect,
  ViewportEvent,
  ViewportMode,
  ViewportSignal,
  ViewportState,
  ViewportThresholds,
} from '@webster/wir';

/** Numeric view of `VIEWPORT_THRESHOLDS` (the host.ts constant has literal types). */
export type Thresholds = { readonly [K in keyof ViewportThresholds]: number };

export interface EnginePage {
  /** WIR page id (PageKey). */
  readonly id: string;
  readonly title: string;
  /** Outside the linear order (viewport.md V-1.6). */
  readonly hidden?: boolean;
  /** WIR `transition` option of the page (V-8.0). */
  readonly transition?: PageTransition;
  readonly colorMode?: ColorModeLock;
  readonly slug?: string;
}

export interface EngineSite {
  readonly siteId: string;
  /** `bld_…`, or `preview` in Preview Mode. */
  readonly buildId: string;
  readonly title: string;
  readonly ownerName?: string;
  /** Authored order, hidden pages included. */
  readonly pages: readonly EnginePage[];
  /** Resolved `motion.page` token in ms (V-8.2, clamped to [200, 450]). */
  readonly pageMotionMs?: number;
}

/**
 * End card Follow button state, from the host (it knows the viewer's relation to the owner): `follow` (default),
 * `following` (pressed; activating it asks the host to unfollow) or `hidden` (the viewer owns the site).
 */
export type EndCardFollow = 'follow' | 'following' | 'hidden';

/** End card service actions the host performs. */
export type EndCardAction = 'follow' | 'unfollow' | 'share';

/** What the viewer sees: a page, or the end card (Standalone/Embed/Preview end of site, Feed end of feed). */
export type Surface = 'page' | 'endCard';

/** Kind of the page entry for `page_view.entry` and positioning. */
export type EntryKind = Exclude<PageEntry, 'initial' | 'resume'>;

export interface EnginePrefs {
  readonly reducedMotion: boolean;
  /** `Viewer.singleKeyShortcuts` (WCAG 2.1.4): j/k in Feed. */
  readonly singleKeyShortcuts: boolean;
  /** Embed Mode wheel paging (`?wheel=1`, V-6.14). Always true in other modes. */
  readonly wheelPaging: boolean;
  /** `Viewer.dataSaver` (V-10.6). */
  readonly dataSaver: boolean;
}

export interface Analytics {
  readonly foreground: boolean;
  readonly visible: boolean;
  /** Embed: iframe ≥ 50 % visible (V-6.18). */
  readonly embedVisible: boolean;
  readonly lastInputAt: number;
  /** Dwell of the current page since it became current (or since the last page_dwell flush). */
  readonly dwellMs: number;
  /** Start of the running accrual interval, null when not accruing. */
  readonly accrueSince: number | null;
  readonly maxScrollRatio: number;
  readonly pageEnteredAt: number;
  /** Distinct page ids current during the visit (V-13.3). */
  readonly pagesViewed: readonly string[];
  /** Dwell of the visit excluding the running page. */
  readonly visitDwellMs: number;
  readonly completed: boolean;
  /** The last page's bottom edge has been reached while it is current. */
  readonly bottomReached: boolean;
}

export interface Metrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

export interface PendingSite {
  readonly site: EngineSite;
  readonly visitId: string;
  readonly pageIndex: number;
  readonly position: 'top' | 'bottom' | 'restore';
  readonly entry: EntryKind;
  readonly hasPrevSite?: boolean;
  readonly hasNextSite?: boolean;
}

export interface EngineState extends ViewportState {
  readonly site: EngineSite;
  readonly visitId: string;
  readonly surface: Surface;
  readonly locale: string;
  readonly prefs: EnginePrefs;
  readonly thresholds: Thresholds;
  readonly metrics: Metrics | null;
  readonly wheel: { readonly direction: PagingDirection | null; readonly samples: readonly { readonly t: number; readonly d: number }[] };
  /** One-slot queue of a navigate received while transitioning (row 18). */
  readonly queued: Extract<ViewportEvent, { type: 'navigate' }> | null;
  readonly settleStart: number | null;
  /** Kind of the committed page entry, for page_view. */
  readonly entryKind: EntryKind | null;
  /** Site transition: the resolved next/previous site, once known. */
  readonly pending: PendingSite | null;
  /** Site transition: the animation ended but the site is not resolved yet (feed loading card current). */
  readonly awaitingSite: boolean;
  /** Mounted page indices (authored indices) of the current site. */
  readonly mounted: readonly number[];
  readonly nextSiteMounted: boolean;
  readonly prefetched: boolean;
  readonly lowMemory: boolean;
  readonly analytics: Analytics;
  /** The adapter should deliver a `tick` at this time (settling end, site_complete due). */
  readonly wakeAt: number | null;
}

/** Engine events: every host.ts `ViewportEvent` plus the additive ones below. */
export type EngineEvent =
  | ViewportEvent
  /** Feed: the adapter resolved the site of a committed `nextSite` / `prevSite` transition. */
  | {
      readonly type: 'siteReady';
      readonly t: number;
      readonly site: EngineSite;
      /** Fresh client-generated visit id (a site shown again is a fresh visit). */
      readonly visitId: string;
      /** Previous site: page to restore (`previousSite().pageId`). */
      readonly pageId?: string;
      readonly hasPrevSite?: boolean;
      readonly hasNextSite?: boolean;
    }
  /** App foreground / document visibility (V-13.1). */
  | { readonly type: 'visibility'; readonly t: number; readonly foreground: boolean; readonly visible: boolean }
  /** Embed: IntersectionObserver ratio (V-6.18). */
  | { readonly type: 'embedVisibility'; readonly t: number; readonly ratio: number }
  | { readonly type: 'prefs'; readonly t: number; readonly prefs: Partial<EnginePrefs>; readonly locale?: string }
  /** OS memory warning (V-10.6). */
  | { readonly type: 'memoryPressure'; readonly t: number; readonly active: boolean }
  /** Preview hot reload: same site, new build (V-6.11). */
  | { readonly type: 'replaceSite'; readonly t: number; readonly site: EngineSite }
  /** The instance is disposed: final page_dwell_ms (V-13). */
  | { readonly type: 'dispose'; readonly t: number };

/** `siteId:buildId`, identifying which site a mount effect refers to. */
export type SiteKey = `${string}:${string}`;

/** Engine effects: host.ts `ViewportEffect`s, some with extra fields, plus a few additive ones. */
export type EngineEffect =
  | Exclude<ViewportEffect, { type: 'mountPage' } | { type: 'unmountPage' } | { type: 'focusPage' } | { type: 'prefetchNextSite' } | { type: 'saveScroll' }>
  | { readonly type: 'mountPage'; readonly pageIndex: number; readonly siteKey: SiteKey }
  | { readonly type: 'unmountPage'; readonly pageIndex: number; readonly siteKey: SiteKey }
  | { readonly type: 'focusPage'; readonly pageIndex: number; readonly surface: Surface }
  | { readonly type: 'prefetchNextSite'; readonly images: boolean }
  | { readonly type: 'saveScroll'; readonly key: ScrollRestoreKey; readonly pageIndex: number; readonly siteKey: SiteKey }
  /** Feed: mount the next site's page 0 as the "next" surface (V-10.4). */
  | { readonly type: 'mountNextSite' }
  /** The current site changed (after a site transition settles). */
  | { readonly type: 'siteChanged'; readonly site: EngineSite; readonly visitId: string; readonly previous: EngineSite }
  /** A navigate the engine refused (programmatic next past the last page in Feed, unknown page id …). */
  | { readonly type: 'navigateRefused'; readonly code: NavigateRefusal };

export type NavigateRefusal = 'not_supported' | 'not_found' | 'unavailable' | 'modal' | 'same';

export interface StepResult {
  readonly state: EngineState;
  readonly effects: readonly EngineEffect[];
}

export interface EngineConfig {
  readonly mode: ViewportMode;
  readonly site: EngineSite;
  readonly visitId: string;
  /** Host clock at creation. */
  readonly t: number;
  /** Canvas height H. */
  readonly viewportHeight: number;
  /** Initial page: page id (deep link) or authored index; default the first linear page. */
  readonly pageId?: string;
  readonly pageIndex?: number;
  /** `restore` when the entry restores a saved position (history, app restoration). Default `initial`. */
  readonly entry?: 'initial' | 'restore';
  readonly hasPrevSite?: boolean;
  readonly hasNextSite?: boolean;
  readonly locale?: string;
  readonly prefs?: Partial<EnginePrefs>;
  /** Override thresholds (tests only, viewport.md §2). */
  readonly thresholds?: Partial<Thresholds>;
  /** Initial foreground/visibility (default true). */
  readonly foreground?: boolean;
  readonly visible?: boolean;
}

export type { PageTarget, PagingDirection, PagingInput, TransitionTarget, ViewportSignal };
