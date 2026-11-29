/**
 * Web attack surface (A10 S2, backlog item 20) against the REAL stack (playwright.security.config.ts).
 *
 *  1. Content-Security-Policy on every document: nonce + 'strict-dynamic' scripts (no 'unsafe-inline' / 'unsafe-eval'),
 *     object-src/base-uri 'none', frame-ancestors 'none' (embed: any), and it is effective: injected markup with
 *     inline handlers or inline <script> does not run.
 *  2. A published user site renders in the player (Standalone + Feed) and Studio (preview, language worker) with zero
 *     CSP violations, and the site renderer never emits <script> or on* attributes.
 *  3. Post-login `next` cannot leave the origin (control characters, backslashes, protocol-relative).
 *  4. Link shim `/l?u=`: javascript:/data:/vbscript:/whitespace tricks are blocked, protocol-relative and
 *     `webster:` back-slash tricks never produce an off-site link, external links get the interstitial.
 *  5. API: security headers, CORS exact allow-list, CSRF on cookie-authenticated writes, WebSocket Origin check,
 *     session cookie flags, rotation on login and revocation on logout.
 */
import http from 'node:http';
import { expect, test, type Page } from '@playwright/test';

const API = `http://localhost:${process.env.API_PORT ?? '18013'}`;
const WEB = `http://localhost:${process.env.WEB_PORT ?? '13013'}`;
const SEED_LOGIN = 'jiwoo.kim';
const SEED_PASSWORD = process.env.WEBSTER_SEED_PASSWORD ?? 'webster-demo-2026';
const EVIL = 'evil.example';

async function api<T = Record<string, unknown>>(token: string | null, method: string, p: string, body?: unknown): Promise<{ status: number; body: T; headers: Headers }> {
  const res = await fetch(API + p, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T, headers: res.headers };
}

async function loginToken(): Promise<string> {
  const r = await api<{ token: string }>(null, 'POST', '/v1/auth/login', { login: SEED_LOGIN, password: SEED_PASSWORD, client_kind: 'web' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.token;
}

/** A public seeded site from the anonymous feed. */
let publicSite = '';
async function seededSite(): Promise<string> {
  if (publicSite) return publicSite;
  await expect
    .poll(async () => (await api<{ items: Array<{ site: { id: string; visibility?: string } }> }>(null, 'GET', '/v1/feed?limit=10')).body.items?.length ?? 0, { timeout: 60_000 })
    .toBeGreaterThan(0);
  const f = await api<{ items: Array<{ site: { id: string } }> }>(null, 'GET', '/v1/feed?limit=10');
  publicSite = f.body.items[0]!.site.id;
  return publicSite;
}

function directives(csp: string): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const part of csp.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) m.set(name.toLowerCase(), values);
  }
  return m;
}

/** Records CSP violations (securitypolicyviolation events + console reports) of a page. */
async function watchCsp(page: Page): Promise<() => Promise<string[]>> {
  const consoleHits: string[] = [];
  page.on('console', (msg) => {
    if (/Content Security Policy|Refused to (execute|load|apply|create|connect|frame)/i.test(msg.text())) consoleHits.push(msg.text());
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return async () => [...consoleHits, ...(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []))];
}

async function signIn(page: Page): Promise<string> {
  const token = await loginToken();
  await page.context().addCookies([{ name: 'wst', value: token, url: WEB, httpOnly: true, sameSite: 'Lax' }]);
  return token;
}

// ------------------------------------------------------------------------------------------------- 1. CSP

test.describe('Content-Security-Policy', () => {
  test('every document sends a strict nonce-based CSP', async ({ request }) => {
    const site = await seededSite();
    const nonces = new Set<string>();
    for (const p of ['/login', '/feed', `/s/${site}`, '/explore', '/l?u=https%3A%2F%2Fexample.com%2F']) {
      const res = await request.get(p, { maxRedirects: 0 });
      expect(res.status(), p).toBeLessThan(400);
      const h = res.headers();
      const csp = h['content-security-policy'];
      expect(csp, `${p} has a CSP`).toBeTruthy();
      const d = directives(csp!);
      const script = d.get('script-src') ?? [];
      expect(script, p).toContain("'strict-dynamic'");
      const nonce = script.find((v) => v.startsWith("'nonce-"));
      expect(nonce, `${p} script nonce`).toBeTruthy();
      nonces.add(nonce!);
      expect(script, p).not.toContain("'unsafe-inline'");
      expect(script, p).not.toContain("'unsafe-eval'");
      expect(d.get('object-src'), p).toEqual(["'none'"]);
      expect(d.get('base-uri'), p).toEqual(["'none'"]);
      expect(d.get('frame-ancestors'), p).toEqual(["'none'"]);
      expect(d.get('form-action'), p).toEqual(["'self'"]);
      expect(h['x-frame-options'], p).toBe('DENY');
      expect(h['x-content-type-options'], p).toBe('nosniff');
      expect(h['referrer-policy'], p).toBe('strict-origin-when-cross-origin');
      // every inline script of the document carries the nonce
      const html = await res.text();
      const value = nonce!.slice("'nonce-".length, -1);
      for (const tag of html.match(/<script\b[^>]*>/g) ?? []) expect(tag, `${p}: ${tag}`).toContain(`nonce="${value}"`);
    }
    expect(nonces.size, 'a fresh nonce per response').toBe(5);
  });

  test('every HTML document has the CSP, whatever its path looks like (no extension or prefix bypass)', async ({ request }) => {
    // A10 S2 review: the proxy matcher used to skip any path ending in .png/.json/…, so a dynamic route (200) or the
    // root layout of a 404 under such a path was served without a CSP. Every response that is an HTML document must
    // carry the nonce policy.
    const site = await seededSite();
    const paths = [
      `/s/${site}/x.png`,
      `/s/${site}/x.json`,
      `/s/${site}/x.svg`,
      '/explore/tags/x.png',
      '/explore/tags/x.txt',
      '/explore/tags/x.xml',
      '/feed/a.webp',
      '/nope.jpg',
      '/favicon.ico',
      '/robots.txt',
      '/_next/nope',
      '/_next/x.html',
      '/.well-known/nope',
      '/.well-known/nope.json',
    ];
    let documents = 0;
    for (const p of paths) {
      const res = await request.get(p, { maxRedirects: 0 });
      const h = res.headers();
      if (!/text\/html/i.test(h['content-type'] ?? '')) continue;
      documents++;
      const csp = h['content-security-policy'];
      expect(csp, `${p} (${res.status()}) is an HTML document without a CSP`).toBeTruthy();
      const script = directives(csp!).get('script-src') ?? [];
      expect(script.some((v) => v.startsWith("'nonce-")), p).toBe(true);
      expect(script, p).not.toContain("'unsafe-inline'");
      const value = script.find((v) => v.startsWith("'nonce-"))!.slice("'nonce-".length, -1);
      for (const tag of (await res.text()).match(/<script\b[^>]*>/g) ?? []) expect(tag, `${p}: ${tag}`).toContain(`nonce="${value}"`);
    }
    expect(documents, 'the probe paths render HTML documents').toBeGreaterThan(5);
  });

  test('an injected inline handler does not run on a page under an extension path', async ({ page }) => {
    const site = await seededSite();
    for (const p of [`/s/${site}/x.png`, '/explore/tags/x.png']) {
      await page.goto(p);
      await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<img src="x:" onerror="window.__pwned=1">'));
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned), p).toBeUndefined();
    }
  });

  test('the embed route may be framed by any site, nothing else may', async ({ request }) => {
    const site = await seededSite();
    const res = await request.get(`/embed/s/${site}`);
    expect(res.status()).toBe(200);
    const d = directives(res.headers()['content-security-policy'] ?? '');
    expect(d.get('frame-ancestors')).toEqual(['*']);
    expect(res.headers()['x-frame-options']).toBeUndefined();
  });

  test('injected inline handlers and inline scripts do not run', async ({ page }) => {
    const violations = await watchCsp(page);
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<img id="xss-img" src="data:," onerror="window.__pwned=1">');
      // string-to-code is refused (no 'unsafe-eval'). Note: a <script> element created by an already trusted
      // script is allowed by 'strict-dynamic' by design; injected *markup* never yields a running script.
      // (a string timer is compiled later in the page's own realm, where the CSP applies; DevTools evaluation itself
      // is exempt)
      (window.setTimeout as unknown as (code: string, ms: number) => number)('window.__pwned2 = 1', 0);
      const a = document.createElement('a');
      a.href = 'javascript:window.__pwned3=1';
      a.id = 'xss-a';
      document.body.appendChild(a);
    });
    await page.locator('#xss-a').dispatchEvent('click');
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return [w.__pwned, w.__pwned2, w.__pwned3];
    });
    expect(r).toEqual([undefined, undefined, undefined]);
    expect((await violations()).length, 'the blocked attempts are reported as violations').toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------------------------------------- 2. user sites

test.describe('user-site rendering under the CSP', () => {
  test('Standalone share page: the site renders, no violations, no scripts or inline handlers in the canvas', async ({ page }) => {
    const site = await seededSite();
    const violations = await watchCsp(page);
    await page.goto(`/s/${site}`);
    const root = page.locator('.wv-root').first();
    await expect(root).toBeVisible({ timeout: 30_000 });
    // hydrated: the runtime reacts to input (the first focusable control of the page is interactive)
    await page.waitForLoadState('networkidle');
    const bad = await page.evaluate(() => {
      const out: string[] = [];
      for (const r of document.querySelectorAll('.wv-root')) {
        if (r.querySelector('script, iframe, object, embed, base, form[action], meta')) out.push('forbidden element');
        for (const el of r.querySelectorAll('*')) {
          for (const a of el.attributes) {
            if (/^on/i.test(a.name)) out.push(`${el.tagName} ${a.name}`);
            if (/^(href|src|action|formaction|xlink:href)$/i.test(a.name) && /^\s*(javascript|data|vbscript):/i.test(a.value)) out.push(`${el.tagName} ${a.name}=${a.value}`);
          }
        }
      }
      return out;
    });
    expect(bad).toEqual([]);
    expect(await violations()).toEqual([]);
  });

  test('Feed Mode plays sites with no violations', async ({ page }) => {
    const violations = await watchCsp(page);
    await page.goto('/feed');
    await expect(page.getByTestId('feed-player')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.wv-root').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    expect(await violations()).toEqual([]);
  });

  test('Studio (preview + language worker) works under the CSP', async ({ page }) => {
    const token = await signIn(page);
    const created = await api<{ id: string }>(token, 'POST', '/v1/studio/sites', { kind: 'page', title: `CSP studio ${Date.now()}`, visibility: 'private', starter: 'blank' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const violations = await watchCsp(page);
    await page.goto(`/studio/${created.body.id}`);
    await expect(page.getByTestId('studio-preview').locator('.wv-root').first()).toBeVisible({ timeout: 60_000 });
    await page.getByRole('radiogroup', { name: 'Editor mode' }).getByRole('radio', { name: 'Code' }).click();
    await expect(page.locator('.cm-content')).toBeVisible();
    // the language worker answers (diagnostics/completions come from it); give it time to boot
    await page.waitForTimeout(2_000);
    expect(await violations()).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------- 3. open redirects

test.describe('open redirects', () => {
  const tricks = ['/%09/' + EVIL, '/%0A/' + EVIL, '/%0D/' + EVIL, '/%5C' + EVIL, '//' + EVIL, '/%5C/' + EVIL, '/%09%5C' + EVIL, 'https://' + EVIL, '/%2F' + EVIL];

  for (const next of tricks) {
    test(`post-login next=${next} stays on WEBSTER`, async ({ page }) => {
      await page.route(`**://${EVIL}/**`, (r) => r.fulfill({ status: 200, body: 'left WEBSTER' }));
      await page.goto(`/login?next=${next}`);
      await page.getByLabel('Email or handle').fill(SEED_LOGIN);
      await page.getByLabel('Password').fill(SEED_PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.waitForURL((u) => !u.pathname.startsWith('/login') || u.host !== new URL(WEB).host, { timeout: 30_000 });
      await page.waitForLoadState('domcontentloaded');
      expect(new URL(page.url()).host).toBe(new URL(WEB).host);
    });
  }

  test('a signed-in visit of /login?next=… never redirects off-site', async ({ page, request }) => {
    const token = await loginToken();
    for (const next of tricks) {
      const res = await request.get(`/login?next=${next}`, { headers: { cookie: `wst=${token}` }, maxRedirects: 0 });
      const loc = res.headers()['location'];
      if (loc) expect(new URL(loc, WEB).host, `next=${next} → ${loc}`).toBe(new URL(WEB).host);
    }
    void page;
  });

  test('short links and vanity URLs only redirect on-site', async ({ request }) => {
    for (const p of ['/c/AAAAAAA', '/@jiwoo.kim', '/@nobody.here']) {
      const res = await request.get(p, { maxRedirects: 0 });
      const loc = res.headers()['location'];
      if (loc) expect(new URL(loc, WEB).host, `${p} → ${loc}`).toBe(new URL(WEB).host);
    }
  });
});

// ------------------------------------------------------------------------------------------------- 4. link shim

test.describe('link shim /l', () => {
  const blocked = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'javascript\n:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//' + EVIL + '/x',
    '/\\' + EVIL,
    'https://user:pass@' + EVIL + '/',
  ];
  for (const u of blocked) {
    test(`blocks ${JSON.stringify(u)}`, async ({ page }) => {
      await page.goto(`/l?u=${encodeURIComponent(u)}`);
      await expect(page.getByText('This link is blocked')).toBeVisible();
      const hrefs = await page.locator('a[href]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
      for (const h of hrefs) {
        expect(h, 'no dangerous link').not.toMatch(/^(javascript|data|vbscript|file):/i);
        expect(new URL(h).host, `link ${h}`).toBe(new URL(WEB).host);
      }
    });
  }

  for (const u of ['webster:/\\' + EVIL, 'webster:////' + EVIL, 'webster:/%5C' + EVIL]) {
    test(`a webster: trick ${JSON.stringify(u)} never links off-site`, async ({ page }) => {
      await page.goto(`/l?u=${encodeURIComponent(u)}`);
      const hrefs = await page.locator('a[href]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
      for (const h of hrefs) expect(new URL(h).host, `link ${h}`).toBe(new URL(WEB).host);
      await expect(page.getByText("You’re leaving WEBSTER")).toHaveCount(0);
    });
  }

  // A10 S2 review: paths that only become `//host` after dot-segment / backslash normalisation
  for (const u of ['webster:/.\\/' + EVIL + '/x', 'webster:/a/..\\/' + EVIL + '/x', 'webster:/.//' + EVIL + '/x', `${WEB}//${EVIL}/x`, `${WEB}/.\\/${EVIL}/x`, `${WEB}/a/..//${EVIL}/x`]) {
    test(`a normalising path ${JSON.stringify(u)} never links or navigates off-site`, async ({ page }) => {
      await page.goto(`/l?u=${encodeURIComponent(u)}`);
      await expect(page.getByText('You’re leaving WEBSTER')).toHaveCount(0);
      const hrefs = await page.locator('a[href]').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
      for (const h of hrefs) expect(new URL(h).host, `link ${h}`).toBe(new URL(WEB).host);
      const open = page.getByRole('link', { name: 'Open', exact: true });
      if (await open.count()) {
        await open.click();
        await page.waitForLoadState('domcontentloaded');
        expect(new URL(page.url()).host, 'Open stays on WEBSTER').toBe(new URL(WEB).host);
      }
    });
  }

  test('external links get the interstitial with the registrable domain and no referrer', async ({ page }) => {
    await page.goto(`/l?u=${encodeURIComponent('https://login.paypal.com.' + EVIL + '/a?b=1')}`);
    await expect(page.getByText('You’re leaving WEBSTER')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(EVIL);
    const cont = page.getByRole('link', { name: /Continue/ });
    await expect(cont).toHaveAttribute('rel', /noreferrer/);
    await expect(cont).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  test('IDN hosts are shown in punycode', async ({ page }) => {
    await page.goto(`/l?u=${encodeURIComponent('https://аррӏе.com/')}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^xn--/);
  });
});

// ------------------------------------------------------------------------------------------------- 5. API surface

test.describe('API surface', () => {
  test('API responses carry the security headers', async () => {
    const site = await seededSite();
    for (const p of ['/v1/feed?limit=1', `/v1/sites/${site}`, '/v1/nope']) {
      const res = await fetch(API + p);
      expect(res.headers.get('x-content-type-options'), p).toBe('nosniff');
      expect(res.headers.get('x-frame-options'), p).toBe('DENY');
      expect(res.headers.get('referrer-policy'), p).toBe('strict-origin-when-cross-origin');
      const d = directives(res.headers.get('content-security-policy') ?? '');
      expect(d.get('default-src'), p).toEqual(["'none'"]);
      expect(d.get('frame-ancestors'), p).toEqual(["'none'"]);
    }
  });

  test('CORS: only the exact allowed origin gets credentials', async () => {
    const pre = (origin: string) =>
      fetch(API + '/v1/auth/me', { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-webster-csrf' } });
    const good = await pre(WEB);
    expect(good.headers.get('access-control-allow-origin')).toBe(WEB);
    expect(good.headers.get('access-control-allow-credentials')).toBe('true');
    for (const o of [`https://${EVIL}`, `${WEB}.${EVIL}`, 'null', WEB.replace('http:', 'https:'), `${WEB}:1`]) {
      const r = await pre(o);
      expect(r.headers.get('access-control-allow-origin'), o).toBeNull();
      expect(r.headers.get('access-control-allow-credentials'), o).toBeNull();
    }
  });

  test('CSRF: cookie-authenticated writes need the header and an allowed Origin', async () => {
    const token = await loginToken();
    const body = JSON.stringify({ display_name: 'CSRF probe' });
    const write = (h: Record<string, string>) => fetch(API + '/v1/me/profile', { method: 'PATCH', headers: { cookie: `wst=${token}`, 'Content-Type': 'application/json', ...h }, body });
    for (const [h, why] of [
      [{ Origin: WEB }, 'no csrf header'],
      [{ 'X-Webster-CSRF': '1', Origin: `https://${EVIL}` }, 'foreign origin'],
      [{ 'X-Webster-CSRF': '1' }, 'no origin'],
      [{ 'X-Webster-CSRF': '1', Origin: 'null' }, 'null origin'],
      [{ 'X-Webster-CSRF': '1', Referer: `https://${EVIL}/x` }, 'foreign referer'],
    ] as const) {
      const r = await write(h);
      expect(r.status, why).toBe(403);
      expect(((await r.json()) as { error: { code: string } }).error.code, why).toBe('csrf_failed');
    }
    const ok = await write({ 'X-Webster-CSRF': '1', Origin: WEB });
    expect(ok.status).toBe(200);
    // login itself cannot be forged cross-site: a form can only send text/plain or multipart, which is refused
    const form = await fetch(API + '/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ login: SEED_LOGIN, password: SEED_PASSWORD }) });
    expect(form.status).toBe(400);
  });

  test('WebSocket: cookie auth from a foreign Origin is refused, the allowed Origin is accepted', async () => {
    const token = await loginToken();
    const up = (origin: string) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request(API + '/v1/ws', {
          headers: { cookie: `wst=${token}`, Origin: origin, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Protocol': 'webster.v1' },
        });
        req.on('upgrade', (res, socket) => {
          socket.destroy();
          resolve(res.statusCode ?? 0);
        });
        req.on('response', (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end();
      });
    expect(await up(`https://${EVIL}`)).toBe(403);
    expect(await up(`${WEB}.${EVIL}`)).toBe(403);
    expect(await up(WEB)).toBe(101);
  });

  test('session cookie: HttpOnly + SameSite=Lax, rotated on login, revoked on logout', async ({ page }) => {
    await page.goto('/login');
    const login = async () => {
      const resp = page.waitForResponse((r) => r.url().endsWith('/v1/auth/login') && r.request().method() === 'POST');
      await page.getByLabel('Email or handle').fill(SEED_LOGIN);
      await page.getByLabel('Password').fill(SEED_PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      const r = await resp;
      expect(r.status()).toBe(200);
      const sc = (await r.headerValue('set-cookie')) ?? '';
      expect(sc).toMatch(/^wst=wst_/);
      expect(sc).toMatch(/HttpOnly/i);
      expect(sc).toMatch(/SameSite=Lax/i);
      expect(sc).toMatch(/Path=\//i);
      await page.waitForURL((u) => !u.pathname.startsWith('/login'));
      return (await page.context().cookies(WEB)).find((c) => c.name === 'wst')!;
    };
    const first = await login();
    expect(first.httpOnly).toBe(true);
    // the cookie is not readable from page scripts
    expect(await page.evaluate(() => document.cookie)).not.toContain('wst=');
    // fixation: a cookie value chosen by an attacker is replaced by a fresh server-issued token on login
    const planted = `wst_${'A'.repeat(43)}`;
    await page.context().clearCookies();
    await page.context().addCookies([{ name: 'wst', value: planted, url: WEB, httpOnly: true, sameSite: 'Lax' }]);
    await page.goto('/login');
    const second = await login();
    expect(second.value).not.toBe(planted);
    expect(second.value).not.toBe(first.value);
    // logout through the app revokes the session server-side
    const out = await page.evaluate(async () => (await fetch('/v1/auth/logout', { method: 'POST', headers: { 'X-Webster-CSRF': '1' } })).status);
    expect(out).toBe(204);
    const me = await fetch(API + '/v1/auth/me', { headers: { cookie: `wst=${second.value}` } });
    expect(me.status).toBe(401);
    expect(((await me.json()) as { error: { code: string } }).error.code).toBe('session_expired');
  });

  test('login does not reveal whether an account exists', async () => {
    const a = await api<{ error: { code: string; message: string } }>(null, 'POST', '/v1/auth/login', { login: SEED_LOGIN, password: 'wrong-password-123' });
    const b = await api<{ error: { code: string; message: string } }>(null, 'POST', '/v1/auth/login', { login: 'no.such.user.zz', password: 'wrong-password-123' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.error).toEqual(b.body.error);
  });
});
