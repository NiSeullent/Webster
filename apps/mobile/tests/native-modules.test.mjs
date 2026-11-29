// node --test — native modules added in Stage C (A10) stay Expo Go compatible: their version range is the one the
// installed Expo SDK bundles (bundledNativeModules.json), and the image picker declares its permission strings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(path.join(appDir, 'package.json'));
const pkg = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8'));
const bundled = JSON.parse(readFileSync(require.resolve('expo/bundledNativeModules.json'), 'utf8'));

test('expo-image-picker matches the Expo SDK bundled version (Expo Go)', () => {
  assert.equal(pkg.dependencies['expo-image-picker'], bundled['expo-image-picker']);
});

test('app config registers the image-picker plugin with a photo permission string', () => {
  const src = readFileSync(path.join(appDir, 'app.config.ts'), 'utf8');
  assert.match(src, /\['expo-image-picker', \{ photosPermission: '[^']+'/);
});
