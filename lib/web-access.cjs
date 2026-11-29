'use strict';

const crypto = require('node:crypto');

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
  const limits = { globalPerMinute: 3000, sessionPerMinute: 600, loginPerMinute: 10, globalLoginPerMinute: 30, inFlight: 48, mediaInFlight: 24, ...options.webLimits };
  const counters = new Map();
  const leases = new WeakMap();
  let active = 0;
  let activeMedia = 0;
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
  function session() {
    const payload = Buffer.from(JSON.stringify({ expires: now() + SESSION_TTL, nonce: crypto.randomBytes(16).toString('base64url') })).toString('base64url');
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
      return crypto.createHash('sha256').update(token).digest('hex');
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
    return finish(incorrect ? 401 : 200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Charliflix</title><style nonce="${nonce}">*{box-sizing:border-box}body{margin:0;background:#0b1014;color:#eef5f7;font:16px system-ui,sans-serif;min-height:100svh;display:grid;place-items:center;padding:24px}main{width:min(100%,360px)}h1{font-size:28px;margin:0 0 12px}p{color:#b7c6ce;line-height:1.5}label{display:block;margin:24px 0 8px}input,button{font:inherit;border-radius:8px;width:100%;padding:14px;border:1px solid #526268}input{background:#121d23;color:#fff}button{margin-top:16px;background:#a7e9cb;color:#0b1712;font-weight:650;cursor:pointer}.error{color:#ffb5a6}</style></head><body><main><h1>charliflix</h1><p>Enter the shared password to watch.</p>${incorrect ? '<p class="error" role="alert">That password did not match. Try again.</p>' : ''}<form method="post" action="/auth/login"><input type="hidden" name="csrf" value="${token}"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required autofocus><button type="submit">Sign in</button></form></main></body></html>`, 'text/html; charset=utf-8');
  }
  function verifyCsrf(request, form) {
    if (request.headers.origin !== configured.origin) fail('Refresh the sign-in page and try again.', 'INVALID_ORIGIN');
    const submitted = form.getAll('csrf');
    const expected = cookies(request).get(CSRF_COOKIE);
    if (submitted.length !== 1 || !/^[a-f0-9]{64}$/.test(expected || '') || !equal(submitted[0], expected)) fail('Refresh the sign-in page and try again.', 'INVALID_CSRF');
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
          if (!crypto.timingSafeEqual(candidate, passwordHash)) {
            loginPage(request, response, finish, true);
            return true;
          }
          response.setHeader('Set-Cookie', [cookie(SESSION_COOKIE, session(), SESSION_TTL / 1000, 'Lax'), cookie(CSRF_COOKIE, '', 0)]);
          response.setHeader('Location', '/');
          finish(303, '');
          return true;
        }
        response.setHeader('Allow', 'GET, HEAD, POST');
        fail('That sign-in method is not supported.', 'METHOD_NOT_ALLOWED', 405);
      }
      const sessionId = authenticated(request);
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
