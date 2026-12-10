// Who may act as a member, end to end: real Auth emulator sign-ins, the real firestore.rules through the browser SDK, and the real API
// handlers. Includes the username takeover that Firebase itself allows (change a login email, then register the freed internal address).
// Run with SIGNALS_INTEGRATION_TESTS=true under the emulators (npm run test:emulator). Never against production.
import test from 'node:test';
import assert from 'node:assert/strict';

const enabled = process.env.SIGNALS_INTEGRATION_TESTS === 'true';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.GCLOUD_PROJECT ||= 'demo-queerspace-test';
const skip = !enabled ? 'Set SIGNALS_INTEGRATION_TESTS=true to run against Firebase emulators.' : false;
const PASSWORD = 'correct horse battery';

let counter = 0;
const unique = (prefix) => `${prefix}${Date.now().toString(36)}${(counter += 1)}`;

async function env() {
  const { getAdminApp } = await import('../../api/_lib.js');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getAuth } = await import('firebase-admin/auth');
  const app = getAdminApp();
  return { db: getFirestore(app), adminAuth: getAuth(app) };
}

const devices = [];
/** One "browser": its own app, session and Firestore client, subject to the real rules. */
async function device() {
  const { initializeApp, deleteApp } = await import('firebase/app');
  const { getAuth, connectAuthEmulator } = await import('firebase/auth');
  const { getFirestore, connectFirestoreEmulator, terminate } = await import('firebase/firestore');
  const app = initializeApp({ apiKey: 'fake-key', projectId: process.env.GCLOUD_PROJECT, authDomain: 'localhost' }, unique('cred-'));
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const store = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(store, host, Number(port));
  devices.push(async () => { await terminate(store); await deleteApp(app); });
  return { auth, store };
}
test.after(async () => { for (const close of devices) await close().catch(() => {}); });

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The ways of signing in. Each returns a device whose current user holds a fresh token.
// ---------------------------------------------------------------------------------------------------------------------------------------------

async function guest() {
  const { signInAnonymously } = await import('firebase/auth');
  const dev = await device(); await signInAnonymously(dev.auth);
  return dev;
}

async function callAccount(token, body) {
  return call('account', 'POST', token, body);
}

async function usernameMember(username = unique('member')) {
  const { createMemberAccount } = await import('../../src/services/memberAccount.ts');
  const dev = await guest();
  const post = async (body) => { const r = await callAccount(await dev.auth.currentUser.getIdToken(), body); return { status: r.statusCode, json: async () => r.body }; };
  const store = new Map();
  const outcome = await createMemberAccount(dev.auth, username, PASSWORD, PASSWORD, { post, storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) } });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  await dev.auth.currentUser.getIdToken(true);
  return { ...dev, username };
}

/** A brand-new Email/Password account on a real address, made straight against Firebase, as anyone can. */
async function realEmail(domain = 'gmail.com') {
  const { createUserWithEmailAndPassword } = await import('firebase/auth');
  const dev = await device();
  const email = `${unique('person')}@${domain}`;
  await createUserWithEmailAndPassword(dev.auth, email, PASSWORD);
  return { ...dev, email };
}

/** A guest who attaches a real address to the guest account (what the retired "Save with email" sheet did). */
async function guestWithEmail() {
  const { EmailAuthProvider, linkWithCredential } = await import('firebase/auth');
  const dev = await guest();
  await linkWithCredential(dev.auth.currentUser, EmailAuthProvider.credential(`${unique('person')}@gmail.com`, PASSWORD));
  await dev.auth.currentUser.getIdToken(true);
  return dev;
}

async function google() {
  const { signInWithCredential, GoogleAuthProvider } = await import('firebase/auth');
  const dev = await device();
  await signInWithCredential(dev.auth, GoogleAuthProvider.credential(JSON.stringify({ sub: unique('g'), email: `${unique('person')}@gmail.com`, email_verified: true })));
  return dev;
}

async function custom() {
  const { signInWithCustomToken } = await import('firebase/auth');
  const { adminAuth } = await env();
  const dev = await device();
  await signInWithCustomToken(dev.auth, await adminAuth.createCustomToken(unique('custom')));
  return dev;
}

const grandfather = async (dev) => (await env()).db.doc(`grandfatheredAccounts/${dev.auth.currentUser.uid}`).set({ reason: 'test' });
const makeAdmin = async (dev) => (await env()).db.doc(`admins/${dev.auth.currentUser.uid}`).set({ note: 'test' });

// ---------------------------------------------------------------------------------------------------------------------------------------------
// What an account can reach
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** Every member endpoint and method. api/account.js has its own tests below; firebase-auth and media-cleanup take no member sign-in. */
const ENDPOINTS = [['admin-growth', 'GET'], ['admin-growth', 'POST'], ['age', 'GET'], ['age', 'POST'], ['atlas', 'GET'], ['atlas', 'POST'], ['match', 'POST'],
  ['pseudonym', 'POST'], ['room', 'POST'], ['signals', 'GET'], ['signals', 'POST'], ['stardust', 'POST']];

async function call(name, method, token, body = {}) {
  const { default: handler } = await import(`../../api/${name}.js`);
  const res = { statusCode: 200, body: undefined, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader() {}, end() { return this; } };
  await handler({ method, body, query: {}, url: `/api/${name}`, headers: token ? { authorization: `Bearer ${token}` } : {} }, res);
  return res;
}

/** Direct Firestore access with the browser SDK: no API involved. Returns what succeeded and what the rules refused. */
async function direct(dev) {
  const { doc, getDoc, getDocs, setDoc, addDoc, collection, collectionGroup, query, where, limit, serverTimestamp } = await import('firebase/firestore');
  const { store, auth } = dev;
  const uid = auth.currentUser.uid;
  const attempts = {
    ownSettings: () => getDoc(doc(store, `users/${uid}/private/settings`)),
    publicRoom: () => getDocs(query(collection(store, 'public_room_messages'), limit(1))),
    community: () => getDocs(query(collection(store, 'community_posts'), limit(1))),
    echoes: () => getDocs(query(collection(store, 'unsaid'), limit(1))),
    profiles: () => getDocs(query(collectionGroup(store, 'profile'), where('profileComplete', '==', true), limit(1))),
    ownSupport: () => getDoc(doc(store, `support_threads/${uid}`)),
    report: () => addDoc(collection(store, 'reports'), { reporterId: uid, targetId: 'x', targetType: 'user', reason: 'test', timestamp: serverTimestamp() }),
    activity: () => setDoc(doc(store, `echo_notifications/${uid}`), { replies: true, milestones: true }),
  };
  const allowed = []; const refused = [];
  for (const [name, run] of Object.entries(attempts)) {
    try { await run(); allowed.push(name); } catch (error) {
      assert.equal(error.code, 'permission-denied', `${name}: ${error.code} ${error.message}`);
      refused.push(name);
    }
  }
  return { allowed, refused, total: Object.keys(attempts).length };
}

async function assertMember(dev, label) {
  const { refused } = await direct(dev);
  assert.deepEqual(refused, [], `${label}: Firestore`);
  const token = await dev.auth.currentUser.getIdToken();
  for (const [name, method] of ENDPOINTS) {
    if (name === 'admin-growth') continue; // administrators only, checked separately
    const res = await call(name, method, token);
    assert.notDeepEqual([res.statusCode, res.body?.error], [403, 'not_allowed'], `${label}: ${method} /api/${name}`);
    assert.notEqual(res.statusCode, 401, `${label}: ${method} /api/${name}`);
  }
}

async function assertNotMember(dev, label) {
  const { allowed } = await direct(dev);
  assert.deepEqual(allowed, [], `${label}: Firestore`);
  const token = await dev.auth.currentUser.getIdToken();
  for (const [name, method] of ENDPOINTS) {
    const res = await call(name, method, token);
    assert.deepEqual([res.statusCode, res.body?.error], [403, 'not_allowed'], `${label}: ${method} /api/${name}`);
  }
}

test('a guest is a member', { skip }, async () => {
  await assertMember(await guest(), 'guest');
});

test('a username member is a member, including after signing in again on another device', { skip }, async () => {
  const { signInMember } = await import('../../src/services/memberAccount.ts');
  const member = await usernameMember();
  await assertMember(member, 'username member');
  const phone = await device();
  assert.equal((await signInMember(phone.auth, member.username, PASSWORD)).ok, true);
  await assertMember(phone, 'username member, new device');
});

test('a grandfathered email account keeps access; the same kind of account that is not listed does not', { skip }, async () => {
  const old = await realEmail();
  await assertNotMember(old, 'before it is listed');
  await grandfather(old);
  await assertMember(old, 'grandfathered password account');
  await assertNotMember(await realEmail(), 'another real-email account');
});

test('a new real-email password account is not a member, whatever the mail provider', { skip }, async () => {
  for (const domain of ['gmail.com', 'yahoo.com', 'outlook.com', 'example.org']) await assertNotMember(await realEmail(domain), domain);
  await assertNotMember(await guestWithEmail(), 'a guest who attached a real email');
});

test('Google: a listed admin gets in; a non-admin Google account does not, unless it is grandfathered', { skip }, async () => {
  const admin = await google(); await makeAdmin(admin);
  await assertMember(admin, 'admin');
  assert.equal((await call('admin-growth', 'GET', await admin.auth.currentUser.getIdToken())).statusCode, 200);

  const stranger = await google();
  await assertNotMember(stranger, 'non-admin Google');
  const { doc, getDoc } = await import('firebase/firestore');
  assert.equal((await getDoc(doc(stranger.store, `admins/${stranger.auth.currentUser.uid}`))).exists(), false, '/admin can still tell them they are not an admin');

  const old = await google(); await grandfather(old);
  await assertMember(old, 'grandfathered Google account');
  assert.equal((await call('admin-growth', 'GET', await old.auth.currentUser.getIdToken())).statusCode, 403, 'grandfathered is not admin');
});

test('other sign-in kinds (a custom token) and no sign-in at all are not members', { skip }, async () => {
  await assertNotMember(await custom(), 'custom token');
  for (const [name, method] of ENDPOINTS) assert.equal((await call(name, method, null)).statusCode, 401, `${method} /api/${name} signed out`);
});

test('an internal address that was never registered gives no access, until the app registers it', { skip }, async () => {
  const { createUserWithEmailAndPassword } = await import('firebase/auth');
  const { internalEmail } = await import('../../api/_username.js');
  const dev = await device();
  await createUserWithEmailAndPassword(dev.auth, internalEmail(unique('direct')), PASSWORD);
  await assertNotMember(dev, 'unregistered internal address');
  assert.equal((await callAccount(await dev.auth.currentUser.getIdToken(), { action: 'settle' })).body.status, 'active');
  await assertMember(dev, 'after registration');
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The takeover: Firebase lets the login email be changed, which frees the internal address
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** Changes the signed-in account's login email the way a modified client can in production: Firebase mails a link, the owner opens it. */
async function changeLoginEmail(dev, newEmail) {
  const { verifyBeforeUpdateEmail, applyActionCode } = await import('firebase/auth');
  await verifyBeforeUpdateEmail(dev.auth.currentUser, newEmail);
  const { oobCodes } = await (await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/oobCodes`)).json();
  const sent = oobCodes.filter((c) => c.requestType === 'VERIFY_AND_CHANGE_EMAIL').at(-1);
  await applyActionCode(dev.auth, sent.oobCode);
}

test('TAKEOVER: after UID A moves off alice, UID B can register the address in Firebase but never becomes alice', { skip }, async () => {
  const { db, adminAuth } = await env();
  const { createUserWithEmailAndPassword, signInWithEmailAndPassword } = await import('firebase/auth');
  const { doc, getDoc } = await import('firebase/firestore');
  const { internalEmail } = await import('../../api/_username.js');
  const alice = unique('alice');

  const a = await usernameMember(alice);
  const uidA = a.auth.currentUser.uid;
  await db.doc(`users/${uidA}/private/settings`).set({ blockedPartnerIds: ['private'] });
  const newEmail = `${unique('moved')}@gmail.com`;
  await changeLoginEmail(a, newEmail);
  assert.equal((await adminAuth.getUser(uidA)).email, newEmail, 'Firebase really did change the login email');

  // UID A on the new address is no longer a username member.
  const again = await device();
  await signInWithEmailAndPassword(again.auth, newEmail, PASSWORD);
  assert.equal(again.auth.currentUser.uid, uidA);
  await assertNotMember(again, 'UID A with a changed email');

  // UID B takes the freed address. Firebase allows it; QUEERSPACE does not.
  const b = await device();
  await createUserWithEmailAndPassword(b.auth, internalEmail(alice), 'a different password');
  const uidB = b.auth.currentUser.uid;
  assert.notEqual(uidB, uidA);
  await assertNotMember(b, 'UID B holding the freed address');
  await assert.rejects(() => getDoc(doc(b.store, `users/${uidA}/private/settings`)), { code: 'permission-denied' });

  const token = await b.auth.currentUser.getIdToken();
  assert.deepEqual((await callAccount(token, { action: 'settle' })).body, { status: 'unregistered', username: alice });
  assert.equal((await callAccount(token, { action: 'reserve', username: alice })).statusCode, 409);
  assert.equal((await callAccount(token, { action: 'reserve', username: unique('other') })).statusCode, 409);

  // A third person is told the name is taken, and the registry still says UID A.
  const c = await guest();
  assert.equal((await callAccount(await c.auth.currentUser.getIdToken(), { action: 'reserve', username: alice })).body.error, 'username_taken');
  assert.equal((await db.doc(`usernames/${alice}`).get()).data().uid, uidA);
  assert.equal((await db.doc(`usernameOwners/${uidA}`).get()).data().key, alice);
  assert.equal((await db.doc(`usernameOwners/${uidB}`).get()).exists, false);
  assert.deepEqual((await db.doc(`users/${uidA}/private/settings`).get()).data().blockedPartnerIds, ['private'], 'nothing of A was touched');

  // The read-only audit sees all of it.
  const { audit } = await import('../../scripts/audit-member-credentials.mjs');
  const before = (await adminAuth.getUser(uidB)).toJSON();
  const found = await audit({ auth: adminAuth, db, log: () => {} });
  const codes = (uid) => found.filter((f) => f.uid === uid).map((f) => f.code).sort();
  assert.deepEqual(codes(uidA), ['real_email_password_not_grandfathered', 'username_login_changed']);
  assert.deepEqual(codes(uidB), ['username_address_held_by_another_account']);
  assert.deepEqual((await adminAuth.getUser(uidB)).toJSON(), before, 'the audit changed nothing');
});

test('TAKEOVER before the claim was confirmed: a pending name is not released once its account has a login, however old it is', { skip }, async () => {
  const { db, adminAuth } = await env();
  const { EmailAuthProvider, linkWithCredential, createUserWithEmailAndPassword } = await import('firebase/auth');
  const { internalEmail } = await import('../../api/_username.js');
  const { PENDING_TTL_MS, settleUsername } = await import('../../api/_account.js');
  const name = unique('unsettled');

  const a = await guest();
  const uidA = a.auth.currentUser.uid;
  await callAccount(await a.auth.currentUser.getIdToken(), { action: 'reserve', username: name });
  await linkWithCredential(a.auth.currentUser, EmailAuthProvider.credential(internalEmail(name), PASSWORD)); // never settled
  await changeLoginEmail(a, `${unique('moved')}@gmail.com`);
  await db.doc(`usernames/${name}`).update({ pendingAt: Date.now() - PENDING_TTL_MS - 5000 });

  const c = await guest();
  assert.equal((await callAccount(await c.auth.currentUser.getIdToken(), { action: 'reserve', username: name })).body.error, 'username_taken');
  assert.deepEqual(await settleUsername({ db, adminAuth, uid: uidA }), { status: 'none' });
  assert.equal((await db.doc(`usernames/${name}`).get()).data().uid, uidA, 'the claim survived A settling as well');

  const b = await device();
  await createUserWithEmailAndPassword(b.auth, internalEmail(name), 'a different password');
  await assertNotMember(b, 'UID B holding the freed address of a pending name');
});

test('a registered account moved to a second internal address is not given the second name', { skip }, async () => {
  const { db, adminAuth } = await env();
  const { settleUsername } = await import('../../api/_account.js');
  const { internalEmail } = await import('../../api/_username.js');
  const first = unique('first');
  const second = unique('second');
  const a = await usernameMember(first);
  const uid = a.auth.currentUser.uid;
  await adminAuth.updateUser(uid, { email: internalEmail(second) }); // only an administrator could do this: no mail reaches .invalid
  assert.deepEqual(await settleUsername({ db, adminAuth, uid }), { status: 'unregistered', username: second });
  assert.equal((await db.doc(`usernameOwners/${uid}`).get()).data().key, first);
  assert.equal((await db.doc(`usernames/${second}`).get()).exists, false);
});
