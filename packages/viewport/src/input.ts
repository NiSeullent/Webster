/**
 * Platform-neutral input adapters shared by the web and native bindings (viewport.md §4, §7):
 * touch axis lock, overscroll distance and release velocity; wheel stream gating for nested scrollers;
 * keyboard mapping.
 */
import { VIEWPORT_THRESHOLDS, type PagingKey } from '@webster/wir';

export interface EdgeState {
  readonly atTop: boolean;
  readonly atBottom: boolean;
}

export interface TouchMoveResult {
  readonly axis: 'x' | 'y' | null;
  /** Overscroll to report to the engine, or null. Distance 0 is reported once when travel returns inside. */
  readonly overscroll: { readonly edge: 'top' | 'bottom'; readonly distancePx: number } | null;
}

export interface TouchTrackerOptions {
  readonly axisLockSlopPx?: number;
  readonly velocitySampleWindowMs?: number;
  /** Width of the OS back-gesture zone at the left/right screen edges (V-4.4). */
  readonly osEdgeZonePx?: number;
}

/**
 * Tracks one touch gesture: axis lock after 8 px (V-4.1), raw finger travel beyond the page scroller's
 * edge (V-4.2), velocity over the last 100 ms (V-4.3, positive toward next = finger moving up).
 */
export class TouchTracker {
  private readonly slop: number;
  private readonly window: number;
  private readonly osZone: number;
  private active = false;
  private startX = 0;
  private startY = 0;
  private axisLocked: 'x' | 'y' | null = null;
  private samples: { t: number; y: number }[] = [];
  private anchorBottom: number | null = null;
  private anchorTop: number | null = null;
  private lastEdge: 'top' | 'bottom' | null = null;
  private lastDist = 0;
  /** The gesture was consumed by a nested vertical scroller (V-7.4) or a horizontal capturer. */
  consumed = false;
  /** More than one pointer took part (pinch). */
  multi = false;
  /** The gesture started in the OS edge zone. */
  inOsEdgeZone = false;

  constructor(opts: TouchTrackerOptions = {}) {
    this.slop = opts.axisLockSlopPx ?? VIEWPORT_THRESHOLDS.axisLockSlopPx;
    this.window = opts.velocitySampleWindowMs ?? VIEWPORT_THRESHOLDS.velocitySampleWindowMs;
    this.osZone = opts.osEdgeZonePx ?? 20;
  }

  get isActive(): boolean {
    return this.active;
  }

  get axis(): 'x' | 'y' | null {
    return this.axisLocked;
  }

  start(t: number, x: number, y: number, edge: EdgeState, screenWidth = Infinity, pointers = 1): void {
    this.active = true;
    this.startX = x;
    this.startY = y;
    this.axisLocked = null;
    this.samples = [{ t, y }];
    this.anchorBottom = edge.atBottom ? y : null;
    this.anchorTop = edge.atTop ? y : null;
    this.lastEdge = null;
    this.lastDist = 0;
    this.consumed = false;
    this.multi = pointers > 1;
    this.inOsEdgeZone = x <= this.osZone || x >= screenWidth - this.osZone;
  }

  addPointer(): void {
    this.multi = true;
  }

  move(t: number, x: number, y: number, edge: EdgeState): TouchMoveResult {
    if (!this.active) return { axis: null, overscroll: null };
    this.samples.push({ t, y });
    while (this.samples.length > 2 && t - this.samples[0]!.t > this.window) this.samples.shift();
    if (this.axisLocked === null) {
      const dx = x - this.startX;
      const dy = y - this.startY;
      if (Math.hypot(dx, dy) >= this.slop) this.axisLocked = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    if (this.axisLocked !== 'y' || this.consumed || this.multi) return { axis: this.axisLocked, overscroll: null };
    // Anchors: the finger position at the moment the scroller was first observed at the edge in this gesture.
    if (edge.atBottom) this.anchorBottom ??= y;
    else this.anchorBottom = null;
    if (edge.atTop) this.anchorTop ??= y;
    else this.anchorTop = null;
    const bottomDist = this.anchorBottom !== null ? Math.max(0, this.anchorBottom - y) : 0;
    const topDist = this.anchorTop !== null ? Math.max(0, y - this.anchorTop) : 0;
    let out: TouchMoveResult['overscroll'] = null;
    if (bottomDist > 0) out = { edge: 'bottom', distancePx: bottomDist };
    else if (topDist > 0) out = { edge: 'top', distancePx: topDist };
    else if (this.lastEdge && this.lastDist > 0) out = { edge: this.lastEdge, distancePx: 0 };
    if (out) {
      this.lastEdge = out.edge;
      this.lastDist = out.distancePx;
    }
    return { axis: this.axisLocked, overscroll: out };
  }

  /** Release velocity in px/ms, positive toward next (finger moving up). */
  end(t: number): number {
    this.active = false;
    const recent = this.samples.filter((s) => t - s.t <= this.window);
    const pts = recent.length >= 2 ? recent : this.samples.slice(-2);
    if (pts.length < 2) return 0;
    const a = pts[0]!;
    const b = pts[pts.length - 1]!;
    const dt = b.t - a.t;
    if (dt <= 0) return 0;
    return (a.y - b.y) / dt;
  }

  /** The overscroll currently reported (for the visual). */
  get overscrollDistance(): number {
    return this.lastDist;
  }

  cancel(): void {
    this.active = false;
  }
}

/**
 * Wheel streams (V-4.8, V-7.5): a gap of ≥ 150 ms starts a new stream. A stream that a nested scroller
 * could consume never reaches the engine, even after the nested scroller hits its own edge.
 */
export class WheelGate {
  private lastT = -Infinity;
  private consumed = false;

  constructor(private readonly gapMs = 150) {}

  /** `nestedCanConsume`: a nested scroller under the pointer can still move in the delta's direction. */
  accept(t: number, nestedCanConsume: boolean): boolean {
    if (t - this.lastT >= this.gapMs) this.consumed = nestedCanConsume;
    else this.consumed ||= nestedCanConsume;
    this.lastT = t;
    return !this.consumed;
  }

  reset(): void {
    this.lastT = -Infinity;
    this.consumed = false;
  }
}

export interface KeyLike {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
}

/** Maps a keyboard event to a paging key (§4.3), or null. */
export function pagingKeyFrom(e: KeyLike): PagingKey | null {
  const mod = !!(e.ctrlKey || e.metaKey || e.altKey);
  switch (e.key) {
    case 'PageDown':
    case 'PageUp':
    case 'ArrowDown':
    case 'ArrowUp':
    case 'Home':
    case 'End':
      return mod ? null : e.key;
    case ' ':
    case 'Spacebar':
      return mod ? null : e.shiftKey ? 'ShiftSpace' : 'Space';
    case 'j':
    case 'k':
      return mod || e.shiftKey ? null : e.key;
    default:
      return null;
  }
}

/** Keyboard scroll amount when a paging key is not at the paging edge (the adapter scrolls natively). */
export function keyScrollDelta(key: PagingKey, clientHeight: number): number {
  switch (key) {
    case 'ArrowDown':
      return 40;
    case 'ArrowUp':
      return -40;
    case 'PageDown':
    case 'Space':
      return Math.max(40, clientHeight * 0.875);
    case 'PageUp':
    case 'ShiftSpace':
      return -Math.max(40, clientHeight * 0.875);
    default:
      return 0;
  }
}
