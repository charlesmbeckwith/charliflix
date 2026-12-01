(function () {
  'use strict';
  function create(options = {}) {
    const document = options.document;
    const window = options.window;
    const get = id => document.getElementById(id);
    const row = document.querySelector('.player-controls');
    if (!row || !get('player-more-menu')) return null;
    const more = get('player-more'), moreMenu = get('player-more-menu'), items = get('player-more-items');
    const volumeOpen = get('volume-open'), volumeMenu = get('volume-popover'), volume = get('volume-inline');
    const video = get('video');
    const movable = [get('picture-in-picture'), get('fit-screen'), get('theater'), document.querySelector('.feed-control')].filter(Boolean);
    const homes = new Map([...movable, volume].map(element => {
      const marker = document.createComment('control-home'); element.before(marker); return [element, marker];
    }));
    let frame = null, opener = null, pendingFocus = null, disposed = false;
    const shown = element => !element.hidden && window.getComputedStyle(element).display !== 'none';
    const visible = element => element?.isConnected && shown(element) && element.getClientRects().length > 0;
    const restore = element => homes.get(element).after(element);
    function close(restoreFocus = true) {
      const active = volumeMenu.open ? volumeMenu : moreMenu.open ? moreMenu : null;
      if (!active) return false;
      active.close(); more.setAttribute('aria-expanded', 'false'); volumeOpen.setAttribute('aria-expanded', 'false');
      if (restoreFocus && opener?.isConnected && shown(opener)) opener.focus({ preventScroll: true });
      opener = null;
      return true;
    }
    function place(dialog, anchor) {
      const bounds = anchor.getBoundingClientRect(), box = dialog.getBoundingClientRect();
      dialog.style.left = `${Math.max(8, Math.min(window.innerWidth - box.width - 8, bounds.right - box.width))}px`;
      dialog.style.top = `${Math.max(8, Math.min(window.innerHeight - box.height - 8, bounds.top - box.height - 8))}px`;
    }
    function open(dialog, anchor) {
      if (dialog.open) { close(); return; }
      close(false); opener = anchor; dialog.showModal();
      anchor.setAttribute('aria-expanded', 'true'); place(dialog, anchor);
      const focusable = dialog.querySelector('button:not([data-close-player-popup]):not(:disabled)') || dialog.querySelector('select:not(:disabled),input:not(:disabled)');
      (focusable || dialog.querySelector('button'))?.focus();
    }
    function fits() {
      const left = document.querySelector('.controls-left'), right = document.querySelector('.controls-right');
      const css = window.getComputedStyle(row);
      const available = row.clientWidth - (parseFloat(css.paddingLeft) || 0) - (parseFloat(css.paddingRight) || 0);
      const required = left.getBoundingClientRect().width + right.getBoundingClientRect().width + (parseFloat(css.columnGap) || 0);
      return required <= available + 0.5;
    }
    function move(element) {
      if (!element || !shown(element)) return;
      items.append(element); element.dataset.inMore = 'true'; more.hidden = false;
    }
    function layout() {
      if (disposed || !row.getClientRects().length) return;
      const previousFocus = pendingFocus || document.activeElement;
      pendingFocus = null;
      const affectedFocus = row.contains(previousFocus) || moreMenu.contains(previousFocus) || volumeMenu.contains(previousFocus);
      const previousPopup = volumeMenu.open ? volumeMenu : moreMenu.open ? moreMenu : null;
      close(false);
      for (const element of movable) { restore(element); delete element.dataset.inMore; }
      restore(volume); volumeOpen.hidden = true; more.hidden = true;
      const feed = movable.find(element => element.classList.contains('feed-control'));
      if (feed) feed.hidden = !window.CharliflixSettings?.isAdvancedEnabled?.();
      // The manual feed selector uses the menu on phones, leaving seek controls in place.
      if (feed && shown(feed) && (window.innerWidth <= 780 || !fits())) move(feed);
      if (!fits()) { move(get('picture-in-picture')); move(get('fit-screen')); }
      if (!fits()) move(get('theater'));
      if (!fits()) { get('volume-popover-body').append(volume); volumeOpen.hidden = false; }
      row.dataset.compactVolume = String(!volumeOpen.hidden);
      updateVolume();
      if (affectedFocus) {
        const target = visible(previousFocus) ? previousFocus : volumeMenu.contains(previousFocus) && visible(volumeOpen) ? volumeOpen : items.contains(previousFocus) && visible(more) ? more : previousPopup === volumeMenu && visible(volumeOpen) ? volumeOpen : visible(more) ? more : get('play-toggle');
        if (visible(target) && document.activeElement !== target) target.focus({ preventScroll: true });
      }
    }
    function schedule() {
      if (disposed || frame !== null) return;
      frame = window.requestAnimationFrame(() => { frame = null; layout(); });
    }
    function updateVolume() {
      const silent = video.muted || video.volume === 0;
      volumeOpen.dataset.muted = String(silent);
      volumeOpen.setAttribute('aria-label', silent ? 'Volume: muted' : `Volume: ${Math.round(video.volume * 100)}%`);
      get('compact-volume-wave').setAttribute('d', silent ? 'M17 9l5 6m0-6-5 6' : 'M17 8c3 2 3 6 0 8m3-11c5 4 5 10 0 14');
    }
    more.addEventListener('click', () => open(moreMenu, more));
    volumeOpen.addEventListener('click', () => open(volumeMenu, volumeOpen));
    for (const dialog of [moreMenu, volumeMenu]) {
      dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
      dialog.addEventListener('click', event => {
        if (event.target.closest('[data-close-player-popup]')) { close(); return; }
        if (event.target === dialog) {
          const box = dialog.getBoundingClientRect();
          if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
        }
      });
    }
    items.addEventListener('click', event => { const action = event.target.closest('.view-button'); if (action) { close(false); pendingFocus = action; schedule(); } });
    video.addEventListener('volumechange', updateVolume);
    window.addEventListener('resize', schedule);
    document.addEventListener('fullscreenchange', schedule);
    const visibilityChanged = () => { if (document.hidden) close(false); };
    document.addEventListener('visibilitychange', visibilityChanged);
    const resize = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(schedule) : null;
    resize?.observe(row);
    const mutation = typeof window.MutationObserver === 'function' ? new window.MutationObserver(schedule) : null;
    const pip = get('picture-in-picture');
    if (pip) mutation?.observe(pip, { attributes: true, attributeFilter: ['hidden'] });
    const previousAdvancedCallback = window.charliflixAdvancedSettingsChanged;
    window.charliflixAdvancedSettingsChanged = () => { previousAdvancedCallback?.(); schedule(); };
    layout(); document.fonts?.ready?.then(schedule);
    return Object.freeze({ close, isOpen: () => moreMenu.open || volumeMenu.open, refresh: schedule,
      destroy() { disposed = true; close(false); resize?.disconnect(); mutation?.disconnect(); window.removeEventListener('resize', schedule); video.removeEventListener('volumechange', updateVolume); document.removeEventListener('fullscreenchange', schedule); document.removeEventListener('visibilitychange', visibilityChanged); if (frame !== null) window.cancelAnimationFrame(frame); }
    });
  }
  if (typeof module === 'object' && module.exports) module.exports = { create };
  else window.CharliflixPlayerControls = create({ document, window });
})();
