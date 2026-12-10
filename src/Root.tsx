import React, { useEffect, useState } from 'react';
import App from './App.tsx';
import { SignInScreen, WelcomeScreen } from './components/AuthScreens.tsx';
import { allowAnonymousSignIn, auth, isFirebaseConfigured } from './lib/firebase.ts';
import { ACCOUNT_CHOICE_PENDING, ONBOARDING_KEY, entryStageFor } from './services/entryStage.ts';
import { setStorageItem } from './utils/storage.ts';

type Stage = 'resolving' | 'welcome' | 'signin' | 'app';

/**
 * The member app's front door. It waits for Firebase to restore this device's saved session, then either opens the app (a guest or member who
 * was here before) or shows Welcome. The guest account is created only when Get Started or Continue as Guest is chosen: signing in never
 * leaves an unused anonymous account behind, and an account holder opening QUEERSPACE on a new phone is never handed a stranger's uid first.
 */
export default function Root() {
  const [stage, setStage] = useState<Stage>(() => (isFirebaseConfigured ? 'resolving' : 'app'));

  useEffect(() => {
    if (stage !== 'resolving') return;
    let live = true;
    void (async () => {
      try { await auth?.authStateReady?.(); } catch { /* treated as no session */ }
      if (!live) return;
      const next = entryStageFor({ configured: isFirebaseConfigured, hasSession: Boolean(auth?.currentUser) });
      if (next === 'app') allowAnonymousSignIn();
      setStage(next);
    })();
    return () => { live = false; };
  }, [stage]);

  const enter = (pendingChoice: boolean) => {
    setStorageItem(ONBOARDING_KEY, pendingChoice ? ACCOUNT_CHOICE_PENDING : '');
    allowAnonymousSignIn();
    setStage('app');
  };

  if (stage === 'resolving') return null; // the splash is still covering the page
  if (stage === 'welcome') return <WelcomeScreen onGetStarted={() => enter(true)} onGuest={() => enter(false)} onSignIn={() => setStage('signin')} />;
  if (stage === 'signin') return <SignInScreen onBack={() => setStage('welcome')} onGuest={() => enter(false)} onSignedIn={() => window.location.assign('/')} />;
  return <App />;
}
