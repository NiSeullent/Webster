/**
 * Page order, availability and navigation targets (viewport.md §1.2, §4.4, §5, V-1.6).
 */
import type { PageTarget, PagingDirection, PagingInput, TransitionTarget } from '@webster/wir';
import type { EngineSite, EngineState, EntryKind, NavigateRefusal } from './types.js';

/** Authored indices of the non-hidden pages, in order. */
export function linearIndices(site: EngineSite): number[] {
  const out: number[] = [];
  site.pages.forEach((p, i) => {
    if (!p.hidden) out.push(i);
  });
  return out;
}

export function linearCount(site: EngineSite): number {
  return linearIndices(site).length;
}

/** Position of an authored index in the linear order, −1 for hidden pages. */
export function linearPosition(site: EngineSite, pageIndex: number): number {
  return linearIndices(site).indexOf(pageIndex);
}

export function firstLinear(site: EngineSite): number {
  return linearIndices(site)[0] ?? 0;
}

export function lastLinear(site: EngineSite): number {
  const l = linearIndices(site);
  return l[l.length - 1] ?? 0;
}

export function nextLinearAfter(site: EngineSite, pageIndex: number): number | null {
  for (let i = pageIndex + 1; i < site.pages.length; i++) if (!site.pages[i]!.hidden) return i;
  return null;
}

export function prevLinearBefore(site: EngineSite, pageIndex: number): number | null {
  for (let i = Math.min(pageIndex, site.pages.length) - 1; i >= 0; i--) if (!site.pages[i]!.hidden) return i;
  return null;
}

export function isLastLinear(s: Pick<EngineState, 'site' | 'pageIndex' | 'surface'>): boolean {
  return s.surface === 'page' && !s.site.pages[s.pageIndex]?.hidden && nextLinearAfter(s.site, s.pageIndex) === null;
}

export interface ResolvedMove {
  readonly direction: PagingDirection;
  readonly target: TransitionTarget;
  readonly entry: EntryKind;
}

/** The surface `next` leads to from the current surface (table §1.2), or null when unavailable. */
export function nextMove(s: EngineState): ResolvedMove | null {
  if (s.surface === 'endCard') return null;
  const j = nextLinearAfter(s.site, s.pageIndex);
  if (j !== null) return { direction: 'next', target: { kind: 'page', pageIndex: j, entry: 'top' }, entry: 'next' };
  if (s.mode === 'feed') {
    if (s.hasNextSite) return { direction: 'next', target: { kind: 'nextSite' }, entry: 'next' };
    return { direction: 'next', target: { kind: 'endCard' }, entry: 'next' };
  }
  return { direction: 'next', target: { kind: 'endCard' }, entry: 'next' };
}

/** The surface `prev` leads to (§1.2, §5), or null when unavailable. */
export function prevMove(s: EngineState): ResolvedMove | null {
  if (s.surface === 'endCard') {
    return { direction: 'prev', target: { kind: 'page', pageIndex: lastLinear(s.site), entry: 'bottom' }, entry: 'prev' };
  }
  const j = prevLinearBefore(s.site, s.pageIndex);
  if (j !== null) return { direction: 'prev', target: { kind: 'page', pageIndex: j, entry: 'bottom' }, entry: 'prev' };
  if (s.mode === 'feed' && s.hasPrevSite) return { direction: 'prev', target: { kind: 'prevSite' }, entry: 'prev' };
  return null;
}

export function moveFor(s: EngineState, d: PagingDirection): ResolvedMove | null {
  return d === 'next' ? nextMove(s) : prevMove(s);
}

function jumpTo(s: EngineState, pageIndex: number): ResolvedMove | null {
  if (s.surface === 'page' && pageIndex === s.pageIndex) return null;
  const cur = s.surface === 'endCard' ? s.site.pages.length : s.pageIndex;
  return { direction: pageIndex >= cur ? 'next' : 'prev', target: { kind: 'page', pageIndex, entry: 'top' }, entry: 'jump' };
}

export function homeMove(s: EngineState): ResolvedMove | null {
  return jumpTo(s, firstLinear(s.site));
}

export function endMove(s: EngineState): ResolvedMove | null {
  return jumpTo(s, lastLinear(s.site));
}

export type NavigateResolution = ({ readonly ok: true } & ResolvedMove) | { readonly ok: false; readonly code: NavigateRefusal };

/**
 * viewport.md §4.4: `navigate` bypasses thresholds, edges and the wheel cooldown, but not `modal`.
 * Site code (`programmatic`) never leaves the site: `next` on the last page is `not_supported` in Feed and
 * goes to the end card elsewhere. Viewer-driven host controls (`a11y`: skip control, screen-reader actions,
 * page indicators) may move to another site in Feed.
 */
export function resolveNavigate(s: EngineState, target: PageTarget | 'nextSite' | 'prevSite', input: Extract<PagingInput, 'programmatic' | 'a11y'>): NavigateResolution {
  if (s.suppressed.includes('modal')) return { ok: false, code: 'modal' };
  const ok = (m: ResolvedMove | null, refusal: NavigateRefusal = 'unavailable'): NavigateResolution => (m ? { ok: true, ...m } : { ok: false, code: refusal });
  const leavesSite = (m: ResolvedMove | null) => m !== null && (m.target.kind === 'nextSite' || m.target.kind === 'prevSite');
  if (target === 'nextSite' || target === 'prevSite') {
    if (s.mode !== 'feed' || input !== 'a11y') return { ok: false, code: 'not_supported' };
    if (target === 'nextSite') return s.hasNextSite ? ok({ direction: 'next', target: { kind: 'nextSite' }, entry: 'next' }) : { ok: false, code: 'unavailable' };
    return s.hasPrevSite ? ok({ direction: 'prev', target: { kind: 'prevSite' }, entry: 'prev' }) : { ok: false, code: 'unavailable' };
  }
  if (target === 'next' || target === 'prev') {
    const m = target === 'next' ? nextMove(s) : prevMove(s);
    if (input === 'programmatic' && (leavesSite(m) || (s.mode === 'feed' && m?.target.kind === 'endCard'))) return { ok: false, code: 'not_supported' };
    if (!m && target === 'prev' && s.mode === 'feed' && input === 'programmatic') return { ok: false, code: 'not_supported' };
    return ok(m);
  }
  if (target === 'first') return ok(homeMove(s), 'same');
  if (target === 'last') return ok(endMove(s), 'same');
  const idx = s.site.pages.findIndex((p) => p.id === target.pageId);
  if (idx < 0) return { ok: false, code: 'not_found' };
  return ok(jumpTo(s, idx), 'same');
}
