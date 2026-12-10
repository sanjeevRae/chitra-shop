/* Chitra Shop service worker.
 *
 * Ecommerce safety rules (do not weaken):
 * - Only GET requests are ever handled, and only for public content.
 * - /api/*, /admin and all account/checkout paths are NEVER cached:
 *   sessions, profiles, cart responses, orders, checkout and payment
 *   data always come from the network.
 * - Requests carrying an Authorization header are never cached.
 * - Prices and stock are always re-fetched from the network first;
 *   cached pages are only a fallback when the network fails, so a
 *   customer can never check out at a stale cached price (checkout
 *   itself is never cached and always talks to the live API).
 *
 * Update flow: a new worker waits instead of taking over. The page
 * shows an "update available" prompt (components/PwaRegister.tsx);
 * only when the user taps Update does the page post SKIP_WAITING.
 */

const VERSION = 'v1';
const STATIC_CACHE = `chitra-static-${VERSION}`;
const PAGES_CACHE = `chitra-pages-${VERSION}`;
const IMAGES_CACHE = `chitra-images-${VERSION}`;
const KNOWN_CACHES = [STATIC_CACHE, PAGES_CACHE, IMAGES_CACHE];

// App shell essentials precached at install time.
const PRECACHE_URLS = [
  '/offline',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

// Path prefixes that must always go to the network and never be cached.
const NEVER_CACHE_PREFIXES = [
  '/api/',
  '/admin',
  '/cart',
  '/checkout',
  '/orders',
  '/profile',
  '/thank-you',
  '/feeds/',
];

const MAX_IMAGE_ENTRIES = 150;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      // No skipWaiting here: updates wait for the user's tap.
      .catch(() => undefined)
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => !KNOWN_CACHES.includes(key)).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data && event.data.type === 'CLEAR_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
    );
  }
});

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxEntries) {
    await cache.delete(keys[0]);
    return trimCache(cacheName, maxEntries);
  }
  return undefined;
}

function isNeverCache(url) {
  return NEVER_CACHE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

// Stale-while-revalidate for static files and product images: serve the
// cached copy instantly, refresh it in the background.
async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreSearch: true });
  const network = fetch(request)
    .then((response) => {
      if (response && (response.status === 200 || response.type === 'opaque')) {
        cache.put(request, response.clone()).then(() => trimCache(cacheName, MAX_IMAGE_ENTRIES));
      }
      return response;
    })
    .catch(() => cached);
  return cached || network;
}

// Network-first for public pages: fresh prices/stock whenever online,
// cached copy (or the offline page) only when the network fails.
async function networkFirstPage(request) {
  const cache = await caches.open(PAGES_CACHE);
  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    const offline = await caches.match('/offline');
    if (offline) return offline;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only GET, only http(s). Everything else goes straight to the network.
  if (request.method !== 'GET' || !request.url.startsWith('http')) return;

  // Personalized requests are never cached.
  if (request.headers.has('authorization')) return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  if (sameOrigin) {
    if (isNeverCache(url)) return; // network only

    // Hashed build assets: immutable, cache-first.
    if (url.pathname.startsWith('/_next/static/')) {
      event.respondWith(staleWhileRevalidate(request, STATIC_CACHE));
      return;
    }

    // Site images and icons (not product data): stale-while-revalidate.
    if (url.pathname.startsWith('/images/') || url.pathname.startsWith('/icons/')) {
      event.respondWith(staleWhileRevalidate(request, STATIC_CACHE));
      return;
    }

    // Page navigations and other public GETs: network-first.
    event.respondWith(networkFirstPage(request));
    return;
  }

  // Product images from Cloudinary: stale-while-revalidate so repeat
  // browsing is fast and works briefly offline. Prices/stock never come
  // from here — they come from the (uncached) API.
  if (url.hostname === 'res.cloudinary.com' && request.destination === 'image') {
    event.respondWith(staleWhileRevalidate(request, IMAGES_CACHE));
  }
  // All other cross-origin requests (analytics, social pixels, payment
  // gateways) go straight to the network, untouched.
});
