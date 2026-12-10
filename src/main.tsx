import { lazy, Suspense } from 'react';
import {createRoot} from 'react-dom/client';
import Root from './Root.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { QuotaNotice } from './components/QuotaNotice.tsx';
import './index.css';
import { hideSplash } from './utils/splash.ts';
import { auth, holdAnonymousSignIn, isFirebaseConfigured } from './lib/firebase.ts';
import { unlockAudioOnFirstTap } from './utils/sound.ts';
import { installQuotaWatch } from './utils/quotaGuard.ts';
import { captureAcquisitionSource } from './utils/acquisition.ts';
import PurityTestPage from './components/PurityTestPage.tsx';

installQuotaWatch();

// The admin page is its own bundle, so regular visitors never download it.
const AdminApp = lazy(() => import('./admin/AdminApp.tsx'));
const isAdminRoute = /^\/admin\/?$/.test(window.location.pathname);
const isPurityTestRoute = /^\/purity-test\/?$/.test(window.location.pathname);

// The member app does not create a guest account on its own: the Welcome screen does, once the visitor has chosen (see Root.tsx). The admin page
// is untouched, and a saved session is always restored.
if (!isAdminRoute && isFirebaseConfigured) holdAnonymousSignIn();

// Remember where a first-time visitor came from (?ref=, referring site) before anything is saved on this device.
if (!isAdminRoute && !isPurityTestRoute) captureAcquisitionSource();

// /admin installs as its own home-screen app ("QS Admin") that opens straight to the dashboard.
if (isAdminRoute) {
  document.querySelectorAll<HTMLLinkElement>('link[rel="manifest"]').forEach((link, i) => {
    if (i === 0) link.href = '/admin.webmanifest';
    else link.remove();
  });
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', 'QS Admin');
  // iPhone home-screen apps get their own storage, so the admin's Google sign-in from Safari
  // doesn't carry over, and signing in inside one can't finish. Without this meta (and with
  // display: minimal-ui, which iOS treats as "browser"), the QS Admin icon opens in Safari and
  // shares its sign-in. Android and desktop still install it as an app window.
  document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.remove();
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    {isPurityTestRoute ? <PurityTestPage /> : isAdminRoute ? (
      <Suspense fallback={null}>
        <AdminApp />
      </Suspense>
    ) : (
      <Root />
    )}
    <QuotaNotice />
  </ErrorBoundary>
);

// Admins skip the brand moment. Everyone else sees the splash for at least 3 seconds, and for as long as it takes Firebase to restore
// the saved sign-in (authStateReady settles for signed-in and signed-out visitors alike; it does not wait for the network) and React
// to draw its first frame.
const authRestored = typeof auth?.authStateReady === 'function' ? auth.authStateReady() : Promise.resolve();
const firstFrame = new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
void hideSplash(isAdminRoute ? { minMs: 0, ready: firstFrame } : { ready: Promise.all([authRestored, firstFrame]) });
unlockAudioOnFirstTap();
