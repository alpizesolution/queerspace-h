import { auth } from '../lib/firebase.ts';

/**
 * Member bans for admins. Every call is a POST to /api/admin-growth (the admin-only endpoint, which also serves the growth
 * numbers on GET and shares its function so the deployment stays under the function limit). It checks on the server that the caller is a real
 * admin (the browser's idea of "admin" is never trusted) and records the change in moderation_log.
 * A ban is the account restriction that firestore.rules already enforce (suspensions/{uid}); nothing here hides UI only.
 */

export type BanSource = 'echo_report' | 'reply_report' | 'user_report' | 'admin_user_management' | 'manual';

export interface BanDetails {
  bannedAt: number | null;
  banSource: string;
  banReason: string | null;
}

export interface EchoContext {
  id: string;
  removed: boolean;
  text: string | null;
  flags: number;
  reportCount: number;
  reportReasons: string[];
}

export interface ReplyContext {
  id: string;
  /** The Echo this reply was written under. */
  postId: string;
  removed: boolean;
  /** The reply's text, kept in the admin-only log if it was already removed through moderation. */
  text: string | null;
  parentRemoved: boolean;
  reportCount: number;
  reportReasons: string[];
}

export interface MemberLookup {
  /** null when the Echo's author can't be determined (no owner record). */
  uid: string | null;
  displayName?: string | null;
  accountExists?: boolean;
  isSelf?: boolean;
  isAdmin?: boolean;
  banned?: boolean;
  ban?: BanDetails | null;
  echo: EchoContext | null;
  reply?: ReplyContext | null;
  error?: 'author_unknown';
}

export interface ModerationResult {
  ok: true;
  uid?: string;
  alreadyBanned?: boolean;
  alreadyUnbanned?: boolean;
  echoRemoved?: boolean;
  replyRemoved?: boolean;
  authorRecorded?: boolean;
}

const MESSAGES: Record<string, string> = {
  cannot_ban_self: 'You can’t ban your own account.',
  cannot_ban_admin: 'Admin accounts can’t be banned from here.',
  user_not_found: 'That account no longer exists.',
  author_unknown: 'This Echo’s author can’t be identified, so there is no member to ban.',
  reply_mismatch: 'This reply doesn’t belong to that Echo. Reload and try again.',
  invalid_reply: 'That isn’t a valid reply.',
  ambiguous_target: 'Something went wrong. Reload and try again.',
  author_changed: 'This Echo’s record changed. Reload and try again.',
  reason_required: 'A ban reason is required.',
  reason_too_long: 'Keep the reason under 300 characters.',
  invalid_uid: 'That isn’t a valid member ID.',
  invalid_echo: 'That isn’t a valid Echo.',
  not_allowed: 'You don’t have permission to do that.',
  unauthenticated: 'Sign in again to continue.',
  rate_limited: 'Too many actions in a row. Wait a moment and try again.',
};

export class ModerationError extends Error {
  constructor(public code: string) {
    super(MESSAGES[code] ?? 'Something went wrong. Check your connection and try again.');
  }
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const token = await auth?.currentUser?.getIdToken();
  if (!token) throw new ModerationError('unauthenticated');
  let response: Response;
  try {
    response = await fetch('/api/admin-growth', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ModerationError('network');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ModerationError(String((data as { error?: string }).error ?? 'failed'));
  return data as T;
}

/** What a moderator sees before confirming: who the member is, any current ban, and the Echo with its reports. */
export const lookupMember = (target: { uid: string } | { echoId: string } | { postId: string; replyId: string }) => call<MemberLookup>({ action: 'lookup', ...target });

export const banMember = (input: {
  uid?: string;
  echoId?: string;
  /** A reply and its Echo: the server reads the reply's author itself. A uid is never sent with these. */
  postId?: string;
  replyId?: string;
  reportId?: string;
  reason: string;
  source?: BanSource;
  removeEcho?: boolean;
  removeReply?: boolean;
}) => call<ModerationResult>({ action: 'ban', ...input });

export const unbanMember = (uid: string, reason?: string) => call<ModerationResult>({ action: 'unban', uid, reason });

/** Removes an Echo only. The author is not banned and nothing else they wrote is touched. */
export const removeEchoForModeration = (echoId: string, reportId?: string) => call<ModerationResult>({ action: 'remove-echo', echoId, reportId });

/** Removes an Echo reply only. The server records its author privately first; nobody is banned. */
export const removeReplyForModeration = (postId: string, replyId: string, reportId?: string) =>
  call<ModerationResult>({ action: 'remove-reply', postId, replyId, reportId });

/** The last characters of a UID, which the moderator retypes so the wrong account is hard to ban by accident. */
export const CONFIRM_SUFFIX_LENGTH = 6;
export const uidConfirmSuffix = (uid: string) => uid.slice(-CONFIRM_SUFFIX_LENGTH);
