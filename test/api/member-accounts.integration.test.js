// Member accounts against the Auth + Firestore emulators, using the real client service (src/services/memberAccount.ts) and the real endpoint
// (api/account.js). Covers: the startup permutations, a guest becoming a member with the SAME uid and data, signing in on another device,
// the username reservation (races, case, reserved words, every partial failure), and the administrator boundary.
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
const uniqueName = (prefix = 'member') => `${prefix}${Date.now().toString(36)}${(counter += 1)}`;

async function env() {
  const { getAdminApp } = await import('../../api/_lib.js');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getAuth } = await import('firebase-admin/auth');
  const app = getAdminApp();
  return { db: getFirestore(app), adminAuth: getAuth(app) };
}

// Closing each app also closes the database client that creating an account opens to pause live listeners; without this the file never exits.
const closers = [];
test.after(async () => { for (const close of closers) await close().catch(() => {}); });

/** One "device": its own app and its own session, like a separate browser. */
async function device() {
  const { initializeApp, deleteApp } = await import('firebase/app');
  const { getAuth, connectAuthEmulator, signInAnonymously } = await import('firebase/auth');
  const app = initializeApp({ apiKey: 'fake-key', projectId: process.env.GCLOUD_PROJECT, authDomain: 'localhost' }, `device-${Date.now()}-${counter += 1}`);
  closers.push(() => deleteApp(app));
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  return { auth, guest: async () => (await signInAnonymously(auth)).user };
}

/** Calls the real endpoint exactly as the app does: with this device's ID token. */
async function callAccount(token, body) {
  const { default: handler } = await import('../../api/account.js');
  const res = { statusCode: 200, body: undefined, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader() {} };
  await handler({ method: 'POST', body, headers: token ? { authorization: `Bearer ${token}` } : {} }, res);
  return res;
}
/** The app's `post` seam, backed by the real handler. */
const postFor = (dev) => async (body) => {
  const res = await callAccount(await dev.auth.currentUser.getIdToken(), body);
  return { status: res.statusCode, json: async () => res.body };
};
const memStore = () => { const m = new Map(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };
const depsFor = (dev) => ({ post: postFor(dev), storage: memStore() });
const userCount = async (adminAuth) => { let n = 0; let token; do { const page = await adminAuth.listUsers(1000, token); n += page.users.length; token = page.pageToken; } while (token); return n; };

async function createMember(dev, username = uniqueName()) {
  const { createMemberAccount } = await import('../../src/services/memberAccount.ts');
  const outcome = await createMemberAccount(dev.auth, username, PASSWORD, PASSWORD, depsFor(dev));
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome.username;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Startup permutations
// ---------------------------------------------------------------------------------------------------------------------------------------------

test('New user -> Sign In: signing in to an existing account creates NO anonymous account, and returns the same uid', { skip }, async () => {
  const { adminAuth } = await env();
  const { signInMember, memberAccountStatus } = await import('../../src/services/memberAccount.ts');
  const { entryStageFor } = await import('../../src/services/entryStage.ts');
  const home = await device();
  const g = await home.guest();
  const username = await createMember(home);
  const uid = g.uid;

  const phone = await device(); // a new device: no session at all
  assert.equal(entryStageFor({ configured: true, hasSession: Boolean(phone.auth.currentUser) }), 'welcome');
  const before = await userCount(adminAuth);
  const out = await signInMember(phone.auth, username, PASSWORD);
  assert.deepEqual(out, { ok: true, username });
  assert.equal(phone.auth.currentUser.uid, uid, 'the same account');
  assert.equal(await userCount(adminAuth), before, 'no unused guest account was left behind');
  assert.equal(memberAccountStatus(phone.auth.currentUser).kind, 'member');
});

test('New user -> Get Started: guest, then Create account keeps the SAME uid, profile and data, and creates no second account', { skip }, async () => {
  const { db, adminAuth } = await env();
  const { memberAccountStatus } = await import('../../src/services/memberAccount.ts');
  const dev = await device();
  const g = await dev.guest();
  const uid = g.uid;
  // The guest has finished birthday + profile (written under their uid, as the app does).
  await db.doc(`users/${uid}/public/profile`).set({ displayName: 'Moonflower', pronouns: 'she/her', intention: 'open', region: 'Anywhere', topics: [], profileComplete: true });
  await db.doc(`users/${uid}/private/settings`).set({ birthDate: new Date('1990-05-05T00:00:00Z'), blockedPartnerIds: ['x'] });
  await db.doc(`pseudonyms/moonflower`).set({ uid, name: 'Moonflower' });
  const before = await userCount(adminAuth);
  const publicBefore = (await db.doc(`users/${uid}/public/profile`).get()).data();
  const privateBefore = (await db.doc(`users/${uid}/private/settings`).get()).data();

  assert.equal(memberAccountStatus(g).kind, 'guest');
  const username = await createMember(dev, 'moonuser92' + counter);
  assert.equal(dev.auth.currentUser.uid, uid, 'the Firebase uid did not change');
  assert.equal(memberAccountStatus(dev.auth.currentUser).kind, 'member');
  assert.equal(await userCount(adminAuth), before, 'no second account exists');
  assert.deepEqual((await db.doc(`users/${uid}/public/profile`).get()).data(), publicBefore, 'pseudonym and profile are untouched');
  assert.deepEqual((await db.doc(`users/${uid}/private/settings`).get()).data(), privateBefore, 'birthday and settings are untouched');
  const profiles = (await db.collectionGroup('public').where('displayName', '==', 'Moonflower').get()).docs;
  assert.deepEqual(profiles.map((d) => d.ref.path), [`users/${uid}/public/profile`], 'exactly one profile exists: no duplicate was created');
  // Username and pseudonym stay separate things.
  assert.notEqual(username.toLowerCase(), 'moonflower');
  assert.equal(JSON.stringify(publicBefore).includes(username), false, 'the username is not in the public profile');
});

test('New user -> Guest: stays a guest with no login, fully usable, and is not asked to register', { skip }, async () => {
  const { adminAuth, db } = await env();
  const { memberAccountStatus, settlePendingUsername } = await import('../../src/services/memberAccount.ts');
  const dev = await device();
  const g = await dev.guest();
  const before = await userCount(adminAuth);
  const store = memStore();
  await settlePendingUsername(dev.auth, { post: postFor(dev), storage: store }); // a normal start with no reminder does nothing
  assert.equal(memberAccountStatus(dev.auth.currentUser).kind, 'guest');
  assert.equal(await userCount(adminAuth), before);
  assert.equal((await db.doc(`usernameOwners/${g.uid}`).get()).exists, false, 'no registry entry for a guest');
});

test('Existing persisted guest / member sessions open the app directly and never create another account', { skip }, async () => {
  const { adminAuth } = await env();
  const { entryStageFor } = await import('../../src/services/entryStage.ts');
  const guestDev = await device(); await guestDev.guest();
  const memberDev = await device(); await memberDev.guest(); await createMember(memberDev);
  const before = await userCount(adminAuth);
  for (const dev of [guestDev, memberDev]) {
    await dev.auth.authStateReady();
    assert.equal(entryStageFor({ configured: true, hasSession: Boolean(dev.auth.currentUser) }), 'app');
  }
  assert.equal(await userCount(adminAuth), before);
});

test('Existing admin session: a Google session is not a member account, is refused by the member endpoint, and is still an admin', { skip }, async () => {
  const { db } = await env();
  const { signInWithCredential, GoogleAuthProvider } = await import('firebase/auth');
  const { memberAccountStatus, createMemberAccount } = await import('../../src/services/memberAccount.ts');
  const { entryStageFor } = await import('../../src/services/entryStage.ts');
  const { authenticate, requireAdmin } = await import('../../api/_lib.js');
  const dev = await device();
  const email = `${uniqueName('admin')}@example.test`;
  const cred = GoogleAuthProvider.credential(JSON.stringify({ sub: uniqueName('g'), email, email_verified: true }));
  const user = (await signInWithCredential(dev.auth, cred)).user;
  await db.doc(`admins/${user.uid}`).set({ note: 'owner' });

  assert.equal(entryStageFor({ configured: true, hasSession: true }), 'app');
  assert.equal(memberAccountStatus(user).kind, 'other');
  const token = await user.getIdToken();
  assert.equal((await callAccount(token, { action: 'reserve', username: uniqueName() })).statusCode, 403, 'reserve refused for Google');
  assert.equal((await callAccount(token, { action: 'settle' })).statusCode, 403, 'settle refused for Google');
  assert.deepEqual(await createMemberAccount(dev.auth, uniqueName(), PASSWORD, PASSWORD, depsFor(dev)), { ok: false, reason: 'not-guest' });
  const { decoded, db: adb } = await authenticate({ headers: { authorization: `Bearer ${token}` } });
  await requireAdmin(adb, decoded); // existing admin check: Google + admins/{uid}
});

test('A password-authenticated member is NOT an admin, even if an admins/{uid} document exists for their uid', { skip }, async () => {
  const { db } = await env();
  const { authenticate, requireAdmin } = await import('../../api/_lib.js');
  const dev = await device(); const g = await dev.guest();
  await createMember(dev);
  await db.doc(`admins/${g.uid}`).set({ note: 'planted' });
  // A fresh sign-in token so its sign-in provider is "password".
  const { signInMember, memberAccountStatus } = await import('../../src/services/memberAccount.ts');
  const other = await device();
  const username = memberAccountStatus(dev.auth.currentUser).username;
  assert.equal((await signInMember(other.auth, username, PASSWORD)).ok, true);
  const { decoded, db: adb } = await authenticate({ headers: { authorization: `Bearer ${await other.auth.currentUser.getIdToken()}` } });
  assert.equal(decoded.firebase.sign_in_provider, 'password');
  await assert.rejects(() => requireAdmin(adb, decoded), (e) => e.statusCode === 403);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Switching accounts
// ---------------------------------------------------------------------------------------------------------------------------------------------

test('Guest -> switch to an existing account: the account is the one that opens; the guest profile is not merged into it', { skip }, async () => {
  const { db } = await env();
  const { signInMember } = await import('../../src/services/memberAccount.ts');
  const home = await device(); const memberUser = await home.guest();
  await db.doc(`users/${memberUser.uid}/public/profile`).set({ displayName: 'AccountName', profileComplete: true });
  const username = await createMember(home);

  const phone = await device(); const guestUser = await phone.guest();
  await db.doc(`users/${guestUser.uid}/public/profile`).set({ displayName: 'GuestName', profileComplete: true });
  const out = await signInMember(phone.auth, username, PASSWORD);
  assert.equal(out.ok, true);
  assert.equal(phone.auth.currentUser.uid, memberUser.uid, 'this device is now the account');
  assert.equal((await db.doc(`users/${memberUser.uid}/public/profile`).get()).data().displayName, 'AccountName', 'the account profile is unchanged');
  assert.equal((await db.doc(`users/${guestUser.uid}/public/profile`).get()).data().displayName, 'GuestName', 'the guest data was not merged or moved');
});

test('Sign-in: a wrong password and an unknown username give the same generic answer', { skip }, async () => {
  const { signInMember } = await import('../../src/services/memberAccount.ts');
  const home = await device(); await home.guest();
  const username = await createMember(home);
  const phone = await device();
  assert.deepEqual(await signInMember(phone.auth, username, 'wrong password here'), { ok: false, reason: 'invalid-credential' });
  assert.deepEqual(await signInMember(phone.auth, uniqueName('nobody'), PASSWORD), { ok: false, reason: 'invalid-credential' });
  assert.equal(phone.auth.currentUser, null);
});

test('Changing the password: the new one works on another device, the old one stops working, the username and uid are unchanged', { skip }, async () => {
  const { changeMemberPassword, signInMember } = await import('../../src/services/memberAccount.ts');
  const home = await device(); const g = await home.guest();
  const username = await createMember(home);
  assert.equal((await changeMemberPassword(home.auth, 'not my password', 'another good phrase', 'another good phrase')).ok, false);
  assert.deepEqual(await changeMemberPassword(home.auth, PASSWORD, 'another good phrase', 'another good phrase'), { ok: true, username });
  const phone = await device();
  assert.equal((await signInMember(phone.auth, username, PASSWORD)).ok, false);
  assert.equal((await signInMember(phone.auth, username, 'another good phrase')).ok, true);
  assert.equal(phone.auth.currentUser.uid, g.uid);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Username reservation
// ---------------------------------------------------------------------------------------------------------------------------------------------

test('registry: names are lowercased, so a different capitalisation is the same name and is refused', { skip }, async () => {
  const { db } = await env();
  const { createMemberAccount } = await import('../../src/services/memberAccount.ts');
  const name = uniqueName('Case');
  const a = await device(); await a.guest(); await createMember(a, name);
  assert.equal((await db.doc(`usernames/${name.toLowerCase()}`).get()).data().state, 'active');
  const b = await device(); await b.guest();
  const out = await createMemberAccount(b.auth, name.toUpperCase(), PASSWORD, PASSWORD, depsFor(b));
  assert.deepEqual(out, { ok: false, reason: 'username-taken' });
  assert.equal(b.auth.currentUser.isAnonymous, true, 'the second person is still a guest, untouched');
});

test('registry: format and reserved words are enforced on the SERVER, whatever the client sends', { skip }, async () => {
  const dev = await device(); await dev.guest();
  const token = await dev.auth.currentUser.getIdToken();
  for (const bad of ['admin', 'Support', 'queerspace', 'ab', 'has space', '.dot', 'a'.repeat(21), '', null, 42]) {
    const res = await callAccount(token, { action: 'reserve', username: bad });
    assert.equal(res.statusCode, 400, JSON.stringify(bad));
    assert.match(res.body.error, /invalid_username|reserved_username/);
  }
});

test('a new account cannot be made with a real email address: the server refuses it as a username', { skip }, async () => {
  const { createMemberAccount } = await import('../../src/services/memberAccount.ts');
  const dev = await device(); await dev.guest();
  const res = await callAccount(await dev.auth.currentUser.getIdToken(), { action: 'reserve', username: 'someone@example.test' });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, 'invalid_username');
  assert.deepEqual(await createMemberAccount(dev.auth, 'someone@example.test', PASSWORD, PASSWORD, depsFor(dev)), { ok: false, reason: 'invalid-username' });
  assert.equal(dev.auth.currentUser.isAnonymous, true);
});

test('registry: many guests claiming the same name at once -> exactly one wins, and exactly one record exists', { skip }, async () => {
  const { db } = await env();
  const name = uniqueName('race');
  const devices = await Promise.all(Array.from({ length: 8 }, async () => { const d = await device(); await d.guest(); return d; }));
  const results = await Promise.all(devices.map(async (d) => callAccount(await d.auth.currentUser.getIdToken(), { action: 'reserve', username: name })));
  assert.equal(results.filter((r) => r.statusCode === 200).length, 1);
  assert.ok(results.filter((r) => r.statusCode !== 200).every((r) => r.statusCode === 409 && /username_busy|username_taken/.test(r.body.error)));
  const winner = results.findIndex((r) => r.statusCode === 200);
  const claim = (await db.doc(`usernames/${name}`).get()).data();
  assert.equal(claim.uid, devices[winner].auth.currentUser.uid, 'the one record belongs to the one winner');
});

test('registry: the full race through the real flow -> one account gets the name, everyone else is told it is taken and stays a guest', { skip }, async () => {
  const { createMemberAccount, memberAccountStatus } = await import('../../src/services/memberAccount.ts');
  const name = uniqueName('flow');
  const devices = await Promise.all(Array.from({ length: 5 }, async () => { const d = await device(); await d.guest(); return d; }));
  const outcomes = await Promise.all(devices.map((d) => createMemberAccount(d.auth, name, PASSWORD, PASSWORD, depsFor(d))));
  assert.equal(outcomes.filter((o) => o.ok).length, 1);
  assert.equal(devices.filter((d) => memberAccountStatus(d.auth.currentUser).kind === 'member').length, 1);
  assert.ok(outcomes.filter((o) => !o.ok).every((o) => ['username-taken', 'username-busy'].includes(o.reason)));
});

test('partial failure: reserved but never linked -> settle releases it, and the name is free again immediately', { skip }, async () => {
  const { db } = await env();
  const name = uniqueName('abandon');
  const a = await device(); const ga = await a.guest();
  const b = await device(); await b.guest();
  assert.equal((await callAccount(await a.auth.currentUser.getIdToken(), { action: 'reserve', username: name })).statusCode, 200);
  assert.equal((await db.doc(`usernames/${name}`).get()).data().state, 'pending');
  // While pending and fresh, nobody else can take it...
  assert.equal((await callAccount(await b.auth.currentUser.getIdToken(), { action: 'reserve', username: name })).body.error, 'username_busy');
  // ...and when the first account settles without having linked, it is released.
  const settled = await callAccount(await a.auth.currentUser.getIdToken(), { action: 'settle' });
  assert.deepEqual(settled.body, { status: 'none' });
  assert.equal((await db.doc(`usernames/${name}`).get()).exists, false);
  assert.equal((await db.doc(`usernameOwners/${ga.uid}`).get()).exists, false);
  assert.equal((await callAccount(await b.auth.currentUser.getIdToken(), { action: 'reserve', username: name })).statusCode, 200);
});

test('partial failure: reserved, the app vanished, nobody settled -> after the TTL the next person gets it, and the abandoned claim does not linger', { skip }, async () => {
  const { db } = await env();
  const { PENDING_TTL_MS } = await import('../../api/_account.js');
  const name = uniqueName('stale');
  const a = await device(); const ga = await a.guest();
  const b = await device(); await b.guest();
  await callAccount(await a.auth.currentUser.getIdToken(), { action: 'reserve', username: name });
  await db.doc(`usernames/${name}`).update({ pendingAt: Date.now() - PENDING_TTL_MS - 1000 });
  const res = await callAccount(await b.auth.currentUser.getIdToken(), { action: 'reserve', username: name });
  assert.equal(res.statusCode, 200);
  assert.equal((await db.doc(`usernames/${name}`).get()).data().uid, (await b.auth.currentUser).uid);
  assert.equal((await db.doc(`usernameOwners/${ga.uid}`).get()).exists, false, 'the first account has no dangling owner record');
});

test('lost reply: the link SUCCEEDED but the app never settled -> the name is never given to anyone else, and the account keeps working', { skip }, async () => {
  const { db } = await env();
  const { PENDING_TTL_MS } = await import('../../api/_account.js');
  const { EmailAuthProvider, linkWithCredential } = await import('firebase/auth');
  const { internalEmail } = await import('../../api/_username.js');
  const { memberAccountStatus, signInMember } = await import('../../src/services/memberAccount.ts');
  const name = uniqueName('lostreply');
  const a = await device(); const ga = await a.guest();
  const b = await device(); await b.guest();
  await callAccount(await a.auth.currentUser.getIdToken(), { action: 'reserve', username: name });
  await linkWithCredential(a.auth.currentUser, EmailAuthProvider.credential(internalEmail(name), PASSWORD)); // Firebase has it; the app "lost connection" here
  assert.equal((await db.doc(`usernames/${name}`).get()).data().state, 'pending', 'still unsettled');

  // Fresh: someone else asks. Auth says the first account has it, so it is TAKEN (not "busy"), and the claim is promoted.
  const fresh = await callAccount(await b.auth.currentUser.getIdToken(), { action: 'reserve', username: name });
  assert.equal(fresh.body.error, 'username_taken');
  assert.equal((await db.doc(`usernames/${name}`).get()).data().state, 'active');
  assert.equal((await db.doc(`usernames/${name}`).get()).data().uid, ga.uid);

  // Even much later, with the clock long past the TTL, it cannot be reclaimed.
  await db.doc(`usernames/${name}`).update({ state: 'pending', pendingAt: Date.now() - PENDING_TTL_MS - 5000 });
  const late = await callAccount(await b.auth.currentUser.getIdToken(), { action: 'reserve', username: name });
  assert.equal(late.body.error, 'username_taken');

  // The account itself is fine: it settles on its next start and signs in from anywhere.
  assert.deepEqual((await callAccount(await a.auth.currentUser.getIdToken(), { action: 'settle' })).body, { status: 'active', username: name });
  const phone = await device();
  assert.equal((await signInMember(phone.auth, name, PASSWORD)).ok, true);
  assert.equal(phone.auth.currentUser.uid, ga.uid);
  assert.equal(memberAccountStatus(a.auth.currentUser).username, name);
});

test('a modified client that links a name WITHOUT reserving is registered on settle, and cannot take a name someone else holds', { skip }, async () => {
  const { db } = await env();
  const { EmailAuthProvider, linkWithCredential } = await import('firebase/auth');
  const { internalEmail } = await import('../../api/_username.js');
  const free = uniqueName('sneaky');
  const c = await device(); const gc = await c.guest();
  await linkWithCredential(c.auth.currentUser, EmailAuthProvider.credential(internalEmail(free), PASSWORD));
  assert.equal((await db.doc(`usernames/${free}`).get()).exists, false);
  assert.deepEqual((await callAccount(await c.auth.currentUser.getIdToken(), { action: 'settle' })).body, { status: 'active', username: free });
  assert.equal((await db.doc(`usernames/${free}`).get()).data().uid, gc.uid);

  // Auth itself refuses the same login a second time, so the registry and Auth cannot disagree about who has it.
  const d = await device(); await d.guest();
  await assert.rejects(() => linkWithCredential(d.auth.currentUser, EmailAuthProvider.credential(internalEmail(free), 'another good phrase')), (e) => e.code === 'auth/email-already-in-use');
  // A reserved word linked around the server is reported, never registered.
  const e = await device(); await e.guest();
  await linkWithCredential(e.auth.currentUser, EmailAuthProvider.credential(internalEmail('queerspace'), PASSWORD));
  assert.deepEqual((await callAccount(await e.auth.currentUser.getIdToken(), { action: 'settle' })).body, { status: 'unregistered', username: 'queerspace' });
  assert.equal((await db.doc('usernames/queerspace').get()).exists, false);
});

test('one account, one name: a second reservation replaces a pending one, and a member cannot reserve another name', { skip }, async () => {
  const { db } = await env();
  const one = uniqueName('first'); const two = uniqueName('second');
  const a = await device(); await a.guest();
  const token = async () => a.auth.currentUser.getIdToken();
  await callAccount(await token(), { action: 'reserve', username: one });
  assert.equal((await callAccount(await token(), { action: 'reserve', username: two })).statusCode, 200);
  assert.equal((await db.doc(`usernames/${one}`).get()).exists, false, 'the earlier pending claim was dropped');
  assert.equal((await db.doc(`usernames/${two}`).get()).data().state, 'pending');
  await createMember(a, two);
  const again = await callAccount(await token(), { action: 'reserve', username: uniqueName('third') });
  assert.equal(again.statusCode, 409);
  assert.equal(again.body.error, 'already_has_username');
});

test('the endpoint needs a signed-in user and only accepts POST with a known action', { skip }, async () => {
  const { default: handler } = await import('../../api/account.js');
  assert.equal((await callAccount(null, { action: 'reserve', username: 'whoever1' })).statusCode, 401);
  const dev = await device(); await dev.guest();
  assert.equal((await callAccount(await dev.auth.currentUser.getIdToken(), { action: 'nope' })).statusCode, 400);
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { return this; }, setHeader() {} };
  await handler({ method: 'GET', headers: {} }, res);
  assert.equal(res.statusCode, 405);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Legacy email accounts, and who may use /api/account
// ---------------------------------------------------------------------------------------------------------------------------------------------

/** An account as the old "Save with email" sheet left it: a guest with a real address and password linked. */
async function legacyMember() {
  const { EmailAuthProvider, linkWithCredential } = await import('firebase/auth');
  const dev = await device(); const g = await dev.guest();
  const email = `${uniqueName('legacy')}@example.test`;
  await linkWithCredential(g, EmailAuthProvider.credential(email, PASSWORD));
  return { dev, uid: g.uid, email };
}
const registryOf = async (db, uid, name) => [(await db.doc(`usernameOwners/${uid}`).get()).exists, (await db.doc(`usernames/${name}`).get()).exists];

test('legacy email member on a new device: signs in with the email, same uid, data untouched, no new account, password can be changed', { skip }, async () => {
  const { db, adminAuth } = await env();
  const { signInMember, memberAccountStatus, changeMemberPassword } = await import('../../src/services/memberAccount.ts');
  const { uid, email } = await legacyMember();
  await db.doc(`users/${uid}/public/profile`).set({ displayName: 'OldFriend', profileComplete: true });
  await db.doc(`users/${uid}/private/settings`).set({ blockedPartnerIds: ['x'] });
  const before = await userCount(adminAuth);
  const providers = (await adminAuth.getUser(uid)).providerData.map((p) => [p.providerId, p.email]);

  const phone = await device();
  assert.deepEqual(await signInMember(phone.auth, email, 'wrong password here'), { ok: false, reason: 'invalid-credential' });
  assert.deepEqual(await signInMember(phone.auth, `nobody-${email}`, PASSWORD), { ok: false, reason: 'invalid-credential' });
  assert.deepEqual(await signInMember(phone.auth, email, PASSWORD), { ok: true, username: null });
  assert.equal(phone.auth.currentUser.uid, uid);
  assert.equal(memberAccountStatus(phone.auth.currentUser).kind, 'legacy');
  assert.equal(await userCount(adminAuth), before, 'nothing was created');
  assert.equal((await db.doc(`users/${uid}/public/profile`).get()).data().displayName, 'OldFriend');
  assert.deepEqual((await db.doc(`users/${uid}/private/settings`).get()).data().blockedPartnerIds, ['x']);
  assert.deepEqual((await adminAuth.getUser(uid)).providerData.map((p) => [p.providerId, p.email]), providers, 'the login is exactly as it was');

  assert.deepEqual(await changeMemberPassword(phone.auth, PASSWORD, 'another good phrase', 'another good phrase'), { ok: true, username: null });
  const tablet = await device();
  assert.equal((await signInMember(tablet.auth, email, 'another good phrase')).ok, true);
});

test('a legacy email account cannot reserve or settle a username, neither with its guest-era token nor a fresh password one', { skip }, async () => {
  const { db } = await env();
  const { signInMember } = await import('../../src/services/memberAccount.ts');
  const { dev, uid, email } = await legacyMember();
  const phone = await device();
  assert.equal((await signInMember(phone.auth, email, PASSWORD)).ok, true);
  for (const token of [await dev.auth.currentUser.getIdToken(), await phone.auth.currentUser.getIdToken(true)]) {
    const name = uniqueName('claim');
    const reserve = await callAccount(token, { action: 'reserve', username: name });
    assert.equal(reserve.statusCode, 403);
    assert.equal(reserve.body.error, 'not_allowed');
    assert.equal((await callAccount(token, { action: 'settle' })).statusCode, 403);
    assert.deepEqual(await registryOf(db, uid, name), [false, false], 'nothing was written');
  }
});

test('a Google account cannot reserve or settle, even when it started as a guest and its token predates the link', { skip }, async () => {
  const { db } = await env();
  const { linkWithCredential, GoogleAuthProvider } = await import('firebase/auth');
  const dev = await device(); const g = await dev.guest();
  const guestToken = await g.getIdToken();
  const email = `${uniqueName('google')}@example.test`;
  await linkWithCredential(g, GoogleAuthProvider.credential(JSON.stringify({ sub: uniqueName('g'), email, email_verified: true })));
  for (const token of [guestToken, await g.getIdToken(true)]) {
    const name = uniqueName('claim');
    assert.equal((await callAccount(token, { action: 'reserve', username: name })).statusCode, 403);
    assert.equal((await callAccount(token, { action: 'settle' })).statusCode, 403);
    assert.deepEqual(await registryOf(db, g.uid, name), [false, false]);
  }
});

test('other sign-in kinds (a custom token) are refused as well', { skip }, async () => {
  const { adminAuth } = await env();
  const { signInWithCustomToken } = await import('firebase/auth');
  const dev = await device();
  const user = (await signInWithCustomToken(dev.auth, await adminAuth.createCustomToken(uniqueName('custom')))).user;
  assert.equal((await callAccount(await user.getIdToken(), { action: 'reserve', username: uniqueName('claim') })).statusCode, 403);
});
