// Deployment transition: what works when the client and the Firestore rules are briefly out of step.
//
//   OLD rules = the rules on live/cloud-run before the owner record became permanent (git commit 0f0bf9d)
//   NEW rules = ./firestore.rules
//   OLD client = writes/deletes the reply and its owner record (no pointer)
//   NEW client = writes/deletes the reply, its owner record where allowed, and the unsaid_my_replies pointer
//
// Moderation (the Admin SDK API) ignores rules, so it works with either; see moderation-reply.integration.test.js.
// Run with SIGNALS_INTEGRATION_TESTS=true against the Firestore emulator (never against production).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';

const enabled = process.env.SIGNALS_INTEGRATION_TESTS === 'true';
const skip = !enabled ? 'Set SIGNALS_INTEGRATION_TESTS=true to run against Firebase emulators.' : false;
const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
const OLD_RULES_COMMIT = '0f0bf9da78110d8986c4424b30f85bacfb5736a3';

let oldEnv;
let newEnv;

const inc = (n) => firebase.firestore.FieldValue.increment(n);
const ts = () => firebase.firestore.FieldValue.serverTimestamp();

async function seed(env) {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const uid of ['alice', 'bob']) {
      await db.doc(`users/${uid}/private/settings`).set({ birthDate: new Date(Date.now() - 30 * 365 * 86400000), createdAt: new Date(), updatedAt: new Date() });
      await db.doc(`users/${uid}/public/profile`).set({ displayName: uid, pronouns: 'she/her', intention: 'open', region: 'Anywhere', topics: [], profileComplete: true, updatedAt: new Date() });
    }
    await db.doc('unsaid/echo-tr-0001').set({ kind: 'advice', text: 'an Echo', createdAt: new Date(), hugs: 0, same: 0, flags: 0, replyCount: 1 });
    await db.doc('unsaid_owners/echo-tr-0001').set({ authorId: 'alice', kind: 'advice', seenReplies: 0 });
    // A reply that already exists, written before the change: its owner record only, no pointer.
    await db.doc('unsaid/echo-tr-0001/replies/reply-old-00001').set({ text: 'an existing reply', createdAt: new Date() });
    await db.doc('unsaid_reply_owners/reply-old-00001').set({ authorId: 'bob', postId: 'echo-tr-0001' });
  });
}

const snapshot = async (env) => {
  // withSecurityRulesDisabled does not hand back the callback's value, so collect it in a variable.
  const out = {};
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const path of ['unsaid/echo-tr-0001', 'unsaid/echo-tr-0001/replies/reply-old-00001', 'unsaid_reply_owners/reply-old-00001', 'unsaid_my_replies/reply-old-00001']) {
      const d = await db.doc(path).get();
      out[path] = d.exists ? JSON.stringify(d.data()) : null;
    }
  });
  return out;
};

/** The batch the client sends to reply, with or without the pointer. */
function replyBatch(env, replyId, { pointer }) {
  const fs_ = env.authenticatedContext('bob', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
  const b = fs_.batch();
  b.set(fs_.doc(`unsaid/echo-tr-0001/replies/${replyId}`), { text: 'a new reply', createdAt: ts() });
  b.set(fs_.doc(`unsaid_reply_owners/${replyId}`), { authorId: 'bob', postId: 'echo-tr-0001' });
  if (pointer) b.set(fs_.doc(`unsaid_my_replies/${replyId}`), { authorId: 'bob', postId: 'echo-tr-0001' });
  b.update(fs_.doc('unsaid/echo-tr-0001'), { replyCount: inc(1), lastReply: replyId });
  b.set(fs_.doc('rate_limits/bob'), { unsaidReply: ts() }, { merge: true });
  return b;
}

/** The batch the client sends to delete the member's own reply. */
function deleteBatch(env, replyId, { deleteOwner, deletePointer }) {
  const fs_ = env.authenticatedContext('bob', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
  const b = fs_.batch();
  b.delete(fs_.doc(`unsaid/echo-tr-0001/replies/${replyId}`));
  if (deleteOwner) b.delete(fs_.doc(`unsaid_reply_owners/${replyId}`));
  if (deletePointer) b.delete(fs_.doc(`unsaid_my_replies/${replyId}`));
  b.update(fs_.doc('unsaid/echo-tr-0001'), { replyCount: inc(-1), lastReply: replyId });
  return b;
}

before(async () => {
  if (!enabled) return;
  const oldRules = execFileSync('git', ['show', `${OLD_RULES_COMMIT}:firestore.rules`], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  const mk = (projectId, rules) => initializeTestEnvironment({ projectId, firestore: { rules, host, port: Number(port) } });
  oldEnv = await mk('demo-transition-old', oldRules);
  newEnv = await mk('demo-transition-new', fs.readFileSync('./firestore.rules', 'utf8'));
});

after(async () => {
  await oldEnv?.cleanup();
  await newEnv?.cleanup();
});

test('TR-1: NEW client + OLD rules: replying and deleting are refused (the unsaid_my_replies pointer has no rule yet), and nothing is corrupted', { skip }, async () => {
  await seed(oldEnv);
  const before_ = await snapshot(oldEnv);
  await assertFails(replyBatch(oldEnv, 'reply-new-00001', { pointer: true }).commit());
  // The new client deleting an existing reply (owner kept, pointer deleted) is refused too.
  await oldEnv.withSecurityRulesDisabled(async (ctx) => ctx.firestore().doc('unsaid_my_replies/reply-old-00001').set({ authorId: 'bob', postId: 'echo-tr-0001' }));
  await assertFails(deleteBatch(oldEnv, 'reply-old-00001', { deleteOwner: false, deletePointer: true }).commit());
  const after_ = await snapshot(oldEnv);
  assert.equal(after_['unsaid/echo-tr-0001/replies/reply-old-00001'], before_['unsaid/echo-tr-0001/replies/reply-old-00001'], 'the refused delete changed nothing');
  assert.equal(after_['unsaid_reply_owners/reply-old-00001'], before_['unsaid_reply_owners/reply-old-00001']);
  assert.equal(after_['unsaid/echo-tr-0001'], before_['unsaid/echo-tr-0001'], 'the counter did not move');
  await oldEnv.withSecurityRulesDisabled(async (ctx) => {
    assert.equal((await ctx.firestore().doc('unsaid/echo-tr-0001/replies/reply-new-00001').get()).exists, false, 'no half-written reply');
    assert.equal((await ctx.firestore().doc('unsaid_reply_owners/reply-new-00001').get()).exists, false);
  });
});

test('TR-2: OLD client + OLD rules (today): replying and deleting work', { skip }, async () => {
  await seed(oldEnv);
  await assertSucceeds(replyBatch(oldEnv, 'reply-old-00002', { pointer: false }).commit());
  await assertSucceeds(deleteBatch(oldEnv, 'reply-old-00002', { deleteOwner: true, deletePointer: false }).commit());
  await assertSucceeds(deleteBatch(oldEnv, 'reply-old-00001', { deleteOwner: true, deletePointer: false }).commit());
});

test('TR-3: OLD client + NEW rules: replying still works, but deleting a reply is refused (it tries to delete the owner record), and nothing is corrupted', { skip }, async () => {
  await seed(newEnv);
  await assertSucceeds(replyBatch(newEnv, 'reply-old-00003', { pointer: false }).commit());
  await newEnv.withSecurityRulesDisabled(async (ctx) => {
    assert.deepEqual((await ctx.firestore().doc('unsaid_reply_owners/reply-old-00003').get()).data(), { authorId: 'bob', postId: 'echo-tr-0001' }, 'an old client still writes a correct owner record');
  });
  const before_ = await snapshot(newEnv);
  await assertFails(deleteBatch(newEnv, 'reply-old-00001', { deleteOwner: true, deletePointer: false }).commit());
  await assertFails(deleteBatch(newEnv, 'reply-old-00003', { deleteOwner: true, deletePointer: false }).commit());
  const intact = await snapshot(newEnv);
  assert.ok(intact['unsaid/echo-tr-0001/replies/reply-old-00001'] && intact['unsaid_reply_owners/reply-old-00001'], 'the reply and its owner record still exist');
  assert.deepEqual(intact, before_, 'the refused deletes changed nothing: the reply, the owner record and the counter are intact');
  // The only thing that fails is the owner-record delete: the same batch without it is allowed once the pointer exists.
  await newEnv.withSecurityRulesDisabled(async (ctx) => ctx.firestore().doc('unsaid_my_replies/reply-old-00001').set({ authorId: 'bob', postId: 'echo-tr-0001' }));
  await assertSucceeds(deleteBatch(newEnv, 'reply-old-00001', { deleteOwner: false, deletePointer: true }).commit());
});

test('TR-4: NEW client + NEW rules (the end state): replying and deleting work, the owner record survives, and an unbackfilled old reply needs its pointer', { skip }, async () => {
  await seed(newEnv);
  await assertSucceeds(replyBatch(newEnv, 'reply-new-00004', { pointer: true }).commit());
  await assertSucceeds(deleteBatch(newEnv, 'reply-new-00004', { deleteOwner: false, deletePointer: true }).commit());
  await newEnv.withSecurityRulesDisabled(async (ctx) => {
    assert.equal((await ctx.firestore().doc('unsaid_reply_owners/reply-new-00004').get()).exists, true, 'the owner record survives');
  });
  // An old reply with no pointer yet (before the backfill) can not be deleted by the new client; with the pointer it can.
  await assertFails(deleteBatch(newEnv, 'reply-old-00001', { deleteOwner: false, deletePointer: true }).commit());
  await newEnv.withSecurityRulesDisabled(async (ctx) => ctx.firestore().doc('unsaid_my_replies/reply-old-00001').set({ authorId: 'bob', postId: 'echo-tr-0001' }));
  await assertSucceeds(deleteBatch(newEnv, 'reply-old-00001', { deleteOwner: false, deletePointer: true }).commit());
});
