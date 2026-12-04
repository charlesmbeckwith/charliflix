'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAccessPasswords } = require('../lib/access-passwords.cjs');

function fixture(t, { clock = () => Date.UTC(2026,11,4) } = {}) {
  const prefix = path.join(os.tmpdir(), 'charliflix-access-test-');
  const directory = fs.mkdtempSync(prefix);
  t.after(() => { assert.ok(directory.startsWith(prefix)); fs.rmSync(directory, { recursive:true, force:true }); });
  const file = path.join(directory, 'access-passwords.json');
  fs.writeFileSync(file, JSON.stringify({ version:1, passwords:[] }), { mode:0o600 });
  return { directory, file, store:createAccessPasswords({ file, now:clock }) };
}

test('generated passwords have independent entropy and only salted hashes reach disk or listings', t => {
  const { store, file } = fixture(t);
  const first = store.create('  Alex’s phone  ');
  const second = store.create('Second person');
  assert.match(first.value, /^cf_[a-f0-9]{24}_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first.value, second.value);
  assert.equal(first.password.label, 'Alex’s phone');
  assert.deepEqual(Object.keys(first.password).sort(), ['createdAt','id','label','lastUsedAt','revokedAt']);
  const disk = fs.readFileSync(file, 'utf8');
  assert.ok(!disk.includes(first.value));
  assert.ok(!disk.includes(second.value));
  assert.ok(!JSON.stringify(store.list()).includes('hash'));
  const rows = JSON.parse(disk).passwords;
  assert.match(rows[0].salt, /^[a-f0-9]{32}$/);
  assert.match(rows[0].hash, /^[a-f0-9]{64}$/);
  assert.notEqual(rows[0].salt, rows[1].salt);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('authentication records use time, rejects changed secrets, and revocation persists across instances', t => {
  let clock = Date.UTC(2026,11,4);
  const { store, file } = fixture(t, { clock:() => clock });
  const created = store.create('A friend');
  assert.equal(created.password.lastUsedAt, null);
  clock += 5000;
  assert.equal(store.authenticate(created.value).lastUsedAt, new Date(clock).toISOString());
  assert.equal(store.authenticate(created.value.slice(0,-1) + (created.value.endsWith('a') ? 'b' : 'a')), null);
  assert.equal(store.authenticate('not-an-access-password'), null);
  assert.equal(store.authenticate('cf_' + '0'.repeat(24) + '_' + 'a'.repeat(43)), null);
  const other = createAccessPasswords({ file, now:() => clock });
  assert.equal(other.active(created.password.id).label, 'A friend');
  clock += 1000;
  assert.equal(other.revoke(created.password.id).revokedAt, new Date(clock).toISOString());
  assert.equal(store.active(created.password.id), null, 'an already-open instance observes revocation');
  assert.equal(store.authenticate(created.value), null);
  assert.equal(createAccessPasswords({ file }).authenticate(created.value), null, 'restart cannot resurrect revoked access');
  clock += 2000;
  assert.equal(other.revoke(created.password.id).revokedAt, new Date(clock - 2000).toISOString(), 'revoke is idempotent');
});

test('independent stores merge their mutations through the on-disk current state', t => {
  const { store, file } = fixture(t);
  const other = createAccessPasswords({ file });
  const first = store.create('First');
  const second = other.create('Second');
  assert.equal(store.list().length, 2);
  store.revoke(first.password.id);
  other.authenticate(second.value);
  assert.notEqual(store.list().find(row => row.id === first.password.id).revokedAt, null);
  assert.notEqual(store.list().find(row => row.id === second.password.id).lastUsedAt, null);
});

test('names, identifiers and configured paths are bounded and never interpret client input as a path', t => {
  const { store } = fixture(t);
  for (const label of ['', ' ', 'a'.repeat(81), '\u0000test', 'line\nfeed', null, [], {}]) assert.throws(() => store.create(label), { code:'INVALID_ACCESS_LABEL' });
  for (const id of ['../file','owner','a'.repeat(25),1,null]) {
    assert.throws(() => store.revoke(id), { code:'ACCESS_PASSWORD_NOT_FOUND' });
    assert.equal(store.active(id), null);
  }
  for (const file of ['relative.json', '', null]) assert.throws(() => createAccessPasswords({ file }), /absolute file path/);
  assert.throws(() => store.revoke('a'.repeat(24)), { code:'ACCESS_PASSWORD_NOT_FOUND' });
});

test('a configured missing, removed, corrupt or malformed store fails closed without replacement', t => {
  const { store, file } = fixture(t);
  fs.unlinkSync(file);
  assert.throws(() => createAccessPasswords({ file }), { code:'ACCESS_STORE_UNAVAILABLE' });
  assert.throws(() => store.create('Friend'), { code:'ACCESS_STORE_UNAVAILABLE' });
  assert.equal(fs.existsSync(file), false);
  for (const value of ['{', '{}', '{"version":2,"passwords":[]}', '{"version":1,"passwords":[],"extra":true}', '{"version":1,"passwords":[{}]}', 'x'.repeat(512*1024+1)]) {
    fs.writeFileSync(file, value, { mode:0o600 });
    assert.throws(() => createAccessPasswords({ file }), { code:'ACCESS_STORE_UNAVAILABLE' });
    assert.throws(() => store.list(), { code:'ACCESS_STORE_UNAVAILABLE' });
    assert.equal(fs.readFileSync(file,'utf8'), value);
  }
});

test('record schema rejects duplicate ids, excess access, invalid dates and unknown stored fields', t => {
  const { store, file } = fixture(t);
  store.create('Friend');
  const good = JSON.parse(fs.readFileSync(file,'utf8'));
  for (const alter of [
    data => data.passwords.push({...data.passwords[0]}),
    data => { data.passwords[0].lastUsedAt = 'today'; },
    data => { data.passwords[0].revokedAt = 1; },
    data => { data.passwords[0].hash = 'a'; },
    data => { data.passwords[0].salt = 'a'; },
    data => { data.passwords[0].value = 'plaintext'; },
    data => { data.passwords = Array.from({length:101},(_,i) => ({...data.passwords[0],id:i.toString(16).padStart(24,'0')})); },
  ]) {
    const data = structuredClone(good); alter(data);
    fs.writeFileSync(file,JSON.stringify(data));
    assert.throws(() => createAccessPasswords({file}), {code:'ACCESS_STORE_UNAVAILABLE'});
  }
});

test('failed atomic replacement does not expose a password or discard existing records', t => {
  const { store, file, directory } = fixture(t);
  const first = store.create('Kept');
  const before = fs.readFileSync(file,'utf8');
  const originalRename = fs.renameSync;
  t.mock.method(fs,'renameSync',() => { throw Object.assign(new Error('fixture write failure'),{code:'EIO'}); });
  assert.throws(() => store.create('Never issued'), {code:'ACCESS_STORE_UNAVAILABLE'});
  t.mock.restoreAll();
  assert.equal(fs.renameSync,originalRename);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.deepEqual(fs.readdirSync(directory),['access-passwords.json']);
  assert.equal(store.authenticate(first.value).id,first.password.id);
});

test('an occupied writer lock fails closed and is not removed by a non-owner', t => {
  const { store, file } = fixture(t);
  const before = fs.readFileSync(file,'utf8');
  fs.writeFileSync(file+'.lock','', {mode:0o600});
  assert.throws(() => store.create('Busy'),{code:'ACCESS_STORE_UNAVAILABLE'});
  assert.equal(fs.existsSync(file+'.lock'),true);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  fs.unlinkSync(file+'.lock');
  assert.equal(store.create('Available').password.label,'Available');
});

test('the active-password limit preserves existing access and recovers after revocation', t => {
  const { store, file } = fixture(t);
  const issued = store.create('Original');
  const data = JSON.parse(fs.readFileSync(file,'utf8'));
  data.passwords = Array.from({length:100},(_,i) => ({...data.passwords[0],id:i.toString(16).padStart(24,'0')}));
  fs.writeFileSync(file,JSON.stringify(data));
  assert.throws(() => store.create('Too many'),{code:'ACCESS_PASSWORD_LIMIT'});
  assert.equal(store.list().length,100);
  store.revoke(data.passwords[0].id);
  assert.equal(store.create('New access').password.label,'New access');
  assert.equal(store.list().filter(row => row.revokedAt===null).length,100);
  assert.ok(issued.value);
});

test('old revoked records can be pruned without enabling their old sessions', t => {
  const { store, file } = fixture(t);
  store.create('Old');
  const data = JSON.parse(fs.readFileSync(file,'utf8'));
  data.passwords = Array.from({length:500},(_,i) => ({...data.passwords[0],id:i.toString(16).padStart(24,'0'),revokedAt:data.passwords[0].createdAt}));
  fs.writeFileSync(file,JSON.stringify(data));
  const created=store.create('Current');
  assert.equal(store.list().length,500);
  assert.equal(store.active(data.passwords[0].id),null);
  assert.equal(store.authenticate(created.value).id,created.password.id);
});

test('POSIX file ownership and permissions reject publicly writable stores or parents', {skip:process.platform==='win32'}, t => {
  const { store, file, directory } = fixture(t);
  fs.chmodSync(file,0o644);
  assert.throws(() => store.list(),{code:'ACCESS_STORE_UNAVAILABLE'});
  fs.chmodSync(file,0o600); fs.chmodSync(directory,0o755);
  assert.throws(() => store.list(),{code:'ACCESS_STORE_UNAVAILABLE'});
  fs.chmodSync(directory,0o700);
  assert.deepEqual(store.list(),[]);
});

test('POSIX file symlinks and hardlinks are rejected without modifying their targets', {skip:process.platform==='win32'}, t => {
  const { store, file, directory }=fixture(t);
  const real=path.join(directory,'real.json');
  fs.renameSync(file,real); fs.symlinkSync(real,file);
  assert.throws(() => store.create('Blocked'),{code:'ACCESS_STORE_UNAVAILABLE'});
  fs.unlinkSync(file); fs.linkSync(real,file);
  assert.throws(() => store.list(),{code:'ACCESS_STORE_UNAVAILABLE'});
  assert.deepEqual(JSON.parse(fs.readFileSync(real,'utf8')),{version:1,passwords:[]});
});
