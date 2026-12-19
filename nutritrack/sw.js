// =========================================================================
// NUTRITRACK LOCAL - SERVICE WORKER (sw.js)
// Caches core app shell files so the PWA launches offline on Android & iOS
// =========================================================================
// Bump the version suffix to invalidate old caches when app shell files change
const CACHE_NAME = 'nutritrack-shell-v4';
// Core offline assets: the './' entry also covers navigation to the app root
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
  // Activate this worker immediately instead of waiting for old tabs to close
  self.skipWaiting();
});

// Activate event: delete outdated caches from older versions
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  // Start controlling already-open pages without requiring a reload
  self.clients.claim();
});

// Fetch event: network-first for live food APIs, cache-first for local app shell
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Let cross-origin requests (live nutrition APIs) bypass the SW entirely so
  // they always hit the network and never return stale cached results
  if (url.origin !== self.location.origin) {
    return;
  }

  // Cache-first for same-origin assets: serve the cached copy for instant
  // offline loads, otherwise fetch live and cache a clone for future visits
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
