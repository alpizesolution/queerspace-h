import React, { useState } from 'react';
import { auth, forgetMemberOnThisDevice } from '../lib/firebase.ts';
import { accountProblemText, changeMemberPassword, createMemberAccount, signInMember, type AccountFailure } from '../services/memberAccount.ts';
import { USERNAME_MAX } from '../../api/_username.js';

/** The username field never auto-capitalises, auto-corrects or spell-checks: it is a login name, not a word. */
const usernameProps = { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false } as const;

const Problem: React.FC<{ message: string | null }> = ({ message }) =>
  message ? <p role="alert" className="rounded-xl border border-berry/30 bg-plum/20 px-3 py-2 text-xs text-fg">{message}</p> : null;

interface CreateProps {
  /** The member's public name, shown only to explain that it is not the username. */
  pseudonym?: string;
  onCreated: (username: string) => void;
  onCancel?: () => void;
  cancelLabel?: string;
}

/**
 * Permanent username + password for the signed-in guest. The guest account itself receives the login, so the profile, birthday and pseudonym
 * stay exactly as they are. The username is chosen once here and has no edit control anywhere else.
 */
export const CreateAccountForm: React.FC<CreateProps> = ({ pseudonym, onCreated, onCancel, cancelLabel = 'Back' }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AccountFailure | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const outcome = await createMemberAccount(auth, username, password, confirm);
    setBusy(false);
    if (outcome.ok) onCreated(outcome.username); else setProblem(outcome.reason);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4" data-testid="create-account-form">
      <div>
        <label htmlFor="qs-new-username" className="label">Permanent username</label>
        <input id="qs-new-username" type="text" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required maxLength={USERNAME_MAX} className="input" aria-describedby="qs-username-hint" {...usernameProps} />
        <p id="qs-username-hint" className="mt-1.5 text-xs text-muted">
          <strong className="text-fg">Your username is permanent and cannot be changed.</strong> It’s only for signing in. Other members see your pseudonym{pseudonym ? <>, <span className="text-fg">{pseudonym}</span></> : ''}, never your username.
        </p>
      </div>
      <div>
        <label htmlFor="qs-new-password" className="label">Password</label>
        <input id="qs-new-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required minLength={8} className="input" />
        <p className="mt-1.5 text-xs text-muted">At least 8 characters.</p>
      </div>
      <div>
        <label htmlFor="qs-confirm-password" className="label">Confirm password</label>
        <input id="qs-confirm-password" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required className="input" />
      </div>
      <p className="text-xs leading-5 text-muted">Your password can be changed while you’re signed in. If you forget your password, there is currently no password-reset method.</p>
      <Problem message={problem ? accountProblemText(problem) : null} />
      <div className="flex gap-2">
        {onCancel && <button type="button" onClick={onCancel} disabled={busy} className="btn btn-secondary flex-1">{cancelLabel}</button>}
        <button type="submit" disabled={busy} className="btn btn-primary flex-1">{busy ? 'Creating…' : 'Create account'}</button>
      </div>
    </form>
  );
};

interface SignInProps {
  /** Called once signed in. The caller reloads: the app starts from this account's own cloud profile. */
  onSignedIn: () => void;
  onCancel?: () => void;
  cancelLabel?: string;
}

/** Username (or, for an account saved before usernames, its email) and password. No Google here: that sign-in belongs to the administrators' own page. */
export const SignInForm: React.FC<SignInProps> = ({ onSignedIn, onCancel, cancelLabel = 'Back' }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AccountFailure | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const outcome = await signInMember(auth, username, password);
    if (outcome.ok) {
      // This device's old profile belongs to whoever used it before: the account loads its own from the cloud.
      forgetMemberOnThisDevice();
      onSignedIn();
      return;
    }
    setBusy(false);
    setProblem(outcome.reason);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4" data-testid="sign-in-form">
      <div>
        <label htmlFor="qs-username" className="label">Username or email</label>
        <input id="qs-username" type="text" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required className="input" {...usernameProps} />
      </div>
      <div>
        <label htmlFor="qs-password" className="label">Password</label>
        <input id="qs-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required className="input" />
      </div>
      <Problem message={problem ? accountProblemText(problem) : null} />
      <div className="flex gap-2">
        {onCancel && <button type="button" onClick={onCancel} disabled={busy} className="btn btn-secondary flex-1">{cancelLabel}</button>}
        <button type="submit" disabled={busy} className="btn btn-primary flex-1">{busy ? 'Signing in…' : 'Sign In'}</button>
      </div>
    </form>
  );
};

/** Changes the password while signed in. There is no username field: the username cannot be changed. */
export const ChangePasswordForm: React.FC<{ onChanged: () => void; onCancel: () => void }> = ({ onChanged, onCancel }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<AccountFailure | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const outcome = await changeMemberPassword(auth, current, next, confirm);
    setBusy(false);
    if (outcome.ok) onChanged(); else setProblem(outcome.reason);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4" data-testid="change-password-form">
      <div>
        <label htmlFor="qs-current-password" className="label">Current password</label>
        <input id="qs-current-password" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required className="input" />
      </div>
      <div>
        <label htmlFor="qs-next-password" className="label">New password</label>
        <input id="qs-next-password" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required minLength={8} className="input" />
      </div>
      <div>
        <label htmlFor="qs-next-confirm" className="label">Confirm new password</label>
        <input id="qs-next-confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required className="input" />
      </div>
      <Problem message={problem ? accountProblemText(problem) : null} />
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="btn btn-secondary flex-1">Cancel</button>
        <button type="submit" disabled={busy} className="btn btn-primary flex-1">{busy ? 'Saving…' : 'Change password'}</button>
      </div>
    </form>
  );
};
