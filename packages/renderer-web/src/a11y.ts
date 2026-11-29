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
 * Everything the browser puts in the sequential Tab order (HTML "sequentially focusable"): links and form controls,
 * media with native controls (`<video controls>` in the Gallery viewer), the summary of a `<details>`, iframes,
 * editing hosts and any `tabindex ≥ 0`. A10 Q1 review: the first selector missed media, so a viewer showing a Video
 * had Close as first and last stop and Tab from the video left the modal.
 */
export const TABBABLE =
  'a[href],area[href],button,input:not([type="hidden"]),select,textarea,iframe,audio[controls],video[controls],details>summary:first-of-type,[contenteditable]:not([contenteditable="false"]),[tabindex]';

/** The Tab stops inside `root`, in document order: disabled, `tabindex < 0`, inert and hidden elements excluded. */
export function tabbables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter((el) => {
    const ti = el.getAttribute('tabindex');
    if (ti !== null && ti.trim() !== '' && Number(ti) < 0) return false;
    if (el.matches(':disabled') || el.closest('[inert],[hidden]')) return false;
    // checkVisibility (display:none / visibility:hidden / content-visibility) where the engine has it.
    const v = (el as HTMLElement & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    return typeof v !== 'function' || v.call(el, { visibilityProperty: true });
  });
}

/**
 * Keeps Tab / Shift+Tab inside a modal layer (Sheet, the Gallery viewer): the last stop wraps to the first and back,
 * and focus that is not inside the layer is pulled back in (APG modal dialog pattern). Returns true when it handled
 * the key.
 */
export function trapTab(e: KeyboardEvent, root: HTMLElement | null): boolean {
  if (e.key !== 'Tab' || !root) return false;
  const f = tabbables(root);
  if (!f.length) {
    e.preventDefault();
    return true;
  }
  const first = f[0]!;
  const last = f[f.length - 1]!;
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  const inside = !!active && active !== root && root.contains(active);
  if (e.shiftKey && (active === first || !inside)) {
    e.preventDefault();
    last.focus();
    return true;
  }
  if (!e.shiftKey && (active === last || !inside)) {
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
