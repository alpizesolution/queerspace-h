// The admin Reports page shows the Echo or reply each report is about, and removes the reported one.
import '../../test/dom-setup.ts';
import test, { mock, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AdminReport } from '../services/adminInboxService.ts';
import type { ReportedEchoContent } from '../services/adminService.ts';

const realAdmin = await import('../services/adminService.ts');
const realUnsaid = await import('../services/unsaidService.ts');
const realSuspension = await import('../services/suspensionService.ts');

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
  },
});
mock.module('../services/unsaidService.ts', {
  namedExports: {
    ...realUnsaid,
    deleteUnsaidReply: async (postId: string, replyId: string) => { removed.push(`${postId}/${replyId}`); return removalWorks; },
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

beforeEach(() => { stored = {}; removed = []; confirms = []; removalWorks = true; });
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
  await waitFor(() => assert.equal(screen.getAllByRole('figure').length, 3));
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
