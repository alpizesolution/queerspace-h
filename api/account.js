// Trusted member-account endpoint: the username reservation that goes with linking a username and password to a guest account.
//   action "reserve": claims a username for the signed-in guest (pending). The app links the password next. Anonymous guests only.
//   action "settle" : brings the claim in line with Firebase Auth (confirms it, or releases it if the link never happened). Safe to repeat.
// Member accounts only. Google (the admin sign-in), legacy email accounts and every other kind of sign-in are refused here: administrators and
// members are separate systems, and nothing in this file ever reads or writes admins/{uid} or lets a username grant anything.
import { getAuth } from 'firebase-admin/auth';
import { HttpError, authenticate, getAdminApp, rateLimit, send, sendError } from './_lib.js';
import { assertUsernameAccount, reserveUsername, settleUsername } from './_account.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return send(res, 405, { error: 'method_not_allowed' });
  }
  try {
    const { uid, decoded, db } = await authenticate(req, { requireMember: false });
    // Only a guest ("anonymous") or a username login ("password", checked against the account below) has business here.
    const provider = decoded.firebase?.sign_in_provider;
    if (provider !== 'anonymous' && provider !== 'password') throw new HttpError(403, 'not_allowed');
    const adminAuth = getAuth(getAdminApp());
    const { action, username } = req.body || {};

    if (action === 'reserve') {
      await rateLimit(db, uid, 'account-reserve', 10, 60_000);
      await assertUsernameAccount(adminAuth, uid);
      const { key } = await reserveUsername({ db, adminAuth, uid, username });
      return send(res, 200, { username: key });
    }

    if (action === 'settle') {
      await rateLimit(db, uid, 'account-settle', 20, 60_000);
      await assertUsernameAccount(adminAuth, uid);
      return send(res, 200, await settleUsername({ db, adminAuth, uid }));
    }

    return send(res, 400, { error: 'invalid_request' });
  } catch (error) {
    return sendError(res, error);
  }
}
