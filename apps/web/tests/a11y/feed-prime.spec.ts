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
import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { contextFor, quiet } from './audit';
import { call, world, WEB } from './world';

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

test('server-side API calls of /feed are rate-limited on the viewer address, not on the web server', async ({ request }) => {
  const client = `203.0.113.${10 + Math.floor(Math.random() * 200)}`;
  const res = await request.get(`${WEB}/feed`, { headers: { 'x-forwarded-for': client } });
  expect(res.status()).toBe(200);
  const ns = process.env.WEBSTER_A11Y_NAMESPACE ?? 'a15';
  const db = process.env.WEBSTER_A11Y_VALKEY_DB ?? '15';
  const keys = execFileSync('redis-cli', ['-n', db, '--scan', '--pattern', `${ns}:rl:*ip:${client}`], { encoding: 'utf8' }).trim();
  expect(keys, `rate-limit buckets of ${client} after one /feed load (priming calls getFeed, getPublicSite, getSiteBundle)`).not.toBe('');
});
