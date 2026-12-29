'use strict';

const BASE_PATH = self.location.pathname.replace(/\/sw\.js$/, '');
const CACHE_NAME = 'vidyaos-shell-v15';
const PRECACHE_ASSETS = [
  `${BASE_PATH}/login.html`,
  `${BASE_PATH}/dashboard.html`,
  `${BASE_PATH}/staff-dashboard.html`,
  `${BASE_PATH}/teacher-dashboard.html`,
  `${BASE_PATH}/roles.html`,
  `${BASE_PATH}/students.html`,
  `${BASE_PATH}/directory.html`,
  `${BASE_PATH}/fees.html`,
  `${BASE_PATH}/attendance.html`,
  `${BASE_PATH}/academic.html`,
  `${BASE_PATH}/academics-setup.html`,
  `${BASE_PATH}/timetable.html`,
  `${BASE_PATH}/teacher-timetable.html`,
  `${BASE_PATH}/approvals.html`,
  `${BASE_PATH}/notices.html`,
  `${BASE_PATH}/marks.html`,
  `${BASE_PATH}/homework.html`,
  `${BASE_PATH}/settings.html`,
  `${BASE_PATH}/notifications.html`,
  `${BASE_PATH}/profile.html`,
  `${BASE_PATH}/css/styles.css`,
  `${BASE_PATH}/manifest.webmanifest`,
  `${BASE_PATH}/icons/vidyaos-crest.svg`,
  `${BASE_PATH}/js/theme-init.js`,
  `${BASE_PATH}/js/security.js`,
  `${BASE_PATH}/js/offline-db.js`,
  `${BASE_PATH}/js/app-shell.js`,
  `${BASE_PATH}/js/login.js`,
  `${BASE_PATH}/js/dashboard.js`,
  `${BASE_PATH}/js/staff-dashboard.js`,
  `${BASE_PATH}/js/teacher-dashboard.js`,
  `${BASE_PATH}/js/roles.js`,
  `${BASE_PATH}/js/students.js`,
  `${BASE_PATH}/js/directory.js`,
  `${BASE_PATH}/js/fees.js`,
  `${BASE_PATH}/js/attendance.js`,
  `${BASE_PATH}/js/academic.js`,
  `${BASE_PATH}/js/academics-setup.js`,
  `${BASE_PATH}/js/timetable.js`,
  `${BASE_PATH}/js/teacher-timetable.js`,
  `${BASE_PATH}/js/approvals.js`,
  `${BASE_PATH}/js/notices.js`,
  `${BASE_PATH}/js/marks.js`,
  `${BASE_PATH}/js/homework.js`,
  `${BASE_PATH}/js/settings.js`,
  `${BASE_PATH}/js/notifications.js`,
  `${BASE_PATH}/js/profile.js`
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.all(
        PRECACHE_ASSETS.map(async (url) => {
          try {
            const resp = await fetch(url, { cache: 'no-cache' });
            if (resp && resp.status === 200 && !resp.redirected) {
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
  if (url.pathname.startsWith(`${BASE_PATH}/api/`)) return;

  event.respondWith(
    (async () => {
      const isHtml = event.request.mode === 'navigate' || url.pathname.endsWith('.html');

      // Network-first for HTML navigations so deploys propagate immediately and 302s are never cached
      if (isHtml) {
        try {
          const netResp = await fetch(event.request);
          if (netResp && netResp.status === 200 && netResp.type === 'basic' && !netResp.redirected) {
            const clone = netResp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
          }
          return netResp;
        } catch {
          const cachedHtml = await caches.match(event.request, { ignoreSearch: true });
          if (cachedHtml) return cachedHtml;
          const fallback = await caches.match(`${BASE_PATH}/login.html`);
          if (fallback) return fallback;
          return new Response('Offline — page not cached yet.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        }
      }

      const cached = await caches.match(event.request, { ignoreSearch: true });
      if (cached) {
        if (navigator.onLine) {
          fetch(event.request)
            .then((netResp) => {
              if (netResp && netResp.status === 200 && netResp.type === 'basic' && !netResp.redirected) {
                caches.open(CACHE_NAME).then((c) => c.put(event.request, netResp));
              }
            })
            .catch(() => {});
        }
        return cached;
      }

      try {
        const netResp = await fetch(event.request);
        if (netResp && netResp.status === 200 && netResp.type === 'basic' && !netResp.redirected) {
          const clone = netResp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return netResp;
      } catch {
        return new Response('Offline — asset not cached yet.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })()
  );
});
