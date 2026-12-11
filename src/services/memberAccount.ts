import {
  EmailAuthProvider,
  linkWithCredential,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  updatePassword,
  type Auth,
  type User,
} from 'firebase/auth';
import * as firestore from 'firebase/firestore';
import { USERNAME_DOMAIN, internalEmail, usernameFromEmail, validateUsername } from '../../api/_username.js';
import { passwordProblem } from '../utils/passwords.ts';

/**
 * Member accounts: a guest becomes a member by linking a permanent username and password to the guest account they already have.
 *
 *   Firebase uid  the permanent internal account id. It never changes: linking keeps it, and signing in elsewhere returns it.
 *   username      the permanent login name. Chosen once, never changed, never shown to other members.
 *   password      the credential. It can be changed while signed in. There is no reset in this release (the login has no real email behind it).
 *   pseudonym     the public name. A completely separate thing, stored on the profile and untouched by anything here.
 *
 * The username is stored in Firebase Auth as the Email/Password address `<username>@u.queerspace.invalid` (see api/_username.js). That address
 * is internal: nothing in this file returns it or puts it in a message, and screens only ever receive the username.
 *
 * LEGACY accounts: a few members saved their account with their own email address before usernames existed. They keep signing in with that
 * address and password. They are not migrated, and no new account can be made with an email: creating one always takes a username.
 *
 * This module is for MEMBERS. Google sign-in is the administrators' own system (src/services/adminService.ts) and is deliberately absent here.
 * Nothing in this file touches admins/{uid}; a member account can never become an admin by what it is or what it links.
 */

export type MemberAccountKind =
  /** No one is signed in (or Firebase is not set up). */
  | 'none'
  /** A guest: an anonymous account with no sign-in linked. Fully usable; may be upgraded to a member account. */
  | 'guest'
  /** A member account: a username and password are linked. */
  | 'member'
  /** A member who saved their account with a real email and password, before usernames. Already saved: never a guest, never offered a username. */
  | 'legacy'
  /** Any other sign-in (for example an administrator's Google session). Not a member account; member account screens stay out of its way. */
  | 'other';

export interface MemberAccountStatus {
  kind: MemberAccountKind;
  /** The permanent login username for a member; null otherwise. */
  username: string | null;
}

type UserLike = Pick<User, 'isAnonymous' | 'providerData'> | null | undefined;

/** What kind of account the signed-in user has. The internal address is read here and never returned. */
export function memberAccountStatus(user: UserLike): MemberAccountStatus {
  if (!user) return { kind: 'none', username: null };
  const password = user.providerData.find((p) => p.providerId === 'password');
  const username = password ? usernameFromEmail(password.email) : null;
  if (username) return { kind: 'member', username };
  // A real address with a password and nothing else linked. Any additional sign-in makes it 'other' (administrators' sessions are never members).
  if (password?.email && !password.email.toLowerCase().endsWith(`@${USERNAME_DOMAIN}`) && user.providerData.every((p) => p.providerId === 'password')) {
    return { kind: 'legacy', username: null };
  }
  if (user.isAnonymous && user.providerData.length === 0) return { kind: 'guest', username: null };
  return { kind: 'other', username: null };
}

export type AccountFailure =
  | 'invalid-username' | 'reserved-username' | 'username-taken' | 'username-busy'
  | 'weak-password' | 'password-mismatch'
  | 'not-guest' | 'not-signed-in'
  | 'invalid-credential' | 'too-many-requests' | 'requires-recent-login'
  | 'unconfirmed' | 'unavailable' | 'failed';
export type AccountOutcome = { ok: true; username: string } | { ok: false; reason: AccountFailure };
/** Signing in and changing a password also serve legacy email accounts, which have no username. The address itself is never returned. */
export type SessionOutcome = { ok: true; username: string | null } | { ok: false; reason: AccountFailure };

/** Words for each failure. They never reveal whether a username exists beyond "taken" while choosing one, and say what changed. */
export function accountProblemText(reason: AccountFailure): string {
  switch (reason) {
    case 'invalid-username': return 'Use 3 to 20 letters, numbers, dots or underscores. A dot can’t be first, last or doubled.';
    case 'reserved-username': return 'That username isn’t available. Please choose another.';
    case 'username-taken': return 'That username is already taken. Please choose another. Nothing was changed.';
    case 'username-busy': return 'That username is being claimed right now. Try again in a moment, or choose another.';
    case 'weak-password': return 'Choose a stronger password: at least 8 characters, and not an easy one to guess.';
    case 'password-mismatch': return 'The two passwords don’t match.';
    case 'not-guest': return 'This account already has a login.';
    case 'not-signed-in': return 'Your session is still preparing. Please try again in a moment.';
    case 'invalid-credential': return 'That username or email and password didn’t match.';
    case 'too-many-requests': return 'Too many attempts. Please wait a few minutes and try again.';
    case 'requires-recent-login': return 'For your safety, please sign in again before changing your password.';
    case 'unconfirmed': return 'We couldn’t confirm that. Check your connection, then open Settings to see whether your account was created. Nothing is lost either way.';
    case 'unavailable': return 'We couldn’t reach QUEERSPACE. Check your connection and try again. Nothing was changed.';
    default: return 'Something went wrong. Nothing was changed. Please try again.';
  }
}

/** Maps a Firebase auth error to a reason. Never throws. A wrong username and a wrong password are deliberately the same reason. */
export function failureFor(error: unknown): AccountFailure {
  const code = String((error as { code?: unknown } | null)?.code ?? '');
  if (['auth/email-already-in-use', 'auth/credential-already-in-use', 'auth/account-exists-with-different-credential'].includes(code)) return 'username-taken';
  if (['auth/weak-password', 'auth/password-does-not-meet-requirements'].includes(code)) return 'weak-password';
  if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-login-credentials', 'auth/invalid-email', 'auth/user-disabled'].includes(code)) return 'invalid-credential';
  if (code === 'auth/too-many-requests') return 'too-many-requests';
  if (code === 'auth/requires-recent-login') return 'requires-recent-login';
  if (['auth/network-request-failed', 'auth/operation-not-allowed', 'auth/admin-restricted-operation', 'auth/timeout'].includes(code)) return 'unavailable';
  return 'failed';
}

type Post = (body: Record<string, unknown>) => Promise<{ status: number; json: () => Promise<unknown> }>;

const postToAccountApi = (auth: Auth): Post => async (body) => {
  const user = auth.currentUser;
  if (!user) throw new Error('not-signed-in');
  return fetch('/api/account', {
    method: 'POST',
    headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
};

/** The seams of the real SDK and the real API, so each failure order can be tested exactly. */
export interface AccountDeps {
  post?: Post;
  link?: typeof linkWithCredential;
  signIn?: typeof signInWithEmailAndPassword;
  reauth?: typeof reauthenticateWithCredential;
  setPassword?: typeof updatePassword;
  /** Where the "ask the server to settle this username" reminder is kept across a closed app. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  linkTimeoutMs?: number;
  reloadTimeoutMs?: number;
  /** Pauses and resumes the database connection that carries the app's live listeners (see listenersOf). */
  listeners?: { hold: () => Promise<void>; release: () => Promise<void> };
}

/**
 * Linking changes this account's sign-in token, and Firestore re-checks EVERY live listener the moment it does. A listener checked before
 * the new credential is complete is refused, and a refused listener stays dead until the page is reloaded. So the connection is closed
 * while the credential changes and reopened once the final token is in place: listeners then resume by themselves. The rules are unchanged.
 */
const listenersOf = (auth: Auth): NonNullable<AccountDeps['listeners']> => ({
  hold: async () => { if (auth.app) await firestore.disableNetwork(firestore.getFirestore(auth.app)); },
  release: async () => { if (auth.app) await firestore.enableNetwork(firestore.getFirestore(auth.app)); },
});

const SETTLE_KEY = 'queerspace_username_settle';
const storageOf = (deps: AccountDeps) => deps.storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : deps.storage;

const withTimeout = <T,>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'auth/timeout' })), ms);
    work.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });

/** Asks the server to bring this account's username claim in line with Firebase (confirm it, or release it). Never throws. Returns whether the server answered. */
export async function settleUsername(auth: Auth | null, deps: AccountDeps = {}): Promise<boolean> {
  if (!auth?.currentUser) return false;
  try {
    const response = await (deps.post ?? postToAccountApi(auth))({ action: 'settle' });
    if (response.status !== 200) return false;
    storageOf(deps)?.removeItem(SETTLE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Next start after a create that could not finish confirming with the server (the app was closed, or the connection dropped after the link).
 * It only runs when a reminder was left, so ordinary starts do no extra work.
 */
export async function settlePendingUsername(auth: Auth | null, deps: AccountDeps = {}): Promise<void> {
  if (!storageOf(deps)?.getItem(SETTLE_KEY)) return;
  await settleUsername(auth, deps);
}

/**
 * Upgrades the signed-in GUEST to a member account. The guest account itself gets the login (linkWithCredential), so the uid, the profile, the
 * birthday, the pseudonym, posts, Signals and Stardust all stay exactly where they are: nothing is copied or moved and no second account exists.
 *
 * Order: reserve the name on the server (pending) -> link in Firebase -> settle. Every way it can stop part-way is recoverable:
 *   - reserve refused  -> nothing happened.
 *   - link refused      -> settle releases the reservation.
 *   - link outcome unknown (timeout, connection lost after sending) -> the user is reloaded to see what Firebase really holds; if the login is
 *     there it is a success, otherwise the reservation is released. If even that cannot be reached, a reminder is kept and the next start settles it.
 * In every case the name is never handed to anyone else while this account holds it: the server checks Firebase before reusing a claim.
 */
export async function createMemberAccount(
  auth: Auth | null, usernameInput: string, password: string, confirmPassword: string, deps: AccountDeps = {},
): Promise<AccountOutcome> {
  const checked = validateUsername(usernameInput);
  if (!checked.ok) return { ok: false, reason: checked.reason === 'reserved' ? 'reserved-username' : 'invalid-username' };
  const { key } = checked;
  const problem = passwordProblem(password, key, confirmPassword);
  if (problem === 'mismatch') return { ok: false, reason: 'password-mismatch' };
  if (problem) return { ok: false, reason: 'weak-password' };

  const user = auth?.currentUser;
  if (!auth || !user) return { ok: false, reason: 'not-signed-in' };
  if (memberAccountStatus(user).kind !== 'guest') return { ok: false, reason: 'not-guest' };

  const post = deps.post ?? postToAccountApi(auth);
  const store = storageOf(deps);

  // 1. Reserve.
  try {
    const response = await post({ action: 'reserve', username: key });
    if (response.status !== 200) {
      const error = String(((await response.json().catch(() => ({}))) as { error?: unknown }).error ?? '');
      if (error === 'username_taken') return { ok: false, reason: 'username-taken' };
      if (error === 'username_busy') return { ok: false, reason: 'username-busy' };
      if (error === 'reserved_username') return { ok: false, reason: 'reserved-username' };
      if (error === 'invalid_username') return { ok: false, reason: 'invalid-username' };
      if (error === 'already_has_username' || response.status === 403) return { ok: false, reason: 'not-guest' };
      return { ok: false, reason: response.status === 429 ? 'too-many-requests' : 'unavailable' };
    }
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  // From here a claim may exist. If this app is closed before settling, the next start settles it.
  store?.setItem(SETTLE_KEY, key);

  // 2 and 3 change the sign-in token: live listeners wait until it is complete.
  const listeners = deps.listeners ?? listenersOf(auth);
  await listeners.hold().catch(() => {});
  try {
    return await linkAndSettle(auth, user, key, password, deps);
  } finally {
    await listeners.release().catch(() => {});
  }
}

async function linkAndSettle(auth: Auth, user: User, key: string, password: string, deps: AccountDeps): Promise<AccountOutcome> {
  const settle = () => withTimeout(settleUsername(auth, deps), 15_000).catch(() => false);
  /** Settle the claim, then replace the token issued during linking with a complete one. */
  const succeeded = async (): Promise<AccountOutcome> => {
    await settle();
    try { await withTimeout(user.getIdToken(true), 10_000); } catch { /* the SDK refreshes it later */ }
    return { ok: true, username: key };
  };

  // 2. Link.
  const link = deps.link ?? linkWithCredential;
  try {
    await withTimeout(link(user, EmailAuthProvider.credential(internalEmail(key), password)), deps.linkTimeoutMs ?? 25_000);
  } catch (error) {
    const reason = failureFor(error);
    if (reason !== 'unavailable') {
      await settle(); // Firebase gave a definite no: release the claim
      return { ok: false, reason };
    }
    // Unknown outcome (timeout, connection): ask Firebase what the account really holds.
    try {
      // Bounded: live updates are paused until this returns.
      await withTimeout(user.reload(), deps.reloadTimeoutMs ?? 15_000);
      if (memberAccountStatus(auth.currentUser).username === key) return succeeded();
      await settle();
      return { ok: false, reason: 'unavailable' };
    } catch {
      return { ok: false, reason: 'unconfirmed' }; // reminder stays; the next start settles it
    }
  }

  // 3. Settle (best effort: the account already works, the registry catches up on the next start if this fails).
  return succeeded();
}

/**
 * Signs in with a username and password, or, for a legacy account only, the email address it was saved with. Resolves to the same Firebase
 * account (same uid) on every device. A wrong name, a wrong email and a wrong password are indistinguishable. Nothing is ever created here.
 */
export async function signInMember(auth: Auth | null, identifier: string, password: string, deps: AccountDeps = {}): Promise<SessionOutcome> {
  if (!auth) return { ok: false, reason: 'unavailable' };
  const typed = identifier.trim();
  const asEmail = typed.includes('@');
  let address: string;
  if (asEmail) {
    // The internal addresses are not something a person types; their owners sign in with the username.
    if (typed.toLowerCase().endsWith(`@${USERNAME_DOMAIN}`)) return { ok: false, reason: 'invalid-credential' };
    address = typed;
  } else {
    const checked = validateUsername(typed);
    // Not a possible username: the same answer as a wrong password, without asking Firebase.
    if (!checked.ok && !/^[a-z0-9_.]{1,64}$/i.test(typed)) return { ok: false, reason: 'invalid-credential' };
    address = internalEmail(checked.ok ? checked.key : typed.toLowerCase());
  }
  if (!password) return { ok: false, reason: 'invalid-credential' };
  try {
    const result = await (deps.signIn ?? signInWithEmailAndPassword)(auth, address, password);
    const status = memberAccountStatus(result.user);
    return status.kind === (asEmail ? 'legacy' : 'member') ? { ok: true, username: status.username } : { ok: false, reason: 'failed' };
  } catch (error) {
    return { ok: false, reason: failureFor(error) };
  }
}

/** Changes the password of the signed-in member (username or legacy email). The current one is asked for again first. The login name is not touched. */
export async function changeMemberPassword(
  auth: Auth | null, currentPassword: string, newPassword: string, confirmPassword: string, deps: AccountDeps = {},
): Promise<SessionOutcome> {
  const user = auth?.currentUser;
  if (!auth || !user) return { ok: false, reason: 'not-signed-in' };
  const status = memberAccountStatus(user);
  if (status.kind !== 'member' && status.kind !== 'legacy') return { ok: false, reason: 'not-signed-in' };
  // The account's own login address, used only to prove the current password to Firebase.
  const address = status.username ? internalEmail(status.username) : user.providerData.find((p) => p.providerId === 'password')?.email;
  if (!address) return { ok: false, reason: 'not-signed-in' };
  const problem = passwordProblem(newPassword, status.username ?? address.split('@')[0], confirmPassword);
  if (problem === 'mismatch') return { ok: false, reason: 'password-mismatch' };
  if (problem) return { ok: false, reason: 'weak-password' };
  try {
    await (deps.reauth ?? reauthenticateWithCredential)(user, EmailAuthProvider.credential(address, currentPassword));
    await (deps.setPassword ?? updatePassword)(user, newPassword);
    return { ok: true, username: status.username };
  } catch (error) {
    return { ok: false, reason: failureFor(error) };
  }
}

/**
 * Asks the browser to keep this site's data (which includes the sign-in) instead of evicting it under storage pressure or after a
 * period of inactivity. Best effort: a browser may say no, and it does not replace creating an account.
 */
export async function requestDurableStorage(storage: Pick<StorageManager, 'persist' | 'persisted'> | undefined = typeof navigator !== 'undefined' ? navigator.storage : undefined): Promise<boolean> {
  try {
    if (!storage?.persist) return false;
    if (storage.persisted && (await storage.persisted())) return true;
    return await storage.persist();
  } catch {
    return false;
  }
}
