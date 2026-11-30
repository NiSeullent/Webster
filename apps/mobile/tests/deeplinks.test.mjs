// node --test (Node ≥ 22.18 strips TypeScript types natively)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mapIncomingPath, LINK_PATH_PREFIXES, canonicalRoute } from '../src/lib/deeplinks.ts';

const SITE = 'sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const STORY = 'sto_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const USER = 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const COL = 'col_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const LST = 'lst_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const BIZ = 'biz_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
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

test('vanity site URLs /@handle/slug go through /h/<handle>/<slug> (A6.3)', () => {
  assert.equal(mapIncomingPath('https://webster.app/@jiwoo.kim/jiwoo'), '/h/jiwoo.kim/jiwoo');
  assert.equal(mapIncomingPath('/@Jiwoo.Kim/portfolio/'), '/h/jiwoo.kim/portfolio');
  // a page of the site keeps its slug as ?page=
  assert.equal(mapIncomingPath('/@jane/shop/contact'), '/h/jane/shop?page=contact');
  // invalid handles / slugs are not rewritten (they land on +not-found)
  assert.equal(mapIncomingPath('/@x/site'), '/@x/site');
  assert.equal(mapIncomingPath('/@.jane/site'), '/@.jane/site');
  assert.equal(mapIncomingPath('/@jane/Bad_Slug!'), '/@jane/Bad_Slug!');
  assert.equal(mapIncomingPath('/@jane/-bad'), '/@jane/-bad');
});

test('canonical share-link paths map onto in-app screens (A6.10b, c/[code])', () => {
  assert.equal(canonicalRoute(`https://webster.app/s/${SITE}`), `/s/${SITE}`);
  assert.equal(canonicalRoute(`https://webster.app/s/${SITE}/about`), `/s/${SITE}/about`);
  assert.equal(canonicalRoute(`https://webster.app/st/${STORY}`), `/st/${STORY}`);
  assert.equal(canonicalRoute(`https://webster.app/u/${USER}`), `/u/${USER}`);
  assert.equal(canonicalRoute(`https://webster.app/collections/${COL}`), `/collections/${COL}`);
  assert.equal(canonicalRoute(`https://webster.app/marketplace/${LST}`), `/marketplace/${LST}`);
  assert.equal(canonicalRoute(`https://webster.app/b/${BIZ}`), `/b/${BIZ}`);
  assert.equal(canonicalRoute('https://webster.app/@jane/shop'), '/h/jane/shop');
  // unknown or malformed → Home
  assert.equal(canonicalRoute('https://webster.app/settings'), '/');
  assert.equal(canonicalRoute('https://webster.app/u/not-an-id'), '/');
  assert.equal(canonicalRoute(`https://webster.app/collections/${USER}`), '/');
  assert.equal(canonicalRoute('::not a url'), '/');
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
      h: seg.length === 2 ? 'h/[handle].tsx' : 'h/[handle]/[slug].tsx',
      u: 'u/[userId].tsx',
      collections: 'collections/[id].tsx',
      marketplace: 'marketplace/[listingId].tsx',
      b: 'b/[businessId].tsx',
    };
    return candidates[seg[0]];
  };
  const urls = [
    `https://webster.app/s/${SITE}`,
    `https://webster.app/s/${SITE}/photos`,
    `/st/${STORY}`,
    'https://webster.app/c/Ab3dE5g',
    'https://webster.app/@jane',
    'https://webster.app/@jiwoo.kim/jiwoo',
  ];
  for (const url of urls) {
    const mapped = mapIncomingPath(url);
    const file = routeFor(mapped);
    assert.ok(file, `no route for ${url} → ${mapped}`);
    assert.ok(existsSync(path.join(appDir, 'src/app', file)), `missing screen ${file} for ${url}`);
  }
  for (const url of [`https://webster.app/u/${USER}`, `https://webster.app/collections/${COL}`, `https://webster.app/marketplace/${LST}`]) {
    const mapped = canonicalRoute(url);
    const file = routeFor(mapped);
    assert.ok(file && existsSync(path.join(appDir, 'src/app', file)), `missing screen for ${url} → ${mapped}`);
  }
});
