import '../../test/dom-setup.ts';
import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

/**
 * A Purity Test score is kept on the device. It must never be offered to a different account than the one that made it. These use the
 * real test page, the real sign-in form and the real "forget the previous member" step; only the Firebase session is a stand-in.
 */
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: window.localStorage });

let uid: string | null = null;
const auth = { get currentUser() { return uid ? { uid } : null; } };
const firebaseLib = await import('../lib/firebase.ts');
mock.module('../lib/firebase.ts', { namedExports: { ...firebaseLib, auth } });
const memberAccount = await import('../services/memberAccount.ts');
mock.module('../services/memberAccount.ts', {
  namedExports: { ...memberAccount, signInMember: async () => { uid = 'member-uid'; return { ok: true, username: 'moonuser92' }; } },
});

const { default: PurityTestPage } = await import('./PurityTestPage.tsx');
const { SignInForm } = await import('./AccountForms.tsx');
const { loadPurityResult, PURITY_RESULT_KEY } = await import('../utils/purityResult.ts');

beforeEach(() => { window.localStorage.clear(); uid = 'guest-uid'; });
afterEach(cleanup);

const takeTest = () => {
  render(<PurityTestPage />);
  fireEvent.click(screen.getByRole('button', { name: 'Calculate My Score' }));
  cleanup();
};
const signIn = async () => {
  let done = false;
  render(<SignInForm onSignedIn={() => { done = true; }} />);
  fireEvent.change(screen.getByLabelText('Username or email'), { target: { value: 'moonuser92' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse battery' } });
  await act(async () => { fireEvent.submit(screen.getByTestId('sign-in-form')); });
  assert.equal(done, true);
  cleanup();
};
/** The test as a conversation opens it: with the saved result, and a button to send it. */
const offeredToSend = () => {
  render(<PurityTestPage initialResult={loadPurityResult()} onComplete={() => {}} sendLabel="Send Score to Luna" />);
  const offered = Boolean(screen.queryByRole('button', { name: 'Send Score to Luna' }));
  cleanup();
  return offered;
};

test('guest takes the test, signs in to a different account: the guest score is gone and is not offered to send', async () => {
  takeTest();
  assert.equal(offeredToSend(), true, 'the guest can send their own score');
  await signIn();
  assert.equal(window.localStorage.getItem(PURITY_RESULT_KEY), null);
  assert.equal(loadPurityResult(), null);
  assert.equal(offeredToSend(), false);
});

test('a score made before any session (the public page) is cleared by signing in to an account', async () => {
  uid = null;
  takeTest();
  await signIn();
  assert.equal(offeredToSend(), false);
});

test('the identity changing any other way (a replaced guest session, an administrator sign-in) does not hand the score over', () => {
  takeTest();
  uid = 'someone-else';
  assert.equal(offeredToSend(), false);
  assert.equal(window.localStorage.getItem(PURITY_RESULT_KEY), null, 'and it is removed');
});

test('the same identity keeps its score: later visits, a guest who creates an account (same uid), and a session still being restored', () => {
  takeTest();
  assert.equal(offeredToSend(), true);
  uid = null; // not restored yet: nothing is offered, and nothing is deleted
  assert.equal(loadPurityResult(), null);
  uid = 'guest-uid';
  assert.equal(offeredToSend(), true);
  assert.deepEqual(Object.keys(loadPurityResult()!).sort(), ['description', 'percentage', 'rank', 'score'], 'the account id is never part of what gets sent');
});

test('a score already saved on a device before this change (no owner) is still offered to the person using it', () => {
  window.localStorage.setItem(PURITY_RESULT_KEY, JSON.stringify({ score: 80, percentage: 81, rank: 'Soft Stargazer', description: 'x' }));
  assert.equal(offeredToSend(), true);
});
