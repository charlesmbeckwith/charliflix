'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server.cjs');

const origin='https://charliflix.example';
const ownerPassword='fixture-private-owner-password';
const sessionSecret='fixture-stable-session-secret-at-least-thirty-two-characters';

function makeFile(t) {
  const prefix=path.join(os.tmpdir(),'charliflix-access-http-');
  const directory=fs.mkdtempSync(prefix);
  const file=path.join(directory,'passwords.json');
  fs.writeFileSync(file,JSON.stringify({version:1,passwords:[]}),{mode:0o600});
  t.after(()=>{assert.ok(directory.startsWith(prefix));fs.rmSync(directory,{recursive:true,force:true});});
  return file;
}

async function fixture(t,options={}) {
  const calls={media:0,channels:0};
  const server=createServer({publicOrigin:origin,accessPassword:ownerPassword,sessionSecret,
    provider:{listChannels(){calls.channels++;return[];},async getMedia(){calls.media++;return{body:'fixture',contentType:'video/mp2t'};}},
    guide:{},updates:{},webLimits:{globalLoginPerMinute:1000,loginPerMinute:1000},...options});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const request=(route='/',{method='GET',headers={},body}={})=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:route,method,headers:{Host:'charliflix.example',...headers}},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8')}));
    });req.on('error',reject);req.end(body);
  });
  async function signIn(password=ownerPassword) {
    const page=await request('/auth/login');
    const csrf=page.body.match(/name="csrf" value="([a-f0-9]{64})"/)[1];
    const response=await request('/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded',Cookie:page.headers['set-cookie'][0].split(';')[0]},body:new URLSearchParams({csrf,password}).toString()});
    return {response,Cookie:response.headers['set-cookie']?.[0].split(';')[0]};
  }
  const json=(Cookie,label='A friend',headers={})=>({method:'POST',headers:{Cookie,Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify({label})});
  return{request,signIn,json,calls};
}

function legacyCookie(extra={}) {
  const payload=Buffer.from(JSON.stringify({expires:Date.now()+3600_000,nonce:crypto.randomBytes(16).toString('base64url'),...extra})).toString('base64url');
  return '__Host-charliflix-session='+payload+'.'+crypto.createHmac('sha256',sessionSecret).update(payload).digest('base64url');
}

test('owner creates one-time passwords; guest login can watch but cannot inspect or mutate access',async t=>{
  const file=makeFile(t);const {request,signIn,json,calls}=await fixture(t,{accessPasswordsFile:file});
  const owner=(await signIn()).Cookie;
  assert.deepEqual(JSON.parse((await request('/api/access/session',{headers:{Cookie:owner}})).body),{role:'owner',canManageAccess:true});
  const created=await request('/api/access/passwords',json(owner,'Taylor'));
  assert.equal(created.status,201);
  assert.equal(created.headers['cache-control'],'no-store');
  const issued=JSON.parse(created.body);
  assert.match(issued.value,/^cf_[a-f0-9]{24}_[A-Za-z0-9_-]{43}$/);
  assert.equal(issued.password.label,'Taylor');
  const login=await signIn(issued.value);assert.equal(login.response.status,303);const guest=login.Cookie;
  const state=await request('/api/access/session',{headers:{Cookie:guest}});
  assert.deepEqual(JSON.parse(state.body),{role:'guest',canManageAccess:false,label:'Taylor'});
  assert.equal((await request('/api/channels',{headers:{Cookie:guest}})).status,200);
  assert.equal(calls.channels,1);
  for (const action of [{},{method:'POST',body:'{}',headers:{Origin:origin,'Content-Type':'application/json'}},{method:'DELETE',route:'/api/access/passwords/'+issued.password.id,headers:{Origin:origin}}]) {
    assert.equal((await request(action.route||'/api/access/passwords',{...action,headers:{Cookie:guest,...action.headers}})).status,403);
  }
  const listed=await request('/api/access/passwords',{headers:{Cookie:owner}});
  assert.equal(listed.status,200);const body=JSON.parse(listed.body);
  assert.equal(body.passwords.length,1);assert.notEqual(body.passwords[0].lastUsedAt,null);
  for (const secret of [issued.value,'"hash"','"salt"',ownerPassword,sessionSecret]) assert.ok(!listed.body.includes(secret));
  assert.ok(!fs.readFileSync(file,'utf8').includes(issued.value));
});

test('revocation blocks every existing guest cookie on the next request and survives a restart',async t=>{
  const file=makeFile(t);const first=await fixture(t,{accessPasswordsFile:file});
  const owner=(await first.signIn()).Cookie;
  const issued=JSON.parse((await first.request('/api/access/passwords',first.json(owner))).body);
  const guest=(await first.signIn(issued.value)).Cookie;
  const second=await fixture(t,{accessPasswordsFile:file});
  assert.equal((await second.request('/api/version',{headers:{Cookie:guest}})).status,200,'guest cookie survives normal restart with the same secret/store');
  const revoked=await first.request('/api/access/passwords/'+issued.password.id,{method:'DELETE',headers:{Cookie:owner,Origin:origin}});
  assert.equal(revoked.status,200);assert.notEqual(JSON.parse(revoked.body).password.revokedAt,null);
  for (const player of [first,second]) {
    for (const route of ['/api/version','/api/access/session','/api/channels','/media/'+'a'.repeat(32)]) {
      assert.equal((await player.request(route,{headers:{Cookie:guest}})).status,401,route);
    }
    assert.equal((await player.signIn(issued.value)).response.status,401);
    assert.equal(player.calls.media,0);
    assert.equal((await player.request('/api/version',{headers:{Cookie:owner}})).status,200);
  }
  const repeat=await first.request('/api/access/passwords/'+issued.password.id,{method:'DELETE',headers:{Cookie:owner,Origin:origin}});
  assert.equal(repeat.status,200);
  assert.equal(JSON.parse(repeat.body).password.revokedAt,JSON.parse(revoked.body).password.revokedAt);
});

test('legacy shared sessions never gain owner privileges when individual access is enabled',async t=>{
  const {request,signIn}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  const Cookie=legacyCookie();
  assert.equal((await request('/api/version',{headers:{Cookie}})).status,200);
  assert.deepEqual(JSON.parse((await request('/api/access/session',{headers:{Cookie}})).body),{role:'guest',canManageAccess:false,label:'Existing shared access'});
  assert.equal((await request('/api/access/passwords',{headers:{Cookie}})).status,403);
  const owner=(await signIn()).Cookie;
  assert.deepEqual(JSON.parse((await request('/api/access/session',{headers:{Cookie:owner}})).body),{role:'owner',canManageAccess:true});
});

test('without persistent storage existing hosted access remains usable and management is disabled',async t=>{
  const {request,signIn,json}=await fixture(t,{accessPasswordsFile:''});
  const owner=(await signIn()).Cookie;
  assert.deepEqual(JSON.parse((await request('/api/access/session',{headers:{Cookie:owner}})).body),{role:'owner',canManageAccess:false});
  assert.equal((await request('/api/access/passwords',json(owner))).status,503);
  assert.equal((await request('/api/version',{headers:{Cookie:legacyCookie()}})).status,200);
  assert.equal((await request('/api/version',{headers:{Cookie:legacyCookie({role:'guest',passwordId:'a'.repeat(24)})}})).status,401);
});

test('access endpoints reject anonymous calls, foreign origins and missing mutation origins',async t=>{
  const {request,signIn,json}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  for(const route of ['/api/access/session','/api/access/passwords','/api/access/passwords/'+'a'.repeat(24)]) assert.equal((await request(route)).status,401);
  const owner=(await signIn()).Cookie;
  for(const Origin of [undefined,'null','https://attacker.example','https://www.charliflix.example']) {
    const headers={...json(owner).headers};if(Origin===undefined)delete headers.Origin;else headers.Origin=Origin;
    assert.equal((await request('/api/access/passwords',{...json(owner),headers})).status,403);
    assert.equal((await request('/api/access/passwords/'+'a'.repeat(24),{method:'DELETE',headers:{Cookie:owner,...(Origin?{Origin}:{})}})).status,403);
  }
  for(const site of ['same-site','cross-site']) assert.equal((await request('/api/access/passwords',json(owner,'Friend',{'Sec-Fetch-Site':site}))).status,403);
  assert.deepEqual(JSON.parse((await request('/api/access/passwords',{headers:{Cookie:owner}})).body),{passwords:[]});
});

test('management strictly bounds JSON, names, methods, identifiers and query parameters',async t=>{
  const {request,signIn,json}=await fixture(t,{accessPasswordsFile:makeFile(t)});const owner=(await signIn()).Cookie;
  for(const body of ['{}','[]','null','{','{"label":"Name","value":"chosen"}','{"label":null}','{"label":true}','{"label":""}','{"label":"'+ 'a'.repeat(81)+'"}']) {
    assert.equal((await request('/api/access/passwords',{...json(owner),body})).status,400,body);
  }
  assert.equal((await request('/api/access/passwords',{...json(owner),body:'x'.repeat(4097)})).status,413);
  assert.equal((await request('/api/access/passwords',json(owner,'Name',{'Content-Type':'text/plain'}))).status,415);
  for(const route of ['/api/access/passwords?label=Name','/api/access/session?anything=1']) assert.equal((await request(route,{headers:{Cookie:owner}})).status,400);
  for(const route of ['/api/access/passwords/owner','/api/access/passwords/'+'a'.repeat(25),'/api/access/passwords/%2Fetc']) assert.equal((await request(route,{method:'DELETE',headers:{Cookie:owner,Origin:origin}})).status,404,route);
  assert.equal((await request('/api/access/passwords/../other',{method:'DELETE',headers:{Cookie:owner,Origin:origin}})).status,405,'normalized traversal reaches the existing read-only route guard');
  assert.equal((await request('/api/access/passwords',{method:'PUT',headers:{Cookie:owner,Origin:origin}})).status,405);
  assert.equal((await request('/api/access/session',{method:'POST',headers:{Cookie:owner,Origin:origin}})).status,405);
  assert.equal((await request('/api/access/passwords/'+'a'.repeat(24),{method:'DELETE',headers:{Cookie:owner,Origin:origin,'Content-Length':'2'},body:'{}'})).status,400);
});

test('forged or inappropriate session claims never acquire owner or guest access',async t=>{
  const {request,signIn,json}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  const owner=(await signIn()).Cookie;const created=JSON.parse((await request('/api/access/passwords',json(owner))).body);
  const guest=(await signIn(created.value)).Cookie;
  const [name,token]=guest.split('=');const [payload,signature]=token.split('.');const data=JSON.parse(Buffer.from(payload,'base64url'));
  data.role='owner';delete data.passwordId;
  const forged=name+'='+Buffer.from(JSON.stringify(data)).toString('base64url')+'.'+signature;
  assert.equal((await request('/api/access/passwords',{headers:{Cookie:forged}})).status,401);
  for(const extra of [{role:'superadmin'},{role:'owner',passwordId:created.password.id},{role:'guest'},{role:'guest',passwordId:'a'.repeat(24)}]) assert.equal((await request('/api/version',{headers:{Cookie:legacyCookie(extra)}})).status,401);
});

test('removed or corrupt storage denies guest requests instead of restoring access or clearing records',async t=>{
  const file=makeFile(t);const {request,signIn,json}=await fixture(t,{accessPasswordsFile:file});const owner=(await signIn()).Cookie;
  const created=JSON.parse((await request('/api/access/passwords',json(owner))).body);const guest=(await signIn(created.value)).Cookie;
  fs.writeFileSync(file,'corrupt');
  assert.equal((await request('/api/version',{headers:{Cookie:guest}})).status,401);
  assert.equal((await request('/api/access/passwords',{headers:{Cookie:owner}})).status,503);
  assert.equal((await signIn(created.value)).response.status,503);
  assert.equal(fs.readFileSync(file,'utf8'),'corrupt');
  fs.unlinkSync(file);
  assert.equal((await request('/api/version',{headers:{Cookie:guest}})).status,401);
  assert.equal((await request('/api/access/passwords',json(owner))).status,503);
  assert.equal(fs.existsSync(file),false);
});

test('owner management is rate limited without creating unbounded records',async t=>{
  const {request,signIn,json}=await fixture(t,{accessPasswordsFile:makeFile(t)});const owner=(await signIn()).Cookie;
  // Invalid names consume the bounded management budget without issuing secrets.
  for(let i=0;i<20;i++) assert.equal((await request('/api/access/passwords',json(owner,''))).status,400);
  const blocked=await request('/api/access/passwords',json(owner,'Too fast'));
  assert.equal(blocked.status,429);assert.equal(blocked.headers['retry-after'],'60');
  assert.deepEqual(JSON.parse((await request('/api/access/passwords',{headers:{Cookie:owner}})).body),{passwords:[]});
});
