const CACHE_NAME = 'meshaal-pos-v3';
const ASSETS = [
  './',
  './index.html',
  './manager.html',
  './cashier.html',
  './firebase-config.js',
  './cloud-sync.js',
  './manifest.json',
  './manifest-manager.json',
  './manifest-cashier1.json',
  './manifest-cashier2.json',
  './assets/logo.png',
  './assets/icon-192.png',
  './assets/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || req.url.includes('script.google.com') || req.url.includes('firestore.googleapis.com') || req.url.includes('firebase')) return;
  event.respondWith(
    fetch(req).then(res => {
      if (res && res.status === 200) {
        const clone = res.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(req, clone)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req))
  );
});
