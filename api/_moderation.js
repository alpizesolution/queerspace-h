// Member bans, done only on the server (Firebase Admin), never from the browser.
//
// A ban is the existing suspension: suspensions/{uid} already stops a member from matching, chatting, posting,
// replying and reacting (firestore.rules + the Signals/profile APIs), while they can still read and message support.
// This file is the only place that writes or lifts one on an admin's behalf, so every change leaves an audit record.
//
//   suspensions/{uid}                  what the member can see about their own restriction (no moderator notes)
//   suspensions/{uid}/private/ban      moderator-only: who banned, why, which Echo/report (admins read, nobody writes)
//   moderation_log/{id}                append-only history of ban / unban / remove_echo (admins read, nobody writes)
//
// An Echo is anonymous. Its author lives in unsaid_owners/{echoId}; that id is resolved here and returned to the
// admin who is moderating, never to anyone else.
import { getAuth } from 'firebase-admin/auth';
import { FieldValue } from 'firebase-admin/firestore';
import { HttpError, authenticate, getAdminApp, rateLimit, requireAdmin, safeId, send, sendError } from './_lib.js';

export const BAN_SOURCES = ['echo_report', 'user_report', 'admin_user_management', 'manual'];
export const REASON_MAX = 300;
/** Neutral wording stored where the member can read it. The moderator's own reason is never put there. */
export const MEMBER_FACING_REASON = 'Restricted by the QueerSpace team';

const reasonOf = (value, { required }) => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text && required) throw new HttpError(400, 'reason_required');
  if (text.length > REASON_MAX) throw new HttpError(400, 'reason_too_long');
  return text;
};

const idOf = (value, code) => {
  if (!safeId(value)) throw new HttpError(400, code);
  return value;
};

/** The author of an Echo, from the owner record, or from the log if an admin already removed the Echo. */
export async function resolveEchoAuthor(db, echoId, tx = null) {
  const ownerRef = db.doc(`unsaid_owners/${echoId}`);
  const owner = tx ? await tx.get(ownerRef) : await ownerRef.get();
  const authorId = owner.exists ? owner.data()?.authorId : null;
  if (safeId(authorId)) return authorId;
  const logged = await db.collection('moderation_log').where('relatedEchoId', '==', echoId).where('action', '==', 'remove_echo').limit(1).get();
  const fromLog = logged.empty ? null : logged.docs[0].data().targetUserId;
  return safeId(fromLog) ? fromLog : null;
}

async function accountExists(uid) {
  try {
    await getAuth(getAdminApp()).getUser(uid);
    return true;
  } catch (error) {
    if (error?.code === 'auth/user-not-found') return false;
    throw error;
  }
}

async function assertBannable(db, adminUid, targetUid) {
  if (targetUid === adminUid) throw new HttpError(400, 'cannot_ban_self');
  if ((await db.doc(`admins/${targetUid}`).get()).exists) throw new HttpError(403, 'cannot_ban_admin');
  if (!(await accountExists(targetUid))) throw new HttpError(404, 'user_not_found');
}

const toMillis = (value) => (value && typeof value.toMillis === 'function' ? value.toMillis() : null);

/** Admin-only view of a member before banning: name, current ban, and (from an Echo) its text and report count. */
async function lookup(db, adminUid, body) {
  let targetUid;
  let echo = null;
  if (body.echoId !== undefined) {
    const echoId = idOf(body.echoId, 'invalid_echo');
    targetUid = await resolveEchoAuthor(db, echoId);
    const [post, reports] = await Promise.all([db.doc(`unsaid/${echoId}`).get(), db.collection('reports').where('targetId', '==', echoId).limit(50).get()]);
    echo = {
      id: echoId,
      removed: !post.exists,
      text: post.exists ? String(post.data().text ?? '') : null,
      flags: post.exists ? Number(post.data().flags) || 0 : 0,
      reportCount: reports.size,
      reportReasons: reports.docs.slice(0, 5).map((d) => String(d.data().reason ?? '').slice(0, 300)),
    };
  } else {
    targetUid = idOf(body.uid, 'invalid_uid');
  }
  if (!targetUid) return { echo, uid: null, error: 'author_unknown' };

  const [profile, suspension, detail, exists, isAdminTarget] = await Promise.all([
    db.doc(`users/${targetUid}/public/profile`).get(),
    db.doc(`suspensions/${targetUid}`).get(),
    db.doc(`suspensions/${targetUid}/private/ban`).get(),
    accountExists(targetUid),
    db.doc(`admins/${targetUid}`).get(),
  ]);
  const ban = suspension.exists
    ? {
        bannedAt: toMillis(suspension.data().bannedAt) ?? toMillis(suspension.data().createdAt),
        banSource: suspension.data().banSource ?? suspension.data().source ?? 'manual',
        banReason: detail.exists ? detail.data().banReason ?? null : suspension.data().reason ?? null,
      }
    : null;
  return {
    uid: targetUid,
    displayName: profile.exists ? String(profile.data().displayName ?? '') || null : null,
    accountExists: exists,
    isSelf: targetUid === adminUid,
    isAdmin: isAdminTarget.exists,
    banned: suspension.exists,
    ban,
    echo,
  };
}

async function ban(db, adminUid, body) {
  const reason = reasonOf(body.reason, { required: true });
  let source;
  let echoId = null;
  let targetUid;
  if (body.echoId !== undefined) {
    echoId = idOf(body.echoId, 'invalid_echo');
    source = 'echo_report';
    targetUid = await resolveEchoAuthor(db, echoId);
    if (!targetUid) throw new HttpError(422, 'author_unknown');
  } else {
    targetUid = idOf(body.uid, 'invalid_uid');
    source = BAN_SOURCES.includes(body.source) && body.source !== 'echo_report' ? body.source : 'manual';
  }
  const reportId = body.reportId === undefined ? null : idOf(body.reportId, 'invalid_report');
  await assertBannable(db, adminUid, targetUid);

  const removeEcho = body.removeEcho === true && echoId !== null;
  return db.runTransaction(async (tx) => {
    const suspensionRef = db.doc(`suspensions/${targetUid}`);
    const existing = await tx.get(suspensionRef);
    // The author can only be trusted at the moment of the write: re-read the owner record inside the transaction.
    if (echoId && (await resolveEchoAuthor(db, echoId, tx)) !== targetUid) throw new HttpError(409, 'author_changed');
    if (existing.exists) {
      // A repeat click or a network retry: nothing changes and nothing new is logged. An Echo removal still goes through.
      if (removeEcho) removeEchoWrites(tx, db, echoId, targetUid, adminUid, reason, source, reportId);
      return { ok: true, alreadyBanned: true, uid: targetUid };
    }
    tx.set(suspensionRef, {
      source: 'admin',
      reason: MEMBER_FACING_REASON,
      createdAt: FieldValue.serverTimestamp(),
      banned: true,
      bannedAt: FieldValue.serverTimestamp(),
      banSource: source,
    });
    tx.set(db.doc(`suspensions/${targetUid}/private/ban`), {
      bannedBy: adminUid,
      banReason: reason,
      banSource: source,
      relatedEchoId: echoId,
      reportId,
      bannedAt: FieldValue.serverTimestamp(),
    });
    tx.set(db.collection('moderation_log').doc(), logEntry('ban', targetUid, adminUid, reason, source, echoId, reportId));
    if (removeEcho) removeEchoWrites(tx, db, echoId, targetUid, adminUid, reason, source, reportId);
    return { ok: true, alreadyBanned: false, uid: targetUid, echoRemoved: removeEcho };
  });
}

function logEntry(action, targetUserId, adminUserId, reason, source, relatedEchoId, reportId = null, extra = {}) {
  return { targetUserId, action, adminUserId, reason, source, relatedEchoId: relatedEchoId ?? null, reportId, createdAt: FieldValue.serverTimestamp(), ...extra };
}

function removeEchoWrites(tx, db, echoId, targetUid, adminUid, reason, source, reportId) {
  tx.delete(db.doc(`unsaid/${echoId}`));
  tx.delete(db.doc(`unsaid_owners/${echoId}`));
  tx.set(db.collection('moderation_log').doc(), logEntry('remove_echo', targetUid, adminUid, reason || 'Echo removed', source, echoId, reportId));
}

async function unban(db, adminUid, body) {
  const targetUid = idOf(body.uid, 'invalid_uid');
  const reason = reasonOf(body.reason, { required: false }) || 'Ban lifted by an admin';
  return db.runTransaction(async (tx) => {
    const suspensionRef = db.doc(`suspensions/${targetUid}`);
    const existing = await tx.get(suspensionRef);
    if (!existing.exists) return { ok: true, alreadyUnbanned: true, uid: targetUid };
    const detail = await tx.get(db.doc(`suspensions/${targetUid}/private/ban`));
    const previous = existing.data();
    tx.delete(suspensionRef);
    tx.delete(db.doc(`suspensions/${targetUid}/private/ban`));
    // The ban's own details stay in the log: who banned, why, and from where.
    tx.set(
      db.collection('moderation_log').doc(),
      logEntry('unban', targetUid, adminUid, reason, 'admin_user_management', detail.exists ? detail.data().relatedEchoId ?? null : null, null, {
        previousSource: previous.banSource ?? previous.source ?? null,
        previousBanReason: detail.exists ? detail.data().banReason ?? null : previous.reason ?? null,
      })
    );
    return { ok: true, alreadyUnbanned: false, uid: targetUid };
  });
}

/** Removes an Echo for moderation. Its author is written to the log first so a later ban is still possible. */
async function removeEcho(db, adminUid, body) {
  const echoId = idOf(body.echoId, 'invalid_echo');
  const reason = reasonOf(body.reason, { required: false }) || 'Removed by moderation';
  const reportId = body.reportId === undefined ? null : idOf(body.reportId, 'invalid_report');
  return db.runTransaction(async (tx) => {
    const authorId = await resolveEchoAuthor(db, echoId, tx);
    tx.delete(db.doc(`unsaid/${echoId}`));
    tx.delete(db.doc(`unsaid_owners/${echoId}`));
    // Only an already-removed Echo with no log entry has no author left to record. Nothing is banned here.
    if (authorId) tx.set(db.collection('moderation_log').doc(), logEntry('remove_echo', authorId, adminUid, reason, 'echo_report', echoId, reportId));
    return { ok: true, authorRecorded: Boolean(authorId) };
  });
}

const ACTIONS = { lookup, ban, unban, 'remove-echo': removeEcho };

/** The whole request: only a signed-in admin gets past the first two lines. */
export async function handleModeration({ db, uid, decoded }, body) {
  await requireAdmin(db, decoded);
  const action = typeof body?.action === 'string' && Object.hasOwn(ACTIONS, body.action) ? body.action : null;
  if (!action) throw new HttpError(400, 'unknown_action');
  if (action !== 'lookup') await rateLimit(db, uid, 'moderation', 60, 60_000);
  return ACTIONS[action](db, uid, body);
}

/**
 * The HTTP side, POST only. It is served by api/admin-growth.js (the admin-only endpoint) rather than a file of its own,
 * because the deployment is held at test/api/function-limit.test.js's limit of Serverless Functions.
 */
export async function moderationRoute(req, res) {
  try {
    const session = await authenticate(req);
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body;
    return send(res, 200, await handleModeration(session, body ?? {}));
  } catch (error) {
    if (error instanceof SyntaxError) return send(res, 400, { error: 'bad_request' });
    if (!(error instanceof HttpError) && error?.code === 'auth/id-token-revoked') return send(res, 401, { error: 'unauthenticated' });
    return sendError(res, error);
  }
}
