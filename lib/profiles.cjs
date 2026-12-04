'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PROFILE_ID = /^[a-f0-9]{24}$/;
const CLIENT_ID = /^[a-f0-9]{32}$/;
const CHANNEL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EPOCH = /^[a-z0-9-]{1,64}$/;
const LIMITS = Object.freeze({ channels:500, shows:2000, days:730, seenChannels:5000 });
const MAX_TOTAL = 100 * 366 * 86400000;
const MAX_PROFILE_BYTES = 6 * 1024 * 1024;
const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
const MAX_CATALOG_BYTES = 512 * 1024;
const DEFAULT_FAVORITES = ['339','1054','310','317','298','303'];
const OVERVIEW_LIMITS = Object.freeze({ entries:100000, bytes:32*1024*1024, total:MAX_TOTAL*1000, cacheMs:30000 });
const OVERVIEW_SCOPE = 'Combined saved statistics for all personal profiles, including revoked access. Activity means recorded playback within the stated window, not online presence. Shared-password and device-only activity is excluded unless explicitly imported into a personal profile. Channel and show rankings use retained details; daily totals use each viewer’s local calendar date.';
const clone = value => JSON.parse(JSON.stringify(value));
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const exact = (value, fields) => plain(value) && Object.keys(value).sort().join(',') === [...fields].sort().join(',');
const bounded = (value, max=MAX_TOTAL) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const timestamp = value => bounded(value,8640000000000000);
const epoch = () => crypto.randomBytes(16).toString('hex');
const normalized = value => value.normalize('NFKC').toLowerCase();

class ProfilesError extends Error {
  constructor(message='Your saved profile is temporarily unavailable. Try again shortly.', code='PROFILE_STORE_UNAVAILABLE', status=503) { super(message);this.code=code;this.status=status; }
}
const unavailable = () => new ProfilesError();
const invalid = () => new ProfilesError('Check the profile synchronization request and try again.','INVALID_PROFILE_SYNC',400);
function requireValue(value,error=invalid()) { if(!value)throw error; }
function text(value, maximum, optional=false) {
  if(optional && value===undefined)return '';
  requireValue(typeof value==='string' && value.length<=maximum && !/[\u0000-\u001f\u007f]/.test(value));
  const cleaned=value.replace(/\s+/g,' ').trim();
  requireValue(optional || cleaned.length>0);
  return cleaned;
}
function iso(value) { return typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value; }
function samePath(a,b) { return process.platform==='win32' ? a.toLowerCase()===b.toLowerCase() : a===b; }
function historyInfo(item) {
  requireValue(plain(item));
  const title=text(item.title,200), subtitle=text(item.subtitle,300,true);
  let episode=text(item.episode,30,true).toUpperCase();
  const match=episode.match(/^S(\d{1,3})E(\d{1,4})(?:-E?(\d{1,4}))?$/);
  requireValue(!episode || match);
  if(match)episode=`S${Number(match[1])}E${Number(match[2])}${match[3]?`-E${Number(match[3])}`:''}`;
  requireValue(episode || subtitle && normalized(subtitle)!==normalized(title));
  return {title,...(subtitle?{subtitle}:{}),...(episode?{episode}:{})};
}
function historyKey(item) { const info=historyInfo(item);return JSON.stringify([normalized(info.title),info.episode?`episode:${info.episode}`:`title:${normalized(info.subtitle)}`]); }
// Normalization and JSON escaping can expand otherwise bounded episode names.
// Keep deletion markers fixed-size so any valid history item can be removed.
function tombstoneKey(key) { return crypto.createHash('sha256').update(key).digest('hex'); }
function ranges(value,maximum=128) {
  requireValue(Array.isArray(value) && value.length<=maximum);
  const ordered=value.map(row=>{requireValue(Array.isArray(row)&&row.length===2&&row.every(Number.isInteger)&&row[0]>=0&&row[1]<=1000000&&row[1]>row[0]);return [...row];}).sort((a,b)=>a[0]-b[0]);
  const result=[];
  for(const row of ordered){const previous=result.at(-1);if(previous&&row[0]<=previous[1]+1)previous[1]=Math.max(previous[1],row[1]);else result.push(row);}
  return result.slice(0,128);
}
function historyRecord(value,now) {
  const info=historyInfo(value);
  requireValue(timestamp(value.updatedAt)&&value.updatedAt<=now+5000&&(value.watchedAt===null||timestamp(value.watchedAt)&&value.watchedAt<=now+5000));
  return {...info,coverage:ranges(value.coverage),updatedAt:value.updatedAt,watchedAt:value.watchedAt};
}
function pruneHistory(history) {
  // The browser's existing history store accepts at most 2 MiB. Count UTF-8
  // bytes conservatively, including the server epoch, and retain newest items.
  const retained=[];let size=Buffer.byteLength(JSON.stringify({...history,items:[]}));
  for(const item of [...history.items].sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,2000)){
    const addition=Buffer.byteLength(JSON.stringify(item))+(retained.length?1:0);
    if(size+addition>MAX_HISTORY_BYTES)break;
    retained.push(item);size+=addition;
  }
  history.items=retained;return history;
}
function emptyStats(now, value=epoch()) { return {version:1,epoch:value,startedAt:now,updatedAt:now,totalWatchMs:0,channels:[],shows:[],days:[],seenChannelIds:[],uniqueChannelsLimited:false,sessions:{count:0,longestMs:0}}; }
function validDay(value) { return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T12:00:00Z'))&&new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value; }
function statsRecord(value, now, delta=false) {
  requireValue(plain(value)&&value.version===1&&EPOCH.test(value.epoch||'')&&timestamp(value.startedAt)&&timestamp(value.updatedAt)&&value.updatedAt>=value.startedAt&&value.updatedAt<=now+5000&&bounded(value.totalWatchMs));
  requireValue(Array.isArray(value.channels)&&value.channels.length<=LIMITS.channels&&Array.isArray(value.shows)&&value.shows.length<=LIMITS.shows&&Array.isArray(value.days)&&value.days.length<=LIMITS.days&&Array.isArray(value.seenChannelIds)&&value.seenChannelIds.length<=LIMITS.seenChannels);
  requireValue(plain(value.sessions)&&bounded(value.sessions.count)&&bounded(value.sessions.longestMs)&&value.sessions.count<=value.totalWatchMs&&(delta||value.sessions.longestMs<=value.totalWatchMs));
  const result=emptyStats(value.startedAt,value.epoch), seen=new Set(), channels=new Set(), shows=new Set(), days=new Set();
  result.updatedAt=value.updatedAt;result.totalWatchMs=value.totalWatchMs;result.sessions={count:value.sessions.count,longestMs:value.sessions.longestMs};result.uniqueChannelsLimited=value.uniqueChannelsLimited===true;
  for(const id of value.seenChannelIds){requireValue(typeof id==='string'&&CHANNEL_ID.test(id)&&!seen.has(id));seen.add(id);result.seenChannelIds.push(id);}
  for(const row of value.channels){requireValue(plain(row)&&typeof row.id==='string'&&CHANNEL_ID.test(row.id)&&seen.has(row.id)&&!channels.has(row.id)&&bounded(row.watchMs)&&row.watchMs<=value.totalWatchMs&&bounded(row.sessions)&&row.sessions<=value.sessions.count&&timestamp(row.lastWatchedAt)&&row.lastWatchedAt>=value.startedAt&&row.lastWatchedAt<=value.updatedAt);channels.add(row.id);result.channels.push({id:row.id,name:text(row.name,160),watchMs:row.watchMs,sessions:row.sessions,lastWatchedAt:row.lastWatchedAt});}
  for(const row of value.shows){const title=text(row?.title,200),key=normalized(title);requireValue(row.key===key&&!shows.has(key)&&bounded(row.watchMs)&&row.watchMs<=value.totalWatchMs&&timestamp(row.lastWatchedAt)&&row.lastWatchedAt>=value.startedAt&&row.lastWatchedAt<=value.updatedAt);shows.add(key);result.shows.push({key,title,watchMs:row.watchMs,lastWatchedAt:row.lastWatchedAt});}
  for(const row of value.days){requireValue(plain(row)&&validDay(row.date)&&!days.has(row.date)&&bounded(row.watchMs)&&row.watchMs<=value.totalWatchMs);days.add(row.date);result.days.push({date:row.date,watchMs:row.watchMs});}
  requireValue([result.channels,result.shows,result.days].every(rows=>rows.reduce((sum,row)=>sum+row.watchMs,0)<=value.totalWatchMs));
  return result;
}
function mergeStats(base, addition, now) {
  requireValue(base.totalWatchMs+addition.totalWatchMs<=MAX_TOTAL&&base.sessions.count+addition.sessions.count<=MAX_TOTAL&&addition.sessions.longestMs<=base.totalWatchMs+addition.totalWatchMs);
  base.startedAt=Math.min(base.startedAt,addition.startedAt);base.updatedAt=Math.max(base.updatedAt,addition.updatedAt);base.totalWatchMs+=addition.totalWatchMs;base.sessions.count+=addition.sessions.count;base.sessions.longestMs=Math.max(base.sessions.longestMs,addition.sessions.longestMs);
  const seen=new Set(base.seenChannelIds);
  for(const id of addition.seenChannelIds)if(!seen.has(id)){if(seen.size<LIMITS.seenChannels)seen.add(id);else base.uniqueChannelsLimited=true;}
  base.seenChannelIds=[...seen];base.uniqueChannelsLimited ||= addition.uniqueChannelsLimited;
  const channels=new Map(base.channels.map(row=>[row.id,row]));
  for(const row of addition.channels){if(!seen.has(row.id))continue;const before=channels.get(row.id);channels.set(row.id,{...row,name:before&&before.lastWatchedAt>row.lastWatchedAt?before.name:row.name,watchMs:(before?.watchMs||0)+row.watchMs,sessions:(before?.sessions||0)+row.sessions,lastWatchedAt:Math.max(before?.lastWatchedAt||0,row.lastWatchedAt)});}
  base.channels=[...channels.values()].sort((a,b)=>b.lastWatchedAt-a.lastWatchedAt||a.id.localeCompare(b.id)).slice(0,LIMITS.channels);
  const shows=new Map(base.shows.map(row=>[row.key,row]));
  for(const row of addition.shows){const before=shows.get(row.key);shows.set(row.key,{...row,title:before&&before.lastWatchedAt>row.lastWatchedAt?before.title:row.title,watchMs:(before?.watchMs||0)+row.watchMs,lastWatchedAt:Math.max(before?.lastWatchedAt||0,row.lastWatchedAt)});}
  base.shows=[...shows.values()].sort((a,b)=>b.lastWatchedAt-a.lastWatchedAt||a.key.localeCompare(b.key)).slice(0,LIMITS.shows);
  const days=new Map(base.days.map(row=>[row.date,row.watchMs]));for(const row of addition.days)days.set(row.date,(days.get(row.date)||0)+row.watchMs);
  const cutoff=new Date(now-729*86400000).toISOString().slice(0,10);
  base.days=[...days].filter(([day])=>day>=cutoff).sort((a,b)=>b[0].localeCompare(a[0])).slice(0,LIMITS.days).map(([date,watchMs])=>({date,watchMs}));
  return base;
}

function createProfiles({directory,now=Date.now,seedFavorites=DEFAULT_FAVORITES}={}) {
  if(typeof directory!=='string'||!path.isAbsolute(directory)||directory.includes('\0'))throw new Error('CHANNEL_ROOM_PROFILES_DIR must be an absolute private directory.');
  const parent=path.resolve(directory),catalogFile=path.join(parent,'catalog.json'),noFollow=fs.constants.O_NOFOLLOW||0;
  let overviewCache=null;
  requireValue(Array.isArray(seedFavorites)&&seedFavorites.length<=500&&seedFavorites.every(id=>typeof id==='string'&&CHANNEL_ID.test(id)));
  function trustedParent(){const info=fs.lstatSync(parent);if(!info.isDirectory()||info.isSymbolicLink()||!samePath(fs.realpathSync(parent),parent)||process.platform!=='win32'&&((info.mode&0o077)!==0||info.uid!==process.getuid()))throw unavailable();}
  function readJson(file,max){let fd;try{trustedParent();const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>max||before.size<2||process.platform!=='win32'&&((before.mode&0o077)!==0||before.uid!==process.getuid()))throw unavailable();fd=fs.openSync(file,fs.constants.O_RDONLY|noFollow);const after=fs.fstatSync(fd);if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size)throw unavailable();const raw=fs.readFileSync(fd,'utf8');if(Buffer.byteLength(raw)>max)throw unavailable();return JSON.parse(raw);}catch{throw unavailable();}finally{if(fd!==undefined)fs.closeSync(fd);}}
  function writeJson(file,value,{create=false,max=MAX_PROFILE_BYTES}={}){const raw=JSON.stringify(value)+'\n';if(Buffer.byteLength(raw)>max)throw new ProfilesError('This profile has reached its saved-data limit.','PROFILE_DATA_LIMIT',409);let fd;const temporary=path.join(parent,'.'+path.basename(file)+'.'+crypto.randomBytes(12).toString('hex')+'.tmp');try{trustedParent();if(create){try{fs.lstatSync(file);throw unavailable();}catch(error){if(error.code!=='ENOENT')throw error;}}fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|noFollow,0o600);fs.writeFileSync(fd,raw,'utf8');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(temporary,file);overviewCache=null;if(process.platform!=='win32'){const pd=fs.openSync(parent,fs.constants.O_RDONLY|noFollow);try{fs.fsyncSync(pd);}finally{fs.closeSync(pd);}}}catch(error){if(error instanceof ProfilesError)throw error;throw unavailable();}finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temporary);}catch{}}}
  function lock(file,callback){let fd;try{trustedParent();fd=fs.openSync(file+'.lock',fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|noFollow,0o600);return callback();}catch(error){if(error instanceof ProfilesError)throw error;throw unavailable();}finally{if(fd!==undefined){fs.closeSync(fd);try{fs.unlinkSync(file+'.lock');}catch{}}}}
  function readCatalog(){const data=readJson(catalogFile,MAX_CATALOG_BYTES);try{requireValue(exact(data,['version','profiles','bindings'])&&data.version===1&&Array.isArray(data.profiles)&&data.profiles.length<=1000&&Array.isArray(data.bindings)&&data.bindings.length<=1500);const ids=new Set(),bound=new Set();for(const row of data.profiles){requireValue(exact(row,['id','label','createdAt'])&&PROFILE_ID.test(row.id)&&!ids.has(row.id)&&text(row.label,80)===row.label&&iso(row.createdAt));ids.add(row.id);}for(const row of data.bindings){requireValue(exact(row,['passwordId','profileId'])&&PROFILE_ID.test(row.passwordId)&&ids.has(row.profileId)&&!bound.has(row.passwordId));bound.add(row.passwordId);}return data;}catch{throw unavailable();}}
  function fileFor(id){requireValue(typeof id==='string'&&PROFILE_ID.test(id),new ProfilesError('That profile does not exist.','PROFILE_NOT_FOUND',404));return path.join(parent,id+'.json');}
  function metadata(id){const result=readCatalog().profiles.find(row=>row.id===id);if(!result)throw new ProfilesError('That profile does not exist.','PROFILE_NOT_FOUND',404);return result;}
  function emptyData(profile){const time=now();return {version:1,profileId:profile.id,revision:0,imported:false,favorites:{version:1,ids:[...new Set(seedFavorites)]},history:{version:1,epoch:epoch(),items:[]},historyTombstones:[],stats:emptyStats(time),clients:[]};}
  function readData(id){const value=readJson(fileFor(id),MAX_PROFILE_BYTES);try{requireValue(exact(value,['version','profileId','revision','imported','favorites','history','historyTombstones','stats','clients'])&&value.version===1&&value.profileId===id&&bounded(value.revision,Number.MAX_SAFE_INTEGER)&&typeof value.imported==='boolean');requireValue(exact(value.favorites,['version','ids'])&&value.favorites.version===1&&Array.isArray(value.favorites.ids)&&value.favorites.ids.length<=500&&new Set(value.favorites.ids).size===value.favorites.ids.length&&value.favorites.ids.every(key=>typeof key==='string'&&CHANNEL_ID.test(key)));requireValue(exact(value.history,['version','epoch','items'])&&value.history.version===1&&EPOCH.test(value.history.epoch)&&Array.isArray(value.history.items)&&value.history.items.length<=2000);const historyIds=new Set();for(const row of value.history.items){const checked=historyRecord(row,now()),key=historyKey(checked);requireValue(!historyIds.has(key));historyIds.add(key);}requireValue(Array.isArray(value.historyTombstones)&&value.historyTombstones.length<=2000);const tombstones=new Set();for(const row of value.historyTombstones){requireValue(exact(row,['key','revision'])&&typeof row.key==='string'&&/^[a-f0-9]{64}$/.test(row.key)&&!tombstones.has(row.key)&&bounded(row.revision,Number.MAX_SAFE_INTEGER)&&row.revision<=value.revision);tombstones.add(row.key);}statsRecord(value.stats,now());requireValue(Array.isArray(value.clients)&&value.clients.length<=64);const clients=new Set();for(const row of value.clients){requireValue(exact(row,['id','lastSeq','digest'])&&CLIENT_ID.test(row.id)&&!clients.has(row.id)&&Number.isSafeInteger(row.lastSeq)&&row.lastSeq>0&&/^[a-f0-9]{64}$/.test(row.digest));clients.add(row.id);}pruneHistory(value.history);return value;}catch{throw unavailable();}}
  function snapshot(profile,data){return {enabled:true,version:1,profile:clone(profile),revision:data.revision,favorites:clone(data.favorites),history:clone(data.history),stats:clone(data.stats),imported:data.imported,importAllowed:data.revision===0&&!data.imported&&data.history.items.length===0&&data.stats.totalWatchMs===0};}
  function overviewFileStamp(id){
    try{
      trustedParent();const info=fs.lstatSync(fileFor(id));
      requireValue(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1&&info.size>=2&&info.size<=MAX_PROFILE_BYTES&&
        (process.platform==='win32'||info.uid===process.getuid()&&(info.mode&0o077)===0),unavailable());
      return [id,info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs,info.mode,info.uid,info.nlink];
    }catch{throw unavailable();}
  }
  function overview(passwords){
    const time=now(),catalog=readCatalog();
    requireValue(timestamp(time)&&Array.isArray(passwords)&&passwords.length<=500,unavailable());
    const credentialIds=new Set(),credentials=passwords.map(row=>{
      requireValue(plain(row)&&typeof row.id==='string'&&PROFILE_ID.test(row.id)&&!credentialIds.has(row.id)&&(row.revokedAt===null||iso(row.revokedAt)),unavailable());
      credentialIds.add(row.id);return {id:row.id,revokedAt:row.revokedAt};
    }).sort((a,b)=>a.id.localeCompare(b.id));
    // Check file metadata even on a cache hit: another process's atomic writes,
    // revoked credentials, missing data, and permission changes invalidate it.
    const signature=crypto.createHash('sha256').update(JSON.stringify([catalog,credentials,catalog.profiles.map(row=>overviewFileStamp(row.id))])).digest('hex');
    if(overviewCache&&overviewCache.signature===signature&&time>=overviewCache.createdAt&&time-overviewCache.createdAt<OVERVIEW_LIMITS.cacheMs)return clone(overviewCache.value);
    const limit=()=>new ProfilesError('Combined statistics exceed the overview processing limit. Individual profiles remain available.','OVERVIEW_DATA_LIMIT',503);
    const sum=(a,b)=>{const value=a+b;requireValue(bounded(value,OVERVIEW_LIMITS.total),limit());return value;};
    let entries=0,estimatedBytes=0;
    const stringBytes=value=>Math.max(Buffer.byteLength(value),value.length*2);
    function reserve(key,label,previous){
      const inserting=previous===undefined,addition=inserting?256+stringBytes(key)+stringBytes(label):Math.max(0,stringBytes(label)-stringBytes(previous));
      if(inserting)entries++;
      requireValue(entries<=OVERVIEW_LIMITS.entries&&estimatedBytes+addition<=OVERVIEW_LIMITS.bytes,limit());estimatedBytes+=addition;
    }
    const activePasswords=new Set(credentials.filter(row=>row.revokedAt===null).map(row=>row.id)),enabled=new Set();
    for(const binding of catalog.bindings)if(activePasswords.has(binding.passwordId))enabled.add(binding.profileId);
    requireValue(catalog.bindings.filter(row=>activePasswords.has(row.passwordId)).length===activePasswords.size,unavailable());
    const result={version:1,asOf:time,activityWindowDays:7,people:{total:catalog.profiles.length,accessEnabled:enabled.size,watched:0,active7d:0,active24h:0},totalWatchMs:0,sessions:{count:0,longestMs:0},channels:[],shows:[],days:[],topPeople:[],scope:OVERVIEW_SCOPE};
    const channels=new Map(),shows=new Map(),days=new Map();let earliestDay=null;
    for(const profile of [...catalog.profiles].sort((a,b)=>a.id.localeCompare(b.id))){
      const stats=readData(profile.id).stats;
      result.totalWatchMs=sum(result.totalWatchMs,stats.totalWatchMs);result.sessions.count=sum(result.sessions.count,stats.sessions.count);result.sessions.longestMs=Math.max(result.sessions.longestMs,stats.sessions.longestMs);
      if(stats.totalWatchMs>0){
        const lastWatchedAt=Math.max(stats.updatedAt,...stats.channels.map(row=>row.lastWatchedAt),...stats.shows.map(row=>row.lastWatchedAt));
        result.topPeople.push({id:profile.id,label:profile.label,watchMs:stats.totalWatchMs,lastWatchedAt});
      }
      // Aggregate every retained row before ranking; a common channel can rank
      // globally even when it is below every individual's first twenty rows.
      for(const row of stats.channels){
        const previous=channels.get(row.id);
        if(!previous){reserve(row.id,row.name);channels.set(row.id,{id:row.id,name:row.name,watchMs:row.watchMs,sessions:row.sessions,lastWatchedAt:row.lastWatchedAt});}
        else{if(row.lastWatchedAt>previous.lastWatchedAt){reserve(row.id,row.name,previous.name);previous.name=row.name;}previous.watchMs=sum(previous.watchMs,row.watchMs);previous.sessions=sum(previous.sessions,row.sessions);previous.lastWatchedAt=Math.max(previous.lastWatchedAt,row.lastWatchedAt);}
      }
      for(const row of stats.shows){
        const previous=shows.get(row.key);
        if(!previous){reserve(row.key,row.title);shows.set(row.key,{key:row.key,title:row.title,watchMs:row.watchMs,lastWatchedAt:row.lastWatchedAt});}
        else{if(row.lastWatchedAt>previous.lastWatchedAt){reserve(row.key,row.title,previous.title);previous.title=row.title;}previous.watchMs=sum(previous.watchMs,row.watchMs);previous.lastWatchedAt=Math.max(previous.lastWatchedAt,row.lastWatchedAt);}
      }
      for(const row of stats.days){
        if(days.has(row.date))days.set(row.date,sum(days.get(row.date),row.watchMs));
        else if(days.size<30||row.date>earliestDay){
          if(days.size===30)days.delete(earliestDay);
          days.set(row.date,row.watchMs);earliestDay=[...days.keys()].sort()[0];
        }
      }
    }
    result.asOf=Math.max(time,now());requireValue(timestamp(result.asOf),unavailable());
    result.people.watched=result.topPeople.length;
    result.people.active7d=result.topPeople.filter(row=>row.lastWatchedAt>=result.asOf-7*86400000).length;
    result.people.active24h=result.topPeople.filter(row=>row.lastWatchedAt>=result.asOf-86400000).length;
    result.channels=[...channels.values()].sort((a,b)=>b.watchMs-a.watchMs||a.name.localeCompare(b.name)||a.id.localeCompare(b.id)).slice(0,20);
    result.shows=[...shows.values()].sort((a,b)=>b.watchMs-a.watchMs||a.title.localeCompare(b.title)||a.key.localeCompare(b.key)).slice(0,20);
    result.days=[...days].sort((a,b)=>a[0].localeCompare(b[0])).map(([date,watchMs])=>({date,watchMs}));
    result.topPeople.sort((a,b)=>b.watchMs-a.watchMs||b.lastWatchedAt-a.lastWatchedAt||a.label.localeCompare(b.label)||a.id.localeCompare(b.id));result.topPeople=result.topPeople.slice(0,10);
    overviewCache={signature,createdAt:result.asOf,value:result};return clone(result);
  }
  function addProfile(catalog,row){if(catalog.profiles.length>=1000)throw new ProfilesError('The profile limit has been reached. Replace an existing person’s password instead.','PROFILE_LIMIT',409);const profile={id:row.id,label:text(row.label,80),createdAt:row.createdAt};requireValue(iso(profile.createdAt));const file=fileFor(profile.id);if(fs.existsSync(file)){const existing=readData(profile.id);requireValue(existing.profileId===profile.id);}else writeJson(file,emptyData(profile),{create:true});catalog.profiles.push(profile);return profile;}
  function binding(row,{profileId,retainedPasswordIds}={}) {return lock(catalogFile,()=>{const catalog=readCatalog();const existing=catalog.bindings.find(value=>value.passwordId===row.id);if(existing){const result=catalog.profiles.find(value=>value.id===existing.profileId);if(profileId&&result.id!==profileId)throw invalid();return clone(result);}let profile=profileId?catalog.profiles.find(value=>value.id===profileId):null;if(profileId&&!profile)throw new ProfilesError('That profile does not exist.','PROFILE_NOT_FOUND',404);if(!profile)profile=catalog.profiles.find(value=>value.id===row.id)||addProfile(catalog,row);if(Array.isArray(retainedPasswordIds)){const retained=new Set([...retainedPasswordIds,row.id]);catalog.bindings=catalog.bindings.filter(value=>retained.has(value.passwordId));}catalog.bindings.push({passwordId:row.id,profileId:profile.id});writeJson(catalogFile,catalog,{max:MAX_CATALOG_BYTES});return clone(profile);});}
  function profileForPassword(row,{create=true}={}) {const catalog=readCatalog(),mapped=catalog.bindings.find(value=>value.passwordId===row.id);if(mapped)return clone(catalog.profiles.find(value=>value.id===mapped.profileId));return create&&row.revokedAt===null?binding(row):null;}
  function ignoredEpoch(operation,data,index,ignored,section){if(operation.epoch===data[section].epoch)return false;requireValue(typeof operation.epoch==='string'&&EPOCH.test(operation.epoch));ignored.push({index,code:section==='history'?'HISTORY_EPOCH_CHANGED':'STATS_EPOCH_CHANGED'});return true;}
  function apply(data,operation,index,ignored){requireValue(plain(operation)&&typeof operation.type==='string');const time=now();
    if(operation.type==='favorite.add'||operation.type==='favorite.remove'){requireValue(exact(operation,['type','id'])&&typeof operation.id==='string'&&CHANNEL_ID.test(operation.id));const ids=data.favorites.ids;if(operation.type==='favorite.remove')data.favorites.ids=ids.filter(id=>id!==operation.id);else if(!ids.includes(operation.id)){if(ids.length>=500)throw new ProfilesError('The Favorites limit has been reached.','PROFILE_FAVORITES_LIMIT',409);ids.push(operation.id);}return;}
    if(operation.type==='history.clear'||operation.type==='stats.clear'){requireValue(exact(operation,['type','epoch','nextEpoch'])&&typeof operation.nextEpoch==='string'&&EPOCH.test(operation.nextEpoch)&&operation.nextEpoch!==operation.epoch);const section=operation.type.split('.')[0];if(ignoredEpoch(operation,data,index,ignored,section))return;if(section==='history'){data.history={version:1,epoch:operation.nextEpoch,items:[]};data.historyTombstones=[];}else data.stats=emptyStats(time,operation.nextEpoch);return;}
    if(operation.type==='history.coverage'||operation.type==='history.watched'||operation.type==='history.unwatch'){const automatic=operation.type==='history.coverage';requireValue(exact(operation,automatic?['type','epoch','baseRevision','item']:['type','epoch','item']));if(ignoredEpoch(operation,data,index,ignored,'history'))return;const info=historyInfo(operation.item),key=historyKey(info),marker=tombstoneKey(key);const tombstone=data.historyTombstones.find(row=>row.key===marker);if(automatic){requireValue(bounded(operation.baseRevision,Number.MAX_SAFE_INTEGER)&&operation.baseRevision<=data.revision);if(tombstone&&tombstone.revision>operation.baseRevision){ignored.push({index,code:'HISTORY_REMOVED'});return;}}
      const previous=data.history.items.find(row=>historyKey(row)===key);data.history.items=data.history.items.filter(row=>historyKey(row)!==key);
      if(operation.type==='history.unwatch'){if(!tombstone&&data.historyTombstones.length>=2000){data.history.epoch=epoch();data.historyTombstones=[];}data.historyTombstones=data.historyTombstones.filter(row=>row.key!==marker);data.historyTombstones.push({key:marker,revision:data.revision+1});return;}
      if(operation.type==='history.watched'){data.historyTombstones=data.historyTombstones.filter(row=>row.key!==marker);data.history.items.push({...info,coverage:[[0,1000000]],watchedAt:time,updatedAt:time});}
      else {const checked=historyRecord(operation.item,time),coverage=ranges([...(previous?.coverage||[]),...checked.coverage],256);const watchedAt=previous?.watchedAt??(coverage.reduce((sum,[start,end])=>sum+end-start,0)>=800000?time:null);data.history.items.push({...info,coverage,watchedAt,updatedAt:time});}
      data.history.items.sort((a,b)=>b.updatedAt-a.updatedAt);data.history.items=data.history.items.slice(0,2000);return;}
    if(operation.type==='stats.add'){requireValue(exact(operation,['type','epoch','delta']));if(ignoredEpoch(operation,data,index,ignored,'stats'))return;const addition=statsRecord(operation.delta,time,true);requireValue(addition.epoch===operation.epoch&&addition.totalWatchMs>0);mergeStats(data.stats,addition,time);return;}
    if(operation.type==='profile.import'){requireValue(exact(operation,['type','favorites','history','stats']));if(data.revision!==0||data.imported||data.stats.totalWatchMs||data.history.items.length)throw new ProfilesError('Existing device data can only be imported into an unused profile.','PROFILE_IMPORT_UNAVAILABLE',409);requireValue(exact(operation.favorites,['version','ids'])&&operation.favorites.version===1&&Array.isArray(operation.favorites.ids)&&operation.favorites.ids.length<=500&&new Set(operation.favorites.ids).size===operation.favorites.ids.length&&operation.favorites.ids.every(id=>typeof id==='string'&&CHANNEL_ID.test(id)));requireValue(exact(operation.history,['version','items'])&&operation.history.version===1&&Array.isArray(operation.history.items)&&operation.history.items.length<=2000);const seen=new Set();const items=operation.history.items.map(row=>{const checked=historyRecord(row,time),key=historyKey(checked);requireValue(!seen.has(key));seen.add(key);return checked;});const stats=statsRecord(operation.stats,time);stats.epoch=data.stats.epoch;data.favorites=clone(operation.favorites);data.history.items=items;data.stats=stats;data.imported=true;return;}
    throw invalid();
  }
  // Catalog provisioning is an explicit deployment step; missing/corrupt files
  // never silently reset the identity map or any established user's data.
  readCatalog();
  return Object.freeze({
    bindPassword:binding,
    profileForPassword,
    overview,
    seedActive(rows){for(const row of rows)if(row.revokedAt===null)profileForPassword(row);},
    profile(id){return clone(metadata(id));},
    get(id){return snapshot(metadata(id),readData(id));},
    list(passwords){const catalog=readCatalog(),rows=new Map(catalog.profiles.map(profile=>[profile.id,{...clone(profile),passwords:[],lastWatchedAt:null}]));const mappings=new Map(catalog.bindings.map(row=>[row.passwordId,row.profileId]));for(const password of passwords){const id=mappings.get(password.id);if(rows.has(id))rows.get(id).passwords.push({...password,profileId:id});}return [...rows.values()].sort((a,b)=>a.label.localeCompare(b.label)||a.id.localeCompare(b.id));},
    sync(id,input){const profile=metadata(id);requireValue(exact(input,['profileId','clientId','seq','operations'])&&typeof input.profileId==='string'&&PROFILE_ID.test(input.profileId));if(input.profileId!==id)throw new ProfilesError('The signed-in profile changed. Refresh before saving.','PROFILE_ID_MISMATCH',403);requireValue(typeof input.clientId==='string'&&CLIENT_ID.test(input.clientId)&&Number.isSafeInteger(input.seq)&&input.seq>0&&Array.isArray(input.operations)&&input.operations.length>0&&input.operations.length<=128);if(input.operations.some(op=>op?.type==='profile.import'))requireValue(input.operations.length===1);const digest=crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');return lock(fileFor(id),()=>{const data=readData(id),client=data.clients.find(row=>row.id===input.clientId);if(client&&input.seq<=client.lastSeq){if(input.seq===client.lastSeq&&digest!==client.digest)throw new ProfilesError('This saved batch conflicts with a previously received batch. Refresh before retrying.','PROFILE_SEQUENCE_CONFLICT',409);return {...snapshot(profile,data),ack:{clientId:input.clientId,seq:input.seq,duplicate:true,ignored:[]}};}if(!client&&data.clients.length>=64)throw new ProfilesError('This profile has reached its device limit.','PROFILE_CLIENT_LIMIT',409);const ignored=[];input.operations.forEach((op,index)=>apply(data,op,index,ignored));pruneHistory(data.history);requireValue(data.revision<Number.MAX_SAFE_INTEGER);data.revision++;if(client){client.lastSeq=input.seq;client.digest=digest;}else data.clients.push({id:input.clientId,lastSeq:input.seq,digest});writeJson(fileFor(id),data);return {...snapshot(profile,data),ack:{clientId:input.clientId,seq:input.seq,duplicate:false,ignored}};});},
    stats(id){const profile=metadata(id),data=readData(id),stats=clone(data.stats);delete stats.epoch;delete stats.seenChannelIds;stats.channels.sort((a,b)=>b.watchMs-a.watchMs||a.name.localeCompare(b.name));stats.shows.sort((a,b)=>b.watchMs-a.watchMs||a.title.localeCompare(b.title));stats.days.sort((a,b)=>a.date.localeCompare(b.date));stats.channels=stats.channels.slice(0,20);stats.shows=stats.shows.slice(0,20);stats.days=stats.days.slice(-30);return {profile:clone(profile),stats:{...stats,uniqueChannels:data.stats.seenChannelIds.length,retention:{...LIMITS},dayBasis:'Local calendar date at playback time',tracking:'Since profile tracking began',lastWatchedAt:data.stats.totalWatchMs?Math.max(...data.stats.channels.map(row=>row.lastWatchedAt),...data.stats.shows.map(row=>row.lastWatchedAt),data.stats.updatedAt):null}};},
  });
}

module.exports={createProfiles,ProfilesError,historyKey,statsRecord,emptyStats};
