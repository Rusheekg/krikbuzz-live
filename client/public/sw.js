// App shell only. API, WebSocket and anything non-GET or cross-origin never touch this worker,
// so auth, chat, Ask and predictions are never cached. Offline scores live in offline.js.
const CACHE = 'krikbuzz-shell-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('push', event => {
  let note = {};
  try { note = event.data.json(); } catch { /* show the generic text */ }
  event.waitUntil(self.registration.showNotification(note.title || 'Krikbuzz Live', {
    body: note.body || 'Match update', icon: '/icon-192.png', badge: '/icon-192.png', tag: 'krikbuzz', data: { url: note.url || '/' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(self.location.origin));
    return open ? open.focus().then(c => { c.navigate?.(url); }) : self.clients.openWindow(url);
  }));
});

const shell = url => url.origin === self.location.origin && !/^\/(api|ws)(\/|$)/.test(url.pathname);

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !shell(url)) return;
  if (request.mode === 'navigate') {
    // Network first with no HTTP cache, so a new deploy is picked up on the next open.
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then(res => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put('/', copy)); }
          return res;
        })
        .catch(() => caches.match('/').then(hit => hit || Response.error())),
    );
  } else if (url.pathname.startsWith('/assets/')) {
    // Hashed file names never change content, so cache first is safe.
    event.respondWith(
      caches.match(request).then(hit => hit || fetch(request).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(request, copy)); }
        return res;
      })),
    );
  }
});
