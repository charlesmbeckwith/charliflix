'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{webcrypto}=require('node:crypto');
const syncAPI=require('../public/profile-sync.js'),library=require('../public/channel-library.js'),historyAPI=require('../public/watch-history.js'),statsAPI=require('../public/viewing-stats.js');
const START=new Date(2026,11,4,12).getTime(),A='a'.repeat(24),B='b'.repeat(24),DEFAULTS=['339','1054','310','317','298','303'];
const clone=value=>JSON.parse(JSON.stringify(value));
function stats(total=0,token='stats-initial') {return{version:1,epoch:token,startedAt:START,updatedAt:START,totalWatchMs:total,channels:total?[{id:'339',name:'Cartoon Network',watchMs:total,sessions:1,lastWatchedAt:START}]:[],shows:[],days:total?[{date:'2026-12-04',watchMs:total}]:[],seenChannelIds:total?['339']:[],uniqueChannelsLimited:false,sessions:{count:total?1:0,longestMs:total}};}
function snapshot(id=A){return{enabled:true,profile:{id,label:id===A?'Alex':'Blair',createdAt:new Date(START).toISOString()},revision:0,favorites:{version:1,ids:DEFAULTS.slice()},history:{version:1,epoch:'history-initial',items:[]},stats:stats(),imported:false,importAllowed:true};}
function fullStorage(initial={}){const map=new Map(Object.entries(initial));let fail=null;return{map,get length(){return map.size;},key:index=>[...map.keys()][index]??null,getItem:key=>map.get(key)??null,setItem(key,value){if(fail?.(key,value))throw new Error('quota');map.set(key,String(value));},removeItem:key=>map.delete(key),failWith:fn=>{fail=fn;}};}
function mutex(){let tail=Promise.resolve();return{request(_name,_options,callback){const next=tail.then(callback);tail=next.catch(()=>{});return next;}};}
function response(data,status=200){return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});}
function server(){
  const profiles=new Map([[A,snapshot(A)],[B,snapshot(B)]]),calls=[],cursors=new Map();let selected=A,offline=false,hook=null,applied=0;
  const fetch=async(url,init={})=>{
    calls.push({url,...init});if(offline)throw new Error('offline');
    if(hook){const custom=await hook(url,init);if(custom)return custom;}
    if(url==='/api/profile')return response(selected===null?{enabled:false}:profiles.get(selected));
    assert.ok(['/api/profile/sync','/api/profile/import'].includes(url));
    const body=JSON.parse(init.body);if(body.profileId!==selected)return response({error:{code:'PROFILE_ID_MISMATCH'}},403);
    const before=profiles.get(selected),key=selected+':'+body.clientId,previous=cursors.get(key),duplicate=previous&&body.seq<=previous.seq;
    if(previous&&body.seq===previous.seq&&previous.body!==init.body)return response({error:{code:'PROFILE_SEQUENCE_CONFLICT'}},409);
    let next=before;
    if(!duplicate){next=syncAPI.reduce(before,body.operations,START+1000);next.revision++;next.importAllowed=body.operations.length?false:before.importAllowed;if(body.operations.some(op=>op.type==='profile.import'))next.imported=true;profiles.set(selected,next);cursors.set(key,{seq:body.seq,body:init.body});applied++;}
    return response({...clone(next),ack:{clientId:body.clientId,seq:body.seq,duplicate:Boolean(duplicate),ignored:[]}});
  };
  return{fetch,calls,profiles,cursors,get selected(){return selected;},set selected(value){selected=value;},set offline(value){offline=value;},set hook(value){hook=value;},get applied(){return applied;}};
}
function client({backend=server(),storage=fullStorage(),locks=mutex(),initialTime=START,...options}={}){
  let time=initialTime,id=0;const timers=new Map(),events={},docEvents={};
  const window={crypto:webcrypto,navigator:{locks},document:{hidden:false,addEventListener(name,fn){(docEvents[name]??=[]).push(fn);},removeEventListener(){}},addEventListener(name,fn){(events[name]??=[]).push(fn);},removeEventListener(){},setTimeout(fn,delay){const key=++id;timers.set(key,{fn,at:time+delay});return key;},clearTimeout:key=>timers.delete(key)};
  const controller=syncAPI.create({window,fetch:backend.fetch,storage,now:()=>time,...options});
  const history=historyAPI.createStore({storage:controller.storage,now:()=>time,onChange:controller.historyChanged});controller.attachHistory(history);
  const statStore=statsAPI.createStore({storage:controller.storage,now:()=>time,onCommit:controller.statsChanged,onClear:controller.statsCleared}),tracker=statsAPI.createTracker({store:statStore,now:()=>time});controller.attachStats(statStore,tracker);
  let favorites;
  function attachFavorites(){favorites=library.createStore({storage:controller.storage,seedIds:DEFAULTS,onChange:controller.favoriteChanged});controller.attachFavorites(favorites);return favorites;}
  return{backend,storage,controller,history,stats:statStore,tracker,window,timers,get favorites(){return favorites;},attachFavorites,
    async initialize(hosted=true){const value=await controller.initialize({hosted});attachFavorites();return value;},
    advance(ms){time+=ms;},elapse(ms){const target=time+ms;let count=0;while(true){const next=[...timers].filter(([,v])=>v.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;assert.ok(count++<100,'bounded timer loop');timers.delete(next[0]);time=next[1].at;next[1].fn();}time=target;},
    emit(name,event={}){for(const fn of events[name]||[])fn(event);},
    async watch(ms=1000){tracker.sample({channelId:'339',channelName:'Cartoon Network',position:0,time,generation:1,playing:true});time+=ms;tracker.sample({channelId:'339',channelName:'Cartoon Network',position:ms/1000,time,generation:1,playing:true});return statStore.flush();},
    settle:()=>new Promise(setImmediate),
  };
}
function episode(extra={}){return{title:'Example Show',subtitle:'The Episode',episode:'S01E01',start:START,end:START+100000,...extra};}
function legacyData(){return{[syncAPI.FAVORITES_KEY]:JSON.stringify({version:1,ids:['us-friends']}),[syncAPI.HISTORY_KEY]:JSON.stringify({version:1,items:[{title:'Old Show',episode:'S1E2',coverage:[[0,1000000]],watchedAt:START,updatedAt:START}]}),[syncAPI.STATS_KEY]:JSON.stringify(stats(8000)),['channel-room:last-channel']:'339',['charliflix:scheduled-tunes']:JSON.stringify({version:1,items:[{channelId:'310'}]})};}

test('pending identity quarantines legacy data; local mode restores the same store objects without network',async()=>{
  const original=legacyData(),p=client({storage:fullStorage(original)}),oldHistory=p.history,oldStats=p.stats;
  assert.equal(p.controller.storage.getItem(syncAPI.FAVORITES_KEY),null);assert.equal(p.controller.storage.getItem('channel-room:last-channel'),null);
  assert.equal(p.history.getEntries().length,0);assert.equal(p.stats.snapshot().totalWatchMs,0);
  await p.initialize(false);assert.equal(p.controller.getState().mode,'local');assert.equal(p.history,oldHistory);assert.equal(p.stats,oldStats);
  assert.equal(p.history.getEntries().length,1);assert.equal(p.stats.snapshot().totalWatchMs,8000);assert.deepEqual(p.favorites.list(),['us-friends']);assert.equal(p.backend.calls.length,0);
  for(const[key,value]of Object.entries(original))assert.equal(p.storage.getItem(key),value);
});

test('personal profile requires explicit legacy import or Start fresh and keeps local extras isolated',async()=>{
  const original=legacyData(),p=client({storage:fullStorage(original)});const state=await p.initialize();
  assert.equal(state.requiresImport,true);assert.equal(state.ready,false);assert.equal(p.stats.snapshot().totalWatchMs,0);assert.equal(p.history.getEntries().length,0);
  assert.equal(p.controller.storage.getItem('channel-room:last-channel'),null);assert.equal(p.controller.storage.getItem('charliflix:scheduled-tunes'),null);
  assert.equal(p.backend.calls.filter(c=>c.method==='POST').length,0);assert.equal(p.controller.skipImport().ready,true);
  for(const[key,value]of Object.entries(original))assert.equal(p.storage.getItem(key),value);
  p.controller.storage.setItem('channel-room:last-channel','310');p.controller.storage.setItem('charliflix:scheduled-tunes','private schedule');
  assert.equal(p.storage.getItem('channel-room:last-channel'),'339');assert.equal(p.controller.storage.getItem('channel-room:last-channel'),'310');
});

test('explicit once-only import uses its own endpoint and never rewrites legacy browser data',async()=>{
  const original=legacyData(),p=client({storage:fullStorage(original)});await p.initialize();await p.controller.importLocal();
  assert.equal(p.controller.getState().ready,true);assert.equal(p.controller.getState().requiresImport,false);assert.equal(p.stats.snapshot().totalWatchMs,8000);assert.equal(p.history.getEntries().length,1);
  const imported=p.backend.calls.filter(c=>c.method==='POST');assert.equal(imported.length,1);assert.equal(imported[0].url,'/api/profile/import');assert.equal(JSON.parse(imported[0].body).operations[0].type,'profile.import');
  await p.controller.initialize({hosted:true});assert.equal(p.controller.getState().requiresImport,false);for(const[key,value]of Object.entries(original))assert.equal(p.storage.getItem(key),value);
});

test('shared viewing access stays local and never uploads a profile',async()=>{
  const backend=server();backend.selected=null;const p=client({backend,storage:fullStorage(legacyData())});await p.initialize();
  assert.equal(p.controller.getState().mode,'local');assert.equal(p.stats.snapshot().totalWatchMs,8000);p.favorites.add('us-sports');await p.controller.flush();assert.equal(backend.calls.length,1);
});

test('failed initial identity never restores a last cached person or legacy viewing data',async()=>{
  const backend=server();backend.offline=true;const storage=fullStorage({...legacyData(),[syncAPI.IDENTITY_KEY]:JSON.stringify({mode:'profile',id:A})}),p=client({backend,storage});
  await p.initialize();assert.equal(p.controller.getState().blocked,true);assert.equal(p.controller.getState().mode,'error');assert.equal(p.history.getEntries().length,0);assert.equal(p.stats.snapshot().totalWatchMs,0);assert.deepEqual(p.favorites.list(),DEFAULTS);
  backend.offline=false;await p.controller.retry();assert.equal(p.controller.getState().requiresImport,true);
});

test('favorite operations are profile-bound, durable and cannot overwrite legacy lists',async()=>{
  const storage=fullStorage({[syncAPI.FAVORITES_KEY]:JSON.stringify({version:1,ids:DEFAULTS})}),p=client({storage});await p.initialize();
  p.favorites.add('us-sports');p.favorites.remove('339');await p.controller.flush();
  assert.ok(p.backend.profiles.get(A).favorites.ids.includes('us-sports'));assert.equal(p.backend.profiles.get(A).favorites.ids.includes('339'),false);assert.equal(storage.getItem(syncAPI.FAVORITES_KEY),JSON.stringify({version:1,ids:DEFAULTS}));
  const body=JSON.parse(p.backend.calls.find(c=>c.method==='POST').body);assert.equal(body.profileId,A);assert.match(body.clientId,/^[a-f0-9]{32}$/);
});

test('lost response retries the identical sequence/body and does not double-count committed viewing time',async()=>{
  const p=client();await p.initialize();await p.watch();const originalFetch=p.backend.fetch;let lost=true;
  const proxy={...p.backend,fetch:async(url,init)=>{const result=await originalFetch(url,init);if(init?.method==='POST'&&lost){lost=false;throw new Error('response lost');}return result;}};
  // A fresh controller drains the first controller's durable journal, just as a reload would.
  const second=client({backend:proxy,storage:p.storage});await second.initialize();await second.controller.flush();await second.settle();await second.controller.flush();
  assert.equal(p.backend.profiles.get(A).stats.totalWatchMs,1000);const requests=p.backend.calls.filter(c=>c.method==='POST');assert.ok(requests.length>=2);assert.equal(requests[0].body,requests[1].body);assert.equal(p.backend.applied,1);
});

test('unacknowledged committed deltas never double-overlay GETs, storage snapshots or reload startup',async()=>{
  const backend=server(),original=backend.fetch;let lose=true;
  const proxy={fetch:async(url,init)=>{const result=await original(url,init);if(lose&&init?.method==='POST')throw new Error('response lost after commit');return result;}};
  const a=client({backend:proxy});await a.initialize();await a.watch();await a.controller.flush();assert.equal(backend.profiles.get(A).stats.totalWatchMs,1000);assert.equal(a.stats.snapshot().totalWatchMs,1000);
  await a.controller.pull();assert.equal(a.stats.snapshot().totalWatchMs,1000);a.emit('storage',{key:'charliflix:profile:v1:'+A+':snapshot',newValue:JSON.stringify(backend.profiles.get(A))});assert.equal(a.stats.snapshot().totalWatchMs,1000);
  const reloaded=client({backend:proxy,storage:a.storage});await reloaded.initialize();assert.equal(reloaded.controller.getState().ready,false);assert.equal(reloaded.controller.getState().blocked,true);assert.equal(reloaded.stats.snapshot().totalWatchMs,0,'startup stays quarantined until the exact envelope is acknowledged');
  lose=false;await reloaded.controller.retry();assert.equal(reloaded.controller.getState().ready,true);assert.equal(reloaded.stats.snapshot().totalWatchMs,1000);assert.equal(backend.applied,1);
});

test('a POST started during an awaited GET cannot double-overlay its committed unacknowledged delta',async()=>{
  const backend=server(),original=backend.fetch,proxy={fetch:async(url,init)=>{const result=await original(url,init);if(init?.method==='POST')throw new Error('response lost after commit');return result;}};
  const p=client({backend:proxy});await p.initialize();await p.watch();let release;const deferred=new Promise(resolve=>release=resolve);backend.hook=async(url)=>url==='/api/profile'?deferred:null;
  const pulling=p.controller.pull();await p.settle();await p.controller.flush();assert.equal(backend.profiles.get(A).stats.totalWatchMs,1000);
  release(response(backend.profiles.get(A)));await pulling;assert.equal(p.stats.snapshot().totalWatchMs,1000);assert.equal(p.controller.getState().pending,1);
});

test('two tabs share one locked sequence stream and preserve both measured contributions',async()=>{
  const backend=server(),storage=fullStorage(),locks=mutex(),a=client({backend,storage,locks}),b=client({backend,storage,locks});await a.initialize();await b.initialize();
  await a.watch();await b.watch();await Promise.all([a.controller.flush(),b.controller.flush()]);await a.controller.pull();await b.controller.pull();
  assert.equal(backend.profiles.get(A).stats.totalWatchMs,2000);assert.equal(a.stats.snapshot().totalWatchMs,2000);assert.equal(b.stats.snapshot().totalWatchMs,2000);
  a.favorites.add('us-one');await a.controller.flush();b.favorites.add('us-two');await b.controller.flush();
  const requests=backend.calls.filter(c=>c.method==='POST').map(c=>JSON.parse(c.body));assert.equal(new Set(requests.map(c=>c.clientId)).size,1);assert.deepEqual(requests.map(c=>c.seq),[1,2,3]);
  assert.ok(backend.profiles.get(A).favorites.ids.includes('us-one'));assert.ok(backend.profiles.get(A).favorites.ids.includes('us-two'));
});

test('coverage updated while its older revision is in flight remains queued after acknowledgement',async()=>{
  const p=client();await p.initialize();const ep=episode();p.history.recordCoverage(ep,START,START+1000);
  let release;const gate=new Promise(resolve=>release=resolve);let captured=false;p.backend.hook=async(url,init)=>{if(init?.method==='POST'&&!captured){captured=true;await gate;}return null;};
  const flushing=p.controller.flush();await p.settle();p.history.recordCoverage(ep,START+1000,START+2000);release();await flushing;await p.controller.flush();
  assert.deepEqual(p.backend.profiles.get(A).history.items[0].coverage,[[0,20000]]);assert.equal(p.controller.getState().pending,0);
});

test('a failed rendered-cache write cannot duplicate a durably journaled stats delta',async()=>{
  const p=client();await p.initialize();p.storage.failWith(key=>key.includes(':cache:')&&key.endsWith(syncAPI.STATS_KEY));
  const result=await p.watch();assert.equal(result.ok,true);assert.equal(p.stats.hasPending(),false);assert.equal(p.stats.flush().ok,true);
  await p.controller.flush();assert.equal(p.backend.profiles.get(A).stats.totalWatchMs,1000);assert.equal(p.backend.calls.filter(c=>c.method==='POST').length,1);
});

test('storage enumeration failure after durable append cannot enqueue a measured delta twice',async()=>{
  const saved=fullStorage();let enumerationFails=false;
  const storage={get length(){if(enumerationFails)throw new Error('temporarily unavailable');return saved.length;},key:index=>saved.key(index),getItem:key=>saved.getItem(key),removeItem:key=>saved.removeItem(key),setItem(key,value){saved.setItem(key,value);if(key.includes(':op:'))enumerationFails=true;}};
  const p=client({storage});await p.initialize();assert.equal((await p.watch()).ok,true);assert.equal(p.stats.hasPending(),false);assert.equal(p.stats.flush().ok,true);
  enumerationFails=false;await p.controller.flush();assert.equal(p.backend.profiles.get(A).stats.totalWatchMs,1000);assert.equal(p.backend.applied,1);
});

test('UTF-8 batches stay within the wire limit and retain remaining operations for later batches',async()=>{
  const p=client();await p.initialize();const delta=stats(1000),title='漢'.repeat(190);delta.shows=Array.from({length:500},(_,index)=>({key:title+index,title:title+index,watchMs:1,lastWatchedAt:START}));
  for(let index=0;index<4;index++)assert.equal(p.controller.statsChanged(delta).ok,true);
  await p.controller.flush();assert.ok(p.controller.getState().pending>0);await p.controller.flush();assert.equal(p.backend.profiles.get(A).stats.totalWatchMs,4000);
  const bodies=p.backend.calls.filter(row=>row.method==='POST').map(row=>row.body);assert.equal(bodies.length,2);for(const body of bodies)assert.ok(Buffer.byteLength(body)<=2*1024*1024);
});

test('failed operation durability keeps the stats delta and remote refresh cannot erase it',async()=>{
  const p=client();await p.initialize();p.storage.failWith(key=>key.includes(':op:'));
  assert.equal((await p.watch()).ok,false);assert.equal(p.stats.hasPending(),true);await p.controller.pull();assert.equal(p.stats.snapshot().totalWatchMs,1000);assert.equal(p.stats.hasPending(),true);
  p.storage.failWith(null);p.stats.flush();await p.controller.flush();assert.equal(p.backend.profiles.get(A).stats.totalWatchMs,1000);assert.equal(p.stats.hasPending(),false);
});

test('remote clear epochs ignore stale offline stats and refresh resets the tracker baseline',async()=>{
  const backend=server(),a=client({backend}),b=client({backend});await a.initialize();await b.initialize();await b.watch();
  a.stats.clear();await a.controller.flush();await b.controller.flush();assert.equal(backend.profiles.get(A).stats.totalWatchMs,0);assert.equal(b.stats.snapshot().totalWatchMs,0);
  b.advance(1000);b.tracker.sample({channelId:'339',position:2,time:START+2000,generation:1,playing:true});assert.equal(b.stats.snapshot().totalWatchMs,0,'new epoch starts a fresh tracker baseline');
});

test('a current-cookie mismatch blocks old queued data instead of writing into another person',async()=>{
  const backend=server(),p=client({backend});await p.initialize();p.favorites.add('us-alex-only');backend.selected=B;await p.controller.flush();
  assert.equal(p.controller.getState().blocked,true);assert.equal(p.controller.getState().reason,'identity-changed');assert.deepEqual(p.favorites.list(),[]);assert.equal(p.history.getEntries().length,0);assert.equal(p.stats.snapshot().totalWatchMs,0);assert.equal(backend.profiles.get(B).favorites.ids.includes('us-alex-only'),false);
  assert.ok([...p.storage.map.keys()].some(key=>key.includes(A)&&key.includes(':op:')),'old person’s changes stay in their own journal');
});

test('profile-to-profile switch hydrates new stores without applying the previous person’s journal',async()=>{
  const backend=server(),p=client({backend});await p.initialize();p.favorites.add('us-alex-only');backend.selected=B;await p.controller.initialize({hosted:true});
  assert.equal(p.controller.getState().profile.id,B);assert.equal(p.favorites.has('us-alex-only'),false);await p.controller.flush();assert.equal(backend.profiles.get(B).favorites.ids.includes('us-alex-only'),false);
});

test('identity broadcast quarantines both personal and shared-viewer tabs immediately',async()=>{
  const p=client();await p.initialize();p.controller.storage.setItem('charliflix:scheduled-tunes','private');p.emit('storage',{key:syncAPI.IDENTITY_KEY,newValue:JSON.stringify({mode:'profile',id:B})});
  assert.equal(p.controller.getState().blocked,true);assert.equal(p.controller.storage.getItem('charliflix:scheduled-tunes'),null);assert.deepEqual(p.favorites.list(),[]);
  const sharedBackend=server();sharedBackend.selected=null;const shared=client({backend:sharedBackend,storage:fullStorage(legacyData())});await shared.initialize();assert.equal(shared.history.getEntries().length,1);shared.emit('storage',{key:syncAPI.IDENTITY_KEY,newValue:JSON.stringify({mode:'profile',id:B})});assert.equal(shared.controller.getState().reason,'identity-changed');assert.equal(shared.history.getEntries().length,0);assert.equal(shared.stats.snapshot().totalWatchMs,0);
});

test('switching away from shared viewing flushes its pending time locally before quarantine',async()=>{
  const backend=server();backend.selected=null;const p=client({backend,storage:fullStorage(legacyData())});await p.initialize();
  p.tracker.sample({channelId:'339',position:0,time:START,generation:1,playing:true});p.advance(1000);p.tracker.sample({channelId:'339',position:1,time:START+1000,generation:1,playing:true});assert.equal(p.stats.hasPending(),true);
  p.emit('storage',{key:syncAPI.IDENTITY_KEY,newValue:JSON.stringify({mode:'profile',id:B})});assert.equal(p.stats.snapshot().totalWatchMs,0);assert.equal(JSON.parse(p.storage.getItem(syncAPI.STATS_KEY)).totalWatchMs,9000);assert.equal(backend.calls.filter(row=>row.method==='POST').length,0);
});

test('401 clears every captured store while preserving the isolated journal and old legacy data',async()=>{
  const original=legacyData(),p=client({storage:fullStorage(original)});await p.initialize();p.controller.skipImport();p.history.setWatched(episode());await p.watch();p.backend.hook=async(url,init)=>init?.method==='POST'?new Response('',{status:401}):null;
  await p.controller.flush();assert.equal(p.controller.getState().mode,'expired');assert.equal(p.stats.snapshot().totalWatchMs,0);assert.equal(p.history.getEntries().length,0);assert.deepEqual(p.favorites.list(),[]);
  for(const[key,value]of Object.entries(original))assert.equal(p.storage.getItem(key),value);
});

test('a timed-out late 401 cannot expire a still-valid established profile',async()=>{
  const p=client();await p.initialize();p.favorites.add('us-one');let release;const pending=new Promise(resolve=>release=resolve);p.backend.hook=async(url,init)=>init?.method==='POST'?pending:null;
  const flushing=p.controller.flush();await p.settle();p.elapse(10000);await flushing;assert.equal(p.controller.getState().mode,'profile');assert.equal(p.controller.getState().ready,true);
  release(new Response('',{status:401}));await p.settle();assert.equal(p.controller.getState().mode,'profile');
});

test('missing cross-tab locking fails closed for personal sync but does not alter native/local access',async()=>{
  const p=client({locks:{}});await p.initialize();assert.equal(p.controller.getState().blocked,true);assert.match(p.controller.getState().message,/Web Locks/);
  await p.controller.initialize({hosted:false});assert.equal(p.controller.getState().mode,'local');assert.equal(p.controller.getState().ready,true);
});

// Exercise the browser stores through actual auth cookies and the real profile
// routes; the mock reducer above deliberately cannot establish this contract.
async function httpFixture(t){
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{createServer}=require('../server.cjs');
  const origin='https://charliflix.example',token='fixture-sync-admin-token-private-32-characters',viewer='fixture-sync-shared-viewer-password';
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'charliflix-browser-profile-')),passwordFile=path.join(directory,'passwords.json'),profilesDirectory=path.join(directory,'profiles');
  fs.writeFileSync(passwordFile,JSON.stringify({version:1,passwords:[]}),{mode:0o600});fs.mkdirSync(profilesDirectory,{mode:0o700});fs.writeFileSync(path.join(profilesDirectory,'catalog.json'),JSON.stringify({version:1,profiles:[],bindings:[]}),{mode:0o600});
  const server=require('../server.cjs').createServer({publicOrigin:origin,accessPassword:viewer,sessionSecret:'fixture-sync-session-secret-private-at-least-32',accessAdminToken:token,accessPasswordsFile:passwordFile,profilesDirectory,provider:{listChannels:()=>[]},guide:{},updates:{},webLimits:{globalLoginPerMinute:1000,loginPerMinute:1000}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});assert.ok(directory.startsWith(path.join(os.tmpdir(),'charliflix-browser-profile-')));fs.rmSync(directory,{recursive:true,force:true});});
  const request=(route,{method='GET',headers={},body}={})=>new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:route,method,headers:{Host:'charliflix.example',...headers}},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8')}));});req.on('error',reject);req.end(body);});
  async function issue(label){const result=await request('/api/access/passwords',{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({label})});assert.equal(result.status,201);return JSON.parse(result.body);}
  async function signIn(password=viewer){const page=await request('/auth/login'),csrf=page.body.match(/name="csrf" value="([a-f0-9]{64})"/)[1],result=await request('/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded',Cookie:page.headers['set-cookie'][0].split(';')[0]},body:new URLSearchParams({csrf,password}).toString()});assert.equal(result.status,303);return result.headers['set-cookie'][0].split(';')[0];}
  function transport(cookie){let lost=false,offline=false;const calls=[];return{calls,get cookie(){return cookie;},set cookie(value){cookie=value;},set loseNext(value){lost=value;},set offline(value){offline=value;},fetch:async(url,init={})=>{calls.push({url,...init});if(offline)throw new Error('offline');const result=await request(url,{...init,headers:{...init.headers,Cookie:cookie,...init.method==='POST'?{Origin:origin}:{}}});if(lost&&init.method==='POST'&&result.status===200){lost=false;throw new Error('response lost after commit');}return new Response(result.body,{status:result.status,headers:result.headers});}};}
  async function read(cookie){const result=await request('/api/profile',{headers:{Cookie:cookie}});assert.equal(result.status,200);return JSON.parse(result.body);}
  return{issue,signIn,transport,read};
}

test('real HTTP browser retries and independent devices preserve measured sessions and clear epochs',async t=>{
  const f=await httpFixture(t),issued=await f.issue('Alex'),cookie=await f.signIn(issued.value),firstTransport=f.transport(cookie),a=client({backend:firstTransport,initialTime:Date.now()+100});await a.initialize();
  await a.watch();firstTransport.loseNext=true;await a.controller.flush();assert.equal(a.controller.getState().status,'offline');assert.equal((await f.read(cookie)).stats.totalWatchMs,1000);
  const retryTransport=f.transport(cookie),reloaded=client({backend:retryTransport,storage:a.storage,initialTime:Date.now()+1200});await reloaded.initialize();await reloaded.controller.flush();
  assert.equal((await f.read(cookie)).stats.totalWatchMs,1000);assert.equal(firstTransport.calls.find(row=>row.method==='POST').body,retryTransport.calls.find(row=>row.method==='POST').body);
  const otherTransport=f.transport(cookie),b=client({backend:otherTransport,initialTime:Date.now()+100});await b.initialize();await b.watch();await b.controller.flush();
  b.advance(1000);b.tracker.sample({channelId:'339',channelName:'Cartoon Network',position:2,time:Date.now()+2100,generation:1,playing:true});b.stats.flush();await b.controller.flush();
  let remote=await f.read(cookie);assert.equal(remote.stats.totalWatchMs,3000);assert.equal(remote.stats.sessions.longestMs,2000);assert.equal(remote.stats.sessions.count,2);
  otherTransport.offline=true;b.advance(1000);b.tracker.sample({channelId:'339',channelName:'Cartoon Network',position:3,time:Date.now()+3100,generation:1,playing:true});b.stats.flush();
  reloaded.stats.clear();await reloaded.controller.flush();otherTransport.offline=false;await b.controller.flush();remote=await f.read(cookie);assert.equal(remote.stats.totalWatchMs,0);assert.equal(b.stats.snapshot().totalWatchMs,0);assert.equal(b.controller.getState().pending,0);
});

test('real HTTP history tombstones, explicit import and switched-cookie quarantine match browser wire',async t=>{
  const f=await httpFixture(t),issued=await f.issue('Alex'),other=await f.issue('Blair'),cookie=await f.signIn(issued.value),otherCookie=await f.signIn(other.value),transport=f.transport(cookie),time=Date.now();
  const raw={...legacyData(),[syncAPI.STATS_KEY]:JSON.stringify({...stats(8000),startedAt:time-9000,updatedAt:time-1000,channels:[{id:'339',name:'Cartoon Network',watchMs:8000,sessions:1,lastWatchedAt:time-1000}],days:[{date:new Date(time).toISOString().slice(0,10),watchMs:8000}]})};
  const a=client({backend:transport,storage:fullStorage(raw),initialTime:time+100});await a.initialize();assert.equal(a.controller.getState().requiresImport,true);await a.controller.importLocal();assert.equal(a.controller.getState().ready,true);assert.equal((await f.read(cookie)).stats.totalWatchMs,8000);
  const b=client({backend:f.transport(cookie),initialTime:time+100});await b.initialize();const ep=episode({start:time,end:time+100000});a.history.recordCoverage(ep,time,time+1000);await a.controller.flush();await b.controller.pull();
  b.history.recordCoverage(ep,time+1000,time+2000);a.history.setWatched(ep,false);await a.controller.flush();await b.controller.flush();assert.equal((await f.read(cookie)).history.items.some(row=>row.title===ep.title),false);assert.equal(b.history.isWatched(ep),false);
  b.history.setWatched(ep);await b.controller.flush();assert.equal((await f.read(cookie)).history.items.some(row=>row.title===ep.title),true);
  a.controller.storage.setItem('channel-room:last-channel','339');a.controller.storage.setItem('charliflix:scheduled-tunes','Alex private schedule');a.favorites.add('alex-only');transport.cookie=otherCookie;await a.controller.flush();
  assert.equal(a.controller.getState().reason,'identity-changed');assert.deepEqual(a.favorites.list(),[]);assert.equal(a.controller.storage.getItem('charliflix:scheduled-tunes'),null);assert.equal((await f.read(otherCookie)).favorites.ids.includes('alex-only'),false);
  await a.controller.initialize({hosted:true});assert.equal(a.controller.getState().profile.id,other.password.profileId);assert.equal(a.controller.storage.getItem('channel-room:last-channel'),null);assert.equal(a.controller.storage.getItem('charliflix:scheduled-tunes'),null);
  const shared=client({backend:f.transport(await f.signIn()),storage:fullStorage(raw),initialTime:time+100});await shared.initialize();assert.equal(shared.controller.getState().mode,'local');shared.emit('storage',{key:syncAPI.IDENTITY_KEY,newValue:JSON.stringify({mode:'profile',id:other.password.profileId})});assert.equal(shared.controller.getState().blocked,true);assert.equal(shared.stats.snapshot().totalWatchMs,0);
});

test('real HTTP concurrent import rejection preserves legacy data and releases future profile edits',async t=>{
  const f=await httpFixture(t),issued=await f.issue('Alex'),cookie=await f.signIn(issued.value),time=Date.now(),original={[syncAPI.FAVORITES_KEY]:JSON.stringify({version:1,ids:['local-old']})};
  const a=client({backend:f.transport(cookie),storage:fullStorage(original),initialTime:time}),b=client({backend:f.transport(cookie),storage:fullStorage(original),initialTime:time});await a.initialize();await b.initialize();assert.equal(b.controller.getState().requiresImport,true);
  await a.controller.importLocal();await b.controller.importLocal();assert.equal(b.controller.getState().ready,true);assert.equal(b.controller.getState().pending,0);assert.match(b.controller.getState().message,/already started/);assert.equal(b.storage.getItem(syncAPI.FAVORITES_KEY),original[syncAPI.FAVORITES_KEY]);
  b.favorites.add('after-rejected-import');await b.controller.flush();assert.equal((await f.read(cookie)).favorites.ids.includes('after-rejected-import'),true);assert.equal(b.controller.getState().pending,0);
});
