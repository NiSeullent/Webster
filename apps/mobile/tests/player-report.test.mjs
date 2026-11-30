// Player report entry after merging W4 (the `/report` screen) and W5 (the player's More menu, src/player/PlayerMenu.tsx):
// both players open the More menu, whose Report rows push `/report?target_type=&target_id=&subject=` because the root
// navigator registers the `report` route. The pure parts (targets, path, owner rule, W4 parameter check) are in
// tests/player-report.test.ts; this file checks the wiring statically (no RN render harness here).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => readFileSync(path.join(appDir, p), 'utf8');

test('the root stack registers the report route the player menu looks for', () => {
  assert.match(read('src/app/_layout.tsx'), /<Stack\.Screen name="report"/);
  assert.match(read('src/player/report.ts'), /export const REPORT_ROUTE = 'report'/);
  assert.match(read('src/player/PlayerMenu.tsx'), /action === 'route' \? reportPath\(t\)/);
});

test('both players render the More menu with the viewer-aware report targets', () => {
  const player = read('src/player/SitePlayer.tsx');
  assert.equal((player.match(/<PlayerMenu /g) ?? []).length, 2, 'FeedPlayer and StandalonePlayer');
  assert.equal((player.match(/reportTargets\((session|current), me\?\.id \?\? null\)/g) ?? []).length, 2);
});

test('the menu is an in-app modal (every row and Cancel survive on Android, unlike a >3-button Alert)', () => {
  const menu = read('src/player/PlayerMenu.tsx');
  assert.match(menu, /<Modal /);
  assert.match(menu, /label="Cancel"/);
  assert.doesNotMatch(menu, /Alert\.alert/);
});
