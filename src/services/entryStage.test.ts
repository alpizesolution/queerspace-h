import test from 'node:test';
import assert from 'node:assert/strict';
import { entryStageFor } from './entryStage.ts';

test('startup permutations: what a visitor sees first', () => {
  // New user (no session) -> Welcome, where Get Started / Guest / Sign In are chosen
  assert.equal(entryStageFor({ configured: true, hasSession: false }), 'welcome');
  // Existing persisted guest, member, or an administrator's Google session -> straight into the app (the session is restored; nothing is asked)
  assert.equal(entryStageFor({ configured: true, hasSession: true }), 'app');
  // No Firebase (local mode): there is no account to choose
  assert.equal(entryStageFor({ configured: false, hasSession: false }), 'app');
});
