import React, { useEffect, useRef, useState } from 'react';
import { Ban, Loader2, ShieldCheck } from 'lucide-react';
import { Sheet } from '../components/Sheet.tsx';
import {
  CONFIRM_SUFFIX_LENGTH,
  ModerationError,
  banMember,
  lookupMember,
  uidConfirmSuffix,
  unbanMember,
  type BanSource,
  type MemberLookup,
} from '../services/moderationService.ts';

/** What the moderator is acting on: a member's UID, or an Echo whose (anonymous) author the server resolves. */
export type ModerationTarget =
  | { uid: string; echoId?: undefined; replyId?: undefined; postId?: undefined }
  | { echoId: string; uid?: undefined; replyId?: undefined; postId?: undefined }
  | { postId: string; replyId: string; uid?: undefined; echoId?: undefined };

export interface ModerationOutcome {
  message: string;
  uid: string;
  banned: boolean;
  echoRemoved?: boolean;
  replyRemoved?: boolean;
}

interface Props {
  mode: 'ban' | 'unban';
  target: ModerationTarget;
  source: BanSource;
  reportId?: string;
  /** Reports that point at this Echo or member, for context. */
  reportCount?: number;
  onClose: () => void;
  onDone: (outcome: ModerationOutcome) => void;
}

const REASON_MAX = 300;

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="py-2 border-b border-line last:border-0">
    <p className="text-[length:calc(11px_*_var(--fs,1))] uppercase tracking-wider text-subtle">{label}</p>
    <div className="mt-0.5 text-fg break-words">{children}</div>
  </div>
);

/**
 * Confirmation for banning or unbanning a member. Nothing is sent until the moderator gives a reason and retypes the
 * end of the UID, and the buttons lock while a request is running so a double click or a retry can't repeat it.
 */
export const BanMemberModal: React.FC<Props> = ({ mode, target, source, reportId, reportCount, onClose, onDone }) => {
  // What goes to the server names the Echo or the reply, never the member: the server finds the author itself.
  const lookupTarget = target.replyId !== undefined ? { postId: target.postId, replyId: target.replyId } : target.echoId !== undefined ? { echoId: target.echoId } : { uid: target.uid };
  const [info, setInfo] = useState<MemberLookup | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const isBan = mode === 'ban';

  useEffect(() => {
    let cancelled = false;
    lookupMember(lookupTarget)
      .then((result) => !cancelled && setInfo(result))
      .catch((err) => !cancelled && setLoadError(err instanceof ModerationError ? err.message : 'Couldn’t load this member.'));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const reply = info?.reply ?? null;
  const uid = info?.uid ?? null;
  const suffix = uid ? uidConfirmSuffix(uid) : '';
  const blocked = !info
    ? null
    : !uid
      ? reply
        ? 'This reply’s author can’t be identified, so there is no member to ban.'
        : 'This Echo’s author can’t be identified, so there is no member to ban.'
      : info.isSelf
        ? 'This is your own account. You can’t ban yourself.'
        : info.isAdmin
          ? 'This is an admin account. It can’t be banned from here.'
          : isBan && info.accountExists === false
            ? 'This account no longer exists.'
            : isBan && info.banned
              ? 'This member is already banned.'
              : !isBan && !info.banned
                ? 'This member isn’t banned.'
                : null;
  const reasonOk = !isBan || reason.trim().length > 0;
  const confirmed = typed.trim().toLowerCase() === suffix.toLowerCase();
  const canSubmit = Boolean(info && uid && !blocked && reasonOk && confirmed && !busy);

  const submit = async (removeContent: boolean) => {
    if (!canSubmit || inFlight.current || !uid) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      if (isBan) {
        const input = target.replyId !== undefined ? { postId: target.postId, replyId: target.replyId } : target.echoId !== undefined ? { echoId: target.echoId } : { uid };
        const removeEcho = removeContent && target.echoId !== undefined;
        const removeReply = removeContent && target.replyId !== undefined;
        const result = await banMember({ ...input, reportId, reason: reason.trim(), source, removeEcho, removeReply });
        onDone({
          message: result.alreadyBanned ? 'This member was already banned.' : removeEcho ? 'Member banned and Echo removed.' : removeReply ? 'Member banned and reply removed.' : 'Member banned successfully.',
          uid,
          banned: true,
          echoRemoved: Boolean(result.echoRemoved),
          replyRemoved: Boolean(result.replyRemoved),
        });
      } else {
        const result = await unbanMember(uid, reason.trim() || undefined);
        onDone({ message: result.alreadyUnbanned ? 'This member was already unbanned.' : 'Member unbanned successfully.', uid, banned: false });
      }
    } catch (err) {
      setError(err instanceof ModerationError ? err.message : 'Something went wrong. Try again.');
      inFlight.current = false;
      setBusy(false);
    }
  };

  const echo = info?.echo ?? null;
  const reports = echo ? Math.max(echo.reportCount, reportCount ?? 0) : reply ? Math.max(reply.reportCount, reportCount ?? 0) : reportCount ?? 0;

  return (
    <Sheet
      title={isBan ? 'Ban member' : 'Unban member'}
      size="lg"
      onClose={busy ? () => {} : onClose}
      hideClose={busy}
      trapFocus
      icon={isBan ? <Ban className="w-5 h-5 text-danger" aria-hidden="true" /> : <ShieldCheck className="w-5 h-5 text-berry" aria-hidden="true" />}
      footer={
        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
          <button onClick={onClose} disabled={busy} className="btn btn-ghost w-full sm:w-auto">
            Cancel
          </button>
          {isBan && echo && !echo.removed && (
            <button onClick={() => submit(true)} disabled={!canSubmit} className="btn btn-danger w-full sm:w-auto">
              Ban Member &amp; Remove Echo
            </button>
          )}
          {isBan && reply && !reply.removed && (
            <button onClick={() => submit(true)} disabled={!canSubmit} className="btn btn-danger w-full sm:w-auto">
              Ban Member &amp; Remove Reply
            </button>
          )}
          <button onClick={() => submit(false)} disabled={!canSubmit} className={`btn w-full sm:w-auto ${isBan ? 'btn-danger' : 'btn-primary'}`}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
            {isBan ? 'Confirm Ban' : 'Confirm Unban'}
          </button>
        </div>
      }
    >
      {loadError ? (
        <p role="alert" className="text-danger">{loadError}</p>
      ) : !info ? (
        <div className="space-y-2" aria-hidden="true">
          <div className="h-10 rounded-lg bg-line animate-pulse" />
          <div className="h-10 rounded-lg bg-line animate-pulse" />
        </div>
      ) : (
        <>
          {isBan && (
            <p className="mb-3 rounded-lg border border-danger/40 bg-danger/10 p-3 text-[length:calc(13px_*_var(--fs,1))] text-fg">
              This member will be unable to post, reply, react, match or chat. They can still read and contact support. Nothing
              they wrote is deleted{echo ? ', and the Echo stays unless you choose to remove it' : reply ? ', and the reply stays unless you choose to remove it' : ''}.
            </p>
          )}
          <div className="rounded-xl border border-line px-3">
            <Row label="Display name">{info.displayName || <span className="text-muted">No display name</span>}</Row>
            <Row label="UID">
              <span className="font-mono text-[length:calc(12px_*_var(--fs,1))] select-all">{uid ?? 'Unknown'}</span>
            </Row>
            {echo && (
              <>
                <Row label="Reported Echo ID">
                  <span className="font-mono text-[length:calc(12px_*_var(--fs,1))]">{echo.id}</span>
                </Row>
                <Row label="Echo content">
                  {echo.removed ? <span className="text-muted">This Echo was already removed.</span> : <span className="whitespace-pre-wrap">{echo.text}</span>}
                </Row>
              </>
            )}
            {reply && (
              <>
                <Row label="Reported reply ID">
                  <span className="font-mono text-[length:calc(12px_*_var(--fs,1))]">{reply.id}</span>
                </Row>
                <Row label="Parent Echo ID">
                  <span className="font-mono text-[length:calc(12px_*_var(--fs,1))]">{reply.postId}</span>
                  {reply.parentRemoved && <span className="text-muted"> · this Echo was removed</span>}
                </Row>
                <Row label="Reply content">
                  {reply.removed ? <span className="text-muted">This reply was already removed.</span> : null}
                  {reply.text ? <span className="block whitespace-pre-wrap">{reply.text}</span> : reply.removed ? null : <span className="text-muted">No text.</span>}
                </Row>
              </>
            )}
            {(echo || reply || reportCount !== undefined) && (
              <Row label="Reports">
                {reports} {reports === 1 ? 'report' : 'reports'}
                {echo && echo.flags > 0 ? ` · ${echo.flags} ${echo.flags === 1 ? 'flag' : 'flags'}` : ''}
                {(echo ?? reply) && (echo ?? reply)!.reportReasons.length > 0 && (
                  <ul className="mt-1 list-disc pl-4 text-muted text-[length:calc(12px_*_var(--fs,1))]">
                    {(echo ?? reply)!.reportReasons.map((r, i) => (
                      <li key={i}>{r.replace(/^Unsaid:\s*/, '')}</li>
                    ))}
                  </ul>
                )}
              </Row>
            )}
            {info.ban && (
              <Row label="Current ban">
                {info.ban.banReason ?? 'No reason recorded'}
                {info.ban.bannedAt ? <span className="text-muted"> · {new Date(info.ban.bannedAt).toLocaleDateString()}</span> : null}
              </Row>
            )}
          </div>

          {blocked ? (
            <p role="alert" className="mt-3 text-danger">{blocked}</p>
          ) : (
            <div className="mt-4 space-y-3">
              <label className="block">
                <span className="text-[length:calc(12px_*_var(--fs,1))] font-medium text-fg">
                  {isBan ? 'Ban reason (required, only moderators see this)' : 'Note (optional)'}
                </span>
                <textarea
                  className="input mt-1 w-full min-h-[84px]"
                  value={reason}
                  maxLength={REASON_MAX}
                  disabled={busy}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={isBan ? 'What happened, and why a ban is the right action' : 'Why the ban is being lifted'}
                />
              </label>
              <label className="block">
                <span className="text-[length:calc(12px_*_var(--fs,1))] font-medium text-fg">
                  To confirm, type the last {CONFIRM_SUFFIX_LENGTH} characters of the UID: <span className="font-mono text-berry">{suffix}</span>
                </span>
                <input
                  type="text"
                  className="input mt-1 w-full font-mono"
                  value={typed}
                  disabled={busy}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  onChange={(e) => setTyped(e.target.value)}
                  aria-invalid={typed.length > 0 && !confirmed}
                />
              </label>
            </div>
          )}
          {error && (
            <p role="alert" className="mt-3 text-danger">{error}</p>
          )}
        </>
      )}
    </Sheet>
  );
};
