/* Stargazer PWA Service Worker: network-first app shell & language packs, cache-first static data packs */
const CACHE_NAME = "__SG_CACHE_VERSION__";
const APP_SHELL = __SG_APP_SHELL__;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function networkFirst(req, fallbackToIndex = false) {
  return fetch(req)
    .then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    })
    .catch(() => caches.match(req).then((hit) => hit || (fallbackToIndex ? caches.match("./index.html") : undefined)));
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Bypass SEO & social preview assets so they never enter the PWA shell cache
  if (/\/(og-preview(-square)?\.jpg|robots\.txt|sitemap\.xml)$/.test(url.pathname)) return;

  // Dynamic data, language packs & manifest: always network-first so manifest hashes stay in sync
  if (
    url.pathname.endsWith("/data/events.json") ||
    url.pathname.endsWith("/pack_manifest.json") ||
    /\/packs\/lang_[^/]+\.json\.gz$/.test(url.pathname)
  ) {
    event.respondWith(networkFirst(req, false));
    return;
  }

  // Heavy immutable astronomy/city/trivia .tsv.gz packs: cache-first
  if (url.pathname.includes("/packs/")) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }))
    );
    return;
  }

  // App shell (HTML, JS, CSS): network-first so newly deployed builds take effect immediately
  event.respondWith(networkFirst(req, req.mode === "navigate"));
});
