const CACHE_NAME = 'yingku-light-shell-v1.1.0-gh2';
const PROFILE_PATH = new URL('./downloads/yingku.mobileconfig', self.registration ? self.registration.scope : self.location.href).pathname;
const SHELL = [
  './',
  './index.html',
  './install.html',
  './styles.css',
  './pc.css',
  './app.js',
  './shared/sources.js',
  './shared/parse.js',
  './vendor/hls.min.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/__fixtures__/') || request.headers.has('range')) return;
  if (request.destination === 'video' || request.destination === 'audio') return;

  // GitHub Pages 把 .mobileconfig 当作 octet-stream；由 Service Worker 重包为 iOS 可识别的 Apple 配置描述文件 MIME。
  if (url.pathname === PROFILE_PATH) {
    event.respondWith(
      fetch(request).then(async (response) => {
        if (!response.ok) return response;
        const body = await response.text();
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': 'application/x-apple-aspen-config',
            'Content-Disposition': 'attachment; filename="yingku.mobileconfig"',
            'Cache-Control': 'no-store',
          },
        });
      }).catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) {
          const body = await cached.text();
          return new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-apple-aspen-config', 'Content-Disposition': 'attachment; filename="yingku.mobileconfig"' } });
        }
        return new Response('Profile unavailable offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      })
    );
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const exact = await caches.match(request, { ignoreSearch: true });
          if (exact) return exact;
          const shell = await caches.match('./index.html');
          return shell || new Response('离线状态且没有缓存页面', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        // 后台更新静态资源，下一次打开生效。
        fetch(request).then((response) => {
          if (response && response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(request, response)).catch(() => {});
        }).catch(() => {});
        return cached;
      }
      return fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      });
    })
  );
});
