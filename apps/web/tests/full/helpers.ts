/** Shared helpers of the full-pipeline suite (playwright.full.config.ts). */
import { expect, test, type Browser, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const API = `http://localhost:${process.env.API_PORT ?? '18011'}`;
export const WEB = `http://localhost:${process.env.WEB_PORT ?? '13011'}`;
export const PASSWORD = 'correct horse battery staple';
export const SEED_PASSWORD = process.env.WEBSTER_SEED_PASSWORD ?? 'webster-demo-2026';
const SHOTS = path.join(import.meta.dirname, '..', 'screenshots');
mkdirSync(SHOTS, { recursive: true });

export interface Account {
  id: string;
  handle: string;
  name: string;
  token: string;
}

/** A direct API call with a bearer token (test setup and server-side assertions). */
export async function api<T = Record<string, unknown>>(token: string | null, method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(API + p, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
}

export async function ok<T = Record<string, unknown>>(token: string | null, method: string, p: string, body?: unknown): Promise<T> {
  const r = await api<T>(token, method, p, body);
  expect(r.status, `${method} ${p}: ${JSON.stringify(r.body)}`).toBeLessThan(300);
  return r.body;
}

export async function registerApi(handle: string, name: string): Promise<Account> {
  const r = await ok<{ token: string; user: { id: string } }>(null, 'POST', '/v1/auth/register', {
    email: `${handle}@full.webster.test`,
    password: PASSWORD,
    handle,
    display_name: name,
    client_kind: 'web',
  });
  return { id: r.user.id, handle, name, token: r.token };
}

export async function loginApi(login: string, password: string): Promise<Account> {
  const r = await ok<{ token: string; user: { id: string; handle: string; display_name: string } }>(null, 'POST', '/v1/auth/login', {
    login,
    password,
    client_kind: 'web',
  });
  return { id: r.user.id, handle: r.user.handle, name: r.user.display_name, token: r.token };
}

/** A browser context signed in with the account's session cookie (httpOnly `wst`, ADR-0304). */
export async function signedIn(browser: Browser, who: Account, use: { viewport: { width: number; height: number } | null; isMobile?: boolean; hasTouch?: boolean }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    viewport: use.viewport ?? { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    isMobile: use.isMobile ?? false,
    hasTouch: use.hasTouch ?? false,
    baseURL: WEB,
  });
  await ctx.addCookies([{ name: 'wst', value: who.token, url: WEB, httpOnly: true, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  page.on('dialog', (d) => void d.accept());
  return { ctx, page };
}

export function project(): string {
  return test.info().project.name;
}

export const isTouch = () => project() === 'mobile';

/** Screenshot at DPR 1 (checked visually), with a horizontal-overflow assertion for service screens. */
export async function shot(page: Page, name: string, opts: { overflow?: boolean } = {}): Promise<void> {
  if (opts.overflow !== false) {
    const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    expect(m.scroll, `horizontal overflow on ${page.url()}`).toBeLessThanOrEqual(m.client + 1);
  }
  await page.screenshot({ path: path.join(SHOTS, `full-${project()}-${name}.png`) });
}

// ---------------------------------------------------------------------------------------------------------------
// Player (viewport engine) helpers — the same input model as tests/real/player.spec.ts
// ---------------------------------------------------------------------------------------------------------------

export const CURRENT = '[data-wv-surface][data-wv-role="current"]';
const CURRENT_SCROLLER = `${CURRENT} [data-wv-scroller]`;

export async function current(page: Page): Promise<string> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return 'none';
    if (el.dataset.wvSurface !== 'page') return el.dataset.wvSurface ?? 'none';
    return `${el.dataset.wvSite}/${el.dataset.wvPage}`;
  }, CURRENT);
}

export async function settled(page: Page): Promise<void> {
  await expect.poll(async () => (await page.getAttribute('[data-wv-viewport]', 'data-wv-state')) ?? '', { timeout: 10_000 }).toMatch(/^(idle|scrolling|atEdge)$/);
}

export async function expectCurrent(page: Page, value: string | RegExp): Promise<void> {
  if (typeof value === 'string') await expect.poll(() => current(page), { timeout: 15_000 }).toBe(value);
  else await expect.poll(() => current(page), { timeout: 15_000 }).toMatch(value);
  await settled(page);
}

async function cdp(page: Page): Promise<CDPSession> {
  return page.context().newCDPSession(page);
}

async function drag(page: Page, s: CDPSession, from: [number, number], to: [number, number], ms = 300, steps = 15) {
  await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from[0], y: from[1] }] });
  for (let i = 1; i <= steps; i++) {
    const x = from[0] + ((to[0] - from[0]) * i) / steps;
    const y = from[1] + ((to[1] - from[1]) * i) / steps;
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    await page.waitForTimeout(ms / steps);
  }
  await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function canvasCenter(page: Page): Promise<[number, number]> {
  const box = (await page.locator('[data-wv-viewport]').boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Overscroll past the bottom of the current page: a pull (touch) or the wheel latch + Σ ≥ 120 (wheel). */
export async function overscrollNext(page: Page): Promise<void> {
  await settled(page);
  await page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (el) el.scrollTop = el.scrollHeight;
  }, CURRENT_SCROLLER);
  await page.waitForTimeout(80);
  const [x, y] = await canvasCenter(page);
  if (isTouch()) {
    const s = await cdp(page);
    await drag(page, s, [x, y + 200], [x, y - 60], 600, 20);
  } else {
    await page.mouse.move(x, y);
    await page.waitForTimeout(260); // edge latch (200 ms)
    await page.mouse.wheel(0, 100);
    await page.mouse.wheel(0, 60);
  }
}

/** Overscroll until the current surface leaves `siteId` (another site, or a card); returns the new surface. */
export async function leaveSite(page: Page, siteId: string, maxPages = 12): Promise<string> {
  for (let i = 0; i < maxPages; i++) {
    const before = await current(page);
    if (!before.startsWith(`${siteId}/`)) return before;
    await overscrollNext(page);
    await expect.poll(() => current(page), { timeout: 15_000 }).not.toBe(before);
    await settled(page);
  }
  return current(page);
}
