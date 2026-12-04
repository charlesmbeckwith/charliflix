'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, cleanLabel, formatDate } = require('../public/access-ui.js');
const id = number => number.toString(16).padStart(24, '0');
const record = (number, extra = {}) => ({ id: id(number), label: `Guest ${number}`, createdAt: '2026-12-04T12:00:00Z', lastUsedAt: null, revokedAt: null, ...extra });
const password = number => `cf_${id(number)}_${'a'.repeat(43)}`;
const reply = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

function fixture(options = {}) {
  const nodes = new Map(), requests = [], copies = [];
  let document, stored = [record(1)];
  class Target {
    constructor() { this.listeners = {}; }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(value => value !== fn); }
    emit(type, extra = {}) {
      const event = { type, target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; }, ...extra };
      for (const fn of this.listeners[type] || []) fn(event);
      return event;
    }
  }
  class Element extends Target {
    constructor(tag = 'div', name) { super(); Object.assign(this, { tagName: tag.toUpperCase(), children: [], dataset: {}, attributes: {}, hidden: false, open: false, disabled: false, isConnected: true, value: '', _text: '' }); if (name) { this.id = name; nodes.set(name, this); } }
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    set innerHTML(_) { throw new Error('Unsafe HTML'); }
    append(...values) { for (const value of values) { value.parentElement = this; this.children.push(value); } }
    replaceChildren(...values) { this.children = []; this._text = ''; this.append(...values); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    focus(settings) { document.activeElement = this; this.lastFocus = settings; }
    closest(selector) { return selector === '[data-access-revoke]' ? this.dataset.accessRevoke ? this : this.parentElement?.closest(selector) : null; }
    showModal() { this.open = true; }
    close() { this.open = false; this.emit('close'); }
    select() { this.selected = true; }
    scrollIntoView(settings) { this.lastScroll = settings; }
  }
  document = new Target(); document.body = new Element('body'); document.createElement = tag => new Element(tag); document.getElementById = name => nodes.get(name) || null;
  const add = (name, parent = document.body, tag = 'div') => { const value = new Element(tag, name); parent.append(value); return value; };
  const section = add('settings-access-section'); section.hidden = true;
  const manage = add('settings-manage-access', section, 'button'); add('open-settings', document.body, 'button');
  const dialog = add('access-dialog', document.body, 'dialog');
  for (const name of ['access-close', 'access-generate', 'access-copy', 'access-created-dismiss', 'access-refresh', 'access-revoke-yes', 'access-revoke-no']) add(name, dialog, 'button');
  add('access-create-form', dialog, 'form'); add('access-label', dialog, 'input'); add('access-created-value', dialog, 'textarea');
  for (const name of ['access-created', 'access-created-name', 'access-passwords', 'access-status', 'access-list-status', 'access-revoke-confirm', 'access-revoke-name']) add(name, dialog);
  document.activeElement = manage;
  const window = { AbortController, navigator: { clipboard: options.clipboard || { writeText: async value => copies.push(value) } } };
  Object.defineProperty(window, 'localStorage', { get() { throw new Error('Access passwords must never touch browser storage'); } });
  const fetch = async (url, init) => {
    requests.push({ url, init });
    if (options.fetch) return options.fetch(url, init, requests.length);
    if (url === '/api/access/session') return reply({ role: options.role || 'owner', canManageAccess: options.manage !== false });
    if (url === '/api/access/passwords' && init.method === 'POST') {
      const fresh = record(2, { label: JSON.parse(init.body).label }); stored = [fresh, ...stored];
      return reply({ password: fresh, value: password(2) }, 201);
    }
    if (url.startsWith('/api/access/passwords/') && init.method === 'DELETE') { stored = stored.filter(row => row.id !== url.split('/').at(-1)); return reply({ ok: true }); }
    return reply({ passwords: stored });
  };
  const ui = create({ document, window, fetch });
  return { ui, document, window, nodes, section, dialog, requests, copies, get: name => nodes.get(name), click: name => nodes.get(name).emit('click'), flush: () => new Promise(setImmediate),
    async enable() { ui.setHosted(true); await new Promise(setImmediate); },
    async open() { if (!requests.length) { ui.setHosted(true); await new Promise(setImmediate); } ui.open(); await new Promise(setImmediate); },
    async generate(name = 'Alex') { nodes.get('access-label').value = name; nodes.get('access-create-form').emit('submit'); await new Promise(setImmediate); },
    revoke(index = 0) { const button = nodes.get('access-passwords').children[index]?.children[1]; nodes.get('access-passwords').emit('click', { target: button }); return button; },
  };
}

test('management stays hidden locally and for guests or unconfigured owners', async () => {
  const local = fixture(); assert.equal(local.section.hidden, true); assert.equal(local.requests.length, 0); assert.equal(local.ui.open(), false);
  for (const options of [{ role: 'guest' }, { manage: false }]) {
    const p = fixture(options); await p.enable(); assert.equal(p.section.hidden, true); assert.equal(p.ui.open(), false);
    assert.deepEqual(p.requests.map(request => request.url), ['/api/access/session']);
  }
  const owner = fixture(); await owner.enable(); assert.equal(owner.section.hidden, false); assert.equal(owner.requests.length, 1);
});

test('late capability responses cannot reveal owner controls after switching out of hosted mode', async () => {
  const pending = deferred(), p = fixture({ fetch: () => pending.promise }); p.ui.setHosted(true);
  const request = p.requests[0]; p.ui.setHosted(false); assert.equal(request.init.signal.aborted, true);
  pending.resolve(reply({ role: 'owner', canManageAccess: true })); await p.flush();
  assert.equal(p.section.hidden, true); assert.equal(p.ui.open(), false);
});

test('failed capability checks can retry when Settings opens without guessing the viewer role', async () => {
  const p = fixture({ fetch: (_url, _init, count) => count === 1 ? Promise.reject(new Error('offline')) : reply({ role: 'owner', canManageAccess: true }) });
  await p.enable(); assert.equal(p.section.hidden, true);
  p.click('open-settings'); await p.flush(); assert.equal(p.section.hidden, false); assert.equal(p.requests.length, 2);
});

test('owner list is requested only on opening and contains active names and sign-in metadata', async () => {
  const p = fixture({ fetch: url => url.endsWith('/session') ? reply({ role: 'owner', canManageAccess: true }) : reply({ passwords: [record(1, { lastUsedAt: '2026-12-05T12:00:00Z' }), record(2, { revokedAt: '2026-12-05T14:00:00Z' })] }) });
  await p.enable(); assert.equal(p.requests.length, 1); await p.open();
  assert.equal(p.document.activeElement.id, 'access-label'); assert.equal(p.get('access-passwords').children.length, 1);
  const row = p.get('access-passwords').children[0]; assert.match(row.textContent, /Guest 1/); assert.match(row.textContent, /Last sign-in/);
  assert.equal(row.children[1].dataset.accessRevoke, id(1)); assert.match(p.get('access-list-status').textContent, /1 active guest password$/);
  for (const request of p.requests) { assert.equal(request.init.credentials, 'same-origin'); assert.equal(request.init.cache, 'no-store'); }
});

test('generated password is shown once, copied explicitly and never stored or put in a URL', async () => {
  const p = fixture(); await p.open(); await p.generate('  Alex’s phone  ');
  const mutation = p.requests.find(request => request.init.method === 'POST');
  assert.equal(mutation.url, '/api/access/passwords'); assert.equal(mutation.init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(mutation.init.body), { label: 'Alex’s phone' }); assert.equal(p.get('access-created').hidden, false);
  assert.equal(p.get('access-created-value').value, password(2)); assert.equal(p.document.activeElement.id, 'access-copy'); assert.equal(p.copies.length, 0);
  p.click('access-copy'); await p.flush(); assert.deepEqual(p.copies, [password(2)]); assert.match(p.get('access-status').textContent, /Password copied/);
  assert.equal(p.get('access-passwords').children.length, 2); assert.equal(p.get('access-passwords').textContent.includes(password(2)), false);
  assert.equal(p.requests.some(request => request.url.includes(password(2))), false);
  p.ui.close(); assert.equal(p.get('access-created-value').value, ''); assert.equal(p.get('access-created').hidden, true);
  assert.equal(p.document.activeElement.id, 'settings-manage-access'); await p.open(); assert.equal(p.get('access-created-value').value, '');
});

test('copy failure gives a selectable manual-copy fallback', async () => {
  const p = fixture({ clipboard: { writeText: async () => { throw new Error('blocked'); } } }); await p.open(); await p.generate();
  p.click('access-copy'); await p.flush(); assert.equal(p.document.activeElement.id, 'access-created-value');
  assert.equal(p.get('access-created-value').selected, true); assert.match(p.get('access-status').textContent, /Select and copy/);
});

test('empty names do not create passwords and valid names are bounded', async () => {
  const p = fixture(); await p.open(); await p.generate(' \n '); assert.equal(p.requests.filter(request => request.init.method === 'POST').length, 0);
  assert.match(p.get('access-status').textContent, /Enter a name/); await p.generate('a'.repeat(300));
  assert.equal(JSON.parse(p.requests.find(request => request.init.method === 'POST').init.body).label.length, 80);
  assert.equal(cleanLabel('<script>x</script>'), '<script>x</script>'); assert.equal(formatDate(null), ''); assert.equal(formatDate('not-a-date'), '');
});

test('closing during creation prevents late secret disclosure and never retries the mutation automatically', async () => {
  const pending = deferred();
  const p = fixture({ fetch: (url, init) => url.endsWith('/session') ? reply({ role: 'owner', canManageAccess: true }) : init.method === 'POST' ? pending.promise : reply({ passwords: [record(1)] }) });
  await p.open(); p.get('access-label').value = 'Alex'; p.get('access-create-form').emit('submit');
  assert.equal(p.get('access-generate').disabled, true); p.get('access-create-form').emit('submit');
  p.ui.close(); await p.open(); assert.equal(p.get('access-generate').disabled, true);
  pending.resolve(reply({ password: record(2), value: password(2) }, 201)); await p.flush();
  assert.equal(p.get('access-created').hidden, true); assert.equal(p.get('access-created-value').value, '');
  assert.equal(p.requests.filter(request => request.init.method === 'POST').length, 1); assert.equal(p.get('access-generate').disabled, false);
});

test('ambiguous create failures require a fresh list before another attempt', async () => {
  const p = fixture({ fetch: (url, init) => url.endsWith('/session') ? reply({ role: 'owner', canManageAccess: true }) : init.method === 'POST' ? Promise.reject(new Error('connection lost')) : reply({ passwords: [] }) });
  await p.open(); await p.generate(); assert.match(p.get('access-status').textContent, /Couldn’t confirm whether/); assert.equal(p.get('access-generate').disabled, true);
  await p.generate(); assert.equal(p.requests.filter(request => request.init.method === 'POST').length, 1);
  p.click('access-refresh'); await p.flush(); assert.equal(p.get('access-generate').disabled, false); assert.equal(p.get('access-created-value').value, '');
});

test('revoke requires confirmation and sends only the listed ID after explicit approval', async () => {
  const p = fixture(); await p.open(); const button = p.revoke();
  assert.equal(p.get('access-revoke-confirm').hidden, false); assert.equal(p.get('access-revoke-name').textContent, 'Guest 1');
  assert.equal(p.document.activeElement.id, 'access-revoke-no'); assert.equal(p.requests.some(request => request.init.method === 'DELETE'), false);
  p.click('access-revoke-no'); assert.equal(p.get('access-revoke-confirm').hidden, true); assert.equal(p.document.activeElement, button);
  p.revoke(); p.click('access-revoke-yes'); await p.flush();
  assert.equal(p.requests.find(request => request.init.method === 'DELETE').url, '/api/access/passwords/' + id(1));
  assert.equal(p.get('access-passwords').children.length, 0); assert.equal(p.get('access-revoke-confirm').hidden, true);
  assert.match(p.get('access-status').textContent, /Access revoked for Guest 1/);
});

test('escape cancels a revoke confirmation first, then closes the modal and clears its secret', async () => {
  const p = fixture(); await p.open(); await p.generate(); p.revoke();
  const first = p.dialog.emit('keydown', { key: 'Escape' }); assert.equal(first.defaultPrevented, true); assert.equal(first.propagationStopped, true);
  assert.equal(p.ui.isOpen(), true); assert.equal(p.get('access-revoke-confirm').hidden, true);
  const second = p.dialog.emit('cancel'); assert.equal(second.defaultPrevented, true); assert.equal(p.ui.isOpen(), false); assert.equal(p.get('access-created-value').value, '');
});

test('metadata is text-only and arbitrary or unlisted IDs cannot be revoked', async () => {
  const attack = '<img src=x onerror=alert(1)>', p = fixture({ fetch: url => url.endsWith('/session') ? reply({ role: 'owner', canManageAccess: true }) : reply({ passwords: [record(1, { label: attack })] }) });
  await p.open(); const row = p.get('access-passwords').children[0]; assert.equal(row.children[0].children[0].textContent, attack); assert.equal(row.children[0].children[0].children.length, 0);
  const fake = p.document.createElement('button'); fake.dataset.accessRevoke = 'https://example.invalid/keys'; p.get('access-passwords').emit('click', { target: fake });
  fake.dataset.accessRevoke = id(99); p.get('access-passwords').emit('click', { target: fake }); p.click('access-revoke-yes'); await p.flush();
  assert.equal(p.requests.some(request => request.init.method === 'DELETE'), false);
});

test('stale lists cannot repaint a reopened dialog, and authorization loss hides management', async () => {
  const pending = deferred(); let listCalls = 0;
  const p = fixture({ fetch: url => url.endsWith('/session') ? reply({ role: 'owner', canManageAccess: true }) : ++listCalls === 1 ? pending.promise : reply({ passwords: [record(9)] }) });
  await p.enable(); p.ui.open(); const old = p.requests.at(-1); p.ui.close(); await p.open(); assert.equal(old.init.signal.aborted, true);
  pending.resolve(reply({ passwords: [record(1)] })); await p.flush(); assert.match(p.get('access-passwords').textContent, /Guest 9/); assert.doesNotMatch(p.get('access-passwords').textContent, /Guest 1/);
  const denied = fixture({ fetch: url => url.endsWith('/session') ? reply({ role: 'owner', canManageAccess: true }) : reply({}, 403) });
  await denied.open(); assert.equal(denied.ui.isOpen(), false); assert.equal(denied.section.hidden, true);
});

test('refresh, hide, native close and destroy remove one-time values and destroy removes interactions', async () => {
  const p = fixture(); await p.open(); await p.generate(); p.click('access-created-dismiss'); assert.equal(p.get('access-created-value').value, '');
  await p.generate(); p.click('access-refresh'); await p.flush(); assert.equal(p.get('access-created-value').value, '');
  await p.generate(); p.dialog.close(); assert.equal(p.get('access-created-value').value, '');
  await p.open(); await p.generate(); p.ui.destroy(); assert.equal(p.ui.isOpen(), false); assert.equal(p.get('access-created-value').value, ''); assert.equal(p.section.hidden, true);
  const count = p.requests.length; p.click('settings-manage-access'); p.click('open-settings'); p.get('access-create-form').emit('submit'); await p.flush(); assert.equal(p.requests.length, count);
});
