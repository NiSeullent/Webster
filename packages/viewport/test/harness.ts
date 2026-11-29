import type { ViewportSignal } from '@webster/wir';
import { createEngine, step } from '../src/engine/engine.js';
import type { EngineConfig, EngineEffect, EngineEvent, EngineSite, EngineState } from '../src/engine/types.js';

export function makeSite(n: number, over: Partial<EngineSite> = {}, siteId = 'sit_A', buildId = 'bld_1'): EngineSite {
  return {
    siteId,
    buildId,
    title: `Site ${siteId}`,
    ownerName: 'Jane',
    pages: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, title: `Page ${i}` })),
    ...over,
  };
}

/** A tiny driver around the pure reducer that records effects. */
export class H {
  s: EngineState;
  fx: EngineEffect[] = [];
  all: EngineEffect[] = [];
  t: number;

  constructor(cfg: Partial<EngineConfig> = {}) {
    const r = createEngine({ mode: 'standalone', site: makeSite(3), visitId: 'v1', t: 0, viewportHeight: 800, ...cfg });
    this.s = r.state;
    this.fx = [...r.effects];
    this.all = [...r.effects];
    this.t = cfg.t ?? 0;
  }

  ev(e: EngineEvent): EngineEffect[] {
    if ('t' in e) this.t = e.t;
    const r = step(this.s, e);
    this.s = r.state;
    this.fx = [...r.effects];
    this.all.push(...r.effects);
    return this.fx;
  }

  /** Scroll measurement; `top` may be 'bottom' for the max offset. */
  scroll(t: number, top: number | 'bottom', scrollHeight = 2400, clientHeight = this.s.viewportHeight, source: 'user' | 'momentum' | 'programmatic' = 'user') {
    const st = top === 'bottom' ? scrollHeight - clientHeight : top;
    return this.ev({ type: 'scroll', t, scrollTop: st, scrollHeight, clientHeight, source });
  }

  /** Puts the current page at its bottom edge (atEdge) at time t. */
  toBottom(t: number) {
    this.scroll(t - 1, 400);
    return this.scroll(t, 'bottom');
  }

  toTop(t: number) {
    this.scroll(t - 1, 400);
    return this.scroll(t, 0);
  }

  /** Non-scrollable page: edge both. */
  short(t: number) {
    return this.ev({ type: 'scroll', t, scrollTop: 0, scrollHeight: this.s.viewportHeight, clientHeight: this.s.viewportHeight, source: 'programmatic' });
  }

  over(t: number, edge: 'top' | 'bottom', distancePx: number) {
    return this.ev({ type: 'overscroll', t, edge, distancePx });
  }

  release(t: number, v = 0) {
    return this.ev({ type: 'release', t, velocityPxPerMs: v });
  }

  wheel(t: number, deltaY: number, extra: { deltaX?: number; ctrlKey?: boolean } = {}) {
    return this.ev({ type: 'wheel', t, deltaY, deltaX: extra.deltaX ?? 0, ctrlKey: extra.ctrlKey ?? false });
  }

  key(t: number, key: Extract<EngineEvent, { type: 'key' }>['key'], o: { repeat?: boolean; consumed?: boolean } = {}) {
    return this.ev({ type: 'key', t, key, repeat: o.repeat ?? false, consumedByTarget: o.consumed ?? false });
  }

  end(t: number) {
    return this.ev({ type: 'transitionEnd', t });
  }

  /** transitionEnd then the settle tick. */
  settle(t: number) {
    this.end(t);
    return this.ev({ type: 'tick', t: t + 150 });
  }

  types(fx: EngineEffect[] = this.fx): string[] {
    return fx.map((f) => (f.type === 'signal' ? `signal:${f.signal.name}` : f.type));
  }

  signals(fx: EngineEffect[] = this.all): ViewportSignal[] {
    return fx.filter((f): f is Extract<EngineEffect, { type: 'signal' }> => f.type === 'signal').map((f) => f.signal);
  }

  transition(fx: EngineEffect[] = this.fx) {
    return fx.find((f): f is Extract<EngineEffect, { type: 'startTransition' }> => f.type === 'startTransition');
  }
}
