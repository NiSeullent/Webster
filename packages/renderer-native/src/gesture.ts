/**
 * Gesture coordination of in-page scrollers with the viewport (viewport.md §7), as ScrollView handler sets.
 *
 * - Vertical nested scrollers (`Scroll(axis: vertical)`, the Sheet body) call `ctx.markNestedScroll()` when their
 *   content actually moved during a drag (V-7.3/V-7.4). A drag that starts at the nested scroller's edge and cannot
 *   move it is not consumption, so a new gesture there pages (V-7.4); offsets outside [0, max] (iOS rubber band)
 *   and momentum after the finger lifted do not count.
 * - Horizontal scrollers (`Scroll(axis: horizontal)`, Tabs strip, Gallery carousel) start dragging only for
 *   horizontal-locked gestures; they hold `ctx.onGestureCapture(true)` until the drag ends (V-7.1/V-7.2).
 */
import { useEffect, useRef } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import type { NativeRenderCtx } from './context.js';

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

export interface NestedScrollHandlers {
  onScrollBeginDrag(e: ScrollEvent): void;
  onScrollEndDrag(e: ScrollEvent): void;
  onScroll(e: ScrollEvent): void;
}

const clampY = (n: NativeScrollEvent): number => {
  const max = Math.max(0, (n.contentSize?.height ?? 0) - (n.layoutMeasurement?.height ?? 0));
  return Math.min(max, Math.max(0, n.contentOffset?.y ?? 0));
};

/** Handlers for a nested ScrollView; `horizontal` selects capture (true) or consumption (false) reporting. */
export function useNestedScroll(ctx: NativeRenderCtx, horizontal: boolean): NestedScrollHandlers {
  const ref = useRef(ctx);
  ref.current = ctx;
  const dragging = useRef(false);
  const last = useRef(0);
  const captured = useRef(false);
  useEffect(
    () => () => {
      if (captured.current) ref.current.onGestureCapture(false);
      captured.current = false;
    },
    [],
  );
  const handlers = useRef<NestedScrollHandlers | null>(null);
  if (!handlers.current) {
    handlers.current = horizontal
      ? {
          onScrollBeginDrag: () => {
            if (captured.current) return;
            captured.current = true;
            ref.current.onGestureCapture(true);
          },
          onScrollEndDrag: () => {
            if (!captured.current) return;
            captured.current = false;
            ref.current.onGestureCapture(false);
          },
          onScroll: () => undefined,
        }
      : {
          onScrollBeginDrag: (e) => {
            dragging.current = true;
            last.current = clampY(e.nativeEvent);
          },
          onScrollEndDrag: () => {
            dragging.current = false;
          },
          onScroll: (e) => {
            const y = clampY(e.nativeEvent);
            if (dragging.current && Math.abs(y - last.current) > 0.5) ref.current.markNestedScroll();
            last.current = y;
          },
        };
  }
  return handlers.current;
}
