'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {createServer}=require('../server.cjs');

const origin='https://charliflix.example',adminToken='fixture-profile-management-token-private-2026',viewerPassword='fixture-shared-viewing-password',sessionSecret='fixture-profile-session-secret-at-least32characters';
const service=(extra={})=>({Authorization:'Bearer '+adminToken,...extra});
const json=(body,extra={})=>({method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
async function fixture(t,{profilesEnabled=true}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'charliflix-profile-http-')),file=path.join(directory,'passwords.json'),profilesDirectory=path.join(directory,'profiles');
  fs.writeFileSync(file,JSON.stringify({version:1,passwords:[]}),{mode:0o600});fs.mkdirSync(profilesDirectory,{mode:0o700});fs.writeFileSync(path.join(profilesDirectory,'catalog.json'),JSON.stringify({version:1,profiles:[],bindings:[]}),{mode:0o600});
  t.after(()=>{assert.ok(directory.startsWith(path.join(os.tmpdir(),'charliflix-profile-http-')));fs.rmSync(directory,{recursive:true,force:true});});
  const servers=[];
  async function instance(){const server=createServer({publicOrigin:origin,accessPassword:viewerPassword,sessionSecret,accessAdminToken:adminToken,accessPasswordsFile:file,...(profilesEnabled?{profilesDirectory}:{}),provider:{listChannels:()=>[]},guide:{},updates:{},webLimits:{globalLoginPerMinute:1000,loginPerMinute:1000}});servers.push(server);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const request=(route='/',{method='GET',headers={},body}={})=>new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:route,method,headers:{Host:'charliflix.example',...headers}},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8')}));});req.on('error',reject);req.end(body);});
    async function signIn(password=viewerPassword){const page=await request('/auth/login'),csrf=page.body.match(/name="csrf" value="([a-f0-9]{64})"/)[1];const response=await request('/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded',Cookie:page.headers['set-cookie'][0].split(';')[0]},body:new URLSearchParams({csrf,password}).toString()});return{response,Cookie:response.headers['set-cookie']?.[0].split(';')[0]};}
    async function create(label='Alex'){const response=await request('/api/access/passwords',json({label},service()));assert.equal(response.status,201);return JSON.parse(response.body);}
    return{request,signIn,create,server};}
  t.after(async()=>{for(const server of servers)await new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});});
  return{...await instance(),instance,file,profilesDirectory};
}
const clientId='a'.repeat(32);
function envelope(snapshot,seq,operations){return{profileId:snapshot.profile.id,clientId,seq,operations};}
function statsDelta(snapshot,time=Date.now()) {return{version:1,epoch:snapshot.stats.epoch,startedAt:time-1000,updatedAt:time,totalWatchMs:1000,channels:[{id:'339',name:'Cartoon Network',watchMs:1000,sessions:1,lastWatchedAt:time}],shows:[{key:'friends',title:'Friends',watchMs:1000,lastWatchedAt:time}],days:[{date:new Date(time).toISOString().slice(0,10),watchMs:1000}],seenChannelIds:['339'],uniqueChannelsLimited:false,sessions:{count:1,longestMs:1000}};}

test('shared viewers stay local-only while guest passwords identify private persistent profiles',async t=>{
  const f=await fixture(t);assert.equal((await f.request('/api/profile')).status,401);
  const viewer=(await f.signIn()).Cookie;assert.deepEqual(JSON.parse((await f.request('/api/profile',{headers:{Cookie:viewer}})).body),{enabled:false});
  const a=await f.create('Alex'),b=await f.create('Blair'),guest=(await f.signIn(a.value)).Cookie,other=(await f.signIn(b.value)).Cookie;
  const first=JSON.parse((await f.request('/api/profile',{headers:{Cookie:guest}})).body);assert.equal(first.enabled,true);assert.equal(first.profile.id,a.password.profileId);assert.equal(first.profile.label,'Alex');assert.equal(first.importAllowed,true);
  const changed=await f.request('/api/profile/sync',json(envelope(first,1,[{type:'favorite.remove',id:'339'}]),{Cookie:guest}));assert.equal(changed.status,200);assert.equal(JSON.parse(changed.body).favorites.ids.includes('339'),false);
  assert.equal(JSON.parse((await f.request('/api/profile',{headers:{Cookie:other}})).body).favorites.ids.includes('339'),true);
  const attack=await f.request('/api/profile/sync',json(envelope(first,2,[{type:'favorite.add',id:'51'}]),{Cookie:other}));assert.equal(attack.status,403);assert.equal(JSON.parse(attack.body).error.code,'PROFILE_ID_MISMATCH');assert.equal(attack.body.includes('Alex'),false);
  assert.equal((await f.request('/api/profile/sync',json(envelope(first,2,[{type:'favorite.add',id:'51'}]),{Cookie:viewer}))).status,403);
  assert.equal((await f.request('/api/profile',{headers:service()})).status,401);
});

test('real HTTP retries, concurrent devices and restarts preserve idempotent profile statistics',async t=>{
  const f=await fixture(t),issued=await f.create(),cookie=(await f.signIn(issued.value)).Cookie,snapshot=JSON.parse((await f.request('/api/profile',{headers:{Cookie:cookie}})).body);
  const input=envelope(snapshot,1,[{type:'stats.add',epoch:snapshot.stats.epoch,delta:statsDelta(snapshot)}]);
  const first=await f.request('/api/profile/sync',json(input,{Cookie:cookie}));assert.equal(first.status,200);assert.equal(JSON.parse(first.body).stats.totalWatchMs,1000);
  const duplicate=await f.request('/api/profile/sync',json(input,{Cookie:cookie}));assert.equal(duplicate.status,200);assert.equal(JSON.parse(duplicate.body).ack.duplicate,true);assert.equal(JSON.parse(duplicate.body).stats.totalWatchMs,1000);
  const second=await f.instance(),input2={...input,clientId:'b'.repeat(32)};assert.equal((await second.request('/api/profile/sync',json(input2,{Cookie:cookie}))).status,200);
  const result=JSON.parse((await f.request('/api/profile',{headers:{Cookie:cookie}})).body);assert.equal(result.stats.totalWatchMs,2000);assert.equal(result.stats.sessions.count,2);
  const stale=await second.request('/api/profile/sync',json({...input,operations:[{type:'favorite.remove',id:'339'}]},{Cookie:cookie}));assert.equal(stale.status,409);assert.equal(JSON.parse(stale.body).error.code,'PROFILE_SEQUENCE_CONFLICT');
});

test('owner service can read bounded individual stats and replace access without viewing-password privileges',async t=>{
  const f=await fixture(t),issued=await f.create('Profile person'),old=(await f.signIn(issued.value)).Cookie,snapshot=JSON.parse((await f.request('/api/profile',{headers:{Cookie:old}})).body);
  assert.equal((await f.request('/api/profile/sync',json(envelope(snapshot,1,[{type:'stats.add',epoch:snapshot.stats.epoch,delta:statsDelta(snapshot)}]),{Cookie:old}))).status,200);
  const viewer=(await f.signIn()).Cookie,id=snapshot.profile.id;
  for(const Cookie of [viewer,old])for(const route of ['/api/access/profiles',`/api/access/profiles/${id}/stats`])assert.equal((await f.request(route,{headers:{Cookie}})).status,401);
  const list=await f.request('/api/access/profiles',{headers:service()});assert.equal(list.status,200);assert.equal(JSON.parse(list.body).profiles[0].passwords[0].profileId,id);
  const stats=await f.request(`/api/access/profiles/${id}/stats`,{headers:service()});assert.equal(stats.status,200);assert.equal(JSON.parse(stats.body).stats.totalWatchMs,1000);for(const field of ['favorites','history','clients','hash','salt',issued.value,adminToken])assert.equal(stats.body.includes(field),false,field);
  const replaced=await f.request(`/api/access/profiles/${id}/password`,json({},service()));assert.equal(replaced.status,201);const replacement=JSON.parse(replaced.body);assert.equal(replacement.password.profileId,id);assert.notEqual(replacement.value,issued.value);
  assert.equal((await f.request('/api/profile',{headers:{Cookie:old}})).status,401);assert.equal((await f.signIn(issued.value)).response.status,401);
  const current=(await f.signIn(replacement.value)).Cookie;assert.equal(JSON.parse((await f.request('/api/profile',{headers:{Cookie:current}})).body).stats.totalWatchMs,1000);
  assert.equal((await f.request(`/api/access/passwords/${replacement.password.id}`,{method:'DELETE',headers:service({Origin:origin})})).status,200);
  const retained=JSON.parse((await f.request('/api/access/profiles',{headers:service()})).body).profiles[0];assert.equal(retained.id,id);assert.equal(retained.passwords.filter(row=>row.revokedAt===null).length,0);
  assert.equal(JSON.parse((await f.request(`/api/access/profiles/${id}/stats`,{headers:service()})).body).stats.totalWatchMs,1000);
});

test('profile APIs keep exact host, origin, query, method, identifier and JSON-shape boundaries',async t=>{
  const f=await fixture(t),issued=await f.create(),Cookie=(await f.signIn(issued.value)).Cookie,snapshot=JSON.parse((await f.request('/api/profile',{headers:{Cookie}})).body),input=envelope(snapshot,1,[{type:'favorite.add',id:'51'}]);
  for(const headers of [{Cookie},{Cookie,Origin:'null'},{Cookie,Origin:'https://attacker.example'},{Cookie,Origin:origin,'Sec-Fetch-Site':'same-site'},{Cookie,Origin:origin,Host:'attacker.example'}])assert.equal((await f.request('/api/profile/sync',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(input)})).status,403);
  assert.equal((await f.request('/api/profile?profile=other',{headers:{Cookie}})).status,400);
  assert.equal((await f.request('/api/profile/sync',json({...input,profileId:'../other'},{Cookie}))).status,400);
  assert.equal((await f.request('/api/profile/sync',{...json(input,{Cookie}),'method':'PUT'})).status,405);
  assert.equal((await f.request('/api/profile/import',json(input,{Cookie}))).status,400);
  assert.equal((await f.request('/api/profile/sync',{method:'POST',headers:{Cookie,Origin:origin,'Content-Type':'text/plain'},body:'{}'})).status,415);
  assert.equal((await f.request('/api/access/profiles/../passwords',{headers:service()})).status,400);
  assert.equal((await f.request(`/api/access/profiles/${snapshot.profile.id}/password`,json({label:'unexpected'},service()))).status,400);
  assert.equal((await f.request(`/api/access/profiles/${snapshot.profile.id}/password`,{method:'POST',headers:service({'Content-Type':'application/json'}),body:'{}'})).status,403);
  assert.equal((await f.request(`/api/access/profiles/${'f'.repeat(24)}/stats`,{headers:service()})).status,404);
});

test('profiles stay disabled without explicit persistence, with no effect on the existing viewing gate',async t=>{
  const f=await fixture(t,{profilesEnabled:false}),issued=await f.create(),Cookie=(await f.signIn(issued.value)).Cookie;
  assert.deepEqual(JSON.parse((await f.request('/api/profile',{headers:{Cookie}})).body),{enabled:false});
  assert.equal((await f.request('/api/profile/sync',json({},{Cookie}))).status,403);assert.equal((await f.request('/api/access/profiles',{headers:service()})).status,503);
  assert.equal((await f.request('/api/version',{headers:{Cookie}})).status,200);
});

test('dedicated import accepts combined legacy data larger than normal sync and only imports it once',async t=>{
  const f=await fixture(t),issued=await f.create(),Cookie=(await f.signIn(issued.value)).Cookie,snapshot=JSON.parse((await f.request('/api/profile',{headers:{Cookie}})).body),time=Date.now();
  const stats={...statsDelta(snapshot,time),totalWatchMs:2000,channels:[{id:'339',name:'Cartoon Network',watchMs:2000,sessions:1,lastWatchedAt:time}],shows:[],days:[{date:new Date(time).toISOString().slice(0,10),watchMs:2000}],sessions:{count:1,longestMs:2000}};
  for(let index=0;index<2000;index++){const title=('Show '+index+' ').padEnd(200,'a');stats.shows.push({key:title.toLowerCase(),title,watchMs:1,lastWatchedAt:time});}
  const coverage=Array.from({length:128},(_,index)=>[index*7000,index*7000+1000]);
  const history={version:1,items:Array.from({length:600},(_,index)=>({title:('History Show '+index+' ').padEnd(200,'h'),episode:'S1E1',subtitle:('Episode '+index+' ').padEnd(300,'e'),coverage,updatedAt:time,watchedAt:null}))};
  const input=envelope(snapshot,1,[{type:'profile.import',favorites:{version:1,ids:[]},history,stats}]);assert.ok(Buffer.byteLength(JSON.stringify(input))>2*1024*1024);assert.ok(Buffer.byteLength(JSON.stringify(input))<5*1024*1024);
  assert.equal((await f.request('/api/profile/sync',json(input,{Cookie}))).status,413);
  const response=await f.request('/api/profile/import',json(input,{Cookie}));assert.equal(response.status,200);const imported=JSON.parse(response.body);assert.equal(imported.imported,true);assert.equal(imported.stats.totalWatchMs,2000);assert.equal(imported.history.items.length,600);assert.deepEqual(imported.favorites.ids,[]);
  const duplicate=await f.request('/api/profile/import',json(input,{Cookie}));assert.equal(duplicate.status,200);assert.equal(JSON.parse(duplicate.body).ack.duplicate,true);
  assert.equal((await f.request('/api/profile/import',json({...input,seq:2},{Cookie}))).status,409);
});

test('missing profile data fails closed for that guest while other profiles and shared viewers remain usable',async t=>{
  const f=await fixture(t),issued=await f.create(),other=await f.create('Other'),Cookie=(await f.signIn(issued.value)).Cookie,Other=(await f.signIn(other.value)).Cookie,viewer=(await f.signIn()).Cookie;
  const file=path.join(f.profilesDirectory,issued.password.profileId+'.json');fs.unlinkSync(file);
  assert.equal((await f.request('/api/profile',{headers:{Cookie}})).status,503);assert.equal(fs.existsSync(file),false);
  assert.equal((await f.request('/api/profile',{headers:{Cookie:Other}})).status,200);assert.deepEqual(JSON.parse((await f.request('/api/profile',{headers:{Cookie:viewer}})).body),{enabled:false});
});

test('revoke or replace during a slow upload prevents the admitted request from saving profile changes',async t=>{
  for(const action of ['revoke','replace'])await t.test(action,async t=>{
    const f=await fixture(t),issued=await f.create(),Cookie=(await f.signIn(issued.value)).Cookie,snapshot=JSON.parse((await f.request('/api/profile',{headers:{Cookie}})).body);
    const file=path.join(f.profilesDirectory,snapshot.profile.id+'.json'),before=fs.readFileSync(file,'utf8');
    const body=JSON.stringify(envelope(snapshot,1,[{type:'favorite.add',id:'51'}]));
    const admitted=new Promise(resolve=>f.server.once('request',()=>setImmediate(resolve)));
    let upload;
    const pending=new Promise((resolve,reject)=>{
      upload=http.request({hostname:'127.0.0.1',port:f.server.address().port,path:'/api/profile/sync',method:'POST',headers:{Host:'charliflix.example',Origin:origin,Cookie,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},res=>{const chunks=[];res.on('data',part=>chunks.push(part));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString('utf8')}));});
      upload.on('error',reject);upload.write(body.slice(0,1));
    });
    await admitted;
    const changed=action==='revoke'?await f.request(`/api/access/passwords/${issued.password.id}`,{method:'DELETE',headers:service({Origin:origin})}):await f.request(`/api/access/profiles/${snapshot.profile.id}/password`,json({},service()));
    assert.equal(changed.status,action==='revoke'?200:201);upload.end(body.slice(1));
    const result=await pending;assert.equal(result.status,401);assert.equal(JSON.parse(result.body).error.code,'SIGN_IN_REQUIRED');
    assert.equal(fs.readFileSync(file,'utf8'),before);
    if(action==='replace'){
      const current=(await f.signIn(JSON.parse(changed.body).value)).Cookie,result=JSON.parse((await f.request('/api/profile',{headers:{Cookie:current}})).body);
      assert.equal(result.profile.id,snapshot.profile.id);assert.equal(result.revision,0);
    }
  });
});

test('combined overview aggregates retained rows below individual top twenty and refreshes after access and playback changes',async t=>{
  const f=await fixture(t),people=[];
  for(let person=0;person<3;person++){
    const issued=await f.create('Viewer '+person),Cookie=(await f.signIn(issued.value)).Cookie,snapshot=JSON.parse((await f.request('/api/profile',{headers:{Cookie}})).body),time=Date.now();
    const channels=Array.from({length:20},(_,index)=>({id:`unique-${person}-${index}`,name:`Unique ${person} ${index}`,watchMs:100,sessions:1,lastWatchedAt:time}));channels.push({id:'339',name:'Cartoon Network',watchMs:90,sessions:1,lastWatchedAt:time});
    const shows=Array.from({length:20},(_,index)=>({key:`viewer ${person} show ${index}`,title:`Viewer ${person} Show ${index}`,watchMs:100,lastWatchedAt:time}));shows.push({key:'friends',title:'Friends',watchMs:90,lastWatchedAt:time});
    const stats={version:1,epoch:snapshot.stats.epoch,startedAt:time-2090,updatedAt:time,totalWatchMs:2090,channels,shows,days:[{date:new Date(time).toISOString().slice(0,10),watchMs:2090}],seenChannelIds:channels.map(row=>row.id),uniqueChannelsLimited:false,sessions:{count:21,longestMs:100}};
    assert.equal((await f.request('/api/profile/import',json(envelope(snapshot,1,[{type:'profile.import',favorites:snapshot.favorites,history:{version:1,items:[]},stats}]),{Cookie}))).status,200);
    const individual=JSON.parse((await f.request(`/api/access/profiles/${snapshot.profile.id}/stats`,{headers:service()})).body).stats;
    assert.equal(individual.channels.some(row=>row.id==='339'),false);assert.equal(individual.shows.some(row=>row.key==='friends'),false);people.push({issued,Cookie,snapshot});
  }
  let response=await f.request('/api/access/overview',{headers:service()}),overview=JSON.parse(response.body);assert.equal(response.status,200);assert.equal(response.headers['cache-control'],'no-store');
  assert.equal(overview.totalWatchMs,6270);assert.deepEqual(overview.people,{total:3,accessEnabled:3,watched:3,active7d:3,active24h:3});
  assert.equal(overview.channels[0].id,'339');assert.equal(overview.channels[0].watchMs,270);assert.equal(overview.channels[0].sessions,3);assert.equal(overview.shows[0].key,'friends');assert.equal(overview.shows[0].watchMs,270);
  assert.equal(overview.channels.length,20);assert.equal(overview.shows.length,20);assert.equal(overview.topPeople.length,3);
  assert.equal((await f.request(`/api/access/passwords/${people[0].issued.password.id}`,{method:'DELETE',headers:service({Origin:origin})})).status,200);
  overview=JSON.parse((await f.request('/api/access/overview',{headers:service()})).body);assert.equal(overview.people.accessEnabled,2);assert.equal(overview.totalWatchMs,6270);
  assert.equal((await f.request(`/api/access/profiles/${people[0].snapshot.profile.id}/password`,json({},service()))).status,201);
  assert.equal(JSON.parse((await f.request('/api/access/overview',{headers:service()})).body).people.accessEnabled,3);
  const current=JSON.parse((await f.request('/api/profile',{headers:{Cookie:people[1].Cookie}})).body);
  assert.equal((await f.request('/api/profile/sync',json(envelope(current,2,[{type:'stats.add',epoch:current.stats.epoch,delta:statsDelta(current)}]),{Cookie:people[1].Cookie}))).status,200);
  overview=JSON.parse((await f.request('/api/access/overview',{headers:service()})).body);assert.equal(overview.totalWatchMs,7270);
  const body=JSON.stringify(overview);for(const field of ['favorites','history','clients','passwords','salt','hash','epoch','seenChannelIds',adminToken,people[0].issued.value])assert.equal(body.includes(field),false,field);
});
test('overview requires exact independent service authorization, GET, canonical path and no query or request body',async t=>{
  const f=await fixture(t),issued=await f.create(),guest=(await f.signIn(issued.value)).Cookie,viewer=(await f.signIn()).Cookie;
  for(const headers of [{},{Cookie:guest},{Cookie:viewer},{Authorization:'Bearer '+viewerPassword}]){
    const response=await f.request('/api/access/overview',{headers});assert.equal(response.status,401);assert.equal(JSON.parse(response.body).error.code,'ACCESS_ADMIN_REQUIRED');
  }
  assert.equal((await f.request('/api/access/overview',{headers:service({Origin:'https://attacker.example'})})).status,403);
  assert.equal((await f.request('/api/access/overview?profile=any',{headers:service()})).status,400);
  for(const method of ['POST','PUT','DELETE','HEAD']){const response=await f.request('/api/access/overview',{method,headers:service({Origin:origin})});assert.equal(response.status,405);assert.equal(response.headers.allow,'GET');}
  assert.equal((await f.request('/api/access/overview',{method:'GET',headers:service({'Content-Length':'2'}),body:'{}'})).status,400);
  assert.equal((await f.request('/api/access/overview/extra',{headers:service()})).status,404);
  assert.equal((await f.request('/api/access/overview/../profiles',{headers:service()})).status,400);
  const disabled=await fixture(t,{profilesEnabled:false});assert.equal((await disabled.request('/api/access/overview',{headers:service()})).status,503);
});
test('overview HTTP fails unavailable when any retained profile is corrupt rather than showing partial totals',async t=>{
  const f=await fixture(t),a=await f.create('Good'),b=await f.create('Other'),Cookie=(await f.signIn(a.value)).Cookie,snapshot=JSON.parse((await f.request('/api/profile',{headers:{Cookie}})).body);
  assert.equal((await f.request('/api/profile/sync',json(envelope(snapshot,1,[{type:'stats.add',epoch:snapshot.stats.epoch,delta:statsDelta(snapshot)}]),{Cookie}))).status,200);
  assert.equal(JSON.parse((await f.request('/api/access/overview',{headers:service()})).body).totalWatchMs,1000);
  fs.writeFileSync(path.join(f.profilesDirectory,b.password.profileId+'.json'),'{"invalid":true}');
  const response=await f.request('/api/access/overview',{headers:service()});assert.equal(response.status,503);assert.equal(JSON.parse(response.body).error.code,'PROFILE_STORE_UNAVAILABLE');
  assert.equal(response.body.includes('totalWatchMs'),false);assert.equal(response.body.includes('Good'),false);
});
