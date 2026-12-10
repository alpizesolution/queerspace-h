import '../../test/dom-setup.ts';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

afterEach(cleanup);

let status: { kind: 'guest' | 'member' | 'legacy' | 'other' | 'none'; username: string | null } = { kind: 'guest', username: null };
mock.module('../lib/firebase.ts', { namedExports: { auth: { currentUser: { uid: 'u', email: 'moonuser92@u.queerspace.invalid' } }, forgetMemberOnThisDevice: () => {} } });
mock.module('../services/memberAccount.ts', {
  namedExports: {
    memberAccountStatus: () => status,
    createMemberAccount: async () => ({ ok: true, username: 'moonuser92' }),
    signInMember: async () => ({ ok: false, reason: 'invalid-credential' }),
    changeMemberPassword: async () => ({ ok: true, username: 'moonuser92' }),
    accountProblemText: () => 'x',
  },
});
const { AccountSecurity } = await import('./AccountSecurity.tsx');

test('a guest sees the Guest Account card with the agreed words, and the two actions', () => {
  status = { kind: 'guest', username: null };
  render(<AccountSecurity pseudonym="Moonflower" />);
  const text = screen.getByTestId('account-security').textContent ?? '';
  assert.match(text, /Guest Account/);
  assert.match(text, /You’re currently using QUEERSPACE as a guest\. Create an account to access your profile from another device\./);
  assert.ok(screen.getByRole('button', { name: 'Create Username & Password' }));
  assert.ok(screen.getByRole('button', { name: /Sign in to a different account/ }));
  assert.equal(screen.queryByTestId('account-username'), null);
});

test('Create account from Settings opens the form for THIS profile (no second profile is offered or created)', () => {
  status = { kind: 'guest', username: null };
  render(<AccountSecurity pseudonym="Moonflower" />);
  fireEvent.click(screen.getByRole('button', { name: 'Create Username & Password' }));
  assert.match(document.body.textContent ?? '', /saves the profile you already have to your account\. Nothing is copied or duplicated/);
  assert.ok(screen.getByLabelText('Permanent username'));
  assert.doesNotMatch(document.body.textContent ?? '', /birthday|pseudonym field|display name/i, 'the profile is not asked for again');
});

test('switching accounts from a guest session explains the guest profile is not saved, offers to create an account first, and never merges', () => {
  status = { kind: 'guest', username: null };
  render(<AccountSecurity pseudonym="Moonflower" />);
  fireEvent.click(screen.getByRole('button', { name: /Sign in to a different account/ }));
  const text = screen.getByTestId('switch-account-confirm').textContent ?? '';
  assert.match(text, /switches this device to that account/);
  assert.match(text, /Moonflower/);
  assert.match(text, /can’t be brought back/);
  assert.match(text, /Nothing is merged/);
  assert.ok(screen.getByRole('button', { name: 'Create an account instead' }));
  assert.equal(screen.queryByLabelText('Username or email'), null, 'no sign-in form until they confirm');
  fireEvent.click(screen.getByRole('button', { name: 'Switch anyway' }));
  assert.ok(screen.getByLabelText('Username or email'));
  assert.doesNotMatch(document.body.textContent ?? '', /google/i);
});

test('a member sees their permanent username as plain text (no field to edit it), never the internal address, and can change the password', () => {
  status = { kind: 'member', username: 'moonuser92' };
  render(<AccountSecurity pseudonym="Moonflower" />);
  assert.equal(screen.getByTestId('account-username').textContent, 'moonuser92');
  assert.equal(screen.getByTestId('account-username').tagName, 'SPAN');
  assert.equal(document.querySelectorAll('input').length, 0, 'no input at all until the password form is opened');
  assert.doesNotMatch(document.body.textContent ?? '', /queerspace\.invalid|@/);
  assert.match(document.body.textContent ?? '', /permanent/);
  assert.match(document.body.textContent ?? '', /Moonflower/, 'the pseudonym is shown as the public name');
  assert.equal(screen.queryByRole('button', { name: 'Create Username & Password' }), null);
  fireEvent.click(screen.getByRole('button', { name: /Change password/ }));
  const labels = Array.from(document.querySelectorAll('label')).map((l) => l.textContent);
  assert.deepEqual(labels, ['Current password', 'New password', 'Confirm new password'], 'the password form has no username field');
});

test('an administrator\'s Google session (or anything that is not a member account) gets no member account screen at all', () => {
  status = { kind: 'other', username: null };
  render(<AccountSecurity pseudonym="Admin" />);
  assert.equal(screen.queryByTestId('account-security'), null);
});

test('a legacy email member sees "Saved with email" (no address), can change the password, and is not offered an account or username', () => {
  status = { kind: 'legacy', username: null };
  render(<AccountSecurity pseudonym="Moonflower" />);
  const text = screen.getByTestId('account-security').textContent ?? '';
  assert.match(text, /Saved with email/);
  assert.doesNotMatch(text, /@|guest/i);
  assert.equal(screen.queryByRole('button', { name: 'Create Username & Password' }), null);
  assert.equal(screen.queryByTestId('account-username'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
  assert.ok(screen.getByLabelText('Current password'));
});
