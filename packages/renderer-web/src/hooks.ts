/**
 * DOM hooks. Every browser API is touched only inside effects, so modules are safe to import during SSR.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';

/** Long press (≥ 500 ms) without movement; returns pointer handlers. */
export function useLongPress(onLongPress: (() => void) | undefined): {
  onPointerDown?: (e: { clientX: number; clientY: number }) => void;
  onPointerUp?: () => void;
  onPointerLeave?: () => void;
  onPointerMove?: (e: { clientX: number; clientY: number }) => void;
  fired: RefObject<boolean>;
} {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const cancel = (): void => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  if (!onLongPress) return { fired };
  return {
    fired,
    onPointerDown: (e) => {
      fired.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      cancel();
      timer.current = setTimeout(() => {
        fired.current = true;
        onLongPress();
      }, 500);
    },
    onPointerMove: (e) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
  };
}

/** ≥ 50 % visibility of an element (Section appear/disappear). */
export function useVisibility(ref: RefObject<Element | null>, enabled: boolean, onChange: (visible: boolean) => void): void {
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) cb.current(e.intersectionRatio >= 0.5);
    }, { threshold: [0, 0.5, 1] });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled]);
}

/** Element content-box size (focal-point cropping, Grid columns). */
export function useElementSize(ref: RefObject<Element | null>): { width: number; height: number } | null {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) setSize((s) => (s && s.width === r.width && s.height === r.height ? s : { width: r.width, height: r.height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** A clock that ticks every `ms` while `active`. */
export function useTicker(now: () => number, ms: number, active: boolean): number {
  const [t, setT] = useState(now);
  useEffect(() => {
    if (!active) return;
    setT(now());
    const id = setInterval(() => setT(now()), ms);
    return () => clearInterval(id);
  }, [active, ms, now]);
  return t;
}
