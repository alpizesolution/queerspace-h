// Production runs on Cloud Run behind server.mjs, an Express adapter with its own route table, its own body parsing and its own
// response object, not Vercel's. These tests boot the real server.mjs on a local port and talk to it over HTTP, so they prove the
// moderation POST (served by /api/admin-growth) really works through that adapter. These need no credentials; the admin flows
// are in cloud-run-adapter.integration.test.js (emulators).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

let server;
let base;

before(async () => {
  const { startServer } = await import('../../server.mjs');
  server = startServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => (server.listening ? resolve() : server.once('listening', resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const send = (path, { method = 'POST', body, headers = {} } = {}) =>
  fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });

test('server.mjs routes /api/admin-growth, and moderation does not need a route of its own', () => {
  const source = fs.readFileSync('server.mjs', 'utf8');
  assert.match(source, /\['\/api\/admin-growth', adminGrowth\]/);
  // A separate /api/moderation would 404 on Cloud Run unless it were added to this table; the feature does not use one.
  assert.doesNotMatch(source, /\/api\/moderation/);
  assert.equal(fs.existsSync('api/moderation.js'), false);
});

test('POST and GET reach the admin-only handler, and both refuse a request with no sign-in', async () => {
  const post = await send('/api/admin-growth', { body: { action: 'ban', uid: 'someone-else-1', reason: 'x' } });
  assert.equal(post.status, 401);
  assert.deepEqual(await post.json(), { error: 'unauthenticated' });
  const get = await send('/api/admin-growth', { method: 'GET' });
  assert.equal(get.status, 401);
  assert.deepEqual(await get.json(), { error: 'unauthenticated' });
  // A malformed Authorization header is not a token either.
  assert.equal((await send('/api/admin-growth', { body: { action: 'lookup' }, headers: { Authorization: 'Basic abc' } })).status, 401);
});

test('responses are JSON, never cached, kept out of search, and carry the site security headers', async () => {
  const res = await send('/api/admin-growth', { body: { action: 'lookup' } });
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
});

test('a body that is not valid JSON is a 400 from the adapter, and nothing reaches the handler', async () => {
  const res = await send('/api/admin-growth', { body: '{"action": "ban", ' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'invalid_json' });
});

test('methods other than GET and POST are still refused', async () => {
  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    const res = await send('/api/admin-growth', { method, body: method === 'DELETE' ? undefined : {} });
    assert.equal(res.status, 405, method);
    assert.deepEqual(await res.json(), { error: 'method_not_allowed' });
  }
});

test('there is no /api/moderation address, and unknown API paths stay 404', async () => {
  for (const path of ['/api/moderation', '/api/admin-growth/extra', '/api/nope']) {
    const res = await send(path, { body: {} });
    assert.equal(res.status, 404, path);
    assert.deepEqual(await res.json(), { error: 'not_found' });
  }
});

test('a trailing slash still reaches the same handler', async () => {
  assert.equal((await send('/api/admin-growth/', { method: 'GET' })).status, 401);
});
