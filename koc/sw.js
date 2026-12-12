// TempoKoç servis çalışanı: önce ağ, ağ yoksa önbellek. Böylece güncellemeler hemen gelir,
// bağlantı koptuğunda da uygulama açılır.
const CACHE = 'tempokoc-v1';
const CORE = ['./', './index.html', './icon.svg', './manifest.webmanifest',
  './js/app.js', './js/engine.js', './js/parser.js', './js/intents.js', './js/planner.js', './js/voice.js', './js/ai.js', './js/text.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('./index.html'))),
  );
});
