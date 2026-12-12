// Service Worker PWA para YupayCloud SaaS — Soporte Kiosko Tablet / Móvil Offline
const CACHE_NAME = 'yupaycloud-saas-v14';
const PRECACHE_URLS = [
  '/index.html',
  '/kiosko',
  '/runtime-config.js',
  '/favicon.ico',
  '/kiosk-manifest.webmanifest',
  '/icon.svg',
  '/models/tiny_face_detector_model-weights_manifest.json',
  '/models/tiny_face_detector_model.bin',
  '/models/face_landmark_68_tiny_model-weights_manifest.json',
  '/models/face_landmark_68_tiny_model.bin',
  '/models/face_recognition_model-weights_manifest.json',
  '/models/face_recognition_model.bin',
];

function isValidAssetResponse(pathname, response) {
  if (!response || response.status !== 200) return false;
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if ((pathname.endsWith('.css') || pathname.endsWith('.js') || pathname.endsWith('.mjs')) && contentType.includes('text/html')) {
    return false;
  }
  return true;
}

function precacheDeferredChunksFromBundle(jsSource, cache) {
  const chunkMatches = jsSource.match(/chunk-[A-Za-z0-9_-]+\.(?:js|mjs)/g) || [];
  const uniqueChunks = Array.from(new Set(chunkMatches));
  for (const chunkName of uniqueChunks) {
    const chunkUrl = `/${chunkName}`;
    cache.match(chunkUrl).then((cached) => {
      if (cached) return;
      fetch(chunkUrl)
        .then((res) => {
          if (isValidAssetResponse(chunkUrl, res)) {
            cache.put(chunkUrl, res).catch(() => {});
          }
        })
        .catch(() => {});
    }).catch(() => {});
  }
}

function precacheHtmlAssets(htmlText, cache) {
  const assetMatches = htmlText.match(/(?:href|src)="(\/?(?:styles|main|polyfills|scripts|chunk)[^"]+\.(?:css|js|mjs))"/gi) || [];
  for (const attr of assetMatches) {
    const raw = attr.replace(/^(?:href|src)="/i, '').replace(/"$/, '');
    const normalized = raw.startsWith('/') ? raw : `/${raw}`;
    fetch(normalized)
      .then((res) => {
        if (isValidAssetResponse(normalized, res)) {
          const isMainBundle = /^\/main[^/]*\.(?:js|mjs)$/i.test(normalized);
          const textClone = isMainBundle ? res.clone() : null;
          cache.put(normalized, res).catch(() => {});
          if (textClone) {
            textClone.text().then((js) => precacheDeferredChunksFromBundle(js, cache)).catch(() => {});
          }
        }
      })
      .catch(() => {});
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_URLS).catch((err) => {
        console.warn('Pre-cache advertencia:', err);
      });
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Solo cachear peticiones GET del mismo origen que no sean /api/
  if (
    req.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/')
  ) {
    return;
  }

  const hasEnrollToken = url.searchParams.has('enroll') || url.searchParams.has('k');
  const isImmutableHashedAsset =
    /^\/(?:main|polyfills|styles|scripts|chunk)-[A-Za-z0-9_-]+\.(?:js|mjs|css)$/i.test(url.pathname) ||
    url.pathname.startsWith('/models/');

  // Cache-first para chunks con hash inmutable y modelos biométricos (cambio de pestaña instantáneo)
  if (isImmutableHashedAsset) {
    event.respondWith(
      caches.match(req).then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse;
        }
        return fetch(req).then((networkResponse) => {
          if (isValidAssetResponse(url.pathname, networkResponse)) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, responseClone).catch(() => {}));
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  // Network-first con validación de Content-Type y fallback offline
  event.respondWith(
    fetch(req)
      .then((networkResponse) => {
        if (isValidAssetResponse(url.pathname, networkResponse) && !hasEnrollToken) {
          const responseClone = networkResponse.clone();
          const contentType = (networkResponse.headers.get('content-type') || '').toLowerCase();
          const htmlClone = (req.mode === 'navigate' && contentType.includes('text/html'))
            ? networkResponse.clone()
            : null;
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(req, responseClone).catch(() => {});
            if (htmlClone) {
              htmlClone.text().then((html) => precacheHtmlAssets(html, cache)).catch(() => {});
            }
          });
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(req).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          if (req.mode === 'navigate') {
            return caches.match('/kiosko').then((kRes) => kRes || caches.match('/index.html'));
          }
        });
      })
  );
});
