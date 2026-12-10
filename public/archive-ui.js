(function () {
  'use strict';
  const cleanText = (value, limit = 200) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit) : '';
  const validId = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const genreLabels = Object.freeze({ comedy: 'Comedy', anime: 'Anime', action: 'Action', mixed: 'Mixed' });
  function normalizeRecordingMetadata(block) {
    const recordingType = block.recordingType === 'original-broadcast' ? 'original-broadcast' : null;
    const genres = Array.isArray(block.genres) ? [...new Set(block.genres.filter(value => typeof value === 'string' && Object.prototype.hasOwnProperty.call(genreLabels, value)))].slice(0, 4) : [];
    return { recordingType, genres };
  }
  function recordingLabels(block) {
    return [block.recordingType === 'original-broadcast' ? 'Original broadcast' : '', block.year,
      block.genres.length ? block.genres.map(value => genreLabels[value]).join(' / ') : block.recordingType === 'original-broadcast' ? 'Genre unclassified' : '',
      formatTime(block.duration) ].filter(Boolean);
  }
  function formatTime(value) {
    const total = Math.floor(finite(value) ? Math.max(0, value) : 0), hours = Math.floor(total / 3600), minutes = Math.floor(total % 3600 / 60), seconds = total % 60;
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}` : `${minutes}:${String(seconds).padStart(2, '0')}`;
  }
  function normalizeSnapshot(value = {}) {
    if (!value || typeof value !== 'object') value = {};
    const duration = finite(value.duration) ? Math.min(172800, Math.max(0, value.duration)) : 0;
    return { visible: value.visible === true, enabled: value.enabled === true, mode: value.mode === 'block' ? 'block' : 'rotation',
      blockId: validId(value.blockId) ? value.blockId : null, title: cleanText(value.title) || 'Adult Swim Archive',
      position: finite(value.position) ? Math.max(0, Math.min(duration, value.position)) : 0, duration,
      canSeek: value.canSeek === true && duration > 0, loading: value.loading === true };
  }
  function create(options = {}) {
    const document = options.document, window = options.window || globalThis;
    const get = id => document?.getElementById(id), panel = get('archive-controls'), dialog = get('archive-blocks-dialog');
    if (!panel || !dialog) return Object.freeze({ update() {}, close: () => false, isOpen: () => false, destroy() {} });
    const range = get('archive-scrubber'), position = get('archive-position'), duration = get('archive-duration'), title = get('archive-playing-title');
    const browse = get('archive-browse'), next = get('archive-next'), rotation = get('archive-return'), feedback = get('archive-feedback');
    const query = get('archive-blocks-query'), results = get('archive-blocks-results'), more = get('archive-blocks-more'), status = get('archive-blocks-status');
    const fetcher = options.fetch || window.fetch?.bind(window);
    const delay = options.setTimeout || window.setTimeout.bind(window), cancelDelay = options.clearTimeout || window.clearTimeout.bind(window);
    const Abort = options.AbortController || window.AbortController || globalThis.AbortController;
    const listeners = [], rows = new Map();
    let snapshot = normalizeSnapshot(), disposed = false, opener = null, preview = null, pointerId = null, seekTimer = null;
    let request = null, debounce = null, generation = 0, loading = false, failed = false, cursor = null, revision = null, mayResetCursor = true;
    const listen = (target, type, handler, settings) => { target?.addEventListener(type, handler, settings); listeners.push(() => target?.removeEventListener(type, handler, settings)); };
    const node = (tag, className, text) => { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; };
    const available = () => !disposed && snapshot.visible && snapshot.enabled;
    function focus(element) { if (element?.isConnected !== false && !element?.disabled && !element?.hidden && (!element?.getClientRects || element.getClientRects().length)) element?.focus?.({ preventScroll: true }); }
    function run(callback, argument, failure) {
      feedback.textContent = '';
      try { Promise.resolve(callback?.(argument)).then(value => { if (!disposed && value === false) feedback.textContent = failure; }).catch(() => { if (!disposed) feedback.textContent = failure; }); }
      catch { feedback.textContent = failure; }
    }
    function paintPosition(value) {
      const clamped = Math.max(0, Math.min(snapshot.duration, value));
      range.value = String(clamped); position.textContent = formatTime(clamped);
      range.setAttribute('aria-valuetext', `${formatTime(clamped)} of ${formatTime(snapshot.duration)}`);
    }
    function cancelPreview() { cancelDelay(seekTimer); seekTimer = null; preview = null; pointerId = null; paintPosition(snapshot.position); }
    function commitSeek() {
      cancelDelay(seekTimer); seekTimer = null;
      if (!preview) return;
      const selected = preview; preview = null; pointerId = null;
      if (!available() || !snapshot.canSeek || snapshot.loading || selected.blockId !== snapshot.blockId || selected.duration !== snapshot.duration) { paintPosition(snapshot.position); return; }
      const relative = Math.max(0, Math.min(snapshot.duration, selected.position));
      snapshot.position = relative; paintPosition(relative);
      run(options.onSeek, relative, 'Couldn’t seek in this block. Try again.');
    }
    function update(value) {
      if (disposed) return;
      const previous = snapshot; snapshot = normalizeSnapshot(value);
      if (preview && (preview.blockId !== snapshot.blockId || preview.duration !== snapshot.duration || !snapshot.canSeek || snapshot.loading || !available())) cancelPreview();
      panel.hidden = !available();
      if (panel.hidden) close(false);
      if (title.textContent !== snapshot.title) { title.textContent = snapshot.title; title.title = snapshot.title; window.CharliflixScrollText?.refresh?.(); }
      get('archive-mode').textContent = snapshot.loading ? 'Loading' : snapshot.mode === 'block' ? 'Block playback' : 'Rotation';
      range.max = String(snapshot.duration); range.disabled = !available() || !snapshot.canSeek || snapshot.loading;
      duration.textContent = formatTime(snapshot.duration);
      if (!preview) paintPosition(snapshot.position);
      browse.disabled = !available(); next.disabled = !available() || snapshot.loading || !snapshot.blockId || typeof options.onNext !== 'function';
      rotation.disabled = !available() || snapshot.mode !== 'block' || typeof options.onReturn !== 'function';
      if (previous.blockId !== snapshot.blockId) feedback.textContent = '';
      for (const [id, row] of rows) row.setAttribute('aria-current', String(id === snapshot.blockId));
    }
    function stopSearch() { cancelDelay(debounce); debounce = null; request?.abort(); request = null; generation++; loading = false; }
    function close(restoreFocus = true) {
      const seeking = Boolean(preview); if (seeking) cancelPreview();
      if (!dialog.open) return seeking;
      dialog.close(); stopSearch();
      if (restoreFocus) focus(available() ? opener || browse : get('play-toggle'));
      opener = null; return true;
    }
    function renderBlock(block) {
      const button = node('button', 'archive-block'); button.type = 'button'; button.dataset.archiveBlock = block.id;
      button.setAttribute('aria-current', String(block.id === snapshot.blockId));
      const labels = recordingLabels(block);
      button.setAttribute('aria-label', `Play ${block.title} from the beginning, ${labels.join(', ')}`);
      const name = node('strong', 'archive-block-title', block.title), meta = node('span', 'archive-block-meta', [...labels, 'Play from beginning'].join(' · '));
      button.append(name, meta);
      if (block.description) { const description = node('span', 'archive-block-description', block.description); description.title = block.description; button.append(description); }
      results.append(button); rows.set(block.id, button);
    }
    function refreshSearch(wait = false, keepResetBudget = false) {
      stopSearch(); cursor = null; revision = null; failed = false;
      if (!keepResetBudget) mayResetCursor = true;
      rows.clear(); results.replaceChildren(); more.hidden = true; status.textContent = 'Loading archive blocks…';
      if (wait) debounce = delay(() => { debounce = null; void loadPage(); }, 200); else void loadPage();
    }
    async function loadPage(manual = false) {
      if (!available() || !dialog.open || loading || (failed && !manual)) return;
      const current = generation, previous = cursor, controller = new Abort(); request = controller; loading = true; failed = false; more.disabled = true;
      status.textContent = 'Loading archive blocks…';
      const params = new URLSearchParams({ q: query.value.trim().slice(0, 100), limit: '40' }); if (previous) params.set('cursor', previous);
      try {
        if (typeof fetcher !== 'function') throw new Error('unavailable');
        const response = await fetcher('/api/channels/1054/blocks?' + params, { signal: controller.signal });
        if (disposed || current !== generation || !dialog.open) return;
        if (!response.ok) {
          if (response.status === 409 && mayResetCursor) {
            const error = await response.json();
            if (disposed || current !== generation || !dialog.open) return;
            if (['CURSOR_EXPIRED', 'CATALOG_CHANGED'].includes(error?.error?.code || error?.code)) { mayResetCursor = false; refreshSearch(false, true); return; }
          }
          throw new Error('unavailable');
        }
        const data = await response.json();
        if (disposed || current !== generation || !dialog.open) return;
        if (!Array.isArray(data.blocks) || data.blocks.length > 50 || (data.nextCursor !== null && (typeof data.nextCursor !== 'string' || !data.nextCursor || data.nextCursor.length > 2048)) || (typeof data.revision !== 'string' && !Number.isSafeInteger(data.revision))) throw new Error('invalid');
        if (previous && revision !== String(data.revision)) { if (mayResetCursor) { mayResetCursor = false; refreshSearch(false, true); return; } throw new Error('revision'); }
        if (previous && data.nextCursor === previous) throw new Error('cursor');
        const blocks = data.blocks.map(block => {
          if (!validId(block?.id) || !cleanText(block.title) || !finite(block.duration) || block.duration <= 0 || block.duration > 172800) throw new Error('invalid');
          return { id: block.id, title: cleanText(block.title), description: cleanText(block.description, 4000), year: Number.isInteger(block.year) && block.year >= 1900 && block.year <= 2200 ? block.year : null, duration: block.duration, ...normalizeRecordingMetadata(block) };
        });
        for (const block of blocks) if (!rows.has(block.id)) renderBlock(block);
        revision = String(data.revision); cursor = data.nextCursor; more.hidden = !cursor; more.textContent = 'Load more';
        status.textContent = rows.size ? `${rows.size}${Number.isSafeInteger(data.total) && data.total >= rows.size ? ` of ${data.total}` : ''} archive recordings` : 'No recordings match. Try another title, description, genre or year.';
      } catch (error) {
        if (!disposed && current === generation && dialog.open && error.name !== 'AbortError') { failed = true; cursor = previous; status.textContent = 'Couldn’t load archive blocks. Try again.'; more.hidden = false; more.textContent = 'Try again'; }
      } finally { if (current === generation) { loading = false; more.disabled = false; if (request === controller) request = null; } }
    }
    function open() {
      if (!available() || dialog.open) return;
      opener = document.activeElement || browse; dialog.showModal(); focus(query); refreshSearch();
    }
    listen(browse, 'click', open);
    listen(get('archive-blocks-close'), 'click', () => close());
    listen(dialog, 'cancel', event => { event.preventDefault(); event.stopPropagation(); close(); });
    listen(dialog, 'keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } });
    listen(query, 'input', () => refreshSearch(true));
    listen(more, 'click', () => { void loadPage(true); });
    listen(results, 'click', event => {
      const button = event.target.closest?.('[data-archive-block]'), id = button?.dataset?.archiveBlock;
      if (!available() || !dialog.open || !validId(id) || rows.get(id) !== button) return;
      close(); run(options.onSelectBlock, id, 'Couldn’t open this block. Try again.');
    });
    listen(next, 'click', () => { if (!next.disabled) run(options.onNext, undefined, 'Couldn’t open the next block. Try again.'); });
    listen(rotation, 'click', () => { if (!rotation.disabled) run(options.onReturn, undefined, 'Couldn’t return to rotation. Try again.'); });
    listen(range, 'pointerdown', event => { if (event.isPrimary !== false && (event.button === undefined || event.button === 0) && !range.disabled) pointerId = event.pointerId; });
    listen(range, 'input', () => {
      if (range.disabled || !available()) return;
      const value = Number(range.value); if (!Number.isFinite(value)) return;
      preview = { blockId: snapshot.blockId, duration: snapshot.duration, position: Math.max(0, Math.min(snapshot.duration, value)) }; paintPosition(preview.position);
    });
    listen(range, 'change', commitSeek);
    listen(window, 'pointerup', event => { if (pointerId === null || event.pointerId !== pointerId) return; if (preview) { cancelDelay(seekTimer); seekTimer = delay(commitSeek, 0); } pointerId = null; });
    listen(window, 'pointercancel', event => { if (event.pointerId === pointerId) cancelPreview(); });
    listen(range, 'blur', () => { if (preview) commitSeek(); });
    listen(range, 'keydown', event => { if (event.key === 'Escape' && preview) { event.preventDefault(); event.stopPropagation(); cancelPreview(); } });
    listen(window, 'blur', cancelPreview);
    listen(document, 'visibilitychange', () => { if (document.hidden) { cancelPreview(); close(false); } });
    const Observer = options.IntersectionObserver || window.IntersectionObserver;
    const observer = typeof Observer === 'function' ? new Observer(entries => { if (entries.some(entry => entry.isIntersecting) && cursor && !more.hidden && !failed) void loadPage(); }, { root: get('archive-blocks-scroll'), rootMargin: '600px 0px' }) : null;
    observer?.observe(more); update({});
    return Object.freeze({ update, close, isOpen: () => Boolean(!disposed && dialog.open), destroy() {
      if (disposed) return; close(false); cancelPreview(); stopSearch(); disposed = true; panel.hidden = true; observer?.disconnect(); for (const remove of listeners) remove(); rows.clear();
    } });
  }
  if (typeof module === 'object' && module.exports) module.exports = { create, formatTime, normalizeSnapshot };
  else window.CharliflixArchiveUI = Object.freeze({ create });
})();
