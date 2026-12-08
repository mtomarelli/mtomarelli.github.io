// =========================================================================
// NUTRITRACK LOCAL - SERVICE WORKER (sw.js)
// Caches core app shell files so the PWA launches offline on Android & iOS
// =========================================================================
const CACHE_NAME = 'nutritrack-shell-v2';
const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icon.svg'
];

// Install event: pre-cache all core app shell files
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS))
  );
  self.skipWaiting();
});

// Activate event: delete outdated caches from older versions
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Fetch event: network-first for live food APIs, cache-first for local app shell
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Always fetch live nutrition searches and external scripts from the network
  if (url.origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      return (
        cachedResponse ||
        fetch(event.request).then((networkResponse) => {
          const copy = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          return networkResponse;
        })
      );
    })
  );
});
