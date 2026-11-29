// node --test (Node ≥ 22.18 strips TypeScript types natively). Unit tests of the share-path helper used by /c/<code>,
// /h/<handle>, DM share cards and the share-links screen (A6.10b).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localPath, longDate, bytes } from '../../src/features/common/format.ts';

const ORIGIN = 'https://webster.example';

test('same-origin share targets become in-app paths', () => {
  assert.equal(localPath(`${ORIGIN}/s/sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW`, ORIGIN), '/s/sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW');
  assert.equal(localPath(`${ORIGIN}/s/sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW/about`, ORIGIN), '/s/sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW/about');
  assert.equal(localPath(`${ORIGIN}/st/sto_01J9Z8Q4X3K7M2N5P6R8S9T0VW`, ORIGIN), '/st/sto_01J9Z8Q4X3K7M2N5P6R8S9T0VW');
  assert.equal(localPath(`${ORIGIN}/c/Ab3dE5g`, ORIGIN), '/c/Ab3dE5g');
  assert.equal(localPath(`${ORIGIN}/@jane_doe`, ORIGIN), '/@jane_doe');
  // A6.10b: profile, collection and listing short links.
  assert.equal(localPath(`${ORIGIN}/u/usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW`, ORIGIN), '/u/usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW');
  assert.equal(localPath(`${ORIGIN}/collections/col_01J9Z8Q4X3K7M2N5P6R8S9T0VW`, ORIGIN), '/collections/col_01J9Z8Q4X3K7M2N5P6R8S9T0VW');
  assert.equal(localPath(`${ORIGIN}/marketplace/lst_01J9Z8Q4X3K7M2N5P6R8S9T0VW`, ORIGIN), '/marketplace/lst_01J9Z8Q4X3K7M2N5P6R8S9T0VW');
  assert.equal(localPath(`${ORIGIN}/s/sit_X?intent=webster.follow`, ORIGIN), '/s/sit_X?intent=webster.follow');
});

test('off-origin and unknown URLs are never reduced to a local path', () => {
  for (const u of ['https://evil.example/u/usr_1', 'https://evil.example/s/sit_1', 'http://webster.example/s/sit_1', 'https://webster.example.evil.test/c/abc1234']) {
    assert.equal(localPath(u, ORIGIN), u, u);
  }
  assert.equal(localPath(`${ORIGIN}/settings/account`, ORIGIN), `${ORIGIN}/settings/account`);
  assert.equal(localPath(`${ORIGIN}/u`, ORIGIN), `${ORIGIN}/u`);
  assert.equal(localPath('javascript:alert(1)', ORIGIN), 'javascript:alert(1)');
  assert.equal(localPath('not a url'), 'not a url');
});

test('date and size formatting', () => {
  assert.match(longDate('2026-12-13T10:00:00Z'), /2026/);
  assert.equal(longDate(null), '');
  assert.equal(bytes(512), '512 B');
  assert.equal(bytes(1536), '1.5 KB');
});
