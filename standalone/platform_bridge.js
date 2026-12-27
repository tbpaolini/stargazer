/** @file Standalone browser bridge replacing screen/kin_bridge.js in GH Pages (web) and single-file (offline) builds */
import { t as i18nT, formatLocaleNumber as i18nFmtNum, formatLocaleDateTime as i18nFmtDate, onI18nChange as i18nOnChange } from "../screen/i18n.js";
import { PACK_CONFIG } from "../screen/pack_config.js";

const STORAGE_PREFIX = "stargazer_v1:";
const IDB_NAME = "stargazer_packs_v1";
const IDB_STORE = "packs";
const MAX_VIS_CHARTS = 10;
const MAX_SAVE_BYTES = 100 * 1024 * 1024;
const memStore = new Map();

/** Get Cfg @returns {*} */
function getCfg() {
  const raw = typeof window !== "undefined" && window.__SG_CONFIG__ && typeof window.__SG_CONFIG__ === "object"
    ? window.__SG_CONFIG__
    : {};
  return {
    mode: raw.mode === "offline" ? "offline" : "web",
    eventsUrl: raw.eventsUrl || "./data/events.json",
    packsBaseUrl: String(raw.packsBaseUrl || "./packs").replace(/\/+$/, ""),
    buildTime: raw.buildTime || null,
    commit: raw.commit || null,
    versionUrl: raw.versionUrl || null,
    downloadUrl: raw.downloadUrl || null
  };
}

/** Ls Get @param {*} k @returns {*} */
function lsGet(k) {
  try {
    if (typeof localStorage !== "undefined") return localStorage.getItem(STORAGE_PREFIX + k);
  } catch {}
  return memStore.has(k) ? memStore.get(k) : null;
}

/** Ls Set @param {*} k @param {*} v @returns {*} */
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

/** Ls Del @param {*} k @returns {*} */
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
/** Revoke All Kin Avatar Urls @returns {*} */
export function revokeAllKinAvatarUrls() {}
/** On Attached Kins Changed @returns {*} */
export function onAttachedKinsChanged() { return () => {}; }
/** Get Attached Kins @returns {Promise<*>} */
export async function getAttachedKins() { return { ok: false, kins: [], current: null, standalone: true }; }
/** Fetch Kin Avatar Blob @returns {Promise<*>} */
export async function fetchKinAvatarBlob() { return null; }
/** Get Kin Avatar Object Url @returns {Promise<*>} */
export async function getKinAvatarObjectUrl() { return null; }
/** Format Storage Read Hint @returns {*} */
export function formatStorageReadHint() { return i18nT("bridge.browser_read_unavail"); }
/** Submit Mailbox Job @returns {Promise<*>} */
export async function submitMailboxJob() { throw new Error("Background runner is not used in standalone mode."); }

/** Get Embedded Events @returns {*} */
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

/** Prune Vis Charts Doc @param {*} obj @returns {*} */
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

/** Guess Mime @param {*} name @returns {*} */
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

/** Base64 To Bytes @param {*} b64 @returns {*} */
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

/** Sha256 Hex If Available @param {*} bytes @returns {Promise<*>} */
async function sha256HexIfAvailable(bytes) {
  if (typeof crypto === "undefined" || !crypto.subtle || typeof crypto.subtle.digest !== "function") return null;
  try {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/** Open Packs Db @returns {*} */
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

/** Idb Get @param {*} db @param {*} key @returns {*} */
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

/** Idb Put @param {*} db @param {*} key @param {*} value @returns {*} */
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

/** Idb Del @param {*} db @param {*} key @returns {*} */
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
  try {
  let done = 0;
  for (const key of keys) {
    const spec = PACK_CONFIG.files[key];
    const cacheKey = `${key}:${spec.rawSha256}`;
    onProgress?.(`${i18nT("status.loading_catalogs")} (${++done}/${keys.length})`);
    let text = await idbGet(db, cacheKey);
    if (!text) {
      const res = await fetchWithTimeout(`${cfg.packsBaseUrl}/${spec.gzName}`, 25000);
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
  } finally { try { db?.close(); } catch {} }
  return { validTexts, version: PACK_CONFIG.version, modeLabel: "web_pwa" };
}

/** Fetch With Timeout @param {*} url @param {*} ms @returns {Promise<*>} */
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
    throw new Error(i18nT("bridge.events_offline_cached"));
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

let _standaloneCatalogUnsub = null;
/** Update read-only catalog summary counters in standalone Settings UI. */
export function syncStandaloneUi({ $, catalogs }) {
  if (!$ || !catalogs) return;
  const triviaCount = Object.keys(catalogs.trivia || {}).length;
  const statusEl = $("pack-status-text");
  if (statusEl) {
    const renderCatalogStatus = () => {
      const modeLabel = getRuntimeMode() === "offline" ? i18nT("cfg.lang_status_bundled").replace(/[.。।]$/, "") : i18nT("cfg.cached_locally");
      statusEl.textContent = `${i18nT("count.stars", { count: catalogs.stars.length })} • ${i18nT("count.dsos", { count: catalogs.dsos.length })} • ${i18nT("count.cities", { count: catalogs.cities.length })} • ${i18nFmtNum(triviaCount)} ${i18nT("cfg.catalog_trivia")} — ${modeLabel}`;
      if ($("cat-sum-stars")) $("cat-sum-stars").textContent = i18nFmtNum(catalogs.stars.length);
      if ($("cat-sum-dsos")) $("cat-sum-dsos").textContent = i18nFmtNum(catalogs.dsos.length);
      if ($("cat-sum-cities")) $("cat-sum-cities").textContent = i18nFmtNum(catalogs.cities.length);
      if ($("cat-sum-trivia")) $("cat-sum-trivia").textContent = i18nFmtNum(triviaCount);
    };
    renderCatalogStatus();
    _standaloneCatalogUnsub?.();
    _standaloneCatalogUnsub = i18nOnChange(renderCatalogStatus);
  }
  if (getRuntimeMode() === "offline") {
    initOfflineUpdateUi($);
  }
}

/** Remove all standalone state keys (utility used by tests). */
export function __clearStandaloneStorage() {
  for (const k of ["state/settings.json", "state/observing_log.json", "state/planner_watchlists.json", "state/offline_update.json", "cache/events.json", "cache/vis_charts.json"]) {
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
    return { ok: false, error: lastErr?.message || i18nT("bridge.offline_unreach") };
  } catch (err) {
    return { ok: false, error: err?.message || i18nT("bridge.lang_load_failed") };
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
// ---------------------------------------------------------------------------
// Offline Single-File Edition Update Checker (offline mode only)
// ---------------------------------------------------------------------------

const OFFLINE_UPDATE_STORE_KEY = "state/offline_update.json";
const DEFAULT_OFFLINE_VERSION_URL = "https://raw.githubusercontent.com/tbpaolini/stargazer/offline/version.json";
const DEFAULT_OFFLINE_DOWNLOAD_URL = "https://raw.githubusercontent.com/tbpaolini/stargazer/offline/stargazer.html";

/** Default settings for the offline single-file edition update checker. */
export const DEFAULT_OFFLINE_UPDATE_SETTINGS = Object.freeze({
  enabled: true,
  intervalDays: 7,
  suppressModal: false,
  lastCheckedMs: 0,
  lastResult: null
});

/**
 * Read persisted offline update-check settings from localStorage.
 * @returns {{enabled:boolean, intervalDays:number, suppressModal:boolean, lastCheckedMs:number, lastResult:object|null}}
 */
export function getOfflineUpdateSettings() {
  const raw = lsGet(OFFLINE_UPDATE_STORE_KEY);
  let parsed = null;
  if (typeof raw === "string" && raw.trim()) {
    try { parsed = JSON.parse(raw); } catch {}
  }
  const intervalDays = Math.min(90, Math.max(1, Math.round(Number(parsed?.intervalDays ?? DEFAULT_OFFLINE_UPDATE_SETTINGS.intervalDays) || 7)));
  return {
    enabled: parsed?.enabled !== undefined ? Boolean(parsed.enabled) : DEFAULT_OFFLINE_UPDATE_SETTINGS.enabled,
    intervalDays,
    suppressModal: Boolean(parsed?.suppressModal),
    lastCheckedMs: Number.isFinite(Number(parsed?.lastCheckedMs)) ? Number(parsed.lastCheckedMs) : 0,
    lastResult: parsed?.lastResult && typeof parsed.lastResult === "object" ? parsed.lastResult : null
  };
}

/**
 * Merge and persist offline update-check settings to localStorage.
 * @param {Partial<typeof DEFAULT_OFFLINE_UPDATE_SETTINGS>} [patch={}] Settings fields to update
 * @returns {{enabled:boolean, intervalDays:number, suppressModal:boolean, lastCheckedMs:number, lastResult:object|null}}
 */
export function saveOfflineUpdateSettings(patch = {}) {
  const cur = getOfflineUpdateSettings();
  const next = {
    ...cur,
    ...patch
  };
  next.enabled = Boolean(next.enabled);
  next.intervalDays = Math.min(90, Math.max(1, Math.round(Number(next.intervalDays) || 7)));
  next.suppressModal = Boolean(next.suppressModal);
  next.lastCheckedMs = Number.isFinite(Number(next.lastCheckedMs)) ? Number(next.lastCheckedMs) : 0;
  lsSet(OFFLINE_UPDATE_STORE_KEY, JSON.stringify(next));
  return next;
}

/**
 * Compare local offline build metadata against remote `version.json` metadata.
 * Returns true when remote has a strictly newer build timestamp and (when both
 * commits are known) a different commit hash.
 * @param {{buildTime?:string, commit?:string}|null} localCfg Local build config
 * @param {{buildTime?:string, commit?:string}|null} remoteMeta Remote version.json payload
 * @returns {boolean}
 */
export function isNewerOfflineBuild(localCfg, remoteMeta) {
  if (!remoteMeta || typeof remoteMeta !== "object") return false;
  const remoteMs = Date.parse(String(remoteMeta.buildTime || ""));
  if (!Number.isFinite(remoteMs)) return false;
  const localMs = Date.parse(String(localCfg?.buildTime || ""));
  const localCommit = String(localCfg?.commit || "").trim();
  const remoteCommit = String(remoteMeta.commit || "").trim();
  if (localCommit && remoteCommit && localCommit === remoteCommit) return false;
  if (!Number.isFinite(localMs)) return true;
  return remoteMs > localMs;
}

/**
 * Determine whether an automatic offline update check is due at `nowMs`.
 * @param {{enabled:boolean, intervalDays:number, lastCheckedMs:number}} settings Update settings
 * @param {number} [nowMs=Date.now()] Current epoch milliseconds
 * @returns {boolean}
 */
export function shouldAutoCheckOfflineUpdate(settings, nowMs = Date.now()) {
  if (!settings || !settings.enabled) return false;
  const intervalMs = Math.max(1, Number(settings.intervalDays || 7)) * 86400000;
  const lastMs = Number(settings.lastCheckedMs || 0);
  if (!Number.isFinite(lastMs) || lastMs <= 0) return true;
  return (nowMs - lastMs) >= intervalMs;
}

/**
 * Fetch remote `version.json` and compare it against the running offline build.
 * @param {{force?:boolean, fetchFn?:Function, nowMs?:number, localCfg?:object}} [opts={}] Check options
 * @returns {Promise<{ok:boolean, skipped?:boolean, updateAvailable:boolean, localBuildTime:string|null, localCommit:string|null, remoteBuildTime:string|null, remoteCommit:string|null, downloadUrl:string, checkedAtMs:number, error?:string}>}
 */
export async function checkForOfflineUpdate({ force = false, fetchFn = null, nowMs = Date.now(), localCfg = null } = {}) {
  const cfg = localCfg || getCfg();
  const settings = getOfflineUpdateSettings();
  const downloadUrl = String(cfg.downloadUrl || DEFAULT_OFFLINE_DOWNLOAD_URL);
  const versionUrl = String(cfg.versionUrl || DEFAULT_OFFLINE_VERSION_URL);
  if (!force && !shouldAutoCheckOfflineUpdate(settings, nowMs)) {
    const prev = settings.lastResult;
    return {
      ok: true,
      skipped: true,
      updateAvailable: Boolean(prev?.updateAvailable),
      localBuildTime: cfg.buildTime || null,
      localCommit: cfg.commit || null,
      remoteBuildTime: prev?.remoteBuildTime || null,
      remoteCommit: prev?.remoteCommit || null,
      downloadUrl: prev?.downloadUrl || downloadUrl,
      checkedAtMs: settings.lastCheckedMs || 0
    };
  }
  try {
    const sep = versionUrl.includes("?") ? "&" : "?";
    const reqUrl = `${versionUrl}${sep}t=${nowMs}`;
    const res = typeof fetchFn === "function"
      ? await fetchFn(reqUrl, { cache: "no-store" })
      : await fetchWithTimeout(reqUrl, 10000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remote = await res.json();
    const updateAvailable = isNewerOfflineBuild(cfg, remote);
    const result = {
      ok: true,
      updateAvailable,
      localBuildTime: cfg.buildTime || null,
      localCommit: cfg.commit || null,
      remoteBuildTime: remote?.buildTime || null,
      remoteCommit: remote?.commit || null,
      downloadUrl: String(remote?.downloadUrl || downloadUrl),
      checkedAtMs: nowMs
    };
    saveOfflineUpdateSettings({ lastCheckedMs: nowMs, lastResult: result });
    return result;
  } catch (err) {
    const msg = err?.message || i18nT("bridge.network_err");
    return {
      ok: false,
      updateAvailable: Boolean(settings.lastResult?.updateAvailable),
      localBuildTime: cfg.buildTime || null,
      localCommit: cfg.commit || null,
      remoteBuildTime: settings.lastResult?.remoteBuildTime || null,
      remoteCommit: settings.lastResult?.remoteCommit || null,
      downloadUrl: settings.lastResult?.downloadUrl || downloadUrl,
      checkedAtMs: settings.lastCheckedMs || 0,
      error: msg
    };
  }
}

/**
 * Download the latest `stargazer.html` as a direct file save (Blob download),
 * falling back to opening the raw URL in a new tab if fetch fails.
 * @param {{downloadUrl?:string, fetchFn?:Function}} [opts={}] Download options
 * @returns {Promise<{ok:boolean, method:"blob"|"external", error?:string}>}
 */
export async function downloadOfflineUpdate({ downloadUrl = null, fetchFn = null } = {}) {
  const cfg = getCfg();
  const url = String(downloadUrl || cfg.downloadUrl || DEFAULT_OFFLINE_DOWNLOAD_URL);
  try {
    const res = typeof fetchFn === "function" ? await fetchFn(url, { cache: "no-store" }) : await fetchWithTimeout(url, 30000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const htmlText = await res.text();
    if (!htmlText || !htmlText.includes("<!doctype html")) throw new Error("Invalid HTML payload");
    await saveKinFile("stargazer.html", new Blob([htmlText], { type: "text/html;charset=utf-8" }));
    return { ok: true, method: "blob" };
  } catch (err) {
    await openExternalUrl(url);
    return { ok: false, method: "external", error: err?.message || "Download fallback" };
  }
}

/** Fmt Short Date @param {*} isoOrMs @returns {*} */
function fmtShortDate(isoOrMs) {
  if (!isoOrMs) return "—";
  const d = new Date(isoOrMs);
  if (!Number.isFinite(d.getTime())) return String(isoOrMs);
  try {
    return i18nFmtDate(d, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

let _offlineUpdateUiBound = false;

/**
 * Bind and initialize the Offline Edition Update UI in Settings and the Update Available modal.
 * Safe to call repeatedly; listeners and startup auto-check are bound once.
 * @param {Function} $ Element getter (`id => document.getElementById(id)`)
 */
export function initOfflineUpdateUi($) {
  if (getRuntimeMode() !== "offline" || typeof $ !== "function") return;
  const card = $("cfg-update-card");
  if (!card || _offlineUpdateUiBound) return;
  _offlineUpdateUiBound = true;

  const cfg = getCfg();
  const currentEl = $("update-current-info");
  const statusEl = $("update-status-text");
  const togAuto = $("tog-update-auto");
  const togShowModal = $("tog-update-show-modal");
  const intervalInput = $("update-interval-input");
  const btnCheck = $("btn-check-update");
  const dlRow = $("update-download-row");
  const btnDl = $("btn-download-update");
  const btnDlRaw = $("btn-download-update-raw");

  const modal = $("app-update-modal");
  const modalBody = $("update-modal-body");
  const togDontShow = $("tog-modal-dont-show");
  const btnModalDl = $("btn-modal-download-update");
  const btnModalRaw = $("btn-modal-download-raw");
  const btnModalLater = $("btn-modal-update-later");
  const btnModalClose = $("btn-modal-update-close");

  let busy = false;
  let lastError = null;
  let lastModalRes = null;

  const closeModal = () => { modal?.classList.add("hidden"); };
  const updateModalBody = (res) => {
    if (!modalBody || !res) return;
    modalBody.textContent = i18nT("cfg.update_modal_body", {
      remoteDate: fmtShortDate(res.remoteBuildTime),
      localDate: fmtShortDate(cfg.buildTime)
    });
  };
  const openModal = (res) => {
    if (!modal || !res?.updateAvailable) return;
    lastModalRes = res;
    const dlUrl = res.downloadUrl || cfg.downloadUrl || DEFAULT_OFFLINE_DOWNLOAD_URL;
    updateModalBody(res);
    if (btnModalRaw) btnModalRaw.setAttribute("href", dlUrl);
    if (togDontShow) togDontShow.checked = getOfflineUpdateSettings().suppressModal;
    modal.classList.remove("hidden");
  };

  const render = () => {
    const s = getOfflineUpdateSettings();
    if (modal && !modal.classList.contains("hidden") && lastModalRes) updateModalBody(lastModalRes);
    if (currentEl) {
      currentEl.textContent = i18nT("cfg.update_current", {
        date: fmtShortDate(cfg.buildTime),
        commit: cfg.commit || "local"
      });
    }
    if (togAuto) togAuto.checked = s.enabled;
    if (togShowModal) togShowModal.checked = !s.suppressModal;
    if (intervalInput) {
      intervalInput.value = String(s.intervalDays);
      intervalInput.disabled = !s.enabled;
    }
    if (btnCheck) btnCheck.disabled = busy;
    const res = s.lastResult;
    const hasUpdate = Boolean(res?.updateAvailable && isNewerOfflineBuild(cfg, { buildTime: res.remoteBuildTime, commit: res.remoteCommit }));
    const dlUrl = res?.downloadUrl || cfg.downloadUrl || DEFAULT_OFFLINE_DOWNLOAD_URL;
    if (btnDlRaw) btnDlRaw.setAttribute("href", dlUrl);
    if (dlRow) dlRow.classList.toggle("hidden", !hasUpdate);
    if (statusEl) {
      if (busy) {
        statusEl.textContent = i18nT("cfg.update_checking");
      } else if (lastError) {
        statusEl.textContent = i18nT("cfg.update_failed", { error: lastError });
      } else if (hasUpdate) {
        statusEl.textContent = i18nT("cfg.update_available", {
          date: fmtShortDate(res.remoteBuildTime),
          commit: res.remoteCommit || "latest"
        });
      } else if (s.lastCheckedMs > 0) {
        statusEl.textContent = i18nT("cfg.update_up_to_date", { checked: fmtShortDate(s.lastCheckedMs) });
      } else {
        statusEl.textContent = i18nT("cfg.update_never_checked");
      }
    }
  };

  const runCheck = async ({ force = false, allowModal = true } = {}) => {
    if (busy) return;
    busy = true;
    lastError = null;
    render();
    const res = await checkForOfflineUpdate({ force });
    busy = false;
    if (!res.ok) lastError = res.error || i18nT("bridge.unknown_err");
    render();
    const s = getOfflineUpdateSettings();
    if (res.ok && res.updateAvailable && allowModal && (force || !s.suppressModal)) {
      openModal(res);
    }
  };

  const handleDownload = async (btn) => {
    const s = getOfflineUpdateSettings();
    if (btn) { btn.disabled = true; btn.textContent = i18nT("cfg.update_downloading"); }
    await downloadOfflineUpdate({ downloadUrl: s.lastResult?.downloadUrl || cfg.downloadUrl });
    if (btn) { btn.disabled = false; btn.textContent = i18nT("cfg.update_download"); }
  };

  togAuto?.addEventListener("change", () => {
    saveOfflineUpdateSettings({ enabled: Boolean(togAuto.checked) });
    render();
  });
  togShowModal?.addEventListener("change", () => {
    saveOfflineUpdateSettings({ suppressModal: !togShowModal.checked });
    render();
  });
  intervalInput?.addEventListener("change", () => {
    saveOfflineUpdateSettings({ intervalDays: Number(intervalInput.value) || 7 });
    render();
  });
  btnCheck?.addEventListener("click", () => runCheck({ force: true, allowModal: true }));
  btnDl?.addEventListener("click", () => handleDownload(btnDl));

  togDontShow?.addEventListener("change", () => {
    saveOfflineUpdateSettings({ suppressModal: Boolean(togDontShow.checked) });
    render();
  });
  btnModalDl?.addEventListener("click", () => handleDownload(btnModalDl));
  btnModalLater?.addEventListener("click", closeModal);
  btnModalClose?.addEventListener("click", closeModal);
  modal?.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });

  render();
  i18nOnChange(render);

  // Non-blocking startup auto-check when enabled, online, and interval has elapsed
  const curSettings = getOfflineUpdateSettings();
  const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;
  if (isOnline && shouldAutoCheckOfflineUpdate(curSettings)) {
    setTimeout(() => { runCheck({ force: false, allowModal: true }); }, 1500);
  }
}
