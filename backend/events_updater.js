/**
 * Hybrid Dynamic Celestial Events Updater for Stargazer.
 * Fetches keyless astronomical event feeds from:
 *  - U.S. Naval Observatory (aa.usno.navy.mil): Solar eclipses, seasons, moon phases
 *  - COBS Comet Observation Database (cobs.si): Active bright observable comets
 * Stores normalized results in `cache/events.json` with configurable max-age TTL
 * (refreshed by daily housekeeping cron or manual "Update Events" action).
 */

import { filesGetJson, filesPut, debugLog } from "./kin_cli.js";

export const EVENTS_CACHE_PATH = "cache/events.json";
export const DEFAULT_EVENTS_MAX_AGE_DAYS = 7;

async function fetchJsonSafe(url, fetchFn) {
  const res = await fetchFn(url, {
    headers: { "User-Agent": "Stargazer-Kindroid/1.2" }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

export async function fetchDynamicEvents({ nowDate = new Date(), fetchFn = fetch } = {}) {
  const year = nowDate.getUTCFullYear();
  const years = [year, year + 1];

  const eclipses = [];
  const seasons = [];
  const moonPhases = [];
  const comets = [];
  const sources = [];
  const errors = [];

  for (const yr of years) {
    try {
      const ecJson = await fetchJsonSafe(`https://aa.usno.navy.mil/api/eclipses/solar/year?year=${yr}`, fetchFn);
      for (const item of ecJson?.eclipses_in_year || []) {
        if (!item?.year || !item?.month || !item?.day) continue;
        const dateIso = new Date(Date.UTC(item.year, item.month - 1, item.day, 12, 0, 0)).toISOString();
        eclipses.push({
          kind: "solar_eclipse",
          name: item.event || `Solar Eclipse (${item.year}-${item.month}-${item.day})`,
          dateIso
        });
      }
      if (!sources.includes("USNO Eclipses")) sources.push("USNO Eclipses");
    } catch (err) {
      errors.push(`usno_eclipses_${yr}: ${err.message}`);
    }

    try {
      const seaJson = await fetchJsonSafe(`https://aa.usno.navy.mil/api/seasons?year=${yr}`, fetchFn);
      for (const item of seaJson?.data || []) {
        if (!item?.year || !item?.month || !item?.day) continue;
        const [hh = "12", mm = "00"] = String(item.time || "12:00").split(":");
        const dateIso = new Date(
          Date.UTC(item.year, item.month - 1, item.day, parseInt(hh, 10) || 12, parseInt(mm, 10) || 0, 0)
        ).toISOString();
        seasons.push({
          kind: "season",
          name: item.phenom || "Season Event",
          dateIso
        });
      }
      if (!sources.includes("USNO Seasons")) sources.push("USNO Seasons");
    } catch (err) {
      errors.push(`usno_seasons_${yr}: ${err.message}`);
    }

    try {
      const mpJson = await fetchJsonSafe(`https://aa.usno.navy.mil/api/moon/phases/year?year=${yr}`, fetchFn);
      for (const item of mpJson?.phasedata || []) {
        if (!item?.year || !item?.month || !item?.day) continue;
        const [hh = "12", mm = "00"] = String(item.time || "12:00").split(":");
        const dateIso = new Date(
          Date.UTC(item.year, item.month - 1, item.day, parseInt(hh, 10) || 12, parseInt(mm, 10) || 0, 0)
        ).toISOString();
        moonPhases.push({
          kind: "moon_phase",
          name: item.phase || "Moon Phase",
          dateIso
        });
      }
      if (!sources.includes("USNO Moon Phases")) sources.push("USNO Moon Phases");
    } catch (err) {
      errors.push(`usno_moon_${yr}: ${err.message}`);
    }
  }

  try {
    const cobsJson = await fetchJsonSafe("https://cobs.si/api/comet_list.api?is-observed=true", fetchFn);
    const objs = Array.isArray(cobsJson?.objects) ? cobsJson.objects : [];
    const bright = [];
    for (const c of objs) {
      const mag = parseFloat(c.current_mag);
      if (!Number.isFinite(mag) || mag > 11.5) continue;
      bright.push({
        kind: "comet",
        name: c.fullname || c.name || "Comet",
        mag: Number(mag.toFixed(1)),
        perihelion: c.perihelion_date || null
      });
    }
    bright.sort((a, b) => a.mag - b.mag);
    comets.push(...bright.slice(0, 20));
    sources.push("COBS Comet Database");
  } catch (err) {
    errors.push(`cobs_comets: ${err.message}`);
  }

  if (sources.length === 0) {
    throw new Error(`All dynamic event sources failed: ${errors.join("; ")}`);
  }

  eclipses.sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  seasons.sort((a, b) => a.dateIso.localeCompare(b.dateIso));
  moonPhases.sort((a, b) => a.dateIso.localeCompare(b.dateIso));

  return {
    version: 1,
    updatedAtMs: Date.now(),
    updatedAtIso: new Date().toISOString(),
    eclipses,
    seasons,
    moonPhases,
    comets,
    sources,
    partialErrors: errors
  };
}

export async function getCachedEvents() {
  return filesGetJson(EVENTS_CACHE_PATH);
}

/**
 * Refresh `cache/events.json` only if missing, `force` is true, or older than `maxAgeDays`.
 */
export async function ensureFreshEvents({
  maxAgeDays = DEFAULT_EVENTS_MAX_AGE_DAYS,
  force = false,
  nowDate = new Date(),
  fetchFn = fetch
} = {}) {
  const days = Math.max(1, Math.min(90, Number(maxAgeDays) || DEFAULT_EVENTS_MAX_AGE_DAYS));
  const ttlMs = days * 86400 * 1000;
  const cached = await filesGetJson(EVENTS_CACHE_PATH);

  if (!force && cached && Number.isFinite(cached.updatedAtMs) && Date.now() - cached.updatedAtMs < ttlMs) {
    return { ...cached, fromCache: true };
  }

  try {
    const fresh = await fetchDynamicEvents({ nowDate, fetchFn });
    await filesPut(EVENTS_CACHE_PATH, fresh);
    debugLog("events_refreshed", {
      eclipses: fresh.eclipses.length,
      comets: fresh.comets.length,
      sources: fresh.sources
    });
    return { ...fresh, fromCache: false };
  } catch (err) {
    if (cached) {
      debugLog("events_refresh_failed_using_cache", { error: err.message });
      return { ...cached, fromCache: true, refreshError: err.message };
    }
    throw err;
  }
}
