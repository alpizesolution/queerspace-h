// Each screen is recorded once, by the app: Analytics must not add its own page view, and only campaign tags may be
// taken from the address.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

let options: unknown;
const events: { name: string; params: { page_title: string; page_location: string } }[] = [];

mock.module('firebase/app', { namedExports: { initializeApp: () => ({}), getApps: () => [], getApp: () => ({}) } });
mock.module('firebase/auth', {
  namedExports: { getAuth: () => ({}), signInAnonymously: async () => {}, signOut: async () => {}, onAuthStateChanged: () => () => {}, connectAuthEmulator: () => {} },
});
mock.module('firebase/firestore', { namedExports: { getFirestore: () => ({}), connectFirestoreEmulator: () => {} } });
mock.module('firebase/app-check', { namedExports: { initializeAppCheck: () => {}, ReCaptchaEnterpriseProvider: class {} } });
mock.module('firebase/analytics', {
  namedExports: {
    initializeAnalytics: (_app: unknown, given: unknown) => {
      options = given;
      return {};
    },
    isSupported: async () => true,
    logEvent: (_analytics: unknown, name: string, params: (typeof events)[number]['params']) => events.push({ name, params }),
  },
});

const location = { origin: 'https://example.test', pathname: '/', search: '?post=abcdefgh12345678&utm_source=ig&utm_campaign=pride+week&ref=x' };
Object.assign(globalThis, { window: { location } });
process.env.VITE_FIREBASE_API_KEY = 'test-key';
process.env.VITE_FIREBASE_PROJECT_ID = 'test-project';
process.env.VITE_FIREBASE_MEASUREMENT_ID = 'G-TEST';
const { logScreenView } = await import('../lib/firebase.ts');

test('automatic page views are off, and the app records each screen exactly once', async () => {
  location.search = ''; // the app tidies the address after reading a shared link
  logScreenView('home');
  logScreenView('community');
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(options, { config: { send_page_view: false } });
  assert.deepEqual(events.map((e) => [e.name, e.params.page_title]), [['page_view', 'home'], ['page_view', 'community']]);
  // Campaign tags go with the first view only; the shared post and other parameters are never sent.
  assert.equal(events[0].params.page_location, 'https://example.test/?utm_source=ig&utm_campaign=pride+week#home');
  assert.equal(events[1].params.page_location, 'https://example.test/#community');
});
