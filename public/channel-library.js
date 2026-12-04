(function(root,factory){
  'use strict';
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.CharliflixLibrary=api;
})(typeof window==='object'?window:globalThis,function(){
  'use strict';
  const FAVORITES_KEY='charliflix:favorites:v1';
  const SUCCESS_FEEDS_KEY='charliflix:successful-feeds:v1';
  const NETWORK_IDS=Object.freeze(['51','52','53','54','300']);
  const validId=value=>typeof value==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
  const validFeed=value=>typeof value==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(value);
  const text=(value,limit=200)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,limit):'';
  const unique=(values,limit=500)=>[...new Set(values.filter(validId))].slice(0,limit);

  function createStore({storage,seedIds=[],onChange}={}){
    let ids=unique(seedIds),problem=false;
    const listeners=new Set();
    function read(){
      const raw=storage?.getItem(FAVORITES_KEY);
      if(raw===null||raw===undefined)return null;
      try{const value=raw.length<=65536?JSON.parse(raw):null;return value?.version===1&&Array.isArray(value.ids)?unique(value.ids):[];}catch{return [];}
    }
    function write(next){try{if(!storage)throw new Error();storage.setItem(FAVORITES_KEY,JSON.stringify({version:1,ids:next}));return true;}catch{problem=true;return false;}}
    try{const saved=read();if(saved===null){problem=!write(ids);}else ids=saved;}catch{problem=true;}
    function notify(){for(const listener of listeners)listener(ids.slice());}
    function change(id,present){
      if(!validId(id))return {ok:false,code:'invalid'};
      let current=ids;
      try{current=read()??ids;}catch{return {ok:false,code:'storage'};}
      if(present&&!current.includes(id)&&current.length>=500)return {ok:false,code:'limit'};
      const next=present?unique([...current,id]):current.filter(value=>value!==id);
      try{if(onChange?.({type:present?'favorite.add':'favorite.remove',id})?.ok===false)return {ok:false,code:'storage'};}catch{return {ok:false,code:'storage'};}
      if(!write(next))return {ok:false,code:'storage'};
      ids=next;notify();return {ok:true,present};
    }
    return {list:()=>ids.slice(),has:id=>ids.includes(id),add:id=>change(id,true),remove:id=>change(id,false),toggle:id=>change(id,!ids.includes(id)),
      refresh(){try{ids=read()??ids;notify();return {ok:true};}catch{return {ok:false,code:'storage'};}},
      hydrate(value){if(!value||value.version!==1||!Array.isArray(value.ids))return {ok:false,code:'invalid'};const next=unique(value.ids);if(!write(next))return {ok:false,code:'storage'};ids=next;notify();return {ok:true};},
      resetStorage(){try{ids=read()??[];notify();return{ok:true};}catch{ids=[];notify();return{ok:false,code:'storage'};}},
      subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);},get storageUnavailable(){return problem;}};
  }

  function readRestoreIds(storage,last){
    let scheduled=[];
    try{const raw=storage?.getItem('charliflix:scheduled-tunes');const data=typeof raw==='string'&&raw.length<=65536?JSON.parse(raw):null;if(data?.version===1&&Array.isArray(data.items))scheduled=data.items.slice(0,200).map(item=>item?.channelId);}catch{}
    return unique([last,...scheduled]);
  }

  function createFeedMemory({storage}={}){
    let feeds=Object.create(null),sample=null,coverage=0;
    const pending=new Map();
    function read(){
      if(typeof storage?.getItem!=='function')throw new Error('Storage unavailable');
      const result=Object.create(null),raw=storage.getItem(SUCCESS_FEEDS_KEY);
      let data=null;try{data=typeof raw==='string'&&raw.length<=65536?JSON.parse(raw):null;}catch{}
      if(data?.version===1&&data.feeds&&typeof data.feeds==='object'&&!Array.isArray(data.feeds))for(const [id,feed]of Object.entries(data.feeds).slice(0,500))if(validId(id)&&validFeed(feed))result[id]=feed;
      return result;
    }
    function merge(saved){
      for(const [id,feed]of pending)saved[id]=feed;
      let size=Object.keys(saved).length;
      // Keep newly qualified changes when the bounded saved map is full.
      for(const id of Object.keys(saved))if(size>500&&!pending.has(id)){delete saved[id];size--;}
      return saved;
    }
    function refresh(){try{feeds=merge(read());}catch{}}
    function save(){
      if(!pending.size)return;
      try{
        const next=merge(read());
        if(typeof storage?.setItem!=='function')throw new Error('Storage unavailable');
        storage.setItem(SUCCESS_FEEDS_KEY,JSON.stringify({version:1,feeds:next}));
        feeds=next;pending.clear();
      }catch{ /* Retain proven choices and retry rather than silently losing them on restart. */ }
    }
    refresh();
    function reset(){sample=null;coverage=0;save();}
    return {reset,get(channelId,available){refresh();return available.find(feed=>feed.enabled!==false&&feed.id===feeds[channelId]);},
      sample(value){
        if(!value.playing||value.stalled||value.seeking||!validId(value.channelId)||!validFeed(value.feedId)||!Number.isFinite(value.position)||!Number.isFinite(value.time)){reset();return false;}
        const previous=sample;
        // Adjacent playing/timeupdate events can report the same frame. Keep
        // the last advancing baseline without crediting the duplicate's time.
        if(previous&&previous.channelId===value.channelId&&previous.feedId===value.feedId&&previous.generation===value.generation&&value.time>=previous.time&&value.time-previous.time<=250&&previous.position===value.position)return false;
        sample={...value};
        if(!previous||previous.channelId!==value.channelId||previous.feedId!==value.feedId||previous.generation!==value.generation){coverage=0;return false;}
        const wall=value.time-previous.time,media=(value.position-previous.position)*1000;
        if(wall<=0||wall>5000||media<=0||media>wall*1.5+500){coverage=0;return false;}
        coverage+=Math.min(wall,media);
        if(coverage<10000)return false;
        if(feeds[value.channelId]===value.feedId){save();return false;}
        feeds[value.channelId]=value.feedId;
        pending.delete(value.channelId);pending.set(value.channelId,value.feedId);
        if(pending.size>500)pending.delete(pending.keys().next().value);
        feeds=merge(feeds);save();
        return true;
      }};
  }

  function cleanChannel(value){
    if(!value||!validId(value.id)||!text(value.name))return null;
    const feeds=Array.isArray(value.feeds)?value.feeds.filter(feed=>feed&&validFeed(feed.id)).map(feed=>({id:feed.id,label:text(feed.label,80),enabled:feed.enabled!==false,detail:text(feed.detail,500),reason:text(feed.reason,500)})):[];
    return {...value,id:value.id,name:text(value.name),feeds};
  }

  function createController(options){
    const document=options.document,get=id=>document.getElementById(id),fetcher=options.fetch;
    const clock=options.now||Date.now,delay=options.setTimeout||setTimeout,cancelDelay=options.clearTimeout||clearTimeout;
    const eventTarget=options.eventTarget||(typeof window==='object'?window:null);
    const profileSync=options.profileSync||(typeof window==='object'?window.CharliflixProfileSync:null);
    const store=options.store||createStore({storage:options.storage,seedIds:options.seedIds,onChange:profileSync?.favoriteChanged});
    profileSync?.attachFavorites(store);
    const registry=new Map(),registeredIds=new Set(),searchRows=new Map(),presses=new Set();
    const dialog=get('channel-search-dialog'),query=get('channel-search-query'),sports=get('channel-search-sports');
    const results=get('channel-search-results'),more=get('channel-search-more'),status=get('channel-search-status');
    let opener=null,removalOpener=null,removing=null,closed=false,loading=false,cursor=null,generation=0,searchAbort=null,debounce=null,toastTimer=null;
    const lifecycle=new AbortController();
    const node=(tag,className,content)=>{const value=document.createElement(tag);if(className)value.className=className;if(content!==undefined)value.textContent=content;return value;};
    const removal=node('dialog','favorites-remove-dialog');removal.id='favorite-remove-dialog';removal.setAttribute('aria-labelledby','favorite-remove-title');removal.setAttribute('tabindex','-1');
    const title=node('h2','', 'Remove from favorites?');title.id='favorite-remove-title';
    const description=node('p'),actions=node('div','remove-actions');
    const keep=node('button','secondary-button','Cancel'),remove=node('button','primary-button','Remove');keep.type=remove.type='button';
    actions.append(keep,remove);removal.append(title,description,actions);document.body.append(removal);
    function ingest(channels){for(const item of channels||[]){const channel=cleanChannel(item);if(channel)registry.set(channel.id,channel);}}
    ingest(options.seedChannels);
    for(const id of registry.keys())registeredIds.add(id);
    const allChannels=()=>[...registry.values()].filter(channel=>registeredIds.has(channel.id));
    const favorites=()=>store.list().map(id=>registry.get(id)||{id,name:'Unavailable channel',enabled:false,feeds:[]});
    const networks=()=>NETWORK_IDS.map(id=>registry.get(id)).filter(Boolean);
    const visibleChannels=()=>[...new Map([...favorites(),...networks()].filter(item=>item.enabled!==false).map(item=>[item.id,item])).values()];
    function toast(message){const output=get('library-toast');output.textContent=message;output.hidden=false;cancelDelay(toastTimer);toastTimer=delay(()=>{output.hidden=true;},4000);}
    function updateButtons(){for(const [id,row]of searchRows){const present=store.has(id);row.button.setAttribute('aria-pressed',String(present));row.action.textContent=present?'✓ Favorite':'Add favorite';row.button.setAttribute('aria-label',`${present?'Remove':'Add'} ${registry.get(id)?.name||'channel'} ${present?'from':'to'} Favorites`);}}
    function registerIds(ids){for(const id of unique(ids,1000)){registeredIds.add(id);if(!registry.has(id))registry.set(id,{id,name:'Unavailable channel',enabled:false,feeds:[]});}}
    function changed(){if(closed)return;registerIds(store.list());cancelPresses();updateButtons();options.onChange?.({favorites:favorites(),networks:networks(),channels:allChannels(),visibleChannels:visibleChannels()});}
    const unsubscribe=store.subscribe(changed);
    function toggleFavorite(channel){
      const result=store.toggle(channel.id);
      toast(result.ok?`${result.present?'Added':'Removed'} ${channel.name} ${result.present?'to':'from'} Favorites`:result.code==='limit'?'Your Favorites list is full. Remove a channel first.':'Couldn’t save Favorites. Check that app storage is available.');
      return result;
    }
    async function resolveIds(ids){
      const valid=unique(ids,1000);
      for(let offset=0;offset<valid.length;offset+=50){
        const response=await fetcher('/api/catalog/resolve?ids='+valid.slice(offset,offset+50).map(encodeURIComponent).join(','),{signal:lifecycle.signal});
        if(!response.ok)throw new Error('resolve_unavailable');
        const data=await response.json();if(!Array.isArray(data.channels)||data.channels.length>50)throw new Error('resolve_invalid');
        if(closed)return;ingest(data.channels);
      }
      changed();
    }
    function closeRemoval(){if(!removal.open)return false;removal.close();removing=null;const focus=removalOpener?.isConnected!==false?removalOpener:get('search-channels');focus?.focus?.({preventScroll:true});return true;}
    function confirmRemoval(channel,button,keyboard=false){removing=channel;removalOpener=button;removal.dataset.input=keyboard?'keyboard':'pointer';document.getSelection?.()?.removeAllRanges?.();description.textContent=`Remove ${channel.name} from your Favorites? Your current video and scheduled switches will continue.`;if(!removal.open)removal.showModal();(keyboard?keep:removal).focus({preventScroll:true});}
    keep.addEventListener('click',closeRemoval);
    removal.addEventListener('contextmenu',event=>event.preventDefault());
    removal.addEventListener('selectstart',event=>event.preventDefault());
    removal.addEventListener('cancel',event=>{event.preventDefault();event.stopPropagation();closeRemoval();});
    remove.addEventListener('click',()=>{if(!removing)return;const channel=removing;const result=store.remove(channel.id);if(result.ok){toast(`Removed ${channel.name} from Favorites`);closeRemoval();}else toast('Couldn’t save Favorites. Check that app storage is available.');});
    function attachFavoriteInteractions(button,channel,onActivate){
      let timer=null,start=null,suppressUntil=0;
      const cancel=()=>{cancelDelay(timer);presses.delete(cancel);timer=null;start=null;};
      button.addEventListener('pointerdown',event=>{cancel();if(event.isPrimary===false||(event.button!==undefined&&event.button!==0))return;suppressUntil=0;start={x:event.clientX,y:event.clientY};presses.add(cancel);timer=delay(()=>{timer=null;presses.delete(cancel);suppressUntil=clock()+1500;confirmRemoval(channel,button);},600);});
      button.addEventListener('pointermove',event=>{if(start&&Math.hypot(event.clientX-start.x,event.clientY-start.y)>10)cancel();});
      button.addEventListener('pointerup',()=>{if(suppressUntil)suppressUntil=clock()+1500;cancel();});
      for(const type of ['pointercancel','pointerleave','lostpointercapture'])button.addEventListener(type,cancel);
      button.addEventListener('contextmenu',event=>{event.preventDefault();cancel();suppressUntil=clock()+1500;confirmRemoval(channel,button);});
      button.addEventListener('keydown',event=>{if((event.shiftKey&&event.key==='F10')||(!event.altKey&&!event.ctrlKey&&!event.metaKey&&event.key?.toLowerCase()==='i')){event.preventDefault();event.stopPropagation();cancel();suppressUntil=clock()+1500;confirmRemoval(channel,button,true);}});
      button.addEventListener('click',event=>{cancel();if(clock()<suppressUntil){event.preventDefault();event.stopPropagation();return;}onActivate();});
    }
    const cancelPresses=()=>{for(const cancel of [...presses])cancel();};
    for(const id of ['favorite-channels','network-channels','channel-panes']){get(id)?.addEventListener('scroll',cancelPresses);get(id)?.parentElement?.addEventListener('scroll',cancelPresses);}
    function renderResult(channel){
      const button=node('button','channel-search-result');button.type='button';button.dataset.id=channel.id;
      const copy=node('span','channel-search-copy'),name=node('strong','search-result-name',channel.name),programmes=node('span','search-result-detail');
      const matches=Array.isArray(channel.matchedProgrammes)&&channel.matchedProgrammes.length?channel.matchedProgrammes:[channel.currentProgramme,...(Array.isArray(channel.nextProgrammes)?channel.nextProgrammes:[])].filter(Boolean);
      const time=new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'});
      const descriptions=matches.slice(0,4).map(item=>{const show=text(item?.title);const episode=[text(item?.subtitle,300),text(item?.episode,40)].filter(Boolean).join(' · ');const start=item?.start<=clock()&&item?.end>clock()?'Now':Number.isFinite(item?.start)?time.format(item.start):'';return [start,show,episode].filter(Boolean).join(' · ');});
      programmes.textContent=descriptions.join('\n')||(channel.guideStatus==='unmapped'?'Programme listings unavailable':'No matching programme in the next three hours');
      const action=node('span','search-result-favorite');copy.append(name,programmes);button.append(copy,action);
      button.addEventListener('click',()=>toggleFavorite(channel));results.append(button);searchRows.set(channel.id,{button,action});
    }
    async function loadPage(){
      if(closed||!dialog.open||loading)return;
      const current=generation,previous=cursor,controller=new AbortController();searchAbort=controller;loading=true;more.disabled=true;
      status.textContent='Searching channels…';
      const params=new URLSearchParams({q:query.value.trim().slice(0,100),sports:sports.checked?'1':'0',limit:'40'});if(previous)params.set('cursor',previous);
      try{
        const response=await fetcher('/api/catalog/channels?'+params,{signal:controller.signal});
        if(current!==generation||closed||!dialog.open)return;
        if(!response.ok){if(response.status===409&&previous){const error=await response.json();if(current!==generation)return;if(error?.error?.code==='CURSOR_EXPIRED'||error?.code==='CURSOR_EXPIRED'){resetSearch();return;}}throw new Error('search_unavailable');}
        const data=await response.json();if(!Array.isArray(data.channels)||data.channels.length>50||data.nextCursor!==null&&(typeof data.nextCursor!=='string'||data.nextCursor.length>2048))throw new Error('search_invalid');
        if(current!==generation||closed||!dialog.open)return;
        ingest(data.channels);for(const channel of data.channels){const item=registry.get(channel.id);if(item&&!searchRows.has(item.id))renderResult(item);}
        if(previous&&data.nextCursor===previous)throw new Error('search_cursor_repeated');
        cursor=data.nextCursor;more.hidden=!cursor;more.textContent='Load more';updateButtons();
        status.textContent=searchRows.size?`${searchRows.size}${Number.isInteger(data.total)?' of '+data.total:''} channels${data.stale?' · Saved listings':''}`:'No channels match. Try another channel or show.';
      }catch(error){if(current===generation&&dialog.open&&error.name!=='AbortError'){cursor=previous;status.textContent='Couldn’t load channels. Try again.';more.hidden=false;more.textContent='Try again';}}
      finally{if(current===generation){loading=false;more.disabled=false;if(searchAbort===controller)searchAbort=null;}}
    }
    function resetSearch(wait=false){cancelDelay(debounce);searchAbort?.abort();generation++;loading=false;cursor=null;searchRows.clear();results.replaceChildren();more.hidden=true;status.textContent='Searching channels…';if(wait)debounce=delay(()=>{void loadPage();},200);else void loadPage();}
    function open(){cancelPresses();opener=document.activeElement;if(!dialog.open)dialog.showModal();query.focus();resetSearch();}
    function closeSearch(){if(!dialog.open)return false;dialog.close();cancelDelay(debounce);searchAbort?.abort();generation++;loading=false;opener?.focus?.();return true;}
    get('search-channels').addEventListener('click',open);get('close-channel-search').addEventListener('click',closeSearch);
    dialog.addEventListener('cancel',event=>{event.preventDefault();event.stopPropagation();closeSearch();});
    query.addEventListener('input',()=>resetSearch(true));sports.addEventListener('change',()=>resetSearch());more.addEventListener('click',()=>{void loadPage();});
    const Observer=options.IntersectionObserver||(typeof IntersectionObserver==='function'?IntersectionObserver:null);
    const observer=Observer?new Observer(entries=>{if(entries.some(entry=>entry.isIntersecting)&&cursor&&!more.hidden)void loadPage();},{root:get('channel-search-scroll'),rootMargin:'600px 0px'}):null;
    observer?.observe(more);
    const storageChanged=event=>{if(event.key===FAVORITES_KEY||event.key==='charliflix:scheduled-tunes'||event.key===null){store.refresh();const ids=[...store.list(),...readRestoreIds(options.storage)];registerIds(ids);changed();void resolveIds(ids).catch(()=>toast('Saved Favorites could not be refreshed right now.'));}};
    eventTarget?.addEventListener('storage',storageChanged);
    return {store,allChannels,visibleChannels,get:id=>registry.get(id),attachFavoriteInteractions,
      async initialize(extraIds=[]){const ids=unique([...store.list(),...extraIds],1000);registerIds(ids);changed();try{await resolveIds(ids);}catch{if(!closed)toast('Some saved channels are unavailable. Your Favorites have been kept.');}if(store.storageUnavailable)toast('Favorites could not be saved. Check that app storage is available.');},
      refresh:changed,isOpen:()=>dialog.open||removal.open,close:()=>closeRemoval()||closeSearch(),closeAll(){closeRemoval();closeSearch();},
      destroy(){closed=true;lifecycle.abort();searchAbort?.abort();cancelDelay(debounce);cancelDelay(toastTimer);cancelPresses();observer?.disconnect();unsubscribe();eventTarget?.removeEventListener?.('storage',storageChanged);removal.close();removal.remove?.();},
    };
  }
  return {FAVORITES_KEY,SUCCESS_FEEDS_KEY,NETWORK_IDS,createStore,createFeedMemory,readRestoreIds,cleanChannel,createController};
});
