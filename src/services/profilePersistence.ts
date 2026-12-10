import { doc, getDoc, setDoc, serverTimestamp, Timestamp, deleteField } from 'firebase/firestore';
import { db, auth, isFirebaseConfigured, handleFirestoreError, OperationType } from '../lib/firebase.ts';
import { UserPreferences } from '../types.ts';
import { getStorageItem, setStorageItem, STORAGE_KEYS } from '../utils/storage.ts';
import { formatSyncFeedback, StorageOperationResult } from '../utils/sync-feedback.ts';
import { isValidAvatar } from '../utils/avatar.ts';
import { INTENTION_LABELS, SEXUAL_ORIENTATIONS, GENDER_IDENTITIES } from '../utils/matching-logic.ts';
import { backgroundToStore, parseBackground } from '../utils/profileBackground.ts';
import { calculateAge } from '../utils/ageEligibility.ts';

export interface ProfileLoadResult {
  prefs: UserPreferences;
  source: 'cloud' | 'local';
  fromCloudSuccess: boolean;
  /** Blocked IDs saved in the cloud (merge with this device's list; never shrink it). */
  blockedPartnerIds?: string[];
  /** True when the cloud already holds the member's birthday (which is then never rewritten from the client). */
  cloudHasBirthDate?: boolean;
  /** True when the cloud holds a public profile. False for an account that so far only has its private record (a birthday). */
  cloudHasProfile?: boolean;
  /** The name on a COMPLETED cloud profile: an existing pseudonym, usable as it is without being reserved again. */
  cloudDisplayName?: string;
  /** True when the cloud could not be read at all, so "no profile found" is not known. Not the same as an account with no profile. */
  cloudError?: boolean;
}

/**
 * Normalizes and validates public profile fields to match strict Firestore security rules
 */
export function buildPublicProfilePayload(prefs: UserPreferences) {
  return {
    displayName: (prefs.displayName?.trim() || 'Anonymous WLW').slice(0, 30),
    pronouns: (prefs.pronouns?.trim() || 'she/her').slice(0, 20),
    intention: prefs.intention || 'open',
    region: prefs.region || 'Anywhere / Worldwide',
    topics: (prefs.topics || []).slice(0, 8),
    // Age is never stored on the public profile (the trusted API serves it to opted-in chat partners).
    // Clearing the field also scrubs any legacy value on the next save.
    age: deleteField(),
    showAgeOnProfile: prefs.showAgeOnProfile === true,
    aboutMe: (prefs.aboutMe || '').trim().slice(0, 160),
    myVibe: (prefs.myVibe || '').slice(0, 24),
    personalStyle: (prefs.personalStyle || '').slice(0, 24),
    // Only the small setting is stored (never media); no background (or a reset) removes the field.
    background: backgroundToStore(prefs.background) ?? deleteField(),
    // Public SOGIE values are included only when that exact field is opted into visibility.
    sexualOrientation: prefs.showSexualOrientationOnProfile && prefs.sexualOrientation
      ? (prefs.sexualOrientation === 'Self-described' ? (prefs.sexualOrientationCustom ?? '') : prefs.sexualOrientation || '').trim().slice(0, 40)
      : deleteField(),
    genderIdentity: prefs.showGenderIdentityOnProfile && prefs.genderIdentity
      ? (prefs.genderIdentity === 'Self-described' ? (prefs.genderIdentityCustom ?? '') : prefs.genderIdentity || '').trim().slice(0, 40)
      : deleteField(),
    genderExpression: prefs.showGenderExpressionOnProfile && prefs.genderExpression?.length
      ? prefs.genderExpression.slice(0, 8)
      : deleteField(),
    profileComplete: prefs.profileComplete === true,
    ...(isValidAvatar(prefs.avatar) ? { avatar: prefs.avatar } : {}),
    ...(typeof prefs.showGenderExpressionOnProfile === 'boolean'
      ? { showGenderExpressionOnProfile: prefs.showGenderExpressionOnProfile }
      : {}),
    ...(typeof prefs.showSexualOrientationOnProfile === 'boolean'
      ? { showSexualOrientationOnProfile: prefs.showSexualOrientationOnProfile }
      : {}),
    ...(typeof prefs.showGenderIdentityOnProfile === 'boolean'
      ? { showGenderIdentityOnProfile: prefs.showGenderIdentityOnProfile }
      : {}),
    ...(typeof prefs.showSogieOnProfile === 'boolean'
      ? { showSogieOnProfile: prefs.showSogieOnProfile }
      : {}),
    ...(typeof prefs.showLocationOnProfile === 'boolean'
      ? { showLocationOnProfile: prefs.showLocationOnProfile }
      : {}),
    updatedAt: serverTimestamp(),
  };
}

/**
 * Normalizes private settings payload (SOGIE, exact location, filters, blocklist)
 */
export function buildPrivateSettingsPayload(
  prefs: UserPreferences,
  blockedPartnerIds: string[] = [],
  /** Only the first submission sends the birthday; afterwards it is immutable and corrected through the reviewed API. */
  options: { withBirthDate?: boolean } = {}
) {
  return {
    exactLocation: prefs.locationSelection?.[0] || prefs.region || '',
    // One field in the rules: a listed option, or the person's own words when self-described.
    sexualOrientation:
      prefs.sexualOrientation === 'Self-described' ? prefs.sexualOrientationCustom?.trim() || '' : prefs.sexualOrientation || '',
    genderExpression: prefs.genderExpression || [],
    genderIdentity: prefs.genderIdentity === 'Self-described' ? prefs.genderIdentityCustom?.trim() || '' : prefs.genderIdentity || '',
    preferredGenderExpressions: prefs.preferredGenderExpressions || [],
    ...(options.withBirthDate && prefs.birthDate ? { birthDate: Timestamp.fromDate(new Date(`${prefs.birthDate}T00:00:00.000Z`)) } : {}),
    blockedPartnerIds: blockedPartnerIds || [],
    updatedAt: serverTimestamp(),
  };
}

/**
 * The cloud-stored content of a save, without timestamps. Equal signatures mean a cloud write
 * would change nothing, so it can be skipped (no reads, no writes).
 */
export function cloudProfileSignature(prefs: UserPreferences, blockedPartnerIds: string[] = []): string {
  const { updatedAt: _p, ...pub } = buildPublicProfilePayload(prefs);
  const { updatedAt: _s, ...priv } = buildPrivateSettingsPayload(prefs, blockedPartnerIds);
  return JSON.stringify([pub, priv]);
}

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined;
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const flag = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);

/**
 * Layers what the cloud holds over this device's copy. Only fields the cloud actually stores (and
 * that are valid) replace local values; everything else, like age and filter switches that the
 * rules don't let us store yet, is kept from the device instead of being reset.
 */
export function mergeCloudProfile(
  local: UserPreferences,
  publicData: Record<string, unknown>,
  privateData: Record<string, unknown>
): UserPreferences {
  const merged: UserPreferences = { ...local };
  const set = <K extends keyof UserPreferences>(key: K, value: UserPreferences[K] | undefined) => {
    if (value !== undefined) merged[key] = value;
  };

  set('displayName', text(publicData.displayName));
  set('avatar', isValidAvatar(publicData.avatar) ? publicData.avatar : undefined);
  set('pronouns', text(publicData.pronouns));
  const intention = text(publicData.intention);
  if (intention && intention in INTENTION_LABELS) merged.intention = intention as UserPreferences['intention'];
  set('region', text(publicData.region));
  set('topics', strings(publicData.topics));
  set('aboutMe', typeof publicData.aboutMe === 'string' ? publicData.aboutMe.slice(0, 160) : undefined);
  set('myVibe', text(publicData.myVibe));
  set('personalStyle', text(publicData.personalStyle));
  // A background that is gone from the cloud (a reset on another device) is gone here too; a malformed one is the default look.
  merged.background = parseBackground(publicData.background);
  set('profileComplete', flag(publicData.profileComplete));
  set('showGenderExpressionOnProfile', flag(publicData.showGenderExpressionOnProfile));
  set('showAgeOnProfile', flag(publicData.showAgeOnProfile));
  set('showSexualOrientationOnProfile', flag(publicData.showSexualOrientationOnProfile));
  set('showGenderIdentityOnProfile', flag(publicData.showGenderIdentityOnProfile));
  set('showSogieOnProfile', flag(publicData.showSogieOnProfile));
  // Public SOGIE fields are restored only when they were explicitly shared.
  set('sexualOrientation', text(publicData.sexualOrientation));
  set('genderIdentity', text(publicData.genderIdentity));
  set('genderExpression', strings(publicData.genderExpression) as UserPreferences['genderExpression'] | undefined);
  set('showLocationOnProfile', flag(publicData.showLocationOnProfile));

  const orientation = text(privateData.sexualOrientation);
  if (orientation) {
    if (SEXUAL_ORIENTATIONS.includes(orientation) && orientation !== 'Self-described') {
      merged.sexualOrientation = orientation;
      merged.sexualOrientationCustom = undefined;
    } else {
      merged.sexualOrientation = 'Self-described';
      merged.sexualOrientationCustom = orientation === 'Self-described' ? local.sexualOrientationCustom : orientation;
    }
  }
  const expression = strings(privateData.genderExpression);
  if (expression) merged.genderExpression = expression as UserPreferences['genderExpression'];
  const identity = text(privateData.genderIdentity);
  if (identity) {
    if (GENDER_IDENTITIES.includes(identity) && identity !== 'Self-described') {
      merged.genderIdentity = identity;
      merged.genderIdentityCustom = undefined;
    } else {
      merged.genderIdentity = 'Self-described';
      merged.genderIdentityCustom = identity;
    }
  }
  const preferred = strings(privateData.preferredGenderExpressions);
  if (preferred) merged.preferredGenderExpressions = preferred;
  const birthDate = privateData.birthDate;
  if (birthDate instanceof Timestamp) merged.birthDate = birthDate.toDate().toISOString().slice(0, 10);
  const area = text(privateData.exactLocation);
  if (area && !local.locationSelection?.length) merged.locationSelection = [area];

  return merged;
}

/**
 * Saves profile to local storage and attempts cloud save to Firestore under the authenticated UID
 */
export async function saveAnonymousProfile(
  prefs: UserPreferences,
  blockedPartnerIds: string[] = [],
  /** false: save on this device only (nothing the cloud stores has changed). */
  cloud = true,
  /** withBirthDate: the member is submitting their birthday for the first time. */
  options: { withBirthDate?: boolean } = {}
): Promise<StorageOperationResult> {
  let localSaved = false;
  try {
    setStorageItem(STORAGE_KEYS.USER_PREFS.current, JSON.stringify(prefs));
    setStorageItem(STORAGE_KEYS.BLOCKED_IDS.current, JSON.stringify(blockedPartnerIds));
    localSaved = true;
  } catch (err) {
    localSaved = false;
  }

  const currentUser = auth?.currentUser;
  const canCloudSave = isFirebaseConfigured && Boolean(db) && Boolean(currentUser);

  if (!cloud || !canCloudSave || !currentUser || !db) {
    return formatSyncFeedback('Profile', localSaved, false, false, null);
  }

  const uid = currentUser.uid; // Always use authenticated UID
  let cloudSuccess = false;
  let cloudErrorMsg: string | null = null;

  try {
    const publicRef = doc(db, 'users', uid, 'public', 'profile');
    const privateRef = doc(db, 'users', uid, 'private', 'settings');

    const publicPayload = buildPublicProfilePayload(prefs);
    const privatePayload = buildPrivateSettingsPayload(prefs, blockedPartnerIds, options);

    // Save public profile. createdAt is stamped once, so the admin page can chart new members.
    const existingPublicSnap = await getDoc(publicRef);
    // A finished profile is never turned back into an unfinished one: that only happens when something saves without having read it.
    if (existingPublicSnap.exists() && existingPublicSnap.data()?.profileComplete === true && prefs.profileComplete !== true) {
      throw new Error('Refusing to replace a completed profile with an unfinished one.');
    }
    const joined = existingPublicSnap.exists() && existingPublicSnap.data()?.createdAt;
    await setDoc(publicRef, joined ? publicPayload : { ...publicPayload, createdAt: serverTimestamp() }, { merge: true });

    // Check if private doc exists to safely set createdAt vs update
    const existingPrivateSnap = await getDoc(privateRef);
    if (!existingPrivateSnap.exists()) {
      await setDoc(privateRef, {
        ...privatePayload,
        createdAt: serverTimestamp(),
      });
    } else {
      await setDoc(privateRef, privatePayload, { merge: true });
    }

    cloudSuccess = true;
  } catch (err: unknown) {
    cloudSuccess = false;
    cloudErrorMsg = err instanceof Error ? err.message : String(err);
    console.warn('[ProfilePersistence] Cloud save notice:', cloudErrorMsg);
  }

  return formatSyncFeedback('Profile', localSaved, true, cloudSuccess, cloudErrorMsg);
}

/**
 * Puts the birthday on the member's private cloud record by itself, without the profile.
 *
 * Profiles, connection requests and other adult-only features are decided on the server from this one field. It used to be
 * sent only as part of a full profile save, so a save that failed or was skipped (a name that is taken, no connection, a new
 * anonymous account on a device that still holds the old profile) left the member an adult on their phone and unknown to the
 * server, with no way out. This writes just the birthday. A birthday the cloud already holds is never touched (the rules
 * forbid changing it), and anything under 18 is refused by the rules.
 * Returns true when the cloud holds a birthday afterwards.
 */
export async function saveBirthDateOnly(birthDate: string | undefined): Promise<boolean> {
  const currentUser = auth?.currentUser;
  if (!isFirebaseConfigured || !db || !currentUser || !birthDate) return false;
  try {
    const privateRef = doc(db, 'users', currentUser.uid, 'private', 'settings');
    const existing = await getDoc(privateRef);
    if (existing.exists() && existing.data()?.birthDate instanceof Timestamp) return true;
    const stamp = Timestamp.fromDate(new Date(`${birthDate}T00:00:00.000Z`));
    if (existing.exists()) await setDoc(privateRef, { birthDate: stamp, updatedAt: serverTimestamp() }, { merge: true });
    else await setDoc(privateRef, { birthDate: stamp, blockedPartnerIds: [], createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    return true;
  } catch (err: unknown) {
    console.warn('[ProfilePersistence] Birthday sync notice:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

/**
 * Restores the user profile for the current anonymous session UID, falling back to local storage
 */
export async function loadAnonymousProfile(): Promise<ProfileLoadResult> {
  const localSavedPrefsStr = getStorageItem(STORAGE_KEYS.USER_PREFS.current, STORAGE_KEYS.USER_PREFS.legacies);
  let localPrefs: UserPreferences | null = null;
  if (localSavedPrefsStr) {
    try {
      localPrefs = JSON.parse(localSavedPrefsStr);
    } catch {
      localPrefs = null;
    }
  }

  const defaultLocal: UserPreferences = localPrefs || {
    displayName: 'Lavender Sapphire',
    pronouns: 'she/her',
    intention: 'open',
    topics: [],
    region: 'Anywhere / Worldwide',
  };

  const currentUser = auth?.currentUser;
  if (!isFirebaseConfigured || !db || !currentUser) {
    return {
      prefs: defaultLocal,
      source: 'local',
      fromCloudSuccess: false,
    };
  }

  try {
    const uid = currentUser.uid;
    const publicRef = doc(db, 'users', uid, 'public', 'profile');
    const privateRef = doc(db, 'users', uid, 'private', 'settings');

    const [publicSnap, privateSnap] = await Promise.all([
      getDoc(publicRef),
      getDoc(privateRef),
    ]);

    // "Nothing there" answered from this device's cache (offline) is not proof that the account has nothing.
    if ([publicSnap, privateSnap].some((snap) => !snap.exists() && snap.metadata?.fromCache)) {
      return { prefs: defaultLocal, source: 'local', fromCloudSuccess: false, cloudError: true };
    }

    if (!publicSnap.exists() && !privateSnap.exists()) {
      return {
        prefs: defaultLocal,
        source: 'local',
        fromCloudSuccess: false,
      };
    }

    const publicData = publicSnap.exists() ? publicSnap.data() : {};
    const privateData = privateSnap.exists() ? privateSnap.data() : {};

    const restoredPrefs = mergeCloudProfile(defaultLocal, publicData, privateData);

    // Cache to local storage
    setStorageItem(STORAGE_KEYS.USER_PREFS.current, JSON.stringify(restoredPrefs));

    return {
      prefs: restoredPrefs,
      source: 'cloud',
      fromCloudSuccess: true,
      blockedPartnerIds: strings(privateData.blockedPartnerIds) ?? [],
      cloudHasBirthDate: privateData.birthDate instanceof Timestamp,
      cloudHasProfile: publicSnap.exists(),
      cloudDisplayName: publicData.profileComplete === true ? text(publicData.displayName) : undefined,
    };
  } catch (err: unknown) {
    console.warn('[ProfilePersistence] Error loading cloud profile:', err);
    return {
      prefs: defaultLocal,
      source: 'local',
      fromCloudSuccess: false,
      cloudError: true,
    };
  }
}
