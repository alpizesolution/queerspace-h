import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, signInAnonymously, signOut, onAuthStateChanged, User, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { dropPendingBlocks, flushPendingBlocks } from '../services/blockSync.ts';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { Analytics, initializeAnalytics, isSupported as isAnalyticsSupported, logEvent } from 'firebase/analytics';


const getViteFirebaseEnvVar = (key: string): string | undefined => {
  switch (key) {
    case 'VITE_FIREBASE_API_KEY': return import.meta.env.VITE_FIREBASE_API_KEY;
    case 'VITE_FIREBASE_AUTH_DOMAIN': return import.meta.env.VITE_FIREBASE_AUTH_DOMAIN;
    case 'VITE_FIREBASE_DATABASE_URL': return import.meta.env.VITE_FIREBASE_DATABASE_URL;
    case 'VITE_FIREBASE_PROJECT_ID': return import.meta.env.VITE_FIREBASE_PROJECT_ID;
    case 'VITE_FIREBASE_STORAGE_BUCKET': return import.meta.env.VITE_FIREBASE_STORAGE_BUCKET;
    case 'VITE_FIREBASE_MESSAGING_SENDER_ID': return import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID;
    case 'VITE_FIREBASE_APP_ID': return import.meta.env.VITE_FIREBASE_APP_ID;
    case 'VITE_FIREBASE_MEASUREMENT_ID': return import.meta.env.VITE_FIREBASE_MEASUREMENT_ID;
    case 'VITE_FIREBASE_APPCHECK_SITE_KEY': return import.meta.env.VITE_FIREBASE_APPCHECK_SITE_KEY;
    default: return undefined;
  }
};

const getEnvVar = (key: string): string | undefined => {
  if (typeof import.meta !== 'undefined' && import.meta.env) {
    return getViteFirebaseEnvVar(key);
  }
  if (typeof process !== 'undefined' && process.env) {
    return process.env[key];
  }
  return undefined;
};

const firebaseConfig = {
  apiKey: getEnvVar('VITE_FIREBASE_API_KEY'),
  authDomain: getEnvVar('VITE_FIREBASE_AUTH_DOMAIN'),
  databaseURL: getEnvVar('VITE_FIREBASE_DATABASE_URL'),
  projectId: getEnvVar('VITE_FIREBASE_PROJECT_ID'),
  storageBucket: getEnvVar('VITE_FIREBASE_STORAGE_BUCKET'),
  messagingSenderId: getEnvVar('VITE_FIREBASE_MESSAGING_SENDER_ID'),
  appId: getEnvVar('VITE_FIREBASE_APP_ID'),
  measurementId: getEnvVar('VITE_FIREBASE_MEASUREMENT_ID'),
};


export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
  firebaseConfig.projectId &&
  firebaseConfig.apiKey !== 'your-api-key'
);

const app = isFirebaseConfigured
  ? (getApps().length ? getApp() : initializeApp(firebaseConfig))
  : null;

// App Check proves requests come from this website (not a script), so Firestore can
// reject bots once enforcement is switched on in the Firebase Console.
// Turned on by setting VITE_FIREBASE_APPCHECK_SITE_KEY (a reCAPTCHA Enterprise / Google Cloud
// Fraud Defense website key; classic reCAPTCHA v3 keys are deprecated).
const appCheckSiteKey = getEnvVar('VITE_FIREBASE_APPCHECK_SITE_KEY');
export const isAppCheckEnabled = Boolean(
  app && appCheckSiteKey && typeof window !== 'undefined' && getEnvVar('VITE_USE_FIREBASE_EMULATOR') !== 'true'
);
if (app && isAppCheckEnabled && appCheckSiteKey) {
  try {
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.warn('[AppCheck] Could not start:', err);
  }
}

export const auth = app ? getAuth(app) : null;
export const db = app ? getFirestore(app) : null;

// Local development only: VITE_USE_FIREBASE_EMULATOR=true points the app at the Firebase emulators.
if (auth && db && getEnvVar('VITE_USE_FIREBASE_EMULATOR') === 'true') {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

// Google Analytics (GA4 through Firebase) for visitor counts and realtime views.
// Turned on by setting VITE_FIREBASE_MEASUREMENT_ID; off in emulator mode and on /admin.
let analytics: Analytics | null = null;
const analyticsReady: Promise<Analytics | null> =
  app &&
  firebaseConfig.measurementId &&
  typeof window !== 'undefined' &&
  getEnvVar('VITE_USE_FIREBASE_EMULATOR') !== 'true' &&
  !/^\/admin\/?$/.test(window.location.pathname)
    ? isAnalyticsSupported()
        // No automatic page view: logScreenView records every screen, including the first.
        .then((ok) => (analytics = ok ? initializeAnalytics(app, { config: { send_page_view: false } }) : null))
        .catch((err) => {
          console.warn('[Analytics] Could not start:', err);
          return null;
        })
    : Promise.resolve(null);

// Campaign tags on the address the visit arrived on, read before the app tidies the address. Only these are kept,
// because the rest of a query can name a profile or a post.
const campaignQuery = (() => {
  if (typeof window === 'undefined') return '';
  const kept = [...new URLSearchParams(window.location.search)].filter(([name]) =>
    /^(utm_(source|medium|campaign|term|content|id)|gclid|dclid|gbraid|wbraid)$/.test(name),
  );
  return kept.length ? `?${new URLSearchParams(kept)}` : '';
})();
let campaignSent = false;

/** Records a screen in Analytics. The app has no URL routes, so each view counts as a page. */
export function logScreenView(screen: string): void {
  analyticsReady.then((a) => {
    if (!a) return;
    // The first page view carries the campaign tags, which is how Analytics credits the visit to a campaign.
    const query = campaignSent ? '' : campaignQuery;
    campaignSent = true;
    logEvent(a, 'page_view', { page_title: screen, page_location: `${window.location.origin}/${query}#${screen}` });
  });
}

// The sign-in that is under way, if any. Several parts of the app ask at once on a first visit, and each separate
// signInAnonymously call made before the first one finishes creates another account.
let pendingAnonymousSignIn: Promise<User> | null = null;

// The anonymous (guest) account is created only when a visitor has CHOSEN to be here as a new member or a guest. Until then, a device with no
// saved session shows the Welcome screen and must not quietly get an account: a returning member who then signed in to their real account
// would leave an unused anonymous one behind on every visit. main.tsx holds sign-in for the member app; the Welcome screen opens it. A session
// that was restored from this device is always returned, held or not. The default is OPEN, so nothing else (admin page, tests) changes.
let anonymousSignInAllowed = true;
export function holdAnonymousSignIn(): void { anonymousSignInAllowed = false; }
export function allowAnonymousSignIn(): void { anonymousSignInAllowed = true; }
export function isAnonymousSignInAllowed(): boolean { return anonymousSignInAllowed; }

/**
 * The signed-in user, creating a guest account if there is none and a guest account is allowed yet.
 * Returns null when there is no user: Firebase is not set up, sign-in failed, OR the visitor has not chosen yet. Every caller already treats
 * null as "no cloud session right now" (offline, retry later) and not as a finding about the person, so a held sign-in is safe for them.
 */
export async function ensureAnonymousAuth(): Promise<User | null> {
  if (!auth) return null;

  try {
    if (typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
    if (auth.currentUser) {
      return auth.currentUser;
    }
    if (!anonymousSignInAllowed) return null;

    // Everyone who arrives while this runs shares it. It is cleared afterwards, so a failure can be retried.
    pendingAnonymousSignIn ??= signInAnonymously(auth)
      .then((cred) => cred.user)
      .finally(() => { pendingAnonymousSignIn = null; });
    return await pendingAnonymousSignIn;
  } catch (err) {
    console.warn('Firebase Anonymous Sign-In failed or pending setup:', err);
    return null;
  }
}

/** Which reactions the previous member chose on Echoes and in the room: private to them, so the next account does not see them. */
const PRIVATE_REACTION_KEYS = ['qs_unsaid_reacted', 'qs_room_reacted'];

/** Forgets the profile this device holds for the previous member (profile, blocked list, onboarding marks, Purity Test score), so an account that signs in starts from its own cloud copy. */
export function forgetMemberOnThisDevice(): void {
  try {
    const store = window.localStorage;
    for (const key of Object.keys(store)) {
      if (/^(queerspace|hiraya|vespera)_(user_prefs|blocked_ids|age_restricted|age_review_requested|onboarding|username_settle|sapphic_purity_result|moderation_reports)/.test(key) || PRIVATE_REACTION_KEYS.includes(key)) store.removeItem(key);
    }
  } catch { /* storage may be blocked; the new session is still separate */ }
}

/**
 * Ends this device's session and forgets what it kept locally (profile, blocked list, preferences), then reloads so the app starts clean
 * (a device with no session shows the Welcome screen). A guest has no password to come back with, so callers must have asked first; a member
 * can sign back in with their username and password.
 */
export async function signOutMember(): Promise<void> {
  // A member's unsent blocks get a moment to be saved (and stay filed under the account if they cannot be). A guest's account is
  // gone after this, so nothing is kept for it.
  const leaving = auth?.currentUser;
  if (leaving && db) {
    if (leaving.isAnonymous) dropPendingBlocks(leaving.uid);
    else await Promise.race([flushPendingBlocks(db, leaving.uid), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }
  try { if (auth) await signOut(auth); } catch (err) { console.warn('Sign-out failed:', err); }
  try {
    const store = window.localStorage;
    for (const key of Object.keys(store)) if (/^(queerspace|hiraya|vespera)_/.test(key) || PRIVATE_REACTION_KEYS.includes(key)) store.removeItem(key);
  } catch { /* storage may be blocked; the new session is still separate */ }
  window.location.assign('/');
}

export function subscribeAuthState(callback: (user: User | null) => void): () => void {
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    isAnonymous?: boolean | null;
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid || null,
      isAnonymous: auth?.currentUser?.isAnonymous || null,
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
