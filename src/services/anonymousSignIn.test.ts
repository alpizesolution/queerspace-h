// A first visit has several parts of the app asking to be signed in at once. They must share one anonymous account.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const auth: { currentUser: { uid: string } | null; authStateReady: () => Promise<void> } = {
  currentUser: null,
  authStateReady: async () => {},
};
let signUps = 0;
let failNext = false;

mock.module('firebase/app', { namedExports: { initializeApp: () => ({}), getApps: () => [], getApp: () => ({}) } });
mock.module('firebase/auth', {
  namedExports: {
    getAuth: () => auth,
    // Like the real SDK, a request that starts while nobody is signed in creates a new account.
    signInAnonymously: async () => {
      const uid = `anon-${++signUps}`;
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (failNext) {
        failNext = false;
        throw new Error('network');
      }
      auth.currentUser = { uid };
      return { user: auth.currentUser };
    },
    signOut: async () => {},
    onAuthStateChanged: () => () => {},
    connectAuthEmulator: () => {},
  },
});
mock.module('firebase/firestore', { namedExports: { getFirestore: () => ({}), connectFirestoreEmulator: () => {} } });
mock.module('firebase/app-check', { namedExports: { initializeAppCheck: () => {}, ReCaptchaEnterpriseProvider: class {} } });
mock.module('firebase/analytics', { namedExports: { initializeAnalytics: () => ({}), isSupported: async () => false, logEvent: () => {} } });

process.env.VITE_FIREBASE_API_KEY = 'test-key';
process.env.VITE_FIREBASE_PROJECT_ID = 'test-project';
const { ensureAnonymousAuth } = await import('../lib/firebase.ts');

const reset = () => {
  auth.currentUser = null;
  signUps = 0;
  failNext = false;
};

test('callers that arrive together create one account and all receive it', async () => {
  reset();
  const users = await Promise.all([ensureAnonymousAuth(), ensureAnonymousAuth(), ensureAnonymousAuth()]);
  assert.equal(signUps, 1);
  assert.deepEqual(users.map((u) => u?.uid), ['anon-1', 'anon-1', 'anon-1']);
});

test('someone already signed in is not signed in again', async () => {
  reset();
  auth.currentUser = { uid: 'returning' };
  assert.equal((await ensureAnonymousAuth())?.uid, 'returning');
  assert.equal(signUps, 0);
});

test('a failed attempt is shared, then the next call tries again', async () => {
  reset();
  failNext = true;
  const failed = await Promise.all([ensureAnonymousAuth(), ensureAnonymousAuth()]);
  assert.deepEqual(failed, [null, null]);
  assert.equal(signUps, 1);
  assert.equal((await ensureAnonymousAuth())?.uid, 'anon-2');
});

test('after signing out, a new account can be created', async () => {
  reset();
  await ensureAnonymousAuth();
  auth.currentUser = null;
  assert.equal((await ensureAnonymousAuth())?.uid, 'anon-2');
});
