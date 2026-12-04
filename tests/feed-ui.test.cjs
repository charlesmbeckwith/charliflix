'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const library = require('../public/channel-library.js');

const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

function channel(id = '339', extras = {}) {
  return {
    id, name: id === '339' ? 'Cartoon Network' : 'Comedy Central', defaultFeed: 'stream',
    feeds: [
      { id: 'stream', label: 'Player 1' },
      { id: 'blocked', label: 'Blocked player', enabled: false, reason: 'Provider unavailable' },
      { id: 'cast', label: 'Player 2' },
    ],
    ...extras,
  };
}

// Run the real script with a small DOM/media adapter. Observe requested URLs,
// visible controls, storage, and playback actions without exposing app state.
async function player(channels = [channel()], stored = {}, options = {}) {
  const nodes = new Map();
  const created = [];
  const timers = new Map();
  const storage = new Map(Object.entries(stored));
  const documentListeners = {};
  const windowListeners = {};
  const requests = [];
  const navigations = [];
  let timerId = 0;
  let clock = 100000;

  class Element {
    constructor(id = '') {
      this.id = id;
      this.listeners = {};
      this.children = [];
      this.dataset = {};
      this.attributes = {};
      this.hidden = ['error-overlay', 'loading-overlay', 'hide-controls'].includes(id);
      this.paused = true;
      this.currentTime = 0;
      this.readyState = 0;
      this.seeking = false;
      this.error = null;
      this.duration = NaN;
      this.buffered = timeRanges([]);
      this.seekable = timeRanges([]);
      this.className = '';
      const classes = new Set();
      this.classList = {
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        contains: name => classes.has(name),
        toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
      };
    }
    addEventListener(event, callback) { (this.listeners[event] ??= []).push(callback); }
    emit(event, data = {}) { let result; for (const callback of this.listeners[event] || []) result = callback({ target: this, ...data }); return result; }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; if (name === 'src') this.src = ''; }
    replaceChildren(...children) { this.children = children; }
    append(...children) { for (const child of children) { if(child.parentElement)child.parentElement.children=child.parentElement.children.filter(item=>item!==child);child.parentElement=this;this.children.push(child); } }
    querySelector() { return this.inner ??= new Element(); }
    matches() { return false; }
    contains() { return false; }
    pause() { this.paused = true; this.emit('pause'); }
    load() { this.currentTime = 0; }
    play() { this.paused = false; this.playCalls = (this.playCalls || 0) + 1; return Promise.resolve(); }
    canPlayType() { return options.nativeHls?'probably':''; }
    focus() { document.activeElement = this; }
    closest() { return this.editable ? this : null; }
    getBoundingClientRect() { return { x: 180, y: 80, width: 520, height: 300 }; }
  }

  const get = id => {
    if (!nodes.has(id)) nodes.set(id, new Element(id));
    return nodes.get(id);
  };
  const controls = get('controls');
  const body = get('body');
  const document = {
    body, activeElement: null, getElementById: get,
    createElement() { const node = new Element(); created.push(node); return node; },
    createTextNode: text => ({ textContent: text }),
    querySelector: selector => selector === '.player-controls' ? controls : get(selector),
    querySelectorAll: selector => selector?.includes('data-channel-now') ? created.filter(node=>node.dataset.channelNow==='1054') : selector?.includes('data-channel-episode') ? created.filter(node=>node.dataset.channelEpisode==='1054'||node.dataset.channelWatched==='1054') : created.filter(node => node.className === 'channel-card'),
    addEventListener(name, callback) { (documentListeners[name] ??= []).push(callback); },
  };

  const guide = { opened: false, toggles: 0, closes: 0,
    isOpen() { return this.opened; },
    toggle() { this.opened = !this.opened; this.toggles++; },
    close() { this.opened = false; this.closes++; },
    destroy() { this.destroyed=true; },
  };
  let guideOptions;

  class Hls {
    static instances = [];
    static Events = { MEDIA_ATTACHED: 'attached', MANIFEST_PARSED: 'manifest', LEVEL_SWITCHED: 'level', LEVEL_UPDATED:'level-updated', ERROR: 'error' };
    static ErrorTypes = { NETWORK_ERROR: 'network', MEDIA_ERROR: 'media' };
    static isSupported() { return !options.nativeHls; }
    constructor(config) { this.config=config; this.events = {}; this.levels = []; this.currentLevel = -1; Hls.instances.push(this); }
    on(event, callback) { this.events[event] = callback; }
    emit(event, data = {}) { this.events[event]?.(event, data); }
    attachMedia() { this.emit('attached'); }
    loadSource(url) { this.url = url; }
    destroy() { this.destroyed = true; }
    startLoad() { this.restarts = (this.restarts || 0) + 1; }
    stopLoad() { this.stopped = true; }
    recoverMediaError() { this.recoveries = (this.recoveries || 0) + 1; }
  }

  const context = {
    document, Hls, console, URL, AbortController,
    window: { Hls, scrollY: 0, innerWidth:720, innerHeight:492, scrollTo() {}, location:{protocol:options.protocol||'http:',assign:value=>navigations.push(value)}, addEventListener(name,callback) { (windowListeners[name]??=[]).push(callback); }, navigator:options.navigator, matchMedia:options.matchMedia, CharliflixProfileSync:options.profileSync, CharliflixProfileUI:options.profileUI, CharliflixArchiveUI:options.archiveUI, CharliflixPlayerControls:options.controls, CharliflixLibrary:options.library, CharliflixHistory:options.history, CharliflixStats:options.stats, CharliflixStatsUI:options.statsUI, CharliflixSettings:options.settings, ...(options.guide ? { CharliflixGuide: { create(value) { guideOptions = value; return guide; } }, CharliflixGuideModel: {} } : {}) },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    fetch: async (url, init = {}) => {
      requests.push({ url, ...init });
      return options.fetchImpl?.(url, init) || (options.hosted&&url==='/api/version'?{ok:true,json:async()=>({version:'0.3.23',hosted:true})}:options.hosted&&url==='/api/access/session'?{ok:true,status:200,json:async()=>({role:'guest',canManageAccess:false})}:{ ok: true, json: async () => ({ channels }) });
    },
    setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, deadline: clock + delay }); return id; },
    clearTimeout: id => timers.delete(id),
    Date: { now: () => clock },
  };
  vm.runInNewContext(source, context, { filename: 'public/app.js' });
  await new Promise(setImmediate);

  function elapse(ms) {
    const target = clock + ms;
    let callbacks = 0;
    for (;;) {
      const next = [...timers].filter(([, timer]) => timer.deadline <= target).sort((a, b) => a[1].deadline - b[1].deadline)[0];
      if (!next) break;
      assert.ok(++callbacks < 100, 'timer callbacks must not form an unbounded retry loop');
      const [id, timer] = next;
      timers.delete(id);
      clock = timer.deadline;
      timer.callback();
    }
    clock = target;
  }

  return {
    get, body, document, storage, timers, elapse, guide, requests, navigations,
    flush: () => new Promise(setImmediate),
    back: () => context.window.charliflixBack(),
    suspend: () => context.window.charliflixSuspend(),
    nativeState: () => context.window.charliflixAndroidState(),
    setPip: enabled => context.window.charliflixSetPictureInPicture(enabled),
    preferenceChanged: () => context.window.charliflixPictureInPicturePreferenceChanged(),
    searchPlacementChanged: () => context.window.charliflixSearchPlacementChanged(),
    archiveSettingsChanged: () => context.window.charliflixArchiveControlsChanged(),
    channelLabels: id => created.filter(node=>node.dataset.channelNow===id),
    programmes: values => guideOptions.onCurrentProgrammes(values),
    get current() { return Hls.instances.at(-1); },
    get attempts() { return Hls.instances; },
    click: id => get(id).emit('click'),
    emitDocument: (name,event={}) => { for (const callback of documentListeners[name] || []) callback(event); },
    emitWindow: (name,event={}) => { for (const callback of windowListeners[name] || []) callback(event); },
    selectChannel: id => created.find(node => node.className === 'channel-card' && node.dataset.id === id).emit('click'),
    chooseFeed: feed => { get('feed-select').value = feed; get('feed-select').emit('change'); },
    fatal: (details = {}) => Hls.instances.at(-1).emit('error', { fatal: true, type: 'other', ...details }),
    playing() { get('video').paused = false; get('video').readyState = 3; get('video').emit('playing'); },
    key(key, extra = {}) {
      const event = { key, target: body, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
      for (const callback of documentListeners.keydown || []) callback(event);
      return event;
    },
    guideTune(id) { guideOptions.onTune(id); },
  };
}

function timeRanges(items) { return { length:items.length,start:index=>items[index][0],end:index=>items[index][1] }; }

function profileFixture(initial = {}, initialize) {
  let current = { mode:'profile',ready:true,blocked:false,requiresImport:false,profile:{id:'a'.repeat(24),label:'Alex'},...initial };
  const listeners = new Set(), values = new Map();
  const sync = {
    storage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)},
    initialized:[],expired:0,
    getState:()=>current,
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    async initialize(options){this.initialized.push(options);if(initialize)return initialize(options);return current;},
    expire(){this.expired++;set({mode:'expired',ready:false,blocked:true,profile:null});},
    destroy(){this.destroyed=true;},
  };
  function set(next){current={...current,...next};for(const callback of [...listeners])callback(current);}
  return {sync,set,values};
}

test('profile identity is loaded before channel and favorites initialization or playback',async()=>{
  let finish;const pending=new Promise(resolve=>{finish=resolve;});
  const f=profileFixture({mode:'pending',ready:false,blocked:true,profile:null},()=>pending);
  const p=await player([channel()],{}, {hosted:true,profileSync:f.sync});
  p.click('start-watching');assert.equal(p.attempts.length,0);assert.equal(p.channelLabels('339').length,0);
  assert.equal(f.sync.initialized.length,1);assert.equal(f.sync.initialized[0].hosted,true);
  f.set({mode:'profile',ready:true,blocked:false,profile:{id:'a'.repeat(24),label:'Alex'}});finish(f.sync.getState());await p.flush();
  p.click('start-watching');assert.equal(p.attempts.length,1);
  assert.equal(f.values.get('channel-room:last-channel'),'339','last channel uses the profile storage facade');
  assert.equal(p.storage.has('channel-room:last-channel'),false,'the shared legacy last-channel key stays untouched');
});

test('first profile import choice blocks playback until explicitly skipped or completed',async()=>{
  const f=profileFixture({ready:false,blocked:true,requiresImport:true});
  let opened=true,closes=0;
  const ui={setHosted(){},isOpen:()=>opened,close(){if(!opened)return false;opened=false;closes++;f.set({ready:true,blocked:false,requiresImport:false});return true;}};
  const p=await player([channel()],{}, {hosted:true,profileSync:f.sync,profileUI:ui});
  p.click('start-watching');assert.equal(p.attempts.length,0);
  p.key('m');assert.equal(p.get('video').muted,false,'profile choice owns keyboard events');
  assert.equal(p.back(),true);await p.flush();assert.equal(closes,1);
  p.click('start-watching');assert.equal(p.attempts.length,1);
});

test('an account change detaches a playing source and reloads before old profile data can be reused',async()=>{
  const f=profileFixture(),p=await player([channel()],{}, {hosted:true,profileSync:f.sync});
  p.click('start-watching');const hls=p.current;hls.emit('manifest');p.playing();
  f.set({mode:'error',ready:false,blocked:true,profile:null,reason:'identity-changed'});
  assert.equal(hls.destroyed,true);assert.equal(p.get('video').paused,true);assert.equal(p.get('video').src,'');
  assert.deepEqual(p.navigations,['/']);
  const attempts=p.attempts.length;p.click('start-watching');p.click('retry');hls.emit('manifest');
  assert.equal(p.attempts.length,attempts,'a blocked profile cannot tune another stream');
});

test('an established offline profile keeps playback while a blocked profile cannot start or auto-resume',async()=>{
  const f=profileFixture(),p=await player([channel()],{}, {hosted:true,profileSync:f.sync});
  p.click('start-watching');p.current.emit('manifest');p.playing();
  f.set({status:'offline',ready:true,blocked:false});assert.equal(p.get('video').paused,false);
  f.set({status:'error',mode:'error',ready:false,blocked:true,profile:null});
  assert.equal(p.get('video').paused,true);const attempts=p.attempts.length;p.click('play-toggle');assert.equal(p.attempts.length,attempts);
  assert.deepEqual(p.navigations,[],'a temporary profile issue does not sign out a valid user');
});

test('hosted logout clears the profile and detaches media before navigating exactly once',async()=>{
  const f=profileFixture(),p=await player([channel()],{}, {hosted:true,profileSync:f.sync});
  p.click('start-watching');p.current.emit('manifest');p.playing();await p.click('sign-out');await p.flush();
  assert.equal(f.sync.expired,1);assert.equal(p.get('video').paused,true);assert.equal(p.get('video').src,'');
  assert.deepEqual(p.navigations,['/auth/login']);
});

test('hosted players check access initially and every thirty seconds while local players never poll',async()=>{
  const local=await player();local.elapse(90000);local.emitWindow('pageshow',{persisted:true});local.emitDocument('visibilitychange');await local.flush();
  assert.equal(local.requests.filter(request=>request.url==='/api/access/session').length,0);
  const hosted=await player([channel()],{}, {hosted:true});
  const checks=()=>hosted.requests.filter(request=>request.url==='/api/access/session');
  assert.equal(checks().length,1);assert.equal(checks()[0].credentials,'same-origin');assert.equal(checks()[0].cache,'no-store');
  hosted.elapse(29999);assert.equal(checks().length,1);hosted.elapse(1);await hosted.flush();assert.equal(checks().length,2);
  hosted.elapse(30000);await hosted.flush();assert.equal(checks().length,3);assert.deepEqual(hosted.navigations,[]);
});

test('an HTTPS version failure retains hosted sign-out and revocation checks for shared viewing',async()=>{
  const f=profileFixture({mode:'local',profile:null});let checks=0;
  const p=await player([channel()],{}, {protocol:'https:',profileSync:f.sync,fetchImpl:url=>url==='/api/version'?{ok:false,status:503}:url==='/api/access/session'?{ok:++checks===1,status:checks===1?200:401}:undefined});
  assert.equal(f.sync.initialized[0].hosted,true);assert.equal(p.get('sign-out').hidden,false);assert.equal(p.get('check-updates').hidden,true);
  p.click('start-watching');p.current.emit('manifest');p.playing();p.elapse(30000);await p.flush();
  assert.equal(p.get('video').paused,true);assert.deepEqual(p.navigations,['/auth/login']);
});

test('revoked hosted access stops a playing direct archive and cannot restart through queued media or UI actions',async()=>{
  let checks=0;
  const p=await player([archiveChannel()],{}, {hosted:true,fetchImpl:url=>
    url==='/api/access/session'?{ok:++checks===1,status:checks===1?200:401}:url.endsWith('/playback')?jsonResponse(archiveDescriptor({trimEnd:3620,endsAt:3700000})):undefined});
  p.click('start-watching');await p.flush();const video=p.get('video');video.duration=4000;video.readyState=1;video.emit('loadedmetadata');p.playing();
  assert.match(video.src,/archive\.org/);const playCalls=video.playCalls;video.currentTime=75;
  p.elapse(29999);assert.equal(video.paused,false);p.elapse(1);await p.flush();
  assert.equal(video.paused,true);assert.equal(video.src,'');assert.deepEqual(p.navigations,['/auth/login']);
  assert.equal(p.body.dataset.playback,'paused');assert.equal(p.get('state-text').textContent,'Signed out');
  video.emit('loadedmetadata');video.emit('seeked');video.emit('webkitendfullscreen');video.emit('ended');
  p.click('play-toggle');p.click('retry');p.click('start-watching');p.emitWindow('pageshow',{persisted:true});p.elapse(180000);await p.flush();
  assert.equal(video.playCalls,playCalls);assert.equal(video.src,'');assert.equal(p.requests.filter(request=>request.url.endsWith('/playback')).length,1);
  assert.equal(checks,2,'an expired page never starts another access check or playback request');
});

test('revocation aborts pending archive metadata and ignores its late response',async()=>{
  let finishCheck,finishArchive;
  const check=new Promise(resolve=>{finishCheck=resolve;}),archive=new Promise(resolve=>{finishArchive=resolve;});
  const p=await player([archiveChannel()],{}, {hosted:true,fetchImpl:url=>url==='/api/access/session'?check:url.endsWith('/playback')?archive:undefined});
  p.click('start-watching');const request=p.requests.find(item=>item.url.endsWith('/playback'));
  finishCheck({ok:false,status:401});await p.flush();assert.equal(request.signal.aborted,true);assert.equal(p.get('video').paused,true);
  finishArchive(jsonResponse(archiveDescriptor()));await p.flush();p.get('video').emit('loadedmetadata');p.get('video').emit('seeked');
  assert.equal(p.get('video').src,'');assert.equal(p.get('video').playCalls,undefined);assert.deepEqual(p.navigations,['/auth/login']);
});

test('revocation destroys HLS and cancels reconnect and fullscreen resume continuations',async()=>{
  let checks=0;
  const p=await player([channel()],{}, {hosted:true,fetchImpl:url=>url==='/api/access/session'?{ok:++checks===1,status:checks===1?200:401}:undefined});
  p.click('start-watching');const hls=p.current,video=p.get('video');hls.emit('manifest');p.playing();video.currentTime=31;p.elapse(29000);
  video.webkitPresentationMode='fullscreen';video.emit('webkitbeginfullscreen');
  hls.emit('error',{fatal:true,type:'network',details:'fragLoadError'});p.elapse(1000);await p.flush();
  assert.equal(hls.destroyed,true);assert.equal(video.paused,true);assert.equal(video.src,'');
  const playCalls=video.playCalls;video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');video.pause();p.elapse(2000);await p.flush();
  assert.equal(video.playCalls,playCalls);assert.equal(hls.restarts,undefined);assert.equal(p.attempts.length,1);assert.deepEqual(p.navigations,['/auth/login']);
});

test('network errors and non-401 access failures preserve playing archive media and keep checking',async()=>{
  let checks=0;
  const p=await player([archiveChannel()],{}, {hosted:true,fetchImpl:url=>{
    if(url==='/api/access/session'){checks++;if(checks===2)return Promise.reject(new Error('offline'));return{ok:checks!==3,status:checks===3?503:200};}
    if(url.endsWith('/playback'))return jsonResponse(archiveDescriptor({trimEnd:3620,endsAt:3700000}));
  }});
  p.click('start-watching');await p.flush();const video=p.get('video');video.duration=4000;video.readyState=1;video.emit('loadedmetadata');p.playing();const source=video.src,playCalls=video.playCalls;
  for(let index=0;index<3;index++){video.currentTime+=30;video.emit('timeupdate');p.elapse(30000);await p.flush();assert.equal(video.paused,false);assert.equal(video.src,source);assert.deepEqual(p.navigations,[]);}
  assert.equal(checks,4);assert.equal(video.playCalls,playCalls);assert.equal(p.requests.filter(request=>request.url.endsWith('/playback')).length,1);
});

test('access checks never overlap and a timed-out response cannot later revoke the session',async()=>{
  let finish;const pending=new Promise(resolve=>{finish=resolve;});let checks=0;
  const p=await player([channel()],{}, {hosted:true,fetchImpl:url=>url==='/api/access/session'?(++checks===1?pending:{ok:true,status:200}):undefined});
  const first=p.requests.find(request=>request.url==='/api/access/session');
  p.emitWindow('pageshow',{persisted:true});p.emitDocument('visibilitychange');await p.flush();assert.equal(checks,1);
  p.elapse(7999);assert.equal(first.signal.aborted,false);p.elapse(1);await p.flush();assert.equal(first.signal.aborted,true);
  finish({ok:false,status:401});await p.flush();assert.deepEqual(p.navigations,[]);
  p.elapse(29999);assert.equal(checks,1);p.elapse(1);await p.flush();assert.equal(checks,2);
});

test('pagehide cancels access work even for BFCache and pageshow or visible resume re-arms it once',async()=>{
  const finish=[];
  const p=await player([channel()],{}, {hosted:true,fetchImpl:url=>url==='/api/access/session'?new Promise(resolve=>finish.push(resolve)):undefined});
  const first=p.requests.find(request=>request.url==='/api/access/session');p.emitWindow('pagehide',{persisted:true});await p.flush();
  assert.equal(first.signal.aborted,true);p.elapse(120000);await p.flush();assert.equal(finish.length,1);
  finish[0]({ok:false,status:401});await p.flush();assert.deepEqual(p.navigations,[]);
  p.emitWindow('pageshow',{persisted:true});p.document.hidden=false;p.emitDocument('visibilitychange');await p.flush();assert.equal(finish.length,2);
  finish[1]({ok:true,status:200});await p.flush();p.document.hidden=true;p.emitDocument('visibilitychange');p.document.hidden=false;p.emitDocument('visibilitychange');await p.flush();assert.equal(finish.length,3);
  const resumed=p.requests.filter(request=>request.url==='/api/access/session').at(-1);p.emitWindow('pagehide',{persisted:false});await p.flush();assert.equal(resumed.signal.aborted,true);
  p.elapse(60000);assert.equal(finish.length,3);finish[2]({ok:false,status:401});await p.flush();assert.deepEqual(p.navigations,[]);
});

test('a qualified successful feed starts first while an explicit current selection still overrides it',async()=>{
  const p=await player([channel()],{
    [library.SUCCESS_FEEDS_KEY]:JSON.stringify({version:1,feeds:{'339':'cast'}}),
    'channel-room:feeds':JSON.stringify({'339':'stream'}),
  },{library:{createFeedMemory:library.createFeedMemory}});
  p.click('start-watching');assert.equal(p.current.url,'/api/channels/339/feeds/cast/playlist.m3u8');
  p.chooseFeed('stream');assert.equal(p.current.url,'/api/channels/339/feeds/stream/playlist.m3u8');p.playing();
  for(let second=2;second<=8;second+=2){p.elapse(2000);p.get('video').currentTime=second;p.get('video').emit('timeupdate');}
  assert.equal(JSON.parse(p.storage.get(library.SUCCESS_FEEDS_KEY)).feeds['339'],'cast','eight seconds cannot qualify the replacement');
  p.elapse(2000);p.get('video').currentTime=10;p.get('video').emit('timeupdate');
  assert.equal(JSON.parse(p.storage.get(library.SUCCESS_FEEDS_KEY)).feeds['339'],'stream');
  p.selectChannel('339');assert.equal(p.current.url,'/api/channels/339/feeds/stream/playlist.m3u8');
});

test('Escape and Android Back close player popovers before changing theater or opening the guide',async()=>{
  let open=true;
  const p=await player([channel()],{}, {guide:true,controls:{isOpen:()=>open,close:()=>{if(!open)return false;open=false;return true;}}});
  p.click('theater');p.key('g');assert.equal(p.guide.isOpen(),false);
  const escape=p.key('Escape');assert.equal(escape.defaultPrevented,true);assert.equal(open,false);assert.equal(p.body.classList.contains('theater-mode'),true);
  open=true;assert.equal(p.back(),true);assert.equal(open,false);assert.equal(p.body.classList.contains('theater-mode'),true);
});

test('fullscreen prefers the stage API and standard exit preserves custom controls',async()=>{
  const p=await player();
  const stage=p.get('.stage'),video=p.get('video');
  let entered=0,exited=0,native=0;
  stage.requestFullscreen=async()=>{entered++;p.document.fullscreenElement=stage;p.emitDocument('fullscreenchange');};
  video.webkitEnterFullscreen=()=>{native++;};
  p.document.exitFullscreen=async()=>{exited++;p.document.fullscreenElement=null;p.emitDocument('fullscreenchange');};
  await p.click('fullscreen');
  assert.equal(entered,1);assert.equal(native,0);
  assert.equal(video.controls,false,'stage fullscreen retains the app controls');
  assert.equal(p.get('fullscreen').attributes['aria-label'],'Exit fullscreen');
  assert.equal(p.document.activeElement,p.get('play-toggle'));
  await p.click('fullscreen');
  assert.equal(exited,1);assert.equal(video.controls,false);
  assert.equal(p.get('fullscreen').attributes['aria-label'],'Enter fullscreen');
});

test('explicit fullscreen hide overcomes retained control focus and survives passive events until deliberate input',async()=>{
  let popup=false;const closeArguments=[];
  const p=await player([channel()],{}, {controls:{isOpen:()=>popup,close:restore=>{closeArguments.push(restore);popup=false;return true;}}});
  const stage=p.get('.stage'),controls=p.get('controls'),play=p.get('play-toggle');
  controls.contains=element=>element===play;
  stage.requestFullscreen=async()=>{p.document.fullscreenElement=stage;p.emitDocument('fullscreenchange');};
  p.document.exitFullscreen=async()=>{p.document.fullscreenElement=null;p.emitDocument('fullscreenchange');};
  p.click('start-watching');p.playing();const engine=p.current;
  await p.click('fullscreen');
  assert.equal(p.get('hide-controls').hidden,false);
  p.elapse(3000);
  assert.equal(p.body.classList.contains('controls-hidden'),false,'keyboard/controller focus intentionally keeps automatic controls visible');
  popup=true;p.get('hide-controls').focus();p.click('hide-controls');
  assert.equal(popup,false);assert.equal(closeArguments.at(-1),false,'explicit dismissal must not refocus the closed popover opener');
  assert.equal(p.document.activeElement,stage);assert.equal(controls.inert,true);assert.equal(p.body.classList.contains('controls-hidden'),true);
  controls.emit('focusout');controls.emit('pointerleave');p.elapse(6000);
  assert.equal(p.body.classList.contains('controls-hidden'),true,'focus movement and pointerleave caused by hiding cannot reopen controls');
  stage.emit('pointerdown');
  assert.equal(p.body.classList.contains('controls-hidden'),false);assert.equal(controls.inert,false);
  p.click('hide-controls');p.key('ArrowRight',{target:stage});
  assert.equal(p.body.classList.contains('controls-hidden'),false,'a deliberate controller key reveals the hidden controls');
  assert.equal(controls.inert,false);assert.equal(p.current,engine);assert.equal(engine.destroyed,undefined);assert.equal(p.get('video').paused,false);
  p.click('hide-controls');await p.click('fullscreen');
  assert.equal(p.get('hide-controls').hidden,true);assert.equal(controls.inert,false);assert.equal(p.body.classList.contains('controls-hidden'),false);
});

test('paused theater can hide immediately while inline playback ignores the hidden action',async()=>{
  const p=await player(),controls=p.get('controls');
  p.click('hide-controls');assert.equal(p.body.classList.contains('controls-hidden'),false);
  assert.equal(p.get('hide-controls').hidden,true);
  p.click('theater');p.get('hide-controls').focus();p.click('hide-controls');
  assert.equal(p.get('video').paused,true);assert.equal(p.body.classList.contains('controls-hidden'),true);assert.equal(controls.inert,true);
  p.get('.stage').emit('pointermove');
  assert.equal(p.body.classList.contains('controls-hidden'),false);assert.equal(controls.inert,false);
  p.click('theater');assert.equal(p.get('hide-controls').hidden,true);assert.equal(p.attempts.length,0);
});

test('Search placement moves the same wired button between the shared lineup header and player metadata',async()=>{
  let placement='lineup',clicks=0;
  const p=await player([channel()],{}, {settings:{getSearchPlacement:()=>placement,isPictureInPictureEnabled:()=>true}}),button=p.get('search-channels');
  button.addEventListener('click',()=>clicks++);
  assert.equal(button.parentElement,p.get('lineup-search'));assert.equal(p.get('lineup-search').hidden,false);assert.equal(p.get('player-search').hidden,true);
  placement='player';p.searchPlacementChanged();p.click('search-channels');
  assert.equal(button.parentElement,p.get('player-search'));assert.equal(p.get('lineup-search').hidden,true);assert.equal(p.get('player-search').hidden,false);
  placement='lineup';p.searchPlacementChanged();p.click('search-channels');
  assert.equal(button.parentElement,p.get('lineup-search'));assert.equal(clicks,2);assert.equal(p.get('player-search').children.includes(button),false);
  assert.equal(p.get('lineup-search').children.filter(item=>item===button).length,1);assert.equal(p.attempts.length,0);
});

test('iPhone native fullscreen supports its own enter, system exit and button exit events',async()=>{
  const p=await player();
  const video=p.get('video');
  let entered=0,exited=0;
  p.document.fullscreenEnabled=false;
  p.get('.stage').requestFullscreen=()=>{throw new Error('Unavailable standard API must not be called');};
  video.webkitEnterFullscreen=()=>{assert.equal(video.controls,true);entered++;video.webkitDisplayingFullscreen=true;video.emit('webkitbeginfullscreen');};
  video.webkitExitFullscreen=()=>{exited++;video.webkitDisplayingFullscreen=false;video.emit('webkitendfullscreen');};
  await p.click('fullscreen');
  assert.equal(entered,1);assert.equal(video.controls,true);
  assert.equal(p.get('hide-controls').hidden,true,'native video fullscreen owns its controls');
  p.click('hide-controls');assert.equal(p.body.classList.contains('controls-hidden'),false);
  assert.equal(p.get('fullscreen').attributes['aria-label'],'Exit fullscreen');
  video.webkitDisplayingFullscreen=false;video.emit('webkitendfullscreen');
  assert.equal(video.controls,false,'native Done restores the app controls');
  assert.equal(p.get('fullscreen').attributes['aria-label'],'Enter fullscreen');
  await p.click('fullscreen');await p.click('fullscreen');
  assert.equal(entered,2);assert.equal(exited,1);assert.equal(video.controls,false);
  assert.equal(p.get('fullscreen').attributes['aria-label'],'Enter fullscreen');
});

test('video element fullscreen falls back when the stage API is absent',async()=>{
  const p=await player();
  const video=p.get('video');
  video.requestFullscreen=async()=>{assert.equal(video.controls,true);p.document.fullscreenElement=video;p.emitDocument('fullscreenchange');};
  await p.click('fullscreen');
  assert.equal(video.controls,true);
  assert.equal(p.get('hide-controls').hidden,true,'video-only fullscreen cannot render the custom stage action');
  assert.equal(p.get('fullscreen').attributes['aria-label'],'Exit fullscreen');
  p.document.fullscreenElement=null;p.emitDocument('fullscreenchange');
  assert.equal(video.controls,false);
  assert.equal(p.get('fullscreen').attributes['aria-label'],'Enter fullscreen');
});

test('fullscreen rejection restores controls and reports failure without rejecting the click',async()=>{
  for(const method of ['requestFullscreen','webkitEnterFullscreen']){
    const p=await player();
    const video=p.get('video');
    video[method]=async()=>{throw new Error('Fullscreen denied');};
    await assert.doesNotReject(p.click('fullscreen'));
    assert.equal(video.controls,false);
    assert.equal(p.get('fullscreen').attributes['aria-label'],'Enter fullscreen');
    assert.equal(p.get('playback-note').textContent,'Fullscreen needs an active browser window');
  }
});

async function nativeFullscreenPlayer(channels=[channel()]) {
  const p=await player(channels),video=p.get('video');
  p.document.fullscreenEnabled=false;
  video.webkitPresentationMode='inline';
  video.webkitEnterFullscreen=()=>{video.webkitPresentationMode='fullscreen';video.emit('webkitbeginfullscreen');};
  video.webkitExitFullscreen=()=>{video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');};
  return p;
}

test('native fullscreen exit resumes the same playing source for either system pause event order exactly once',async()=>{
  for(const pauseFirst of [true,false]){
    const p=await nativeFullscreenPlayer(),video=p.get('video');
    p.click('start-watching');p.playing();video.currentTime=42;
    const engine=p.current,source=engine.url,requests=p.requests.length;
    await p.click('fullscreen');
    video.webkitPresentationMode='inline';
    if(pauseFirst)video.pause();
    video.emit('webkitendfullscreen');
    if(!pauseFirst)video.pause();
    video.emit('webkitpresentationmodechanged');video.emit('webkitendfullscreen');
    p.elapse(0);await p.flush();
    assert.equal(video.paused,false);assert.equal(video.playCalls,1);assert.equal(video.currentTime,42);
    assert.equal(p.current,engine);assert.equal(engine.url,source);assert.equal(engine.destroyed,undefined);assert.equal(p.requests.length,requests);
    video.emit('webkitpresentationmodechanged');p.elapse(1501);
    assert.equal(video.playCalls,1,'duplicate exit notifications and window expiry never issue another play');
  }
});

test('an explicit native fullscreen exit can pause before WebKit changes its presentation flag',async()=>{
  const p=await nativeFullscreenPlayer(),video=p.get('video');
  p.click('start-watching');p.playing();await p.click('fullscreen');
  video.webkitExitFullscreen=()=>{video.pause();video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');};
  await p.click('fullscreen');p.elapse(0);await p.flush();
  assert.equal(video.paused,false);assert.equal(video.playCalls,1);assert.equal(p.attempts.length,1);
});

test('system native exit recovers a pause before its fullscreen flag changes within the bounded transition window',async()=>{
  for(const delay of [0,200,500]){
    const p=await nativeFullscreenPlayer(),video=p.get('video');
    p.click('start-watching');p.playing();video.currentTime=42;await p.click('fullscreen');
    const engine=p.current,source=engine.url,requests=p.requests.length;
    video.pause();assert.equal(video.webkitPresentationMode,'fullscreen');
    p.elapse(delay);assert.equal(video.paused,true,'a provisional transition pause never resumes inside fullscreen');assert.equal(video.playCalls,undefined);
    video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');p.elapse(0);await p.flush();
    assert.equal(video.paused,false,`exit after ${delay}ms`);assert.equal(video.playCalls,1);assert.equal(video.currentTime,42);
    assert.equal(p.current,engine);assert.equal(engine.url,source);assert.equal(engine.destroyed,undefined);assert.equal(p.requests.length,requests);
    video.emit('webkitpresentationmodechanged');video.emit('webkitendfullscreen');p.elapse(1501);assert.equal(video.playCalls,1);
  }
});

test('native end notification remains authoritative when the presentation flag changes in a later event turn',async()=>{
  for(const flag of ['mode','boolean']){
    const p=await nativeFullscreenPlayer(),video=p.get('video');
    p.click('start-watching');p.playing();video.currentTime=27;await p.click('fullscreen');const engine=p.current;
    if(flag==='boolean'){delete video.webkitPresentationMode;video.webkitDisplayingFullscreen=true;}
    video.emit('webkitendfullscreen');video.pause();p.elapse(0);await p.flush();
    assert.equal(video.paused,false,flag);assert.equal(video.playCalls,1);assert.equal(video.currentTime,27);assert.equal(p.current,engine);
    assert.equal(p.get('fullscreen').attributes['aria-label'],'Enter fullscreen');assert.equal(video.controls,false);
    if(flag==='mode')video.webkitPresentationMode='inline';else video.webkitDisplayingFullscreen=false;
    video.emit('webkitpresentationmodechanged');p.elapse(0);assert.equal(video.playCalls,1);
    await p.click('fullscreen');assert.equal(p.get('fullscreen').attributes['aria-label'],'Exit fullscreen','a later native entry resets end authority');
  }
});

test('a held native pause stays paused and duplicate pause events cannot extend its transition deadline',async()=>{
  for(const duplicate of [false,true]){
    const p=await nativeFullscreenPlayer(),video=p.get('video');
    p.click('start-watching');p.playing();await p.click('fullscreen');video.pause();
    p.elapse(duplicate?400:501);if(duplicate){video.pause();p.elapse(101);}
    video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');p.elapse(0);await p.flush();
    assert.equal(video.paused,true);assert.equal(video.playCalls,undefined);assert.equal(p.attempts.length,1);
  }
});

test('native transition pause candidates are canceled by source changes, visibility, PiP, suspension or errors',async()=>{
  for(const reason of ['source','hidden','pip','suspended','error']){
    const p=await nativeFullscreenPlayer([channel(),channel('310')]),video=p.get('video');
    p.click('start-watching');p.playing();await p.click('fullscreen');video.pause();p.elapse(100);
    if(reason==='source')p.selectChannel('310');
    if(reason==='hidden'){p.document.hidden=true;p.emitDocument('visibilitychange');p.document.hidden=false;p.emitDocument('visibilitychange');}
    if(reason==='pip'){p.document.pictureInPictureElement=video;video.emit('enterpictureinpicture');p.document.pictureInPictureElement=null;video.emit('leavepictureinpicture');}
    if(reason==='suspended')p.suspend();
    if(reason==='error'){video.error={code:3};video.emit('error');video.error=null;}
    video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');p.elapse(0);await p.flush();
    assert.equal(video.paused,true,reason);assert.equal(video.playCalls,undefined,reason);
  }
});

test('confirmed inline playback retires fullscreen recovery before a later native pause',async()=>{
  for(const signal of ['timeupdate','playing']){
    const p=await nativeFullscreenPlayer(),video=p.get('video');
    p.click('start-watching');p.playing();video.currentTime=20;await p.click('fullscreen');
    video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');
    p.elapse(1000);
    if(signal==='timeupdate'){video.currentTime=21;video.emit('timeupdate');}else p.playing();
    video.pause();p.elapse(0);await p.flush();
    assert.equal(video.paused,true,signal);assert.equal(video.playCalls,undefined,signal);
    assert.equal(p.body.dataset.playback,'paused');assert.equal(p.attempts.length,1);
  }
});

test('a nonadvancing inline timeupdate does not cancel recovery from the fullscreen transition pause',async()=>{
  const p=await nativeFullscreenPlayer(),video=p.get('video');
  p.click('start-watching');p.playing();video.currentTime=20;await p.click('fullscreen');
  video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');video.emit('timeupdate');video.pause();
  p.elapse(0);await p.flush();assert.equal(video.paused,false);assert.equal(video.playCalls,1);
});

test('fullscreen preserves an existing pause, a held native pause and an explicit app pause without autoplay',async()=>{
  for(const pauseWhen of ['before-entry','native-fullscreen','app-fullscreen','after-exit']){
    const p=await nativeFullscreenPlayer(),video=p.get('video');
    p.click('start-watching');p.playing();
    if(pauseWhen==='before-entry')p.click('play-toggle');
    await p.click('fullscreen');
    if(pauseWhen==='native-fullscreen'){video.pause();p.elapse(501);}
    if(pauseWhen==='app-fullscreen')p.click('play-toggle');
    if(video.paused)video.emit('playing');
    video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');
    if(pauseWhen==='after-exit')p.click('play-toggle');
    p.elapse(1501);await p.flush();
    assert.equal(video.paused,true,pauseWhen);assert.equal(video.playCalls,undefined,pauseWhen);assert.equal(p.attempts.length,1);
  }
});

test('stage fullscreen restores playback on system exit and tracks playback begun after entry',async()=>{
  const p=await player(),stage=p.get('.stage'),video=p.get('video');
  stage.requestFullscreen=async()=>{p.document.fullscreenElement=stage;p.emitDocument('fullscreenchange');};
  p.click('start-watching');await p.click('fullscreen');p.playing();
  p.document.fullscreenElement=null;video.pause();p.emitDocument('fullscreenchange');
  p.elapse(0);await p.flush();
  assert.equal(video.paused,false);assert.equal(video.playCalls,1);assert.equal(p.attempts.length,1);
});

test('a rejected fullscreen resume stays paused with manual recovery and never fails over or retries',async()=>{
  for(const name of ['NotAllowedError','AbortError']){
    const p=await nativeFullscreenPlayer(),video=p.get('video');
    p.click('start-watching');p.playing();await p.click('fullscreen');
    video.play=()=>{video.playCalls=(video.playCalls||0)+1;return Promise.reject(Object.assign(new Error('Blocked resume'),{name}));};
    video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');video.pause();
    p.elapse(0);await p.flush();
    assert.equal(video.paused,true);assert.equal(video.playCalls,1);assert.equal(p.body.dataset.playback,'paused');
    assert.match(p.get('playback-note').textContent,/Press play to continue after fullscreen/);
    p.elapse(5000);await p.flush();assert.equal(video.playCalls,1);assert.equal(p.attempts.length,1);assert.equal(p.current.destroyed,undefined);
  }
});

test('fullscreen exit never autoplays idle, failed, suspended, hidden, PiP or expired playback',async()=>{
  for(const reason of ['idle','error','suspended','hidden','pip','expired']){
    const p=await nativeFullscreenPlayer(),video=p.get('video');
    if(reason!=='idle'){p.click('start-watching');p.playing();}
    await p.click('fullscreen');
    video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');
    if(reason==='error'){video.error={code:3};video.emit('error');}
    if(reason==='suspended')p.suspend();
    if(reason==='hidden'){p.document.hidden=true;p.emitDocument('visibilitychange');}
    if(reason==='pip'){p.document.pictureInPictureElement=video;video.emit('enterpictureinpicture');}
    if(reason==='expired')p.elapse(1501);
    video.pause();p.elapse(0);await p.flush();
    assert.equal(video.paused,true,reason);assert.equal(video.playCalls,undefined,reason);
  }
});

test('a channel generation switch cancels scheduled fullscreen playback recovery and ignores late rejection',async()=>{
  const p=await nativeFullscreenPlayer([channel(),channel('310')]),video=p.get('video');
  p.click('start-watching');p.playing();await p.click('fullscreen');
  video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');video.pause();
  p.selectChannel('310');const next=p.current;p.elapse(0);await p.flush();
  assert.equal(video.playCalls,undefined);assert.equal(p.current,next);assert.equal(next.destroyed,undefined);

  p.playing();await p.click('fullscreen');
  let reject;video.play=()=>{video.playCalls=(video.playCalls||0)+1;return new Promise((_,no)=>{reject=no;});};
  video.webkitPresentationMode='inline';video.emit('webkitendfullscreen');video.pause();p.elapse(0);
  assert.equal(video.playCalls,1);p.chooseFeed('cast');const replacement=p.current;
  reject(Object.assign(new Error('Old source stopped'),{name:'AbortError'}));await p.flush();
  assert.equal(p.current,replacement);assert.equal(replacement.url,'/api/channels/310/feeds/cast/playlist.m3u8');
  assert.equal(replacement.destroyed,undefined);assert.equal(p.body.dataset.playback,'loading');assert.equal(p.attempts.length,3);
});

test('manual feed preferences remain independent per channel and preserve audio and theater', async () => {
  const p = await player([channel(), channel('310')], {
    'channel-room:feeds': '{"339":"cast","310":"stream"}',
    'channel-room:volume': '0.42',
    'channel-room:muted': 'true',
  });
  assert.equal(p.get('feed-select').value, 'cast');
  p.click('start-watching');
  assert.equal(p.current.url, '/api/channels/339/feeds/cast/playlist.m3u8');
  p.click('theater');
  p.chooseFeed('stream');
  assert.equal(p.get('video').volume, 0.42);
  assert.equal(p.get('video').muted, true);
  assert.equal(p.body.classList.contains('theater-mode'), true);
  p.selectChannel('310');
  p.chooseFeed('cast');
  p.selectChannel('339');
  assert.equal(p.current.url, '/api/channels/339/feeds/stream/playlist.m3u8');
  p.selectChannel('310');
  assert.equal(p.current.url, '/api/channels/310/feeds/cast/playlist.m3u8');
  assert.deepEqual(JSON.parse(p.storage.get('channel-room:feeds')), { '339': 'stream', '310': 'cast' });
  assert.equal(p.storage.get('channel-room:theater'), 'true');
});

test('fatal failures try each enabled feed once without overwriting the manual preference', async () => {
  const p = await player();
  p.chooseFeed('stream');
  assert.equal(p.get('feed-select').children[1].disabled, true);
  assert.match(p.get('feed-select').children[1].textContent, /unavailable/);
  const attempts = p.attempts.length;
  p.chooseFeed('blocked');
  assert.equal(p.attempts.length, attempts, 'a disabled option cannot start playback');
  p.fatal({ type: 'network', details: 'manifestLoadError' });
  assert.equal(p.current.url, '/api/channels/339/feeds/cast/playlist.m3u8');
  assert.equal(p.get('feed-select').value, 'cast');
  assert.equal(JSON.parse(p.storage.get('channel-room:feeds'))['339'], 'stream');
  p.fatal();
  assert.equal(p.get('error-overlay').hidden, false);
  assert.equal(p.get('loading-overlay').hidden, true);
  assert.match(p.get('error-detail').textContent, /available feeds have been tried/);
  assert.equal(p.timers.size, 0);
  p.fatal();
  p.elapse(120000);
  assert.equal(p.attempts.length, 2, 'terminal errors do not restart exhausted feeds');
  p.click('retry');
  assert.equal(p.current.url, '/api/channels/339/feeds/cast/playlist.m3u8', 'retry targets the displayed feed');
  p.click('next-feed');
  assert.equal(p.current.url, '/api/channels/339/feeds/stream/playlist.m3u8');
});

test('a manual Cartoon Network Player 2 choice is requested first and a fast fallback explains both attempts', async () => {
  const p = await player();
  p.chooseFeed('cast');
  assert.equal(p.current.url, '/api/channels/339/feeds/cast/playlist.m3u8');
  assert.equal(p.get('feed-select').value, 'cast');
  p.fatal({ type: 'network', details: 'manifestLoadError' });
  assert.equal(p.current.url, '/api/channels/339/feeds/stream/playlist.m3u8');
  assert.match(p.get('loading-text').textContent, /Player 2 failed; trying Player 1/);
  assert.match(p.get('playback-note').textContent, /Player 2 failed; trying Player 1/);
  p.get('video').emit('waiting');
  assert.match(p.get('loading-text').textContent, /Player 2 failed; buffering Player 1/);
  assert.match(p.get('playback-note').textContent, /Player 2 failed; waiting for Player 1/);
  p.fatal({ type: 'network', details: 'fragLoadError' });
  assert.match(p.get('playback-note').textContent, /Player 2 failed; reconnecting to Player 1/);
  p.elapse(1500);
  assert.equal(p.get('feed-select').value, 'stream', 'the selector describes the active attempt');
  assert.equal(JSON.parse(p.storage.get('channel-room:feeds'))['339'], 'cast', 'fallback never replaces the manual preference');
  p.fatal({ type: 'network', details: 'manifestLoadError' });
  assert.match(p.get('error-detail').textContent, /Player 2 → Player 1/);
  assert.equal(p.attempts.length, 2);
  p.selectChannel('339');
  assert.equal(p.current.url, '/api/channels/339/feeds/cast/playlist.m3u8', 'returning to the channel still honors the saved Player 2 choice');
});

test('fallback history follows actual requests across additional configured feeds and clears on playback', async () => {
  const p = await player([channel('339', { feeds: [
    { id: 'stream', label: 'Player 1' }, { id: 'cast', label: 'Player 2' }, { id: 'plus', label: 'Player 4' },
  ] })]);
  p.chooseFeed('cast');
  p.fatal();
  p.fatal();
  assert.equal(p.current.url, '/api/channels/339/feeds/plus/playlist.m3u8');
  assert.match(p.get('playback-note').textContent, /Player 1 failed; trying Player 4/);
  p.playing();
  assert.equal(p.get('playback-note').textContent, 'Watching live · Player 4');
  p.get('video').emit('waiting');
  assert.equal(p.get('playback-note').textContent, 'Waiting for Player 4', 'success clears the obsolete failure explanation');
  p.fatal();
  assert.match(p.get('error-detail').textContent, /Player 2 → Player 1 → Player 4/);
  assert.equal(p.attempts.length, 3);
  assert.equal(JSON.parse(p.storage.get('channel-room:feeds'))['339'], 'cast');
});

test('network retries and media recovery are bounded before advancing feeds', async () => {
  const p = await player();
  p.click('start-watching');
  const primary = p.current;
  p.fatal({ type: 'network', details: 'fragLoadError' });
  p.elapse(1500);
  p.fatal({ type: 'network', details: 'fragLoadError' });
  p.elapse(3000);
  assert.equal(primary.restarts, 2);
  assert.equal(p.attempts.length, 1);
  p.fatal({ type: 'network', details: 'fragLoadError' });
  const alternate = p.current;
  assert.equal(p.attempts.length, 2);
  assert.equal(primary.destroyed, true);
  p.fatal({ type: 'media' });
  assert.equal(alternate.recoveries, 1);
  p.fatal({ type: 'media' });
  assert.equal(p.get('error-overlay').hidden, false);
  p.elapse(120000);
  assert.equal(p.attempts.length, 2);
});

test('events and queued retry callbacks from a previous channel cannot interrupt the new channel', async () => {
  const p = await player([channel(), channel('310')]);
  p.click('start-watching');
  const old = p.current;
  p.fatal({ type: 'network', details: 'fragLoadError' });
  const oldCallbacks = [...p.timers.values()].map(timer => timer.callback);
  p.selectChannel('310');
  const current = p.current;
  const plays = p.get('video').playCalls || 0;
  old.emit('error', { fatal: true, type: 'network', details: 'manifestLoadError' });
  old.emit('manifest');
  for (const callback of oldCallbacks) callback();
  assert.equal(p.current, current);
  assert.equal(p.attempts.length, 2);
  assert.equal(p.get('video').playCalls || 0, plays);
  assert.equal(old.restarts || 0, 0);
  assert.equal(p.get('now-title').textContent, 'Comedy Central');
  assert.equal(p.get('feed-select').value, 'stream');
  assert.equal(p.get('error-overlay').hidden, true);
});

test('startup and repeated buffering have a finite deadline and exhausted feeds stay stopped', async () => {
  const p = await player();
  p.click('start-watching');
  p.elapse(35000);
  assert.equal(p.current.url, '/api/channels/339/feeds/cast/playlist.m3u8');
  p.playing();
  p.elapse(20000);
  p.get('video').emit('waiting');
  p.elapse(4999);
  assert.equal(p.get('error-overlay').hidden, true);
  p.get('video').emit('waiting');
  p.elapse(1);
  assert.equal(p.get('error-overlay').hidden, false, 'buffering events cannot extend the last progress deadline');
  p.elapse(120000);
  assert.equal(p.attempts.length, 2);
});

test('five enabled feeds exhaust in order within one manual and four shorter automatic startup deadlines', async () => {
  const p = await player([channel('339', { feeds: [
    { id: 'stream', label: 'Player 1' },
    { id: 'blocked', label: 'Blocked player', enabled: false, reason: 'Provider unavailable' },
    { id: 'cast', label: 'Player 2' }, { id: 'plus', label: 'Player 4' },
    { id: 'casting', label: 'Player 5' }, { id: 'kso', label: 'Player 6' },
  ] })]);
  p.chooseFeed('stream');
  p.elapse(20000);
  p.get('video').emit('waiting');
  p.elapse(14999);
  assert.equal(p.attempts.length, 1, 'the initial manual attempt retains its 35-second startup allowance');
  p.elapse(1);
  for (const [index, feed] of ['cast', 'plus', 'casting', 'kso'].entries()) {
    const attempt = p.current;
    assert.equal(attempt.url, `/api/channels/339/feeds/${feed}/playlist.m3u8`);
    p.elapse(5000); p.get('video').emit('waiting');
    p.elapse(5000); p.get('video').emit('waiting');
    p.elapse(4999); p.get('video').emit('waiting');
    assert.equal(p.current, attempt, 'automatic startup gets the complete 15-second allowance');
    p.elapse(1);
    if (index < 3) assert.equal(attempt.destroyed, true, 'waiting events cannot extend automatic startup');
  }
  assert.deepEqual(p.attempts.map(attempt => attempt.url), ['stream', 'cast', 'plus', 'casting', 'kso'].map(feed => `/api/channels/339/feeds/${feed}/playlist.m3u8`));
  assert.equal(p.get('error-overlay').hidden, false);
  assert.match(p.get('error-detail').textContent, /Player 1 → Player 2 → Player 4 → Player 5 → Player 6/);
  assert.equal(JSON.parse(p.storage.get('channel-room:feeds'))['339'], 'stream');
  assert.equal(p.timers.size, 0);
  p.elapse(120000);
  assert.equal(p.attempts.length, 5, 'exhausted feeds never restart themselves');
});

test('a new manual choice after automatic fallback restores the full manual startup allowance', async () => {
  const p = await player([channel('339', { feeds: [
    { id: 'stream', label: 'Player 1' }, { id: 'cast', label: 'Player 2' }, { id: 'plus', label: 'Player 4' },
  ] })]);
  p.click('start-watching'); p.fatal();
  assert.equal(p.get('feed-select').value, 'cast');
  p.chooseFeed('plus');
  const manual = p.current;
  p.elapse(20000); p.get('video').emit('waiting');
  p.elapse(14999);
  assert.equal(p.current, manual);
  p.elapse(1);
  assert.equal(p.current.url, '/api/channels/339/feeds/stream/playlist.m3u8');
  assert.equal(JSON.parse(p.storage.get('channel-room:feeds'))['339'], 'plus');
});

test('real playback progress refreshes the deadline while a user pause never triggers failover', async () => {
  const p = await player();
  p.click('start-watching');
  p.playing();
  p.elapse(20000);
  p.get('video').currentTime = 4;
  p.get('video').emit('timeupdate');
  p.elapse(20000);
  assert.equal(p.attempts.length, 1);
  p.get('video').pause();
  p.elapse(120000);
  assert.equal(p.attempts.length, 1);
  assert.equal(p.get('state-text').textContent, 'Paused');
  p.click('play-toggle');
  p.playing();
  p.elapse(20000);
  assert.equal(p.attempts.length, 1, 'resuming after a long pause gets a fresh progress deadline');
});

test('disabled or removed stored preferences fall back safely and a legacy channel keeps its old route', async () => {
  for (const preference of ['blocked', 'removed']) {
    const p = await player([channel()], { 'channel-room:feeds': JSON.stringify({ '339': preference }) });
    assert.equal(p.get('feed-select').value, 'stream');
    p.click('start-watching');
    assert.equal(p.current.url, '/api/channels/339/feeds/stream/playlist.m3u8');
  }
  const legacy = await player([{ id: '339', name: 'Cartoon Network' }]);
  assert.equal(legacy.get('feed-select').disabled, true);
  legacy.click('start-watching');
  assert.equal(legacy.current.url, '/api/channels/339/playlist.m3u8');
});

test('a channel with no enabled feeds shows an error without making a request or scheduling retries', async () => {
  const p = await player([channel('339', { feeds: [{ id: 'blocked', label: 'Blocked', enabled: false }] })]);
  p.click('start-watching');
  assert.equal(p.attempts.length, 0);
  assert.equal(p.timers.size, 0);
  assert.equal(p.get('error-overlay').hidden, false);
  assert.match(p.get('error-detail').textContent, /No playable feeds/);
  assert.equal(p.get('next-feed').hidden, true);
});

test('mute and guide shortcuts ignore editing, modifiers, repeats and already-handled keyboard events', async () => {
  const p = await player([channel()], {}, { guide: true });
  assert.equal(p.get('video').muted, false);
  assert.equal(p.key('m').defaultPrevented, true);
  assert.equal(p.get('video').muted, true);
  assert.equal(p.storage.get('channel-room:muted'), 'true');
  p.key('M');
  assert.equal(p.get('video').muted, false);
  const editor = p.get('text-editor'); editor.editable = true;
  for (const extra of [{ target: editor }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { repeat: true }, { isComposing: true }, { defaultPrevented: true }]) {
    p.key('m', extra); p.key('g', extra);
  }
  assert.equal(p.get('video').muted, false);
  assert.equal(p.guide.toggles, 0);
  p.key('g');
  assert.equal(p.guide.isOpen(), true);
  p.key('G');
  assert.equal(p.guide.isOpen(), false);
});

test('Escape closes the guide before exiting theater mode and restores theater control focus afterward', async () => {
  const p = await player([channel()], {}, { guide: true });
  p.click('theater'); p.key('g');
  assert.equal(p.body.classList.contains('theater-mode'), true);
  assert.equal(p.key('Escape').defaultPrevented, true);
  assert.equal(p.guide.closes, 1);
  assert.equal(p.body.classList.contains('theater-mode'), true);
  p.key('Escape');
  assert.equal(p.body.classList.contains('theater-mode'), false);
  assert.equal(p.document.activeElement, p.get('theater'));
});

test('guide tuning uses configured channels while preserving audio, preferred feeds and theater mode', async () => {
  const p = await player([channel(), channel('310')], { 'channel-room:feeds': '{"310":"cast"}', 'channel-room:volume': '0.42', 'channel-room:muted': 'true' }, { guide: true });
  p.click('theater'); p.guideTune('310');
  assert.equal(p.current.url, '/api/channels/310/feeds/cast/playlist.m3u8');
  assert.equal(p.get('video').muted, true);
  assert.equal(p.get('video').volume, 0.42);
  assert.equal(p.body.classList.contains('theater-mode'), true);
  p.guideTune('not-configured');
  assert.equal(p.attempts.length, 1, 'unrecognized guide channels cannot start an arbitrary source');
});

function archiveChannel() {
  return channel('1054', { name: 'Adult Swim Archive', playbackType: 'file', defaultFeed: 'spelunkr', feeds: [{ id: 'spelunkr', label: 'Spelunkr 54' }] });
}
function archiveDescriptor(extras = {}) {
  return { type: 'file', url: 'https://archive.org/download/example-recording/block.mp4',
    startTime: 45, trimStart: 20, trimEnd: 145, serverTime: 100000, endsAt: 200000,
    programTitle: 'Example Adult Swim Block', ...extras };
}
const jsonResponse = data => ({ ok: true, json: async () => data });

test('archive startup keeps one named loader through seek playing/waiting storms until advancing playback',async()=>{
  const p=await player([archiveChannel()],{}, {fetchImpl:url=>url.endsWith('/playback')?jsonResponse(archiveDescriptor()):undefined});
  p.click('start-watching');await p.flush();const video=p.get('video');
  video.duration=200;video.readyState=1;video.seeking=true;video.emit('loadedmetadata');
  const message=p.get('loading-text').textContent;
  assert.match(message,/Loading Example Adult Swim Block/);
  for(let index=0;index<8;index++){p.playing();video.emit('waiting');video.pause();p.elapse(30);assert.equal(p.get('loading-overlay').hidden,false);assert.equal(p.get('loading-text').textContent,message);}
  assert.equal(video.playCalls,undefined,'initial playback waits for the archive seek to finish');
  video.seeking=false;video.readyState=3;video.emit('seeked');p.playing();p.elapse(250);
  assert.equal(p.get('loading-overlay').hidden,false,'a playing event without advancing frames cannot dismiss startup');
  p.elapse(250);video.currentTime+=.25;video.emit('timeupdate');p.elapse(199);
  assert.equal(p.get('loading-overlay').hidden,false);
  p.elapse(1);assert.equal(p.get('loading-overlay').hidden,true);assert.equal(video.playCalls,1);
});

test('queued startup pauses preserve the loader while explicit Pause cancels a pending archive seek autoplay',async()=>{
  const p=await player([archiveChannel()],{}, {fetchImpl:url=>url.endsWith('/playback')?jsonResponse(archiveDescriptor()):undefined});
  p.click('start-watching');await p.flush();const video=p.get('video');
  video.pause();assert.equal(p.get('loading-overlay').hidden,false,'a queued load/reset pause is not a deliberate pause');
  video.duration=200;video.readyState=1;video.seeking=true;video.emit('loadedmetadata');p.playing();
  p.click('play-toggle');assert.equal(video.paused,true);assert.equal(p.get('loading-overlay').hidden,true);
  video.seeking=false;video.readyState=3;video.emit('seeked');await p.flush();
  assert.equal(video.playCalls,undefined,'late seek completion cannot override explicit Pause');
});

test('duplicate archive metadata never repositions or replays an already positioned recording',async()=>{
  const p=await player([archiveChannel()],{}, {fetchImpl:url=>url.endsWith('/playback')?jsonResponse(archiveDescriptor()):undefined});
  p.click('start-watching');await p.flush();const video=p.get('video');video.duration=200;video.emit('loadedmetadata');
  p.elapse(1000);video.currentTime=70;video.emit('loadedmetadata');video.emit('loadedmetadata');
  assert.equal(video.currentTime,70);assert.equal(video.playCalls,1);
});

test('explicit Pause before archive metadata stays authoritative until another explicit Play',async()=>{
  const p=await player([archiveChannel()],{}, {fetchImpl:url=>url.endsWith('/playback')?jsonResponse(archiveDescriptor()):undefined});
  p.click('start-watching');await p.flush();const video=p.get('video');
  p.click('play-toggle');assert.equal(video.playCalls,1);p.click('play-toggle');
  assert.equal(p.body.dataset.playback,'paused');assert.equal(p.get('play-toggle').attributes['aria-label'],'Play');
  video.duration=200;video.readyState=3;video.emit('loadedmetadata');video.emit('seeked');await p.flush();
  assert.equal(video.paused,true);assert.equal(video.playCalls,1,'metadata and seek completion cannot undo deliberate Pause');
  p.click('play-toggle');await p.flush();assert.equal(video.playCalls,2);assert.equal(video.paused,false);
});

async function archiveWithProgress(){
  const p=await player([archiveChannel(),channel()],{}, {fetchImpl:url=>url.endsWith('/playback')?jsonResponse(archiveDescriptor()):undefined});
  p.selectChannel('1054');await p.flush();const video=p.get('video');video.duration=200;video.emit('loadedmetadata');p.playing();
  p.elapse(1000);video.currentTime+=1;video.emit('timeupdate');p.elapse(200);
  assert.equal(p.get('loading-overlay').hidden,true);return p;
}

test('short rebuffer bursts never paint while sustained buffering paints once and clears on progress',async()=>{
  const p=await archiveWithProgress(),video=p.get('video');
  video.emit('waiting');assert.equal(p.body.dataset.playback,'buffering','stalled eligibility changes immediately');
  p.elapse(40);p.playing();p.elapse(300);assert.equal(p.get('loading-overlay').hidden,true);
  video.emit('waiting');p.elapse(249);assert.equal(p.get('loading-overlay').hidden,true);
  p.elapse(1);assert.equal(p.get('loading-overlay').hidden,false);const text=p.get('loading-text').textContent;
  p.playing();p.elapse(100);video.emit('waiting');assert.equal(p.get('loading-overlay').hidden,false);assert.equal(p.get('loading-text').textContent,text);
  p.elapse(250);video.currentTime+=.25;video.emit('timeupdate');p.elapse(200);
  assert.equal(p.get('loading-overlay').hidden,true);assert.equal(p.body.dataset.playback,'playing','real progress recovers a missing playing notification');
});

test('loading presentation timers cannot outlive a source switch, genuine error or native suspension',async()=>{
  for(const reason of ['source','error','suspend']){
    const p=await archiveWithProgress(),video=p.get('video');video.emit('waiting');
    if(reason==='source')p.selectChannel('339');
    if(reason==='error'){video.error={code:3};video.emit('error');}
    if(reason==='suspend')p.suspend();
    const text=p.get('loading-text').textContent;p.elapse(1000);
    if(reason==='source'){assert.equal(p.get('loading-text').textContent,text);assert.match(text,/Cartoon Network/);}
    else assert.equal(p.get('loading-overlay').hidden,true,reason);
    if(reason==='error')assert.equal(p.get('error-overlay').hidden,false);
  }
});

test('waiting without a timeupdate resets working-feed qualification before playback resumes',async()=>{
  const p=await player([channel()],{}, {library:{createFeedMemory:library.createFeedMemory}}),video=p.get('video');
  p.click('start-watching');p.playing();
  for(let position=2;position<=8;position+=2){p.elapse(2000);video.currentTime=position;video.emit('timeupdate');}
  video.emit('waiting');p.playing();
  for(let position=10;position<=12;position+=2){p.elapse(2000);video.currentTime=position;video.emit('timeupdate');}
  assert.equal(p.storage.has(library.SUCCESS_FEEDS_KEY),false,'eight seconds before a stall cannot combine with four seconds after it');
  for(let position=14;position<=18;position+=2){p.elapse(2000);video.currentTime=position;video.emit('timeupdate');}
  assert.equal(JSON.parse(p.storage.get(library.SUCCESS_FEEDS_KEY)).feeds['339'],'stream');
});

test('archive playback uses the bounded descriptor and seeks to its rotation position after metadata arrives', async () => {
  const descriptor = archiveDescriptor();
  const p = await player([archiveChannel()], {}, { fetchImpl: url => url.endsWith('/playback') ? jsonResponse(descriptor) : undefined });
  p.click('start-watching');
  await p.flush();
  assert.equal(p.attempts.length, 0, 'archive files never go through the HLS resolver');
  assert.equal(p.requests.at(-1).url, '/api/channels/1054/playback');
  assert.equal(p.get('video').src, descriptor.url);
  assert.equal(p.get('video').preload, 'metadata');
  assert.equal(p.get('video').playCalls || 0, 0, 'the player waits until it can seek');
  p.elapse(2000);
  p.get('video').duration = 200;
  p.get('video').emit('loadedmetadata');
  assert.equal(p.get('video').currentTime, 47, 'metadata delay advances the offset instead of replaying old content');
  assert.equal(p.get('video').playCalls, 1);
  p.playing();
  assert.equal(p.get('state-text').textContent, 'Archive');
  assert.match(p.get('playback-note').textContent, /Example Adult Swim Block.*Charliflix rotation/);
  assert.match(p.get('go-live').title, /archive rotation/);
});

test('slow archive startup gets its own deadline and first playback starts a fresh progress window', async () => {
  const p = await player([archiveChannel()], {}, { fetchImpl: url => url.endsWith('/playback') ? jsonResponse(archiveDescriptor({ trimEnd: 1045, endsAt: 1100000 })) : undefined });
  p.click('start-watching'); await p.flush();
  p.elapse(45000);
  p.get('video').emit('waiting');
  assert.equal(p.get('error-overlay').hidden, true, 'archive loading can exceed live-feed startup limits');
  p.get('video').duration = 1200;
  p.get('video').emit('loadedmetadata'); p.playing();
  p.elapse(0);
  assert.equal(p.get('error-overlay').hidden, true, 'starting video cannot immediately time out against the tune timestamp');
  assert.equal(p.get('state-text').textContent, 'Archive');
  p.elapse(59999);
  p.get('video').emit('waiting'); p.playing();
  assert.equal(p.get('error-overlay').hidden, true);
  p.elapse(1);
  assert.equal(p.get('error-overlay').hidden, false, 'repeated events without video progress cannot extend the archive stall deadline');
});

test('an archive that starts after the finite startup timeout clears its error and remains playable', async () => {
  const p = await player([archiveChannel()], {}, { fetchImpl: url => url.endsWith('/playback') ? jsonResponse(archiveDescriptor({ trimEnd: 1045, endsAt: 1100000 })) : undefined });
  p.click('start-watching'); await p.flush();
  p.elapse(119999); p.get('video').emit('waiting');
  assert.equal(p.get('error-overlay').hidden, true);
  p.elapse(1);
  assert.equal(p.get('error-overlay').hidden, false, 'a genuinely unresponsive recording still has a finite timeout');
  p.elapse(10000);
  const video = p.get('video'); video.duration = 1200;
  video.emit('loadedmetadata');
  video.readyState = 3; video.emit('timeupdate');
  assert.equal(p.get('error-overlay').hidden, false, 'the initial seek alone is not evidence of playback');
  p.playing(); p.elapse(0);
  assert.equal(p.get('error-overlay').hidden, true);
  assert.equal(p.get('loading-overlay').hidden, true);
  assert.equal(p.get('state-text').textContent, 'Archive');
  assert.equal(p.get('go-live').disabled, false);
  p.elapse(20000); video.currentTime += 20; video.emit('timeupdate');
  p.elapse(20000);
  assert.equal(p.get('error-overlay').hidden, true);
});

test('resuming a paused archive retains its full buffering allowance', async () => {
  const p = await player([archiveChannel()], {}, { fetchImpl: url => url.endsWith('/playback') ? jsonResponse(archiveDescriptor({ trimEnd: 1045, endsAt: 1100000 })) : undefined });
  p.click('start-watching'); await p.flush();
  p.get('video').duration = 1200; p.get('video').emit('loadedmetadata'); p.playing();
  p.click('play-toggle'); p.elapse(10000); p.click('play-toggle');
  p.elapse(59999);
  assert.equal(p.get('error-overlay').hidden, true);
  p.elapse(1);
  assert.equal(p.get('error-overlay').hidden, false);
});

test('real archive progress recovers a stall without another playing event and restores block transitions', async () => {
  let calls = 0;
  const p = await player([archiveChannel()], {}, { fetchImpl: url => {
    if (!url.endsWith('/playback')) return undefined;
    calls++;
    return jsonResponse(archiveDescriptor({ trimEnd: 1045, endsAt: 300000 }));
  } });
  p.click('start-watching'); await p.flush();
  const video = p.get('video'); video.duration = 1200;
  video.emit('loadedmetadata'); p.playing();
  p.elapse(60000);
  assert.equal(p.get('error-overlay').hidden, false);
  for (const extra of [{ seeking: true }, { readyState: 1 }, { paused: true }, { error: { code: 3 } }]) {
    Object.assign(video, { seeking: false, readyState: 3, paused: false, error: null }, extra);
    video.currentTime += 0.1; video.emit('timeupdate');
    assert.equal(p.get('error-overlay').hidden, false, 'unplayable media events cannot dismiss the error');
  }
  Object.assign(video, { seeking: false, readyState: 3, paused: false, error: null });
  video.currentTime += 0.25; video.emit('timeupdate'); p.elapse(0);
  assert.equal(p.get('error-overlay').hidden, true);
  assert.equal(p.get('state-text').textContent, 'Archive');
  assert.match(p.get('playback-note').textContent, /Charliflix rotation/);
  for (let i = 0; i < 6; i++) { p.elapse(20000); video.currentTime += 20; video.emit('timeupdate'); }
  p.elapse(20000); await p.flush();
  assert.equal(calls, 2, 'recovery rearms the automatic archive block transition');
});

test('hard archive errors and native suspension cannot be dismissed by late media events', async () => {
  const p = await player([archiveChannel()], {}, { fetchImpl: url => url.endsWith('/playback') ? jsonResponse(archiveDescriptor()) : undefined });
  p.click('start-watching'); await p.flush();
  const video = p.get('video'); video.duration = 40; video.emit('loadedmetadata');
  p.playing(); video.currentTime = 30; video.emit('timeupdate');
  assert.equal(p.get('error-overlay').hidden, false);
  assert.match(p.get('error-detail').textContent, /shorter than its published schedule/);
  p.click('retry'); await p.flush();
  p.suspend(); p.playing(); video.currentTime = 46; video.emit('timeupdate');
  assert.equal(p.get('state-text').textContent, 'Connecting');
  assert.equal(p.timers.size, 0, 'late playing cannot restart watchdogs in the background');
});

test('changing channels aborts an old archive request and ignores a late response', async () => {
  let complete;
  const response = new Promise(resolve => { complete = resolve; });
  const p = await player([archiveChannel(), channel()], {}, { fetchImpl: url => url.endsWith('/playback') ? response : undefined });
  p.selectChannel('1054');
  const request = p.requests.at(-1);
  assert.equal(request.signal.aborted, false);
  p.selectChannel('339');
  assert.equal(request.signal.aborted, true);
  const live = p.current;
  assert.equal(live.url, '/api/channels/339/feeds/stream/playlist.m3u8');
  complete(jsonResponse(archiveDescriptor()));
  await p.flush();
  assert.equal(p.get('video').src, '', 'a stale descriptor cannot assign its media URL after a tune');
  assert.equal(p.current, live);
  assert.equal(p.get('now-title').textContent, 'Cartoon Network');
  assert.equal(p.get('error-overlay').hidden, true);
});

test('archive playback advances at the wall-clock deadline even with remaining video and refreshes at trimEnd', async () => {
  for (const trigger of ['deadline', 'trim']) {
    let calls = 0;
    const p = await player([archiveChannel()], {}, { fetchImpl: url => {
      if (!url.endsWith('/playback')) return undefined;
      return jsonResponse(archiveDescriptor({ serverTime: calls ? 102000 : 100000, endsAt: calls++ ? 202000 : 102000 }));
    } });
    p.click('start-watching'); await p.flush();
    p.get('video').emit('loadedmetadata'); p.playing();
    if (trigger === 'deadline') {
      p.elapse(1999);
      assert.equal(calls, 1);
      p.elapse(1);
    } else {
      p.get('video').currentTime = 144.9;
      p.get('video').emit('timeupdate');
      assert.equal(calls, 1);
      p.get('video').currentTime = 145;
      p.get('video').emit('timeupdate');
    }
    await p.flush();
    assert.equal(calls, 2, `${trigger} gets a fresh current programme instead of playing beyond the trim`);
    assert.equal(p.get('video').paused, true, 'the next programme seeks before playing');
    assert.equal(p.get('error-overlay').hidden, true);
    assert.equal(p.attempts.length, 0);
  }
});

test('pausing beyond an archive deadline waits for play then fetches the current rotation', async () => {
  let calls = 0;
  const p = await player([archiveChannel()], {}, { fetchImpl: url => {
    if (!url.endsWith('/playback')) return undefined;
    return jsonResponse(archiveDescriptor(calls++ ? { serverTime: 150000, endsAt: 250000, startTime: 90 } : { endsAt: 102000 }));
  } });
  p.click('start-watching'); await p.flush();
  p.get('video').emit('loadedmetadata'); p.playing();
  p.click('play-toggle');
  p.elapse(50000); await p.flush();
  assert.equal(calls, 1, 'paused playback never retunes in the background');
  assert.equal(p.get('state-text').textContent, 'Paused');
  p.click('play-toggle'); await p.flush();
  assert.equal(calls, 2, 'resume does not replay an expired programme');
  p.get('video').emit('loadedmetadata');
  assert.equal(p.get('video').currentTime, 90);
  assert.equal(p.get('video').playCalls, 2);
});

test('invalid archive descriptors fail without assigning an arbitrary media source or starting HLS', async () => {
  for (const extras of [
    { url: 'https://elsewhere.example/download/block.mp4' },
    { url: 'http://archive.org/download/block.mp4' },
    { url: 'https://user:pass@archive.org/download/block.mp4' },
    { url: 'https://archive.org:8443/download/block.mp4' },
    { url: 'https://archive.org/download/block.mp4?token=unknown' },
    { url: 'https://archive.org/download/block.mp4#fragment' },
    { url: 'https://archive.org/arbitrary/block.mp4' },
    { url: 'https://archive.org/download/playlist.m3u8' },
    { type: 'other' }, { startTime: 19 }, { startTime: 145 }, { trimStart: -1 },
    { trimEnd: 172801 }, { serverTime: null }, { endsAt: 100000 },
  ]) {
    const p = await player([archiveChannel()], {}, { fetchImpl: url => url.endsWith('/playback') ? jsonResponse(archiveDescriptor(extras)) : undefined });
    p.click('start-watching'); await p.flush();
    assert.equal(p.get('video').src, '', JSON.stringify(extras));
    assert.equal(p.get('error-overlay').hidden, false);
    assert.match(p.get('error-detail').textContent, /archive recording could not be loaded/);
    assert.equal(p.attempts.length, 0);
    assert.equal(p.timers.size, 0, 'an invalid descriptor cannot start an unbounded retry loop');
  }
});

test('archive metadata rejects recordings shorter than the rotation position', async () => {
  const p = await player([archiveChannel()], {}, { fetchImpl: url => url.endsWith('/playback') ? jsonResponse(archiveDescriptor()) : undefined });
  p.click('start-watching'); await p.flush();
  p.get('video').duration = 40;
  p.get('video').emit('loadedmetadata');
  assert.equal(p.get('error-overlay').hidden, false);
  assert.match(p.get('error-detail').textContent, /shorter than its published schedule/);
  assert.equal(p.get('video').playCalls || 0, 0);
});

test('native Android Back closes the guide then theater before returning control to the shell', async () => {
  const p = await player([channel()], {}, { guide: true });
  assert.equal(p.back(), false);
  p.click('theater'); p.key('g');
  assert.equal(p.back(), true);
  assert.equal(p.guide.closes, 1);
  assert.equal(p.body.classList.contains('theater-mode'), true);
  assert.equal(p.back(), true);
  assert.equal(p.body.classList.contains('theater-mode'), false);
  assert.equal(p.back(), false);
});

test('native suspension prevents a pending HLS manifest from autoplaying until explicit Play resumes loading', async () => {
  const p = await player();
  p.click('start-watching');
  const live = p.current;
  p.suspend();
  assert.equal(live.stopped, true);
  assert.equal(p.get('video').paused, true);
  live.emit('manifest');
  await p.flush();
  assert.equal(p.get('video').playCalls || 0, 0, 'a late manifest cannot restart sound or playback in the background');
  assert.equal(live.restarts || 0, 0);
  assert.equal(p.timers.size, 0, 'suspension cancels the playback deadline');
  p.click('play-toggle');
  assert.equal(p.get('video').playCalls, 1);
  assert.equal(live.restarts, 1, 'explicit Play restarts the stopped HLS loader');
  assert.equal(p.get('video').paused, false);
});

test('native suspension prevents a late archive descriptor and metadata from autoplaying until explicit Play', async () => {
  let complete;
  const response = new Promise(resolve => { complete = resolve; });
  const p = await player([archiveChannel()], {}, { fetchImpl: url => url.endsWith('/playback') ? response : undefined });
  p.click('start-watching');
  p.suspend();
  complete(jsonResponse(archiveDescriptor()));
  await p.flush();
  p.get('video').duration = 200;
  p.get('video').emit('loadedmetadata');
  await p.flush();
  assert.equal(p.get('video').currentTime, 45, 'the descriptor can prepare the correct offset');
  assert.equal(p.get('video').playCalls || 0, 0, 'the metadata callback cannot override native suspension');
  assert.equal(p.get('video').paused, true);
  assert.equal(p.timers.size, 0);
  p.click('play-toggle');
  assert.equal(p.get('video').playCalls, 1);
  assert.equal(p.get('video').paused, false);
  assert.equal(p.attempts.length, 0);
});

test('watched tracking counts only advancing playback and excludes pauses, seeks, missing episode data and old channel samples', async () => {
  const records = []; let flushes = 0;
  const p = await player([channel(), channel('310')], {}, { guide: true, history: { recordCoverage: (...args) => records.push(args), flush: () => flushes++ } });
  const programme = { title:'Show', subtitle:'Episode', channelId:'339', start:100000, end:200000 };
  p.programmes({ '339': programme }); p.click('start-watching'); p.playing();
  const video = p.get('video');
  video.emit('timeupdate'); p.elapse(2000); video.currentTime = 2; video.emit('timeupdate');
  assert.deepEqual(records.map(record => record.slice(1)), [[100000,102000]]);
  p.elapse(2000); video.currentTime = 10; video.emit('timeupdate');
  assert.equal(records.length, 1, 'a large media seek earns no watched time');
  video.pause(); p.elapse(10000); video.emit('timeupdate');
  assert.equal(records.length, 1);
  p.click('play-toggle'); p.playing(); video.emit('timeupdate');
  p.elapse(1000); video.currentTime += 1; video.emit('timeupdate');
  assert.equal(records.length, 2);
  p.selectChannel('310'); p.playing(); p.elapse(1000); video.currentTime = 1; video.emit('timeupdate');
  assert.equal(records.length, 2, 'another channel cannot credit the previous episode');
  p.suspend(); p.elapse(1000); video.currentTime += 1; video.emit('timeupdate');
  assert.equal(records.length, 2);
  assert.ok(flushes > 0, 'pause and native suspension flush partial history');
});

test('native PiP hooks report eligibility, keep theater preference independent and respect settings and Back order', async () => {
  let open = false, enabled = true;
  const settings = { isOpen:()=>open, close:()=>{open=false;}, isPictureInPictureEnabled:()=>enabled };
  const p = await player([channel()], {}, { guide: true, settings });
  const video = p.get('video'); video.videoWidth = 640; video.videoHeight = 480;
  assert.equal(p.nativeState().playing, false);
  p.click('start-watching'); p.playing();
  assert.equal(p.nativeState().playing, true);
  assert.equal(p.nativeState().videoWidth, 640);
  enabled=false; assert.equal(p.nativeState().pictureInPictureEnabled, false);
  open=true; p.key('g'); assert.equal(p.guide.isOpen(), false, 'settings captures other modal shortcuts');
  assert.equal(p.back(), true); assert.equal(open,false);
  p.click('theater'); p.key('g'); open=true; p.setPip(true);
  assert.equal(open,false); assert.equal(p.guide.isOpen(), false);
  assert.equal(p.body.classList.contains('picture-in-picture'), true);
  p.setPip(false);
  assert.equal(p.body.classList.contains('picture-in-picture'), false);
  assert.equal(p.body.classList.contains('theater-mode'), true, 'PiP never overwrites the saved theater setting');
  assert.equal(p.storage.get('channel-room:theater'), 'true');
  video.pause(); assert.equal(p.nativeState().playing, false);
});

test('WebKit PiP rechecks metadata support, respects its veto and preserves the main-page controls',async()=>{
  const p=await player([channel()],{}, {navigator:{maxTouchPoints:1,standalone:true}});
  const video=p.get('video'),modes=[];
  let supported=false,standardCalls=0;
  video.webkitPresentationMode='inline';
  video.webkitSupportsPresentationMode=()=>supported;
  video.webkitSetPresentationMode=mode=>{modes.push(mode);video.webkitPresentationMode=mode;video.emit('webkitpresentationmodechanged');};
  p.document.pictureInPictureEnabled=true;video.requestPictureInPicture=async()=>{standardCalls++;};
  p.click('start-watching');p.playing();
  assert.equal(p.get('picture-in-picture').hidden,false);
  assert.equal(p.get('picture-in-picture').disabled,true);
  assert.match(p.get('playback-note').textContent,/Home Screen app\.[\s\S]*Open Charliflix in Safari\./);
  await p.click('picture-in-picture');
  assert.equal(standardCalls,0,'a false WebKit probe must veto the misleading standard API');
  supported=true;video.emit('loadedmetadata');
  assert.equal(p.get('picture-in-picture').disabled,false);
  const hls=p.current;const source=video.src;
  p.click('theater');await p.click('picture-in-picture');
  assert.deepEqual(modes,['picture-in-picture']);
  assert.equal(p.body.classList.contains('web-picture-in-picture'),true);
  assert.equal(p.body.classList.contains('picture-in-picture'),false,'browser PiP must not hide the page controls');
  assert.equal(p.get('picture-in-picture').hidden,false);
  assert.equal(p.get('picture-in-picture').attributes['aria-pressed'],'true');
  video.emit('webkitendfullscreen');
  assert.equal(p.body.classList.contains('web-picture-in-picture'),true,'ending fullscreen during the PiP handoff is not a PiP exit');
  await p.click('picture-in-picture');
  assert.deepEqual(modes,['picture-in-picture','inline']);
  assert.equal(p.body.classList.contains('web-picture-in-picture'),false);
  assert.equal(p.body.classList.contains('theater-mode'),true);
  assert.equal(p.current,hls);assert.equal(hls.destroyed,undefined);assert.equal(video.src,source);
});

test('standard PiP reflects native events and the saved preference without affecting playback',async()=>{
  let enabled=true,exits=0;
  const p=await player([channel()],{}, {settings:{isPictureInPictureEnabled:()=>enabled}});
  const video=p.get('video');video.autoPictureInPicture=false;
  p.document.pictureInPictureEnabled=true;
  video.requestPictureInPicture=async()=>{p.document.pictureInPictureElement=video;video.emit('enterpictureinpicture');};
  p.document.exitPictureInPicture=async()=>{exits++;p.document.pictureInPictureElement=null;video.emit('leavepictureinpicture');};
  p.click('start-watching');p.playing();
  const hls=p.current;
  assert.equal(video.autoPictureInPicture,true,'automatic PiP is only an optional platform hint');
  await p.click('picture-in-picture');
  assert.equal(p.get('picture-in-picture').attributes['aria-label'],'Exit picture in picture');
  assert.equal(p.body.classList.contains('picture-in-picture'),false);
  enabled=false;p.preferenceChanged();await p.flush();
  assert.equal(exits,1);assert.equal(p.document.pictureInPictureElement,null);
  assert.equal(p.get('picture-in-picture').disabled,true);
  assert.equal(video.autoPictureInPicture,false);
  assert.equal(video.paused,false);assert.equal(hls.destroyed,undefined);
});

test('PiP rejection stays recoverable and never claims a floating window was opened',async()=>{
  const p=await player(),video=p.get('video');
  p.document.pictureInPictureEnabled=true;
  video.requestPictureInPicture=async()=>{throw new Error('Not permitted');};
  p.click('start-watching');p.playing();
  await assert.doesNotReject(p.click('picture-in-picture'));
  assert.equal(p.get('picture-in-picture').attributes['aria-pressed'],'false');
  assert.equal(p.get('picture-in-picture').disabled,false);
  assert.match(p.get('playback-note').textContent,/isn’t available right now/);
  assert.equal(p.current.destroyed,undefined);assert.equal(video.paused,false);
});

test('Apple touch fullscreen uses the native video presentation while desktop keeps stage fullscreen',async()=>{
  const p=await player([channel()],{}, {navigator:{maxTouchPoints:1}}),video=p.get('video');
  let native=0,stage=0;
  video.webkitSetPresentationMode=()=>{};
  video.webkitEnterFullscreen=()=>{native++;video.webkitPresentationMode='fullscreen';video.emit('webkitbeginfullscreen');};
  p.get('.stage').requestFullscreen=async()=>{stage++;};
  await p.click('fullscreen');
  assert.equal(native,1);assert.equal(stage,0);assert.equal(video.controls,true);
});

test('hidden playback and delayed progress events cannot falsely advance a healthy feed',async()=>{
  const p=await player();p.click('start-watching');p.playing();
  const hls=p.current,video=p.get('video');
  p.document.hidden=true;p.emitDocument('visibilitychange');
  p.elapse(120000);
  assert.equal(p.attempts.length,1);assert.equal(hls.destroyed,undefined);
  p.document.hidden=false;p.emitDocument('visibilitychange');
  p.elapse(24999);assert.equal(p.attempts.length,1);
  video.currentTime=8;p.elapse(1);
  assert.equal(p.attempts.length,1,'the timer must notice actual playback before a delayed timeupdate event');
  p.elapse(25000);assert.equal(p.attempts.length,2,'a genuine visible stall still tries the next feed');
});

test('BFCache and active PiP retain the engine and guide while ordinary unload cleans up',async()=>{
  const p=await player([channel()],{}, {guide:true});p.click('start-watching');p.playing();
  const hls=p.current,video=p.get('video');
  p.emitWindow('pagehide',{persisted:true});
  assert.equal(hls.destroyed,undefined);assert.equal(p.guide.destroyed,undefined);
  p.emitWindow('pageshow',{persisted:true});
  p.document.pictureInPictureElement=video;video.emit('enterpictureinpicture');
  p.emitWindow('pagehide',{persisted:false});
  assert.equal(hls.destroyed,undefined);assert.equal(p.guide.destroyed,undefined);
  p.document.pictureInPictureElement=null;video.emit('leavepictureinpicture');
  video.pause();p.emitDocument('visibilitychange');p.emitWindow('pageshow',{persisted:true});p.elapse(120000);
  assert.equal(p.attempts.length,1,'returning to a paused page must not resume or retry playback');
  assert.equal(video.paused,true);
  p.emitWindow('pagehide',{persisted:false});
  assert.equal(hls.destroyed,true);assert.equal(p.guide.destroyed,true);
});

test('retained pages keep their pending HLS reconnect and a pending PiP handoff retains the source',async()=>{
  const p=await player();p.click('start-watching');p.playing();const hls=p.current;
  p.fatal({type:'network',details:'fragLoadError'});
  p.emitWindow('pagehide',{persisted:true});p.elapse(1500);
  assert.equal(hls.restarts,1);assert.equal(hls.destroyed,undefined);
  let resolve;
  const video=p.get('video');p.document.pictureInPictureEnabled=true;
  video.requestPictureInPicture=()=>new Promise(done=>{resolve=done;});
  const entering=p.click('picture-in-picture');
  p.emitWindow('pagehide',{persisted:false});
  assert.equal(hls.destroyed,undefined,'pagehide can precede the native PiP event');
  p.document.pictureInPictureElement=video;video.emit('enterpictureinpicture');resolve();await entering;
  assert.equal(p.get('picture-in-picture').attributes['aria-pressed'],'true');
});

test('WebKit void entry retains a brief handoff window until its presentation event or deadline',async()=>{
  for(const completed of [true,false]){
    const p=await player(),video=p.get('video');
    video.webkitPresentationMode='inline';video.webkitSupportsPresentationMode=()=>true;
    video.webkitSetPresentationMode=()=>{};
    p.click('start-watching');p.playing();const hls=p.current;
    await p.click('picture-in-picture');
    p.emitWindow('pagehide',{persisted:false});
    assert.equal(hls.destroyed,undefined,'a void return does not mean native entry has completed');
    if(completed){
      video.webkitPresentationMode='picture-in-picture';video.emit('webkitpresentationmodechanged');
      p.elapse(10001);p.emitWindow('pagehide',{persisted:false});
      assert.equal(hls.destroyed,undefined,'confirmed PiP remains active beyond the handoff deadline');
    }else{
      p.elapse(10001);p.emitWindow('pagehide',{persisted:false});
      assert.equal(hls.destroyed,true,'an unconfirmed handoff cannot prevent teardown indefinitely');
    }
  }
});


async function seekPlayer() {
  const p=await player();p.click('start-watching');
  const video=p.get('video');video.currentTime=100;p.playing();
  video.buffered=timeRanges([[0,200]]);video.seekable=timeRanges([[170,210]]);
  p.current.liveSyncPosition=195;video.currentTime=180;video.emit('timeupdate');
  return p;
}

test('fit toggles cropping without changing playback and restores the saved choice', async()=>{
  const p=await player([],{'charliflix:video-fit':'cover'});
  assert.equal(p.body.classList.contains('video-cover'),true);
  p.click('fit-screen');assert.equal(p.body.classList.contains('video-cover'),false);
  assert.equal(p.storage.get('charliflix:video-fit'),'contain');
  p.click('fit-screen');assert.equal(p.get('fit-screen').attributes['aria-pressed'],'true');
  assert.equal(p.attempts.length,0);
});

test('HLS rewind uses retained video, respects session start and does not force latency catch-up',async()=>{
  const p=await seekPlayer(),video=p.get('video');
  assert.equal(p.current.config.backBufferLength,285);
  assert.equal(p.current.config.maxBufferLength,39);
  assert.equal(p.current.config.liveMaxLatencyDurationCount,Infinity);
  p.click('seek-back');assert.equal(video.currentTime,165,'retained media outside the current playlist remains available');
  assert.equal(p.current.config.maxBufferLength,54,'forward buffer continues fetching the live segments through intentional delay');
  assert.equal(p.current.config.backBufferLength,270,'the total behind-live retention budget remains bounded');
  for(let i=0;i<8;i++)p.click('seek-back');
  assert.equal(video.currentTime,100,'cannot rewind before first playback after tuning');
  assert.equal(p.get('seek-back').disabled,true);
  p.selectChannel('339');assert.equal(p.get('seek-back').disabled,true);
  assert.equal(p.get('seek-forward').disabled,true);
});

test('seeks avoid buffer holes, honor eviction and the five-minute ceiling, and stop at live',async()=>{
  const p=await seekPlayer(),video=p.get('video');
  video.buffered=timeRanges([[0,120],[150,210]]);video.currentTime=155;
  p.click('seek-back');assert.equal(video.currentTime,150.05,'gap target snaps into an actual available range');
  video.buffered=timeRanges([[170,210]]);video.currentTime=185;
  p.click('seek-back');assert.equal(video.currentTime,170.05,'evicted video is unavailable');
  p.current.liveSyncPosition=600;video.buffered=timeRanges([[0,650]]);video.currentTime=310;
  p.click('seek-back');assert.equal(video.currentTime,300,'retention ceiling is five minutes behind live');
  video.currentTime=590;p.click('seek-forward');assert.equal(video.currentTime,600);
  p.click('seek-forward');assert.equal(video.currentTime,600);
  assert.equal(p.get('seek-forward').disabled,true);
  video.currentTime=500;p.click('go-live');assert.equal(video.currentTime,600);
});

test('seeking preserves pause and waits honestly when no buffer exists',async()=>{
  const p=await seekPlayer(),video=p.get('video');
  video.pause();const calls=video.playCalls||0;
  p.elapse(60000);p.click('seek-back');assert.equal(video.currentTime,165);
  assert.equal(video.paused,true);assert.equal(video.playCalls||0,calls);
  p.elapse(120000);assert.equal(p.attempts.length,1);
  video.buffered=timeRanges([]);p.click('seek-back');
  assert.match(p.get('seek-feedback').textContent,/No rewind buffer/);
  assert.equal(video.currentTime,165);
});

function touch(p,x,extras={}) {
  const screen=p.get('screen');
  const event={target:p.get('video'),pointerType:'touch',isPrimary:true,pointerId:1,clientX:x,clientY:100,preventDefault(){},...extras};
  screen.emit('pointerdown',event);screen.emit('pointerup',event);
}
test('double taps seek by side once; swipes, crossed sides, multitouch and synthesized clicks do not',async()=>{
  const p=await seekPlayer(),video=p.get('video');
  touch(p,200);p.elapse(100);touch(p,200);assert.equal(video.currentTime,165);
  p.get('screen').emit('dblclick',{target:video,clientX:200,preventDefault(){}});
  assert.equal(video.currentTime,165,'touch-generated doubleclick cannot seek twice');
  touch(p,600);p.elapse(100);touch(p,600);assert.equal(video.currentTime,180);
  p.elapse(600);touch(p,200);touch(p,600);assert.equal(video.currentTime,180);
  const screen=p.get('screen'),base={target:video,pointerType:'touch',isPrimary:true,pointerId:2,clientY:100,preventDefault(){}};
  screen.emit('pointerdown',{...base,clientX:200});screen.emit('pointerup',{...base,clientX:270});
  touch(p,200);assert.equal(video.currentTime,180,'a swipe resets the double tap');
  screen.emit('pointerdown',{...base,clientX:200});screen.emit('pointerdown',{...base,clientX:220,isPrimary:false});screen.emit('pointerup',{...base,clientX:200});
  touch(p,200);assert.equal(video.currentTime,180,'secondary fingers cancel the gesture');
  p.elapse(600);screen.emit('dblclick',{target:video,clientX:200,preventDefault(){}});assert.equal(video.currentTime,165,'mouse doubleclick also works');
});

test('a deliberate seek grants one fresh buffering deadline without allowing repeated events to extend it',async()=>{
  const p=await seekPlayer();p.elapse(24000);p.click('seek-back');
  p.elapse(24000);assert.equal(p.attempts.length,1);
  p.get('video').emit('waiting');p.elapse(1000);
  assert.equal(p.attempts.length,2,'still fails over if the seek never delivers playback');
});

test('archive rewind stays in its recording after broadcast turnover and LIVE rejoins the rotation',async()=>{
  let calls=0;
  const p=await player([archiveChannel()],{}, {fetchImpl:url=>url.endsWith('/playback')?(calls++,jsonResponse(archiveDescriptor())):undefined});
  p.click('start-watching');await p.flush();const video=p.get('video');
  video.duration=200;video.seekable=timeRanges([[0,200]]);video.emit('loadedmetadata');p.playing();
  for(let i=0;i<9;i++){p.elapse(10000);video.currentTime+=10;video.emit('timeupdate');}
  assert.equal(video.currentTime,135);p.click('seek-back');assert.equal(video.currentTime,120);
  p.elapse(10000);video.currentTime=130;video.emit('timeupdate');await p.flush();
  assert.equal(calls,1,'original wall-clock deadline cannot cut off delayed video');
  video.pause();p.elapse(1000);p.click('play-toggle');await p.flush();assert.equal(calls,1,'resume preserves delayed recording');
  p.click('go-live');await p.flush();assert.equal(calls,2);
});

test('delayed playback credits actual episode time and never marks the current show for an earlier one',async()=>{
  const records=[];
  const p=await player([channel()],{}, {guide:true,history:{recordCoverage:(...args)=>records.push(args),flush(){}}});
  const video=p.get('video');p.click('start-watching');video.currentTime=100;p.current.liveSyncPosition=130;p.playing();
  video.buffered=timeRanges([[100,200]]);
  const programme={title:'Show',subtitle:'Episode',channelId:'339',start:60000,end:200000};p.programmes({'339':programme});
  video.emit('timeupdate');p.elapse(1000);p.current.liveSyncPosition=131;video.currentTime=101;video.emit('timeupdate');
  assert.deepEqual(records.map(record=>record.slice(1)),[[70000,71000]]);
  p.programmes({'339':{...programme,start:100000}});p.elapse(1000);video.currentTime++;p.current.liveSyncPosition++;video.emit('timeupdate');
  assert.equal(records.length,1,'an earlier programme cannot be credited as the current show');
});


test('stepped HLS live-edge updates cannot distort watched episode coverage',async()=>{
  const records=[];
  const p=await player([channel()],{}, {guide:true,history:{recordCoverage:(...args)=>records.push(args),flush(){}}});
  const video=p.get('video');p.click('start-watching');video.currentTime=100;p.current.liveSyncPosition=120;p.playing();
  const programme={title:'Show',subtitle:'Episode',channelId:'339',start:0,end:200000};p.programmes({'339':programme});
  video.emit('timeupdate');
  for(let i=0;i<4;i++){p.elapse(1000);video.currentTime++;if(i===2)p.current.liveSyncPosition+=6;video.emit('timeupdate');}
  assert.deepEqual(records.map(record=>record.slice(1)),[[80000,81000],[81000,82000],[82000,83000],[83000,84000]]);
});

test('buffering at an archive transition cannot cut a rewound recording short',async()=>{
  let calls=0;
  const p=await player([archiveChannel()],{}, {fetchImpl:url=>url.endsWith('/playback')?(calls++,jsonResponse(archiveDescriptor())):undefined});
  p.click('start-watching');await p.flush();const video=p.get('video');video.duration=200;video.seekable=timeRanges([[0,200]]);video.emit('loadedmetadata');p.playing();
  for(let i=0;i<9;i++){p.elapse(10000);video.currentTime+=10;video.emit('timeupdate');}
  p.click('seek-back'); //120, with25s remaining in this recording
  p.elapse(20000);video.currentTime=125;video.emit('timeupdate');
  p.elapse(5000);await p.flush();assert.equal(calls,1,'timer checks actual media progress, not just elapsed wall time');
  video.currentTime=145;video.emit('timeupdate');await p.flush();assert.equal(calls,2);
});


test('native HLS seeks within available ranges and LIVE returns to its edge without Hls.js',async()=>{
  const p=await player([channel()],{}, {nativeHls:true});
  p.click('start-watching');await p.flush();const video=p.get('video');
  video.currentTime=100;p.playing();video.seekable=timeRanges([[0,200]]);video.currentTime=180;video.emit('timeupdate');
  p.click('seek-back');assert.equal(video.currentTime,165);assert.equal(p.attempts.length,0);
  p.click('go-live');assert.equal(video.currentTime,199.9);
  assert.equal(video.paused,false);
});


test('playlist refresh retains live segments while paused and resume skips video lost beyond the retention window',async()=>{
  const p=await seekPlayer(),video=p.get('video');video.pause();
  p.current.liveSyncPosition=300;p.current.emit('level-updated');
  assert.equal(p.current.config.maxBufferLength,144);assert.equal(p.current.config.backBufferLength,180);
  assert.equal(p.current.config.maxMaxBufferLength,324);
  p.current.liveSyncPosition=600;video.buffered=timeRanges([[310,500]]);
  p.click('play-toggle');assert.equal(video.currentTime,310.05);assert.equal(video.paused,false);
  video.pause();p.current.liveSyncPosition=1000;video.buffered=timeRanges([[310,500]]);
  p.click('play-toggle');assert.equal(video.currentTime,1000,'resume rejoins live if the entire old buffer expired');
});


test('native PiP clears player popovers before hiding the app controls',async()=>{
  let opened=true,closes=0;const controls={isOpen:()=>opened,close(){if(!opened)return false;opened=false;closes++;return true;}};
  const p=await player([channel()],{}, {controls});
  p.click('theater');p.setPip(true);
  assert.equal(opened,false);assert.equal(closes,1);assert.equal(p.body.classList.contains('picture-in-picture'),true);
  p.setPip(false);assert.equal(p.body.classList.contains('theater-mode'),true);assert.equal(closes,1);
});


test('international favorites use their actual region in the lineup and current-channel description',async()=>{
  const p=await player([channel('gb-example',{name:'UK Example',country:'GB',pinned:true})]);
  assert.equal(p.get('channel-description').children.find(node=>node.className==='muted-text').textContent,'· UK feed');
  const button=p.get('favorite-channels').children[0];
  const detail=button.children.find(node=>node.className==='channel-copy').children.find(node=>node.className==='channel-meta');
  assert.equal(detail.textContent,'UK · 2 feeds');
  assert.equal(p.get('lineup-summary').textContent,'1 channel · Your lineup');
});


test('real media events collect viewing time while pauses, seek jumps and missing guide labels remain honest',async()=>{
  const {createStore,createTracker}=require('../public/viewing-stats.js');
  let wall=100000;const saved=new Map(),storage={getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value)};
  const store=createStore({storage,now:()=>wall}),tracker=createTracker({store,now:()=>wall});
  const p=await player([channel()],{}, {stats:{store,tracker},guide:true}),video=p.get('video');
  p.programmes({'339':{channelId:'339',title:'Friends',start:99000,end:105000}});
  p.click('start-watching');p.playing();video.emit('timeupdate');
  const advance=(milliseconds,position)=>{wall+=milliseconds;p.elapse(milliseconds);video.currentTime=position;video.emit('timeupdate');};
  advance(1000,1);advance(1000,2);
  assert.equal(store.getSnapshot().totalWatchMs,2000);assert.equal(store.getSnapshot().shows[0].title,'Friends');
  p.click('play-toggle');advance(1000,2);assert.equal(store.getSnapshot().totalWatchMs,2000,'pause adds no viewing time');
  p.click('play-toggle');p.playing();video.emit('timeupdate');advance(1000,3);
  assert.equal(store.getSnapshot().totalWatchMs,3000);
  video.seeking=true;video.emit('seeking');advance(1000,100);assert.equal(store.getSnapshot().totalWatchMs,3000,'seek jump adds no time');
  video.seeking=false;video.emit('seeked');video.emit('timeupdate');advance(1000,101);
  assert.equal(store.getSnapshot().totalWatchMs,4000);assert.equal(store.getSnapshot().shows[0].watchMs,3000,'out-of-window guide title does not label rewound/shifted content');
  p.emitWindow('pagehide',{persisted:true});
  assert.equal(createStore({storage,now:()=>wall}).getSnapshot().totalWatchMs,4000,'page lifecycle flushes actual viewing totals');
});

test('Android Back and Escape close viewing stats before the underlying Settings or theater',async()=>{
  let open=true,closes=0;const settings={isOpen:()=>true,isPictureInPictureEnabled:()=>true,close(){closes+=100;}};
  const statsUI={isOpen:()=>open,close(){if(!open)return false;open=false;closes++;return true;}};
  const p=await player([channel()],{}, {settings,statsUI});
  assert.equal(p.back(),true);assert.equal(closes,1);
  open=true;const event=p.key('Escape');assert.equal(event.defaultPrevented,true);assert.equal(closes,2);
});

const BLOCK_A='a'.repeat(24),BLOCK_B='b'.repeat(24);
function selectedBlock(id=BLOCK_A,extra={}) {
  return archiveDescriptor({mode:'block',blockId:id,nextBlockId:id===BLOCK_A?BLOCK_B:BLOCK_A,startTime:20,trimEnd:3620,endsAt:3700000,programTitle:'Chosen Futurama Block',...extra});
}
async function advancedArchivePlayer(options={}) {
  let enabled=options.enabled!==false,callbacks,opened=false,closes=0;
  const snapshots=[];
  const controls={update:snapshot=>snapshots.push(snapshot),isOpen:()=>opened,close(){if(!opened)return false;opened=false;closes++;return true;},destroy(){this.destroyed=true;}};
  const p=await player([archiveChannel(),channel()],{'channel-room:last-channel':'1054',...options.stored}, {guide:options.guide,stats:options.stats,history:options.history,
    settings:{isAdvancedAdultSwimEnabled:()=>enabled,isPictureInPictureEnabled:()=>true,isOpen:()=>false,close(){}},
    archiveUI:{create:value=>{callbacks=value;return controls;}},fetchImpl:options.fetchImpl||((url)=>{
      const match=url.match(/\/blocks\/([a-f0-9]{24})\/playback$/);
      return match?jsonResponse(selectedBlock(match[1])):url.endsWith('/playback')?jsonResponse(archiveDescriptor({mode:'rotation',blockId:BLOCK_A,nextBlockId:BLOCK_B,trimEnd:3620})):undefined;
    })});
  return Object.assign(p,{archive:callbacks,snapshots,archiveController:controls,setArchiveEnabled(value){enabled=value;p.archiveSettingsChanged();},openArchive(){opened=true;},getArchiveCloses:()=>closes});
}

test('advanced archive selection is gated and a slow selected recording starts at its exact published beginning',async()=>{
  const p=await advancedArchivePlayer({enabled:false}),video=p.get('video');
  p.archive.onSelectBlock(BLOCK_A);assert.equal(p.requests.filter(row=>row.url.endsWith('/playback')).length,0);
  p.setArchiveEnabled(true);p.archive.onSelectBlock('../arbitrary');assert.equal(p.requests.filter(row=>row.url.endsWith('/playback')).length,0);
  p.archive.onSelectBlock(BLOCK_A);await p.flush();p.elapse(5000);video.duration=4000;video.readyState=1;video.emit('loadedmetadata');
  assert.equal(video.currentTime,20,'loading time never skips the beginning of a chosen block');
  assert.equal(p.requests.at(-1).url,`/api/channels/1054/blocks/${BLOCK_A}/playback`);
  assert.equal(p.snapshots.at(-1).mode,'block');assert.equal(p.snapshots.at(-1).duration,3600);
  p.playing();p.setArchiveEnabled(false);assert.equal(video.paused,false,'hiding optional controls never interrupts playback');
  assert.equal(p.snapshots.at(-1).enabled,false);assert.equal(p.snapshots.at(-1).mode,'block');
});

test('the archive toolbar toggle hides only the advanced overlay and preserves loaded playback and selection',async()=>{
  const p=await advancedArchivePlayer(),video=p.get('video'),button=p.get('archive-controls-toggle');
  assert.equal(button.hidden,false);assert.equal(button.attributes['aria-expanded'],'true');
  p.archive.onSelectBlock(BLOCK_A);await p.flush();video.duration=4000;video.readyState=1;video.emit('loadedmetadata');p.playing();
  const src=video.src,requests=p.requests.length,plays=video.playCalls;p.openArchive();
  p.click('archive-controls-toggle');
  assert.equal(button.attributes['aria-expanded'],'false');assert.equal(p.snapshots.at(-1).visible,false);assert.equal(p.snapshots.at(-1).enabled,true);
  assert.equal(p.getArchiveCloses(),1);assert.equal(video.paused,false);assert.equal(video.playCalls,plays);assert.equal(video.src,src);assert.equal(p.requests.length,requests);assert.equal(p.snapshots.at(-1).blockId,BLOCK_A);
  video.pause();p.click('archive-controls-toggle');assert.equal(p.snapshots.at(-1).visible,true);assert.equal(video.paused,true);assert.equal(p.requests.length,requests);
  p.setArchiveEnabled(false);assert.equal(button.hidden,true);p.click('archive-controls-toggle');assert.equal(p.snapshots.at(-1).enabled,false);
  p.setArchiveEnabled(true);assert.equal(button.hidden,false);
  p.selectChannel('339');assert.equal(button.hidden,true);
});

test('a collapsed archive overlay stays collapsed across reload and settings changes until explicitly shown',async()=>{
  const p=await advancedArchivePlayer({stored:{'charliflix:adult-swim-controls-visible:v1':'false'}}),button=p.get('archive-controls-toggle');
  assert.equal(button.hidden,false);assert.equal(button.attributes['aria-expanded'],'false');assert.equal(p.snapshots.at(-1).visible,false);
  p.setArchiveEnabled(false);p.setArchiveEnabled(true);assert.equal(p.snapshots.at(-1).visible,false);
  p.click('archive-controls-toggle');assert.equal(p.snapshots.at(-1).visible,true);assert.equal(p.storage.get('charliflix:adult-swim-controls-visible:v1'),'true');
  p.click('archive-controls-toggle');assert.equal(p.storage.get('charliflix:adult-swim-controls-visible:v1'),'false');
});

test('full archive scrubbing spans the trimmed recording, preserves pause and never rejoins the clock automatically',async()=>{
  const p=await advancedArchivePlayer(),video=p.get('video');p.archive.onSelectBlock(BLOCK_A);await p.flush();video.duration=4000;video.readyState=1;video.emit('loadedmetadata');p.playing();video.pause();
  const plays=video.playCalls,count=p.requests.length;
  p.archive.onSeek(1800);assert.equal(video.currentTime,1820);assert.equal(video.paused,true);assert.equal(video.playCalls,plays);
  p.archive.onSeek(-100);assert.equal(video.currentTime,20);
  p.archive.onSeek(90000);assert.equal(video.currentTime,3619.95);
  p.archive.onSeek(900);p.elapse(120000);assert.equal(p.requests.length,count,'rotation deadlines cannot replace a chosen recording');
  p.click('play-toggle');await p.flush();assert.equal(p.requests.length,count,'resuming after the former deadline keeps the selected block');
  assert.equal(video.currentTime,920);assert.equal(video.paused,false);
});

test('scrubbing the current rotation detaches the loaded block without reloading and Return rejoins a fresh scheduled position',async()=>{
  let rotations=0;
  const p=await advancedArchivePlayer({fetchImpl:url=>url.endsWith('/playback')?jsonResponse(archiveDescriptor({mode:'rotation',blockId:BLOCK_A,nextBlockId:BLOCK_B,startTime:rotations++?333:120,trimEnd:3620})):undefined}),video=p.get('video');
  p.click('start-watching');await p.flush();video.duration=4000;video.readyState=1;video.emit('loadedmetadata');p.playing();video.pause();
  const source=video.src,requests=p.requests.length;
  p.archive.onSeek(1800);assert.equal(video.currentTime,1820);assert.equal(video.src,source);assert.equal(p.requests.length,requests);assert.equal(video.paused,true);
  assert.equal(p.snapshots.at(-1).mode,'block');p.archive.onReturn();await p.flush();video.emit('loadedmetadata');
  assert.equal(p.snapshots.at(-1).mode,'rotation');assert.equal(video.currentTime,333);assert.equal(rotations,2);
});

test('next, block end and retry retain explicit block identities while guide tuning restores rotation',async()=>{
  const p=await advancedArchivePlayer({guide:true}),video=p.get('video');
  p.archive.onSelectBlock(BLOCK_A);await p.flush();p.click('retry');await p.flush();assert.equal(p.requests.at(-1).url,`/api/channels/1054/blocks/${BLOCK_A}/playback`);
  p.archive.onNext();await p.flush();assert.equal(p.requests.at(-1).url,`/api/channels/1054/blocks/${BLOCK_B}/playback`);
  video.duration=4000;video.readyState=1;video.emit('loadedmetadata');p.playing();video.currentTime=3620;video.emit('timeupdate');await p.flush();
  assert.equal(p.requests.at(-1).url,`/api/channels/1054/blocks/${BLOCK_A}/playback`);
  p.guideTune('1054');await p.flush();assert.equal(p.requests.at(-1).url,'/api/channels/1054/playback');assert.equal(p.snapshots.at(-1).mode,'rotation');
});

test('stale block responses cannot replace a newly chosen channel and mismatched block descriptors fail safely',async()=>{
  let resolve;const pending=new Promise(complete=>resolve=complete);
  const p=await advancedArchivePlayer({fetchImpl:url=>url.includes('/blocks/')?pending:undefined});p.archive.onSelectBlock(BLOCK_A);p.selectChannel('339');
  resolve(jsonResponse(selectedBlock()));await p.flush();assert.equal(p.get('video').src,'');assert.equal(p.snapshots.at(-1).visible,false);
  const q=await advancedArchivePlayer({fetchImpl:url=>url.includes('/blocks/')?jsonResponse(selectedBlock(BLOCK_B)):undefined});q.archive.onSelectBlock(BLOCK_A);await q.flush();
  assert.equal(q.get('error-overlay').hidden,false);assert.equal(q.get('video').src,'');assert.equal(q.get('archive-error-browse').hidden,false);
  q.setArchiveEnabled(false);assert.equal(q.get('archive-error-browse').hidden,true,'archive error actions honor the same opt-in');
});

test('selected archive blocks label channel and viewing stats accurately without claiming episode history',async()=>{
  const {createStore,createTracker}=require('../public/viewing-stats.js');let wall=100000;const records=[];
  const store=createStore({now:()=>wall}),tracker=createTracker({store,now:()=>wall});
  const p=await advancedArchivePlayer({guide:true,stats:{store,tracker},history:{flush(){},recordCoverage:(...args)=>records.push(args)}}),video=p.get('video');
  p.programmes({'1054':{channelId:'1054',title:'Different scheduled block',start:99000,end:200000}});
  p.archive.onSelectBlock(BLOCK_A);await p.flush();video.duration=4000;video.readyState=1;video.emit('loadedmetadata');p.playing();video.emit('timeupdate');
  for(let i=1;i<=2;i++){wall+=1000;p.elapse(1000);video.currentTime=20+i;video.emit('timeupdate');}
  assert.equal(store.getSnapshot().shows[0].title,'Chosen Futurama Block');assert.equal(store.getSnapshot().shows[0].watchMs,2000);assert.equal(records.length,0);
  p.programmes({'1054':{channelId:'1054',title:'Another scheduled block',start:99000,end:200000}});
  assert.ok(p.channelLabels('1054').every(label=>label.textContent==='Chosen Futurama Block'));
  p.openArchive();assert.equal(p.back(),true);assert.equal(p.getArchiveCloses(),1);p.openArchive();p.setPip(true);assert.equal(p.getArchiveCloses(),2);
});
