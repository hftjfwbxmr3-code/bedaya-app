const CACHE_NAME = 'bedaya-v2-core-v24';
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './logo-192.png',
  './logo-512.png',
  './js/config.js',
  './js/core/merge-engine.js',
  './js/core/storage-sync.js',
  './js/core/quran-validator.js',
  './js/core/wird-engine.js',
  './js/core/recitation-engine.js',
  './js/core/analytics-engine.js',
  './js/core/prayer-alerts.js',
  './knowledge.json',
  './js/data/hisn-adhkar.js',
  './js/ui/bedaya-v2-bridge.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(STATIC_ASSETS))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never cache Supabase auth/rest requests or requests with Authorization headers
  if (req.headers.has('Authorization') || url.pathname.includes('/auth/v1/') || url.pathname.includes('/rest/v1/')) {
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Heavy images: Cache-First
  if (url.pathname.endsWith('.png') || url.pathname.endsWith('.jpg') || url.pathname.endsWith('.svg')) {
    event.respondWith(
      caches.match(req).then(cached => cached || fetch(req).then(res => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy)).catch(() => {});
        }
        return res;
      }))
    );
    return;
  }

  // HTML, JS, JSON: Network-First so new updates apply immediately on first open, with Offline Cache fallback
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then(res => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || './';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const c of list) {
        if ('focus' in c) {
          c.focus();
          if (typeof c.postMessage === 'function') {
            c.postMessage({ type: 'BEDAYA_NAVIGATE', url: targetUrl });
          }
          return c;
        }
      }
      if (clients.openWindow) return clients.openWindow(targetUrl);
    })
  );
});

self.addEventListener('push', event => {
  let payload = {
    title: '🕌 تطبيق بداية',
    body: 'حان الآن موعد الصلاة — تقبّل الله طاعتك',
    url: './'
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = Object.assign(payload, parsed || {});
    }
  } catch (err) {
    try {
      if (event.data) payload.body = event.data.text();
    } catch (_) {}
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: './logo-192.png',
      badge: './logo-192.png',
      dir: 'rtl',
      lang: 'ar',
      tag: 'bedaya-prayer-push',
      renotify: true,
      data: { url: payload.url || './' }
    })
  );
});
