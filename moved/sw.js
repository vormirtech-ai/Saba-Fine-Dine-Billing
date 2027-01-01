// The old copy of Saba moved to https://vormirtech-ai.github.io/saba-pos/.
// This replaces its offline worker and removes itself. It deletes no caches:
// saba-pos, on the same website, uses the same cache names.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (event) { event.waitUntil(self.registration.unregister()); });
