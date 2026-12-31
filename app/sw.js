/**
 * Lets the browser version open with no internet. It asks the network first, so
 * updates arrive at once, and falls back to the last copy. The server version
 * never uses it, and it never touches database requests.
 */
// Starts with STORAGE from config.js. Other apps share this address, so only
// caches whose names start with it may be deleted.
const PREFIX = 'saba-billing-3e7a-';
const CACHE = `${PREFIX}3.2.0`;
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'saba-setup.sql', 'styles/app.css',
  'assets/saba-icon.png', 'assets/saba-logo.png',
  'src/watchdog.js', 'src/main.js', 'src/mode.js', 'src/cloud.js',
  ...['app', 'csv', 'dom', 'icons', 'qr', 'ui'].map((name) => `src/core/${name}.js`),
  'src/db/idb.js', 'src/net/client.js', 'src/net/crypto.js',
  ...['commands', 'config', 'day', 'money', 'orders', 'pricing', 'queries', 'receipt', 'reports', 'sample',
    'sync', 'till', 'unit', 'accounts'].map((name) => `src/shared/${name}.js`),
  ...['billing', 'customer', 'dashboard', 'dish', 'kitchen', 'manage', 'order', 'orders', 'part', 'pay',
    'reports', 'setup', 'tables'].map((name) => `src/views/${name}.js`),
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name.startsWith(PREFIX) && name !== CACHE)
      .map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(event.request);
      if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
      return response;
    } catch (error) {
      const saved = await cache.match(event.request, { ignoreSearch: true });
      if (saved) return saved;
      throw error;
    }
  })());
});
