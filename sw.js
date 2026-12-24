/* Stargazer PWA Service Worker: offline app shell, cache-first packs, network-first events */
const CACHE_NAME = "stargazer-web-d788d65486e2";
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

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.endsWith("/data/events.json")) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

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

  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => (req.mode === "navigate" ? caches.match("./index.html") : undefined)))
  );
});
