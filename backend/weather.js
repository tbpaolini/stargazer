/**
 * Opt-in Open-Meteo weather client with 20-minute kin-files cache.
 * Requires zero API keys or secrets (grant: net:api.open-meteo.com).
 */

import { filesGetJson, filesPut } from "./kin_cli.js";

const CACHE_PATH = "cache/weather.json";
const TTL_MS = 20 * 60 * 1000;

export function rateObservingConditions(cloudPct, visibilityMeters, precipMm = 0) {
  if (precipMm > 0.2) return "Poor (Precipitation)";
  if (cloudPct <= 12 && visibilityMeters >= 16000) return "Excellent";
  if (cloudPct <= 30 && visibilityMeters >= 10000) return "Good";
  if (cloudPct <= 60) return "Fair (Partly Cloudy)";
  if (cloudPct <= 85) return "Poor (Mostly Cloudy)";
  return "Overcast";
}

export async function getWeather(lat, lon, { forceRefresh = false, fetchFn = fetch } = {}) {
  if (!forceRefresh) {
    const cached = await filesGetJson(CACHE_PATH);
    if (
      cached &&
      Math.abs((cached.lat ?? 999) - lat) < 0.08 &&
      Math.abs((cached.lon ?? 999) - lon) < 0.08 &&
      Date.now() - (cached.fetchedAtMs || 0) < TTL_MS
    ) {
      return { ...cached, fromCache: true };
    }
  }

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
    `&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation` +
    `&timezone=UTC`;

  const res = await fetchFn(url, {
    headers: { "User-Agent": "Stargazer-Kindroid/1.0" }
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
    cloudCoverPct,
    cloudLowPct: Number(cur.cloud_cover_low ?? 0),
    cloudMidPct: Number(cur.cloud_cover_mid ?? 0),
    cloudHighPct: Number(cur.cloud_cover_high ?? 0),
    visibilityKm: Number((visibilityM / 1000).toFixed(1)),
    humidityPct: Number(cur.relative_humidity_2m ?? 0),
    tempC: Number(cur.temperature_2m ?? 0),
    precipMm,
    rating: rateObservingConditions(cloudCoverPct, visibilityM, precipMm),
    source: "Open-Meteo (open-meteo.com)"
  };

  await filesPut(CACHE_PATH, weather);
  return { ...weather, fromCache: false };
}
