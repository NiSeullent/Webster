/**
 * Shared checks of the a11y / layout suite (A10 Q1, ADR-0837/0838):
 *   axe-core with the WCAG 2.0/2.1 A + AA rule tags, no horizontal overflow, no overlapping fixed/sticky bars,
 *   ≥ 44 × 44 px tap targets for primary actions on touch projects, and a DPR-1 screenshot of every state.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { WEB } from './world';

const SHOTS = path.join(import.meta.dirname, '..', 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const RESULTS = path.join(import.meta.dirname, '.results');
mkdirSync(RESULTS, { recursive: true });

export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

export const isTouchProject = () => test.info().project.name !== 'desktop';

/** A context of the current project's device, signed in with the seeded account's session cookie when `token` is set. */
export async function contextFor(browser: Browser, token: string | null, opts: { reducedMotion?: 'reduce' | 'no-preference' } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const use = test.info().project.use;
  const ctx = await browser.newContext({
    viewport: use.viewport ?? { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    isMobile: use.isMobile ?? false,
    hasTouch: use.hasTouch ?? false,
    userAgent: use.userAgent,
    baseURL: WEB,
    reducedMotion: opts.reducedMotion ?? 'no-preference',
  });
  if (token) await ctx.addCookies([{ name: 'wst', value: token, url: WEB, httpOnly: true, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  page.on('dialog', (d) => void d.dismiss());
  return { ctx, page };
}

/** Waits until the route has rendered its data: load event, no busy regions or spinners, fonts and images settled. */
export async function quiet(page: Page): Promise<void> {
  await page.waitForLoadState('load');
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const busy = document.querySelector('[aria-busy="true"], [data-loading="true"], [role="progressbar"]:not([aria-valuenow])');
          return !busy && document.readyState === 'complete';
        }),
      { timeout: 20_000 },
    )
    .toBe(true);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      Array.from(document.images)
        .filter((i) => !i.complete)
        .map((i) => new Promise((r) => ((i.onload = r), (i.onerror = r)))),
    );
  });
  await page.waitForTimeout(250);
}

export interface Violation {
  id: string;
  impact: string | null | undefined;
  help: string;
  nodes: string[];
}

/** axe-core (WCAG 2.1 AA tags) on the whole document. Returns the violations in a readable form. */
export async function axe(page: Page, opts: { exclude?: string[] } = {}): Promise<Violation[]> {
  let b = new AxeBuilder({ page }).withTags(WCAG_TAGS);
  for (const e of opts.exclude ?? []) b = b.exclude(e);
  const r = await b.analyze();
  return r.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 6).map((n) => `${n.target.join(' ')} — ${n.failureSummary?.split('\n').slice(1, 3).join(' ').trim()}`),
  }));
}

export interface LayoutIssue {
  kind: 'overflow' | 'overlap' | 'tap-target' | 'clipped';
  detail: string;
}

/**
 * Layout checks in the page: horizontal overflow of the document, overlapping fixed/sticky bars, and (touch)
 * primary-action targets smaller than 44 × 44 px. Primary actions are controls of the service chrome (header, nav,
 * tab bars, toolbars, dialogs) and every button of page content; inline text links inside running text are exempt
 * (WCAG 2.5.8 inline exception), as are visually hidden skip links until focused.
 */
export async function layout(page: Page, opts: { touch: boolean }): Promise<LayoutIssue[]> {
  return page.evaluate(({ touch }) => {
    const issues: Array<{ kind: 'overflow' | 'overlap' | 'tap-target' | 'clipped'; detail: string }> = [];
    const se = document.scrollingElement ?? document.documentElement;
    if (se.scrollWidth > window.innerWidth + 1) {
      // Name the widest offender for the report.
      let worst = '';
      let w = 0;
      for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
        const r = el.getBoundingClientRect();
        if (r.right > window.innerWidth + 1 && r.width > 0 && r.right > w && getComputedStyle(el).position !== 'fixed') {
          w = r.right;
          worst = describe(el);
        }
      }
      issues.push({ kind: 'overflow', detail: `scrollWidth ${se.scrollWidth} > innerWidth ${window.innerWidth} (${worst} right=${Math.round(w)})` });
    }
    function describe(el: Element): string {
      const id = el.id ? `#${el.id}` : '';
      const cls = typeof (el as HTMLElement).className === 'string' && (el as HTMLElement).className ? `.${(el as HTMLElement).className.split(/\s+/).slice(0, 2).join('.')}` : '';
      const label = el.getAttribute('aria-label') ?? (el.textContent ?? '').trim().slice(0, 30);
      return `${el.tagName.toLowerCase()}${id}${cls}${label ? ` "${label}"` : ''}`;
    }
    function visible(el: Element): boolean {
      const s = getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
      if (el.closest('[inert], [aria-hidden="true"]')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
    }
    // Fixed / sticky bars: outermost ones only, pairwise intersection > 2 px.
    const bars = Array.from(document.body.querySelectorAll<HTMLElement>('*')).filter((el) => {
      const p = getComputedStyle(el).position;
      if (p !== 'fixed' && p !== 'sticky') return false;
      if (!visible(el)) return false;
      if (el.closest('[role="dialog"], [role="alertdialog"], [role="status"], [role="alert"], [aria-live]')) return false;
      let a = el.parentElement;
      while (a) {
        const ap = getComputedStyle(a).position;
        if (ap === 'fixed' || ap === 'sticky') return false;
        a = a.parentElement;
      }
      const r = el.getBoundingClientRect();
      // Full-screen layers (players, overlays) are not bars.
      return !(r.width >= window.innerWidth - 2 && r.height >= window.innerHeight - 2);
    });
    for (let i = 0; i < bars.length; i++) {
      for (let j = i + 1; j < bars.length; j++) {
        const a = bars[i]!.getBoundingClientRect();
        const b = bars[j]!.getBoundingClientRect();
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 2 && oy > 2 && !bars[i]!.contains(bars[j]!) && !bars[j]!.contains(bars[i]!)) {
          issues.push({ kind: 'overlap', detail: `${describe(bars[i]!)} overlaps ${describe(bars[j]!)} (${Math.round(ox)}×${Math.round(oy)})` });
        }
      }
    }
    // Controls cut off by the viewport edge (a stage that clips its host chrome, e.g. a side column with no room):
    // the page does not scroll horizontally, so the cut part is unreachable. Items of horizontal scrollers are fine.
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, a[href], [role="button"], input, select, textarea'))) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right <= window.innerWidth + 1 && r.left >= -1) continue;
      let a = el.parentElement;
      let scroller = false;
      while (a && a !== document.body) {
        const ox = getComputedStyle(a).overflowX;
        if (ox === 'auto' || ox === 'scroll') {
          scroller = true;
          break;
        }
        a = a.parentElement;
      }
      if (!scroller) issues.push({ kind: 'clipped', detail: `${describe(el)} spans ${Math.round(r.left)}..${Math.round(r.right)} of ${window.innerWidth}` });
    }
    if (touch) {
      const controls = Array.from(
        document.querySelectorAll<HTMLElement>(
          'button, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], [role="radio"], input[type="checkbox"], input[type="radio"], select, a[href]',
        ),
      );
      const seen = new Set<string>();
      for (const el of controls) {
        if (!visible(el)) continue;
        if (el.matches('a[href]')) {
          // Inline links in running text are exempt; links that are controls (nav, cards, toolbars) are not.
          const block = el.closest('p, li > span, [data-inline-text]');
          const inChrome = el.closest('nav, header, [role="tablist"], [role="toolbar"], [role="dialog"], footer');
          const s = getComputedStyle(el);
          if (!inChrome && (block || s.display === 'inline')) continue;
        }
        if (el.closest('[data-tap-exempt]')) continue;
        // A visually hidden control (skip link) is checked when focused, not here.
        const r = el.getBoundingClientRect();
        if (r.width <= 2 || r.height <= 2) continue;
        // The effective target includes an absolutely positioned ::before/::after hit-area extension (renderer-web
        // `.wv-hit`: max(100%, --wv-touch) centred on the control).
        let minW = r.width;
        let minH = r.height;
        for (const pseudo of ['::before', '::after']) {
          const ps = getComputedStyle(el, pseudo);
          if (ps.content === 'none' || ps.position !== 'absolute') continue;
          minW = Math.max(minW, parseFloat(ps.width) || 0);
          minH = Math.max(minH, parseFloat(ps.height) || 0);
        }
        if (minW < 43.5 || minH < 43.5) {
          const d = `${describe(el)} ${Math.round(r.width)}×${Math.round(r.height)}`;
          if (!seen.has(d)) issues.push({ kind: 'tap-target', detail: d });
          seen.add(d);
        }
      }
    }
    return issues;
  }, opts);
}

/** DPR-1 screenshot under tests/screenshots (git-ignored), checked visually. */
export async function shot(page: Page, name: string, opts: { fullPage?: boolean } = {}): Promise<void> {
  await page.screenshot({ path: path.join(SHOTS, `a11y-${test.info().project.name}-${name}.png`), fullPage: opts.fullPage ?? false });
}

/** The full audit of one state: axe + layout + screenshot; collects failures and fails once with all of them. */
export async function audit(page: Page, name: string, opts: { exclude?: string[]; touch?: boolean; layout?: boolean } = {}): Promise<void> {
  const v = await axe(page, opts);
  const l = opts.layout === false ? [] : await layout(page, { touch: opts.touch ?? isTouchProject() });
  await shot(page, name);
  const msg: string[] = [
    ...v.map((x) => `axe ${x.id} (${x.impact}): ${x.help}\n    ${x.nodes.join('\n    ')}`),
    ...l.map((x) => `layout ${x.kind}: ${x.detail}`),
  ];
  // One JSON file per audited state (git-ignored), so a long run can be inspected while it is still going.
  writeFileSync(path.join(RESULTS, `${test.info().project.name}-${name}.json`), JSON.stringify({ url: page.url(), findings: msg }, null, 2));
  expect.soft(msg, `${name} @ ${page.url()}`).toEqual([]);
}
