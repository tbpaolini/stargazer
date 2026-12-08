/**
 * Opt-in Open-Meteo weather client with 16-day hourly forecast & 20-minute kin-files cache.
 * Requires zero API keys or secrets (grant: net:api.open-meteo.com).
 */

import { filesGetJson, filesPut } from "./kin_cli.js";

const CACHE_PATH = "cache/weather.json";
const TTL_MS = 20 * 60 * 1000;
const NEAR_NOW_MS = 90 * 60 * 1000;
const FORECAST_MAX_MS = 16 * 86400 * 1000;

export function rateObservingConditions(cloudPct, visibilityMeters, precipMm = 0) {
  if (precipMm > 0.2) return "Poor (Precipitation)";
  if (cloudPct <= 12 && visibilityMeters >= 16000) return "Excellent";
  if (cloudPct <= 30 && visibilityMeters >= 10000) return "Good";
  if (cloudPct <= 60) return "Fair (Partly Cloudy)";
  if (cloudPct <= 85) return "Poor (Mostly Cloudy)";
  return "Overcast";
}

/**
 * Extract conditions for `targetDate` from a cached Open-Meteo payload:
 *  - Within +/- 90 min of fetch/now -> `current` conditions (`isForecast: false`)
 *  - Future within 16 days -> nearest hourly forecast slot (`isForecast: true`)
 *  - Otherwise (far past or >16 days future) -> null
 */
export function selectWeatherFromPayload(payload, targetDate = new Date(), nowMs = Date.now()) {
  if (!payload) return null;
  const targetMs = targetDate.getTime();
  const deltaMs = targetMs - nowMs;

  if (deltaMs < -NEAR_NOW_MS || deltaMs > FORECAST_MAX_MS) {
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
      forecastTimeIso: null,
      source: payload.source || "Open-Meteo (open-meteo.com)"
    };
  }

  // Future forecast slot from hourly arrays
  const hourly = payload.hourly;
  if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) {
    return null;
  }

  let bestIdx = -1;
  let bestDiff = Infinity;
  for (let i = 0; i < hourly.time.length; i++) {
    const tStr = hourly.time[i];
    const tMs = Date.parse(tStr.endsWith("Z") ? tStr : `${tStr}:00Z`);
    if (Number.isNaN(tMs)) continue;
    const diff = Math.abs(tMs - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  if (bestIdx < 0 || bestDiff > 3 * 3600 * 1000) return null;

  const cloudCoverPct = Number(hourly.cloud_cover?.[bestIdx] ?? 0);
  const visibilityM = Number(hourly.visibility?.[bestIdx] ?? 24000);
  const precipMm = Number(hourly.precipitation?.[bestIdx] ?? 0);

  return {
    lat: payload.lat,
    lon: payload.lon,
    fetchedAtMs: payload.fetchedAtMs,
    fetchedAtIso: payload.fetchedAtIso,
    utcOffsetSeconds: payload.utcOffsetSeconds ?? null,
    cloudCoverPct,
    cloudLowPct: Number(hourly.cloud_cover_low?.[bestIdx] ?? 0),
    cloudMidPct: Number(hourly.cloud_cover_mid?.[bestIdx] ?? 0),
    cloudHighPct: Number(hourly.cloud_cover_high?.[bestIdx] ?? 0),
    visibilityKm: Number((visibilityM / 1000).toFixed(1)),
    humidityPct: Number(hourly.relative_humidity_2m?.[bestIdx] ?? 0),
    tempC: Number(hourly.temperature_2m?.[bestIdx] ?? 0),
    precipMm,
    rating: rateObservingConditions(cloudCoverPct, visibilityM, precipMm),
    isForecast: true,
    forecastTimeIso: hourly.time[bestIdx],
    source: "Open-Meteo 16-day Forecast (open-meteo.com)"
  };
}

export async function fetchAndCacheWeather(lat, lon, { forceRefresh = false, fetchFn = fetch } = {}) {
  if (!forceRefresh) {
    const cached = await filesGetJson(CACHE_PATH);
    if (
      cached &&
      Math.abs((cached.lat ?? 999) - lat) < 0.08 &&
      Math.abs((cached.lon ?? 999) - lon) < 0.08 &&
      Date.now() - (cached.fetchedAtMs || 0) < TTL_MS &&
      cached.hourly?.time?.length
    ) {
      return { ...cached, fromCache: true };
    }
  }

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
    `&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation` +
    `&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation` +
    `&forecast_days=16&timezone=UTC`;

  const res = await fetchFn(url, {
    headers: { "User-Agent": "Stargazer-Kindroid/1.2" }
  });
  if (!res.ok) {
    throw new Error(`Open-Meteo HTTP ${res.status}`);
  }
  const json = await res.json();
  const cur = json.current || {};
  const cloudCoverPct = Number(cur.cloud_cover ?? 0);
  const visibilityM = Number(cur.visibility ?? 24000);
  const precipMm = Number(cur.precipitation ?? 0);

  const weather = {
    lat: Number(lat.toFixed(3)),
    lon: Number(lon.toFixed(3)),
    fetchedAtMs: Date.now(),
    fetchedAtIso: new Date().toISOString(),
    utcOffsetSeconds: Number.isFinite(json.utc_offset_seconds) ? json.utc_offset_seconds : null,
    cloudCoverPct,
    cloudLowPct: Number(cur.cloud_cover_low ?? 0),
    cloudMidPct: Number(cur.cloud_cover_mid ?? 0),
    cloudHighPct: Number(cur.cloud_cover_high ?? 0),
    visibilityKm: Number((visibilityM / 1000).toFixed(1)),
    humidityPct: Number(cur.relative_humidity_2m ?? 0),
    tempC: Number(cur.temperature_2m ?? 0),
    precipMm,
    rating: rateObservingConditions(cloudCoverPct, visibilityM, precipMm),
    hourly: json.hourly || null,
    source: "Open-Meteo (open-meteo.com)"
  };

  await filesPut(CACHE_PATH, weather);
  return { ...weather, fromCache: false };
}

export async function getWeather(lat, lon, opts = {}) {
  const payload = await fetchAndCacheWeather(lat, lon, opts);
  const selected = selectWeatherFromPayload(payload, new Date(), Date.now()) || payload;
  return { ...selected, fromCache: payload.fromCache };
}

export async function getWeatherForDate(lat, lon, targetDate = new Date(), opts = {}) {
  const deltaMs = targetDate.getTime() - Date.now();
  if (deltaMs < -NEAR_NOW_MS || deltaMs > FORECAST_MAX_MS) {
    return null;
  }
  const payload = await fetchAndCacheWeather(lat, lon, opts);
  const selected = selectWeatherFromPayload(payload, targetDate, Date.now());
  return selected ? { ...selected, fromCache: payload.fromCache } : null;
}
