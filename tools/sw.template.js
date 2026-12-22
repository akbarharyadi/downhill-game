// Service worker of the game. Vite fills in the build id and the file list at build time (see vite.config.ts), then writes dist/sw.js.
//
// 1. App files (index.html, hashed JS/CSS, icons) are stored per build in `downhill-app-<build>`. The page itself is
//    network-first, so a new deploy shows at once; offline it comes from the store. Hashed files are cache-first.
//    A new worker waits until the old pages close, so a running game never loses its lazy chunks. It stores the page under the scope URL on install, so an offline start works after the first visit and after every update.
// 2. Game files (assets/<folder>/<file>?v=<hash>) are read from `downhill-assets-v1`, which the page fills
//    (src/assets/store.ts) and prunes by manifest hash. The worker never writes there and never deletes there.
const BUILD = '__BUILD__';
const APP_CACHE = `downhill-app-${BUILD}`;
const ASSET_CACHE = 'downhill-assets-v1';
const PRECACHE = __PRECACHE__;
const GAME_DIRS = /\/assets\/(textures|models|hdri|sounds)\//;
// The page is stored under the scope URL, the address a player opens (not index.html: Cloudflare Pages redirects /index.html to /, and a navigation cannot use a redirected response).
const PAGE_KEY = self.registration.scope;
// Vite puts a content hash into the name of these files: a stored copy with the same URL has the same bytes.
const HASHED = /\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(js|css|wasm)$/;

// A new build copies the hashed files from the cache of an older build and downloads only the missing files.
// The page, the icons and the web app manifest are asked again (a 304 costs almost nothing). The page is stored under PAGE_KEY at once, so the first offline start works.
async function precache() {
  const c = await caches.open(APP_CACHE);
  await Promise.all(
    PRECACHE.map(async (u) => {
      const href = new URL(u, self.registration.scope).href;
      if (HASHED.test(href)) {
        const old = await caches.match(href);
        if (old) return void (await c.put(href, old));
      }
      const res = await fetch(href, { cache: HASHED.test(href) ? 'default' : 'no-cache', credentials: 'same-origin' });
      if (!res.ok || res.redirected) throw new Error(`precache ${u}: HTTP ${res.status}${res.redirected ? ' (redirected)' : ''}`);
      await c.put(href, res);
    }),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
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
          // A redirected response (e.g. /index.html -> / on Cloudflare) cannot answer a navigation: send the browser to the new address, and do not store it.
          if (res.redirected) return Response.redirect(res.url, 302);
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
