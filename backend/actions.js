/**
 * @file Kin action handlers (`sky_report`, `lookup_object`, `sky_events`, `manage_reminders`, `observing_log`, `app_chat_history`) and timezone/date parsing.
 */
import { filesGetJson, filesGetJsonSafe, filesPut, enqueueWrite } from "./kin_cli.js";
import { loadAllCatalogs, resolveLocation, searchCelestialObjects } from "./catalog_loader.js";
import { getWeatherForDate, fetchAndCacheWeather, lookupTimezoneForCoords } from "./weather.js";
import { getCachedEvents } from "./events_updater.js";
import { REMINDERS_PATH, loadReminders, computeNextReminderWindow, getEarliestNextWakeIso, isReminderExpired, MAX_REMINDERS, formatNoWindowStatus } from "./reminders.js";
import { loadChatIndex, loadChatDoc, loadKinSettings } from "./chat_store.js";
import { getEarliestSummaryWakeIso } from "./chat_summarizer.js";
import { pickEarliestWakeIso, computeUnifiedNextWakeIso } from "./orchestrator.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { resolveIanaOffsetMinutes } from "../screen/events_engine.js";
import { getObjectAliases, normalizeSearchText } from "../screen/search_utils.js";
import { checkReminderFeasibility } from "../screen/reminder_feasibility.js";
import {
 equatorialToHorizontal,
 sunPosition,
 sunTimes,
 moonPosition,
 planetPositions,
 cometPosition,
 riseTransitSet,
 bvToKelvin,
 bvToRgb,
 effectiveLimitingMag,
 upcomingEvents,
 formatRa,
 formatDec
} from "../screen/astro.js";
const TZ_ABBR_MINUTES = {
 UTC: 0, GMT: 0, Z: 0,
 WET: 0, WEST: 60, BST: 60, IST_IE: 60,
 CET: 60, CEST: 120, EET: 120, EEST: 180, MSK: 180,
 IST: 330, PKT: 300, BDT: 360, ICT: 420,
 SGT: 480, HKT: 480, AWST: 480, JST: 540, KST: 540,
 ACST: 570, AEST: 600, AEDT: 660, NZST: 720, NZDT: 780,
 EST: -300, EDT: -240, CST: -360, CDT: -300,
 MST: -420, MDT: -360, PST: -480, PDT: -420,
 AKST: -540, AKDT: -480, HST: -600,
 BRT: -180, ART: -180, UYT: -180, CLT: -240, CLST: -180, PET: -300, COT: -300
};
/**
 * Parse a timezone specifier into offset minutes, supporting `utc`, `user`, `location`,
 * IANA names (e.g. `America/Sao_Paulo`), 3-letter codes, and `UTC±HH:MM` offsets.
 * @param {string} tzStr Raw timezone string from action input or settings.
 * @param {object|null} [settings] User settings object.
 * @param {object|null} [loc] Resolved location object.
 * @param {object|null} [weather] Weather payload containing fallback IANA timezone.
 * @param {Date} [refDate] Reference UTC instant for DST resolution.
 * @returns {{offsetMin: number, label: string, explicit: boolean, fallbackToUtc: boolean}} Parsed offset metadata.
 */
export function parseTimezoneOffsetMinutes(tzStr, settings = null, loc = null, weather = null, refDate = new Date()) {
 if (!tzStr) {
  return { offsetMin: 0, label: "UTC", explicit: false, fallbackToUtc: false };
 }
 const raw = String(tzStr).trim();
 const low = raw.toLowerCase();
 if (low === "utc" || low === "gmt") {
  return { offsetMin: 0, label: "UTC", explicit: true, fallbackToUtc: false };
 }
 if (low === "user") {
  const min = Number.isFinite(settings?.userTzOffsetMin) ? settings.userTzOffsetMin : 0;
  return { offsetMin: min, label: formatUtcOffset(min), explicit: true, fallbackToUtc: false };
 }
 if (low === "location") {
  const iana = loc?.tz || weather?.timezone || null;
  const min = resolveIanaOffsetMinutes(iana, refDate);
  if (min !== null) {
   return { offsetMin: min, label: formatUtcOffset(min), explicit: true, fallbackToUtc: false };
  }
  return { offsetMin: 0, label: "UTC", explicit: true, fallbackToUtc: true };
 }
 const upper = raw.toUpperCase();
 if (Object.prototype.hasOwnProperty.call(TZ_ABBR_MINUTES, upper)) {
  const min = TZ_ABBR_MINUTES[upper];
  return { offsetMin: min, label: upper, explicit: true, fallbackToUtc: false };
 }
 const m = raw.match(/^(?:UTC|GMT)?\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/i);
 if (m) {
  const sign = m[1] === "-" ? -1 : 1;
  const hrs = parseInt(m[2], 10);
  const mins = parseInt(m[3] || "0", 10);
  if (hrs <= 14 && mins < 60) {
   const total = sign * (hrs * 60 + mins);
   return { offsetMin: total, label: formatUtcOffset(total), explicit: true, fallbackToUtc: false };
  }
 }
 const ianaMin = resolveIanaOffsetMinutes(raw, refDate);
 if (ianaMin !== null) {
  return { offsetMin: ianaMin, label: `${raw} (${formatUtcOffset(ianaMin)})`, explicit: true, fallbackToUtc: false };
 }
 throw new Error(
  `Invalid timezone "${tzStr}". Use 'utc', 'user', 'location', an IANA timezone name (e.g. 'America/Sao_Paulo', 'Europe/London'), a 3-letter code (EST, BRT, CET, JST, IST, etc.), or 'UTC±HH:MM' / 'GMT±HH:MM'.`
 );
}
function formatUtcOffset(offsetMin) {
 if (!offsetMin) return "UTC";
 const sign = offsetMin < 0 ? "-" : "+";
 const abs = Math.abs(offsetMin);
 const h = String(Math.floor(abs / 60)).padStart(2, "0");
 const m = String(abs % 60).padStart(2, "0");
 return `UTC${sign}${h}:${m}`;
}
/**
 * Resolve a wall-clock UTC timestamp to an instant using 2-pass DST offset refinement.
 * @param {number} wallMs Wall-clock epoch milliseconds interpreted in UTC.
 * @param {string} tzMode Target timezone specifier.
 * @param {object|null} settings User settings.
 * @param {object|null} loc Resolved location.
 * @param {object|null} weather Weather payload.
 * @returns {{date: Date, tzLabel: string, tzFallbackUtc: boolean}} Resolved instant and label.
 */
function resolveWallClockUtc(wallMs, tzMode, settings, loc, weather) {
 const pass1 = parseTimezoneOffsetMinutes(tzMode, settings, loc, weather, new Date(wallMs));
 const pass2 = parseTimezoneOffsetMinutes(tzMode, settings, loc, weather, new Date(wallMs - pass1.offsetMin * 60000));
 return {
  date: new Date(wallMs - pass2.offsetMin * 60000),
  tzLabel: pass2.label,
  tzFallbackUtc: Boolean(pass2.fallbackToUtc)
 };
}
function assertValidCalendarDate(yr, mo, dy, hr, mn, sc = 0) {
 if (yr < 1000 || yr > 3000 || mo < 1 || mo > 12 || dy < 1 || dy > 31 || hr < 0 || hr > 23 || mn < 0 || mn > 59 || sc < 0 || sc > 59) {
  throw new Error(`Out-of-range date fields: year=${yr}, month=${mo}, day=${dy}, hour=${hr}, minute=${mn}.`);
 }
 const d = new Date(Date.UTC(yr, mo - 1, dy, hr, mn, sc));
 if (d.getUTCFullYear() !== yr || d.getUTCMonth() !== mo - 1 || d.getUTCDate() !== dy) {
  throw new Error(`Invalid calendar date: ${yr}-${String(mo).padStart(2, "0")}-${String(dy).padStart(2, "0")}.`);
 }
 return d.getTime();
}
/**
 * Parse date/time parameters from a Kin action input into a UTC `Date` and timezone metadata.
 * @param {object} [input] Action input payload (`datetime`, `year`/`month`/`day`/`hour`/`minute`, `timezone`).
 * @param {object|null} [settings] Saved settings.
 * @param {object|null} [loc] Resolved location.
 * @param {Date} [nowDate] Fallback current instant.
 * @param {object|null} [weather] Optional weather payload.
 * @returns {{date: Date, tzLabel: string, tzFallbackUtc: boolean}} Resolved observation timestamp.
 */
export function resolveActionDateTime(input = {}, settings = null, loc = null, nowDate = new Date(), weather = null) {
 const defaultTzMode = input.timezone || (settings?.userTzOffsetMin !== undefined ? "user" : "utc");
 const tzInfo = parseTimezoneOffsetMinutes(defaultTzMode, settings, loc, weather, nowDate);
 const hasIntFields = ["year", "month", "day", "hour", "minute"].some((k) => Number.isFinite(input[k]));
 const dtRaw = typeof input.datetime === "string" ? input.datetime.trim() : "";
 if (dtRaw) {
  const low = dtRaw.toLowerCase();
  if (low === "tonight" || low === "tomorrow") {
   // Compute wall-clock date in target timezone, target 21:00
   const shiftedNow = new Date(nowDate.getTime() + tzInfo.offsetMin * 60000);
   if (low === "tomorrow") {
    shiftedNow.setUTCDate(shiftedNow.getUTCDate() + 1);
   }
   const wallUtcMs = Date.UTC(
    shiftedNow.getUTCFullYear(),
    shiftedNow.getUTCMonth(),
    shiftedNow.getUTCDate(),
    21,
    0,
    0
   );
   return resolveWallClockUtc(wallUtcMs, defaultTzMode, settings, loc, weather);
  }
  // Check if ISO string already includes an explicit offset (`Z` or `+HH:MM` / `-HH:MM`)
  const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(dtRaw);
  if (hasExplicitTz) {
   const parsed = new Date(dtRaw);
   if (!Number.isNaN(parsed.getTime())) {
    return { date: parsed, tzLabel: "explicit ISO", tzFallbackUtc: false };
   }
  }
  // Try naive ISO without offset (`YYYY-MM-DDTHH:MM(:SS)?` or `YYYY-MM-DD HH:MM` or `YYYY-MM-DD`)
  const isoMatch = dtRaw.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (isoMatch) {
   const yr = parseInt(isoMatch[1], 10);
   const mo = parseInt(isoMatch[2], 10);
   const dy = parseInt(isoMatch[3], 10);
   const hr = isoMatch[4] !== undefined ? parseInt(isoMatch[4], 10) : 21;
   const mn = isoMatch[5] !== undefined ? parseInt(isoMatch[5], 10) : 0;
   const sc = isoMatch[6] !== undefined ? parseInt(isoMatch[6], 10) : 0;
   const wallMs = assertValidCalendarDate(yr, mo, dy, hr, mn, sc);
   return input.timezone
    ? resolveWallClockUtc(wallMs, input.timezone, settings, loc, weather)
    : { date: new Date(wallMs), tzLabel: "UTC", tzFallbackUtc: false };
  }
  throw new Error(
   `Invalid datetime "${dtRaw}". Use ISO 8601 format like "2026-12-08T22:00:00Z" or "2026-12-08T22:00:00-03:00", or shortcuts "tonight" / "tomorrow". Alternatively, leave datetime empty and pass integer fields: year, month, day, hour, minute (with optional timezone).`
  );
 }
 if (hasIntFields) {
  const shiftedNow = new Date(nowDate.getTime() + tzInfo.offsetMin * 60000);
  const yr = Number.isFinite(input.year) ? Math.trunc(input.year) : shiftedNow.getUTCFullYear();
  const mo = Number.isFinite(input.month) ? Math.trunc(input.month) : shiftedNow.getUTCMonth() + 1;
  const dy = Number.isFinite(input.day) ? Math.trunc(input.day) : shiftedNow.getUTCDate();
  const hr = Number.isFinite(input.hour) ? Math.trunc(input.hour) : shiftedNow.getUTCHours();
  const mn = Number.isFinite(input.minute) ? Math.trunc(input.minute) : shiftedNow.getUTCMinutes();
  const wallMs = assertValidCalendarDate(yr, mo, dy, hr, mn, 0);
  return resolveWallClockUtc(wallMs, defaultTzMode, settings, loc, weather);
 }
 return { date: nowDate, tzLabel: tzInfo.label, tzFallbackUtc: Boolean(tzInfo.fallbackToUtc) };
}
function fmtUtcTime(d) {
 if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "—";
 return d.toISOString().slice(11, 16) + " UTC";
}
function fmtDateShort(d) {
 if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "—";
 return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}
async function loadContext(input, deps = {}, opts = {}) {
 const settings = (await filesGetJson("state/settings.json")) || {};
 const needCities = opts.includeCities !== undefined
  ? opts.includeCities
  : Boolean(input.location && String(input.location).trim().toLowerCase() !== "default");
 const catalogs = await loadAllCatalogs({
  includeAmateurStars: opts.includeAmateurStars !== undefined ? opts.includeAmateurStars : true,
  includeAmateurDso: opts.includeAmateurDso !== undefined ? opts.includeAmateurDso : true,
  includeCities: needCities,
  autoDownload: deps.autoDownload !== false,
  settings,
  fetchFn: deps.fetchFn || fetch
 });
 const loc = resolveLocation(input, settings, catalogs.cities);
 if (String(input.timezone || "").trim().toLowerCase() === "location" && !loc.tz) {
  const resolvedTz = await lookupTimezoneForCoords(loc.lat, loc.lon, { fetchFn: deps.fetchFn || fetch });
  if (resolvedTz) loc.tz = resolvedTz;
 }
 const { date, tzLabel, tzFallbackUtc } = resolveActionDateTime(input, settings, loc, deps.nowDate || new Date());
 const toggles = settings.toggles || {};
 const locLight = loc.lightSettings || {};
 const useLightPollution =
  typeof locLight.lightPollution === "boolean"
   ? locLight.lightPollution
   : toggles.lightPollution !== false && settings.useLightPollution !== false;
 const useDaylight =
  typeof locLight.daylight === "boolean"
   ? locLight.daylight
   : toggles.daylight !== false && settings.useDaylight !== false;
 const useWeather =
  typeof locLight.weather === "boolean"
   ? locLight.weather
   : Boolean(toggles.weather ?? settings.useWeather);
 const equipmentMode = input.equipment || settings.equipmentMode || (catalogs.amateurLoaded ? "amateur" : "naked_eye");
 let weather = null;
 if (useWeather && opts.needWeather !== false) {
  try {
   weather = await getWeatherForDate(loc.lat, loc.lon, date, { fetchFn: deps.fetchFn || fetch });
  } catch {
   weather = null;
  }
 }
 const dynamicEvents = await getCachedEvents();
 if (dynamicEvents?.comets?.length) {
  catalogs.comets = dynamicEvents.comets
   .map((cm) => {
    const pos = cm.orbit ? cometPosition(cm.orbit, date) : null;
    if (!pos) return null;
    const perihMs = cm.perihelion ? Date.parse(cm.perihelion) : NaN;
    return {
     kind: "event",
     eventType: "comet",
     id: `event:comet:${String(cm.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
     name: /^comet\s/i.test(cm.name || "") ? cm.name : `Comet ${cm.name}`,
     designation: cm.designation || cm.name,
     alts: cm.designation ? [cm.designation] : [],
     orbit: cm.orbit,
     ra: pos.ra,
     dec: pos.dec,
     distAU: pos.distAU,
     helioAU: pos.helioAU,
     elongationDeg: pos.elongationDeg,
     phaseDeg: pos.phaseDeg,
     tailPaDeg: pos.tailPaDeg,
     mag: Number.isFinite(cm.mag) ? cm.mag : pos.mag,
     date: Number.isFinite(perihMs) ? new Date(perihMs) : null,
     credit: "COBS Comet Observation Database (cobs.si)"
    };
   })
   .filter(Boolean);
 }
 return { settings, catalogs, dynamicEvents, date, tzLabel, tzFallbackUtc, loc, equipmentMode, useLightPollution, useDaylight, useWeather, weather };
}
/**
 * Build a condensed sky report for the requested location, date/time, and optics tier.
 * @param {object} [input] Action input payload.
 * @param {object} [deps] Optional test/dependency overrides.
 * @param {object} [ctx] Trigger context (`{ kinId, groupId }`).
 * @returns {Promise<string>} Formatted sky report.
 */
export async function handleSkyReport(input = {}, deps = {}, ctx = {}) {
 const { catalogs, date, tzFallbackUtc, loc, equipmentMode, useLightPollution, useDaylight, useWeather, weather } =
  await loadContext(input, deps, { includeAmateurStars: false, includeAmateurDso: true, needWeather: true });
 const sun = sunPosition(date);
 const sunH = equatorialToHorizontal(sun.ra, sun.dec, loc.lat, loc.lon, date);
 const sTimes = sunTimes(date, loc.lat, loc.lon);
 const moon = moonPosition(date);
 const moonH = equatorialToHorizontal(moon.ra, moon.dec, loc.lat, loc.lon, date);
 const moonRts = riseTransitSet(moon.ra, moon.dec, loc.lat, loc.lon, date);
 const lim = effectiveLimitingMag({
  bortle: loc.bortle,
  sunAlt: sunH.alt,
  moonAlt: moonH.alt,
  moonIllum: moon.illumination,
  cloudCoverPct: weather?.cloudCoverPct ?? 0,
  equipmentMode,
  useLightPollution,
  useDaylight,
  useWeather: Boolean(weather)
 });
 const cloudsBlocking = Boolean(weather) && weather.cloudCoverPct > 85;
 const planets = cloudsBlocking
  ? []
  : planetPositions(date)
    .map((p) => {
     const h = equatorialToHorizontal(p.ra, p.dec, loc.lat, loc.lon, date);
     return { ...p, ...h };
    })
    .filter((p) => p.alt > 2 && p.mag <= lim.nelm + 0.4)
    .sort((a, b) => a.mag - b.mag);
 const stars = cloudsBlocking
  ? []
  : catalogs.stars
    .filter((s) => s.mag <= Math.min(lim.nelm, 4.0))
    .map((s) => ({ ...s, ...equatorialToHorizontal(s.ra, s.dec, loc.lat, loc.lon, date) }))
    .filter((s) => s.alt > 8)
    .sort((a, b) => a.mag - b.mag)
    .slice(0, 10);
 const dsos = cloudsBlocking
  ? []
  : catalogs.dsos
    .filter((d) => (d.mag ?? 9) <= lim.nelm + 0.3)
    .map((d) => ({ ...d, ...equatorialToHorizontal(d.ra, d.dec, loc.lat, loc.lon, date) }))
    .filter((d) => d.alt > 12)
    .sort((a, b) => (a.mag ?? 9) - (b.mag ?? 9))
    .slice(0, 8);
 const consts = cloudsBlocking
  ? []
  : catalogs.constellations
    .map((c) => ({ ...c, ...equatorialToHorizontal(c.ra, c.dec, loc.lat, loc.lon, date) }))
    .filter((c) => c.alt > 20)
    .sort((a, b) => b.alt - a.alt)
    .slice(0, 8);
 const skyState =
  sunH.alt >= 0
   ? `Daylight (Sun ${sunH.alt.toFixed(1)}° ${sunH.compass})`
   : sunH.alt >= -6
   ? `Civil Twilight (Sun ${sunH.alt.toFixed(1)}°)`
   : sunH.alt >= -12
   ? `Nautical Twilight (Sun ${sunH.alt.toFixed(1)}°)`
   : sunH.alt >= -18
   ? `Astronomical Twilight (Sun ${sunH.alt.toFixed(1)}°)`
   : "Astronomical Darkness";
 const weatherLine = weather
  ? `${weather.isForecast ? "Forecast" : "Weather"} (${weather.rating}): ${weather.cloudCoverPct}% cloud cover, ${weather.visibilityKm} km visibility, ${weather.tempC}°C${weather.forecastTimeIso ? ` @ ${weather.forecastTimeIso} UTC` : ""}`
  : useWeather
  ? "Weather/Forecast: Outside 16-day forecast range (clear-sky model applied)"
  : "Weather: Simulated Clear Sky (live weather off)";
 const modeLabel =
  equipmentMode === "long_exposure"
   ? "Long Exposure"
   : equipmentMode === "amateur"
   ? "Amateur Optics"
   : "Naked Eye";
 const sunLine = sTimes.polarDay
  ? "Sun: Polar Day (Midnight Sun — stays above horizon)"
  : sTimes.polarNight
  ? `Sun: Polar Night (stays below horizon) | Astro Dusk ${fmtUtcTime(sTimes.astroDusk)} | Astro Dawn ${fmtUtcTime(sTimes.astroDawn)}`
  : `Sun: Rise ${fmtUtcTime(sTimes.sunrise)} | Set ${fmtUtcTime(sTimes.sunset)} | Astro Dusk ${fmtUtcTime(sTimes.astroDusk)} | Astro Dawn ${fmtUtcTime(sTimes.astroDawn)}`;
 const lines = [
  `SKY REPORT — ${loc.name} (${loc.lat.toFixed(2)}°, ${loc.lon.toFixed(2)}°) at ${fmtDateShort(date)}`,
  ...(tzFallbackUtc ? ["Timezone Note: Location timezone unavailable — using UTC."] : []),
  `Conditions: ${skyState} | Bortle ${loc.bortle} (LP ${useLightPollution ? "ON" : "OFF"}) | Mode: ${modeLabel} | Est. Limiting Mag: ${lim.nelm}`,
  weatherLine,
  sunLine,
  `Moon: ${moon.phaseName} (${Math.round(moon.illumination * 100)}% lit) — ${moonH.alt > 0 ? `Up at Alt ${moonH.alt.toFixed(1)}° ${moonH.compass}` : `Below horizon (Alt ${moonH.alt.toFixed(1)}°)`} | Rise ${fmtUtcTime(moonRts.rise)} / Set ${fmtUtcTime(moonRts.set)}`
 ];
 if (cloudsBlocking) {
  lines.push("Sky Obscured: Overcast cloud cover (>85%) prevents viewing celestial targets.");
 }
 if (planets.length) {
  lines.push(
   `Visible Planets: ${planets.map((p) => `${p.name} (mag ${p.mag}, Alt ${p.alt.toFixed(0)}° ${p.compass})`).join("; ")}`
  );
 } else {
  lines.push("Visible Planets: None currently above horizon/visibility filter.");
 }
 if (stars.length) {
  lines.push(
   `Brightest Visible Stars: ${stars.map((s) => `${s.name || s.bf || `HIP ${s.hip}`} (${s.con}, mag ${s.mag}, Alt ${s.alt.toFixed(0)}° ${s.compass})`).join("; ")}`
  );
 }
 if (consts.length && sunH.alt < -6 && !cloudsBlocking) {
  lines.push(`Prominent Constellations: ${consts.map((c) => `${c.name} (${c.alt.toFixed(0)}° ${c.compass})`).join(", ")}`);
 }
 if (dsos.length && sunH.alt < -6 && !cloudsBlocking) {
  lines.push(
   `Top Deep-Sky Targets: ${dsos.map((d) => `${d.messier || d.id}${d.name ? " " + d.name : ""} (${d.type}, mag ${d.mag ?? "?"}, ${d.alt.toFixed(0)}° ${d.compass})`).join("; ")}`
  );
 }
 return lines.join("\n").slice(0, 3900);
}
/**
 * Look up a celestial object by name, alias, or catalog code, optionally staging a screen highlight.
 * @param {object} [input] Action input payload.
 * @param {object} [deps] Optional test/dependency overrides.
 * @param {object} [ctx] Trigger context (`{ kinId, groupId }`).
 * @returns {Promise<string>} Formatted object details.
 */
export async function handleLookupObject(input = {}, deps = {}, ctx = {}) {
 const query = String(input.query || "").trim();
 if (!query) {
  throw new Error("Missing required 'query' parameter.");
 }
 const { catalogs, date, tzFallbackUtc, loc, equipmentMode, useLightPollution, useDaylight, weather } =
  await loadContext(input, deps);
 const sun = sunPosition(date);
 const sunH = equatorialToHorizontal(sun.ra, sun.dec, loc.lat, loc.lon, date);
 const moon = moonPosition(date);
 const moonH = equatorialToHorizontal(moon.ra, moon.dec, loc.lat, loc.lon, date);
 const lim = effectiveLimitingMag({
  bortle: loc.bortle,
  sunAlt: sunH.alt,
  moonAlt: moonH.alt,
  moonIllum: moon.illumination,
  cloudCoverPct: weather?.cloudCoverPct ?? 0,
  equipmentMode,
  useLightPollution,
  useDaylight,
  useWeather: Boolean(weather)
 });
 const matches = searchCelestialObjects(query, catalogs, date, 3, {
  lat: loc.lat,
  lon: loc.lon,
  lim
 });
 if (!matches.length) {
  return `No celestial object found matching "${query}" in Stargazer's offline catalogs${catalogs.amateurLoaded ? " (including Amateur Pack)" : ""}.`;
 }
 const obj = matches[0];
 const horiz = equatorialToHorizontal(obj.ra, obj.dec, loc.lat, loc.lon, date);
 const rts = riseTransitSet(obj.ra, obj.dec, loc.lat, loc.lon, date);
 const objMag = Number.isFinite(obj.mag) ? obj.mag : 4.5;
 let verdict = "Visible";
 if (obj.kind !== "sun" && weather && weather.cloudCoverPct > 85) {
  verdict = `Obscured by overcast clouds (${weather.cloudCoverPct}%)`;
 } else if (horiz.alt <= 0) {
  verdict = `Below horizon (Alt ${horiz.alt.toFixed(1)}°)`;
 } else if (obj.kind !== "sun" && obj.kind !== "moon" && obj.kind !== "constellation" && objMag > lim.nelm) {
  verdict = sunH.alt > -6
   ? "Washed out by daylight/twilight"
   : `Too faint for current limit (mag ${objMag.toFixed(2)} > NELM ${lim.nelm})`;
 }
 const label = obj.name || obj.messier || obj.id || obj.bf || `HIP ${obj.hip}`;
 const codes = [
  obj.messier,
  obj.id && obj.id !== obj.messier ? obj.id : "",
  obj.hip ? `HIP ${obj.hip}` : "",
  obj.hr ? `HR ${obj.hr}` : "",
  obj.bf
 ]
  .filter(Boolean)
  .join(" / ");
 const aliases = getObjectAliases(obj, { includeCodes: false }).slice(0, 6);
 const simbadIdent = obj.messier || (obj.hip ? `HIP ${obj.hip}` : label);
 const lines = [
  `OBJECT: ${label}${codes ? ` [${codes}]` : ""} — ${obj.type || (obj.kind === "star" ? "Star" : obj.kind)}`,
  ...(aliases.length ? [`Also known as: ${aliases.join(", ")}`] : []),
  `Location & Time: ${loc.name} @ ${fmtDateShort(date)}`,
  ...(tzFallbackUtc ? ["Timezone Note: Location timezone unavailable — using UTC."] : []),
  `Status: ${verdict}`,
  `Position: Alt ${horiz.alt.toFixed(1)}°, Az ${horiz.az.toFixed(1)}° (${horiz.compass}) | RA ${formatRa(obj.ra)}, Dec ${formatDec(obj.dec)}`,
  `Rise/Transit/Set: ${
   rts.circumpolar
    ? `Circumpolar (never sets) | Transit ${fmtUtcTime(rts.transit)}`
    : rts.neverRises
    ? "Never rises from this latitude"
    : `Rise ${fmtUtcTime(rts.rise)} | Transit ${fmtUtcTime(rts.transit)} | Set ${fmtUtcTime(rts.set)}`
  }`
 ];
 if (Number.isFinite(obj.mag)) {
  lines.push(`Apparent Magnitude: ${obj.mag.toFixed(2)}`);
 }
 if (obj.kind === "star") {
  const rgb = bvToRgb(obj.bv);
  const tempK = bvToKelvin(obj.bv);
  const distLy = Number.isFinite(obj.distPc) ? `${(obj.distPc * 3.26156).toFixed(1)} ly (${obj.distPc} pc)` : "Unknown";
  lines.push(`Color & Temp: ${rgb.label} (~${tempK.toLocaleString()} K)${obj.spect ? ` | Spectral: ${obj.spect}` : ""}`);
  lines.push(`Distance: ${distLy}${obj.con ? ` | Constellation: ${obj.con}` : ""}`);
 } else if (obj.kind === "planet") {
  lines.push(`Distance from Earth: ${obj.distAU} AU | Angular Diameter: ${obj.angDiamArcsec}" | Sun Elongation: ${obj.elongationDeg}°`);
 } else if (obj.kind === "moon") {
  lines.push(`Phase: ${obj.phaseName} (${Math.round(obj.illumination * 100)}% lit, Age ${obj.ageDays.toFixed(1)}d) | Distance: ${Math.round(obj.distKm).toLocaleString()} km`);
 } else if (obj.kind === "dso") {
  const sizeTxt = obj.sizeArcmin
   ? obj.minAxArcmin
    ? `${obj.sizeArcmin}' × ${obj.minAxArcmin}'`
    : `${obj.sizeArcmin}'`
   : "—";
  const morph = obj.hubble ? ` (${obj.hubble})` : "";
  const dsoExtras = [
   `Constellation: ${obj.con || "—"}${morph}`,
   `Apparent Size: ${sizeTxt}${Number.isFinite(obj.surfBr) ? ` | SurfBr: ${obj.surfBr.toFixed(1)} mag/arcsec²` : ""}`
  ];
  if (Number.isFinite(obj.distLy)) {
   dsoExtras.push(`Distance: ~${obj.distLy >= 1e6 ? (obj.distLy / 1e6).toFixed(2) + " Mly" : obj.distLy.toLocaleString() + " ly"}`);
  }
  if (Number.isFinite(obj.paxMas) && obj.paxMas > 0) dsoExtras.push(`Parallax: ${obj.paxMas.toFixed(3)} mas`);
  if (Number.isFinite(obj.redshift)) dsoExtras.push(`Redshift: z = ${obj.redshift.toFixed(5)}`);
  lines.push(...dsoExtras);
 } else if (obj.eventType === "comet") {
  lines.push(
   `Distance: Earth ${obj.distAU ?? "?"} AU | Sun ${obj.helioAU ?? "?"} AU | Elongation ${obj.elongationDeg ?? "?"}°${
    obj.date ? ` | Perihelion ${obj.date.toISOString().slice(0, 10)}` : ""
   }`
  );
 }
 const triviaEntry =
  catalogs.trivia[label] ||
  catalogs.trivia[obj.messier] ||
  catalogs.trivia[obj.id] ||
  (obj.kind === "constellation" ? { t: obj.lore } : null);
 if (triviaEntry?.t) {
  lines.push(`Trivia: ${triviaEntry.t}`);
 }
 lines.push(`SIMBAD Mirror: https://simbad.cfa.harvard.edu/simbad/sim-id?Ident=${encodeURIComponent(simbadIdent)}`);
 lines.push(`Credit: ${obj.credit || PACK_CONFIG.credits.stars}`);
 if (input.highlight === true) {
  const hasExplicitTime = Boolean(String(input.datetime || "").trim() || ["year", "month", "day", "hour", "minute"].some((k) => Number.isFinite(input[k])));
  const hasExplicitLoc = Boolean(String(input.location || "").trim() || (Number.isFinite(input.lat) && Number.isFinite(input.lon)));
  await filesPut("state/kin_highlight.json", {
   query: query.slice(0, 120),
   kind: obj.kind,
   id: obj.id || obj.hip || label,
   name: label,
   ra: obj.ra,
   dec: obj.dec,
   setAtMs: Date.now(),
   ...(hasExplicitTime ? { datetimeIso: date.toISOString() } : {}),
   ...(hasExplicitLoc ? { location: { name: loc.name, lat: loc.lat, lon: loc.lon, tz: loc.tz || null, bortle: loc.bortle } } : {})
  });
  lines.push("Screen Highlight: Pinned on your Stargazer star map.");
 }
 return lines.join("\n").slice(0, 3900);
}
function targetCoordsAt(obj, dt) {
 if (obj.kind === "sun") return sunPosition(dt);
 if (obj.kind === "moon") return moonPosition(dt);
 if (obj.kind === "planet") return planetPositions(dt).find((p) => p.name === obj.name) || obj;
 if (obj.eventType === "comet" && obj.orbit) return cometPosition(obj.orbit, dt) || obj;
 return obj;
}
/**
 * Report upcoming celestial events or the best observing window for a specific target.
 * @param {object} [input] Action input payload.
 * @param {object} [deps] Optional test/dependency overrides.
 * @param {object} [ctx] Trigger context (`{ kinId, groupId }`).
 * @returns {Promise<string>} Formatted events summary.
 */
export async function handleSkyEvents(input = {}, deps = {}, ctx = {}) {
 const hasTarget = Boolean(input.target && String(input.target).trim());
 const { catalogs, dynamicEvents: dynamic, date, tzFallbackUtc, loc } = await loadContext(input, deps, {
  includeAmateurStars: hasTarget,
  includeAmateurDso: hasTarget,
  needWeather: false
 });
 const days = Math.max(1, Math.min(180, Number(input.days) || 30));
 if (hasTarget) {
  const matches = searchCelestialObjects(input.target, catalogs, date, 1);
  if (!matches.length) {
   return `Could not find target "${input.target}" to compute its best observing window.`;
  }
  const obj = matches[0];
  const isSun = obj.kind === "sun";
  let best = null;
  for (let h = 0; h <= days * 24; h += 3) {
   const dt = new Date(date.getTime() + h * 3600000);
   if (!isSun) {
    const sun = sunPosition(dt);
    const sunH = equatorialToHorizontal(sun.ra, sun.dec, loc.lat, loc.lon, dt);
    if (sunH.alt > -10) continue;
   }
   const pos = targetCoordsAt(obj, dt);
   const tH = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt);
   if (tH.alt > 15 && (!best || tH.alt > best.alt)) {
    best = { dt, alt: tH.alt, az: tH.az, compass: tH.compass };
   }
  }
  const label = obj.name || obj.messier || obj.id || input.target;
  if (!best) {
   return `${label} does not rise above 15°${isSun ? "" : " in dark skies"} from ${loc.name} within the next ${days} days.`;
  }
  return `BEST OBSERVING WINDOW for ${label} from ${loc.name}: ${fmtDateShort(best.dt)} — Altitude ${best.alt.toFixed(1)}° ${best.compass}${isSun ? "" : " in dark sky"}.`;
 }
 const ev = upcomingEvents(date, days, loc.lat, loc.lon);
 const startMs = date.getTime();
 const endMs = startMs + days * 86400000;
 const lines = [
  `UPCOMING SKY EVENTS — ${loc.name} (Next ${days} days from ${date.toISOString().slice(0, 10)})`,
  ...(tzFallbackUtc ? ["Timezone Note: Location timezone unavailable — using UTC."] : [])
 ];
 if (ev.moonPhases.length) {
  lines.push(
   `Moon Phases: ${ev.moonPhases.map((m) => `${m.name} (${m.date.toISOString().slice(0, 16).replace("T", " ")} UTC)`).join(" | ")}`
  );
 }
 if (ev.showers.length) {
  lines.push(
   `Meteor Showers: ${ev.showers.map((s) => `${s.name} peak ${s.date.toISOString().slice(0, 10)} (ZHR ~${s.zhr}, radiant ${s.radiantAltAtPeak}°, Moon ${s.moonIllumPct}%)`).join("; ")}`
  );
 } else {
  lines.push("Meteor Showers: No major peaks in this window.");
 }
 const usnoEclipses = (dynamic?.eclipses || []).filter((e) => {
  const t = Date.parse(e.dateIso);
  return Number.isFinite(t) && t >= startMs && t <= endMs;
 });
 const seenEcDays = new Set(usnoEclipses.map((e) => `${e.kind || "solar_eclipse"}:${String(e.dateIso).slice(0, 10)}`));
 const mergedEclipses = usnoEclipses.map((e) => `${e.name} (${e.dateIso.slice(0, 10)})`);
 for (const ec of ev.eclipses || []) {
  const dayKey = `${ec.kind}:${ec.date.toISOString().slice(0, 10)}`;
  if (!seenEcDays.has(dayKey)) {
   seenEcDays.add(dayKey);
   mergedEclipses.push(`${ec.name} (${ec.date.toISOString().slice(0, 10)})`);
  }
 }
 if (mergedEclipses.length) {
  lines.push(`Eclipses: ${mergedEclipses.join("; ")}`);
 }
 const brightComets = (dynamic?.comets || []).slice(0, 5);
 if (brightComets.length) {
  lines.push(`Active Bright Comets (COBS): ${brightComets.map((c) => `${c.name} (mag ${c.mag})`).join("; ")}`);
 }
 if (ev.seasons.length) {
  lines.push(`Seasonal Events: ${ev.seasons.map((s) => `${s.name} (${s.date.toISOString().slice(0, 10)})`).join(", ")}`);
 }
 const topPlanets = ev.planets
  .filter((p) => p.elongationDeg >= 15)
  .sort((a, b) => a.mag - b.mag)
  .slice(0, 5);
 lines.push(
  `Planetary Highlights Now: ${topPlanets.map((p) => `${p.name} (mag ${p.mag}, ${p.note}, Alt ${p.alt}° ${p.compass})`).join("; ")}`
 );
 return lines.join("\n").slice(0, 3900);
}

/* -------------------------------------------------------------------------- */
/* Main-Chat Reminders & Observing Log Actions                                */
/* -------------------------------------------------------------------------- */

/**
 * Compute canonical observing-log key matching `screen/app.js` `objectKey()`.
 * @param {object} obj Resolved celestial object.
 * @returns {string} Canonical object key.
 */
function objectKeyForBackend(obj) {
 if (!obj) return "";
 if (obj.kind === "event") return obj.id || `event:${obj.name}`;
 return obj.kind === "star" ? `star:${obj.hip || obj.hr || obj.name}` : `${obj.kind}:${obj.id || obj.name}`;
}

/**
 * Merge earliest wake across pending mailbox jobs, reminders, and chat summaries.
 * @param {Array<object>} reminders Updated reminders array.
 * @param {number} nowMs Reference epoch milliseconds.
 * @returns {Promise<string|null>} Earliest ISO wake timestamp or null.
 */
async function computeMergedWakeIso(reminders, nowMs) {
 const unified = await computeUnifiedNextWakeIso(nowMs);
 return pickEarliestWakeIso([getEarliestNextWakeIso(reminders, nowMs), unified]);
}

/**
 * Determine whether a reminder falls within the calling Kin / group scope.
 * @param {object} r Reminder record.
 * @param {object} ctx Trigger context (`{ kinId, groupId }`).
 * @param {boolean} includeAll When true, bypass scope filtering.
 * @returns {boolean} True if reminder is visible/actionable in scope.
 */
function reminderMatchesScope(r, ctx, includeAll) {
 if (includeAll) return true;
 if (ctx?.groupId) {
  return r.destination?.type === "group" && r.destination.groupId === ctx.groupId && (!ctx.kinId || !r.kinId || r.kinId === ctx.kinId);
 }
 if (ctx?.kinId) {
  return !r.kinId || r.kinId === ctx.kinId;
 }
 return true;
}

/**
 * Create, list, or cancel Stargazer sky reminders from main chat while preserving earliest `--next` wakes.
 * @param {object} [input] Action input (`mode`, trigger fields, location/optics, recurrence, delivery).
 * @param {object} [deps] Optional test/dependency overrides (`nowDate`, `fetchFn`, `autoDownload`).
 * @param {object} [ctx] Trigger context (`{ kinId, groupId }`).
 * @returns {Promise<string|{text: string, nextIso: string|null}>} Result text or `{ text, nextIso }` when reminders changed.
 */
export async function handleManageReminders(input = {}, deps = {}, ctx = {}) {
 const mode = String(input.mode || "").trim().toLowerCase();
 const nowMs = deps.nowDate ? deps.nowDate.getTime() : Date.now();
 const store = await loadReminders();
 const reminders = Array.isArray(store.reminders) ? store.reminders : [];

 if (mode === "list") {
  const showAll = input.all === true;
  const includeExpired = input.includeExpired === true;
  const items = reminders.filter((r) => reminderMatchesScope(r, ctx, showAll) && (includeExpired || !isReminderExpired(r, nowMs)));
  if (!items.length) return "No matching sky reminders found.";
  const lines = [`SKY REMINDERS (${items.length}):`];
  for (const r of items.slice(0, 25)) {
   const trig = r.triggerType === "visible_count" ? `${r.minCount || 3}+ ${r.category || "any"}` : r.triggerType;
   const locName = r.locationSpec?.snapshot?.name || r.location?.name || "Default";
   const nextTxt = r.nextEventIso ? fmtDateShort(new Date(r.nextEventIso)) : "none";
   const status = isReminderExpired(r, nowMs) ? "expired" : (r.lastStatus || r.status || "active");
   lines.push(`- [${r.id}] ${r.title || r.targetQuery || r.eventQuery || trig} | ${trig} | ${locName} | next: ${nextTxt} | ${r.delivery || "soon"} | ${status}`);
  }
  return lines.join("\n").slice(0, 3900);
 }

 if (mode === "cancel") {
  const idRaw = String(input.id || "").trim();
  const qRaw = String(input.target || input.event || input.query || "").trim();
  if (!idRaw && !qRaw) return "Provide a reminder `id` or target/title substring to cancel.";
  const showAll = input.all === true;
  const normQ = normalizeSearchText(qRaw);
  let removed = null;
  let finalList = reminders;
  await enqueueWrite(REMINDERS_PATH, (prev) => {
   const list = Array.isArray(prev?.reminders) ? prev.reminders.slice() : [];
   let idx = idRaw ? list.findIndex((r) => r.id === idRaw && reminderMatchesScope(r, ctx, showAll)) : -1;
   if (idx < 0 && normQ) {
    idx = list.findIndex((r) => {
     if (!reminderMatchesScope(r, ctx, showAll)) return false;
     const hay = [r.title, r.targetQuery, r.eventQuery, ...(r.targets || []).map((t) => t.name || t.query)].filter(Boolean).map(normalizeSearchText);
     return hay.some((h) => h.includes(normQ));
    });
   }
   if (idx < 0) return undefined;
   [removed] = list.splice(idx, 1);
   finalList = list;
   return { version: 1, updatedAtMs: Date.now(), reminders: list };
  });
  if (!removed) return `No matching reminder found for "${idRaw || qRaw}".`;
  const wakeRefMs = deps.nowDate ? deps.nowDate.getTime() : Date.now();
  const nextIso = await computeMergedWakeIso(finalList, wakeRefMs);
  return { text: `Cancelled reminder [${removed.id}] "${removed.title || removed.targetQuery || removed.eventQuery || removed.triggerType}".`, nextIso };
 }

 if (mode !== "create") {
  throw new Error(`Invalid manage_reminders mode "${input.mode}". Use 'create', 'list', or 'cancel'.`);
 }
 if (reminders.length >= MAX_REMINDERS) {
  return `Reminder limit (${MAX_REMINDERS}) reached. Cancel an existing reminder first.`;
 }

 const settings = (await filesGetJson("state/settings.json")) || {};
 const needCities = Boolean(input.location && String(input.location).trim().toLowerCase() !== "default");
 const catalogs = await loadAllCatalogs({
  includeAmateurStars: true,
  includeAmateurDso: true,
  includeCities: needCities,
  autoDownload: deps.autoDownload !== false,
  settings,
  fetchFn: deps.fetchFn || fetch
 });
 const dynamicEvents = await getCachedEvents();
 if (dynamicEvents?.comets?.length) {
  catalogs.comets = dynamicEvents.comets.filter((c) => c?.orbit).map((c) => ({ kind: "event", eventType: "comet", name: c.name, designation: c.designation || c.name, orbit: c.orbit, mag: c.mag }));
 }
 const loc = resolveLocation(input, settings, catalogs.cities);
 const equipAllowed = new Set(["naked_eye", "amateur", "long_exposure"]);
 const equipmentMode = equipAllowed.has(input.equipment) ? input.equipment : (settings.equipmentMode || "naked_eye");
 const rawLocQ = normalizeSearchText(input.location || "");
 const presetMatch = rawLocQ && rawLocQ !== "default" ? (settings.presets || []).find((p) => p && normalizeSearchText(p.name).includes(rawLocQ)) : null;
 const locMode = rawLocQ === "default" ? "default" : presetMatch ? "preset" : (rawLocQ || (Number.isFinite(input.lat) && Number.isFinite(input.lon))) ? "custom" : "current";
 const locSnap = { name: loc.name, lat: loc.lat, lon: loc.lon, tz: loc.tz || null, bortle: loc.bortle, equipmentMode };
 const locationSpec = { mode: locMode, ...(presetMatch ? { presetName: presetMatch.name } : {}), snapshot: locSnap };

 const triggerType = input.triggerType || (input.event ? "event_before" : (input.category || Number.isFinite(input.minCount)) ? "visible_count" : "object_best_vis");
 const rawTargetParts = String(input.target || "").split(",").map((s) => s.trim()).filter(Boolean);
 const targets = [];
 if (triggerType === "object_best_vis") {
  for (const part of rawTargetParts.slice(0, 6)) {
   const hit = searchCelestialObjects(part, catalogs, new Date(nowMs), 1, { lat: loc.lat, lon: loc.lon })[0];
   targets.push(hit ? { query: part, name: hit.name || hit.messier || hit.id || part, kind: hit.kind || null, id: hit.id || hit.messier || hit.hip || null, ra: Number.isFinite(hit.ra) ? hit.ra : null, dec: Number.isFinite(hit.dec) ? hit.dec : null, mag: Number.isFinite(hit.mag) ? hit.mag : null, eventType: hit.eventType || null, orbit: hit.orbit || null } : { query: part, name: part });
  }
 }
 const eventQ = String(input.event || (triggerType.startsWith("event_") ? input.target || "" : "")).trim();
 const rawRec = String(input.recurrence || "once").toLowerCase();
 const recurrence = rawRec === "always" || rawRec === "forever" ? "forever" : (["once", "count", "until_date"].includes(rawRec) ? rawRec : "once");
 const isGroup = Boolean(ctx?.groupId);
 const reqDeliv = ["soon", "now", "memory"].includes(input.delivery) ? input.delivery : "soon";
 const downgraded = (isGroup || !ctx?.kinId) && reqDeliv === "now";
 const delivery = downgraded ? "soon" : reqDeliv;
 const useLightSettings = input.useLightSettings !== false;
 const category = ["any", "planets", "dsos", "events"].includes(input.category) ? input.category : "any";
 const minCount = Math.max(1, Math.min(50, Math.round(Number(input.minCount) || 3)));
 const leadMinutes = Math.max(5, Math.min(1440, Math.round(Number(input.leadMinutes) || 30)));

 const rem = {
  id: `rem_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
  enabled: true,
  status: "active",
  expiredAtMs: null,
  createdAtMs: nowMs,
  kinId: ctx?.kinId || null,
  title: triggerType === "visible_count" ? `${minCount}+ ${category}` : triggerType === "object_best_vis" ? targets.map((t) => t.name).join(", ").slice(0, 80) : eventQ,
  triggerType,
  targets: triggerType === "object_best_vis" ? targets : [],
  matchMode: "all",
  matchMinCount: Math.max(1, targets.length),
  targetQuery: targets[0]?.query || eventQ,
  eventQuery: eventQ,
  minCount,
  category,
  leadMinutes,
  useLightSettings,
  equipmentMode,
  locationSpec,
  location: { ...locSnap },
  bortle: loc.bortle,
  skyRegion: { enabled: false, mode: "custom", minAz: 0, maxAz: 360, minAlt: 0, maxAlt: 90 },
  recurrence,
  remainingCount: recurrence === "count" ? Math.max(1, Math.round(Number(input.remainingCount) || 5)) : null,
  untilIso: recurrence === "until_date" ? String(input.untilIso || "").trim() || null : null,
  delivery,
  destination: isGroup ? { type: "group", groupId: ctx.groupId } : { type: "main" },
  nextWakeIso: null
 };

 const feas = checkReminderFeasibility(rem, { loc: locSnap, bortle: loc.bortle, equipmentMode, cats: catalogs, dynamicEvents, nowMs });
 if (!feas.ok) {
  return `Cannot create reminder: ${feas.hardErrors.join(" ")}`;
 }

 let weatherPayload = null;
 if (useLightSettings) {
  try { weatherPayload = await fetchAndCacheWeather(loc.lat, loc.lon, { forceRefresh: false, fetchFn: deps.fetchFn || fetch }); } catch { weatherPayload = null; }
 }
 const win = computeNextReminderWindow(rem, { nowMs, settings, cats: catalogs, dynamicEvents, weatherPayload });
 if (win) Object.assign(rem, win);
 else Object.assign(rem, { nextWakeIso: null, nextEventIso: null, nextEventEndIso: null, detail: null, lastStatus: formatNoWindowStatus(rem, nowMs + 60000) });

 let capExceeded = false;
 let finalList = reminders;
 await enqueueWrite(REMINDERS_PATH, (prev) => {
  const list = Array.isArray(prev?.reminders) ? prev.reminders.slice() : [];
  if (list.length >= MAX_REMINDERS) {
   capExceeded = true;
   return undefined;
  }
  list.unshift(rem);
  finalList = list;
  return { version: 1, updatedAtMs: Date.now(), reminders: list };
 });
 if (capExceeded) {
  return `Reminder limit (${MAX_REMINDERS}) reached. Cancel an existing reminder first.`;
 }
 const wakeRefMs = deps.nowDate ? deps.nowDate.getTime() : Date.now();
 const nextIso = await computeMergedWakeIso(finalList, wakeRefMs);
 const parts = [
  `Created reminder [${rem.id}] "${rem.title}" (${loc.name}, ${delivery}${downgraded ? " — downgraded from 'now' for group/unscoped chat" : ""}).`,
  rem.nextEventIso ? `Next window: ${fmtDateShort(new Date(rem.nextEventIso))}${rem.detail ? ` (${rem.detail})` : ""}.` : `Status: ${rem.lastStatus}.`
 ];
 if (feas.softWarnings.length) parts.push(`Note: ${feas.softWarnings.join(" ")}`);
 return { text: parts.join(" ").slice(0, 3900), nextIso };
}

/**
 * List or mutate Stargazer's persistent observing log (`observed`, `favorites`, `pinned`).
 * Uses safe reads and atomic `enqueueWrite` mutations to prevent read-modify-write data loss.
 * @param {object} [input] Action input (`mode`, `query`, `filter`).
 * @param {object} [deps] Optional test/dependency overrides (`nowDate`, `fetchFn`, `autoDownload`).
 * @param {object} [ctx] Trigger context (`{ kinId, groupId }`).
 * @returns {Promise<string>} Concise observing log response.
 */
export async function handleObservingLog(input = {}, deps = {}, ctx = {}) {
 const mode = String(input.mode || "").trim().toLowerCase();
 const settings = (await filesGetJson("state/settings.json")) || {};
 const maxPinned = Math.max(1, Math.min(50, Math.round(Number(settings.maxPinnedObjects) || 10)));
 const normalizeLogDoc = (rawDoc) => ({
  favorites: Array.isArray(rawDoc?.favorites) ? rawDoc.favorites.slice() : [],
  observed: Array.isArray(rawDoc?.observed) ? rawDoc.observed.slice() : [],
  pinned: Array.isArray(rawDoc?.pinned) ? rawDoc.pinned.slice() : (Array.isArray(rawDoc?.pinnedObjects) ? rawDoc.pinnedObjects.slice() : [])
 });

 if (mode === "list") {
  const rd = await filesGetJsonSafe("state/observing_log.json");
  if (!rd.ok) throw new Error(`Failed to read state/observing_log.json: ${rd.stderr || rd.code}`);
  const log = normalizeLogDoc(rd.data);
  const filter = String(input.filter || "all").toLowerCase();
  const qNorm = normalizeSearchText(input.query || "");
  const match = (e) => !qNorm || normalizeSearchText(e.name || "").includes(qNorm) || normalizeSearchText(e.key || "").includes(qNorm);
  const sections = [];
  if (filter === "all" || filter === "observed") {
   const arr = log.observed.filter(match);
   sections.push(`Observed (${arr.length}): ${arr.length ? arr.slice(0, 25).map((x) => `${x.name}${x.date ? ` (${String(x.date).slice(0, 10)})` : ""}`).join(", ") : "none"}`);
  }
  if (filter === "all" || filter === "favorites") {
   const arr = log.favorites.filter(match);
   sections.push(`Favorites (${arr.length}): ${arr.length ? arr.slice(0, 25).map((x) => x.name).join(", ") : "none"}`);
  }
  if (filter === "all" || filter === "pinned") {
   const arr = log.pinned.filter(match);
   sections.push(`Pinned (${arr.length}/${maxPinned}): ${arr.length ? arr.slice(0, 25).map((x) => x.name).join(", ") : "none"}`);
  }
  return sections.join("\n").slice(0, 3900);
 }

 const query = String(input.query || "").trim();
 if (!query) throw new Error(`Missing required 'query' parameter for observing_log mode "${mode}".`);
 const qNorm = normalizeSearchText(query);

 if (mode === "remove_favorite" || mode === "unpin") {
  // Pre-resolve catalog fallback key if needed outside enqueueWrite so no slow I/O runs inside the lock
  let fallbackKey = "";
  const rdPreview = await filesGetJsonSafe("state/observing_log.json");
  if (!rdPreview.ok) throw new Error(`Failed to read state/observing_log.json: ${rdPreview.stderr || rdPreview.code}`);
  const previewArr = mode === "remove_favorite" ? normalizeLogDoc(rdPreview.data).favorites : normalizeLogDoc(rdPreview.data).pinned;
  const hasDirect = previewArr.some((x) => normalizeSearchText(x.name || "").includes(qNorm) || normalizeSearchText(x.key || "").includes(qNorm));
  if (!hasDirect) {
   const catalogs = await loadAllCatalogs({ includeAmateurStars: true, includeAmateurDso: true, includeCities: false, autoDownload: deps.autoDownload !== false, settings, fetchFn: deps.fetchFn || fetch });
   const hit = searchCelestialObjects(query, catalogs, deps.nowDate || new Date(), 1)[0];
   if (hit) fallbackKey = objectKeyForBackend(hit);
  }
  let reply = `"${query}" is not in ${mode === "remove_favorite" ? "Favorites" : "Pinned"}.`;
  await enqueueWrite("state/observing_log.json", (prev) => {
   const log = normalizeLogDoc(prev);
   const arr = mode === "remove_favorite" ? log.favorites : log.pinned;
   let idx = arr.findIndex((x) => normalizeSearchText(x.name || "") === qNorm || normalizeSearchText(x.key || "") === qNorm);
   if (idx < 0) idx = arr.findIndex((x) => normalizeSearchText(x.name || "").includes(qNorm) || normalizeSearchText(x.key || "").includes(qNorm));
   if (idx < 0 && fallbackKey) idx = arr.findIndex((x) => (x.key || objectKeyForBackend(x)) === fallbackKey);
   if (idx < 0) return undefined;
   const [rem] = arr.splice(idx, 1);
   reply = `${mode === "remove_favorite" ? "Removed from Favorites" : "Unpinned"}: ${rem.name || query}.`;
   return log;
  });
  return reply;
 }

 if (!["log_observed", "add_favorite", "pin"].includes(mode)) {
  throw new Error(`Invalid observing_log mode "${input.mode}".`);
 }

 const date = deps.nowDate || new Date();
 const catalogs = await loadAllCatalogs({ includeAmateurStars: true, includeAmateurDso: true, includeCities: false, autoDownload: deps.autoDownload !== false, settings, fetchFn: deps.fetchFn || fetch });
 const dynamicEvents = await getCachedEvents();
 if (dynamicEvents?.comets?.length) {
  catalogs.comets = dynamicEvents.comets.filter((c) => c?.orbit).map((c) => ({ kind: "event", eventType: "comet", name: c.name, designation: c.designation || c.name, orbit: c.orbit, mag: c.mag }));
 }
 const hit = searchCelestialObjects(query, catalogs, date, 1)[0];
 if (!hit) return `No celestial object found matching "${query}".`;
 const key = objectKeyForBackend(hit);
 const name = hit.name || hit.messier || hit.id || hit.bf || (hit.hip ? `HIP ${hit.hip}` : query);

 let reply = "";
 await enqueueWrite("state/observing_log.json", (prev) => {
  const log = normalizeLogDoc(prev);
  if (mode === "log_observed") {
   if (log.observed.some((x) => x.key === key)) { reply = `${name} is already logged as Observed.`; return undefined; }
   log.observed.push({ key, name, ra: hit.ra, dec: hit.dec, date: date.toISOString() });
   reply = `Logged as Observed: ${name} (${date.toISOString().slice(0, 10)}). Total observed: ${log.observed.length}.`;
   return log;
  }
  if (mode === "add_favorite") {
   if (log.favorites.some((x) => x.key === key)) { reply = `${name} is already in Favorites.`; return undefined; }
   log.favorites.push({ key, name, ra: hit.ra, dec: hit.dec });
   reply = `Added to Favorites: ${name}. Total favorites: ${log.favorites.length}.`;
   return log;
  }
  if (log.pinned.some((p) => (p.key || objectKeyForBackend(p)) === key)) { reply = `${name} is already pinned.`; return undefined; }
  if (log.pinned.length >= maxPinned) { reply = `Pinned limit (${maxPinned}) reached. Unpin an object before pinning ${name}.`; return undefined; }
  log.pinned.push({
   key, kind: hit.kind, id: hit.id, hip: hit.hip, hr: hit.hr, name,
   planetName: hit.planetName, eventType: hit.eventType, dateIso: hit.dateIso,
   ...(hit.orbit ? { orbit: hit.orbit } : {}), ra: hit.ra, dec: hit.dec
  });
  reply = `Pinned ${name} (${log.pinned.length}/${maxPinned}).`;
  return log;
 });
 return reply;
}

/* -------------------------------------------------------------------------- */
/* In-App Kin Chat History Retrieval (`app_chat_history`)                     */
/* -------------------------------------------------------------------------- */

/**
 * Format a single in-app message line with timestamp, speaker, text snippet, and compact UI actions tag.
 * @param {object} msg Stored chat message object.
 * @param {number} [maxTextLen] Maximum characters for message text.
 * @returns {string} Formatted single-line transcript entry.
 */
function formatAppChatLine(msg, maxTextLen = 450) {
 const ts = Number.isFinite(Number(msg?.ts)) ? fmtDateShort(new Date(Number(msg.ts))) : "—";
 const speaker = msg?.role === "user" ? "User" : "Kin";
 const body = String(msg?.text || "").replace(/\s+/g, " ").trim().slice(0, maxTextLen);
 const actTypes = Array.isArray(msg?.actions) ? msg.actions.map((a) => a?.type).filter(Boolean) : [];
 const actTag = actTypes.length ? ` [actions: ${actTypes.join(", ")}]` : "";
 return `[${ts}] ${speaker}: ${body}${actTag}`;
}

/**
 * Resolve a target thread metadata entry for a single Kin by ID, `"main"`, or title match.
 * @param {Array<object>} kinChats Kin's threads sorted by `lastMessageAtMs` descending.
 * @param {string} rawChat Optional raw `chat` parameter from action input.
 * @returns {object|null} Matching thread entry or null if no match.
 */
function resolveKinChatEntry(kinChats, rawChat) {
 const q = String(rawChat || "").trim();
 if (!q) return kinChats[0] || null;
 const low = q.toLowerCase();
 const norm = normalizeSearchText(q);
 const exactId = kinChats.find((c) => c.chatId === q || (low === "main" && c.chatId === "main"));
 if (exactId) return exactId;
 const exactTitle = kinChats.find((c) => normalizeSearchText(c.title || "") === norm);
 if (exactTitle) return exactTitle;
 return kinChats.find((c) => normalizeSearchText(c.title || "").includes(norm) || normalizeSearchText(c.chatId || "").includes(norm)) || null;
}

/**
 * Retrieve, paginate, or search a calling Kin's own in-app Stargazer chat messages (`mode: "list" | "read" | "search"`).
 * Strictly scoped to `ctx.kinId` (usable in both 1-on-1 and group chats) so one Kin cannot read another Kin's threads.
 * @param {object} [input] Action input (`mode`, `chat`, `query`, `limit`, `offset`).
 * @param {object} [deps] Optional dependency overrides.
 * @param {object} [ctx] Trigger context (`{ kinId, groupId }`).
 * @returns {Promise<string>} Formatted thread list, paginated transcript, or search matches (<= 3,900 chars).
 */
export async function handleAppChatHistory(input = {}, deps = {}, ctx = {}) {
 const kinId = typeof ctx?.kinId === "string" ? ctx.kinId.trim() : "";
 if (!kinId) {
  return "Cannot access Stargazer chat history without a calling Kin context.";
 }
 const mode = String(input.mode || "").trim().toLowerCase();
 if (!["list", "read", "search"].includes(mode)) {
  throw new Error(`Invalid app_chat_history mode "${input.mode}". Use 'list', 'read', or 'search'.`);
 }

 const index = await loadChatIndex();
 const kinChats = Object.values(index.chats || {})
  .filter((c) => c && c.kinId === kinId)
  .sort((a, b) => Number(b.lastMessageAtMs || 0) - Number(a.lastMessageAtMs || 0));

 if (!kinChats.length) {
  return "No in-app Stargazer chats found for this Kin.";
 }

 if (mode === "list") {
  const limit = Math.max(1, Math.min(30, Math.round(Number(input.limit) || 15)));
  const lines = [`STARGAZER CHATS (${kinChats.length}):`];
  for (const c of kinChats.slice(0, limit)) {
   const lastTxt = Number.isFinite(Number(c.lastMessageAtMs)) && c.lastMessageAtMs > 0 ? fmtDateShort(new Date(c.lastMessageAtMs)) : "never";
   const count = Number.isFinite(Number(c.messageCount)) ? c.messageCount : 0;
   lines.push(`- [${c.chatId}] ${c.title || c.chatId} (${c.kind || "subject"}, ${count} msg${count === 1 ? "" : "s"}, last ${lastTxt})`);
  }
  return lines.join("\n").slice(0, 3900);
 }

 if (mode === "read") {
  const entry = resolveKinChatEntry(kinChats, input.chat);
  if (!entry) {
   const avail = kinChats.slice(0, 6).map((c) => `${c.title || c.chatId} [${c.chatId}]`).join(", ");
   return `No Stargazer chat found matching "${input.chat}". Available chats: ${avail}.`;
  }
  const doc = await loadChatDoc(entry.kinId, entry.chatId, entry.filePath);
  const msgs = Array.isArray(doc?.messages) ? doc.messages : [];
  const summaryLine = doc?.summaryText ? `Summary: ${String(doc.summaryText).replace(/\s+/g, " ").trim().slice(0, 320)}` : "";
  if (!msgs.length) {
   return [`STARGAZER CHAT [${entry.chatId}] "${entry.title || entry.chatId}": No messages yet.`, ...(summaryLine ? [summaryLine] : [])].join("\n").slice(0, 3900);
  }

  const limit = Math.max(1, Math.min(40, Math.round(Number(input.limit) || 15)));
  const offset = Math.max(0, Math.round(Number(input.offset) || 0));
  const end = Math.max(0, msgs.length - offset);
  const start = Math.max(0, end - limit);
  if (start >= end) {
   return `No older messages in "${entry.title || entry.chatId}" at offset=${offset} (total ${msgs.length} messages).`;
  }

  const slice = msgs.slice(start, end);
  const headerLines = [
   `STARGAZER CHAT [${entry.chatId}] "${entry.title || entry.chatId}" (${start + 1}-${end} of ${msgs.length}):`,
   ...(summaryLine ? [summaryLine] : [])
  ];
  const msgLines = slice.map((m) => formatAppChatLine(m));
  const footerLines = start > 0
   ? [`Older messages available: call app_chat_history with mode="read", chat="${entry.chatId}", offset=${offset + slice.length}.`]
   : [];

  // Trim oldest lines in the selected slice first if total exceeds 3,900 chars, keeping header, newest messages, and footer intact
  while (msgLines.length > 1 && [...headerLines, ...msgLines, ...footerLines].join("\n").length > 3900) {
   msgLines.shift();
  }
  return [...headerLines, ...msgLines, ...footerLines].join("\n").slice(0, 3900);
 }

 // mode === "search"
 const query = String(input.query || "").trim();
 if (!query) {
  return "Provide a non-empty 'query' to search your Stargazer chats.";
 }
 const limit = Math.max(1, Math.min(30, Math.round(Number(input.limit) || 15)));
 const qNorm = normalizeSearchText(query);
 const hits = [];
 const candidates = kinChats.filter((c) => Number(c.messageCount ?? 1) > 0).slice(0, 25);
 for (const c of candidates) {
  if (hits.length >= limit) break;
  const doc = await loadChatDoc(c.kinId, c.chatId, c.filePath);
  const msgs = Array.isArray(doc?.messages) ? doc.messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
   const m = msgs[i];
   if (normalizeSearchText(m?.text || "").includes(qNorm)) {
    hits.push(`- [${c.chatId} | ${c.title || c.chatId}] ${formatAppChatLine(m, 240)}`);
    if (hits.length >= limit) break;
   }
  }
 }
 if (!hits.length) {
  return `No messages matching "${query}" found in your Stargazer chats.`;
 }
 const header = `CHAT SEARCH "${query}" (${hits.length} match${hits.length === 1 ? "" : "es"}):`;
 while (hits.length > 1 && [header, ...hits].join("\n").length > 3900) {
  hits.pop();
 }
 return [header, ...hits].join("\n").slice(0, 3900);
}
