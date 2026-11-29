/**
 * The paging state machine of viewport.md §3 as a pure reducer:
 *   step(state, event) → { state, effects }
 * No timers, no platform APIs, no randomness: time comes from `event.t`, ids from the adapter.
 * Row numbers in comments refer to the transition table of viewport.md §3.3.
 */
import { VIEWPORT_THRESHOLDS, type PagingDirection, type PagingInput, type ScrollRestoreKey, type SuppressReason, type TransitionTarget, type ViewportEdge, type PageEntry } from '@webster/wir';
import { endCardAnnouncement, landmarkLabel, newSiteAnnouncement, strings } from '../a11y.js';
import { firstLinear, homeMove, endMove, isLastLinear, lastLinear, linearCount, linearPosition, moveFor, nextLinearAfter, prevLinearBefore, resolveNavigate, type ResolvedMove } from './nav.js';
import type { Thresholds, Analytics, EngineConfig, EngineEffect, EngineEvent, EngineSite, EngineState, EntryKind, Metrics, PendingSite, SiteKey, StepResult } from './types.js';

// ------------------------------------------------------------------------------------------------
// Geometry helpers (exported for adapters and tests)
// ------------------------------------------------------------------------------------------------

/** `T = max(72, 0.12 · H)` (viewport.md §2). */
export function touchThreshold(viewportHeight: number, th: Thresholds = VIEWPORT_THRESHOLDS): number {
  return Math.max(th.touchOverscrollMinPx, th.touchOverscrollViewportRatio * viewportHeight);
}

/** viewport.md §1.1 with ε = 1. */
export function computeEdge(m: Metrics, eps: number = VIEWPORT_THRESHOLDS.edgeEpsilonPx): ViewportEdge | null {
  const atTop = m.scrollTop <= eps;
  const atBottom = m.scrollTop + m.clientHeight >= m.scrollHeight - eps;
  return atTop && atBottom ? 'both' : atTop ? 'top' : atBottom ? 'bottom' : null;
}

/** `r = scrollTop / (scrollHeight − clientHeight)`, 1 when not scrollable (V-10.1, V-13 maxScrollRatio). */
export function scrollRatio(m: Metrics): number {
  const range = m.scrollHeight - m.clientHeight;
  if (range <= VIEWPORT_THRESHOLDS.edgeEpsilonPx) return 1;
  return Math.min(1, Math.max(0, m.scrollTop / range));
}

/** V-4.5: wheel delta normalisation to px. `deltaMode` 0 = PIXEL, 1 = LINE, 2 = PAGE. */
export function normaliseWheelDelta(delta: number, deltaMode: number, viewportHeight: number, th: Thresholds = VIEWPORT_THRESHOLDS): number {
  if (deltaMode === 1) return delta * th.wheelLinePx;
  if (deltaMode === 2) return delta * viewportHeight;
  return delta;
}

/** V-8.3: `clamp(r / max(v, r / duration), 160, duration)`. */
export function dragCommitDuration(remainingPx: number, velocityPxPerMs: number, durationMs: number): number {
  if (durationMs <= 0) return 0;
  const r = Math.max(0, remainingPx);
  if (r === 0) return Math.min(160, durationMs);
  const v = Math.max(Math.abs(velocityPxPerMs), r / durationMs);
  return Math.round(Math.min(durationMs, Math.max(160, r / v)));
}

/** V-8.4: drag-follow translation `min(0.5 · overscrollPx, 0.4 · H)`. */
export function dragOffset(overscrollPx: number, viewportHeight: number): number {
  return Math.min(0.5 * Math.max(0, overscrollPx), 0.4 * viewportHeight);
}

export function siteKeyOf(site: Pick<EngineSite, 'siteId' | 'buildId'>): SiteKey {
  return `${site.siteId}:${site.buildId}`;
}

export function restoreKeyOf(site: Pick<EngineSite, 'siteId' | 'buildId'>, pageId: string): ScrollRestoreKey {
  return `${site.siteId}:${pageId}:${site.buildId}`;
}

// ------------------------------------------------------------------------------------------------
// Creation
// ------------------------------------------------------------------------------------------------

export function createEngine(cfg: EngineConfig): StepResult {
  const thresholds: Thresholds = { ...VIEWPORT_THRESHOLDS, ...(cfg.thresholds ?? {}) };
  let pageIndex = cfg.pageIndex ?? firstLinear(cfg.site);
  if (cfg.pageId !== undefined) {
    const i = cfg.site.pages.findIndex((p) => p.id === cfg.pageId);
    if (i >= 0) pageIndex = i;
  }
  pageIndex = Math.max(0, Math.min(pageIndex, Math.max(0, cfg.site.pages.length - 1)));
  const fg = cfg.foreground ?? true;
  const vis = cfg.visible ?? true;
  const feed = cfg.mode === 'feed';
  const state: EngineState = {
    name: 'idle',
    mode: cfg.mode,
    pageIndex,
    pageCount: linearCount(cfg.site),
    edge: null,
    direction: null,
    input: null,
    overscrollPx: 0,
    progress: 0,
    edgeSince: null,
    cooldownUntil: cfg.t,
    suppressed: [],
    target: null,
    viewportHeight: cfg.viewportHeight,
    hasPrevSite: feed ? (cfg.hasPrevSite ?? false) : false,
    hasNextSite: feed ? (cfg.hasNextSite ?? true) : false,
    onEndCard: false,
    site: cfg.site,
    visitId: cfg.visitId,
    surface: 'page',
    locale: cfg.locale ?? 'en',
    prefs: {
      reducedMotion: cfg.prefs?.reducedMotion ?? false,
      singleKeyShortcuts: cfg.prefs?.singleKeyShortcuts ?? true,
      wheelPaging: cfg.mode === 'embed' ? (cfg.prefs?.wheelPaging ?? false) : true,
      dataSaver: cfg.prefs?.dataSaver ?? false,
    },
    thresholds,
    metrics: null,
    wheel: { direction: null, samples: [] },
    queued: null,
    settleStart: null,
    entryKind: null,
    pending: null,
    awaitingSite: false,
    mounted: [pageIndex],
    nextSiteMounted: false,
    prefetched: false,
    lowMemory: false,
    analytics: {
      foreground: fg,
      visible: vis,
      embedVisible: true,
      lastInputAt: cfg.t,
      dwellMs: 0,
      accrueSince: fg && vis ? cfg.t : null,
      maxScrollRatio: 0,
      pageEnteredAt: cfg.t,
      pagesViewed: [cfg.site.pages[pageIndex]?.id ?? ''],
      visitDwellMs: 0,
      completed: false,
      bottomReached: false,
    },
    wakeAt: null,
  };
  const effects: EngineEffect[] = [{ type: 'mountPage', pageIndex, siteKey: siteKeyOf(cfg.site) }];
  if (fg && vis) effects.push(pageViewSignal(state, cfg.t, cfg.entry === 'restore' ? 'restore' : 'initial'));
  let s = state;
  if (feed && isLastLinear(s)) {
    s = { ...s, prefetched: true };
    effects.push({ type: 'prefetchNextSite', images: !s.prefs.dataSaver });
  }
  return { state: s, effects };
}

// ------------------------------------------------------------------------------------------------
// Signals and dwell (viewport.md §13)
// ------------------------------------------------------------------------------------------------

function base(s: EngineState, t: number) {
  return { siteId: s.site.siteId, buildId: s.site.buildId, mode: s.mode, visitId: s.visitId, at: t };
}

function pageViewSignal(s: EngineState, t: number, entry: PageEntry): EngineEffect {
  return {
    type: 'signal',
    signal: { ...base(s, t), name: 'page_view', pageId: s.site.pages[s.pageIndex]?.id ?? '', pageIndex: s.pageIndex, pageCount: s.pageCount, entry },
  };
}

function accruing(s: EngineState): boolean {
  const a = s.analytics;
  return s.surface === 'page' && s.name !== 'transitioning' && a.foreground && a.visible && (s.mode !== 'embed' || a.embedVisible);
}

/** Adds the running interval (capped at lastInput + dwellIdleCapMs) and restarts it at t. */
function accrue(s: EngineState, t: number): EngineState {
  const a = s.analytics;
  if (a.accrueSince === null) return s;
  const end = Math.min(t, a.lastInputAt + s.thresholds.dwellIdleCapMs);
  const add = Math.max(0, end - a.accrueSince);
  return { ...s, analytics: { ...a, dwellMs: a.dwellMs + add, accrueSince: t } };
}

/** Re-evaluates whether dwell is accruing after a state change. Call after `accrue`. */
function syncAccrual(s: EngineState, t: number): EngineState {
  const on = accruing(s);
  const a = s.analytics;
  if (on && a.accrueSince === null) return { ...s, analytics: { ...a, accrueSince: t } };
  if (!on && a.accrueSince !== null) return { ...s, analytics: { ...a, accrueSince: null } };
  return s;
}

function markInput(s: EngineState, t: number): EngineState {
  const s2 = accrue(s, t);
  return { ...s2, analytics: { ...s2.analytics, lastInputAt: t } };
}

function dwellSignal(s: EngineState, t: number): EngineEffect {
  const a = s.analytics;
  return {
    type: 'signal',
    signal: {
      ...base(s, t),
      name: 'page_dwell_ms',
      pageId: s.site.pages[s.pageIndex]?.id ?? '',
      pageIndex: s.pageIndex,
      value: Math.round(a.dwellMs),
      maxScrollRatio: Math.round(a.maxScrollRatio * 1000) / 1000,
    },
  };
}

function completeSignal(s: EngineState, t: number): EngineEffect {
  const a = s.analytics;
  return { type: 'signal', signal: { ...base(s, t), name: 'site_complete', pagesViewed: a.pagesViewed.length, totalDwellMs: Math.round(a.visitDwellMs + a.dwellMs) } };
}

function skipSignal(s: EngineState, t: number, direction: PagingDirection): EngineEffect {
  const a = s.analytics;
  return {
    type: 'signal',
    signal: { ...base(s, t), name: 'site_skip', direction, pagesViewed: a.pagesViewed.length, lastPageIndex: s.pageIndex, totalDwellMs: Math.round(a.visitDwellMs + a.dwellMs) },
  };
}

/** Emits site_complete when it became due (last page current, bottom reached, ≥ 1000 ms current). */
function maybeComplete(s: EngineState, t: number, fx: EngineEffect[]): EngineState {
  const a = s.analytics;
  if (a.completed || !a.bottomReached || !isLastLinear(s) || s.name === 'transitioning') return s;
  if (t - a.pageEnteredAt < s.thresholds.completeMinDwellMs) return s;
  const s2 = accrue(s, t);
  fx.push(completeSignal(s2, t));
  return { ...s2, analytics: { ...s2.analytics, completed: true } };
}

function withWake(s: EngineState): EngineState {
  let wake: number | null = null;
  if (s.name === 'settling' && s.settleStart !== null) wake = s.settleStart + s.thresholds.settleMs;
  const a = s.analytics;
  if (!a.completed && a.bottomReached && isLastLinear(s) && s.name !== 'transitioning') {
    const due = a.pageEnteredAt + s.thresholds.completeMinDwellMs;
    wake = wake === null ? due : Math.min(wake, due);
  }
  return wake === s.wakeAt ? s : { ...s, wakeAt: wake };
}

// ------------------------------------------------------------------------------------------------
// Visual / arming helpers
// ------------------------------------------------------------------------------------------------

function resetArm(s: EngineState, fx: EngineEffect[], visual = true): EngineState {
  if (visual && s.direction !== null && (s.progress > 0 || s.overscrollPx > 0)) fx.push({ type: 'overscrollVisual', direction: s.direction, progress: 0 });
  return { ...s, name: s.name === 'armed' ? 'atEdge' : s.name, direction: null, overscrollPx: 0, progress: 0, input: null, wheel: { direction: null, samples: [] } };
}

function isPagingEdge(edge: ViewportEdge | null, d: PagingDirection): boolean {
  if (edge === null) return false;
  return d === 'next' ? edge === 'bottom' || edge === 'both' : edge === 'top' || edge === 'both';
}

function crossesSite(t: TransitionTarget): boolean {
  return t.kind === 'nextSite' || t.kind === 'prevSite';
}

// ------------------------------------------------------------------------------------------------
// Commit (start a transition)
// ------------------------------------------------------------------------------------------------

function styleFor(s: EngineState, target: TransitionTarget): { style: 'slide' | 'crossfade' | 'zoom' | 'none'; durationMs: number } {
  const th = s.thresholds;
  let style: 'slide' | 'crossfade' | 'zoom' | 'none' = 'slide';
  let durationMs = th.transitionMs;
  if (target.kind === 'page') {
    const opt = s.site.pages[target.pageIndex]?.transition ?? 'auto';
    style = opt === 'none' ? 'none' : opt === 'fade' ? 'crossfade' : opt === 'zoom' ? 'zoom' : 'slide';
    durationMs = Math.min(450, Math.max(200, Math.round(s.site.pageMotionMs ?? th.transitionMs)));
  }
  if (style === 'none') return { style, durationMs: 0 };
  if (s.prefs.reducedMotion) return { style: 'crossfade', durationMs: Math.min(th.reducedMotionMaxMs, 100) };
  return { style, durationMs };
}

function commit(s0: EngineState, t: number, move: ResolvedMove, input: PagingInput, fx: EngineEffect[], releaseVelocity = 0): EngineState {
  let s = accrue(s0, t);
  const key = siteKeyOf(s.site);
  if (s.surface === 'page') {
    const pageId = s.site.pages[s.pageIndex]?.id ?? '';
    fx.push({ type: 'saveScroll', key: restoreKeyOf(s.site, pageId), pageIndex: s.pageIndex, siteKey: key });
  }
  let mounted = [...s.mounted];
  if (move.target.kind === 'page' && !mounted.includes(move.target.pageIndex)) {
    // A jump: keep only the current surface and the target mounted (≤ 3 at all times).
    for (const m of mounted) {
      if (m !== s.pageIndex) fx.push({ type: 'unmountPage', pageIndex: m, siteKey: key });
    }
    mounted = s.surface === 'page' ? [s.pageIndex] : [];
    mounted.push(move.target.pageIndex);
    fx.push({ type: 'mountPage', pageIndex: move.target.pageIndex, siteKey: key });
  }
  const { style, durationMs: base0 } = styleFor(s, move.target);
  let durationMs = base0;
  if (input === 'touch' && style === 'slide' && !s.prefs.reducedMotion) {
    const remaining = s.viewportHeight - dragOffset(s.overscrollPx, s.viewportHeight);
    const v = move.direction === 'next' ? releaseVelocity : -releaseVelocity;
    durationMs = dragCommitDuration(remaining, Math.max(0, v), base0);
  }
  fx.push({ type: 'startTransition', direction: move.direction, target: move.target, input, style, durationMs });
  s = {
    ...s,
    name: 'transitioning',
    direction: move.direction,
    input,
    target: move.target,
    entryKind: move.entry,
    overscrollPx: 0,
    progress: 0,
    wheel: { direction: null, samples: [] },
    mounted,
    pending: null,
    awaitingSite: false,
    settleStart: null,
  };
  return syncAccrual(s, t);
}

// ------------------------------------------------------------------------------------------------
// Settle (transitionEnd)
// ------------------------------------------------------------------------------------------------

function freshAnalytics(a: Analytics, t: number, pageId: string, keepVisit: boolean): Analytics {
  return {
    ...a,
    dwellMs: 0,
    accrueSince: null,
    maxScrollRatio: 0,
    pageEnteredAt: t,
    pagesViewed: keepVisit ? (a.pagesViewed.includes(pageId) ? a.pagesViewed : [...a.pagesViewed, pageId]) : [pageId],
    visitDwellMs: keepVisit ? a.visitDwellMs + a.dwellMs : 0,
    completed: keepVisit ? a.completed : false,
    bottomReached: false,
  };
}

function windowFor(site: EngineSite, cur: number, lowMemory: boolean): number[] {
  const w = [cur];
  const n = nextLinearAfter(site, cur);
  if (n !== null) w.push(n);
  if (!lowMemory) {
    const p = prevLinearBefore(site, cur);
    if (p !== null) w.push(p);
  }
  return w;
}

function settleInto(s0: EngineState, t: number, fx: EngineEffect[], dest: { surface: 'page'; pageIndex: number; position: 'top' | 'bottom' | 'restore'; entry: EntryKind } | { surface: 'endCard' }, newSite?: PendingSite): EngineState {
  let s = accrue(s0, t);
  const leavingPage = s.surface === 'page';
  // 1. page_dwell_ms for the outgoing page
  if (leavingPage) fx.push(dwellSignal(s, t));
  // 2. site_complete (if it became due) or site_skip
  if (newSite) {
    if (!s.analytics.completed) {
      if (dest.surface === 'page') fx.push(skipSignal(s, t, s.direction ?? 'next'));
    }
  } else if (dest.surface === 'endCard' && !s.analytics.completed) {
    const sx: EngineState = { ...s, analytics: { ...s.analytics, completed: true } };
    fx.push(completeSignal(sx, t));
    s = sx;
  }
  const prevSite = s.site;
  const prevKey = siteKeyOf(prevSite);
  if (newSite) {
    for (const m of s.mounted) fx.push({ type: 'unmountPage', pageIndex: m, siteKey: prevKey });
    s = {
      ...s,
      site: newSite.site,
      visitId: newSite.visitId,
      pageCount: linearCount(newSite.site),
      mounted: [],
      nextSiteMounted: false,
      prefetched: false,
      hasPrevSite: newSite.hasPrevSite ?? (s.direction === 'next' ? true : s.hasPrevSite),
      hasNextSite: newSite.hasNextSite ?? true,
    };
    fx.push({ type: 'siteChanged', site: newSite.site, visitId: newSite.visitId, previous: prevSite });
  }
  const key = siteKeyOf(s.site);
  if (dest.surface === 'page') {
    const pageId = s.site.pages[dest.pageIndex]?.id ?? '';
    const a = freshAnalytics(s.analytics, t, pageId, !newSite);
    s = {
      ...s,
      surface: 'page',
      onEndCard: false,
      pageIndex: dest.pageIndex,
      entryKind: dest.entry,
      analytics: a,
      edge: dest.position === 'top' ? 'top' : dest.position === 'bottom' ? 'bottom' : null,
      metrics: null,
    };
    // 3. page_view for the incoming page
    fx.push(pageViewSignal(s, t, dest.entry));
    // 4. focus, 5. announce
    fx.push({ type: 'focusPage', pageIndex: dest.pageIndex, surface: 'page' });
    const page = s.site.pages[dest.pageIndex]!;
    const label = landmarkLabel({ locale: s.locale, linearPosition: linearPosition(s.site, dest.pageIndex), linearCount: s.pageCount, title: page.title, hidden: !!page.hidden });
    fx.push({ type: 'announce', message: newSite ? newSiteAnnouncement({ locale: s.locale, siteTitle: s.site.title, ownerName: s.site.ownerName, pageLabel: label }) : label });
    // 6. mount / unmount the window around the new current page
    const want = windowFor(s.site, dest.pageIndex, s.lowMemory);
    const keep = s.mounted.filter((m) => want.includes(m));
    for (const m of s.mounted) if (!keep.includes(m)) fx.push({ type: 'unmountPage', pageIndex: m, siteKey: key });
    const mounted = keep.includes(dest.pageIndex) ? keep : [...keep, dest.pageIndex];
    if (!keep.includes(dest.pageIndex)) fx.push({ type: 'mountPage', pageIndex: dest.pageIndex, siteKey: key });
    s = { ...s, mounted };
    if (s.mode === 'feed' && isLastLinear(s) && !s.prefetched && s.hasNextSite) {
      s = { ...s, prefetched: true };
      fx.push({ type: 'prefetchNextSite', images: !s.prefs.dataSaver });
    }
  } else {
    s = { ...s, surface: 'endCard', onEndCard: true, edge: 'both', metrics: null, analytics: { ...s.analytics, dwellMs: 0, visitDwellMs: s.analytics.visitDwellMs + s.analytics.dwellMs, accrueSince: null } };
    fx.push({ type: 'focusPage', pageIndex: -1, surface: 'endCard' });
    fx.push({ type: 'announce', message: endCardAnnouncement(s.locale, s.mode) });
    // keep only the last page mounted behind the card
    const last = lastLinear(s.site);
    for (const m of s.mounted) if (m !== last) fx.push({ type: 'unmountPage', pageIndex: m, siteKey: key });
    s = { ...s, mounted: s.mounted.includes(last) ? [last] : [] };
  }
  s = {
    ...s,
    name: 'settling',
    settleStart: t,
    cooldownUntil: t + s.thresholds.wheelCooldownMs,
    edgeSince: t,
    target: null,
    pending: null,
    awaitingSite: false,
    overscrollPx: 0,
    progress: 0,
    input: null,
    wheel: { direction: null, samples: [] },
  };
  return syncAccrual(s, t);
}

function settleTarget(s: EngineState, t: number, fx: EngineEffect[]): EngineState {
  const target = s.target;
  if (!target) return s;
  if (target.kind === 'page') return settleInto(s, t, fx, { surface: 'page', pageIndex: target.pageIndex, position: target.entry, entry: s.entryKind ?? 'next' });
  if (target.kind === 'endCard') return settleInto(s, t, fx, { surface: 'endCard' });
  // site targets
  if (!s.pending) return { ...s, awaitingSite: true };
  const p = s.pending;
  return settleInto(s, t, fx, { surface: 'page', pageIndex: p.pageIndex, position: p.position, entry: p.entry }, p);
}

// ------------------------------------------------------------------------------------------------
// The reducer
// ------------------------------------------------------------------------------------------------

const PAGING_NEXT_KEYS = new Set(['PageDown', 'Space', 'ArrowDown']);
const PAGING_PREV_KEYS = new Set(['PageUp', 'ShiftSpace', 'ArrowUp']);

export function step(state: EngineState, event: EngineEvent): StepResult {
  const fx: EngineEffect[] = [];
  let s = reduce(state, event, fx);
  if ('t' in event) s = maybeComplete(s, event.t, fx);
  s = withWake(s);
  return { state: s, effects: fx };
}

function reduce(s: EngineState, e: EngineEvent, fx: EngineEffect[]): EngineState {
  const th = s.thresholds;
  switch (e.type) {
    // ---- scroll position ----------------------------------------------------------------------
    case 'scroll': {
      const m: Metrics = { scrollTop: e.scrollTop, scrollHeight: e.scrollHeight, clientHeight: e.clientHeight };
      let s2 = e.source === 'programmatic' ? accrue(s, e.t) : markInput(s, e.t);
      if (s.surface !== 'page') return s2;
      if (s.name === 'transitioning') return s2;
      const edge = computeEdge(m, th.edgeEpsilonPx);
      const ratio = scrollRatio(m);
      const a = s2.analytics;
      s2 = {
        ...s2,
        metrics: m,
        analytics: { ...a, maxScrollRatio: Math.max(a.maxScrollRatio, ratio), bottomReached: a.bottomReached || (isLastLinear(s2) && (edge === 'bottom' || edge === 'both')) },
      };
      s2 = preload(s2, m, ratio, fx);
      return applyEdge(s2, edge, e.t, fx);
    }
    case 'edge': {
      if (s.surface !== 'page' || s.name === 'transitioning') return s;
      return applyEdge(s, e.edge, e.t, fx);
    }
    case 'scrollEnd':
      if (s.name === 'scrolling' && s.edge === null) return { ...s, name: 'idle' }; // row 3
      return s;

    // ---- touch --------------------------------------------------------------------------------
    case 'gestureStart': {
      const s2 = markInput(s, e.t);
      if (e.pointers >= 2 && (s.name === 'atEdge' || s.name === 'armed')) return resetArm(s2, fx); // row 12
      return s2;
    }
    case 'gestureCancel': {
      if (s.name === 'atEdge' || s.name === 'armed') return resetArm(s, fx); // row 12
      return s;
    }
    case 'overscroll': {
      const s1 = markInput(s, e.t);
      if (s.name !== 'atEdge' && s.name !== 'armed') return s1;
      const d: PagingDirection = e.edge === 'bottom' ? 'next' : 'prev';
      if (!isPagingEdge(s.edge, d)) return s1;
      if (s.suppressed.length > 0) return resetArm(s1, fx); // V-3.1
      const move = moveFor(s1, d);
      if (!move) {
        // row 6: unavailable → rubber band only
        fx.push({ type: 'overscrollVisual', direction: d, progress: 0 });
        return { ...s1, name: 'atEdge', direction: d, input: 'touch', overscrollPx: e.distancePx, progress: 0 };
      }
      const T = touchThreshold(s.viewportHeight, th);
      const dist = Math.max(0, e.distancePx);
      const wasArmed = s.name === 'armed' && s.direction === d;
      let name: 'atEdge' | 'armed';
      if (wasArmed) name = dist < th.disarmRatio * T ? 'atEdge' : 'armed'; // rows 7/8
      else name = dist >= T ? 'armed' : 'atEdge'; // row 5
      const progress = name === 'armed' ? 1 : Math.min(1, dist / T);
      fx.push({ type: 'overscrollVisual', direction: d, progress });
      return { ...s1, name, direction: d, input: 'touch', overscrollPx: dist, progress, wheel: { direction: null, samples: [] } };
    }
    case 'release': {
      const s1 = markInput(s, e.t);
      if (s.name === 'armed' && s.direction && s.input === 'touch') {
        if (s.suppressed.length > 0) return resetArm(s1, fx);
        const move = moveFor(s1, s.direction);
        if (move) return commit(s1, e.t, move, 'touch', fx, e.velocityPxPerMs); // row 9
        return resetArm(s1, fx);
      }
      if (s.name === 'atEdge') {
        const d = s.direction;
        if (d && s.input === 'touch' && s.suppressed.length === 0) {
          const v = d === 'next' ? e.velocityPxPerMs : -e.velocityPxPerMs;
          const move = moveFor(s1, d);
          if (move && s.overscrollPx >= th.flingMinDistancePx && v >= th.flingVelocityPxPerMs) return commit(s1, e.t, move, 'touch', fx, e.velocityPxPerMs); // row 10
        }
        return resetArm(s1, fx); // row 11
      }
      return s1;
    }

    // ---- wheel --------------------------------------------------------------------------------
    case 'wheel': {
      const s1 = markInput(s, e.t);
      if (s.name !== 'atEdge') return s1; // rows 19, 24; idle/scrolling: native scroll
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.deltaY === 0) return s1; // V-4.5
      if (!s.prefs.wheelPaging) return s1; // V-6.14
      if (s.suppressed.length > 0) return resetArm(s1, fx);
      const d: PagingDirection = e.deltaY > 0 ? 'next' : 'prev';
      if (!isPagingEdge(s.edge, d)) return s1;
      const move = moveFor(s1, d);
      if (!move) return s1;
      if (e.t < s.cooldownUntil) return s1; // V-4.6 (2)
      if (s.edgeSince !== null && e.t - s.edgeSince < th.wheelEdgeLatchMs) return s1; // V-4.6 (3) edge latch
      const prev = s.wheel.direction === d ? s.wheel.samples : []; // V-4.6 (4) opposite delta resets
      const samples = [...prev.filter((x) => x.t > e.t - th.wheelWindowMs), { t: e.t, d: Math.abs(e.deltaY) }];
      const sum = samples.reduce((acc, x) => acc + x.d, 0);
      if (sum >= th.wheelDeltaPx) return commit({ ...s1, name: 'armed' }, e.t, move, 'wheel', fx); // row 13
      const progress = sum / th.wheelDeltaPx;
      fx.push({ type: 'overscrollVisual', direction: d, progress });
      return { ...s1, direction: d, input: 'wheel', progress, wheel: { direction: d, samples } }; // row 14
    }

    // ---- keyboard ----------------------------------------------------------------------------
    case 'key': {
      const s1 = markInput(s, e.t);
      if (e.repeat || e.consumedByTarget) return s1; // V-4.9
      if (s.name === 'transitioning') return s1; // row 19
      if (s.suppressed.length > 0) return s1; // V-3.1
      if (e.key === 'Home' || e.key === 'End') {
        const move = e.key === 'Home' ? homeMove(s1) : endMove(s1);
        return move ? commit(s1, e.t, move, 'key', fx) : s1; // row 16
      }
      if (e.key === 'j' || e.key === 'k') {
        if (s.mode !== 'feed' || !s.prefs.singleKeyShortcuts) return s1;
        const move = moveFor(s1, e.key === 'j' ? 'next' : 'prev');
        return move ? commit(s1, e.t, move, 'key', fx) : s1; // row 16
      }
      if (s.name !== 'atEdge') return s1; // edge keys only at an edge (row 15); otherwise native scroll
      const d: PagingDirection | null = PAGING_NEXT_KEYS.has(e.key) ? 'next' : PAGING_PREV_KEYS.has(e.key) ? 'prev' : null;
      if (!d || !isPagingEdge(s.edge, d)) return s1;
      const move = moveFor(s1, d);
      return move ? commit({ ...s1, name: 'armed' }, e.t, move, 'key', fx) : s1; // row 15
    }

    // ---- programmatic / assistive -------------------------------------------------------------
    case 'navigate': {
      const s1 = e.input === 'a11y' ? markInput(s, e.t) : s;
      if (s.name === 'transitioning') {
        if (s.suppressed.includes('modal')) {
          fx.push({ type: 'navigateRefused', code: 'modal' });
          return s1;
        }
        return { ...s1, queued: e }; // row 18
      }
      const r = resolveNavigate(s1, e.target, e.input);
      if (!r.ok) {
        fx.push({ type: 'navigateRefused', code: r.code });
        return s1;
      }
      return commit(s1, e.t, r, e.input, fx); // row 17
    }

    // ---- transitions --------------------------------------------------------------------------
    case 'transitionEnd': {
      if (s.name !== 'transitioning') return s;
      return settleTarget(s, e.t, fx); // rows 20/21
    }
    case 'siteReady': {
      if (s.name !== 'transitioning' || !s.target || !crossesSite(s.target)) return s;
      let pageIndex = firstLinear(e.site);
      let position: 'top' | 'bottom' | 'restore' = 'top';
      let entry: EntryKind = 'next';
      if (s.target.kind === 'prevSite') {
        const i = e.pageId !== undefined ? e.site.pages.findIndex((p) => p.id === e.pageId) : -1;
        if (i >= 0) {
          pageIndex = i;
          position = 'restore';
          entry = 'restore';
        } else {
          pageIndex = lastLinear(e.site);
          position = 'bottom';
          entry = 'prev';
        }
      }
      const pending: PendingSite = { site: e.site, visitId: e.visitId, pageIndex, position, entry, ...(e.hasPrevSite !== undefined ? { hasPrevSite: e.hasPrevSite } : {}), ...(e.hasNextSite !== undefined ? { hasNextSite: e.hasNextSite } : {}) };
      const s2 = { ...s, pending };
      return s.awaitingSite ? settleTarget(s2, e.t, fx) : s2;
    }
    case 'transitionFailed': {
      if (s.name !== 'transitioning') return s;
      if (e.reason === 'endOfFeed') {
        // row 21: the feed end card becomes current
        const s2 = settleInto({ ...s, hasNextSite: false }, e.t, fx, { surface: 'endCard' });
        return { ...s2, hasNextSite: false };
      }
      // row 22: the site stays current
      fx.push({ type: 'announce', message: strings(s.locale).loadFailed });
      const s2: EngineState = { ...s, name: 'settling', settleStart: e.t, target: null, pending: null, awaitingSite: false, cooldownUntil: e.t + th.wheelCooldownMs, edgeSince: e.t };
      return syncAccrual(s2, e.t);
    }
    case 'tick': {
      if (s.name === 'settling' && s.settleStart !== null && e.t >= s.settleStart + th.settleMs) {
        // row 23
        let s2: EngineState = { ...s, name: s.edge !== null ? 'atEdge' : 'idle', settleStart: null, direction: null };
        const q = s.queued;
        if (q) {
          s2 = { ...s2, queued: null };
          return reduce(s2, { ...q, t: e.t }, fx);
        }
        return s2;
      }
      return accrue(s, e.t);
    }

    // ---- environment --------------------------------------------------------------------------
    case 'resize': {
      // V-3.4 (keyboard resizes are filtered by the adapter, V-7.6)
      return { ...s, viewportHeight: e.height };
    }
    case 'siteBounds': {
      if (s.mode !== 'feed') return s; // row 25
      return { ...s, hasPrevSite: e.hasPrev, hasNextSite: e.hasNext };
    }
    case 'suppress': {
      const has = s.suppressed.includes(e.reason);
      if (e.active === has) return s;
      const suppressed: SuppressReason[] = e.active ? [...s.suppressed, e.reason] : s.suppressed.filter((r) => r !== e.reason);
      let s2: EngineState = { ...s, suppressed };
      if (e.active && (s.name === 'atEdge' || s.name === 'armed')) s2 = resetArm(s2, fx); // row 26, V-3.1
      return s2;
    }
    case 'visibility': {
      const s1 = accrue(s, e.t);
      const wasActive = s.analytics.foreground && s.analytics.visible;
      const nowActive = e.foreground && e.visible;
      let s2: EngineState = { ...s1, analytics: { ...s1.analytics, foreground: e.foreground, visible: e.visible } };
      if (wasActive && !nowActive && s.surface === 'page') {
        fx.push(dwellSignal(s2, e.t));
        fx.push({ type: 'saveScroll', key: restoreKeyOf(s.site, s.site.pages[s.pageIndex]?.id ?? ''), pageIndex: s.pageIndex, siteKey: siteKeyOf(s.site) });
        s2 = { ...s2, analytics: { ...s2.analytics, visitDwellMs: s2.analytics.visitDwellMs + s2.analytics.dwellMs, dwellMs: 0 } };
      }
      if (!wasActive && nowActive && s.surface === 'page' && s.name !== 'transitioning') {
        fx.push(pageViewSignal(s2, e.t, 'resume'));
        s2 = { ...s2, analytics: { ...s2.analytics, lastInputAt: e.t } };
      }
      return syncAccrual(s2, e.t);
    }
    case 'embedVisibility': {
      const s1 = accrue(s, e.t);
      return syncAccrual({ ...s1, analytics: { ...s1.analytics, embedVisible: e.ratio >= 0.5 } }, e.t);
    }
    case 'prefs': {
      const prefs = { ...s.prefs, ...e.prefs };
      if (s.mode !== 'embed') prefs.wheelPaging = true;
      return { ...s, prefs, locale: e.locale ?? s.locale };
    }
    case 'memoryPressure': {
      if (e.active === s.lowMemory) return s;
      let s2: EngineState = { ...s, lowMemory: e.active };
      if (e.active && s.surface === 'page') {
        const want = windowFor(s.site, s.pageIndex, true);
        const key = siteKeyOf(s.site);
        for (const m of s.mounted) if (!want.includes(m)) fx.push({ type: 'unmountPage', pageIndex: m, siteKey: key });
        s2 = { ...s2, mounted: s.mounted.filter((m) => want.includes(m)) };
      }
      return s2;
    }
    case 'replaceSite': {
      // V-6.11: keep the current page by id, or the nearest index.
      const curId = s.site.pages[s.pageIndex]?.id;
      let idx = curId !== undefined ? e.site.pages.findIndex((p) => p.id === curId) : -1;
      if (idx < 0) idx = Math.max(0, Math.min(s.pageIndex, e.site.pages.length - 1));
      const oldKey = siteKeyOf(s.site);
      const newKey = siteKeyOf(e.site);
      for (const m of s.mounted) fx.push({ type: 'unmountPage', pageIndex: m, siteKey: oldKey });
      fx.push({ type: 'mountPage', pageIndex: idx, siteKey: newKey });
      return { ...s, site: e.site, pageIndex: idx, pageCount: linearCount(e.site), mounted: [idx], nextSiteMounted: false, metrics: null };
    }
    case 'dispose': {
      const s1 = accrue(s, e.t);
      if (s.surface === 'page') {
        fx.push(dwellSignal(s1, e.t));
        fx.push({ type: 'saveScroll', key: restoreKeyOf(s.site, s.site.pages[s.pageIndex]?.id ?? ''), pageIndex: s.pageIndex, siteKey: siteKeyOf(s.site) });
      }
      return { ...s1, analytics: { ...s1.analytics, accrueSince: null, dwellMs: 0 } };
    }
  }
  return s;
}

/** Rows 1, 2 and 4 (+ edge refresh while atEdge/armed/settling). */
function applyEdge(s: EngineState, edge: ViewportEdge | null, t: number, fx: EngineEffect[]): EngineState {
  switch (s.name) {
    case 'idle':
    case 'scrolling':
      if (edge === null) return { ...s, name: 'scrolling', edge: null, edgeSince: null }; // row 1
      return { ...s, name: 'atEdge', edge, edgeSince: t, direction: null, progress: 0, overscrollPx: 0 }; // row 2
    case 'atEdge':
    case 'armed':
      if (edge === null) {
        const r = resetArm(s, fx);
        return { ...r, name: 'scrolling', edge: null, edgeSince: null, direction: null }; // row 4
      }
      if (edge !== s.edge) {
        const keepsSince = (s.edge === 'both' || edge === 'both') && s.edgeSince !== null;
        return { ...s, edge, edgeSince: keepsSince ? s.edgeSince : t };
      }
      return s;
    case 'settling':
      if (edge === s.edge) return s;
      return { ...s, edge, edgeSince: edge === null ? null : s.edgeSince ?? t };
    default:
      return s;
  }
}

/** V-10.1 / V-10.2 / V-10.4 preload planner, run on every scroll measurement of the current page. */
function preload(s: EngineState, m: Metrics, ratio: number, fx: EngineEffect[]): EngineState {
  const key = siteKeyOf(s.site);
  let mounted = s.mounted;
  const next = nextLinearAfter(s.site, s.pageIndex);
  if (next !== null && ratio >= s.thresholds.preloadScrollRatio && !mounted.includes(next)) {
    mounted = [...mounted, next];
    fx.push({ type: 'mountPage', pageIndex: next, siteKey: key });
  }
  const prev = prevLinearBefore(s.site, s.pageIndex);
  if (prev !== null && !s.lowMemory && m.scrollTop <= 0.5 * s.viewportHeight && !mounted.includes(prev)) {
    mounted = [...mounted, prev];
    fx.push({ type: 'mountPage', pageIndex: prev, siteKey: key });
  }
  let s2 = mounted === s.mounted ? s : { ...s, mounted };
  if (s.mode === 'feed' && next === null && isLastLinear(s) && s.hasNextSite && ratio >= s.thresholds.preloadScrollRatio && !s.nextSiteMounted) {
    s2 = { ...s2, nextSiteMounted: true };
    fx.push({ type: 'mountNextSite' });
  }
  return s2;
}

export { resolveNavigate };
