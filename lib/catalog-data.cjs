'use strict';

const legacy = require('../config/channels.json');
let seed;
try { seed = require('../config/catalog.json'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; seed = { version: 1, channels: [] }; }
const COUNTRY = new Set(['US', 'GB', 'CA', 'AU', 'NZ']);
const rows = seed.channels;
if (seed.version !== 1 || !Array.isArray(rows) || rows.length > 1000) throw new Error('Invalid reviewed channel catalog.');
const ids = new Set(legacy.map(row => row.id));
for (const row of rows) {
  if (!row || !/^[a-z][a-z0-9-]{1,63}$/.test(row.id) || ids.has(row.id) || typeof row.name !== 'string' || row.name.length > 160 || !row.name.trim() || !COUNTRY.has(row.country) || row.language !== 'en' || row.enabled !== true || typeof row.sports !== 'boolean' || !Array.isArray(row.aliases) || row.aliases.some(value => typeof value !== 'string' || value.length > 100) || row.source?.adapter !== 'cdnlive' || typeof row.source.name !== 'string' || row.source.name.length > 160 || !/^[a-z]{0,2}$/.test(row.source.code || '')) throw new Error('Invalid reviewed channel entry.');
  if (row.guide && (!['US', 'UK'].includes(row.guide.guide) || typeof row.guide.name !== 'string' || row.guide.name.length > 160 || typeof row.guide.number !== 'string' || !/^[0-9]{1,8}$/.test(row.guide.number))) throw new Error('Invalid reviewed guide mapping.');
  ids.add(row.id);
}
const byId = new Map([...legacy, ...rows].map(row => [row.id, row]));
module.exports = { legacy, extraChannels: rows, allChannels: [...legacy, ...rows], findChannel: id => byId.get(String(id)) };
