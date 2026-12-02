'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createServer } = require('../server.cjs');
const { ProviderError } = require('../lib/provider.cjs');

const root = path.resolve(__dirname, '..');
const blockId = '0123456789abcdef01234567';
const listPath = '/api/channels/1054/blocks';
const playbackPath = `${listPath}/${blockId}/playback`;
const listing = { channelId: '1054', blocks: [{ id: blockId, title: 'An archive block', duration: 3600 }], total: 1, nextCursor: null };
const selected = { type: 'file', url: 'https://archive.org/download/fixture/block.mp4', startTime: 0, trimStart: 0, trimEnd: 3600, blockId };
const rotation = { type: 'file', url: 'https://archive.org/download/fixture/rotation.mp4', startTime: 300, trimStart: 0, trimEnd: 3600 };

async function fixture(t, options = {}) {
  const calls = { list: [], block: [], rotation: [] };
  const provider = {
    listArchiveBlocks: async (...args) => { calls.list.push(args); return structuredClone(listing); },
    getArchiveBlockPlayback: async (...args) => { calls.block.push(args); return structuredClone(selected); },
    getPlayback: async (...args) => { calls.rotation.push(args); return structuredClone(rotation); },
    ...options.provider,
  };
  const server = createServer({ root, updates: {}, guide: {}, ...options, provider });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const host = options.publicOrigin ? new URL(options.publicOrigin).host : `127.0.0.1:${server.address().port}`;
  const request = (requestPath, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const pending = http.request({ host: '127.0.0.1', port: server.address().port, path: requestPath, method, headers: { Host: host, ...headers } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    pending.on('error', reject);
    pending.end(body);
  });
  return { request, calls, origin: options.publicOrigin || `http://${host}` };
}

async function signIn(request, origin, password) {
  const page = await request('/auth/login');
  const csrf = page.body.match(/name="csrf" value="([a-f0-9]{64})"/)[1];
  const response = await request('/auth/login', { method: 'POST', headers: {
    Origin: origin, Cookie: page.headers['set-cookie'][0].split(';')[0], 'Content-Type': 'application/x-www-form-urlencoded',
  }, body: new URLSearchParams({ csrf, password }).toString() });
  assert.equal(response.status, 303);
  return response.headers['set-cookie'][0].split(';')[0];
}

test('archive block routes forward only the fixed channel, validated block identifier and URLSearchParams', async t => {
  const { request, calls } = await fixture(t);
  const response = await request(`${listPath}?q=Adult+Swim+%2707&limit=40&cursor=fixture-page`);
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /^application\/json/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['access-control-allow-origin'], undefined);
  assert.deepEqual(JSON.parse(response.body), listing);
  assert.equal(calls.list.length, 1);
  assert.equal(calls.list[0].length, 2);
  assert.equal(calls.list[0][0], '1054');
  assert(calls.list[0][1] instanceof URLSearchParams);
  assert.deepEqual([...calls.list[0][1]], [['q', "Adult Swim '07"], ['limit', '40'], ['cursor', 'fixture-page']]);
  const playback = await request(playbackPath);
  assert.equal(playback.status, 200);
  assert.deepEqual(JSON.parse(playback.body), selected);
  assert.deepEqual(calls.block, [['1054', blockId]]);
  const normal = await request('/api/channels/1054/playback');
  assert.equal(normal.status, 200);
  assert.deepEqual(JSON.parse(normal.body), rotation);
  assert.deepEqual(calls.rotation, [['1054']]);
});

test('archive block list and selection are GET-only and reject foreign hosts and origins before provider work', async t => {
  const { request, calls } = await fixture(t);
  for (const route of [listPath, playbackPath]) {
    const head = await request(route, { method: 'HEAD' });
    assert.equal(head.status, 405, route);
    assert.equal(head.headers.allow, 'GET');
    assert.equal(head.body, '');
    assert.equal((await request(route, { method: 'POST' })).status, 405);
    assert.equal((await request(route, { headers: { Origin: 'https://attacker.example' } })).status, 403);
    assert.equal((await request(route, { headers: { Host: 'attacker.example' } })).status, 403);
    assert.equal((await request(route, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  }
  assert.deepEqual(calls, { list: [], block: [], rotation: [] });
});

test('archive selection never accepts client URLs, other channels, malformed IDs or playback query parameters', async t => {
  const { request, calls } = await fixture(t);
  for (const route of [
    '/api/channels/339/blocks',
    `/api/channels/339/blocks/${blockId}/playback`,
    `/api/channels/us-espn/blocks/${blockId}/playback`,
    `${listPath}/${blockId.toUpperCase()}/playback`,
    `${listPath}/${blockId.slice(1)}/playback`,
    `${listPath}/${blockId}0/playback`,
    `${listPath}/https%3A%2F%2Fattacker.example%2Fblock.mp4/playback`,
    `${listPath}/..%2F..%2Fprivate/playback`,
  ]) assert.equal((await request(route)).status, 404, route);
  for (const route of [
    `${playbackPath}?url=https://attacker.example/private-fixture`,
    `${playbackPath}?cursor=private-cursor-fixture`,
    '/api/channels/1054/playback?block=private-block-fixture',
    '/api/channels/339/blocks?q=private-query-fixture',
    '/archive-ui.js?url=https://attacker.example/private-fixture',
    'https://attacker.example/api/channels/1054/blocks',
  ]) {
    const response = await request(route);
    assert.equal(response.status, 400, route);
    assert.doesNotMatch(response.body, /private-fixture|private-cursor|private-block|private-query|attacker\.example/);
  }
  assert.deepEqual(calls, { list: [], block: [], rotation: [] });
});

test('block-list provider validation errors remain bounded JSON errors without echoing query or cursor values', async t => {
  const rejected = [];
  const { request } = await fixture(t, { provider: {
    listArchiveBlocks: async (id, params) => {
      assert.equal(id, '1054');
      assert(params instanceof URLSearchParams);
      rejected.push([...params]);
      throw new ProviderError('The archive block search is invalid.', 'INVALID_REQUEST', 400);
    },
  } });
  for (const query of ['url=https%3A%2F%2Fattacker.example%2Fprivate-fixture', 'q=one&q=private-fixture', 'limit=99999', 'cursor=private-cursor-fixture']) {
    const response = await request(`${listPath}?${query}`);
    assert.equal(response.status, 400);
    assert.deepEqual(JSON.parse(response.body), { error: { code: 'INVALID_REQUEST', message: 'The archive block search is invalid.' } });
    assert.doesNotMatch(response.body, /private-fixture|private-cursor|attacker\.example/);
  }
  assert.equal(rejected.length, 4, 'list parameters are forwarded to the provider validator, rather than treated as playback URLs');
});

test('hosted archive block metadata and playback stay behind sign-in and the same-origin boundary', async t => {
  const publicOrigin = 'https://charliflix.example';
  const password = 'archive-http-fixture-password';
  const { request, calls } = await fixture(t, { publicOrigin, accessPassword: password, sessionSecret: 'archive-http-fixture-session-secret-with-more-than-32-characters' });
  for (const route of [listPath, playbackPath]) assert.equal((await request(route)).status, 401);
  const asset = await request('/archive-ui.js');
  assert.equal(asset.status, 303);
  assert.equal(asset.headers.location, '/auth/login');
  assert.deepEqual(calls, { list: [], block: [], rotation: [] });
  const Cookie = await signIn(request, publicOrigin, password);
  for (const route of [listPath, playbackPath]) {
    assert.equal((await request(route, { headers: { Cookie, Origin: publicOrigin } })).status, 200);
    assert.equal((await request(route, { headers: { Cookie, Origin: 'null' } })).status, 403);
    assert.equal((await request(route, { headers: { Cookie, 'Sec-Fetch-Site': 'same-site' } })).status, 403, 'sibling apps cannot trigger archive requests');
  }
  assert.equal(calls.list.length, 1);
  assert.equal(calls.block.length, 1);
});

test('unexpected archive provider failures expose neither private details in hosted JSON nor hosted logs', async t => {
  const publicOrigin = 'https://charliflix.example';
  const password = 'archive-http-fixture-password';
  const privateDetail = 'fixture-private-upstream-detail';
  const { request } = await fixture(t, { publicOrigin, accessPassword: password, sessionSecret: 'archive-http-fixture-session-secret-with-more-than-32-characters', provider: {
    listArchiveBlocks: async () => { throw new Error(privateDetail); },
    getArchiveBlockPlayback: async () => { throw new Error(privateDetail); },
  } });
  const Cookie = await signIn(request, publicOrigin, password);
  const messages = [];
  const originalError = console.error;
  console.error = (...parts) => messages.push(parts.join(' '));
  try {
    for (const route of [listPath, playbackPath]) {
      const response = await request(route, { headers: { Cookie } });
      assert.equal(response.status, 500);
      assert.equal(JSON.parse(response.body).error.code, 'INTERNAL_ERROR');
      assert(!response.body.includes(privateDetail));
    }
  } finally { console.error = originalError; }
  assert(messages.every(message => !message.includes(privateDetail)));
});

test('the archive browser is served as a same-origin script without loading archive metadata', async t => {
  const { request, calls } = await fixture(t);
  const response = await request('/archive-ui.js');
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /^text\/javascript/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.body, await fs.readFile(path.join(root, 'public/archive-ui.js'), 'utf8'));
  assert.equal((await request('/archive-ui.js', { headers: { Origin: 'https://attacker.example' } })).status, 403);
  assert.deepEqual(calls, { list: [], block: [], rotation: [] });
});
