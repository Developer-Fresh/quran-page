/* ==========================================================================
   Quran Page — Service Worker (Smart Offline Caching)
   - Shell cache: UI files (safe to update without wiping downloaded Juz!)
   - Data cache: api.quran.com page & chapter JSON
   - Audio cache: everyayah.com & download.quranicaudio.com MP3s
   ========================================================================== */

const SHELL_CACHE = 'quran-page-shell-v5';
const DATA_CACHE = 'quran-page-data-v1';
const AUDIO_CACHE = 'quran-page-audio-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './about.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const keep = new Set([SHELL_CACHE, DATA_CACHE, AUDIO_CACHE]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((k) => {
          if (!keep.has(k)) return caches.delete(k);
          return null;
        })
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 1) Quran.com API data — Cache-first so downloaded/visited pages work offline
  if (url.hostname === 'api.quran.com') {
    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok) {
            cache.put(req, fresh.clone());
          }
          return fresh;
        } catch (err) {
          return cached || Promise.reject(err);
        }
      })
    );
    return;
  }

  // 2) Audio MP3s (EveryAyah & QuranicAudio) — Cache-first when downloaded!
  //    Skip Range requests in cache lookup so streaming seeks still work smoothly.
  if (
    url.hostname === 'everyayah.com' ||
    url.hostname === 'download.quranicaudio.com' ||
    url.hostname === 'verses.quran.com'
  ) {
    if (req.headers.has('range')) {
      event.respondWith(
        caches.open(AUDIO_CACHE).then(async (cache) => {
          const cached = await cache.match(req.url);
          if (cached) {
            const buf = await cached.arrayBuffer();
            const rangeHeader = req.headers.get('range');
            const m = /bytes=(\d+)-(\d*)/.exec(rangeHeader || '');
            if (m) {
              const start = Number(m[1]);
              const end = m[2] ? Math.min(Number(m[2]), buf.byteLength - 1) : buf.byteLength - 1;
              if (start < buf.byteLength && start <= end) {
                return new Response(buf.slice(start, end + 1), {
                  status: 206,
                  statusText: 'Partial Content',
                  headers: {
                    'Content-Type': cached.headers.get('Content-Type') || 'audio/mpeg',
                    'Content-Range': `bytes ${start}-${end}/${buf.byteLength}`,
                    'Content-Length': String(end - start + 1),
                    'Accept-Ranges': 'bytes',
                  },
                });
              }
            }
            return new Response(buf, {
              status: 200,
              headers: { 'Content-Type': cached.headers.get('Content-Type') || 'audio/mpeg' },
            });
          }
          return fetch(req);
        })
      );
      return;
    }

    event.respondWith(
      caches.open(AUDIO_CACHE).then(async (cache) => {
        const cached = await cache.match(req.url);
        if (cached) return cached;
        return fetch(req);
      })
    );
    return;
  }

  // 3) Same-origin app shell — Network-first with instant cache fallback offline
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((fresh) => {
          if (fresh && fresh.ok) {
            const clone = fresh.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, clone));
          }
          return fresh;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match('./index.html')))
    );
  }
});
