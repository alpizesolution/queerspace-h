// Emulator tests for member bans: POST on api/admin-growth.js (api/_moderation.js).
// Run with SIGNALS_INTEGRATION_TESTS=true against the Auth + Firestore emulators (never against production).
import test from 'node:test';
import assert from 'node:assert/strict';

const enabled = process.env.SIGNALS_INTEGRATION_TESTS === 'true';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.GCLOUD_PROJECT ||= 'demo-queerspace-test';
const skip = !enabled ? 'Set SIGNALS_INTEGRATION_TESTS=true to run against Firebase emulators.' : false;

const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1`;

async function clearFirestore() {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
}

async function load() {
  await clearFirestore();
  const { default: handler } = await import('../../api/admin-growth.js');
  const { getAdminApp } = await import('../../api/_lib.js');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getAuth } = await import('firebase-admin/auth');
  const app = getAdminApp();
  return { handler, db: getFirestore(app), auth: getAuth(app) };
}

function response() {
  return { statusCode: 200, headers: {}, body: undefined, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader(n, v) { this.headers[n] = v; } };
}

async function call(handler, token, body, method = 'POST') {
  const res = response();
  await handler({ method, body, headers: token ? { authorization: `Bearer ${token}` } : {} }, res);
  return res;
}

async function newUser() {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }) });
  const data = await r.json();
  return { uid: data.localId, token: data.idToken };
}

async function newGoogleUser() {
  const idp = { sub: `g${Date.now()}${Math.floor(Math.random() * 1e6)}`, email: `person${Date.now()}${Math.floor(Math.random() * 1e6)}@example.com`, email_verified: true };
  const r = await fetch(`${AUTH}/accounts:signInWithIdp?key=fake`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(JSON.stringify(idp))}&providerId=google.com`, requestUri: 'http://localhost', returnIdpCredential: true, returnSecureToken: true }),
  });
  const data = await r.json();
  return { uid: data.localId, token: data.idToken };
}

async function newAdmin(db) {
  const admin = await newGoogleUser();
  await db.doc(`admins/${admin.uid}`).set({ createdAt: new Date() });
  return admin;
}

/** An anonymous Echo, stored exactly as the app does: text and counters on one document, the author on another. */
async function seedEcho(db, id, authorId, text = 'I never told anyone') {
  await db.doc(`unsaid/${id}`).set({ kind: 'confession', text, createdAt: new Date(), hugs: 0, same: 0, flags: 2 });
  if (authorId) await db.doc(`unsaid_owners/${id}`).set({ authorId });
}

const logFor = async (db, uid) => (await db.collection('moderation_log').where('targetUserId', '==', uid).get()).docs.map((d) => d.data());

test('MOD-01: an admin can ban a UID; the ban, the private note and the audit record are all written', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const member = await newUser();
  const res = await call(handler, admin.token, { action: 'ban', uid: member.uid, reason: 'Harassing members', source: 'admin_user_management' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.alreadyBanned, false);

  const suspension = (await db.doc(`suspensions/${member.uid}`).get()).data();
  assert.equal(suspension.banned, true);
  assert.equal(suspension.banSource, 'admin_user_management');
  assert.ok(suspension.bannedAt, 'server timestamp');
  // What the member can read says nothing about who banned them or why.
  assert.equal(JSON.stringify(suspension).includes('Harassing'), false);
  assert.equal(JSON.stringify(suspension).includes(admin.uid), false);

  const detail = (await db.doc(`suspensions/${member.uid}/private/ban`).get()).data();
  assert.equal(detail.bannedBy, admin.uid);
  assert.equal(detail.banReason, 'Harassing members');
  assert.equal(detail.relatedEchoId, null);

  const [entry, ...rest] = await logFor(db, member.uid);
  assert.equal(rest.length, 0);
  assert.equal(entry.action, 'ban');
  assert.equal(entry.adminUserId, admin.uid);
  assert.equal(entry.reason, 'Harassing members');
  assert.equal(entry.source, 'admin_user_management');
  assert.ok(entry.createdAt?.toMillis?.() > 0);
});

test('MOD-02: only a real admin can ban, unban, look up or remove: members, signed-out callers and non-Google admins are refused', { skip }, async () => {
  const { handler, db } = await load();
  const member = await newUser();
  const victim = await newUser();
  const notGoogle = await newUser();
  await db.doc(`admins/${notGoogle.uid}`).set({ createdAt: new Date() }); // an admins doc alone is not enough
  await seedEcho(db, 'echo-aaaa-1', victim.uid);
  await db.doc(`suspensions/${victim.uid}`).set({ source: 'admin', reason: 'x', createdAt: new Date(), banned: true });

  for (const token of [member.token, notGoogle.token]) {
    for (const body of [
      { action: 'ban', uid: victim.uid, reason: 'nope' },
      { action: 'ban', echoId: 'echo-aaaa-1', reason: 'nope' },
      { action: 'unban', uid: victim.uid },
      { action: 'lookup', echoId: 'echo-aaaa-1' },
      { action: 'remove-echo', echoId: 'echo-aaaa-1' },
    ]) {
      const res = await call(handler, token, body);
      assert.equal(res.statusCode, 403, JSON.stringify(body));
      assert.equal(JSON.stringify(res.body).includes(victim.uid), false, 'a refusal never leaks the UID');
    }
  }
  assert.equal((await call(handler, undefined, { action: 'ban', uid: victim.uid, reason: 'x' })).statusCode, 401);
  assert.equal((await call(handler, 'not-a-token', { action: 'ban', uid: victim.uid, reason: 'x' })).statusCode, 401);
  // The same endpoint also serves admin-only growth numbers on GET: a member is refused there too, and other verbs are not allowed.
  assert.equal((await call(handler, member.token, {}, 'GET')).statusCode, 403);
  assert.equal((await call(handler, member.token, {}, 'DELETE')).statusCode, 405);
  // Nothing changed.
  assert.equal((await db.doc(`suspensions/${victim.uid}`).get()).exists, true);
  assert.equal((await db.doc('unsaid/echo-aaaa-1').get()).exists, true);
  assert.equal((await logFor(db, victim.uid)).length, 0);
});

test('MOD-03: an admin cannot ban themselves or another admin, and a member cannot ban themselves', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const other = await newAdmin(db);
  const member = await newUser();
  let res = await call(handler, admin.token, { action: 'ban', uid: admin.uid, reason: 'oops' });
  assert.deepEqual([res.statusCode, res.body.error], [400, 'cannot_ban_self']);
  res = await call(handler, admin.token, { action: 'ban', uid: other.uid, reason: 'oops' });
  assert.deepEqual([res.statusCode, res.body.error], [403, 'cannot_ban_admin']);
  res = await call(handler, member.token, { action: 'ban', uid: member.uid, reason: 'self' });
  assert.equal(res.statusCode, 403);
  assert.equal((await db.doc(`suspensions/${admin.uid}`).get()).exists, false);
  assert.equal((await db.doc(`suspensions/${other.uid}`).get()).exists, false);
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).exists, false);
  // The lookup tells the modal so it can refuse before anything is sent.
  assert.equal((await call(handler, admin.token, { action: 'lookup', uid: admin.uid })).body.isSelf, true);
});

test('MOD-04: a ban needs a reason, a valid UID and an account that still exists', { skip }, async () => {
  const { handler, db, auth } = await load();
  const admin = await newAdmin(db);
  const member = await newUser();
  const gone = await newUser();
  await auth.deleteUser(gone.uid);
  const err = async (body) => { const r = await call(handler, admin.token, body); return [r.statusCode, r.body.error]; };
  assert.deepEqual(await err({ action: 'ban', uid: member.uid }), [400, 'reason_required']);
  assert.deepEqual(await err({ action: 'ban', uid: member.uid, reason: '   ' }), [400, 'reason_required']);
  assert.deepEqual(await err({ action: 'ban', uid: member.uid, reason: 'x'.repeat(301) }), [400, 'reason_too_long']);
  assert.deepEqual(await err({ action: 'ban', uid: '../admins/x', reason: 'x' }), [400, 'invalid_uid']);
  assert.deepEqual(await err({ action: 'ban', reason: 'x' }), [400, 'invalid_uid']);
  assert.deepEqual(await err({ action: 'ban', uid: gone.uid, reason: 'x' }), [404, 'user_not_found']);
  assert.deepEqual(await err({ action: 'explode', uid: member.uid }), [400, 'unknown_action']);
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).exists, false);
  assert.equal((await db.doc(`suspensions/${gone.uid}`).get()).exists, false);
});

test('MOD-05: banning twice (a double click or a retry) changes nothing and logs once; unbanning twice likewise', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const member = await newUser();
  const body = { action: 'ban', uid: member.uid, reason: 'first reason' };
  const results = await Promise.all([call(handler, admin.token, body), call(handler, admin.token, { ...body, reason: 'second reason' })]);
  assert.deepEqual(results.map((r) => r.statusCode), [200, 200]);
  assert.equal(results.filter((r) => r.body.alreadyBanned).length, 1);
  assert.equal((await logFor(db, member.uid)).filter((e) => e.action === 'ban').length, 1);

  const first = await call(handler, admin.token, { action: 'unban', uid: member.uid, reason: 'appeal accepted' });
  const second = await call(handler, admin.token, { action: 'unban', uid: member.uid });
  assert.deepEqual([first.body.alreadyUnbanned, second.body.alreadyUnbanned], [false, true]);
  assert.equal((await logFor(db, member.uid)).filter((e) => e.action === 'unban').length, 1);
});

test('MOD-06: unbanning lifts the restriction but keeps the full history, including the original ban reason', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const member = await newUser();
  await call(handler, admin.token, { action: 'ban', uid: member.uid, reason: 'Spam', source: 'manual' });
  const res = await call(handler, admin.token, { action: 'unban', uid: member.uid, reason: 'Appeal accepted' });
  assert.equal(res.statusCode, 200);
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).exists, false);
  assert.equal((await db.doc(`suspensions/${member.uid}/private/ban`).get()).exists, false);

  const log = await logFor(db, member.uid);
  assert.deepEqual(log.map((e) => e.action).sort(), ['ban', 'unban']);
  const unban = log.find((e) => e.action === 'unban');
  assert.equal(unban.adminUserId, admin.uid);
  assert.equal(unban.reason, 'Appeal accepted');
  assert.equal(unban.previousBanReason, 'Spam');
  assert.equal(unban.previousSource, 'manual');
  // Banning again after an unban works and adds to the history.
  assert.equal((await call(handler, admin.token, { action: 'ban', uid: member.uid, reason: 'Again' })).body.alreadyBanned, false);
  assert.equal((await logFor(db, member.uid)).length, 3);
});

test('MOD-07: a reported Echo resolves its real author UID on the server; the Echo itself never exposes it', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const author = await newUser();
  const bystander = await newUser();
  await db.doc(`users/${author.uid}/public/profile`).set({ displayName: 'Moonlight' });
  await db.doc(`users/${bystander.uid}/public/profile`).set({ displayName: 'Moonlight' }); // same name: never used to find anyone
  await seedEcho(db, 'echo-bbbb-1', author.uid, 'my secret');
  await db.collection('reports').add({ reporterId: bystander.uid, targetId: 'echo-bbbb-1', targetType: 'post', reason: 'Unsaid: harassment', timestamp: new Date() });
  await db.collection('reports').add({ reporterId: admin.uid, targetId: 'echo-bbbb-1', targetType: 'post', reason: 'Unsaid: spam', timestamp: new Date() });

  // Anonymous to everyone else: the public Echo document has no author field at all.
  const publicEcho = (await db.doc('unsaid/echo-bbbb-1').get()).data();
  assert.equal(JSON.stringify(publicEcho).includes(author.uid), false);

  const lookup = await call(handler, admin.token, { action: 'lookup', echoId: 'echo-bbbb-1' });
  assert.equal(lookup.statusCode, 200);
  assert.equal(lookup.body.uid, author.uid);
  assert.equal(lookup.body.displayName, 'Moonlight');
  assert.equal(lookup.body.echo.text, 'my secret');
  assert.equal(lookup.body.echo.reportCount, 2);
  assert.equal(lookup.body.echo.flags, 2);
  assert.equal(JSON.stringify(lookup.body).includes('@'), false, 'no email is returned');

  const res = await call(handler, admin.token, { action: 'ban', echoId: 'echo-bbbb-1', reason: 'Harassing reply', reportId: 'report-0001' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.uid, author.uid);
  assert.equal((await db.doc(`suspensions/${author.uid}`).get()).exists, true);
  assert.equal((await db.doc(`suspensions/${bystander.uid}`).get()).exists, false, 'the same display name is not the same member');
  const detail = (await db.doc(`suspensions/${author.uid}/private/ban`).get()).data();
  assert.equal(detail.relatedEchoId, 'echo-bbbb-1');
  assert.equal(detail.reportId, 'report-0001');
  assert.equal(detail.banSource, 'echo_report');
  assert.equal((await logFor(db, author.uid))[0].relatedEchoId, 'echo-bbbb-1');
  // The client cannot pick the UID when it names an Echo: a uid sent with the echoId is ignored.
  const other = await newUser();
  await call(handler, admin.token, { action: 'ban', echoId: 'echo-bbbb-1', uid: other.uid, reason: 'x' });
  assert.equal((await db.doc(`suspensions/${other.uid}`).get()).exists, false);
});

test('MOD-08: an Echo without an author record cannot be banned', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  await seedEcho(db, 'echo-cccc-1', null);
  const lookup = await call(handler, admin.token, { action: 'lookup', echoId: 'echo-cccc-1' });
  assert.equal(lookup.body.uid, null);
  assert.equal(lookup.body.error, 'author_unknown');
  const res = await call(handler, admin.token, { action: 'ban', echoId: 'echo-cccc-1', reason: 'x' });
  assert.deepEqual([res.statusCode, res.body.error], [422, 'author_unknown']);
  assert.equal((await call(handler, admin.token, { action: 'ban', echoId: 'no-such-echo', reason: 'x' })).statusCode, 422);
  assert.equal((await db.collection('moderation_log').get()).size, 0);
});

test('MOD-09: removing an Echo does not ban its author, and the author can still be banned afterwards', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const author = await newUser();
  await seedEcho(db, 'echo-dddd-1', author.uid);
  const removed = await call(handler, admin.token, { action: 'remove-echo', echoId: 'echo-dddd-1', reportId: 'report-0002' });
  assert.deepEqual([removed.statusCode, removed.body.authorRecorded], [200, true]);
  assert.equal((await db.doc('unsaid/echo-dddd-1').get()).exists, false);
  assert.equal((await db.doc('unsaid_owners/echo-dddd-1').get()).exists, false);
  assert.equal((await db.doc(`suspensions/${author.uid}`).get()).exists, false, 'removal is not a ban');
  const [entry] = await logFor(db, author.uid);
  assert.deepEqual([entry.action, entry.adminUserId, entry.relatedEchoId], ['remove_echo', admin.uid, 'echo-dddd-1']);

  // The owner record is gone, but the log still knows who wrote it, so the moderator can still act.
  const lookup = await call(handler, admin.token, { action: 'lookup', echoId: 'echo-dddd-1' });
  assert.equal(lookup.body.uid, author.uid);
  assert.equal(lookup.body.echo.removed, true);
  assert.equal((await call(handler, admin.token, { action: 'ban', echoId: 'echo-dddd-1', reason: 'Later decision' })).statusCode, 200);
  assert.equal((await db.doc(`suspensions/${author.uid}`).get()).exists, true);
});

test('MOD-10: banning keeps all of the member\'s content; "ban and remove" removes only the reported Echo', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const author = await newUser();
  await seedEcho(db, 'echo-eeee-1', author.uid);
  await seedEcho(db, 'echo-eeee-2', author.uid, 'unrelated older Echo');
  await db.doc('community_posts/post-0001').set({ authorId: author.uid, title: 't', content: 'c' });
  await db.doc(`users/${author.uid}/public/profile`).set({ displayName: 'Keep me' });

  const banOnly = await call(handler, admin.token, { action: 'ban', echoId: 'echo-eeee-1', reason: 'Reported Echo' });
  assert.equal(banOnly.body.echoRemoved, false);
  for (const path of ['unsaid/echo-eeee-1', 'unsaid_owners/echo-eeee-1', 'unsaid/echo-eeee-2', 'unsaid_owners/echo-eeee-2', 'community_posts/post-0001', `users/${author.uid}/public/profile`]) {
    assert.equal((await db.doc(path).get()).exists, true, `${path} is kept`);
  }

  // Lift, then ban again and remove just that Echo.
  await call(handler, admin.token, { action: 'unban', uid: author.uid });
  const both = await call(handler, admin.token, { action: 'ban', echoId: 'echo-eeee-1', reason: 'Reported Echo', removeEcho: true });
  assert.equal(both.body.echoRemoved, true);
  assert.equal((await db.doc('unsaid/echo-eeee-1').get()).exists, false);
  assert.equal((await db.doc('unsaid/echo-eeee-2').get()).exists, true, 'unrelated Echo stays');
  assert.equal((await db.doc('community_posts/post-0001').get()).exists, true);
  assert.deepEqual((await logFor(db, author.uid)).map((e) => e.action).sort(), ['ban', 'ban', 'remove_echo', 'unban']);
});

test('MOD-11: a ban is the same suspensions/{uid} document every enforcement point already reads, and old suspensions still count as bans', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const member = await newUser();
  const legacy = await newUser();
  // The rules (isSuspended), match, Signals, photos and profile views all check only that this document exists.
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).exists, false);
  await call(handler, admin.token, { action: 'ban', uid: member.uid, reason: 'Spam' });
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).exists, true, 'restricted from the next request on');
  await call(handler, admin.token, { action: 'unban', uid: member.uid });
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).exists, false, 'participation restored');

  // A suspension from before this feature (no ban fields) shows as banned and can be lifted with an audit record.
  await db.doc(`suspensions/${legacy.uid}`).set({ source: 'auto-underage', reason: 'Underage participant', createdAt: new Date() });
  const lookup = await call(handler, admin.token, { action: 'lookup', uid: legacy.uid });
  assert.equal(lookup.body.banned, true);
  assert.equal(lookup.body.ban.banSource, 'auto-underage');
  const lifted = await call(handler, admin.token, { action: 'unban', uid: legacy.uid });
  assert.equal(lifted.body.alreadyUnbanned, false);
  assert.equal((await logFor(db, legacy.uid))[0].previousSource, 'auto-underage');
});

test('MOD-12: moderation calls are rate limited per admin', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const member = await newUser();
  let last;
  for (let i = 0; i < 61; i++) last = await call(handler, admin.token, { action: 'unban', uid: member.uid });
  assert.equal(last.statusCode, 429);
});

test('MOD-13: a member banned through the moderation API is refused by the Stardust API, and can give Stardust again once unbanned', { skip }, async () => {
  const { handler, db } = await load();
  const { default: stardust } = await import('../../api/stardust.js');
  const { Timestamp } = await import('firebase-admin/firestore');
  const admin = await newAdmin(db);
  const author = await newUser();
  const member = await newUser();
  const adult = Timestamp.fromMillis(Date.now() - 30 * 365.25 * 86400000);
  for (const u of [author, member]) {
    await db.doc(`users/${u.uid}/private/settings`).set({ birthDate: adult });
    await db.doc(`users/${u.uid}/public/profile`).set({ displayName: 'M', pronouns: 'she/her', profileComplete: true });
  }
  await db.doc('community_posts/communitypost-mod13').set({ authorId: author.uid, authorName: 'W', authorPronouns: 'she/her', title: 't', content: 'c', category: 'general', tags: [], likes: 0, replyCount: 0, timestamp: Timestamp.now() });
  const give = () => call(stardust, member.token, { action: 'give', postType: 'community', postId: 'communitypost-mod13' });
  const clearLimit = () => db.doc(`apiRateLimits/${member.uid}_stardust`).delete();

  await call(handler, admin.token, { action: 'ban', uid: member.uid, reason: 'Spam' });
  const banned = await give();
  assert.equal(banned.statusCode, 403);
  assert.equal(JSON.stringify(banned.body).includes('Spam'), false, 'the member is never told the moderator reason');

  await call(handler, admin.token, { action: 'unban', uid: member.uid });
  await clearLimit();
  assert.equal((await give()).statusCode, 200);
});
