/**
 * @file Kin action handlers (`sky_report`, `lookup_object`, `sky_events`) and flexible timezone/date parsing.
 */
import { filesGetJson, filesPut } from "./kin_cli.js";
import { loadAllCatalogs, resolveLocation, searchCelestialObjects } from "./catalog_loader.js";
import { getWeatherForDate, lookupTimezoneForCoords } from "./weather.js";
import { getCachedEvents } from "./events_updater.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { resolveIanaOffsetMinutes } from "../screen/events_engine.js";
import { getObjectAliases } from "../screen/search_utils.js";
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
 if (!d) return "—";
 return d.toISOString().slice(11, 16) + " UTC";
}
function fmtDateShort(d) {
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
export async function handleSkyReport(input = {}, deps = {}) {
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
 const lines = [
  `SKY REPORT — ${loc.name} (${loc.lat.toFixed(2)}°, ${loc.lon.toFixed(2)}°) at ${fmtDateShort(date)}`,
  ...(tzFallbackUtc ? ["Timezone Note: Location timezone unavailable — using UTC."] : []),
  `Conditions: ${skyState} | Bortle ${loc.bortle} (LP ${useLightPollution ? "ON" : "OFF"}) | Mode: ${modeLabel} | Est. Limiting Mag: ${lim.nelm}`,
  weatherLine,
  `Sun: Rise ${fmtUtcTime(sTimes.sunrise)} | Set ${fmtUtcTime(sTimes.sunset)} | Astro Dusk ${fmtUtcTime(sTimes.astroDusk)} | Astro Dawn ${fmtUtcTime(sTimes.astroDawn)}`,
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
export async function handleLookupObject(input = {}, deps = {}) {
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
  await filesPut("state/kin_highlight.json", {
   query: query.slice(0, 120),
   kind: obj.kind,
   id: obj.id || obj.hip || label,
   name: label,
   ra: obj.ra,
   dec: obj.dec,
   setAtMs: Date.now()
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
export async function handleSkyEvents(input = {}, deps = {}) {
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
