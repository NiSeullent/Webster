/**
 * Shared helpers of the W2 (account, privacy, moderation, commerce) specs of the real a05 suite. Everything talks to the
 * real Go API (API_PORT, default 18005) and the `next start` web app (WEB_PORT, default 13005); accounts are fresh per
 * run (`run` suffix) so the suite can be re-run against the same database.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, type Browser, type BrowserContext, type Page, type Response } from '@playwright/test';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

export const API = `http://localhost:${process.env.API_PORT ?? '18005'}`;
export const WEB = `http://localhost:${process.env.WEB_PORT ?? '13005'}`;
export const MOBILE = { width: 390, height: 844 };
export const DESKTOP = { width: 1440, height: 900 };
export const PASSWORD = 'correct horse battery staple';
export const run = Date.now().toString(36).slice(-6);

export interface Account {
  id: string;
  handle: string;
  name: string;
  email: string;
  token: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Raw request: status + parsed JSON body (no throw). Retries 429 (auth/report rate limits) after Retry-After. */
export async function raw(token: string | null, method: string, p: string, body?: unknown): Promise<{ status: number; json: any; headers: Headers }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API + p, {
      method,
      redirect: 'manual',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (res.status === 429 && attempt < 8) {
      const ra = Number(res.headers.get('retry-after') ?? '5');
      await sleep(Math.min(65, Math.max(1, ra)) * 1000);
      continue;
    }
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json, headers: res.headers };
  }
}

export async function api<T = any>(token: string | null, method: string, p: string, body?: unknown): Promise<T> {
  const r = await raw(token, method, p, body);
  if (r.status >= 400) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json as T;
}

export async function register(prefix: string, name: string): Promise<Account> {
  const handle = `${prefix}_${run}`.slice(0, 30);
  const email = `${handle}@e2e.webster.test`;
  const r = await api<{ token: string; user: { id: string } }>(null, 'POST', '/v1/auth/register', {
    email,
    password: PASSWORD,
    handle,
    display_name: name,
    client_kind: 'web',
  });
  return { id: r.user.id, handle, name, email, token: r.token };
}

/** A second API session of the same account (POST /v1/auth/login). */
export async function login(who: Pick<Account, 'email'>, kind: 'web' | 'cli' | 'other' = 'cli'): Promise<string> {
  const r = await api<{ token: string }>(null, 'POST', '/v1/auth/login', { login: who.email, password: PASSWORD, client_kind: kind });
  return r.token;
}

export const SOURCE = (title: string, kind = 'page') => `webster 1.0

site {
  title: "${title}"
  description: "A short site for the W2 suite"
  kind: ${kind}
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { "${title}" }
    Text { "Seasonal notes." }
  }
}
`;

/** Publishes a site through the real Studio API and the sandboxed compiler. */
export async function publishSite(owner: Account, title: string, kind = 'page'): Promise<string> {
  const site = await api<{ id: string }>(owner.token, 'POST', '/v1/studio/sites', { kind, title, visibility: 'public' });
  await api(owner.token, 'PUT', `/v1/studio/sites/${site.id}/files/main.wview`, { content: SOURCE(title, kind) });
  const ver = await api<{ id: string }>(owner.token, 'POST', `/v1/studio/sites/${site.id}/versions`, { message: 'e2e' });
  await api(owner.token, 'POST', `/v1/studio/sites/${site.id}/publish`, { version_id: ver.id, confirm: true });
  return site.id;
}

export async function signedIn(browser: Browser, who: Account | string, viewport = MOBILE): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, acceptDownloads: true });
  const token = typeof who === 'string' ? who : who.token;
  await ctx.addCookies([{ name: 'wst', value: token, url: WEB, httpOnly: true, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  page.on('dialog', (d) => void d.accept());
  return { ctx, page };
}

const repo = path.resolve(import.meta.dirname, '..', '..', '..', '..');

/**
 * `webster admin create-admin` against the suite's database (same defaults as tests/a05/serve-api.sh, overridable by
 * the same environment variables). Uses WEBSTER_BIN when set, else `go run`.
 */
export async function createAdmin(prefix: string): Promise<Account> {
  const handle = `${prefix}_${run}`.slice(0, 30);
  const email = `${handle}@e2e.webster.test`;
  const ns = process.env.WEBSTER_NAMESPACE ?? 'a05';
  const env = {
    ...process.env,
    GOTOOLCHAIN: 'local',
    WEBSTER_NAMESPACE: ns,
    WEBSTER_DATABASE_URL: process.env.WEBSTER_DATABASE_URL ?? `postgres://webster:webster@localhost:5432/webster_${ns}?sslmode=disable`,
    WEBSTER_VALKEY_URL: process.env.WEBSTER_VALKEY_URL ?? 'redis://localhost:6379/5',
    WEBSTER_MEILI_KEY: process.env.WEBSTER_MEILI_KEY ?? 'webster-dev-master-key',
    WEBSTER_S3_ACCESS_KEY: process.env.WEBSTER_S3_ACCESS_KEY ?? 'webster',
    WEBSTER_S3_SECRET_KEY: process.env.WEBSTER_S3_SECRET_KEY ?? 'webster-secret',
    WEBSTER_ADMIN_PASSWORD: PASSWORD,
  };
  const args = ['admin', 'create-admin', '-handle', handle, '-email', email, '-name', `Admin ${run}`];
  const exec = promisify(execFile);
  if (process.env.WEBSTER_BIN) await exec(process.env.WEBSTER_BIN, args, { cwd: path.join(repo, 'server'), env });
  else await exec('go', ['run', './cmd/webster', ...args], { cwd: path.join(repo, 'server'), env, maxBuffer: 16 << 20 });
  const token = await login({ email }, 'web');
  const me = await api<{ id: string; roles: string[] }>(token, 'GET', '/v1/auth/me');
  expect(me.roles).toContain('admin');
  return { id: me.id, handle, name: `Admin ${run}`, email, token };
}

/**
 * Clicks through the UI until the matched response is not a 429: the `auth` class (register, login,
 * requestAccountDeletion) allows 10/min per IP, and the whole a05 directory registers more accounts than that. The
 * UI shows the error and keeps the form, so the same click is repeated after Retry-After.
 */
export async function clickPastRateLimit(page: Page, match: (r: Response) => boolean, click: () => Promise<void>): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = page.waitForResponse(match);
    await click();
    const r = await res;
    if (r.status() !== 429 || attempt >= 6) return r;
    await sleep(Math.min(65, Math.max(1, Number((await r.headerValue('retry-after')) ?? '5'))) * 1000);
  }
}

export async function noHorizontalOverflow(page: Page) {
  const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(m.scroll, `horizontal overflow on ${page.url()}`).toBeLessThanOrEqual(m.client);
}

/** A tiny valid PNG (8×8, opaque red) for avatar / cover uploads. */
export function pngBytes(): Buffer {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC',
    'base64',
  );
}

/** axe-core with the WCAG 2.0/2.1 A + AA tags (same rule set as tests/a11y): no violations on the current state. */
export async function axe(page: Page) {
  // Let finite CSS transitions/animations (sheet fade-in, segment highlight) settle first: axe computes contrast from
  // the colours of the moment, and a half-faded sheet fails color-contrast intermittently.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime)))
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`), `axe on ${page.url()}`).toEqual([]);
}
