/* Service worker du site public : installation + hors-ligne léger. Le contenu reste toujours "réseau d'abord". */
const CACHE = 'site-public-v1';
const OFFLINE_URL = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll([OFFLINE_URL, '/icons/icon-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // On laisse l'admin, l'API, les envois et les fichiers dynamiques au navigateur
  if (url.pathname.startsWith('/administrator') || url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return;
  if (/\.(xml|txt|webmanifest)$/.test(url.pathname) || url.pathname.endsWith('/sw-public.js') || url.pathname.endsWith('/sw.js')) return;

  // Pages : réseau d'abord (contenu toujours à jour), page hors-ligne si pas de connexion
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE_URL)));
    return;
  }

  // Fichiers générés (noms hachés) : cache d'abord
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })),
    );
  }
});
