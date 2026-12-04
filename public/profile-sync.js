(function(root,factory){
  'use strict';
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else {
    let storage;try{storage=root.localStorage;}catch{}
    root.CharliflixProfileSync=Object.freeze({...api,...api.create({window:root,storage,fetch:root.fetch?.bind(root)})});
  }
})(typeof window==='object'?window:globalThis,function(){
  'use strict';
  const FAVORITES='charliflix:favorites:v1',HISTORY='charliflix:watch-history:v1',STATS='charliflix:viewing-stats:v1';
  const KEYS=[FAVORITES,HISTORY,STATS],PREFIX='charliflix:profile:v1:',IDENTITY=PREFIX+'identity';
  const EXTRAS=['channel-room:last-channel','charliflix:scheduled-tunes'],SCOPED=[...KEYS,...EXTRAS];
  const ID=/^[a-f0-9]{24}$/,CLIENT=/^[a-f0-9]{32}$/,CHANNEL=/^[a-z0-9][a-z0-9-]{0,63}$/;
  const DEFAULTS=['339','1054','310','317','298','303'];
  const MAX_BYTES=2*1024*1024,IMPORT_BYTES=5*1024*1024,RESPONSE_BYTES=6*1024*1024,MAX_OPS=128,MAX_JOURNAL=4096;
  const byteLength=value=>new TextEncoder().encode(value).byteLength;
  const clone=value=>JSON.parse(JSON.stringify(value));
  const integer=value=>Number.isSafeInteger(value)&&value>=0;
  const epoch=value=>typeof value==='string'&&/^[a-z0-9-]{1,64}$/.test(value);
  function emptyStats(time,token){return{version:1,epoch:token,startedAt:time,updatedAt:time,totalWatchMs:0,channels:[],shows:[],days:[],seenChannelIds:[],uniqueChannelsLimited:false,sessions:{count:0,longestMs:0}};}
  function historyKey(item){
    if(!item||typeof item.title!=='string')return null;
    const normalize=value=>String(value||'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().normalize('NFKC').toLowerCase();
    const title=normalize(item.title),match=String(item.episode||'').toUpperCase().match(/^S(\d{1,3})E(\d{1,4})(?:-E?(\d{1,4}))?$/);
    const episode=match?`S${Number(match[1])}E${Number(match[2])}${match[3]?`-E${Number(match[3])}`:''}`:'';
    const subtitle=normalize(item.subtitle);
    return title&&(episode||subtitle&&subtitle!==title)?JSON.stringify([title,episode?'episode:'+episode:'title:'+subtitle]):null;
  }
  function ranges(values){
    const out=[];
    for(const value of values.filter(v=>Array.isArray(v)&&v.length===2&&v.every(Number.isInteger)&&v[0]>=0&&v[1]<=1000000&&v[1]>v[0]).sort((a,b)=>a[0]-b[0])){
      const last=out.at(-1);if(last&&value[0]<=last[1]+1)last[1]=Math.max(last[1],value[1]);else out.push([...value]);
    }
    return out.slice(0,128);
  }
  function mergeStats(base,delta){
    const result=clone(base);result.startedAt=Math.min(base.startedAt,delta.startedAt);result.updatedAt=Math.max(base.updatedAt,delta.updatedAt);
    result.totalWatchMs+=delta.totalWatchMs;result.sessions.count+=delta.sessions.count;result.sessions.longestMs=Math.max(result.sessions.longestMs,delta.sessions.longestMs);
    const seen=new Set(result.seenChannelIds);
    for(const id of delta.seenChannelIds){if(seen.size<5000||seen.has(id))seen.add(id);else result.uniqueChannelsLimited=true;}
    result.seenChannelIds=[...seen];result.uniqueChannelsLimited ||= delta.uniqueChannelsLimited;
    for(const [name,key,limit]of[['channels','id',500],['shows','key',2000]]){
      const rows=new Map(result[name].map(row=>[row[key],row]));
      for(const row of delta[name]){const before=rows.get(row[key]);rows.set(row[key],{...row,...before&&before.lastWatchedAt>row.lastWatchedAt?before:{},watchMs:(before?.watchMs||0)+row.watchMs,...name==='channels'?{sessions:(before?.sessions||0)+row.sessions}:{},lastWatchedAt:Math.max(before?.lastWatchedAt||0,row.lastWatchedAt)});}
      result[name]=[...rows.values()].sort((a,b)=>b.lastWatchedAt-a.lastWatchedAt).slice(0,limit);
    }
    const days=new Map(result.days.map(row=>[row.date,row.watchMs]));for(const row of delta.days)days.set(row.date,(days.get(row.date)||0)+row.watchMs);
    result.days=[...days].sort((a,b)=>b[0].localeCompare(a[0])).slice(0,730).map(([date,watchMs])=>({date,watchMs}));return result;
  }
  function reduce(snapshot,operations,time=Date.now()){
    const value=clone(snapshot),history=new Map(value.history.items.map(item=>[historyKey(item),item]));
    for(const op of operations){
      if(op.type==='favorite.add'){if(!value.favorites.ids.includes(op.id)&&value.favorites.ids.length<500)value.favorites.ids.push(op.id);}
      else if(op.type==='favorite.remove')value.favorites.ids=value.favorites.ids.filter(id=>id!==op.id);
      else if(op.type==='history.clear'&&op.epoch===value.history.epoch){history.clear();value.history.epoch=op.nextEpoch;}
      else if(op.type==='history.unwatch'&&op.epoch===value.history.epoch)history.delete(historyKey(op.item));
      else if(op.type==='history.watched'&&op.epoch===value.history.epoch){const key=historyKey(op.item);if(key)history.set(key,{...op.item,coverage:[[0,1000000]],updatedAt:time,watchedAt:time});}
      else if(op.type==='history.coverage'&&op.epoch===value.history.epoch){
        const key=historyKey(op.item);if(!key)continue;
        // A newer canonical removal must not become the baseline for new local
        // coverage. Keep the older operation queued for the server's decision.
        if(!history.has(key)&&op.baseRevision<snapshot.revision)continue;
        const old=history.get(key),coverage=ranges([...(old?.coverage||[]),...op.item.coverage]);
        history.set(key,{...op.item,coverage,watchedAt:old?.watchedAt??op.item.watchedAt??null,updatedAt:Math.max(old?.updatedAt||0,op.item.updatedAt)});
      }else if(op.type==='stats.clear'&&op.epoch===value.stats.epoch)value.stats=emptyStats(time,op.nextEpoch);
      else if(op.type==='stats.add'&&op.epoch===value.stats.epoch)value.stats=mergeStats(value.stats,op.delta);
      else if(op.type==='profile.import'&&value.importAllowed){
        value.favorites=clone(op.favorites);history.clear();for(const item of op.history.items)history.set(historyKey(item),clone(item));
        value.stats={...clone(op.stats),epoch:value.stats.epoch};value.imported=true;value.importAllowed=false;
      }
    }
    value.history.items=[...history.values()].sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,2000);return value;
  }
  function validateSnapshot(data){
    if(!data||data.enabled!==true||!ID.test(data.profile?.id||'')||typeof data.profile.label!=='string'||data.profile.label.length>80||typeof data.profile.createdAt!=='string'||!Number.isFinite(Date.parse(data.profile.createdAt))||!integer(data.revision)||data.favorites?.version!==1||!Array.isArray(data.favorites.ids)||data.favorites.ids.length>500||data.favorites.ids.some(id=>!CHANNEL.test(id))||data.history?.version!==1||!epoch(data.history.epoch)||!Array.isArray(data.history.items)||data.history.items.length>2000||data.stats?.version!==1||!epoch(data.stats.epoch)||!integer(data.stats.totalWatchMs)||!Array.isArray(data.stats.channels)||!Array.isArray(data.stats.shows)||!Array.isArray(data.stats.days)||!Array.isArray(data.stats.seenChannelIds)||!integer(data.stats.sessions?.count)||!integer(data.stats.sessions?.longestMs))throw new Error('Invalid profile response');
    return clone(data);
  }
  function create(options={}){
    const window=options.window||globalThis,raw=options.storage,fetcher=options.fetch||window.fetch?.bind(window),now=options.now||Date.now;
    const later=options.setTimeout||window.setTimeout?.bind(window)||setTimeout,cancel=options.clearTimeout||window.clearTimeout?.bind(window)||clearTimeout;
    const locks=options.locks||window.navigator?.locks,crypto=options.crypto||window.crypto||globalThis.crypto;
    const listeners=new Set(),memo=new Map(),knownKeys=new Set(),coverageSlots=new Map(),removers=[];
    let favoriteStore=null,historyStore=null,statsStore=null,statsTracker=null,base=null,view=null,hosted=null,disposed=false,applying=false;
    let generation=0,network=null,syncTimer=null,pollTimer=null,running=null,pulling=null,writerSequence=0,publishing='';
    let state={mode:'pending',ready:false,blocked:true,profile:null,status:'loading',requiresImport:false,importAvailable:false,lastSyncAt:null,message:'Loading your profile…',pending:0};
    function random(bytes=16){const values=new Uint8Array(bytes);if(typeof crypto?.getRandomValues!=='function')throw new Error('Secure browser storage is unavailable');crypto.getRandomValues(values);return[...values].map(value=>value.toString(16).padStart(2,'0')).join('');}
    let writer;try{writer=random();}catch{writer='';}
    const prefix=id=>PREFIX+id+':',activePrefix=()=>prefix(state.profile?.id||''),cacheKey=key=>activePrefix()+(KEYS.includes(key)?'cache:':'local:')+key;
    function notify(){const publicState=JSON.stringify(state);if(publicState===publishing)return;publishing=publicState;for(const listener of listeners){try{listener(clone(state));}catch{}}}
    function update(values){state={...state,...values};notify();}
    function readRaw(key){return raw?.getItem(key)??null;}
    function setRaw(key,value){if(!raw||typeof raw.setItem!=='function')throw new Error('Browser storage is unavailable');raw.setItem(key,value);knownKeys.add(key);}
    function removeRaw(key){raw?.removeItem?.(key);knownKeys.delete(key);}
    const storage={
      getItem(key){if(!SCOPED.includes(key)||state.mode==='local')return readRaw(key);if(state.mode!=='profile')return null;if(!memo.has(key)){let value=null;try{value=readRaw(cacheKey(key));}catch{}memo.set(key,value);}return memo.get(key);},
      setItem(key,value){if(!SCOPED.includes(key)||state.mode==='local'){setRaw(key,value);return;}if(state.mode!=='profile')throw new Error('Profile not ready');memo.set(key,String(value));try{setRaw(cacheKey(key),String(value));}catch{ /* The operation journal is the durability boundary, not this rendered cache. */ }},
      removeItem(key){if(!SCOPED.includes(key)||state.mode==='local'){removeRaw(key);return;}if(state.mode!=='profile')throw new Error('Profile not ready');memo.delete(key);removeRaw(cacheKey(key));},
    };
    function localKeys(){const keys=new Set(knownKeys);if(raw&&Number.isInteger(raw.length)&&typeof raw.key==='function'){if(raw.length>20000)throw new Error('Browser storage is full');for(let index=0;index<raw.length;index++){const key=raw.key(index);if(typeof key==='string')keys.add(key);}}return [...keys];}
    function journal(){
      if(!state.profile)return[];const start=activePrefix()+'op:',entries=[];
      for(const key of localKeys().filter(key=>key.startsWith(start)).sort()){
        const text=readRaw(key);if(!text)continue;const record=JSON.parse(text);
        if(!record||!CLIENT.test(record.revision||'')||!record.operation||typeof record.operation.type!=='string'||byteLength(text)>(record.operation.type==='profile.import'?IMPORT_BYTES:MAX_BYTES))throw new Error('Saved profile changes need review');
        entries.push({key,revision:record.revision,operation:record.operation});
        if(entries.length>MAX_JOURNAL)throw new Error('Too many pending profile changes');
      }return entries;
    }
    function writeIdentity(value){try{setRaw(IDENTITY,JSON.stringify(value));}catch{}}
    function stopNetwork(){generation++;cancel(syncTimer);cancel(pollTimer);syncTimer=pollTimer=null;network?.abort();network=null;}
    function quarantine(mode,message,reason){
      flushStores();
      stopNetwork();base=view=null;memo.clear();coverageSlots.clear();
      update({mode,ready:false,blocked:true,profile:null,status:mode==='expired'?'error':'loading',requiresImport:false,importAvailable:false,pending:0,message,reason});
      applying=true;try{historyStore?.resetStorage?.();statsStore?.resetStorage?.();statsTracker?.reset();favoriteStore?.resetStorage?.();}finally{applying=false;}
    }
    function schedule(delay=15000){if(disposed||state.mode!=='profile'||!state.ready||state.blocked)return;if(syncTimer!==null&&delay>=1000)return;cancel(syncTimer);syncTimer=later(()=>{syncTimer=null;void flush();},delay);}
    function armPoll(){cancel(pollTimer);if(disposed||state.mode!=='profile'||state.blocked)return;pollTimer=later(()=>{pollTimer=null;void pull();},30000);}
    function enqueue(operation,{automatic=false,coalesce=null}={}){
      if(applying||state.mode==='local')return{ok:true,durable:false};
      if(state.mode!=='profile'||state.blocked||!state.profile||!writer)return{ok:false,code:'profile-not-ready'};
      try{
        const allowance=operation.type==='profile.import'?IMPORT_BYTES:MAX_BYTES;
        // Reserve envelope space even at the largest safe sequence number.
        if(byteLength(JSON.stringify({profileId:state.profile.id,clientId:writer,seq:Number.MAX_SAFE_INTEGER,operations:[operation]}))>allowance)throw new Error('Profile change is too large');
        let key=coalesce&&coverageSlots.get(coalesce);
        if(!key||!readRaw(key)){if(journal().length>=MAX_JOURNAL)throw new Error('Too many pending profile changes');key=activePrefix()+'op:'+String(now()).padStart(16,'0')+'-'+String(++writerSequence).padStart(10,'0')+'-'+writer;}
        const record={revision:random(),operation:clone(operation)};setRaw(key,JSON.stringify(record));
        // Once the operation is durable, later cache/enumeration/UI failures
        // must never tell the measuring store to enqueue the same delta again.
        try{if(coalesce)coverageSlots.set(coalesce,key);update({status:'pending',pending:journal().length,message:'Profile changes are waiting to sync.'});schedule(automatic?15000:250);}catch{}
        return{ok:true,durable:true};
      }catch{update({status:'error',message:'Couldn’t save profile changes on this device. Keep this page open and try again.'});return{ok:false,code:'storage'};}
    }
    function favoriteChanged(operation){return enqueue(operation);}
    function historyChanged(operation){
      if(applying||state.mode==='local')return{ok:true,durable:false};if(state.mode!=='profile'||!view)return{ok:false,code:'profile-not-ready'};
      const value=clone(operation);value.epoch=view.history.epoch;
      if(value.type==='history.clear'){value.nextEpoch=random();coverageSlots.clear();}
      if(value.type==='history.coverage')value.baseRevision=base.revision;
      const key=value.type==='history.coverage'?value.epoch+':'+value.baseRevision+':'+historyKey(value.item):null;
      const result=enqueue(value,{automatic:value.type==='history.coverage',coalesce:key});
      if(result.ok&&value.type==='history.clear')view.history={version:1,epoch:value.nextEpoch,items:[]};
      else if(result.ok&&['history.watched','history.unwatch'].includes(value.type))coverageSlots.clear();
      return result;
    }
    function statsChanged(delta){if(applying||state.mode==='local')return{ok:true,durable:false};if(state.mode!=='profile'||!view||delta.epoch!==view.stats.epoch)return{ok:false,code:'profile-not-ready'};return enqueue({type:'stats.add',epoch:delta.epoch,delta});}
    function statsCleared(value){if(applying||state.mode==='local')return{ok:true,durable:false};if(state.mode!=='profile'||!view||value.epoch!==view.stats.epoch)return{ok:false,code:'profile-not-ready'};const result=enqueue({type:'stats.clear',epoch:value.epoch,nextEpoch:value.nextEpoch});if(result.ok)view.stats=emptyStats(now(),value.nextEpoch);return result;}
    function finishLocal(){
      base=view=null;memo.clear();state={...state,mode:'local'};applying=true;try{historyStore?.resetStorage?.();statsStore?.resetStorage?.();statsTracker?.reset();favoriteStore?.resetStorage?.();}finally{applying=false;}
      update({mode:'local',ready:true,blocked:false,profile:null,status:'synced',requiresImport:false,importAvailable:false,pending:0,message:'Saved on this device.',reason:null});writeIdentity({mode:'local'});return clone(state);
    }
    function legacy(){
      let favorites={version:1,ids:DEFAULTS.slice()},history={version:1,items:[]},stats=emptyStats(now(),random()),meaningful=false;
      try{const saved=readRaw(FAVORITES);if(saved&&saved.length<=65536){const value=JSON.parse(saved);if(value.version===1&&Array.isArray(value.ids)&&value.ids.length<=500&&value.ids.every(id=>CHANNEL.test(id))){favorites=value;meaningful=value.ids.length!==DEFAULTS.length||value.ids.some(id=>!DEFAULTS.includes(id));}}}catch{}
      try{const saved=readRaw(HISTORY);if(saved&&saved.length<=MAX_BYTES){const value=JSON.parse(saved);if(value.version===1&&Array.isArray(value.items)&&value.items.length<=2000){history=value;meaningful ||= value.items.length>0;}}}catch{}
      try{const saved=readRaw(STATS);if(saved&&saved.length<=MAX_BYTES){const value=JSON.parse(saved);if(value.version===1&&integer(value.totalWatchMs)&&value.totalWatchMs>0){stats=value;meaningful=true;}}}catch{}
      return{favorites,history,stats,meaningful};
    }
    function flushStores(){if(!['profile','local'].includes(state.mode)||applying)return;historyStore?.flush();statsStore?.flush();}
    function applyView(){
      if(state.mode!=='profile'||!base)return;
      flushStores();const operations=journal().map(entry=>entry.operation);view=reduce(base,operations,now());
      applying=true;try{
        storage.setItem(FAVORITES,JSON.stringify(view.favorites));storage.setItem(HISTORY,JSON.stringify({version:1,items:view.history.items}));storage.setItem(STATS,JSON.stringify(view.stats));
        favoriteStore?.hydrate(view.favorites);historyStore?.hydrate({version:1,items:view.history.items});statsStore?.hydrate(view.stats,{preservePending:true});
      }finally{applying=false;}
      const unsaved=statsStore?.hasPending?.()===true;
      update({pending:operations.length,status:unsaved?'error':operations.length?'pending':'synced',message:unsaved?'Some viewing time is waiting for device storage. Keep this page open and retry.':operations.length?'Profile changes are waiting to sync.':'Profile is up to date.'});
    }
    function attachFavorites(store){favoriteStore=store;if(state.mode==='profile')applyView();else store?.refresh();}
    function attachHistory(store){historyStore=store;if(state.mode==='profile')applyView();else store?.refresh();}
    function attachStats(store,tracker){statsStore=store;statsTracker=tracker;if(state.mode==='profile')applyView();else store?.refresh();}
    async function request(url,init={}){
      const controller=new AbortController(),current=generation;network=controller;let timeout,reader;
      const deadline=new Promise((_,reject)=>{timeout=later(()=>{controller.abort();reject(new Error('Profile request timed out'));},10000);});
      try{const result=await Promise.race([(async()=>{
        const response=await fetcher(url,{credentials:'same-origin',cache:'no-store',...init,signal:controller.signal});
        if(response.status===401){void response.body?.cancel?.().catch?.(()=>{});return{response,data:null};}
        const advertised=response.headers?.get?.('Content-Length');if(advertised!==undefined&&advertised!==null&&(!/^\d+$/.test(advertised)||Number(advertised)>RESPONSE_BYTES))throw new Error('Profile response is too large');
        let data;
        if(response.body?.getReader){reader=response.body.getReader();let size=0;const chunks=[];for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>RESPONSE_BYTES)throw new Error('Profile response is too large');chunks.push(part.value);}const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}data=JSON.parse(new TextDecoder().decode(bytes));}
        else {data=await response.json();if(byteLength(JSON.stringify(data))>RESPONSE_BYTES)throw new Error('Profile response is too large');}
        return{response,data};
      })(),deadline]);const{response,data}=result;
        if(current!==generation||disposed)throw new Error('Profile request cancelled');
        if(response.status===401){expire();throw new Error('Signed out');}
        if(!response.ok){const failure=new Error(data?.error?.message||'Profile unavailable');failure.code=data?.error?.code;failure.status=response.status;throw failure;}
        return data;
      }finally{cancel(timeout);if(reader)void reader.cancel().catch(()=>{});if(network===controller)network=null;}
    }
    function accept(data){
      const next=validateSnapshot(data);
      if(state.mode==='profile'&&state.profile?.id!==next.profile.id){quarantine('error','Your signed-in profile changed. Reload Charliflix to continue.','identity-changed');return false;}
      if(base&&next.revision<base.revision)return true;
      flushStores();base=next;const first=state.mode!=='profile';
      state={...state,mode:'profile',profile:clone(next.profile),blocked:false,lastSyncAt:now(),reason:null};
      try{setRaw(activePrefix()+'snapshot',JSON.stringify(next));}catch{}
      let decision=null;try{decision=readRaw(activePrefix()+'import-decision');}catch{}
      const importAvailable=next.importAllowed===true&&legacy().meaningful;
      state={...state,importAvailable,requiresImport:importAvailable&&!decision,ready:!(importAvailable&&!decision)};
      if(first)writeIdentity({mode:'profile',id:next.profile.id});
      applyView();notify();armPoll();return true;
    }
    async function initialize(value={}){
      hosted=value.hosted===true;stopNetwork();quarantine('pending','Loading your profile…',null);
      if(!hosted)return finishLocal();
      try{
        if(typeof fetcher!=='function')throw new Error('Profile service unavailable');
        const data=await request('/api/profile');if(data?.enabled===false)return finishLocal();
        if(typeof locks?.request!=='function')throw new Error('This browser needs Web Locks support to sync a personal profile. Update your browser and try again.');
        if(!writer)throw new Error('Secure browser storage is unavailable. Update your browser and try again.');
        const identified=validateSnapshot(data),savedInflight=readRaw(prefix(identified.profile.id)+'inflight');
        if(savedInflight){
          // A GET cannot say whether a lost POST response committed. Replaying
          // that exact envelope must establish the canonical baseline before
          // any queued additive deltas are overlaid or the player starts.
          state={...state,mode:'profile',profile:clone(identified.profile),blocked:false,ready:false};writeIdentity({mode:'profile',id:identified.profile.id});
          await flush();
          if(state.mode==='profile'&&readRaw(prefix(identified.profile.id)+'inflight'))update({ready:false,blocked:true,status:state.status==='offline'?'offline':'error',reason:state.reason||'unconfirmed-sync',message:state.status==='offline'?'Couldn’t confirm previously saved changes. Retry your profile connection before watching.':state.message});
          return clone(state);
        }
        accept(data);if(state.ready&&journal().length)void flush();return clone(state);
      }catch(error){if(state.mode!=='expired')quarantine('error',error.message||'Couldn’t load your profile. Try again.','initialization');update({status:'error'});return clone(state);}
    }
    async function withLock(callback){if(typeof locks?.request!=='function')throw new Error('Profile locking unavailable');return locks.request('charliflix-profile-sync:'+state.profile.id,{mode:'exclusive'},callback);}
    async function flush(options={}){
      if(disposed||state.mode!=='profile'||state.blocked)return clone(state);
      if(running){await running;if(state.mode==='profile'&&!state.blocked&&state.status!=='offline'&&journal().length)return flush(options);return clone(state);}
      flushStores();cancel(syncTimer);syncTimer=null;const currentProfile=state.profile.id,current=generation;
      running=(async()=>{
        try{await withLock(async()=>{
          if(current!==generation||state.profile?.id!==currentProfile)return;
          const start=prefix(currentProfile),inflightKey=start+'inflight',metaKey=start+'client';
          let saved=readRaw(inflightKey),inflight=saved?JSON.parse(saved):null;
          if(!inflight){
            let entries=journal().slice(0,MAX_OPS);if(!entries.length)return;const importing=entries.find(entry=>entry.operation.type==='profile.import');if(importing)entries=[importing];
            const metaText=readRaw(metaKey);let meta=metaText?JSON.parse(metaText):{clientId:random(),seq:0};
            if(!meta||!CLIENT.test(meta.clientId||'')||!integer(meta.seq)||meta.seq>=Number.MAX_SAFE_INTEGER)throw new Error('Saved profile sequence needs review');
            if(!importing){const selected=[];for(const entry of entries){const candidate=[...selected,entry],size=byteLength(JSON.stringify({profileId:currentProfile,clientId:meta.clientId,seq:meta.seq+1,operations:candidate.map(value=>value.operation)}));if(size>MAX_BYTES)break;selected.push(entry);}entries=selected;if(!entries.length)throw new Error('Saved profile changes are too large');}
            const body=JSON.stringify({profileId:currentProfile,clientId:meta.clientId,seq:meta.seq+1,operations:entries.map(entry=>entry.operation)});
            if(byteLength(body)>(importing?IMPORT_BYTES:MAX_BYTES)||options.keepalive&&byteLength(body)>60000)throw new Error('Profile changes need a normal connection to sync.');
            inflight={clientId:meta.clientId,seq:meta.seq+1,body,entries:entries.map(({key,revision})=>({key,revision}))};setRaw(metaKey,JSON.stringify(meta));setRaw(inflightKey,JSON.stringify(inflight));
          }
          if(!inflight||!CLIENT.test(inflight.clientId||'')||!Number.isSafeInteger(inflight.seq)||inflight.seq<1||typeof inflight.body!=='string'||byteLength(inflight.body)>IMPORT_BYTES||!Array.isArray(inflight.entries)||inflight.entries.length>MAX_OPS)throw new Error('Saved profile changes need review.');
          if(inflight.entries.some(entry=>!entry||typeof entry.key!=='string'||!entry.key.startsWith(start+'op:')||!CLIENT.test(entry.revision||'')))throw new Error('Saved profile changes need review.');
          const sent=JSON.parse(inflight.body);if(sent.profileId!==currentProfile||sent.clientId!==inflight.clientId||sent.seq!==inflight.seq)throw new Error('Saved profile changes do not match this profile.');
          const importing=sent.operations?.length===1&&sent.operations[0].type==='profile.import';if(!importing&&byteLength(inflight.body)>MAX_BYTES)throw new Error('Saved profile changes are too large');
          let data;
          try{data=await request(importing?'/api/profile/import':'/api/profile/sync',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:inflight.body,...options.keepalive?{keepalive:true}:{}});}
          catch(error){
            if(error.code!=='PROFILE_IMPORT_UNAVAILABLE'||!importing||current!==generation||state.profile?.id!==currentProfile)throw error;
            // A definitive rejection means another device started this profile.
            // Retire only this uncommitted import; the untouched legacy data is
            // still available on this device, and normal profile edits can sync.
            for(const entry of inflight.entries){let record;try{record=JSON.parse(readRaw(entry.key)||'null');}catch{}if(record?.revision===entry.revision&&record.operation?.type==='profile.import')removeRaw(entry.key);}
            removeRaw(inflightKey);setRaw(start+'import-decision','unavailable');
            const canonical=await request('/api/profile');if(!accept(canonical))return;
            update({message:'This profile was already started on another device. Your previous device data is still saved separately.'});return;
          }
          if(current!==generation||state.profile?.id!==currentProfile)return;
          if(data.ack?.clientId!==inflight.clientId||data.ack?.seq!==inflight.seq)throw new Error('Profile acknowledgement did not match.');
          validateSnapshot(data);
          if(data.profile.id!==currentProfile)throw Object.assign(new Error('Signed-in profile changed'),{code:'PROFILE_ID_MISMATCH'});
          for(const entry of inflight.entries){if(typeof entry.key!=='string'||!entry.key.startsWith(start+'op:'))throw new Error('Saved profile changes need review');let record;try{record=JSON.parse(readRaw(entry.key)||'null');}catch{}if(record?.revision===entry.revision)removeRaw(entry.key);}
          setRaw(metaKey,JSON.stringify({clientId:inflight.clientId,seq:inflight.seq}));removeRaw(inflightKey);accept(data);
        });
        }catch(error){
          if(current!==generation||state.mode==='expired')return clone(state);
          if(error.code==='PROFILE_ID_MISMATCH'){quarantine('error','Your signed-in profile changed. Reload Charliflix to continue.','identity-changed');}
          else if(['PROFILE_SEQUENCE_CONFLICT','PROFILE_CLIENT_LIMIT'].includes(error.code)||[400,413].includes(error.status)){update({status:'error',blocked:true,ready:false,message:'Saved profile changes need review before syncing can continue.',reason:error.code||'invalid-changes'});}
          else update({status:'offline',message:'Couldn’t sync right now. Your saved changes will retry when the connection returns.'});
        }finally{running=null;if(state.mode==='profile'&&!state.blocked){let count=0;try{count=journal().length;}catch{}update({pending:count});if(count)schedule(15000);armPoll();}}
        return clone(state);
      })();return running;
    }
    async function pull(){
      if(disposed||state.mode!=='profile'||state.blocked)return clone(state);if(running){armPoll();return clone(state);}
      // Until an inflight envelope is acknowledged, a fresh GET could already
      // include its additive stats. Preserve the existing view and retry it.
      try{if(readRaw(activePrefix()+'inflight')){await flush();return clone(state);}}catch{update({status:'error',message:'Couldn’t read saved profile changes. Keep this page open and retry.'});return clone(state);}
      const current=generation;try{
        const data=await request('/api/profile');if(current!==generation)return clone(state);
        if(data?.enabled===false){quarantine('error','Your signed-in profile changed. Reload Charliflix to continue.','identity-changed');return clone(state);}
        const identified=validateSnapshot(data);
        if(identified.profile.id!==state.profile.id){quarantine('error','Your signed-in profile changed. Reload Charliflix to continue.','identity-changed');return clone(state);}
        // A POST may have started while this GET was awaiting its response.
        // Do not overlay its possibly committed delta on this new baseline.
        if(running||readRaw(activePrefix()+'inflight'))return clone(state);
        accept(identified);if(state.ready&&journal().length)void flush();
      }
      catch(error){if(current===generation&&state.mode!=='expired')update({status:'offline',message:'Couldn’t refresh your profile. Changes remain saved on this device.'});}finally{armPoll();}return clone(state);
    }
    async function importLocal(){
      if(state.mode!=='profile'||!state.importAvailable||state.blocked)return clone(state);
      let pending;try{pending=journal().some(entry=>entry.operation.type==='profile.import');}catch{return clone(state);}
      if(!pending){const data=legacy();if(!data.meaningful)return skipImport();const result=enqueue({type:'profile.import',favorites:data.favorites,history:data.history,stats:data.stats});if(!result.ok)return clone(state);}
      await flush();if(state.mode==='profile'&&base?.imported===true){try{setRaw(activePrefix()+'import-decision','imported');}catch{}update({requiresImport:false,importAvailable:false,ready:true});schedule(250);}return clone(state);
    }
    function skipImport(){
      if(state.mode!=='profile')return clone(state);try{if(journal().some(entry=>entry.operation.type==='profile.import')){update({message:'An import is pending. Retry syncing before changing this decision.'});return clone(state);}setRaw(activePrefix()+'import-decision','skipped');}catch{update({status:'error',message:'Couldn’t save your import choice on this device.'});return clone(state);}
      update({requiresImport:false,ready:true});schedule(250);return clone(state);
    }
    function expire(){quarantine('expired','Sign in to keep using your personal profile.','signed-out');writeIdentity({mode:'expired'});}
    async function retry(){if(state.mode==='profile'&&!state.blocked){await flush();return pull();}return initialize({hosted:hosted===true});}
    function listen(target,type,handler){target?.addEventListener?.(type,handler);removers.push(()=>target?.removeEventListener?.(type,handler));}
    listen(window,'storage',event=>{
      if(disposed)return;
      if(event.key===IDENTITY&&(state.mode==='profile'||hosted===true&&state.mode==='local')){let identity;try{identity=JSON.parse(event.newValue||'null');}catch{}const same=state.mode==='profile'?identity?.mode==='profile'&&identity.id===state.profile.id:identity?.mode==='local';if(!same)quarantine('error','Your signed-in profile changed in another tab. Reload Charliflix to continue.','identity-changed');return;}
      if(state.mode!=='profile'||!event.key?.startsWith(activePrefix()))return;
      if(event.key===activePrefix()+'snapshot'&&event.newValue){try{if(readRaw(activePrefix()+'inflight')){schedule(250);return;}const data=JSON.parse(event.newValue);if(data.profile?.id===state.profile.id&&(!base||data.revision>base.revision)){flushStores();base=validateSnapshot(data);applyView();}}catch{}}
      else if(event.key.startsWith(activePrefix()+'op:')&&event.newValue)schedule(1000);
    });
    listen(window,'pagehide',()=>{flushStores();void flush({keepalive:true});});
    listen(window,'pageshow',()=>{if(state.mode==='profile'&&state.ready)void pull();});
    listen(window.document,'visibilitychange',()=>{if(window.document?.hidden===false&&state.mode==='profile'&&state.ready)void pull();});
    return Object.freeze({storage,initialize,getState:()=>clone(state),subscribe(listener){listeners.add(listener);listener(clone(state));return()=>listeners.delete(listener);},attachFavorites,attachHistory,attachStats,favoriteChanged,historyChanged,statsChanged,statsCleared,flush,pull,retry,importLocal,skipImport,expire,destroy(){if(disposed)return;flushStores();stopNetwork();disposed=true;memo.clear();listeners.clear();for(const remove of removers)remove();}});
  }
  return{create,FAVORITES_KEY:FAVORITES,HISTORY_KEY:HISTORY,STATS_KEY:STATS,IDENTITY_KEY:IDENTITY,reduce,validateSnapshot};
});
