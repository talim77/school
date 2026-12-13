'use strict';

const CACHE_NAME = 'vidyaos-shell-v1';
const PRECACHE_ASSETS = [
  '/',
  '/login.html',
  '/dashboard.html',
  '/roles.html',
  '/fees.html',
  '/attendance.html',
  '/css/styles.css',
  '/manifest.webmanifest',
  '/icons/vidyaos-crest.svg',
  '/js/theme-init.js',
  '/js/security.js',
  '/js/offline-db.js',
  '/js/app-shell.js',
  '/js/login.js',
  '/js/dashboard.js',
  '/js/roles.js',
  '/js/fees.js',
  '/js/attendance.js'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.all(
        PRECACHE_ASSETS.map(async (url) => {
          try {
            const resp = await fetch(url, { cache: 'no-cache' });
            if (resp && resp.status === 200) {
              await cache.put(url, resp);
            }
          } catch {
            // Ignore precache miss if offline during update
          }
        })
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Never serve stale authenticated API payloads from Service Worker HTTP cache;
  // offline structured data is handled safely in IndexedDB.
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith(
    (async () => {
      const cached = await caches.match(event.request, { ignoreSearch: true });
      if (cached) {
        if (navigator.onLine) {
          fetch(event.request)
            .then((netResp) => {
              if (netResp && netResp.status === 200 && netResp.type === 'basic') {
                caches.open(CACHE_NAME).then((c) => c.put(event.request, netResp));
              }
            })
            .catch(() => {});
        }
        return cached;
      }

      try {
        const netResp = await fetch(event.request);
        if (netResp && netResp.status === 200 && netResp.type === 'basic') {
          const clone = netResp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return netResp;
      } catch {
        if (event.request.mode === 'navigate') {
          const fallback = await caches.match('/login.html');
          if (fallback) return fallback;
        }
        return new Response('Offline — asset not cached yet.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })()
  );
});
