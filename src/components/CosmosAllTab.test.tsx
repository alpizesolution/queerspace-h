import '../../test/dom-setup.ts';
import test, { mock, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { LookingForPost } from '../utils/lookingFor.ts';
import type { CommunityPost } from '../types.ts';

/** The All tab of Cosmos, rendered: both kinds mixed by date, labelled, and each still usable. */
let board: LookingForPost[] = [];
let talk: CommunityPost[] = [];
let boardError: 'denied' | 'failed' | null = null;
let talkError = false;
let categories: string[] = [];

const realLookingFor = await import('../services/lookingForService.ts');
mock.module('../services/lookingForService.ts', {
  namedExports: {
    ...realLookingFor,
    isLookingForAvailable: () => true,
    subscribeToLookingFor: (category: string, onPosts: (p: LookingForPost[], uid: string) => void, onError: (r: 'denied' | 'failed') => void) => {
      categories.push(category);
      setTimeout(() => (boardError ? onError(boardError) : onPosts(board.filter((p) => category === 'all' || p.intention === category), 'me')), 0);
      return () => {};
    },
  },
});
const realCommunity = await import('../services/communityService.ts');
mock.module('../services/communityService.ts', {
  namedExports: {
    ...realCommunity,
    isCommunityAvailable: () => true,
    fetchIsCommunityAdmin: async () => false,
    subscribeToReplies: () => () => {},
    subscribeToCommunity: (onPosts: (p: CommunityPost[], uid: string) => void, onError: () => void) => {
      setTimeout(() => (talkError ? onError() : onPosts(talk, 'me')), 0);
      return () => {};
    },
  },
});
const realStardust = await import('../hooks/useStardust.ts');
mock.module('../hooks/useStardust.ts', {
  namedExports: { ...realStardust, useStardust: () => ({ given: {}, pending: {}, error: null, clearError: () => {}, countFor: (_id: string, base: number) => base, toggle: async () => {} }) },
});

// jsdom has no element scrolling; the category chips ask for it.
(Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
(Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const { CommunityFeedView } = await import('./CommunityFeedView.tsx');

const minutesAgo = (n: number) => Date.now() - n * 60_000;
const seeking = (title: string, minutes: number, over: Partial<LookingForPost> = {}): LookingForPost => ({
  id: `u_${title}`, authorId: `lf-${title}`, author: 'Willow', authorPronouns: 'she/her', title, age: 27, flair: 'All WLW',
  intro: 'x'.repeat(110), lookingFor: 'y'.repeat(110), intention: 'dating', tags: [], isNsfw: false, contentWarning: null,
  requestsPaused: false, timestamp: minutesAgo(minutes), ...over,
});
const sharing = (title: string, minutes: number, over: Partial<CommunityPost> = {}): CommunityPost => ({
  id: `c_${title}`, authorId: `co-${title}`, author: 'Robin', authorPronouns: 'they/them', category: 'talk', title, content: 'Hello all',
  timestamp: minutesAgo(minutes), likes: 0, stardustCount: 0, replyCount: 0, replies: [], tags: [], ...over,
});

const prefs = { displayName: 'Me', pronouns: 'she/her', intention: 'open', topics: [], region: 'Anywhere', birthDate: '1995-01-01', profileComplete: true } as never;
const cosmos = (props: { blockedPartnerIds?: string[] } = {}) => render(<CommunityFeedView userPrefs={prefs} {...props} />);
const titles = () => Array.from(document.querySelectorAll('article')).map((a) => a.querySelector('h2, h3')?.textContent);
const cardOf = (title: string) => screen.getByText(title).closest('article') as HTMLElement;
const tab = (name: string) => within(screen.getByRole('tablist', { name: 'Cosmos sections' })).getByRole('tab', { name });

beforeEach(() => {
  board = [seeking('Seeking newest', 1), seeking('Seeking older', 30)];
  talk = [sharing('Talk middle', 10), sharing('Talk oldest', 60)];
  boardError = null; talkError = false; categories = [];
});
afterEach(cleanup);

test('Cosmos opens on All, first of three tabs', async () => {
  cosmos();
  assert.deepEqual(within(screen.getByRole('tablist', { name: 'Cosmos sections' })).getAllByRole('tab').map((t) => t.textContent), ['All', 'Looking For', 'Community']);
  assert.equal(tab('All').getAttribute('aria-selected'), 'true');
  await screen.findByText('Seeking newest');
});

test('All mixes both kinds newest first, labels every card, and has no filter controls', async () => {
  cosmos();
  await screen.findByText('Talk oldest');
  assert.deepEqual(titles(), ['Seeking newest', 'Talk middle', 'Seeking older', 'Talk oldest']);
  assert.ok(within(cardOf('Seeking newest')).getByText('Looking For'));
  assert.ok(within(cardOf('Talk middle')).getByText('Community'));
  assert.equal(screen.queryByRole('button', { name: /Filters/ }), null);
  assert.ok(within(cardOf('Seeking newest')).getByRole('button', { name: /More for/ }), 'Looking For cards keep their menu');
  assert.ok(within(cardOf('Talk middle')).getByRole('button', { name: '0 replies' }), 'Community cards keep replies');
});

test('the other tabs show one kind each, without the type label, and keep their own filters', async () => {
  cosmos();
  await screen.findByText('Talk middle');
  fireEvent.click(tab('Looking For'));
  await screen.findByText('Seeking newest');
  assert.deepEqual(titles(), ['Seeking newest', 'Seeking older']);
  assert.equal(within(cardOf('Seeking newest')).queryByText('Looking For'), null);
  assert.ok(screen.getByRole('button', { name: /Filters/ }));
  fireEvent.click(tab('Community'));
  assert.deepEqual(titles(), ['Talk middle', 'Talk oldest']);
  assert.equal(within(cardOf('Talk middle')).queryByText('Community'), null);
});

test('a filter chosen in Looking For does not hide anything in All', async () => {
  board = [seeking('A date', 1), seeking('A friend', 2, { intention: 'friendship' })];
  cosmos();
  await screen.findByText('A date');
  fireEvent.click(tab('Looking For'));
  fireEvent.click(screen.getByRole('tab', { name: 'Friendship' }));
  await screen.findByText('A friend');
  assert.equal(screen.queryByText('A date'), null);
  fireEvent.click(tab('All'));
  assert.ok(await screen.findByText('A date'));
  assert.equal(categories.at(-1), 'all');
});

test('blocked members are left out of All, whichever kind they posted', async () => {
  cosmos({ blockedPartnerIds: ['lf-Seeking newest', 'co-Talk middle'] });
  await screen.findByText('Talk oldest');
  assert.deepEqual(titles(), ['Seeking older', 'Talk oldest']);
});

test('New post in All asks which kind, and opens that composer while staying on All', async () => {
  cosmos();
  await screen.findByText('Talk middle');
  fireEvent.click(screen.getAllByRole('button', { name: 'New post' })[0]);
  fireEvent.click(screen.getByRole('button', { name: /Looking For Post/ }));
  assert.ok(await screen.findByRole('textbox', { name: 'About me' }), 'the Looking For composer');
  assert.equal(tab('All').getAttribute('aria-selected'), 'true');
  // Switching kinds inside the composer carries the words across and still stays on All.
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Movie night' } });
  fireEvent.click(screen.getByRole('radio', { name: /Community Post/ }));
  await screen.findByRole('textbox', { name: 'Post content' });
  assert.equal((screen.getByLabelText('Title') as HTMLInputElement).value, 'Movie night');
  assert.equal(tab('All').getAttribute('aria-selected'), 'true');
  fireEvent.click(screen.getByRole('radio', { name: /Looking For Post/ }));
  assert.ok(await screen.findByRole('textbox', { name: 'About me' }));
  assert.equal((screen.getByLabelText('Title') as HTMLInputElement).value, 'Movie night');
  assert.equal(tab('All').getAttribute('aria-selected'), 'true');
});

test('a member who cannot read Looking For still sees Community in All, with a short explanation', async () => {
  boardError = 'denied';
  cosmos();
  await screen.findByText('Talk middle');
  assert.deepEqual(titles(), ['Talk middle', 'Talk oldest']);
  assert.ok(screen.getByText(/Looking For posts are for adult members/));
});

test('if Community cannot load, All still shows Looking For and says so', async () => {
  talkError = true;
  cosmos();
  await screen.findByText('Seeking newest');
  assert.deepEqual(titles(), ['Seeking newest', 'Seeking older']);
  assert.ok(screen.getByText(/Couldn’t load Community posts/));
});

test('an empty All says so and offers to write a post', async () => {
  board = []; talk = [];
  cosmos();
  assert.ok(await screen.findByText('Nothing here yet'));
  fireEvent.click(screen.getByRole('button', { name: 'Write a post' }));
  assert.ok(screen.getByRole('button', { name: /Community Post/ }));
});
