import test from 'node:test';
import assert from 'node:assert/strict';
import { echoReportTarget } from './echoReport.ts';

const report = (targetId: string, reason: string, targetType = 'post') => ({ targetId, reason, targetType });

test('an Echo report names its post, and a reply report names the post and the reply', () => {
  assert.deepEqual(echoReportTarget(report('abc123', 'Unsaid: Spam or selling')), { postId: 'abc123', replyId: null });
  assert.deepEqual(echoReportTarget(report('abc123/r-9', 'Unsaid reply: Something else')), { postId: 'abc123', replyId: 'r-9' });
});

test('other reports are not read as Echoes', () => {
  assert.equal(echoReportTarget(report('looking_for:abc123', 'Spam')), null);
  assert.equal(echoReportTarget(report('abc123', 'Spam')), null);
  assert.equal(echoReportTarget(report('abc123', 'Unsaid: Spam', 'user')), null);
});

test('ids that do not fit the kind of report are ignored', () => {
  for (const id of ['', 'a/b', 'a/b/c', '../x', 'has space']) assert.equal(echoReportTarget(report(id, 'Unsaid: x')), null, id);
  for (const id of ['abc', 'a/', '/b', 'a/b/c']) assert.equal(echoReportTarget(report(id, 'Unsaid reply: x')), null, id);
});
