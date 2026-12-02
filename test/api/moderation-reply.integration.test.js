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
  await db.doc(`unsaid_my_replies/${replyId}`).set({ authorId: replyAuthor, postId });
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

test('RPL-03: an admin removing a reply keeps its owner record, so the removed reply can still be resolved and banned', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  await seedReply(db, { ...ids, echoAuthor: echoAuthor.uid, replyAuthor: replyAuthor.uid });

  const removed = await call(handler, admin.token, { action: 'remove-reply', ...ids });
  assert.deepEqual(removed.body, { ok: true, authorRecorded: true, replyRemoved: true });
  assert.equal((await db.doc(`unsaid/${ids.postId}/replies/${ids.replyId}`).get()).exists, false);
  assert.equal((await db.doc(`unsaid_my_replies/${ids.replyId}`).get()).exists, false, 'the member pointer goes');
  assert.equal((await db.doc(`unsaid_reply_owners/${ids.replyId}`).get()).exists, true, 'the moderation owner record stays');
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

test('RPL-09: after the AUTHOR deletes their own reply, an admin still resolves and bans the right member, and the parent Echo author is untouched', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  await seedReply(db, { ...ids, echoAuthor: echoAuthor.uid, replyAuthor: replyAuthor.uid });
  // What the app does when an author deletes their own reply: the reply, their pointer and one off the counter. The owner stays.
  await db.doc(`unsaid/${ids.postId}/replies/${ids.replyId}`).delete();
  await db.doc(`unsaid_my_replies/${ids.replyId}`).delete();
  await db.doc(`unsaid/${ids.postId}`).update({ replyCount: 0 });

  const lookup = await call(handler, admin.token, { action: 'lookup', ...ids });
  assert.equal(lookup.statusCode, 200);
  assert.equal(lookup.body.uid, replyAuthor.uid);
  assert.equal(lookup.body.reply.removed, true);
  assert.equal(lookup.body.reply.text, null, 'the deleted text is not retained just to identify the author');
  assert.equal(lookup.body.reply.reportCount, 3);

  const ban = await call(handler, admin.token, { action: 'ban', ...ids, reason: 'Hate speech, then deleted it' });
  assert.equal(ban.statusCode, 200);
  assert.equal(ban.body.uid, replyAuthor.uid);
  assert.equal((await db.doc(`suspensions/${replyAuthor.uid}`).get()).exists, true);
  assert.equal((await db.doc(`suspensions/${echoAuthor.uid}`).get()).exists, false);
});

test('RPL-10: an admin removal keeps only what moderation needs: the owner record, a short-lived evidence copy, and a log with no reply text', { skip }, async () => {
  const { handler, db } = await load();
  const admin = await newAdmin(db);
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  await seedReply(db, { ...ids, echoAuthor: echoAuthor.uid, replyAuthor: replyAuthor.uid, text: 'the hateful words' });
  await call(handler, admin.token, { action: 'remove-reply', ...ids, reason: 'Harassment' });

  const owner = (await db.doc(`unsaid_reply_owners/${ids.replyId}`).get()).data();
  assert.deepEqual(owner, { authorId: replyAuthor.uid, postId: ids.postId }, 'the owner record is unchanged and holds no text');

  const evidence = (await db.doc(`moderation_evidence/${ids.replyId}`).get()).data();
  assert.equal(evidence.text, 'the hateful words');
  assert.equal(evidence.postId, ids.postId);
  const days = (evidence.expiresAt.toMillis() - Date.now()) / 86_400_000;
  assert.ok(days > 89 && days <= 90, 'evidence expires in 90 days (and a TTL policy on expiresAt deletes it)');

  const log = (await db.collection('moderation_log').get()).docs.map((d) => d.data());
  assert.equal(log.length, 1);
  assert.equal(log[0].action, 'remove_reply');
  assert.equal(JSON.stringify(log[0]).includes('hateful'), false, 'the audit log never holds the reply text');

  assert.equal((await call(handler, admin.token, { action: 'lookup', ...ids })).body.reply.text, 'the hateful words');
  // Once expired the text is no longer served, but the author still resolves.
  await db.doc(`moderation_evidence/${ids.replyId}`).update({ expiresAt: new Date(Date.now() - 1000) });
  const expired = await call(handler, admin.token, { action: 'lookup', ...ids });
  assert.equal(expired.body.reply.text, null);
  assert.equal(expired.body.uid, replyAuthor.uid);
  // Removing again does nothing and logs nothing more.
  await call(handler, admin.token, { action: 'remove-reply', ...ids });
  assert.equal((await db.collection('moderation_log').get()).size, 1);
});

test('RPL-11: the backfill only creates missing pointers from existing owner records: dry run writes nothing, nothing else is touched, and it is idempotent', { skip }, async () => {
  const { db } = await load();
  const { backfillMyReplies } = await import('../../scripts/backfill-my-replies.mjs');
  await seedReply(db, { postId: 'echo-bf-0001', replyId: 'reply-bf-0001', echoAuthor: 'echo-author-1', replyAuthor: 'reply-author-1' });
  await db.doc('unsaid_my_replies/reply-bf-0001').delete();
  // A second live reply that already has its pointer, and one whose pointer disagrees with the owner (never overwritten).
  await seedReply(db, { postId: 'echo-bf-0002', replyId: 'reply-bf-0002', echoAuthor: 'echo-author-2', replyAuthor: 'reply-author-2' });
  await seedReply(db, { postId: 'echo-bf-0003', replyId: 'reply-bf-0003', echoAuthor: 'echo-author-3', replyAuthor: 'reply-author-3' });
  await db.doc('unsaid_my_replies/reply-bf-0003').set({ authorId: 'someone-else-9', postId: 'echo-bf-0003' });
  // Orphans: an owner whose reply is gone, a reply whose Echo is gone, and a malformed owner.
  await db.doc('unsaid_reply_owners/reply-bf-gone1').set({ authorId: 'reply-author-4', postId: 'echo-bf-0001' });
  await db.doc('unsaid/echo-bf-gone2/replies/reply-bf-orph2').set({ text: 'under a removed Echo', createdAt: new Date() });
  await db.doc('unsaid_reply_owners/reply-bf-orph2').set({ authorId: 'reply-author-5', postId: 'echo-bf-gone2' });
  await db.doc('unsaid_reply_owners/reply-bf-bad01').set({ authorId: 5, postId: 'echo-bf-0001' });

  const snapshot = async () => {
    const out = {};
    for (const c of ['unsaid_reply_owners', 'unsaid', 'reports', 'moderation_log', 'moderation_evidence', 'suspensions']) {
      out[c] = JSON.stringify((await db.collection(c).orderBy('__name__').get()).docs.map((d) => [d.id, d.data()]));
    }
    out.replies = JSON.stringify((await db.collectionGroup('replies').get()).docs.map((d) => [d.ref.path, d.data()]));
    return out;
  };
  const before = await snapshot();
  const pointersBefore = (await db.collection('unsaid_my_replies').get()).size;

  const dry = await backfillMyReplies(db, { apply: false });
  assert.deepEqual(
    [dry.owners, dry.wouldCreate, dry.created, dry.alreadyHavePointer, dry.pointerDisagrees, dry.replyGone, dry.parentGone, dry.skippedMalformed],
    [6, 1, 0, 2, 1, 1, 1, 1]
  );
  assert.equal((await db.collection('unsaid_my_replies').get()).size, pointersBefore, 'a dry run writes nothing');

  const applied = await backfillMyReplies(db, { apply: true });
  assert.equal(applied.created, 1);
  assert.deepEqual((await db.doc('unsaid_my_replies/reply-bf-0001').get()).data(), { authorId: 'reply-author-1', postId: 'echo-bf-0001' });
  assert.equal((await db.doc('unsaid_my_replies/reply-bf-0003').get()).data().authorId, 'someone-else-9', 'a disagreeing pointer is never overwritten');
  for (const id of ['reply-bf-gone1', 'reply-bf-orph2', 'reply-bf-bad01']) {
    assert.equal((await db.doc(`unsaid_my_replies/${id}`).get()).exists, false, 'no pointer for an orphaned or malformed owner');
  }
  // Owner records, replies, Echoes, reports, moderation records and suspensions are byte-for-byte unchanged.
  assert.deepEqual(await snapshot(), before);
  const again = await backfillMyReplies(db, { apply: true });
  assert.deepEqual([again.created, again.wouldCreate], [0, 0], 'running it again changes nothing');
  assert.deepEqual(await snapshot(), before);
});
