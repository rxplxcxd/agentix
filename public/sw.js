// Agentix Service Worker: App-Shell offline verfügbar; Daten kommen live aus Firestore (eigener Offline-Cache).
const CACHE = 'agentix-shell-v2';
const SHELL = ['./', './index.html', './manifest.webmanifest', './favicon.svg', './icons/apple-touch-icon.png', './icons/icon-192.png', './fonts/PlayfairDisplay-Regular.ttf', './fonts/PlayfairDisplay-Italic.ttf', './fonts/PlayfairDisplay-Bold.ttf'];
self.addEventListener('install', (event) => { event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (event) => { event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Runner-Bundle und Manifest nie aus dem Cache (Prüfsumme muss zur aktuellen Version passen).
  if (url.pathname.includes('/runner/')) return;
  const hashed = /\/assets\/.+-[A-Za-z0-9_-]{8,}\.(js|css|woff2?|ttf|png|svg)$/.test(url.pathname);
  if (hashed) {
    event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => { if (response.ok) { const copy = response.clone(); caches.open(CACHE).then((cache) => cache.put(event.request, copy)); } return response; })));
    return;
  }
  event.respondWith(fetch(event.request).then((response) => { if (response.ok) { const copy = response.clone(); caches.open(CACHE).then((cache) => cache.put(event.request, copy)); } return response; }).catch(() => caches.match(event.request).then((cached) => cached || caches.match('./'))));
});
