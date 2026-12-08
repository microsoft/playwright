self.addEventListener('install', () => {
  console.log('service worker installed');
  self.skipWaiting();
});

self.addEventListener('activate', event => event.waitUntil(clients.claim()));

self.addEventListener('fetch', event => {
  if (event.request.mode === 'navigate')
    console.log('service worker navigate');
  if (!event.request.url.endsWith('/data.json'))
    return;
  console.log('service worker fetch data.json');
  event.respondWith(fetch('/simple.json'));
});
