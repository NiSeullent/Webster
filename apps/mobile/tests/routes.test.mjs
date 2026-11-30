// The app's file routes build into one expo-router tree without conflicts (e.g. `u/[userId].tsx` next to
// `u/[userId]/followers.tsx`, `(tabs)/explore.tsx` next to `explore/tags/[tag].tsx`), and every path the social
// screens push resolves to a route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(path.join(appDir, 'package.json'));
const { getRoutes } = require('expo-router/build/getRoutesCore');

function walk(dir, base = '.') {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p, `${base}/${n}`) : [`${base}/${n}`];
  });
}

function routeTree() {
  const keys = walk(path.join(appDir, 'src/app'));
  const ctx = Object.assign(() => ({ default: () => null }), { keys: () => keys, resolve: (k) => k, id: 'app' });
  return getRoutes(ctx, {
    platform: 'android',
    getSystemRoute: (r) => ({ ...r, loadRoute: () => ({ default: () => null }), contextKey: `expo-router/${r.route}`, children: [], dynamic: null }),
  });
}

/** Flattened leaf routes as segment arrays, groups removed: [['u', '[userId]', 'followers'], …]. */
function leaves(tree) {
  const out = [];
  const visit = (n, prefix) => {
    const segs = n.route ? n.route.split('/').filter((s) => s && !/^\(.*\)$/.test(s)) : [];
    const full = [...prefix, ...segs];
    if (!n.children || n.children.length === 0) out.push(full.filter((s) => s !== 'index'));
    else n.children.forEach((c) => visit(c, full));
  };
  visit(tree, []);
  return out;
}

function matches(route, pathname) {
  const parts = pathname.split('?')[0].split('/').filter(Boolean);
  if (route.length !== parts.length) return false;
  return route.every((s, i) => /^\[.+\]$/.test(s) || s === parts[i]);
}

test('file routes build into one tree without conflicts', () => {
  const tree = routeTree();
  assert.ok(tree, 'no route tree');
  const ls = leaves(tree).map((r) => r.join('/'));
  for (const r of ['comments', 'comments/reactions', 'report', 'stories', 'stories/new', 'bookmarks', 'collections', 'collections/[id]', 'collections/pick', 'activity', 'share', 'explore', 'explore/tags/[tag]', 'explore/categories/[category]', 'u/[userId]', 'u/[userId]/followers', 'u/[userId]/following', 'u/[userId]/friends', 'u/[userId]/guestbook', 'h/[handle]', 'h/[handle]/[slug]']) {
    assert.ok(ls.includes(r), `route ${r} missing from the tree (${ls.join(', ')})`);
  }
});

test('paths pushed by the social screens resolve to routes (static segments win over dynamic ones)', () => {
  const routes = leaves(routeTree());
  const resolve = (p) => {
    const hits = routes.filter((r) => matches(r, p));
    // expo-router prefers the most specific route: fewer dynamic segments
    hits.sort((a, b) => a.filter((s) => s.startsWith('[')).length - b.filter((s) => s.startsWith('[')).length);
    return hits[0]?.join('/');
  };
  const U = 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
  assert.equal(resolve('/collections/pick?target_type=site&target_id=x'), 'collections/pick');
  assert.equal(resolve('/collections/col_01J9Z8Q4X3K7M2N5P6R8S9T0VW'), 'collections/[id]');
  assert.equal(resolve(`/u/${U}/followers`), 'u/[userId]/followers');
  assert.equal(resolve(`/u/${U}`), 'u/[userId]');
  assert.equal(resolve('/explore/tags/travel'), 'explore/tags/[tag]');
  assert.equal(resolve('/explore'), 'explore');
  assert.equal(resolve('/comments?target_type=site&target_id=x'), 'comments');
  assert.equal(resolve('/h/jiwoo.kim/jiwoo'), 'h/[handle]/[slug]');
  assert.equal(resolve(`/messages/new?user=${U}`), 'messages/new');
  assert.equal(resolve('/guestbook/sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW'), 'guestbook/[id]');
});
