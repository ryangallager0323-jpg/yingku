const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(input) {
  return String(input ?? '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, body) => {
    if (body[0] === '#') {
      const hex = body[1] && body[1].toLowerCase() === 'x';
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

export function stripHtml(input) {
  return decodeEntities(String(input ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function parseJSONLoose(input) {
  if (typeof input !== 'string') throw new Error('接口返回的不是文本');
  const text = input.replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('接口返回为空');
  try { return JSON.parse(text); } catch { /* 不少采集站会在 JSON 前后夹带警告文本 */ }
  const objectStart = text.indexOf('{');
  const arrayStart = text.indexOf('[');
  let start = -1;
  if (objectStart < 0) start = arrayStart;
  else if (arrayStart < 0) start = objectStart;
  else start = Math.min(objectStart, arrayStart);
  if (start < 0) throw new Error('接口返回无法解析为 JSON');
  const close = text[start] === '[' ? ']' : '}';
  const end = text.lastIndexOf(close);
  if (end < start) throw new Error('接口返回的 JSON 不完整');
  return JSON.parse(text.slice(start, end + 1));
}

export function toHttpsImage(value) {
  const raw = stripHtml(value);
  if (!raw) return '';
  if (raw.startsWith('//')) return 'https:' + raw;
  if (/^http:\/\//i.test(raw)) return raw.replace(/^http:/i, 'https:');
  return /^https:\/\//i.test(raw) ? raw : '';
}

export function classifyMediaUrl(url, { allowHttp = false } = {}) {
  const value = String(url || '').trim();
  const secure = /^https:\/\//i.test(value) || (allowHttp && /^http:\/\//i.test(value));
  if (!secure) return 'invalid';
  if (/\.m3u8(?:$|[?#])/i.test(value)) return 'hls';
  if (/\.(?:mp4|webm)(?:$|[?#])/i.test(value)) return 'mp4';
  return 'page';
}

/** 把 MacCMS 的 vod_play_from / vod_play_url 拆成线路和选集。只有 HTTPS 的 m3u8/mp4 可在 PWA 中直连。 */
export function parsePlayLines(rawFrom, rawUrl) {
  const froms = String(rawFrom ?? '').split('$$$');
  const groups = String(rawUrl ?? '').split('$$$');
  const lines = [];
  groups.forEach((group, index) => {
    if (!group.trim()) return;
    const label = (froms[index] || '线路 ' + (index + 1)).replace(/<[^>]*>/g, '').trim() || '线路 ' + (index + 1);
    const episodes = group.split('#').map((entry, epIndex) => {
      const part = entry.trim();
      if (!part) return null;
      const splitAt = part.indexOf('$');
      let name;
      let url;
      if (splitAt >= 0) {
        name = part.slice(0, splitAt).trim();
        url = part.slice(splitAt + 1).trim();
      } else {
        name = '';
        url = part;
      }
      url = decodeEntities(url).trim();
      if (!url) return null;
      const kind = classifyMediaUrl(url);
      if (!name) name = '第 ' + (epIndex + 1) + ' 集';
      return { index: epIndex, name, url, kind, playable: kind === 'hls' || kind === 'mp4' };
    }).filter(Boolean);
    if (episodes.length) {
      lines.push({
        index,
        label,
        episodes,
        playableCount: episodes.filter((episode) => episode.playable).length,
      });
    }
  });
  return lines;
}

export function cleanTitle(value) {
  return stripHtml(value).replace(/\s+/g, ' ').trim() || '未命名影片';
}

export function normalizeItem(raw, source) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.vod_id ?? raw.id ?? '').trim();
  if (!id) return null;
  const title = cleanTitle(raw.vod_name ?? raw.name ?? raw.title);
  const year = stripHtml(raw.vod_year ?? raw.year ?? '').slice(0, 12);
  const remarks = stripHtml(raw.vod_remarks ?? raw.remarks ?? '').slice(0, 40);
  const blurb = stripHtml(raw.vod_blurb || raw.vod_content || raw.vod_plot || raw.vod_tag || '').slice(0, 420);
  const score = Number(raw.vod_score ?? raw.score ?? 0);
  const lines = parsePlayLines(raw.vod_play_from, raw.vod_play_url);
  const posterText = stripHtml(raw.vod_pic ?? raw.pic ?? raw.cover ?? '');
  const poster = toHttpsImage(posterText);
  const posterSource = posterText.startsWith('//') ? 'https:' + posterText : (/^https?:\/\//i.test(posterText) ? posterText : poster);
  return {
    key: source.id + ':' + id,
    id,
    title,
    year,
    remarks,
    poster,
    posterSource,
    type: stripHtml(raw.type_name ?? raw.type ?? '').slice(0, 24),
    area: stripHtml(raw.vod_area ?? raw.area ?? '').slice(0, 20),
    lang: stripHtml(raw.vod_lang ?? raw.lang ?? '').slice(0, 20),
    actor: stripHtml(raw.vod_actor ?? raw.actor ?? '').slice(0, 140),
    director: stripHtml(raw.vod_director ?? raw.director ?? '').slice(0, 80),
    blurb,
    score: Number.isFinite(score) && score >= 5 && score <= 10 ? score : 0,
    lines,
    sourceId: source.id,
    sourceName: source.name,
  };
}

/** 同一部片在不同采集站可能重名，用标题 + 年份做展示层聚合。 */
export function itemIdentity(item) {
  const title = String(item?.title || '').toLowerCase().replace(/[\s·:：\-—_.,，。!！?？'"“”‘’()（）\[\]【】]/g, '');
  return title + '|' + String(item?.year || '').trim();
}

export function mergeItems(groups, limit = 72) {
  const merged = new Map();
  for (const group of groups) {
    for (const item of group || []) {
      if (!item) continue;
      const identity = itemIdentity(item);
      const existing = merged.get(identity);
      if (!existing) {
        merged.set(identity, { ...item, alternates: [] });
      } else {
        const duplicateSource = existing.sourceId === item.sourceId;
        if (!duplicateSource) {
          if (!existing.alternates.includes(item.sourceName)) existing.alternates.push(item.sourceName);
          // 当前源没有可用 HTTPS 直链时，优先采用有直链的同名片源。
          if (!existing.lines.some((l) => l.playableCount > 0) && item.lines.some((l) => l.playableCount > 0)) {
            merged.set(identity, { ...item, alternates: [...existing.alternates, existing.sourceName].filter((n, i, a) => n !== item.sourceName && a.indexOf(n) === i) });
          }
        }
      }
    }
  }
  return Array.from(merged.values()).slice(0, limit);
}

export function playableLines(item) {
  const lines = Array.isArray(item?.lines) ? item.lines : [];
  return lines.filter((line) => line.playableCount > 0);
}

export function clampIndex(index, length) {
  if (!Number.isFinite(Number(index)) || length <= 0) return 0;
  return Math.max(0, Math.min(length - 1, Math.trunc(Number(index))));
}

