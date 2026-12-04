'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {createProfiles,ProfilesError,emptyStats}=require('../lib/profiles.cjs');
const {createAccessPasswords}=require('../lib/access-passwords.cjs');
const {createStore:createHistoryStore}=require('../public/watch-history.js');

function fixture(t,{seed=true}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'charliflix-profile-'));
  const directory=path.join(root,'profiles'),file=path.join(root,'passwords.json');
  fs.mkdirSync(directory,{mode:0o700});fs.writeFileSync(path.join(directory,'catalog.json'),JSON.stringify({version:1,profiles:[],bindings:[]}),{mode:0o600});
  fs.writeFileSync(file,JSON.stringify({version:1,passwords:[]}),{mode:0o600});
  t.after(()=>{assert.ok(root.startsWith(path.join(os.tmpdir(),'charliflix-profile-')));fs.rmSync(root,{recursive:true,force:true});});
  let time=Date.UTC(2026,11,4,12);
  const profiles=createProfiles({directory,now:()=>time}),passwords=createAccessPasswords({file,now:()=>time,profiles:seed?profiles:null});
  const make=(label='Taylor')=>passwords.create(label);
  return{root,directory,file,profiles,passwords,make,now:()=>time,tick(ms=1000){time+=ms;return time;}};
}
const cid=number=>number.toString(16).padStart(32,'0');
function withoutAck(value){const{ack,...snapshot}=value;return snapshot;}
function batch(profileId,seq,operations,client=cid(1)){return{profileId,clientId:client,seq,operations};}
function delta(snapshot,time,{watchMs=1000,longestMs=watchMs,count=1,title='Friends',channelId='339'}={}){
  return{version:1,epoch:snapshot.stats.epoch,startedAt:time-watchMs,updatedAt:time,totalWatchMs:watchMs,
    channels:[{id:channelId,name:'Cartoon Network',watchMs,sessions:count,lastWatchedAt:time}],
    shows:title?[{key:title.normalize('NFKC').toLowerCase(),title,watchMs,lastWatchedAt:time}]:[],
    days:[{date:new Date(time).toISOString().slice(0,10),watchMs}],seenChannelIds:[channelId],uniqueChannelsLimited:false,sessions:{count,longestMs}};
}
const episode={title:'Friends',subtitle:'The Pilot',episode:'S01E01'};
function coverage(snapshot,now,range=[0,400000]){return{type:'history.coverage',epoch:snapshot.history.epoch,baseRevision:snapshot.revision,item:{...episode,coverage:[range],updatedAt:now,watchedAt:null}};}

test('enabling profiles seeds only active legacy credentials without changing their values or v1 file',t=>{
  const f=fixture(t,{seed:false}),old=f.passwords.create('Old revoked key');f.passwords.revoke(old.password.id);const active=f.passwords.create('Existing friend');
  const before=fs.readFileSync(f.file,'utf8');const passwords=createAccessPasswords({file:f.file,now:f.now,profiles:f.profiles});
  assert.equal(fs.readFileSync(f.file,'utf8'),before);assert.equal(JSON.parse(before).version,1);
  assert.equal(passwords.authenticate(active.value).profileId,active.password.id);assert.equal(passwords.authenticate(old.value),null);
  const rows=f.profiles.list(passwords.list());assert.equal(rows.length,1);assert.equal(rows[0].id,active.password.id);
  assert.equal(rows[0].label,'Existing friend');assert.equal(rows[0].passwords[0].profileId,rows[0].id);
  assert.equal(f.profiles.get(rows[0].id).importAllowed,true);assert.deepEqual(f.profiles.get(rows[0].id).favorites.ids,['339','1054','310','317','298','303']);
});

test('profiles isolate saved data and persist it across independent store instances',t=>{
  const f=fixture(t),a=f.make('Alex'),b=f.make('Blair'),id=a.password.profileId;
  let snapshot=f.profiles.get(id);snapshot=f.profiles.sync(id,batch(id,1,[{type:'favorite.remove',id:'339'},coverage(snapshot,f.now())]));
  assert.equal(snapshot.favorites.ids.includes('339'),false);assert.equal(snapshot.history.items.length,1);
  const restarted=createProfiles({directory:f.directory,now:f.now});assert.deepEqual(restarted.get(id),withoutAck(snapshot));
  assert.equal(restarted.get(b.password.profileId).favorites.ids.includes('339'),true);assert.equal(restarted.get(b.password.profileId).history.items.length,0);
  assert.throws(()=>f.profiles.sync(id,batch(b.password.profileId,2,[{type:'favorite.add',id:'51'}])),error=>error.code==='PROFILE_ID_MISMATCH'&&error.status===403);
});

test('duplicate and out-of-order batches never add statistics twice while changed replay payloads fail',t=>{
  const f=fixture(t),id=f.make().password.profileId,initial=f.profiles.get(id);f.tick();
  const first=batch(id,1,[{type:'stats.add',epoch:initial.stats.epoch,delta:delta(initial,f.now())}]);
  const accepted=f.profiles.sync(id,first);assert.equal(accepted.stats.totalWatchMs,1000);
  const duplicate=f.profiles.sync(id,first);assert.equal(duplicate.ack.duplicate,true);assert.equal(duplicate.stats.totalWatchMs,1000);assert.equal(duplicate.revision,accepted.revision);
  assert.throws(()=>f.profiles.sync(id,batch(id,1,[{type:'favorite.add',id:'51'}])),error=>error.code==='PROFILE_SEQUENCE_CONFLICT');
  const second=f.profiles.sync(id,batch(id,2,[{type:'favorite.remove',id:'310'}]));
  assert.equal(f.profiles.sync(id,first).stats.totalWatchMs,1000);assert.equal(f.profiles.get(id).revision,second.revision);
});

test('ongoing session deltas can exceed their own watch total and multiple clients add independently',t=>{
  const f=fixture(t),id=f.make().password.profileId;let snapshot=f.profiles.get(id);f.tick(3000);
  snapshot=f.profiles.sync(id,batch(id,1,[{type:'stats.add',epoch:snapshot.stats.epoch,delta:delta(snapshot,f.now(),{watchMs:3000})}]));f.tick();
  snapshot=f.profiles.sync(id,batch(id,2,[{type:'stats.add',epoch:snapshot.stats.epoch,delta:delta(snapshot,f.now(),{longestMs:4000,count:0})}]));f.tick();
  snapshot=f.profiles.sync(id,batch(id,1,[{type:'stats.add',epoch:snapshot.stats.epoch,delta:delta(snapshot,f.now(),{channelId:'310',title:'South Park'})}],cid(2)));
  assert.equal(snapshot.stats.totalWatchMs,5000);assert.equal(snapshot.stats.sessions.count,2);assert.equal(snapshot.stats.sessions.longestMs,4000);
  assert.equal(snapshot.stats.channels.length,2);assert.equal(snapshot.stats.shows.length,2);assert.equal(snapshot.stats.days[0].watchMs,5000);
  const stats=f.profiles.stats(id).stats;assert.equal(stats.uniqueChannels,2);assert.equal(stats.lastWatchedAt,f.now());
});

test('history coverage merges across devices but old automatic coverage cannot undo an explicit unwatch',t=>{
  const f=fixture(t),id=f.make().password.profileId,original=f.profiles.get(id);
  const half=f.profiles.sync(id,batch(id,1,[coverage(original,f.now())]));
  const watched=f.profiles.sync(id,batch(id,1,[coverage(half,f.now(),[400000,800000])],cid(2)));
  assert.equal(watched.history.items[0].watchedAt,f.now());assert.deepEqual(watched.history.items[0].coverage,[[0,800000]]);
  const removed=f.profiles.sync(id,batch(id,2,[{type:'history.unwatch',epoch:watched.history.epoch,item:episode}]));assert.equal(removed.history.items.length,0);
  const late=f.profiles.sync(id,batch(id,2,[coverage(half,f.now())],cid(2)));assert.deepEqual(late.ack.ignored,[{index:0,code:'HISTORY_REMOVED'}]);assert.equal(late.history.items.length,0);
  const fresh=f.profiles.sync(id,batch(id,3,[coverage(late,f.now())],cid(2)));assert.equal(fresh.history.items.length,1);assert.equal(fresh.history.items[0].watchedAt,null);
  const manual=f.profiles.sync(id,batch(id,3,[{type:'history.watched',epoch:fresh.history.epoch,item:episode}]));assert.deepEqual(manual.history.items[0].coverage,[[0,1000000]]);
});

test('clear epochs discard stale offline statistics and watched changes without getting the batch stuck',t=>{
  const f=fixture(t),id=f.make().password.profileId,initial=f.profiles.get(id);f.tick();
  let snapshot=f.profiles.sync(id,batch(id,1,[coverage(initial,f.now()),{type:'stats.add',epoch:initial.stats.epoch,delta:delta(initial,f.now())}]));
  const historyEpoch='h-new-epoch',statsEpoch='s-new-epoch';
  snapshot=f.profiles.sync(id,batch(id,2,[{type:'history.clear',epoch:snapshot.history.epoch,nextEpoch:historyEpoch},{type:'stats.clear',epoch:snapshot.stats.epoch,nextEpoch:statsEpoch}]));
  const stale=f.profiles.sync(id,batch(id,1,[coverage(initial,f.now()),{type:'history.watched',epoch:initial.history.epoch,item:episode},{type:'stats.add',epoch:initial.stats.epoch,delta:delta(initial,f.now())}],cid(2)));
  assert.equal(stale.ack.ignored.length,3);assert.equal(stale.history.items.length,0);assert.equal(stale.stats.totalWatchMs,0);
  f.tick();snapshot=f.profiles.sync(id,batch(id,3,[{type:'history.watched',epoch:historyEpoch,item:episode},{type:'stats.add',epoch:statsEpoch,delta:delta(stale,f.now())}]));
  assert.equal(snapshot.stats.totalWatchMs,1000);assert.equal(snapshot.history.items.length,1);
});

test('long escaped and normalized episode names have bounded persistent unwatch markers',t=>{
  const f=fixture(t),id=f.make().password.profileId,initial=f.profiles.get(id),item={title:'\ufdfa'.repeat(200),subtitle:'"'.repeat(300)};
  const watched=f.profiles.sync(id,batch(id,1,[{type:'history.watched',epoch:initial.history.epoch,item}]));
  assert.equal(watched.history.items.length,1);
  const removed=f.profiles.sync(id,batch(id,2,[{type:'history.unwatch',epoch:initial.history.epoch,item}]));
  assert.equal(removed.history.items.length,0);
  const restarted=createProfiles({directory:f.directory,now:f.now});assert.equal(restarted.get(id).history.items.length,0);
  const late=restarted.sync(id,batch(id,1,[{type:'history.coverage',epoch:initial.history.epoch,baseRevision:0,item:{...item,coverage:[[0,800000]],watchedAt:null,updatedAt:f.now()}}],cid(2)));
  assert.deepEqual(late.ack.ignored,[{index:0,code:'HISTORY_REMOVED'}]);assert.equal(late.history.items.length,0);
});

test('one explicit import preserves legacy totals and intentionally empty Favorites then remains idempotent',t=>{
  const f=fixture(t),id=f.make().password.profileId,initial=f.profiles.get(id);const oldTime=f.now()-86400000;
  const stats=delta({...initial,stats:{...initial.stats,epoch:'legacy-epoch'}},oldTime,{watchMs:4000});
  const input=batch(id,1,[{type:'profile.import',favorites:{version:1,ids:[]},history:{version:1,items:[{...episode,coverage:[[0,1000000]],updatedAt:oldTime,watchedAt:oldTime}]},stats}]);
  const imported=f.profiles.sync(id,input);assert.equal(imported.imported,true);assert.equal(imported.importAllowed,false);assert.deepEqual(imported.favorites.ids,[]);assert.equal(imported.stats.totalWatchMs,4000);assert.equal(imported.stats.epoch,initial.stats.epoch);
  assert.equal(f.profiles.sync(id,input).stats.totalWatchMs,4000);
  assert.throws(()=>f.profiles.sync(id,{...input,seq:2}),error=>error.code==='PROFILE_IMPORT_UNAVAILABLE');
});

function largeHistoryItems(count,now,offset=0,character='h'){
  const coverage=Array.from({length:128},(_,index)=>[index*7000,index*7000+1000]);
  return Array.from({length:count},(_,index)=>({title:('Show '+(index+offset)+' ').padEnd(200,character),subtitle:'Episode'.padEnd(300,character),episode:'S1E1',coverage,updatedAt:now-index,watchedAt:now-index}));
}
function assertHistoryHydrates(snapshot,now){
  const serialized=JSON.stringify(snapshot.history);assert.ok(Buffer.byteLength(serialized)<=2*1024*1024);
  const saved=new Map(),store=createHistoryStore({storage:{getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value)},now:()=>now});
  assert.equal(store.hydrate({version:1,items:snapshot.history.items}).ok,true);
  assert.equal(store.getData().items.length,snapshot.history.items.length);
  assert.equal(store.getEntries().length,snapshot.history.items.filter(item=>item.watchedAt!==null).length);
  assert.ok(store.getData().items.length>0);
}
test('large imported ASCII and Unicode histories retain newest episodes within the real browser store limit',t=>{
  const f=fixture(t);
  for(const character of ['h','\u754c']){
    const id=f.make().password.profileId,initial=f.profiles.get(id),items=largeHistoryItems(1000,f.now(),0,character);
    assert.ok(Buffer.byteLength(JSON.stringify({version:1,items}))>2*1024*1024);
    const imported=f.profiles.sync(id,batch(id,1,[{type:'profile.import',favorites:initial.favorites,history:{version:1,items:[...items].reverse()},stats:initial.stats}]));
    assert.ok(imported.history.items.length>0&&imported.history.items.length<items.length);
    assert.deepEqual(imported.history.items,items.slice(0,imported.history.items.length));assertHistoryHydrates(imported,f.now());
    const restarted=createProfiles({directory:f.directory,now:f.now}).get(id);assert.deepEqual(restarted.history,imported.history);assertHistoryHydrates(restarted,f.now());
    const stored=JSON.parse(fs.readFileSync(path.join(f.directory,id+'.json'),'utf8'));assert.ok(Buffer.byteLength(JSON.stringify(stored.history))<=2*1024*1024);
  }
});
test('history merged from multiple devices remains hydratable and trims the oldest records before persistence',t=>{
  const f=fixture(t),id=f.make().password.profileId,initial=f.profiles.get(id),old=largeHistoryItems(790,f.now()-10000);
  let snapshot=f.profiles.sync(id,batch(id,1,[{type:'profile.import',favorites:initial.favorites,history:{version:1,items:old},stats:initial.stats}]));
  const added=largeHistoryItems(30,f.tick(),790);
  for(let start=0,seq=1;start<added.length;start+=10,seq++){
    snapshot=f.profiles.sync(id,batch(id,seq,added.slice(start,start+10).map(item=>({type:'history.coverage',epoch:snapshot.history.epoch,baseRevision:snapshot.revision,item})),cid(2)));
    assertHistoryHydrates(snapshot,f.now());
  }
  assert.ok(snapshot.history.items.length<820&&snapshot.history.items.length>30);
  const titles=new Set(snapshot.history.items.map(item=>item.title));assert.ok(added.every(item=>titles.has(item.title)));assert.equal(titles.has(old.at(-1).title),false);
  const restarted=createProfiles({directory:f.directory,now:f.now}).get(id);assert.deepEqual(restarted.history,snapshot.history);assertHistoryHydrates(restarted,f.now());
});
test('valid oversized history from an earlier server remains readable with newest bounded entries',t=>{
  const f=fixture(t),id=f.make().password.profileId,file=path.join(f.directory,id+'.json'),data=JSON.parse(fs.readFileSync(file,'utf8'));
  const items=largeHistoryItems(1000,f.now());data.history.items=[...items].reverse();fs.writeFileSync(file,JSON.stringify(data),{mode:0o600});
  const snapshot=createProfiles({directory:f.directory,now:f.now}).get(id);assertHistoryHydrates(snapshot,f.now());assert.deepEqual(snapshot.history.items,items.slice(0,snapshot.history.items.length));
  f.profiles.sync(id,batch(id,1,[{type:'favorite.add',id:'51'}]));
  assert.ok(Buffer.byteLength(JSON.stringify(JSON.parse(fs.readFileSync(file,'utf8')).history))<=2*1024*1024);
});

test('replacing a password revokes its old sessions and preserves profile identity, Favorites and stats',t=>{
  const f=fixture(t),first=f.make('Same person'),id=first.password.profileId;let snapshot=f.profiles.get(id);f.tick();
  snapshot=f.profiles.sync(id,batch(id,1,[{type:'favorite.add',id:'51'},{type:'stats.add',epoch:snapshot.stats.epoch,delta:delta(snapshot,f.now())}]));
  const replacement=f.passwords.replace(id);assert.notEqual(replacement.password.id,first.password.id);assert.notEqual(replacement.value,first.value);assert.equal(replacement.password.profileId,id);
  assert.equal(f.passwords.authenticate(first.value),null);assert.equal(f.passwords.authenticate(replacement.value).profileId,id);assert.deepEqual(f.profiles.get(id),withoutAck(snapshot));
  assert.equal(f.profiles.get(id).stats.totalWatchMs,1000);assert.equal(f.profiles.list(f.passwords.list()).length,1);assert.equal(JSON.parse(fs.readFileSync(f.file)).version,1);
});

test('revoked-only profiles and their data remain when old credential rows are pruned',t=>{
  const f=fixture(t),first=f.make('Retained person'),id=first.password.profileId,snapshot=f.profiles.get(id);f.tick();
  f.profiles.sync(id,batch(id,1,[{type:'stats.add',epoch:snapshot.stats.epoch,delta:delta(snapshot,f.now())}]));f.passwords.revoke(first.password.id);
  const data=JSON.parse(fs.readFileSync(f.file));const template=data.passwords[0];for(let index=1;index<500;index++)data.passwords.push({...template,id:index.toString(16).padStart(24,'0')});fs.writeFileSync(f.file,JSON.stringify(data));
  f.make('New person');assert.equal(f.passwords.active(first.password.id),null);
  const retained=f.profiles.list(f.passwords.list()).find(row=>row.id===id);assert.ok(retained);assert.equal(retained.passwords.length,0);assert.equal(f.profiles.stats(id).stats.totalWatchMs,1000);
  const reissued=f.passwords.replace(id);assert.equal(reissued.password.profileId,id);assert.equal(f.passwords.authenticate(reissued.value).profileId,id);
});

test('credential atomic-write failure does not revoke or rebind the previous working replacement password',t=>{
  const f=fixture(t),first=f.make(),id=first.password.profileId,working=f.passwords.replace(id);
  const data=JSON.parse(fs.readFileSync(f.file));const row=data.passwords.find(value=>value.id===working.password.id);data.passwords=[row];for(let index=1;index<500;index++)data.passwords.push({...row,id:index.toString(16).padStart(24,'0'),revokedAt:row.createdAt});fs.writeFileSync(f.file,JSON.stringify(data));
  const original=fs.renameSync;
  try{fs.renameSync=(from,to)=>{if(to===f.file)throw new Error('fixture failed atomic commit');return original(from,to);};assert.throws(()=>f.passwords.replace(id));}finally{fs.renameSync=original;}
  assert.equal(f.passwords.authenticate(working.value).profileId,id);assert.equal(f.profiles.list(f.passwords.list()).find(profile=>profile.id===id).passwords.some(password=>password.id===working.password.id&&password.revokedAt===null),true);
});

test('new profile data is published only after its complete temporary file is durable',t=>{
  const f=fixture(t),original=fs.fsyncSync;
  try{fs.fsyncSync=()=>{throw new Error('fixture interrupted new profile write');};assert.throws(()=>f.make(),error=>error.code==='PROFILE_STORE_UNAVAILABLE');}finally{fs.fsyncSync=original;}
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.directory,'catalog.json'),'utf8')),{version:1,profiles:[],bindings:[]});
  assert.deepEqual(fs.readdirSync(f.directory),['catalog.json']);assert.deepEqual(JSON.parse(fs.readFileSync(f.file,'utf8')).passwords,[]);
  const created=f.make();assert.equal(f.profiles.get(created.password.profileId).revision,0);
});

test('missing/corrupt established profiles and occupied locks fail closed without deleting data or another lock',t=>{
  const f=fixture(t),id=f.make().password.profileId,file=path.join(f.directory,id+'.json'),saved=fs.readFileSync(file,'utf8');
  fs.writeFileSync(file+'.lock','busy',{mode:0o600});assert.throws(()=>f.profiles.sync(id,batch(id,1,[{type:'favorite.add',id:'51'}])));assert.equal(fs.readFileSync(file+'.lock','utf8'),'busy');fs.unlinkSync(file+'.lock');
  fs.writeFileSync(file,'{"broken":true}');assert.throws(()=>f.profiles.get(id),error=>error.code==='PROFILE_STORE_UNAVAILABLE');assert.equal(fs.readFileSync(file,'utf8'),'{"broken":true}');
  fs.unlinkSync(file);assert.throws(()=>f.profiles.get(id));assert.equal(fs.existsSync(file),false);
  fs.writeFileSync(file,saved,{mode:0o600});assert.equal(f.profiles.get(id).profile.id,id);
});

test('invalid operations are atomic and IDs, batches, epochs and client cursors are bounded',t=>{
  const f=fixture(t),id=f.make().password.profileId,before=f.profiles.get(id);
  for(const operation of [{type:'favorite.add',id:'../other'},{type:'stats.add',epoch:before.stats.epoch,delta:{version:1}},{type:'history.coverage',epoch:before.history.epoch,baseRevision:999,item:{...episode,coverage:[[0,1]],updatedAt:f.now(),watchedAt:null}},{type:'history.clear',epoch:before.history.epoch,nextEpoch:before.history.epoch},{type:'favorite.add',id:'51',extra:true}]){
    assert.throws(()=>f.profiles.sync(id,batch(id,1,[{type:'favorite.add',id:'51'},operation])));assert.deepEqual(f.profiles.get(id),before);
  }
  for(const invalidInput of [{...batch(id,1,[{type:'favorite.add',id:'51'}]),seq:0},{...batch(id,1,[{type:'favorite.add',id:'51'}]),clientId:'../client'},batch(id,1,Array.from({length:129},()=>({type:'favorite.add',id:'51'})))])assert.throws(()=>f.profiles.sync(id,invalidInput));
  assert.throws(()=>f.profiles.get('../catalog'));for(let index=0;index<64;index++)f.profiles.sync(id,batch(id,1,[{type:'favorite.add',id:'51'}],cid(index+1)));
  assert.throws(()=>f.profiles.sync(id,batch(id,1,[{type:'favorite.add',id:'51'}],cid(65))),error=>error.code==='PROFILE_CLIENT_LIMIT');
});

test('admin statistics are bounded summaries without Favorites, history, client IDs or credential secrets',t=>{
  const f=fixture(t),issued=f.make(),id=issued.password.profileId,snapshot=f.profiles.get(id);f.tick();
  f.profiles.sync(id,batch(id,1,[coverage(snapshot,f.now()),{type:'stats.add',epoch:snapshot.stats.epoch,delta:delta(snapshot,f.now())}]));
  const body=JSON.stringify(f.profiles.stats(id));for(const secret of [issued.value,'favorites','history','clients','salt','hash',cid(1),'seenChannelIds','epoch'])assert.equal(body.includes(secret),false,secret);
  assert.ok(body.length<512*1024);const stats=JSON.parse(body).stats;assert.equal(stats.totalWatchMs,1000);assert.equal(stats.sessions.count,1);assert.equal(stats.channels[0].name,'Cartoon Network');assert.equal(stats.shows[0].title,'Friends');
});

function importOverviewStats(f,issued,time,watchMs){
  const id=issued.password.profileId,snapshot=f.profiles.get(id),stats=delta(snapshot,time,{watchMs});
  return f.profiles.sync(id,batch(id,1,[{type:'profile.import',favorites:snapshot.favorites,history:{version:1,items:[]},stats}]));
}
test('overview counts recorded activity and retained revoked people without treating empty or signed-in people as online',t=>{
  const f=fixture(t),recent=f.make('Recent'),twoDays=f.make('Two days'),empty=f.make('Unwatched'),old=f.make('Old'),tenHours=f.make('Ten hours');
  importOverviewStats(f,recent,f.now(),1000);importOverviewStats(f,twoDays,f.now()-2*86400000,2000);
  importOverviewStats(f,old,f.now()-8*86400000,3000);importOverviewStats(f,tenHours,f.now()-10*3600000,4000);
  f.passwords.revoke(twoDays.password.id);f.passwords.revoke(old.password.id);f.passwords.authenticate(empty.value);
  const overview=f.profiles.overview(f.passwords.list());
  assert.equal(overview.version,1);assert.equal(overview.asOf,f.now());assert.equal(overview.activityWindowDays,7);
  assert.deepEqual(overview.people,{total:5,accessEnabled:3,watched:4,active7d:3,active24h:2});
  assert.equal(overview.totalWatchMs,10000);assert.deepEqual(overview.sessions,{count:4,longestMs:4000});
  assert.equal(overview.channels[0].watchMs,10000);assert.equal(overview.shows[0].watchMs,10000);
  assert.deepEqual(overview.topPeople.map(row=>row.id),[tenHours.password.profileId,old.password.profileId,twoDays.password.profileId,recent.password.profileId]);
  assert.ok(overview.scope.includes('not online presence'));assert.ok(overview.scope.length<=500);
  const raw=JSON.stringify(overview);for(const field of ['favorites','history','clients','passwords','salt','hash','epoch','seenChannelIds',recent.value])assert.equal(raw.includes(field),false,field);
});
test('overview cache invalidates on profile writes, key changes, independent writers and expiry without exposing mutable cached data',t=>{
  const f=fixture(t),issued=f.make(),id=issued.password.profileId;
  const first=f.profiles.overview(f.passwords.list());first.people.total=999;f.tick(1000);
  const cached=f.profiles.overview(f.passwords.list());assert.equal(cached.asOf,first.asOf);assert.equal(cached.people.total,1);
  const initial=f.profiles.get(id);f.profiles.sync(id,batch(id,1,[{type:'stats.add',epoch:initial.stats.epoch,delta:delta(initial,f.now())}]));
  assert.equal(f.profiles.overview(f.passwords.list()).totalWatchMs,1000);
  f.passwords.revoke(issued.password.id);assert.equal(f.profiles.overview(f.passwords.list()).people.accessEnabled,0);
  f.passwords.replace(id);assert.equal(f.profiles.overview(f.passwords.list()).people.accessEnabled,1);
  const second=f.make('Second');assert.equal(f.profiles.overview(f.passwords.list()).people.total,2);
  const independent=createProfiles({directory:f.directory,now:f.now}),snapshot=independent.get(second.password.profileId);
  independent.sync(snapshot.profile.id,batch(snapshot.profile.id,1,[{type:'stats.add',epoch:snapshot.stats.epoch,delta:delta(snapshot,f.now())}]));
  const changed=f.profiles.overview(f.passwords.list());assert.equal(changed.totalWatchMs,2000);f.tick(30001);
  assert.equal(f.profiles.overview(f.passwords.list()).asOf,f.now());
});
test('overview keeps latest thirty calendar dates and safely sums large retained totals',t=>{
  const f=fixture(t),amount=100*366*86400000;
  for(let person=0;person<2;person++){
    const issued=f.make(),id=issued.password.profileId,snapshot=f.profiles.get(id),stats=delta(snapshot,f.now(),{watchMs:1000});
    stats.totalWatchMs=amount;stats.channels[0].watchMs=amount;stats.shows[0].watchMs=amount;stats.sessions={count:1,longestMs:1000};
    stats.days=Array.from({length:40},(_,index)=>({date:new Date(f.now()-(index+person)*86400000).toISOString().slice(0,10),watchMs:1}));
    f.profiles.sync(id,batch(id,1,[{type:'profile.import',favorites:snapshot.favorites,history:{version:1,items:[]},stats}]));
  }
  const overview=f.profiles.overview(f.passwords.list());assert.equal(overview.totalWatchMs,amount*2);assert.ok(Number.isSafeInteger(overview.totalWatchMs));
  assert.equal(overview.channels[0].watchMs,amount*2);assert.equal(overview.days.length,30);assert.equal(overview.days.at(-1).date,new Date(f.now()).toISOString().slice(0,10));
  assert.equal(overview.days.at(-1).watchMs,1);assert.equal(overview.days.at(-2).watchMs,2);
});
test('overview fails closed if any retained profile changes to corrupt or missing data after a cached result',t=>{
  const f=fixture(t),a=f.make(),b=f.make('Other');importOverviewStats(f,a,f.now(),1000);
  assert.equal(f.profiles.overview(f.passwords.list()).totalWatchMs,1000);
  const file=path.join(f.directory,b.password.profileId+'.json'),saved=fs.readFileSync(file,'utf8');fs.writeFileSync(file,'{"invalid":true}');
  assert.throws(()=>f.profiles.overview(f.passwords.list()),error=>error.code==='PROFILE_STORE_UNAVAILABLE'&&error.status===503);
  fs.unlinkSync(file);assert.throws(()=>f.profiles.overview(f.passwords.list()),error=>error.code==='PROFILE_STORE_UNAVAILABLE');
  fs.writeFileSync(file,saved,{mode:0o600});assert.equal(f.profiles.overview(f.passwords.list()).totalWatchMs,1000);
});
test('overview enforces a global aggregation memory limit instead of returning partial rankings',t=>{
  const f=fixture(t),issued=f.make(),initial=JSON.parse(fs.readFileSync(path.join(f.directory,issued.password.profileId+'.json'),'utf8'));
  const catalog={version:1,profiles:[],bindings:[]};
  for(let person=0;person<20;person++){
    const id=(person+1).toString(16).padStart(24,'0'),data=JSON.parse(JSON.stringify(initial));
    data.profileId=id;data.stats={...emptyStats(f.now()),totalWatchMs:2000,sessions:{count:1,longestMs:1},shows:Array.from({length:2000},(_,index)=>{const title=(`Person ${person} Show ${index} `).padEnd(200,'x');return{key:title.toLowerCase(),title,watchMs:1,lastWatchedAt:f.now()};})};
    catalog.profiles.push({id,label:'Retained person',createdAt:new Date(f.now()).toISOString()});fs.writeFileSync(path.join(f.directory,id+'.json'),JSON.stringify(data),{mode:0o600});
  }
  fs.writeFileSync(path.join(f.directory,'catalog.json'),JSON.stringify(catalog),{mode:0o600});
  assert.throws(()=>f.profiles.overview([]),error=>error.code==='OVERVIEW_DATA_LIMIT'&&error.status===503);
});

test('POSIX profile files and catalog reject symlinks, hardlinks and public permissions',{skip:process.platform==='win32'},t=>{
  const f=fixture(t),id=f.make().password.profileId,file=path.join(f.directory,id+'.json'),saved=fs.readFileSync(file);
  fs.chmodSync(file,0o644);assert.throws(()=>f.profiles.get(id));fs.chmodSync(file,0o600);
  const moved=file+'.original';fs.renameSync(file,moved);fs.symlinkSync(moved,file);assert.throws(()=>f.profiles.get(id));fs.unlinkSync(file);fs.linkSync(moved,file);assert.throws(()=>f.profiles.get(id));fs.unlinkSync(file);fs.unlinkSync(moved);fs.writeFileSync(file,saved,{mode:0o600});
  fs.chmodSync(f.directory,0o755);assert.throws(()=>createProfiles({directory:f.directory}));fs.chmodSync(f.directory,0o700);
});
