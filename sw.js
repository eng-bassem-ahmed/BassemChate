/* BASSEM — Service Worker
   شبكة أولاً (تحديثات تظهر فورًا) + نسخة احتياطية للعمل بدون إنترنت
   + استقبال ضغطة الإشعار وفتح المحادثة */
const CACHE = 'bassem-shell-v5';
const ASSETS = [
  './', './index.html', './styles.css', './config.js', './app.js',
  './icon.svg', './icon-192.png', './icon-512.png', './manifest.webmanifest'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  event.respondWith(
    fetch(req)
      .then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => undefined);
        return res;
      })
      .catch(() => caches.match(req).then(hit => hit || caches.match('./index.html')))
  );
});

/* ضغط على الإشعار: نركّز التطبيق ونفتح المحادثة */
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil((async () => {
    const list = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (list.length) {
      const client = list[0];
      try { await client.focus(); } catch (_) {}
      if (data.convId) {
        client.postMessage({ type: 'open-conv', convId: data.convId });
      } else if (data.requests) {
        client.postMessage({ type: 'open-people' });
      }
      return;
    }
    if (clients.openWindow) {
      await clients.openWindow(data.url || './');
    }
  })());
});
