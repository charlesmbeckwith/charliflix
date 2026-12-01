'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createServer } = require('../server.cjs');
const { CatalogService } = require('../lib/catalog.cjs');
const NOW = Date.now();
async function fixture(t, hosted = false) {
  const channels = [{ id: '339', name: 'Cartoon Network', enabled: true }, { id: 'us-espn', name: 'ESPN', enabled: true, defaultFeed: 'cdnlive', feeds: [{ id: 'cdnlive' }], sports: true }];
  let playlists = 0;
  const provider = { listChannels: () => [channels[0]], listCatalogChannels: () => channels, getPlaylist: async (id, feed) => { assert.equal(id, 'us-espn'); assert.equal(feed, 'cdnlive'); playlists++; return { body: '#EXTM3U\n', contentType: 'application/vnd.apple.mpegurl' }; } };
  const guide = { check: async () => ({ status: 'ready', from: NOW - 1000, until: NOW + 3600000, channels: channels.map(channel => ({ id: channel.id, name: channel.name, status: 'unmapped', programmes: [] })) }) };
  const catalog = new CatalogService({ provider, guides: [guide] });
  const server = createServer({ provider, guide, catalog, ...(hosted ? { publicOrigin: 'https://charliflix.example', accessPassword: 'test-password-long-enough', sessionSecret: 'test-secret-at-least-thirty-two-characters' } : {}) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const request = (route, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: route, method, headers: { Host: hosted ? 'charliflix.example' : '127.0.0.1', ...headers } }, response => {
      let body = ''; response.on('data', chunk => { body += chunk; }); response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    }); req.on('error', reject); req.end();
  });
  return { request, playlists: () => playlists };
}
test('library routes paginate and hydrate while the legacy catalog stays unchanged', async t => {
  const { request, playlists } = await fixture(t);
  assert.equal(JSON.parse((await request('/api/channels')).body).channels.length, 1);
  const search = await request('/api/catalog/channels?q=espn&sports=1&limit=1');
  assert.equal(search.status, 200);
  assert.equal(JSON.parse(search.body).channels[0].id, 'us-espn');
  const resolved = await request('/api/catalog/resolve?ids=us-espn%2C339%2Cmissing');
  assert.equal(resolved.status, 200);
  assert.deepEqual(JSON.parse(resolved.body).channels.map(row => row.id), ['us-espn', '339']);
  assert.deepEqual(JSON.parse(resolved.body).missingIds, ['missing']);
  const guide = await request('/api/guide?ids=us-espn');
  assert.deepEqual(JSON.parse(guide.body).channels.map(row => row.id), ['us-espn']);
  const playback = await request('/api/channels/us-espn/feeds/cdnlive/playlist.m3u8');
  assert.equal(playback.status, 200);
  assert.equal(playlists(), 1);
});
test('new query exceptions stay narrow and reject arbitrary URLs, duplicate keys and oversized requests', async t => {
  const { request } = await fixture(t);
  for (const route of ['/api/channels?q=espn', '/api/catalog/channels?url=https://attacker.example', '/api/catalog/channels?q=a&q=b', '/api/catalog/channels?limit=51', '/api/catalog/resolve?ids=339&ids=us-espn', '/api/catalog/resolve?ids=../private', '/api/guide?ids=339&url=https://attacker.example', '/api/guide?q=espn']) assert.equal((await request(route)).status, 400, route);
  assert.equal((await request('/api/catalog/channels', { method: 'HEAD' })).status, 405);
  assert.equal((await request('/api/catalog/channels', { method: 'POST' })).status, 405);
  assert.equal((await request('/api/catalog/channels?q=espn', { headers: { Origin: 'https://attacker.example' } })).status, 403);
  assert.equal((await request('/api/catalog/channels?q=espn', { headers: { Host: 'attacker.example' } })).status, 403);
});
test('hosted catalog, hydration, guide queries and new playback IDs all require sign-in', async t => {
  const { request, playlists } = await fixture(t, true);
  for (const route of ['/api/catalog/channels?q=espn', '/api/catalog/resolve?ids=us-espn', '/api/guide?ids=us-espn', '/api/channels/us-espn/feeds/cdnlive/playlist.m3u8']) assert.equal((await request(route)).status, 401, route);
  assert.equal(playlists(), 0);
});
