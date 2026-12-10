import '../../test/dom-setup.ts';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

afterEach(cleanup);

const calls: string[] = [];
mock.module('../lib/firebase.ts', {
  namedExports: { auth: { currentUser: null }, forgetMemberOnThisDevice: () => { calls.push('forget'); }, isFirebaseConfigured: true },
});
let signInResult: { ok: boolean; reason?: string; username?: string } = { ok: false, reason: 'invalid-credential' };
let createResult: { ok: boolean; reason?: string; username?: string } = { ok: true, username: 'moonuser92' };
mock.module('../services/memberAccount.ts', {
  namedExports: {
    signInMember: async () => signInResult,
    createMemberAccount: async (_a: unknown, username: string) => { calls.push(`create:${username}`); return createResult; },
    changeMemberPassword: async () => ({ ok: true, username: 'x' }),
    memberAccountStatus: () => ({ kind: 'guest', username: null }),
    accountProblemText: (reason: string) => (reason === 'invalid-credential' ? 'That username and password didn’t match.' : reason === 'username-taken' ? 'That username is already taken.' : 'Something went wrong.'),
  },
});
const { WelcomeScreen, SignInScreen, AccountChoiceScreen } = await import('./AuthScreens.tsx');

test('Welcome offers exactly Get Started, Sign In and Continue as Guest, and no Google', () => {
  const chosen: string[] = [];
  render(<WelcomeScreen onGetStarted={() => chosen.push('start')} onSignIn={() => chosen.push('signin')} onGuest={() => chosen.push('guest')} />);
  assert.deepEqual(screen.getAllByRole('button').map((b) => b.textContent), ['Get Started', 'Sign In', 'Continue as Guest']);
  fireEvent.click(screen.getByRole('button', { name: 'Get Started' }));
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  fireEvent.click(screen.getByRole('button', { name: 'Continue as Guest' }));
  assert.deepEqual(chosen, ['start', 'signin', 'guest']);
  assert.doesNotMatch(document.body.textContent ?? '', /google/i);
  assert.match(document.body.textContent ?? '', /may not be available on another device/i, 'guest honesty, without calling it lesser');
});

test('Sign in: username and password, a generic error, Continue as Guest, and no Google', async () => {
  const back: string[] = [];
  render(<SignInScreen onBack={() => back.push('back')} onGuest={() => back.push('guest')} onSignedIn={() => back.push('in')} />);
  assert.ok(screen.getByLabelText('Username or email'));
  assert.equal((screen.getByLabelText('Password') as HTMLInputElement).type, 'password');
  assert.doesNotMatch(document.body.textContent ?? '', /google/i);
  fireEvent.change(screen.getByLabelText('Username or email'), { target: { value: 'moonuser92' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'nope' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /username and password didn.t match/i));
  assert.deepEqual(back, [], 'a failed sign in goes nowhere');
  signInResult = { ok: true, username: 'moonuser92' };
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  await waitFor(() => assert.deepEqual(back, ['in']));
  assert.ok(calls.includes('forget'), 'the device forgets the previous profile so the account loads its own');
  fireEvent.click(screen.getByRole('button', { name: 'Continue as Guest' }));
  assert.equal(back.at(-1), 'guest');
});

test('Account choice: Create an account / Continue as Guest with the agreed words; guest is neutral, not an error', () => {
  const done: string[] = [];
  render(<AccountChoiceScreen pseudonym="Moonflower" onDone={() => done.push('done')} />);
  const text = document.body.textContent ?? '';
  assert.match(text, /Create an account/);
  assert.match(text, /Save your profile and access it from other devices\./);
  assert.match(text, /Continue as Guest/);
  assert.match(text, /Use QUEERSPACE without creating a login\./);
  assert.equal(screen.queryByRole('alert'), null, 'no warning styling for the guest choice');
  fireEvent.click(screen.getByRole('button', { name: /Continue as Guest/ }));
  assert.deepEqual(done, ['done']);
});

test('Create account: says the username is permanent, shows no edit later, separates it from the pseudonym, states there is no reset', async () => {
  const done: string[] = [];
  render(<AccountChoiceScreen pseudonym="Moonflower" onDone={() => done.push('done')} />);
  fireEvent.click(screen.getByRole('button', { name: /Create an account/ }));
  const text = document.body.textContent ?? '';
  assert.match(text, /Your username is permanent and cannot be changed/);
  assert.match(text, /other members see your pseudonym/i);
  assert.match(text, /Moonflower/);
  assert.match(text, /there is currently no password-reset method/);
  assert.ok(screen.getByLabelText('Permanent username'));
  assert.ok(screen.getByLabelText('Password'));
  assert.ok(screen.getByLabelText('Confirm password'));
  assert.doesNotMatch(text, /queerspace\.invalid|google/i);
  fireEvent.change(screen.getByLabelText('Permanent username'), { target: { value: 'moonuser92' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse battery' } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'correct horse battery' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  await waitFor(() => assert.match(document.body.textContent ?? '', /Your account is ready/));
  assert.ok(calls.includes('create:moonuser92'));
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  assert.deepEqual(done, ['done']);
});

test('Create account: a taken username is explained and nothing moves on', async () => {
  createResult = { ok: false, reason: 'username-taken' };
  render(<AccountChoiceScreen pseudonym="Moonflower" onDone={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: /Create an account/ }));
  fireEvent.change(screen.getByLabelText('Permanent username'), { target: { value: 'moonuser92' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse battery' } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'correct horse battery' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /already taken/));
  assert.doesNotMatch(document.body.textContent ?? '', /Your account is ready/);
});
