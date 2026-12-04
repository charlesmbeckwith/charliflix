'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

async function interfaceWith(updateResult, nativeBridge, options = {}) {
  const nodes = new Map();
  const requests = [];
  const requestDetails = [];
  const navigations = [];
  class Element {
    constructor() { this.listeners = {}; this.dataset = {}; this.children = []; this.paused = true; this.hidden = true; this.currentTime = 0; this.classList = { add() {}, remove() {}, toggle() {} }; }
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
    async emit(type) { await Promise.all((this.listeners[type] || []).map(listener => listener({ target: this }))); }
    setAttribute() {}
    removeAttribute() {}
    replaceChildren(...children) { this.children = children; }
    append(...children) { this.children.push(...children); }
    querySelector() { return this.inner ??= new Element(); }
    matches() { return false; }
    contains() { return false; }
    pause() { this.paused = true; this.pauses = (this.pauses || 0) + 1; }
    load() { this.loads = (this.loads || 0) + 1; }
    play() { this.paused = false; return Promise.resolve(); }
  }
  const get = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  get('check-updates').hidden=false;
  class Hls {
    static Events = { MEDIA_ATTACHED: 'attached', MANIFEST_PARSED: 'manifest', LEVEL_SWITCHED: 'level', ERROR: 'error' };
    static isSupported() { return true; }
    constructor() { this.listeners = {}; this.levels = []; Hls.current = this; }
    on(type, listener) { this.listeners[type] = listener; }
    attachMedia() { this.listeners.attached(); }
    loadSource(value) { this.source = value; }
    destroy() { this.destroyed = true; }
  }
  const body = get('body');
  const document = { body, getElementById: get, querySelector: get, querySelectorAll: () => [], createElement: () => new Element(), createTextNode: text => ({ textContent: text }), addEventListener() {} };
  vm.runInNewContext(source, {
    document, Hls, AbortController, window: { Hls, scrollY: 0, addEventListener() {}, scrollTo() {}, location: { assign: value => navigations.push(value) }, chrome: nativeBridge ? { webview: nativeBridge } : undefined },
    localStorage: { getItem() { return null; }, setItem() {} },
    setTimeout() { return 1; }, clearTimeout() {}, console,
    fetch: async (url, init = {}) => {
      requests.push(url);
      requestDetails.push({ url, ...init });
      if (url === '/api/version') return { ok: true, json: async () => ({ version: '0.2.0', ...options.version }) };
      if (url === '/api/access/session') return { ok: true, status: 200, json: async () => ({ role: 'owner', canManageAccess: true }) };
      if (url === '/api/channels') return { ok: true, json: async () => ({ channels: [{ id: '339', name: 'Cartoon Network' }] }) };
      if (url === '/auth/logout') {
        if (options.logoutResponse instanceof Error) throw options.logoutResponse;
        return options.logoutResponse || { ok: true, status: 200 };
      }
      assert.equal(url, '/api/updates');
      if (updateResult instanceof Error) throw updateResult;
      return { ok: true, json: async () => updateResult };
    },
  }, { filename: 'public/app.js' });
  await new Promise(setImmediate);
  return { get, requests, requestDetails, navigations, hls: () => Hls.current, click: id => get(id).emit('click') };
}

test('hosted mode offers sign out instead of desktop release updates and posts before navigating',async()=>{
  const ui=await interfaceWith({},undefined,{version:{hosted:true}});
  assert.equal(ui.get('app-version').textContent,'v0.2.0');
  assert.equal(ui.get('check-updates').hidden,true);
  assert.equal(ui.get('sign-out').hidden,false);
  await ui.click('check-updates');
  assert.equal(ui.requests.includes('/api/updates'),false);
  await ui.click('sign-out');
  assert.equal(ui.requestDetails.at(-1).url,'/auth/logout');
  assert.equal(ui.requestDetails.at(-1).method,'POST');
  assert.equal(ui.requestDetails.at(-1).credentials,'same-origin');
  assert.deepEqual(ui.navigations,['/auth/login']);
});

test('sign out handles an expired session and allows retry after a server or network failure',async()=>{
  const expired=await interfaceWith({},undefined,{version:{hosted:true},logoutResponse:{ok:false,status:401}});
  await expired.click('sign-out');
  assert.deepEqual(expired.navigations,['/auth/login']);
  for(const logoutResponse of [{ok:false,status:503},new Error('Network unavailable')]){
    const options={version:{hosted:true},logoutResponse};
    const ui=await interfaceWith({},undefined,options);
    await ui.click('sign-out');
    assert.deepEqual(ui.navigations,[]);
    assert.equal(ui.get('sign-out').disabled,false);
    assert.equal(ui.get('update-result').hidden,true,'sign-out errors stay with the Settings action');
    assert.equal(ui.get('settings-status').textContent,'Couldn’t sign out. Try again.');
    options.logoutResponse={ok:true,status:200};
    await ui.click('sign-out');
    assert.deepEqual(ui.navigations,['/auth/login']);
  }
});

test('updates are checked only on click and opening a validated release does not interrupt playback', async () => {
  const url = 'https://github.com/charlesmbeckwith/charliflix/releases/tag/v0.3.0';
  const ui = await interfaceWith({ status: 'available', latestVersion: '0.3.0', releaseUrl: url });
  assert.deepEqual(ui.requests, ['/api/version', '/api/channels']);
  assert.equal(ui.get('sign-out').hidden, true);
  assert.equal(ui.get('check-updates').hidden, false);
  await ui.click('sign-out');
  assert.deepEqual(ui.requests, ['/api/version', '/api/channels'], 'local desktop mode never posts a hosted logout');
  assert.equal(ui.get('app-version').textContent, 'v0.2.0');
  await ui.click('start-watching');
  const hls = ui.hls();
  const video = ui.get('video');
  await video.play();
  await video.emit('playing');
  video.currentTime = 42;
  const pauses = video.pauses;
  const loads = video.loads;
  await ui.click('check-updates');
  assert.deepEqual(ui.requests, ['/api/version', '/api/channels', '/api/updates']);
  assert.match(ui.get('update-message').textContent, /Version 0.3.0 is available/);
  assert.equal(ui.get('open-release').hidden, false);
  assert.equal(ui.get('open-release').href, url);
  assert.equal(ui.get('check-updates').disabled, false);
  assert.equal(video.paused, false);
  assert.equal(video.currentTime, 42);
  assert.equal(video.pauses, pauses);
  assert.equal(video.loads, loads);
  assert.equal(hls.destroyed, undefined);
});

test('managed desktop downloads update status and restarts only after explicit ready-button activation', async () => {
  const sent=[];let listener;
  const bridge={ postMessage: message=>sent.push(message), addEventListener: (_type,callback)=>{listener=callback;} };
  const ui=await interfaceWith({},bridge);
  assert.deepEqual(sent.map(message=>message.action),['status']);
  listener({data:{type:'other',status:'ready'}});
  await ui.click('restart-update');assert.equal(sent.length,1);
  listener({data:{type:'charliflix-updater',status:'idle'}});
  await ui.click('check-updates');assert.equal(sent.at(-1).action,'check');
  assert.equal(ui.requests.includes('/api/updates'),false,'managed checks stay in the trusted native updater');
  await ui.click('start-watching');const video=ui.get('video');await video.play();video.currentTime=12;
  listener({data:{type:'charliflix-updater',status:'downloading',progress:999}});
  assert.match(ui.get('update-message').textContent,/100%/);
  assert.equal(ui.get('restart-update').hidden,true);
  await ui.click('restart-update');assert.equal(sent.at(-1).action,'check');
  listener({data:{type:'charliflix-updater',status:'ready'}});
  assert.equal(ui.get('restart-update').hidden,false);
  assert.equal(video.paused,false);assert.equal(video.currentTime,12);
  assert.equal(sent.at(-1).action,'check','receiving ready never applies an update');
  await ui.click('restart-update');assert.equal(sent.at(-1).action,'restart');
  assert.equal(ui.get('restart-update').disabled,true);
});

test('background checks stay quiet and an unsigned Mac notification offers only a validated manual release', async()=>{
  let listener;
  const ui=await interfaceWith({}, {postMessage(){},addEventListener:(_type,callback)=>{listener=callback;}});
  for(const status of ['checking','current','error'])listener({data:{type:'charliflix-updater',status,automatic:true}});
  assert.equal(ui.get('update-result').hidden,true);
  listener({data:{type:'charliflix-updater',status:'available-manual',releaseUrl:'https://attacker.example/app.zip'}});
  assert.equal(ui.get('open-release').hidden,true);
  listener({data:{type:'charliflix-updater',status:'available-manual',releaseUrl:'https://github.com/charlesmbeckwith/charliflix/releases/tag/v0.3.0'}});
  assert.equal(ui.get('open-release').hidden,false);
  assert.equal(ui.get('restart-update').hidden,true);
  assert.match(ui.get('update-message').textContent,/Apple signing/);
});

test('update results remain recoverable and untrusted release URLs are never offered', async () => {
  for (const [result, message] of [
    [{ status: 'current' }, /latest release/],
    [{ status: 'no-release' }, /no published releases/],
    [{ status: 'unavailable', reason: 'rate-limit' }, /limit was reached/],
    [new Error('Network unavailable'), /Couldn’t check/],
    [{ status: 'available', latestVersion: '0.3.0', releaseUrl: 'https://attacker.example/download' }, /Couldn’t check/],
    [{ status: 'available', latestVersion: '0.3.0', releaseUrl: 'https://github.com/charlesmbeckwith/charliflix/releases/tag/v0.3.0?next=https://attacker.example' }, /Couldn’t check/],
  ]) {
    const ui = await interfaceWith(result);
    await ui.click('check-updates');
    assert.match(ui.get('update-message').textContent, message);
    assert.equal(ui.get('open-release').hidden, true);
    assert.equal(ui.get('check-updates').disabled, false);
  }
});
