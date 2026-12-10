// Blocks belong to the account: the real client module (src/services/blockSync.ts), the real firestore.rules through the browser SDK, and
// the real Signals-facing data, against the emulators (npm run test:emulator). Never against production.
import test from 'node:test';
import assert from 'node:assert/strict';

const enabled = process.env.SIGNALS_INTEGRATION_TESTS === 'true';
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.GCLOUD_PROJECT ||= 'demo-queerspace-test';
const skip = !enabled ? 'Set SIGNALS_INTEGRATION_TESTS=true to run against Firebase emulators.' : false;

// This browser's storage. Cleared to model "clear browsing data" or a different device.
const data = new Map();
globalThis.localStorage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, String(v)), removeItem: (k) => void data.delete(k) };

let counter = 0;
const closers = [];
test.after(async () => { for (const close of closers) await close().catch(() => {}); });
const then = new Date('2026-09-01T00:00:00Z');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function admin() {
  const { getAdminApp } = await import('../../api/_lib.js');
  const { getFirestore } = await import('firebase-admin/firestore');
  return getFirestore(getAdminApp());
}
async function device() {
  const { initializeApp, deleteApp } = await import('firebase/app');
  const { getAuth, connectAuthEmulator, signInAnonymously } = await import('firebase/auth');
  const fs = await import('firebase/firestore');
  const app = initializeApp({ apiKey: 'fake-key', projectId: process.env.GCLOUD_PROJECT, authDomain: 'localhost' }, `blocks-${Date.now()}-${counter += 1}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const store = fs.getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  fs.connectFirestoreEmulator(store, host, Number(port));
  closers.push(async () => { await fs.terminate(store); await deleteApp(app); });
  const uid = (await signInAnonymously(auth)).user.uid;
  return { auth, store, uid, fs };
}
/** A signed-in account whose cloud record already holds `blocked`. */
async function account(blocked) {
  const dev = await device();
  const db = await admin();
  if (blocked) await db.doc(`users/${dev.uid}/private/settings`).set({ blockedPartnerIds: blocked, createdAt: then, updatedAt: then });
  return { ...dev, db, cloud: async () => ((await db.doc(`users/${dev.uid}/private/settings`).get()).data()?.blockedPartnerIds ?? []).slice().sort() };
}
const blocks = () => import('../../src/services/blockSync.ts');

test('device-only blocks from the old version are uploaded; cloud blocks the device never had are kept', { skip }, async () => {
  const { reconcileFromServer, flushPendingBlocks, pendingBlocks } = await blocks();
  data.clear();
  const a = await account(['cloud-only']);
  await a.db.doc(`users/${a.uid}/public/profile`).set({ displayName: 'Moonflower', profileComplete: true });
  data.set('queerspace_blocked_ids', JSON.stringify(['device-only']));
  const shown = await reconcileFromServer(a.store, a.uid, { displayName: 'Moonflower', profileComplete: true });
  assert.deepEqual(shown.slice().sort(), ['cloud-only', 'device-only']);
  assert.equal(await flushPendingBlocks(a.store, a.uid), true);
  assert.deepEqual(await a.cloud(), ['cloud-only', 'device-only']);
  assert.deepEqual(pendingBlocks(a.uid), []);

  data.clear(); // browsing data cleared, or another device
  assert.deepEqual((await reconcileFromServer(a.store, a.uid, null)).slice().sort(), ['cloud-only', 'device-only']);
});

test('offline block: kept as pending, and saved when the connection returns', { skip }, async () => {
  const { recordBlock, flushPendingBlocks, pendingBlocks } = await blocks();
  data.clear();
  const a = await account(['earlier']);
  await a.fs.getDoc(a.fs.doc(a.store, `users/${a.uid}/private/settings`));
  await a.fs.disableNetwork(a.store);
  recordBlock(a.uid, 'while-offline');
  const flush = flushPendingBlocks(a.store, a.uid);
  await wait(500);
  assert.deepEqual(pendingBlocks(a.uid), ['while-offline'], 'not forgotten until the server confirms it');
  assert.deepEqual(await a.cloud(), ['earlier']);
  await a.fs.enableNetwork(a.store);
  assert.equal(await flush, true);
  assert.deepEqual(await a.cloud(), ['earlier', 'while-offline']);
  assert.deepEqual(pendingBlocks(a.uid), []);
});

test('offline block, app closed before reconnecting: the next start sends it', { skip }, async () => {
  const { recordBlock, flushPendingBlocks } = await blocks();
  data.clear();
  const a = await account(['earlier']);
  recordBlock(a.uid, 'before-close'); // nothing was sent before the app closed
  assert.equal(await flushPendingBlocks(a.store, a.uid), true);
  assert.deepEqual(await a.cloud(), ['before-close', 'earlier']);
});

test('account switch: A’s pending block is never written to B, even by a stale caller, and reaches A when A returns', { skip }, async () => {
  const { recordBlock, reconcileFromServer, flushPendingBlocks, pendingBlocks } = await blocks();
  data.clear();
  const a = await account([]);
  const b = await account([]);
  recordBlock(a.uid, 'blocked-by-a');
  await reconcileFromServer(b.store, b.uid, null);
  assert.equal(await flushPendingBlocks(b.store, b.uid), true);
  assert.deepEqual(await b.cloud(), []);
  // A stale caller trying to send A's list over B's session is refused by the rules.
  assert.equal(await flushPendingBlocks(b.store, a.uid), false);
  assert.deepEqual(await a.cloud(), []);
  assert.deepEqual(pendingBlocks(a.uid), ['blocked-by-a']);
  assert.equal(await flushPendingBlocks(a.store, a.uid), true);
  assert.deepEqual(await a.cloud(), ['blocked-by-a']);
  assert.deepEqual(await b.cloud(), []);
});

test('an account with no private record yet still gets its block saved', { skip }, async () => {
  const { recordBlock, flushPendingBlocks } = await blocks();
  data.clear();
  const a = await account(null);
  recordBlock(a.uid, 'first');
  assert.equal(await flushPendingBlocks(a.store, a.uid), true);
  assert.deepEqual(await a.cloud(), ['first']);
});

test('a second device saving its other settings does not remove a block it never heard of', { skip }, async () => {
  const { buildPrivateSettingsPayload } = await import('../../src/services/profilePersistence.ts');
  const a = await account(['made-on-the-other-device']);
  const payload = buildPrivateSettingsPayload({ displayName: 'x', pronouns: 'she/her', intention: 'open', topics: [], region: 'Anywhere' });
  const { updatedAt: _u, ...rest } = payload;
  await a.fs.setDoc(a.fs.doc(a.store, `users/${a.uid}/private/settings`), { ...rest, updatedAt: a.fs.serverTimestamp() }, { merge: true });
  assert.deepEqual(await a.cloud(), ['made-on-the-other-device']);
});

test('rules: a client can add to the block list but never remove from it (an old tab saving its stale list is refused)', { skip }, async () => {
  const a = await account(['keep']);
  const ref = a.fs.doc(a.store, `users/${a.uid}/private/settings`);
  const write = (blockedPartnerIds) => a.fs.setDoc(ref, { blockedPartnerIds, updatedAt: a.fs.serverTimestamp() }, { merge: true });
  for (const shorter of [[], ['other'], a.fs.arrayRemove('keep'), a.fs.deleteField()]) {
    await assert.rejects(() => write(shorter), (e) => e.code === 'permission-denied');
  }
  await write(a.fs.arrayUnion('more'));
  await write(['keep', 'more', 'third']);
  await a.fs.setDoc(ref, { exactLocation: 'Cebu', updatedAt: a.fs.serverTimestamp() }, { merge: true });
  assert.deepEqual(await a.cloud(), ['keep', 'more', 'third']);
});
