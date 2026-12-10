import '../../test/dom-setup.ts';
import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

/**
 * Regression: a member signing in on a new device has nothing saved on it. While their cloud profile was still loading (or after the read
 * failed) the app showed an editable birthday form over a made-up profile, and submitting it replaced the real profile, pseudonym and
 * blocked list. These render the real App against a cloud whose reads can be delayed or broken, and record every write.
 */

for (const [key, value] of Object.entries({
  localStorage: window.localStorage,
  sessionStorage: window.sessionStorage,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  fetch: async () => new Response('{}', { status: 503 }),
})) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  Object.defineProperty(window, key, { value, configurable: true, writable: true });
}

const firestore = await import('firebase/firestore');
const { Timestamp } = firestore;

const UID = 'member-uid';
const PUBLIC = `users/${UID}/public/profile`;
const PRIVATE = `users/${UID}/private/settings`;
const existingMember = (): Record<string, Record<string, unknown>> => ({
  [PUBLIC]: { displayName: 'Moonflower', pronouns: 'she/her', intention: 'open', region: 'Anywhere / Worldwide', topics: ['books'], aboutMe: 'Hello', profileComplete: true, createdAt: Timestamp.fromDate(new Date('2026-01-01')) },
  [PRIVATE]: { birthDate: Timestamp.fromDate(new Date('1995-05-05T00:00:00.000Z')), blockedPartnerIds: ['blocked-1', 'blocked-2'] },
});

let store = existingMember();
let writes: string[] = [];
let reservations: string[] = [];
let readProfile: () => Promise<void> = async () => {};
let fromCache = false;
let session: { uid: string; isAnonymous: boolean; providerData: unknown[]; getIdToken: () => Promise<string> } | null = null;
const auth = { get currentUser() { return session; }, authStateReady: async () => {} };

const snapshot = (path: string) => ({
  exists: () => path in store,
  data: () => store[path],
  metadata: { fromCache },
});

const stubs: Record<string, unknown> = {};
for (const [name, value] of Object.entries(firestore)) {
  // Classes (Timestamp and friends) stay real; every function becomes a harmless stub so nothing reaches a server.
  stubs[name] = typeof value === 'function' && /^[a-z]/.test(name) ? () => ({}) : value;
}
mock.module('firebase/firestore', {
  namedExports: {
    ...stubs,
    doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
    getDoc: async (ref: { path?: string }) => {
      if (ref.path === PUBLIC || ref.path === PRIVATE) await readProfile();
      return snapshot(ref.path ?? '');
    },
    getDocs: async () => ({ docs: [], empty: true, size: 0, forEach() {}, docChanges: () => [] }),
    setDoc: async (ref: { path: string }, data: Record<string, unknown>) => { writes.push(ref.path); store[ref.path] = { ...store[ref.path], ...data }; },
    onSnapshot: () => () => {},
    runTransaction: async () => null,
  },
});

const firebaseLib = await import('../lib/firebase.ts');
mock.module('../lib/firebase.ts', {
  namedExports: {
    ...firebaseLib,
    app: null,
    db: {},
    auth,
    isFirebaseConfigured: true,
    ensureAnonymousAuth: async () => session,
    subscribeAuthState: (callback: (user: unknown) => void) => { callback(session); return () => {}; },
  },
});
const pseudonyms = await import('../services/pseudonymService.ts');
mock.module('../services/pseudonymService.ts', {
  namedExports: {
    ...pseudonyms,
    reservePseudonym: async (name: string) => { reservations.push(name); return { status: 'reserved', name }; },
  },
});

const { default: App } = await import('../App.tsx');

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
const asksForBirthdayOrProfile = () => Boolean(document.querySelector('#qs-birth-date')) || /Start by entering your birthday/.test(document.body.textContent ?? '');
/** Does what a member would do if the app offered the form: the old code overwrote the account from here. */
const submitBirthdayIfOffered = async () => {
  const input = document.querySelector<HTMLInputElement>('#qs-birth-date');
  if (!input) return;
  fireEvent.change(input, { target: { value: '2000-01-01' } });
  fireEvent.submit(input.closest('form') as HTMLFormElement);
  await settle();
};
const accountWrites = () => writes.filter((path) => path.startsWith('users/'));
const untouched = () => {
  assert.deepEqual(accountWrites(), [], 'nothing is written to the account');
  assert.deepEqual(reservations, [], 'no pseudonym is reserved (that would release the member’s real one)');
  const account = Object.fromEntries(Object.entries(store).filter(([path]) => path.startsWith('users/')));
  assert.deepEqual(account, existingMember(), 'profile, pseudonym, birthday and blocked list are exactly as before');
};

beforeEach(() => {
  window.localStorage.clear();
  store = existingMember();
  writes = [];
  reservations = [];
  fromCache = false;
  readProfile = async () => {};
  session = { uid: UID, isAnonymous: false, providerData: [], getIdToken: async () => 'token' };
});
afterEach(cleanup);

test('a slow profile read on a new device shows only a loading state, then the member’s own profile', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  readProfile = () => gate;
  render(<App />);
  await settle();
  await submitBirthdayIfOffered();
  untouched();
  assert.match(screen.getByTestId('profile-setup-wait').textContent ?? '', /Getting your space ready/);
  assert.equal(asksForBirthdayOrProfile(), false, 'no birthday or profile form while the account is unknown');
  untouched();

  await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 30)); });
  assert.equal(screen.queryByTestId('profile-setup-wait'), null);
  assert.equal(asksForBirthdayOrProfile(), false, 'an existing member is not asked again');
  const saved = JSON.parse(window.localStorage.getItem('queerspace_user_prefs') ?? '{}');
  assert.equal(saved.displayName, 'Moonflower');
  assert.equal(saved.birthDate, '1995-05-05');
  untouched();
});

test('a failed profile read shows retry, never profile creation, and writes nothing', async () => {
  readProfile = async () => { throw new Error('unavailable'); };
  render(<App />);
  await settle();
  await submitBirthdayIfOffered();
  untouched();
  const wait = screen.getByTestId('profile-setup-wait');
  assert.match(wait.textContent ?? '', /We couldn’t reach your account/);
  assert.ok(screen.getByRole('button', { name: /Try again/ }));
  assert.equal(asksForBirthdayOrProfile(), false);
  untouched();
});

test('"not found" answered only from an offline cache is not proof there is no profile', async () => {
  const real = store;
  store = {};
  fromCache = true;
  render(<App />);
  await settle();
  assert.match(screen.getByTestId('profile-setup-wait').textContent ?? '', /We couldn’t reach your account/);
  assert.equal(asksForBirthdayOrProfile(), false);
  store = real;
  untouched();
});

test('no cloud session at all is also uncertain, not "new member"', async () => {
  session = null;
  render(<App />);
  await settle();
  assert.match(screen.getByTestId('profile-setup-wait').textContent ?? '', /We couldn’t reach your account/);
  assert.equal(asksForBirthdayOrProfile(), false);
  untouched();
});

test('a device that already holds the profile still opens when the read fails, but cannot write over the account', async () => {
  window.localStorage.setItem('queerspace_user_prefs', JSON.stringify({ displayName: 'Old Name', pronouns: 'she/her', intention: 'open', topics: [], region: 'Anywhere / Worldwide', birthDate: '1995-05-05', profileComplete: true }));
  readProfile = async () => { throw new Error('unavailable'); };
  render(<App />);
  await settle();
  assert.equal(screen.queryByTestId('profile-setup-wait'), null, 'a returning member is not locked out');
  untouched();

  // Starting a match saves the filters: with the account unread that stays on this device.
  fireEvent.click(screen.getByRole('button', { name: /^Find Your Star/ }));
  await settle();
  fireEvent.click(screen.getByRole('button', { name: 'Start chatting' }));
  await settle();
  assert.match(document.body.textContent ?? '', /haven’t been able to load your account/, 'the member is told it was not saved to the account');
  untouched();
});

test('a confirmed new account (read succeeded, nothing there) still gets the normal first-time steps', async () => {
  store = {};
  render(<App />);
  await settle();
  assert.equal(screen.queryByTestId('profile-setup-wait'), null);
  assert.equal(asksForBirthdayOrProfile(), true);
  assert.deepEqual(accountWrites(), []);
});

test('saving can never turn a completed cloud profile back into an unfinished one', async () => {
  const { saveAnonymousProfile } = await import('../services/profilePersistence.ts');
  const result = await saveAnonymousProfile({ displayName: 'Random Name', pronouns: 'she/her', intention: 'open', topics: [], region: 'Anywhere / Worldwide' }, [], true, { withBirthDate: true });
  assert.equal(result.savedToCloud, false);
  assert.deepEqual(accountWrites(), []);
  assert.deepEqual(store, existingMember());
});
