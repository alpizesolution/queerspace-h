// Username reservations for member accounts. Two server-only collections:
//
//   usernames/{key}        { uid, state: 'pending' | 'active', pendingAt, createdAt, updatedAt }   the claim on a login name; the id IS the lowercase username
//   usernameOwners/{uid}   { key, state, updatedAt }                                               which name an account holds or is claiming (at most one)
//
// WHAT THIS IS, AND IS NOT. Firebase Auth owns the login: the Email/Password address `<key>@u.queerspace.invalid` is unique there, and Auth is the
// final judge of "taken". This registry does the things Auth cannot: it enforces the format and the reserved words on the server (a modified
// client could otherwise link any name), it makes a claim visible before the link so two people cannot both be told "free", and it remembers
// who holds a name. It also decides access: a username login counts as a member only when usernames/{key}.uid is that very account
// (firestore.rules isUsernameCredential, api/_lib.js isMemberCredential).
//
// OWNERSHIP IS PERMANENT. Firebase lets a signed-in account change its login email, which frees the internal address for anyone to
// register. The registry does not follow: an active claim is never deleted or moved, so the newcomer gets no access under that name.
//
// THE SEQUENCE (every step is safe to repeat, and every failure is recoverable):
//   1. reserve  : the server records a PENDING claim for this account (a transaction, so two people cannot both win).
//   2. link     : the app links the email/password to the guest account. Auth now holds the name.
//   3. settle   : the server looks at Auth (the truth): if this account has the name, the claim becomes ACTIVE; if the link never happened,
//                 the pending claim is released. The app calls settle after every outcome, and again on the next start if it never got to.
// Failure cases:
//   - the link fails or the app closes after step 1  -> the claim stays pending, then is released by settle, or reclaimed by the next person
//     who asks for the name once it is older than PENDING_TTL_MS AND Auth shows the first account never linked it.
//   - the link succeeds but the app never hears back -> the claim stays pending. It is never handed to anyone else, because before reclaiming,
//     the server asks Auth whether that account linked the name; if so the claim is promoted to ACTIVE instead and the newcomer is told "taken".
//   - a modified client links a name without reserving -> settle registers it if the name is free and valid, otherwise reports it. Nothing is unlinked.
import { FieldValue } from 'firebase-admin/firestore';
import { HttpError } from './_lib.js';
import { USERNAME_DOMAIN, internalEmail, usernameFromEmail, validateUsername } from './_username.js';

/** How long a pending claim holds a name for an account that has not linked it. A link takes about a second; this is generous. */
export const PENDING_TTL_MS = 10 * 60 * 1000;
const ATTEMPTS = 4;

async function authRecord(adminAuth, uid) {
  try {
    return await adminAuth.getUser(uid);
  } catch (error) {
    if (error?.code === 'auth/user-not-found') return null;
    throw error;
  }
}

/**
 * Whether an account has any sign-in or email attached. A pending claim is never given up for one that does: it may have linked the name
 * and then had its login email changed, and Auth freeing that address must not hand the name to somebody else.
 */
async function hasSignIn(adminAuth, uid) {
  const record = await authRecord(adminAuth, uid);
  return Boolean(record && (record.email || record.providerData.length));
}

/** The username this account has linked in Auth (the Email/Password provider's internal address), or null. Auth is the truth. */
export async function usernameInAuth(adminAuth, uid) {
  const record = await authRecord(adminAuth, uid);
  if (!record) return null;
  const password = record.providerData.find((p) => p.providerId === 'password' && typeof p.email === 'string');
  return password ? usernameFromEmail(password.email) : null;
}

/**
 * Refuses (403 not_allowed) any account that is neither a guest (no sign-in linked) nor a username member (only our internal login). That keeps
 * legacy email accounts, Google accounts and anything else away from the registry. Auth is asked, because a token can be older than a link.
 */
export async function assertUsernameAccount(adminAuth, uid) {
  let record;
  try {
    record = await adminAuth.getUser(uid);
  } catch (error) {
    if (error?.code === 'auth/user-not-found') throw new HttpError(403, 'not_allowed');
    throw error;
  }
  const ours = (p) => p.providerId === 'password' && usernameFromEmail(p.email) !== null;
  if (record.disabled || !record.providerData.every(ours)) throw new HttpError(403, 'not_allowed');
}

const claimRef = (db, key) => db.doc(`usernames/${key}`);
const ownerRef = (db, uid) => db.doc(`usernameOwners/${uid}`);

/**
 * Claims `username` for `uid` as PENDING. Returns { key }. Throws HttpError:
 *   400 invalid_username / reserved_username, 409 already_has_username, 409 username_taken, 409 username_busy.
 * Asking again for the name this account already has pending just refreshes it, so a retry is safe.
 */
export async function reserveUsername({ db, adminAuth, uid, username, now = Date.now() }) {
  const checked = validateUsername(username);
  if (!checked.ok) throw new HttpError(400, checked.reason === 'reserved' ? 'reserved_username' : 'invalid_username');
  const { key } = checked;
  if (await usernameInAuth(adminAuth, uid)) throw new HttpError(409, 'already_has_username');

  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const outcome = await db.runTransaction(async (tx) => {
      const [claim, owner] = await tx.getAll(claimRef(db, key), ownerRef(db, uid));
      const held = owner.exists ? owner.data() : null;
      // An account has one name. A different PENDING claim of its own is simply replaced; an ACTIVE one means it already has a username.
      let oldClaim = null;
      if (held && held.key !== key) {
        if (held.state === 'active') return { status: 'has_username' };
        oldClaim = await tx.get(claimRef(db, held.key));
      }
      if (claim.exists && claim.data().uid !== uid) {
        const other = claim.data();
        if (other.state === 'active') return { status: 'taken' };
        return { status: 'check', other: other.uid, pendingAt: other.pendingAt ?? 0 };
      }
      if (oldClaim?.exists && oldClaim.data().uid === uid && oldClaim.data().state === 'pending') tx.delete(oldClaim.ref);
      if (!claim.exists) tx.set(claimRef(db, key), { uid, state: 'pending', pendingAt: now, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      else if (claim.data().state === 'pending') tx.update(claimRef(db, key), { pendingAt: now, updatedAt: FieldValue.serverTimestamp() });
      tx.set(ownerRef(db, uid), { key, state: claim.exists ? claim.data().state : 'pending', updatedAt: FieldValue.serverTimestamp() });
      return { status: 'reserved' };
    });

    if (outcome.status === 'reserved') return { key };
    if (outcome.status === 'has_username') throw new HttpError(409, 'already_has_username');
    if (outcome.status === 'taken') throw new HttpError(409, 'username_taken');

    // Somebody else holds a PENDING claim. Whether it is really theirs is decided by Auth, never by the clock alone.
    if ((await usernameInAuth(adminAuth, outcome.other)) === key) {
      await promote(db, outcome.other, key);
      throw new HttpError(409, 'username_taken');
    }
    if (await hasSignIn(adminAuth, outcome.other)) throw new HttpError(409, 'username_taken');
    if (now - outcome.pendingAt < PENDING_TTL_MS) throw new HttpError(409, 'username_busy');
    await releaseIfStillPending(db, outcome.other, key, outcome.pendingAt);
  }
  throw new HttpError(409, 'username_busy');
}

/** Makes an account's pending claim ACTIVE (its link is confirmed in Auth). A no-op if the claim changed hands meanwhile. */
async function promote(db, uid, key) {
  await db.runTransaction(async (tx) => {
    const claim = await tx.get(claimRef(db, key));
    if (!claim.exists || claim.data().uid !== uid) return;
    tx.update(claim.ref, { state: 'active', updatedAt: FieldValue.serverTimestamp() });
    tx.set(ownerRef(db, uid), { key, state: 'active', updatedAt: FieldValue.serverTimestamp() });
  });
}

/** Deletes a pending claim, but only the exact one that was judged stale (same holder, still pending, same timestamp). */
async function releaseIfStillPending(db, uid, key, pendingAt) {
  await db.runTransaction(async (tx) => {
    const [claim, owner] = await tx.getAll(claimRef(db, key), ownerRef(db, uid));
    if (!claim.exists || claim.data().uid !== uid || claim.data().state !== 'pending' || (claim.data().pendingAt ?? 0) !== pendingAt) return;
    tx.delete(claim.ref);
    if (owner.exists && owner.data().key === key && owner.data().state === 'pending') tx.delete(owner.ref);
  });
}

/**
 * Brings this account's registry entry in line with Auth. Returns { status, username? }:
 *   'active'       the account has a username (now registered as active)
 *   'none'         it has none; any pending claim of its own has been released
 *   'unregistered' it has a username a modified client linked, which is invalid, reserved or held by another account (nothing is changed)
 * Safe to call at any time, any number of times.
 */
export async function settleUsername({ db, adminAuth, uid }) {
  const key = await usernameInAuth(adminAuth, uid);
  if (key) {
    const checked = validateUsername(key);
    return db.runTransaction(async (tx) => {
      const [claim, owner] = await tx.getAll(claimRef(db, key), ownerRef(db, uid));
      if (claim.exists && claim.data().uid !== uid) return { status: 'unregistered', username: key };
      if (!claim.exists && !checked.ok) return { status: 'unregistered', username: key };
      // An account keeps its first registered name for good; a login moved to a second one is reported, never registered.
      if (owner.exists && owner.data().key !== key && owner.data().state === 'active') return { status: 'unregistered', username: key };
      // A pending claim for some OTHER name this account had is dropped: it ended up with this one.
      if (owner.exists && owner.data().key !== key) {
        const stale = await tx.get(claimRef(db, owner.data().key));
        if (stale.exists && stale.data().uid === uid && stale.data().state === 'pending') tx.delete(stale.ref);
      }
      if (!claim.exists) tx.set(claimRef(db, key), { uid, state: 'active', pendingAt: 0, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
      else tx.update(claim.ref, { state: 'active', updatedAt: FieldValue.serverTimestamp() });
      tx.set(ownerRef(db, uid), { key, state: 'active', updatedAt: FieldValue.serverTimestamp() });
      return { status: 'active', username: key };
    });
  }
  // No username in Auth. Release the pending claim only if nothing at all is linked (see hasSignIn).
  if (await hasSignIn(adminAuth, uid)) return { status: 'none' };
  return db.runTransaction(async (tx) => {
    const owner = await tx.get(ownerRef(db, uid));
    if (!owner.exists || owner.data().state !== 'pending') return { status: 'none' };
    const claim = await tx.get(claimRef(db, owner.data().key));
    if (claim.exists && claim.data().uid === uid && claim.data().state === 'pending') tx.delete(claim.ref);
    tx.delete(owner.ref);
    return { status: 'none' };
  });
}

export { USERNAME_DOMAIN, internalEmail };
