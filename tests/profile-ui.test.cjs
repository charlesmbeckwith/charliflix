'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../public/profile-ui.js');

function fixture(initial = {}, actions = {}) {
  const ids = ['settings-profile-section','profile-import-dialog','settings-profile-disclosure','settings-profile-retry','settings-profile-import','settings-see-stats','settings-profile-status','settings-profile-detail','settings-stats-detail','settings-history-detail','settings-history-clear-detail','profile-import-confirm','profile-import-skip','profile-import-detail','profile-import-status','profile-connection','profile-connection-title','profile-connection-detail','profile-connection-retry'];
  const nodes = new Map();
  const document = { activeElement: null, getElementById: id => nodes.get(id) || null };
  class Element {
    constructor() { this.handlers = {}; this.hidden = false; this.disabled = false; this.open = false; this.textContent = ''; this.isConnected = true; }
    addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); }
    removeEventListener(type, fn) { this.handlers[type] = (this.handlers[type] || []).filter(item => item !== fn); }
    emit(type, event = {}) { const e = { preventDefault() {}, stopPropagation() {}, ...event }; return Promise.all((this.handlers[type] || []).map(fn => fn(e))); }
    showModal() { this.open = true; this.shown = (this.shown || 0) + 1; }
    close() { this.open = false; }
    focus() { document.activeElement = this; }
  }
  ids.forEach(id => nodes.set(id, new Element()));
  let state = { mode: 'profile', ready: true, blocked: false, profile: { id: 'a'.repeat(24), label: 'Alex' }, status: 'synced', requiresImport: false, importAvailable: false, ...initial };
  const listeners = new Set(), calls = { import: 0, skip: 0, retry: 0 };
  const set = next => { state = { ...state, ...next }; listeners.forEach(fn => fn(state)); };
  const sync = {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async importLocal() { calls.import++; if (actions.importLocal) return actions.importLocal(); set({ ready: true, blocked: false, requiresImport: false, importAvailable: false }); return { ok: true }; },
    async skipImport() { calls.skip++; set({ ready: true, blocked: false, requiresImport: false }); return { ok: true }; },
    async retry() { calls.retry++; return actions.retry?.(); },
  };
  const ui = create({ document, sync });
  return { ui, document, calls, set, get: id => nodes.get(id), async click(id) { await nodes.get(id).emit('click'); await new Promise(setImmediate); }, listeners };
}

test('profile controls are hidden locally and cloud copy discloses sync and owner stats access', () => {
  const f = fixture();
  assert.equal(f.get('settings-profile-section').hidden, true);
  f.ui.setHosted(true);
  assert.equal(f.get('settings-profile-section').hidden, false);
  assert.match(f.get('settings-profile-status').textContent, /Alex.*Synced/);
  assert.equal(f.get('settings-profile-disclosure').hidden, false);
  assert.match(f.get('settings-history-clear-detail').textContent, /profile across signed-in devices/);
  f.set({ mode: 'local', profile: null });
  assert.equal(f.get('settings-profile-disclosure').hidden, true);
  assert.match(f.get('settings-profile-detail').textContent, /personal access password/);
  assert.match(f.get('settings-history-clear-detail').textContent, /this device/);
});

test('existing saved data is never imported until the person explicitly confirms', async () => {
  const f = fixture({ ready: false, blocked: true, requiresImport: true, importAvailable: true });
  f.ui.setHosted(true);
  assert.equal(f.get('profile-import-dialog').open, true);
  assert.match(f.get('profile-import-detail').textContent, /Alex/);
  assert.equal(f.calls.import, 0);
  assert.equal(f.get('settings-see-stats').disabled, true);
  await f.click('profile-import-confirm');
  assert.equal(f.calls.import, 1);
  assert.equal(f.get('profile-import-dialog').open, false);
  assert.equal(f.get('settings-see-stats').disabled, false);
});

test('starting fresh and Escape make a skip choice without uploading the old device data', async () => {
  const f = fixture({ ready: false, blocked: true, requiresImport: true, importAvailable: true });
  f.ui.setHosted(true); await f.click('profile-import-skip');
  assert.equal(f.calls.skip, 1); assert.equal(f.calls.import, 0); assert.equal(f.get('profile-import-dialog').open, false);
  f.set({ ready: false, blocked: true, requiresImport: true });
  await f.get('profile-import-dialog').emit('cancel'); await new Promise(setImmediate);
  assert.equal(f.calls.skip, 2); assert.equal(f.calls.import, 0);
});

test('import waits for completion, blocks duplicate clicks and retains an actionable error', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const f = fixture({ ready: false, blocked: true, requiresImport: true, importAvailable: true }, { importLocal: () => pending });
  f.ui.setHosted(true); const first = f.click('profile-import-confirm');
  await f.click('profile-import-confirm'); await f.get('profile-import-dialog').emit('cancel');
  assert.equal(f.calls.import, 1); assert.equal(f.calls.skip, 0); assert.equal(f.get('profile-import-confirm').disabled, true);
  finish({ ok: false }); await first; await new Promise(setImmediate);
  assert.equal(f.get('profile-import-dialog').open, true);
  assert.match(f.get('profile-import-status').textContent, /original saved data has been kept/);
  assert.equal(f.get('profile-import-confirm').disabled, false);
});

test('failed boot blocks stats and shows retry, while an established offline profile stays usable', async () => {
  const f = fixture({ mode: 'error', ready: false, blocked: true, profile: null, status: 'error', message: 'Could not load profile.' });
  f.ui.setHosted(true);
  assert.equal(f.get('profile-connection').hidden, false);
  assert.equal(f.get('profile-connection-retry').hidden, false);
  assert.equal(f.get('settings-see-stats').disabled, true);
  await f.click('profile-connection-retry'); assert.equal(f.calls.retry, 1);
  f.set({ mode: 'profile', ready: true, blocked: false, status: 'offline', profile: { id: 'b'.repeat(24), label: '<Guest>' } });
  assert.equal(f.get('profile-connection').hidden, true);
  assert.equal(f.get('settings-see-stats').disabled, false);
  assert.match(f.get('settings-profile-status').textContent, /<Guest>.*Offline/);
});

test('a returned offline state keeps initial and optional imports actionable without a stuck progress message', async () => {
  for (const requiresImport of [true, false]) {
    let f;
    f = fixture({ ready: !requiresImport, requiresImport, importAvailable: true }, { importLocal() {
      f.set({ status: 'offline', message: 'Couldn’t sync right now. Your saved changes will retry.' });
      return { requiresImport, importAvailable: true, status: 'offline' };
    } });
    f.ui.setHosted(true);
    if (!requiresImport) await f.click('settings-profile-import');
    await f.click('profile-import-confirm');
    assert.equal(f.get('profile-import-dialog').open, true);
    assert.match(f.get('profile-import-status').textContent, /Couldn’t sync/);
    assert.equal(f.get('profile-import-confirm').disabled, false);
    f.set({ ready: true, requiresImport: false, importAvailable: false, status: 'synced' });
    assert.equal(f.get('profile-import-dialog').open, false);
    f.ui.destroy();
  }
});

test('destroy closes the import prompt and disconnects all interactions', async () => {
  const f = fixture({ ready: false, blocked: true, requiresImport: true, importAvailable: true });
  f.ui.setHosted(true); f.ui.destroy();
  assert.equal(f.get('profile-import-dialog').open, false); assert.equal(f.listeners.size, 0);
  await f.click('profile-import-confirm'); assert.equal(f.calls.import, 0);
});
