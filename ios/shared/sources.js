// 影库轻应用的片源白名单。默认启用 11 个；猫台、红牛留作手动备用。
// relay: true 表示该源经同源 Pages Function 取目录（源站没有 CORS 头）；视频流仍由手机直连 CDN。
export const BUILTIN_SOURCES = Object.freeze([
  { id: 'hhzy', name: '豪豪', api: 'https://hhzyapi.com/api.php/provide/vod', enabled: true, relay: true },
  { id: '360zy', name: '360', api: 'https://www.360zy.com/api.php/provide/vod', enabled: true, relay: true },
  { id: 'zuidazy', name: '最大', api: 'https://api.zuidapi.com/api.php/provide/vod', enabled: true, relay: true },
  { id: 'wujin', name: '无尽', api: 'https://api.wujinapi.me/api.php/provide/vod', enabled: true, relay: true },
  { id: 'huya', name: '虎牙', api: 'https://www.huyaapi.com/api.php/provide/vod', enabled: true, relay: true },
  { id: 'uku', name: 'UKU', api: 'https://api.ukuapi88.com/api.php/provide/vod', enabled: true, relay: true },
  { id: 'niuniu', name: '牛牛', api: 'https://api.niuniuzy.me/api.php/provide/vod', enabled: true, relay: true },
  { id: 'yaya', name: '丫丫', api: 'https://cj.yayazy.net/api.php/provide/vod', enabled: true, relay: true },
  { id: 'guangsu', name: '光速', api: 'https://api.guangsuapi.com/api.php/provide/vod', enabled: true, relay: true },
  { id: 'ffzy', name: '非凡', api: 'https://api.ffzyapi.com/api.php/provide/vod', enabled: true, relay: true },
  { id: 'bdzy', name: '百度', api: 'https://api.apibdzy.com/api.php/provide/vod', enabled: true, relay: true },
  { id: 'maotai', name: '猫台', api: 'https://api.maotaizy.cc/api.php/provide/vod', enabled: false, relay: true },
  { id: 'hongniu', name: '红牛', api: 'https://api.hongniuzy2.com/api.php/provide/vod', enabled: false, relay: true },
]);

export const ALLOWED_HOSTS = Object.freeze([...new Set(BUILTIN_SOURCES.map((source) => new URL(source.api).hostname))]);

export function cleanApi(value) {
  return String(value || '').trim().replace(/#.*$/, '').replace(/\/+$/, '');
}

/** 只允许 http/https 的公开源地址，客户端和服务端共用这套基础校验。 */
export function isValidSourceUrl(value) {
  try {
    const url = new URL(cleanApi(value));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    if (url.username || url.password) return false;
    return Boolean(url.hostname) && !/^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(url.hostname);
  } catch {
    return false;
  }
}

export function isAllowedRelayTarget(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    if (url.username || url.password) return false;
    if (url.port && url.port !== '80' && url.port !== '443') return false;
    if (!ALLOWED_HOSTS.includes(url.hostname.toLowerCase())) return false;
    return url.pathname.includes('/provide/vod');
  } catch {
    return false;
  }
}

export function buildSourceUrl(api, params = {}) {
  const base = cleanApi(api);
  const query = new URLSearchParams(params).toString();
  if (!query) return base;
  if (/[?&]/.test(base)) return base + (/[?&]$/.test(base) ? '' : '&') + query;
  return base + '?' + query;
}

export function slugId(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'source';
}
