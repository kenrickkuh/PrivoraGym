/* PRIVORA service worker — app-shell caching. API calls are never cached (bookings & payments must be live). */
const VERSION = 'privora-v5';
const SHELL = [
  '/app/', '/offline.html', '/manifest.webmanifest',
  '/assets/css/privora.css', '/assets/css/app.css', '/assets/js/core.js', '/assets/js/i18n.js', '/assets/js/i18n-nl.js', '/assets/js/app.js',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/favicon-64.png', '/assets/img/logo-mark.webp', '/assets/img/logo-word.webp', '/assets/img/logo-full.webp',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return; // always network
  if (e.request.mode === 'navigate') {
    // network-first for pages, fall back to cached shell / offline page
    e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match(url.pathname.startsWith('/app') ? '/app/' : '/offline.html'))));
    return;
  }
  // code & styles: network first (a new deploy is used immediately), cache only when offline
  if (/\.(css|js|webmanifest)$/.test(url.pathname)) {
    e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); } return r; })
      .catch(() => caches.match(e.request)));
    return;
  }
  // images & fonts: cache first, refreshed in the background
  e.respondWith(caches.match(e.request).then((cached) => {
    const net = fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); } return r; }).catch(() => cached);
    return cached || net;
  }));
});
// Prepared for Web Push (activates once VAPID keys + a push sender are configured server-side)
self.addEventListener('push', (e) => {
  const d = e.data ? e.data.json() : { title: 'PRIVORA', body: '' };
  e.waitUntil(self.registration.showNotification(d.title || 'PRIVORA', { body: d.body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: d.url || '/app/' } }));
});
self.addEventListener('notificationclick', (e) => { e.notification.close(); e.waitUntil(clients.openWindow(e.notification.data?.url || '/app/')); });
