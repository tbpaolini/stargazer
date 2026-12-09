/**
 * Hybrid Dynamic Celestial Events Updater for Stargazer.
 * Fetches keyless astronomical event feeds from:
 *  - U.S. Naval Observatory (aa.usno.navy.mil): Solar eclipses, seasons, moon phases
 *  - COBS Comet Observation Database (cobs.si): Active bright observable comets
 * Stores normalized results in `cache/events.json` with configurable max-age TTL
 * (refreshed by daily housekeeping cron or manual "Update Events" action).
 */

import { filesGetJson, filesPut, debugLog } from "./kin_cli.js";
import { julianDate } from "../screen/astro.js";

export const EVENTS_CACHE_PATH = "cache/events.json";
export const EVENTS_SCHEMA_VERSION = 2;
export const DEFAULT_EVENTS_MAX_AGE_DAYS = 7;

async function fetchJsonSafe(url, fetchFn) {
  const res = await fetchFn(url, {
    headers: { "User-Agent": "Stargazer-Kindroid/1.4" }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

async function fetchTextSafe(url, fetchFn) {
  const res = await fetchFn(url, {
    headers: { "User-Agent": "Stargazer-Kindroid/1.4" }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.text();
}

function normalizeCometKey(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parse Minor Planet Center (MPC) 1-line comet orbital elements (`cobs.si/api/elements.api?format=mpc`).
 * Returns a Map keyed by normalized designation, packed code, and full name.
 */
export function parseMpcCometElements(text) {
  const map = new Map();
  if (!text) return map;
  const lines = String(text).split(/\r?\n/);
  const rx =
    /^\s*(\S+)\s+(\d{4})\s+(\d{1,2})\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)(?:\s+(\d{8}))?\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+(.+?)\s*$/;

  for (const line of lines) {
    if (!line || line.startsWith("#")) continue;
    const m = line.match(rx);
    if (!m) continue;
    const packed = m[1];
    const yr = parseInt(m[2], 10);
    const mo = parseInt(m[3], 10);
    const dayFrac = parseFloat(m[4]);
    const q = parseFloat(m[5]);
    const e = parseFloat(m[6]);
    const omegaDeg = parseFloat(m[7]);
    const nodeDeg = parseFloat(m[8]);
    const inclDeg = parseFloat(m[9]);
    const H = parseFloat(m[11]);
    const k = parseFloat(m[12]);
    // Strip trailing citation/ref column (separated by 2+ spaces)
    const rawName = m[13].replace(/\s{2,}.*$/, "").trim();

    if (!Number.isFinite(yr) || !Number.isFinite(mo) || !Number.isFinite(dayFrac) || !Number.isFinite(q) || !Number.isFinite(e)) {
      continue;
    }

    const tpMs = Date.UTC(yr, mo - 1, 1, 0, 0, 0) + (dayFrac - 1) * 86400000;
    const tpJd = julianDate(new Date(tpMs));
    const orbit = {
      tpJd: Number(tpJd.toFixed(6)),
      q,
      e,
      omegaDeg,
      nodeDeg,
      inclDeg,
      H: Number.isFinite(H) ? H : null,
      k: Number.isFinite(k) ? k : null
    };

    const keys = new Set([
      packed.toLowerCase(),
      rawName.toLowerCase(),
      normalizeCometKey(rawName)
    ]);
    const slashIdx = rawName.indexOf("/");
    if (slashIdx > 0 && /^\d+[PD]/i.test(rawName.slice(0, slashIdx))) {
      keys.add(rawName.slice(0, slashIdx).toLowerCase());
    }
    for (const key of keys) {
      if (key) map.set(key, { orbit, designation: rawName });
    }
  }
  return map;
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
    let elemMap = new Map();
    try {
      const mpcTxt = await fetchTextSafe(
        "https://cobs.si/api/elements.api?format=mpc&is-observed=true&is-active=true",
        fetchFn
      );
      elemMap = parseMpcCometElements(mpcTxt);
    } catch (err) {
      errors.push(`cobs_elements: ${err.message}`);
    }

    const objs = Array.isArray(cobsJson?.objects) ? cobsJson.objects : [];
    const bright = [];
    for (const c of objs) {
      const mag = parseFloat(c.current_mag);
      if (!Number.isFinite(mag) || mag > 14.0) continue;
      const rawName = c.name || c.fullname || "Comet";
      const match =
        elemMap.get(String(c.fullname || "").toLowerCase()) ||
        elemMap.get(String(rawName).toLowerCase()) ||
        elemMap.get(normalizeCometKey(c.fullname || rawName)) ||
        elemMap.get(normalizeCometKey(rawName)) ||
        null;
      bright.push({
        kind: "comet",
        name: c.fullname || c.name || "Comet",
        designation: match?.designation || c.name || c.fullname || "",
        mag: Number(mag.toFixed(1)),
        perihelion: c.perihelion_date || null,
        orbit: match ? { ...match.orbit, magFallback: Number(mag.toFixed(1)) } : null
      });
    }
    bright.sort((a, b) => a.mag - b.mag);
    comets.push(...bright.slice(0, 25));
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
    version: EVENTS_SCHEMA_VERSION,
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

  if (
    !force &&
    cached &&
    (cached.version || 1) >= EVENTS_SCHEMA_VERSION &&
    Number.isFinite(cached.updatedAtMs) &&
    Date.now() - cached.updatedAtMs < ttlMs
  ) {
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
