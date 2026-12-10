import React, { useState } from 'react';
import { KeyRound, LogIn, UserRoundCheck } from 'lucide-react';
import { Sheet } from './Sheet.tsx';
import { ChangePasswordForm, CreateAccountForm, SignInForm } from './AccountForms.tsx';
import { auth } from '../lib/firebase.ts';
import { memberAccountStatus } from '../services/memberAccount.ts';

type Dialog = null | 'create' | 'switch' | 'switch-signin' | 'password';

/** The one account-creation sheet, opened from Account & Security and from the menu. */
export const CreateAccountSheet: React.FC<{ pseudonym: string; onClose: () => void; onCreated: () => void }> = ({ pseudonym, onClose, onCreated }) => (
  <Sheet title="Create Username & Password" onClose={onClose} icon={<UserRoundCheck className="h-5 w-5" />}>
    <p className="mb-4 text-sm text-muted">This saves the profile you already have to your account. Nothing is copied or duplicated.</p>
    <CreateAccountForm pseudonym={pseudonym} onCancel={onClose} cancelLabel="Cancel" onCreated={onCreated} />
  </Sheet>
);

/**
 * Settings -> Account & Security. A guest sees what a guest is and can create an account from the profile they already have (same account,
 * same data). A member sees their username (permanent, no edit control) and can change their password; a legacy member sees "Saved with email"
 * (never the address) and can change their password too. Any other session (an administrator
 * signed in with Google) gets nothing here: member accounts are a separate system. The internal login address is never shown.
 */
export const AccountSecurity: React.FC<{ pseudonym: string }> = ({ pseudonym }) => {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Re-read after the account is created or the password changes; the Firebase user object updates in place.
  const [, refresh] = useState(0);
  const status = memberAccountStatus(auth?.currentUser);
  const close = () => setDialog(null);

  if (status.kind === 'other') return null;

  return (
    <div className="space-y-3" data-testid="account-security">
      {notice && <p role="status" className="rounded-xl border border-line bg-raised px-3 py-2 text-[length:calc(13px_*_var(--fs,1))] text-fg">{notice}</p>}

      {status.kind === 'member' ? (
        <div className="rounded-2xl border border-line bg-raised/40 p-4">
          <div className="flex items-start gap-3">
            <UserRoundCheck className="mt-0.5 h-5 w-5 shrink-0 text-lavender" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[length:calc(15px_*_var(--fs,1))] font-medium text-fg">Account</p>
              <p className="mt-0.5 text-[length:calc(13px_*_var(--fs,1))] text-muted">Username: <span data-testid="account-username" className="font-semibold text-fg">{status.username}</span></p>
              <p className="mt-1 text-[length:calc(12.5px_*_var(--fs,1))] text-muted">Your username is permanent and only used to sign in. Other members see your pseudonym, <span className="text-fg">{pseudonym}</span>. Sign in with your username and password on any device.</p>
            </div>
          </div>
          <button type="button" onClick={() => { setNotice(null); setDialog('password'); }} className="btn btn-secondary btn-sm mt-3"><KeyRound className="h-4 w-4" aria-hidden="true" /> Change password</button>
        </div>
      ) : status.kind === 'legacy' ? (
        <div className="rounded-2xl border border-line bg-raised/40 p-4" data-testid="account-legacy">
          <div className="flex items-start gap-3">
            <UserRoundCheck className="mt-0.5 h-5 w-5 shrink-0 text-lavender" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[length:calc(15px_*_var(--fs,1))] font-medium text-fg">Saved with email</p>
              <p className="mt-0.5 text-[length:calc(13px_*_var(--fs,1))] text-muted">Your account is saved. Sign in with your email and password on any device. Other members see your pseudonym, <span className="text-fg">{pseudonym}</span>.</p>
            </div>
          </div>
          <button type="button" onClick={() => { setNotice(null); setDialog('password'); }} className="btn btn-secondary btn-sm mt-3"><KeyRound className="h-4 w-4" aria-hidden="true" /> Change password</button>
        </div>
      ) : (
        <div className="rounded-2xl border border-line bg-raised/40 p-4">
          <p className="text-[length:calc(15px_*_var(--fs,1))] font-medium text-fg">Guest Account</p>
          <p className="mt-1 text-[length:calc(13px_*_var(--fs,1))] text-muted">You’re currently using QUEERSPACE as a guest. Create an account to access your profile from another device.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => { setNotice(null); setDialog('create'); }} className="btn btn-primary btn-sm" data-testid="create-account-open">Create Username & Password</button>
            <button type="button" onClick={() => { setNotice(null); setDialog('switch'); }} className="btn btn-secondary btn-sm"><LogIn className="h-4 w-4" aria-hidden="true" /> Sign in to a different account</button>
          </div>
        </div>
      )}

      {dialog === 'create' && (
        <CreateAccountSheet pseudonym={pseudonym} onClose={close} onCreated={() => { close(); refresh((n) => n + 1); setNotice('Your account is ready. Sign in with your username and password on any device to reach this profile.'); }} />
      )}

      {dialog === 'password' && (
        <Sheet title="Change password" onClose={close} icon={<KeyRound className="h-5 w-5" />}>
          <ChangePasswordForm onCancel={close} onChanged={() => { close(); setNotice('Your password was changed.'); }} />
        </Sheet>
      )}

      {(dialog === 'switch' || dialog === 'switch-signin') && (
        <Sheet title="Switch accounts?" onClose={close} icon={<LogIn className="h-5 w-5" />}>
          {dialog === 'switch' ? (
            <div className="space-y-4 text-sm" data-testid="switch-account-confirm">
              <p className="text-muted">
                You’re using QUEERSPACE as a guest. Signing in to a different account <strong className="text-fg">switches this device to that account</strong>.
              </p>
              <p className="text-muted">
                Your current guest profile, <strong className="text-fg">{pseudonym}</strong>, isn’t saved to an account. Once you switch, it can’t be brought back. Nothing is merged with the other account.
              </p>
              <p className="text-muted">To keep it, create an account for this profile first.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button type="button" onClick={() => setDialog('create')} className="btn btn-primary flex-1">Create an account instead</button>
                <button type="button" onClick={() => setDialog('switch-signin')} className="btn btn-secondary flex-1">Switch anyway</button>
              </div>
              <button type="button" onClick={close} className="btn btn-ghost w-full">Cancel</button>
            </div>
          ) : (
            <SignInForm onCancel={close} cancelLabel="Cancel" onSignedIn={() => window.location.assign('/')} />
          )}
        </Sheet>
      )}
    </div>
  );
};
