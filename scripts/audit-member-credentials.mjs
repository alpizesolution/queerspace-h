// READ-ONLY check of who can act as a member, and of the username registry against Firebase Auth. It reports; it never writes, repairs,
// unlinks, disables or deletes anything (the token mode makes GET requests only, and nothing is saved to disk).
//
//   FIREBASE_SERVICE_ACCOUNT_JSON=... node scripts/audit-member-credentials.mjs --project <projectId>
//   GCLOUD_ACCESS_TOKEN="$(gcloud auth print-access-token)" node scripts/audit-member-credentials.mjs --project <projectId>
//
// Output is a finding code and the first 6 characters of an account id (--full-uids prints whole ids). No emails or usernames.
// Exit code: 0 nothing found, 2 something to look at, 1 the check itself failed.
import { pathToFileURL } from 'node:url';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { internalEmail, usernameFromEmail } from '../api/_username.js';

/** Accounts created after this can never be grandfathered: it is the day member credential enforcement was written. */
export const GRANDFATHER_CUTOFF = Date.parse('2026-12-10T00:00:00Z');

export const FINDINGS = {
  username_address_held_by_another_account: 'An account signs in with an internal address whose username belongs to a DIFFERENT account. It has no member access.',
  username_login_changed: 'The owner of a username no longer signs in with its internal address. Its member access has stopped (unless grandfathered).',
  username_account_missing: 'A username belongs to an account that no longer exists in Auth. The name stays reserved.',
  username_not_registered: 'An internal address with no registry entry. It has no member access until the app registers it.',
  registry_records_disagree: 'usernames/ and usernameOwners/ do not point at each other.',
  real_email_password_not_grandfathered: 'Email/Password on a real address, not on the grandfathered list. It has no member access.',
  unexpected_provider: 'A sign-in provider this account should not have.',
  email_without_provider: 'An account with an email address but no sign-in provider. It has no member access.',
  grandfather_record_invalid: 'A grandfatheredAccounts/ record that should not be there (no such account, created after the cutoff, or a username account).',
};

/**
 * Pure. users: [{ uid, email, providers: [id], createdAt: ms }], claims: [{ key, uid, state }], owners: [{ uid, key }],
 * grandfathered / admins: [uid]. Returns [{ code, uid }].
 */
export function findProblems({ users, claims, owners, grandfathered, admins }) {
  const found = [];
  const add = (code, uid) => { if (!found.some((f) => f.code === code && f.uid === uid)) found.push({ code, uid }); };
  const byUid = new Map(users.map((u) => [u.uid, u]));
  const claimByKey = new Map(claims.map((c) => [c.key, c]));
  const ownerByUid = new Map(owners.map((o) => [o.uid, o]));
  const old = new Set(grandfathered);
  const adminIds = new Set(admins);
  const claimants = new Set(claims.map((c) => c.uid));

  for (const user of users) {
    const email = user.email || '';
    const username = usernameFromEmail(email);
    const listed = old.has(user.uid);
    const admin = adminIds.has(user.uid) && user.providers.includes('google.com');
    if (username) {
      const claim = claimByKey.get(username);
      if (!claim) add('username_not_registered', user.uid);
      else if (claim.uid !== user.uid) add('username_address_held_by_another_account', user.uid);
    }
    if (listed) continue; // a grandfathered account keeps whatever sign-in it had
    if (user.providers.includes('password') && email && !username) add('real_email_password_not_grandfathered', user.uid);
    const allowed = admin ? ['google.com'] : ['password'];
    if (user.providers.some((id) => !allowed.includes(id))) add('unexpected_provider', user.uid);
    if (!user.providers.length && email) add('email_without_provider', user.uid);
  }

  for (const claim of claims) {
    const user = byUid.get(claim.uid);
    if (ownerByUid.get(claim.uid)?.key !== claim.key) add('registry_records_disagree', claim.uid);
    if (!user) { if (claim.state === 'active') add('username_account_missing', claim.uid); continue; }
    // A pending claim of a guest who has linked nothing yet is the normal first half of registering.
    const linkedSomething = Boolean(user.email) || user.providers.length > 0;
    if ((claim.state === 'active' || linkedSomething) && (user.email || '').toLowerCase() !== internalEmail(claim.key)) add('username_login_changed', claim.uid);
  }
  for (const owner of owners) if (claimByKey.get(owner.key)?.uid !== owner.uid) add('registry_records_disagree', owner.uid);

  for (const uid of old) {
    const user = byUid.get(uid);
    if (!user || !(user.createdAt < GRANDFATHER_CUTOFF) || claimants.has(uid) || usernameFromEmail(user.email || '')) add('grandfather_record_invalid', uid);
  }
  return found;
}

/** Reads everything findProblems needs. `auth` and `db` are the Admin SDK's, or the GET-only readers below. */
export async function load({ auth, db }) {
  const users = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const u of page.users) {
      users.push({ uid: u.uid, email: u.email ?? '', providers: u.providerData.map((p) => p.providerId), createdAt: Date.parse(u.metadata.creationTime) });
    }
    pageToken = page.pageToken;
  } while (pageToken);
  const docs = async (name) => (await db.collection(name).get()).docs;
  return {
    users,
    claims: (await docs('usernames')).map((d) => ({ key: d.id, uid: d.data().uid, state: d.data().state })),
    owners: (await docs('usernameOwners')).map((d) => ({ uid: d.id, key: d.data().key })),
    grandfathered: (await docs('grandfatheredAccounts')).map((d) => d.id),
    admins: (await docs('admins')).map((d) => d.id),
  };
}

export async function audit({ auth, db, log = console.log, fullUids = false }) {
  const data = await load({ auth, db });
  const found = findProblems(data);
  log(`Auth users: ${data.users.length}, usernames: ${data.claims.length}, grandfathered: ${data.grandfathered.length}, admins/ documents: ${data.admins.length}`);
  if (!found.length) log('No problems found.');
  for (const [code, meaning] of Object.entries(FINDINGS)) {
    const hits = found.filter((f) => f.code === code);
    if (!hits.length) continue;
    log(`\n${code}: ${hits.length}\n  ${meaning}`);
    hits.slice(0, 50).forEach((f) => log(`  - ${fullUids ? f.uid : `${f.uid.slice(0, 6)}…`}`));
    if (hits.length > 50) log(`  … and ${hits.length - 50} more`);
  }
  return found;
}

/** The parts of the Admin SDK used above, over the REST APIs with a user's access token. GET requests only. */
export function restReaders(projectId, token, request = fetch) {
  const get = async (url) => {
    const response = await request(url, { headers: { Authorization: `Bearer ${token}`, 'x-goog-user-project': projectId } });
    if (!response.ok) throw new Error(`Read failed: ${response.status} ${response.statusText}`);
    return response.json();
  };
  const documents = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  return {
    auth: {
      async listUsers(max, pageToken) {
        const url = new URL(`https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:batchGet`);
        url.searchParams.set('maxResults', String(max));
        if (pageToken) url.searchParams.set('nextPageToken', pageToken);
        const data = await get(url);
        const users = (data.users ?? []).map((u) => ({
          uid: u.localId,
          email: u.email,
          providerData: (u.providerUserInfo ?? []).map((p) => ({ providerId: p.providerId })),
          metadata: { creationTime: new Date(Number(u.createdAt)).toUTCString() },
        }));
        return { users, pageToken: users.length ? data.nextPageToken : undefined };
      },
    },
    db: {
      collection: (name) => ({
        async get() {
          const docs = [];
          let next;
          do {
            const page = await get(`${documents}/${name}?pageSize=300${next ? `&pageToken=${encodeURIComponent(next)}` : ''}`);
            for (const d of page.documents ?? []) {
              const fields = Object.fromEntries(Object.entries(d.fields ?? {}).map(([key, value]) => [key, value.stringValue]));
              docs.push({ id: d.name.split('/').pop(), data: () => fields });
            }
            next = page.nextPageToken;
          } while (next);
          return { docs };
        },
      }),
    },
  };
}

async function main() {
  const flag = process.argv.indexOf('--project');
  const expected = flag > -1 ? process.argv[flag + 1] : null;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const token = process.env.GCLOUD_ACCESS_TOKEN;
  if (!expected || (!raw && !token)) throw new Error('Usage: set FIREBASE_SERVICE_ACCOUNT_JSON or GCLOUD_ACCESS_TOKEN, then: node scripts/audit-member-credentials.mjs --project <projectId>');
  console.log(`Project: ${expected} (read-only)`);
  const options = { fullUids: process.argv.includes('--full-uids') };
  let readers;
  if (raw) {
    const credentials = JSON.parse(raw);
    if (credentials.project_id !== expected) throw new Error(`Refusing: credentials are for "${credentials.project_id}", not "${expected}".`);
    if (!getApps().length) initializeApp({ credential: cert(credentials), projectId: expected });
    readers = { auth: getAuth(), db: getFirestore() };
  } else {
    readers = restReaders(expected, token);
  }
  if ((await audit({ ...readers, ...options })).length) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
