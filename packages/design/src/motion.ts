/**
 * Motion and reduced motion (design.md §12, viewport.md §8.1).
 */
import type { PageTransition } from '@webster/wir';

/** What kind of property an animation drives (D-12.1: only transform and opacity, plus color changes). */
export type AnimationKind = 'transform' | 'opacity' | 'color';

export const REDUCED_MOTION_OPACITY_CAP_MS = 120;
export const NON_LOOPING_MAX_MS = 2000;
export const PAGE_MOTION_MIN_MS = 200;
export const PAGE_MOTION_MAX_MS = 450;
export const PAGE_MOTION_DEFAULT_MS = 320;
export const REDUCED_PAGE_FADE_MS = 100;
export const PAUSE_REQUIRED_AFTER_MS = 5000;

export interface MotionRequest {
  readonly kind: AnimationKind;
  readonly durationMs: number;
  /** Looping or auto-advancing animation (carousel autoplay, looping animation). */
  readonly looping?: boolean;
  /** Scroll-linked or parallax effect. */
  readonly scrollLinked?: boolean;
}

export interface ResolvedMotion {
  /** Final duration; 0 means "jump to the end state". */
  readonly durationMs: number;
  /** Whether the animation runs at all (scroll-linked / looping animations are disabled under reduced motion). */
  readonly enabled: boolean;
}

/**
 * D-12.4: under reduced motion every component animation duration becomes 0, except opacity fades,
 * which are capped at 120 ms; scroll-linked, parallax and auto-advancing animations are disabled.
 * D-9.3: color transitions are instant under reduced motion.
 */
export function resolveMotion(req: MotionRequest, reducedMotion: boolean): ResolvedMotion {
  const d = Math.max(0, Math.round(req.durationMs));
  if (!reducedMotion) return { durationMs: d, enabled: true };
  if (req.scrollLinked || req.looping) return { durationMs: 0, enabled: false };
  if (req.kind === 'opacity') return { durationMs: Math.min(d, REDUCED_MOTION_OPACITY_CAP_MS), enabled: true };
  return { durationMs: 0, enabled: true };
}

/** D-12.3: looping / auto-advancing content longer than 5 s needs a pause control. */
export function needsPauseControl(totalDurationMs: number, looping: boolean): boolean {
  return looping || totalDurationMs > PAUSE_REQUIRED_AFTER_MS;
}

/** D-12.4 (3): autoplay video and animated images start paused under reduced motion (also under data saver, D-13.8). */
export function autoplayAllowed(o: { reducedMotion: boolean; dataSaver: boolean; muted: boolean; inView: boolean }): boolean {
  return o.muted && o.inView && !o.reducedMotion && !o.dataSaver;
}

/** viewport.md V-8.2: page motion token clamped to [200, 450] ms. */
export function clampPageMotion(ms: number | undefined): number {
  if (ms === undefined || !Number.isFinite(ms)) return PAGE_MOTION_DEFAULT_MS;
  return Math.min(PAGE_MOTION_MAX_MS, Math.max(PAGE_MOTION_MIN_MS, Math.round(ms)));
}

export type TransitionStyle = 'slide' | 'crossfade' | 'zoom' | 'none';

/** viewport.md V-8.0 / V-8.6: per-page transition style and duration. */
export function pageTransition(
  option: PageTransition | undefined,
  o: { reducedMotion: boolean; pageMotionMs?: number },
): { style: TransitionStyle; durationMs: number } {
  const opt = option ?? 'auto';
  if (opt === 'none') return { style: 'none', durationMs: 0 };
  if (o.reducedMotion) return { style: 'crossfade', durationMs: REDUCED_PAGE_FADE_MS };
  const durationMs = clampPageMotion(o.pageMotionMs);
  if (opt === 'fade') return { style: 'crossfade', durationMs };
  if (opt === 'zoom') return { style: 'zoom', durationMs };
  return { style: 'slide', durationMs };
}

/** Standard easing of page transitions (viewport.md V-8.1). Sites cannot change it. */
export const PAGE_EASING = 'cubic-bezier(0.2,0,0,1)';
