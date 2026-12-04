(function () {
  'use strict';
  // Anchor a drag at its existing value while keeping both endpoints reachable.
  function volumeValueFromDrag(startValue, startX, clientX, left, right, min = 0, max = 100) {
    const value = Math.max(min, Math.min(max, startValue));
    if (clientX === startX) return value;
    const result = clientX < startX
      ? value - (startX - clientX) / Math.max(1, startX - left) * (value - min)
      : value + (clientX - startX) / Math.max(1, right - startX) * (max - value);
    return Math.max(min, Math.min(max, result));
  }
  function create(options = {}) {
    const document = options.document;
    const window = options.window;
    const get = id => document.getElementById(id);
    const row = document.querySelector('.player-controls');
    if (!row || !get('player-more-menu')) return null;
    const more = get('player-more'), moreMenu = get('player-more-menu'), items = get('player-more-items');
    const volumeOpen = get('volume-open'), volumeMenu = get('volume-popover'), volume = get('volume-inline');
    const video = get('video'), range = get('volume');
    const movable = [get('picture-in-picture'), get('archive-controls-toggle'), get('fit-screen'), get('theater'), document.querySelector('.feed-control')].filter(Boolean);
    const homes = new Map([...movable, volume].map(element => {
      const marker = document.createComment('control-home'); element.before(marker); return [element, marker];
    }));
    let frame = null, opener = null, pendingFocus = null, disposed = false;
    let volumeAdjustment = null, volumePlaceholder = null, volumeReturnTimer = null, suppressRangeClickUntil = 0;
    const volumeListeners = [];
    const listenVolume = (target, type, handler, settings) => { target?.addEventListener(type, handler, settings); volumeListeners.push(() => target?.removeEventListener(type, handler, settings)); };
    const setTimer = (callback, delay) => window.setTimeout(callback, delay), clearTimer = value => window.clearTimeout(value);
    const shown = element => !element.hidden && window.getComputedStyle(element).display !== 'none';
    const visible = element => element?.isConnected && shown(element) && element.getClientRects().length > 0;
    const restore = element => homes.get(element).after(element);
    function resetVolumePill() {
      clearTimer(volumeReturnTimer); volumeReturnTimer = null;
      volume.classList.remove('volume-liquid', 'volume-adjusting', 'volume-pill-returning');
      delete volume.dataset.volumeInput;
      volumeMenu.classList.remove('volume-liquid-active');
      volumePlaceholder?.remove(); volumePlaceholder = null;
      for (const name of ['from-left', 'from-top', 'from-width', 'from-height', 'left', 'top', 'width']) volume.style.removeProperty(`--volume-pill-${name}`);
    }
    function collapseVolume(immediate = false) {
      const adjustment = volumeAdjustment;
      volumeAdjustment = null;
      if (adjustment?.pointerId !== undefined) {
        try { if (range.hasPointerCapture?.(adjustment.pointerId)) range.releasePointerCapture(adjustment.pointerId); } catch {}
      }
      if (!volumePlaceholder) return Boolean(adjustment);
      volume.classList.remove('volume-adjusting');
      if (immediate) resetVolumePill();
      else { volume.classList.add('volume-pill-returning'); clearTimer(volumeReturnTimer); volumeReturnTimer = setTimer(resetVolumePill, 210); }
      return true;
    }
    function expandVolume(kind, event) {
      if (disposed || !range || (volumeAdjustment?.kind === kind && kind === 'keyboard')) return volumeAdjustment;
      collapseVolume(true);
      const bounds = volume.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return null;
      const width = Math.min(420, Math.max(0, window.innerWidth - 16));
      const left = Math.max(8, Math.min(window.innerWidth - width - 8, bounds.left + bounds.width / 2 - width / 2));
      const top = Math.max(8, Math.min(window.innerHeight - 64, bounds.top + bounds.height / 2 - 28));
      const placeholder = document.createElement('span'); placeholder.className = 'volume-placeholder'; placeholder.setAttribute('aria-hidden', 'true');
      placeholder.style.width = `${bounds.width}px`; placeholder.style.height = `${bounds.height}px`; volume.before(placeholder); volumePlaceholder = placeholder;
      for (const [name, value] of Object.entries({ 'from-left': bounds.left, 'from-top': bounds.top, 'from-width': bounds.width, 'from-height': bounds.height, left, top, width })) volume.style.setProperty(`--volume-pill-${name}`, `${value}px`);
      volume.classList.add('volume-liquid'); volumeMenu.classList.toggle('volume-liquid-active', volumeMenu.open);
      volume.dataset.volumeInput = kind;
      volume.getBoundingClientRect(); // Start the morph from the compact control's geometry.
      volume.classList.add('volume-adjusting');
      const startX = Number(event?.clientX) || 0;
      volumeAdjustment = { kind, pointerId: event?.pointerId, startX, startValue: Number(range.value), changed: false,
        left: Math.max(8, Math.min(left + 71, startX - 12)), right: Math.min(window.innerWidth - 8, Math.max(left + width - 67, startX + 12)) };
      return volumeAdjustment;
    }
    function close(restoreFocus = true) {
      const adjusted = collapseVolume(true);
      const active = volumeMenu.open ? volumeMenu : moreMenu.open ? moreMenu : null;
      if (!active) return adjusted;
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
      collapseVolume(true);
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
      if (!fits()) { move(get('picture-in-picture')); move(get('archive-controls-toggle')); move(get('fit-screen')); }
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
      volume.style.setProperty('--volume-level', `${Math.max(0, Math.min(100, Number(range.value) || 0))}%`);
    }
    const dragMove = event => {
      const adjustment = volumeAdjustment;
      if (adjustment?.kind !== 'pointer' || event.pointerId !== adjustment.pointerId) return;
      event.preventDefault();
      const min = Number(range.min) || 0, max = Number(range.max) || 100;
      const step = Number(range.step) > 0 ? Number(range.step) : 1;
      const value = Math.max(min, Math.min(max, Math.round((volumeValueFromDrag(adjustment.startValue, adjustment.startX, event.clientX, adjustment.left, adjustment.right, min, max) - min) / step) * step + min));
      if (Number(range.value) === value) return;
      range.value = String(value); adjustment.changed = true;
      range.dispatchEvent(new window.Event('input', { bubbles: true }));
      updateVolume();
    };
    const dragEnd = event => {
      if (volumeAdjustment?.kind !== 'pointer' || event.pointerId !== volumeAdjustment.pointerId) return;
      const changed = volumeAdjustment.changed;
      suppressRangeClickUntil = Date.now() + 1000;
      collapseVolume();
      if (changed && event.type !== 'pointercancel') range.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    listenVolume(range, 'pointerdown', event => {
      if (event.isPrimary === false || (event.button !== undefined && event.button !== 0) || volumeAdjustment?.kind === 'pointer') return;
      event.preventDefault();
      if (!expandVolume('pointer', event)) return;
      suppressRangeClickUntil = Date.now() + 1000;
      range.focus({ preventScroll: true });
      try { range.setPointerCapture(event.pointerId); } catch { /* Window listeners retain dragging on older WebViews. */ }
    }, { passive: false });
    listenVolume(range, 'pointermove', dragMove, { passive: false });
    listenVolume(window, 'pointermove', dragMove, { passive: false });
    for (const type of ['pointerup', 'pointercancel']) { listenVolume(range, type, dragEnd); listenVolume(window, type, dragEnd); }
    listenVolume(range, 'lostpointercapture', event => { if (volumeAdjustment?.pointerId === event.pointerId) collapseVolume(); });
    listenVolume(range, 'click', event => { if (Date.now() < suppressRangeClickUntil) { event.preventDefault(); event.stopPropagation(); } }, true);
    const adjustmentKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
    listenVolume(range, 'keydown', event => {
      if (adjustmentKeys.has(event.key)) expandVolume('keyboard');
      else if (event.key === 'Escape' && volumeAdjustment) { event.preventDefault(); event.stopPropagation(); collapseVolume(); }
    });
    listenVolume(range, 'keyup', event => { if (adjustmentKeys.has(event.key) && volumeAdjustment?.kind === 'keyboard') collapseVolume(); });
    listenVolume(range, 'blur', () => collapseVolume(true));
    listenVolume(range, 'input', updateVolume);
    listenVolume(window, 'blur', () => collapseVolume(true));
    for (const type of ['enterpictureinpicture', 'webkitpresentationmodechanged']) listenVolume(video, type, () => collapseVolume(true));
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
    const resized = () => { collapseVolume(true); schedule(); };
    window.addEventListener('resize', resized);
    document.addEventListener('fullscreenchange', schedule);
    const visibilityChanged = () => { if (document.hidden) close(false); };
    document.addEventListener('visibilitychange', visibilityChanged);
    const resize = typeof window.ResizeObserver === 'function' ? new window.ResizeObserver(schedule) : null;
    resize?.observe(row);
    const mutation = typeof window.MutationObserver === 'function' ? new window.MutationObserver(schedule) : null;
    const pip = get('picture-in-picture');
    if (pip) mutation?.observe(pip, { attributes: true, attributeFilter: ['hidden'] });
    const presentation = typeof window.MutationObserver === 'function' ? new window.MutationObserver(() => { if (document.body.classList.contains('picture-in-picture') || document.body.classList.contains('web-picture-in-picture')) collapseVolume(true); }) : null;
    presentation?.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const previousAdvancedCallback = window.charliflixAdvancedSettingsChanged;
    window.charliflixAdvancedSettingsChanged = () => { previousAdvancedCallback?.(); schedule(); };
    layout(); document.fonts?.ready?.then(schedule);
    return Object.freeze({ close, isOpen: () => moreMenu.open || volumeMenu.open, refresh: schedule, collapseVolume, isVolumeAdjusting: () => Boolean(volumeAdjustment),
      destroy() { disposed = true; close(false); for (const remove of volumeListeners) remove(); resize?.disconnect(); mutation?.disconnect(); presentation?.disconnect(); window.removeEventListener('resize', resized); video.removeEventListener('volumechange', updateVolume); document.removeEventListener('fullscreenchange', schedule); document.removeEventListener('visibilitychange', visibilityChanged); if (frame !== null) window.cancelAnimationFrame(frame); }
    });
  }
  if (typeof module === 'object' && module.exports) module.exports = { create, volumeValueFromDrag };
  else window.CharliflixPlayerControls = create({ document, window });
})();
