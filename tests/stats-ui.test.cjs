'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, formatDuration } = require('../public/stats-ui.js');

function fixture(initial = {}, options = {}) {
  const nodes = new Map();
  let document, snapshot = structuredClone({ version: 1, startedAt: '2026-12-01T12:00:00Z', totalWatchMs: 0, channels: [], shows: [], days: [], sessions: { count: 0, longestMs: 0 }, storageAvailable: true, ...initial });
  let subscriber, clears = 0, unsubscribed = 0, reads = 0;
  class Element {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.handlers = {}; this.attributes = {}; this.hidden = false; this.open = false; this.disabled = false; this.isConnected = true; this._text = ''; }
    set id(value) { this._id = value; nodes.set(value, this); } get id() { return this._id; }
    set textContent(value) { this._text = String(value); this.children = []; } get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    set innerHTML(_) { throw new Error('Unsafe HTML rendering'); }
    append(...values) { for (const child of values) { child.parentElement = this; this.children.push(child); } }
    replaceChildren(...values) { this._text = ''; this.children = []; this.append(...values); }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    addEventListener(type, handler) { (this.handlers[type] ??= []).push(handler); }
    removeEventListener(type, handler) { this.handlers[type] = (this.handlers[type] || []).filter(fn => fn !== handler); }
    emit(type, extra = {}) { const event = { target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; }, ...extra }; event.results = (this.handlers[type] || []).map(fn => fn(event)); return event; }
    showModal() { this.open = true; } close() { this.open = false; }
    focus(settings) { document.activeElement = this; this.lastFocusOptions = settings; }
    remove() { this.isConnected = false; if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
  }
  document = { createElement: tag => new Element(tag), getElementById: id => nodes.get(id) || null };
  document.body = new Element('body');
  const opener = new Element('button'); opener.id = 'settings-see-stats'; document.body.append(opener); document.activeElement = opener;
  const store = { getSnapshot() { reads++; if (options.readFails) throw new Error('private failure detail'); return structuredClone(snapshot); }, subscribe(callback) { subscriber = callback; return () => { subscriber = null; unsubscribed++; }; }, clear() { clears++; if (options.clearFails) return { ok: false }; snapshot = { ...snapshot, totalWatchMs: 0, channels: [], shows: [], days: [], sessions: { count: 0, longestMs: 0 } }; subscriber?.(); return { ok: true }; } };
  const ui = create({ document, store: options.noStore ? undefined : store, profileSync: options.profileSync });
  return { document, ui, opener, get: id => nodes.get(id), click: id => nodes.get(id).emit('click'), setSnapshot(value) { snapshot = { ...snapshot, ...structuredClone(value) }; subscriber?.(); }, get snapshot() { return snapshot; }, get clears() { return clears; }, get reads() { return reads; }, get unsubscribed() { return unsubscribed; } };
}

test('stats opens as a named modal and renders ranked viewing totals without changing store ordering', () => {
  const p = fixture({ totalWatchMs: 7_204_000, uniqueChannels: 2, channels: [{ id: 'a', name: 'Channel A', watchMs: 60_000 }, { id: 'b', name: 'Channel B', watchMs: 7_144_000 }], shows: [{ title: 'Show two', watchMs: 60_000 }, { title: 'Show one', watchMs: 3_600_000 }], days: [{ date: '2026-11-30', watchMs: 3_600_000 }, { date: '2026-12-01', watchMs: 3_604_000 }], sessions: { count: 4, longestMs: 3_600_000 } });
  p.click('settings-see-stats');
  assert.equal(p.ui.isOpen(), true);
  assert.equal(p.get('viewing-stats-dialog').attributes['aria-labelledby'], 'viewing-stats-title');
  assert.equal(p.get('viewing-stats-title').textContent, 'Viewing stats');
  assert.equal(p.document.activeElement.id, 'viewing-stats-close');
  assert.equal(p.get('stats-total').textContent, '2h 4s');
  assert.equal(p.get('stats-session-count').textContent, '4');
  assert.equal(p.get('stats-longest-session').textContent, '1h');
  assert.equal(p.get('stats-unique-channels').textContent, '2');
  assert.equal(p.get('stats-active-days').textContent, '2');
  assert.equal(p.get('stats-channels').children[0].children[0].textContent, 'Channel B');
  assert.equal(p.get('stats-shows').children[0].children[0].textContent, 'Show one');
  assert.match(p.get('stats-days').children[0].textContent, /Dec 1, 2026/);
  assert.equal(p.snapshot.channels[0].name, 'Channel A');
});

test('Escape, cancel and Back-compatible close restore focus without scrolling and leave Settings alone', () => {
  const p = fixture(); p.ui.open();
  const escape = p.get('viewing-stats-dialog').emit('keydown', { key: 'Escape' });
  assert.equal(escape.defaultPrevented, true); assert.equal(escape.propagationStopped, true);
  assert.equal(p.ui.isOpen(), false); assert.equal(p.document.activeElement, p.opener);
  assert.deepEqual(p.opener.lastFocusOptions, { preventScroll: true });
  p.ui.open(); const cancel = p.get('viewing-stats-dialog').emit('cancel');
  assert.equal(cancel.defaultPrevented, true); assert.equal(cancel.propagationStopped, true); assert.equal(p.ui.isOpen(), false);
  p.ui.open(); assert.equal(p.ui.close(), true); assert.equal(p.ui.close(), false);
  p.ui.open(); p.opener.isConnected = false; p.ui.close();
  assert.equal(p.document.activeElement.id, 'viewing-stats-close');
});

test('empty stats state makes the local-only tracking start and guide limitations clear', () => {
  const p = fixture(); p.ui.open();
  assert.equal(p.get('stats-empty').hidden, false);
  assert.match(p.get('stats-empty').textContent, /No viewing time recorded yet/);
  assert.match(p.get('stats-summary').textContent, /Tracking starts with this update/);
  assert.match(p.get('stats-summary').textContent, /earlier viewing is not included/);
  assert.match(p.get('stats-scope').textContent, /device and browser/);
  assert.match(p.get('stats-scope').textContent, /guide information/);
  assert.equal(p.get('stats-clear').disabled, true);
  p.setSnapshot({ storageAvailable: false });
  assert.match(p.get('stats-summary').textContent, /totals may be lost/);
});

test('store updates render only while open, reopening refreshes, and destroy unbinds all UI', () => {
  const p = fixture(); assert.equal(p.reads, 0);
  p.ui.open(); const reads = p.reads;
  p.setSnapshot({ totalWatchMs: 90_000 }); assert.equal(p.get('stats-total').textContent, '1m 30s');
  p.ui.close(); p.setSnapshot({ totalWatchMs: 120_000 }); assert.equal(p.reads, reads + 1);
  p.ui.open(); assert.equal(p.get('stats-total').textContent, '2m');
  p.ui.destroy(); assert.equal(p.ui.isOpen(), false); assert.equal(p.unsubscribed, 1);
  assert.equal(p.get('viewing-stats-dialog').isConnected, false);
  p.click('settings-see-stats'); assert.equal(p.ui.isOpen(), false);
  p.ui.destroy(); assert.equal(p.unsubscribed, 1);
});

test('names remain literal text and invalid numbers never produce fabricated or nonfinite time', () => {
  const name = '<img src=x onerror=alert(1)>';
  const p = fixture({ totalWatchMs: Infinity, channels: [{ id: 'a', name, watchMs: 1_000 }, { id: 'b', name: 'Bad', watchMs: -1 }], shows: [{ title: '<script>bad</script>', watchMs: 2_000 }], sessions: { count: NaN, longestMs: -5 } });
  p.ui.open();
  assert.equal(p.get('stats-total').textContent, '0s');
  assert.equal(p.get('stats-channels').children.length, 1);
  assert.equal(p.get('stats-channels').children[0].children[0].textContent, name);
  assert.equal(p.get('stats-channels').children[0].children[0].children.length, 0);
  assert.equal(p.get('stats-shows').children[0].children[0].textContent, '<script>bad</script>');
  assert.equal(p.get('stats-session-count').textContent, '0'); assert.equal(p.get('stats-longest-session').textContent, '0s');
});

test('missing or failing stores provide a usable closeable unavailable state without exposing errors', () => {
  for (const options of [{ noStore: true }, { readFails: true }]) {
    const p = fixture({}, options); p.ui.open();
    assert.match(p.get('stats-summary').textContent, /aren’t available right now/);
    assert.doesNotMatch(p.get('viewing-stats-dialog').textContent, /private failure detail/);
    assert.equal(p.get('stats-total').parentElement.parentElement.hidden, true);
    assert.equal(p.get('stats-clear').disabled, true); assert.equal(p.ui.close(), true);
  }
});

test('clear viewing stats requires confirmation, preserves history, and reports persistence failures honestly', async () => {
  const initial = { totalWatchMs: 60_000, channels: [{ id: 'a', name: 'A', watchMs: 60_000 }], sessions: { count: 1, longestMs: 60_000 } };
  const p = fixture(initial); p.ui.open(); p.click('stats-clear');
  assert.equal(p.clears, 0); assert.equal(p.get('stats-clear-confirm').hidden, false);
  assert.match(p.get('stats-clear-confirm').textContent, /watched episode marks are kept/);
  assert.equal(p.document.activeElement.id, 'stats-cancel-clear');
  p.click('stats-cancel-clear'); assert.equal(p.clears, 0); assert.equal(p.document.activeElement.id, 'stats-clear');
  p.click('stats-clear'); await Promise.all(p.click('stats-confirm-clear').results);
  assert.equal(p.clears, 1); assert.equal(p.get('stats-total').textContent, '0s');
  assert.equal(p.get('stats-clear-confirm').hidden, true); assert.equal(p.get('stats-status').textContent, 'Viewing stats cleared.');
  const failing = fixture(initial, { clearFails: true }); failing.ui.open(); failing.click('stats-clear');
  await Promise.all(failing.click('stats-confirm-clear').results);
  assert.equal(failing.get('stats-total').textContent, '1m'); assert.equal(failing.get('stats-clear-confirm').hidden, false);
  assert.match(failing.get('stats-status').textContent, /Couldn’t clear/);
  assert.equal(failing.document.activeElement.id, 'stats-cancel-clear');
});

test('large histories remain bounded to ten rankings and fourteen recent days', () => {
  const rows = Array.from({ length: 20 }, (_, index) => ({ id: String(index), name: `Channel ${index}`, title: `Show ${index}`, watchMs: (index + 1) * 1000 }));
  const days = Array.from({ length: 20 }, (_, index) => ({ date: `2026-11-${String(index + 1).padStart(2, '0')}`, watchMs: 1000 }));
  const p = fixture({ totalWatchMs: 1000, channels: rows, shows: rows, days, retention: { days: 730 } }); p.ui.open();
  assert.equal(p.get('stats-channels').children.length, 10); assert.equal(p.get('stats-shows').children.length, 10);
  assert.equal(p.get('stats-days').children.length, 14); assert.equal(p.get('stats-active-days').textContent, '20');
  assert.match(p.get('stats-retention').textContent, /730 days/);
});

test('profile stats describe cross-device totals and the clear scope without exposing other profiles', () => {
  const p = fixture({ totalWatchMs: 6000, sessions: { count: 1, longestMs: 6000 } }, { profileSync: { getState: () => ({ mode: 'profile' }) } });
  p.ui.open();
  assert.match(p.get('stats-scope').textContent, /personal profile across signed-in devices/);
  assert.match(p.get('stats-scope').textContent, /owner can view/);
  p.click('stats-clear');
  assert.match(p.get('stats-clear-confirm').textContent, /profile across signed-in devices/);
  assert.match(p.get('stats-clear-confirm').textContent, /watched episode marks are kept/);
});

test('duration formatting and legacy field aliases remain safe', () => {
  assert.equal(formatDuration(3_661_999), '1h 1m 1s'); assert.equal(formatDuration(-5), '0s'); assert.equal(formatDuration(NaN), '0s');
  const p = fixture({ totalWatchMs: undefined, totalMs: 12_000, channels: [{ id: 'a', name: 'Legacy', watchedMs: 12_000 }] }); p.ui.open();
  assert.equal(p.get('stats-total').textContent, '12s'); assert.equal(p.get('stats-channels').children[0].textContent, 'Legacy12s');
});
