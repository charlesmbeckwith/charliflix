'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createServer } = require('../server.cjs');

const origin = 'https://charliflix.example';
const password = 'fixture-password-strong-enough';
const secret = 'fixture-session-secret-at-least-thirty-two-characters';
const fixtureOptions = { publicOrigin: origin, accessPassword: password, sessionSecret: secret };

async function fixture(t, options = {}) {
  const calls = { channels: 0, media: 0, updates: 0 };
  const server = createServer({ ...fixtureOptions,
    provider: { listChannels() { calls.channels++; return [{ id: '339', name: 'Example' }]; }, async getMedia() { calls.media++; return { body: Buffer.from('video'), contentType: 'video/mp2t' }; } },
    updates: { async check() { calls.updates++; return { status: 'available' }; } }, guide: {}, ...options,
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const request = (url = '/', { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const incoming = http.request({ hostname: '127.0.0.1', port: server.address().port, path: url, method, headers: { Host: 'charliflix.example', ...headers } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    incoming.on('error', reject);
    incoming.end(body);
  });
  return { request, calls, server };
}

function form(page, value = password) {
  const csrf = page.body.match(/name="csrf" value="([a-f0-9]{64})"/)[1];
  return {
    method: 'POST',
    headers: { Origin: origin, Cookie: page.headers['set-cookie'][0].split(';')[0], 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf, password: value }).toString(),
  };
}
async function signIn(request) {
  const result = await request('/auth/login', form(await request('/auth/login')));
  assert.equal(result.status, 303);
  return result.headers['set-cookie'][0].split(';')[0];
}

test('hosted mode fails closed without a canonical HTTPS origin and strong independent credentials', () => {
  for (const publicOrigin of ['http://charliflix.example', 'https://user@charliflix.example', 'https://charliflix.example/path', 'https://charliflix.example/?x=1', 'not a URL']) {
    assert.throws(() => createServer({ ...fixtureOptions, publicOrigin }), /CHANNEL_ROOM_PUBLIC_ORIGIN/);
  }
  assert.throws(() => createServer({ ...fixtureOptions, accessPassword: '' }), /CHANNEL_ROOM_ACCESS_PASSWORD/);
  assert.throws(() => createServer({ ...fixtureOptions, sessionSecret: 'short' }), /CHANNEL_ROOM_SESSION_SECRET/);
});

test('hosted health is minimal while all app, source metadata and media need sign-in', async t => {
  const { request, calls } = await fixture(t);
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), { application: 'charliflix', status: 'ok' });
  assert.doesNotMatch(health.body, /directory|pid|port|version|K:/);
  assert.equal((await request('/api/health', { method: 'HEAD' })).body, '');
  for (const route of ['/', '/index.html', '/app.js', '/styles.css', '/lib/provider.cjs']) {
    const response = await request(route);
    assert.equal(response.status, 303, route);
    assert.equal(response.headers.location, '/auth/login');
    assert.equal(response.body, '');
  }
  for (const route of ['/api/version', '/api/updates', '/api/channels', '/api/guide', '/api/channels/339/playback', '/api/channels/339/playlist.m3u8', '/media/' + 'a'.repeat(32)]) {
    assert.equal((await request(route)).status, 401, route);
  }
  assert.deepEqual(calls, { channels: 0, media: 0, updates: 0 });
});

test('host and explicit origin stay fixed through HTTPS proxy headers and absolute request targets', async t => {
  const { request } = await fixture(t);
  for (const host of ['attacker.example', '127.0.0.1', 'charliflix.example.attacker.example', 'charliflix.example:8080', 'charliflix.example@attacker.example', 'charliflix.example/path']) {
    assert.equal((await request('/api/health', { headers: { Host: host, 'X-Forwarded-Host': 'charliflix.example' } })).status, 403, host);
  }
  assert.equal((await request('/api/health', { headers: { Origin: 'http://charliflix.example' } })).status, 403);
  assert.equal((await request('/api/health', { headers: { Origin: 'https://attacker.example' } })).status, 403);
  assert.equal((await request('/api/health', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await request('https://attacker.example/api/health')).status, 400);
  assert.equal((await request('/api/health?url=https://attacker.example')).status, 400);
  assert.equal((await request('/api/health', { headers: { Origin: origin, 'X-Forwarded-Proto': 'http' } })).status, 200);
  assert.equal((await request('/api/health', { headers: { Host: 'charliflix.example:443' } })).status, 200);
});

test('login requires a bounded same-origin CSRF form and issues only secure scoped cookies', async t => {
  const { request, calls } = await fixture(t);
  const page = await request('/auth/login');
  assert.equal(page.status, 200);
  assert.equal(page.headers['referrer-policy'], 'same-origin', 'native same-origin form submission must preserve its Origin');
  assert.match(page.headers['content-security-policy'], /form-action 'self'/);
  assert.match(page.headers['content-security-policy'], /style-src 'nonce-/);
  assert.match(page.headers['set-cookie'][0], /; Path=\/; Secure; HttpOnly; SameSite=Strict;/);
  assert.doesNotMatch(page.body, new RegExp(password));
  const missingOrigin = form(page);
  delete missingOrigin.headers.Origin;
  assert.equal((await request('/auth/login', missingOrigin)).status, 403);
  assert.equal((await request('/auth/login', { ...form(page), headers: { ...form(page).headers, Origin: 'null' } })).status, 403, 'opaque origins remain rejected');
  assert.equal((await request('/auth/login', { ...form(page), headers: { ...form(page).headers, Cookie: '' } })).status, 403);
  assert.equal((await request('/auth/login', { ...form(page), body: 'password=x&csrf=bad' })).status, 403);
  assert.equal((await request('/auth/login', { ...form(page), body: 'x'.repeat(4097) })).status, 413);
  assert.equal((await request('/auth/login', { ...form(page), headers: { ...form(page).headers, 'Content-Type': 'application/json' } })).status, 415);
  const rejected = await request('/auth/login', form(page, 'wrong'));
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers['referrer-policy'], 'same-origin', 'retrying the rendered form must preserve its Origin too');
  const accepted = await request('/auth/login', form(page));
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.location, '/');
  const sessionCookie = accepted.headers['set-cookie'][0];
  assert.match(sessionCookie, /^__Host-charliflix-session=/);
  assert.match(sessionCookie, /; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=604800$/);
  assert.doesNotMatch(sessionCookie, /Domain|fixture|password/);
  const Cookie = sessionCookie.split(';')[0];
  const channels = await request('/api/channels', { headers: { Cookie } });
  assert.equal(channels.status, 200);
  assert.equal(channels.headers['referrer-policy'], 'no-referrer', 'the application keeps its existing referrer policy');
  assert.equal((await request('/media/' + 'a'.repeat(32), { headers: { Cookie } })).status, 200, 'native HLS requests need not carry Origin');
  assert.equal((await request('/api/channels', { headers: { Cookie, Origin: 'https://attacker.example' } })).status, 403);
  assert.equal(calls.channels, 1);
  assert.equal(calls.media, 1);
});

test('signed sessions expire, reject tampering and are revoked by changing the configured secret', async t => {
  let clock = Date.now();
  const { request } = await fixture(t, { now: () => clock });
  const Cookie = await signIn(request);
  assert.equal((await request('/api/channels', { headers: { Cookie } })).status, 200);
  assert.equal((await request('/api/channels', { headers: { Cookie: Cookie.slice(0, -1) + (Cookie.endsWith('a') ? 'b' : 'a') } })).status, 401);
  assert.equal((await request('/api/channels', { headers: { Cookie: `${Cookie}; ${Cookie}` } })).status, 401, 'ambiguous cookie values are rejected');
  const other = await fixture(t, { sessionSecret: secret + '-rotated' });
  assert.equal((await other.request('/api/channels', { headers: { Cookie } })).status, 401);
  clock += 7 * 24 * 60 * 60 * 1000;
  assert.equal((await request('/api/channels', { headers: { Cookie } })).status, 401);
});

test('hosted entry links allow only top-level document navigation across sites', async t => {
  const { request } = await fixture(t);
  const headers = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
  assert.equal((await request('/', { headers })).status, 303);
  assert.equal((await request('/auth/login', { headers })).status, 200);
  const Cookie = await signIn(request);
  assert.equal((await request('/', { headers: { ...headers, Cookie } })).status, 200);
  assert.equal((await request('/', { headers: { ...headers, Cookie, 'Sec-Fetch-Site': 'same-site' } })).status, 200);
  for (const route of ['/api/channels', '/api/health', '/media/' + 'a'.repeat(32), '/app.js']) {
    assert.equal((await request(route, { headers: { ...headers, Cookie } })).status, 403);
    assert.equal((await request(route, { headers: { Cookie, 'Sec-Fetch-Site': 'same-site' } })).status, 403, 'a sibling app cannot trigger authenticated work');
  }
  assert.equal((await request('/', { headers: { ...headers, Cookie, Origin: 'https://attacker.example' } })).status, 403);
  assert.equal((await request('/', { headers: { ...headers, Cookie, 'Sec-Fetch-Mode': 'cors' } })).status, 403);
});

test('signing out clears the browser cookies only after an explicit same-origin POST', async t => {
  const { request } = await fixture(t);
  const Cookie = await signIn(request);
  const get = await request('/auth/logout', { headers: { Cookie } });
  assert.equal(get.status, 405);
  assert.equal(get.headers.allow, 'POST');
  assert.equal(get.headers['set-cookie'], undefined);
  assert.equal((await request('/auth/logout', { method: 'POST', headers: { Cookie } })).status, 403);
  assert.equal((await request('/auth/logout', { method: 'POST', headers: { Cookie, Origin: 'https://attacker.example' } })).status, 403);
  const signedOut = await request('/auth/logout', { method: 'POST', headers: { Cookie, Origin: origin } });
  assert.equal(signedOut.status, 303);
  assert.equal(signedOut.headers.location, '/auth/login');
  assert.equal(signedOut.headers['set-cookie'].length, 2);
  assert(signedOut.headers['set-cookie'].every(value => /; Secure; HttpOnly; SameSite=(Lax|Strict); Max-Age=0$/.test(value)));
  const alreadySignedOut = await request('/auth/logout', { method: 'POST', headers: { Origin: origin } });
  assert.equal(alreadySignedOut.status, 401);
  assert.equal(alreadySignedOut.headers['set-cookie'].length, 2);
});

test('hosted update checks stay server-managed and do not query desktop release metadata', async t => {
  const { request, calls } = await fixture(t);
  const Cookie = await signIn(request);
  assert.equal(JSON.parse((await request('/api/version', { headers: { Cookie } })).body).hosted, true);
  const updates = JSON.parse((await request('/api/updates', { headers: { Cookie } })).body);
  assert.equal(updates.hosted, true);
  assert.equal(updates.status, 'current');
  assert.equal(calls.updates, 0);
});

test('login throttling cannot be bypassed with spoofed forwarded addresses', async t => {
  const { request } = await fixture(t, { webLimits: { loginPerMinute: 2 } });
  const page = await request('/auth/login');
  for (let index = 0; index < 2; index++) {
    assert.equal((await request('/auth/login', { ...form(page, 'wrong'), headers: { ...form(page).headers, 'X-Forwarded-For': `203.0.113.${index}` } })).status, 401);
  }
  const response = await request('/auth/login', { ...form(page), headers: { ...form(page).headers, 'X-Forwarded-For': '203.0.113.42' } });
  assert.equal(response.status, 429);
  assert.equal(response.headers['retry-after'], '60');
});

test('busy media work is bounded and capacity returns after completion', async t => {
  let release;
  let started;
  const waiting = new Promise(resolve => { started = resolve; });
  const { request } = await fixture(t, { webLimits: { mediaInFlight: 1 }, provider: { getMedia: async () => { started(); await new Promise(resolve => { release = resolve; }); return { body: 'video', contentType: 'video/mp2t' }; } } });
  const Cookie = await signIn(request);
  const pending = request('/media/' + 'a'.repeat(32), { headers: { Cookie } });
  await waiting;
  const busy = await request('/media/' + 'b'.repeat(32), { headers: { Cookie } });
  assert.equal(busy.status, 503);
  assert.equal(busy.headers['retry-after'], '2');
  release();
  assert.equal((await pending).status, 200);
  assert.equal((await request('/api/version', { headers: { Cookie } })).status, 200);
});

test('disconnecting a client does not release capacity while its provider work continues', async t => {
  let release;
  let started;
  let first = true;
  const waiting = new Promise(resolve => { started = resolve; });
  const { request, server } = await fixture(t, { webLimits: { mediaInFlight: 1 }, provider: { getMedia: async () => {
    if (first) { first = false; started(); await new Promise(resolve => { release = resolve; }); }
    return { body: 'video', contentType: 'video/mp2t' };
  } } });
  const Cookie = await signIn(request);
  const disconnected = http.get({ hostname: '127.0.0.1', port: server.address().port, path: '/media/' + 'a'.repeat(32), headers: { Host: 'charliflix.example', Cookie } });
  disconnected.on('error', () => {});
  await waiting;
  disconnected.destroy();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await request('/media/' + 'b'.repeat(32), { headers: { Cookie } })).status, 503);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await request('/media/' + 'c'.repeat(32), { headers: { Cookie } })).status, 200);
});
