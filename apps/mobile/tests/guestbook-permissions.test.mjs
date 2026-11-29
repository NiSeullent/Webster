// Guestbook owner/author permission helper (src/features/guestbook/permissions.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryPermissions, guestbookRouteKind, settingsPatch, statusTabs } from '../src/features/guestbook/permissions.ts';

const usr = (n) => ({ id: `usr_${String(n).padStart(26, '0')}`, handle: `u${n}`, display_name: `User ${n}`, avatar: null, verified: false });
const OWNER = usr(1);
const AUTHOR = usr(2);
const OTHER = usr(3);

function gb(isOwner, patch = {}) {
  return {
    id: 'gbk_01J9Z8Q4X3K7M2N5P6R8S9T0VW',
    owner_type: 'site',
    site_id: 'sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW',
    user_id: null,
    owner: OWNER,
    moderation: 'approval',
    who_can_sign: 'everyone',
    allow_private: true,
    prompt: null,
    entry_count: 3,
    pending_count: isOwner ? 2 : null,
    viewer: { is_owner: isOwner, can_sign: true, reason: null },
    ...patch,
  };
}
const entry = (status, patch = {}) => ({ id: 'gbe_01J9Z8Q4X3K7M2N5P6R8S9T0VW', author: AUTHOR, body: 'hi', visibility: 'public', status, pinned: false, reply: null, ...patch });

test('the owner approves pending and rejected entries, rejects pending ones, pins, replies and deletes published ones', () => {
  const g = gb(true);
  assert.deepEqual(entryPermissions(g, entry('pending'), OWNER.id), { canApprove: true, canReject: true, canPin: false, canUnpin: false, canReply: false, canDelete: true, canReport: true });
  assert.deepEqual(entryPermissions(g, entry('rejected'), OWNER.id), { canApprove: true, canReject: false, canPin: false, canUnpin: false, canReply: false, canDelete: true, canReport: true });
  assert.deepEqual(entryPermissions(g, entry('approved'), OWNER.id), { canApprove: false, canReject: false, canPin: true, canUnpin: false, canReply: true, canDelete: true, canReport: true });
  const pinnedReplied = entry('approved', { pinned: true, reply: { body: 'thanks', author: OWNER, created_at: '2026-11-01T00:00:00Z' } });
  assert.deepEqual(entryPermissions(g, pinnedReplied, OWNER.id), { canApprove: false, canReject: false, canPin: false, canUnpin: true, canReply: false, canDelete: true, canReport: true });
  // the owner's own entry is not reportable
  assert.equal(entryPermissions(g, entry('approved', { author: OWNER }), OWNER.id).canReport, false);
});

test('authors may only delete their entry; other viewers may only report; signed-out viewers may do nothing', () => {
  const g = gb(false);
  assert.deepEqual(entryPermissions(g, entry('approved'), AUTHOR.id), { canApprove: false, canReject: false, canPin: false, canUnpin: false, canReply: false, canDelete: true, canReport: false });
  assert.deepEqual(entryPermissions(g, entry('approved'), OTHER.id), { canApprove: false, canReject: false, canPin: false, canUnpin: false, canReply: false, canDelete: false, canReport: true });
  assert.deepEqual(entryPermissions(g, entry('approved'), null), { canApprove: false, canReject: false, canPin: false, canUnpin: false, canReply: false, canDelete: false, canReport: false });
  // a non-owner never gets owner powers, even if the viewer id equals the owner (server says is_owner=false)
  assert.equal(entryPermissions(g, entry('pending'), OWNER.id).canApprove, false);
});

test('status tabs are for the owner only, with the pending count', () => {
  assert.equal(statusTabs(gb(false)), null);
  assert.deepEqual(statusTabs(gb(true)), [
    { value: 'approved', label: 'Published' },
    { value: 'pending', label: 'Pending (2)' },
    { value: 'rejected', label: 'Rejected' },
  ]);
  assert.deepEqual(
    statusTabs(gb(true, { pending_count: 0 })).map((t) => t.label),
    ['Published', 'Pending', 'Rejected'],
  );
});

test('settings patch sends only the changed fields', () => {
  const g = gb(true);
  assert.deepEqual(settingsPatch(g, { moderation: 'approval', who_can_sign: 'everyone', allow_private: true, prompt: '' }), {});
  assert.deepEqual(settingsPatch(g, { moderation: 'closed', who_can_sign: 'friends', allow_private: true, prompt: '  Say hi  ' }), { moderation: 'closed', who_can_sign: 'friends', prompt: 'Say hi' });
  assert.deepEqual(settingsPatch(gb(true, { prompt: 'old' }), { moderation: 'approval', who_can_sign: 'everyone', allow_private: false, prompt: ' ' }), { allow_private: false, prompt: null });
});

test('the guestbook route accepts guestbook, user and site ids', () => {
  assert.equal(guestbookRouteKind('gbk_01J9Z8Q4X3K7M2N5P6R8S9T0VW'), 'guestbook');
  assert.equal(guestbookRouteKind('usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW'), 'user');
  assert.equal(guestbookRouteKind('sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW'), 'site');
  assert.equal(guestbookRouteKind('nope'), null);
});
