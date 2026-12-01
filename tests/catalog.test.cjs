'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CatalogService, normalize, score, parseIds, CATALOG_URL } = require('../lib/catalog.cjs');
const { catalogPlayerUrl } = require('../lib/cdnlive-source.cjs');
const NOW = Date.parse('2026-12-01T18:00:00Z');
const HOUR = 3600000;
const channels = [
  { id: '339', name: 'Cartoon Network', enabled: true, aliases: ['CN'], feeds: [{ id: 'stream' }], defaultFeed: 'stream' },
  { id: 'us-espn', name: 'ESPN', enabled: true, sports: true, country: 'US', aliases: ['Entertainment and Sports Programming Network'], feeds: [{ id: 'cdnlive' }], defaultFeed: 'cdnlive' },
  { id: '53', name: 'NBC USA', enabled: true, feeds: [{ id: 'stream' }], defaultFeed: 'stream' },
  { id: 'gb-sky-sports', name: 'Sky Sports', enabled: true, sports: true, country: 'GB', feeds: [{ id: 'cdnlive' }], defaultFeed: 'cdnlive' },
];
function programme(channelId, start, end, title, extra = {}) { return { id: `${channelId}-${start}`, channelId, start: NOW + start, end: NOW + end, title, ...extra }; }
function fixture(t, options = {}) {
  let time = NOW;
  const snapshot = { status: 'ready', updatedAt: NOW, from: NOW - HOUR, until: NOW + 10 * HOUR, channels: [
    { id: '339', name: 'Cartoon Network', status: 'ready', programmes: [programme('339', -HOUR, HOUR, 'Bob’s Burgers', { subtitle: 'The Frond Files', episode: 'S03E02', seasonNumber: 3, episodeNumber: 2, type: 'kids' }), programme('339', 4 * HOUR, 5 * HOUR, 'Outside the search window')] },
    { id: 'us-espn', name: 'ESPN', status: 'ready', programmes: [programme('us-espn', HOUR, 2 * HOUR, 'NFL Football', { subtitle: 'San Francisco 49ers at Chicago Bears', type: 'sports' })] },
    { id: '53', name: 'NBC USA', status: 'ready', programmes: [programme('53', -HOUR, HOUR, 'NFL Football', { subtitle: 'Dallas Cowboys at New York Giants', type: 'sports', live: true })] },
    { id: 'gb-sky-sports', name: 'Sky Sports', status: 'unmapped', programmes: [] },
  ] };
  const provider = { listChannels: () => channels, listCatalogChannels: () => channels };
  const guide = { check: async () => structuredClone(snapshot), close() {} };
  const service = new CatalogService({ provider, publicChannels: channels, channels, guides: [guide], now: () => time, ...options });
  t.after(() => service.close());
  const search = params => service.search(new URLSearchParams(params));
  return { service, search, snapshot, setTime: value => { time = value; } };
}

test('fuzzy channel, show, episode and team searches cover only now through the next three hours', async t => {
  const { search } = fixture(t);
  for (const [q, id] of [['carton', '339'], ['cn', '339'], ['Bobs Burgers', '339'], ['frnod', '339'], ['s3e2', '339'], ['49ers', 'us-espn'], ['cowboys', '53']]) {
    const result = await search({ q });
    assert(result.channels.some(channel => channel.id === id), q);
    assert.equal(result.asOf, NOW);
    assert.equal(result.windowEnd, NOW + 3 * HOUR);
  }
  assert.equal((await search({ q: 'Outside the search window' })).total, 0);
  const programmes = (await search({ q: '49ers' })).channels[0].matchedProgrammes;
  assert.equal(programmes[0].subtitle, 'San Francisco 49ers at Chicago Bears');
  assert.equal((await search({ q: '49ers' })).channels[0].currentProgramme, null);
  assert(normalize('🏀 [NBA] Wárrìors').includes('warriors'));
  assert(score('Comedy Central', 'Comdey') > 0);
});

test('sports filtering includes tagged channels and sports programmes on general networks', async t => {
  const { search } = fixture(t);
  const result = await search({ sports: '1' });
  assert.deepEqual(new Set(result.channels.map(channel => channel.id)), new Set(['us-espn', '53', 'gb-sky-sports']));
  assert.equal(result.channels.find(channel => channel.id === 'gb-sky-sports').guideStatus, 'unmapped');
  assert.equal((await search({ sports: '1', q: 'Burgers' })).total, 0);
});

test('channel names rank before current shows and current shows before upcoming matches regardless of text score or alphabet', async t => {
  const rows = [
    { id: 'name-match', name: 'Zebra Cartoon Network', enabled: true },
    { id: 'current-match', name: 'Zulu Live', enabled: true },
    { id: 'future-match', name: 'Alpha Future', enabled: true },
  ];
  const guide = { check: async () => ({ status: 'ready', channels: [
    { id: 'name-match', status: 'ready', programmes: [] },
    { id: 'current-match', status: 'ready', programmes: [programme('current-match', -HOUR, HOUR, 'Carton')] },
    { id: 'future-match', status: 'ready', programmes: [programme('future-match', HOUR, 2 * HOUR, 'Carton')] },
  ] }) };
  const { search } = fixture(t, { publicChannels: rows, channels: rows, guides: [guide] });
  const result = await search({ q: 'Carton' });
  assert.deepEqual(result.channels.map(row => row.id), ['name-match', 'current-match', 'future-match']);
  assert.equal(result.channels[0].matchedProgrammes.length, 0, 'the first row matches a fuzzy channel name, not a show');
  assert.equal(result.channels[1].currentProgramme.title, 'Carton');
  assert.equal(result.channels[2].currentProgramme, null);
  assert(result.channels.every(row => !Object.hasOwn(row, '_tier') && !Object.hasOwn(row, '_score')));
});

test('known league terms expand channel and event text without losing team numbers or inventing context', async t => {
  const names = ['NBA TV', 'NFL Network', 'NHL Network', 'MLB Network', 'F1', 'Unrelated Network'];
  const rows = names.map((name, index) => ({ id: `league-${index}`, name, enabled: true, sports: true }));
  const guide = { check: async () => ({ status: 'ready', channels: rows.map((row, index) => ({ id: row.id, status: 'ready', programmes: [
    programme(row.id, -HOUR, HOUR, index === 5 ? 'NBA' : 'Pregame', { subtitle: index === 1 ? 'San Francisco 49ers' : '' }),
  ] })) }) };
  const { search } = fixture(t, { publicChannels: rows, channels: rows, guides: [guide] });
  for (const [q, id] of [['basketball', 'league-0'], ['american football', 'league-1'], ['hockey', 'league-2'], ['baseball', 'league-3'], ['formula 1', 'league-4'], ['formula1', 'league-4']]) {
    assert.equal((await search({ q, sports: '1' })).channels[0].id, id, q);
  }
  assert((await search({ q: 'basketball' })).channels.some(row => row.id === 'league-5'), 'an abbreviated current event expands too');
  assert.deepEqual((await search({ q: '49ers' })).channels.map(row => row.id), ['league-1']);
  assert.equal((await search({ q: 'tennis' })).total, 0);
});

test('pagination fixes time and ordering, rejects altered queries, expiry and tampered cursors', async t => {
  const { search, setTime, snapshot } = fixture(t);
  const first = await search({ limit: '2' });
  assert.equal(first.channels.length, 2);
  assert(first.nextCursor);
  setTime(NOW + 60000);
  const second = await search({ limit: '2', cursor: first.nextCursor });
  assert.equal(second.asOf, NOW);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.channels, ...second.channels].map(row => row.id)).size, 4);
  for (const params of [{ cursor: first.nextCursor, q: 'espn' }, { cursor: first.nextCursor, sports: '1' }, { cursor: first.nextCursor.slice(0, -2) + 'xx' }]) {
    await assert.rejects(search(params), error => error.status === 409 && error.code === 'CURSOR_EXPIRED');
  }
  snapshot.channels[0].programmes[0].title = 'Changed listing';
  await assert.rejects(search({ cursor: first.nextCursor }), error => error.status === 409);
  snapshot.channels[0].programmes[0].title = 'Bob’s Burgers';
  setTime(NOW + 5 * 60000);
  await assert.rejects(search({ cursor: first.nextCursor }), error => error.status === 409);
});

test('query and hydration parameters are bounded and unknown IDs remain separate from known favorites', async t => {
  const { service, search } = fixture(t);
  for (const params of ['q=one&q=two', 'q=' + 'x'.repeat(101), 'limit=51', 'limit=0', 'sports=true', 'url=https://attacker.example']) {
    await assert.rejects(service.search(new URLSearchParams(params)), error => error.status === 400);
  }
  assert.equal((await search({})).channels.length, 4);
  const result = service.resolve(new URLSearchParams({ ids: 'gb-sky-sports,339,missing' }));
  assert.deepEqual(result.channels.map(row => row.id), ['gb-sky-sports', '339']);
  assert.deepEqual(result.missingIds, ['missing']);
  for (const value of ['', '339,339', '../private', 'https://attacker.example', Array.from({ length: 51 }, (_, i) => `id-${i}`).join(',')]) assert.throws(() => parseIds(value), error => error.status === 400);
  assert.throws(() => service.resolve(new URLSearchParams('ids=339&extra=1')), error => error.status === 400);
});

test('selected guides project only requested rows without changing the shared search catalog', async t => {
  const { service, search } = fixture(t);
  const guide = await service.selectedGuide(new URLSearchParams({ ids: '53,339,missing' }));
  assert.deepEqual(guide.channels.map(row => row.id), ['53', '339']);
  assert.deepEqual(guide.missingIds, ['missing']);
  assert.equal((await search({})).total, 4);
});

test('covered UK listings retain valid guide bounds when the US guide is unavailable', async t => {
  const uk = { status: 'ready', from: NOW - HOUR, until: NOW + 8 * HOUR, fetchedAt: NOW, updatedAt: NOW - HOUR, channels: [{ id: 'gb-sky-sports', name: 'Sky Sports', status: 'ready', programmes: [programme('gb-sky-sports', 0, HOUR, 'Tennis', { type: 'sports' })] }] };
  const { service, search } = fixture(t, { guides: [
    { check: async () => ({ status: 'unavailable', from: null, until: null, channels: [] }) },
    { check: async () => uk },
  ] });
  const selected = await service.selectedGuide(new URLSearchParams({ ids: 'gb-sky-sports' }));
  assert.equal(selected.status, 'ready');
  assert.equal(selected.from, uk.from);
  assert.equal(selected.until, uk.until);
  assert.equal(selected.fetchedAt, uk.fetchedAt);
  assert.equal(selected.partial, true);
  assert.equal(selected.channels[0].programmes[0].title, 'Tennis');
  assert.equal((await search({ q: 'Tennis' })).stale, true);
});

test('catalog refresh uses the fixed public endpoint, caches six hours and retains reviewed seed on failures', async t => {
  let time = NOW, requests = 0;
  const source = { adapter: 'cdnlive', name: 'ESPN HD US', code: '' };
  const registry = [{ ...channels[1], source }];
  let fail = false;
  const provider = { listCatalogChannels: () => [channels[1]], request: async (url, maximum, allow) => {
    requests++; assert.equal(url, CATALOG_URL); assert.equal(maximum, 2 * 1024 * 1024); assert.doesNotThrow(() => allow(new URL(url))); assert.throws(() => allow(new URL('https://attacker.example')));
    if (fail) throw new Error('private upstream detail');
    return { body: Buffer.from(JSON.stringify({ channels: [{ name: source.name, code: '', url: catalogPlayerUrl(source), status: 'online' }] })) };
  } };
  const service = new CatalogService({ provider, channels: registry, publicChannels: [channels[1]], guides: [], now: () => time });
  t.after(() => service.close());
  service.refreshCatalog(); await service.catalogPending;
  assert.equal(requests, 1);
  assert.equal(service.resolve(new URLSearchParams({ ids: 'us-espn' })).channels[0].availability, 'listed-online');
  service.refreshCatalog(); assert.equal(requests, 1);
  time += 6 * HOUR; fail = true; service.refreshCatalog(); await service.catalogPending;
  assert.equal(requests, 2);
  assert.equal(service.rows.length, 1);
  assert.equal(service.catalogFailed, true);
  assert.equal(service.resolve(new URLSearchParams({ ids: 'us-espn' })).channels[0].availability, 'listed-online');
});
