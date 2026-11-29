/**
 * Feed priming (Q1-15, src/player/feedPrime.ts) regressions found by the Q1 review, proved against the real server:
 *  - The prime travels in the RSC payload of /feed, which the Next router cache replays on Back: the player remounted
 *    and rendered the primed site again without asking the API, so a site made private (or the viewer blocked) in
 *    the meantime was still shown. A prime is now usable once per server render (nonce) and only while fresh.
 *  - Server-side API calls (priming, the standalone SSR) reached the API from the web server's own address, so every
 *    anonymous viewer shared one `ip:` rate-limit bucket; 110 anonymous /feed loads turned SSR off for everybody.
 *    serverApi now forwards the client chain (X-Forwarded-For) and the API trusts the web tier as a proxy
 *    (WEBSTER_TRUSTED_PROXIES), so each viewer is limited on their own address.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { contextFor, quiet } from './audit';
import { call, world } from './world';

test.skip(() => test.info().project.name !== 'desktop', 'server behaviour, checked once on the desktop project');

const CURRENT = '[data-wv-surface][data-wv-role="current"]';

async function publishPublic(heading: string): Promise<string> {
  const t = world().tokens['juno.choi']!;
  const site = await call<{ id: string }>(t, 'POST', '/v1/studio/sites', { kind: 'page', title: heading, visibility: 'public', lang: 'en' });
  const src = `webster 1.0\n\nsite {\n  title: "${heading}"\n  kind: page\n  lang: "en"\n}\n\npage home "Home" {\n  Section(padding: $space.lg) { Heading(level: 1) { "${heading}" } }\n}\n`;
  await call(t, 'PUT', `/v1/studio/sites/${site.id}/files/main.wview`, { content: src });
  const ver = await call<{ id: string }>(t, 'POST', `/v1/studio/sites/${site.id}/versions`, { message: 'prime' });
  await call(t, 'POST', `/v1/studio/sites/${site.id}/publish`, { version_id: ver.id, confirm: true });
  return site.id;
}

test('Back to a primed feed re-checks access: a site made private meanwhile is not shown from the router cache', async ({ browser }) => {
  const w = world();
  const heading = `Primed secret ${Math.random().toString(36).slice(2, 8)}`;
  const siteId = await publishPublic(heading);
  const { ctx, page } = await contextFor(browser, w.tokens[w.viewer]!);
  await page.goto(`/feed?start=${siteId}`);
  await expect(page.getByTestId('feed-player')).toHaveAttribute('data-site-id', siteId, { timeout: 30_000 });
  await expect(page.locator(CURRENT).getByRole('heading', { name: heading })).toBeVisible();
  await quiet(page);

  await page.getByRole('link', { name: 'Explore' }).first().click();
  await page.waitForURL('**/explore**');
  await call(w.tokens['juno.choi']!, 'PATCH', `/v1/studio/sites/${siteId}`, { visibility: 'private' });
  // The API now refuses the site to the viewer.
  await expect(call(w.tokens[w.viewer]!, 'GET', `/v1/sites/${siteId}`)).rejects.toThrow(/→ 404/);

  const asked: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith(`/v1/sites/${siteId}`) || u.pathname === '/v1/feed') asked.push(`${r.method()} ${u.pathname}`);
  });
  await page.goBack();
  await page.waitForURL('**/feed?start=**');
  await expect.poll(() => asked.length, { message: 'the player asks the API again after Back', timeout: 15_000 }).toBeGreaterThan(0);
  await expect(page.getByTestId('feed-player')).not.toHaveAttribute('data-site-id', siteId, { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: heading })).toHaveCount(0);
  await ctx.close();
});

/** Starts `cmd` in its own process group and resolves once `url` answers; `stop()` kills the group. */
async function serve(cmd: string, args: string[], env: Record<string, string>, url: string, cwd?: string): Promise<{ stop: () => void; log: () => string }> {
  let out = '';
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout!.on('data', (d) => (out += String(d)));
  p.stderr!.on('data', (d) => (out += String(d)));
  const stop = () => {
    try {
      process.kill(-p.pid!, 'SIGTERM');
    } catch {
      /* gone */
    }
  };
  for (let i = 0; i < 120; i++) {
    if (p.exitCode !== null) break;
    try {
      if ((await fetch(url)).status < 500) return { stop, log: () => out };
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error(`${cmd} did not start: ${out.slice(-2000)}`);
}

/**
 * Production-like limits: a second API on the same database with WEBSTER_RATE_LIMIT_SCALE=0.1 (anonymous `read` =
 * 30/min per address) behind a second `next start`, the web tier trusted as proxy like the docker subnet in deploy.
 * 15 anonymous /feed loads from 15 addresses (45 server-side reads) must all be primed; with one shared bucket the
 * later ones were not (and the standalone SSR of every viewer went with them).
 */
test('server-side API calls of /feed are rate-limited on the viewer address, not on the web server', async () => {
  test.setTimeout(240_000);
  const bin = process.env.WEBSTER_A11Y_BIN ?? path.join(process.env.TMPDIR ?? '/tmp', 'webster-a15-a11y');
  test.skip(!existsSync(bin), `API binary ${bin} (built by start-api.sh) is missing`);
  const root = path.resolve(import.meta.dirname, '../../../..');
  const apiPort = process.env.A11Y_RL_API_PORT ?? '19150';
  const webPort = process.env.A11Y_RL_WEB_PORT ?? '19151';
  const db = process.env.WEBSTER_A11Y_DB ?? 'webster_a15_a11y';
  const api = await serve(
    bin,
    ['serve'],
    {
      WEBSTER_NAMESPACE: process.env.WEBSTER_A11Y_NAMESPACE ?? 'a15',
      WEBSTER_HTTP_ADDR: `:${apiPort}`,
      WEBSTER_PUBLIC_URL: `http://localhost:${webPort}`,
      WEBSTER_DATABASE_URL: `postgres://webster:webster@localhost:5432/${db}?sslmode=disable`,
      WEBSTER_VALKEY_URL: `redis://localhost:6379/${process.env.WEBSTER_A11Y_VALKEY_DB ?? '15'}`,
      WEBSTER_MEILI_KEY: 'webster-dev-master-key',
      WEBSTER_S3_ACCESS_KEY: 'webster',
      WEBSTER_S3_SECRET_KEY: 'webster-secret',
      WEBSTER_ALLOWED_ORIGINS: `http://localhost:${webPort}`,
      WEBSTER_WV_CLI: path.join(root, 'packages/cli/dist/wv.mjs'),
      WEBSTER_PAYMENT_PROVIDER: 'fake',
      WEBSTER_PUSH_PROVIDER: 'log',
      WEBSTER_RATE_LIMIT_SCALE: '0.1',
      WEBSTER_TRUSTED_PROXIES: '127.0.0.1/32,::1/128',
      WEBSTER_LOG_LEVEL: 'warn',
    },
    `http://localhost:${apiPort}/readyz`,
  );
  let web: Awaited<ReturnType<typeof serve>> | null = null;
  try {
    web = await serve('npx', ['next', 'start', '--port', webPort], { WEBSTER_API_ORIGIN: `http://localhost:${apiPort}`, WEBSTER_PUBLIC_ORIGIN: `http://localhost:${webPort}`, NEXT_TELEMETRY_DISABLED: '1' }, `http://localhost:${webPort}/login`, path.resolve(import.meta.dirname, '../..'));
    const unprimed: number[] = [];
    const base = 10 + Math.floor(Math.random() * 100);
    for (let i = 0; i < 15; i++) {
      const res = await fetch(`http://localhost:${webPort}/feed?seed=rl${i}`, { headers: { 'x-forwarded-for': `203.0.113.${base + i}` } });
      expect(res.status).toBe(200);
      // The prime travels in the RSC payload of the page (feedRequestId of the primed getFeed page).
      if (!(await res.text()).includes('feedRequestId')) unprimed.push(i + 1);
    }
    expect(unprimed, 'anonymous /feed loads (each from its own address) rendered without a prime: the server-side reads were limited on one shared bucket').toEqual([]);
  } finally {
    web?.stop();
    api.stop();
  }
});
