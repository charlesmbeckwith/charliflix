(function () {
  'use strict';
  const stable = value => typeof value === 'string' && value.length <= 64 && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(value);
  function create({ document } = {}) {
    const get = id => document?.getElementById(id);
    const dialog = get('whats-new-dialog'), content = get('whats-new-content');
    let version = null, releases = [], opener = null, ready = false;
    function node(tag, className, text) {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined) element.textContent = text;
      return element;
    }
    function paint() {
      const versionText = ready ? 'Version information is unavailable.' : 'Loading version…';
      if (get('settings-app-version')) get('settings-app-version').textContent = version ? `Charliflix v${version}` : versionText;
      if (get('whats-new-version')) get('whats-new-version').textContent = version ? `You’re using v${version}` : versionText;
      if (get('app-version') && version) get('app-version').setAttribute('aria-label', `What’s new in Charliflix v${version}`);
      if (!content) return;
      content.replaceChildren();
      for (const release of releases) {
        const section = node('section', 'release-notes-entry');
        const heading = node('h3', 'release-notes-heading', `v${release.version}`);
        if (release.version === version) heading.append(node('span', 'release-notes-current', 'Current version'));
        section.append(heading, node('p', 'release-notes-title', release.title));
        const list = node('ul');
        for (const feature of release.features) list.append(node('li', '', feature));
        section.append(list); content.append(section);
      }
      if (!releases.length) content.append(node('p', 'release-notes-empty', !ready ? 'Loading release highlights…' : version ? 'Release highlights aren’t available for this version yet.' : 'Couldn’t load release information. Close this view and refresh Charliflix to try again.'));
    }
    function setMetadata(data) {
      ready = true;
      version = stable(data?.version) ? data.version : null;
      // Render only bounded plain text. Older servers can omit release notes.
      const seen = new Set();
      releases = version && Array.isArray(data?.releaseNotes) ? data.releaseNotes.slice(0, 8).flatMap(release => {
        if (!stable(release?.version) || seen.has(release.version) || typeof release.title !== 'string' || !Array.isArray(release.features)) return [];
        const compare = release.version.split('.').map(BigInt), current = version.split('.').map(BigInt);
        for (let i = 0; i < 3; i++) { if (compare[i] > current[i]) return []; if (compare[i] < current[i]) break; }
        const features = release.features.filter(text => typeof text === 'string' && text.trim()).slice(0, 8).map(text => text.slice(0, 600));
        if (!features.length) return [];
        seen.add(release.version);
        return [{ version: release.version, title: release.title.slice(0, 120), features }];
      }) : [];
      paint();
    }
    function close() {
      if (!dialog?.open) return false;
      dialog.close();
      if (opener?.isConnected !== false) opener?.focus?.({ preventScroll: true });
      opener = null; return true;
    }
    function open(source) {
      if (!dialog || dialog.open) return false;
      opener = source?.focus ? source : document.activeElement;
      dialog.showModal();
      if (content) content.scrollTop = 0;
      get('close-whats-new')?.focus({ preventScroll: true });
      return true;
    }
    for (const id of ['app-version', 'settings-whats-new']) get(id)?.addEventListener('click', () => open(get(id)));
    get('close-whats-new')?.addEventListener('click', close);
    dialog?.addEventListener('cancel', event => { event.preventDefault(); event.stopPropagation(); close(); });
    dialog?.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
      // Native controller navigation otherwise consumes arrows on Close, the
      // only button in this dialog. Keep all release notes reachable with a D-pad.
      if (!content || event.altKey || event.ctrlKey || event.metaKey) return;
      let next;
      if (event.key === 'ArrowDown') next = content.scrollTop + 64;
      else if (event.key === 'ArrowUp') next = content.scrollTop - 64;
      else if (event.key === 'PageDown') next = content.scrollTop + content.clientHeight * .8;
      else if (event.key === 'PageUp') next = content.scrollTop - content.clientHeight * .8;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = content.scrollHeight;
      else return;
      event.preventDefault(); event.stopPropagation(); content.scrollTop = next;
    });
    paint();
    return Object.freeze({ open, close, isOpen: () => Boolean(dialog?.open), setMetadata });
  }
  if (typeof module === 'object' && module.exports) module.exports = { create };
  else window.CharliflixReleaseNotes = create({ document });
})();
