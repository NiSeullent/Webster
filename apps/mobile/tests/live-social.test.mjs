// Live end-to-end check of the mobile social screens' API flows against a real WEBSTER server (real Postgres, NATS,
// Valkey, Meilisearch, S3 and the sandboxed compiler) with seeded demo accounts (docs/ops/seed.md). It drives the same
// operations, with the same request bodies, that the screens send — built by the app's own pure modules (comment
// thread, guestbook permissions, DM rules, report body, collection picker, deep links) — as several accounts, and
// checks the server-side permission checks the UI relies on.
//
//   WEBSTER_LIVE_API=http://localhost:18008 node --test tests/live-social.test.mjs
//
// Skipped when WEBSTER_LIVE_API is not set (the default `pnpm test` run has no server). The SDK runtime
// (@webster/sdk/dist, a turbo `^build` output) is imported only then, so a plain `pnpm --filter @webster/mobile test`
// on a fresh, unbuilt checkout still passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildThread, commentPermissions, groupReplies, repliesQuery, withReplies, withRepliesPage, withTop, emptyThread } from '../src/features/comments/thread.ts';
import { entryPermissions, settingsPatch, statusTabs } from '../src/features/guestbook/permissions.ts';
import { canRemoveMember, conversationKind, messageActions } from '../src/features/dm-model.ts';
import { parseReportParams, reportBody, reportRoute } from '../src/features/report/model.ts';
import { reportPath, reportTargets } from '../src/player/report.ts';
import { parseShopFocus, shopFocusRoute } from '../src/features/shop-focus.ts';
import { createPickerBroker } from '../src/features/collections/picker.ts';
import { canonicalRoute, mapIncomingPath } from '../src/lib/deeplinks.ts';

const BASE = process.env.WEBSTER_LIVE_API;
const PASSWORD = process.env.WEBSTER_SEED_PASSWORD ?? 'webster-demo-2026';
const skip = !BASE && 'set WEBSTER_LIVE_API to run against a real server';
const { createClient, isApiError } = BASE ? await import('@webster/sdk') : {};
const run = Date.now().toString(36);

const sessions = new Map();
async function as(handle) {
  if (!sessions.has(handle)) sessions.set(handle, login(handle));
  return sessions.get(handle);
}
async function login(handle) {
  const anon = createClient({ baseUrl: BASE, auth: { mode: 'bearer', getToken: () => null } });
  const r = await anon.call('login', { body: { login: handle, password: PASSWORD, client_kind: 'other' } });
  const raw = createClient({ baseUrl: BASE, auth: { mode: 'bearer', getToken: () => r.token } });
  // Failures name the operation and the server's validation details.
  const api = {
    call: (op, init) =>
      raw.call(op, init).catch((e) => {
        if (isApiError(e)) e.message = `${op}: ${e.message} ${JSON.stringify(e.details ?? e.body ?? {})}`;
        throw e;
      }),
  };
  return { api, me: r.user };
}

async function status(p) {
  try {
    await p;
    return 200;
  } catch (e) {
    if (isApiError(e)) return e.status;
    throw e;
  }
}

async function siteOf(api, url) {
  // https://<host>/@handle/slug → /h/<handle>/<slug> → resolveSite (what h/[handle]/[slug].tsx does)
  const [, , handle, slug] = mapIncomingPath(url).split('/');
  return (await api.call('resolveSite', { query: { handle, slug } })).site_id;
}

test('comments and replies: thread model, owner pin/delete, author edit — checked by the server', { skip }, async () => {
  const jiwoo = await as('jiwoo.kim');
  const minseo = await as('minseo.park');
  const siteId = await siteOf(jiwoo.api, 'https://webster.app/@jiwoo.kim/jiwoo');
  const target = { target_type: 'site', target_id: siteId };
  const top = await minseo.api.call('createComment', { body: { ...target, body: `Lovely portfolio ${run}` } });
  const reply = await jiwoo.api.call('createComment', { body: { ...target, body: `Thank you ${run}`, parent_id: top.id } });
  assert.equal(reply.parent_id, top.id);

  // listComments (top level) → "View 1 reply" → listCommentReplies → the reply is shown
  const page = await jiwoo.api.call('listComments', { query: { ...target, sort: 'recent' } });
  let s = withTop(emptyThread(), page.items);
  const more = buildThread(s).find((r) => r.kind === 'more' && r.parentId === top.id);
  assert.equal(more?.label, 'View 1 reply');
  const replies = await jiwoo.api.call('listCommentReplies', { path: { commentId: top.id }, query: { limit: 50 } });
  s = withReplies(s, top.id, replies.items);
  const rows = buildThread(s);
  assert.ok(rows.some((r) => r.kind === 'comment' && r.comment.id === reply.id && r.depth === 1));
  assert.ok(!rows.some((r) => r.kind === 'more' && r.parentId === top.id));
  assert.equal(groupReplies([...page.items, ...replies.items]).replies[top.id][0].id, reply.id);

  // "View N more replies" pages with the cursor (screen: repliesQuery / withRepliesPage), here 2 per page
  for (let i = 0; i < 3; i++) await (i % 2 ? minseo : jiwoo).api.call('createComment', { body: { ...target, body: `More ${i} ${run}`, parent_id: top.id } });
  let p = withTop(emptyThread(), (await jiwoo.api.call('listComments', { query: { ...target, sort: 'recent' } })).items);
  assert.equal(p.top.find((c) => c.id === top.id).reply_count, 4);
  const seenQueries = [];
  for (let taps = 0; buildThread(p).some((r) => r.kind === 'more' && r.parentId === top.id); taps++) {
    assert.ok(taps < 4, 'the "View more replies" row goes away');
    const q = repliesQuery(p, top.id, 2);
    seenQueries.push(q.cursor ?? null);
    p = withRepliesPage(p, top.id, await jiwoo.api.call('listCommentReplies', { path: { commentId: top.id }, query: q }));
  }
  assert.equal(seenQueries.length, 2);
  assert.equal(seenQueries[0], null);
  assert.equal(typeof seenQueries[1], 'string');
  assert.equal(p.replies[top.id].length, 4);
  assert.equal(new Set(p.replies[top.id].map((c) => c.id)).size, 4);

  // owner (jiwoo) may pin; the author (minseo) may not — and the server agrees
  const ownerId = (await jiwoo.api.call('getPublicSite', { path: { siteId } })).owner.id;
  assert.equal(commentPermissions(top, jiwoo.me.id, ownerId).canPin, true);
  assert.equal(commentPermissions(top, minseo.me.id, ownerId).canPin, false);
  assert.equal(await status(minseo.api.call('pinComment', { path: { commentId: top.id } })), 403);
  await jiwoo.api.call('pinComment', { path: { commentId: top.id } });
  assert.equal((await jiwoo.api.call('listComments', { query: target })).items.find((c) => c.id === top.id)?.pinned, true);
  await jiwoo.api.call('unpinComment', { path: { commentId: top.id } });

  // author edits; the owner can't edit someone else's comment
  assert.equal(commentPermissions(top, jiwoo.me.id, ownerId).canEdit, false);
  assert.equal(await status(jiwoo.api.call('editComment', { path: { commentId: top.id }, body: { body: 'hijacked' } })), 403);
  const edited = await minseo.api.call('editComment', { path: { commentId: top.id }, body: { body: `Lovely portfolio (edited) ${run}` } });
  assert.ok(edited.edited_at);

  // the owner deletes it: with a reply it stays as a tombstone
  assert.equal(commentPermissions(top, jiwoo.me.id, ownerId).canDelete, true);
  await jiwoo.api.call('deleteComment', { path: { commentId: top.id } });
  const after = (await minseo.api.call('listComments', { query: target })).items.find((c) => c.id === top.id);
  assert.equal(after?.deleted, true);
  assert.equal(commentPermissions(after, jiwoo.me.id, ownerId).canDelete, false);

  // reactions screen data
  await minseo.api.call('react', { body: { ...target, kind: 'fire', op: 'set' } });
  const reactors = await jiwoo.api.call('listReactors', { query: target });
  assert.ok(reactors.items.some((r) => r.user.id === minseo.me.id && r.kinds.includes('fire')));
});

test('DM groups: create, rename, add/remove by rank, mute/archive folder, report others’ and delete own messages, leave', { skip }, async () => {
  const jiwoo = await as('jiwoo.kim');
  const minseo = await as('minseo.park');
  const hana = await as('hana.lee');
  const ids = [minseo.me.id, hana.me.id];
  const kind = conversationKind(ids, '');
  assert.equal(kind, 'group');
  const conv = await jiwoo.api.call('createConversation', { body: { kind, user_ids: ids, title: `Book club ${run}`, message: { client_id: `c${run}a`, kind: 'text', body: 'Welcome!' } } });
  assert.equal(conv.kind, 'group');
  assert.equal(conv.viewer.role, 'owner');
  const renamed = await jiwoo.api.call('updateConversation', { path: { conversationId: conv.id }, body: { title: `Reading club ${run}` } });
  assert.equal(renamed.title, `Reading club ${run}`);

  const juno = await as('juno.choi');
  const added = await jiwoo.api.call('addConversationMembers', { path: { conversationId: conv.id }, body: { user_ids: [juno.me.id] } });
  const junoMember = added.members.find((m) => m.user.id === juno.me.id);
  assert.ok(junoMember);
  // a plain member can't remove anyone (UI hides the button; the server refuses)
  const minseoView = await minseo.api.call('getConversation', { path: { conversationId: conv.id } });
  if (minseoView.viewer.state === 'active') {
    assert.equal(canRemoveMember(minseoView.viewer.role, junoMember, false), false);
    assert.equal(await status(minseo.api.call('removeConversationMember', { path: { conversationId: conv.id, userId: juno.me.id } })), 403);
  }
  assert.equal(canRemoveMember('owner', junoMember, false), true);
  await jiwoo.api.call('removeConversationMember', { path: { conversationId: conv.id, userId: juno.me.id } });

  // mute + archive → the Archived folder lists it, the inbox doesn't
  const v = await jiwoo.api.call('updateMembership', { path: { conversationId: conv.id }, body: { muted: true, archived: true } });
  assert.equal(v.muted, true);
  assert.equal(v.archived, true);
  const archived = await jiwoo.api.call('listConversations', { query: { folder: 'archived' } });
  assert.ok(archived.items.some((c) => c.id === conv.id));
  const inbox = await jiwoo.api.call('listConversations', { query: { folder: 'inbox' } });
  assert.ok(!inbox.items.some((c) => c.id === conv.id));
  await jiwoo.api.call('updateMembership', { path: { conversationId: conv.id }, body: { muted: false, archived: false } });

  // members accept the group (requests) when needed, then talk
  for (const u of [minseo, hana]) {
    const reqs = await u.api.call('listMessageRequests');
    const r = reqs.items.find((x) => x.conversation_id === conv.id);
    if (r) await u.api.call('acceptMessageRequest', { path: { messageRequestId: r.id } });
  }
  const msg = await minseo.api.call('sendMessage', { path: { conversationId: conv.id }, body: { client_id: `c${run}b`, kind: 'text', body: 'spammy link' } });
  assert.deepEqual(messageActions(msg, jiwoo.me.id), ['report']);
  await jiwoo.api.call('reportMessage', { path: { conversationId: conv.id, messageId: msg.id }, body: { reason: 'spam', include_context_messages: 5, block_user: false } });
  assert.deepEqual(messageActions(msg, minseo.me.id), ['delete']);
  assert.equal(await status(jiwoo.api.call('deleteMessage', { path: { conversationId: conv.id, messageId: msg.id } })), 403);
  await minseo.api.call('deleteMessage', { path: { conversationId: conv.id, messageId: msg.id } });
  const list = await jiwoo.api.call('listMessages', { path: { conversationId: conv.id } });
  const tomb = list.items.find((m) => m.id === msg.id);
  assert.equal(tomb?.deleted, true);
  assert.deepEqual(messageActions(tomb, minseo.me.id), []);

  await hana.api.call('leaveConversation', { path: { conversationId: conv.id } });
  const final = await jiwoo.api.call('getConversation', { path: { conversationId: conv.id } });
  assert.ok(!final.members.some((m) => m.user.id === hana.me.id && m.state === 'active'));
  assert.notEqual(await status(hana.api.call('sendMessage', { path: { conversationId: conv.id }, body: { client_id: `c${run}c`, kind: 'text', body: 'still here?' } })), 200);
});

test('site guestbook: getSiteGuestbook, owner settings (approval), pending → approve / reject, permissions', { skip }, async () => {
  const juno = await as('juno.choi');
  const minseo = await as('minseo.park');
  const siteId = await siteOf(juno.api, 'https://webster.app/@juno.choi/hanbit-robotics');
  const gb = await juno.api.call('getSiteGuestbook', { path: { siteId } });
  assert.equal(gb.owner_type, 'site');
  assert.equal(gb.site_id, siteId);
  assert.equal(gb.viewer.is_owner, true);
  const body = settingsPatch(gb, { moderation: 'approval', who_can_sign: 'everyone', allow_private: true, prompt: `Leave a note ${run}` });
  assert.ok(Object.keys(body).length > 0);
  // a non-owner can't change settings
  assert.equal(await status(minseo.api.call('updateGuestbookSettings', { path: { guestbookId: gb.id }, body })), 403);
  const saved = await juno.api.call('updateGuestbookSettings', { path: { guestbookId: gb.id }, body });
  assert.equal(saved.moderation, 'approval');
  assert.equal(statusTabs(saved)[1].value, 'pending');

  const g2 = await minseo.api.call('getSiteGuestbook', { path: { siteId } });
  assert.equal(statusTabs(g2), null);
  const e1 = await minseo.api.call('signGuestbook', { path: { guestbookId: gb.id }, body: { body: `Great robots ${run}`, visibility: 'public' } });
  const e2 = await minseo.api.call('signGuestbook', { path: { guestbookId: gb.id }, body: { body: `Second ${run}`, visibility: 'public' } });
  assert.equal(e1.status, 'pending');
  const owner = await juno.api.call('getGuestbook', { path: { guestbookId: gb.id } });
  assert.ok((owner.pending_count ?? 0) >= 2);
  const pending = await juno.api.call('listGuestbookEntries', { path: { guestbookId: gb.id }, query: { status: 'pending' } });
  assert.ok(pending.items.some((e) => e.id === e1.id));
  // the author can't approve their own entry
  assert.equal(entryPermissions(g2, e1, minseo.me.id).canApprove, false);
  assert.equal(await status(minseo.api.call('approveGuestbookEntry', { path: { guestbookId: gb.id, entryId: e1.id } })), 403);
  assert.equal(entryPermissions(owner, e1, juno.me.id).canApprove, true);
  const approved = await juno.api.call('approveGuestbookEntry', { path: { guestbookId: gb.id, entryId: e1.id } });
  assert.equal(approved.status, 'approved');
  assert.equal(entryPermissions(owner, e2, juno.me.id).canReject, true);
  const rejected = await juno.api.call('rejectGuestbookEntry', { path: { guestbookId: gb.id, entryId: e2.id } });
  assert.equal(rejected.status, 'rejected');
  const published = await minseo.api.call('listGuestbookEntries', { path: { guestbookId: gb.id } });
  assert.ok(published.items.some((e) => e.id === e1.id));
  assert.ok(!published.items.some((e) => e.id === e2.id));
  // owner pin + reply on the published entry; the author may delete theirs
  const perms = entryPermissions(owner, approved, juno.me.id);
  assert.equal(perms.canPin && perms.canReply, true);
  await juno.api.call('pinGuestbookEntry', { path: { guestbookId: gb.id, entryId: e1.id } });
  await juno.api.call('replyGuestbookEntry', { path: { guestbookId: gb.id, entryId: e1.id }, body: { body: 'Thanks!' } });
  assert.equal(entryPermissions(g2, approved, minseo.me.id).canDelete, true);
  await minseo.api.call('deleteGuestbookEntry', { path: { guestbookId: gb.id, entryId: e1.id } });
  await juno.api.call('updateGuestbookSettings', { path: { guestbookId: gb.id }, body: { moderation: 'open', prompt: null } });
});

test('report flow: createReport with the route params and block_user for users', { skip }, async () => {
  const taeyang = await as('taeyang.kang');
  const juno = await as('juno.choi');
  const params = parseReportParams(Object.fromEntries(new URL(reportRoute({ target_type: 'user', target_id: juno.me.id, subject: '@juno.choi' }), 'https://x.test').searchParams));
  assert.equal(params.subject, '@juno.choi');
  // block_user is applied with the report (an earlier open report about the same user is deduplicated: 409)
  const created = await status(taeyang.api.call('createReport', { body: reportBody(params, 'spam', `test ${run}`, true) }));
  assert.ok(created === 200 || created === 409, `createReport → ${created}`);
  if (created === 200) {
    const rel = await taeyang.api.call('getRelationship', { path: { userId: juno.me.id } });
    assert.equal(rel.blocking, true);
    await taeyang.api.call('unblockUser', { path: { userId: juno.me.id } });
  }
  // a comment report (fresh target every run): no block_user in the body
  const siteId = await siteOf(juno.api, 'https://webster.app/@juno.choi/hanbit-robotics');
  const cm = await juno.api.call('createComment', { body: { target_type: 'site', target_id: siteId, body: `Visit my other site ${run}` } });
  const cparams = parseReportParams({ target_type: 'comment', target_id: cm.id });
  const body = reportBody(cparams, 'scam', '', true);
  assert.equal('block_user' in body, false);
  const r = await taeyang.api.call('createReport', { body });
  assert.equal(r.target_type, 'comment');
  const mine = await taeyang.api.call('listMyReports');
  assert.ok(mine.items.some((x) => x.id === r.id));
});

test('player "More": Report this site / page routes create site and page reports; the owner gets none', { skip }, async () => {
  const minseo = await as('minseo.park');
  const juno = await as('juno.choi');
  const siteId = await siteOf(minseo.api, 'https://webster.app/@juno.choi/hanbit-robotics');
  const site = await minseo.api.call('getPublicSite', { path: { siteId } });
  assert.ok(site.pages.length > 1, 'the company sample has several pages');
  assert.deepEqual(reportTargets({ site, pageKey: site.pages[1].key, story: null, viewerId: juno.me.id }), []);
  const acts = reportTargets({ site, pageKey: site.pages[1].key, story: null, viewerId: minseo.me.id });
  assert.deepEqual(acts.map((a) => a.type), ['site', 'page']);
  for (const a of acts) {
    const route = reportPath(a);
    const params = parseReportParams(Object.fromEntries(new URL(route, 'https://x.test').searchParams));
    assert.ok(params, route);
    const code = await status(minseo.api.call('createReport', { body: reportBody(params, 'spam', `player ${run}`, false) }));
    assert.ok(code === 200 || code === 409, `createReport ${params.target_type} → ${code}`); // 409: an open report from an earlier run
  }
  const mine = await minseo.api.call('listMyReports');
  assert.ok(mine.items.some((r) => r.target_type === 'site' && r.target_id === siteId));
  assert.ok(mine.items.some((r) => r.target_type === 'page' && r.target_id === site.pages[1].id));
});

test('Explore product / service hits → /b/<id>?focus=… → the shop loads the focused item', { skip }, async () => {
  const jiwoo = await as('jiwoo.kim');
  for (const [q, kind] of [['Yoon Ceramics', 'product'], ["Hana's Kitchen", 'service']]) {
    const hits = await jiwoo.api.call('search', { query: { q, type: 'businesses' } });
    const biz = hits.items.find((h) => h.business)?.business;
    assert.ok(biz, `business ${q}`);
    const list = kind === 'product' ? await jiwoo.api.call('listProducts', { path: { businessId: biz.id } }) : await jiwoo.api.call('listServices', { path: { businessId: biz.id } });
    assert.ok(list.items.length > 0, `${q} has ${kind}s`);
    const route = shopFocusRoute(biz.id, { kind, id: list.items[0].id });
    const url = new URL(route, 'https://x.test');
    assert.equal(url.pathname, `/b/${biz.id}`);
    const focus = parseShopFocus(url.searchParams.get('focus'));
    assert.deepEqual(focus, { kind, id: list.items[0].id });
    const item = kind === 'product' ? await jiwoo.api.call('getProduct', { path: { productId: focus.id } }) : await jiwoo.api.call('getService', { path: { serviceId: focus.id } });
    assert.equal(item.business_id, biz.id);
  }
});

test('collections picker, collection share link → canonicalRoute, bookmarks, activity', { skip }, async () => {
  const jiwoo = await as('jiwoo.kim');
  const siteId = await siteOf(jiwoo.api, 'https://webster.app/@yuna.han/yuna');
  const broker = createPickerBroker();
  const { token, promise } = broker.begin();
  const col = await jiwoo.api.call('createCollection', { body: { title: `Inspiration ${run}`, visibility: 'public' } });
  broker.resolve(token, col.id);
  const chosen = await promise;
  assert.equal(chosen, col.id);
  await jiwoo.api.call('addCollectionItem', { path: { collectionId: chosen }, body: { target_type: 'site', target_id: siteId } });
  assert.equal((await jiwoo.api.call('getCollection', { path: { collectionId: col.id } })).item_count, 1);
  const items = await jiwoo.api.call('listCollectionItems', { path: { collectionId: col.id } });
  assert.equal(items.items[0].site.id, siteId);
  assert.ok((await jiwoo.api.call('listMyCollections')).items.some((c) => c.id === col.id));

  const link = await jiwoo.api.call('createShareLink', { body: { target_type: 'collection', target_id: col.id } });
  const resolved = await jiwoo.api.call('resolveShareLink', { path: { code: link.code } });
  assert.equal(canonicalRoute(resolved.canonical_url), `/collections/${col.id}`);
  assert.ok((await jiwoo.api.call('listMyShareLinks')).items.some((l) => l.code === link.code));

  await jiwoo.api.call('addBookmark', { path: { targetType: 'site', targetId: siteId } });
  const bm = await jiwoo.api.call('listBookmarks');
  assert.ok(bm.items.some((b) => b.target_id === siteId));
  await jiwoo.api.call('removeBookmark', { path: { targetType: 'site', targetId: siteId } });
  assert.ok(!(await jiwoo.api.call('listBookmarks')).items.some((b) => b.target_id === siteId));

  const act = await jiwoo.api.call('listMyActivity');
  assert.ok(act.items.length > 0);
  await jiwoo.api.call('removeCollectionItem', { path: { collectionId: col.id, targetType: 'site', targetId: siteId } });
  await jiwoo.api.call('deleteCollection', { path: { collectionId: col.id } });
});

test('follow lists honour privacy (403 → "This list is private"); explore tag and category pages', { skip }, async () => {
  const jiwoo = await as('jiwoo.kim');
  const dohyun = await jiwoo.api.call('getUserByHandle', { path: { handle: 'dohyun.yoon' } });
  assert.equal(await status(jiwoo.api.call('listFollowers', { path: { userId: dohyun.id } })), 403);
  const followers = await jiwoo.api.call('listFollowers', { path: { userId: jiwoo.me.id } });
  assert.ok(followers.items.length > 0);
  const following = await jiwoo.api.call('listFollowing', { path: { userId: jiwoo.me.id } });
  assert.ok(following.items.length > 0);
  const friends = await jiwoo.api.call('listFriends', { path: { userId: jiwoo.me.id } });
  assert.ok(friends.items.length > 0);

  const site = await jiwoo.api.call('getPublicSite', { path: { siteId: await siteOf(jiwoo.api, 'https://webster.app/@yuna.han/yuna') } });
  if (site.tags[0]) {
    const tag = await jiwoo.api.call('getTag', { path: { tag: site.tags[0] } });
    assert.equal(tag.name, site.tags[0]);
    const tagged = await jiwoo.api.call('listTagSites', { path: { tag: site.tags[0] }, query: { sort: 'recent' } });
    assert.ok(tagged.items.some((s) => s.id === site.id));
  }
  const cats = await jiwoo.api.call('listCategories');
  if (cats.items[0]) await jiwoo.api.call('listCategorySites', { path: { category: cats.items[0].id } });
});

test('stories: quick story (createSite story starter → saveVersion → createStory), archive, viewers, delete', { skip }, async () => {
  const taeyang = await as('taeyang.kang');
  const yuna = await as('yuna.han');
  const site = await taeyang.api.call('createSite', { body: { kind: 'story', title: `Run ${run}`, visibility: 'followers', starter: 'story' } });
  const version = await taeyang.api.call('saveVersion', { path: { siteId: site.id }, body: { message: 'Story' } });
  const story = await taeyang.api.call('createStory', { body: { site_id: site.id, version_id: version.id, hours: 6 } });
  assert.equal(mapIncomingPath(story.share_url), `/st/${story.id}`);
  assert.ok((await taeyang.api.call('listMyStoryArchive')).items.some((s) => s.id === story.id));
  await yuna.api.call('recordStoryView', { path: { storyId: story.id }, body: { page_index: 0, completed: true } });
  const viewers = await taeyang.api.call('listStoryViewers', { path: { storyId: story.id } });
  assert.ok(viewers.items.some((v) => v.user.id === yuna.me.id));
  // only the owner sees viewers or deletes (the server answers 403/404 to anyone else)
  assert.ok([403, 404].includes(await status(yuna.api.call('listStoryViewers', { path: { storyId: story.id } }))));
  assert.ok([403, 404].includes(await status(yuna.api.call('deleteStory', { path: { storyId: story.id } }))));
  await taeyang.api.call('deleteStory', { path: { storyId: story.id } });
  assert.ok(!(await taeyang.api.call('listMyStoryArchive')).items.some((s) => s.id === story.id && !s.expired));
});
