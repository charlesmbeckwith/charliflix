(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    let storage;
    try { storage = root.CharliflixProfileSync?.storage || root.localStorage; } catch { /* Continue with session-only statistics. */ }
    const store = api.createStore({ storage, onCommit: root.CharliflixProfileSync?.statsChanged, onClear: root.CharliflixProfileSync?.statsCleared });
    const tracker = api.createTracker({ store });
    root.CharliflixStats = { ...api, store, tracker };
    root.CharliflixProfileSync?.attachStats(store, tracker);
    root.addEventListener('storage', event => { if (event.key === api.STORAGE_KEY || event.key === null) store.refresh(); });
    root.addEventListener('pagehide', () => tracker.stop());
  }
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';
  const STORAGE_KEY = 'charliflix:viewing-stats:v1';
  const MAX_BYTES = 2 * 1024 * 1024;
  const LIMITS = Object.freeze({ channels: 500, shows: 2000, days: 730, seenChannels: 5000 });
  const MAX_TOTAL = 100 * 366 * 86400000;
  const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
  const validId = value => typeof value === 'string' && ID.test(value);
  const text = (value, maximum) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maximum) : '';
  const integer = (value, maximum = MAX_TOTAL) => Number.isSafeInteger(value) && value >= 0 && value <= maximum;
  const timestamp = value => integer(value, 8640000000000000);
  const showKey = value => text(value, 200).normalize('NFKC').toLowerCase();
  function dayKey(time) {
    const date = new Date(time);
    return `${date.getFullYear().toString().padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function validDay(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T12:00:00Z')) && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value;
  }
  function empty(time, epoch) {
    return { version: 1, epoch: epoch || `${time.toString(36)}-${Math.random().toString(36).slice(2, 14)}`, startedAt: time, updatedAt: time, totalWatchMs: 0, channels: new Map(), shows: new Map(), days: new Map(), seen: new Set(), uniqueChannelsLimited: false, sessions: { count: 0, longestMs: 0 } };
  }
  function prune(state, time) {
    const cutoff = new Date(time); cutoff.setHours(0, 0, 0, 0); cutoff.setDate(cutoff.getDate() - LIMITS.days + 1);
    const oldestDay = dayKey(cutoff.getTime());
    for (const key of state.days.keys()) if (key < oldestDay) state.days.delete(key);
    for (const [key, maximum] of [['channels', LIMITS.channels], ['shows', LIMITS.shows]]) {
      if (state[key].size > maximum) state[key] = new Map([...state[key]].sort((a, b) => b[1].lastWatchedAt - a[1].lastWatchedAt || a[0].localeCompare(b[0])).slice(0, maximum));
    }
    if (state.days.size > LIMITS.days) state.days = new Map([...state.days].sort((a, b) => b[0].localeCompare(a[0])).slice(0, LIMITS.days));
  }
  function serialize(state) {
    return { version: 1, epoch: state.epoch, startedAt: state.startedAt, updatedAt: state.updatedAt, totalWatchMs: state.totalWatchMs,
      channels: [...state.channels.values()].map(row => ({ ...row })), shows: [...state.shows.values()].map(row => ({ ...row })), days: [...state.days].map(([date, watchMs]) => ({ date, watchMs })),
      seenChannelIds: [...state.seen], uniqueChannelsLimited: state.uniqueChannelsLimited, sessions: { ...state.sessions } };
  }
  function decode(raw, time) {
    if (raw === null || raw === undefined || raw === '') return null;
    if (typeof raw !== 'string' || raw.length > MAX_BYTES) throw new Error('invalid-store');
    const value = JSON.parse(raw);
    if (!value || value.version !== 1 || !/^[a-z0-9-]{1,64}$/.test(value.epoch || '') || !timestamp(value.startedAt) || !timestamp(value.updatedAt) || value.updatedAt < value.startedAt || value.updatedAt > time + 5000 || !integer(value.totalWatchMs) || !Array.isArray(value.channels) || value.channels.length > LIMITS.channels || !Array.isArray(value.shows) || value.shows.length > LIMITS.shows || !Array.isArray(value.days) || value.days.length > LIMITS.days || !Array.isArray(value.seenChannelIds) || value.seenChannelIds.length > LIMITS.seenChannels || !value.sessions || !integer(value.sessions.count) || !integer(value.sessions.longestMs) || value.sessions.longestMs > value.totalWatchMs || value.sessions.count > value.totalWatchMs) throw new Error('invalid-store');
    const state = empty(value.startedAt, value.epoch);
    state.updatedAt = value.updatedAt; state.totalWatchMs = value.totalWatchMs; state.sessions = { count: value.sessions.count, longestMs: value.sessions.longestMs };
    for (const id of value.seenChannelIds) { if (!validId(id) || state.seen.has(id)) throw new Error('invalid-store'); state.seen.add(id); }
    state.uniqueChannelsLimited = value.uniqueChannelsLimited === true;
    for (const row of value.channels) {
      if (!row || !validId(row.id) || !state.seen.has(row.id) || state.channels.has(row.id) || !integer(row.watchMs) || row.watchMs > value.totalWatchMs || !integer(row.sessions) || row.sessions > value.sessions.count || !timestamp(row.lastWatchedAt) || row.lastWatchedAt < value.startedAt || row.lastWatchedAt > value.updatedAt) throw new Error('invalid-store');
      state.channels.set(row.id, { id: row.id, name: text(row.name, 160) || row.id, watchMs: row.watchMs, sessions: row.sessions, lastWatchedAt: row.lastWatchedAt });
    }
    for (const row of value.shows) {
      const title = text(row?.title, 200), key = showKey(title);
      if (!title || row.key !== key || state.shows.has(key) || !integer(row.watchMs) || row.watchMs > value.totalWatchMs || !timestamp(row.lastWatchedAt) || row.lastWatchedAt < value.startedAt || row.lastWatchedAt > value.updatedAt) throw new Error('invalid-store');
      state.shows.set(key, { key, title, watchMs: row.watchMs, lastWatchedAt: row.lastWatchedAt });
    }
    for (const row of value.days) {
      if (!row || !validDay(row.date) || state.days.has(row.date) || !integer(row.watchMs) || row.watchMs > value.totalWatchMs) throw new Error('invalid-store');
      state.days.set(row.date, row.watchMs);
    }
    if ([state.channels, state.shows].some(rows => [...rows.values()].reduce((sum, row) => sum + row.watchMs, 0) > value.totalWatchMs) || [...state.days.values()].reduce((sum, amount) => sum + amount, 0) > value.totalWatchMs) throw new Error('invalid-store');
    prune(state, time);
    return state;
  }
  function merge(base, delta, time) {
    base.startedAt = Math.min(base.startedAt, delta.startedAt);
    base.updatedAt = Math.max(base.updatedAt, delta.updatedAt);
    base.totalWatchMs += delta.totalWatchMs;
    base.sessions.count += delta.sessions.count;
    base.sessions.longestMs = Math.max(base.sessions.longestMs, delta.sessions.longestMs);
    for (const id of delta.seen) { if (base.seen.has(id)) continue; if (base.seen.size < LIMITS.seenChannels) base.seen.add(id); else base.uniqueChannelsLimited = true; }
    for (const [id, row] of delta.channels) {
      if (!base.seen.has(id)) continue;
      const old = base.channels.get(id);
      base.channels.set(id, { ...row, name: old && old.lastWatchedAt > row.lastWatchedAt ? old.name : row.name, watchMs: (old?.watchMs || 0) + row.watchMs, sessions: (old?.sessions || 0) + row.sessions, lastWatchedAt: Math.max(old?.lastWatchedAt || 0, row.lastWatchedAt) });
    }
    for (const [key, row] of delta.shows) {
      const old = base.shows.get(key);
      base.shows.set(key, { ...row, title: old && old.lastWatchedAt > row.lastWatchedAt ? old.title : row.title, watchMs: (old?.watchMs || 0) + row.watchMs, lastWatchedAt: Math.max(old?.lastWatchedAt || 0, row.lastWatchedAt) });
    }
    for (const [date, amount] of delta.days) base.days.set(date, (base.days.get(date) || 0) + amount);
    base.uniqueChannelsLimited ||= delta.uniqueChannelsLimited;
    prune(base, time);
    return base;
  }
  function createStore(options = {}) {
    const storage = options.storage, now = options.now || Date.now;
    const listeners = new Set();
    let state = empty(now()), persisted = false, storageAvailable = Boolean(storage), lastSavedAt = now();
    let delta = empty(state.startedAt, state.epoch);
    const read = () => decode(storage?.getItem(STORAGE_KEY), now());
    try { const saved = read(); if (saved) { state = saved; persisted = true; delta = empty(saved.startedAt, saved.epoch); } } catch { storageAvailable = false; }
    const dirty = () => delta.totalWatchMs > 0;
    function notify() { for (const callback of listeners) { try { callback(); } catch { /* A view cannot interrupt collection. */ } } }
    function snapshot() {
      prune(state, now());
      const data = serialize(state);
      delete data.epoch; delete data.seenChannelIds;
      data.channels.sort((a, b) => b.watchMs - a.watchMs || a.name.localeCompare(b.name));
      data.shows.sort((a, b) => b.watchMs - a.watchMs || a.title.localeCompare(b.title));
      data.days.sort((a, b) => a.date.localeCompare(b.date));
      return { ...data, uniqueChannels: state.seen.size, storageAvailable, retention: { ...LIMITS }, dayBasis: 'Local calendar date at playback time', tracking: 'Since tracking began on this device' };
    }
    function write(next) {
      if (!storage) { storageAvailable = false; return { ok: false, code: 'storage' }; }
      const raw = JSON.stringify(serialize(next));
      if (raw.length > MAX_BYTES || next.totalWatchMs > MAX_TOTAL) return { ok: false, code: 'limit' };
      try { storage.setItem(STORAGE_KEY, raw); }
      catch { storageAvailable = false; return { ok: false, code: 'storage' }; }
      state = next; persisted = true; storageAvailable = true; delta = empty(state.startedAt, state.epoch); lastSavedAt = now();
      return { ok: true };
    }
    function flush() {
      if (!dirty()) return { ok: true };
      let saved;
      try { saved = read(); } catch { storageAvailable = false; return { ok: false, code: 'storage' }; }
      if (persisted && (!saved || saved.epoch !== state.epoch)) {
        state = saved || empty(now()); persisted = Boolean(saved); delta = empty(state.startedAt, state.epoch); storageAvailable = Boolean(storage); notify();
        return { ok: true, reset: true };
      }
      if (options.onCommit) {
        let commit;try { commit=options.onCommit(serialize(delta)); } catch { return { ok:false, code:'storage' }; }
        if (commit?.ok===false) return { ok:false, code:'storage' };
        if (commit?.durable===true) {
          delta=empty(state.startedAt,state.epoch);lastSavedAt=now();
          try { storage?.setItem(STORAGE_KEY,JSON.stringify(serialize(state)));storageAvailable=Boolean(storage);persisted=Boolean(storage); } catch { storageAvailable=false; }
          notify();return {ok:true,queued:true};
        }
      }
      const result = write(merge(saved || empty(state.startedAt, state.epoch), delta, now()));
      if (result.ok) notify();
      return result;
    }
    function recordInterval(input) {
      const { channelId, start, end, watchMs } = input || {};
      if (!validId(channelId) || !timestamp(start) || !timestamp(end) || start < state.startedAt || end <= start || end - start > 5000 || end > now() + 5000 || !Number.isSafeInteger(watchMs) || watchMs < 1 || watchMs > end - start || !integer(input.sessionWatchMs) || input.sessionWatchMs < watchMs || input.sessionWatchMs > state.totalWatchMs + watchMs) return { ok: false, code: 'invalid-progress' };
      if (state.totalWatchMs + watchMs > MAX_TOTAL) return { ok: false, code: 'limit' };
      const contribution = empty(start, state.epoch);
      contribution.updatedAt = end; contribution.totalWatchMs = watchMs;
      contribution.sessions = { count: input.newSession === true ? 1 : 0, longestMs: input.sessionWatchMs };
      contribution.channels.set(channelId, { id: channelId, name: text(input.channelName, 160) || channelId, watchMs, sessions: contribution.sessions.count, lastWatchedAt: end });
      contribution.seen.add(channelId);
      const title = text(input.showTitle, 200);
      if (title) { const key = showKey(title); contribution.shows.set(key, { key, title, watchMs, lastWatchedAt: end }); }
      let cursor = start, remaining = watchMs;
      while (cursor < end) {
        const date = new Date(cursor);
        const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
        const boundary = Math.min(end, midnight);
        if (boundary <= cursor) return { ok: false, code: 'invalid-progress' };
        const amount = boundary === end ? remaining : Math.min(remaining, Math.floor(watchMs * (boundary - cursor) / (end - start)));
        if (amount > 0) contribution.days.set(dayKey(cursor), amount);
        remaining -= amount; cursor = boundary;
      }
      state = merge(state, contribution, now()); delta = merge(delta, contribution, now()); notify();
      return now() - lastSavedAt >= 15000 ? flush() : { ok: true };
    }
    function refresh() {
      if (dirty()) return flush();
      try {
        const saved = read(); state = saved || empty(now()); persisted = Boolean(saved); delta = empty(state.startedAt, state.epoch); storageAvailable = Boolean(storage); notify();
        return { ok: true };
      } catch { storageAvailable = false; return { ok: false, code: 'storage' }; }
    }
    function clear() { const next=empty(now());let accepted;try { accepted=options.onClear?.({epoch:state.epoch,nextEpoch:next.epoch}); }catch{return {ok:false,code:'storage'};}if(accepted?.ok===false)return {ok:false,code:'storage'};const result = write(next); if (result.ok) notify(); return result; }
    return { snapshot, getSnapshot: snapshot, summary: snapshot, recordInterval, flush, refresh, clear, getEpoch: () => state.epoch,
      getData:()=>serialize(state),hasPending:()=>dirty(),
      hydrate(value,{preservePending=false}={}){try{let next=decode(JSON.stringify(value),now());if(!next)return {ok:false,code:'invalid'};if(preservePending&&dirty()&&delta.epoch===next.epoch){const pending=delta;next=merge(next,pending,now());state=next;delta=pending;try{storage?.setItem(STORAGE_KEY,JSON.stringify(serialize(state)));storageAvailable=Boolean(storage);}catch{storageAvailable=false;}persisted=Boolean(storage);notify();return{ok:true,pending:true};}const result=write(next);if(result.ok)notify();return result;}catch{return {ok:false,code:'invalid'};}},
      resetStorage(){try{const saved=read();state=saved||empty(now());persisted=Boolean(saved);storageAvailable=Boolean(storage);delta=empty(state.startedAt,state.epoch);lastSavedAt=now();notify();return{ok:true};}catch{state=empty(now());delta=empty(state.startedAt,state.epoch);persisted=false;storageAvailable=false;notify();return{ok:false,code:'storage'};}},
      subscribe(callback) { if (typeof callback !== 'function') return () => {}; listeners.add(callback); return () => listeners.delete(callback); } };
  }
  function createTracker(options = {}) {
    const store = options.store || createStore(options), now = options.now || Date.now;
    let previous = null, activeMs = 0, epoch = store.getEpoch();
    function reset() { previous = null; activeMs = 0; epoch = store.getEpoch(); return store.flush(); }
    function sample(input = {}) {
      const time = input.time ?? now(), generation = input.generation ?? 0;
      if (epoch !== store.getEpoch()) { previous = null; activeMs = 0; epoch = store.getEpoch(); }
      if (input.playing !== true || input.stalled === true || input.seeking === true || !validId(input.channelId) || !timestamp(time) || !Number.isFinite(input.position) || input.position < 0 || !(typeof generation === 'string' && generation.length <= 128 || Number.isSafeInteger(generation))) {
        reset(); return { ok: true, countedMs: 0 };
      }
      const title = input.programme && (!input.programme.channelId || input.programme.channelId === input.channelId) ? text(input.programme.title, 200) : '';
      const current = { channelId: input.channelId, channelName: input.channelName, position: input.position, time, generation, title };
      const before = previous; previous = current;
      if (!before || before.channelId !== current.channelId || before.generation !== generation) { activeMs = 0; return { ok: true, countedMs: 0 }; }
      const wall = time - before.time, media = (input.position - before.position) * 1000;
      if (wall === 0 && media === 0) return { ok: true, countedMs: 0 };
      if (wall <= 0 || wall > 5000 || media <= 0 || media > wall * 1.25 + 250) { activeMs = 0; return { ok: true, countedMs: 0 }; }
      const watchMs = Math.min(wall, Math.round(media));
      if (watchMs < 1) return { ok: true, countedMs: 0 };
      const newSession = activeMs === 0;
      activeMs += watchMs;
      const result = store.recordInterval({ channelId: input.channelId, channelName: input.channelName, start: before.time, end: time, watchMs, showTitle: title && showKey(title) === showKey(before.title) ? title : '', newSession, sessionWatchMs: activeMs });
      if (result.reset || !result.ok && result.code === 'invalid-progress') { previous = null; activeMs = 0; epoch = store.getEpoch(); }
      return { ...result, countedMs: result.reset || result.code === 'invalid-progress' ? 0 : watchMs };
    }
    return { sample, reset, stop: reset, flush: () => store.flush() };
  }
  return { STORAGE_KEY, createStore, createTracker };
});
