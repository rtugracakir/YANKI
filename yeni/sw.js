/* Offline support: cache the whole app so it works with no network at all. */
const CACHE = 'zincir-1'; // own name: the first version of the site keeps its cache on the same address
const FILES = [
  './', './index.html', './css/style.css', './manifest.webmanifest',
  './js/i18n.js', './js/modem.js', './js/mapper.js', './js/relay.js', './js/sim.js', './js/app.js', './js/decoder-worker.js', './js/capture-worklet.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('zincir-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Cache first (the app must open instantly in a disaster), refresh in the background.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || e.request.url.endsWith('.apk')) return;
  e.respondWith(
    caches.open(CACHE).then((c) => c.match(e.request, { ignoreSearch: true })).then((hit) => {
      const net = fetch(e.request).then((res) => {
        if (res && res.ok && new URL(e.request.url).origin === location.origin) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
