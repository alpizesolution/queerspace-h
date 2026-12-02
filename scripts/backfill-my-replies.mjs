// One-off, run by an operator at deploy time (not part of the app): gives each EXISTING live Echo reply its member-readable
// pointer, unsaid_my_replies/{replyId}, from the owner record that already exists. Replies written after the rules change get
// theirs from the app. Without this, authors of older replies would lose the delete control on them (they can no longer read
// unsaid_reply_owners, by design).
//
// It never invents an owner: it only copies { authorId, postId } from an existing owner record, and only for a reply that still
// exists. It never touches unsaid_reply_owners or reply text, and never prints a UID.
//
//   node scripts/backfill-my-replies.mjs            dry run: counts only, writes nothing
//   node scripts/backfill-my-replies.mjs --apply    writes the missing pointers (needs the Admin SDK credentials in the environment)
import { pathToFileURL } from 'node:url';

const ID = /^[A-Za-z0-9_-]{8,128}$/;

/** Returns counts. With apply false nothing is written. */
export async function backfillMyReplies(db, { apply = false, pageSize = 300 } = {}) {
  const counts = { owners: 0, alreadyHavePointer: 0, replyGone: 0, skippedMalformed: 0, wouldCreate: 0, created: 0 };
  let last = null;
  for (;;) {
    let query = db.collection('unsaid_reply_owners').orderBy('__name__').limit(pageSize);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    if (page.empty) break;
    let batch = db.batch();
    let pending = 0;
    for (const owner of page.docs) {
      counts.owners += 1;
      const { authorId, postId } = owner.data() ?? {};
      if (!ID.test(owner.id) || !ID.test(authorId ?? '') || !ID.test(postId ?? '')) {
        counts.skippedMalformed += 1;
        continue;
      }
      const [reply, pointer] = await Promise.all([db.doc(`unsaid/${postId}/replies/${owner.id}`).get(), db.doc(`unsaid_my_replies/${owner.id}`).get()]);
      if (!reply.exists) {
        counts.replyGone += 1;
        continue;
      }
      if (pointer.exists) {
        counts.alreadyHavePointer += 1;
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
  const { getAdminApp } = await import('../api/_lib.js');
  const { getFirestore } = await import('firebase-admin/firestore');
  const counts = await backfillMyReplies(getFirestore(getAdminApp()), { apply });
  console.log(apply ? 'APPLIED' : 'DRY RUN (nothing written)', JSON.stringify(counts));
}
