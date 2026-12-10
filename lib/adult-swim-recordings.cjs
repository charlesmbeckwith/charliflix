'use strict';

const crypto = require('node:crypto');
const { archiveUrl, SOURCE, SCHEDULE_NOTE } = require('./spelunkr-source.cjs');

const MAX_RECORDINGS = 512;
const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_DURATION_MS = 48 * 60 * 60 * 1000;
const EPOCH_MS = Date.UTC(2001, 8, 2);
const GENRES = new Set(['comedy', 'anime', 'action', 'mixed']);
const KEYS = new Set(['archiveId', 'file', 'title', 'year', 'durationMs', 'description', 'sourceUrl', 'provenance', 'genres']);
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const clean = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
function invalid() { throw new Error('The reviewed original-broadcast catalog is invalid.'); }

function parseCatalog(data) {
  if (!plain(data) || data.version !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(data.reviewedAt || '') ||
      !Array.isArray(data.recordings) || !data.recordings.length || data.recordings.length > MAX_RECORDINGS ||
      Buffer.byteLength(JSON.stringify(data)) > MAX_CATALOG_BYTES) invalid();
  const seen = new Set();
  const items = data.recordings.map(row => {
    if (!plain(row) || Object.keys(row).some(key => !KEYS.has(key)) || !clean(row.title, 200) ||
        !clean(row.description, 2000) || !Number.isSafeInteger(row.durationMs) || row.durationMs < 1000 ||
        row.durationMs > MAX_DURATION_MS || (row.year !== null && (!Number.isInteger(row.year) || row.year < 2001 || row.year > 2199)) ||
        !plain(row.provenance) || row.provenance.type !== 'original-broadcast' || !clean(row.provenance.claim, 2000) ||
        !Array.isArray(row.genres) || row.genres.length > 4 || row.genres.some(genre => !GENRES.has(genre)) ||
        new Set(row.genres).size !== row.genres.length) invalid();
    let url;
    try { url = archiveUrl(row.archiveId, row.file); } catch { invalid(); }
    const sourceUrl = `https://archive.org/details/${row.archiveId}`;
    if (row.sourceUrl !== sourceUrl || ![sourceUrl, `https://archive.org/metadata/${row.archiveId}`].includes(row.provenance.evidenceUrl) || seen.has(url)) invalid();
    seen.add(url);
    // Bounds are the full file, with millisecond precision from file metadata.
    // Source-supplied clip offsets and episode/chapter guesses are never used.
    return { url, title: row.title, description: row.description, year: row.year,
      inS: 0, duration: row.durationMs / 1000, durationMs: row.durationMs,
      recordingType: 'original-broadcast', genres: [...row.genres], sourceLabel: 'Internet Archive',
      source: { name: 'Internet Archive · original broadcast', url: sourceUrl } };
  });
  return { items, reviewedAt: data.reviewedAt,
    revision: crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 24) };
}

function createSchedule(data = require('../config/adult-swim-recordings.json')) {
  const catalog = parseCatalog(data);
  return { ...catalog, epochMs: EPOCH_MS, startIndex: 0, source: { ...SOURCE }, scheduleNote: SCHEDULE_NOTE,
    recordingType: 'original-broadcast', detailsUrl: null };
}

module.exports = { parseCatalog, createSchedule, MAX_RECORDINGS, MAX_CATALOG_BYTES, MAX_DURATION_MS };
