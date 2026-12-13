const version = 'mnemo-mobile-2.2.2-1';
self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll([
    './', './index.html', './style.css', './app.js', './app.webmanifest',
    './icon-180.png', './icon-192.png', './icon-512.png', './markdown-it.min.js'
  ])));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('mnemo-mobile-') && key !== version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith(self.registration.scope)) return;
  event.respondWith(caches.open(version).then(async cache =>
    (await cache.match(event.request, { ignoreSearch: true })) || fetch(event.request)));
});
