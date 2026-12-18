/**
 * @file Dynamic celestial events updater fetching USNO eclipses/seasons/moon phases and COBS bright comets + MPC orbital elements.
 */
import { filesGetJson, filesPut, debugLog } from "./kin_cli.js";
import { writeDebugLog } from "./debug_logger.js";
import { readResponseBytesBounded } from "./pack_manager.js";
import { julianDate } from "../screen/astro.js";
export const EVENTS_CACHE_PATH = "cache/events.json";
export const EVENTS_SCHEMA_VERSION = 2;
export const DEFAULT_EVENTS_MAX_AGE_DAYS = 7;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
function buildFetchOpts() {
 const opts = { headers: { "User-Agent": "Stargazer-Kindroid/1.4" } };
 if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
  opts.signal = AbortSignal.timeout(15000);
 }
 return opts;
}
async function fetchJsonSafe(url, fetchFn) {
 const res = await fetchFn(url, buildFetchOpts());
 if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
 if (typeof res.arrayBuffer === "function" || (res.body && typeof res.body.getReader === "function")) {
  const buf = await readResponseBytesBounded(res, MAX_FEED_BYTES, url);
  return JSON.parse(buf.toString("utf8"));
 }
 return res.json();
}
async function fetchTextSafe(url, fetchFn) {
 const res = await fetchFn(url, buildFetchOpts());
 if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
 if (typeof res.arrayBuffer === "function" || (res.body && typeof res.body.getReader === "function")) {
  const buf = await readResponseBytesBounded(res, MAX_FEED_BYTES, url);
  return buf.toString("utf8");
 }
 return res.text();
}
function parseUsnoUtcDateIso(year, month, day, timeStr = "12:00") {
 const [hh = "12", mm = "00"] = String(timeStr || "12:00").split(":");
 const hNum = parseInt(hh, 10);
 const mNum = parseInt(mm, 10);
 const hr = Number.isFinite(hNum) ? hNum : 12;
 const mn = Number.isFinite(mNum) ? mNum : 0;
 const d = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), hr, mn, 0));
 return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function normalizeCometKey(str) {
 return String(str || "")
  .toLowerCase()
  .replace(/\s*\([^)]*\)/g, "")
  .replace(/\s+/g, " ")
  .trim();
}
/**
 * Parse MPC-formatted comet orbital element rows into a multi-key lookup map.
 * Rejects malformed or non-finite orbital parameters (`q <= 0`, `e < 0`, `NaN` angles/dates).
 * @param {string} text Raw MPC elements text from COBS.
 * @returns {Map<string, {orbit: object, designation: string}>} Lookup map keyed by designation/normalized name.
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
  if (
   !Number.isFinite(yr) || !Number.isFinite(mo) || !Number.isFinite(dayFrac) ||
   !Number.isFinite(q) || q <= 0 || !Number.isFinite(e) || e < 0 ||
   !Number.isFinite(omegaDeg) || !Number.isFinite(nodeDeg) || !Number.isFinite(inclDeg)
  ) {
   continue;
  }
  const tpMs = Date.UTC(yr, mo - 1, 1, 0, 0, 0) + (dayFrac - 1) * 86400000;
  if (!Number.isFinite(tpMs)) continue;
  const tpJd = julianDate(new Date(tpMs));
  if (!Number.isFinite(tpJd)) continue;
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
/**
 * Fetch upcoming USNO eclipses/seasons/moon phases (current + next year) and COBS bright comets.
 * @param {object} [opts] Fetch options (`nowDate`, `fetchFn`).
 * @returns {Promise<object>} Normalized `version: 2` dynamic events payload.
 */
export async function fetchDynamicEvents({ nowDate = new Date(), fetchFn = fetch } = {}) {
 const year = nowDate.getUTCFullYear();
 const years = [year, year + 1];
 const eclipses = [];
 const seasons = [];
 const moonPhases = [];
 const comets = [];
 const sources = [];
 const errors = [];
 const tasks = [];
 for (const yr of years) {
  tasks.push(
   fetchJsonSafe(`https://aa.usno.navy.mil/api/eclipses/solar/year?year=${yr}`, fetchFn)
    .then((ecJson) => {
     const list = Array.isArray(ecJson?.eclipses_in_year) ? ecJson.eclipses_in_year : [];
     for (const item of list) {
      if (!item || !item.year || !item.month || !item.day) continue;
      const dateIso = parseUsnoUtcDateIso(item.year, item.month, item.day, "12:00");
      if (!dateIso) continue;
      eclipses.push({
       kind: "solar_eclipse",
       name: String(item.event || `Solar Eclipse (${item.year}-${item.month}-${item.day})`),
       dateIso
      });
     }
     if (!sources.includes("USNO Eclipses")) sources.push("USNO Eclipses");
    })
    .catch((err) => { errors.push(`usno_eclipses_${yr}: ${err.message}`); })
  );
  tasks.push(
   fetchJsonSafe(`https://aa.usno.navy.mil/api/seasons?year=${yr}`, fetchFn)
    .then((seaJson) => {
     const list = Array.isArray(seaJson?.data) ? seaJson.data : [];
     for (const item of list) {
      if (!item || !item.year || !item.month || !item.day) continue;
      const dateIso = parseUsnoUtcDateIso(item.year, item.month, item.day, item.time || "12:00");
      if (!dateIso) continue;
      seasons.push({
       kind: "season",
       name: String(item.phenom || "Season Event"),
       dateIso
      });
     }
     if (!sources.includes("USNO Seasons")) sources.push("USNO Seasons");
    })
    .catch((err) => { errors.push(`usno_seasons_${yr}: ${err.message}`); })
  );
  tasks.push(
   fetchJsonSafe(`https://aa.usno.navy.mil/api/moon/phases/year?year=${yr}`, fetchFn)
    .then((mpJson) => {
     const list = Array.isArray(mpJson?.phasedata) ? mpJson.phasedata : [];
     for (const item of list) {
      if (!item || !item.year || !item.month || !item.day) continue;
      const dateIso = parseUsnoUtcDateIso(item.year, item.month, item.day, item.time || "12:00");
      if (!dateIso) continue;
      moonPhases.push({
       kind: "moon_phase",
       name: String(item.phase || "Moon Phase"),
       dateIso
      });
     }
     if (!sources.includes("USNO Moon Phases")) sources.push("USNO Moon Phases");
    })
    .catch((err) => { errors.push(`usno_moon_${yr}: ${err.message}`); })
  );
 }
 tasks.push(
  (async () => {
   try {
    const [listRes, elemRes] = await Promise.allSettled([
     fetchJsonSafe("https://cobs.si/api/comet_list.api?is-observed=true", fetchFn),
     fetchTextSafe("https://cobs.si/api/elements.api?format=mpc&is-observed=true&is-active=true", fetchFn)
    ]);
    if (listRes.status !== "fulfilled") throw listRes.reason;
    const cobsJson = listRes.value;
    let elemMap = new Map();
    if (elemRes.status === "fulfilled") {
     elemMap = parseMpcCometElements(elemRes.value);
    } else {
     errors.push(`cobs_elements: ${elemRes.reason?.message || String(elemRes.reason)}`);
    }
    const objs = Array.isArray(cobsJson?.objects) ? cobsJson.objects : [];
    const bright = [];
    for (const c of objs) {
     if (!c || typeof c !== "object") continue;
     const mag = parseFloat(c.current_mag);
     if (!Number.isFinite(mag) || mag > 14.0) continue;
     const rawName = String(c.name || c.fullname || "Comet");
     const match =
      elemMap.get(String(c.fullname || "").toLowerCase()) ||
      elemMap.get(rawName.toLowerCase()) ||
      elemMap.get(normalizeCometKey(c.fullname || rawName)) ||
      elemMap.get(normalizeCometKey(rawName)) ||
      null;
     bright.push({
      kind: "comet",
      name: String(c.fullname || c.name || "Comet"),
      designation: String(match?.designation || c.name || c.fullname || ""),
      mag: Number(mag.toFixed(1)),
      perihelion: typeof c.perihelion_date === "string" ? c.perihelion_date : null,
      orbit: match ? { ...match.orbit, magFallback: Number(mag.toFixed(1)) } : null
     });
    }
    bright.sort((a, b) => a.mag - b.mag);
    comets.push(...bright.slice(0, 25));
    sources.push("COBS Comet Database");
   } catch (err) {
    errors.push(`cobs_comets: ${err.message}`);
   }
  })()
 );
 await Promise.allSettled(tasks);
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
/**
 * Read cached dynamic events from `cache/events.json`.
 * @returns {Promise<object|null>} Cached dynamic events object or null.
 */
export async function getCachedEvents() {
 return filesGetJson(EVENTS_CACHE_PATH);
}
/**
 * Return cached dynamic events when fresh and matching `EVENTS_SCHEMA_VERSION`, otherwise fetch and cache.
 * @param {object} [opts] Refresh options (`maxAgeDays`, `force`, `nowDate`, `fetchFn`).
 * @returns {Promise<object>} Fresh or cached dynamic events payload (`fromCache` flag included).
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
  if (cached && fresh.partialErrors?.length) {
   if (!fresh.sources.includes("USNO Eclipses") && Array.isArray(cached.eclipses)) fresh.eclipses = cached.eclipses;
   if (!fresh.sources.includes("USNO Seasons") && Array.isArray(cached.seasons)) fresh.seasons = cached.seasons;
   if (!fresh.sources.includes("USNO Moon Phases") && Array.isArray(cached.moonPhases)) fresh.moonPhases = cached.moonPhases;
   if (!fresh.sources.includes("COBS Comet Database") && Array.isArray(cached.comets)) fresh.comets = cached.comets;
  }
  await filesPut(EVENTS_CACHE_PATH, fresh);
  debugLog("events_refreshed", {
   eclipses: fresh.eclipses.length,
   comets: fresh.comets.length,
   sources: fresh.sources
  });
  await writeDebugLog("events", "events_refreshed", {
   eclipses: fresh.eclipses.length, comets: fresh.comets.length, sources: fresh.sources, partialErrors: fresh.partialErrors
  });
  return { ...fresh, fromCache: false };
 } catch (err) {
  await writeDebugLog(["events", "errors"], "events_refresh_failed", { error: err.message, usedCache: Boolean(cached) });
  if (cached) {
   debugLog("events_refresh_failed_using_cache", { error: err.message });
   return { ...cached, fromCache: true, refreshError: err.message };
  }
  throw err;
 }
}
