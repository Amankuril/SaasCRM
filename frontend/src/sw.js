/*
 * Service worker of the installed app. It keeps only the built, public files (/assets and the
 * icons), which carry a hash in their name. Pages always come from the network, so nobody stays
 * on an old version, and answers of the API are never touched: they hold customer data.
 * vite.config.ts writes the build id in here and puts the file at /sw.js.
 */
const CACHE = 'app-__BUILD_ID__';
const OFFLINE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Offline</title><body style="font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#1d1d1e;background:#ebedf1;text-align:center"><div><h1 style="font-size:20px">You are offline</h1><p>Check your internet connection and try again.</p><button onclick="location.reload()" style="font:inherit;padding:10px 20px;border:0;border-radius:12px;background:#080808;color:#fff">Try again</button></div>`;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    // Links to files and the API answer for themselves.
    if (url.pathname.startsWith('/api/')) return;
    event.respondWith(fetch(request).catch(() => new Response(OFFLINE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
    return;
  }
  if (!url.pathname.startsWith('/assets/') && !url.pathname.startsWith('/icons/')) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const kept = await cache.match(request);
      if (kept) return kept;
      const res = await fetch(request);
      // A missing file can be answered with the app's page: that must not be kept as a script.
      if (res.ok && res.status === 200 && !(res.headers.get('content-type') || '').includes('text/html')) await cache.put(request, res.clone());
      return res;
    }),
  );
});
