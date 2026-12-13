const V = 'clearbloom-v19';
const FILES = ['./', 'index.html', 'privacy.html', 'style.css', 'manifest.webmanifest', 'js/main.js', 'js/difficulty.js', 'js/pieces.js', 'js/ads.js', 'js/analytics.js', 'js/audio.js', 'js/haptics.js', 'js/reminders.js', 'js/scoring.js', 'js/rng.js', 'js/brand.js', 'js/sprites.js', 'js/progress.js', 'js/cosmetics.js', 'js/missions.js', 'js/names.js', 'js/firebase-config.js', 'js/accounts.js', 'js/leaderboards.js', 'js/challenges.js', 'js/friendRequests.js', 'js/store.js', 'js/vendor/firebase-app-compat.js', 'js/vendor/firebase-auth-compat.js', 'js/vendor/firebase-firestore-compat.js', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon.svg'];
const assets = new Set(FILES.map(path => new URL(path, self.registration.scope).href));
self.addEventListener('install', (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => /^clearbloom-v\d+$/.test(k) && k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // Firebase auth handler requests must NEVER be served from cache (or
  // cached): the sign-in redirect state lives in sessionStorage and the
  // handler response is single-use. Let them go straight to the network.
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/__/auth/') || url.pathname.startsWith('/__/firebase/')) return;
  // Never persist profile photos, invite links, or other arbitrary URLs.
  if (!assets.has(url.href)) return;
  e.respondWith(fetch(e.request).then(response => {
    if (response.ok && !response.redirected) {
      const copy = response.clone();
      caches.open(V).then(cache => cache.put(e.request, copy)).catch(() => {});
    }
    return response;
  }).catch(() => caches.match(e.request, { cacheName: V })));
});
