import {
  BUILTIN_SOURCES,
  buildSourceUrl,
  cleanApi,
  isAllowedRelayTarget,
  isValidSourceUrl,
  slugId,
} from './shared/sources.js';
import {
  clampIndex,
  mergeItems,
  normalizeItem,
  parseJSONLoose,
  playableLines,
} from './shared/parse.js';

const BASE_URL = new URL('./', window.location.href);
// 静态托管（GitHub Pages）没有 Pages Function 时，目录 JSON 回退到只读公共中转；视频始终由手机直连 CDN。
const FORCE_PUBLIC_RELAY = (document.querySelector('meta[name="yingku-relay-mode"]')?.content || '') === 'public';
const STATIC_HOSTING = FORCE_PUBLIC_RELAY || /\.github\.io$/i.test(window.location.hostname);
const PUBLIC_RELAY_BUILDERS = [
  (target) => 'https://scorsbackup.pages.dev/scors?url=' + encodeURIComponent(target),
  (target) => 'https://scors.scriptcraft.workers.dev/scors?url=' + encodeURIComponent(target),
];
const STORAGE = {
  prefs: 'yk.light.v1.sourcePrefs',
  custom: 'yk.light.v1.customSources',
  favorites: 'yk.light.v1.favorites',
  history: 'yk.light.v1.history',
  playFailures: 'yk.light.v1.playFailures',
};
const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const firstChar = (text) => String(text || '影').trim().slice(0, 1) || '影';

function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}
function writeStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 无痕模式或容量不足时仍可继续使用 */ }
}
function isPlainObject(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }

const savedPrefs = readStorage(STORAGE.prefs, {});
const sourcePrefs = isPlainObject(savedPrefs) ? savedPrefs : {};
const savedCustom = readStorage(STORAGE.custom, []);
const customSources = Array.isArray(savedCustom)
  ? savedCustom.filter((source) => source && source.id && source.name && isValidSourceUrl(source.api) && /^https:\/\//i.test(source.api)).map((source) => ({ id: String(source.id), name: String(source.name), api: cleanApi(source.api) }))
  : [];
const savedFavorites = readStorage(STORAGE.favorites, []);
const savedHistory = readStorage(STORAGE.history, []);
const validRef = (entry) => entry && typeof entry === 'object' && entry.sourceId && entry.id !== undefined && entry.title;

const state = {
  tab: 'discover',
  sources: [],
  customSources,
  feedItems: [],
  feedLoaded: false,
  feedLoading: false,
  mode: 'feed',
  searchQuery: '',
  results: [],
  detail: null,
  player: null,
  favorites: Array.isArray(savedFavorites) ? savedFavorites.filter(validRef) : [],
  history: Array.isArray(savedHistory) ? savedHistory.filter(validRef) : [],
  sourceStatus: {},
  fetchSerial: 0,
  openSheet: null,
  toastTimer: 0,
  historyPersistAt: 0,
};
const DESKTOP = Boolean(window.yingkuDesktop && window.yingkuDesktop.isDesktop);
let hlsInstance = null;
if (DESKTOP) document.documentElement.classList.add('is-desktop');

/* ------------------------------------------------------------------ */
/* 片源与接口                                                          */
/* ------------------------------------------------------------------ */
function rebuildSources() {
  const builtins = BUILTIN_SOURCES.map((source) => ({
    ...source,
    api: cleanApi(source.api),
    custom: false,
    enabled: Object.prototype.hasOwnProperty.call(sourcePrefs, source.id) ? Boolean(sourcePrefs[source.id]) : Boolean(source.enabled),
  }));
  const customs = state.customSources.map((source) => ({
    ...source,
    relay: false,
    custom: true,
    enabled: Object.prototype.hasOwnProperty.call(sourcePrefs, source.id) ? Boolean(sourcePrefs[source.id]) : true,
  }));
  state.sources = builtins.concat(customs);
}
function enabledSources() { return state.sources.filter((source) => source.enabled); }
function findSource(id) { return state.sources.find((source) => source.id === id) || null; }

function statusText(status) {
  if (!status) return '未检测';
  if (status.ok === null) return '连接中…';
  if (status.ok) return status.message && status.message.indexOf('测速') === 0 ? status.message : (status.ms || 0) + ' ms';
  return status.message || '不可用';
}
function viaLabel(via) {
  if (via === 'public') return '公共只读中转';
  if (via === 'own') return '同源目录转发';
  if (via === 'direct') return '浏览器直连';
  return '目录接口';
}
function shortError(message) {
  const text = String(message || '请求失败');
  if (/Failed to fetch|Load failed|NetworkError|跨域/.test(text)) return '浏览器直连受限';
  if (/HTTP 404|Not Found/.test(text)) return '404 未部署函数';
  if (/请求超时/.test(text)) return '超时';
  if (/403/.test(text)) return '不在转发白名单';
  return text.length > 14 ? text.slice(0, 13) + '…' : text;
}

function updateHeaderSub() {
  const count = enabledSources().length;
  $('headerSub').textContent = count ? count + ' 个片源 · 视频直连' : '尚未启用片源';
}
function updateSourceStrip() {
  const strip = $('sourceStrip');
  strip.replaceChildren();
  const enabled = enabledSources();
  if (!enabled.length) {
    const button = el('button', 'source-chip fail');
    button.type = 'button';
    button.append(el('span', 'dot'), document.createTextNode('未启用片源 · 点此设置'));
    button.addEventListener('click', () => openSheet('sourcesSheet'));
    strip.appendChild(button);
    return;
  }
  for (const source of enabled) {
    const status = state.sourceStatus[source.id];
    const cls = !status || status.ok === null ? 'pending' : status.ok ? 'ok' : 'fail';
    const button = el('button', 'source-chip ' + (status && status.ok === false ? 'fail' : cls));
    button.type = 'button';
    button.append(el('span', 'dot'), document.createTextNode(source.name + (status && status.ok === false ? ' · 离线' : '')));
    button.title = source.name + '：' + statusText(status);
    button.setAttribute('aria-label', source.name + '，' + statusText(status) + '，打开片源管理');
    button.addEventListener('click', () => openSheet('sourcesSheet'));
    strip.appendChild(button);
  }
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error && error.name === 'AbortError') throw new Error('请求超时');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, timeoutMs) {
  let response;
  try {
    response = await fetchWithTimeout(url, { headers: { Accept: 'application/json,text/plain,*/*' } }, timeoutMs || 13500);
  } catch (error) {
    if (error && error.message === '请求超时') throw error;
    throw new Error('网络请求失败（跨域或离线）');
  }
  let text = '';
  try { text = await response.text(); } catch { throw new Error('读取接口响应失败'); }
  if (!response.ok) {
    let message = 'HTTP ' + response.status;
    try {
      const data = parseJSONLoose(text);
      if (data && data.error) message = data.error;
    } catch { /* 非 JSON 错误页直接保留 HTTP 状态 */ }
    throw new Error(message);
  }
  return parseJSONLoose(text);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 静态托管下使用只读公共中转；单次遇到 429/5xx 时短暂退避重试，再切换下一个中转。 */
async function fetchPublicRelayJson(target, timeoutMs) {
  let lastError = null;
  for (const build of PUBLIC_RELAY_BUILDERS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await fetchJson(build(target), timeoutMs || 13000);
      } catch (error) {
        lastError = error;
        const message = String(error && error.message ? error.message : '');
        if (attempt === 0 && /(^|\s)(429|5\d\d)(\s|$)|请求超时|网络请求失败/.test(message)) { await sleep(900); continue; }
        break;
      }
    }
  }
  throw lastError || new Error('公共只读中转不可用');
}

/** 内置源优先同源 Pages Function（若可用）；静态 GitHub Pages 或同源函数失败时回退公共只读中转。自定义源先浏览器直连。 */
async function querySource(source, params, timeoutMs) {
  const target = buildSourceUrl(source.api, { ac: 'detail', ...params });
  const relayUrl = new URL('api/proxy?url=' + encodeURIComponent(target), BASE_URL).toString();
  const endpoints = [];
  if (source.relay) {
    if (!STATIC_HOSTING) endpoints.push({ type: 'own', url: relayUrl });
    endpoints.push({ type: 'public', target });
  } else {
    endpoints.push({ type: 'direct', url: target });
    if (isAllowedRelayTarget(target)) {
      if (!STATIC_HOSTING) endpoints.push({ type: 'own', url: relayUrl });
      endpoints.push({ type: 'public', target });
    }
  }
  let lastError = null;
  for (const endpoint of endpoints) {
    try {
      const data = endpoint.type === 'public'
        ? await fetchPublicRelayJson(endpoint.target, timeoutMs || 13500)
        : await fetchJson(endpoint.url, timeoutMs || 13500);
      if (!data || !Array.isArray(data.list)) throw new Error('接口返回格式异常');
      const items = data.list.map((raw) => normalizeItem(raw, source)).filter(Boolean);
      return { items, via: endpoint.type };
    } catch (error) { lastError = error; }
  }
  const message = String(lastError && lastError.message ? lastError.message : '请求失败');
  let friendly = message;
  if (/网络请求失败/.test(message)) friendly = STATIC_HOSTING ? '公共只读中转不可用，请稍后再试' : '源站未允许浏览器跨域，当前源无法直连';
  else if (/^HTTP 404/.test(message)) friendly = '同源目录函数未部署（HTTP 404）';
  else if (/^HTTP 5/.test(message)) friendly = '片源服务暂时异常（' + message + '）';
  else if (/^HTTP 429/.test(message)) friendly = '目录中转限流（HTTP 429）';
  throw new Error(friendly);
}

async function loadSourceResult(source, params, timeoutMs) {
  return await querySource(source, params, timeoutMs);
}
async function loadSourceItems(source, params) {
  const result = await querySource(source, params);
  return result.items;
}

/* ------------------------------------------------------------------ */
/* 片源测速：搜索排序用，读取 HLS 首个分片或直链视频的前 96KB            */
/* ------------------------------------------------------------------ */
const sourceSpeedCache = new Map();
const SPEED_CACHE_OK_MS = 5 * 60 * 1000;
const SPEED_CACHE_FAIL_MS = 45 * 1000;

function formatSpeed(kbps) {
  const value = Number(kbps) || 0;
  if (value >= 1024) return (value / 1024).toFixed(1).replace(/\.0$/, '') + ' MB/s';
  return Math.max(1, Math.round(value)) + ' KB/s';
}

function pickHlsVariant(text, baseUrl) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim());
  for (let index = 0; index < lines.length; index++) {
    if (!/^#EXT-X-STREAM-INF/i.test(lines[index])) continue;
    const next = lines.slice(index + 1).find((line) => line && !line.startsWith('#'));
    if (!next) continue;
    try { return new URL(next, baseUrl).toString(); } catch { return null; }
  }
  return null;
}

function pickHlsSegment(text, baseUrl) {
  const line = String(text || '').split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry && !entry.startsWith('#'));
  if (!line) return null;
  try { return new URL(line, baseUrl).toString(); } catch { return null; }
}

async function measureDownloadSpeed(url, signal) {
  if (!/^https:\/\//i.test(url)) throw new Error('非 HTTPS 媒体地址');
  const started = performance.now();
  // 不手工设置 Range 请求头，避免触发额外 CORS 预检；用流式读取到 96KB 后主动取消。
  const response = await fetch(url, { signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const targetBytes = 64 * 1024;
  const maxBytes = 384 * 1024;
  let total = 0;
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    try {
      while (total < maxBytes) {
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value ? chunk.value.byteLength : 0;
        if (total >= targetBytes) break;
      }
    } finally {
      try { await reader.cancel(); } catch { /* 已经结束 */ }
    }
  } else {
    total = (await response.arrayBuffer()).byteLength;
  }
  if (total <= 0) throw new Error('分片为空');
  const ms = Math.max(50, performance.now() - started);
  return { ok: true, kbps: Math.max(1, Math.round(total / (ms / 1000) / 1024)), bytes: total, ms: Math.round(ms) };
}

async function measurePlaybackSpeed(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 5000);
  try {
    let current = String(url || '');
    let playlistMode = /\.m3u8(?:$|[?#])/i.test(current);
    if (!playlistMode && !/\.(?:mp4|webm)(?:$|[?#])/i.test(current)) return { ok: false, kbps: 0 };
    for (let depth = 0; depth < 4; depth++) {
      if (!playlistMode) return await measureDownloadSpeed(current, controller.signal);
      const response = await fetch(current, { signal: controller.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const text = await response.text();
      if (!text.includes('#EXTM3U')) throw new Error('播放列表无效');
      const variant = pickHlsVariant(text, current);
      if (variant) { current = variant; playlistMode = true; continue; }
      const segment = pickHlsSegment(text, current);
      if (!segment) throw new Error('没有分片');
      current = segment;
      playlistMode = false;
    }
    return { ok: false, kbps: 0 };
  } catch (error) {
    return { ok: false, kbps: 0, error: error && error.name === 'AbortError' ? '测速超时' : String(error && error.message ? error.message : error) };
  } finally {
    clearTimeout(timer);
  }
}

async function probeSourceSpeed(sourceId, items) {
  const now = Date.now();
  const cached = sourceSpeedCache.get(sourceId);
  if (cached && now - cached.at < (cached.ok ? SPEED_CACHE_OK_MS : SPEED_CACHE_FAIL_MS)) return cached;
  const target = (items || []).find((item) => item.lines.some((line) => line.playableCount > 0));
  if (!target) return { ok: false, kbps: 0, at: now };
  const line = playableLines(target).slice().sort((a, b) => b.playableCount - a.playableCount)[0];
  const episode = line ? line.episodes.find((entry) => entry.playable) : null;
  if (!episode) return { ok: false, kbps: 0, at: now };
  const measured = await measurePlaybackSpeed(episode.url, 5000);
  const result = { ok: Boolean(measured.ok), kbps: Number(measured.kbps) || 0, bytes: measured.bytes || 0, ms: measured.ms || 0, at: Date.now() };
  sourceSpeedCache.set(sourceId, result);
  return result;
}

function searchEntryHasPlayable(entry) {
  return entry.items.some((item) => item.lines.some((line) => line.playableCount > 0));
}

/** 排序优先级：有可播直链 > 实测播放速度高 > 测速失败时接口响应更快。 */
function rankSearchEntries(entries) {
  return entries.slice().sort((a, b) => {
    const aPlayable = searchEntryHasPlayable(a);
    const bPlayable = searchEntryHasPlayable(b);
    if (aPlayable !== bPlayable) return aPlayable ? -1 : 1;
    if ((b.speedKbps || 0) !== (a.speedKbps || 0)) return (b.speedKbps || 0) - (a.speedKbps || 0);
    return (a.ms || 1e9) - (b.ms || 1e9);
  });
}

/* ------------------------------------------------------------------ */
/* 发现页 / 搜索                                                       */
/* ------------------------------------------------------------------ */
function setFeedHeader(title, eyebrow) {
  $('feedTitle').textContent = title;
  $('feedEyebrow').textContent = eyebrow;
}
function setRefreshBusy(busy) {
  $('refreshBtn').classList.toggle('is-spinning', busy);
  $('refreshBtn').disabled = busy;
}
function showNotice(text, kind) {
  const bar = $('noticeBar');
  bar.textContent = text;
  bar.className = 'notice-bar' + (kind === 'info' ? ' info' : '');
  bar.hidden = false;
}
function hideNotice() { $('noticeBar').hidden = true; }
function showFeedEmpty(title, text) {
  $('feedEmptyTitle').textContent = title;
  $('feedEmptyText').textContent = text;
  $('feedEmpty').hidden = false;
}
function hideFeedEmpty() { $('feedEmpty').hidden = true; }

function renderSkeletons(grid, count) {
  grid.replaceChildren();
  grid.hidden = false;
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < count; index++) {
    const card = el('div', 'skeleton-card');
    card.append(el('div', 'sk-poster'), el('div', 'sk-line'), el('div', 'sk-line short'));
    fragment.appendChild(card);
  }
  grid.appendChild(fragment);
}

function posterCandidates(item) {
  const list = [];
  const add = (url) => { if (url && !list.includes(url)) list.push(url); };
  add(item.poster);
  if (STATIC_HOSTING) {
    const original = item.posterSource || item.poster;
    if (original) add('https://scorsbackup.pages.dev/scors?url=' + encodeURIComponent(original));
  }
  return list;
}

function makePoster(item) {
  const poster = el('span', 'poster');
  const fallback = el('span', 'poster-fallback', firstChar(item.title));
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  fallback.hidden = false;
  image.hidden = true;
  const candidates = posterCandidates(item);
  let candidateIndex = 0;
  const tryNextPoster = () => {
    if (candidateIndex >= candidates.length) { image.hidden = true; fallback.hidden = false; return; }
    image.src = candidates[candidateIndex++];
  };
  image.addEventListener('load', () => { image.hidden = false; fallback.hidden = true; });
  image.addEventListener('error', () => { image.hidden = true; fallback.hidden = false; tryNextPoster(); });
  tryNextPoster();
  poster.append(image, fallback);
  if (item.remarks) poster.appendChild(el('span', 'poster-badge', item.remarks));
  const hasSpeed = Number(item.speedKbps) > 0;
  if (item.score && !hasSpeed) poster.appendChild(el('span', 'poster-score', Number(item.score).toFixed(1)));
  if (hasSpeed) poster.appendChild(el('span', 'poster-speed', '⚡ ' + formatSpeed(item.speedKbps)));
  return poster;
}

function createMediaCard(item, onClick) {
  const card = el('button', 'media-card');
  card.type = 'button';
  card.setAttribute('aria-label', item.title + (item.remarks ? '，' + item.remarks : ''));
  card.appendChild(makePoster(item));
  card.appendChild(el('span', 'card-title', item.title));
  const meta = [item.year, item.type || item.sourceName].filter(Boolean).join(' · ');
  card.appendChild(el('span', 'card-meta', meta || '影片'));
  card.addEventListener('click', () => onClick(item));
  return card;
}

function renderMediaGrid(grid, items, onClick) {
  grid.replaceChildren();
  grid.hidden = false;
  const fragment = document.createDocumentFragment();
  for (const item of items) fragment.appendChild(createMediaCard(item, onClick));
  grid.appendChild(fragment);
}

function goodSourceCount(enabled) {
  return enabled.filter((source) => state.sourceStatus[source.id] && state.sourceStatus[source.id].ok).length;
}

function renderFeedCached() {
  state.mode = 'feed';
  state.searchQuery = '';
  $('searchClear').hidden = true;
  setFeedHeader('最近更新', 'DISCOVER');
  setRefreshBusy(false);
  const grid = $('mediaGrid');
  const enabled = enabledSources();
  const good = goodSourceCount(enabled);
  if (!enabled.length) {
    grid.replaceChildren();
    grid.hidden = true;
    showFeedEmpty('还没有启用片源', '点右上角的设置按钮，在片源管理里开启至少一个片源。');
    showNotice('没有启用片源，当前没有内容可展示。');
    return;
  }
  if (!state.feedItems.length) {
    grid.replaceChildren();
    grid.hidden = true;
    showFeedEmpty('暂时没有内容', '检查网络，或在片源管理里换一个可用片源。');
  } else {
    hideFeedEmpty();
    renderMediaGrid(grid, state.feedItems, (item) => openDetail(item));
  }
  if (!good) showNotice('片源暂时都没有响应。检查网络，或在片源管理里开启备用片源后重试。');
  else if (good < enabled.length) showNotice('已连接 ' + good + '/' + enabled.length + ' 个片源，其余源暂时不可用。', 'info');
  else hideNotice();
}

async function loadFeed(force) {
  if (state.feedLoading && !force) return;
  if (!force && state.feedLoaded && state.mode === 'feed') { renderFeedCached(); return; }
  const serial = ++state.fetchSerial;
  state.mode = 'feed';
  state.searchQuery = '';
  state.feedLoading = true;
  $('searchClear').hidden = true;
  setFeedHeader('最近更新', 'DISCOVER');
  setRefreshBusy(true);
  hideNotice();
  hideFeedEmpty();
  const enabled = enabledSources();
  const grid = $('mediaGrid');
  for (const source of enabled) state.sourceStatus[source.id] = { ok: null, ms: 0, message: '连接中', count: 0 };
  updateSourceStrip();
  if (!enabled.length) {
    state.feedLoading = false;
    state.feedLoaded = true;
    state.feedItems = [];
    setRefreshBusy(false);
    renderFeedCached();
    return;
  }
  renderSkeletons(grid, 9);
  const tasks = enabled.map(async (source) => {
    const started = performance.now();
    try {
      const result = await loadSourceResult(source, { pg: 1 });
      const items = result.items;
      state.sourceStatus[source.id] = { ok: true, ms: Math.round(performance.now() - started), message: viaLabel(result.via), count: items.length };
      return items;
    } catch (error) {
      state.sourceStatus[source.id] = { ok: false, ms: Math.round(performance.now() - started), message: shortError(error.message), detail: error.message, count: 0 };
      return [];
    }
  });
  const groups = await Promise.all(tasks);
  if (serial !== state.fetchSerial) return;
  state.feedItems = mergeItems(groups, 72);
  state.feedLoaded = true;
  state.feedLoading = false;
  setRefreshBusy(false);
  updateSourceStrip();
  updateHeaderSub();
  const good = goodSourceCount(enabled);
  if (!good) showNotice('片源暂时都没有响应。可能是网络受限，或同源目录函数没有部署成功。可在片源管理里开启备用片源。');
  else if (good < enabled.length) showNotice('已连接 ' + good + '/' + enabled.length + ' 个片源，其余源暂时不可用；已展示可用结果。', 'info');
  else hideNotice();
  if (!state.feedItems.length) {
    grid.replaceChildren();
    grid.hidden = true;
    showFeedEmpty('片源暂时没有返回内容', '稍后刷新，或点右上角设置，在片源管理里启用备用片源。');
  } else {
    hideFeedEmpty();
    renderMediaGrid(grid, state.feedItems, (item) => openDetail(item));
  }
}

function searchMatches(item, tokens) {
  const haystack = (item.title + ' ' + item.actor + ' ' + item.director).toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

async function runSearch(rawQuery) {
  const query = String(rawQuery || '').trim().replace(/\s+/g, ' ');
  if (!query) { clearSearch(); return; }
  const serial = ++state.fetchSerial;
  state.mode = 'search';
  state.searchQuery = query;
  state.feedLoading = true;
  state.results = [];
  $('searchClear').hidden = false;
  setFeedHeader('“' + query + '”', 'SEARCH RESULTS');
  setRefreshBusy(true);
  hideNotice();
  hideFeedEmpty();
  const grid = $('mediaGrid');
  const enabled = enabledSources();
  for (const source of enabled) state.sourceStatus[source.id] = { ok: null, ms: 0, message: '连接中', count: 0 };
  updateSourceStrip();
  if (!enabled.length) {
    state.feedLoading = false;
    setRefreshBusy(false);
    grid.replaceChildren();
    grid.hidden = true;
    showFeedEmpty('还没有启用片源', '点右上角设置，在片源管理里开启至少一个片源后再搜索。');
    return;
  }
  renderSkeletons(grid, 9);
  const tokens = query.toLowerCase().split(' ').filter(Boolean);
  const tasks = enabled.map(async (source) => {
    const started = performance.now();
    try {
      const result = await loadSourceResult(source, { wd: query, pg: 1 }, 10500);
      const items = result.items;
      const apiMs = Math.round(performance.now() - started);
      const matched = items.filter((item) => searchMatches(item, tokens));
      // 对当前搜索返回的第一条可播影片实测 CDN 下载速度；并发进行，不串行等待。
      const probe = matched.length ? await probeSourceSpeed(source.id, matched) : { ok: false, kbps: 0 };
      state.sourceStatus[source.id] = {
        ok: true,
        ms: apiMs,
        message: probe.ok ? '测速 ' + formatSpeed(probe.kbps) : viaLabel(result.via),
        count: matched.length,
      };
      return { source, items: matched, ms: apiMs, speedKbps: probe.ok ? probe.kbps : 0 };
    } catch (error) {
      state.sourceStatus[source.id] = { ok: false, ms: Math.round(performance.now() - started), message: shortError(error.message), detail: error.message, count: 0 };
      return { source, items: [], ms: 0, speedKbps: 0 };
    }
  });
  const entries = await Promise.all(tasks);
  if (serial !== state.fetchSerial) return;
  const ranked = rankSearchEntries(entries);
  state.results = mergeItems(ranked.map((entry) => entry.items.map((item) => ({ ...item, speedKbps: entry.speedKbps || 0 }))), 60);
  state.feedLoading = false;
  setRefreshBusy(false);
  updateSourceStrip();
  const good = goodSourceCount(enabled);
  const measured = state.results.some((item) => item.speedKbps > 0);
  if (!good) showNotice('搜索失败：已启用的片源都没有响应。检查网络，或启用备用片源后再试。');
  else if (!state.results.length && good < enabled.length) showNotice('部分片源请求失败，暂时没有匹配结果；可以启用备用片源再搜。');
  else if (measured) showNotice('已按首条可播线路的实测下载速度从快到慢排序；卡片左下角为测速结果，测速受限的源按接口响应速度排后。' + (good < enabled.length ? ' 本次 ' + good + '/' + enabled.length + ' 个片源响应。' : ''), 'info');
  else hideNotice();
  if (!state.results.length) {
    grid.replaceChildren();
    grid.hidden = true;
    showFeedEmpty('没有找到“' + query + '”', '换一个更短的关键词，或者到片源管理里开启更多备用源。');
  } else {
    hideFeedEmpty();
    renderMediaGrid(grid, state.results, (item) => openDetail(item));
  }
}

function clearSearch() {
  $('searchInput').value = '';
  $('searchClear').hidden = true;
  state.fetchSerial++;
  state.feedLoading = false;
  setRefreshBusy(false);
  if (state.feedLoaded) {
    renderFeedCached();
  } else {
    state.mode = 'feed';
    state.searchQuery = '';
    loadFeed(true);
  }
}

/* ------------------------------------------------------------------ */
/* 收藏 / 历史                                                         */
/* ------------------------------------------------------------------ */
function refKey(entry) { return entry.sourceId + ':' + String(entry.id); }
function findHistory(item) {
  return state.history.find((entry) => entry.sourceId === item.sourceId && String(entry.id) === String(item.id)) || null;
}
function isFavorite(item) {
  return state.favorites.some((entry) => entry.sourceId === item.sourceId && String(entry.id) === String(item.id));
}

function updateFavBadge() {
  const badge = $('favBadge');
  const count = state.favorites.length;
  badge.hidden = count === 0;
  badge.textContent = count > 99 ? '99+' : String(count);
}
function updateStats() {
  $('statFavCount').textContent = String(state.favorites.length);
  $('statHistoryCount').textContent = String(state.history.length);
  $('statSourceCount').textContent = String(enabledSources().length);
  updateFavBadge();
}
function persistHistory() { writeStorage(STORAGE.history, state.history); }

function toggleFavorite() {
  const detail = state.detail;
  if (!detail) return;
  const item = detail.item;
  if (isFavorite(item)) {
    state.favorites = state.favorites.filter((entry) => !(entry.sourceId === item.sourceId && String(entry.id) === String(item.id)));
    showToast('已取消收藏');
  } else {
    state.favorites.unshift({
      sourceId: item.sourceId,
      id: String(item.id),
      title: item.title,
      poster: item.poster,
      posterSource: item.posterSource || item.poster,
      year: item.year,
      remarks: item.remarks,
      type: item.type,
      addedAt: Date.now(),
    });
    showToast('已收藏');
  }
  writeStorage(STORAGE.favorites, state.favorites);
  renderDetail();
  updateStats();
  if (state.tab === 'favorites') renderFavorites();
}

function createThumb(entry) {
  const thumb = el('span', 'history-thumb');
  const fallback = el('span', 'poster-fallback', firstChar(entry.title));
  const image = document.createElement('img');
  image.alt = '';
  image.loading = 'lazy';
  image.referrerPolicy = 'no-referrer';
  fallback.hidden = false;
  image.hidden = true;
  const candidates = posterCandidates(entry);
  let candidateIndex = 0;
  const tryNextThumb = () => {
    if (candidateIndex >= candidates.length) { image.hidden = true; fallback.hidden = false; return; }
    image.src = candidates[candidateIndex++];
  };
  image.addEventListener('load', () => { image.hidden = false; fallback.hidden = true; });
  image.addEventListener('error', () => { image.hidden = true; fallback.hidden = false; tryNextThumb(); });
  tryNextThumb();
  thumb.append(image, fallback);
  return thumb;
}

function relativeTime(timestamp) {
  const diff = Math.max(0, Date.now() - Number(timestamp || 0));
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
  if (diff < 7 * 86400000) return Math.floor(diff / 86400000) + ' 天前';
  const date = new Date(Number(timestamp));
  return (date.getMonth() + 1) + '月' + date.getDate() + '日';
}
function formatTime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h > 0 ? h + ':' + two(m) + ':' + two(s) : two(m) + ':' + two(s);
}

/** 集名归一化：忽略空格、全角数字和常见标点，让“第02集”和“第2集”能对上。 */
function normalizeEpisodeName(value) {
  return String(value || '').toLowerCase()
    .replace(/[\s\u3000·:：._\-—()（）[\]【】]/g, '')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}
function episodeNumber(value) {
  const match = normalizeEpisodeName(value).match(/\d+/);
  return match ? Number(match[0]) : null;
}
/** 先按集名，再按数字集号，最后按播放顺序（兼容“正片/HD”等不同命名）。 */
function matchEpisode(episodes, name, ordinal) {
  if (!Array.isArray(episodes) || !episodes.length) return null;
  const key = normalizeEpisodeName(name);
  if (key) {
    const exact = episodes.find((episode) => normalizeEpisodeName(episode.name) === key);
    if (exact) return exact;
  }
  const number = episodeNumber(name);
  if (number !== null) {
    const byNumber = episodes.find((episode) => episodeNumber(episode.name) === number);
    if (byNumber) return byNumber;
  }
  if (Number.isInteger(ordinal) && ordinal >= 0 && ordinal < episodes.length) return episodes[ordinal];
  return null;
}
function findRememberedEpisode(episodes, historyEntry) {
  if (!historyEntry || !Array.isArray(episodes) || !episodes.length) return null;
  let ordinal = -1;
  if (historyEntry.epOrdinal !== undefined && historyEntry.epOrdinal !== null && Number.isInteger(Number(historyEntry.epOrdinal))) ordinal = Number(historyEntry.epOrdinal);
  else if (Number.isInteger(Number(historyEntry.epIndex))) ordinal = Number(historyEntry.epIndex);
  return matchEpisode(episodes, historyEntry.epName, ordinal);
}

function renderHistory() {
  const list = $('historyList');
  list.replaceChildren();
  const has = state.history.length > 0;
  $('historyEmpty').hidden = has;
  $('clearHistoryBtn').disabled = !has;
  $('clearHistoryBtn').style.visibility = has ? 'visible' : 'hidden';
  if (!has) return;
  const fragment = document.createDocumentFragment();
  for (const entry of state.history.slice(0, 30)) {
    const button = el('button', 'history-item');
    button.type = 'button';
    button.appendChild(createThumb(entry));
    const copy = el('span', 'history-copy');
    copy.appendChild(el('span', 'history-title', entry.title));
    let meta = entry.epName || ('第 ' + (Number(entry.epIndex) + 1) + ' 集');
    if (entry.lineLabel) meta += ' · ' + entry.lineLabel;
    if (Number(entry.position) > 60) meta += ' · 看到 ' + formatTime(entry.position);
    copy.appendChild(el('span', 'history-meta', meta));
    button.appendChild(copy);
    button.appendChild(el('span', 'history-time', relativeTime(entry.updatedAt)));
    button.addEventListener('click', () => openRef(entry, true));
    fragment.appendChild(button);
  }
  list.appendChild(fragment);
}

function renderFavorites() {
  const grid = $('favGrid');
  const has = state.favorites.length > 0;
  $('favEmpty').hidden = has;
  $('favGrid').hidden = !has;
  $('favCount').textContent = has ? '共 ' + state.favorites.length + ' 部 · 点一下继续查看' : '收藏喜欢的影片，之后从这里继续看。';
  if (!has) { grid.replaceChildren(); return; }
  renderMediaGrid(grid, state.favorites, (entry) => openRef(entry, false));
  updateFavBadge();
}

let openingRefKey = null;
async function openRef(ref, thenPlay) {
  const key = refKey(ref);
  if (openingRefKey === key) { showToast('正在打开，请稍候…'); return; }
  const source = findSource(ref.sourceId);
  if (!source) { showToast('这部片所属的片源已被移除，请换一个片源重新找片'); return; }
  openingRefKey = key;
  showToast('正在读取影片信息…', 900);
  try {
    let list = [];
    let item = null;
    try {
      const byId = await loadSourceItems(source, { ids: String(ref.id) });
      list = byId;
      item = byId.find((entry) => String(entry.id) === String(ref.id)) || null;
    } catch { /* 某些源不支持 ids 参数，回退到片名搜索 */ }
    if (!item) {
      const byName = await loadSourceItems(source, { wd: ref.title, pg: 1 });
      list = byName;
      item = byName.find((entry) => String(entry.id) === String(ref.id))
        || byName.find((entry) => entry.title === ref.title)
        || byName.find((entry) => entry.title.includes(ref.title) || ref.title.includes(entry.title))
        || null;
    }
    if (!item) throw new Error('片源里已找不到这部片，可能已下架');
    const detail = openDetail(item, { lineIndex: Number.isInteger(ref.lineIndex) ? ref.lineIndex : null });
    if (thenPlay && detail && state.detail && state.detail.lineIndex !== null) {
      const line = state.detail.lines.find((entry) => entry.index === state.detail.lineIndex);
      if (line) {
        const episodes = line.episodes.filter((entry) => entry.playable);
        const remembered = findRememberedEpisode(episodes, ref);
        const targetEpisode = remembered || episodes[0];
        if (targetEpisode) {
          openPlayer(item, line.index, targetEpisode.index, { resumePosition: remembered ? Number(ref.position) || 0 : 0 });
        }
      }
    }
  } catch (error) {
    showToast('读取失败：' + (error && error.message ? error.message : '请稍后再试'));
  } finally {
    openingRefKey = null;
  }
}

/* ------------------------------------------------------------------ */
/* 详情                                                                */
/* ------------------------------------------------------------------ */
function chooseDetailLine(item, preferredIndex, historyEntry) {
  const lines = playableLines(item);
  if (!lines.length) return null;
  let line = Number.isInteger(preferredIndex) ? lines.find((entry) => entry.index === preferredIndex) : null;
  if (!line && historyEntry) line = lines.find((entry) => entry.index === historyEntry.lineIndex);
  if (!line) {
    // 选集最多的直链线路通常是主线路
    line = lines.slice().sort((a, b) => b.playableCount - a.playableCount)[0];
  }
  return line ? line.index : null;
}

function openDetail(item, options) {
  const opts = options || {};
  const lines = playableLines(item);
  const historyEntry = findHistory(item);
  const lineIndex = chooseDetailLine(item, opts.lineIndex, historyEntry);
  state.detail = { item, lines, lineIndex };
  renderDetail();
  const view = $('detailView');
  view.classList.add('is-open');
  view.setAttribute('aria-hidden', 'false');
  $('detailScroll').scrollTop = 0;
  syncBodyLock();
  return state.detail;
}

function closeDetail() {
  if (state.player) return;
  $('detailView').classList.remove('is-open');
  $('detailView').setAttribute('aria-hidden', 'true');
  state.detail = null;
  syncBodyLock();
}

function addInfoRow(container, label, value) {
  if (!value) return;
  const row = el('div', 'info-row');
  row.append(el('span', 'info-label', label), el('span', 'info-value', value));
  container.appendChild(row);
}

function renderDetail() {
  const detail = state.detail;
  if (!detail) return;
  const item = detail.item;
  const lines = detail.lines;
  const img = $('detailPoster');
  const fallback = $('detailPosterFallback');
  img.hidden = true;
  fallback.hidden = false;
  fallback.textContent = firstChar(item.title);
  const backdrop = $('detailBackdrop');
  backdrop.style.backgroundImage = 'none';
  const detailCandidates = posterCandidates(item);
  let detailCandidateIndex = 0;
  const tryNextDetailPoster = () => {
    if (detailCandidateIndex >= detailCandidates.length) {
      img.hidden = true;
      fallback.hidden = false;
      backdrop.style.backgroundImage = 'none';
      return;
    }
    const posterUrl = detailCandidates[detailCandidateIndex++];
    img.onload = () => { img.hidden = false; fallback.hidden = true; backdrop.style.backgroundImage = 'url(' + JSON.stringify(posterUrl) + ')'; };
    img.onerror = () => { img.hidden = true; fallback.hidden = false; tryNextDetailPoster(); };
    img.src = posterUrl;
  };
  tryNextDetailPoster();

  const badges = $('detailBadges');
  badges.replaceChildren();
  if (item.remarks) badges.appendChild(el('span', 'badge hot', item.remarks));
  if (item.year) badges.appendChild(el('span', 'badge', item.year));
  if (item.area) badges.appendChild(el('span', 'badge', item.area));
  if (item.type) badges.appendChild(el('span', 'badge', item.type));
  if (!badges.childNodes.length) badges.appendChild(el('span', 'badge', item.sourceName));
  $('detailTitle').textContent = item.title;
  const metaParts = [item.area, item.type, item.lang].filter(Boolean);
  $('detailMeta').textContent = metaParts.length ? metaParts.join(' · ') : item.sourceName;
  const score = $('detailScore');
  score.hidden = !item.score;
  score.textContent = item.score ? '★ ' + Number(item.score).toFixed(1) : '';

  const tags = $('detailTags');
  tags.replaceChildren();
  const seenTags = new Set();
  for (const value of [item.type, item.area, item.lang, item.remarks, item.year ? item.year + ' 年' : '']) {
    if (!value || seenTags.has(value)) continue;
    seenTags.add(value);
    tags.appendChild(el('span', 'tag', value));
  }
  $('detailBlurb').textContent = item.blurb || '暂无简介，直接选集开始播放。';

  const favorite = isFavorite(item);
  const favButton = $('favToggleBtn');
  favButton.classList.toggle('is-active', favorite);
  favButton.setAttribute('aria-pressed', favorite ? 'true' : 'false');
  $('favToggleLabel').textContent = favorite ? '已收藏' : '收藏';

  const info = $('detailInfo');
  info.replaceChildren();
  addInfoRow(info, '片源', item.sourceName + (item.alternates && item.alternates.length ? ' · 同片还有 ' + item.alternates.join('、') : ''));
  addInfoRow(info, '测速', Number(item.speedKbps) > 0 ? formatSpeed(item.speedKbps) + ' · 搜索时实测首分片' : '');
  addInfoRow(info, '导演', item.director);
  addInfoRow(info, '主演', item.actor);

  const wrap = $('detailLinesWrap');
  const noPlay = $('detailNoPlay');
  const playButton = $('playFirstBtn');
  if (!lines.length) {
    wrap.hidden = true;
    noPlay.hidden = false;
    noPlay.textContent = '这个片源目前只给出播放页或 HTTP 地址，没有可直接播放的 HTTPS 直链。返回换一个同名片源试试。';
    playButton.disabled = true;
    $('playFirstLabel').textContent = '暂无直连线路';
    return;
  }
  noPlay.hidden = true;
  wrap.hidden = false;
  playButton.disabled = false;
  let line = lines.find((entry) => entry.index === detail.lineIndex);
  if (!line) {
    detail.lineIndex = chooseDetailLine(item, null, null);
    line = lines.find((entry) => entry.index === detail.lineIndex);
  }
  const playableEpisodes = line.episodes.filter((episode) => episode.playable);
  const historyEntry = findHistory(item);
  const rememberedEpisode = findRememberedEpisode(playableEpisodes, historyEntry);

  const lineTabs = $('detailLineTabs');
  lineTabs.replaceChildren();
  for (const option of lines) {
    const tab = el('button', 'chip' + (option.index === line.index ? ' is-active' : ''), option.label + ' · ' + option.playableCount + ' 集');
    tab.type = 'button';
    tab.setAttribute('aria-pressed', option.index === line.index ? 'true' : 'false');
    tab.addEventListener('click', () => {
      if (!state.detail) return;
      state.detail.lineIndex = option.index;
      renderDetail();
    });
    lineTabs.appendChild(tab);
  }
  $('detailLineCount').textContent = lines.length + ' 条直连线路';
  $('detailEpCount').textContent = '共 ' + playableEpisodes.length + ' 集';

  const epGrid = $('detailEpisodeGrid');
  epGrid.replaceChildren();
  for (const episode of playableEpisodes) {
    const active = Boolean(rememberedEpisode && rememberedEpisode.index === episode.index);
    const button = el('button', 'episode-btn' + (active ? ' is-active' : ''), episode.name);
    button.type = 'button';
    button.title = episode.name;
    button.addEventListener('click', () => {
      const resume = active ? Number(historyEntry.position) || 0 : 0;
      openPlayer(item, line.index, episode.index, { resumePosition: resume });
    });
    epGrid.appendChild(button);
  }

  let playEpisode = playableEpisodes[0];
  let resumePosition = 0;
  let canResume = false;
  if (rememberedEpisode) {
    playEpisode = rememberedEpisode;
    resumePosition = Number(historyEntry.position) || 0;
    canResume = true;
  }
  $('playFirstLabel').textContent = canResume ? '继续播放 · ' + playEpisode.name : '播放 · ' + playEpisode.name;
  playButton.onclick = () => openPlayer(item, line.index, playEpisode.index, { resumePosition: canResume ? resumePosition : 0 });
}

/* ------------------------------------------------------------------ */
/* 播放器                                                              */
/* ------------------------------------------------------------------ */
function setPlayerNotice(text) {
  const bar = $('playerNotice');
  if (!text) { bar.hidden = true; return; }
  bar.textContent = text;
  bar.hidden = false;
}
function showVideoOverlay(options) {
  const opts = options || {};
  $('videoOverlay').hidden = false;
  $('videoSpinner').hidden = !opts.spinner;
  $('videoOverlayTitle').textContent = opts.title || '';
  $('videoOverlayText').textContent = opts.text || '';
  const actions = $('videoOverlayActions');
  actions.hidden = !opts.actions;
  if (opts.actions) $('nextLineBtn').hidden = !opts.showNextLine;
}
function hideVideoOverlay() { $('videoOverlay').hidden = true; }

function currentPlayerLine() {
  const player = state.player;
  if (!player) return null;
  return player.lines.find((line) => line.index === player.lineIndex) || null;
}
function currentPlayerPlayableEpisodes() {
  const line = currentPlayerLine();
  return line ? line.episodes.filter((episode) => episode.playable) : [];
}

function saveHistoryEntry(item, line, episode, options) {
  const opts = options || {};
  const entry = {
    sourceId: item.sourceId,
    id: String(item.id),
    title: item.title,
    poster: item.poster,
    year: item.year,
    remarks: item.remarks,
    lineIndex: line.index,
    lineLabel: line.label,
    epIndex: episode.index,
    epOrdinal: Math.max(0, line.episodes.filter((item) => item.playable).findIndex((item) => item.index === episode.index)),
    epName: episode.name,
    position: Number(opts.position) || 0,
    duration: 0,
    updatedAt: Date.now(),
  };
  state.history = [entry, ...state.history.filter((existing) => !(existing.sourceId === item.sourceId && String(existing.id) === String(item.id)))].slice(0, 50);
  state.player.entry = entry;
  persistHistory();
  renderHistory();
  updateStats();
}

function updateHistoryProgress(force) {
  const player = state.player;
  if (!player || !player.entry || player.suppressProgress || player.pendingResume > 0 || player.seekingResume) return;
  const video = $('video');
  const now = Date.now();
  if (!force && now - state.historyPersistAt < 5000) return;
  const time = video.currentTime;
  if (!Number.isFinite(time) || time < 0) return;
  player.entry.position = time;
  player.entry.duration = Number.isFinite(video.duration) ? video.duration : 0;
  player.entry.updatedAt = now;
  const found = state.history.some((entry) => entry.sourceId === player.entry.sourceId && String(entry.id) === String(player.entry.id));
  if (found) {
    state.historyPersistAt = now;
    persistHistory();
  }
}

function updateMediaSession(player, line, episode) {
  if (!('mediaSession' in navigator)) return;
  try {
    if ('MediaMetadata' in window) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: player.item.title,
        artist: '影库 · ' + line.label,
        album: episode.name,
        artwork: player.item.poster ? [{ src: player.item.poster, sizes: '512x512' }] : [],
      });
    }
    navigator.mediaSession.setActionHandler('play', () => { const v = $('video'); const p = v.play(); if (p && p.catch) p.catch(() => {}); });
    navigator.mediaSession.setActionHandler('pause', () => $('video').pause());
    navigator.mediaSession.setActionHandler('seekbackward', () => { const v = $('video'); v.currentTime = Math.max(0, v.currentTime - 10); });
    navigator.mediaSession.setActionHandler('seekforward', () => { const v = $('video'); v.currentTime = Math.min(Number.isFinite(v.duration) ? v.duration : v.currentTime + 10, v.currentTime + 10); });
    navigator.mediaSession.setActionHandler('previoustrack', () => stepEpisode(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => stepEpisode(1));
  } catch { /* 某些浏览器只支持部分 Media Session action */ }
}

function renderPlayerChrome() {
  const player = state.player;
  if (!player) return;
  const line = currentPlayerLine();
  const episodes = currentPlayerPlayableEpisodes();
  const position = episodes.findIndex((episode) => episode.index === player.epIndex);
  const episode = episodes[position] || episodes[0];
  if (!line || !episode) return;
  $('playerTitle').textContent = player.item.title;
  $('playerMeta').textContent = line.label + ' · ' + episode.name;
  $('prevEpBtn').disabled = position <= 0;
  $('nextEpBtn').disabled = position < 0 || position >= episodes.length - 1;
  $('toggleEpisodesBtn').textContent = player.episodesCollapsed ? '展开选集' : '收起选集';
  $('toggleEpisodesBtn').setAttribute('aria-expanded', player.episodesCollapsed ? 'false' : 'true');
  $('playerEpisodesPanel').hidden = Boolean(player.episodesCollapsed);
  $('playerLineSummary').textContent = player.lines.length + ' 条直连线路';
  $('playerEpSummary').textContent = '共 ' + episodes.length + ' 集';

  const lineTabs = $('playerLineTabs');
  lineTabs.replaceChildren();
  for (const option of player.lines) {
    const tab = el('button', 'chip' + (option.index === line.index ? ' is-active' : ''), option.label + ' · ' + option.playableCount + ' 集');
    tab.type = 'button';
    tab.addEventListener('click', () => switchPlayerLine(option.index));
    lineTabs.appendChild(tab);
  }
  const grid = $('playerEpisodeGrid');
  grid.replaceChildren();
  for (const ep of episodes) {
    const button = el('button', 'episode-btn' + (ep.index === episode.index ? ' is-active' : ''), ep.name);
    button.type = 'button';
    button.title = ep.name;
    button.addEventListener('click', () => {
      if (!state.player) return;
      loadPlayerEpisode(ep.index, { resumePosition: 0 });
    });
    grid.appendChild(button);
  }
}

function loadPlayerEpisode(episodeIndex, options) {
  const player = state.player;
  if (!player) return;
  const line = currentPlayerLine();
  if (!line) return;
  const episodes = currentPlayerPlayableEpisodes();
  const episode = episodes.find((entry) => entry.index === episodeIndex) || episodes[0];
  if (!episode) { showToast('这条线路没有可播放的选集'); return; }
  const opts = options || {};
  const resumeAt = Math.max(0, Number(opts.resumePosition) || 0);
  player.epIndex = episode.index;
  player.hasError = false;
  player.suppressProgress = true;
  player.seekingResume = false;
  player.pendingResume = resumeAt > 0.5 ? resumeAt : 0;
  const video = $('video');
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.poster = player.item.poster || '';
  saveHistoryEntry(player.item, line, episode, { position: resumeAt });
  renderPlayerChrome();
  setPlayerNotice('');
  if (player.pendingResume > 0) {
    showVideoOverlay({
      spinner: true,
      title: opts.switchingLine ? '正在接续播放…' : '正在定位播放进度…',
      text: line.label + ' · ' + episode.name + ' · 从 ' + formatTime(resumeAt) + ' 继续',
    });
  } else {
    showVideoOverlay({ spinner: true, title: '正在连接源站…', text: '视频由本机直连 CDN，不经过影库服务器' });
  }
  updateMediaSession(player, line, episode);
  const hlsEpisode = episode.kind === 'hls' || /\.m3u8(?:$|[?#])/i.test(episode.url);
  const nativeHls = Boolean(video.canPlayType('application/vnd.apple.mpegurl') || video.canPlayType('application/x-mpegURL'));
  if (hlsEpisode && !nativeHls) {
    startHlsPlayback(video, player, episode);
    return;
  }
  video.src = episode.url;
  video.load();
  playVideo(video);
}

function playVideo(video) {
  try {
    const promise = video.play();
    if (promise && promise.catch) promise.catch(() => { /* 自动播放被拦截时，保留原生控件让用户点播放 */ });
  } catch { /* 旧版 WebKit */ }
}

function destroyHls() {
  if (!hlsInstance) return;
  const instance = hlsInstance;
  hlsInstance = null;
  try { instance.destroy(); } catch { /* 已销毁 */ }
}

/** 同一片源在本机连续两次播放失败，就自动停用该源（可在片源管理里重新启用）。 */
function notePlaybackFailure(player) {
  if (!player || !player.item) return;
  const sourceId = player.item.sourceId;
  const source = findSource(sourceId);
  if (!source) return;
  const saved = readStorage(STORAGE.playFailures, {});
  const failures = isPlainObject(saved) ? saved : {};
  const previous = isPlainObject(failures[sourceId]) ? failures[sourceId] : { count: 0 };
  const record = {
    count: Number(previous.count || 0) + 1,
    at: Date.now(),
    title: player.item.title,
    line: currentPlayerLine() ? currentPlayerLine().label : '',
  };
  if (record.count < 2) {
    failures[sourceId] = record;
    writeStorage(STORAGE.playFailures, failures);
    return;
  }
  delete failures[sourceId];
  writeStorage(STORAGE.playFailures, failures);
  if (!source.enabled) return;
  sourcePrefs[sourceId] = false;
  writeStorage(STORAGE.prefs, sourcePrefs);
  rebuildSources();
  markFeedStale();
  updateHeaderSub();
  updateSourceStrip();
  updateStats();
  if (state.openSheet === 'sourcesSheet') renderSourcesSheet();
  if (state.tab === 'discover' && state.mode === 'feed' && !state.feedLoading) loadFeed(true);
  showToast('「' + source.name + '」连续播放失败，已自动停用；可在片源管理里重新启用', 3800);
}

function showPlaybackFailure(player, reason) {
  if (player.hasError) return;
  player.hasError = true;
  notePlaybackFailure(player);
  showVideoOverlay({
    spinner: false,
    title: '这条线路播放失败',
    text: (reason || '当前环境不支持这种视频格式，或者源站拒绝了直连请求。') + ' 可以重试，或切换到其他直链线路。',
    actions: true,
    showNextLine: player.lines.length > 1,
  });
}

function startHlsPlayback(video, player, episode) {
  const Hls = window.Hls;
  if (!Hls || !Hls.isSupported()) {
    showPlaybackFailure(player, '当前环境缺少可用的 HLS 解码支持。');
    return;
  }
  destroyHls();
  const instance = new Hls({ enableWorker: true, lowLatencyMode: false, maxBufferLength: 30 });
  hlsInstance = instance;
  instance.on(Hls.Events.MANIFEST_PARSED, () => {
    if (state.player !== player || hlsInstance !== instance) return;
    playVideo(video);
  });
  instance.on(Hls.Events.ERROR, (_event, data) => {
    if (state.player !== player || hlsInstance !== instance || !data || !data.fatal) return;
    destroyHls();
    if (player.hasError) return;
    let reason = 'HLS 播放器遇到无法恢复的错误。';
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) reason = '源站连接失败、网络中断，或该线路不允许跨域直连。';
    else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) reason = '视频解码失败，可以换一条线路再试。';
    showPlaybackFailure(player, reason);
  });
  instance.attachMedia(video);
  instance.loadSource(episode.url);
}

function openPlayer(item, lineIndex, episodeIndex, options) {
  const opts = options || {};
  const lines = playableLines(item);
  if (!lines.length) { showToast('没有可直接播放的 HTTPS 线路'); return; }
  let line = lines.find((entry) => entry.index === lineIndex) || lines.slice().sort((a, b) => b.playableCount - a.playableCount)[0];
  const episodes = line.episodes.filter((entry) => entry.playable);
  if (!episodes.length) { showToast('这条线路没有可播放的选集'); return; }
  const chosenEpisode = episodes.find((entry) => entry.index === episodeIndex) || episodes[0];
  state.player = {
    item,
    lines,
    lineIndex: line.index,
    epIndex: chosenEpisode.index,
    entry: null,
    pendingResume: 0,
    seekingResume: false,
    suppressProgress: true,
    hasError: false,
    episodesCollapsed: false,
  };
  const view = $('playerView');
  view.classList.add('is-open');
  view.setAttribute('aria-hidden', 'false');
  syncBodyLock();
  loadPlayerEpisode(chosenEpisode.index, { resumePosition: Number(opts.resumePosition) || 0 });
}

function closePlayer() {
  const player = state.player;
  if (!player) return;
  updateHistoryProgress(true);
  player.suppressProgress = true;
  destroyHls();
  const video = $('video');
  video.pause();
  video.removeAttribute('src');
  video.load();
  hideVideoOverlay();
  if ('mediaSession' in navigator) { try { navigator.mediaSession.metadata = null; } catch { /* ignore */ } }
  state.player = null;
  const view = $('playerView');
  view.classList.remove('is-open');
  view.setAttribute('aria-hidden', 'true');
  if (state.detail) {
    state.detail.lineIndex = player.lineIndex;
    renderDetail();
  }
  renderHistory();
  updateStats();
  syncBodyLock();
}

function stepEpisode(delta) {
  const player = state.player;
  if (!player) return;
  const episodes = currentPlayerPlayableEpisodes();
  const position = episodes.findIndex((episode) => episode.index === player.epIndex);
  const target = episodes[position + delta];
  if (!target) {
    if (delta > 0) showToast('已经是本线路最后一集');
    return;
  }
  loadPlayerEpisode(target.index, { resumePosition: 0 });
}

function switchPlayerLine(lineIndex) {
  const player = state.player;
  if (!player) return;
  const oldLine = currentPlayerLine();
  const line = player.lines.find((entry) => entry.index === lineIndex);
  if (!line || !oldLine) return;
  if (line.index === player.lineIndex) return;
  const newEpisodes = line.episodes.filter((entry) => entry.playable);
  if (!newEpisodes.length) { showToast('这条线路没有可播放的选集'); return; }

  const oldEpisodes = oldLine.episodes.filter((entry) => entry.playable);
  const oldPosition = oldEpisodes.findIndex((entry) => entry.index === player.epIndex);
  const oldEpisode = oldPosition >= 0 ? oldEpisodes[oldPosition] : oldEpisodes[0];
  const video = $('video');
  let resumeAt = Number(video.currentTime);
  if (!Number.isFinite(resumeAt) || resumeAt < 0) resumeAt = 0;
  if (resumeAt <= 0.05 && player.pendingResume > 0) resumeAt = player.pendingResume;
  if (resumeAt <= 0.05 && player.entry) resumeAt = Math.max(0, Number(player.entry.position) || 0);

  const targetEpisode = matchEpisode(newEpisodes, oldEpisode ? oldEpisode.name : '', oldPosition >= 0 ? oldPosition : 0)
    || newEpisodes[Math.max(0, Math.min(newEpisodes.length - 1, oldPosition >= 0 ? oldPosition : 0))]
    || newEpisodes[0];
  const oldLabel = oldLine.label;
  player.lineIndex = line.index;
  loadPlayerEpisode(targetEpisode.index, { resumePosition: resumeAt, switchingLine: true });
  if (resumeAt > 0.5) {
    showToast('已从「' + oldLabel + '」切到「' + line.label + '」· ' + targetEpisode.name + '，从 ' + formatTime(resumeAt) + ' 继续播放', 3000);
  } else {
    showToast('已从「' + oldLabel + '」切到「' + line.label + '」· ' + targetEpisode.name, 2200);
  }
}

function retryPlayback() {
  const player = state.player;
  if (!player || !player.entry) return;
  const resume = Number(player.entry.position) > 0.5 ? Number(player.entry.position) : 0;
  loadPlayerEpisode(player.epIndex, { resumePosition: resume });
}

function tryNextLine() {
  const player = state.player;
  if (!player || player.lines.length < 2) return;
  const at = player.lines.findIndex((line) => line.index === player.lineIndex);
  const next = player.lines[(at + 1) % player.lines.length];
  switchPlayerLine(next.index);
}

function handleVideoError() {
  const player = state.player;
  if (!player) return;
  const video = $('video');
  if ((!video.getAttribute('src') && !hlsInstance) || player.hasError) return;
  if (hlsInstance) destroyHls();
  const code = video.error ? video.error.code : 0;
  let reason = '当前环境不支持这种视频格式，或者源站拒绝了直连请求。';
  if (code === 2) reason = '网络连接中断，源站 CDN 可能不可达或该线路已失效。';
  else if (code === 3) reason = '视频解码失败，可以换一条线路再试。';
  else if (code === 4) reason = '格式不受支持，或这条线路已被源站限制。';
  showPlaybackFailure(player, reason);
}

/* ------------------------------------------------------------------ */
/* 片源管理 / 弹层                                                     */
/* ------------------------------------------------------------------ */
function openSheet(id) {
  for (const other of ['sourcesSheet', 'aboutSheet']) {
    if (other !== id) { $(other).classList.remove('is-open'); $(other).setAttribute('aria-hidden', 'true'); }
  }
  state.openSheet = id;
  const layer = $(id);
  layer.classList.add('is-open');
  layer.setAttribute('aria-hidden', 'false');
  if (id === 'sourcesSheet') renderSourcesSheet();
  syncBodyLock();
}
function closeSheet(id) {
  if (id) {
    $(id).classList.remove('is-open');
    $(id).setAttribute('aria-hidden', 'true');
    if (state.openSheet === id) state.openSheet = null;
  } else {
    for (const other of ['sourcesSheet', 'aboutSheet']) {
      $(other).classList.remove('is-open');
      $(other).setAttribute('aria-hidden', 'true');
    }
    state.openSheet = null;
  }
  syncBodyLock();
}
function syncBodyLock() {
  const locked = Boolean(state.player || state.detail || state.openSheet);
  document.body.classList.toggle('is-locked', locked);
}

function renderSourcesSheet() {
  const list = $('sourcesList');
  list.replaceChildren();
  const enabled = enabledSources();
  $('sourceSummary').textContent = enabled.length + ' 个已启用 / 共 ' + state.sources.length + ' 个';
  const fragment = document.createDocumentFragment();
  for (const source of state.sources) {
    const row = el('div', 'source-row');
    const info = el('div', 'source-row-info');
    const name = el('div', 'source-row-name');
    name.appendChild(document.createTextNode(source.name));
    if (source.custom) name.appendChild(el('small', '', '自定义'));
    let host = '';
    try { host = new URL(source.api).hostname.replace(/^www\./, ''); } catch { host = source.api; }
    const metaText = host + (source.relay ? (STATIC_HOSTING ? ' · 公共只读目录中转' : ' · 免费同源目录转发') : ' · 浏览器直连，需 CORS');
    info.append(name, el('div', 'source-row-meta', metaText));
    const status = state.sourceStatus[source.id];
    let statusLabel = '未检测';
    let statusClass = '';
    if (!source.enabled) { statusLabel = '已停用'; }
    else if (status) {
      statusLabel = statusText(status);
      statusClass = status.ok === true ? ' ok' : status.ok === false ? ' fail' : '';
    }
    const statusNode = el('span', 'source-row-status' + statusClass, statusLabel);
    statusNode.title = status ? [statusLabel, status.message, status.detail].filter(Boolean).filter((value, index, list) => list.indexOf(value) === index).join(' · ') : statusLabel;
    row.append(info, statusNode);

    if (source.custom) {
      const remove = el('button', 'source-remove', '×');
      remove.type = 'button';
      remove.dataset.removeSource = source.id;
      remove.setAttribute('aria-label', '删除自定义片源 ' + source.name);
      remove.title = '删除自定义片源';
      row.appendChild(remove);
    }

    const label = el('label', 'switch');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = Boolean(source.enabled);
    checkbox.dataset.sourceId = source.id;
    checkbox.setAttribute('aria-label', (source.enabled ? '停用' : '启用') + '片源 ' + source.name);
    const track = el('span', 'switch-track');
    label.append(checkbox, track);
    row.appendChild(label);
    fragment.appendChild(row);
  }
  list.appendChild(fragment);
}

function markFeedStale() { state.feedLoaded = false; state.feedItems = []; state.results = []; }

function refreshCurrentViewAfterSourcesChange() {
  updateHeaderSub();
  updateSourceStrip();
  updateStats();
  if (state.tab === 'discover') {
    if (state.mode === 'search' && state.searchQuery) runSearch(state.searchQuery);
    else loadFeed(true);
  }
}

function setSourceEnabled(id, enabled) {
  sourcePrefs[id] = Boolean(enabled);
  writeStorage(STORAGE.prefs, sourcePrefs);
  rebuildSources();
  markFeedStale();
  renderSourcesSheet();
  refreshCurrentViewAfterSourcesChange();
  if (state.tab === 'favorites') renderFavorites();
  if (state.tab === 'profile') renderHistory();
}

async function testEnabledSources() {
  const enabled = enabledSources();
  if (!enabled.length) { showToast('还没有启用片源'); return; }
  const button = $('testSourcesBtn');
  button.disabled = true;
  $('sourceSummary').textContent = '正在检测 ' + enabled.length + ' 个片源…';
  for (const source of enabled) state.sourceStatus[source.id] = { ok: null, ms: 0, message: '连接中', count: 0 };
  updateSourceStrip();
  const tasks = enabled.map(async (source) => {
    const started = performance.now();
    try {
      const result = await loadSourceResult(source, { pg: 1 });
      state.sourceStatus[source.id] = { ok: true, ms: Math.round(performance.now() - started), message: viaLabel(result.via), count: result.items.length };
      return true;
    } catch (error) {
      state.sourceStatus[source.id] = { ok: false, ms: Math.round(performance.now() - started), message: shortError(error.message), detail: error.message, count: 0 };
      return false;
    }
  });
  const results = await Promise.all(tasks);
  button.disabled = false;
  updateSourceStrip();
  renderSourcesSheet();
  const good = results.filter(Boolean).length;
  showToast('检测完成：' + good + '/' + enabled.length + ' 个片源可用');
}

function addCustomSource(nameInput, urlInput) {
  const api = cleanApi(urlInput);
  if (!isValidSourceUrl(api) || !/^https:\/\//i.test(api)) { showToast('请填写 https:// 开头的采集接口地址'); return false; }
  if (state.sources.some((source) => cleanApi(source.api).toLowerCase() === api.toLowerCase())) { showToast('这个采集源已经在列表里了'); return false; }
  let host = 'source';
  try { const parsed = new URL(api); host = parsed.hostname.replace(/^www\./, ''); } catch { /* 已通过校验 */ }
  const baseId = 'custom-' + (slugId(host.replace(/\./g, '-')) || 'source');
  let id = baseId;
  let serial = 2;
  while (state.sources.some((source) => source.id === id)) { id = baseId + '-' + serial; serial++; }
  const name = String(nameInput || '').trim().slice(0, 24) || host;
  state.customSources.push({ id, name, api });
  writeStorage(STORAGE.custom, state.customSources);
  sourcePrefs[id] = true;
  writeStorage(STORAGE.prefs, sourcePrefs);
  rebuildSources();
  markFeedStale();
  renderSourcesSheet();
  refreshCurrentViewAfterSourcesChange();
  showToast('已添加自定义片源，将尝试浏览器直连');
  return true;
}

function removeCustomSource(id) {
  const source = state.customSources.find((entry) => entry.id === id);
  if (!source) return;
  state.customSources = state.customSources.filter((entry) => entry.id !== id);
  delete sourcePrefs[id];
  writeStorage(STORAGE.custom, state.customSources);
  writeStorage(STORAGE.prefs, sourcePrefs);
  rebuildSources();
  markFeedStale();
  renderSourcesSheet();
  refreshCurrentViewAfterSourcesChange();
  showToast('已删除自定义片源：' + source.name);
}

/* ------------------------------------------------------------------ */
/* 通用 UI                                                             */
/* ------------------------------------------------------------------ */
function showToast(text, duration) {
  const toast = $('toast');
  toast.textContent = text;
  toast.classList.add('is-show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('is-show'), duration || 2200);
}

function switchTab(tab, skipDiscoverLoad) {
  state.tab = tab;
  for (const name of ['discover', 'favorites', 'profile']) $(name + 'View').hidden = name !== tab;
  for (const button of document.querySelectorAll('.tab')) button.classList.toggle('is-active', button.dataset.tab === tab);
  window.scrollTo(0, 0);
  if (tab === 'discover' && !skipDiscoverLoad) {
    if (state.mode === 'search' && state.searchQuery) runSearch(state.searchQuery);
    else if (!state.feedLoaded && !state.feedLoading) loadFeed(true);
    else if (state.feedLoaded) renderFeedCached();
  }
  if (tab === 'favorites') renderFavorites();
  if (tab === 'profile') { renderHistory(); updateStats(); }
}

function registerServiceWorker() {
  if (DESKTOP) return;
  if (!('serviceWorker' in navigator)) return;
  if (!(window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* 离线缓存失败不影响在线播放 */ });
  });
}

/* ------------------------------------------------------------------ */
/* 事件绑定与启动                                                       */
/* ------------------------------------------------------------------ */
function bindEvents() {
  $('searchForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const query = $('searchInput').value.trim();
    if (!query) { clearSearch(); return; }
    $('searchInput').blur();
    runSearch(query);
  });
  $('searchInput').addEventListener('input', () => {
    const value = $('searchInput').value;
    $('searchClear').hidden = !value;
    if (!value && state.mode === 'search') clearSearch();
  });
  $('searchClear').addEventListener('click', () => { clearSearch(); $('searchInput').focus(); });
  $('refreshBtn').addEventListener('click', () => {
    if (state.mode === 'search' && state.searchQuery) runSearch(state.searchQuery);
    else loadFeed(true);
  });
  $('emptyRetryBtn').addEventListener('click', () => {
    if (state.mode === 'search' && state.searchQuery) runSearch(state.searchQuery);
    else loadFeed(true);
  });
  for (const button of document.querySelectorAll('.tab')) button.addEventListener('click', () => switchTab(button.dataset.tab));

  $('openSourcesBtn').addEventListener('click', () => openSheet('sourcesSheet'));
  $('profileSourcesBtn').addEventListener('click', () => openSheet('sourcesSheet'));
  $('statSources').addEventListener('click', () => openSheet('sourcesSheet'));
  $('statFavorites').addEventListener('click', () => switchTab('favorites'));
  $('statHistory').addEventListener('click', () => {
    const firstPanel = document.querySelector('#profileView .panel');
    if (firstPanel) firstPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('aboutBtn').addEventListener('click', () => openSheet('aboutSheet'));

  for (const button of document.querySelectorAll('[data-close-sheet]')) {
    button.addEventListener('click', () => closeSheet(button.dataset.closeSheet));
  }
  $('testSourcesBtn').addEventListener('click', testEnabledSources);
  $('sourcesList').addEventListener('change', (event) => {
    const input = event.target;
    if (input && input.matches && input.matches('input[type="checkbox"][data-source-id]')) {
      setSourceEnabled(input.dataset.sourceId, input.checked);
    }
  });
  $('sourcesList').addEventListener('click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest('[data-remove-source]') : null;
    if (button) removeCustomSource(button.dataset.removeSource);
  });
  $('addSourceForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const nameInput = $('addSourceName');
    const urlInput = $('addSourceUrl');
    const added = addCustomSource(nameInput.value, urlInput.value);
    if (added) {
      nameInput.value = '';
      urlInput.value = '';
      nameInput.blur();
      urlInput.blur();
    }
  });

  $('detailBack').addEventListener('click', closeDetail);
  $('favToggleBtn').addEventListener('click', toggleFavorite);

  $('playerBack').addEventListener('click', closePlayer);
  $('prevEpBtn').addEventListener('click', () => stepEpisode(-1));
  $('nextEpBtn').addEventListener('click', () => stepEpisode(1));
  $('toggleEpisodesBtn').addEventListener('click', () => {
    if (!state.player) return;
    state.player.episodesCollapsed = !state.player.episodesCollapsed;
    renderPlayerChrome();
  });
  $('retryBtn').addEventListener('click', retryPlayback);
  $('nextLineBtn').addEventListener('click', tryNextLine);

  $('clearHistoryBtn').addEventListener('click', () => {
    if (!state.history.length) return;
    if (window.confirm('清空全部播放记录？')) {
      state.history = [];
      persistHistory();
      renderHistory();
      updateStats();
      showToast('播放记录已清空');
    }
  });

  const video = $('video');
  video.addEventListener('loadedmetadata', () => {
    const player = state.player;
    if (!player) return;
    if (player.pendingResume > 0) {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        const target = Math.min(player.pendingResume, Math.max(0, video.duration - 0.5));
        player.seekingResume = true;
        try { video.currentTime = target; } catch { player.seekingResume = false; player.pendingResume = 0; player.suppressProgress = false; }
      } else {
        // 直播或未知时长无法精确 seek，保留当前可播放状态
        player.pendingResume = 0;
        player.suppressProgress = false;
      }
    }
  });
  video.addEventListener('seeked', () => {
    const player = state.player;
    if (!player || !player.seekingResume) return;
    player.seekingResume = false;
    player.pendingResume = 0;
    if (player.hasError) return;
    player.suppressProgress = false;
    hideVideoOverlay();
    try {
      const promise = video.play();
      if (promise && promise.catch) promise.catch(() => { /* 交回原生控件 */ });
    } catch { /* 旧版 WebKit */ }
  });
  video.addEventListener('canplay', () => {
    const player = state.player;
    if (!player || player.hasError) return;
    if (player.pendingResume > 0 || player.seekingResume) return;
    player.suppressProgress = false;
    hideVideoOverlay();
  });
  video.addEventListener('playing', () => {
    const player = state.player;
    if (!player) return;
    player.hasError = false;
    if (player.pendingResume > 0 || player.seekingResume) return;
    player.suppressProgress = false;
    hideVideoOverlay();
  });
  video.addEventListener('waiting', () => {
    const player = state.player;
    if (!player || player.hasError) return;
    if (player.pendingResume > 0 || player.seekingResume) return;
    showVideoOverlay({
      spinner: true,
      title: video.currentTime > 0 ? '缓冲中…' : '正在连接源站…',
      text: video.currentTime > 0 ? '源站响应较慢，请稍等片刻' : '视频由本机直连 CDN，不经过影库服务器',
    });
  });
  video.addEventListener('error', handleVideoError);
  video.addEventListener('timeupdate', () => updateHistoryProgress(false));
  video.addEventListener('pause', () => { const player = state.player; if (player && !player.suppressProgress) updateHistoryProgress(true); });
  video.addEventListener('ended', () => {
    updateHistoryProgress(true);
    const player = state.player;
    if (!player) return;
    const episodes = currentPlayerPlayableEpisodes();
    const position = episodes.findIndex((episode) => episode.index === player.epIndex);
    if (position >= 0 && position < episodes.length - 1) loadPlayerEpisode(episodes[position + 1].index, { resumePosition: 0 });
    else showToast('已播放完本线路最后一集');
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (state.openSheet) closeSheet(state.openSheet);
    else if (state.player) closePlayer();
    else if (state.detail) closeDetail();
  });
  window.addEventListener('pagehide', () => updateHistoryProgress(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') updateHistoryProgress(true); });
}

function init() {
  if (STATIC_HOSTING) {
    if ($('aboutArch')) $('aboutArch').textContent = '静态 PWA + 公共只读中转 + 视频直连';
    if ($('aboutCatalog')) $('aboutCatalog').textContent = '公共只读目录中转（GitHub Pages）';
    const sheetDesc = document.querySelector('#sourcesSheet .sheet-desc');
    if (sheetDesc) sheetDesc.textContent = '内置片源目录由公共只读中转转发；视频仍由手机直连源站 CDN，不经过中转服务器。';
  }
  applyShellLayout();
  if (typeof WIDE_LAYOUT.addEventListener === 'function') WIDE_LAYOUT.addEventListener('change', applyShellLayout);
  if (DESKTOP) {
    document.title = '影库 · 桌面版';
    $('brandEdition').textContent = 'DESKTOP';
    $('installMenuLink').hidden = true;
    $('aboutVersion').textContent = '1.1.0 · PC 桌面版';
    $('aboutArch').textContent = 'Electron + Light UI + HLS.js';
    $('aboutCatalog').textContent = '本机回环目录转发';
    $('appFootnote').textContent = '影库 PC 1.1 · 只做目录聚合与播放入口，不托管视频文件。';
    document.querySelector('#aboutSheet .sheet-head h2').textContent = '影库 PC';
    const aboutCopy = $('aboutBtn').querySelector('.menu-copy');
    aboutCopy.querySelector('strong').textContent = '关于影库 PC';
    aboutCopy.querySelector('small').textContent = '桌面直连 · 数据只在本机';
  }
  rebuildSources();
  bindEvents();
  updateHeaderSub();
  updateSourceStrip();
  updateStats();
  registerServiceWorker();
  switchTab('discover', true);
  loadFeed(true);
}

const WIDE_LAYOUT = window.matchMedia('(min-width: 1024px)');
function applyShellLayout() {
  const wide = WIDE_LAYOUT.matches;
  const form = $('searchForm');
  const discover = $('discoverView');
  const header = document.querySelector('.app-header');
  if (!form || !discover || !header) return;
  if (wide && form.parentElement !== header) header.insertBefore(form, $('openSourcesBtn'));
  else if (!wide && form.parentElement !== discover) discover.insertBefore(form, $('sourceStrip'));
}

init();
