(function () {
  'use strict';
  function create({ document, sync } = {}) {
    const get = id => document?.getElementById(id);
    const section = get('settings-profile-section'), dialog = get('profile-import-dialog');
    if (!section || !dialog || !sync) return Object.freeze({ setHosted() {}, isOpen: () => false, close: () => false, destroy() {} });
    const listeners = [];
    let hosted = false, busy = false, disposed = false, opener = null, importFailed = false;
    const on = (node, type, callback) => { node?.addEventListener(type, callback); listeners.push(() => node?.removeEventListener(type, callback)); };
    const focus = node => { if (node?.isConnected !== false) node?.focus?.({ preventScroll: true }); };
    function hideImport() {
      if (!dialog.open) return;
      dialog.close();
      focus(opener); opener = null;
    }
    function paint() {
      if (disposed) return;
      const state = sync.getState(), cloud = state.mode === 'profile';
      section.hidden = !hosted;
      get('settings-profile-disclosure').hidden = !cloud;
      get('settings-profile-retry').hidden = !hosted || !['error','offline'].includes(state.status) && state.mode !== 'error';
      get('settings-profile-retry').disabled = busy;
      get('settings-profile-import').hidden = !hosted || !cloud || !state.importAvailable;
      get('settings-profile-import').disabled = busy;
      get('settings-see-stats').disabled = hosted && !state.ready;
      const connecting = hosted && state.blocked && !state.requiresImport;
      get('profile-connection').hidden = !connecting;
      get('profile-connection-title').textContent = state.mode === 'error' ? 'Couldn’t load your profile.' : state.mode === 'expired' ? 'Sign in to your profile.' : 'Loading your profile…';
      get('profile-connection-detail').textContent = state.message || 'Your saved channels and history will appear when your profile is ready.';
      get('profile-connection-retry').hidden = !connecting || state.status === 'loading' || state.mode === 'expired';
      get('profile-connection-retry').disabled = busy;
      if (!hosted || state.mode === 'local') {
        get('settings-profile-status').textContent = hosted ? 'Using the shared viewing password' : '';
        get('settings-profile-detail').textContent = hosted ? 'Sign in with a personal access password to sync favorites, watched history and stats across devices. Shared access keeps saved data on this device.' : '';
      } else {
        const name = state.profile?.label;
        const status = state.requiresImport ? 'Choose whether to import your saved data.' : state.blocked ? 'Your profile is not ready.' : state.status === 'offline' ? 'Offline · changes are waiting to sync.' : state.status === 'pending' ? 'Saving your changes…' : state.status === 'synced' ? 'Synced across your devices' : 'Loading your profile…';
        get('settings-profile-status').textContent = name ? `${name} · ${status}` : status;
        get('settings-profile-detail').textContent = state.message || (cloud ? 'Your profile stays with you when its password is replaced. Updates keep your saved data.' : 'Retry loading your profile before watching.');
      }
      get('settings-stats-detail').textContent = cloud ? 'See your most watched channels and shows, viewing time and other details saved with your profile.' : 'See your most watched channels and shows, viewing time and other details saved on this device.';
      get('settings-history-detail').textContent = cloud ? 'Watched episodes follow your profile across signed-in devices and remain saved through app updates and password replacement.' : 'Your watched history stays on this device when you update Charliflix. Uninstalling or clearing app data removes it.';
      get('settings-history-clear-detail').textContent = cloud ? 'Remove all watched episode marks from your profile across signed-in devices?' : 'Remove all watched episode marks from this device?';
      get('profile-import-confirm').disabled = busy;
      get('profile-import-skip').disabled = busy;
      if (hosted && state.requiresImport && !dialog.open) showImport();
      if ((!hosted || !cloud || !state.requiresImport && (!importFailed || !state.importAvailable)) && !busy) hideImport();
    }
    function showImport() {
      if (disposed || busy || dialog.open || !sync.getState().importAvailable) return;
      opener = document.activeElement;
      importFailed = false;
      const name = sync.getState().profile?.label;
      get('profile-import-detail').textContent = `This browser has saved viewing data. ${name ? `Import it into ${name}’s profile,` : 'Import it into your profile,'} or start with a fresh profile.`;
      get('profile-import-status').textContent = '';
      dialog.showModal(); focus(get('profile-import-skip'));
    }
    async function chooseImport(importing) {
      if (busy || disposed) return;
      busy = true; paint();
      get('profile-import-status').textContent = importing ? 'Importing your saved data…' : '';
      try {
        const result = await (importing ? sync.importLocal() : sync.skipImport());
        if (result?.ok === false) throw new Error('unavailable');
        const state = sync.getState();
        if (state.requiresImport || importing && state.importAvailable) {
          importFailed = true;
          get('profile-import-status').textContent = state.message || 'Couldn’t finish that choice. Your original saved data has been kept. Try again.';
        } else if (!disposed) { importFailed = false; get('profile-import-status').textContent = ''; hideImport(); }
      } catch {
        importFailed = true;
        if (!disposed) get('profile-import-status').textContent = 'Couldn’t finish that choice. Your original saved data has been kept. Try again.';
      } finally { busy = false; paint(); }
    }
    const retry = async () => {
      if (busy) return;
      busy = true; paint();
      try { await sync.retry(); } catch { /* The controller supplies a safe status. */ }
      finally { busy = false; paint(); }
    };
    on(get('settings-profile-retry'), 'click', retry);
    on(get('profile-connection-retry'), 'click', retry);
    on(get('settings-profile-import'), 'click', showImport);
    on(get('profile-import-confirm'), 'click', () => { void chooseImport(true); });
    on(get('profile-import-skip'), 'click', () => { void chooseImport(false); });
    on(dialog, 'cancel', event => { event.preventDefault(); event.stopPropagation(); if (!busy) void chooseImport(false); });
    on(dialog, 'keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) void chooseImport(false); } });
    const unsubscribe = sync.subscribe(paint);
    paint();
    return Object.freeze({ setHosted(value) { hosted = value === true; paint(); }, isOpen: () => Boolean(dialog.open), close() { if (!dialog.open) return false; if (!busy) void chooseImport(false); return true; }, destroy() { if (disposed) return; disposed = true; hideImport(); unsubscribe?.(); for (const remove of listeners) remove(); } });
  }
  if (typeof module === 'object' && module.exports) module.exports = { create };
  else window.CharliflixProfileUI = create({ document, sync: window.CharliflixProfileSync });
})();
