/* Stargazer PWA Service Worker: network-first app shell & language packs, cache-first static data packs */
const CACHE_NAME = "stargazer-web-33f107ae444a";
const APP_SHELL = ["./","./index.html","./styles.css","./standalone.css","./manifest.webmanifest","./icons/icon.svg","./icons/icon-192.png","./icons/icon-512.png","./app.js","./astro.js","./backup_manager.js","./companion_stub.js","./data_aliases.js","./data_cities.js","./data_constellations.js","./data_dso.js","./data_stars.js","./data_trivia.js","./debug_stub.js","./events_engine.js","./help_base.js","./help_content.js","./help_ui.js","./i18n.js","./pack_config.js","./planner_engine.js","./platform_bridge.js","./query_form_ui.js","./reminder_feasibility.js","./renderer.js","./search_utils.js","./shared_utils.js","./vis_chart.js","./visibility_engine.js","./visibility_planner_ui.js"];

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
