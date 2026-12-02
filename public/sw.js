// Agentix Service Worker: App-Shell offline verfügbar; Daten kommen live aus Firestore (eigener Offline-Cache).
const CACHE = 'agentix-shell-v3';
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

// ── Web-Push (Firebase Cloud Messaging, Datennachrichten vom Cloud-Worker) ──
// Funktioniert auch bei geschlossener App, soweit die Plattform es erlaubt (iOS: nur als Home-Bildschirm-App ab 16.4).
self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = { data: { body: event.data ? event.data.text() : '' } }; }
  const data = payload.data || payload.notification || payload;
  const title = String(data.title || 'Agentix').slice(0, 120);
  event.waitUntil(self.registration.showNotification(title, {
    body: String(data.body || '').slice(0, 400),
    tag: data.tag || 'agentix',
    renotify: data.event === 'approval',
    requireInteraction: data.event === 'approval',
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    data: { link: data.link || './' },
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.link) || './', self.registration.scope);
  // Nur eigene Seiten öffnen (kein Weiterleiten auf fremde Adressen aus einer Nachricht).
  const url = target.origin === self.location.origin ? target.href : self.registration.scope;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const open = windows.find((client) => client.url.startsWith(self.registration.scope));
    if (open) { open.focus(); return open.navigate ? open.navigate(url) : undefined; }
    return self.clients.openWindow(url);
  }));
});
