// DM route builder and group/message helpers (src/features/dm-model.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canManageGroup, canRemoveMember, conversationKind, dmComposeRoute, messageActions, toggleSelection } from '../src/features/dm-model.ts';

const U1 = 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0V1';
const U2 = 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0V2';

test('openDmComposer route: /messages/new?user=<id>&draft=…', () => {
  assert.equal(dmComposeRoute(U1), `/messages/new?user=${U1}`);
  assert.equal(dmComposeRoute(U1, ''), `/messages/new?user=${U1}`);
  assert.equal(dmComposeRoute(U1, 'Hi there & welcome?'), `/messages/new?user=${U1}&draft=Hi%20there%20%26%20welcome%3F`);
});

test('conversation kind: one person without a title is direct, otherwise group', () => {
  assert.equal(conversationKind([U1], ''), 'direct');
  assert.equal(conversationKind([U1], '  '), 'direct');
  assert.equal(conversationKind([U1], 'Book club'), 'group');
  assert.equal(conversationKind([U1, U2], ''), 'group');
  assert.deepEqual(toggleSelection([U1], U2), [U1, U2]);
  assert.deepEqual(toggleSelection([U1, U2], U1), [U2]);
});

test('member removal follows the server rank rule (owner > admin > member)', () => {
  assert.equal(canManageGroup('owner'), true);
  assert.equal(canManageGroup('admin'), true);
  assert.equal(canManageGroup('member'), false);
  assert.equal(canRemoveMember('owner', { role: 'member', state: 'active' }, false), true);
  assert.equal(canRemoveMember('owner', { role: 'admin', state: 'requested' }, false), true);
  assert.equal(canRemoveMember('admin', { role: 'member', state: 'active' }, false), true);
  assert.equal(canRemoveMember('admin', { role: 'admin', state: 'active' }, false), false);
  assert.equal(canRemoveMember('admin', { role: 'owner', state: 'active' }, false), false);
  assert.equal(canRemoveMember('member', { role: 'member', state: 'active' }, false), false);
  assert.equal(canRemoveMember('owner', { role: 'member', state: 'left' }, false), false);
  assert.equal(canRemoveMember('owner', { role: 'owner', state: 'active' }, true), false); // yourself: use Leave
});

test('long-press actions: report others’ messages, delete your own, nothing on tombstones or system messages', () => {
  const m = (sender, patch = {}) => ({ id: 'msg_1', kind: 'text', deleted: false, sender: sender ? { id: sender } : null, ...patch });
  assert.deepEqual(messageActions(m(U2), U1), ['report']);
  assert.deepEqual(messageActions(m(U1), U1), ['delete']);
  assert.deepEqual(messageActions(m(U1, { deleted: true }), U1), []);
  assert.deepEqual(messageActions(m(null, { kind: 'system' }), U1), []);
  assert.deepEqual(messageActions(m(U2), undefined), []);
});
