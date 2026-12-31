// Service Worker: speichert die App am Handy, damit sie ohne Internet startet.
const CACHE = 'musik-v4';
const FILES = ['./', 'index.html', 'style.css', 'fixm4a.js', 'swipe.js', 'app.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'icon-nacht.png', 'icon-sunset.png', 'icon-gold.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});

// Alte Versionen wegräumen. Deine Lieder liegen woanders (IndexedDB) und bleiben.
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))));
});

// Zuerst im Netz schauen (damit Updates ankommen), ohne Netz aus dem Cache
self.addEventListener('fetch', e => {
  if (!e.request.url.startsWith(self.location.origin)) return;   // blob:-Lieder nicht anfassen
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
