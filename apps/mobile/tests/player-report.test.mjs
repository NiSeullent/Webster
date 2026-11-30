// Player report entry (playerReportActions, src/features/report/model.ts): the feed bar's and the standalone player's "More" menu links to the
// `/report` route for the current site, page and story (G4.Report + A9.6.report, "W5's player links to it").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReportParams, playerReportActions } from '../src/features/report/model.ts';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ulid = (c) => c.repeat(26);
const OWNER = `usr_${ulid('1')}`;
const VIEWER = `usr_${ulid('2')}`;
const site = {
  id: `sit_${ulid('3')}`,
  title: 'Jiwoo’s café',
  owner: { id: OWNER, display_name: 'Jiwoo' },
  pages: [
    { id: `pag_${ulid('4')}`, key: 'home', title: 'Home' },
    { id: `pag_${ulid('5')}`, key: 'menu', title: 'Menu' },
  ],
};
const query = (route) => Object.fromEntries(new URL(route, 'https://x').searchParams);

test('signed-out viewers and the owner get no report entries', () => {
  assert.deepEqual(playerReportActions({ site, pageKey: 'home', viewerId: null }), []);
  assert.deepEqual(playerReportActions({ site, pageKey: 'home', viewerId: OWNER }), []);
});

test('site and current page entries resolve to valid /report routes', () => {
  const acts = playerReportActions({ site, pageKey: 'menu', viewerId: VIEWER });
  assert.deepEqual(acts.map((a) => a.label), ['Report this site', 'Report this page']);
  const [s, p] = acts.map((a) => parseReportParams(query(a.route)));
  assert.deepEqual(s, { target_type: 'site', target_id: site.id, subject: '“Jiwoo’s café”' });
  assert.equal(p.target_type, 'page');
  assert.equal(p.target_id, site.pages[1].id);
  assert.equal(p.subject, '“Menu” in “Jiwoo’s café”');
  for (const a of acts) assert.ok(a.route.startsWith('/report?'));
});

test('a one-page site has no separate page entry; an unknown page key is ignored', () => {
  assert.deepEqual(playerReportActions({ site: { ...site, pages: site.pages.slice(0, 1) }, pageKey: 'home', viewerId: VIEWER }).map((a) => a.label), ['Report this site']);
  assert.deepEqual(playerReportActions({ site, pageKey: 'nope', viewerId: VIEWER }).map((a) => a.label), ['Report this site']);
});

test('a story adds a story entry first', () => {
  const acts = playerReportActions({ site, pageKey: 'home', story: { id: `sto_${ulid('6')}` }, viewerId: VIEWER });
  assert.deepEqual(acts.map((a) => a.label), ['Report this story', 'Report this site', 'Report this page']);
  assert.equal(parseReportParams(query(acts[0].route)).target_type, 'story');
});

test('both players wire the report entries through the action sheet', () => {
  const player = readFileSync(path.join(appDir, 'src/player/SitePlayer.tsx'), 'utf8');
  assert.equal((player.match(/playerReportActions\(/g) ?? []).length, 2, 'FeedPlayer and StandalonePlayer');
  assert.match(player, /showActions\(/);
  assert.match(player, /accessibilityLabel="More options"|'More options'/);
});
