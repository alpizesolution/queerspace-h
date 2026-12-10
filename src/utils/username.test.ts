import test from 'node:test';
import assert from 'node:assert/strict';
import { USERNAME_DOMAIN, internalEmail, normalizeUsername, usernameFromEmail, validateUsername } from '../../api/_username.js';
import { PASSWORD_MIN, passwordProblem } from './passwords.ts';

test('a username is 3 to 20 of a-z 0-9 _ . and is compared without regard to capitals', () => {
  assert.deepEqual(validateUsername('moonuser92'), { ok: true, key: 'moonuser92' });
  assert.deepEqual(validateUsername('  MoonUser92 '), { ok: true, key: 'moonuser92' });
  assert.deepEqual(validateUsername('a_b.c'), { ok: true, key: 'a_b.c' });
  assert.equal(normalizeUsername('MoonUser92'), normalizeUsername('moonUSER92'), 'one name, however it is capitalised');
  for (const bad of ['ab', 'a'.repeat(21), 'moon user', 'moon-user', 'moon@user', 'lúna92', 'moon😀', '', '   ', 'a'.repeat(100)]) {
    assert.deepEqual(validateUsername(bad), { ok: false, reason: 'invalid_format' }, JSON.stringify(bad));
  }
  assert.equal(validateUsername('a'.repeat(20)).ok, true);
  assert.equal(validateUsername('abc').ok, true);
  assert.equal(validateUsername(42 as never).ok, false);
});

test('a dot cannot be first, last or doubled (an email address cannot hold those), and a name needs a letter or digit', () => {
  for (const bad of ['.moon', 'moon.', 'mo..on', '___', '._.']) assert.equal(validateUsername(bad).ok, false, bad);
});

test('system names are reserved, even when spelled with dots, underscores or capitals', () => {
  for (const word of ['admin', 'ADMIN', 'support', 'queerspace', 'Queer_Space', 'q.u.e.e.r.s.p.a.c.e', 'queerkscape', 'moderator', 'guest', 'root', 'a_d_m_i_n']) {
    assert.deepEqual(validateUsername(word), { ok: false, reason: 'reserved' }, word);
  }
  assert.equal(validateUsername('admin2').ok, true, 'only the system word itself is reserved, not every name that contains it');
});

test('the internal address is built from the username only, lives on a reserved non-mail domain, and maps back', () => {
  assert.equal(USERNAME_DOMAIN, 'u.queerspace.invalid');
  assert.ok(USERNAME_DOMAIN.endsWith('.invalid'), 'the .invalid TLD can never receive mail');
  assert.equal(internalEmail('moonuser92'), 'moonuser92@u.queerspace.invalid');
  assert.equal(usernameFromEmail('MoonUser92@U.Queerspace.Invalid'), 'moonuser92');
  assert.equal(usernameFromEmail('someone@gmail.com'), null, 'a real email is not a username login');
  assert.equal(usernameFromEmail(null), null);
  assert.equal(usernameFromEmail('@u.queerspace.invalid'), null);
});

test('password rules: 8 or more characters, not a common password, not the username, no symbol rules', () => {
  assert.equal(PASSWORD_MIN, 8);
  assert.equal(passwordProblem('short7!', ''), 'too-short');
  assert.equal(passwordProblem('password123', ''), 'common');
  assert.equal(passwordProblem('PASSWORD123', ''), 'common', 'capitals do not rescue a common password');
  assert.equal(passwordProblem('aaaaaaaaaa', ''), 'common');
  assert.equal(passwordProblem('moonuser92-2024', 'moonuser92'), 'contains-username');
  assert.equal(passwordProblem('x'.repeat(129), ''), 'too-long');
  assert.equal(passwordProblem('correct horse battery', 'moonuser92'), null, 'a plain passphrase is fine: no composition rules');
  assert.equal(passwordProblem('lowercaseonlyletters', ''), null);
  assert.equal(passwordProblem('tree-house-lamp', '', 'tree-house-lamp'), null);
  assert.equal(passwordProblem('tree-house-lamp', '', 'tree-house-lam'), 'mismatch');
});
