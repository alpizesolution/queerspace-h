// READ-ONLY audit of Firebase Auth sign-in providers, used before adding member username/password accounts.
//
//   FIREBASE_SERVICE_ACCOUNT_JSON=... node scripts/audit-auth-providers.mjs --project <projectId>
//   GCLOUD_ACCESS_TOKEN="$(gcloud auth print-access-token)" node scripts/audit-auth-providers.mjs --project <projectId>
//
// It lists Auth users and counts them by how they sign in. It never writes, updates, unlinks or deletes anything (the token mode makes GET
// requests only, and nothing is saved to disk).
// An administrator is a Google sign-in AND an admins/{uid} document, as in firestore.rules isAdmin(). A Google sign-in without that document is
// NOT an admin and is reported on its own (with whether it has a completed member profile).
// Output is counts, plus the first 6 characters of an account id for accounts with a non-anonymous sign-in. No emails, names, birthdays or full ids.
import { pathToFileURL } from 'node:url';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

/** Sorts one Auth user's provider list into an audit category. Pure, so it can be tested. */
export function categorise(providerIds, hasAdminDoc) {
  const ids = [...new Set(providerIds)];
  if (ids.includes('google.com')) return hasAdminDoc ? 'admin' : 'google_not_admin';
  if (hasAdminDoc) return 'admin_document_without_google';
  if (ids.length === 0) return 'anonymous';
  if (ids.length > 1) return 'member_multiple_providers';
  if (ids[0] === 'password') return 'member_email_password';
  return `member_other_${ids[0]}`;
}

export async function audit({ auth, db, log = console.log }) {
  const adminIds = new Set((await db.collection('admins').select().get()).docs.map((d) => d.id));
  const counts = {};
  const listed = [];
  let total = 0;
  let multiple = 0;
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const user of page.users) {
      total++;
      const providers = user.providerData.map((p) => p.providerId);
      if (new Set(providers).size > 1) multiple++;
      const category = categorise(providers, adminIds.has(user.uid));
      counts[category] = (counts[category] ?? 0) + 1;
      if (category !== 'anonymous' && listed.length < 25) {
        const profile = await db.doc(`users/${user.uid}/public/profile`).get();
        const state = !profile.exists ? 'none' : profile.data()?.profileComplete === true ? 'complete' : 'partial';
        listed.push(`${user.uid.slice(0, 6)}…  ${category}  ${providers.join('+')}  member profile: ${state}`);
      }
    }
    pageToken = page.pageToken;
  } while (pageToken);

  log(`Auth users: ${total}`);
  for (const key of Object.keys(counts).sort()) log(`  ${key}: ${counts[key]}`);
  log(`  accounts with more than one provider: ${multiple}`);
  log(`  admins/ documents: ${adminIds.size}`);
  if (listed.length) {
    log('Accounts with a sign-in provider (first 25):');
    listed.forEach((line) => log(`  ${line}`));
  }
  return { total, counts, multiple };
}

/** The same two readers as the Admin SDK, over the REST APIs with a user's access token. GET requests only. */
function restReaders(projectId, token) {
  const get = async (url) => {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, 'x-goog-user-project': projectId } });
    if (response.status === 404) return null;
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
        const users = (data?.users ?? []).map((u) => ({ uid: u.localId, providerData: (u.providerUserInfo ?? []).map((p) => ({ providerId: p.providerId })) }));
        return { users, pageToken: users.length ? data.nextPageToken : undefined };
      },
    },
    db: {
      collection: (name) => ({ select: () => ({ get: async () => ({ docs: ((await get(`${documents}/${name}?pageSize=300`))?.documents ?? []).map((d) => ({ id: d.name.split('/').pop() })) }) }) }),
      doc: (path) => ({ get: async () => { const d = await get(`${documents}/${path}`); return { exists: Boolean(d), data: () => ({ profileComplete: d?.fields?.profileComplete?.booleanValue }) }; } }),
    },
  };
}

async function main() {
  const flag = process.argv.indexOf('--project');
  const expected = flag > -1 ? process.argv[flag + 1] : null;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const token = process.env.GCLOUD_ACCESS_TOKEN;
  if (!expected || (!raw && !token)) throw new Error('Usage: set FIREBASE_SERVICE_ACCOUNT_JSON or GCLOUD_ACCESS_TOKEN, then: node scripts/audit-auth-providers.mjs --project <projectId>');
  console.log(`Project: ${expected} (read-only)`);
  if (!raw) return void (await audit(restReaders(expected, token)));
  const credentials = JSON.parse(raw);
  if (credentials.project_id !== expected) throw new Error(`Refusing: credentials are for "${credentials.project_id}", not "${expected}".`);
  if (!getApps().length) initializeApp({ credential: cert(credentials), projectId: expected });
  await audit({ auth: getAuth(), db: getFirestore() });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
