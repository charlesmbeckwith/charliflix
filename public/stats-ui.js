(function () {
  'use strict';

  const nonnegative = value => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  const watchTime = value => nonnegative(value?.watchMs ?? value?.watchedMs);
  function formatDuration(value) {
    const seconds = Math.floor(nonnegative(value) / 1000);
    const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60), remainder = seconds % 60;
    return [hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', remainder || (!hours && !minutes) ? `${remainder}s` : ''].filter(Boolean).join(' ');
  }

  function create(options = {}) {
    const document = options.document, store = options.store;
    if (!document?.createElement || !document.body) return Object.freeze({ open: () => false, close: () => false, isOpen: () => false, destroy() {} });
    let disposed = false, opener = null, clearing = false, unsubscribe;
    const listeners = [];
    const on = (element, type, handler) => { element?.addEventListener(type, handler); listeners.push(() => element?.removeEventListener(type, handler)); };
    const node = (tag, className, text, id) => {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined) element.textContent = text;
      if (id) element.id = id;
      return element;
    };
    const button = (text, id, className = 'secondary-button') => { const element = node('button', className, text, id); element.type = 'button'; return element; };
    const focus = element => { if (element?.isConnected !== false) element?.focus?.({ preventScroll: true }); };
    const dialog = node('dialog', 'stats-dialog', undefined, 'viewing-stats-dialog');
    dialog.setAttribute('aria-labelledby', 'viewing-stats-title');
    dialog.setAttribute('aria-describedby', 'stats-scope');
    const header = node('div', 'stats-header');
    const title = node('h2', 'stats-title', 'Viewing stats', 'viewing-stats-title');
    const closeButton = button('✕', 'viewing-stats-close', 'icon-button'); closeButton.setAttribute('aria-label', 'Close viewing stats');
    header.append(title, closeButton);
    const content = node('div', 'stats-content'); content.tabIndex = 0;
    const scope = node('p', 'stats-note', 'These totals belong to this device and browser. Other browsers and apps have separate totals. Show labels depend on available guide information.', 'stats-scope');
    const summary = node('p', 'stats-summary', '', 'stats-summary');
    const empty = node('p', 'stats-empty', '', 'stats-empty');
    const metrics = node('div', 'stats-metrics');
    function metric(label, id) {
      const wrap = node('div', 'stats-metric');
      const value = node('strong', '', '', id);
      wrap.append(value, node('span', '', label)); metrics.append(wrap); return value;
    }
    const total = metric('Total watch time', 'stats-total');
    const sessions = metric('Viewing sessions', 'stats-session-count');
    const longest = metric('Longest session', 'stats-longest-session');
    const uniqueChannels = metric('Unique channels', 'stats-unique-channels');
    const average = metric('Average session', 'stats-average-session');
    const activeDays = metric('Days watched', 'stats-active-days');
    function section(label, id, className) {
      const element = node('section', 'stats-section');
      const heading = node('h3', '', label, `${id}-title`); element.setAttribute('aria-labelledby', heading.id);
      const list = node('ol', className, undefined, id), note = node('p', 'stats-note');
      element.append(heading, note, list); return { element, list, note };
    }
    const channels = section('Most watched channels', 'stats-channels', 'stats-ranking');
    const shows = section('Most watched shows', 'stats-shows', 'stats-ranking');
    const days = section('Recent days', 'stats-days', 'stats-day-list');
    const retention = node('p', 'stats-note', '', 'stats-retention');
    const actions = node('div', 'stats-actions');
    const clearButton = button('Clear viewing stats…', 'stats-clear'); actions.append(clearButton);
    const confirmation = node('section', 'stats-section', undefined, 'stats-clear-confirm'); confirmation.hidden = true;
    confirmation.setAttribute('aria-labelledby', 'stats-clear-title');
    const confirmTitle = node('h3', '', 'Clear viewing stats?', 'stats-clear-title');
    const confirmActions = node('div', 'stats-actions');
    const cancelClear = button('Keep stats', 'stats-cancel-clear');
    const confirmClear = button('Clear viewing stats', 'stats-confirm-clear');
    confirmActions.append(cancelClear, confirmClear);
    const confirmDetail = node('p', 'stats-note', 'This clears viewing totals on this device and browser. Your watched episode marks are kept.');
    confirmation.append(confirmTitle, confirmDetail, confirmActions);
    const feedback = node('p', 'stats-feedback', '', 'stats-status'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    content.append(scope, summary, empty, metrics, channels.element, shows.element, days.element, retention, actions, confirmation, feedback);
    dialog.append(header, content); document.body.append(dialog);

    const formatDate = value => {
      const date = new Date(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
      return Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    };
    function read() {
      const getter = store?.getSnapshot || store?.snapshot || store?.summary;
      if (typeof getter !== 'function') throw new Error('Stats unavailable');
      const snapshot = getter.call(store);
      if (!snapshot || typeof snapshot !== 'object') throw new Error('Stats unavailable');
      return snapshot;
    }
    function rank(target, entries, nameKey, fallback, emptyText) {
      const values = (Array.isArray(entries) ? entries : []).filter(entry => watchTime(entry) > 0).slice();
      values.sort((a, b) => watchTime(b) - watchTime(a));
      target.list.replaceChildren();
      for (const entry of values.slice(0, 10)) {
        const row = node('li');
        row.append(node('span', '', typeof entry[nameKey] === 'string' && entry[nameKey].trim() ? entry[nameKey] : fallback), node('span', '', formatDuration(watchTime(entry))));
        target.list.append(row);
      }
      target.note.textContent = values.length ? (values.length > 10 ? `Top 10 of ${values.length}.` : '') : emptyText;
      target.note.hidden = !target.note.textContent;
    }
    function render() {
      if (disposed) return;
      let data;
      try { data = read(); }
      catch {
        summary.textContent = 'Viewing stats aren’t available right now. Close this panel and try again.';
        empty.hidden = true;
        for (const element of [metrics, channels.element, shows.element, days.element, retention]) element.hidden = true;
        clearButton.disabled = true; confirmation.hidden = true; return;
      }
      for (const element of [metrics, channels.element, shows.element, days.element, retention]) element.hidden = false;
      const totalMs = nonnegative(data.totalWatchMs ?? data.totalMs);
      const profile = options.profileSync?.getState?.();
      const synced = profile?.mode === 'profile';
      scope.textContent = synced ? 'These totals follow your personal profile across signed-in devices. The app owner can view these stats. Show labels depend on available guide information.' : 'These totals belong to this device and browser. Other browsers and apps have separate totals. Show labels depend on available guide information.';
      confirmDetail.textContent = synced ? 'This clears viewing totals for your profile across signed-in devices. Your watched episode marks are kept.' : 'This clears viewing totals on this device and browser. Your watched episode marks are kept.';
      const sessionCount = Math.floor(nonnegative(data.sessions?.count));
      const channelRows = Array.isArray(data.channels) ? data.channels : [];
      const daily = (Array.isArray(data.days) ? data.days : []).filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day?.date) && watchTime(day) > 0).slice().sort((a, b) => b.date.localeCompare(a.date));
      const since = formatDate(data.startedAt);
      summary.textContent = synced ? `Profile viewing${since ? ` · since ${since}` : ''}. Only video that actually plays adds viewing time; earlier viewing is included only if imported.` : `Tracking starts with this update${since ? ` · since ${since}` : ''}. Only video that actually plays adds viewing time; earlier viewing is not included.`;
      if (data.storageAvailable === false) summary.textContent += ' Storage is unavailable, so these totals may be lost when the app closes.';
      empty.hidden = totalMs > 0;
      empty.textContent = 'No viewing time recorded yet. Start watching a channel to build your stats.';
      total.textContent = formatDuration(totalMs);
      sessions.textContent = String(sessionCount);
      longest.textContent = formatDuration(data.sessions?.longestMs);
      uniqueChannels.textContent = String(Math.floor(nonnegative(data.uniqueChannels ?? new Set(channelRows.filter(row => watchTime(row) > 0).map(row => row.id)).size)));
      average.textContent = formatDuration(sessionCount ? totalMs / sessionCount : 0);
      activeDays.textContent = String(daily.length);
      rank(channels, channelRows, 'name', 'Unknown channel', 'No channel viewing recorded yet.');
      rank(shows, data.shows, 'title', 'Unknown show', 'No show labels recorded yet. Channels without guide information still count toward total watch time.');
      days.list.replaceChildren();
      for (const day of daily.slice(0, 14)) { const row = node('li'); row.append(node('span', '', formatDate(day.date) || day.date), node('span', '', formatDuration(watchTime(day)))); days.list.append(row); }
      days.note.textContent = daily.length ? (daily.length > 14 ? 'The 14 most recent viewing days.' : '') : 'No daily viewing recorded yet.';
      days.note.hidden = !days.note.textContent;
      const retentionDays = Math.floor(nonnegative(data.retention?.days));
      retention.textContent = retentionDays ? `Daily detail is kept for up to ${retentionDays} days. Channel and show rankings can be limited as ${synced ? 'your profile’s' : 'this device’s'} history grows.` : '';
      retention.hidden = !retention.textContent;
      clearButton.disabled = clearing || typeof store?.clear !== 'function' || (!totalMs && !sessionCount && !channelRows.length && !(data.shows?.length));
      confirmClear.disabled = clearing; cancelClear.disabled = clearing;
    }
    function close() {
      if (!dialog.open) return false;
      dialog.close(); confirmation.hidden = true; focus(opener); opener = null; return true;
    }
    function open(source) {
      if (disposed || dialog.open) return false;
      opener = source?.focus ? source : document.activeElement;
      feedback.textContent = ''; confirmation.hidden = true; render();
      dialog.showModal(); focus(closeButton); return true;
    }
    on(document.getElementById('settings-see-stats'), 'click', () => open(document.getElementById('settings-see-stats')));
    on(closeButton, 'click', close);
    on(dialog, 'cancel', event => { event.preventDefault(); event.stopPropagation(); close(); });
    on(dialog, 'keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } });
    on(clearButton, 'click', () => { if (!clearButton.disabled && !clearing) { confirmation.hidden = false; feedback.textContent = ''; focus(cancelClear); } });
    on(cancelClear, 'click', () => { if (!clearing) { confirmation.hidden = true; focus(clearButton); } });
    on(confirmClear, 'click', async () => {
      if (confirmation.hidden || clearing || typeof store?.clear !== 'function') return;
      clearing = true; render();
      try {
        const result = await store.clear();
        if (result === false || result?.ok === false) throw new Error('Stats clear failed');
        if (disposed) return;
        confirmation.hidden = true; feedback.textContent = 'Viewing stats cleared.';
      } catch { if (!disposed) feedback.textContent = 'Couldn’t clear viewing stats. Check that app storage is available and try again.'; }
      finally { clearing = false; if (!disposed) { render(); if (dialog.open) focus(confirmation.hidden ? closeButton : cancelClear); } }
    });
    try { unsubscribe = store?.subscribe?.(() => { if (dialog.open) render(); }); } catch { /* Opening the panel still reads the current snapshot. */ }
    return Object.freeze({ open, close, isOpen: () => Boolean(!disposed && dialog.open), destroy() {
      if (disposed) return;
      close(); disposed = true;
      if (typeof unsubscribe === 'function') unsubscribe();
      for (const remove of listeners) remove(); dialog.remove();
    } });
  }

  if (typeof module === 'object' && module.exports) module.exports = { create, formatDuration };
  else window.CharliflixStatsUI = create({ document, store: window.CharliflixStats?.store, profileSync: window.CharliflixProfileSync });
})();
