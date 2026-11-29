/**
 * DOM helpers of the web binding: focus semantics for `consumedByTarget` (§4.3), nested scroller detection
 * (§7.2), anchors for scroll restoration (§9), safe storage access.
 */
import type { PagingKey } from '@webster/wir';
import type { StorageLike } from '../restore.js';

export const DEFAULT_GESTURE_SELECTOR = '[data-wv-gesture="x"]';
export const DEFAULT_CAPTURE_SELECTOR = '[data-wv-gesture="both"]';
export const DEFAULT_ANCHOR_ATTRIBUTE = 'data-wv-node';

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'datetime-local', 'month', 'week', 'time']);

export function isTextEntry(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(el.type);
  return (el as HTMLElement).isContentEditable === true;
}

function isSlider(el: Element): boolean {
  return (el instanceof HTMLInputElement && el.type === 'range') || el.getAttribute('role') === 'slider';
}

function isButtonLike(el: Element): boolean {
  if (el instanceof HTMLButtonElement) return true;
  if (el instanceof HTMLInputElement && ['button', 'submit', 'reset', 'checkbox', 'radio'].includes(el.type)) return true;
  const role = el.getAttribute('role');
  return role === 'button' || role === 'switch' || role === 'checkbox' || role === 'radio' || role === 'tab' || role === 'menuitem';
}

export function canScrollY(el: Element): boolean {
  const cs = getComputedStyle(el);
  return (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 1;
}

export function canScrollX(el: Element): boolean {
  const cs = getComputedStyle(el);
  return (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1;
}

/** Can `el` still scroll vertically in direction `dir` (+1 down, −1 up)? */
export function canScrollInDirection(el: Element, dir: 1 | -1): boolean {
  if (dir > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  return el.scrollTop > 1;
}

/** Innermost vertically scrollable element between `target` and `boundary` (exclusive). */
export function nestedVerticalScroller(target: EventTarget | null, boundary: Element): Element | null {
  let el = target instanceof Element ? target : null;
  while (el && el !== boundary) {
    if (canScrollY(el)) return el;
    el = el.parentElement;
  }
  return null;
}

export function closestWithin(target: EventTarget | null, selector: string, boundary: Element): Element | null {
  if (!(target instanceof Element)) return null;
  const hit = target.closest(selector);
  return hit && boundary.contains(hit) ? hit : null;
}

/**
 * §4.3: the focused element uses the key natively. Text inputs and editables: every key. Sliders:
 * arrows/Home/End/PageUp/PageDown. Buttons and switches: Space. Horizontal scrollers: arrows. A nested
 * vertical scroller that can still move in the key's direction consumes the scroll keys.
 */
export function consumedByTarget(el: Element | null, key: PagingKey, boundary: Element, gestureSelector: string): boolean {
  if (!el || el === document.body || el === boundary) return false;
  if (isTextEntry(el)) return true;
  const arrows = key === 'ArrowDown' || key === 'ArrowUp';
  if (isSlider(el) && key !== 'Space' && key !== 'ShiftSpace' && key !== 'j' && key !== 'k') return true;
  if (isButtonLike(el) && (key === 'Space' || key === 'ShiftSpace')) return true;
  if (arrows && (closestWithin(el, gestureSelector, boundary) || isInHorizontalScroller(el, boundary))) return true;
  const nested = nestedVerticalScroller(el, boundary);
  if (nested && !nested.hasAttribute('data-wv-scroller')) {
    const down = key === 'ArrowDown' || key === 'PageDown' || key === 'Space' || key === 'End';
    if (canScrollInDirection(nested, down ? 1 : -1)) return true;
  }
  return false;
}

function isInHorizontalScroller(el: Element, boundary: Element): boolean {
  let cur: Element | null = el;
  while (cur && cur !== boundary) {
    if (canScrollX(cur) && !cur.hasAttribute('data-wv-scroller')) return true;
    cur = cur.parentElement;
  }
  return false;
}

/** First element with the anchor attribute intersecting the top of the scroller (V-9.2). */
export function findAnchor(scroller: HTMLElement, attr = DEFAULT_ANCHOR_ATTRIBUTE): { key: string; offset: number } | null {
  const top = scroller.getBoundingClientRect().top;
  const nodes = scroller.querySelectorAll<HTMLElement>(`[${attr}]`);
  let best: { key: string; offset: number; depth: number } | null = null;
  for (const n of nodes) {
    const r = n.getBoundingClientRect();
    if (r.top <= top + 0.5 && r.bottom > top) {
      // the deepest intersecting node is the most precise anchor
      let depth = 0;
      for (let p: Element | null = n; p && p !== scroller; p = p.parentElement) depth++;
      if (!best || depth >= best.depth) best = { key: n.getAttribute(attr)!, offset: top - r.top, depth };
    }
  }
  return best ? { key: best.key, offset: best.offset } : null;
}

/** Offset of an anchor node from the scroller's content top (V-9.5). */
export function anchorContentTop(scroller: HTMLElement, key: string, attr = DEFAULT_ANCHOR_ATTRIBUTE): number | null {
  const sel = `[${attr}="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&')}"]`;
  const n = scroller.querySelector<HTMLElement>(sel);
  if (!n) return null;
  return n.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/** sessionStorage, or null when unavailable (SSR, privacy mode, sandboxed iframe). */
export function safeSessionStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const k = '__wv_probe__';
    window.sessionStorage.setItem(k, '1');
    window.sessionStorage.removeItem(k);
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Focuses the first heading of a surface (made focusable with tabindex=-1), else the surface itself (V-11.3). */
export function focusSurface(section: HTMLElement, keyboardModality = true): void {
  const heading = section.querySelector<HTMLElement>('h1, h2, h3, h4, h5, h6, [role="heading"]');
  const target = heading ?? section;
  if (!target.hasAttribute('tabindex') && !(target instanceof HTMLButtonElement) && !(target instanceof HTMLAnchorElement)) target.setAttribute('tabindex', '-1');
  // V-11.3: a focus ring only under keyboard modality.
  if (!keyboardModality) {
    target.setAttribute('data-wv-quiet-focus', '');
    target.addEventListener('blur', () => target.removeAttribute('data-wv-quiet-focus'), { once: true });
  }
  try {
    target.focus({ preventScroll: true });
  } catch {
    target.focus();
  }
}
