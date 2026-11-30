// node --test — the mobile settings area (G8.9, G4.*): every screen exists as an expo-router route, is registered in the
// root stack, is reachable from settings/index, and calls the API operations it exists for. expo-notifications stays
// on the Expo SDK's bundled version (Expo Go / prebuild compatibility).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => readFileSync(path.join(appDir, p), 'utf8');

const SCREENS = {
  profile: ['updateMyProfile', 'updateMyAccount', 'setMyAvatar', 'removeMyAvatar', 'uploadMedia'],
  account: ['changePassword', 'listSessions', 'revokeSession', 'revokeOtherSessions', 'requestDataExport', 'listDataExports', 'getDataExport', 'downloadDataExport', 'requestAccountDeletion', 'getAccountDeletion', 'cancelAccountDeletion'],
  privacy: ['getPrivacySettings', 'updatePrivacySettings'],
  notifications: ['getNotificationSettings', 'updateNotificationSettings'],
  blocked: ['listBlocks', 'unblockUser'],
  muted: ['listMutes', 'unmuteUser'],
  reports: ['listMyReports'],
  appearance: [],
};

test('every settings screen exists, is in the root stack and is linked from settings/index', () => {
  const layout = read('src/app/_layout.tsx');
  const index = read('src/app/settings/index.tsx');
  assert.ok(!existsSync(path.join(appDir, 'src/app/settings.tsx')), 'settings.tsx moved to settings/index.tsx');
  assert.match(layout, /name="settings\/index"/);
  for (const name of Object.keys(SCREENS)) {
    assert.ok(existsSync(path.join(appDir, `src/app/settings/${name}.tsx`)), `settings/${name}.tsx`);
    assert.match(layout, new RegExp(`name="settings/${name}"`), `root stack registers settings/${name}`);
    assert.match(index, new RegExp(`router\\.push\\('/settings/${name}'\\)`), `settings/index links settings/${name}`);
  }
});

test('each settings screen calls its API operations', () => {
  for (const [name, ops] of Object.entries(SCREENS)) {
    const src = read(`src/app/settings/${name}.tsx`);
    for (const op of ops) assert.ok(src.includes(op === 'uploadMedia' ? 'uploadMedia(' : `'${op}'`), `settings/${name} calls ${op}`);
  }
  // Every PrivacySettings field is editable on mobile.
  const privacy = read('src/app/settings/privacy.tsx');
  for (const f of ['profile_visibility', 'followers_list_visibility', 'who_can_dm', 'who_can_comment', 'who_can_friend_request', 'who_can_sign_guestbook', 'searchable', 'discoverable_by_email', 'show_presence', 'show_read_receipts', 'show_story_views', 'personalized_feed']) {
    assert.ok(privacy.includes(f), `privacy edits ${f}`);
  }
  // Inline password errors: 403 wrong current password, 400 too short.
  const account = read('src/app/settings/account.tsx');
  assert.match(account, /status === 403\) setError\('Your current password is not correct\.'\)/);
  assert.match(account, /status === 400\) setError\(/);
  // Handle change surfaces the 14-day next_change_at.
  assert.match(read('src/app/settings/profile.tsx'), /next_change_at/);
});

test('expo-notifications matches the Expo SDK bundled version and its config plugin is registered', () => {
  const require = createRequire(path.join(appDir, 'package.json'));
  const pkg = JSON.parse(read('package.json'));
  const bundled = JSON.parse(readFileSync(require.resolve('expo/bundledNativeModules.json'), 'utf8'));
  assert.equal(pkg.dependencies['expo-notifications'], bundled['expo-notifications']);
  assert.match(read('app.config.ts'), /'expo-notifications'/);
});
