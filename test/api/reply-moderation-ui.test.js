import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const inbox = read('src/admin/InboxPages.tsx');
const modal = read('src/admin/BanMemberModal.tsx');
const replies = read('src/admin/ReportedReplies.tsx');
const adminApp = read('src/admin/AdminApp.tsx');
const service = read('src/services/moderationService.ts');
const adminService = read('src/services/adminService.ts');
const api = read('api/_moderation.js');
const rules = read('firestore.rules');

test('a reported Echo reply card has Ban Member (even when the reply is already removed), next to Resolve, Dismiss and Remove', () => {
  // The Ban button is shown for echo AND reply reports, outside the content figure that says "already removed".
  assert.match(inbox, /\(isEchoReport\(r\) \|\| isReplyReport\(r\)\) && r\.targetId/);
  assert.match(inbox, /Moderate this reply's author/);
  assert.match(inbox, /Resolve/);
  assert.match(inbox, /Dismiss/);
  assert.ok(read('src/admin/ReportedEcho.tsx').includes("Remove {isReply ? 'reply' : 'Echo'}"));
  // Neither Remove nor Resolve runs a ban: the inbox only opens the modal.
  assert.ok(!inbox.includes('banMember('));
});

test('the ban modal for a reply is given the reply and its Echo, never a member id', () => {
  assert.match(inbox, /target: \{ postId: reply\.postId, replyId: reply\.replyId \}/);
  assert.match(inbox, /source: 'reply_report'/);
  // The modal sends the reply and Echo ids; for a reply it never sends a uid.
  assert.match(modal, /target\.replyId !== undefined \? \{ postId: target\.postId, replyId: target\.replyId \}/);
  assert.match(modal, /Ban Member &amp; Remove Reply/);
  for (const label of ['Reported reply ID', 'Parent Echo ID', 'Reply content', 'Reports']) assert.ok(modal.includes(`label="${label}"`), label);
  assert.match(modal, /Confirm Ban/);
  assert.match(modal, /disabled=\{!canSubmit\}/);
});

test('reports for one reply are grouped into one case with a count, and resolving or dismissing settles all of them', () => {
  assert.match(inbox, /groupReports\(visible\)/);
  assert.match(inbox, /caseReports\.length/);
  assert.match(inbox, /setStatus\(caseReports, 'resolved'\)/);
  assert.match(inbox, /setStatus\(caseReports, 'dismissed'\)/);
  assert.match(inbox, /Promise\.all\(reports\.map\(\(r\) => setInboxStatus/);
});

test('Remove Reply goes through the moderation API (which logs the author first), never a browser delete', () => {
  assert.match(inbox, /await removeReply\(postId, replyId\)/);
  assert.doesNotMatch(inbox, /deleteUnsaidReply/);
  assert.match(adminService, /removeReplyForModeration/);
  assert.match(service, /action: 'remove-reply', postId, replyId/);
});

test('reported replies are discoverable under Moderation, kept apart from flagged Echoes, with no automatic ban', () => {
  assert.match(adminApp, /<ReportedReplies reports=\{reports\}/);
  assert.match(replies, /Reported Echo replies/);
  assert.match(replies, /Replies can’t be flagged, only reported/);
  assert.match(replies, /Ban Member/);
  // Nothing is decided by a count: the only ban call path is the modal, and no threshold appears anywhere near it.
  assert.ok(!replies.includes('banMember('));
  assert.doesNotMatch(replies, /threshold|>= ?[3-9]\b/);
  assert.doesNotMatch(inbox + replies + modal, /autoBan|auto-ban|banAt\w*Reports/i);
});

test('the server never takes the member from the browser for a reply, and never exposes the owner record', () => {
  assert.match(api, /throw new HttpError\(400, 'ambiguous_target'\)/);
  assert.match(api, /unsaid_reply_owners\/\$\{replyId\}/);
  // The reply author appears in responses only after requireAdmin ran (handleModeration is the single entry point).
  assert.match(api, /await requireAdmin\(db, decoded\);\s*\n\s*const action/);
  assert.match(rules, /match \/unsaid_reply_owners\/\{replyId\} \{\s*allow read: if isAuthenticated\(\) && resource\.data\.authorId == request\.auth\.uid;/);
  // An admin's browser can no longer delete an owner record.
  const section = rules.slice(rules.indexOf('match /unsaid_reply_owners/{replyId}'));
  const del = section.slice(section.indexOf('allow delete'), section.indexOf('allow update'));
  assert.doesNotMatch(del, /isAdmin\(\)/);
});

test('the existing parent-Echo ban flow is intact', () => {
  assert.match(inbox, /target: \{ echoId: r\.targetId \}/);
  assert.match(adminApp, /target=\{\{ echoId: banEcho \}\}/);
  assert.match(modal, /Ban Member &amp; Remove Echo/);
});
