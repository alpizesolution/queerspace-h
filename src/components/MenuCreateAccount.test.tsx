// The guest-only "Create Username & Password" row in the main menu.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement, MutationObserver: dom.window.MutationObserver, getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });

const auth: { currentUser: unknown } = { currentUser: null };
mock.module('../lib/firebase.ts', { namedExports: { auth, db: null, isFirebaseConfigured: false, signOutMember: async () => {}, forgetMemberOnThisDevice: () => {} } });

const { render, screen, cleanup, fireEvent } = await import('@testing-library/react');
const { MenuDrawer } = await import('./MenuDrawer.tsx');
test.afterEach(() => cleanup());

const open = (user: unknown) => {
  auth.currentUser = user;
  const calls: string[] = [];
  const noop = () => {};
  render(<MenuDrawer onClose={() => calls.push('close')} onCreateAccount={() => calls.push('create')} onOpenInfo={noop} onOpenSupport={noop} onOpenAbout={noop} onOpenProfile={noop} onOpenSettings={noop} onOpenWhatsNew={noop} isSoundMuted onToggleSound={noop} showAdmin={false} />);
  return calls;
};
const guest = { uid: 'g', isAnonymous: true, providerData: [] };
const withProvider = (providerId: string, email: string) => ({ uid: 'u', isAnonymous: false, providerData: [{ providerId, email }] });

test('a guest sees the row, and it opens account creation', () => {
  const calls = open(guest);
  const row = screen.getByTestId('menu-create-account');
  assert.match(row.textContent ?? '', /Create Username & Password/);
  fireEvent.click(row);
  assert.deepEqual(calls.sort(), ['close', 'create']);
});

for (const [label, user] of [
  ['a username member', withProvider('password', 'moonuser92@u.queerspace.invalid')],
  ['a legacy email member', withProvider('password', 'someone@example.test')],
  ['a Google or admin session', withProvider('google.com', 'someone@example.test')],
  ['no session', null],
] as const) {
  test(`${label} does not see it`, () => {
    open(user);
    assert.equal(screen.queryByTestId('menu-create-account'), null);
  });
}

test('the guest sign-out warning points at the row that exists', () => {
  open(guest);
  fireEvent.click(screen.getByTestId('menu-signout'));
  const warning = screen.getByRole('alertdialog').textContent ?? '';
  assert.match(warning, /choose Create Username & Password at the top of this menu/);
  assert.equal(/in Settings/.test(warning), false);
});
