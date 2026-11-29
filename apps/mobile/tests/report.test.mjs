// Report flow model (src/features/report/model.ts): route params, request body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPORT_REASONS, parseReportParams, reportBody, reportRoute } from '../src/features/report/model.ts';

const USER = 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW';
const CMT = 'cmt_01J9Z8Q4X3K7M2N5P6R8S9T0VW';

test('report route carries target and subject', () => {
  assert.equal(reportRoute({ target_type: 'user', target_id: USER, subject: '@jane' }), `/report?target_type=user&target_id=${USER}&subject=%40jane`);
  assert.equal(reportRoute({ target_type: 'comment', target_id: CMT }), `/report?target_type=comment&target_id=${CMT}`);
});

test('route params are validated (known target type, id prefix matching the type)', () => {
  assert.deepEqual(parseReportParams({ target_type: 'user', target_id: USER, subject: '@jane' }), { target_type: 'user', target_id: USER, subject: '@jane' });
  assert.deepEqual(parseReportParams({ target_type: 'comment', target_id: CMT }), { target_type: 'comment', target_id: CMT, subject: 'this comment' });
  assert.equal(parseReportParams({ target_type: 'user', target_id: CMT }), null);
  assert.equal(parseReportParams({ target_type: 'planet', target_id: USER }), null);
  assert.equal(parseReportParams({}), null);
  assert.equal(parseReportParams({ target_type: 'guestbook_entry', target_id: 'gbe_01J9Z8Q4X3K7M2N5P6R8S9T0VW' }).subject, 'this guestbook entry');
});

test('the body includes block_user only for user reports and trims details', () => {
  assert.deepEqual(reportBody({ target_type: 'user', target_id: USER }, 'spam', '  ', true), { target_type: 'user', target_id: USER, reason: 'spam', block_user: true });
  assert.deepEqual(reportBody({ target_type: 'comment', target_id: CMT }, 'harassment', ' mean ', true), { target_type: 'comment', target_id: CMT, reason: 'harassment', details: 'mean' });
  assert.ok(REPORT_REASONS.some((r) => r.value === 'other'));
  assert.ok(REPORT_REASONS.every((r) => r.label.length > 0));
});
