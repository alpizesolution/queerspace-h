// The guest account is created only after a visitor has chosen. Until then ensureAnonymousAuth returns null (which every caller already
// treats as "no cloud session right now"), and a session restored from this device is returned whether the gate is open or not.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const auth: { currentUser: { uid: string } | null; authStateReady: () => Promise<void> } = { currentUser: null, authStateReady: async () => {} };
let signUps = 0;

mock.module('firebase/app', { namedExports: { initializeApp: () => ({}), getApps: () => [], getApp: () => ({}) } });
mock.module('firebase/auth', {
  namedExports: {
    getAuth: () => auth,
    signInAnonymously: async () => { auth.currentUser = { uid: `anon-${++signUps}` }; return { user: auth.currentUser }; },
    signOut: async () => {}, onAuthStateChanged: () => () => {}, connectAuthEmulator: () => {},
  },
});
mock.module('firebase/firestore', { namedExports: { getFirestore: () => ({}), connectFirestoreEmulator: () => {} } });
mock.module('firebase/app-check', { namedExports: { initializeAppCheck: () => {}, ReCaptchaEnterpriseProvider: class {} } });
mock.module('firebase/analytics', { namedExports: { initializeAnalytics: () => ({}), isSupported: async () => false, logEvent: () => {} } });
process.env.VITE_FIREBASE_API_KEY = 'test-key';
process.env.VITE_FIREBASE_PROJECT_ID = 'test-project';
const { ensureAnonymousAuth, holdAnonymousSignIn, allowAnonymousSignIn, isAnonymousSignInAllowed } = await import('../lib/firebase.ts');

const reset = () => { auth.currentUser = null; signUps = 0; allowAnonymousSignIn(); };

test('the gate is open by default, so the admin page and everything else behave as before', async () => {
  reset();
  assert.equal(isAnonymousSignInAllowed(), true);
  assert.equal((await ensureAnonymousAuth())?.uid, 'anon-1');
});

test('held: a device with no session gets NO account, from any of the ~20 callers, however many ask', async () => {
  reset(); holdAnonymousSignIn();
  const answers = await Promise.all([ensureAnonymousAuth(), ensureAnonymousAuth(), ensureAnonymousAuth()]);
  assert.deepEqual(answers, [null, null, null]);
  assert.equal(signUps, 0, 'nothing was created');
  assert.equal(auth.currentUser, null);
});

test('held: a session restored from this device is still returned (existing guests and members are unaffected)', async () => {
  reset(); holdAnonymousSignIn();
  auth.currentUser = { uid: 'returning-guest' };
  assert.equal((await ensureAnonymousAuth())?.uid, 'returning-guest');
  assert.equal(signUps, 0);
});

test('once the visitor chooses, the gate opens and exactly one guest account is created', async () => {
  reset(); holdAnonymousSignIn();
  assert.equal(await ensureAnonymousAuth(), null);
  allowAnonymousSignIn();
  const users = await Promise.all([ensureAnonymousAuth(), ensureAnonymousAuth()]);
  assert.deepEqual(users.map((u) => u?.uid), ['anon-1', 'anon-1']);
  assert.equal(signUps, 1);
});
