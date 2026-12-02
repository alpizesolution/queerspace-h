// Emulator tests for banning the author of a reported Echo reply (api/_moderation.js, served by POST /api/admin-growth).
// Run with SIGNALS_INTEGRATION_TESTS=true against the Auth + Firestore emulators (never against production).
import test from 'node:test';
import assert from 'node:assert/strict';

const enabled = process.env.SIGNALS_INTEGRATION_TESTS === 'true';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.GCLOUD_PROJECT ||= 'demo-queerspace-test';
const skip = !enabled ? 'Set SIGNALS_INTEGRATION_TESTS=true to run against Firebase emulators.' : false;
const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1`;

async function load() {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  const { default: handler } = await import('../../api/admin-growth.js');
  const { getAdminApp } = await import('../../api/_lib.js');
  const { getFirestore } = await import('firebase-admin/firestore');
  return { handler, db: getFirestore(getAdminApp()) };
}

const response = () => ({ statusCode: 200, headers: {}, body: undefined, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader(n, v) { this.headers[n] = v; } });
async function call(handler, token, body) {
  const res = response();
  await handler({ method: 'POST', body, headers: token ? { authorization: `Bearer ${token}` } : {} }, res);
  return res;
}

async function newUser() {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }) });
  const data = await r.json();
  return { uid: data.localId, token: data.idToken };
}
async function newAdmin(db) {
  const n = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const idp = { sub: `g${n}`, email: `admin${n}@example.com`, email_verified: true };
  const r = await fetch(`${AUTH}/accounts:signInWithIdp?key=fake`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(JSON.stringify(idp))}&providerId=google.com`, requestUri: 'http://localhost', returnIdpCredential: true, returnSecureToken: true }),
  });
  const data = await r.json();
  await db.doc(`admins/${data.localId}`).set({ createdAt: new Date() });
  return { uid: data.localId, token: data.idToken };
}

/** An Echo by one member with a reply by another, stored as the app does: text on the reply, the author on unsaid_reply_owners. */
async function seedReply(db, { postId, replyId, echoAuthor, replyAuthor, text = 'a hateful reply' }) {
  await db.doc(`unsaid/${postId}`).set({ kind: 'advice', text: 'the original Echo', createdAt: new Date(), hugs: 0, same: 0, flags: 0, replyCount: 1 });
  await db.doc(`unsaid_owners/${postId}`).set({ authorId: echoAuthor });
  await db.doc(`unsaid/${postId}/replies/${replyId}`).set({ text, createdAt: new Date() });
  await db.doc(`unsaid_reply_owners/${replyId}`).set({ authorId: replyAuthor, postId });
  for (let i = 0; i < 3; i += 1) {
    await db.collection('reports').add({ reporterId: `reporter-${i}`, targetId: `${postId}/${replyId}`, targetType: 'post', reason: 'Unsaid reply: Harassment or hate', timestamp: new Date() });
  }
}

const ids = { postId: 'echo-rep-0001', replyId: 'reply-rep-0001' };

test('RPL-01: an admin resolves the reply author, with the reply, parent Echo and report context', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  await seedReply(db, { ...ids, echoAuthor: echoAuthor.uid, replyAuthor: replyAuthor.uid });
  const res = await call(handler, admin.token, { action: 'lookup', ...ids });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.uid, replyAuthor.uid);
  assert.equal(res.body.reply.id, ids.replyId);
  assert.equal(res.body.reply.postId, ids.postId);
  assert.equal(res.body.reply.text, 'a hateful reply');
  assert.equal(res.body.reply.removed, false);
  assert.equal(res.body.reply.reportCount, 3);
  assert.deepEqual(res.body.reply.reportReasons.slice(0, 1), ['Harassment or hate']);
  assert.notEqual(res.body.uid, echoAuthor.uid, 'the Echo author is not the reply author');
});

test('RPL-02: a member who is not an admin cannot resolve a reply author, and learns nothing', { skip }, async () => {
  const { handler, db } = await load();
  const member = await newUser();
  const replyAuthor = await newUser();
  await seedReply(db, { ...ids, echoAuthor: member.uid, replyAuthor: replyAuthor.uid });
  for (const body of [{ action: 'lookup', ...ids }, { action: 'ban', ...ids, reason: 'x' }, { action: 'remove-reply', ...ids }]) {
    const res = await call(handler, member.token, body);
    assert.equal(res.statusCode, 403, JSON.stringify(body));
    assert.equal(JSON.stringify(res.body).includes(replyAuthor.uid), false);
  }
  assert.equal((await call(handler, undefined, { action: 'lookup', ...ids })).statusCode, 401);
  assert.equal((await db.doc(`suspensions/${replyAuthor.uid}`).get()).exists, false);
});

test('RPL-03: removing a reply through moderation keeps its author reachable, and the removed reply can still be banned', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  await seedReply(db, { ...ids, echoAuthor: echoAuthor.uid, replyAuthor: replyAuthor.uid });

  const removed = await call(handler, admin.token, { action: 'remove-reply', ...ids });
  assert.deepEqual(removed.body, { ok: true, authorRecorded: true, replyRemoved: true });
  assert.equal((await db.doc(`unsaid/${ids.postId}/replies/${ids.replyId}`).get()).exists, false);
  assert.equal((await db.doc(`unsaid_reply_owners/${ids.replyId}`).get()).exists, false);
  assert.equal((await db.doc(`unsaid/${ids.postId}`).get()).data().replyCount, 0);
  assert.equal((await db.doc(`suspensions/${replyAuthor.uid}`).get()).exists, false, 'removing a reply bans nobody');

  // "This reply has already been removed" must not cost the moderator the author, or the retained text.
  const lookup = await call(handler, admin.token, { action: 'lookup', ...ids });
  assert.equal(lookup.body.uid, replyAuthor.uid);
  assert.equal(lookup.body.reply.removed, true);
  assert.equal(lookup.body.reply.text, 'a hateful reply');

  const ban = await call(handler, admin.token, { action: 'ban', ...ids, reason: 'Hate speech in a reply' });
  assert.equal(ban.statusCode, 200);
  assert.equal(ban.body.uid, replyAuthor.uid);
  const detail = (await db.doc(`suspensions/${replyAuthor.uid}/private/ban`).get()).data();
  assert.deepEqual([detail.bannedBy, detail.relatedEchoId, detail.relatedReplyId], [admin.uid, ids.postId, ids.replyId]);
  assert.equal((await db.doc(`suspensions/${replyAuthor.uid}`).get()).data().banSource, 'reply_report');
});

test('RPL-04: banning a reply author never bans the parent Echo author, and the log names the right member', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  await seedReply(db, { ...ids, echoAuthor: echoAuthor.uid, replyAuthor: replyAuthor.uid });
  await call(handler, admin.token, { action: 'ban', ...ids, reason: 'Hate speech' });
  assert.equal((await db.doc(`suspensions/${replyAuthor.uid}`).get()).exists, true);
  assert.equal((await db.doc(`suspensions/${echoAuthor.uid}`).get()).exists, false);
  const log = (await db.collection('moderation_log').get()).docs.map((d) => d.data());
  assert.equal(log.length, 1);
  assert.deepEqual([log[0].action, log[0].targetUserId, log[0].relatedReplyId], ['ban', replyAuthor.uid, ids.replyId]);
});

test('RPL-05: the browser can not choose who is banned: a uid, or an Echo id, sent with a reply is refused', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  const bystander = await newUser();
  await seedReply(db, { ...ids, echoAuthor: echoAuthor.uid, replyAuthor: replyAuthor.uid });
  for (const extra of [{ uid: bystander.uid }, { uid: echoAuthor.uid }, { echoId: ids.postId }]) {
    const res = await call(handler, admin.token, { action: 'ban', ...ids, reason: 'x', ...extra });
    assert.equal(res.statusCode, 400, JSON.stringify(extra));
    assert.equal(res.body.error, 'ambiguous_target');
  }
  const lookup = await call(handler, admin.token, { action: 'lookup', ...ids, uid: bystander.uid });
  assert.equal(lookup.statusCode, 400);
  assert.equal((await db.collection('suspensions').get()).size, 0, 'nobody was banned');
});

test('RPL-06: a reply id can not be paired with a different Echo to reach another author', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  await seedReply(db, { ...ids, echoAuthor: echoAuthor.uid, replyAuthor: replyAuthor.uid });
  await db.doc('unsaid/echo-other-0001').set({ kind: 'advice', text: 'another Echo', createdAt: new Date(), hugs: 0, same: 0, flags: 0 });
  const res = await call(handler, admin.token, { action: 'ban', postId: 'echo-other-0001', replyId: ids.replyId, reason: 'x' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, 'reply_mismatch');
  assert.equal((await db.collection('suspensions').get()).size, 0);
});

test('RPL-07: Ban Member & Remove Reply bans the author, removes only the reply, and is idempotent', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  await seedReply(db, { ...ids, echoAuthor: echoAuthor.uid, replyAuthor: replyAuthor.uid });
  const res = await call(handler, admin.token, { action: 'ban', ...ids, reason: 'Hate speech', removeReply: true });
  assert.deepEqual([res.body.alreadyBanned, res.body.replyRemoved, res.body.echoRemoved], [false, true, false]);
  assert.equal((await db.doc(`unsaid/${ids.postId}/replies/${ids.replyId}`).get()).exists, false);
  assert.equal((await db.doc(`unsaid/${ids.postId}`).get()).exists, true, 'the parent Echo stays');
  assert.equal((await db.doc(`unsaid_owners/${ids.postId}`).get()).exists, true);
  const again = await call(handler, admin.token, { action: 'ban', ...ids, reason: 'Hate speech', removeReply: true });
  assert.equal(again.statusCode, 200);
  assert.equal(again.body.alreadyBanned, true);
  const actions = (await db.collection('moderation_log').get()).docs.map((d) => d.data().action).sort();
  assert.deepEqual(actions, ['ban', 'remove_reply']);
});

test('RPL-08: a reply with no recorded author, self and admin targets are handled, never guessed', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const otherAdmin = await newAdmin(db);
  await db.doc('unsaid/echo-orph-0001').set({ kind: 'advice', text: 'Echo', createdAt: new Date(), hugs: 0, same: 0, flags: 0 });
  await db.doc('unsaid/echo-orph-0001/replies/reply-orph-0001').set({ text: 'orphan', createdAt: new Date() });
  const unknown = await call(handler, admin.token, { action: 'ban', postId: 'echo-orph-0001', replyId: 'reply-orph-0001', reason: 'x' });
  assert.deepEqual([unknown.statusCode, unknown.body.error], [422, 'author_unknown']);
  const lookup = await call(handler, admin.token, { action: 'lookup', postId: 'echo-orph-0001', replyId: 'reply-orph-0001' });
  assert.deepEqual([lookup.body.uid, lookup.body.error], [null, 'author_unknown']);

  await seedReply(db, { ...ids, echoAuthor: 'someone-else-9', replyAuthor: admin.uid });
  assert.equal((await call(handler, admin.token, { action: 'ban', ...ids, reason: 'x' })).body.error, 'cannot_ban_self');
  await db.doc(`unsaid_reply_owners/${ids.replyId}`).set({ authorId: otherAdmin.uid, postId: ids.postId });
  assert.equal((await call(handler, admin.token, { action: 'ban', ...ids, reason: 'x' })).body.error, 'cannot_ban_admin');
  assert.equal((await call(handler, admin.token, { action: 'ban', ...ids })).body.error, 'reason_required');
  assert.equal((await call(handler, admin.token, { action: 'ban', postId: 'bad id', replyId: ids.replyId, reason: 'x' })).body.error, 'invalid_echo');
});
