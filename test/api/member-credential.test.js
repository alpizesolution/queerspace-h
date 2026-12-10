// The member-credential boundary, checked without emulators:
//  1. EVERY allow rule in firestore.rules needs isAuthenticated(), which is where the credential kind is checked.
//  2. EVERY API handler checks it too.
//  3. The server's decision (isMemberCredential) and the read-only audit's findings.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isMemberCredential } from '../../api/_lib.js';
import { findProblems, restReaders, GRANDFATHER_CUTOFF } from '../../scripts/audit-member-credentials.mjs';

// ---------------------------------------------------------------------------------------------------------------------------------------------
// firestore.rules: can any allow condition be true while isAuthenticated() is false?
// ---------------------------------------------------------------------------------------------------------------------------------------------

const rules = fs.readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8').replace(/\r/g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ [^'"\n]*$/gm, '');

/** Splits at `separator` where it is outside every bracket and string. */
function splitTop(text, separator) {
  const parts = []; let depth = 0; let quote = ''; let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === "'" || c === '"') quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (depth === 0 && text.startsWith(separator, i)) { parts.push(text.slice(start, i)); start = i + separator.length; i += separator.length - 1; }
  }
  parts.push(text.slice(start));
  return parts;
}

/** The text up to the first `;` that is outside every bracket and string. */
const statement = (from) => splitTop(rules.slice(from), ';')[0];

const functions = new Map();
for (const m of rules.matchAll(/function\s+(\w+)\s*\([^)]*\)\s*\{/g)) {
  const body = rules.slice(m.index + m[0].length);
  const at = body.search(/\breturn\b/);
  functions.set(m[1], statement(m.index + m[0].length + at + 'return'.length).trim());
}

/**
 * Whether `expr` could still be true if isAuthenticated() returned false. Conservative: anything it does not understand counts as
 * "could be true", so a rule only passes when the requirement is really there.
 */
function possibleWithoutMember(expr, seen = []) {
  const e = expr.trim();
  const ternary = splitTop(e, '?');
  if (ternary.length > 1) {
    const branches = splitTop(ternary.slice(1).join('?'), ':');
    return branches.some((b) => possibleWithoutMember(b, seen));
  }
  const or = splitTop(e, '||');
  if (or.length > 1) return or.some((p) => possibleWithoutMember(p, seen));
  const and = splitTop(e, '&&');
  if (and.length > 1) return and.every((p) => possibleWithoutMember(p, seen));
  // isAdmin() is itself one of the member credentials (checked below), so it does not call isAuthenticated().
  if (e === 'false' || e === 'isAuthenticated()' || e === 'isAdmin()') return false;
  if (e.startsWith('(') && e.endsWith(')') && splitTop(e.slice(1, -1), ')').length === splitTop(e.slice(1, -1), '(').length) return possibleWithoutMember(e.slice(1, -1), seen);
  const call = /^(\w+)\(([\s\S]*)\)$/.exec(e);
  if (call && functions.has(call[1]) && !seen.includes(call[1])) return possibleWithoutMember(functions.get(call[1]), [...seen, call[1]]);
  return true;
}

function allowRules() {
  const found = [];
  for (const m of rules.matchAll(/\ballow\s+([a-z, ]+?)\s*:\s*if\b/g)) {
    const path = [...rules.slice(0, m.index).matchAll(/match\s+(\/\S+)\s*\{/g)].at(-1)[1];
    found.push({ path, ops: m[1], condition: statement(m.index + m[0].length).trim() });
  }
  return found;
}

test('the rules analysis itself notices an ungated rule', () => {
  assert.equal(possibleWithoutMember('request.auth != null'), true);
  assert.equal(possibleWithoutMember('isOwner(userId) || resource.data.open == true'), true);
  assert.equal(possibleWithoutMember('isAdmin() || (isAuthenticated() && x)'), false);
  assert.equal(possibleWithoutMember('a.matches(\'(x|y)\') && (isOwner(u) || isConversationParticipant(c))'), false);
});

test('every allow rule requires a member credential, except reading your own admins/ entry', () => {
  const rulesFound = allowRules();
  assert.equal(rulesFound.length, (rules.match(/\ballow\b/g) || []).length, 'every allow statement was analysed');
  assert.ok(rulesFound.length > 140, `found ${rulesFound.length}`);
  const open = rulesFound.filter((r) => possibleWithoutMember(r.condition)).map((r) => `${r.path} ${r.ops}: ${r.condition}`);
  assert.deepEqual(open, ['/admins/{userId} read: request.auth != null && request.auth.uid == userId']);
});

test('isAuthenticated() is the member check, and only server-side tools can write the registry and the grandfathered list', () => {
  assert.match(functions.get('isAuthenticated'), /^request\.auth != null\s+&& \(isGuestCredential\(\) \|\| isUsernameCredential\(\) \|\| isAdmin\(\) \|\| isGrandfathered\(\)\)$/);
  assert.match(functions.get('isAdmin'), /^request\.auth != null\s+&& request\.auth\.token\.firebase\.sign_in_provider == 'google\.com'\s+&& exists\(\/databases\/\$\(database\)\/documents\/admins\/\$\(request\.auth\.uid\)\)$/);
  for (const path of ['/grandfatheredAccounts/{userId}', '/usernames/{key}', '/usernameOwners/{userId}']) {
    assert.deepEqual(allowRules().filter((r) => r.path === path).map((r) => r.condition), ['false'], path);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The API
// ---------------------------------------------------------------------------------------------------------------------------------------------

test('every API handler checks the member credential; only the username endpoint turns it off', () => {
  const dir = new URL('../../api/', import.meta.url);
  const source = (name) => fs.readFileSync(new URL(name, dir), 'utf8');
  const handlers = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !f.startsWith('_'));
  const noMemberSignIn = ['firebase-auth.js', 'media-cleanup.js']; // the OAuth helper proxy, and the scheduler's secret
  for (const name of handlers.filter((f) => !noMemberSignIn.includes(f))) {
    assert.match(source(name), /await authenticate\(req[,)]|await assertMemberCredential\(db, decoded\)/, name);
    if (/verifyIdToken/.test(source(name))) assert.match(source(name), /verifyIdToken\([^\n]*\n[\s\S]{0,200}await assertMemberCredential\(db, decoded\)/, `${name} verifies tokens itself`);
  }
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    assert.equal(/requireMember: false/.test(source(name)), name === 'account.js', name);
    assert.doesNotMatch(source(name), /grandfatheredAccounts[^\n]*\.(set|create|update|delete)\(/, `${name} never writes the grandfathered list`);
  }
});

const fakeDb = (docs) => ({ doc: (path) => ({ get: async () => ({ exists: path in docs, data: () => docs[path] }) }) });
const token = (provider, extra = {}) => ({ uid: 'u1', firebase: { sign_in_provider: provider, identities: {} }, ...extra });

test('isMemberCredential: the four kinds that pass, and the look-alikes that do not', async () => {
  const none = fakeDb({});
  const claimed = fakeDb({ 'usernames/alice': { uid: 'u1' } });
  const internal = { email: 'alice@u.queerspace.invalid' };
  assert.equal(await isMemberCredential(none, token('anonymous')), true);
  assert.equal(await isMemberCredential(claimed, token('password', internal)), true);
  assert.equal(await isMemberCredential(fakeDb({ 'admins/u1': {} }), token('google.com', { email: 'a@gmail.com' })), true);
  assert.equal(await isMemberCredential(fakeDb({ 'grandfatheredAccounts/u1': {} }), token('password', { email: 'a@gmail.com' })), true);

  assert.equal(await isMemberCredential(none, token('password', { email: 'a@gmail.com' })), false);
  assert.equal(await isMemberCredential(none, token('anonymous', { email: 'a@gmail.com' })), false);
  assert.equal(await isMemberCredential(none, { uid: 'u1', firebase: { sign_in_provider: 'anonymous', identities: { 'google.com': ['1'] } } }), false);
  assert.equal(await isMemberCredential(none, token('password', internal)), false, 'no registry entry');
  assert.equal(await isMemberCredential(fakeDb({ 'usernames/alice': { uid: 'someone-else' } }), token('password', internal)), false);
  for (const email of ['alice@u.queerspace.invalid.evil.com', 'alice@uXqueerspace.invalid', 'alice+x@u.queerspace.invalid']) {
    assert.equal(await isMemberCredential(claimed, token('password', { email })), false, email);
  }
  assert.equal(await isMemberCredential(fakeDb({ 'admins/u1': {} }), token('password', { email: 'a@gmail.com' })), false, 'admins/ only counts with Google');
  for (const provider of ['custom', 'phone', 'google.com', 'password']) assert.equal(await isMemberCredential(none, token(provider)), false, provider);
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The read-only audit
// ---------------------------------------------------------------------------------------------------------------------------------------------

const old = GRANDFATHER_CUTOFF - 1000;
const user = (uid, providers, email = '', createdAt = old) => ({ uid, providers, email, createdAt });
const find = (data) => findProblems({ users: [], claims: [], owners: [], grandfathered: [], admins: [], ...data }).map((f) => `${f.uid}:${f.code}`).sort();

test('audit: healthy guests, members, admins, grandfathered accounts and half-finished registrations raise nothing', () => {
  assert.deepEqual(find({
    users: [user('guest', []), user('member', ['password'], 'alice@u.queerspace.invalid'), user('boss', ['google.com'], 'b@gmail.com'),
      user('legacy', ['password'], 'l@gmail.com'), user('joining', [])],
    claims: [{ key: 'alice', uid: 'member', state: 'active' }, { key: 'newname', uid: 'joining', state: 'pending' }],
    owners: [{ uid: 'member', key: 'alice' }, { uid: 'joining', key: 'newname' }],
    grandfathered: ['legacy'],
    admins: ['boss'],
  }), []);
});

test('audit: reports a changed login, a freed address taken by another account, and registry mismatches', () => {
  assert.deepEqual(find({
    users: [user('a', ['password'], 'moved@gmail.com'), user('b', ['password'], 'alice@u.queerspace.invalid'), user('c', ['password'], 'loose@u.queerspace.invalid'),
      user('d', ['password'], 'dee@u.queerspace.invalid')],
    claims: [{ key: 'alice', uid: 'a', state: 'active' }, { key: 'gone', uid: 'z', state: 'active' }, { key: 'dee', uid: 'd', state: 'active' }],
    owners: [{ uid: 'a', key: 'alice' }, { uid: 'z', key: 'gone' }],
  }), ['a:real_email_password_not_grandfathered', 'a:username_login_changed', 'b:username_address_held_by_another_account', 'c:username_not_registered',
    'd:registry_records_disagree', 'z:username_account_missing']);
});

test('audit: reports unlisted real-email accounts, unexpected providers and bad grandfather records', () => {
  assert.deepEqual(find({
    users: [user('gmail', ['password'], 'x@gmail.com'), user('goog', ['google.com'], 'y@gmail.com'), user('linked', ['password', 'google.com'], 'm@u.queerspace.invalid'),
      user('bare', [], 'z@gmail.com'), user('late', ['password'], 'n@gmail.com', GRANDFATHER_CUTOFF + 1)],
    claims: [{ key: 'm', uid: 'linked', state: 'active' }],
    owners: [{ uid: 'linked', key: 'm' }],
    grandfathered: ['late', 'nobody'],
  }), ['bare:email_without_provider', 'gmail:real_email_password_not_grandfathered', 'goog:unexpected_provider', 'late:grandfather_record_invalid',
    'linked:unexpected_provider', 'nobody:grandfather_record_invalid']);
});

test('audit: the token mode only ever reads (no method, no body)', async () => {
  const calls = [];
  const request = async (url, init) => { calls.push(init); return { ok: true, json: async () => (String(url).includes('accounts:batchGet') ? { users: [{ localId: 'u', createdAt: '0' }] } : {}) }; };
  const { auth, db } = restReaders('p', 't', request);
  await auth.listUsers(10);
  await db.collection('usernames').get();
  assert.ok(calls.length === 2 && calls.every((init) => !init.method && !init.body));
});
