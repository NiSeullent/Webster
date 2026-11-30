// Comment-thread model (src/features/comments/thread.ts): reply grouping, "View N replies", owner/author permissions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCreated, applyEdited, applyPinned, applyRemoved, buildThread, commentPermissions, emptyThread, groupReplies, repliesLabel, repliesQuery, withReplies, withRepliesPage, withTop } from '../src/features/comments/thread.ts';

const SITE = 'sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const id = (n) => `cmt_${String(n).padStart(26, '0')}`;
const usr = (n) => ({ id: `usr_${String(n).padStart(26, '0')}`, handle: `u${n}`, display_name: `User ${n}`, avatar: null, verified: false });
const OWNER = usr(1);
const ALICE = usr(2);
const BOB = usr(3);

function comment(n, { author = ALICE, parent = null, pinned = false, replies = 0, at = n, deleted = false } = {}) {
  return {
    id: id(n),
    target_type: 'site',
    target_id: SITE,
    site_id: SITE,
    author: deleted ? null : author,
    parent_id: parent ? id(parent) : null,
    reply_to: null,
    depth: parent ? 1 : 0,
    body: deleted ? '' : `comment ${n}`,
    mentions: [],
    status: 'visible',
    reply_count: replies,
    reaction_count: 0,
    viewer_reactions: [],
    pinned,
    deleted,
    created_at: new Date(Date.UTC(2026, 10, 1, 0, at)).toISOString(),
    edited_at: null,
  };
}

test('replies are grouped under their root comment, oldest first; top level keeps server order with pinned first', () => {
  const flat = [comment(1), comment(2, { pinned: true }), comment(5, { parent: 1, at: 9 }), comment(4, { parent: 1, at: 4 }), comment(6, { parent: 2 })];
  const g = groupReplies(flat);
  assert.deepEqual(g.top.map((c) => c.id), [id(1), id(2)]);
  assert.deepEqual(g.replies[id(1)].map((c) => c.id), [id(4), id(5)]);
  assert.deepEqual(g.replies[id(2)].map((c) => c.id), [id(6)]);

  const rows = buildThread(g);
  assert.deepEqual(
    rows.map((r) => (r.kind === 'comment' ? `${r.depth}:${r.comment.id.slice(-1)}` : `more:${r.parentId.slice(-1)}`)),
    ['0:2', '1:6', '0:1', '1:4', '1:5'],
  );
});

test('"View N replies" rows count the replies that are not loaded yet', () => {
  let s = withTop(emptyThread(), [comment(1, { replies: 3 }), comment(2, { replies: 1 }), comment(3)]);
  let rows = buildThread(s);
  const more = rows.filter((r) => r.kind === 'more');
  assert.deepEqual(
    more.map((r) => [r.parentId, r.remaining, r.label]),
    [
      [id(1), 3, 'View 3 replies'],
      [id(2), 1, 'View 1 reply'],
    ],
  );
  s = withReplies(s, id(1), [comment(10, { parent: 1 }), comment(11, { parent: 1 })]);
  rows = buildThread(s);
  const m1 = rows.find((r) => r.kind === 'more' && r.parentId === id(1));
  assert.equal(m1.remaining, 1);
  assert.equal(m1.label, 'View 1 more reply');
  assert.equal(repliesLabel(5, 0), 'View 5 replies');
  assert.equal(repliesLabel(5, 2), 'View 3 more replies');
  assert.equal(repliesLabel(2, 2), null);
});

test('creating, editing, pinning and removing update the thread', () => {
  let s = withTop(emptyThread(), [comment(1, { replies: 1 }), comment(2)]);
  s = withReplies(s, id(1), [comment(5, { parent: 1 })]);
  s = applyCreated(s, comment(7));
  assert.equal(s.top[0].id, id(7)); // newest top-level first
  s = applyCreated(s, comment(8, { parent: 1, author: BOB }));
  assert.equal(s.top.find((c) => c.id === id(1)).reply_count, 2);
  assert.deepEqual(s.replies[id(1)].map((c) => c.id), [id(5), id(8)]);
  s = applyEdited(s, { ...comment(8, { parent: 1, author: BOB }), body: 'edited', edited_at: new Date().toISOString() });
  assert.equal(s.replies[id(1)][1].body, 'edited');
  s = applyPinned(s, id(2), true);
  assert.equal(buildThread(s)[0].comment.id, id(2));
  // removing a reply drops it and decrements the parent count
  s = applyRemoved(s, s.replies[id(1)][1]);
  assert.equal(s.replies[id(1)].length, 1);
  assert.equal(s.top.find((c) => c.id === id(1)).reply_count, 1);
  // removing a top-level comment with replies leaves a tombstone; without replies it disappears
  s = applyRemoved(s, s.top.find((c) => c.id === id(1)));
  const t = s.top.find((c) => c.id === id(1));
  assert.equal(t.deleted, true);
  assert.equal(t.body, '');
  assert.equal(t.author, null);
  s = applyRemoved(s, s.top.find((c) => c.id === id(7)));
  assert.equal(s.top.some((c) => c.id === id(7)), false);
});

test('permissions: authors edit and delete, the site owner pins top-level comments and deletes any, others report', () => {
  const top = comment(1, { author: ALICE });
  const reply = comment(2, { author: ALICE, parent: 1 });
  assert.deepEqual(commentPermissions(top, ALICE.id, OWNER.id), { canReply: true, canEdit: true, canDelete: true, canPin: false, canReport: false });
  assert.deepEqual(commentPermissions(top, OWNER.id, OWNER.id), { canReply: true, canEdit: false, canDelete: true, canPin: true, canReport: true });
  assert.deepEqual(commentPermissions(reply, OWNER.id, OWNER.id), { canReply: true, canEdit: false, canDelete: true, canPin: false, canReport: true });
  assert.deepEqual(commentPermissions(top, BOB.id, OWNER.id), { canReply: true, canEdit: false, canDelete: false, canPin: false, canReport: true });
  // signed out: nothing
  assert.deepEqual(commentPermissions(top, null, OWNER.id), { canReply: false, canEdit: false, canDelete: false, canPin: false, canReport: false });
  // unknown site owner: no owner powers
  assert.equal(commentPermissions(top, OWNER.id, null).canPin, false);
  // tombstones: nothing at all
  const gone = comment(3, { deleted: true });
  assert.deepEqual(commentPermissions(gone, OWNER.id, OWNER.id), { canReply: false, canEdit: false, canDelete: false, canPin: false, canReport: false });
  // the owner's own comment: edit + pin, no report
  const own = comment(4, { author: OWNER });
  assert.deepEqual(commentPermissions(own, OWNER.id, OWNER.id), { canReply: true, canEdit: true, canDelete: true, canPin: true, canReport: false });
});

test('replies past the first page: "View N more replies" sends the next_cursor, and the row goes when the server has no more', () => {
  const root = comment(1, { replies: 120 });
  let s = withTop(emptyThread(), [root]);
  const page = (from, n) => Array.from({ length: n }, (_, k) => comment(100 + from + k, { parent: 1, at: from + k }));
  // first tap: no cursor
  assert.deepEqual(repliesQuery(s, id(1)), { limit: 50 });
  s = withRepliesPage(s, id(1), { items: page(0, 50), next_cursor: 'c1' });
  assert.equal(s.replies[id(1)].length, 50);
  assert.equal(buildThread(s).find((r) => r.kind === 'more').label, 'View 70 more replies');
  // second tap: the cursor of the first page, not page 1 again
  assert.deepEqual(repliesQuery(s, id(1)), { limit: 50, cursor: 'c1' });
  s = withRepliesPage(s, id(1), { items: page(50, 50), next_cursor: 'c2' });
  assert.equal(s.replies[id(1)].length, 100);
  assert.deepEqual(repliesQuery(s, id(1), 20), { limit: 20, cursor: 'c2' });
  // a reply posted meanwhile is not duplicated when the server returns it on a later page
  s = applyCreated(s, comment(500, { parent: 1, at: 999 }));
  s = withRepliesPage(s, id(1), { items: [...page(100, 19), comment(500, { parent: 1, at: 999 })], next_cursor: null });
  assert.equal(s.replies[id(1)].length, 120);
  assert.equal(new Set(s.replies[id(1)].map((c) => c.id)).size, 120);
  assert.equal(buildThread(s).some((r) => r.kind === 'more'), false);
});

test('an exhausted reply list hides "View N replies" even when reply_count is higher (hidden or removed replies)', () => {
  let s = withTop(emptyThread(), [comment(1, { replies: 4 })]);
  s = withRepliesPage(s, id(1), { items: [comment(10, { parent: 1 }), comment(11, { parent: 1 })], next_cursor: null });
  assert.equal(buildThread(s).some((r) => r.kind === 'more'), false);
  // other roots are unaffected
  s = withTop(s, [...s.top, comment(2, { replies: 2 })]);
  assert.equal(buildThread(s).filter((r) => r.kind === 'more').length, 1);
});

test('the comments screen pages replies with repliesQuery / withRepliesPage', async () => {
  const { readFileSync } = await import('node:fs');
  const screen = readFileSync(new URL('../src/features/comments/CommentsScreen.tsx', import.meta.url), 'utf8');
  assert.match(screen, /query: repliesQuery\(state, parentId\)/);
  assert.match(screen, /withRepliesPage\(state, parentId, page\)/);
  assert.doesNotMatch(screen, /query: \{ limit: 50 \}/);
});
