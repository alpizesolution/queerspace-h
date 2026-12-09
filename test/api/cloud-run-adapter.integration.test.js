// The moderation actions and the existing growth numbers, through the real server.mjs Cloud Run adapter over HTTP, against the
// Auth + Firestore emulators (never production). Run with SIGNALS_INTEGRATION_TESTS=true (npm run test:emulator).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';

const enabled = process.env.SIGNALS_INTEGRATION_TESTS === 'true';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.GCLOUD_PROJECT ||= 'demo-queerspace-test';
const skip = !enabled ? 'Set SIGNALS_INTEGRATION_TESTS=true to run against Firebase emulators.' : false;
const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1`;

let server;
let base;
let db;

before(async () => {
  if (!enabled) return;
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  const { getAdminApp } = await import('../../api/_lib.js');
  const { getFirestore } = await import('firebase-admin/firestore');
  db = getFirestore(getAdminApp());
  const { startServer } = await import('../../server.mjs');
  server = startServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => (server.listening ? resolve() : server.once('listening', resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (!server) return;
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

async function newUser() {
  const r = await fetch(`${AUTH}/accounts:signUp?key=fake`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }) });
  const data = await r.json();
  return { uid: data.localId, token: data.idToken };
}

async function newAdmin() {
  const idp = { sub: `g${Date.now()}${Math.floor(Math.random() * 1e6)}`, email: `admin${Date.now()}${Math.floor(Math.random() * 1e6)}@example.com`, email_verified: true };
  const r = await fetch(`${AUTH}/accounts:signInWithIdp?key=fake`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postBody: `id_token=${encodeURIComponent(JSON.stringify(idp))}&providerId=google.com`, requestUri: 'http://localhost', returnIdpCredential: true, returnSecureToken: true }),
  });
  const data = await r.json();
  await db.doc(`admins/${data.localId}`).set({ createdAt: new Date() });
  return { uid: data.localId, token: data.idToken };
}

const post = (who, body) => fetch(`${base}/api/admin-growth`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${who.token}` } : {}) }, body: JSON.stringify(body) });
const get = (who) => fetch(`${base}/api/admin-growth`, { headers: who ? { Authorization: `Bearer ${who.token}` } : {} });

test('CR-01: an admin bans, repeats, and unbans through server.mjs: bodies, auth header, status codes and JSON all arrive intact', { skip }, async () => {
  const admin = await newAdmin();
  const member = await newUser();

  const banned = await post(admin, { action: 'ban', uid: member.uid, reason: 'Harassing members', source: 'admin_user_management' });
  assert.equal(banned.status, 200);
  assert.match(banned.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await banned.json(), { ok: true, alreadyBanned: false, uid: member.uid, echoRemoved: false });
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).data().banSource, 'admin_user_management');
  const detail = (await db.doc(`suspensions/${member.uid}/private/ban`).get()).data();
  assert.deepEqual([detail.bannedBy, detail.banReason], [admin.uid, 'Harassing members']);

  // A repeat (double click or retry) is answered the same way, not as an error, and logs nothing more.
  const again = await post(admin, { action: 'ban', uid: member.uid, reason: 'Harassing members' });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).alreadyBanned, true);
  assert.equal((await db.collection('moderation_log').where('targetUserId', '==', member.uid).get()).size, 1);

  const lookup = await (await post(admin, { action: 'lookup', uid: member.uid })).json();
  assert.equal(lookup.banned, true);
  assert.equal(lookup.ban.banReason, 'Harassing members');

  const lifted = await post(admin, { action: 'unban', uid: member.uid, reason: 'Appeal accepted' });
  assert.deepEqual(await lifted.json(), { ok: true, alreadyUnbanned: false, uid: member.uid });
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).exists, false);
  assert.deepEqual((await db.collection('moderation_log').where('targetUserId', '==', member.uid).get()).docs.map((d) => d.data().action).sort(), ['ban', 'unban']);
});

test('CR-02: errors come back with the right status and a JSON error code, through the adapter', { skip }, async () => {
  const admin = await newAdmin();
  const member = await newUser();
  const code = async (who, body) => { const r = await post(who, body); return [r.status, (await r.json()).error]; };
  assert.deepEqual(await code(admin, { action: 'ban', uid: member.uid }), [400, 'reason_required']);
  assert.deepEqual(await code(admin, { action: 'ban', uid: admin.uid, reason: 'oops' }), [400, 'cannot_ban_self']);
  assert.deepEqual(await code(admin, { action: 'ban', uid: 'bad id!', reason: 'x' }), [400, 'invalid_uid']);
  assert.deepEqual(await code(admin, { action: 'explode' }), [400, 'unknown_action']);
  assert.deepEqual(await code(admin, { action: 'ban', echoId: 'no-such-echo', reason: 'x' }), [422, 'author_unknown']);
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).exists, false);
});

test('CR-03: a signed-in member (not an admin) is refused every moderation action, and nothing changes', { skip }, async () => {
  const member = await newUser();
  const victim = await newUser();
  await db.doc('unsaid/echo-cr03-aa').set({ kind: 'confession', text: 'private', createdAt: new Date(), hugs: 0, same: 0, flags: 0 });
  await db.doc('unsaid_owners/echo-cr03-aa').set({ authorId: victim.uid });
  for (const body of [
    { action: 'ban', uid: victim.uid, reason: 'nope' },
    { action: 'ban', echoId: 'echo-cr03-aa', reason: 'nope' },
    { action: 'unban', uid: victim.uid },
    { action: 'lookup', echoId: 'echo-cr03-aa' },
    { action: 'remove-echo', echoId: 'echo-cr03-aa' },
  ]) {
    const res = await post(member, body);
    assert.equal(res.status, 403, JSON.stringify(body));
    const text = await res.text();
    assert.equal(text.includes(victim.uid), false, 'a refusal never leaks the author UID');
    assert.deepEqual(JSON.parse(text), { error: 'not_allowed' });
  }
  assert.equal((await db.doc('unsaid/echo-cr03-aa').get()).exists, true);
  assert.equal((await db.doc(`suspensions/${victim.uid}`).get()).exists, false);
  assert.equal((await post(undefined, { action: 'ban', uid: victim.uid, reason: 'x' })).status, 401);
});

test('CR-04: an Echo\'s author is resolved on the server only, and only an admin is ever told', { skip }, async () => {
  const admin = await newAdmin();
  const author = await newUser();
  await db.doc('unsaid/echo-cr04-aa').set({ kind: 'confession', text: 'my secret', createdAt: new Date(), hugs: 0, same: 0, flags: 1 });
  await db.doc('unsaid_owners/echo-cr04-aa').set({ authorId: author.uid });
  const lookup = await (await post(admin, { action: 'lookup', echoId: 'echo-cr04-aa' })).json();
  assert.equal(lookup.uid, author.uid);
  assert.equal(lookup.echo.text, 'my secret');
  // The public Echo document, which every member can read, carries no author.
  assert.equal(JSON.stringify((await db.doc('unsaid/echo-cr04-aa').get()).data()).includes(author.uid), false);
  // Banning by Echo id bans that author, and removing the Echo separately does not ban anyone.
  const removed = await post(admin, { action: 'remove-echo', echoId: 'echo-cr04-aa' });
  assert.deepEqual(await removed.json(), { ok: true, authorRecorded: true });
  assert.equal((await db.doc(`suspensions/${author.uid}`).get()).exists, false);
});

test('CR-05: the existing admin-growth numbers still work through the adapter, for admins only', { skip }, async () => {
  const admin = await newAdmin();
  const member = await newUser();
  const ok = await get(admin);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  const body = await ok.json();
  assert.equal(typeof body.total, 'number');
  assert.ok(body.total >= 2, 'the accounts created above are counted');
  assert.equal(Array.isArray(body.days), true);
  assert.equal(body.timezone, 'Asia/Manila');
  // Growth carries totals only: no uid, email or name.
  assert.equal(/@|"uid"/.test(JSON.stringify(body)), false);
  assert.equal((await get(member)).status, 403);
  assert.equal((await get(undefined)).status, 401);
  assert.equal((await fetch(`${base}/api/admin-growth`, { method: 'DELETE', headers: { Authorization: `Bearer ${admin.token}` } })).status, 405);
});

test('CR-06: a reply author is resolved, banned and kept reachable after removal, through server.mjs, with the browser never naming the member', { skip }, async () => {
  const admin = await newAdmin();
  const member = await newUser();
  const echoAuthor = await newUser();
  const replyAuthor = await newUser();
  const ids = { postId: 'echo-cr06-0001', replyId: 'reply-cr06-0001' };
  await db.doc(`unsaid/${ids.postId}`).set({ kind: 'advice', text: 'Echo', createdAt: new Date(), hugs: 0, same: 0, flags: 0, replyCount: 1 });
  await db.doc(`unsaid_owners/${ids.postId}`).set({ authorId: echoAuthor.uid });
  await db.doc(`unsaid/${ids.postId}/replies/${ids.replyId}`).set({ text: 'hateful', createdAt: new Date() });
  await db.doc(`unsaid_reply_owners/${ids.replyId}`).set({ authorId: replyAuthor.uid, postId: ids.postId });

  // A member is refused and told nothing; no sign-in is a 401.
  const refused = await post(member, { action: 'lookup', ...ids });
  assert.equal(refused.status, 403);
  assert.equal((await refused.text()).includes(replyAuthor.uid), false);
  assert.equal((await post(undefined, { action: 'lookup', ...ids })).status, 401);

  const lookup = await (await post(admin, { action: 'lookup', ...ids })).json();
  assert.equal(lookup.uid, replyAuthor.uid);
  assert.equal(lookup.reply.postId, ids.postId);

  // Naming a member alongside a reply is refused; the server decides who wrote it.
  const forged = await post(admin, { action: 'ban', ...ids, uid: member.uid, reason: 'x' });
  assert.deepEqual([forged.status, (await forged.json()).error], [400, 'ambiguous_target']);
  assert.equal((await db.doc(`suspensions/${member.uid}`).get()).exists, false);

  assert.deepEqual(await (await post(admin, { action: 'remove-reply', ...ids })).json(), { ok: true, authorRecorded: true, replyRemoved: true });
  const banned = await post(admin, { action: 'ban', ...ids, reason: 'Hate speech in a reply' });
  assert.equal(banned.status, 200);
  assert.equal((await banned.json()).uid, replyAuthor.uid);
  assert.equal((await db.doc(`suspensions/${replyAuthor.uid}`).get()).exists, true);
  assert.equal((await db.doc(`suspensions/${echoAuthor.uid}`).get()).exists, false);
});
