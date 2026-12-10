'use strict';

const crypto = require('node:crypto');
const dns = require('node:dns/promises');
const net = require('node:net');
const channels = require('../config/channels.json');
const { allChannels, findChannel } = require('./catalog-data.cjs');
const { parseCastSource, CDN_HOST: CAST_CDN_HOST } = require('./cast-source.cjs');
const { cdnLivePlayerUrl, catalogPlayerUrl, isCdnLiveChannel, parseCdnLiveSource, assertCdnLiveMediaUrl } = require('./cdnlive-source.cjs');
const archive = require('./spelunkr-source.cjs');
const originalRecordings = require('./adult-swim-recordings.cjs');

const HTML_LIMIT = 2 * 1024 * 1024;
const PLAYLIST_LIMIT = 1024 * 1024;
const PLAYLIST_TOKEN_LIMIT = 16 * 1024;
const MEDIA_LIMIT = 16 * 1024 * 1024;
const SOURCE_ORIGIN = 'https://dembed.st';
const CAST_EMBED_ORIGIN = 'https://tossequip.net';
const CAST_WRAPPER_ORIGIN = 'https://thedaddy.pk';
const DEFAULT_FEED = 'stream';
const FEEDS = Object.freeze([
  Object.freeze({ id: 'stream', label: 'Player 1', enabled: true, detail: 'The main Dlive feed. Players 3 and 7 use this same source.' }),
  Object.freeze({ id: 'cast', label: 'Player 2', enabled: true, detail: 'An independent alternate feed. Availability can differ from Player 1.' }),
]);
const CDNLIVE_FEED = Object.freeze({ id: 'cdnlive', label: 'CDNLiveTV', enabled: true, detail: 'An additional public network feed. Its local affiliate may differ from the other players.' });
// Retain the stored feed ID for existing clients; the catalog is now reviewed
// locally and never automatically admits unreviewed remote recordings.
const ARCHIVE_FEEDS = Object.freeze([Object.freeze({ id: 'spelunkr', label: 'Original broadcasts', enabled: true, detail: archive.SCHEDULE_NOTE })]);
const PROFILE_HEADERS = Object.freeze({
  'cast-page': Object.freeze({ Referer: `${CAST_WRAPPER_ORIGIN}/` }),
  'cast-media': Object.freeze({ Referer: `${CAST_EMBED_ORIGIN}/` }),
  'stream-playlist': Object.freeze({ Referer: `${SOURCE_ORIGIN}/`, Origin: SOURCE_ORIGIN }),
  'cdnlive-page': Object.freeze({ Referer: 'https://cdnlivetv.tv/' }),
  'cdnlive-media': Object.freeze({ Referer: 'https://cdnlivetv.tv/', Origin: 'https://cdnlivetv.tv' }),
});
const mediaProfile = feedId => feedId === 'cast' ? 'cast-media' : feedId === 'cdnlive' ? 'cdnlive-media' : 'default';
const channelFeeds = id => String(id) === archive.CHANNEL_ID ? ARCHIVE_FEEDS : isCdnLiveChannel(String(id)) ? [...FEEDS, CDNLIVE_FEED] : FEEDS;
const defaultFeed = id => String(id) === archive.CHANNEL_ID ? 'spelunkr' : findChannel(id)?.source ? 'cdnlive' : DEFAULT_FEED;

class ProviderError extends Error {
  constructor(message, code = 'UPSTREAM_ERROR', status = 502) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = status;
  }
}

function parseHttpsUrl(value, allowCastPort = false) {
  let url;
  try { url = new URL(value); } catch { throw new ProviderError('The stream supplied an invalid address.', 'INVALID_SOURCE'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443' && !(allowCastPort && url.port === '8443' && CAST_CDN_HOST.test(url.hostname)))) {
    throw new ProviderError('The stream address is outside the permitted provider.', 'BLOCKED_SOURCE');
  }
  url.hash = '';
  return url;
}

function isEdgeHost(host) {
  return /^edge[0-9-]*\.[a-z0-9-]+\.sbs$/i.test(host) || host.toLowerCase() === 'edge.wedd48c.top';
}

function assertAllowedMediaUrl(value, edgeOrigin, feedId = DEFAULT_FEED) {
  if (feedId === 'cdnlive') {
    try { return assertCdnLiveMediaUrl(value, typeof edgeOrigin === 'object' ? edgeOrigin.origin : edgeOrigin, typeof edgeOrigin === 'object' ? edgeOrigin.sourceId : null); }
    catch { throw new ProviderError('The network backup referenced an unrecognized media address.', 'BLOCKED_SOURCE'); }
  }
  const url = parseHttpsUrl(value, feedId === 'cast');
  const matchesOrigin = url.origin === edgeOrigin;
  const matchesCarrier = feedId === DEFAULT_FEED && /^(?:[a-z0-9-]+\.)+tiktokcdn-us\.com$/i.test(url.hostname);
  if ((!matchesOrigin && !matchesCarrier) || (feedId === 'cast' && !CAST_CDN_HOST.test(url.hostname))) {
    throw new ProviderError('The playlist referenced an unrecognized media host.', 'BLOCKED_SOURCE');
  }
  return url;
}

function parseCastEmbedUrl(html) {
  const frames = [...html.matchAll(/<iframe\b[^>]*\s+src\s*=\s*(["'])(https:\/\/tossequip\.net\/e\/[a-z0-9]{8,64})\1[^>]*>/gi)];
  if (frames.length !== 1) throw new ProviderError('The alternate feed player could not be found.', 'SOURCE_CHANGED');
  return frames[0][2];
}

// Only the literal string value is read. No provider script is run or evaluated.
function parseSourceUrl(html) {
  const match = html.match(/\bconst\s+SRC\s*=\s*(["'])([^"'\r\n]+)\1\s*;/);
  if (!match) throw new ProviderError('The provider changed its player page. The channel could not be resolved.', 'SOURCE_CHANGED');
  const url = parseHttpsUrl(match[2]);
  if (!isEdgeHost(url.hostname) || !url.pathname.endsWith('.m3u8')) {
    throw new ProviderError('The provider returned an unrecognized stream address.', 'BLOCKED_SOURCE');
  }
  return url.href;
}

function parsePlaylistAuth(html, source, id) {
  if (!html.includes('/api/playlist-token?slug=')) return null;
  const channel = html.match(/\bconst\s+CHANNEL\s*=\s*(["'])([^"'\r\n]+)\1\s*;/);
  const edge = html.match(/\bconst\s+EDGE\s*=\s*(["'])([^"'\r\n]+)\1\s*;/);
  const url = new URL(source);
  if (channel?.[2] !== `premium${id}` || edge?.[2] !== url.origin || !url.pathname.startsWith(`/${channel[2]}/`)) {
    throw new ProviderError('The provider changed its playlist authorization format.', 'SOURCE_CHANGED');
  }
  return Object.freeze({ origin: url.origin, slug: channel[2] });
}

function isPublicAddress(address) {
  if (net.isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  if (net.isIP(address) === 6) {
    const normalized = address.toLowerCase();
    return /^[23]/.test(normalized) && !normalized.startsWith('2001:db8:');
  }
  return false;
}

async function readBounded(response, maximum) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maximum) {
    await response.body?.cancel();
    throw new ProviderError('The provider response exceeded the size limit.', 'RESPONSE_TOO_LARGE');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel();
        throw new ProviderError('The provider response exceeded the size limit.', 'RESPONSE_TOO_LARGE');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

function resourceKind(tag) {
  if (/^#EXT-X-(?:SESSION-)?KEY:/.test(tag)) return 'key';
  if (/^#EXT-X-MAP:/.test(tag) || (/^#EXT-X-PRELOAD-HINT:/.test(tag) && /\bTYPE=MAP\b/.test(tag))) return 'map';
  if (/^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|IMAGE-STREAM-INF|RENDITION-REPORT):/.test(tag)) return 'playlist';
  return 'segment';
}

function rewritePlaylist(text, baseUrl, register) {
  if (!text.replace(/^\uFEFF/, '').startsWith('#EXTM3U')) {
    throw new ProviderError('The channel did not return an HLS playlist.', 'INVALID_PLAYLIST');
  }
  let variantNext = false;
  return text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      variantNext = /^#EXT-X-STREAM-INF:/.test(trimmed) || variantNext;
      return line.replace(/\bURI\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\s]+))/g, (_all, double, single, bare) => {
        const remote = new URL(double ?? single ?? bare, baseUrl);
        return `URI="${register(remote.href, resourceKind(trimmed))}"`;
      });
    }
    const remote = new URL(trimmed, baseUrl);
    const kind = variantNext || /\.m3u8(?:$|[?#])/i.test(remote.href) ? 'playlist' : 'segment';
    variantNext = false;
    return register(remote.href, kind);
  }).join('\n');
}

class ChannelProvider {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.resolveHost = options.resolveHost || (hostname => dns.lookup(hostname, { all: true, verbatim: true }));
    this.verifyDns = options.verifyDns !== false;
    this.now = options.now || Date.now;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.sourceTtlMs = options.sourceTtlMs ?? 5 * 60_000;
    this.tokenTtlMs = options.tokenTtlMs ?? 10 * 60_000;
    this.maxResources = options.maxResources ?? 4096;
    this.maxCacheBytes = options.maxCacheBytes ?? 32 * 1024 * 1024;
    this.sourceCache = new Map();
    this.sourceLoads = new Map();
    this.playlistTokens = new Map();
    this.playlistTokenLoads = new Map();
    this.resources = new Map();
    this.resourceKeys = new Map();
    this.byteCache = new Map();
    this.cachedBytes = 0;
    this.pending = new Map();
    this.controllers = new Set();
    this.archiveSchedule = null;
    this.archiveScheduleLoader = options.archiveScheduleLoader || (() => originalRecordings.createSchedule());
    this.archiveLoad = null;
    this.archiveDetailsLoads = new WeakMap();
    this.archiveDetailsComplete = new WeakSet();
    this.archiveCursorKey = crypto.randomBytes(32);
  }

  listChannels() {
    return channels.map(({ castEmbedId: _privateEmbedId, ...channel }) => ({ ...channel, defaultFeed: defaultFeed(channel.id), feeds: channelFeeds(channel.id).map(feed => ({ ...feed })) }));
  }
  listCatalogChannels() {
    return allChannels.filter(channel => channel.enabled).map(channel => {
      if (!channel.source) return { ...this.listChannels().find(row => row.id === channel.id), country: 'US', language: 'en', sports: false, aliases: [] };
      const { source: _source, guide: _guide, ...row } = channel;
      return { ...row, defaultFeed: 'cdnlive', feeds: [{ ...CDNLIVE_FEED }] };
    });
  }

  channel(id) {
    const found = findChannel(id);
    if (!found?.enabled) throw new ProviderError('That channel is not configured.', 'UNKNOWN_CHANNEL', 404);
    return found;
  }

  feed(id, feedId = defaultFeed(id)) {
    this.channel(id);
    const found = (this.channel(id).source ? [CDNLIVE_FEED] : channelFeeds(id)).find(feed => feed.id === feedId);
    if (!found) throw new ProviderError('That feed is not configured for this channel.', 'UNKNOWN_FEED', 404);
    if (!found.enabled) throw new ProviderError(found.reason, 'UNSUPPORTED_FEED', 503);
    return found;
  }

  async request(url, maximum, allow, profile = 'default') {
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const allowCastPort = profile === 'cast-media';
      let current = parseHttpsUrl(url, allowCastPort);
      for (let redirects = 0; redirects <= 3; redirects += 1) {
        allow(current);
        if (this.verifyDns) {
          const addresses = await Promise.race([
            this.resolveHost(current.hostname),
            new Promise((_resolve, reject) => {
              if (controller.signal.aborted) reject(new Error('Request timeout'));
              else controller.signal.addEventListener('abort', () => reject(new Error('Request timeout')), { once: true });
            }),
          ]);
          if (!addresses.length || addresses.some(entry => !isPublicAddress(typeof entry === 'string' ? entry : entry.address))) {
            throw new ProviderError('The stream address resolved outside the public Internet.', 'BLOCKED_SOURCE');
          }
        }
        if (controller.signal.aborted) throw new ProviderError('The channel provider took too long to respond.', 'UPSTREAM_TIMEOUT', 504);
        const response = await this.fetchImpl(current.href, {
          redirect: 'manual', signal: controller.signal,
          headers: { Accept: '*/*', ...PROFILE_HEADERS[profile] },
          // Only adapter-fixed public embed context is sent. No user or page-supplied headers, cookies, or credentials are forwarded.
        });
        if (response.status >= 300 && response.status < 400) {
          const destination = response.headers.get('location');
          await response.body?.cancel();
          if (!destination || redirects === 3) throw new ProviderError('The provider redirected too many times.', 'UPSTREAM_REDIRECT');
          current = parseHttpsUrl(new URL(destination, current).href, allowCastPort);
          continue;
        }
        if (!response.ok) {
          await response.body?.cancel();
          const error = new ProviderError(`The channel provider returned HTTP ${response.status}. Try the channel again.`, 'UPSTREAM_UNAVAILABLE');
          error.upstreamStatus = response.status;
          throw error;
        }
        return { body: await readBounded(response, maximum), contentType: response.headers.get('content-type') || '', url: current.href };
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (controller.signal.aborted) throw new ProviderError('The channel provider took too long to respond.', 'UPSTREAM_TIMEOUT', 504);
      throw new ProviderError('The channel provider could not be reached. Check the connection and try again.', 'UPSTREAM_NETWORK');
    } finally { clearTimeout(timer); this.controllers.delete(controller); }
  }

  async sourceFor(id, refresh = false, feedId = DEFAULT_FEED) {
    id = String(id);
    this.feed(id, feedId);
    const sourceKey = `${id}\n${feedId}`;
    const cached = this.sourceCache.get(sourceKey);
    if (!refresh && cached && cached.expires > this.now()) return cached.url;
    if (this.sourceLoads.has(sourceKey)) return this.sourceLoads.get(sourceKey);
    const load = (async () => {
      let source;
      let playlistAuth = null;
      if (feedId === 'cdnlive') {
        const catalogSource = this.channel(id).source;
        const page = catalogSource ? catalogPlayerUrl(catalogSource) : cdnLivePlayerUrl(id);
        const result = await this.request(page, HTML_LIMIT, url => {
          if (url.href !== page) throw new ProviderError('The network backup redirected outside its public player.', 'BLOCKED_SOURCE');
        }, 'cdnlive-page');
        try { source = catalogSource ? parseCdnLiveSource(result.body.toString('utf8'), undefined, { allowNewSourceId: true }) : parseCdnLiveSource(result.body.toString('utf8'), id); }
        catch { throw new ProviderError('The network backup changed its player format.', 'SOURCE_CHANGED'); }
      } else if (feedId === 'cast') {
        const configured = this.channel(id).castEmbedId;
        let embed;
        if (configured !== undefined) {
          if (!/^[a-z0-9]{8,64}$/i.test(configured)) throw new ProviderError('The alternate feed configuration is invalid.', 'INVALID_SOURCE');
          embed = `${CAST_EMBED_ORIGIN}/e/${configured}`;
        } else {
          const wrapper = await this.request(`${CAST_WRAPPER_ORIGIN}/cast/stream-${id}.php`, HTML_LIMIT, url => {
            if (url.origin !== CAST_WRAPPER_ORIGIN || url.pathname !== `/cast/stream-${id}.php` || url.search) {
              throw new ProviderError('The alternate feed redirected outside its player page.', 'BLOCKED_SOURCE');
            }
          }, 'cast-page');
          embed = parseCastEmbedUrl(wrapper.body.toString('utf8'));
        }
        const result = await this.request(embed, HTML_LIMIT, url => {
          if (url.href !== embed) throw new ProviderError('The alternate player redirected outside its configured embed.', 'BLOCKED_SOURCE');
        }, 'cast-page');
        try { source = parseCastSource(result.body.toString('utf8')); }
        catch (error) { throw new ProviderError(error.message, 'SOURCE_CHANGED'); }
      } else {
        const result = await this.request(`${SOURCE_ORIGIN}/premiumtv/daddy.php?id=${id}`, HTML_LIMIT, url => {
          if (url.origin !== SOURCE_ORIGIN || url.pathname !== '/premiumtv/daddy.php' || url.searchParams.get('id') !== id) {
            throw new ProviderError('The provider redirected outside its player page.', 'BLOCKED_SOURCE');
          }
        });
        const html = result.body.toString('utf8');
        source = parseSourceUrl(html);
        playlistAuth = parsePlaylistAuth(html, source, id);
      }
      this.sourceCache.set(sourceKey, { url: source, playlistAuth, expires: this.now() + this.sourceTtlMs });
      return source;
    })();
    this.sourceLoads.set(sourceKey, load);
    try { return await load; } finally { this.sourceLoads.delete(sourceKey); }
  }

  async archiveJson(endpoint) {
    const result = await this.request(endpoint, HTML_LIMIT, url => {
      if (url.href !== endpoint) throw new ProviderError('The archive schedule redirected outside its public endpoint.', 'BLOCKED_SOURCE');
    });
    try { return JSON.parse(result.body.toString('utf8')); }
    catch { throw new ProviderError('The archive channel supplied an invalid schedule.', 'SOURCE_CHANGED'); }
  }

  async getArchiveSchedule(id) {
    this.channel(id);
    if (String(id) !== archive.CHANNEL_ID) throw new ProviderError('This channel uses the normal live player.', 'UNSUPPORTED_PLAYBACK', 404);
    const cached = this.archiveSchedule;
    if (!cached || cached.expires <= this.now()) {
      if (!this.archiveLoad) {
        this.archiveLoad = (async () => {
          let schedule;
          try { schedule = await this.archiveScheduleLoader(this); }
          catch (error) {
            if (error instanceof ProviderError) throw error;
            throw new ProviderError('The original broadcast catalog could not be loaded.', 'SOURCE_CHANGED');
          }
          this.archiveSchedule = { schedule, expires: this.now() + this.sourceTtlMs };
          return schedule;
        })();
      }
      const pending = this.archiveLoad;
      try { await pending; }
      finally { if (this.archiveLoad === pending) this.archiveLoad = null; }
    }
    return this.archiveSchedule.schedule;
  }

  // Discovery/import adapter retained for fixture tests and explicit source
  // review tooling. Production uses only the checked-in original catalog above.
  async loadSpelunkrSchedule() {
    let selection;
    try { selection = archive.parseLineup(await this.archiveJson(archive.LINEUP_URL), this.now()); }
    catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError('The archive channel changed its schedule format.', 'SOURCE_CHANGED');
    }
    try { return archive.parseManifest(await this.archiveJson(selection.manifestUrl), selection); }
    catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError('The archive channel changed its recording format.', 'SOURCE_CHANGED');
    }
  }

  async loadArchiveDetails(schedule) {
    if (!schedule.detailsUrl || this.archiveDetailsComplete.has(schedule)) return;
    let pending = this.archiveDetailsLoads.get(schedule);
    if (!pending) {
      pending = (async () => {
        try {
          const descriptions = archive.parseDetails(await this.archiveJson(schedule.detailsUrl), schedule);
          for (let index = 0; index < descriptions.length; index++) schedule.items[index].description = descriptions[index];
        } catch { /* Optional descriptions must never stop catalog or rotation playback. */ }
        finally { this.archiveDetailsComplete.add(schedule); this.archiveDetailsLoads.delete(schedule); }
      })();
      this.archiveDetailsLoads.set(schedule, pending);
    }
    await pending;
  }

  async getPlayback(id) {
    return archive.playbackAt(await this.getArchiveSchedule(id), this.now());
  }

  async listArchiveBlocks(id, params = new URLSearchParams()) {
    const seen = new Set();
    if (params.toString().length > 2048) throw new ProviderError('Invalid archive catalog request.', 'INVALID_REQUEST', 400);
    for (const key of params.keys()) {
      if (!['q', 'limit', 'cursor'].includes(key) || seen.has(key)) throw new ProviderError('Invalid archive catalog request.', 'INVALID_REQUEST', 400);
      seen.add(key);
    }
    const raw = params.get('q') || '', limitText = params.get('limit') ?? '40';
    if (raw.length > 100 || /[\u0000-\u001f\u007f]/.test(raw) || !/^\d{1,2}$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 50) {
      throw new ProviderError('Invalid archive catalog search or page size.', 'INVALID_REQUEST', 400);
    }
    const normalize = value => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
    const query = normalize(raw), limit = Number(limitText);
    const schedule = await this.getArchiveSchedule(id);
    await this.loadArchiveDetails(schedule);
    const rows = archive.blockCatalog(schedule);
    const revision = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 24);
    let offset = 0, asOf = this.now();
    if (params.has('cursor')) {
      try {
        const cursor = params.get('cursor');
        if (cursor.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cursor)) throw new Error();
        const [payload, signature] = cursor.split('.');
        const expected = crypto.createHmac('sha256', this.archiveCursorKey).update(payload).digest('base64url');
        if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error();
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (data.revision !== revision || data.query !== query || !Number.isSafeInteger(data.time) || data.time > this.now() || this.now() - data.time >= 5 * 60_000 ||
            !Number.isSafeInteger(data.offset) || data.offset < 0 || data.offset > rows.length) throw new Error();
        offset = data.offset; asOf = data.time;
      } catch { throw new ProviderError('The archive list changed or expired. Start the search again.', 'CURSOR_EXPIRED', 409); }
    }
    const tokens = query.split(' ').filter(Boolean);
    const matching = rows.filter(row => { const haystack = normalize(`${row.title} ${row.description} ${row.year ?? ''} ${(row.genres || []).join(' ')}`); return tokens.every(token => haystack.includes(token)); });
    const blocks = matching.slice(offset, offset + limit);
    let nextCursor = null;
    if (offset + blocks.length < matching.length) {
      const payload = Buffer.from(JSON.stringify({ revision, query, time: asOf, offset: offset + blocks.length })).toString('base64url');
      nextCursor = `${payload}.${crypto.createHmac('sha256', this.archiveCursorKey).update(payload).digest('base64url')}`;
    }
    return { blocks, nextCursor, total: matching.length, revision, source: { ...archive.SOURCE }, scheduleNote: archive.SCHEDULE_NOTE };
  }

  async getArchiveBlockPlayback(id, blockId) {
    if (typeof blockId !== 'string' || !/^[a-f0-9]{24}$/.test(blockId)) throw new ProviderError('That archive block is unavailable.', 'BLOCK_NOT_FOUND', 404);
    const schedule = await this.getArchiveSchedule(id);
    await this.loadArchiveDetails(schedule);
    const playback = archive.blockPlayback(schedule, blockId, this.now());
    if (!playback) throw new ProviderError('That archive block is no longer available. Refresh the block list.', 'BLOCK_NOT_FOUND', 404);
    return playback;
  }

  async getArchiveGuide() {
    // Shares the same validated schedule and coalesced refresh as playback.
    return archive.guideAt(await this.getArchiveSchedule(archive.CHANNEL_ID), this.now());
  }

  close() {
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
    this.playlistTokens.clear();
  }

  async playlistToken(auth, force = false) {
    const key = `${auth.origin}\n${auth.slug}`;
    const cached = this.playlistTokens.get(key);
    if (!force && cached && cached.renewAt > this.now()) return cached.value;
    let load = this.playlistTokenLoads.get(key);
    if (!load) {
      load = (async () => {
        const endpoint = new URL('/api/playlist-token', auth.origin);
        endpoint.searchParams.set('slug', auth.slug);
        const result = await this.request(endpoint.href, PLAYLIST_TOKEN_LIMIT, url => {
          if (url.href !== endpoint.href) throw new ProviderError('The playlist token redirected outside its endpoint.', 'BLOCKED_SOURCE');
        }, 'stream-playlist');
        let config;
        try { config = JSON.parse(result.body.toString('utf8')); } catch { /* Report no provider response content. */ }
        if (!config || typeof config.token !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(config.token)) {
          throw new ProviderError('The provider did not return a valid playlist token.', 'INVALID_PLAYLIST_TOKEN');
        }
        const ttl = Math.min(600, Math.max(20, Number(config.ttl) || 120));
        const now = this.now();
        this.playlistTokens.delete(key);
        this.playlistTokens.set(key, { value: config.token, renewAt: now + ttl * 500, validUntil: now + ttl * 900 });
        this.prune();
        return config.token;
      })();
      this.playlistTokenLoads.set(key, load);
    }
    try { return await load; }
    catch (error) {
      // A forced retry must never reuse the token that the edge just rejected,
      // even when it shares an in-flight renewal with another request.
      if (!force && cached && cached.validUntil > this.now()) {
        cached.renewAt = Math.min(cached.validUntil, this.now() + 3000);
        return cached.value;
      }
      throw error;
    } finally {
      if (this.playlistTokenLoads.get(key) === load) this.playlistTokenLoads.delete(key);
    }
  }

  async requestPlaylist(source, edgeOrigin, feedId, auth) {
    assertAllowedMediaUrl(source, edgeOrigin, feedId);
    if (!auth || feedId !== DEFAULT_FEED || new URL(source).origin !== auth.origin) {
      return this.request(source, PLAYLIST_LIMIT, url => assertAllowedMediaUrl(url.href, edgeOrigin, feedId), mediaProfile(feedId));
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.playlistToken(auth, attempt > 0);
      const url = new URL(source);
      url.searchParams.set('t', token);
      url.searchParams.set('_', String(this.now()));
      try {
        return await this.request(url.href, PLAYLIST_LIMIT, destination => {
          assertAllowedMediaUrl(destination.href, edgeOrigin, feedId);
          if (destination.origin !== auth.origin) throw new ProviderError('The authorized playlist redirected outside its edge.', 'BLOCKED_SOURCE');
        }, 'stream-playlist');
      } catch (error) {
        if (error.upstreamStatus !== 403) throw error;
        const key = `${auth.origin}\n${auth.slug}`;
        if (this.playlistTokens.get(key)?.value === token) this.playlistTokens.delete(key);
        if (attempt > 0) throw error;
      }
    }
  }

  removeResource(token) {
    const resource = this.resources.get(token);
    if (!resource) return;
    this.resources.delete(token);
    this.resourceKeys.delete(resource.key);
    const cached = this.byteCache.get(token);
    if (cached) { this.cachedBytes -= cached.body.length; this.byteCache.delete(token); }
  }

  prune() {
    const now = this.now();
    for (const [key, entry] of this.playlistTokens) if (entry.validUntil <= now) this.playlistTokens.delete(key);
    while (this.playlistTokens.size > 64) this.playlistTokens.delete(this.playlistTokens.keys().next().value);
    for (const [token, entry] of this.resources) if (entry.expires <= now) this.removeResource(token);
    for (const [token, entry] of this.byteCache) {
      if (entry.expires <= now) { this.cachedBytes -= entry.body.length; this.byteCache.delete(token); }
    }
    while (this.resources.size > this.maxResources) this.removeResource(this.resources.keys().next().value);
    while (this.cachedBytes > this.maxCacheBytes && this.byteCache.size) {
      const [token, entry] = this.byteCache.entries().next().value;
      this.cachedBytes -= entry.body.length;
      this.byteCache.delete(token);
    }
  }

  register(url, kind, edgeOrigin, channelId, feedId = DEFAULT_FEED, playlistAuth = null) {
    const remote = assertAllowedMediaUrl(url, edgeOrigin, feedId);
    const key = `${channelId}\n${feedId}\n${kind}\n${remote.href}\n${edgeOrigin}`;
    const existing = this.resourceKeys.get(key);
    const token = existing && this.resources.has(existing) ? existing : crypto.randomBytes(24).toString('base64url');
    this.resources.delete(token);
    this.resources.set(token, { key, url: remote.href, kind, edgeOrigin, channelId, feedId, playlistAuth, expires: this.now() + this.tokenTtlMs });
    this.resourceKeys.set(key, token);
    this.prune();
    return `/media/${token}`;
  }

  rewrite(body, baseUrl, edgeOrigin, channelId, feedId = DEFAULT_FEED, playlistAuth = null) {
    return rewritePlaylist(body.toString('utf8'), baseUrl, (url, kind) => this.register(url, kind, edgeOrigin, channelId, feedId, playlistAuth));
  }

  async getPlaylist(id, feedId = defaultFeed(id)) {
    id = String(id);
    if (id === archive.CHANNEL_ID) throw new ProviderError('This archive channel uses file playback.', 'UNSUPPORTED_PLAYBACK', 400);
    this.feed(id, feedId);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const source = await this.sourceFor(id, attempt > 0, feedId);
      const edgeOrigin = feedId === 'cdnlive'
        ? Object.freeze({ origin: new URL(source).origin, sourceId: new URL(source).pathname.match(/^\/secure\/api\/v1\/([a-f0-9]{24})\/playlist\.m3u8$/)[1] })
        : new URL(source).origin;
      const auth = this.sourceCache.get(`${id}\n${feedId}`)?.playlistAuth;
      try {
        const response = await this.requestPlaylist(source, edgeOrigin, feedId, auth);
        return { body: Buffer.from(this.rewrite(response.body, response.url, edgeOrigin, id, feedId, auth)), contentType: 'application/vnd.apple.mpegurl' };
      } catch (error) {
        if (auth && error.upstreamStatus === 403) {
          // Token recovery was already bounded above. A later tune should also
          // resolve a fresh edge instead of pinning a relocated feed in cache.
          this.sourceCache.delete(`${id}\n${feedId}`);
          throw error;
        }
        // A short-lived source URL may have expired before its cache entry.
        if (attempt > 0 || ![401, 403, 404, 410].includes(error.upstreamStatus)) throw error;
        this.sourceCache.delete(`${id}\n${feedId}`);
      }
    }
  }

  async getMedia(token) {
    this.prune();
    const entry = this.resources.get(token);
    if (!entry) throw new ProviderError('This stream link expired. Select the channel again.', 'EXPIRED_RESOURCE', 410);
    const cached = this.byteCache.get(token);
    if (cached && cached.expires > this.now()) return cached;
    if (this.pending.has(token)) return this.pending.get(token);
    const load = (async () => {
      const result = entry.kind === 'playlist'
        ? await this.requestPlaylist(entry.url, entry.edgeOrigin, entry.feedId, entry.playlistAuth)
        : await this.request(entry.url, MEDIA_LIMIT, url => assertAllowedMediaUrl(url.href, entry.edgeOrigin, entry.feedId), mediaProfile(entry.feedId));
      const looksLikePlaylist = result.body.subarray(0, 64).toString('utf8').replace(/^\uFEFF/, '').startsWith('#EXTM3U');
      if (entry.kind === 'playlist' || looksLikePlaylist) {
        if (result.body.length > PLAYLIST_LIMIT) throw new ProviderError('The playlist exceeded the size limit.', 'RESPONSE_TOO_LARGE');
        return { body: Buffer.from(this.rewrite(result.body, result.url, entry.edgeOrigin, entry.channelId, entry.feedId, entry.playlistAuth)), contentType: 'application/vnd.apple.mpegurl' };
      }
      let body = result.body;
      let contentType = 'application/octet-stream';
      if (entry.kind === 'segment') {
        const { unwrapSegment } = require('./unwrap.cjs');
        try { body = unwrapSegment(body); }
        catch { throw new ProviderError('The provider returned an unsupported video segment. Try the channel again.', 'INVALID_SEGMENT'); }
        contentType = body.length > 0 && body[0] === 0x47 ? 'video/mp2t' : 'video/mp4';
      }
      const output = { body, contentType, expires: this.now() + 30_000 };
      if (this.resources.has(token) && body.length <= this.maxCacheBytes) {
        const previous = this.byteCache.get(token);
        if (previous) this.cachedBytes -= previous.body.length;
        this.byteCache.set(token, output);
        this.cachedBytes += body.length;
        this.prune();
      }
      return output;
    })();
    this.pending.set(token, load);
    try { return await load; } finally { this.pending.delete(token); }
  }
}

module.exports = { ChannelProvider, ProviderError, parseSourceUrl, parseCastEmbedUrl, rewritePlaylist, assertAllowedMediaUrl, isPublicAddress, readBounded, channels, HTML_LIMIT, PLAYLIST_LIMIT, MEDIA_LIMIT };
