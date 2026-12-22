// Service worker of the game. Vite fills in the build id and the file list at build time (see vite.config.ts), then writes dist/sw.js.
//
// 1. App files (index.html, hashed JS/CSS, icons) are stored per build in `downhill-app-<build>`. The page itself is
//    network-first, so a new deploy shows at once; offline it comes from the store. Hashed files are cache-first.
//    A new worker waits until the old pages close, so a running game never loses its lazy chunks.
// 2. Game files (assets/<folder>/<file>?v=<hash>) are read from `downhill-assets-v1`, which the page fills
//    (src/assets/store.ts) and prunes by manifest hash. The worker never writes there and never deletes there.
const BUILD = '__BUILD__';
const APP_CACHE = `downhill-app-${BUILD}`;
const ASSET_CACHE = 'downhill-assets-v1';
const PRECACHE = __PRECACHE__;
const GAME_DIRS = /\/assets\/(textures|models|hdri|sounds)\//;
const PAGE_KEY = new URL('index.html', self.registration.scope).href;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(PRECACHE.map((u) => new Request(new URL(u, self.registration.scope).href, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith('downhill-app-') && k !== APP_CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;

  if (GAME_DIRS.test(url.pathname)) {
    if (!url.searchParams.has('v')) return; // an unversioned game file: the page loads it without the store
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (c) => (await c.match(req.url)) ?? fetch(req)),
    );
    return;
  }
  if (/\/assets\/(manifest(-lite)?|sizes)\.json$/.test(url.pathname)) return; // always the network (the page keeps its own copy)

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const c = await caches.open(APP_CACHE);
        try {
          // no-cache: ask the server whether the page changed (a 304 costs almost nothing), so a deploy shows at once even with a 10 minute max-age.
          const res = await withTimeout(fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }), 4000);
          if (res.ok) void c.put(PAGE_KEY, res.clone());
          return res;
        } catch {
          return (await c.match(PAGE_KEY)) ?? (await caches.match(PAGE_KEY)) ?? Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const hit = await caches.match(req, { ignoreSearch: false });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && !res.redirected) {
        const c = await caches.open(APP_CACHE);
        void c.put(req, res.clone());
      }
      return res;
    })(),
  );
});
