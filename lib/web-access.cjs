'use strict';

const crypto = require('node:crypto');
const { createAccessPasswords, AccessPasswordsError } = require('./access-passwords.cjs');
const { createProfiles, ProfilesError } = require('./profiles.cjs');

const SESSION_COOKIE = '__Host-charliflix-session';
const CSRF_COOKIE = '__Host-charliflix-csrf';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;

class WebAccessError extends Error {
  constructor(message, code, status) { super(message); this.code = code; this.status = status; }
}

function fail(message, code, status = 403) { throw new WebAccessError(message, code, status); }
function equal(a, b) {
  const left = Buffer.from(a || '');
  const right = Buffer.from(b || '');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function cookies(request) {
  const result = new Map();
  for (const item of (request.headers.cookie || '').split(';')) {
    const separator = item.indexOf('=');
    if (separator > 0) {
      const name = item.slice(0, separator).trim();
      if (result.has(name)) result.set(name, '');
      else result.set(name, item.slice(separator + 1).trim());
    }
  }
  return result;
}
function cookie(name, value, maxAge, sameSite = 'Strict') {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}`;
}
function readForm(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) { request.resume(); reject(error); } else resolve(value);
    };
    if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers['content-type'] || '')) {
      return finish(new WebAccessError('Use the sign-in form to continue.', 'INVALID_FORM', 415));
    }
    request.on('data', chunk => {
      if (settled) return;
      length += chunk.length;
      if (length > 4096) return finish(new WebAccessError('The sign-in request is too large.', 'INVALID_FORM', 413));
      chunks.push(chunk);
    });
    request.once('end', () => finish(null, new URLSearchParams(Buffer.concat(chunks).toString('utf8'))));
    request.once('error', () => finish(new WebAccessError('The sign-in request was interrupted.', 'INVALID_FORM', 400)));
    request.once('aborted', () => finish(new WebAccessError('The sign-in request was interrupted.', 'INVALID_FORM', 400)));
  });
}

function readAccessJson(request) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let length = 0;
    const chunks = [];
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) { request.resume(); reject(error); } else resolve(value);
    };
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] || '')) {
      return finish(new WebAccessError('Use the access password form to continue.', 'INVALID_ACCESS_FORM', 415));
    }
    request.on('data', chunk => {
      if (settled) return;
      length += chunk.length;
      if (length > 4096) return finish(new WebAccessError('The access password request is too large.', 'INVALID_ACCESS_FORM', 413));
      chunks.push(chunk);
    });
    request.once('end', () => {
      if (settled) return;
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || Array.isArray(value) || typeof value !== 'object' || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'label')) throw new Error();
        finish(null, value);
      } catch { finish(new WebAccessError('Enter a name for the access password.', 'INVALID_ACCESS_FORM', 400)); }
    });
    request.once('error', () => finish(new WebAccessError('The access password request was interrupted.', 'INVALID_ACCESS_FORM', 400)));
    request.once('aborted', () => finish(new WebAccessError('The access password request was interrupted.', 'INVALID_ACCESS_FORM', 400)));
  });
}

function readProfileJson(request, maximum=2*1024*1024) {
  return new Promise((resolve,reject) => {
    let settled=false,length=0;const chunks=[];
    const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);if(error){request.resume();reject(error);}else resolve(value);};
    const timer=setTimeout(()=>finish(new WebAccessError('The profile request timed out. Try again.','INVALID_PROFILE_SYNC',408)),10000);
    if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type']||''))return finish(new WebAccessError('Use the profile controls to continue.','INVALID_PROFILE_SYNC',415));
    const advertised=request.headers['content-length'];
    if(advertised!==undefined&&(!/^\d+$/.test(advertised)||Number(advertised)>maximum))return finish(new WebAccessError('The profile request is too large.','PROFILE_REQUEST_LIMIT',413));
    request.on('data',chunk=>{if(settled)return;length+=chunk.length;if(length>maximum)return finish(new WebAccessError('The profile request is too large.','PROFILE_REQUEST_LIMIT',413));chunks.push(chunk);});
    request.once('end',()=>{if(settled)return;try{const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!data||typeof data!=='object'||Array.isArray(data))throw new Error();finish(null,data);}catch{finish(new WebAccessError('Check the profile request and try again.','INVALID_PROFILE_SYNC',400));}});
    request.once('error',()=>finish(new WebAccessError('The profile request was interrupted.','INVALID_PROFILE_SYNC',400)));
    request.once('aborted',()=>finish(new WebAccessError('The profile request was interrupted.','INVALID_PROFILE_SYNC',400)));
  });
}

function createWebAccess(options = {}) {
  const publicOrigin = options.publicOrigin ?? process.env.CHANNEL_ROOM_PUBLIC_ORIGIN;
  if (!publicOrigin) return null;
  let configured;
  try { configured = new URL(publicOrigin); } catch { throw new Error('CHANNEL_ROOM_PUBLIC_ORIGIN must be a complete HTTPS origin.'); }
  if (configured.protocol !== 'https:' || configured.username || configured.password || configured.pathname !== '/' || configured.search || configured.hash || configured.origin !== publicOrigin.replace(/\/$/, '')) {
    throw new Error('CHANNEL_ROOM_PUBLIC_ORIGIN must be a complete HTTPS origin without a path, credentials or parameters.');
  }
  const password = options.accessPassword ?? process.env.CHANNEL_ROOM_ACCESS_PASSWORD;
  const secret = options.sessionSecret ?? process.env.CHANNEL_ROOM_SESSION_SECRET;
  if (typeof password !== 'string' || password.length < 16 || password.length > 256) throw new Error('Hosted mode requires CHANNEL_ROOM_ACCESS_PASSWORD between 16 and 256 characters.');
  if (typeof secret !== 'string' || secret.length < 32 || secret.length > 1024) throw new Error('Hosted mode requires CHANNEL_ROOM_SESSION_SECRET of at least 32 characters.');
  const salt = crypto.randomBytes(16);
  const passwordHash = crypto.scryptSync(password, salt, 32);
  const now = options.now || Date.now;
  const storeFile = options.accessPasswordsFile ?? process.env.CHANNEL_ROOM_ACCESS_PASSWORDS_FILE;
  const profilesDirectory = options.profilesDirectory ?? process.env.CHANNEL_ROOM_PROFILES_DIR;
  if(profilesDirectory&&!storeFile)throw new Error('Personal profiles require configured access password storage.');
  const profiles = profilesDirectory ? createProfiles({ directory:profilesDirectory, now }) : null;
  const accessPasswords = storeFile ? createAccessPasswords({ file: storeFile, now, profiles }) : null;
  const adminToken = options.accessAdminToken ?? process.env.CHANNEL_ROOM_ACCESS_ADMIN_TOKEN;
  if (adminToken && (typeof adminToken !== 'string' || !/^[A-Za-z0-9._~-]{32,512}$/.test(adminToken))) {
    throw new Error('CHANNEL_ROOM_ACCESS_ADMIN_TOKEN must contain between 32 and 512 token characters.');
  }
  const adminTokenHash = adminToken ? crypto.createHash('sha256').update(adminToken).digest() : null;
  const limits = { globalPerMinute: 3000, sessionPerMinute: 600, loginPerMinute: 10, globalLoginPerMinute: 30, inFlight: 48, mediaInFlight: 24, ...options.webLimits };
  const counters = new Map();
  const leases = new WeakMap();
  let active = 0;
  let activeMedia = 0;
  let profileRequests = 0;
  let lastCleanup = 0;

  function consume(key, limit) {
    const time = now();
    if (time - lastCleanup > 60_000) {
      for (const [id, counter] of counters) if (counter.until <= time) counters.delete(id);
      lastCleanup = time;
    }
    let counter = counters.get(key);
    if (!counter || counter.until <= time) {
      if (counters.size >= 5000) fail('The player is busy. Try again shortly.', 'RATE_LIMITED', 429);
      counter = { count: 0, until: time + 60_000 };
      counters.set(key, counter);
    }
    if (++counter.count > limit) fail('Too many requests. Try again in a minute.', 'RATE_LIMITED', 429);
  }
  function sign(value) { return crypto.createHmac('sha256', secret).update(value).digest('base64url'); }
  function session(identity) {
    const payload = Buffer.from(JSON.stringify({ expires: now() + SESSION_TTL, nonce: crypto.randomBytes(16).toString('base64url'), role: identity.role, ...(identity.passwordId ? { passwordId: identity.passwordId } : {}) })).toString('base64url');
    return `${payload}.${sign(payload)}`;
  }
  function authenticated(request) {
    const token = cookies(request).get(SESSION_COOKIE);
    if (!token || token.length > 512 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const [payload, signature] = token.split('.');
    if (!equal(signature, sign(payload))) return null;
    try {
      const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!Number.isSafeInteger(value.expires) || value.expires <= now() || value.expires > now() + SESSION_TTL || typeof value.nonce !== 'string') return null;
      const id = crypto.createHash('sha256').update(token).digest('hex');
      if (value.role === 'viewer' && value.passwordId === undefined) return { id, role: 'viewer' };
      if (value.role === 'guest' && accessPasswords && typeof value.passwordId === 'string') {
        const record = accessPasswords.active(value.passwordId);
        return record ? { id, role: 'guest', label: record.label, passwordId: record.id, ...(record.profileId?{profileId:record.profileId}:{}) } : null;
      }
      // The shared viewing password and its legacy sessions never grant admin
      // privileges. Management is a separate server-to-server capability.
      if (value.role === undefined && value.passwordId === undefined) return { id, role: 'viewer' };
      return null;
    } catch { return null; }
  }
  function loginPage(request, response, finish, incorrect = false) {
    const token = crypto.randomBytes(32).toString('hex');
    const nonce = crypto.randomBytes(16).toString('base64');
    response.setHeader('Set-Cookie', cookie(CSRF_COOKIE, token, 600));
    // Native form POSTs serialize Origin as null under no-referrer. Preserve
    // their same-origin identity without sending referrers to other websites.
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
    return finish(incorrect ? 401 : 200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Charliflix</title><style nonce="${nonce}">*{box-sizing:border-box}body{margin:0;background:#0b1014;color:#eef5f7;font:16px system-ui,sans-serif;min-height:100svh;display:grid;place-items:center;padding:24px}main{width:min(100%,360px)}h1{font-size:28px;margin:0 0 12px}p{color:#b7c6ce;line-height:1.5}label{display:block;margin:24px 0 8px}input,button{font:inherit;border-radius:8px;width:100%;padding:14px;border:1px solid #526268}input{background:#121d23;color:#fff}button{margin-top:16px;background:#a7e9cb;color:#0b1712;font-weight:650;cursor:pointer}.error{color:#ffb5a6}</style></head><body><main><h1>charliflix</h1><p>Enter your access password to watch.</p>${incorrect ? '<p class="error" role="alert">That password did not match. Try again.</p>' : ''}<form method="post" action="/auth/login"><input type="hidden" name="csrf" value="${token}"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required autofocus><button type="submit">Sign in</button></form></main></body></html>`, 'text/html; charset=utf-8');
  }
  function verifyCsrf(request, form) {
    if (request.headers.origin !== configured.origin) fail('Refresh the sign-in page and try again.', 'INVALID_ORIGIN');
    const submitted = form.getAll('csrf');
    const expected = cookies(request).get(CSRF_COOKIE);
    if (submitted.length !== 1 || !/^[a-f0-9]{64}$/.test(expected || '') || !equal(submitted[0], expected)) fail('Refresh the sign-in page and try again.', 'INVALID_CSRF');
  }
  function storeCall(callback) {
    try { return callback(); }
    catch (error) {
      if (error instanceof AccessPasswordsError || error instanceof ProfilesError) throw new WebAccessError(error.message, error.code, error.status);
      throw error;
    }
  }
  async function handleAccessManagement(request, response, url, finish, address) {
    const profileManagement=url.pathname==='/api/access/profiles'||url.pathname.startsWith('/api/access/profiles/');
    const overviewManagement=url.pathname==='/api/access/overview'||url.pathname.startsWith('/api/access/overview/');
    if (!profileManagement && !overviewManagement && url.pathname !== '/api/access/passwords' && !url.pathname.startsWith('/api/access/passwords/')) return false;
    if(typeof request.url!=='string'||request.url.split('?')[0]!==url.pathname)fail('Invalid management address.','INVALID_REQUEST',400);
    if (!adminTokenHash) fail('Access management is not configured.', 'ACCESS_MANAGEMENT_DISABLED', 503);
    const authorization = request.headers.authorization;
    const authorizationCount = (request.rawHeaders || []).filter((value,index) => index % 2 === 0 && value.toLowerCase() === 'authorization').length;
    const supplied = authorizationCount === 1 && typeof authorization === 'string' && authorization.match(/^Bearer ([A-Za-z0-9._~-]{32,512})$/);
    // Hash to equal-length inputs before the constant-time comparison. Cookies,
    // viewer passwords and asserted identity headers confer no management role.
    const candidate = crypto.createHash('sha256').update(supplied ? supplied[1] : '').digest();
    if (!crypto.timingSafeEqual(candidate, adminTokenHash) || !supplied) {
      consume(`access-admin-failures:${address}`, 30);
      fail('Access management requires the private management service.', 'ACCESS_ADMIN_REQUIRED', 401);
    }
    if (!accessPasswords) fail('Access password storage is not configured.', 'ACCESS_PASSWORDS_DISABLED', 503);
    if (url.search) fail('Unexpected request parameters.', 'INVALID_REQUEST', 400);
    if(overviewManagement){
      if(!profiles)fail('Personal profile storage is not configured.','PROFILES_DISABLED',503);
      if(url.pathname!=='/api/access/overview')fail('That overview operation does not exist.','PROFILE_NOT_FOUND',404);
      if(request.method!=='GET'){response.setHeader('Allow','GET');fail('Loading combined statistics requires GET.','METHOD_NOT_ALLOWED',405);}
      if(request.headers['transfer-encoding']||request.headers['content-length']&&request.headers['content-length']!=='0')fail('Unexpected request body.','INVALID_REQUEST',400);
      consume('access-admin-read',120);finish(200,JSON.stringify(storeCall(()=>profiles.overview(accessPasswords.list()))));return true;
    }
    if(profileManagement){
      if(!profiles)fail('Personal profile storage is not configured.','PROFILES_DISABLED',503);
      if(url.pathname==='/api/access/profiles'&&request.method==='GET'){
        consume('access-admin-read',120);
        finish(200,JSON.stringify({profiles:storeCall(()=>profiles.list(accessPasswords.list()))}));return true;
      }
      const route=url.pathname.match(/^\/api\/access\/profiles\/([a-f0-9]{24})\/(stats|password)$/);
      if(!route)fail('That profile operation does not exist.','PROFILE_NOT_FOUND',404);
      if(route[2]==='stats'&&request.method==='GET'){
        consume('access-admin-read',120);finish(200,JSON.stringify(storeCall(()=>profiles.stats(route[1]))));return true;
      }
      if(route[2]==='password'&&request.method==='POST'){
        if(request.headers.origin!==configured.origin)fail('Manage access through the private management service.','INVALID_ORIGIN');
        consume('access-admin-write',20);const input=await readProfileJson(request,4096);
        if(Object.keys(input).length)fail('Unexpected replacement-password fields.','INVALID_PROFILE_SYNC',400);
        finish(201,JSON.stringify(storeCall(()=>accessPasswords.replace(route[1]))));return true;
      }
      response.setHeader('Allow',route[2]==='stats'?'GET':'POST');fail('That profile method is not supported.','METHOD_NOT_ALLOWED',405);
    }
    if (url.pathname === '/api/access/passwords' && request.method === 'GET') {
      consume('access-admin-read', 120);
      finish(200, JSON.stringify({ passwords: storeCall(() => accessPasswords.list()) }));
      return true;
    }
    const revoke = url.pathname.match(/^\/api\/access\/passwords\/([a-f0-9]{24})$/);
    if (url.pathname === '/api/access/passwords' && request.method === 'POST' || revoke && request.method === 'DELETE') {
      if (request.headers.origin !== configured.origin) fail('Manage access through the private management service.', 'INVALID_ORIGIN');
      consume('access-admin-write', 20);
      if (revoke) {
        if (request.headers['transfer-encoding'] || request.headers['content-length'] && request.headers['content-length'] !== '0') fail('Unexpected request body.', 'INVALID_ACCESS_FORM', 400);
        finish(200, JSON.stringify({ password: storeCall(() => accessPasswords.revoke(revoke[1])) }));
      } else {
        const form = await readAccessJson(request);
        finish(201, JSON.stringify(storeCall(() => accessPasswords.create(form.label))));
      }
      return true;
    }
    if (url.pathname !== '/api/access/passwords' && !revoke) fail('That access password does not exist.', 'ACCESS_PASSWORD_NOT_FOUND', 404);
    response.setHeader('Allow', revoke ? 'DELETE' : 'GET, POST');
    fail('That access password method is not supported.', 'METHOD_NOT_ALLOWED', 405);
  }

  return {
    origin: configured.origin,
    authority(request) {
      let authority;
      const host = request.headers.host || '';
      if (!/^[A-Za-z0-9.:[\]-]+$/.test(host)) fail('Invalid request host.', 'INVALID_HOST');
      try { authority = new URL(`https://${host}`); } catch { fail('Invalid request host.', 'INVALID_HOST'); }
      if (authority.origin !== configured.origin) fail('This server only accepts its configured public host.', 'INVALID_HOST');
      return authority;
    },
    async handle(request, response, url, finish) {
      response.setHeader('Strict-Transport-Security', 'max-age=31536000');
      if (url.pathname === '/api/health' && (request.method === 'GET' || request.method === 'HEAD')) {
        finish(200, JSON.stringify({ application: 'charliflix', status: 'ok' }));
        return true;
      }
      consume('global', limits.globalPerMinute);
      const address = request.socket.remoteAddress || 'unknown';
      if (url.pathname === '/auth/login') {
        if (request.method === 'GET' || request.method === 'HEAD') {
          consume(`login-page:${address}`, 100);
          loginPage(request, response, finish);
          return true;
        }
        if (request.method === 'POST') {
          consume('login-global', limits.globalLoginPerMinute);
          consume(`login:${address}`, limits.loginPerMinute);
          const form = await readForm(request);
          verifyCsrf(request, form);
          const values = form.getAll('password');
          const value = values.length === 1 && values[0].length <= 256 ? values[0] : '';
          const candidate = crypto.scryptSync(value, salt, 32);
          let identity = crypto.timingSafeEqual(candidate, passwordHash) ? { role: 'viewer' } : null;
          if (!identity && accessPasswords) {
            const record = storeCall(() => accessPasswords.authenticate(value));
            if (record) identity = { role: 'guest', passwordId: record.id };
          }
          if (!identity) {
            loginPage(request, response, finish, true);
            return true;
          }
          response.setHeader('Set-Cookie', [cookie(SESSION_COOKIE, session(identity), SESSION_TTL / 1000, 'Lax'), cookie(CSRF_COOKIE, '', 0)]);
          response.setHeader('Location', '/');
          finish(303, '');
          return true;
        }
        response.setHeader('Allow', 'GET, HEAD, POST');
        fail('That sign-in method is not supported.', 'METHOD_NOT_ALLOWED', 405);
      }
      if (await handleAccessManagement(request, response, url, finish, address)) return true;
      const identity = authenticated(request);
      const sessionId = identity?.id;
      if (url.pathname === '/auth/logout') {
        if (request.method !== 'POST') {
          response.setHeader('Allow', 'POST');
          fail('Signing out requires a POST request.', 'METHOD_NOT_ALLOWED', 405);
        }
        if (request.headers.origin !== configured.origin) fail('Sign out from the player page.', 'INVALID_ORIGIN');
        response.setHeader('Set-Cookie', [cookie(SESSION_COOKIE, '', 0, 'Lax'), cookie(CSRF_COOKIE, '', 0)]);
        if (!sessionId) fail('You are already signed out.', 'SIGN_IN_REQUIRED', 401);
        response.setHeader('Location', '/auth/login');
        finish(303, '');
        return true;
      }
      if (!sessionId) {
        consume(`anonymous:${address}`, 100);
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/')) fail('Sign in to continue watching.', 'SIGN_IN_REQUIRED', 401);
        response.setHeader('Location', '/auth/login');
        finish(303, '');
        return true;
      }
      consume(`session:${sessionId}`, limits.sessionPerMinute);
      if (url.pathname === '/api/access/session') {
        if (request.method !== 'GET') { response.setHeader('Allow', 'GET'); fail('Loading access information requires GET.', 'METHOD_NOT_ALLOWED', 405); }
        finish(200, JSON.stringify({ role: identity.role, canManageAccess: false, ...(identity.label ? { label: identity.label } : {}) }));
        return true;
      }
      if(url.pathname==='/api/profile'||url.pathname==='/api/profile/sync'||url.pathname==='/api/profile/import'){
        if(url.search)fail('Unexpected request parameters.','INVALID_REQUEST',400);
        const enabled=identity.role==='guest'&&Boolean(profiles&&identity.profileId);
        if(url.pathname==='/api/profile'&&request.method==='GET'){
          finish(200,JSON.stringify(enabled?storeCall(()=>profiles.get(identity.profileId)):{enabled:false}));return true;
        }
        if((url.pathname==='/api/profile/sync'||url.pathname==='/api/profile/import')&&request.method==='POST'){
          if(!enabled)fail('Use a personal access password to save a profile.','PERSONAL_PROFILE_REQUIRED',403);
          if(request.headers.origin!==configured.origin)fail('Save profile data from the player page.','INVALID_ORIGIN');
          consume(`profile-sync:${sessionId}`,60);
          if(profileRequests>=8)fail('Profile synchronization is busy. Try again shortly.','SERVER_BUSY',503);
          profileRequests++;
          try{
            const importing=url.pathname==='/api/profile/import';
            const input=await readProfileJson(request,importing?5*1024*1024:2*1024*1024);
            // A credential can be revoked while a slow request is uploading.
            // Recheck it at the commit boundary before accepting saved changes.
            const currentIdentity=authenticated(request);
            if(!currentIdentity||currentIdentity.passwordId!==identity.passwordId||currentIdentity.profileId!==identity.profileId)fail('Sign in to save your profile.','SIGN_IN_REQUIRED',401);
            const imports=Array.isArray(input.operations)&&input.operations.filter(operation=>operation?.type==='profile.import').length;
            if(importing?imports!==1||input.operations.length!==1:imports)fail('Use the matching profile synchronization operation.','INVALID_PROFILE_SYNC',400);
            finish(200,JSON.stringify(storeCall(()=>profiles.sync(identity.profileId,input))));
          }finally{profileRequests--;}
          return true;
        }
        response.setHeader('Allow',url.pathname==='/api/profile'?'GET':'POST');fail('That profile method is not supported.','METHOD_NOT_ALLOWED',405);
      }
      const media = url.pathname.startsWith('/media/') || /\/playlist\.m3u8$/.test(url.pathname);
      if (active >= limits.inFlight || (media && activeMedia >= limits.mediaInFlight)) {
        response.setHeader('Retry-After', '2');
        fail('The player is busy. Try the feed again shortly.', 'SERVER_BUSY', 503);
      }
      active++;
      if (media) activeMedia++;
      let released = false;
      let responseEnded = false;
      let handlerCompleted = false;
      const release = () => {
        if (released || !responseEnded || !handlerCompleted) return;
        released = true;
        active--;
        if (media) activeMedia--;
        leases.delete(request);
      };
      const ended = () => { responseEnded = true; release(); };
      leases.set(request, () => { handlerCompleted = true; release(); });
      response.once('finish', ended);
      response.once('close', ended);
      return false;
    },
    completed(request) { leases.get(request)?.(); },
  };
}

module.exports = { createWebAccess, WebAccessError };
