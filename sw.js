// 파일을 고쳐 배포할 때마다 VERSION 을 올려야 새 버전이 설치된다.
const PREFIX = 'duo-camera-';
const VERSION = 'v23';
const CACHE = PREFIX + VERSION;
const SHELL = [
  './',
  './styles.css',
  './app.js',
  './lib.js',
  './exif.js',
  './store.js',
  './level.js',
  './hud-a.js',
  './hud-b.js',
  './hud-c.js',
  './hud-d.js',
  './faces.js',
  './face-worker.js',
  './blazeface.js',
  './scene.js',
  './qr.js',
  './qr-worker.js',
  './models/blazeface.bin',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // github.io 처럼 다른 앱과 origin 을 나눠 쓸 수 있으므로 우리 캐시만 지운다
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    try {
      return await fetch(request);
    } catch (err) {
      const shell = request.mode === 'navigate' && await cache.match('./');
      if (shell) return shell;
      throw err;
    }
  })());
});
