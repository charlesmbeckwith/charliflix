'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createStore,createFeedMemory,createController,readRestoreIds,FAVORITES_KEY,SUCCESS_FEEDS_KEY}=require('../public/channel-library.js');
const channel=(id,name=id,extra={})=>({id,name,enabled:true,feeds:[{id:'stream',enabled:true},{id:'cast',enabled:true}],...extra});
function storage(initial={}){const values=new Map(Object.entries(initial));return {values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};}

test('Favorites seed once, keep an intentionally empty list, validate saved IDs and preserve add order',()=>{
  const saved=storage(),seeds=['339','1054','310','317','298','303'];
  const first=createStore({storage:saved,seedIds:seeds});assert.deepEqual(first.list(),seeds);
  assert.deepEqual(JSON.parse(saved.getItem(FAVORITES_KEY)),{version:1,ids:seeds});
  for(const id of seeds)assert.equal(first.remove(id).ok,true);
  const reopened=createStore({storage:saved,seedIds:seeds});assert.deepEqual(reopened.list(),[]);
  reopened.add('51');reopened.add('us-history');reopened.add('51');assert.deepEqual(reopened.list(),['51','us-history']);
  assert.equal(reopened.add('https://attacker.example').ok,false);
  const malformed=storage({[FAVORITES_KEY]:JSON.stringify({version:1,ids:['51','51','bad/id','us-history',null]})});
  assert.deepEqual(createStore({storage:malformed,seedIds:seeds}).list(),['51','us-history']);
});

test('a failed favorite save does not claim success or discard the previous list',()=>{
  const saved=storage({[FAVORITES_KEY]:'{"version":1,"ids":["339"]}'});saved.setItem=()=>{throw new Error('Full');};
  const store=createStore({storage:saved});assert.deepEqual(store.add('51'),{ok:false,code:'storage'});assert.deepEqual(store.list(),['339']);
});

test('restore IDs include bounded current and scheduled channels without rewriting scheduling storage',()=>{
  const saved=storage({'charliflix:scheduled-tunes':JSON.stringify({version:1,items:[{channelId:'us-history'},{channelId:'339'},{channelId:'../bad'}]})});
  assert.deepEqual(readRestoreIds(saved,'51'),['51','us-history','339']);
  assert.equal(saved.values.size,1);
});

test('successful feed memory requires ten seconds of real continuous progress and ignores disabled/removed feeds',()=>{
  const saved=storage(),memory=createFeedMemory({storage:saved});
  const sample=(time,position,extra={})=>memory.sample({channelId:'339',feedId:'cast',generation:1,time,position,playing:true,stalled:false,...extra});
  sample(0,0);for(let index=1;index<5;index++)assert.equal(sample(index*2000,index*2),false);
  assert.equal(saved.getItem(SUCCESS_FEEDS_KEY),null);assert.equal(sample(10000,10),true);
  assert.equal(memory.get('339',[{id:'cast',enabled:true}]).id,'cast');
  assert.equal(memory.get('339',[{id:'cast',enabled:false},{id:'stream'}]),undefined);
  assert.equal(memory.get('339',[{id:'stream'}]),undefined);
  const restored=createFeedMemory({storage:saved});assert.equal(restored.get('339',[{id:'cast'}]).id,'cast');
});

test('paused, stalled, sought, switched and throttled samples cannot qualify a feed',()=>{
  for(const reset of [{playing:false},{stalled:true},{seeking:true},{position:80},{position:8,time:8500},{generation:2},{time:7000},{time:30000}]){
    const saved=storage(),memory=createFeedMemory({storage:saved});
    const sample=(time,position,extra={})=>memory.sample({channelId:'339',feedId:'stream',generation:1,time,position,playing:true,stalled:false,...extra});
    sample(0,0);sample(4000,4);sample(8000,8);sample(9000,9,reset);sample(11000,11);
    assert.equal(saved.getItem(SUCCESS_FEEDS_KEY),null);
  }
});

function qualifyFeed(memory,channelId,feedId,{time=0,position=0,generation=1}={}){
  let result=false;
  for(let elapsed=0;elapsed<=10000;elapsed+=2000)result=memory.sample({channelId,feedId,generation,time:time+elapsed,position:position+elapsed/1000,playing:true,stalled:false});
  return result;
}

test('duplicate media events cannot erase otherwise continuous successful-feed progress',()=>{
  const saved=storage(),memory=createFeedMemory({storage:saved});
  const sample=(time,position)=>memory.sample({channelId:'310',feedId:'cast',generation:1,time,position,playing:true,stalled:false});
  sample(0,0);sample(2000,2);sample(4000,4);
  assert.equal(sample(4000,4),false,'playing and timeupdate can describe the exact same media sample');
  sample(6000,6);sample(8000,8);
  assert.equal(sample(10000,10),true,'ten actual advancing seconds still qualify despite a duplicate event');
  assert.equal(JSON.parse(saved.getItem(SUCCESS_FEEDS_KEY)).feeds['310'],'cast');
});

test('paired playing/timeupdate frames add no duplicate credit and still require ten full media seconds',()=>{
  const saved=storage(),memory=createFeedMemory({storage:saved});
  const sample=(time,position)=>memory.sample({channelId:'310',feedId:'cast',generation:1,time,position,playing:true,stalled:false});
  for(let time=0;time<10000;time+=250){
    assert.equal(sample(time,time/1000),false);
    assert.equal(sample(time+10,time/1000),false,'an adjacent event with no new media earns no time');
  }
  assert.equal(saved.getItem(SUCCESS_FEEDS_KEY),null,'39 progressing intervals are only9.75 seconds');
  assert.equal(sample(10000,10),true);
  assert.equal(JSON.parse(saved.getItem(SUCCESS_FEEDS_KEY)).feeds['310'],'cast');
});

test('a failed successful-feed save is retried without losing its qualified in-memory choice',()=>{
  const saved=storage({[SUCCESS_FEEDS_KEY]:JSON.stringify({version:1,feeds:{'310':'stream'}})}),write=saved.setItem;
  let fail=true,attempts=0;
  saved.setItem=(key,value)=>{attempts++;if(fail)throw new Error('Storage temporarily unavailable');write(key,value);};
  const memory=createFeedMemory({storage:saved});
  assert.equal(qualifyFeed(memory,'310','cast'),true);
  assert.equal(memory.get('310',[{id:'stream'},{id:'cast'}]).id,'cast','this session can retain proven playback while saving fails');
  assert.equal(JSON.parse(saved.getItem(SUCCESS_FEEDS_KEY)).feeds['310'],'stream');
  fail=false;
  memory.sample({channelId:'310',feedId:'cast',generation:1,time:12000,position:12,playing:true,stalled:false});
  assert.equal(attempts,2,'later valid progress retries the pending save');
  assert.equal(createFeedMemory({storage:saved}).get('310',[{id:'stream'},{id:'cast'}]).id,'cast');
});

test('independent player contexts merge qualified channels instead of replacing another saved success',()=>{
  const saved=storage(),first=createFeedMemory({storage:saved}),second=createFeedMemory({storage:saved});
  qualifyFeed(first,'339','cast');qualifyFeed(second,'310','stream');
  assert.deepEqual(JSON.parse(saved.getItem(SUCCESS_FEEDS_KEY)).feeds,{'339':'cast','310':'stream'});
  assert.equal(first.get('310',[{id:'stream'},{id:'cast'}]).id,'stream','an already-open context reads another context’s newer success');
  assert.equal(second.get('339',[{id:'stream'},{id:'cast'}]).id,'cast');
});

test('an unsaved qualified choice survives refresh while later saves merge other channels',()=>{
  const saved=storage(),write=saved.setItem,first=createFeedMemory({storage:saved}),second=createFeedMemory({storage:saved});
  saved.setItem=()=>{throw new Error('Unavailable');};qualifyFeed(first,'310','cast');
  saved.setItem=write;qualifyFeed(second,'339','stream');
  assert.equal(first.get('310',[{id:'cast'}]).id,'cast');
  assert.equal(first.get('339',[{id:'stream'}]).id,'stream');
  first.sample({channelId:'310',feedId:'cast',generation:1,time:12000,position:12,playing:true,stalled:false});
  assert.deepEqual(JSON.parse(saved.getItem(SUCCESS_FEEDS_KEY)).feeds,{'310':'cast','339':'stream'});
});

test('corrupt saved feed memory can recover from newly proven playback and missing storage keeps session memory',()=>{
  const saved=storage({[SUCCESS_FEEDS_KEY]:'{broken'}),memory=createFeedMemory({storage:saved});
  assert.equal(memory.get('310',[{id:'cast'}]),undefined);
  assert.equal(qualifyFeed(memory,'310','cast'),true);
  assert.equal(createFeedMemory({storage:saved}).get('310',[{id:'cast'}]).id,'cast');
  const volatile=createFeedMemory();qualifyFeed(volatile,'310','stream');volatile.reset();
  assert.equal(volatile.get('310',[{id:'stream'}]).id,'stream');
  assert.equal(volatile.get('339',[{id:'stream'}]),undefined,'memory remains per channel even without storage');
});

test('temporarily unreadable storage does not erase a pending success and reset retries an already qualified save',()=>{
  const saved=storage(),read=saved.getItem,memory=createFeedMemory({storage:saved});
  saved.getItem=()=>{throw new Error('Temporarily unavailable');};
  assert.equal(qualifyFeed(memory,'310','cast'),true);
  assert.equal(memory.get('310',[{id:'cast'}]).id,'cast');
  saved.getItem=read;memory.reset();
  assert.equal(createFeedMemory({storage:saved}).get('310',[{id:'cast'}]).id,'cast');
});

test('feed-memory bounds retain a newly qualified feed while preserving valid records from the saved map',()=>{
  const feeds=Object.fromEntries(Array.from({length:500},(_,index)=>['channel-'+index,'stream']));
  const saved=storage({[SUCCESS_FEEDS_KEY]:JSON.stringify({version:1,feeds})}),memory=createFeedMemory({storage:saved});
  qualifyFeed(memory,'310','cast');
  const stored=JSON.parse(saved.getItem(SUCCESS_FEEDS_KEY));
  assert.equal(Object.keys(stored.feeds).length,500);
  assert.equal(stored.feeds['310'],'cast');
  assert.equal(memory.get('310',[{id:'cast'}]).id,'cast');
  assert.equal(stored.feeds['channel-499'],'stream');
});

async function fixture(options={}){
  const nodes=new Map(),requests=[],timers=new Map(),lineups=[];
  let now=100000,timerId=0,observer;
  const document={activeElement:null,getElementById:get,createElement:()=>new Element(),body:null};
  class Element{
    constructor(){this.children=[];this.listeners={};this.attributes={};this.dataset={};this.value='';this.checked=false;this.open=false;this.hidden=false;this.disabled=false;this.isConnected=true;}
    set id(value){this._id=value;nodes.set(value,this);}get id(){return this._id;}
    append(...children){for(const child of children){child.parentElement=this;child.isConnected=true;this.children.push(child);}}
    replaceChildren(...children){for(const child of this.children)child.isConnected=false;this.children=[];this.append(...children);}
    setAttribute(name,value){this.attributes[name]=value;}
    addEventListener(name,callback){(this.listeners[name]??=[]).push(callback);}
    async emit(name,values={}){const event={target:this,preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},...values};await Promise.all((this.listeners[name]||[]).map(callback=>callback(event)));return event;}
    focus(){document.activeElement=this;}showModal(){this.open=true;}close(){this.open=false;}remove(){this.isConnected=false;}
  }
  function get(id){if(!nodes.has(id)){const element=new Element();element.id=id;}return nodes.get(id);}
  document.body=get('body');get('favorite-scroll').append(get('favorite-channels'));get('network-scroll').append(get('network-channels'));
  get('library-toast').hidden=true;
  const saved=options.storage||storage();
  const seeds=options.seeds||[channel('339','Cartoon Network'),channel('51','ABC')];
  class Observer{constructor(callback,settings){this.callback=callback;this.settings=settings;observer=this;}observe(element){this.element=element;}disconnect(){this.disconnected=true;}}
  const controller=createController({document,storage:saved,seedIds:options.seedIds||['339'],seedChannels:seeds,now:()=>now,IntersectionObserver:Observer,
    setTimeout:(callback,ms)=>{const id=++timerId;timers.set(id,{callback,at:now+ms});return id;},clearTimeout:id=>timers.delete(id),
    onChange:value=>lineups.push(value),fetch:async(url,init)=>{requests.push({url,init});if(options.fetch)return options.fetch(url,init);return {ok:true,json:async()=>url.startsWith('/api/catalog/resolve')?{channels:seeds,missingIds:[]}:{channels:[channel('us-history','History')],nextCursor:null,total:1}};}});
  await controller.initialize(options.extraIds||[]);
  const settle=()=>new Promise(setImmediate);
  return {get,controller,saved,requests,lineups,get observer(){return observer;},settle,
    async advance(ms){now+=ms;for(const [id,timer]of [...timers])if(timer.at<=now){timers.delete(id);timer.callback();}await settle();},
    async open(){await get('search-channels').emit('click');await settle();},
  };
}

test('initial resolution batches saved/current/scheduled IDs and Networks remain independently visible',async()=>{
  const ids=Array.from({length:103},(_,index)=>'us-'+index),saved=storage({[FAVORITES_KEY]:JSON.stringify({version:1,ids})});
  const p=await fixture({storage:saved,extraIds:['us-scheduled']});
  const requests=p.requests.filter(item=>item.url.startsWith('/api/catalog/resolve'));
  assert.equal(requests.length,3);assert.equal(new URL(requests[0].url,'http://fixture').searchParams.get('ids').split(',').length,50);
  assert.equal(p.controller.store.list().length,103,'missing IDs are retained rather than erased');
  assert.equal(p.controller.allChannels().find(item=>item.id==='us-scheduled').enabled,false,'unresolved scheduled IDs remain registered without being playable');
  const both=await fixture({seedIds:['51']});const lineup=both.lineups.at(-1);
  assert.equal(lineup.favorites[0].id,'51');assert.equal(lineup.networks[0].id,'51');assert.equal(lineup.visibleChannels.filter(item=>item.id==='51').length,1);
});

test('search results toggle Favorites only, show current episode information and announce changes',async()=>{
  const p=await fixture({fetch:async url=>({ok:true,json:async()=>url.startsWith('/api/catalog/resolve')?{channels:[]}:{channels:[channel('us-history','History',{matchedProgrammes:[{title:'A Show',subtitle:'An Episode',episode:'S01E02',start:99000,end:150000}]})],nextCursor:null,total:1}})});
  await p.open();const button=p.get('channel-search-results').children[0];
  assert.match(button.children[0].children[1].textContent,/Now.*A Show.*An Episode.*S01E02/);
  await button.emit('click');assert.equal(p.controller.store.has('us-history'),true);assert.equal(button.attributes['aria-pressed'],'true');
  assert.match(p.get('library-toast').textContent,/Added History/);
  assert.equal(p.get('channel-search-dialog').open,true,'adding does not tune or dismiss search');
  await button.emit('click');assert.equal(p.controller.store.has('us-history'),false);
});

test('query debounce aborts stale work, resets cursor and Sports only starts a fresh first page',async()=>{
  let stale;
  const p=await fixture({fetch:async(url,init)=>{
    if(url.startsWith('/api/catalog/resolve'))return {ok:true,json:async()=>({channels:[]})};
    const q=new URL(url,'http://fixture').searchParams.get('q');
    if(!q)return new Promise(resolve=>{stale={resolve,init};});
    return {ok:true,json:async()=>({channels:[channel('us-'+q,q)],nextCursor:null,total:1})};
  }});
  await p.open();p.get('channel-search-query').value='new';await p.get('channel-search-query').emit('input');
  assert.equal(stale.init.signal.aborted,true);await p.advance(199);assert.equal(p.requests.filter(item=>item.url.startsWith('/api/catalog/channels')).length,1);
  await p.advance(1);assert.equal(p.get('channel-search-results').children.length,1);
  stale.resolve({ok:true,json:async()=>({channels:[channel('us-old','Old')],nextCursor:'old',total:1})});await p.settle();
  assert.equal(p.get('channel-search-results').children[0].dataset.id,'us-new');
  p.get('channel-search-sports').checked=true;await p.get('channel-search-sports').emit('change');await p.settle();
  const last=new URL(p.requests.at(-1).url,'http://fixture');assert.equal(last.searchParams.get('sports'),'1');assert.equal(last.searchParams.has('cursor'),false);
});

test('infinite scrolling uses the search surface and retries failures without losing previous pages',async()=>{
  let fail=true;
  const p=await fixture({fetch:async url=>{if(url.startsWith('/api/catalog/resolve'))return {ok:true,json:async()=>({channels:[]})};const cursor=new URL(url,'http://fixture').searchParams.get('cursor');if(cursor&&fail){fail=false;throw new Error('offline');}return {ok:true,json:async()=>({channels:[channel(cursor?'us-two':'us-one')],nextCursor:cursor?null:'second',total:2})};}});
  await p.open();assert.equal(p.observer.settings.root,p.get('channel-search-scroll'));assert.equal(p.observer.settings.rootMargin,'600px 0px');
  p.observer.callback([{isIntersecting:true}]);await p.settle();assert.equal(p.get('channel-search-results').children.length,1);assert.equal(p.get('channel-search-more').textContent,'Try again');
  await p.get('channel-search-more').emit('click');await p.settle();assert.equal(p.get('channel-search-results').children.length,2);assert.equal(p.get('channel-search-more').hidden,true);
});

test('an expired pagination cursor resets the search instead of repeatedly retrying the stale cursor',async()=>{
  let first=0;
  const p=await fixture({fetch:async url=>{if(url.startsWith('/api/catalog/resolve'))return {ok:true,json:async()=>({channels:[]})};if(new URL(url,'http://fixture').searchParams.has('cursor'))return {ok:false,status:409,json:async()=>({error:{code:'CURSOR_EXPIRED'}})};first++;return {ok:true,json:async()=>({channels:[channel(first===1?'us-old':'us-new')],nextCursor:first===1?'expired':null,total:1})};}});
  await p.open();await p.get('channel-search-more').emit('click');await p.settle();
  assert.equal(p.get('channel-search-results').children.length,1);assert.equal(p.get('channel-search-results').children[0].dataset.id,'us-new');
});

test('long press cancels on movement or actual list scroll and confirmed removal never activates playback',async()=>{
  const p=await fixture();let played=0;const button=p.get('favorite-button');
  p.controller.attachFavoriteInteractions(button,channel('339','Cartoon Network'),()=>played++);
  await button.emit('pointerdown',{clientX:0,clientY:0});await button.emit('pointermove',{clientX:15,clientY:0});await p.advance(600);assert.equal(p.get('favorite-remove-dialog').open,false);
  await button.emit('pointerdown',{clientX:0,clientY:0});await p.get('favorite-channels').emit('scroll');await p.advance(600);assert.equal(p.get('favorite-remove-dialog').open,false);
  await button.emit('pointerdown',{clientX:0,clientY:0});await p.advance(600);assert.equal(p.get('favorite-remove-dialog').open,true);
  await button.emit('pointerup');await button.emit('click');assert.equal(played,0);
  const actions=p.get('favorite-remove-dialog').children[2];await actions.children[1].emit('click');assert.equal(p.controller.store.has('339'),false);assert.equal(played,0);
});


test('touch removal focuses the dialog without text selection while keyboard removal keeps actionable focus',async()=>{
  const p=await fixture(),button=p.get('favorite-button');p.controller.attachFavoriteInteractions(button,channel('339','Cartoon Network'),()=>{});
  await button.emit('pointerdown',{clientX:0,clientY:0,pointerType:'touch'});await p.advance(600);
  const dialog=p.get('favorite-remove-dialog');assert.equal(dialog.open,true);assert.equal(dialog.dataset.input,'pointer');
  assert.equal(dialog.attributes.tabindex,'-1');
  const select=await dialog.emit('selectstart');assert.equal(select.prevented,true);
  const context=await dialog.emit('contextmenu');assert.equal(context.prevented,true);
  const actions=dialog.children[2];await actions.children[0].emit('click');
  await button.emit('keydown',{key:'I'});assert.equal(dialog.dataset.input,'keyboard');
});
