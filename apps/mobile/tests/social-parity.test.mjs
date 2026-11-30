// Mobile social parity (A10 W4): every social operation the web app offers has a caller in the mobile sources, every
// parity route exists, the player host's ui() callbacks no longer stub, and no "coming soon" placeholder remains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = path.join(appDir, 'src');

function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}
const all = files(src).map((f) => ({ f, text: readFileSync(f, 'utf8') }));
const callers = (op) => all.filter(({ text }) => text.includes(`'${op}'`)).map(({ f }) => path.relative(appDir, f));

const OPS = [
  // comments + replies
  'listComments', 'createComment', 'listCommentReplies', 'editComment', 'deleteComment', 'pinComment', 'unpinComment', 'listReactors',
  // DM groups, report, delete
  'createConversation', 'updateConversation', 'addConversationMembers', 'removeConversationMember', 'leaveConversation', 'updateMembership', 'reportMessage', 'deleteMessage',
  // guestbooks
  'getSiteGuestbook', 'getUserGuestbook', 'approveGuestbookEntry', 'rejectGuestbookEntry', 'updateGuestbookSettings', 'pinGuestbookEntry', 'unpinGuestbookEntry', 'replyGuestbookEntry', 'deleteGuestbookEntry',
  // stories
  'createStory', 'listMyStoryArchive', 'listStoryViewers', 'deleteStory',
  // report
  'createReport',
  // explore, follow lists
  'getTag', 'listTagSites', 'listCategorySites', 'listFollowers', 'listFollowing', 'listFriends',
  // collections, bookmarks, activity, share links
  'listMyCollections', 'createCollection', 'getCollection', 'listCollectionItems', 'addCollectionItem', 'removeCollectionItem', 'listBookmarks', 'removeBookmark', 'listMyActivity', 'listMyShareLinks',
];

test('every social operation has a caller in the mobile app', () => {
  const missing = OPS.filter((op) => callers(op).length === 0);
  assert.deepEqual(missing, [], `operations without a mobile caller: ${missing.join(', ')}`);
});

const ROUTES = [
  'comments/index.tsx',
  'comments/reactions.tsx',
  'report.tsx',
  'stories/index.tsx',
  'stories/new.tsx',
  'bookmarks/index.tsx',
  'collections/index.tsx',
  'collections/[id].tsx',
  'collections/pick.tsx',
  'activity/index.tsx',
  'share/index.tsx',
  'explore/tags/[tag].tsx',
  'explore/categories/[category].tsx',
  'u/[userId]/followers.tsx',
  'u/[userId]/following.tsx',
  'u/[userId]/friends.tsx',
  'u/[userId]/guestbook.tsx',
  'h/[handle]/[slug].tsx',
];

test('parity routes exist and are registered in the root stack', () => {
  const layout = readFileSync(path.join(src, 'app/_layout.tsx'), 'utf8');
  for (const r of ROUTES) {
    assert.ok(existsSync(path.join(src, 'app', r)), `missing route ${r}`);
    const name = r.replace(/\.tsx$/, '');
    assert.ok(layout.includes(`name="${name}"`), `route ${name} is not registered in app/_layout.tsx`);
  }
});

test('the player host wires comments, guestbooks, DMs and collections to real screens', () => {
  const host = readFileSync(path.join(src, 'player/host.ts'), 'utf8');
  assert.doesNotMatch(host, /pickCollection: async \(\) => null/);
  assert.match(host, /openCommentSheet: \(r\) => router\.push\(commentsRoute\(/);
  assert.match(host, /openGuestbookSheet: \(r\) => router\.push\(`\/guestbook\/\$\{r\.guestbook\.id\}`/);
  assert.match(host, /openDmComposer: \(r\) => router\.push\(dmComposeRoute\(r\.userId, r\.draft\)/);
  assert.match(host, /collectionPicker\.begin\(\)/);
});

test('no "coming soon" placeholder remains in the mobile sources', () => {
  const hits = all.filter(({ text }) => /coming soon/i.test(text)).map(({ f }) => path.relative(appDir, f));
  assert.deepEqual(hits, []);
});

test('the default test run needs no built workspace package (no static @webster/* runtime import in tests or the modules they load)', () => {
  const testsDir = path.join(appDir, 'tests');
  const offenders = [];
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/^import\s+(type\s+)?[^'"]*from\s+'([^']+)'/gm)) {
      const [, typeOnly, spec] = m;
      if (spec.startsWith('@webster/') && !typeOnly) offenders.push(`${path.relative(appDir, file)} -> ${spec}`);
      if (spec.startsWith('.')) {
        const target = path.resolve(path.dirname(file), spec);
        if (/\.(ts|mjs)$/.test(target) && existsSync(target)) visit(target);
      }
    }
  };
  for (const n of readdirSync(testsDir)) if (n.endsWith('.test.mjs')) visit(path.join(testsDir, n));
  assert.ok(seen.size > 12, `visited ${seen.size} files`);
  assert.deepEqual(offenders, []);
});

test('the profile Sites list asks the server to leave story sites out (listUserSites exclude_kind, as on the web)', () => {
  const view = readFileSync(path.join(src, 'features/ProfileView.tsx'), 'utf8');
  assert.match(view, /useCursorList\('listUserSites', \{ path: \{ userId \}, query: \{ exclude_kind: 'story' \} \}/);
});
