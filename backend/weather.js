/**
 * @file Open-Meteo current weather, 16-day hourly forecast, ERA5 historical archive (1940+), and timezone lookup client with bounded reads and caching.
 */
import { filesGetJson, filesPut, enqueueWrite } from "./kin_cli.js";
import { writeDebugLog } from "./debug_logger.js";
import { readResponseBytesBounded } from "./pack_manager.js";
import { isReliableIanaTz } from "../screen/events_engine.js";
import { lonDeltaDeg } from "../screen/shared_utils.js";

const MAX_WEATHER_JSON_BYTES = 2 * 1024 * 1024;

function finiteNum(val, fallback = 0) {
 if (val === null || val === undefined || val === "" || typeof val === "boolean") return fallback;
 const n = Number(val);
 return Number.isFinite(n) ? n : fallback;
}

async function readJsonBounded(res, url) {
 if (typeof res.arrayBuffer === "function" || (res.body && typeof res.body.getReader === "function")) {
  const buf = await readResponseBytesBounded(res, MAX_WEATHER_JSON_BYTES, url);
  const parsed = JSON.parse(buf.toString("utf8"));
  return parsed && typeof parsed === "object" ? parsed : null;
 }
 const parsed = await res.json();
 return parsed && typeof parsed === "object" ? parsed : null;
}
function parseHourlyTimeMs(t) {
 if (typeof t === "number" && Number.isFinite(t)) return t * 1000;
 if (typeof t === "string") {
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(t)) return Date.parse(t);
  return Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t) ? `${t}:00Z` : `${t}Z`);
 }
 return NaN;
}
function formatSlotIso(rawT) {
 return typeof rawT === "number" && Number.isFinite(rawT) ? new Date(rawT * 1000).toISOString() : (rawT ?? null);
}
function weatherFetchOpts(ua = "Stargazer-Kindroid/1.4") {
 const opts = { headers: { "User-Agent": ua } };
 if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
  opts.signal = AbortSignal.timeout(15000);
 }
 return opts;
}
function interpolateHourlySlot(hourly, targetMs) {
 const times = hourly?.time;
 if (!Array.isArray(times) || !times.length) return null;
 let lo = 0, hi = times.length - 1;
 while (lo <= hi) {
  const mid = (lo + hi) >> 1;
  const mMs = parseHourlyTimeMs(times[mid]);
  if (Number.isNaN(mMs)) break;
  if (mMs < targetMs) lo = mid + 1;
  else if (mMs > targetMs) hi = mid - 1;
  else { lo = mid; hi = mid; break; }
 }
 let i0 = -1, t0 = -Infinity, i1 = -1, t1 = Infinity;
 const start = Math.max(0, Math.min(lo, hi) - 2);
 const end = Math.min(times.length - 1, Math.max(lo, hi) + 2);
 for (let i = start; i <= end; i++) {
  const tMs = parseHourlyTimeMs(times[i]);
  if (Number.isNaN(tMs)) continue;
  if (tMs <= targetMs && tMs > t0) { t0 = tMs; i0 = i; }
  if (tMs >= targetMs && tMs < t1) { t1 = tMs; i1 = i; }
 }
 const has0 = i0 >= 0 && targetMs - t0 <= 3 * 3600 * 1000;
 const has1 = i1 >= 0 && t1 - targetMs <= 3 * 3600 * 1000;
 if (!has0 && !has1) return null;
 const idx = has0 ? i0 : i1;
 const f = has0 && has1 && t1 > t0 ? (targetMs - t0) / (t1 - t0) : 0;
 const lerp = (arr, def = 0) => {
  const v0 = finiteNum(arr?.[has0 ? i0 : i1], def);
  if (!has0 || !has1 || i0 === i1) return v0;
  const v1 = finiteNum(arr?.[i1], v0);
  return Number((v0 + (v1 - v0) * f).toFixed(1));
 };
 const precipMm = lerp(hourly.precipitation, 0);
 const humidityPct = Math.round(lerp(hourly.relative_humidity_2m, 60));
 const v0Vis = hourly.visibility?.[has0 ? i0 : i1];
 const v1Vis = hourly.visibility?.[has1 ? i1 : i0];
 const visibilityM = Number.isFinite(v0Vis) && Number.isFinite(v1Vis)
  ? Math.round(v0Vis + (v1Vis - v0Vis) * f)
  : Number.isFinite(hourly.visibility?.[idx])
  ? Number(hourly.visibility[idx])
  : estimateVisibilityMeters(precipMm, humidityPct);
 return {
  cloudCoverPct: Math.round(lerp(hourly.cloud_cover, 0)),
  cloudLowPct: Math.round(lerp(hourly.cloud_cover_low, 0)),
  cloudMidPct: Math.round(lerp(hourly.cloud_cover_mid, 0)),
  cloudHighPct: Math.round(lerp(hourly.cloud_cover_high, 0)),
  visibilityM,
  humidityPct,
  tempC: lerp(hourly.temperature_2m, 0),
  precipMm,
  forecastTimeIso: formatSlotIso(hourly.time[idx])
 };
}
const CACHE_PATH = "cache/weather.json";
const HISTORY_CACHE_PATH = "cache/weather_history.json";
const TTL_MS = 20 * 60 * 1000;
const NEAR_NOW_MS = 90 * 60 * 1000;
const RECENT_PAST_DAYS = 7;
const FORECAST_MAX_MS = 16 * 86400 * 1000;
const HISTORY_MIN_MS = Date.UTC(1940, 0, 1, 0, 0, 0);
const MAX_HISTORY_ENTRIES = 8;
/**
 * Estimate horizontal meteorological visibility in meters from precipitation and humidity.
 * @param {number} [precipMm] Hourly precipitation in mm.
 * @param {number} [humidityPct] Relative humidity percentage.
 * @returns {number} Estimated visibility in meters.
 */
export function estimateVisibilityMeters(precipMm = 0, humidityPct = 60) {
 if (precipMm > 1.0) return 6000;
 if (precipMm > 0.2) return 10000;
 if (humidityPct >= 92) return 8000;
 if (humidityPct >= 82) return 14000;
 return 24000;
}
/**
 * Rate stargazing observing conditions from cloud cover, visibility, and precipitation.
 * @param {number} cloudPct Cloud cover percentage (0-100).
 * @param {number} visibilityMeters Meteorological visibility in meters.
 * @param {number} [precipMm] Precipitation in mm.
 * @returns {string} Human-readable observing rating.
 */
export function rateObservingConditions(cloudPct, visibilityMeters, precipMm = 0) {
 const c = finiteNum(cloudPct, 0);
 const v = finiteNum(visibilityMeters, 24000);
 const p = finiteNum(precipMm, 0);
 if (p > 0.2) return "Poor (Precipitation)";
 if (c <= 12 && v >= 16000) return "Excellent";
 if (c <= 30 && v >= 10000) return "Good";
 if (c <= 60) return "Fair (Partly Cloudy)";
 if (c <= 85) return "Poor (Mostly Cloudy)";
 return "Overcast";
}
/**
 * Select current or interpolated hourly weather conditions for `targetDate` from a cached Open-Meteo payload.
 * @param {object|null} payload Cached `cache/weather.json` payload.
 * @param {Date} [targetDate] Target observation timestamp.
 * @param {number} [nowMs] Reference epoch milliseconds.
 * @returns {object|null} Weather snapshot or null if out of range / invalid date.
 */
export function selectWeatherFromPayload(payload, targetDate = new Date(), nowMs = Date.now()) {
 if (!payload || !(targetDate instanceof Date) || Number.isNaN(targetDate.getTime())) return null;
 const targetMs = targetDate.getTime();
 const deltaMs = targetMs - nowMs;
 if (deltaMs < -RECENT_PAST_DAYS * 86400 * 1000 || deltaMs > FORECAST_MAX_MS) {
  return null;
 }
 // Current conditions when near now
 if (Math.abs(deltaMs) <= NEAR_NOW_MS) {
  const cloudCoverPct = Number(payload.cloudCoverPct ?? 0);
  const visibilityM = Number((payload.visibilityKm ?? 24) * 1000);
  const precipMm = Number(payload.precipMm ?? 0);
  return {
   lat: payload.lat,
   lon: payload.lon,
   fetchedAtMs: payload.fetchedAtMs,
   fetchedAtIso: payload.fetchedAtIso,
   timezone: payload.timezone ?? null,
   utcOffsetSeconds: payload.utcOffsetSeconds ?? null,
   cloudCoverPct,
   cloudLowPct: Number(payload.cloudLowPct ?? 0),
   cloudMidPct: Number(payload.cloudMidPct ?? 0),
   cloudHighPct: Number(payload.cloudHighPct ?? 0),
   visibilityKm: Number((visibilityM / 1000).toFixed(1)),
   humidityPct: Number(payload.humidityPct ?? 0),
   tempC: Number(payload.tempC ?? 0),
   precipMm,
   rating: payload.rating || rateObservingConditions(cloudCoverPct, visibilityM, precipMm),
   isForecast: false,
   isHistorical: false,
   forecastTimeIso: null,
   source: payload.source || "Open-Meteo (open-meteo.com)"
  };
 }
 const slot = interpolateHourlySlot(payload.hourly, targetMs);
 if (!slot) return null;
 const pastSlot = deltaMs < 0;
 return {
  lat: payload.lat,
  lon: payload.lon,
  fetchedAtMs: payload.fetchedAtMs,
  fetchedAtIso: payload.fetchedAtIso,
  timezone: payload.timezone ?? null,
  utcOffsetSeconds: payload.utcOffsetSeconds ?? null,
  cloudCoverPct: slot.cloudCoverPct,
  cloudLowPct: slot.cloudLowPct,
  cloudMidPct: slot.cloudMidPct,
  cloudHighPct: slot.cloudHighPct,
  visibilityKm: Number((slot.visibilityM / 1000).toFixed(1)),
  humidityPct: slot.humidityPct,
  tempC: slot.tempC,
  precipMm: slot.precipMm,
  rating: rateObservingConditions(slot.cloudCoverPct, slot.visibilityM, slot.precipMm),
  isForecast: !pastSlot,
  isHistorical: pastSlot,
  forecastTimeIso: slot.forecastTimeIso,
  source: pastSlot ? "Open-Meteo Recent Past (open-meteo.com)" : "Open-Meteo 16-day Forecast (open-meteo.com)"
 };
}
/**
 * Resolve the IANA timezone name for a latitude/longitude via Open-Meteo.
 * @param {number} lat Latitude in degrees.
 * @param {number} lon Longitude in degrees.
 * @param {object} [opts] Optional `{ fetchFn }`.
 * @returns {Promise<string|null>} Validated IANA timezone string or null.
 */
export async function lookupTimezoneForCoords(lat, lon, { fetchFn = fetch } = {}) {
 const nLat = Number(lat), nLon = Number(lon);
 if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) return null;
 try {
  const url =
   `https://api.open-meteo.com/v1/forecast?latitude=${nLat.toFixed(3)}&longitude=${nLon.toFixed(3)}` +
   `&timezone=auto&forecast_days=1`;
  const res = await fetchFn(url, weatherFetchOpts());
  if (!res.ok) return null;
  const json = await readJsonBounded(res, url);
  return isReliableIanaTz(json?.timezone) ? json.timezone.trim() : null;
 } catch {
  return null;
 }
}
/**
 * Fetch and cache Open-Meteo current + 16-day forecast + 7-day recent past weather into `cache/weather.json`.
 * @param {number} lat Latitude in degrees.
 * @param {number} lon Longitude in degrees.
 * @param {object} [opts] Options (`forceRefresh`, `fetchFn`).
 * @returns {Promise<object>} Weather payload with `fromCache` boolean.
 */
export async function fetchAndCacheWeather(lat, lon, { forceRefresh = false, fetchFn = fetch } = {}) {
 const nLat = Number(lat), nLon = Number(lon);
 if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) {
  throw new Error("Invalid coordinates for weather fetch");
 }
 if (!forceRefresh) {
  const cached = await filesGetJson(CACHE_PATH);
  if (
   cached &&
   Math.abs((cached.lat ?? 999) - nLat) < 0.08 &&
   lonDeltaDeg(cached.lon ?? 999, nLon) < 0.08 &&
   Date.now() - (cached.fetchedAtMs || 0) < TTL_MS &&
   cached.hourly?.time?.length
  ) {
   return { ...cached, fromCache: true };
  }
 }
 const url =
  `https://api.open-meteo.com/v1/forecast?latitude=${nLat.toFixed(3)}&longitude=${nLon.toFixed(3)}` +
  `&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation` +
  `&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation` +
  `&forecast_days=16&past_days=${RECENT_PAST_DAYS}&timezone=auto&timeformat=unixtime`;
 const res = await fetchFn(url, weatherFetchOpts("Stargazer-Kindroid/1.2"));
 if (!res.ok) {
  throw new Error(`Open-Meteo HTTP ${res.status}`);
 }
 const json = await readJsonBounded(res, url);
 if (!json) throw new Error("Invalid JSON from Open-Meteo");
 const cur = json.current && typeof json.current === "object" ? json.current : {};
 const cloudCoverPct = finiteNum(cur.cloud_cover, 0);
 const visibilityM = finiteNum(cur.visibility, 24000);
 const precipMm = finiteNum(cur.precipitation, 0);
 const weather = {
  lat: Number(nLat.toFixed(3)),
  lon: Number(nLon.toFixed(3)),
  fetchedAtMs: Date.now(),
  fetchedAtIso: new Date().toISOString(),
  timezone: isReliableIanaTz(json.timezone) ? json.timezone.trim() : null,
  utcOffsetSeconds: Number.isFinite(json.utc_offset_seconds) ? json.utc_offset_seconds : null,
  cloudCoverPct,
  cloudLowPct: finiteNum(cur.cloud_cover_low, 0),
  cloudMidPct: finiteNum(cur.cloud_cover_mid, 0),
  cloudHighPct: finiteNum(cur.cloud_cover_high, 0),
  visibilityKm: Number((visibilityM / 1000).toFixed(1)),
  humidityPct: finiteNum(cur.relative_humidity_2m, 0),
  tempC: finiteNum(cur.temperature_2m, 0),
  precipMm,
  rating: rateObservingConditions(cloudCoverPct, visibilityM, precipMm),
  hourly: json.hourly && typeof json.hourly === "object" ? json.hourly : null,
  source: "Open-Meteo (open-meteo.com)"
 };
 await filesPut(CACHE_PATH, weather);
 await writeDebugLog("weather", "weather_fetched", { lat: weather.lat, lon: weather.lon, cloudCoverPct, rating: weather.rating });
 return { ...weather, fromCache: false };
}
/**
 * Fetch current weather conditions for a coordinate pair.
 * @param {number} lat Latitude in degrees.
 * @param {number} lon Longitude in degrees.
 * @param {object} [opts] Options (`forceRefresh`, `fetchFn`).
 * @returns {Promise<object>} Current weather object.
 */
export async function getWeather(lat, lon, opts = {}) {
 const payload = await fetchAndCacheWeather(lat, lon, opts);
 const selected = selectWeatherFromPayload(payload, new Date(), Date.now()) || payload;
 return { ...selected, fromCache: payload.fromCache };
}
function selectHourlyFromArchive(archivePayload, targetDate, lat, lon) {
 const slot = interpolateHourlySlot(archivePayload?.hourly, targetDate.getTime());
 if (!slot) return null;
 return {
  lat: archivePayload.lat ?? Number(lat.toFixed(3)),
  lon: archivePayload.lon ?? Number(lon.toFixed(3)),
  fetchedAtMs: archivePayload.fetchedAtMs || Date.now(),
  utcOffsetSeconds: archivePayload.utcOffsetSeconds ?? null,
  cloudCoverPct: slot.cloudCoverPct,
  cloudLowPct: slot.cloudLowPct,
  cloudMidPct: slot.cloudMidPct,
  cloudHighPct: slot.cloudHighPct,
  visibilityKm: Number((slot.visibilityM / 1000).toFixed(1)),
  humidityPct: slot.humidityPct,
  tempC: slot.tempC,
  precipMm: slot.precipMm,
  rating: rateObservingConditions(slot.cloudCoverPct, slot.visibilityM, slot.precipMm),
  isForecast: false,
  isHistorical: true,
  forecastTimeIso: slot.forecastTimeIso,
  source: "Open-Meteo ERA5 Historical Archive (open-meteo.com)"
 };
}
/**
 * Fetch and cache historical ERA5 weather (1940+) around `targetDate` via Open-Meteo Archive API.
 * @param {number} lat Latitude in degrees.
 * @param {number} lon Longitude in degrees.
 * @param {Date} targetDate Historical UTC Date.
 * @param {object} [opts] Optional `{ fetchFn }`.
 * @returns {Promise<object|null>} Historical hourly weather snapshot or null if out of range.
 */
export async function fetchHistoricalWeather(lat, lon, targetDate, { fetchFn = fetch } = {}) {
 const nLat = Number(lat), nLon = Number(lon);
 const targetMs = targetDate?.getTime?.();
 const maxArchiveMs = Date.now() - 4 * 86400 * 1000;
 if (!Number.isFinite(nLat) || !Number.isFinite(nLon) || !Number.isFinite(targetMs) || targetMs < HISTORY_MIN_MS || targetMs > maxArchiveMs) {
  return null;
 }
 const startMs = Math.max(HISTORY_MIN_MS, targetMs - 3 * 86400 * 1000);
 const endMs = Math.min(maxArchiveMs, startMs + 6 * 86400 * 1000);
 const startDateStr = new Date(startMs).toISOString().slice(0, 10);
 const endDateStr = new Date(endMs).toISOString().slice(0, 10);
 const cacheKey = `${nLat.toFixed(2)}|${nLon.toFixed(2)}|${startDateStr}|${endDateStr}`;
 const histStore = (await filesGetJson(HISTORY_CACHE_PATH)) || { version: 1, entries: {} };
 const entries = histStore.entries && typeof histStore.entries === "object" ? { ...histStore.entries } : {};
 if (Object.hasOwn(entries, cacheKey) && entries[cacheKey]?.hourly?.time?.length) {
  const hit = selectHourlyFromArchive(entries[cacheKey], targetDate, nLat, nLon);
  if (hit) return { ...hit, fromCache: true };
 }
 for (const entry of Object.values(entries)) {
  if (!entry?.hourly?.time?.length) continue;
  if (Math.abs((entry.lat ?? 999) - nLat) < 0.08 && lonDeltaDeg(entry.lon ?? 999, nLon) < 0.08) {
   const hit = selectHourlyFromArchive(entry, targetDate, nLat, nLon);
   if (hit) return { ...hit, fromCache: true };
  }
 }
 const url =
  `https://archive-api.open-meteo.com/v1/archive?latitude=${nLat.toFixed(3)}&longitude=${nLon.toFixed(3)}` +
  `&start_date=${startDateStr}&end_date=${endDateStr}` +
  `&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,temperature_2m,precipitation&timezone=UTC`;
 const res = await fetchFn(url, weatherFetchOpts("Stargazer-Kindroid/1.3"));
 if (!res.ok) {
  throw new Error(`Open-Meteo Archive HTTP ${res.status}`);
 }
 const json = await readJsonBounded(res, url);
 if (!json) throw new Error("Invalid JSON from Open-Meteo Archive");
 const newEntry = {
  lat: Number(nLat.toFixed(3)),
  lon: Number(nLon.toFixed(3)),
  utcOffsetSeconds: Number.isFinite(json.utc_offset_seconds) ? json.utc_offset_seconds : null,
  hourly: json.hourly && typeof json.hourly === "object" ? json.hourly : null,
  fetchedAtMs: Date.now()
 };
 await enqueueWrite(HISTORY_CACHE_PATH, (prev) => {
  const curEntries = prev?.entries && typeof prev.entries === "object" ? { ...prev.entries } : {};
  curEntries[cacheKey] = newEntry;
  const keys = Object.keys(curEntries);
  if (keys.length > MAX_HISTORY_ENTRIES) {
   keys.sort((a, b) => (curEntries[a].fetchedAtMs || 0) - (curEntries[b].fetchedAtMs || 0));
   while (keys.length > MAX_HISTORY_ENTRIES) delete curEntries[keys.shift()];
  }
  return { version: 1, entries: curEntries };
 });
 const selected = selectHourlyFromArchive(newEntry, targetDate, nLat, nLon);
 return selected ? { ...selected, fromCache: false } : null;
}
/**
 * Fetch weather for any date (16-day forecast, 7-day recent past, or 1940+ ERA5 historical archive).
 * @param {number} lat Latitude in degrees.
 * @param {number} lon Longitude in degrees.
 * @param {Date} [targetDate] Target observation timestamp.
 * @param {object} [opts] Options (`forceRefresh`, `fetchFn`).
 * @returns {Promise<object|null>} Weather snapshot or null if invalid/out of range.
 */
export async function getWeatherForDate(lat, lon, targetDate = new Date(), opts = {}) {
 if (!(targetDate instanceof Date) || Number.isNaN(targetDate.getTime())) return null;
 const targetMs = targetDate.getTime();
 const nowMs = Date.now();
 const deltaMs = targetMs - nowMs;
 if (targetMs < HISTORY_MIN_MS || deltaMs > FORECAST_MAX_MS) {
  return null;
 }
 if (deltaMs >= -RECENT_PAST_DAYS * 86400 * 1000) {
  const payload = await fetchAndCacheWeather(lat, lon, opts);
  const selected = selectWeatherFromPayload(payload, targetDate, nowMs);
  return selected ? { ...selected, fromCache: payload.fromCache } : null;
 }
 return fetchHistoricalWeather(lat, lon, targetDate, opts);
}
