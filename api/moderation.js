// Admin-only member moderation: ban, unban, and Echo removal with a permanent audit trail (see _moderation.js).
import { HttpError, authenticate, send, sendError } from './_lib.js';
import { handleModeration } from './_moderation.js';

export default async function handler(req, res) {
  res.setHeader?.('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader?.('Allow', 'POST');
    return send(res, 405, { error: 'method_not_allowed' });
  }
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
