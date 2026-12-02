// The admin Reports page shows the Echo or reply each report is about, and removes the reported one.
import '../../test/dom-setup.ts';
import test, { mock, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AdminReport } from '../services/adminInboxService.ts';
import type { ReportedEchoContent } from '../services/adminService.ts';

const realAdmin = await import('../services/adminService.ts');
const realSuspension = await import('../services/suspensionService.ts');
const realModeration = await import('../services/moderationService.ts');

let statuses: string[] = [];
let lookups: Record<string, unknown>[] = [];
let bans: Record<string, unknown>[] = [];
const AUTHOR = 'replyAuthorUid1234567890XYZ789';

let stored: Record<string, ReportedEchoContent | Error> = {};
let removed: string[] = [];
let removalWorks = true;

mock.module('../services/adminService.ts', {
  namedExports: {
    ...realAdmin,
    loadReportedEcho: async ({ postId, replyId }: { postId: string; replyId: string | null }) => {
      const found = stored[replyId ? `${postId}/${replyId}` : postId];
      if (found instanceof Error) throw found;
      return found ?? { status: 'gone' };
    },
    removeUnsaid: async (id: string) => { removed.push(id); },
    setInboxStatus: async (_c: string, id: string, status: string) => { statuses.push(`${id}:${status}`); },
    // A reply is removed through the moderation API (which records its author first), not a browser delete.
    removeReply: async (postId: string, replyId: string) => {
      removed.push(`${postId}/${replyId}`);
      if (!removalWorks) throw new Error('Could not remove the reply');
    },
  },
});
mock.module('../services/moderationService.ts', {
  namedExports: {
    ...realModeration,
    lookupMember: async (target: Record<string, unknown>) => {
      lookups.push(target);
      return {
        uid: AUTHOR, displayName: null, accountExists: true, isSelf: false, isAdmin: false, banned: false, ban: null, echo: null,
        reply: { id: 'reply1', postId: 'post1', removed: true, text: 'the removed reply text', parentRemoved: false, reportCount: 3, reportReasons: ['Harassment or hate'] },
      };
    },
    banMember: async (input: Record<string, unknown>) => { bans.push(input); return { ok: true, uid: AUTHOR, alreadyBanned: false, replyRemoved: false }; },
  },
});
mock.module('../services/suspensionService.ts', { namedExports: { ...realSuspension, loadSuspensions: async () => ({}) } });

const { ReportsPage } = await import('../admin/InboxPages.tsx');

const report = (id: string, targetId: string, reason: string): AdminReport => ({
  id, reporterId: 'x', targetId, targetType: 'post', reason, createdAt: 1, status: 'open',
});
const echo = (text: string, reply: string | null = null): ReportedEchoContent => ({ status: 'found', kind: 'advice', text, flags: 1, reply });

let confirms: { title: string; run: () => Promise<void> }[] = [];
const show = (items: AdminReport[]) =>
  render(
    <ReportsPage items={items} liveError={false} onRetryLive={() => {}} onConfirm={(c) => confirms.push(c)} formatAgo={() => 'now'}
      focusId={null} onFocusHandled={() => {}} onOpenSupport={() => {}} />,
  );

beforeEach(() => { stored = {}; removed = []; confirms = []; removalWorks = true; statuses = []; lookups = []; bans = []; });
afterEach(cleanup);

test('a reported Echo shows its words, and removing it removes that post', async () => {
  stored = { post1: echo('the reported words') };
  show([report('r1', 'post1', 'Unsaid: Spam or selling')]);
  const shown = await screen.findByRole('figure', { name: 'Reported Echo' });
  assert.ok(within(shown).getByText('the reported words'));

  fireEvent.click(within(shown).getByRole('button', { name: 'Remove Echo' }));
  assert.equal(confirms[0].title, 'Remove this Echo?');
  assert.deepEqual(removed, [], 'nothing is removed before confirming');
  await confirms[0].run();
  assert.deepEqual(removed, ['post1']);
  await screen.findByText('This Echo has already been removed.');
});

test('a reported reply shows with its Echo, and removing it leaves the Echo alone', async () => {
  stored = { 'post1/reply1': echo('asking for advice', 'the unkind reply') };
  show([report('r1', 'post1/reply1', 'Unsaid reply: Harassment or hate')]);
  const shown = await screen.findByRole('figure', { name: 'Reported reply' });
  assert.ok(within(shown).getByText('asking for advice'));
  assert.ok(within(shown).getByText('the unkind reply'));

  fireEvent.click(within(shown).getByRole('button', { name: 'Remove reply' }));
  await confirms[0].run();
  assert.deepEqual(removed, ['post1/reply1']);
  await screen.findByText('This reply has already been removed.');
});

test('removing an Echo updates every report about it or its replies', async () => {
  stored = { post1: echo('words'), 'post1/reply1': echo('words', 'a reply') };
  show([report('r1', 'post1', 'Unsaid: x'), report('r2', 'post1', 'Unsaid: y'), report('r3', 'post1/reply1', 'Unsaid reply: z')]);
  // The two reports about the Echo are one case (with a count); the reply's report is its own case.
  await waitFor(() => assert.equal(screen.getAllByRole('figure').length, 2));
  assert.ok(screen.getByText('2 reports'));
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove Echo' })[0]);
  await confirms[0].run();
  await waitFor(() => assert.equal(screen.queryAllByRole('figure').length, 0));
});

test('a failed removal is reported and the reply stays on screen', async () => {
  stored = { 'post1/reply1': echo('words', 'a reply') };
  removalWorks = false;
  show([report('r1', 'post1/reply1', 'Unsaid reply: x')]);
  fireEvent.click(await screen.findByRole('button', { name: 'Remove reply' }));
  await confirms[0].run();
  await screen.findByText(/Couldn’t save that change/);
  assert.ok(screen.getByRole('figure', { name: 'Reported reply' }));
});

test('content that cannot be read says so and can be tried again', async () => {
  stored = { post1: new Error('offline') };
  show([report('r1', 'post1', 'Unsaid: x')]);
  await screen.findByText(/Couldn’t load the reported Echo/);
  stored = { post1: echo('now it loads') };
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('now it loads');
});

test('reports about one reply are one case with a count, and Resolve and Dismiss settle every report in it', async () => {
  stored = { 'post1/reply1': { status: 'gone' } };
  show(['r1', 'r2', 'r3', 'r4', 'r5'].map((id) => report(id, 'post1/reply1', 'Unsaid reply: Harassment or hate')));
  await screen.findByText('This reply has already been removed.');
  assert.equal(screen.getAllByText('This reply has already been removed.').length, 1, 'one card, not five');
  assert.ok(screen.getByText('5 reports'));
  assert.ok(screen.getByText('Harassment or hate · 5 reports'));
  fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
  await waitFor(() => assert.equal(statuses.length, 5));
  assert.deepEqual(new Set(statuses), new Set(['r1', 'r2', 'r3', 'r4', 'r5'].map((id) => `${id}:resolved`)));
  statuses = [];
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => assert.equal(statuses.length, 5));
  assert.ok(statuses.every((x) => x.endsWith(':dismissed')));
});

test('a removed reply still has Ban Member; the modal is given the reply and Echo (never a uid) and shows the server-resolved author', async () => {
  stored = { 'post1/reply1': { status: 'gone' } };
  show([report('r1', 'post1/reply1', 'Unsaid reply: Harassment or hate'), report('r2', 'post1/reply1', 'Unsaid reply: Harassment or hate')]);
  await screen.findByText('This reply has already been removed.');
  const group = screen.getByRole('group', { name: "Moderate this reply's author" });
  assert.equal(bans.length, 0);
  fireEvent.click(within(group).getByRole('button', { name: /Ban Member/ }));

  await screen.findByText(AUTHOR);
  assert.deepEqual(lookups, [{ postId: 'post1', replyId: 'reply1' }], 'the browser names the reply and its Echo, not a member');
  assert.ok(screen.getByText('the removed reply text'));
  assert.ok(screen.getByText('reply1'));
  assert.ok(screen.getByText('post1'));
  // Nothing happens until there is a reason and the last six characters of the UID.
  const confirm = screen.getByRole('button', { name: 'Confirm Ban' }) as HTMLButtonElement;
  assert.equal(confirm.disabled, true);
  fireEvent.change(screen.getByPlaceholderText(/What happened/), { target: { value: 'Hate speech' } });
  assert.equal(confirm.disabled, true, 'a reason alone is not enough');
  fireEvent.change(screen.getByRole('textbox', { name: /last 6 characters/ }), { target: { value: 'wrong1' } });
  assert.equal(confirm.disabled, true);
  fireEvent.change(screen.getByRole('textbox', { name: /last 6 characters/ }), { target: { value: AUTHOR.slice(-6) } });
  assert.equal(confirm.disabled, false);
  assert.equal(bans.length, 0, 'still nothing sent');
  fireEvent.click(confirm);
  await waitFor(() => assert.equal(bans.length, 1));
  assert.equal(bans[0].uid, undefined, 'the browser never supplies the uid that is banned');
  assert.equal(bans[0].postId, 'post1');
  assert.equal(bans[0].replyId, 'reply1');
  assert.equal(bans[0].source, 'reply_report');
});

test('Cancel closes the reply ban modal without banning anyone', async () => {
  stored = { 'post1/reply1': { status: 'gone' } };
  show([report('r1', 'post1/reply1', 'Unsaid reply: Harassment or hate')]);
  await screen.findByText('This reply has already been removed.');
  fireEvent.click(screen.getByRole('button', { name: /Ban Member/ }));
  await screen.findByText(AUTHOR);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => assert.equal(screen.queryByText(AUTHOR), null));
  assert.equal(bans.length, 0);
});

test('a parent Echo report still bans through the Echo id, and a report about a member is not merged', async () => {
  stored = { post1: { status: 'gone' } };
  show([report('r1', 'post1', 'Unsaid: Spam')]);
  await screen.findByText('This Echo has already been removed.');
  fireEvent.click(within(screen.getByRole('group', { name: "Moderate this Echo's author" })).getByRole('button', { name: /Ban Member/ }));
  await waitFor(() => assert.equal(lookups.length, 1));
  assert.deepEqual(lookups[0], { echoId: 'post1' });
});
