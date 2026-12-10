'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const archive = require('../lib/spelunkr-source.cjs');
const { ChannelProvider, HTML_LIMIT } = require('../lib/provider.cjs');

const epoch = 1700000000000;
const manifestUrl = `${archive.ORIGIN}/broadcast/manifests/${archive.CHANNEL_SLUG}/v2.json`;
const detailsUrl = `${archive.ORIGIN}/broadcast/details/${archive.CHANNEL_SLUG}/v2.json`;
const items = () => [
  { id: 'fixture-first', mp4: 'first.mp4', title: 'Premiere Night', duration: 20, year: '2001' },
  { id: 'fixture-second', file: 'Second tape.mp4', title: 'Sunday Marathon', inS: 50, outS: 60, duration: 10, year: 2007 },
];
const manifest = (rows = items()) => ({ engine: 5, channel: archive.CHANNEL_SLUG, version: 2, items: rows });
const lineup = (extra = {}) => ({ engine: 5, channels: [{ id: archive.CHANNEL_SLUG, dial: 54, versions: [
  { v: 2, epochMs: epoch, effectiveAtMs: epoch, startIndex: 0, manifest: `manifests/${archive.CHANNEL_SLUG}/v2.json`, details: `details/${archive.CHANNEL_SLUG}/v2.json`, ...extra },
] }] });
const details = (rows = [{ description: 'Space Ghost and Harvey Birdman.' }, { description: 'A Futurama comedy marathon.' }]) => ({ channel: archive.CHANNEL_SLUG, version: 2, items: rows });
const schedule = (rows = items()) => archive.parseManifest(manifest(rows), archive.parseLineup(lineup(), epoch));

function fixture(t, options = {}) {
  let now = epoch + 3000, data = options.manifest || manifest();
  const requests = [];
  const provider = new ChannelProvider({ archiveScheduleLoader: source => source.loadSpelunkrSchedule(), verifyDns: false, now: () => now, sourceTtlMs: options.sourceTtlMs ?? 5 * 60_000,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      if (url === archive.LINEUP_URL) return Response.json(options.lineup || lineup());
      if (url === manifestUrl) return Response.json(data);
      if (url === detailsUrl) return options.detailsFetch ? options.detailsFetch(url, init) : Response.json(options.details || details());
      throw new Error('Unexpected source request');
    } });
  t.after(() => provider.close());
  return { provider, requests, advance: milliseconds => { now += milliseconds; }, replace: value => { data = value; } };
}

test('block identities survive metadata and rotation-version changes but bind the exact canonical file and trim', () => {
  const first = schedule(), changed = schedule();
  changed.version = 9; changed.epochMs += 999999; changed.items[0].title = 'Renamed'; changed.items[0].description = 'Changed';
  assert.equal(archive.blockId(first.items[0]), archive.blockId(changed.items[0]));
  for (const field of [{ inS: 1 }, { duration: 19 }, { url: 'https://archive.org/download/fixture-first/other.mp4' }]) {
    assert.notEqual(archive.blockId(first.items[0]), archive.blockId({ ...first.items[0], ...field }));
  }
  assert.match(archive.blockId(first.items[0]), /^[a-f0-9]{24}$/);
  assert.equal(first.items[0].year, 2001); assert.equal(first.items[1].year, 2007);
  assert.equal(schedule([{ ...items()[0], year: 'not-a-year', chapters: [{ start: 3, title: 'Guess' }] }]).items[0].year, null);
  assert.equal(schedule([{ ...items()[0], chapters: [{ start: 3 }] }]).items[0].chapters, undefined);
  assert.throws(() => schedule([{ ...items()[0], inS: 172795 }]));
});

test('details are bounded plain descriptions aligned to the exact channel, version and item count', () => {
  const parsed = archive.parseDetails(details([{ description: 'Space\u0000Ghost\n  archive', unknown: 'ignored' }, { description: 'x'.repeat(5000) }]), schedule());
  assert.equal(parsed[0], 'Space Ghost archive'); assert.equal(parsed[1].length, 2000);
  assert.deepEqual(archive.parseDetails(details([null, { description: ['not text'] }]), schedule()), ['', '']);
  for (const bad of [details([]), { ...details(), channel: 'other' }, { ...details(), version: 3 }, { ...details(), items: {} }]) {
    assert.throws(() => archive.parseDetails(bad, schedule()));
  }
  assert.equal(archive.parseLineup(lineup(), epoch).detailsUrl, detailsUrl);
  assert.equal(archive.parseLineup(lineup({ details: 'https://private.example/details.json' }), epoch).detailsUrl, null);
  assert.equal(archive.parseLineup(lineup({ details: `details/${archive.CHANNEL_SLUG}/v1.json` }), epoch).detailsUrl, null);
});

test('catalog summaries omit media paths and manual playback starts at trim start with a wrapped next block', () => {
  const data = schedule(), rows = archive.blockCatalog(data);
  assert.equal(rows.length, 2); assert.doesNotMatch(JSON.stringify(rows), /archive\.org|fixture-first|\.mp4/);
  assert.deepEqual(rows[1], { id: archive.blockId(data.items[1]), title: 'Sunday Marathon', description: '', year: 2007, duration: 10, trimStart: 50, trimEnd: 60 });
  const playback = archive.blockPlayback(data, rows[1].id, epoch + 9999);
  assert.equal(playback.mode, 'block'); assert.equal(playback.blockId, rows[1].id); assert.equal(playback.nextBlockId, rows[0].id);
  assert.equal(playback.startTime, 50); assert.equal(playback.trimEnd, 60); assert.equal(playback.startsAt, epoch + 9999);
  assert.equal(playback.endsAt - playback.serverTime, 10000); assert.equal(playback.nextProgramTitle, 'Premiere Night');
  const rotation = archive.playbackAt(data, epoch + 23000);
  assert.equal(rotation.mode, 'rotation'); assert.equal(rotation.blockId, rows[1].id); assert.equal(rotation.nextBlockId, rows[0].id);
  assert.equal(rotation.startTime, 53); assert.equal(rotation.startsAt, epoch + 20000);
  assert.equal(archive.blockPlayback(data, '0'.repeat(24), epoch), null);
  data.items.push({ ...data.items[0] }); assert.equal(archive.blockCatalog(data).length, 2, 'identical trimmed recordings appear once in the chooser');
});

test('concurrent catalog, manual playback and rotation coalesce their validated JSON loads', async t => {
  const p = fixture(t), id = archive.blockId(schedule().items[1]);
  const [page, playback, rotation] = await Promise.all([p.provider.listArchiveBlocks('1054'), p.provider.getArchiveBlockPlayback('1054', id), p.provider.getPlayback('1054')]);
  assert.equal(p.requests.length, 3); assert.equal(page.total, 2); assert.equal(playback.blockId, id); assert.equal(rotation.mode, 'rotation');
  assert.equal(page.blocks[1].description, 'A Futurama comedy marathon.');
  await p.provider.listArchiveBlocks('1054'); await p.provider.getArchiveBlockPlayback('1054', id); await p.provider.getArchiveGuide();
  assert.equal(p.requests.length, 3, 'all callers share the same schedule and details cache');
  for (const request of p.requests) {
    assert.ok([archive.LINEUP_URL, manifestUrl, detailsUrl].includes(request.url));
    assert.equal(request.init.redirect, 'manual'); assert.deepEqual(request.init.headers, { Accept: '*/*' });
  }
});

test('normal rotation does not wait for the optional description endpoint', async t => {
  let release, reached;
  const requested = new Promise(resolve => { reached = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const p = fixture(t, { detailsFetch: async () => { reached(); return pending; } });
  const catalog = p.provider.listArchiveBlocks('1054');
  await requested;
  try { assert.equal((await p.provider.getPlayback('1054')).mode, 'rotation'); }
  finally { release(Response.json(details())); }
  assert.equal((await catalog).total, 2);
});

test('missing, redirected, malformed and oversized optional descriptions fail softly without extra source requests', async t => {
  for (const body of [() => new Response('', { status: 404 }), () => new Response('', { status: 302, headers: { location: 'https://private.example/secret' } }),
    () => new Response('private-invalid-json'), () => Response.json({ ...details(), version: 3 }), () => Response.json(details([])),
    () => new Response('x'.repeat(HTML_LIMIT + 1))]) {
    const p = fixture(t, { detailsFetch: body });
    const page = await p.provider.listArchiveBlocks('1054');
    assert.equal(page.total, 2); assert.equal(page.blocks[0].description, '');
    assert.equal((await p.provider.getPlayback('1054')).programTitle, 'Premiere Night');
    await p.provider.listArchiveBlocks('1054'); assert.equal(p.requests.length, 3, 'optional failures are cached until the schedule refresh');
  }
  const p = fixture(t, { lineup: lineup({ details: 'https://private.example/secret' }) });
  assert.equal((await p.provider.listArchiveBlocks('1054')).total, 2); assert.equal(p.requests.length, 2);
});

test('optional details retain public-DNS checks and never fetch when the source resolves privately', async t => {
  let lookups = 0;
  const requests = [], provider = new ChannelProvider({ archiveScheduleLoader: source => source.loadSpelunkrSchedule(), now: () => epoch + 3000,
    resolveHost: async () => [{ address: ++lookups <= 2 ? '8.8.8.8' : '127.0.0.1' }],
    fetchImpl: async url => { requests.push(url); return Response.json(url === archive.LINEUP_URL ? lineup() : manifest()); } });
  t.after(() => provider.close());
  const page = await provider.listArchiveBlocks('1054');
  assert.equal(page.total, 2); assert.equal(page.blocks[0].description, '');
  assert.deepEqual(requests, [archive.LINEUP_URL, manifestUrl], 'the blocked details endpoint never reaches fetch');
});

test('block search matches title, description and year without accepting arbitrary request parameters', async t => {
  const p = fixture(t);
  for (const query of ['première', 'Space Ghost', '2001']) {
    const page = await p.provider.listArchiveBlocks('1054', new URLSearchParams({ q: query }));
    assert.equal(page.blocks.length, 1); assert.equal(page.blocks[0].title, 'Premiere Night');
  }
  assert.equal((await p.provider.listArchiveBlocks('1054', new URLSearchParams({ q: 'futurama 2007' }))).blocks[0].title, 'Sunday Marathon');
  assert.equal((await p.provider.listArchiveBlocks('1054', new URLSearchParams({ q: 'not present' }))).total, 0);
  const invalid = fixture(t);
  for (const params of ['url=https://private.example', 'q=a&q=b', 'limit=0', 'limit=51', 'limit=', 'limit=-1', 'limit=NaN', 'q=%0A', `q=${'a'.repeat(101)}`]) {
    await assert.rejects(invalid.provider.listArchiveBlocks('1054', new URLSearchParams(params)), error => error.status === 400 && error.code === 'INVALID_REQUEST');
  }
  assert.equal(invalid.requests.length, 0, 'invalid searches do not fetch upstream');
});

test('catalog pagination defaults to forty, caps fifty and binds cursor to query, revision and five-minute age', async t => {
  const rows = Array.from({ length: 55 }, (_, index) => ({ ...items()[0], id: `block-${index}`, title: `Block ${index}` }));
  const p = fixture(t, { manifest: manifest(rows), details: details(rows.map(() => ({ description: 'Comedy' }))), sourceTtlMs: 1000 });
  const first = await p.provider.listArchiveBlocks('1054');
  assert.equal(first.blocks.length, 40); assert.equal(first.total, 55); assert.ok(first.nextCursor); assert.match(first.revision, /^[a-f0-9]{24}$/);
  const last = await p.provider.listArchiveBlocks('1054', new URLSearchParams({ cursor: first.nextCursor }));
  assert.equal(last.blocks.length, 15); assert.equal(last.nextCursor, null); assert.equal(new Set([...first.blocks, ...last.blocks].map(row => row.id)).size, 55);
  assert.equal((await p.provider.listArchiveBlocks('1054', new URLSearchParams({ limit: '50' }))).blocks.length, 50);
  for (const params of [{ cursor: first.nextCursor, q: 'comedy' }, { cursor: first.nextCursor + 'x' }]) {
    await assert.rejects(p.provider.listArchiveBlocks('1054', new URLSearchParams(params)), error => error.code === 'CURSOR_EXPIRED' && error.status === 409);
  }
  p.replace(manifest(rows.map((row, index) => index ? row : { ...row, title: 'Changed title' }))); p.advance(1001);
  await assert.rejects(p.provider.listArchiveBlocks('1054', new URLSearchParams({ cursor: first.nextCursor })), error => error.code === 'CURSOR_EXPIRED');
  const fresh = await p.provider.listArchiveBlocks('1054'); p.advance(5 * 60_000);
  await assert.rejects(p.provider.listArchiveBlocks('1054', new URLSearchParams({ cursor: fresh.nextCursor })), error => error.code === 'CURSOR_EXPIRED');
});

test('selected block playback only resolves current validated IDs and cannot turn a client URL into a fetch', async t => {
  const p = fixture(t, { sourceTtlMs: 1000 });
  for (const id of ['https://private.example/secret', '../first.mp4', 'A'.repeat(24), '0'.repeat(25)]) {
    await assert.rejects(p.provider.getArchiveBlockPlayback('1054', id), error => error.code === 'BLOCK_NOT_FOUND' && error.status === 404);
  }
  await assert.rejects(p.provider.listArchiveBlocks('339'), error => error.code === 'UNSUPPORTED_PLAYBACK');
  assert.equal(p.requests.length, 0);
  const page = await p.provider.listArchiveBlocks('1054'), selected = page.blocks[1];
  const playback = await p.provider.getArchiveBlockPlayback('1054', selected.id);
  assert.equal(playback.startTime, selected.trimStart); assert.equal(playback.trimEnd, selected.trimEnd);
  await assert.rejects(p.provider.getArchiveBlockPlayback('1054', '0'.repeat(24)), error => error.code === 'BLOCK_NOT_FOUND');
  p.replace(manifest([items()[0]])); p.advance(1001);
  await assert.rejects(p.provider.getArchiveBlockPlayback('1054', selected.id), error => error.code === 'BLOCK_NOT_FOUND');
  assert.ok(p.requests.every(row => [archive.LINEUP_URL, manifestUrl, detailsUrl].includes(row.url)));
});
