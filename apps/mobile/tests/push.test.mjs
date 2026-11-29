// node --test — lib/push.ts with mocked expo-notifications, API and storage (G4.Notifications, mobile): permission is
// requested through expo-notifications, registerDevice gets the native token after sign-in, unregisterDevice runs on
// sign-out; and the session provider wires both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { registerForPush, unregisterPush, pushPermission } from '../src/lib/push.ts';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function mockNotifications({ status = 'undetermined', grant = true, token = 'fcm-token-123', canAskAgain = true } = {}) {
  const calls = [];
  return {
    calls,
    async getPermissionsAsync() {
      calls.push('getPermissionsAsync');
      return { status, granted: status === 'granted', canAskAgain };
    },
    async requestPermissionsAsync() {
      calls.push('requestPermissionsAsync');
      return { status: grant ? 'granted' : 'denied', granted: grant };
    },
    async getDevicePushTokenAsync() {
      calls.push('getDevicePushTokenAsync');
      if (token instanceof Error) throw token;
      return { type: 'android', data: token };
    },
    async setNotificationChannelAsync(id) {
      calls.push(`setNotificationChannelAsync:${id}`);
    },
  };
}

function mockApi() {
  const calls = [];
  return {
    calls,
    async call(op, init) {
      calls.push({ op, init });
      if (op === 'registerDevice') return { id: 'dev_01J9Z8Q4X3K7M2N5P6R8S9T0VW', platform: init.body.platform, push_provider: init.body.push_provider, has_push_token: true };
      return undefined;
    },
  };
}

function memoryStore() {
  let v = null;
  return { get: async () => v, set: async (x) => void (v = x), clear: async () => void (v = null), peek: () => v };
}

test('sign-in on Android: asks permission, creates the channel, registers the FCM token, stores the device id', async () => {
  const notifications = mockNotifications();
  const api = mockApi();
  const store = memoryStore();
  const r = await registerForPush({ api, notifications, store, platform: 'android', appVersion: '0.1.0' });
  assert.deepEqual(r, { status: 'registered', deviceId: 'dev_01J9Z8Q4X3K7M2N5P6R8S9T0VW' });
  assert.deepEqual(notifications.calls, ['getPermissionsAsync', 'requestPermissionsAsync', 'setNotificationChannelAsync:default', 'getDevicePushTokenAsync']);
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].op, 'registerDevice');
  assert.deepEqual(api.calls[0].init.body, { platform: 'android', push_provider: 'fcm', push_token: 'fcm-token-123', app_version: '0.1.0' });
  assert.equal(store.peek(), 'dev_01J9Z8Q4X3K7M2N5P6R8S9T0VW');
});

test('iOS uses APNs and does not prompt again when already granted', async () => {
  const notifications = mockNotifications({ status: 'granted', token: 'apns-hex' });
  const api = mockApi();
  await registerForPush({ api, notifications, store: memoryStore(), platform: 'ios' });
  assert.ok(!notifications.calls.includes('requestPermissionsAsync'));
  assert.deepEqual(api.calls[0].init.body, { platform: 'ios', push_provider: 'apns', push_token: 'apns-hex' });
});

test('denied permission or a missing token never calls registerDevice', async () => {
  const api = mockApi();
  assert.deepEqual(await registerForPush({ api, notifications: mockNotifications({ grant: false }), store: memoryStore(), platform: 'android' }), { status: 'denied' });
  assert.deepEqual(await registerForPush({ api, notifications: mockNotifications({ status: 'denied', canAskAgain: false }), store: memoryStore(), platform: 'android' }), { status: 'denied' });
  const r = await registerForPush({ api, notifications: mockNotifications({ status: 'granted', token: new Error('Expo Go') }), store: memoryStore(), platform: 'android' });
  assert.equal(r.status, 'unsupported');
  assert.equal((await registerForPush({ api, notifications: mockNotifications(), store: memoryStore(), platform: 'web' })).status, 'unsupported');
  assert.equal(api.calls.length, 0);
});

test('sign-out unregisters the stored device and forgets it', async () => {
  const api = mockApi();
  const store = memoryStore();
  await registerForPush({ api, notifications: mockNotifications(), store, platform: 'android' });
  assert.equal(await unregisterPush({ api, store }), true);
  assert.deepEqual(api.calls.at(-1), { op: 'unregisterDevice', init: { path: { deviceId: 'dev_01J9Z8Q4X3K7M2N5P6R8S9T0VW' } } });
  assert.equal(store.peek(), null);
  // Nothing stored: no call.
  assert.equal(await unregisterPush({ api, store }), false);
  assert.equal(api.calls.filter((c) => c.op === 'unregisterDevice').length, 1);
});

test('pushPermission reports the OS state without prompting', async () => {
  const n = mockNotifications({ status: 'granted' });
  assert.equal(await pushPermission({ notifications: n }), 'granted');
  assert.deepEqual(n.calls, ['getPermissionsAsync']);
});

test('the session provider registers after sign-in and unregisters before logout', () => {
  const src = readFileSync(path.join(appDir, 'src/lib/session.tsx'), 'utf8');
  assert.match(src, /from '\.\/push'/);
  const adopt = src.slice(src.indexOf('const adopt'), src.indexOf('const value'));
  assert.match(adopt, /register(For)?Push\(/, 'adopt (login/register) registers the device');
  const restore = src.slice(src.indexOf("api.call('getMe')"), src.indexOf('const adopt'));
  assert.match(restore, /register(For)?Push\(/, 'a restored session re-registers (token rotation)');
  const logout = src.slice(src.indexOf('async logout()'));
  assert.ok(logout.indexOf('unregisterPush(') >= 0 && logout.indexOf('unregisterPush(') < logout.indexOf("api.call('logout')"), 'unregister before the session is revoked');
  const pkg = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  assert.ok(pkg.dependencies['expo-notifications'], 'expo-notifications is a dependency');
});
