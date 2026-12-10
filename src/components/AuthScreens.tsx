import React, { useState } from 'react';
import { ArrowLeft, MoonStar, UserRound, UserRoundCheck } from 'lucide-react';
import { CreateAccountForm, SignInForm } from './AccountForms.tsx';

/** Same surface as the birthday step, so the first minutes feel like one flow. */
const Shell: React.FC<{ children: React.ReactNode; testId: string }> = ({ children, testId }) => (
  <div data-testid={testId} className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-ink px-4 py-6 text-fg">
    <section className="my-auto w-full max-w-md rounded-3xl border border-line bg-surface p-6 shadow-2xl sm:p-8">{children}</section>
  </div>
);

interface WelcomeProps { onGetStarted: () => void; onSignIn: () => void; onGuest: () => void }

/** First screen on a device with no session. Nothing is created until one of these is chosen. */
export const WelcomeScreen: React.FC<WelcomeProps> = ({ onGetStarted, onSignIn, onGuest }) => (
  <Shell testId="welcome-screen">
    <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-raised"><MoonStar className="h-6 w-6 text-berry" aria-hidden="true" /></div>
    <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-subtle">QUEERSPACE</p>
    <h1 className="mb-2 font-display text-2xl text-fg sm:text-3xl">Welcome</h1>
    <p className="mb-6 text-sm leading-6 text-muted">An anonymous, caring space for sapphic and queer women in the Philippines.</p>
    <div className="space-y-3">
      <button type="button" onClick={onGetStarted} className="btn btn-primary h-12 w-full">Get Started</button>
      <button type="button" onClick={onSignIn} className="btn btn-secondary h-12 w-full">Sign In</button>
      <button type="button" onClick={onGuest} className="btn btn-ghost h-12 w-full">Continue as Guest</button>
    </div>
    <p className="mt-4 text-xs leading-5 text-subtle">As a guest, you don’t need a login. Your profile may not be available on another device.</p>
  </Shell>
);

/** Returning member on a device with no session: sign in, or back. */
export const SignInScreen: React.FC<{ onBack: () => void; onGuest: () => void; onSignedIn: () => void }> = ({ onBack, onGuest, onSignedIn }) => (
  <Shell testId="sign-in-screen">
    <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-fg"><ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back</button>
    <h1 className="mb-1 font-display text-2xl text-fg">Sign in</h1>
    <p className="mb-5 text-sm leading-6 text-muted">Use your username and password to open your account on this device. If you saved your account with an email earlier, enter that instead.</p>
    <SignInForm onSignedIn={onSignedIn} />
    <div className="mt-5 border-t border-line pt-4 text-center">
      <button type="button" onClick={onGuest} className="btn btn-ghost w-full">Continue as Guest</button>
    </div>
  </Shell>
);

interface ChoiceProps { pseudonym: string; onDone: () => void }

/** Shown once, after the birthday and profile, to a member who chose Get Started. Either answer is a complete way to use QUEERSPACE. */
export const AccountChoiceScreen: React.FC<ChoiceProps> = ({ pseudonym, onDone }) => {
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(false);

  if (created) {
    return (
      <Shell testId="account-choice-screen">
        <h1 className="mb-2 font-display text-2xl text-fg">Your account is ready</h1>
        <p className="mb-6 text-sm leading-6 text-muted">Your profile is saved to your account. Sign in with your username and password on any device to reach it. Everyone else will see <strong className="text-fg">{pseudonym}</strong>.</p>
        <button type="button" onClick={onDone} className="btn btn-primary h-12 w-full">Continue</button>
      </Shell>
    );
  }

  if (creating) {
    return (
      <Shell testId="account-choice-screen">
        <h1 className="mb-1 font-display text-2xl text-fg">Create an account</h1>
        <p className="mb-5 text-sm leading-6 text-muted">Save your profile and access it from other devices.</p>
        <CreateAccountForm pseudonym={pseudonym} onCreated={() => setCreated(true)} onCancel={() => setCreating(false)} />
      </Shell>
    );
  }

  return (
    <Shell testId="account-choice-screen">
      <p className="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-subtle">Your profile is ready</p>
      <h1 className="mb-5 font-display text-2xl text-fg">How would you like to continue?</h1>
      <div className="space-y-3">
        <button type="button" onClick={() => setCreating(true)} className="flex w-full items-start gap-3 rounded-2xl border border-line bg-raised/60 p-4 text-left transition hover:border-berry/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-berry/60">
          <UserRoundCheck className="mt-0.5 h-5 w-5 shrink-0 text-berry" aria-hidden="true" />
          <span><span className="block text-[length:calc(15px_*_var(--fs,1))] font-semibold text-fg">Create an account</span><span className="mt-0.5 block text-sm text-muted">Save your profile and access it from other devices.</span></span>
        </button>
        <button type="button" onClick={onDone} className="flex w-full items-start gap-3 rounded-2xl border border-line bg-raised/60 p-4 text-left transition hover:border-berry/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-berry/60">
          <UserRound className="mt-0.5 h-5 w-5 shrink-0 text-lavender" aria-hidden="true" />
          <span><span className="block text-[length:calc(15px_*_var(--fs,1))] font-semibold text-fg">Continue as Guest</span><span className="mt-0.5 block text-sm text-muted">Use QUEERSPACE without creating a login.</span></span>
        </button>
      </div>
      <p className="mt-4 text-xs leading-5 text-subtle">As a guest, your profile may not be available on another device. You can create a username and password later from the menu.</p>
    </Shell>
  );
};
