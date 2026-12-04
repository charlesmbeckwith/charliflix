'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server.cjs');
const { createAccessPasswords } = require('../lib/access-passwords.cjs');

const origin='https://charliflix.example';
const viewerPassword='fixture-private-viewer-password';
const sessionSecret='fixture-stable-session-secret-at-least-thirty-two-characters';
const adminToken='fixture-admin-service-token-independent-64-characters-long-2026';
const adminHeaders=(extra={})=>({Authorization:'Bearer '+adminToken,...extra});
const json=(label='A friend',extra={})=>({method:'POST',headers:adminHeaders({Origin:origin,'Content-Type':'application/json',...extra}),body:JSON.stringify({label})});
const revoke=(id,extra={})=>({route:'/api/access/passwords/'+id,method:'DELETE',headers:adminHeaders({Origin:origin,...extra})});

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
  const server=createServer({publicOrigin:origin,accessPassword:viewerPassword,sessionSecret,accessAdminToken:adminToken,
    provider:{listChannels(){calls.channels++;return[];},async getMedia(){calls.media++;return{body:'fixture',contentType:'video/mp2t'};}},
    guide:{},updates:{},webLimits:{globalLoginPerMinute:1000,loginPerMinute:1000},...options});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const request=(route='/',{method='GET',headers={},body}={})=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:route,method,headers:{Host:'charliflix.example',...headers}},res=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString('utf8')}));
    });req.on('error',reject);req.end(body);
  });
  async function signIn(password=viewerPassword) {
    const page=await request('/auth/login');
    const csrf=page.body.match(/name="csrf" value="([a-f0-9]{64})"/)[1];
    const response=await request('/auth/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded',Cookie:page.headers['set-cookie'][0].split(';')[0]},body:new URLSearchParams({csrf,password}).toString()});
    return {response,Cookie:response.headers['set-cookie']?.[0].split(';')[0]};
  }
  return{request,signIn,calls};
}
function signedCookie(extra={}) {
  const payload=Buffer.from(JSON.stringify({expires:Date.now()+3600_000,nonce:crypto.randomBytes(16).toString('base64url'),...extra})).toString('base64url');
  return '__Host-charliflix-session='+payload+'.'+crypto.createHmac('sha256',sessionSecret).update(payload).digest('base64url');
}

test('private service creates one-time passwords while viewer and guest cookies cannot manage access',async t=>{
  const file=makeFile(t);const {request,signIn,calls}=await fixture(t,{accessPasswordsFile:file});
  const viewer=(await signIn()).Cookie;
  assert.deepEqual(JSON.parse((await request('/api/access/session',{headers:{Cookie:viewer}})).body),{role:'viewer',canManageAccess:false});
  const created=await request('/api/access/passwords',json('Taylor'));
  assert.equal(created.status,201);assert.equal(created.headers['cache-control'],'no-store');
  const issued=JSON.parse(created.body);assert.match(issued.value,/^cf_[a-f0-9]{24}_[A-Za-z0-9_-]{43}$/);assert.equal(issued.password.label,'Taylor');
  const login=await signIn(issued.value);assert.equal(login.response.status,303);const guest=login.Cookie;
  assert.deepEqual(JSON.parse((await request('/api/access/session',{headers:{Cookie:guest}})).body),{role:'guest',canManageAccess:false,label:'Taylor'});
  assert.equal((await request('/api/channels',{headers:{Cookie:guest}})).status,200);assert.equal(calls.channels,1);
  for(const Cookie of [viewer,guest,signedCookie(),signedCookie({role:'owner'})]) {
    for(const action of [{},{method:'POST',body:'{}',headers:{Origin:origin,'Content-Type':'application/json'}},{...revoke(issued.password.id),headers:{Origin:origin}}]) {
      assert.equal((await request(action.route||'/api/access/passwords',{...action,headers:{Cookie,...action.headers}})).status,401);
    }
  }
  const listed=await request('/api/access/passwords',{headers:adminHeaders()});assert.equal(listed.status,200);
  const body=JSON.parse(listed.body);assert.equal(body.passwords.length,1);assert.notEqual(body.passwords[0].lastUsedAt,null);
  for(const secret of [issued.value,'"hash"','"salt"',viewerPassword,sessionSecret,adminToken])assert.ok(!listed.body.includes(secret));
  assert.ok(!fs.readFileSync(file,'utf8').includes(issued.value));
});

test('service revocation blocks existing guest cookies immediately and survives restart without changing viewers',async t=>{
  const file=makeFile(t);const first=await fixture(t,{accessPasswordsFile:file});const viewer=(await first.signIn()).Cookie;
  const issued=JSON.parse((await first.request('/api/access/passwords',json())).body);const guest=(await first.signIn(issued.value)).Cookie;
  const second=await fixture(t,{accessPasswordsFile:file});
  assert.equal((await second.request('/api/version',{headers:{Cookie:guest}})).status,200);
  const action=revoke(issued.password.id);const revoked=await first.request(action.route,action);
  assert.equal(revoked.status,200);assert.notEqual(JSON.parse(revoked.body).password.revokedAt,null);
  for(const player of [first,second]) {
    for(const route of ['/api/version','/api/access/session','/api/channels','/media/'+'a'.repeat(32)])assert.equal((await player.request(route,{headers:{Cookie:guest}})).status,401,route);
    assert.equal((await player.signIn(issued.value)).response.status,401);assert.equal(player.calls.media,0);
    assert.equal((await player.request('/api/version',{headers:{Cookie:viewer}})).status,200);
  }
  const repeat=await first.request(action.route,action);assert.equal(repeat.status,200);
  assert.equal(JSON.parse(repeat.body).password.revokedAt,JSON.parse(revoked.body).password.revokedAt);
});

test('legacy and fresh master-password sessions are viewers; unreleased owner claims are rejected',async t=>{
  const {request,signIn}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  for(const Cookie of [signedCookie(),(await signIn()).Cookie]) {
    assert.equal((await request('/api/version',{headers:{Cookie}})).status,200);
    assert.deepEqual(JSON.parse((await request('/api/access/session',{headers:{Cookie}})).body),{role:'viewer',canManageAccess:false});
    assert.equal((await request('/api/access/passwords',{headers:{Cookie}})).status,401);
  }
  const Cookie=signedCookie({role:'owner'});
  assert.equal((await request('/api/version',{headers:{Cookie}})).status,401);
  assert.equal((await request('/api/access/passwords',{headers:{Cookie}})).status,401);
});

test('missing management token or storage disables management without preventing viewer or existing guest access',async t=>{
  const file=makeFile(t);const issued=createAccessPasswords({file}).create('Existing');
  const disabled=await fixture(t,{accessPasswordsFile:file,accessAdminToken:''});
  for(const value of [viewerPassword,issued.value]) {
    const Cookie=(await disabled.signIn(value)).Cookie;
    assert.equal((await disabled.request('/api/version',{headers:{Cookie}})).status,200);
    assert.equal(JSON.parse((await disabled.request('/api/access/session',{headers:{Cookie}})).body).canManageAccess,false);
  }
  assert.equal((await disabled.request('/api/access/passwords',{headers:adminHeaders()})).status,503);
  const noStore=await fixture(t,{accessPasswordsFile:''});
  assert.equal((await noStore.signIn()).response.status,303);
  assert.equal((await noStore.request('/api/access/passwords',json())).status,503);
});

test('the bearer capability is accepted only on management routes and never substitutes for viewing login',async t=>{
  const {request,signIn,calls}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  for(const route of ['/api/version','/api/access/session','/api/channels','/media/'+'a'.repeat(32)])assert.equal((await request(route,{headers:adminHeaders()})).status,401,route);
  assert.equal(calls.media,0);assert.equal(calls.channels,0);
  assert.equal((await signIn(adminToken)).response.status,401,'the admin token is not a viewer password');
  assert.equal((await request('/api/access/passwords',{headers:{'Remote-User':'owner','X-Forwarded-User':'owner','X-Access-Role':'owner'}})).status,401);
  assert.equal((await request('/api/access/passwords',{headers:adminHeaders()})).status,200,'service requires no browser cookie');
});

test('management requires one exact independent bearer token and cannot use viewer passwords or cookies',async t=>{
  const {request}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  for(const Authorization of ['',adminToken,'Basic '+adminToken,'bearer '+adminToken,'Bearer '+viewerPassword,'Bearer '+'x'.repeat(64),'Bearer '+adminToken+' extra',['Bearer '+adminToken,'Bearer '+adminToken]]) {
    assert.equal((await request('/api/access/passwords',{headers:{Authorization}})).status,401);
  }
  assert.equal((await request('/api/access/passwords',{headers:adminHeaders({Host:'attacker.example'})})).status,403);
  assert.equal((await request('/api/access/passwords',{headers:adminHeaders({'X-Forwarded-Host':'attacker.example'})})).status,200,'canonical Host is authoritative');
});

test('service mutations require configured origin and retain cross-site and query guards',async t=>{
  const {request}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  for(const Origin of [undefined,'null','https://attacker.example','https://www.charliflix.example']) {
    const headers={...json().headers};if(Origin===undefined)delete headers.Origin;else headers.Origin=Origin;
    assert.equal((await request('/api/access/passwords',{...json(),headers})).status,403);
    assert.equal((await request('/api/access/passwords/'+'a'.repeat(24),{method:'DELETE',headers:adminHeaders(Origin?{Origin}:{})})).status,403);
  }
  for(const site of ['same-site','cross-site'])assert.equal((await request('/api/access/passwords',json('Friend',{'Sec-Fetch-Site':site}))).status,403);
  for(const route of ['/api/access/passwords?label=Name','/api/access/session?anything=1'])assert.equal((await request(route,{headers:adminHeaders()})).status,400);
  assert.deepEqual(JSON.parse((await request('/api/access/passwords',{headers:adminHeaders()})).body),{passwords:[]});
});

test('management strictly bounds JSON, names, methods, identifiers and request bodies',async t=>{
  const {request,signIn}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  for(const body of ['{}','[]','null','{','{"label":"Name","value":"chosen"}','{"label":null}','{"label":true}','{"label":""}','{"label":"'+'a'.repeat(81)+'"}'])assert.equal((await request('/api/access/passwords',{...json(),body})).status,400,body);
  assert.equal((await request('/api/access/passwords',{...json(),body:'x'.repeat(4097)})).status,413);
  assert.equal((await request('/api/access/passwords',json('Name',{'Content-Type':'text/plain'}))).status,415);
  for(const route of ['/api/access/passwords/master','/api/access/passwords/'+'a'.repeat(25),'/api/access/passwords/%2Fetc'])assert.equal((await request(route,{method:'DELETE',headers:adminHeaders({Origin:origin})})).status,404,route);
  assert.equal((await request('/api/access/passwords/../other',{method:'DELETE',headers:adminHeaders({Origin:origin,Cookie:(await signIn()).Cookie})})).status,405);
  assert.equal((await request('/api/access/passwords',{method:'PUT',headers:adminHeaders({Origin:origin})})).status,405);
  assert.equal((await request('/api/access/session',{method:'POST',headers:{Cookie:(await signIn()).Cookie,Origin:origin}})).status,405);
  assert.equal((await request('/api/access/passwords/'+'a'.repeat(24),{method:'DELETE',headers:adminHeaders({Origin:origin,'Content-Length':'2'}),body:'{}'})).status,400);
});

test('forged or inappropriate session claims cannot acquire viewing or management access',async t=>{
  const {request,signIn}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  const created=JSON.parse((await request('/api/access/passwords',json())).body);const guest=(await signIn(created.value)).Cookie;
  const [name,token]=guest.split('=');const [payload,signature]=token.split('.');const data=JSON.parse(Buffer.from(payload,'base64url'));
  data.role='viewer';delete data.passwordId;
  const forged=name+'='+Buffer.from(JSON.stringify(data)).toString('base64url')+'.'+signature;
  assert.equal((await request('/api/version',{headers:{Cookie:forged}})).status,401);
  assert.equal((await request('/api/access/passwords',{headers:{Cookie:forged}})).status,401);
  for(const extra of [{role:'superadmin'},{role:'owner'},{role:'viewer',passwordId:created.password.id},{role:'guest'},{role:'guest',passwordId:'a'.repeat(24)}])assert.equal((await request('/api/version',{headers:{Cookie:signedCookie(extra)}})).status,401);
});

test('corrupt or missing storage fails guests closed without resetting records or elevating viewers',async t=>{
  const file=makeFile(t);const {request,signIn}=await fixture(t,{accessPasswordsFile:file});const viewer=(await signIn()).Cookie;
  const created=JSON.parse((await request('/api/access/passwords',json())).body);const guest=(await signIn(created.value)).Cookie;
  fs.writeFileSync(file,'corrupt');
  assert.equal((await request('/api/version',{headers:{Cookie:guest}})).status,401);
  assert.equal((await request('/api/version',{headers:{Cookie:viewer}})).status,200);
  assert.equal((await request('/api/access/passwords',{headers:adminHeaders()})).status,503);
  assert.equal((await signIn(created.value)).response.status,503);assert.equal(fs.readFileSync(file,'utf8'),'corrupt');
  fs.unlinkSync(file);
  assert.equal((await request('/api/version',{headers:{Cookie:guest}})).status,401);
  assert.equal((await request('/api/access/passwords',json())).status,503);assert.equal(fs.existsSync(file),false);
});

test('management capability can rotate independently while viewer and guest sessions remain valid',async t=>{
  const file=makeFile(t);const first=await fixture(t,{accessPasswordsFile:file});const viewer=(await first.signIn()).Cookie;
  const created=JSON.parse((await first.request('/api/access/passwords',json())).body);const guest=(await first.signIn(created.value)).Cookie;
  const nextToken=adminToken+'-rotated';const second=await fixture(t,{accessPasswordsFile:file,accessAdminToken:nextToken});
  assert.equal((await second.request('/api/access/passwords',{headers:adminHeaders()})).status,401);
  assert.equal((await second.request('/api/access/passwords',{headers:{Authorization:'Bearer '+nextToken}})).status,200);
  for(const Cookie of [viewer,guest])assert.equal((await second.request('/api/version',{headers:{Cookie}})).status,200);
});

test('service writes are rate limited and configured management tokens are validated',async t=>{
  const {request}=await fixture(t,{accessPasswordsFile:makeFile(t)});
  for(let i=0;i<20;i++)assert.equal((await request('/api/access/passwords',json(''))).status,400);
  const blocked=await request('/api/access/passwords',json('Too fast'));assert.equal(blocked.status,429);assert.equal(blocked.headers['retry-after'],'60');
  assert.deepEqual(JSON.parse((await request('/api/access/passwords',{headers:adminHeaders()})).body),{passwords:[]});
  for(const accessAdminToken of ['short','a'.repeat(513),'x'.repeat(32)+'\n',12])assert.throws(()=>createServer({publicOrigin:origin,accessPassword:viewerPassword,sessionSecret,accessAdminToken}),/CHANNEL_ROOM_ACCESS_ADMIN_TOKEN/);
});
