// Live listeners across guest -> username. Firestore re-checks every listener when the sign-in token changes, and a refused listener stays
// dead until reload. The emulator accepts the token issued during linking, so the moment in which the new credential is not yet accepted is
// reproduced here by having the server record the username only when it settles (after the link). Real rules, real client service.
import test from 'node:test';
import assert from 'node:assert/strict';

const enabled = process.env.SIGNALS_INTEGRATION_TESTS === 'true';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.GCLOUD_PROJECT ||= 'demo-queerspace-test';
const skip = !enabled ? 'Set SIGNALS_INTEGRATION_TESTS=true to run against Firebase emulators.' : false;
const PASSWORD = 'correct horse battery';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let counter = 0;
const closers = [];
test.after(async () => { for (const close of closers) await close().catch(() => {}); });

async function run({ listeners }) {
  const { getAdminApp } = await import('../../api/_lib.js');
  const admin = (await import('firebase-admin/firestore')).getFirestore(getAdminApp());
  const { initializeApp, deleteApp } = await import('firebase/app');
  const { getAuth, connectAuthEmulator, signInAnonymously } = await import('firebase/auth');
  const fs = await import('firebase/firestore');
  const app = initializeApp({ apiKey: 'fake-key', projectId: process.env.GCLOUD_PROJECT, authDomain: 'localhost' }, `listen-${Date.now()}-${counter += 1}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const store = fs.getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  fs.connectFirestoreEmulator(store, host, Number(port));
  closers.push(async () => { await fs.terminate(store); await deleteApp(app); });
  const uid = (await signInAnonymously(auth)).user.uid;

  const errors = [];
  const seen = {};
  const listen = (name, ref) => closers.unshift(((stop) => async () => stop())(fs.onSnapshot(ref, (snap) => { seen[name] = snap; }, (error) => errors.push(`${name} ${error.code}`))));
  // The four that failed in release testing, with the app's own query shapes.
  listen('support', fs.doc(store, 'support_threads', uid));
  listen('echoFeed', fs.query(fs.collection(store, 'echo_notifications', uid, 'items'), fs.orderBy('createdAt', 'desc'), fs.limit(20)));
  listen('ownEchoes', fs.query(fs.collection(store, 'unsaid_owners'), fs.where('authorId', '==', uid)));
  listen('echoPrefs', fs.doc(store, 'echo_notifications', uid));
  await wait(1500);
  assert.deepEqual(errors, []);

  const { createMemberAccount } = await import('../../src/services/memberAccount.ts');
  const { default: handler } = await import('../../api/account.js');
  const post = async (body) => {
    if (body.action === 'reserve') return { status: 200, json: async () => ({}) };
    await wait(1500); // the listeners have time to be re-checked before the name is recorded
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader() {} };
    await handler({ method: 'POST', body, headers: { authorization: `Bearer ${await auth.currentUser.getIdToken()}` } }, res);
    return { status: res.statusCode, json: async () => res.body };
  };
  const outcome = await createMemberAccount(auth, `listen${Date.now().toString(36)}${counter}`.slice(0, 20), PASSWORD, PASSWORD, { post, storage: null, ...(listeners ? { listeners } : {}) });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));

  // Something new arrives after the upgrade: a live listener shows it without any reload.
  await admin.doc(`support_threads/${uid}`).set({ lastFrom: 'team', teamMessageCount: 1, readTeamCount: 0, unreadForUser: true });
  await admin.doc(`echo_notifications/${uid}/items/n1`).set({ type: 'reply', postId: 'p', kind: 'thought', read: false, createdAt: new Date() });
  await wait(2000);
  return { errors, seen };
}

test('after creating a username, every live listener is still running and receives new data', { skip }, async () => {
  const { errors, seen } = await run({});
  assert.deepEqual(errors, []);
  assert.equal(seen.support.data()?.teamMessageCount, 1);
  assert.equal(seen.echoFeed.size, 1);
});

test('control: without holding the connection, the same moment kills the listeners', { skip }, async () => {
  const none = { hold: async () => {}, release: async () => {} };
  const { errors } = await run({ listeners: none });
  assert.ok(errors.some((e) => /^support permission-denied/.test(e)), JSON.stringify(errors));
  assert.ok(errors.some((e) => /^echoFeed permission-denied/.test(e)), JSON.stringify(errors));
});
