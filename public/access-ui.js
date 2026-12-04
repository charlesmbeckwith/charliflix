(function () {
  'use strict';

  const validId = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
  const cleanLabel = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) : '';
  function formatDate(value) {
    if (value === null || value === undefined || value === '') return '';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
  }

  function create(options = {}) {
    const document = options.document, window = options.window || globalThis;
    const get = id => document?.getElementById(id), section = get('settings-access-section'), dialog = get('access-dialog');
    if (!section || !dialog) return Object.freeze({ setHosted() {}, open: () => false, close: () => false, isOpen: () => false, destroy() {} });
    const fetcher = options.fetch || window.fetch?.bind(window), Abort = options.AbortController || window.AbortController || globalThis.AbortController;
    const manage = get('settings-manage-access'), label = get('access-label'), generate = get('access-generate');
    const created = get('access-created'), value = get('access-created-value'), copy = get('access-copy');
    const list = get('access-passwords'), listStatus = get('access-list-status'), status = get('access-status');
    const confirm = get('access-revoke-confirm'), confirmName = get('access-revoke-name'), yes = get('access-revoke-yes'), no = get('access-revoke-no');
    const listeners = [], rows = new Map();
    let disposed = false, hosted = false, allowed = false, sessionKnown = false, opener = null, selected = null, selectedButton = null;
    let capabilityRequest = null, listRequest = null, capabilityGeneration = 0, generation = 0, mutation = false, loading = false, uncertain = false, records = [];
    const listen = (target, type, handler) => { target?.addEventListener(type, handler); listeners.push(() => target?.removeEventListener(type, handler)); };
    const node = (tag, className, text) => { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; };
    const available = () => !disposed && hosted && allowed;
    const focus = element => { if (element?.isConnected !== false && !element?.disabled && !element?.hidden) element?.focus?.({ preventScroll: true }); };
    const requestOptions = extra => ({ credentials: 'same-origin', cache: 'no-store', ...extra });
    function clearCreated() { value.value = ''; created.hidden = true; copy.disabled = false; }
    function paintBusy() {
      label.disabled = mutation; generate.disabled = mutation || loading || uncertain; yes.disabled = mutation || uncertain; no.disabled = mutation;
      get('access-refresh').disabled = mutation || loading;
      for (const button of rows.values()) button.disabled = mutation || loading || uncertain;
      generate.textContent = mutation ? 'Please wait…' : 'Generate password';
    }
    function cancelConfirmation(restore = true) {
      const button = selectedButton;
      selected = null; selectedButton = null; confirm.hidden = true; confirmName.textContent = '';
      if (restore) focus(button);
    }
    function stopList() { generation++; listRequest?.abort(); listRequest = null; loading = false; }
    function close(restoreFocus = true) {
      clearCreated(); cancelConfirmation(false); stopList(); status.textContent = ''; label.value = '';
      if (!dialog.open) return false;
      dialog.close();
      if (restoreFocus && available()) focus(opener || manage);
      opener = null; return true;
    }
    function deny() {
      allowed = false; section.hidden = true; close(false); records = []; rows.clear(); list.replaceChildren();
    }
    async function probe() {
      if (!hosted || disposed || capabilityRequest) return;
      const current = ++capabilityGeneration, controller = new Abort(); capabilityRequest = controller;
      try {
        const response = await fetcher('/api/access/session', requestOptions({ signal: controller.signal, headers: { Accept: 'application/json' } }));
        const data = response.ok ? await response.json() : null;
        if (disposed || !hosted || current !== capabilityGeneration) return;
        sessionKnown = Boolean(response.ok);
        allowed = data?.role === 'owner' && data?.canManageAccess === true;
        section.hidden = !allowed;
        if (!allowed) close(false);
      } catch {
        if (!disposed && current === capabilityGeneration) { sessionKnown = false; deny(); }
      } finally { if (capabilityRequest === controller) capabilityRequest = null; }
    }
    function setHosted(enabled) {
      if (disposed) return;
      hosted = enabled === true;
      if (!hosted) {
        capabilityGeneration++; capabilityRequest?.abort(); capabilityRequest = null; sessionKnown = false; deny(); return;
      }
      if (!sessionKnown) void probe();
    }
    function render() {
      list.replaceChildren(); rows.clear();
      const active = records.filter(record => !record.revokedAt);
      listStatus.textContent = active.length ? `${active.length} active guest ${active.length === 1 ? 'password' : 'passwords'}` : 'No guest passwords yet. Generate one above to share your player.';
      for (const record of active) {
        const row = node('li', 'access-password'), details = node('div', 'access-password-details');
        const name = node('strong', 'access-password-name', record.label);
        const createdDate = formatDate(record.createdAt), usedDate = formatDate(record.lastUsedAt);
        const meta = node('span', 'access-password-meta', [createdDate ? `Created ${createdDate}` : '', usedDate ? `Last sign-in ${usedDate}` : 'Not used yet'].filter(Boolean).join(' · '));
        details.append(name, meta);
        const revoke = node('button', 'access-revoke', 'Revoke'); revoke.type = 'button'; revoke.dataset.accessRevoke = record.id;
        revoke.setAttribute('aria-label', `Revoke access for ${record.label}`); rows.set(record.id, revoke);
        row.append(details, revoke); list.append(row);
      }
      paintBusy();
    }
    async function load() {
      if (!available() || !dialog.open || mutation) return;
      stopList(); const current = generation, controller = new Abort(); listRequest = controller; loading = true;
      listStatus.textContent = 'Loading guest passwords…'; status.textContent = ''; paintBusy();
      try {
        const response = await fetcher('/api/access/passwords', requestOptions({ signal: controller.signal, headers: { Accept: 'application/json' } }));
        if (disposed || current !== generation || !dialog.open || !available()) return;
        if (response.status === 401 || response.status === 403) { deny(); return; }
        if (!response.ok) throw new Error('unavailable');
        const data = await response.json();
        if (disposed || current !== generation || !dialog.open || !available()) return;
        if (!Array.isArray(data.passwords) || data.passwords.length > 1000) throw new Error('invalid');
        const ids = new Set();
        records = data.passwords.map(record => {
          if (!validId(record?.id) || ids.has(record.id) || !cleanLabel(record.label)) throw new Error('invalid');
          ids.add(record.id); return { id: record.id, label: cleanLabel(record.label), createdAt: record.createdAt, lastUsedAt: record.lastUsedAt, revokedAt: record.revokedAt };
        });
        uncertain = false; cancelConfirmation(false); render();
      } catch (error) {
        if (!disposed && current === generation && dialog.open && error.name !== 'AbortError') {
          records = []; list.replaceChildren(); rows.clear(); listStatus.textContent = 'Couldn’t load guest passwords. Use Refresh to try again.';
        }
      } finally { if (current === generation) { loading = false; paintBusy(); if (listRequest === controller) listRequest = null; } }
    }
    function open() {
      if (!available() || dialog.open) return false;
      opener = document.activeElement || manage; clearCreated(); cancelConfirmation(false); label.value = ''; status.textContent = '';
      dialog.showModal(); focus(label); paintBusy(); if (!mutation) void load();
      return true;
    }
    async function createPassword() {
      if (!available() || !dialog.open || mutation || loading || uncertain) return;
      const name = cleanLabel(label.value);
      if (!name) { status.textContent = 'Enter a name so you can recognize this password later.'; focus(label); return; }
      label.value = name; clearCreated(); cancelConfirmation(false); mutation = true; const current = generation;
      status.textContent = 'Generating a guest password…'; paintBusy();
      try {
        const response = await fetcher('/api/access/passwords', requestOptions({ method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ label: name }) }));
        if (response.status === 401 || response.status === 403) { if (available()) deny(); return; }
        if (!response.ok) throw new Error('unavailable');
        const data = await response.json();
        if (disposed || !dialog.open || !available() || current !== generation) return;
        if (!validId(data.password?.id) || !cleanLabel(data.password?.label) || typeof data.value !== 'string' || !/^cf_[a-f0-9]{24}_[A-Za-z0-9_-]{43}$/.test(data.value)) throw new Error('invalid');
        const record = { id: data.password.id, label: cleanLabel(data.password.label), createdAt: data.password.createdAt, lastUsedAt: data.password.lastUsedAt, revokedAt: data.password.revokedAt };
        records = [record, ...records.filter(item => item.id !== record.id)]; render();
        get('access-created-name').textContent = `Password for ${record.label}`; value.value = data.value; created.hidden = false;
        label.value = ''; status.textContent = 'Password created. Copy it now and share it with this person.'; focus(copy);
      } catch {
        if (!disposed && dialog.open && available() && current === generation) { uncertain = true; status.textContent = 'Couldn’t confirm whether the password was created. Refresh the list before trying again; you can revoke any password you don’t need.'; }
      } finally {
        mutation = false; if (!disposed) { paintBusy(); if (dialog.open && available() && current !== generation) void load(); }
      }
    }
    async function copyPassword() {
      if (!available() || !dialog.open || created.hidden || !value.value) return;
      const current = generation, password = value.value; copy.disabled = true;
      try {
        const clipboard = options.clipboard || window.navigator?.clipboard;
        if (typeof clipboard?.writeText !== 'function') throw new Error('unavailable');
        await clipboard.writeText(password);
        if (!disposed && dialog.open && current === generation && value.value === password) status.textContent = 'Password copied. Share it privately with this person.';
      } catch {
        if (!disposed && dialog.open && current === generation && value.value === password) { focus(value); value.select?.(); status.textContent = 'Select and copy the password above.'; }
      } finally { if (!disposed && current === generation) copy.disabled = false; }
    }
    async function revokePassword() {
      if (!available() || !dialog.open || mutation || uncertain || !validId(selected)) return;
      const id = selected, current = generation, record = records.find(item => item.id === id && !item.revokedAt);
      if (!record) return;
      mutation = true; clearCreated(); status.textContent = 'Revoking access…'; paintBusy();
      try {
        const response = await fetcher('/api/access/passwords/' + id, requestOptions({ method: 'DELETE', headers: { Accept: 'application/json' } }));
        if (response.status === 401 || response.status === 403) { if (available()) deny(); return; }
        if (!response.ok) throw new Error('unavailable');
        if (disposed || !dialog.open || !available() || current !== generation) return;
        records = records.filter(item => item.id !== id); cancelConfirmation(false); render();
        status.textContent = `Access revoked for ${record.label}. Their sessions will end on the next access check.`; focus(get('access-refresh'));
      } catch {
        if (!disposed && dialog.open && available() && current === generation) { uncertain = true; status.textContent = 'Couldn’t confirm that access was revoked. Refresh the list to check before trying again.'; }
      } finally {
        mutation = false; if (!disposed) { paintBusy(); if (dialog.open && available() && current !== generation) void load(); }
      }
    }
    function escape(event) {
      event.preventDefault(); event.stopPropagation();
      if (!confirm.hidden && !mutation) cancelConfirmation(); else close();
    }
    listen(manage, 'click', open);
    listen(get('access-close'), 'click', () => close());
    listen(dialog, 'cancel', escape);
    listen(dialog, 'keydown', event => { if (event.key === 'Escape') escape(event); });
    listen(dialog, 'close', () => { if (!dialog.open) { clearCreated(); cancelConfirmation(false); stopList(); } });
    listen(get('access-create-form'), 'submit', event => { event.preventDefault(); void createPassword(); });
    listen(copy, 'click', () => { void copyPassword(); });
    listen(get('access-created-dismiss'), 'click', () => { clearCreated(); status.textContent = ''; focus(label); });
    listen(get('access-refresh'), 'click', () => { clearCreated(); cancelConfirmation(false); void load(); });
    listen(list, 'click', event => {
      const button = event.target.closest?.('[data-access-revoke]'), id = button?.dataset?.accessRevoke;
      if (!available() || !dialog.open || mutation || loading || uncertain || !validId(id) || !rows.has(id)) return;
      const record = records.find(item => item.id === id && !item.revokedAt); if (!record) return;
      selected = id; selectedButton = button; confirmName.textContent = record.label; confirm.hidden = false; status.textContent = ''; focus(no);
      confirm.scrollIntoView?.({ block: 'nearest' });
    });
    listen(no, 'click', () => { if (!mutation) cancelConfirmation(); });
    listen(yes, 'click', () => { void revokePassword(); });
    listen(get('open-settings'), 'click', () => { if (hosted && !sessionKnown) void probe(); });
    section.hidden = true; created.hidden = true; confirm.hidden = true; paintBusy();
    return Object.freeze({ setHosted, open, close, isOpen: () => Boolean(dialog.open), destroy() {
      if (disposed) return; close(false); disposed = true; hosted = false; allowed = false;
      capabilityGeneration++; capabilityRequest?.abort(); capabilityRequest = null; section.hidden = true;
      records = []; rows.clear(); list.replaceChildren(); for (const remove of listeners) remove();
    } });
  }
  if (typeof module === 'object' && module.exports) module.exports = { create, cleanLabel, formatDate };
  else window.CharliflixAccessUI = Object.freeze({ create });
})();
