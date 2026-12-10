// An ESTABLISHED guest (profile, Signals history, Echo and Cosmos activity, notifications, blocks...) creates a username and password.
// Real client service, real endpoints and the real firestore.rules, against the emulators (npm run test:emulator). Never against production.
import test from 'node:test';
import assert from 'node:assert/strict';

const enabled = process.env.SIGNALS_INTEGRATION_TESTS === 'true';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.GCLOUD_PROJECT ||= 'demo-queerspace-test';
const skip = !enabled ? 'Set SIGNALS_INTEGRATION_TESTS=true to run against Firebase emulators.' : false;
const PASSWORD = 'correct horse battery';

let counter = 0;
const unique = (p) => `${p}${Date.now().toString(36)}${(counter += 1)}`;
const closers = [];
test.after(async () => { for (const close of closers) await close().catch(() => {}); });

async function env() {
  const { getAdminApp } = await import('../../api/_lib.js');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getAuth } = await import('firebase-admin/auth');
  return { db: getFirestore(getAdminApp()), adminAuth: getAuth(getAdminApp()) };
}
async function device() {
  const { initializeApp, deleteApp } = await import('firebase/app');
  const { getAuth, connectAuthEmulator } = await import('firebase/auth');
  const { getFirestore, connectFirestoreEmulator, terminate } = await import('firebase/firestore');
  const app = initializeApp({ apiKey: 'fake-key', projectId: process.env.GCLOUD_PROJECT, authDomain: 'localhost' }, unique('old-'));
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const store = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(store, host, Number(port));
  closers.push(async () => { await terminate(store); await deleteApp(app); });
  return { auth, store };
}
async function call(name, method, dev, body = {}, query = {}) {
  const { default: handler } = await import(`../../api/${name}.js`);
  const res = { statusCode: 200, body: undefined, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader() {}, end() { return this; } };
  await handler({ method, body, query, url: `/api/${name}`, headers: { authorization: `Bearer ${await dev.auth.currentUser.getIdToken()}` } }, res);
  return res;
}
/** Every document in the database, so nothing can change without being noticed. */
async function snapshot(db) {
  const out = {};
  const walk = async (collection) => {
    for (const ref of await collection.listDocuments()) {
      const snap = await ref.get();
      if (snap.exists) out[ref.path] = JSON.stringify(snap.data());
      for (const sub of await ref.listCollections()) await walk(sub);
    }
  };
  for (const root of await db.listCollections()) await walk(root);
  return out;
}
const userIds = async (adminAuth) => {
  const ids = [];
  let token;
  do { const page = await adminAuth.listUsers(1000, token); ids.push(...page.users.map((u) => u.uid)); token = page.pageToken; } while (token);
  return ids.sort();
};

test('established guest -> username and password: same uid, every document unchanged, all of it reachable from a clean device', { skip }, async () => {
  const { db, adminAuth } = await env();
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  const { signInAnonymously, signOut } = await import('firebase/auth');
  const fs = await import('firebase/firestore');
  const { createMemberAccount, signInMember, memberAccountStatus } = await import('../../src/services/memberAccount.ts');

  const old = await device(); const uid = (await signInAnonymously(old.auth)).user.uid;
  const friend = await device(); const other = (await signInAnonymously(friend.auth)).user.uid;

  // ---- what an established member has, all written BEFORE any username exists ----
  const then = new Date('2026-09-01T00:00:00Z');
  const profile = (name) => ({ displayName: name, pronouns: 'she/her', intention: 'open', region: 'Anywhere', topics: ['art'], aboutMe: 'here since spring', profileComplete: true, createdAt: then, updatedAt: then });
  const settings = (blocked) => ({ birthDate: new Date('1990-05-05T00:00:00Z'), blockedPartnerIds: blocked, sexualOrientation: 'Lesbian', genderExpression: [], genderIdentity: '', preferredGenderExpressions: [], exactLocation: 'Cebu', createdAt: then, updatedAt: then });
  const seed = {
    [`users/${uid}/public/profile`]: profile('Oldflower'),
    [`users/${uid}/private/settings`]: settings(['blocked-person']),
    [`users/${other}/public/profile`]: profile('Starfruit'),
    [`users/${other}/private/settings`]: settings([]),
    'signalsPairs/oldpair-established': { participants: [uid, other].sort(), status: 'active', createdAt: then },
    'conversations/oldchat': { participants: [uid, other], status: 'active', createdAt: then, updatedAt: then },
    'conversations/oldchat/messages/m1': { senderId: uid, text: 'hello from the old chat', timestamp: then },
    'unsaid/echo1': { text: 'my echo', kind: 'thought', hugs: 1, same: 0, felt: 0, strong: 0, proud: 0, cry: 0, replyCount: 1, flags: 0, createdAt: then },
    'unsaid_owners/echo1': { authorId: uid, kind: 'thought', seenReplies: 0 },
    'unsaid/echo2': { text: 'their echo', kind: 'thought', hugs: 1, replyCount: 1, flags: 0, createdAt: then },
    'unsaid/echo2/reactions/REACTOR': { type: 'hugs', createdAt: then },
    'unsaid/echo2/replies/reply1': { text: 'my reply', createdAt: then },
    'unsaid_reply_owners/reply1': { authorId: uid, postId: 'echo2' },
    'unsaid_my_replies/reply1': { authorId: uid, postId: 'echo2' },
    [`echo_notifications/${uid}`]: { replies: true, milestones: false },
    [`echo_notifications/${uid}/items/n1`]: { type: 'reply', postId: 'echo1', kind: 'thought', read: false, createdAt: then },
    'community_posts/cosmos1': { authorId: uid, authorName: 'Oldflower', content: 'my cosmos post', category: 'talk', createdAt: then },
    [`community_posts/cosmos1/likes/${other}`]: { createdAt: then },
    [`stardust_totals/${uid}`]: { total: 3 },
    [`looking_for_posts/${uid}_friends`]: { authorId: uid, authorName: 'Oldflower', intention: 'friends', status: 'active', createdAt: then, updatedAt: then },
    'public_room_messages/room1': { authorId: uid, authorName: 'Oldflower', text: 'hi room', createdAt: then },
    [`support_threads/${uid}`]: { lastMessage: 'help', lastFrom: 'user', updatedAt: then, unreadForTeam: false, unreadForUser: false },
    [`support_threads/${uid}/messages/s1`]: { from: 'user', text: 'help', timestamp: then },
    'reports/by-me': { reporterId: uid, targetId: 'blocked-person', targetType: 'user', reason: 'old report', timestamp: then },
    'reports/about-me': { reporterId: other, targetId: uid, targetType: 'user', reason: 'old report', timestamp: then },
    [`app_update_reads/${uid}`]: { readAt: then },
    [`matchPrefs/${uid}`]: { ageMin: 25, ageMax: 40, updatedAt: then },
  };
  for (const [path, data] of Object.entries(seed)) await db.doc(path.replace('REACTOR', uid)).set(data);

  // A Signals history made through the real API, both directions.
  for (const [dev, text, id] of [[old, 'signal from me', 'client-message-0001'], [friend, 'signal back', 'client-message-0002']]) {
    const sent = await call('signals', 'POST', dev, { action: 'send-message', pairId: 'oldpair-established', text, messageId: id });
    assert.equal(sent.statusCode, 201, JSON.stringify(sent.body));
  }

  /** What the member's own browser can read through the real rules. */
  const reads = async (dev) => {
    const get = async (path) => { const s = await fs.getDoc(fs.doc(dev.store, path)); assert.ok(s.exists(), `readable: ${path}`); return JSON.stringify(s.data()); };
    const list = async (path, ...where) => (await fs.getDocs(where.length ? fs.query(fs.collection(dev.store, path), ...where) : fs.collection(dev.store, path))).docs.map((d) => `${d.id} ${JSON.stringify(d.data())}`);
    const mine = fs.where('authorId', '==', uid);
    const out = {};
    for (const path of [`users/${uid}/public/profile`, `users/${uid}/private/settings`, `echo_notifications/${uid}`, `echo_notifications/${uid}/items/n1`, 'unsaid_owners/echo1', 'unsaid_my_replies/reply1',
      `unsaid/echo2/reactions/${uid}`, 'unsaid/echo2/replies/reply1', 'community_posts/cosmos1', `looking_for_posts/${uid}_friends`, 'public_room_messages/room1', `support_threads/${uid}`, `support_threads/${uid}/messages/s1`, 'conversations/oldchat', 'conversations/oldchat/messages/m1']) out[path] = await get(path);
    out.ownEchoes = await list('unsaid_owners', mine);
    out.ownReplies = await list('unsaid_my_replies', mine);
    const signals = await call('signals', 'GET', dev, undefined, { view: 'messages', pairId: 'oldpair-established' });
    assert.equal(signals.statusCode, 200, JSON.stringify(signals.body));
    out.signals = signals.body.messages.map((m) => `${m.id} ${m.text}`);
    return out;
  };

  const before = { db: await snapshot(db), users: await userIds(adminAuth), reads: await reads(old) };
  assert.equal(before.reads.signals.length, 2);
  assert.equal(memberAccountStatus(old.auth.currentUser).kind, 'guest');

  // ---- upgrade ----
  const username = `old${unique('g')}`.slice(0, 20);
  const deps = {
    post: async (body) => { const r = await call('account', 'POST', old, body); return { status: r.statusCode, json: async () => r.body }; },
    storage: null,
  };
  const created = await createMemberAccount(old.auth, username, PASSWORD, PASSWORD, deps);
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(old.auth.currentUser.uid, uid, 'the uid did not change');
  assert.deepEqual(await userIds(adminAuth), before.users, 'no account was created');

  const after = await snapshot(db);
  for (const [path, data] of Object.entries(before.db)) assert.equal(after[path], data, `unchanged: ${path}`);
  assert.deepEqual(Object.keys(after).filter((p) => !(p in before.db) && !p.startsWith('apiRateLimits/')).sort(), [`usernameOwners/${uid}`, `usernames/${username}`], 'only the username records are new');
  assert.equal(JSON.parse(after[`usernames/${username}`]).uid, uid);
  assert.equal(JSON.parse(after[`usernames/${username}`]).state, 'active');
  await old.auth.currentUser.getIdToken(true);
  assert.deepEqual(await reads(old), before.reads, 'the same browser still reads everything');

  // ---- sign out, then a clean device ----
  await signOut(old.auth);
  const phone = await device();
  assert.equal((await signInMember(phone.auth, username, PASSWORD)).ok, true);
  assert.equal(phone.auth.currentUser.uid, uid, 'the same account on a clean device');
  assert.deepEqual(await userIds(adminAuth), before.users);
  assert.deepEqual(await reads(phone), before.reads, 'a clean device reads exactly what the guest could');

  // And it still works as that person.
  const reply = await call('signals', 'POST', phone, { action: 'send-message', pairId: 'oldpair-established', text: 'from my new phone', messageId: 'client-message-0003' });
  assert.equal(reply.statusCode, 201, JSON.stringify(reply.body));
  // Blocks follow the account, and a new one made on this device is added to them.
  await fs.updateDoc(fs.doc(phone.store, `users/${uid}/private/settings`), { blockedPartnerIds: fs.arrayUnion('second'), updatedAt: fs.serverTimestamp() });
  assert.deepEqual((await db.doc(`users/${uid}/private/settings`).get()).data().blockedPartnerIds, ['blocked-person', 'second']);
});
