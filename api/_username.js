// Member usernames: the permanent LOGIN name of a member account. It is not the pseudonym (the public name) and is never shown to anyone else.
//
// A username is stored in Firebase Auth as the Email/Password provider's address, `<username>@u.queerspace.invalid`. The `.invalid` TLD is reserved
// (RFC 2606) and can never receive mail, so there is no real email behind it and nothing to reset a password with. The address is internal:
// no screen shows it, and nothing here returns it to a component. This file has no server-only imports on purpose: the app imports it too, so
// the browser and the server judge a username by exactly the same rules.

export const USERNAME_DOMAIN = 'u.queerspace.invalid';
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;

// Words that must not be a login name, so nobody can pose as the team or the system. Compared after removing "." and "_" as well
// ("q.u.e.e.r_space" is the same word), and a name that merely STARTS with a system word followed by nothing else is covered too.
const RESERVED = new Set([
  'admin', 'administrator', 'administrators', 'root', 'sysadmin', 'superuser', 'moderator', 'moderators', 'mod', 'mods', 'staff', 'team',
  'support', 'help', 'helpdesk', 'safety', 'security', 'abuse', 'trust', 'official', 'system', 'service', 'bot',
  'queerspace', 'queerkscape', 'queerspaceph', 'queerspaceofficial', 'qs', 'hiraya', 'vespera',
  'anonymous', 'anon', 'guest', 'guests', 'member', 'members', 'user', 'users', 'username', 'account', 'accounts', 'login', 'signin', 'signup', 'register',
  'api', 'www', 'web', 'app', 'mail', 'email', 'info', 'contact', 'noreply', 'postmaster', 'webmaster', 'hostmaster',
  'null', 'undefined', 'none', 'nobody', 'everyone', 'owner', 'founder', 'developer', 'dev', 'test', 'tester', 'demo',
]);

/** The comparison key: trimmed and lowercased. Two spellings that differ only in capitals are one username. */
export function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Judges a typed username. Returns { ok: true, key } (key = the permanent, lowercase username) or { ok: false, reason }.
 * Reasons: 'invalid_format' (length, characters, or an edge case an email address cannot hold) and 'reserved'.
 * One documented change from "3-20 of a-z 0-9 _ .": a name cannot start or end with ".", or hold ".." — those are not valid in the
 * local part of an email address, which is how Firebase stores the login, so Firebase would refuse them anyway.
 */
/** @returns {{ ok: true, key: string } | { ok: false, reason: 'invalid_format' | 'reserved' }} */
export function validateUsername(value) {
  const key = normalizeUsername(value);
  if (key.length < USERNAME_MIN || key.length > USERNAME_MAX) return { ok: false, reason: 'invalid_format' };
  if (!/^[a-z0-9_.]+$/.test(key)) return { ok: false, reason: 'invalid_format' };
  if (key.startsWith('.') || key.endsWith('.') || key.includes('..')) return { ok: false, reason: 'invalid_format' };
  if (!/[a-z0-9]/.test(key)) return { ok: false, reason: 'invalid_format' };
  if (/^__.*__$/.test(key)) return { ok: false, reason: 'invalid_format' }; // Firestore keeps these document ids for itself
  if (RESERVED.has(key) || RESERVED.has(key.replace(/[._]/g, ''))) return { ok: false, reason: 'reserved' };
  return { ok: true, key };
}

/** The internal Firebase address for a username (already validated). Never show this. */
export function internalEmail(key) {
  return `${key}@${USERNAME_DOMAIN}`;
}

/** The username inside an internal address, or null when the address is not one of ours (a real email, or none). */
export function usernameFromEmail(email) {
  if (typeof email !== 'string') return null;
  const lower = email.toLowerCase();
  const suffix = `@${USERNAME_DOMAIN}`;
  if (!lower.endsWith(suffix)) return null;
  const key = lower.slice(0, -suffix.length);
  // Any address in our namespace is a username login, even one a modified client linked without asking the server (it is then
  // registered, or reported, by settleUsername); it is the namespace, not the rules, that says "this is a member username".
  return key.length ? key : null;
}
