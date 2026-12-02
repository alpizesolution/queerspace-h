import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const inbox = read('src/admin/InboxPages.tsx');
const reportedEcho = read('src/admin/ReportedEcho.tsx');
const adminApp = read('src/admin/AdminApp.tsx');
const modal = read('src/admin/BanMemberModal.tsx');
const service = read('src/services/moderationService.ts');
const suspension = read('src/services/suspensionService.ts');
const rules = read('firestore.rules');

test('a reported Echo card has Remove Echo and Ban Member next to Resolve and Dismiss, and neither one runs the other', () => {
  // Remove Echo is the release's own button on the reported Echo card; Ban Member sits with the review actions.
  assert.ok(reportedEcho.includes("Remove {isReply ? 'reply' : 'Echo'}"));
  assert.match(inbox, /Ban Member/);
  assert.match(inbox, /Resolve/);
  assert.match(inbox, /Dismiss/);
  // The Echo's id (never a name or a label) is what identifies the member: the server finds the author.
  assert.match(inbox, /target: \{ echoId: r\.targetId \}/);
  // Removing an Echo never bans: the page only ever bans through the modal, never by calling the API itself.
  assert.ok(!inbox.includes('banMember('));
  assert.ok(inbox.includes('await removeUnsaid(postId)'));
  // Flagged Echoes under Moderation get the same action.
  assert.match(adminApp, /target=\{\{ echoId: banEcho \}\}/);
});

test('banning always goes through the confirmation modal: reason, UID check, one submission at a time', () => {
  assert.match(modal, /Confirm Ban/);
  assert.match(modal, /Confirm Unban/);
  assert.match(modal, /Ban Member &amp; Remove Echo/);
  assert.match(modal, /inFlight\.current/);
  assert.match(modal, /disabled=\{!canSubmit\}/);
  assert.match(modal, /Member banned successfully\./);
  assert.match(modal, /info\.isSelf/);
  assert.match(modal, /already banned/);
  // The member's UID, the Echo id and the Echo text are shown for context.
  for (const label of ['UID', 'Reported Echo ID', 'Echo content', 'Reports']) assert.ok(modal.includes(`label="${label}"`), label);
  // No email is shown or requested anywhere in the moderation UI.
  assert.doesNotMatch(modal, /email/i);
});

test('the browser never writes a ban: it only calls the admin-only moderation API', () => {
  assert.match(service, /fetch\('\/api\/admin-growth'/);
  assert.doesNotMatch(service, /firebase\/firestore/);
  assert.doesNotMatch(suspension, /suspendUser|liftSuspension|deleteDoc/);
  assert.doesNotMatch(inbox, /suspendUser|liftSuspension/);
  // Rules: no client (admins included) can write or lift a restriction, and the audit log is closed to writes.
  assert.match(rules, /allow update, delete: if false;\s*\n\s*\n\s*match \/private\/\{detailId\}/);
  assert.match(rules, /match \/moderation_log\/\{entryId\} \{\s*allow read: if isAdmin\(\);\s*allow write: if false;/);
});

test('the neutral restriction message is shown, and moderator notes are never put in front of the member', () => {
  assert.match(suspension, /Your QueerSpace account has been restricted from participating in the community\./);
  for (const file of ['src/components/UnsaidView.tsx', 'src/components/CommunityFeedView.tsx', 'src/components/SuspendedNotice.tsx']) {
    assert.match(read(file), /RESTRICTED_MESSAGE/, file);
  }
  const api = read('api/_moderation.js');
  assert.match(api, /MEMBER_FACING_REASON/);
  // The owner-readable suspensions document gets the neutral reason; the real one goes to the admin-only private doc.
  assert.match(api, /reason: MEMBER_FACING_REASON/);
  assert.match(api, /suspensions\/\$\{targetUid\}\/private\/ban/);
});

test('every place a member can take part in the community checks for a restriction in the rules', () => {
  const section = (start, end) => rules.slice(rules.indexOf(start), rules.indexOf(end));
  const unsaid = section('match /unsaid/{postId}', 'match /unsaid_owners');
  const community = section('match /community_posts/{postId}', '4b. COSMOS');
  const room = section('match /public_room_messages/{messageId}', '4. COMMUNITY POSTS');
  // Each create / counter-bumping update in these collections must carry !isSuspended().
  const guarded = (text) => (text.match(/!isSuspended\(\)/g) || []).length;
  assert.ok(guarded(unsaid) >= 5, 'Echo post, reaction counter, flag counter, Echo reply counter and reaction marker');
  assert.ok(guarded(community) >= 3, 'post, reply counter and reply (likes are now Stardust, enforced in api/_stardust.js)');
  assert.ok(guarded(room) >= 3, 'message, reaction, reaction marker');
});
