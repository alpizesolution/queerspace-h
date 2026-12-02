// One-off, run by an operator at deploy time (not part of the app): gives each EXISTING live Echo reply its member-readable
// pointer, unsaid_my_replies/{replyId}, from the owner record that already exists. Replies written after the rules change get
// theirs from the app. Without this, authors of older replies would lose the delete control on them (they can no longer read
// unsaid_reply_owners, by design).
//
// Safety, by construction:
//   - The ONLY write is creating a missing unsaid_my_replies/{replyId} with { authorId, postId } copied from the existing,
//     authoritative unsaid_reply_owners/{replyId}. Nothing else is ever written, updated or deleted.
//   - It never creates or changes an owner record, never infers an author, and never touches replies, reports or moderation logs.
//   - An existing pointer is never overwritten (a disagreeing one is only counted).
//   - It creates a pointer only for a reply that still exists under an Echo that still exists.
//   - It prints counts only: never a UID, a reply id, an Echo id or any content.
//   - It is idempotent: running it again creates nothing more.
//
//   node scripts/backfill-my-replies.mjs                        dry run: counts only, writes nothing
//   node scripts/backfill-my-replies.mjs --project queerkscape  dry run with your own Google credentials (gcloud ADC), read-only
//   node scripts/backfill-my-replies.mjs --apply                writes the missing pointers (needs FIREBASE_SERVICE_ACCOUNT_JSON)
import { pathToFileURL } from 'node:url';

const ID = /^[A-Za-z0-9_-]{8,128}$/;

/** Returns counts. With apply false nothing is written. */
export async function backfillMyReplies(db, { apply = false, pageSize = 300 } = {}) {
  const counts = {
    owners: 0,
    alreadyHavePointer: 0,
    pointerDisagrees: 0,
    replyGone: 0,
    parentGone: 0,
    skippedMalformed: 0,
    wouldCreate: 0,
    created: 0,
  };
  let last = null;
  for (;;) {
    let query = db.collection('unsaid_reply_owners').orderBy('__name__').limit(pageSize);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    if (page.empty) break;
    const batch = db.batch();
    let pending = 0;
    for (const owner of page.docs) {
      counts.owners += 1;
      const { authorId, postId } = owner.data() ?? {};
      if (!ID.test(owner.id) || !ID.test(authorId ?? '') || !ID.test(postId ?? '')) {
        counts.skippedMalformed += 1;
        continue;
      }
      const [reply, parent, pointer] = await Promise.all([
        db.doc(`unsaid/${postId}/replies/${owner.id}`).get(),
        db.doc(`unsaid/${postId}`).get(),
        db.doc(`unsaid_my_replies/${owner.id}`).get(),
      ]);
      if (!reply.exists) {
        counts.replyGone += 1;
        continue;
      }
      if (!parent.exists) {
        counts.parentGone += 1;
        continue;
      }
      if (pointer.exists) {
        counts.alreadyHavePointer += 1;
        const p = pointer.data() ?? {};
        if (p.authorId !== authorId || p.postId !== postId) counts.pointerDisagrees += 1;
        continue;
      }
      counts.wouldCreate += 1;
      if (apply) {
        batch.set(db.doc(`unsaid_my_replies/${owner.id}`), { authorId, postId });
        pending += 1;
        counts.created += 1;
      }
    }
    if (pending) await batch.commit();
    last = page.docs[page.docs.length - 1];
  }
  return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apply = process.argv.includes('--apply');
  const projectFlag = process.argv.indexOf('--project');
  const project = projectFlag > -1 ? process.argv[projectFlag + 1] : null;
  let app;
  if (project) {
    // Read-only convenience for a dry run with the operator's own credentials. Writing needs the service account.
    if (apply) throw new Error('--apply needs FIREBASE_SERVICE_ACCOUNT_JSON, not --project.');
    const { initializeApp, applicationDefault } = await import('firebase-admin/app');
    app = initializeApp({ credential: applicationDefault(), projectId: project });
  } else {
    app = (await import('../api/_lib.js')).getAdminApp();
  }
  const { getFirestore } = await import('firebase-admin/firestore');
  const counts = await backfillMyReplies(getFirestore(app), { apply });
  console.log(apply ? 'APPLIED' : 'DRY RUN (nothing written)', JSON.stringify(counts));
}
