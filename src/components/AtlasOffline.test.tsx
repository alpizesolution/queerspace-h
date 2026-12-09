import '../../test/dom-setup.ts';
import test, { mock, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';

// ATLAS while the map is switched off (utils/atlasAvailability.ts). The real flag is used; the map, the config and the network are
// stand-ins that record whether anything touched them.
let mapRendered = 0;
let tileConfigCalls = 0;
mock.module('../lib/firebase.ts', { namedExports: { auth: { currentUser: { uid: 'alice', getIdToken: async () => 'token' } }, db: null } });
mock.module('../utils/atlasConfig.ts', { namedExports: { tileConfig: () => { tileConfigCalls += 1; return { url: 'https://tiles.test/{z}/{x}/{y}.png', attribution: 'x', maxZoom: 18, tone: 'dark' }; } } });
// The flag is pinned to true here so these tests keep covering the notice whether or not the real map is switched on.
mock.module('../utils/atlasAvailability.ts', { namedExports: { MAP_TEMPORARILY_UNAVAILABLE: true } });
mock.module('./AtlasMap.tsx', {
  namedExports: {
    starIcon: () => ({}),
    AtlasMap: () => { mapRendered += 1; return <div data-testid="fake-map" />; },
  },
});

const { AtlasPage } = await import('./AtlasPage.tsx');

let requests: string[] = [];
beforeEach(() => {
  mapRendered = 0; tileConfigCalls = 0; requests = [];
  (window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: q.includes('min-width: 1024px'), addEventListener() {}, removeEventListener() {} });
  globalThis.fetch = (async (url: string) => { requests.push(String(url)); return { ok: true, status: 200, json: async () => ({ memories: [] }) }; }) as unknown as typeof fetch;
});
afterEach(() => cleanup());

test('shows the calm notice with the exact copy', async () => {
  render(<AtlasPage memberName="Alice" />);
  const notice = await screen.findByTestId('atlas-offline');
  assert.equal(notice.getAttribute('role'), 'status');
  assert.ok(screen.getByRole('heading', { name: 'This corner of the universe is temporarily offline' }));
  const text = notice.textContent ?? '';
  assert.match(text, /Our cosmic map is undergoing a little stardust maintenance\./);
  assert.match(text, /Your memories are safe among the stars — this space will be back soon\./);
  assert.match(text, /See you among the stars\./);
  assert.match(text, /🌌/);
  assert.match(text, /✨/);
  assert.match(text, /💜/);
});

test('no map is created, no tile config is read, no request is made, no memories are loaded', async () => {
  const { container } = render(<AtlasPage memberName="Alice" />);
  await screen.findByTestId('atlas-offline');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(mapRendered, 0, 'AtlasMap never rendered');
  assert.equal(tileConfigCalls, 0, 'the tile configuration is never read');
  assert.deepEqual(requests, [], 'no network request of any kind (no /api/atlas, no tiles)');
  assert.equal(screen.queryByTestId('fake-map'), null);
  assert.equal(container.querySelectorAll('img, iframe, canvas, .leaflet-container, .leaflet-tile').length, 0);
  assert.equal(container.querySelectorAll('[src*="cartocdn"], [src*="tiles"], [src*="openstreetmap"]').length, 0);
});

test('nothing technical is shown: no key, provider or error wording, and no map controls', async () => {
  const { container } = render(<AtlasPage memberName="Alice" />);
  await screen.findByTestId('atlas-offline');
  const text = container.textContent ?? '';
  assert.doesNotMatch(text, /api key|api_key|key required|carto|tile|provider|leaflet|error|failed|unavailable|401|403/i);
  assert.equal(screen.queryByRole('tab'), null, 'no Community / My memories tabs');
  assert.equal(screen.queryByRole('button', { name: /new memory/i }), null);
  assert.equal(screen.queryByText(/recent memories/i), null);
  assert.equal(container.querySelectorAll('button').length, 0, 'no controls that need the map');
  assert.ok(screen.getByText('ATLAS'));
});

test('the notice sits in the same stage box the map uses, so the page around it keeps its layout', async () => {
  const { container } = render(<AtlasPage memberName="Alice" />);
  const notice = await screen.findByTestId('atlas-offline');
  const stage = notice.parentElement!;
  assert.ok(stage.classList.contains('atlas-stage') && stage.classList.contains('relative') && stage.classList.contains('overflow-hidden'));
  for (const cls of ['absolute', 'inset-0', 'flex', 'items-center', 'justify-center']) assert.ok(notice.classList.contains(cls), cls);
  assert.ok(container.firstElementChild!.className.includes('100dvh'), 'same full-height wrapper as the map page');
});

test('the animation respects reduced motion, and the map code and config are still in the source', () => {
  const css = fs.readFileSync('src/index.css', 'utf8').replace(/\r\n/g, '\n');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[^}]*\{[^}]*atlas-offline-star[^}]*animation: none/s);
  assert.ok(fs.existsSync('src/components/AtlasMap.tsx'));
  assert.match(fs.readFileSync('src/utils/atlasConfig.ts', 'utf8'), /tileConfig/);
  const page = fs.readFileSync('src/components/AtlasPage.tsx', 'utf8');
  assert.match(page, /AtlasMapPage/);
  assert.match(page, /MAP_TEMPORARILY_UNAVAILABLE \? <AtlasOfflinePage \/> : <AtlasMapPage/);
});
