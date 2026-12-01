'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const seed = require('../config/catalog.json');
const { GuideService, parseGuide } = require('../lib/guide.cjs');

const NOW = Date.UTC(2026, 11, 1, 18);
const HOUR = 60 * 60 * 1000;
const espn = seed.channels.find(channel => channel.id === 'us-espn');
const cricket = seed.channels.find(channel => channel.id === 'gb-sky-sports-cricket');
const affiliates = [
  { id: '51', name: 'ABC USA', enabled: true },
  { id: '52', name: 'CBS USA', enabled: true },
  { id: '53', name: 'NBC USA', enabled: true },
  { id: '54', name: 'FOX USA', enabled: true },
  { id: '300', name: 'CW USA', enabled: true },
];

function event(extra = {}) {
  return { start: NOW / 1000 - 600, stop: NOW / 1000 + 1200, title: 'Current event', ...extra };
}

function source(guide, channels, programmes = [event()]) {
  return { guide, updated: new Date(NOW - 30_000).toISOString(),
    from: new Date(NOW - HOUR).toISOString(), until: new Date(NOW + 10 * HOUR).toISOString(),
    channels: channels.map(channel => ({ name: channel.guide.name, number: channel.guide.number, programmes })),
  };
}

test('reviewed seed guide identities remain distinct, bounded and tied to their stated reference guide', () => {
  const mapped = seed.channels.filter(channel => channel.guide);
  assert.equal(mapped.length, 63);
  assert.equal(new Set(mapped.map(channel => channel.id)).size, mapped.length);
  assert.equal(new Set(mapped.map(channel => `${channel.guide.guide}:${channel.guide.name}:${channel.guide.number}`)).size, mapped.length);
  for (const channel of mapped) {
    assert(['US', 'GB'].includes(channel.country));
    assert.equal(channel.guide.guide, channel.country === 'US' ? 'US' : 'UK');
    assert.equal(typeof channel.guide.name, 'string');
    assert(channel.guide.name.trim() && channel.guide.name.length <= 160);
    assert.doesNotMatch(channel.guide.name, /[\u0000-\u001f\u007f]/);
    assert.match(channel.guide.number, /^[0-9]{1,8}$/);
  }
  for (const guide of ['US', 'UK']) {
    const channels = mapped.filter(channel => channel.guide.guide === guide);
    const parsed = parseGuide(source(guide, channels), channels, guide);
    assert.equal(parsed.channels.length, channels.length);
    assert(parsed.channels.every(channel => channel.status === 'ready'));
    assert(parsed.channels.every(channel => channel.scheduleNote === (guide === 'US' ? 'U.S. Eastern reference schedule' : 'UK reference schedule')));
  }
});

test('explicit catalog mapping requires exact source guide, listing name and channel number', () => {
  const rows = [espn, cricket];
  const us = source('US', [espn]);
  const uk = source('UK', [cricket]);
  assert.deepEqual(parseGuide(us, rows).channels.map(row => row.status), ['ready', 'unmapped']);
  assert.deepEqual(parseGuide(uk, rows, 'UK').channels.map(row => row.status), ['unmapped', 'ready']);
  assert.throws(() => parseGuide(uk, rows, 'US'), error => error.reason === 'invalid-response');
  for (const changed of [
    { name: 'ESPN HD', number: '999' },
    { name: 'ESPN2 HD', number: '206' },
    { name: 'espn hd', number: '206' },
  ]) {
    const data = source('US', [espn]);
    Object.assign(data.channels[0], changed);
    assert.equal(parseGuide(data, [espn]).channels[0].status, 'empty');
  }
  const ambiguous = source('UK', [cricket]);
  ambiguous.channels.push({ ...ambiguous.channels[0], programmes: [event({ title: 'Another listing with the same identity' })] });
  assert.equal(parseGuide(ambiguous, [cricket], 'UK').channels[0].status, 'empty');
});

test('sports metadata preserves only known types and literal true flags without accepting provider objects', () => {
  const programme = event({ title: '  NFL\nFootball  ', subtitle: '  San Francisco 49ers at Seattle Seahawks  ', episode: 's01e0002',
    type: 'sports', live: true, new: true, description: 'x'.repeat(2100),
    image: 'https://attacker.example/image', genre: { id: 'untrusted' }, genres: ['Drama'],
    homeTeam: { name: 'untrusted object' }, awayTeam: { name: 'untrusted object' }, team: { id: 'untrusted' } });
  const parsed = parseGuide(source('US', [espn], [programme]), [espn]).channels[0].programmes[0];
  assert.equal(parsed.type, 'sports');
  assert.equal(parsed.live, true);
  assert.equal(parsed.new, true);
  assert.equal(parsed.title, 'NFL Football');
  assert.equal(parsed.subtitle, 'San Francisco 49ers at Seattle Seahawks');
  assert.equal(parsed.episode, 'S01E02');
  assert.equal(parsed.description.length, 2000);
  for (const field of ['image', 'genre', 'genres', 'homeTeam', 'awayTeam', 'team']) assert.equal(parsed[field], undefined);
  for (const type of ['movie', 'news', 'kids']) {
    const normal = parseGuide(source('US', [espn], [event({ type, live: false, new: false })]), [espn]).channels[0].programmes[0];
    assert.equal(normal.type, type);
    assert.equal(normal.live, undefined);
    assert.equal(normal.new, undefined);
  }
  for (const type of ['drama', 'SPORTS', 'sports'.repeat(100), { type: 'sports' }]) {
    const normal = parseGuide(source('US', [espn], [event({ type, live: 'true', new: 1 })]), [espn]).channels[0].programmes[0];
    assert.equal(normal.type, undefined);
    assert.equal(normal.live, undefined);
    assert.equal(normal.new, undefined);
  }
});

test('UK guide requests stay fixed, anonymous and cached for thirty minutes while retaining explicit mapping', async t => {
  let clock = NOW;
  const requests = [];
  const input = structuredClone(cricket);
  const guide = new GuideService({ guideName: 'UK', channels: [input], now: () => clock, verifyDns: false,
    url: 'https://attacker.example/guide', fetchImpl: async (url, init) => { requests.push({ url, init }); return Response.json(source('UK', [cricket], [event({ type: 'sports', live: true })])); } });
  t.after(() => guide.close());
  input.guide.name = 'Caller mutation must not alter the saved mapping';
  assert.equal(requests.length, 0);
  const first = await guide.check();
  assert.equal(first.status, 'ready');
  assert.equal(first.channels[0].listingName, cricket.guide.name);
  assert.equal(first.channels[0].programmes[0].type, 'sports');
  assert.equal(first.channels[0].programmes[0].live, true);
  assert.equal(requests[0].url, 'https://epgtalk.com/api/now/uk.json');
  assert.equal(requests[0].init.redirect, 'manual');
  assert.equal(requests[0].init.credentials, 'omit');
  assert.deepEqual(Object.keys(requests[0].init.headers).sort(), ['Accept', 'User-Agent']);
  clock += 30 * 60_000 - 1;
  await guide.check();
  assert.equal(requests.length, 1);
  clock += 2;
  await guide.check();
  assert.equal(requests.length, 2);
  assert.throws(() => new GuideService({ guideName: 'https://attacker.example/guide' }), /Only fixed US and UK/);
});

test('expanding the guide catalog does not guess legacy affiliate identities from similar source listings', () => {
  const data = source('US', [espn]);
  for (const channel of affiliates) data.channels.push({ name: channel.name, number: channel.id, programmes: [event({ title: 'A plausible but unverified affiliate programme' })] });
  const parsed = parseGuide(data, [espn, ...affiliates]);
  assert.equal(parsed.channels[0].status, 'ready');
  for (const row of parsed.channels.slice(1)) {
    assert.equal(row.status, 'unmapped');
    assert.match(row.reason, /affiliate/);
    assert.deepEqual(row.programmes, []);
  }
});
