import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accountProblemText, changeMemberPassword, createMemberAccount, failureFor, memberAccountStatus, requestDurableStorage, settlePendingUsername, signInMember,
  type AccountDeps,
} from './memberAccount.ts';

type FakeUser = { uid: string; isAnonymous: boolean; providerData: { providerId: string; email: string | null }[]; email?: string | null; reload: () => Promise<void> };
const guest = (uid = 'guest-uid-1'): FakeUser => ({ uid, isAnonymous: true, providerData: [], reload: async () => {} });
const authOf = (user: FakeUser | null) => ({ currentUser: user } as never);
const linked = (user: FakeUser, email: string) => { user.isAnonymous = false; user.providerData = [{ providerId: 'password', email }]; };
const memStore = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
/** The fields of a real EmailAuthCredential, as the SDK itself serialises them. */
const cred = (c: unknown) => JSON.parse(JSON.stringify(c)) as { email: string; password: string };
const reply = (status: number, body: unknown = {}) => ({ status, json: async () => body });

/** A fake API that records calls and answers reserve/settle as scripted. */
function api(reserve: ReturnType<typeof reply>, settle = reply(200, { status: 'none' })) {
  const calls: string[] = [];
  return { calls, post: async (body: Record<string, unknown>) => { calls.push(String(body.action)); return body.action === 'reserve' ? reserve : settle; } };
}

test('status: guest, member (username), legacy (real email), other (Google), none', () => {
  assert.deepEqual(memberAccountStatus(null), { kind: 'none', username: null });
  assert.deepEqual(memberAccountStatus({ isAnonymous: true, providerData: [] } as never), { kind: 'guest', username: null });
  assert.deepEqual(memberAccountStatus({ isAnonymous: false, providerData: [{ providerId: 'password', email: 'moonuser92@u.queerspace.invalid' }] } as never), { kind: 'member', username: 'moonuser92' });
  assert.equal(memberAccountStatus({ isAnonymous: false, providerData: [{ providerId: 'google.com', email: 'admin@example.com' }] } as never).kind, 'other', 'an administrator\'s Google session is not a member account');
  assert.deepEqual(memberAccountStatus({ isAnonymous: false, providerData: [{ providerId: 'password', email: 'real@example.test' }] } as never), { kind: 'legacy', username: null }, 'the address is never returned');
  assert.equal(memberAccountStatus({ isAnonymous: false, providerData: [{ providerId: 'password', email: 'real@example.test' }, { providerId: 'google.com', email: 'real@example.test' }] } as never).kind, 'other');
});

test('creating an account: reserve, then link the guest (same user object, same uid), then settle', async () => {
  const user = guest('uid-A');
  const server = api(reply(200, { username: 'moonuser92' }));
  let linkedTo = '';
  const deps: AccountDeps = {
    post: server.post, storage: memStore(),
    link: (async (u: FakeUser, credential: unknown) => { linkedTo = u.uid; linked(u, cred(credential).email); return { user: u }; }) as never,
  };
  const outcome = await createMemberAccount(authOf(user), 'MoonUser92', 'correct horse battery', 'correct horse battery', deps);
  assert.deepEqual(outcome, { ok: true, username: 'moonuser92' });
  assert.equal(linkedTo, 'uid-A', 'the login was linked to the existing guest account');
  assert.equal(user.uid, 'uid-A', 'the uid did not change');
  assert.deepEqual(server.calls, ['reserve', 'settle']);
  assert.deepEqual(memberAccountStatus(user as never), { kind: 'member', username: 'moonuser92' });
});

test('the address Firebase receives is the internal one, and no message or result ever contains it', async () => {
  const user = guest();
  let sentEmail = '';
  const deps: AccountDeps = { post: api(reply(200)).post, storage: memStore(), link: (async (u: FakeUser, c: unknown) => { sentEmail = cred(c).email; linked(u, sentEmail); return { user: u }; }) as never };
  const outcome = await createMemberAccount(authOf(user), 'moonuser92', 'correct horse battery', 'correct horse battery', deps);
  assert.equal(sentEmail, 'moonuser92@u.queerspace.invalid');
  assert.doesNotMatch(JSON.stringify(outcome), /queerspace\.invalid|@/);
  for (const reason of ['invalid-username', 'reserved-username', 'username-taken', 'username-busy', 'weak-password', 'password-mismatch', 'not-guest', 'not-signed-in', 'invalid-credential', 'too-many-requests', 'requires-recent-login', 'unconfirmed', 'unavailable', 'failed'] as const) {
    assert.doesNotMatch(accountProblemText(reason), /queerspace\.invalid|@/i, reason);
    if (reason !== 'invalid-credential') assert.doesNotMatch(accountProblemText(reason), /email/i, reason);
  }
});

test('a bad username, reserved word, weak password or mismatch is refused before anything is sent', async () => {
  const user = guest();
  const server = api(reply(200));
  const deps: AccountDeps = { post: server.post, storage: memStore(), link: (async () => { throw new Error('must not link'); }) as never };
  assert.deepEqual(await createMemberAccount(authOf(user), 'no', 'correct horse battery', 'correct horse battery', deps), { ok: false, reason: 'invalid-username' });
  assert.deepEqual(await createMemberAccount(authOf(user), 'admin', 'correct horse battery', 'correct horse battery', deps), { ok: false, reason: 'reserved-username' });
  assert.deepEqual(await createMemberAccount(authOf(user), 'moonuser92', 'short', 'short', deps), { ok: false, reason: 'weak-password' });
  assert.deepEqual(await createMemberAccount(authOf(user), 'moonuser92', 'correct horse battery', 'correct horse batter', deps), { ok: false, reason: 'password-mismatch' });
  assert.deepEqual(server.calls, [], 'nothing reached the server');
});

test('only a guest can create an account, and nobody signed in cannot', async () => {
  const member = guest(); linked(member, 'moonuser92@u.queerspace.invalid');
  const deps: AccountDeps = { post: api(reply(200)).post, storage: memStore() };
  assert.deepEqual(await createMemberAccount(authOf(member), 'other_name', 'correct horse battery', 'correct horse battery', deps), { ok: false, reason: 'not-guest' });
  assert.deepEqual(await createMemberAccount(authOf(null), 'other_name', 'correct horse battery', 'correct horse battery', deps), { ok: false, reason: 'not-signed-in' });
  const google = guest(); google.isAnonymous = false; google.providerData = [{ providerId: 'google.com', email: 'a@b.c' }];
  assert.deepEqual(await createMemberAccount(authOf(google), 'other_name', 'correct horse battery', 'correct horse battery', deps), { ok: false, reason: 'not-guest' }, 'an administrator session is not upgraded');
});

test('server refusals: taken, busy, reserved, unreachable. Nothing is linked and nothing is left behind', async () => {
  for (const [status, error, reason] of [[409, 'username_taken', 'username-taken'], [409, 'username_busy', 'username-busy'], [400, 'reserved_username', 'reserved-username'], [500, 'internal_error', 'unavailable']] as const) {
    const user = guest(); const store = memStore();
    const out = await createMemberAccount(authOf(user), 'moonuser92', 'correct horse battery', 'correct horse battery', { post: api(reply(status, { error })).post, storage: store, link: (async () => { throw new Error('must not link'); }) as never });
    assert.deepEqual(out, { ok: false, reason }, error);
    assert.equal(store.m.size, 0, 'no reminder for a reservation that never happened');
  }
  const offline = await createMemberAccount(authOf(guest()), 'moonuser92', 'correct horse battery', 'correct horse battery', { post: async () => { throw new Error('offline'); }, storage: memStore() });
  assert.deepEqual(offline, { ok: false, reason: 'unavailable' });
});

test('if Firebase refuses the link, the reservation is released (settled) and the person is told why', async () => {
  const cases: [string, string][] = [['auth/email-already-in-use', 'username-taken'], ['auth/weak-password', 'weak-password'], ['auth/password-does-not-meet-requirements', 'weak-password'], ['auth/something-else', 'failed']];
  for (const [code, reason] of cases) {
    const server = api(reply(200));
    const out = await createMemberAccount(authOf(guest()), 'moonuser92', 'correct horse battery', 'correct horse battery', { post: server.post, storage: memStore(), link: (async () => { throw Object.assign(new Error(code), { code }); }) as never });
    assert.deepEqual(out, { ok: false, reason }, code);
    assert.deepEqual(server.calls, ['reserve', 'settle'], `${code}: the claim is released`);
  }
});

test('the connection drops after the link succeeded: the account is still created, and the name is confirmed, not given away', async () => {
  const user = guest('uid-lost-reply');
  user.reload = async () => { linked(user, 'moonuser92@u.queerspace.invalid'); }; // Firebase really did link it
  const server = api(reply(200));
  const out = await createMemberAccount(authOf(user), 'moonuser92', 'correct horse battery', 'correct horse battery', {
    post: server.post, storage: memStore(), link: (async () => { throw Object.assign(new Error('network'), { code: 'auth/network-request-failed' }); }) as never,
  });
  assert.deepEqual(out, { ok: true, username: 'moonuser92' });
  assert.deepEqual(server.calls, ['reserve', 'settle'], 'settle asks the server to confirm the claim as active');
});

test('the connection drops and the link did NOT happen: the claim is released', async () => {
  const server = api(reply(200));
  const out = await createMemberAccount(authOf(guest()), 'moonuser92', 'correct horse battery', 'correct horse battery', {
    post: server.post, storage: memStore(), link: (async () => { throw Object.assign(new Error('network'), { code: 'auth/network-request-failed' }); }) as never,
  });
  assert.deepEqual(out, { ok: false, reason: 'unavailable' });
  assert.deepEqual(server.calls, ['reserve', 'settle']);
});

test('a timeout and an unreachable user record leave a reminder, and the next start settles it', async () => {
  const user = guest(); user.reload = async () => { throw new Error('offline'); };
  const store = memStore();
  let settles = 0; let online = false;
  const post = async (body: Record<string, unknown>) => {
    if (body.action === 'reserve') return reply(200);
    if (!online) throw new Error('offline');
    settles++; return reply(200, { status: 'active' });
  };
  const out = await createMemberAccount(authOf(user), 'moonuser92', 'correct horse battery', 'correct horse battery', {
    post, storage: store, linkTimeoutMs: 10, link: (() => new Promise(() => {})) as never,
  });
  assert.deepEqual(out, { ok: false, reason: 'unconfirmed' });
  assert.equal(store.getItem('queerspace_username_settle'), 'moonuser92', 'a reminder stays');
  online = true;
  await settlePendingUsername(authOf(user), { post, storage: store });
  assert.equal(settles, 1, 'the next start settles it');
  assert.equal(store.getItem('queerspace_username_settle'), null, 'and the reminder is cleared');
  await settlePendingUsername(authOf(user), { post, storage: store });
  assert.equal(settles, 1, 'ordinary starts do nothing');
});

test('live updates are paused around the credential change and resumed once, whatever the outcome', async () => {
  const dropped = async () => { throw Object.assign(new Error('network'), { code: 'auth/network-request-failed' }); };
  const cases: { name: string; link: unknown; reload?: () => Promise<void>; expected: string }[] = [
    { name: 'success', link: async (u: FakeUser, c: unknown) => { linked(u, cred(c).email); return { user: u }; }, expected: 'ok' },
    { name: 'refused', link: async () => { throw Object.assign(new Error('taken'), { code: 'auth/email-already-in-use' }); }, expected: 'username-taken' },
    { name: 'connection lost', link: dropped, expected: 'unavailable' },
    { name: 'record unreachable', link: dropped, reload: async () => { throw new Error('offline'); }, expected: 'unconfirmed' },
    { name: 'record never answers', link: dropped, reload: () => new Promise<void>(() => {}), expected: 'unconfirmed' },
  ];
  for (const c of cases) {
    const user = guest(); if (c.reload) user.reload = c.reload;
    const steps: string[] = [];
    const out = await createMemberAccount(authOf(user), 'moonuser92', 'correct horse battery', 'correct horse battery', {
      post: async (body) => { steps.push(String(body.action)); return reply(200); },
      storage: memStore(), reloadTimeoutMs: 10,
      link: (async (...args: [FakeUser, unknown]) => { steps.push('link'); return (c.link as (...a: unknown[]) => unknown)(...args); }) as never,
      listeners: { hold: async () => { steps.push('hold'); }, release: async () => { steps.push('release'); } },
    });
    assert.equal(out.ok ? 'ok' : out.reason, c.expected, c.name);
    assert.deepEqual(steps.slice(0, 3), ['reserve', 'hold', 'link'], `${c.name}: paused before the credential changes`);
    assert.equal(steps.at(-1), 'release', `${c.name}: resumed after everything else`);
    assert.equal(steps.filter((s) => s === 'release').length, 1, c.name);
  }
});

test('a pause or resume that fails never changes the outcome of creating the account', async () => {
  const user = guest();
  const out = await createMemberAccount(authOf(user), 'moonuser92', 'correct horse battery', 'correct horse battery', {
    post: api(reply(200)).post, storage: memStore(),
    link: (async (u: FakeUser, c: unknown) => { linked(u, cred(c).email); return { user: u }; }) as never,
    listeners: { hold: async () => { throw new Error('no database'); }, release: async () => { throw new Error('no database'); } },
  });
  assert.deepEqual(out, { ok: true, username: 'moonuser92' });
});

test('sign in uses the internal address and succeeds only for a member; every wrong answer is the same generic one', async () => {
  let sent = '';
  const member = guest('uid-A'); linked(member, 'moonuser92@u.queerspace.invalid');
  const ok = await signInMember(authOf(null), 'MoonUser92', 'pw-that-is-long', { signIn: (async (_a: unknown, email: string) => { sent = email; return { user: member }; }) as never });
  assert.deepEqual(ok, { ok: true, username: 'moonuser92' });
  assert.equal(sent, 'moonuser92@u.queerspace.invalid');
  for (const code of ['auth/invalid-credential', 'auth/user-not-found', 'auth/wrong-password', 'auth/invalid-email']) {
    const out = await signInMember(authOf(null), 'moonuser92', 'x', { signIn: (async () => { throw Object.assign(new Error(code), { code }); }) as never });
    assert.deepEqual(out, { ok: false, reason: 'invalid-credential' }, `${code} reads the same as a wrong password`);
  }
  assert.deepEqual(await signInMember(authOf(null), 'moonuser92', 'x', { signIn: (async () => { throw Object.assign(new Error('t'), { code: 'auth/too-many-requests' }); }) as never }), { ok: false, reason: 'too-many-requests' });
  assert.deepEqual(await signInMember(authOf(null), 'bad name!', 'x', { signIn: (async () => { throw new Error('must not be asked'); }) as never }), { ok: false, reason: 'invalid-credential' });
  assert.match(accountProblemText('invalid-credential'), /username or email and password didn.t match/i);
});

test('signing in as something that is not a member login (for example Google) is refused', async () => {
  const google = guest(); google.isAnonymous = false; google.providerData = [{ providerId: 'google.com', email: 'x@y.z' }];
  assert.deepEqual(await signInMember(authOf(null), 'moonuser92', 'pw-that-is-long', { signIn: (async () => ({ user: google })) as never }), { ok: false, reason: 'failed' });
});

test('changing the password asks for the current one first, and never changes the username', async () => {
  const user = guest(); linked(user, 'moonuser92@u.queerspace.invalid');
  const log: string[] = [];
  const deps: AccountDeps = {
    reauth: (async (_u: unknown, c: unknown) => { log.push(`reauth:${cred(c).email}:${cred(c).password}`); }) as never,
    setPassword: (async (_u: unknown, p: string) => { log.push(`set:${p}`); }) as never,
  };
  assert.deepEqual(await changeMemberPassword(authOf(user), 'old pass phrase', 'new pass phrase', 'new pass phrase', deps), { ok: true, username: 'moonuser92' });
  assert.deepEqual(log, ['reauth:moonuser92@u.queerspace.invalid:old pass phrase', 'set:new pass phrase']);
  assert.deepEqual(await changeMemberPassword(authOf(user), 'old', 'short', 'short', deps), { ok: false, reason: 'weak-password' });
  assert.deepEqual(await changeMemberPassword(authOf(user), 'old', 'new pass phrase', 'nope', deps), { ok: false, reason: 'password-mismatch' });
  assert.deepEqual(await changeMemberPassword(authOf(guest()), 'old', 'new pass phrase', 'new pass phrase', deps), { ok: false, reason: 'not-signed-in' }, 'a guest has no password to change');
  const wrong = await changeMemberPassword(authOf(user), 'wrong', 'new pass phrase', 'new pass phrase', { ...deps, reauth: (async () => { throw Object.assign(new Error('x'), { code: 'auth/wrong-password' }); }) as never });
  assert.deepEqual(wrong, { ok: false, reason: 'invalid-credential' });
});

test('failureFor never throws and maps the codes the screens explain', () => {
  assert.equal(failureFor(null), 'failed');
  assert.equal(failureFor({ code: 'auth/credential-already-in-use' }), 'username-taken');
  assert.equal(failureFor({ code: 'auth/requires-recent-login' }), 'requires-recent-login');
  assert.equal(failureFor({ code: 'auth/operation-not-allowed' }), 'unavailable');
});

test('durable storage is requested politely and never throws', async () => {
  assert.equal(await requestDurableStorage(undefined), false);
  assert.equal(await requestDurableStorage({ persisted: async () => true, persist: async () => { throw new Error('no'); } }), true);
  assert.equal(await requestDurableStorage({ persisted: async () => false, persist: async () => true }), true);
  assert.equal(await requestDurableStorage({ persisted: async () => false, persist: async () => { throw new Error('no'); } }), false);
});

const legacyUser = () => { const u = guest('uid-legacy'); linked(u, 'someone@example.test'); return u; };

test('legacy account: signs in with its own email directly, gets the same generic errors, and the address is never returned', async () => {
  let sent = '';
  const out = await signInMember(authOf(null), '  Someone@example.test ', 'old password', { signIn: (async (_a: unknown, email: string) => { sent = email; return { user: legacyUser() }; }) as never });
  assert.deepEqual(out, { ok: true, username: null });
  assert.equal(sent, 'Someone@example.test', 'the typed address, not a username mapping');
  for (const code of ['auth/invalid-credential', 'auth/user-not-found', 'auth/wrong-password', 'auth/invalid-email']) {
    assert.deepEqual(await signInMember(authOf(null), 'nobody@example.test', 'x', { signIn: (async () => { throw Object.assign(new Error(code), { code }); }) as never }), { ok: false, reason: 'invalid-credential' });
  }
  assert.deepEqual(await signInMember(authOf(null), 'moonuser92@u.queerspace.invalid', 'x', { signIn: (async () => { throw new Error('must not be asked'); }) as never }), { ok: false, reason: 'invalid-credential' });
});

test('legacy account: never offered or able to take a username, and a new account cannot be made with an email', async () => {
  const deps: AccountDeps = { post: async () => { throw new Error('must not be called'); }, storage: memStore(), link: (async () => { throw new Error('must not link'); }) as never };
  assert.deepEqual(await createMemberAccount(authOf(legacyUser()), 'moonuser92', 'correct horse battery', 'correct horse battery', deps), { ok: false, reason: 'not-guest' });
  assert.deepEqual(await createMemberAccount(authOf(guest()), 'someone@example.test', 'correct horse battery', 'correct horse battery', deps), { ok: false, reason: 'invalid-username' });
});

test('legacy account: changes its password by proving the current one against its own address', async () => {
  const log: string[] = [];
  const deps: AccountDeps = {
    reauth: (async (_u: unknown, c: unknown) => { log.push(`reauth:${cred(c).email}`); }) as never,
    setPassword: (async (_u: unknown, p: string) => { log.push(`set:${p}`); }) as never,
  };
  assert.deepEqual(await changeMemberPassword(authOf(legacyUser()), 'old pass phrase', 'new pass phrase', 'new pass phrase', deps), { ok: true, username: null });
  assert.deepEqual(log, ['reauth:someone@example.test', 'set:new pass phrase']);
});
