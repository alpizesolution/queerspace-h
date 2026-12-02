import test from 'node:test';
import assert from 'node:assert/strict';
import { groupReports, isEchoReport, isReplyReport } from './reportGroups.ts';
import type { AdminReport } from '../services/adminInboxService.ts';

let n = 0;
const report = (over: Partial<AdminReport>): AdminReport => ({
  id: `r${(n += 1)}`,
  reporterId: `reporter${n}`,
  targetId: 'post-aaaa1/reply-bbbb1',
  targetType: 'post',
  reason: 'Unsaid reply: Harassment or hate',
  createdAt: 1000 + n,
  status: 'open',
  ...over,
});

test('five reports about one reply are one case with a count, and each report is kept', () => {
  const reports = Array.from({ length: 5 }, () => report({}));
  const groups = groupReports(reports);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].reports.length, 5);
  assert.deepEqual(groups[0].reasons, [{ text: 'Harassment or hate', count: 5 }]);
  assert.deepEqual(new Set(groups[0].reports.map((r) => r.id)), new Set(reports.map((r) => r.id)), 'nothing is dropped');
  assert.equal(groups[0].primary.id, reports[4].id, 'the newest report represents the case');
});

test('reasons are tallied per case, most common first', () => {
  const groups = groupReports([
    report({ reason: 'Unsaid reply: Spam' }),
    report({ reason: 'Unsaid reply: Harassment or hate' }),
    report({ reason: 'Unsaid reply: Harassment or hate' }),
  ]);
  assert.deepEqual(groups[0].reasons, [{ text: 'Harassment or hate', count: 2 }, { text: 'Spam', count: 1 }]);
});

test('different replies, a reply and its own Echo, and an Echo and its reply are separate cases', () => {
  const groups = groupReports([
    report({ targetId: 'post-aaaa1/reply-bbbb1' }),
    report({ targetId: 'post-aaaa1/reply-bbbb2' }),
    report({ targetId: 'post-aaaa1', reason: 'Unsaid: Harassment or hate' }),
    report({ targetId: 'post-aaaa1', reason: 'Unsaid: Spam' }),
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map((g) => g.reports.length).sort(), [1, 1, 2]);
});

test('reports about members and messages are never merged, even with the same target', () => {
  const groups = groupReports([
    report({ targetType: 'user', targetId: 'user-xxxx1', reason: 'Harassment' }),
    report({ targetType: 'user', targetId: 'user-xxxx1', reason: 'Harassment' }),
    report({ targetType: 'message', targetId: 'msg-1', reason: 'Spam' }),
  ]);
  assert.equal(groups.length, 3);
});

test('the order of cases follows the order reports arrived in', () => {
  const groups = groupReports([report({ targetId: 'p-aaaaaaaa/r-aaaaaaaa' }), report({ targetId: 'p-bbbbbbbb/r-bbbbbbbb' }), report({ targetId: 'p-aaaaaaaa/r-aaaaaaaa' })]);
  assert.deepEqual(groups.map((g) => g.primary.targetId), ['p-aaaaaaaa/r-aaaaaaaa', 'p-bbbbbbbb/r-bbbbbbbb']);
});

test('echo and reply reports are told apart by their reason prefix', () => {
  assert.equal(isEchoReport(report({ reason: 'Unsaid: Spam', targetId: 'p-aaaaaaaa' })), true);
  assert.equal(isReplyReport(report({ reason: 'Unsaid: Spam', targetId: 'p-aaaaaaaa' })), false);
  assert.equal(isReplyReport(report({})), true);
  assert.equal(isEchoReport(report({})), false);
  assert.equal(isEchoReport(report({ targetType: 'user', reason: 'Unsaid: Spam' })), false);
});
