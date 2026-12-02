'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createStore, createTracker, STORAGE_KEY } = require('../public/viewing-stats.js');
const HISTORY_KEY = 'charliflix:watch-history:v1';
const START = new Date(2026, 0, 1, 12, 0, 0).getTime();
function fixture(initial, start = START) {
  let time = start, writes = 0;
  const values = new Map([[HISTORY_KEY, 'existing watched history']]);
  if (initial !== undefined) values.set(STORAGE_KEY, initial);
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => { writes++; values.set(key, value); } };
  const create = () => createStore({ storage, now: () => time });
  const store = create(), tracker = createTracker({ store, now: () => time });
  const sample = (position, extra = {}) => tracker.sample({ channelId: '339', channelName: 'Cartoon Network', position, time, generation: 1, playing: true, ...extra });
  return { values, storage, store, tracker, sample, create, clock: () => time, advance: ms => { time += ms; }, writes: () => writes };
}
test('actual advancing playback aggregates channel, show, day and longest session with conservative media time', () => {
  const f = fixture();
  assert.equal(f.sample(10, { programme: { title: 'Example Show' } }).countedMs, 0);
  f.advance(1000); assert.equal(f.sample(11, { programme: { title: 'Example Show' } }).countedMs, 1000);
  f.advance(1000); assert.equal(f.sample(11.5, { programme: { title: 'EXAMPLE SHOW' } }).countedMs, 500);
  const result = f.store.snapshot();
  assert.equal(result.totalWatchMs, 1500);
  assert.deepEqual(result.sessions, { count: 1, longestMs: 1500 });
  assert.equal(result.channels[0].watchMs, 1500);
  assert.equal(result.channels[0].sessions, 1);
  assert.equal(result.shows.length, 1);
  assert.equal(result.shows[0].watchMs, 1500);
  assert.equal(result.days[0].watchMs, 1500);
  assert.equal(result.uniqueChannels, 1);
  assert.equal(result.startedAt, START);
});
test('pauses, buffering, seeks, clock gaps and source changes never earn elapsed gaps or join sessions', () => {
  const f = fixture();
  f.sample(0); f.advance(1000); f.sample(1);
  f.advance(1000); f.sample(1, { playing: false });
  f.advance(1000); f.sample(1); f.advance(1000); f.sample(2);
  f.advance(6000); assert.equal(f.sample(8).countedMs, 0);
  f.advance(1000); f.sample(9);
  f.advance(1000); f.sample(9, { stalled: true });
  f.advance(1000); f.sample(10);
  f.advance(1000); f.sample(100, { seeking: true });
  f.advance(1000); f.sample(101); f.advance(1000); f.sample(102);
  f.advance(1000); assert.equal(f.sample(103, { generation: 2 }).countedMs, 0);
  f.advance(1000); f.sample(104, { generation: 2 });
  f.advance(1000); assert.equal(f.sample(1, { channelId: 'us-espn', generation: 3 }).countedMs, 0);
  f.advance(1000); f.sample(2, { channelId: 'us-espn', generation: 3 });
  const data = f.store.snapshot();
  assert.equal(data.totalWatchMs, 6000);
  assert.equal(data.sessions.count, 6);
  assert.equal(data.sessions.longestMs, 1000);
  assert.equal(data.uniqueChannels, 2);
});
test('unflagged jumps, backwards movement, invalid inputs and excessive playback rates earn no credit', () => {
  const f = fixture();
  f.sample(0); f.advance(1000); assert.equal(f.sample(100).countedMs, 0);
  f.advance(1000); assert.equal(f.sample(99).countedMs, 0);
  f.advance(1000); assert.equal(f.sample(101).countedMs, 0, 'a two-second jump in one second is not normal playback');
  f.advance(1000); assert.equal(f.sample(102, { channelId: '../invalid' }).countedMs, 0);
  assert.equal(f.sample(Infinity).countedMs, 0);
  assert.equal(f.store.snapshot().totalWatchMs, 0);
});

test('an identical duplicate sample earns nothing and does not split continuous playback into another session', () => {
  const f = fixture(); f.sample(0); f.advance(1000); f.sample(1);
  assert.equal(f.sample(1).countedMs, 0);
  f.advance(1000); f.sample(2);
  assert.equal(f.store.snapshot().totalWatchMs, 2000);
  assert.deepEqual(f.store.snapshot().sessions, { count: 1, longestMs: 2000 });
});
test('unknown or changing guide titles remain channel-only and replay after a seek counts real viewing again', () => {
  const f = fixture();
  f.sample(0, { programme: { title: 'First Show' } });
  f.advance(1000); f.sample(1, { programme: { title: 'First Show' } });
  f.advance(1000); f.sample(2);
  f.advance(1000); f.sample(3, { programme: { title: 'Second Show' } });
  f.advance(1000); f.sample(4, { programme: { title: 'Second Show' } });
  f.advance(1000); f.sample(5, { programme: { title: 'Wrong Channel', channelId: 'us-espn' } });
  assert.equal(f.store.snapshot().totalWatchMs, 5000);
  assert.deepEqual(f.store.snapshot().shows.map(row => [row.key, row.watchMs]).sort(), [['first show', 1000], ['second show', 1000]]);
  f.advance(1000); f.sample(0, { seeking: true });
  f.advance(1000); f.sample(0); f.advance(1000); f.sample(1);
  assert.equal(f.store.snapshot().totalWatchMs, 6000, 'time spent replaying is viewing time, unlike unique watched-episode coverage');
});
test('local midnight splits measured time across dates without losing milliseconds', () => {
  const start = new Date(2026, 0, 1, 23, 59, 59, 500).getTime();
  const f = fixture(undefined, start);
  f.sample(0); f.advance(1000); f.sample(1);
  assert.deepEqual(f.store.snapshot().days, [{ date: '2026-01-01', watchMs: 500 }, { date: '2026-01-02', watchMs: 500 }]);
  assert.equal(f.store.snapshot().totalWatchMs, 1000);
});
test('writes are throttled, explicit stop flushes and normal app updates restore this separate key', () => {
  const f = fixture(); f.sample(0);
  for (let i = 1; i <= 14; i++) { f.advance(1000); f.sample(i); }
  assert.equal(f.writes(), 0);
  f.advance(1000); f.sample(15); assert.equal(f.writes(), 1);
  f.advance(500); f.sample(15.5); assert.equal(f.writes(), 1);
  assert.equal(f.tracker.stop().ok, true); assert.equal(f.writes(), 2);
  assert.equal(f.create().snapshot().totalWatchMs, 15500);
  assert.equal(f.values.get(HISTORY_KEY), 'existing watched history');
});
test('missing and corrupt statistics never backfill past viewing or overwrite unsupported data', () => {
  const fresh = fixture();
  assert.equal(fresh.store.snapshot().totalWatchMs, 0);
  assert.equal(fresh.store.snapshot().startedAt, START);
  for (const raw of ['{', 'null', JSON.stringify({ version: 2, totalWatchMs: 123456 }), 'x'.repeat(2 * 1024 * 1024 + 1)]) {
    const f = fixture(raw);
    assert.equal(f.store.snapshot().totalWatchMs, 0);
    f.sample(0); f.advance(1000); f.sample(1);
    assert.equal(f.tracker.stop().ok, false);
    assert.equal(f.values.get(STORAGE_KEY), raw);
  }
});
test('unavailable/quota storage keeps measured memory totals and failed clear does not erase them', () => {
  const f = fixture(); f.sample(0); f.advance(1000); f.sample(1); f.tracker.stop();
  const saved = f.values.get(STORAGE_KEY);
  f.storage.setItem = () => { throw new Error('quota'); };
  assert.equal(f.store.clear().ok, false);
  assert.equal(f.store.snapshot().totalWatchMs, 1000);
  assert.equal(f.values.get(STORAGE_KEY), saved);
  assert.equal(f.store.snapshot().storageAvailable, false);
  const noStorage = createStore({ now: () => START });
  const tracker = createTracker({ store: noStorage, now: () => START + 1000 });
  tracker.sample({ channelId: '339', position: 0, time: START, playing: true });
  tracker.sample({ channelId: '339', position: 1, time: START + 1000, playing: true });
  assert.equal(noStorage.snapshot().totalWatchMs, 1000);
  assert.equal(tracker.stop().ok, false);
});
test('sequential writes from two players merge unsaved increments and clear epochs prevent resurrection', () => {
  const f = fixture();
  const second = f.create(), other = createTracker({ store: second, now: f.clock });
  f.sample(0); other.sample({ channelId: 'us-espn', position: 0, time: f.clock(), playing: true });
  f.advance(1000); f.sample(1); other.sample({ channelId: 'us-espn', position: 1, time: f.clock(), playing: true });
  f.tracker.stop(); other.stop();
  assert.equal(f.create().snapshot().totalWatchMs, 2000);
  f.store.refresh();
  f.sample(0); f.advance(1000); f.sample(1);
  assert.equal(second.clear().ok, true);
  const result = f.store.flush();
  assert.equal(result.reset, true);
  assert.equal(f.create().snapshot().totalWatchMs, 0);
  assert.equal(f.store.snapshot().totalWatchMs, 0);
  f.advance(1000); assert.equal(f.sample(2).countedMs, 0, 'a clear also resets the tracker baseline');
});
test('persisted counts and timestamps are validated and snapshots cannot mutate the store', () => {
  const f = fixture(); f.sample(0); f.advance(1000); f.sample(1); f.tracker.stop();
  const document = JSON.parse(f.values.get(STORAGE_KEY));
  for (const alter of [value => { value.totalWatchMs = -1; }, value => { value.channels[0].watchMs = 100000; }, value => { value.sessions.longestMs = 100000; }, value => { value.channels.push(value.channels[0]); }, value => { value.days[0].date = '2026-02-31'; }, value => { value.updatedAt += 1000000; }]) {
    const value = structuredClone(document); alter(value);
    assert.equal(fixture(JSON.stringify(value)).store.snapshot().totalWatchMs, 0);
  }
  const copy = f.store.snapshot(); copy.channels[0].watchMs = 99999; copy.sessions.longestMs = 99999;
  assert.equal(f.store.snapshot().channels[0].watchMs, 1000);
  assert.equal(f.store.snapshot().sessions.longestMs, 1000);
});
test('the browser module installs its own store/tracker and flushes on pagehide without network APIs', () => {
  const handlers = {}, values = new Map();
  const window = { localStorage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }, addEventListener: (event, callback) => { handlers[event] = callback; } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/viewing-stats.js'), 'utf8'), { window });
  assert.equal(typeof window.CharliflixStats.store.getSnapshot, 'function');
  assert.equal(typeof window.CharliflixStats.tracker.sample, 'function');
  assert.equal(typeof window.CharliflixStats.createStore, 'function');
  assert.doesNotThrow(() => handlers.pagehide());
  assert.doesNotThrow(() => handlers.storage({ key: STORAGE_KEY }));
});

test('detailed records stay bounded while lifetime playback and observed-channel counts survive pruning', () => {
  const f = fixture();
  for (let i = 0; i < 2005; i++) {
    const start = f.clock(); f.advance(1);
    assert.equal(f.store.recordInterval({ channelId: `channel-${i % 501}`, channelName: `Channel ${i % 501}`, start, end: f.clock(), watchMs: 1, showTitle: `Show ${i}`, newSession: true, sessionWatchMs: 1 }).ok, true);
  }
  const data = f.store.snapshot();
  assert.equal(data.totalWatchMs, 2005);
  assert.equal(data.channels.length, 500);
  assert.equal(data.shows.length, 2000);
  assert.equal(data.uniqueChannels, 501);
  assert.equal(data.sessions.count, 2005);
  assert.equal(f.store.flush().ok, true);
  assert.equal(f.create().snapshot().totalWatchMs, 2005);
  assert.equal(f.create().snapshot().uniqueChannels, 501);
  f.advance(731 * 86400000);
  assert.equal(f.store.snapshot().days.length, 0, 'old daily detail expires without erasing lifetime totals');
  assert.equal(f.store.snapshot().totalWatchMs, 2005);
});

test('the observed-channel bound remains persistable and marks its count as a lower bound', () => {
  const initial = JSON.stringify({ version: 1, epoch: 'fixture-bound', startedAt: START, updatedAt: START, totalWatchMs: 0, channels: [], shows: [], days: [], seenChannelIds: Array.from({ length: 5000 }, (_, i) => `channel-${i}`), sessions: { count: 0, longestMs: 0 } });
  const f = fixture(initial);
  f.sample(0); f.advance(1000); f.sample(1); assert.equal(f.tracker.stop().ok, true);
  const restored = f.create().snapshot();
  assert.equal(restored.totalWatchMs, 1000);
  assert.equal(restored.uniqueChannels, 5000);
  assert.equal(restored.uniqueChannelsLimited, true);
  assert.equal(restored.channels.length, 0);
});
