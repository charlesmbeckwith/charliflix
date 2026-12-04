'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ProfilesError } = require('./profiles.cjs');

const MAX_BYTES = 512 * 1024;
const MAX_PASSWORDS = 500;
const MAX_ACTIVE = 100;
const ID = /^[a-f0-9]{24}$/;
const PASSWORD = /^cf_([a-f0-9]{24})_([A-Za-z0-9_-]{43})$/;

class AccessPasswordsError extends Error {
  constructor(message, code = 'ACCESS_STORE_UNAVAILABLE', status = 503) { super(message); this.code = code; this.status = status; }
}
function unavailable() { return new AccessPasswordsError('Access passwords are temporarily unavailable. Try again shortly.'); }
function invalidLabel() { return new AccessPasswordsError('Enter a name between 1 and 80 characters.', 'INVALID_ACCESS_LABEL', 400); }
function samePath(left, right) { return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right; }
function plain(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function exactKeys(value, keys) { return plain(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(','); }
function timestamp(value, nullable = false) {
  if (nullable && value === null) return true;
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function labelText(value) {
  if (typeof value !== 'string' || value.length > 80 || /[\u0000-\u001f\u007f]/.test(value)) throw invalidLabel();
  const label = value.trim();
  if (!label) throw invalidLabel();
  return label;
}
function summary(row) { return { id: row.id, label: row.label, createdAt: row.createdAt, lastUsedAt: row.lastUsedAt, revokedAt: row.revokedAt }; }

// The deployment explicitly provisions {"version":1,"passwords":[]} once.
// Missing/corrupt stores are never replaced with an empty list at startup.
function createAccessPasswords({ file, now = Date.now, profiles = null } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0')) throw new Error('CHANNEL_ROOM_ACCESS_PASSWORDS_FILE must be an absolute file path.');
  const filename = path.resolve(file);
  const directory = path.dirname(filename);
  const lockfile = filename + '.lock';
  const noFollow = fs.constants.O_NOFOLLOW || 0;

  function trustedDirectory() {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(path.resolve(fs.realpathSync(directory)), directory)) throw unavailable();
    if (process.platform !== 'win32' && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid())) throw unavailable();
  }
  function read() {
    let descriptor;
    try {
      trustedDirectory();
      const before = fs.lstatSync(filename);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > MAX_BYTES || before.size < 2) throw unavailable();
      if (process.platform !== 'win32' && ((before.mode & 0o077) !== 0 || before.uid !== process.getuid())) throw unavailable();
      descriptor = fs.openSync(filename, fs.constants.O_RDONLY | noFollow);
      const opened = fs.fstatSync(descriptor);
      if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size || !opened.isFile()) throw unavailable();
      const text = fs.readFileSync(descriptor, 'utf8');
      if (Buffer.byteLength(text) > MAX_BYTES) throw unavailable();
      const data = JSON.parse(text);
      if (!exactKeys(data, ['version', 'passwords']) || data.version !== 1 || !Array.isArray(data.passwords) || data.passwords.length > MAX_PASSWORDS) throw unavailable();
      const ids = new Set();
      for (const row of data.passwords) {
        if (!exactKeys(row, ['id','label','createdAt','lastUsedAt','revokedAt','salt','hash'])
            || !ID.test(row.id) || ids.has(row.id) || labelText(row.label) !== row.label
            || !timestamp(row.createdAt) || !timestamp(row.lastUsedAt, true) || !timestamp(row.revokedAt, true)
            || typeof row.salt !== 'string' || !/^[a-f0-9]{32}$/.test(row.salt)
            || typeof row.hash !== 'string' || !/^[a-f0-9]{64}$/.test(row.hash)) throw unavailable();
        ids.add(row.id);
      }
      if (data.passwords.filter(row => row.revokedAt === null).length > MAX_ACTIVE) throw unavailable();
      return data;
    } catch { throw unavailable(); }
    finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
  }
  function write(data) {
    const encoded = JSON.stringify(data) + '\n';
    if (Buffer.byteLength(encoded) > MAX_BYTES) throw unavailable();
    const temporary = path.join(directory, '.' + path.basename(filename) + '.' + crypto.randomBytes(12).toString('hex') + '.tmp');
    let descriptor;
    try {
      trustedDirectory();
      descriptor = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o600);
      fs.writeFileSync(descriptor, encoded, 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor); descriptor = undefined;
      // A trusted private parent prevents untrusted substitution between checks.
      fs.renameSync(temporary, filename);
      if (process.platform !== 'win32') {
        const parent = fs.openSync(directory, fs.constants.O_RDONLY | noFollow);
        try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
      }
    } catch { throw unavailable(); }
    finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') { /* Never expose filesystem details. */ } }
    }
  }
  function mutate(callback) {
    let lock;
    try {
      trustedDirectory();
      lock = fs.openSync(lockfile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o600);
      const data = read();
      const result = callback(data);
      if (result.changed) write(data);
      return result.value;
    } catch (error) {
      if (error instanceof AccessPasswordsError || error instanceof ProfilesError) throw error;
      throw unavailable();
    } finally {
      if (lock !== undefined) {
        fs.closeSync(lock);
        try { fs.unlinkSync(lockfile); } catch { /* Lock cleanup failure fails future writes closed. */ }
      }
    }
  }
  function isoNow() {
    const time = now();
    if (!Number.isSafeInteger(time) || time < 0 || time > 8.64e15) throw unavailable();
    return new Date(time).toISOString();
  }

  // Fail before accepting requests if a configured store cannot be trusted.
  const initial = read();
  if (profiles) profiles.seedActive(initial.passwords.map(summary));
  function publicSummary(row) {
    const profile = profiles?.profileForPassword(summary(row), { create: row.revokedAt === null });
    return { ...summary(row), ...(profile ? { profileId: profile.id } : {}) };
  }
  function issue(data, label, profileId) {
    while (data.passwords.length >= MAX_PASSWORDS) {
      const index = data.passwords.findIndex(row => row.revokedAt !== null);
      if (index < 0) throw unavailable();
      data.passwords.splice(index, 1);
    }
    let id;
    do { id = crypto.randomBytes(12).toString('hex'); } while (data.passwords.some(row => row.id === id));
    const value = `cf_${id}_${crypto.randomBytes(32).toString('base64url')}`;
    const salt = crypto.randomBytes(16).toString('hex');
    const row = { id, label, createdAt: isoNow(), lastUsedAt: null, revokedAt: null, salt, hash: crypto.scryptSync(value, Buffer.from(salt, 'hex'), 32).toString('hex') };
    // Bind first: if credentials cannot commit, the unusable binding is harmless.
    // Existing keys are revoked only by the subsequent atomic credential write.
    const profile = profiles?.bindPassword(summary(row), { profileId, retainedPasswordIds: read().passwords.map(item => item.id) });
    data.passwords.push(row);
    return { password: { ...summary(row), ...(profile ? { profileId: profile.id } : {}) }, value };
  }
  return {
    list() { return read().passwords.map(publicSummary).sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)); },
    create(label) {
      label = labelText(label);
      return mutate(data => {
        if (data.passwords.filter(row => row.revokedAt === null).length >= MAX_ACTIVE) throw new AccessPasswordsError('You can have up to 100 active access passwords. Revoke one before creating another.', 'ACCESS_PASSWORD_LIMIT', 409);
        return { changed: true, value: issue(data, label) };
      });
    },
    replace(profileId) {
      if (!profiles) throw new AccessPasswordsError('Personal profiles are not configured.', 'PROFILES_DISABLED', 503);
      const profile = profiles.profile(profileId);
      return mutate(data => {
        const time = isoNow();
        for (const row of data.passwords) {
          if (row.revokedAt !== null) continue;
          if (profiles.profileForPassword(summary(row))?.id === profile.id) row.revokedAt = time;
        }
        if (data.passwords.filter(row => row.revokedAt === null).length >= MAX_ACTIVE) throw new AccessPasswordsError('You can have up to 100 active access passwords. Revoke one before creating another.', 'ACCESS_PASSWORD_LIMIT', 409);
        return { changed: true, value: issue(data, profile.label, profile.id) };
      });
    },
    revoke(id) {
      if (typeof id !== 'string' || !ID.test(id)) throw new AccessPasswordsError('That access password does not exist.', 'ACCESS_PASSWORD_NOT_FOUND', 404);
      return mutate(data => {
        const row = data.passwords.find(item => item.id === id);
        if (!row) throw new AccessPasswordsError('That access password does not exist.', 'ACCESS_PASSWORD_NOT_FOUND', 404);
        if (row.revokedAt !== null) return { changed: false, value: publicSummary(row) };
        row.revokedAt = isoNow();
        return { changed: true, value: publicSummary(row) };
      });
    },
    authenticate(value) {
      const match = typeof value === 'string' && value.match(PASSWORD);
      if (!match) return null;
      return mutate(data => {
        const row = data.passwords.find(item => item.id === match[1]);
        if (!row || row.revokedAt !== null) return { changed: false, value: null };
        const computed = crypto.scryptSync(value, Buffer.from(row.salt, 'hex'), 32);
        if (!crypto.timingSafeEqual(computed, Buffer.from(row.hash, 'hex'))) return { changed: false, value: null };
        row.lastUsedAt = isoNow();
        return { changed: true, value: publicSummary(row) };
      });
    },
    active(id) {
      if (typeof id !== 'string' || !ID.test(id)) return null;
      const row = read().passwords.find(item => item.id === id && item.revokedAt === null);
      return row ? publicSummary(row) : null;
    },
  };
}

module.exports = { createAccessPasswords, AccessPasswordsError };
