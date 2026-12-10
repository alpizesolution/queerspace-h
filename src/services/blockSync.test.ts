// Which blocks this device holds, whose they are, and what is queued for the cloud. The writes themselves are tested against the emulators
// (test/api/block-sync.integration.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';

const data = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => data.get(k) ?? null,
  setItem: (k: string, v: string) => void data.set(k, String(v)),
  removeItem: (k: string) => void data.delete(k),
};
const { blocksOnThisDevice, deviceBelongsTo, dropPendingBlocks, pendingBlocks, reconcileBlocks, recordBlock, PENDING_BLOCKS_KEY } = await import('./blockSync.ts');
const oldList = (ids: string[]) => data.set('queerspace_blocked_ids', JSON.stringify(ids));
const sorted = (ids: string[]) => [...ids].sort();
test.beforeEach(() => data.clear());

test('device-only blocks from an older version are queued for the account the device shows they belong to', () => {
  oldList(['x', 'y']);
  assert.deepEqual(sorted(reconcileBlocks('A', ['x', 'z'], true)), ['x', 'y', 'z']);
  assert.deepEqual(pendingBlocks('A'), ['y'], 'only what the cloud is missing');
});

test('a cloud block this device never had is kept, and nothing is ever queued for removal', () => {
  assert.deepEqual(reconcileBlocks('A', ['cloud-only'], false), ['cloud-only']);
  assert.deepEqual(pendingBlocks('A'), []);
});

test('an ownerless list that cannot be shown to be this account’s still hides locally and is NEVER queued, on this start or later ones', () => {
  oldList(['x']);
  assert.deepEqual(reconcileBlocks('B', [], false), ['x']);
  assert.deepEqual(pendingBlocks('B'), []);
  assert.deepEqual(reconcileBlocks('B', [], true), ['x']);
  assert.deepEqual(pendingBlocks('B'), [], 'a later start does not adopt it');
});

test('account switch: A’s pending block is never queued for, or shown to, B', () => {
  recordBlock('A', 'blocked-by-a');
  assert.deepEqual(reconcileBlocks('B', [], true), []);
  assert.deepEqual(pendingBlocks('B'), []);
  assert.deepEqual(pendingBlocks('A'), ['blocked-by-a'], 'it waits for A');
  assert.deepEqual(blocksOnThisDevice('B'), []);
  assert.deepEqual(reconcileBlocks('A', [], false), ['blocked-by-a']);
});

test('account switch when the cached list and its owner are still on the device (a lost session)', () => {
  reconcileBlocks('A', ['synced-by-a'], false);
  assert.deepEqual(reconcileBlocks('B', [], true), []);
  assert.deepEqual(pendingBlocks('B'), []);
});

test('a new block is filed under the account at once, even before an old list has been judged', () => {
  oldList(['old']);
  recordBlock('A', 'new');
  assert.deepEqual(pendingBlocks('A'), ['new']);
  assert.deepEqual(sorted(blocksOnThisDevice('A')), ['new', 'old']);
  reconcileBlocks('A', [], true);
  assert.deepEqual(sorted(pendingBlocks('A')), ['new', 'old']);
});

test('pending blocks are stored outside the prefix that signing out clears, and a guest’s are dropped', () => {
  recordBlock('A', 'x');
  assert.equal(/^(queerspace|hiraya|vespera)_/.test(PENDING_BLOCKS_KEY), false);
  dropPendingBlocks('A');
  assert.deepEqual(pendingBlocks('A'), []);
});

test('proof of ownership needs a finished profile with the same pseudonym and no differing birthday', () => {
  const local = { displayName: 'Moonflower', birthDate: '1990-05-05', profileComplete: true };
  assert.equal(deviceBelongsTo(local, { displayName: 'Moonflower', birthDate: '1990-05-05' }), true);
  assert.equal(deviceBelongsTo(local, { displayName: 'Moonflower' }), true);
  assert.equal(deviceBelongsTo(local, { displayName: 'Starfruit', birthDate: '1990-05-05' }), false);
  assert.equal(deviceBelongsTo(local, { displayName: 'Moonflower', birthDate: '1991-01-01' }), false);
  assert.equal(deviceBelongsTo(local, {}), false, 'an account with no finished profile proves nothing');
  assert.equal(deviceBelongsTo(null, { displayName: 'Moonflower' }), false);
});

test('a block made with no signed-in account only hides on this device', () => {
  recordBlock(null, 'x');
  assert.deepEqual(blocksOnThisDevice('A'), ['x']);
  assert.deepEqual(pendingBlocks('A'), []);
});
