'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCatalog, createSchedule } = require('../lib/adult-swim-recordings.cjs');
const archive = require('../lib/spelunkr-source.cjs');
const { ChannelProvider } = require('../lib/provider.cjs');
const checkedIn = require('../config/adult-swim-recordings.json');

const epoch = Date.UTC(2001, 8, 2);
const row = (id = 'original-fixture') => ({ archiveId: id, file: 'Full tape.mp4', title: 'Original tape, 2003', year: 2003,
  durationMs: 12345, description: 'An original off-air recording with commercials and later programming retained.',
  sourceUrl: `https://archive.org/details/${id}`, provenance: { type: 'original-broadcast',
    evidenceUrl: `https://archive.org/metadata/${id}`, claim: 'Uploader describes an original VHS broadcast capture.' }, genres: ['comedy'] });
const catalog = rows => ({ version: 1, reviewedAt: '2026-12-09', recordings: rows || [row(), { ...row('other-tape'), durationMs: 6789, genres: ['anime'] }] });

test('reviewed catalogs admit only evidenced original broadcasts with entire precise file bounds', () => {
  const data = createSchedule(catalog());
  assert.equal(data.items[0].inS, 0); assert.equal(data.items[0].duration, 12.345);
  assert.equal(data.items[0].durationMs, 12345);
  assert.equal(data.items[0].recordingType, 'original-broadcast');
  for (const mutate of [r => { r.provenance.type = 'recreation'; }, r => { delete r.provenance; },
    r => { r.provenance.claim = ''; }, r => { r.provenance.evidenceUrl = 'https://attacker.example/proof'; },
    r => { r.sourceUrl = 'https://archive.org/details/other'; }, r => { r.file = '../clip.mp4'; },
    r => { r.inS = 1; }, r => { r.trimEnd = 5; }, r => { r.durationMs = 12345.6; },
    r => { r.durationMs = 172800001; }, r => { r.year = 2000; }, r => { r.genres = ['invented']; }]) {
    const bad = row(); mutate(bad); assert.throws(() => parseCatalog(catalog([bad])));
  }
  assert.throws(() => parseCatalog(catalog([row(), row()])));
  assert.throws(() => parseCatalog({ ...catalog(), recordings: [] }));
  assert.throws(() => parseCatalog({ ...catalog(), recordings: Array(513).fill(row()) }));
});

test('fractional whole tapes keep integer guide times and exact rotation and manual endpoints', () => {
  const data = createSchedule(catalog());
  const first = archive.playbackAt(data, epoch + 12344);
  assert.equal(first.startTime, 12.344); assert.equal(first.trimStart, 0); assert.equal(first.trimEnd, 12.345);
  assert.equal(first.endsAt, epoch + 12345);
  assert.equal(archive.playbackAt(data, epoch + 12345).programTitle, data.items[1].title);
  assert.equal(archive.playbackAt(data, epoch + 19134).blockId, archive.blockId(data.items[0]));
  const selected = archive.blockPlayback(data, archive.blockId(data.items[0]), epoch + 1000);
  assert.equal(selected.startTime, 0); assert.equal(selected.endsAt - selected.serverTime, 12345);
  assert.equal(selected.trimEnd, 12.345);
  const guide = archive.guideAt(data, epoch + 1);
  for (const entry of guide.channels[0].programmes) {
    assert.ok(Number.isSafeInteger(entry.start)); assert.ok(Number.isSafeInteger(entry.end));
    assert.equal(entry.end, archive.playbackAt(data, entry.start).endsAt);
  }
});

test('catalog labels stay media-free while playback credits the exact archive item', () => {
  const data = createSchedule(catalog()), summaries = archive.blockCatalog(data);
  assert.deepEqual(summaries[0].genres, ['comedy']);
  assert.equal(summaries[0].recordingType, 'original-broadcast');
  assert.equal(summaries[0].sourceLabel, 'Internet Archive');
  assert.doesNotMatch(JSON.stringify(summaries), /archive\.org|\.mp4/);
  const playback = archive.blockPlayback(data, summaries[0].id, epoch);
  assert.equal(playback.source.url, row().sourceUrl);
  assert.match(playback.scheduleNote, /preserved in full/);
  assert.match(archive.guideAt(data, epoch).channels[0].listingName, /Original broadcast/);
});

test('production catalog, playback and guide need no upstream schedule and never import future unreviewed entries', async t => {
  let requests = 0;
  const provider = new ChannelProvider({ now: () => Date.UTC(2026, 11, 9), fetchImpl: async () => {
    requests++; throw new Error('No remote metadata request is expected');
  } });
  t.after(() => provider.close());
  const [page, rotation, guide] = await Promise.all([provider.listArchiveBlocks('1054'), provider.getPlayback('1054'), provider.getArchiveGuide()]);
  assert.equal(requests, 0); assert.equal(page.total, checkedIn.recordings.length);
  assert.ok(page.blocks.every(block => block.recordingType === 'original-broadcast' && block.trimStart === 0 && block.trimEnd === block.duration));
  assert.ok(rotation.startsAt <= rotation.serverTime && rotation.serverTime < rotation.endsAt);
  assert.equal(guide.status, 'ready');
  const selected = await provider.getArchiveBlockPlayback('1054', page.blocks[0].id);
  assert.equal(selected.startTime, 0); assert.equal(selected.trimStart, 0); assert.equal(selected.trimEnd, page.blocks[0].duration);
  assert.equal(requests, 0);
});

test('genre and year searches use the same reviewed catalog and invalid catalog data fails closed', async t => {
  const provider = new ChannelProvider({ now: () => epoch, archiveScheduleLoader: () => createSchedule(catalog()) });
  t.after(() => provider.close());
  const comedy = await provider.listArchiveBlocks('1054', new URLSearchParams({ q: 'comedy 2003' }));
  assert.equal(comedy.total, 1); assert.deepEqual(comedy.blocks[0].genres, ['comedy']);
  const anime = await provider.listArchiveBlocks('1054', new URLSearchParams({ q: 'anime' }));
  assert.equal(anime.total, 1); assert.deepEqual(anime.blocks[0].genres, ['anime']);
  const broken = new ChannelProvider({ archiveScheduleLoader: () => createSchedule(catalog([{ ...row(), trimStart: 2 }])) });
  t.after(() => broken.close());
  await assert.rejects(broken.getPlayback('1054'), error => error.code === 'SOURCE_CHANGED');
});

test('checked-in reviewed data includes the requested full tapes and excludes known recreations and pre-Adult-Swim TV', () => {
  parseCatalog(checkedIn);
  const ids = new Set(checkedIn.recordings.map(recording => recording.archiveId));
  for (const id of ['adult-swim-recording-november-3rd-2002', '6-hours-of-adult-swim-jan-feb-2003',
    '2004-adult-swim-april-fools-prank-roughly-2-hours-of-origional-block_202610']) assert.ok(ids.has(id));
  for (const id of ['august-11-2013-c', '2001-winter-late-night-cartoon-network.-converted_202210', 'SmokesVHSTape1113']) assert.equal(ids.has(id), false);
});
