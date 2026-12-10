// A namespace import: tests that stand in for part of the SDK can still load everything that imports this file.
import * as sdk from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';
import { getStorageItem, setStorageItem, STORAGE_KEYS } from '../utils/storage.ts';

/**
 * Blocks belong to the ACCOUNT. The cloud list (users/{uid}/private/settings.blockedPartnerIds) is the record; this device only caches it
 * and holds what it has not yet managed to send.
 *
 *   - The cloud list is only ever ADDED to (arrayUnion). Nothing here, and no profile save, replaces or shortens it.
 *   - A block is written to `pending` under the blocker's uid BEFORE any network call, and removed only when the server has confirmed it.
 *   - Pending blocks are sent only to the account they are filed under. Another account signing in on this device never receives them.
 *   - A list saved by an older version has no owner written on it. It is uploaded only when this device's own profile shows it belongs to the
 *     signed-in account; otherwise it keeps hiding those members on this device and is never uploaded.
 */

/** { [uid]: memberIds[] }. Not under the queerspace_ prefix on purpose: signing out must not lose a member's unsent block. */
export const PENDING_BLOCKS_KEY = 'qs_pending_blocks';
const CACHE = STORAGE_KEYS.BLOCKED_IDS.current;
/** The uid the cached list belongs to. Both names start with queerspace_blocked_ids, so switching accounts forgets them with the list. */
const OWNER_KEY = `${CACHE}_owner`;
const UNCLAIMED_KEY = `${CACHE}_unclaimed`;

const unique = (ids: unknown[]): string[] => [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
const parse = <T,>(raw: string | null, fallback: T): T => {
  try { return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
};
const listAt = (raw: string | null): string[] => {
  const value = parse<unknown>(raw, []);
  return Array.isArray(value) ? unique(value) : [];
};
const cached = () => listAt(getStorageItem(CACHE, STORAGE_KEYS.BLOCKED_IDS.legacies));
const unclaimed = () => listAt(getStorageItem(UNCLAIMED_KEY));
const owner = () => getStorageItem(OWNER_KEY) || null;
const allPending = (): Record<string, string[]> => {
  const value = parse<unknown>(getStorageItem(PENDING_BLOCKS_KEY), {});
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string[]>) : {};
};

export const pendingBlocks = (uid: string): string[] => unique(allPending()[uid] ?? []);

function setPending(uid: string, ids: string[]): void {
  const all = allPending();
  if (ids.length) all[uid] = unique(ids); else delete all[uid];
  setStorageItem(PENDING_BLOCKS_KEY, JSON.stringify(all));
}

/** For a guest who signs out: the account cannot be reached again, so nothing is kept for it. */
export const dropPendingBlocks = (uid: string): void => setPending(uid, []);

/** Everyone to hide for this account on this device, before or without the cloud. */
export function blocksOnThisDevice(uid: string | null): string[] {
  const held = owner();
  return unique([...(held === null || held === uid ? cached() : []), ...unclaimed(), ...(uid ? pendingBlocks(uid) : [])]);
}

/** Records a block on this device at once. flushPendingBlocks sends it. */
export function recordBlock(uid: string | null, memberId: string): void {
  if (!memberId) return;
  if (!uid) {
    setStorageItem(UNCLAIMED_KEY, JSON.stringify(unique([...unclaimed(), memberId])));
    return;
  }
  setPending(uid, [...pendingBlocks(uid), memberId]);
  // An ownerless list from an older version is left for reconcileBlocks to judge; the new block is safe in `pending` either way.
  if (owner() === uid || (owner() === null && cached().length === 0)) {
    setStorageItem(CACHE, JSON.stringify(unique([...cached(), memberId])));
    setStorageItem(OWNER_KEY, uid);
  }
}

interface ProfileEvidence { displayName?: string; birthDate?: string; profileComplete?: boolean }

/** Whether the profile this device held BEFORE reading the cloud is this account's own: same finished pseudonym, and no differing birthday. */
export function deviceBelongsTo(local: ProfileEvidence | null, cloud: ProfileEvidence): boolean {
  return Boolean(local?.profileComplete === true && cloud.displayName && local.displayName === cloud.displayName
    && (!local.birthDate || !cloud.birthDate || local.birthDate === cloud.birthDate));
}

/**
 * Call once the account's cloud list has been read. Queues whatever this account blocked that the cloud does not have, and returns
 * everyone to hide. `proven` (deviceBelongsTo) only matters for an ownerless list from an older version.
 */
export function reconcileBlocks(uid: string, cloud: string[], proven: boolean): string[] {
  const held = owner();
  let mine: string[] = [];
  if (held === uid || (held === null && proven)) mine = cached();
  else if (held === null) setStorageItem(UNCLAIMED_KEY, JSON.stringify(unique([...unclaimed(), ...cached().filter((id) => !cloud.includes(id))])));
  else setStorageItem(UNCLAIMED_KEY, '[]'); // another account's leftovers: they are in its own cloud list or its own `pending`

  const missing = mine.filter((id) => !cloud.includes(id));
  if (missing.length) setPending(uid, [...pendingBlocks(uid), ...missing]);
  setStorageItem(CACHE, JSON.stringify(unique([...cloud, ...pendingBlocks(uid)])));
  setStorageItem(OWNER_KEY, uid);
  return blocksOnThisDevice(uid);
}

const settingsRef = (db: Firestore, uid: string) => sdk.doc(db, 'users', uid, 'private', 'settings');

/**
 * Adds this account's pending blocks to its cloud list. Returns whether nothing is left to send. Offline, the promise waits for the
 * connection; the blocks stay in `pending` until the server answers, so closing the app loses nothing. The rules only let the owner write,
 * so even a stale caller cannot put these into another account.
 */
export async function flushPendingBlocks(db: Firestore, uid: string): Promise<boolean> {
  const ids = pendingBlocks(uid);
  if (!ids.length) return true;
  const ref = settingsRef(db, uid);
  const change = { blockedPartnerIds: sdk.arrayUnion(...ids), updatedAt: sdk.serverTimestamp() };
  try {
    try {
      await sdk.updateDoc(ref, change);
    } catch (error) {
      if ((await sdk.getDocFromServer(ref)).exists()) throw error;
      await sdk.setDoc(ref, { ...change, createdAt: sdk.serverTimestamp() }, { merge: true });
    }
    setPending(uid, pendingBlocks(uid).filter((id) => !ids.includes(id)));
    return true;
  } catch (error) {
    console.warn('[Blocks] Not synced yet:', error);
    return false;
  }
}

/** For a start that could not read the account: reads it from the server (never from a cache) and reconciles. Null if still unreachable. */
export async function reconcileFromServer(db: Firestore, uid: string, local: ProfileEvidence | null): Promise<string[] | null> {
  try {
    const [profile, settings] = await Promise.all([sdk.getDocFromServer(sdk.doc(db, 'users', uid, 'public', 'profile')), sdk.getDocFromServer(settingsRef(db, uid))]);
    const birth = settings.data()?.birthDate;
    const proven = deviceBelongsTo(local, {
      displayName: profile.data()?.profileComplete === true ? String(profile.data()?.displayName ?? '') : undefined,
      birthDate: birth instanceof sdk.Timestamp ? birth.toDate().toISOString().slice(0, 10) : undefined,
    });
    return reconcileBlocks(uid, listAt(JSON.stringify(settings.data()?.blockedPartnerIds ?? [])), proven);
  } catch {
    return null;
  }
}
