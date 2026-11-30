// Player Report (A9.6.report, G8.2): the path pushed to the `/report` screen, the targets offered, and the in-player
// fallback used while no `report` route is registered (the screen comes from W4; until it is merged the More menu
// must not land on +not-found).
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { PLAYER_REPORT_REASONS, REPORT_ROUTE, createPlayerReporter, reportAction, reportPath, reportTargets } from '@/player/report';

const SITE = 'sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const PAGE_A = 'pag_01J9Z8Q4X3K7M2N5P6R8S9T0VA';
const PAGE_B = 'pag_01J9Z8Q4X3K7M2N5P6R8S9T0VB';
const STORY = 'sto_01J9Z8Q4X3K7M2N5P6R8S9T0VW';

const site = (pages: Array<{ id: string; key: string; title: string }>) => ({ id: SITE, title: 'Jane’s garden', pages });

describe('report path (contract with the /report screen: target_type, target_id, optional subject)', () => {
  it('encodes the target and the subject like the route expects', () => {
    expect(reportPath({ type: 'site', id: SITE })).toBe(`/report?target_type=site&target_id=${SITE}`);
    expect(reportPath({ type: 'page', id: PAGE_A, subject: '“About” & more' })).toBe(
      `/report?target_type=page&target_id=${PAGE_A}&subject=${encodeURIComponent('“About” & more').replace(/%20/g, '+')}`,
    );
    const q = new URLSearchParams(reportPath({ type: 'story', id: STORY, subject: 'Jane’s story' }).split('?')[1]);
    expect(Object.fromEntries(q)).toEqual({ target_type: 'story', target_id: STORY, subject: 'Jane’s story' });
  });
});

describe('report targets', () => {
  it('offers the story, the site and (on multi-page sites) the current page, with subjects', () => {
    const t = reportTargets({ site: site([{ id: PAGE_A, key: 'home', title: 'Home' }, { id: PAGE_B, key: 'about', title: 'About' }]), pageKey: 'about', story: { id: STORY } });
    expect(t.map((x) => [x.type, x.id, x.label])).toEqual([
      ['story', STORY, 'Report story'],
      ['site', SITE, 'Report site'],
      ['page', PAGE_B, 'Report this page'],
    ]);
    expect(t[1]!.subject).toBe('Jane’s garden');
    expect(t[2]!.subject).toBe('About');
  });

  it('offers the site owner nothing to report, everyone else the usual targets', () => {
    const owned = { ...site([{ id: PAGE_A, key: 'home', title: 'Home' }, { id: PAGE_B, key: 'about', title: 'About' }]), owner: { id: 'usr_owner' } };
    expect(reportTargets({ site: owned, pageKey: 'about', story: { id: STORY }, viewerId: 'usr_owner' })).toEqual([]);
    expect(reportTargets({ site: owned, pageKey: 'about', story: null, viewerId: 'usr_other' }).map((x) => x.type)).toEqual(['site', 'page']);
  });

  it('omits the page on one-page sites and drops ids the report screen would reject', () => {
    expect(reportTargets({ site: site([{ id: PAGE_A, key: 'home', title: 'Home' }]), pageKey: 'home', story: null }).map((x) => x.type)).toEqual(['site']);
    const bad = reportTargets({ site: { id: 'local-site', title: 'x', pages: [{ id: 'p1', key: 'a', title: 'A' }, { id: 'p2', key: 'b', title: 'B' }] }, pageKey: 'a', story: { id: 'sto_short' } });
    expect(bad).toEqual([]);
  });
});

describe('report action (route when registered, sign-in when signed out, in-player fallback otherwise)', () => {
  it('pushes the route only when the root navigator has it', () => {
    expect(reportAction({ routeNames: ['(tabs)', REPORT_ROUTE], signedIn: true })).toBe('route');
    expect(reportAction({ routeNames: ['(tabs)', 's/[siteId]/index'], signedIn: true })).toBe('inline');
    expect(reportAction({ routeNames: undefined, signedIn: true })).toBe('inline');
  });
  it('asks a signed-out viewer to sign in (createReport needs a session)', () => {
    expect(reportAction({ routeNames: [REPORT_ROUTE], signedIn: false })).toBe('signin');
    expect(reportAction({ routeNames: [], signedIn: false })).toBe('signin');
  });
});

describe('in-player reporter (fallback while the /report screen is not merged)', () => {
  it('sends createReport with the target and reason and reports success', async () => {
    const call = vi.fn(async () => ({ id: 'rep_1' }));
    const r = createPlayerReporter({ call });
    await expect(r.submit({ type: 'page', id: PAGE_A }, 'spam', '  ')).resolves.toEqual({ ok: true });
    expect(call).toHaveBeenCalledWith('createReport', { body: { target_type: 'page', target_id: PAGE_A, reason: 'spam' } });
    await r.submit({ type: 'site', id: SITE }, 'other', ' looks fake ');
    expect(call).toHaveBeenLastCalledWith('createReport', { body: { target_type: 'site', target_id: SITE, reason: 'other', details: 'looks fake' } });
  });

  it('returns the error instead of throwing, and treats 409 (already reported) as done', async () => {
    const fail = createPlayerReporter({ call: vi.fn(async () => Promise.reject(Object.assign(new Error('Server error'), { status: 500 }))) });
    await expect(fail.submit({ type: 'site', id: SITE }, 'spam', '')).resolves.toEqual({ ok: false, error: 'Server error' });
    const dup = createPlayerReporter({ call: vi.fn(async () => Promise.reject(Object.assign(new Error('dup'), { status: 409 }))) });
    await expect(dup.submit({ type: 'site', id: SITE }, 'spam', '')).resolves.toEqual({ ok: true });
  });

  it('offers only reasons of the ReportReason enum (docs/api/openapi.yaml)', () => {
    const yaml = readFileSync(fileURLToPath(new URL('../../../docs/api/openapi.yaml', import.meta.url)), 'utf8');
    const block = yaml.split('\n    ReportReason:\n')[1]!.split(/\n    \S/)[0]!;
    const allowed = [...block.matchAll(/^\s+- (\w+)$/gm)].map((m) => m[1]);
    expect(allowed.length).toBeGreaterThan(5);
    for (const r of PLAYER_REPORT_REASONS) expect(allowed).toContain(r.value);
    expect(PLAYER_REPORT_REASONS.map((r) => r.value)).toContain('other');
  });
});

// Activates once the W4 report screen is merged: every target the player offers must pass its parameter check, so
// the screen never shows "Nothing to report" for a player report.
const w4Model = fileURLToPath(new URL('../src/features/report/model.ts', import.meta.url));
describe.runIf(existsSync(w4Model))('player targets against the merged /report screen', () => {
  it('parses every player report path', async () => {
    const { parseReportParams } = (await import(/* @vite-ignore */ w4Model)) as { parseReportParams: (q: Record<string, string>) => unknown };
    const t = reportTargets({ site: site([{ id: PAGE_A, key: 'home', title: 'Home' }, { id: PAGE_B, key: 'about', title: 'About' }]), pageKey: 'about', story: { id: STORY } });
    for (const x of t) {
      const q = Object.fromEntries(new URLSearchParams(reportPath(x).split('?')[1]));
      expect(parseReportParams(q)).toMatchObject({ target_type: x.type, target_id: x.id });
    }
  });
});
