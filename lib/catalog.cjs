'use strict';

const crypto = require('node:crypto');
const { GuideService } = require('./guide.cjs');
const { allChannels } = require('./catalog-data.cjs');
const { catalogPlayerUrl } = require('./cdnlive-source.cjs');
const { mergeArchiveGuide } = require('./guide-composition.cjs');

const CATALOG_URL = 'https://api.cdnlivetv.tv/api/v1/channels/?user=cdnlivetv&plan=free';
const WINDOW = 3 * 60 * 60 * 1000;
const CURSOR_TTL = 5 * 60 * 1000;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
class CatalogError extends Error {
  constructor(message, code = 'INVALID_REQUEST', status = 400) { super(message); this.code = code; this.status = status; }
}
function invalid(message = 'Invalid channel library request.') { throw new CatalogError(message); }
function parameters(params, allowed) {
  if (params.toString().length > 8192) invalid();
  const seen = new Set();
  for (const key of params.keys()) { if (!allowed.includes(key) || seen.has(key)) invalid(); seen.add(key); }
}
function parseIds(value) {
  if (typeof value !== 'string' || !value) invalid('Choose between one and fifty channel IDs.');
  const ids = value.split(',');
  if (ids.length > 50 || new Set(ids).size !== ids.length || ids.some(id => !ID.test(id))) invalid('Choose between one and fifty distinct channel IDs.');
  return ids;
}
function normalize(value) { return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' '); }
function oneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const different = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) different.push(i);
    return different.length <= 1 || different.length === 2 && different[1] === different[0] + 1 && a[different[0]] === b[different[1]] && a[different[1]] === b[different[0]];
  }
  const small = a.length < b.length ? a : b, large = a.length < b.length ? b : a;
  let i = 0, j = 0, changes = 0;
  while (i < small.length && j < large.length) { if (small[i] === large[j]) { i++; j++; } else { if (++changes > 1) return false; j++; } }
  return true;
}
function score(text, query) {
  const haystack = normalize(text);
  query = normalize(query);
  if (!query) return 1;
  if (haystack === query) return 100;
  if (haystack.startsWith(query)) return 90;
  if (haystack.includes(query)) return 80;
  const words = haystack.split(' ');
  return query.split(' ').every(token => words.some(word => word.startsWith(token) || token.length >= 3 && oneEdit(token, word))) ? 50 : 0;
}
const revision = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
function leagueText(value) {
  const aliases = [];
  for (const [pattern, words] of [
    [/\bnba\b/i, 'basketball'],
    [/\bnfl\b/i, 'american football'],
    [/\bnhl\b/i, 'ice hockey'],
    [/\bmlb\b/i, 'baseball'],
    [/\bf1\b|\bformula\s*(?:1|one)\b/i, 'f1 formula 1 formula1 formula one motorsport'],
  ]) if (pattern.test(value)) aliases.push(words);
  return `${value} ${aliases.join(' ')}`;
}
function programmeText(item) {
  const number = Number.isSafeInteger(item.seasonNumber) && Number.isSafeInteger(item.episodeNumber)
    ? ` s${item.seasonNumber}e${item.episodeNumber} season ${item.seasonNumber} episode ${item.episodeNumber}` : '';
  return leagueText(`${item.title} ${item.subtitle || ''} ${item.episode || ''}${number}`);
}
function validCatalogEntry(item, source) {
  try {
    const actual = new URL(item.url), expected = new URL(catalogPlayerUrl(source));
    return actual.origin === expected.origin && actual.pathname === expected.pathname && !actual.username && !actual.password && !actual.hash &&
      [...actual.searchParams.keys()].length === 4 && ['name', 'code', 'user', 'plan'].every(key => actual.searchParams.getAll(key).length === 1 &&
        (key === 'name' ? actual.searchParams.get(key).toLowerCase() === source.name.toLowerCase() : actual.searchParams.get(key) === expected.searchParams.get(key)));
  } catch { return false; }
}

class CatalogService {
  constructor(options = {}) {
    this.provider = options.provider;
    this.now = options.now || Date.now;
    this.registry = options.channels || allChannels;
    this.rows = options.publicChannels || this.provider.listCatalogChannels?.() || this.provider.listChannels();
    this.rows = this.rows.filter(row => row.enabled !== false);
    this.guides = options.guides || [new GuideService({ channels: this.registry }), new GuideService({ channels: this.registry.filter(row => row.guide?.guide === 'UK'), guideName: 'UK' })];
    this.ownsGuides = !options.guides;
    this.guideData = { status: 'unavailable', channels: [] };
    this.cursorKey = crypto.randomBytes(32);
    this.catalogUntil = 0;
    this.catalogFailed = false;
    this.catalogPending = null;
    this.availability = new Map();
    this.closed = false;
    this.fetchCatalog = options.fetchCatalog || (async () => {
      const result = await this.provider.request(CATALOG_URL, 2 * 1024 * 1024, url => { if (url.href !== CATALOG_URL) throw new Error('Catalog redirect rejected.'); });
      return JSON.parse(result.body.toString('utf8'));
    });
  }
  refreshCatalog() {
    if (this.closed || this.catalogPending || this.catalogUntil > this.now() || !this.provider.request) return;
    this.catalogUntil = this.now() + 60_000;
    this.catalogPending = this.fetchCatalog().then(data => {
      if (!data || !Array.isArray(data.channels) || data.channels.length > 2000) throw new Error('Invalid catalog.');
      const accepted = new Map();
      for (const row of this.registry) {
        if (!row.source) continue;
        const matches = data.channels.filter(item => item?.name === row.source.name && item.code === (row.source.code || ''));
        if (matches.length !== 1 || !validCatalogEntry(matches[0], row.source)) continue;
        if (['online', 'offline'].includes(matches[0].status)) accepted.set(row.id, `listed-${matches[0].status}`);
      }
      if (this.closed) return;
      this.availability = accepted;
      this.catalogFailed = false;
      this.catalogUntil = this.now() + 6 * 60 * 60 * 1000;
    }).catch(() => { if (!this.closed) this.catalogFailed = true; }).finally(() => { this.catalogPending = null; });
  }
  async loadGuide(ids) {
    const results = await Promise.allSettled(this.guides.map(guide => guide.check()));
    const snapshots = results.map((result, i) => result.status === 'fulfilled' ? result.value : this.guides[i].snapshot?.() || { status: 'unavailable', channels: [] });
    const rows = new Map();
    for (const snapshot of snapshots) {
      for (const row of snapshot.channels || []) rows.set(row.id, { ...row, guideStatus: row.status === 'unmapped' ? 'unmapped' : snapshot.status === 'unavailable' ? 'unavailable' : snapshot.status === 'stale' ? 'stale' : 'ready' });
    }
    const covered = snapshots.filter(snapshot => snapshot.status !== 'unavailable');
    this.guideData = { ...(snapshots[0] || {}), status: covered.length ? covered.some(snapshot => snapshot.status === 'stale') ? 'stale' : 'ready' : 'unavailable', channels: [...rows.values()], partial: covered.length !== snapshots.length };
    for (const key of ['from', 'until', 'fetchedAt', 'updatedAt']) {
      const values = covered.map(snapshot => snapshot[key]).filter(Number.isSafeInteger);
      this.guideData[key] = values.length ? (key === 'from' ? Math.min(...values) : Math.max(...values)) : null;
    }
    if ((!ids || ids.includes('1054')) && typeof this.provider.getArchiveGuide === 'function') {
      let archive;
      try { archive = await this.provider.getArchiveGuide(); } catch { /* Other listings remain useful. */ }
      this.guideData = mergeArchiveGuide(this.guideData, archive);
    }
    return this.guideData;
  }
  row(row, guide, asOf, query = '') {
    const windowEnd = asOf + WINDOW;
    const programmes = (guide?.programmes || []).filter(item => item.end > asOf && item.start < windowEnd);
    const currentProgramme = programmes.find(item => item.start <= asOf && item.end > asOf) || null;
    const nextProgrammes = programmes.filter(item => item.start > asOf);
    const matchedProgrammes = query ? programmes.filter(item => score(programmeText(item), query)) : [];
    const { description: _description, ...publicRow } = row;
    return { ...publicRow, country: row.country || 'US', language: row.language || 'en', sports: Boolean(row.sports), availability: this.availability.get(row.id) || 'unknown', currentProgramme, nextProgrammes, matchedProgrammes, guideStatus: guide?.guideStatus || guide?.status || 'unavailable' };
  }
  async search(params) {
    parameters(params, ['q', 'sports', 'cursor', 'limit']);
    const raw = params.get('q') || '';
    if (raw.length > 100 || /[\u0000-\u001f\u007f]/.test(raw)) invalid('Search text is too long or invalid.');
    const query = normalize(raw);
    if (params.has('sports') && !['0', '1'].includes(params.get('sports'))) invalid();
    const sports = params.get('sports') === '1';
    const limitText = params.get('limit') || '40';
    if (!/^\d{1,2}$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 50) invalid();
    const limit = Number(limitText);
    this.refreshCatalog();
    const guide = await this.loadGuide();
    const dataRevision = revision([this.rows, [...this.availability], guide.channels]);
    const queryHash = revision([query, sports]);
    let asOf = this.now(), offset = 0;
    if (params.has('cursor')) {
      try {
        const cursor = params.get('cursor');
        if (cursor.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cursor)) throw new Error();
        const [payload, signature] = cursor.split('.');
        const expected = crypto.createHmac('sha256', this.cursorKey).update(payload).digest('base64url');
        if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error();
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (data.revision !== dataRevision || data.query !== queryHash || !Number.isSafeInteger(data.time) || data.time > this.now() || this.now() - data.time >= CURSOR_TTL || !Number.isSafeInteger(data.offset) || data.offset < 0 || data.offset > this.rows.length) throw new Error();
        asOf = data.time; offset = data.offset;
      } catch { throw new CatalogError('The channel list changed. Start the search again.', 'CURSOR_EXPIRED', 409); }
    }
    const byId = new Map(guide.channels.map(row => [row.id, row]));
    const results = [];
    for (const row of this.rows) {
      const result = this.row(row, byId.get(row.id), asOf, query);
      if (sports && !row.sports && ![result.currentProgramme, ...result.nextProgrammes].some(item => item?.type === 'sports')) continue;
      const channelScore = score(leagueText([row.name, ...(row.aliases || [])].join(' ')), query);
      const currentScore = result.currentProgramme ? score(programmeText(result.currentProgramme), query) : 0;
      const upcomingScore = Math.max(0, ...result.nextProgrammes.map(item => score(programmeText(item), query)));
      const tier = channelScore ? 3 : currentScore ? 2 : upcomingScore ? 1 : 0;
      if (query && !tier) continue;
      results.push({ ...result, _tier: tier, _score: channelScore || currentScore || upcomingScore });
    }
    results.sort((a, b) => b._tier - a._tier || b._score - a._score || a.name.localeCompare(b.name, 'en') || a.id.localeCompare(b.id));
    const channels = results.slice(offset, offset + limit).map(({ _score, _tier, ...row }) => row);
    let nextCursor = null;
    if (offset + channels.length < results.length) {
      const payload = Buffer.from(JSON.stringify({ revision: dataRevision, query: queryHash, time: asOf, offset: offset + channels.length })).toString('base64url');
      nextCursor = `${payload}.${crypto.createHmac('sha256', this.cursorKey).update(payload).digest('base64url')}`;
    }
    return { channels, nextCursor, total: results.length, asOf, windowEnd: asOf + WINDOW, guideStatus: guide.status, stale: this.catalogFailed || guide.status !== 'ready' || guide.partial === true };
  }
  resolve(params) {
    parameters(params, ['ids']);
    const ids = parseIds(params.get('ids'));
    const byId = new Map(this.rows.map(row => [row.id, row]));
    const guides = new Map(this.guideData.channels.map(row => [row.id, row]));
    return { channels: ids.filter(id => byId.has(id)).map(id => this.row(byId.get(id), guides.get(id), this.now())), missingIds: ids.filter(id => !byId.has(id)) };
  }
  async selectedGuide(params) {
    parameters(params, ['ids']);
    const ids = parseIds(params.get('ids'));
    const known = new Set(this.rows.map(row => row.id));
    const guide = await this.loadGuide(ids);
    const byId = new Map(guide.channels.map(row => [row.id, row]));
    return { ...guide, channels: ids.filter(id => known.has(id)).map(id => byId.get(id) || { id, name: this.rows.find(row => row.id === id).name, status: 'unmapped', programmes: [], scheduleNote: 'No verified schedule mapping' }), missingIds: ids.filter(id => !known.has(id)) };
  }
  close() { this.closed = true; if (this.ownsGuides) for (const guide of this.guides) guide.close?.(); }
}

module.exports = { CatalogService, CatalogError, parseIds, normalize, score, CATALOG_URL };
