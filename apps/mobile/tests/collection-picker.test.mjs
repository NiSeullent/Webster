// Collection picker promise-resolution helper (src/features/collections/picker.ts), used by host.pickCollection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPickerBroker, pickerRoute } from '../src/features/collections/picker.ts';

const COL = 'col_01J9Z8Q4X3K7M2N5P6R8S9T0VW';

test('a pick resolves with the chosen id exactly once', async () => {
  const b = createPickerBroker();
  const { token, promise } = b.begin();
  assert.equal(b.pending(), token);
  assert.equal(b.resolve(token, COL), true);
  assert.equal(b.resolve(token, null), false); // the screen unmounting afterwards changes nothing
  assert.equal(await promise, COL);
  assert.equal(b.pending(), null);
});

test('dismissing (unmount without choice) resolves null', async () => {
  const b = createPickerBroker();
  const { token, promise } = b.begin();
  b.resolve(token, null);
  assert.equal(await promise, null);
});

test('a new pick cancels the previous one; stale tokens are ignored', async () => {
  const b = createPickerBroker();
  const first = b.begin();
  const second = b.begin();
  assert.notEqual(first.token, second.token);
  assert.equal(await first.promise, null);
  assert.equal(b.resolve(first.token, COL), false);
  assert.equal(b.resolve('unknown', COL), false);
  b.resolve(second.token, COL);
  assert.equal(await second.promise, COL);
});

test('ids that are not collection ids resolve null', async () => {
  const b = createPickerBroker();
  const { token, promise } = b.begin();
  b.resolve(token, 'sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW');
  assert.equal(await promise, null);
});

test('the picker route carries the request token and the target', () => {
  assert.equal(pickerRoute({ target_type: 'site', target_id: 'sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW' }, 'p1'), '/collections/pick?target_type=site&target_id=sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW&req=p1');
  assert.equal(pickerRoute({ target_type: 'page', target_id: 'pag_01J9Z8Q4X3K7M2N5P6R8S9T0VW' }), '/collections/pick?target_type=page&target_id=pag_01J9Z8Q4X3K7M2N5P6R8S9T0VW');
});
