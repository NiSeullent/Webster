/**
 * RenderA11y → ARIA attributes (runtime.md §10.3).
 */
import type { KeyboardEvent, MouseEvent } from 'react';
import type { RenderA11y, RenderNode, RenderValue } from '@webster/wir';
import type { WebRenderCtx } from './context.js';

export function ariaState(a: RenderA11y | undefined): Record<string, string | boolean | number | undefined> {
  const out: Record<string, string | boolean | number | undefined> = {};
  if (!a) return out;
  const s = a.state;
  if (s?.disabled) out['aria-disabled'] = true;
  if (s?.busy) out['aria-busy'] = true;
  if (s?.expanded !== undefined) out['aria-expanded'] = s.expanded;
  if (s?.invalid) out['aria-invalid'] = true;
  if (s?.required) out['aria-required'] = true;
  if (a.live && a.live !== 'off') out['aria-live'] = a.live;
  if (a.hidden) out['aria-hidden'] = true;
  return out;
}

/**
 * Keeps Tab / Shift+Tab inside a modal layer (Sheet, the Gallery viewer): the last control wraps to the first and
 * back (APG modal dialog pattern). Returns true when it handled the key.
 */
export function trapTab(e: KeyboardEvent, root: HTMLElement | null): boolean {
  if (e.key !== 'Tab' || !root) return false;
  const f = Array.from(root.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'));
  if (!f.length) {
    e.preventDefault();
    return true;
  }
  const first = f[0]!;
  const last = f[f.length - 1]!;
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (e.shiftKey && (active === first || active === root)) {
    e.preventDefault();
    last.focus();
    return true;
  }
  if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/** Click/keyboard handlers for a tappable non-button element (Box, Card, ListItem). */
export function tapHandlers(node: RenderNode, ctx: WebRenderCtx, path: string, event = 'tap', payload?: Record<string, RenderValue>): {
  onClick: (e: MouseEvent) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  role: 'button';
  tabIndex: 0;
} {
  return {
    role: 'button',
    tabIndex: 0,
    onClick: (e) => {
      e.stopPropagation();
      ctx.dispatch(node, event, payload, true, path);
    },
    onKeyDown: (e) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        ctx.dispatch(node, event, payload, true, path);
      }
    },
  };
}
