/* AeronavHAHO Service Worker - Supporto Offline, Tile Mappe Locali (inclusa Custom Map MOBAC) & NOAA GFS */
const CACHE_NAME = 'aeronavhaho-noaa-v4';
const TILE_CACHE_NAME = 'aeronav-tiles-v1';
const STATIC_ASSETS = [
  './',
  './index.html',
  './nav.html',
  './mgrs-core.js',
  './custom-map.js',
  './team-client.js',
  './manifest.json',
  './icon-192.svg'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS).catch(() => {}))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== TILE_CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

function isMapTileRequest(url) {
  if (
    url.hostname === 'tiles.maps.eox.at' ||
    url.hostname === 'gibs.earthdata.nasa.gov' ||
    url.hostname === 'server.arcgisonline.com' ||
    url.hostname === 'tile.openstreetmap.org' ||
    url.hostname.endsWith('.virtualearth.net')
  ) {
    return true;
  }
  return /\/\d+\/\d+\/\d+\.(png|jpg|jpeg|webp)(\?.*)?$/i.test(url.pathname);
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  if (isMapTileRequest(url)) {
    event.respondWith(
      caches.open(TILE_CACHE_NAME).then((cache) =>
        cache.match(event.request).then((cached) => {
          if (cached) return cached;
          return fetch(event.request).then((response) => {
            if (response && (response.status === 200 || response.type === 'opaque')) {
              cache.put(event.request, response.clone());
            }
            return response;
          });
        })
      )
    );
    return;
  }

  if (url.hostname === 'api.open-meteo.com' && url.pathname.includes('/gfs')) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((response) => {
        if (response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
