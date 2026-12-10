// The boundaries of the member account system, enforced on the source so they hold as the code changes:
// Google sign-in is administrators only; usernames are logins, never public names; the internal address never reaches a screen; a username can never be edited.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPublicProfilePayload } from '../services/profilePersistence.ts';

const read = (f: string) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
/** The file without its comments: the guards are about what the code DOES, and comments are free to explain what it must not. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.posix.join(dir, e.name);
    if (e.isDirectory()) files(full, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(full);
  }
  return out;
}
const src = files('src');
const memberSrc = src.filter((f) => !f.startsWith('src/admin/') && f !== 'src/services/adminService.ts');

test('Google sign-in exists only in the administrators\' own code: no member file mentions a Google provider or popup', () => {
  for (const f of memberSrc) {
    const code = read(f);
    assert.equal(/GoogleAuthProvider|signInWithPopup|signInWithRedirect|linkWithPopup|OAuthProvider/.test(code), false, `${f} must not use Google sign-in`);
  }
  // ...and the administrators' sign-in is still there, unchanged in kind.
  const admin = read('src/services/adminService.ts');
  assert.match(admin, /GoogleAuthProvider/);
  assert.match(admin, /signInWithPopup|signInWithRedirect/);
});

test('the member screens and the member service offer no Google option in their words either', () => {
  for (const f of ['src/components/AuthScreens.tsx', 'src/components/AccountForms.tsx', 'src/components/AccountSecurity.tsx', 'src/services/memberAccount.ts', 'src/Root.tsx']) {
    assert.equal(/google/i.test(code(f)), false, `${f}`);
  }
});

test('/admin never goes through the member front door, and the guest gate is held only for the member app', () => {
  const main = read('src/main.tsx');
  assert.match(main, /isAdminRoute \? \([\s\S]*?<AdminApp \/>[\s\S]*?\) : \([\s\S]*?<Root \/>/);
  assert.match(main, /if \(!isAdminRoute && isFirebaseConfigured\) holdAnonymousSignIn\(\);/);
  assert.equal(/Root|holdAnonymousSignIn|entryStage/.test(read('src/admin/AdminApp.tsx')), false, 'the admin page does not know about member onboarding');
  assert.equal(/memberAccount|AuthScreens|AccountForms/.test(read('src/admin/AdminApp.tsx') + read('src/services/adminService.ts')), false, 'and shares no code with member accounts');
});

test('a member account can never become an administrator: no member code reads or writes admins/, and the server endpoint admits only guests and username logins', () => {
  for (const f of ['src/services/memberAccount.ts', 'src/components/AccountSecurity.tsx', 'src/components/AccountForms.tsx', 'api/_account.js', 'api/_username.js']) {
    assert.equal(/admins\/|'admins'|requireAdmin|isAdmin/.test(code(f)), false, `${f} never touches the admin list`);
  }
  assert.match(read('api/account.js'), /provider !== 'anonymous' && provider !== 'password'\) throw new HttpError\(403/);
  assert.match(read('api/account.js'), /await assertUsernameAccount\(adminAuth, uid\);[\s\S]*reserveUsername[\s\S]*await assertUsernameAccount\(adminAuth, uid\);[\s\S]*settleUsername/);
  // Admin status is still decided only by a Google sign-in plus an admins/{uid} document, in the rules and the server alike.
  assert.match(read('firestore.rules'), /sign_in_provider == 'google\.com'\n\s*&& exists\(\/databases\/\$\(database\)\/documents\/admins/);
  assert.match(read('api/_lib.js'), /sign_in_provider === 'google\.com'/);
});

test('the internal login address is written in exactly one place and is never read from the user for display', () => {
  for (const f of src) assert.equal(/queerspace\.invalid/.test(code(f)), false, `${f} does not hard-code the internal domain`);
  const shown = ['src/components/AccountSecurity.tsx', 'src/components/AccountForms.tsx', 'src/components/AuthScreens.tsx', 'src/components/ProfileSettingsPage.tsx', 'src/components/MenuDrawer.tsx', 'src/components/AuthStatusBadge.tsx'];
  for (const f of shown) assert.equal(/\.email\b|internalEmail|USERNAME_DOMAIN|EmailAuthProvider/.test(code(f)), false, `${f} neither reads nor builds an email`);
});

test('a username cannot be changed: nothing in the app can change a login address, and there is no edit control for it', () => {
  for (const f of src) assert.equal(/updateEmail|verifyBeforeUpdateEmail|updateProfile|updateUsername|renameUsername|changeUsername/.test(code(f)), false, `${f}`);
  const security = read('src/components/AccountSecurity.tsx');
  assert.match(security, /data-testid="account-username"[^>]*>\{status\.username\}<\/span>/, 'the username is plain text');
  assert.equal(/<input/.test(security), false, 'the Account & Security section has no input of its own');
});

test('the username is a login only: it is not part of the public profile, the types, the rules for profiles or the pseudonym', () => {
  const payload = buildPublicProfilePayload({ displayName: 'Moonflower', pronouns: 'she/her', intention: 'open', topics: [], region: 'Anywhere / Worldwide' } as never);
  assert.equal(JSON.stringify(payload).toLowerCase().includes('username'), false);
  assert.equal(/username/i.test(read('src/types.ts') + read('src/services/profilePersistence.ts') + read('api/_pseudonym.js') + read('api/_profiles.js')), false);
  const rules = read('firestore.rules');
  const profileRules = rules.slice(rules.indexOf('match /users/{userId}/public/profile'), rules.indexOf('match /match_queue'));
  assert.equal(/username/i.test(profileRules), false, 'profiles cannot even carry one');
  // The registry is server-only.
  assert.match(rules, /match \/usernames\/\{key\} \{\s*allow read, write: if false;/);
  assert.match(rules, /match \/usernameOwners\/\{userId\} \{\s*allow read, write: if false;/);
});

test('guest stays available and is never forced: Welcome, the account choice and Settings all keep a guest path', () => {
  const root = read('src/Root.tsx');
  assert.match(root, /onGuest=\{\(\) => enter\(false\)\}/);
  const choice = read('src/components/AuthScreens.tsx');
  assert.match(choice, /<button type=\"button\" onClick=\{onDone\}(?:(?!<\/button>)[\s\S])*Continue as Guest/);
  // The prompt is a one-time choice marked by Get Started, never repeated: nothing else sets the mark.
  const setters = src.filter((f) => /ONBOARDING_KEY/.test(read(f)) && /setStorageItem\(ONBOARDING_KEY/.test(read(f)));
  assert.deepEqual(setters.sort(), ['src/App.tsx', 'src/Root.tsx']);
  assert.match(read('src/App.tsx'), /setStorageItem\(ONBOARDING_KEY, ''\)/, 'choosing either way clears the mark');
});

test('the birthday and profile steps still come first: the account choice needs a complete profile and an adult birthday', () => {
  const app = read('src/App.tsx');
  assert.match(app, /accountChoiceOpen && !ageGateOpen && !ageRestricted && userPrefs\.profileComplete === true/);
  const guard = app.indexOf('if (profileSetupRequired) {');
  const choice = app.indexOf('if (accountChoiceOpen &&');
  const tree = app.indexOf('<ProfileNavProvider value={profileNav}>');
  assert.ok(guard > 0 && guard < choice && choice < tree, 'profile gate, then the account choice, then the app');
});
