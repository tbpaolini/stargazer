/** @file Standalone browser bridge replacing screen/kin_bridge.js in GH Pages (web) and single-file (offline) builds */
import { t as i18nT, formatLocaleNumber as i18nFmtNum, onI18nChange as i18nOnChange } from "../screen/i18n.js";
import { PACK_CONFIG } from "../screen/pack_config.js";

const STORAGE_PREFIX = "stargazer_v1:";
const IDB_NAME = "stargazer_packs_v1";
const IDB_STORE = "packs";
const MAX_VIS_CHARTS = 10;
const MAX_SAVE_BYTES = 100 * 1024 * 1024;
const memStore = new Map();

function getCfg() {
  const raw = typeof window !== "undefined" && window.__SG_CONFIG__ && typeof window.__SG_CONFIG__ === "object"
    ? window.__SG_CONFIG__
    : {};
  return {
    mode: raw.mode === "offline" ? "offline" : "web",
    eventsUrl: raw.eventsUrl || "./data/events.json",
    packsBaseUrl: String(raw.packsBaseUrl || "./packs").replace(/\/+$/, "")
  };
}

function lsGet(k) {
  try {
    if (typeof localStorage !== "undefined") return localStorage.getItem(STORAGE_PREFIX + k);
  } catch {}
  return memStore.has(k) ? memStore.get(k) : null;
}

function lsSet(k, v) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_PREFIX + k, v);
      return true;
    }
  } catch {}
  memStore.set(k, v);
  return true;
}

function lsDel(k) {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_PREFIX + k);
  } catch {}
  memStore.delete(k);
}

/** Return active runtime mode ("web" or "offline"). */
export function getRuntimeMode() { return getCfg().mode; }
/** Browser storage is active for standalone builds. */
export function hasPersistentStorage() { return true; }
/** Standalone builds are never embedded inside Kindroid. */
export function isEmbeddedInKindroid() { return false; }
/** External HTTPS links are always permitted in standalone browsers. */
export function canOpenExternalLinks() { return true; }
export function revokeAllKinAvatarUrls() {}
export function onAttachedKinsChanged() { return () => {}; }
export async function getAttachedKins() { return { ok: false, kins: [], current: null, standalone: true }; }
export async function fetchKinAvatarBlob() { return null; }
export async function getKinAvatarObjectUrl() { return null; }
export function formatStorageReadHint() { return "Browser storage read unavailable."; }
export async function submitMailboxJob() { throw new Error("Background runner is not used in standalone mode."); }

function getEmbeddedEvents() {
  const emb = typeof window !== "undefined" ? window.__SG_EMBEDDED_EVENTS__ : null;
  return emb && typeof emb === "object" && (emb.version || 1) >= 2 ? emb : null;
}

/** Read a text value from standalone browser storage. */
export async function readKinText(path) {
  const val = lsGet(path);
  if (val === null) return { ok: true, missing: true, timeout: false, body: null };
  return { ok: true, missing: false, timeout: false, body: val };
}

/** Read and parse a JSON value from standalone browser storage (with embedded events fallback). */
export async function readKinJson(path) {
  const raw = lsGet(path);
  let parsed = null;
  if (raw !== null) {
    try { parsed = JSON.parse(raw); } catch {
      return { ok: false, missing: false, timeout: false, data: null, parseError: true };
    }
  }
  if (path === "cache/events.json") {
    const emb = getEmbeddedEvents();
    if (emb && (!parsed || Number(emb.updatedAtMs || 0) > Number(parsed.updatedAtMs || 0))) {
      return { ok: true, missing: false, timeout: false, data: emb };
    }
  }
  if (raw === null) return { ok: true, missing: true, timeout: false, data: null };
  return { ok: true, missing: false, timeout: false, data: parsed };
}

/** Convenience JSON/text reader returning parsed value or null. */
export async function readKinFile(path) {
  const res = await readKinJson(path);
  if (res.ok && !res.missing) return res.data;
  const raw = lsGet(path);
  return raw !== null ? raw : null;
}

function pruneVisChartsDoc(obj) {
  if (!obj || typeof obj !== "object" || !obj.entries || typeof obj.entries !== "object") return obj;
  const entries = { ...obj.entries };
  const keys = Object.keys(entries);
  if (keys.length > MAX_VIS_CHARTS) {
    keys.sort((a, b) => Number(entries[a]?.computedAtMs || 0) - Number(entries[b]?.computedAtMs || 0));
    while (keys.length > MAX_VIS_CHARTS) delete entries[keys.shift()];
  }
  return { ...obj, entries };
}

/** Write a string or JSON-serializable object into standalone browser storage. */
export async function writeKinFile(path, bodyObj) {
  if (typeof path !== "string" || !path || path.includes("..") || path.includes("\\")) return false;
  let data = bodyObj;
  if (path === "cache/vis_charts.json" && data && typeof data === "object") {
    data = pruneVisChartsDoc(data);
  }
  let text;
  try { text = typeof data === "string" ? data : JSON.stringify(data); } catch { return false; }
  if (typeof text !== "string") return false;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_PREFIX + path, text);
      return true;
    }
  } catch {
    if (path.startsWith("cache/")) {
      memStore.set(path, text);
      return true;
    }
  }
  memStore.set(path, text);
  return true;
}

/** Open an external HTTPS URL safely in a new tab. */
export async function openExternalUrl(url) {
  if (typeof url !== "string" || url.length > 2000 || !/^https:\/\//i.test(url)) return false;
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}

function guessMime(name) {
  const low = name.toLowerCase();
  if (low.endsWith(".json")) return "application/json;charset=utf-8";
  if (low.endsWith(".csv")) return "text/csv;charset=utf-8";
  if (low.endsWith(".ics")) return "text/calendar;charset=utf-8";
  if (low.endsWith(".png")) return "image/png";
  if (low.endsWith(".txt")) return "text/plain;charset=utf-8";
  return "application/octet-stream";
}

/** Trigger a client-side file download via Blob ObjectURL. */
export async function saveKinFile(name, body) {
  const safeName = String(name || "stargazer_export.txt").replace(/[/\\:\0]/g, "_").slice(0, 120) || "stargazer_export.txt";
  const byteSize = body instanceof Blob ? body.size : (typeof TextEncoder !== "undefined" ? new TextEncoder().encode(String(body ?? "")).byteLength : String(body ?? "").length);
  if (byteSize > MAX_SAVE_BYTES) return { ok: false, mode: "browser", oversized: true };
  let url = null;
  try {
    const blob = body instanceof Blob ? body : new Blob([String(body)], { type: guessMime(safeName) });
    url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    const revokeTarget = url;
    setTimeout(() => { try { URL.revokeObjectURL(revokeTarget); } catch {} }, 10000);
    return { ok: true, mode: "browser" };
  } catch {
    if (url) try { URL.revokeObjectURL(url); } catch {}
    return { ok: false, mode: "browser" };
  }
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Decompress a gzip Uint8Array to UTF-8 text using browser-native DecompressionStream. */
export async function decompressGzipBytes(bytes) {
  if (typeof DecompressionStream !== "function") {
    throw new Error("This browser does not support DecompressionStream('gzip'). Please use a modern browser.");
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

async function sha256HexIfAvailable(bytes) {
  if (typeof crypto === "undefined" || !crypto.subtle || typeof crypto.subtle.digest !== "function") return null;
  try {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

function openPacksDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") { resolve(null); return; }
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

function idbGet(db, key) {
  return new Promise((resolve) => {
    if (!db) { resolve(null); return; }
    try {
      const req = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(typeof req.result === "string" ? req.result : null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

function idbPut(db, key, value) {
  return new Promise((resolve) => {
    if (!db) { resolve(false); return; }
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}

function idbDel(db, key) {
  return new Promise((resolve) => {
    if (!db) { resolve(false); return; }
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}

/** Load and decompress all 4 astronomy/city/trivia packs (embedded Base64 in offline mode; IndexedDB + ./packs/ in web mode). */
export async function loadStandalonePacks(onProgress = null) {
  const cfg = getCfg();
  const keys = Object.keys(PACK_CONFIG.files);
  const validTexts = {};
  if (cfg.mode === "offline") {
    const emb = typeof window !== "undefined" ? window.__SG_EMBEDDED_PACKS__ : null;
    if (!emb) throw new Error("Embedded offline catalogs missing.");
    let done = 0;
    for (const key of keys) {
      const b64 = emb[key];
      if (!b64) continue;
      onProgress?.(`${i18nT("status.loading_catalogs")} (${++done}/${keys.length})`);
      validTexts[key] = await decompressGzipBytes(base64ToBytes(b64));
    }
    return { validTexts, version: PACK_CONFIG.version, modeLabel: "offline_embedded" };
  }
  const db = await openPacksDb();
  let done = 0;
  for (const key of keys) {
    const spec = PACK_CONFIG.files[key];
    const cacheKey = `${key}:${spec.rawSha256}`;
    onProgress?.(`${i18nT("status.loading_catalogs")} (${++done}/${keys.length})`);
    let text = await idbGet(db, cacheKey);
    if (!text) {
      const res = await fetch(`${cfg.packsBaseUrl}/${spec.gzName}`);
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${spec.gzName}`);
      const gzBytes = new Uint8Array(await res.arrayBuffer());
      if (spec.gzBytes && gzBytes.byteLength !== spec.gzBytes) {
        throw new Error(`Compressed size mismatch for ${spec.gzName}`);
      }
      text = await decompressGzipBytes(gzBytes);
      const rawBytes = new TextEncoder().encode(text);
      if (spec.rawBytes && rawBytes.byteLength !== spec.rawBytes) {
        throw new Error(`Uncompressed size mismatch for ${spec.name}`);
      }
      const rawSha = await sha256HexIfAvailable(rawBytes);
      if (rawSha && spec.rawSha256 && rawSha !== String(spec.rawSha256).toLowerCase()) {
        throw new Error(`SHA-256 mismatch for ${spec.name}`);
      }
      await idbPut(db, cacheKey, text);
    }
    validTexts[key] = text;
  }
  try { db?.close(); } catch {}
  return { validTexts, version: PACK_CONFIG.version, modeLabel: "web_pwa" };
}

async function fetchWithTimeout(url, ms = 10000) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return await fetch(url, { signal: AbortSignal.timeout(ms), cache: "no-cache" });
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal, cache: "no-cache" });
  } finally {
    clearTimeout(t);
  }
}

/** Refresh dynamic celestial events JSON from configured CORS-enabled URL, falling back gracefully when offline. */
export async function refreshStandaloneEvents({ force = false, maxAgeDays = 7, allowAuto = true, current = null } = {}) {
  const cfg = getCfg();
  const emb = getEmbeddedEvents();
  const cachedRes = await readKinJson("cache/events.json");
  let baseline = cachedRes?.ok && !cachedRes.missing && cachedRes.data ? cachedRes.data : current;
  if (emb && (!baseline || Number(emb.updatedAtMs || 0) > Number(baseline.updatedAtMs || 0))) {
    baseline = emb;
  }
  const ageMs = Date.now() - Number(baseline?.updatedAtMs || 0);
  const ttlMs = Math.max(1, Math.min(90, Number(maxAgeDays) || 7)) * 86400000;
  if (!force) {
    if (!allowAuto) return baseline || null;
    if (baseline && Number(baseline.version || 0) >= 2 && Number.isFinite(ageMs) && ageMs < ttlMs) return baseline;
  }
  try {
    const res = await fetchWithTimeout(cfg.eventsUrl, 10000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || Number(data.version || 0) < 2 || !Array.isArray(data.eclipses)) {
      throw new Error("Invalid events payload");
    }
    await writeKinFile("cache/events.json", data);
    return data;
  } catch {
    if (!force) return baseline || null;
    throw new Error("Offline or events feed unreachable — using cached events.");
  }
}

const PLANNER_WEATHER_TTL_MS = 45 * 60 * 1000;
const plannerWeatherCache = new Map();

/**
 * Check whether a cached Open-Meteo weather payload matches the requested coordinates within `maxDeg`.
 * Handles longitude wrap-around across the antimeridian (±180°).
 * @param {object|null} payload Weather payload containing numeric `lat`, `lon`, and `hourly` arrays
 * @param {number} lat Target latitude in degrees
 * @param {number} lon Target longitude in degrees
 * @param {number} [maxDeg=0.2] Maximum allowed coordinate delta in degrees
 * @returns {boolean} True when payload has usable hourly data near `(lat, lon)`
 */
function isWeatherPayloadNearLocation(payload, lat, lon, maxDeg = 0.2) {
  if (!payload || typeof payload !== "object") return false;
  if (!Array.isArray(payload.hourly?.time) || !Array.isArray(payload.hourly?.cloud_cover)) return false;
  const payloadLat = Number(payload.lat);
  const payloadLon = Number(payload.lon);
  if (!Number.isFinite(payloadLat) || !Number.isFinite(payloadLon)) return false;
  const latDelta = Math.abs(payloadLat - lat);
  const rawLonDelta = Math.abs(payloadLon - lon);
  const lonDelta = Math.min(rawLonDelta, 360 - rawLonDelta);
  return latDelta <= maxDeg && lonDelta <= maxDeg;
}

/**
 * Fetch and cache a 16-day hourly Open-Meteo cloud-cover forecast for one Planner target location.
 * Independent of the sky dome's Weather toggle; never throws, returning `payload: null` on offline/timeout.
 * @param {number} lat Target latitude in degrees
 * @param {number} lon Target longitude in degrees
 * @param {{existingPayload?:object|null,timeoutMs?:number,forceRefresh?:boolean,nowMs?:number,fetchFn?:Function|null}} [options={}] Fetch & cache options
 * @returns {Promise<{payload:object|null,source:"cache"|"live"|"unavailable",error?:string}>} Forecast result
 */
export async function fetchPlannerWeather(
  lat,
  lon,
  { existingPayload = null, timeoutMs = 6000, forceRefresh = false, nowMs = Date.now(), fetchFn = null } = {}
) {
  const numericLat = Number(lat);
  const numericLon = Number(lon);
  if (!Number.isFinite(numericLat) || !Number.isFinite(numericLon)) {
    return { payload: null, source: "unavailable", error: "Invalid coordinates" };
  }
  const clampedLat = Math.max(-90, Math.min(90, numericLat));
  const wrappedLon = (numericLon >= -180 && numericLon <= 180)
    ? numericLon
    : ((((numericLon + 180) % 360) + 360) % 360 - 180);
  const normalizedLon = wrappedLon === -180 ? 180 : wrappedLon;
  const cacheKey = `${clampedLat.toFixed(2)},${normalizedLon.toFixed(2)}`;

  if (!forceRefresh) {
    const cachedEntry = plannerWeatherCache.get(cacheKey);
    if (cachedEntry && (nowMs - Number(cachedEntry.fetchedAtMs || 0)) < PLANNER_WEATHER_TTL_MS) {
      return { payload: cachedEntry, source: "cache" };
    }
    if (
      isWeatherPayloadNearLocation(existingPayload, clampedLat, normalizedLon, 0.2) &&
      (nowMs - Number(existingPayload.fetchedAtMs || 0)) < PLANNER_WEATHER_TTL_MS
    ) {
      plannerWeatherCache.set(cacheKey, existingPayload);
      return { payload: existingPayload, source: "cache" };
    }
  }

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${clampedLat.toFixed(3)}&longitude=${normalizedLon.toFixed(3)}` +
    `&current=cloud_cover&hourly=cloud_cover&forecast_days=16&past_days=1&timezone=auto&timeformat=unixtime`;
  try {
    const response = typeof fetchFn === "function"
      ? await fetchFn(url, { timeoutMs })
      : await fetchWithTimeout(url, timeoutMs);
    if (!response || !response.ok) {
      throw new Error(`HTTP ${response?.status ?? "error"}`);
    }
    const json = await response.json();
    if (!Array.isArray(json?.hourly?.time) || !Array.isArray(json?.hourly?.cloud_cover)) {
      throw new Error("Invalid forecast payload");
    }
    const payload = {
      lat: clampedLat,
      lon: normalizedLon,
      timezone: typeof json.timezone === "string" ? json.timezone.trim() : null,
      utcOffsetSeconds: json.utc_offset_seconds ?? null,
      cloudCoverPct: Number(json.current?.cloud_cover ?? json.hourly.cloud_cover[0] ?? 0),
      hourly: json.hourly,
      fetchedAtMs: nowMs
    };
    plannerWeatherCache.set(cacheKey, payload);
    return { payload, source: "live" };
  } catch (err) {
    // Fall back to a slightly stale cached payload for this location if still within 24h
    const staleEntry = plannerWeatherCache.get(cacheKey);
    if (staleEntry && (nowMs - Number(staleEntry.fetchedAtMs || 0)) < 24 * 3600000) {
      return { payload: staleEntry, source: "cache" };
    }
    return { payload: null, source: "unavailable", error: err?.message || "Forecast unavailable" };
  }
}

/** Clear the in-memory Visibility Planner weather cache (utility used by tests). */
export function __clearPlannerWeatherCache() {
  plannerWeatherCache.clear();
}

/** Update read-only catalog summary counters in standalone Settings UI. */
export function syncStandaloneUi({ $, catalogs }) {
  if (!$ || !catalogs) return;
  const triviaCount = Object.keys(catalogs.trivia || {}).length;
  const statusEl = $("pack-status-text");
  if (statusEl) {
    const renderCatalogStatus = () => {
      const modeLabel = getRuntimeMode() === "offline" ? i18nT("cfg.lang_status_bundled").replace(/\.$/, "") : i18nT("cfg.cached_locally");
      statusEl.textContent = `${i18nT("count.stars", { count: catalogs.stars.length })} • ${i18nT("count.dsos", { count: catalogs.dsos.length })} • ${i18nT("count.cities", { count: catalogs.cities.length })} • ${i18nFmtNum(triviaCount)} ${i18nT("cfg.catalog_trivia")} (${modeLabel})`;
      if ($("cat-sum-stars")) $("cat-sum-stars").textContent = i18nFmtNum(catalogs.stars.length);
      if ($("cat-sum-dsos")) $("cat-sum-dsos").textContent = i18nFmtNum(catalogs.dsos.length);
      if ($("cat-sum-cities")) $("cat-sum-cities").textContent = i18nFmtNum(catalogs.cities.length);
      if ($("cat-sum-trivia")) $("cat-sum-trivia").textContent = i18nFmtNum(triviaCount);
    };
    renderCatalogStatus();
    i18nOnChange(renderCatalogStatus);
  }
}

/** Remove all standalone state keys (utility used by tests). */
export function __clearStandaloneStorage() {
  for (const k of ["state/settings.json", "state/observing_log.json", "state/planner_watchlists.json", "cache/events.json", "cache/vis_charts.json"]) {
    lsDel(k);
  }
  memStore.clear();
}

/**
 * Load one language pack (`lang_<cc>.json.gz`) in standalone (`web` or `offline`) mode.
 * Checks IndexedDB cache first; when absent, fetches from `cfg.packsBaseUrl` (with
 * fallback to `PACK_CONFIG.baseUrl`), verifies SHA-256 & byte sizes, decompresses, and caches.
 * @param {string} code Language code (e.g., "pt-BR", "ar")
 * @param {{force?:boolean, fetchFn?:Function}} [opts={}] Load options
 * @returns {Promise<{ok:boolean, data?:object, cached?:boolean, error?:string}>}
 */
export async function loadStandaloneLanguagePack(code, { force = false, fetchFn = null } = {}) {
  const spec = PACK_CONFIG?.languages?.[code];
  if (!spec) return { ok: false, error: `Unsupported language pack: ${code}` };
  const cacheKey = `lang:${code}:${spec.rawSha256}`;
  const db = await openPacksDb();
  try {
    if (!force && db) {
      const cachedText = await idbGet(db, cacheKey);
      if (typeof cachedText === "string" && cachedText.length > 0) {
        try {
          return { ok: true, data: JSON.parse(cachedText), cached: true };
        } catch {}
      }
    }
    const cfg = getCfg();
    const urls = [];
    if (cfg.packsBaseUrl) urls.push(`${cfg.packsBaseUrl.replace(/\/+$/, "")}/${spec.gzName}`);
    if (PACK_CONFIG.baseUrl) urls.push(`${PACK_CONFIG.baseUrl.replace(/\/+$/, "")}/${spec.gzName}`);
    let lastErr = null;
    for (const url of urls) {
      try {
        const res = typeof fetchFn === "function" ? await fetchFn(url) : await fetchWithTimeout(url, 20000);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const gzBytes = new Uint8Array(await res.arrayBuffer());
        if (spec.gzBytes && gzBytes.byteLength !== spec.gzBytes) {
          throw new Error(`Compressed size mismatch for ${spec.gzName}`);
        }
        const text = await decompressGzipBytes(gzBytes);
        const rawBytes = new TextEncoder().encode(text);
        if (spec.rawBytes && rawBytes.byteLength !== spec.rawBytes) {
          throw new Error(`Uncompressed size mismatch for ${spec.name}`);
        }
        const rawSha = await sha256HexIfAvailable(rawBytes);
        if (rawSha && spec.rawSha256 && rawSha !== String(spec.rawSha256).toLowerCase()) {
          throw new Error(`SHA-256 mismatch for ${spec.name}`);
        }
        const parsed = JSON.parse(text);
        if (db) await idbPut(db, cacheKey, text);
        return { ok: true, data: parsed, cached: false };
      } catch (err) {
        lastErr = err;
      }
    }
    return { ok: false, error: lastErr?.message || "Offline or unreachable" };
  } catch (err) {
    return { ok: false, error: err?.message || "Language pack load failed" };
  } finally {
    try { db?.close(); } catch {}
  }
}

/** Return sorted list of language codes currently cached in IndexedDB for this manifest version. */
export async function listCachedStandaloneLanguages() {
  const langs = PACK_CONFIG?.languages || {};
  const db = await openPacksDb();
  const cached = [];
  try {
    for (const [code, spec] of Object.entries(langs)) {
      const hit = db ? await idbGet(db, `lang:${code}:${spec.rawSha256}`) : null;
      if (typeof hit === "string" && hit.length > 0) cached.push(code);
    }
  } finally {
    try { db?.close(); } catch {}
  }
  return cached.sort();
}

/** Download and cache all configured language packs in standalone mode. */
export async function downloadAllStandaloneLanguages(onProgress = null) {
  const codes = Object.keys(PACK_CONFIG?.languages || {});
  const downloaded = [];
  const failed = [];
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    onProgress?.(i, codes.length, code);
    const res = await loadStandaloneLanguagePack(code);
    if (res.ok) downloaded.push(code);
    else failed.push({ code, error: res.error });
  }
  onProgress?.(codes.length, codes.length, null);
  return { downloaded, failed };
}

/** Remove all cached language packs from IndexedDB in standalone mode. */
export async function clearCachedStandaloneLanguages() {
  const langs = PACK_CONFIG?.languages || {};
  const db = await openPacksDb();
  try {
    for (const [code, spec] of Object.entries(langs)) {
      if (db) await idbDel(db, `lang:${code}:${spec.rawSha256}`);
    }
  } finally {
    try { db?.close(); } catch {}
  }
  return true;
}
