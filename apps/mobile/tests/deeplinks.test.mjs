// node --test (Node ≥ 22.18 strips TypeScript types natively)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mapIncomingPath, LINK_PATH_PREFIXES } from '../src/lib/deeplinks.ts';

const SITE = 'sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const STORY = 'sto_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('share URLs map onto routes', () => {
  assert.equal(mapIncomingPath(`/s/${SITE}`), `/s/${SITE}`);
  assert.equal(mapIncomingPath(`/s/${SITE}/about?intent=webster.follow`), `/s/${SITE}/about?intent=webster.follow`);
  assert.equal(mapIncomingPath(`https://webster.app/st/${STORY}`), `/st/${STORY}`);
  assert.equal(mapIncomingPath('/c/Ab3dE5g'), '/c/Ab3dE5g');
});

test('vanity handles go through /h/<handle>', () => {
  assert.equal(mapIncomingPath('/@Jane_Doe'), '/h/jane_doe');
  assert.equal(mapIncomingPath('https://webster.app/@jane'), '/h/jane');
  assert.equal(mapIncomingPath('/@x'), '/@x'); // too short: not a handle, falls through to not-found
});

test('app config declares the scheme, universal links and verified App Links', () => {
  const out = execFileSync('npx', ['expo', 'config', '--type', 'public', '--json'], {
    cwd: appDir,
    env: { ...process.env, WEBSTER_LINK_HOST: 'links.example.test', EXPO_NO_TELEMETRY: '1' },
    encoding: 'utf8',
  });
  const c = JSON.parse(out);
  assert.equal(c.scheme, 'webster');
  // A6.3: universal links and shared web credentials (the AASA emits both applinks and webcredentials).
  assert.deepEqual(c.ios.associatedDomains, ['applinks:links.example.test', 'webcredentials:links.example.test']);
  const f = c.android.intentFilters[0];
  assert.equal(f.autoVerify, true);
  assert.deepEqual(
    f.data.map((d) => `${d.scheme}://${d.host}${d.pathPrefix}`),
    LINK_PATH_PREFIXES.map((p) => `https://links.example.test${p}`),
  );
});

test('every mapped share URL lands on an expo-router screen (Standalone player routes)', async () => {
  const { existsSync } = await import('node:fs');
  const routeFor = (p) => {
    const seg = new URL(p, 'https://x.test').pathname.split('/').filter(Boolean);
    const candidates = {
      s: seg.length === 2 ? 's/[siteId]/index.tsx' : 's/[siteId]/[pageSlug].tsx',
      st: 'st/[storyId].tsx',
      c: 'c/[code].tsx',
      h: 'h/[handle].tsx',
      u: 'u/[userId].tsx',
    };
    return candidates[seg[0]];
  };
  for (const url of [`https://webster.app/s/${SITE}`, `https://webster.app/s/${SITE}/photos`, `/st/${STORY}`, 'https://webster.app/c/Ab3dE5g', 'https://webster.app/@jane']) {
    const mapped = mapIncomingPath(url);
    const file = routeFor(mapped);
    assert.ok(file, `no route for ${url} → ${mapped}`);
    assert.ok(existsSync(path.join(appDir, 'src/app', file)), `missing screen ${file} for ${url}`);
  }
});
