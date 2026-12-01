'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const seed = require('../config/catalog.json');
const legacy = require('../config/channels.json');
const { ChannelProvider } = require('../lib/provider.cjs');
const { catalogPlayerUrl, CHANNEL_SOURCE_IDS, assertCdnLiveMediaUrl, parseCdnLiveSource } = require('../lib/cdnlive-source.cjs');

const origin = 'https://cdnlivetv.tv';
const sourceId = '111111111111111111111111';
const playlist = (id = sourceId, token = 'fixture-root') => `${origin}/secure/api/v1/${id}/playlist.m3u8?token=${token}`;
const segment = (id = sourceId) => `${origin}/stream-segment/${id}?d=fixture-segment&token=fixture-media`;
const resources = result => [...result.body.toString().matchAll(/\/media\/([A-Za-z0-9_-]{32})/g)].map(match => match[1]);

function envelope(url) {
  const midpoint = Math.floor(url.length / 2);
  const [first, second] = [url.slice(0, midpoint), url.slice(midpoint)].map(value => Buffer.from(value).toString('base64url'));
  return `<script>function decode(s){s=s.replace(/-/g,'+').replace(/_/g,'/');return atob(s)}const first='${first}';const second='${second}';const url=decode(first)+decode(second);</script>`;
}

function packets() {
  const bytes = Buffer.alloc(3 * 188, 0xff);
  for (let index = 0; index < 3; index++) {
    const offset = index * 188;
    bytes[offset] = 0x47;
    bytes[offset + 1] = 0x01;
    bytes[offset + 2] = 0x00;
    bytes[offset + 3] = 0x10 | index;
  }
  return bytes;
}

test('the reviewed English catalog broadens all five regions without changing the legacy channel API', t => {
  let calls = 0;
  const provider = new ChannelProvider({ fetchImpl: async () => { calls++; throw new Error('Metadata must not fetch a player'); } });
  t.after(() => provider.close());
  assert.equal(seed.version, 1);
  assert(seed.channels.length >= 100, 'the catalog must contain more than the original pinned lineup');
  assert.equal(new Set(seed.channels.map(channel => channel.id)).size, seed.channels.length);
  assert.deepEqual([...new Set(seed.channels.map(channel => channel.country))].sort(), ['AU', 'CA', 'GB', 'NZ', 'US']);
  for (const channel of seed.channels) {
    assert.match(channel.id, /^[a-z][a-z0-9-]{1,63}$/);
    assert.equal(channel.language, 'en');
    assert.equal(channel.enabled, true);
    assert.equal(typeof channel.sports, 'boolean');
    assert.equal(channel.source.adapter, 'cdnlive');
    assert(!legacy.some(row => row.id === channel.id));
    assert.doesNotMatch(channel.source.name, /TUDN|Fox Deportes|NBC Universo|ESPN Deportes|Univision|TVA Sports|^RDS\b/i);
    if (channel.guide) {
      assert(['US', 'UK'].includes(channel.guide.guide));
      assert.equal(typeof channel.guide.name, 'string');
      assert.match(channel.guide.number, /^[0-9]{1,8}$/);
    }
  }
  const old = provider.listChannels();
  assert.equal(old.length, legacy.length);
  assert.deepEqual(old.map(({ id, name, enabled, category, pinned }) => ({ id, name, enabled, category, pinned })),
    legacy.map(({ id, name, enabled, category, pinned }) => ({ id, name, enabled, category, pinned })));
  assert.equal(old.find(row => row.id === '210').enabled, false, 'the legacy disabled PBS row remains present');
  assert.equal(old.some(row => row.id === 'us-espn'), false);
  assert.equal(old.find(row => row.id === '339').defaultFeed, 'stream');
  const expanded = provider.listCatalogChannels();
  assert.equal(expanded.length, legacy.filter(row => row.enabled).length + seed.channels.length);
  const espn = expanded.find(channel => channel.id === 'us-espn');
  assert.equal(espn.name, 'ESPN');
  assert.equal(espn.defaultFeed, 'cdnlive');
  assert.deepEqual(espn.feeds.map(feed => feed.id), ['cdnlive']);
  assert.equal(espn.source, undefined);
  assert.equal(espn.guide, undefined);
  assert.doesNotMatch(JSON.stringify(expanded), /https?:|token=|castEmbedId|sourceId/);
  assert.equal(calls, 0);
});

test('a new catalog channel binds its exact public player to a new source ID through nested playlists and TS media', async t => {
  const channel = seed.channels.find(row => row.id === 'us-espn');
  const page = catalogPlayerUrl(channel.source);
  const pageUrl = new URL(page);
  assert.equal(pageUrl.origin, origin);
  assert.equal(pageUrl.pathname, '/api/v1/channels/player/');
  assert.deepEqual([...pageUrl.searchParams], [['name', 'ESPN HD US'], ['code', ''], ['user', 'cdnlivetv'], ['plan', 'free']]);
  const root = playlist(), nested = playlist(sourceId, 'fixture-video'), media = segment(), ts = packets();
  const requests = [];
  const provider = new ChannelProvider({ verifyDns: false, fetchImpl: async (url, options) => {
    requests.push({ url, options });
    if (url === page) return new Response(envelope(root));
    if (url === root) return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000\n${nested}\n`);
    if (url === nested) return new Response(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n${media}\n`);
    if (url === media) return new Response(ts);
    throw new Error('Unexpected catalog request');
  } });
  t.after(() => provider.close());
  const master = await provider.getPlaylist('us-espn');
  const nestedToken = resources(master)[0];
  assert.match(nestedToken, /^[A-Za-z0-9_-]{32}$/);
  const mediaList = await provider.getMedia(nestedToken);
  const segmentToken = resources(mediaList)[0];
  const output = await provider.getMedia(segmentToken);
  assert.equal(output.contentType, 'video/mp2t');
  assert.deepEqual(output.body, ts);
  for (const result of [master, mediaList]) assert.doesNotMatch(result.body.toString(), /https?:|fixture-root|fixture-video|fixture-media/);
  assert.deepEqual(requests.map(row => row.url), [page, root, nested, media]);
  for (const { url, options } of requests) {
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Referer, `${origin}/`);
    assert.equal(options.headers.Cookie, undefined);
    assert.equal(options.headers.Authorization, undefined);
    if (url !== page) assert.equal(options.headers.Origin, origin);
  }
});

test('catalog playlists cannot inject another source ID, even one accepted by the legacy adapter', async t => {
  const page = catalogPlayerUrl(seed.channels.find(row => row.id === 'us-espn').source);
  for (const foreignId of [CHANNEL_SOURCE_IDS['51'], '222222222222222222222222']) {
    const requests = [];
    const provider = new ChannelProvider({ verifyDns: false, fetchImpl: async url => {
      requests.push(url);
      if (url === page) return new Response(envelope(playlist()));
      if (url === playlist()) return new Response(`#EXTM3U\n#EXTINF:6,\n${segment(foreignId)}\n`);
      throw new Error('Foreign media must never be fetched');
    } });
    t.after(() => provider.close());
    await assert.rejects(provider.getPlaylist('us-espn'), error => error.code === 'BLOCKED_SOURCE');
    assert.deepEqual(requests, [page, playlist()]);
    assert.equal(provider.resources.size, 0);
  }
});

test('legacy network playback is also bound to its selected source ID inside playlists', async t => {
  const page = catalogPlayerUrl({ adapter: 'cdnlive', name: 'ABC US', code: '' });
  const root = playlist(CHANNEL_SOURCE_IDS['51']);
  const requests = [];
  const provider = new ChannelProvider({ verifyDns: false, fetchImpl: async url => {
    requests.push(url);
    if (url === page) return new Response(envelope(root));
    if (url === root) return new Response(`#EXTM3U\n#EXTINF:6,\n${segment(CHANNEL_SOURCE_IDS['52'])}\n`);
    throw new Error('Another channel must not be fetched');
  } });
  t.after(() => provider.close());
  await assert.rejects(provider.getPlaylist('51', 'cdnlive'), error => error.code === 'BLOCKED_SOURCE');
  assert.deepEqual(requests, [page, root]);
});

test('catalog playlist redirects retain the selected source binding before another network request', async t => {
  const page = catalogPlayerUrl(seed.channels.find(row => row.id === 'us-espn').source);
  for (const destination of [playlist(CHANNEL_SOURCE_IDS['52']), 'https://attacker.example/playlist.m3u8']) {
    const requests = [];
    const provider = new ChannelProvider({ verifyDns: false, fetchImpl: async url => {
      requests.push(url);
      return url === page ? new Response(envelope(playlist())) : new Response('', { status: 302, headers: { Location: destination } });
    } });
    t.after(() => provider.close());
    await assert.rejects(provider.getPlaylist('us-espn', 'cdnlive'), error => error.code === 'BLOCKED_SOURCE');
    assert.deepEqual(requests, [page, playlist()]);
  }
});

test('new catalog discovery does not weaken default legacy URL checks or permit other feeds', async t => {
  assert.throws(() => assertCdnLiveMediaUrl(playlist()), /outside its verified routes/);
  assert.throws(() => assertCdnLiveMediaUrl(segment()), /outside its verified routes/);
  assert.throws(() => parseCdnLiveSource(envelope(playlist())), /outside its verified routes/);
  assert.equal(assertCdnLiveMediaUrl(playlist(), origin, sourceId).href, playlist());
  assert.equal(assertCdnLiveMediaUrl(segment(), origin, sourceId).href, segment());
  assert.throws(() => assertCdnLiveMediaUrl(segment(CHANNEL_SOURCE_IDS['51']), origin, sourceId));
  let requests = 0;
  const provider = new ChannelProvider({ fetchImpl: async () => { requests++; throw new Error('Unsupported feeds must not fetch'); } });
  t.after(() => provider.close());
  for (const feed of ['stream', 'cast', 'spelunkr', 'https://attacker.example']) {
    await assert.rejects(provider.getPlaylist('us-espn', feed), error => error.code === 'UNKNOWN_FEED');
  }
  await assert.rejects(provider.getPlaylist('us-not-in-the-reviewed-catalog'), error => error.code === 'UNKNOWN_CHANNEL');
  assert.equal(requests, 0);
});
