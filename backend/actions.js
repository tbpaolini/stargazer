/** @file Kin action handlers (`sky_report`, `lookup_object`, `sky_events`, `find_visibility_windows`, `manage_reminders`, `observing_log`, `app_chat_history`) and timezone/date parsing */
import { filesGetJson, filesGetJsonSafe, filesPut, enqueueWrite } from "./kin_cli.js";
import { loadAllCatalogs, resolveLocation, needsCityCatalogForLocation, searchCelestialObjects, attachDynamicComets } from "./catalog_loader.js";
import { getWeatherForDate, fetchAndCacheWeather, selectWeatherFromPayload, lookupTimezoneForCoords } from "./weather.js";
import { getCachedEvents } from "./events_updater.js";
import { REMINDERS_PATH, loadReminders, computeNextReminderWindow, getEarliestNextWakeIso, isReminderExpired, MAX_REMINDERS, formatNoWindowStatus } from "./reminders.js";
import { loadChatIndex, loadChatDoc } from "./chat_store.js";
import { pickEarliestWakeIso, computeUnifiedNextWakeIso } from "./orchestrator.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { resolveIanaOffsetMinutes, formatDateTimeInTz, formatUtcOffset } from "../screen/events_engine.js";
import { getObjectAliases, normalizeSearchText, findMatchingPreset } from "../screen/search_utils.js";
import { checkReminderFeasibility } from "../screen/reminder_feasibility.js";
import { resolveObjEqAt } from "../screen/visibility_engine.js";
import { findUpcomingWindows, buildVisibilityQueryFromInput } from "../screen/planner_engine.js";
import { normalizeTimeWindow, formatTimeWindowLabel, parseTimeMinutes, objectKey } from "../screen/shared_utils.js";
import {
 equatorialToHorizontal,
 sunPosition,
 sunTimes,
 topocentricMoonPosition,
 moonRiseTransitSet,
 planetPositions,
 riseTransitSet,
 extinctionMag,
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
/** Parse a timezone specifier into offset minutes, supporting `utc`, `user`, `location`, IANA names (e.g. `America/Sao_Paulo`), 3-letter codes and `UTC±HH:MM` offsets @param {str} tzStr Raw timezone str from action input or settings @param {obj|null} [settings] User settings obj @param {obj|null} [loc] Resolved location obj @param {obj|null} [weather] Weather payload containing fallback IANA timezone @param {Date} [refDate] Ref UTC instant for DST resolution @returns {{offsetMin:num,label:str,explicit:bool,fallbackToUtc:bool}} Parsed offset metadata */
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
/** Resolve a wall-clock UTC timestamp to an instant using 2-pass DST offset refinement @param {num} wallMs Wall-clock epoch ms interpreted in UTC @param {str} tzMode Target timezone specifier @param {obj|null} settings User settings @param {obj|null} loc Resolved location @param {obj|null} weather Weather payload @returns {{date:Date,tzLabel:str,tzFallbackUtc:bool}} Resolved instant and label */
function resolveWallClockUtc(wallMs, tzMode, settings, loc, weather) {
 const pass1 = parseTimezoneOffsetMinutes(tzMode, settings, loc, weather, new Date(wallMs));
 const pass2 = parseTimezoneOffsetMinutes(tzMode, settings, loc, weather, new Date(wallMs - pass1.offsetMin * 60000));
 return {
	date: new Date(wallMs - pass2.offsetMin * 60000),
	tzLabel: pass2.label,
	tzFallbackUtc: Boolean(pass2.fallbackToUtc)
 };
}
/** Assert Valid Calendar Date @param {*} yr @param {*} mo @param {*} dy @param {*} hr @param {*} mn @param {*} sc @returns {*} */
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
/** Parse date/time params from a Kin action input into a UTC `Date` and timezone metadata @param {obj} [input] Action input payload (`datetime`, `year`/`month`/`day`/`hour`/`minute`, `timezone`) @param {obj|null} [settings] Saved settings @param {obj|null} [loc] Resolved location @param {Date} [nowDate] Fallback cur instant @param {obj|null} [weather] weather payload @returns {{date:Date,tzLabel:str,tzFallbackUtc:bool}} Resolved Time */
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
/** Fmt Utc Time @param {*} d @returns {*} */
function fmtUtcTime(d) {
 if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "—";
 return d.toISOString().slice(11, 16) + " UTC";
}
/** Fmt Date Short @param {*} d @returns {*} */
function fmtDateShort(d) {
 if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "—";
 return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}
/** Load Context @param {*} input @param {*} deps @param {*} opts @returns {Promise<*>} */
async function loadContext(input, deps = {}, opts = {}) {
 const settings = (await filesGetJson("state/settings.json")) || {};
 const needCities = opts.includeCities !== undefined
	? opts.includeCities
	: needsCityCatalogForLocation(input);
 const catalogs = await loadAllCatalogs({
	includeAmateurStars: opts.includeAmateurStars !== undefined ? opts.includeAmateurStars : true,
	includeAmateurDso: opts.includeAmateurDso !== undefined ? opts.includeAmateurDso : true,
	includeCities: needCities,
	includeTrivia: Boolean(opts.includeTrivia),
	autoDownload: deps.autoDownload !== false,
	settings,
	fetchFn: deps.fetchFn || fetch
 });
 const loc = resolveLocation(input, settings, catalogs.cities, { defaultTo: "default" });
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
 attachDynamicComets(catalogs, dynamicEvents, date);
 return { settings, catalogs, dynamicEvents, date, tzLabel, tzFallbackUtc, loc, equipmentMode, useLightPollution, useDaylight, useWeather, weather };
}
/** Compute Sky Conditions @param {*} date @param {*} loc @param {*} equipmentMode @param {*} useLightPollution @param {*} useDaylight @param {*} weather @returns {*} */
function computeSkyConditions(date, loc, equipmentMode, useLightPollution, useDaylight, weather) {
 const sun = sunPosition(date), sunH = equatorialToHorizontal(sun.ra, sun.dec, loc.lat, loc.lon, date, true, { ofDate: true });
 const moon = topocentricMoonPosition(date, loc.lat, loc.lon), moonH = equatorialToHorizontal(moon.ra, moon.dec, loc.lat, loc.lon, date, true, { ofDate: true });
 const lim = effectiveLimitingMag({ bortle: loc.bortle, sunAlt: sunH.alt, moonAlt: moonH.alt, moonIllum: moon.illumination, cloudCoverPct: weather?.cloudCoverPct ?? 0, equipmentMode, useLightPollution, useDaylight, useWeather: Boolean(weather) });
 return { sun, sunH, moon, moonH, lim };
}
/** Build a condensed sky report for the requested location, date/time and optics tier @param {obj} [input] Action input payload @param {obj} [deps] test/dependency overrides @param {obj} [ctx] Trigger context (`{ kinId,groupId }`) @returns {Promise<str>} Formatted sky report */
export async function handleSkyReport(input = {}, deps = {}, ctx = {}) {
 const { catalogs, date, tzFallbackUtc, loc, equipmentMode, useLightPollution, useDaylight, useWeather, weather } =
	await loadContext(input, deps, { includeAmateurStars: false, includeAmateurDso: true, needWeather: true });
 const { sunH, moon, moonH, lim } = computeSkyConditions(date, loc, equipmentMode, useLightPollution, useDaylight, weather);
 const sTimes = sunTimes(date, loc.lat, loc.lon), moonRts = moonRiseTransitSet(date, loc.lat, loc.lon);
 const cloudsBlocking = Boolean(weather) && weather.cloudCoverPct > 85;
 const planets = cloudsBlocking ? [] : planetPositions(date).map((p) => ({ ...p, ...equatorialToHorizontal(p.ra, p.dec, loc.lat, loc.lon, date) })).filter((p) => p.alt > 2 && p.mag + extinctionMag(p.alt) * 0.5 <= lim.nelm + 0.4).sort((a, b) => a.mag - b.mag);
 const stars = cloudsBlocking ? [] : catalogs.stars.filter((s) => s.mag <= Math.min(lim.nelm, 4.0)).map((s) => ({ ...s, ...equatorialToHorizontal(s.ra, s.dec, loc.lat, loc.lon, date) })).filter((s) => s.alt > 8).sort((a, b) => a.mag - b.mag).slice(0, 10);
 const dsos = cloudsBlocking ? [] : catalogs.dsos.filter((d) => (d.mag ?? 9) <= lim.nelm + 0.3).map((d) => ({ ...d, ...equatorialToHorizontal(d.ra, d.dec, loc.lat, loc.lon, date) })).filter((d) => d.alt > 12).sort((a, b) => (a.mag ?? 9) - (b.mag ?? 9)).slice(0, 8);
 const consts = cloudsBlocking ? [] : catalogs.constellations.map((c) => ({ ...c, ...equatorialToHorizontal(c.ra, c.dec, loc.lat, loc.lon, date) })).filter((c) => c.alt > 20).sort((a, b) => b.alt - a.alt).slice(0, 8);
 const skyState = sunH.alt >= 0 ? `Daylight (Sun ${sunH.alt.toFixed(1)}° ${sunH.compass})` : sunH.alt >= -6 ? `Civil Twilight (Sun ${sunH.alt.toFixed(1)}°)` : sunH.alt >= -12 ? `Nautical Twilight (Sun ${sunH.alt.toFixed(1)}°)` : sunH.alt >= -18 ? `Astronomical Twilight (Sun ${sunH.alt.toFixed(1)}°)` : "Astronomical Darkness";
 const weatherLine = weather ? `${weather.isForecast ? "Forecast" : "Weather"} (${weather.rating}): ${weather.cloudCoverPct}% cloud cover, ${weather.visibilityKm} km visibility, ${weather.tempC}°C${weather.forecastTimeIso ? ` @ ${weather.forecastTimeIso} UTC` : ""}` : useWeather ? "Weather/Forecast: Outside 16-day forecast range (clear-sky model applied)" : "Weather: Simulated Clear Sky (live weather off)";
 const modeLabel = equipmentMode === "long_exposure" ? "Long Exposure" : equipmentMode === "amateur" ? "Amateur Optics" : "Naked Eye";
 const sunLine = sTimes.polarDay ? "Sun: Polar Day (Midnight Sun — stays above horizon)" : sTimes.polarNight ? `Sun: Polar Night (stays below horizon) | Astro Dusk ${fmtUtcTime(sTimes.astroDusk)} | Astro Dawn ${fmtUtcTime(sTimes.astroDawn)}` : `Sun: Rise ${fmtUtcTime(sTimes.sunrise)} | Set ${fmtUtcTime(sTimes.sunset)} | Astro Dusk ${fmtUtcTime(sTimes.astroDusk)} | Astro Dawn ${fmtUtcTime(sTimes.astroDawn)}`;
 const lines = [
	`SKY REPORT — ${loc.name} (${loc.lat.toFixed(2)}°, ${loc.lon.toFixed(2)}°) at ${fmtDateShort(date)}`,
	...(loc.fallbackNote ? [`Location Note: ${loc.fallbackNote}`] : []),
	...(tzFallbackUtc ? ["Timezone Note: Location timezone unavailable — using UTC."] : []),
	`Conditions: ${skyState} | Bortle ${loc.bortle} (LP ${useLightPollution ? "ON" : "OFF"}) | Mode: ${modeLabel} | Est. Limiting Mag: ${lim.nelm}`,
	weatherLine, sunLine,
	`Moon: ${moon.phaseName} (${Math.round(moon.illumination * 100)}% lit) — ${moonH.alt > 0 ? `Up at Alt ${moonH.alt.toFixed(1)}° ${moonH.compass}` : `Below horizon (Alt ${moonH.alt.toFixed(1)}°)`} | Rise ${fmtUtcTime(moonRts.rise)} / Set ${fmtUtcTime(moonRts.set)}`
 ];
 if (cloudsBlocking) lines.push("Sky Obscured: Overcast cloud cover (>85%) prevents viewing celestial targets.");
 lines.push(planets.length ? `Visible Planets: ${planets.map((p) => `${p.name} (mag ${p.mag}, Alt ${p.alt.toFixed(0)}° ${p.compass})`).join("; ")}` : "Visible Planets: None currently above horizon/visibility filter.");
 if (stars.length) lines.push(`Brightest Visible Stars: ${stars.map((s) => `${s.name || s.bf || `HIP ${s.hip}`} (${s.con}, mag ${s.mag}, Alt ${s.alt.toFixed(0)}° ${s.compass})`).join("; ")}`);
 if (consts.length && sunH.alt < -6 && !cloudsBlocking) lines.push(`Prominent Constellations: ${consts.map((c) => `${c.name} (${c.alt.toFixed(0)}° ${c.compass})`).join(", ")}`);
 if (dsos.length && sunH.alt < -6 && !cloudsBlocking) lines.push(`Top Deep-Sky Targets: ${dsos.map((d) => `${d.messier || d.id}${d.name ? " " + d.name : ""} (${d.type}, mag ${d.mag ?? "?"}, ${d.alt.toFixed(0)}° ${d.compass})`).join("; ")}`);
 return lines.join("\n").slice(0, 3900);
}
/** Look up a celestial obj by name, alias or catalog code, optionally staging a screen highlight @param {obj} [input] Action input payload @param {obj} [deps] test/dependency overrides @param {obj} [ctx] Trigger context (`{ kinId,groupId }`) @returns {Promise<str>} Formatted obj details */
export async function handleLookupObject(input = {}, deps = {}, ctx = {}) {
 const query = String(input.query || "").trim();
 if (!query) throw new Error("Missing required 'query' parameter.");
 const { catalogs, date, tzFallbackUtc, loc, equipmentMode, useLightPollution, useDaylight, weather } = await loadContext(input, deps, { includeTrivia: true });
 const { sunH, lim } = computeSkyConditions(date, loc, equipmentMode, useLightPollution, useDaylight, weather);
 const matches = searchCelestialObjects(query, catalogs, date, 3, { lat: loc.lat, lon: loc.lon, lim });
 if (!matches.length) return `No celestial object found matching "${query}" in Stargazer's offline catalogs${catalogs.amateurLoaded ? " (including Amateur Pack)" : ""}.`;
 const obj = matches[0], isOfDate = obj.kind === "sun" || obj.kind === "moon";
 const horiz = equatorialToHorizontal(obj.ra, obj.dec, loc.lat, loc.lon, date, true, { ofDate: isOfDate });
 const rts = obj.kind === "sun"
	? (() => { const st = sunTimes(date, loc.lat, loc.lon); return { rise: st.sunrise, transit: st.solarNoon, set: st.sunset, circumpolar: st.polarDay, neverRises: st.polarNight }; })()
	: obj.kind === "moon" ? moonRiseTransitSet(date, loc.lat, loc.lon) : riseTransitSet(obj.ra, obj.dec, loc.lat, loc.lon, date, -0.5667);
 const objMag = Number.isFinite(obj.mag) ? obj.mag : 4.5;
 let verdict = "Visible";
 if (obj.kind !== "sun" && weather?.cloudCoverPct > 85) verdict = `Obscured by overcast clouds (${weather.cloudCoverPct}%)`;
 else if (horiz.alt <= 0) verdict = `Below horizon (Alt ${horiz.alt.toFixed(1)}°)`;
 else if (!["sun", "moon", "constellation"].includes(obj.kind) && objMag > lim.nelm) verdict = sunH.alt > -6 ? "Washed out by daylight/twilight" : `Too faint for current limit (mag ${objMag.toFixed(2)} > NELM ${lim.nelm})`;
 const label = obj.name || obj.messier || obj.id || obj.bf || `HIP ${obj.hip}`;
 const codes = [obj.messier, obj.id && obj.id !== obj.messier ? obj.id : "", obj.hip ? `HIP ${obj.hip}` : "", obj.hr ? `HR ${obj.hr}` : "", obj.bf].filter(Boolean).join(" / ");
 const aliases = getObjectAliases(obj, { includeCodes: false }).slice(0, 6);
 const simbadIdent = obj.messier || (obj.hip ? `HIP ${obj.hip}` : label);
 const lines = [
	`OBJECT: ${label}${codes ? ` [${codes}]` : ""} — ${obj.type || (obj.kind === "star" ? "Star" : obj.kind)}`,
	...(aliases.length ? [`Also known as: ${aliases.join(", ")}`] : []),
	`Location & Time: ${loc.name} @ ${fmtDateShort(date)}`,
	...(loc.fallbackNote ? [`Location Note: ${loc.fallbackNote}`] : []),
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
 const trE = catalogs.trivia[label] || catalogs.trivia[obj.messier] || catalogs.trivia[obj.id] || (obj.kind === "constellation" ? { t: obj.lore } : null);
 const trTxt = trE?.k || trE?.t;
 if (trTxt) lines.push(`Trivia: ${trTxt}`);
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
/** Report upcoming celestial events or the best observing window for a specific target.
 * Legacy `target` calls are routed through the Mercury-aware visibility engine while preserving
 * the `"BEST OBSERVING WINDOW"` phrasing for backward compatibility.
 * @param {object} [input] Action input payload
 * @param {object} [deps] test/dependency overrides
 * @param {object} [ctx] Trigger context (`{ kinId, groupId }`)
 * @returns {Promise<string>} Formatted events summary
 */
export async function handleSkyEvents(input = {}, deps = {}, ctx = {}) {
 const hasTarget = Boolean(input.target && String(input.target).trim());
 const { settings, catalogs, dynamicEvents: dynamic, date, tzFallbackUtc, loc, equipmentMode } = await loadContext(input, deps, { includeAmateurStars: hasTarget, includeAmateurDso: hasTarget, needWeather: false });
 const days = Math.max(1, Math.min(180, Number(input.days) || 30));
 if (hasTarget) {
	const searchFn = (q, c, d, l) => searchCelestialObjects(q, c, d, 1, { lat: l.lat, lon: l.lon })[0] || null;
	const hit = searchFn(input.target, catalogs, date, loc);
	if (!hit) return `Could not find target "${input.target}" to compute its best observing window.`;
	const query = buildVisibilityQueryFromInput(
	 { triggerType: "object_best_vis", target: input.target, useLightSettings: true, scanDays: days, maxWindows: 1 },
	 { settings, catalogs, loc, equipmentMode, nowMs: date.getTime(), searchObjectsFn: searchFn }
	);
	const scan = findUpcomingWindows(query, {
	 maxWindows: 1,
	 scanDays: days,
	 nowMs: date.getTime() - 60000,
	 settings,
	 cats: catalogs,
	 dynamicEvents: dynamic,
	 weatherPayload: null,
	 selectWeatherFn: selectWeatherFromPayload,
	 searchObjectsFn: searchFn
	});
	const label = hit.name || hit.messier || hit.id || input.target;
	if (!scan.windows.length) {
	 return `${label} has no observable window from ${loc.name} within the next ${days} days under Bortle ${loc.bortle} (${equipmentMode}).${loc.fallbackNote ? ` Location Note: ${loc.fallbackNote}` : ""}`;
	}
	const w = scan.windows[0];
	const peakDt = new Date(w.peakMs ?? w.startMs);
	const tgt = w.matchedTargets?.[0];
	const altTxt = tgt && Number.isFinite(tgt.alt) ? `${tgt.alt.toFixed(1)}° ${tgt.compass || ""}`.trim() : "";
	return `BEST OBSERVING WINDOW for ${label} from ${loc.name}: ${fmtDateShort(peakDt)}${altTxt ? ` — Altitude ${altTxt}` : ""} (${Number(w.durationHours || 1).toFixed(1)}h window; ${w.detail}).${loc.fallbackNote ? ` Location Note: ${loc.fallbackNote}` : ""}`;
 }
 const ev = upcomingEvents(date, days, loc.lat, loc.lon), startMs = date.getTime(), endMs = startMs + days * 86400000;
 const lines = [`UPCOMING SKY EVENTS — ${loc.name} (Next ${days} days from ${date.toISOString().slice(0, 10)})`, ...(loc.fallbackNote ? [`Location Note: ${loc.fallbackNote}`] : []), ...(tzFallbackUtc ? ["Timezone Note: Location timezone unavailable — using UTC."] : [])];
 if (ev.moonPhases.length) lines.push(`Moon Phases: ${ev.moonPhases.map((m) => `${m.name} (${m.date.toISOString().slice(0, 16).replace("T", " ")} UTC)`).join(" | ")}`);
 lines.push(ev.showers.length ? `Meteor Showers: ${ev.showers.map((s) => `${s.name} peak ${s.date.toISOString().slice(0, 10)} (ZHR ~${s.zhr}, radiant ${s.radiantAltAtPeak}°, Moon ${s.moonIllumPct}%)`).join("; ")}` : "Meteor Showers: No major peaks in this window.");
 const usnoEclipses = (dynamic?.eclipses || []).filter((e) => { const t = Date.parse(e.dateIso); return Number.isFinite(t) && t >= startMs && t <= endMs; });
 const seenEcDays = new Set(usnoEclipses.map((e) => `${e.kind || "solar_eclipse"}:${String(e.dateIso).slice(0, 10)}`));
 const mergedEclipses = usnoEclipses.map((e) => `${e.name} (${e.dateIso.slice(0, 10)})`);
 for (const ec of ev.eclipses || []) {
	const dayKey = `${ec.kind}:${ec.date.toISOString().slice(0, 10)}`;
	if (!seenEcDays.has(dayKey)) { seenEcDays.add(dayKey); mergedEclipses.push(`${ec.name} (${ec.date.toISOString().slice(0, 10)})`); }
 }
 if (mergedEclipses.length) lines.push(`Eclipses: ${mergedEclipses.join("; ")}`);
 const brightComets = (dynamic?.comets || []).slice(0, 5);
 if (brightComets.length) lines.push(`Active Bright Comets (COBS): ${brightComets.map((c) => `${c.name} (mag ${c.mag})`).join("; ")}`);
 if (ev.seasons.length) lines.push(`Seasonal Events: ${ev.seasons.map((s) => `${s.name} (${s.date.toISOString().slice(0, 10)})`).join(", ")}`);
 const topPlanets = ev.planets.filter((p) => p.elongationDeg >= 15).sort((a, b) => a.mag - b.mag).slice(0, 5);
 lines.push(`Planetary Highlights Now: ${topPlanets.map((p) => `${p.name} (mag ${p.mag}, ${p.note}, Alt ${p.alt}° ${p.compass})`).join("; ")}`);
 return lines.join("\n").slice(0, 3900);
}
/**
 * Format a visibility window timestamp range in the resolved timezone offset (with UTC fallback).
 * Strictly English output for Kin chat actions (`find_visibility_windows`).
 * @param {object} win Window object returned by `findUpcomingWindows()`
 * @param {number} offsetMin Offset east of UTC in minutes
 * @param {string} tzLabel Compact timezone label (e.g., `"UTC-03:00"` or `"UTC"`)
 * @returns {string} Single-line local window time range with peak time
 */
function formatEnglishWindowRange(win, offsetMin, tzLabel) {
 const sDt = new Date(win.startMs), pDt = new Date(win.peakMs ?? win.startMs), eDt = new Date(win.endMs);
 const sDate = formatDateTimeInTz(sDt, offsetMin, { includeDate: true, includeTime: false, includeYear: true });
 const eDate = formatDateTimeInTz(eDt, offsetMin, { includeDate: true, includeTime: false, includeYear: true });
 const startStr = formatDateTimeInTz(sDt, offsetMin, { includeDate: true, includeTime: true, includeYear: true });
 const endStr = formatDateTimeInTz(eDt, offsetMin, { includeDate: sDate !== eDate, includeTime: true, includeYear: sDate !== eDate });
 const peakNote = win.peakMs && Math.abs(win.peakMs - win.startMs) > 60000
	? `, peak ${formatDateTimeInTz(pDt, offsetMin, { includeDate: false, includeTime: true })}`
	: "";
 return `${startStr} – ${endStr} ${tzLabel}${peakNote}`;
}
/**
 * Find upcoming observing windows for targets, celestial events, or visible-object counts.
 * Reuses `checkReminderFeasibility`, Open-Meteo cached weather (`fetchAndCacheWeather`), and
 * `findUpcomingWindows` with full Visibility Planner parity. Always returns strictly English
 * plain text under 3,900 characters, placing the top window dates and times first.
 * @param {object} [input] Action input payload matching `kin.json` `find_visibility_windows`
 * @param {object} [deps] Optional test/dependency overrides (`nowDate`, `fetchFn`, `autoDownload`)
 * @param {object} [ctx] Trigger context (`{ kinId, groupId }`)
 * @returns {Promise<string>} Formatted English plain-text window report (<= 3,900 chars)
 */
export async function handleFindVisibilityWindows(input = {}, deps = {}, ctx = {}) {
 const { settings, catalogs, dynamicEvents, date, loc, equipmentMode } = await loadContext(input, deps, {
	includeAmateurStars: true,
	includeAmateurDso: true,
	needWeather: false
 });
 if (!loc.tz) {
	try {
	 const resolvedTz = await lookupTimezoneForCoords(loc.lat, loc.lon, { fetchFn: deps.fetchFn || fetch });
	 if (resolvedTz) loc.tz = resolvedTz;
	} catch {}
 }
 const startMs = date.getTime();
 const searchFn = (q, c, d, l) => searchCelestialObjects(q, c, d, 1, { lat: l.lat, lon: l.lon })[0] || null;
 const query = buildVisibilityQueryFromInput(input, { settings, catalogs, loc, equipmentMode, nowMs: startMs, searchObjectsFn: searchFn });
 const locSnap = query.locationSpec.snapshot;
 const tzMode = input.timezone || (loc.tz ? "location" : (settings?.userTzOffsetMin !== undefined ? "user" : "utc"));
 const tzInfo = (() => {
	try { return parseTimezoneOffsetMinutes(tzMode, settings, loc, null, date); }
	catch { return { offsetMin: 0, label: "UTC" }; }
 })();
 const feas = checkReminderFeasibility(query, {
	loc: locSnap,
	bortle: query.bortle,
	equipmentMode: query.equipmentMode,
	cats: catalogs,
	dynamicEvents,
	nowMs: startMs
 });
 if (!feas.ok) {
	const lines = [
	 `NO OBSERVABLE WINDOWS for ${query.title} — ${loc.name}:`,
	 ...(loc.fallbackNote ? [`Location Note: ${loc.fallbackNote}`] : []),
	 ...feas.hardErrors.map((e) => `- ${e}`),
	 ...feas.softWarnings.map((w) => `Note: ${w}`)
	];
	return lines.join("\n").slice(0, 3900);
 }
 let weatherPayload = null;
 if (query.useLightSettings) {
	try {
	 weatherPayload = await fetchAndCacheWeather(loc.lat, loc.lon, { forceRefresh: false, fetchFn: deps.fetchFn || fetch });
	} catch {
	 weatherPayload = null;
	}
 }
 const scan = findUpcomingWindows(query, {
	maxWindows: query.maxWindows,
	scanDays: query.scanDays,
	nowMs: startMs,
	settings,
	cats: catalogs,
	dynamicEvents,
	weatherPayload,
	selectWeatherFn: selectWeatherFromPayload,
	searchObjectsFn: searchFn
 });
 const equipLbl = query.equipmentMode === "long_exposure" ? "Long Exposure" : query.equipmentMode === "amateur" ? "Amateur Optics" : "Naked Eye";
 const twLbl = formatTimeWindowLabel(query.timeWindow);
 const regLbl = query.skyRegion?.enabled
	? (query.skyRegion.mode === "cardinal"
	 ? `Sky: ${query.skyRegion.cardinal}, min alt ${query.skyRegion.minAlt}°`
	 : `Sky: Az ${query.skyRegion.minAz ?? 0}°–${query.skyRegion.maxAz ?? 360}°, alt ${query.skyRegion.minAlt ?? 0}°–${query.skyRegion.maxAlt ?? 90}°`)
	: "";
 const metaParts = [`Bortle ${query.bortle}`, equipLbl, query.useLightSettings ? "filters ON" : "geometric only", `${scan.scanDays}d scan`, ...(twLbl ? [`window ${twLbl}`] : []), ...(regLbl ? [regLbl] : [])];
 if (!scan.windows.length) {
	const lines = [
	 `NO WINDOWS FOUND for ${query.title} — ${loc.name} (${metaParts.join(", ")}).`,
	 ...(loc.fallbackNote ? [`Location Note: ${loc.fallbackNote}`] : []),
	 ...feas.softWarnings.map((w) => `Note: ${w}`)
	];
	return lines.join("\n").slice(0, 3900);
 }
 const lines = [
	`VISIBILITY WINDOWS for ${query.title} — ${loc.name} (${scan.windows.length} found; ${metaParts.join(", ")}):`,
	...(loc.fallbackNote ? [`Location Note: ${loc.fallbackNote}`] : [])
 ];
 scan.windows.forEach((w, idx) => {
	// Resolve DST-aware offset per window when using location/IANA timezone
	const winTz = (() => {
	 try {
		const p = parseTimezoneOffsetMinutes(tzMode, settings, loc, weatherPayload, new Date(w.peakMs ?? w.startMs));
		return { offsetMin: p.offsetMin, label: p.label };
	 } catch { return tzInfo; }
	})();
	const whenTxt = formatEnglishWindowRange(w, winTz.offsetMin, winTz.label);
	const wxTxt = !query.useLightSettings
	 ? "filters off"
	 : w.cloudPct != null
		? `${w.cloudPct}% clouds`
		: "clear-sky model";
	const durTxt = `${Number(w.durationHours || 1).toFixed(1)}h`;
	lines.push(`${idx + 1}. ${whenTxt} — ${w.detail} (${durTxt}, ${wxTxt})`);
 });
 if (feas.softWarnings.length) lines.push(...feas.softWarnings.map((w) => `Note: ${w}`));
 return lines.join("\n").slice(0, 3900);
}
/* Main-Chat Reminders & Observing Log Actions */
/** Merge earliest wake across pending mailbox jobs, reminders and chat summaries @param {Array<obj>} reminders Updated reminders array @param {num} nowMs Ref epoch ms @returns {Promise<str|null>} Earliest ISO wake timestamp or null */
async function computeMergedWakeIso(reminders, nowMs) {
 return pickEarliestWakeIso([getEarliestNextWakeIso(reminders, nowMs), await computeUnifiedNextWakeIso(nowMs)]);
}
/** Check if a reminder falls within the calling Kin / group scope @param {obj} r Reminder record @param {obj} ctx Trigger context (`{ kinId,groupId }`) @param {bool} includeAll When true, bypass scope filtering @returns {bool} True if reminder is visible/actionable in scope */
function reminderMatchesScope(r, ctx, includeAll) {
 if (includeAll) return true;
 if (ctx?.groupId) return r.destination?.type === "group" && r.destination.groupId === ctx.groupId && (!ctx.kinId || !r.kinId || r.kinId === ctx.kinId);
 return ctx?.kinId ? (!r.kinId || r.kinId === ctx.kinId) : true;
}
/** Create, list or cancel Stargazer sky reminders from main chat while preserving earliest `--next` wakes @param {obj} [input] Action input (`mode`, trigger fields, location/optics, recurrence, delivery) @param {obj} [deps] test/dependency overrides (`nowDate`, `fetchFn`, `autoDownload`) @param {obj} [ctx] Trigger context (`{ kinId,groupId }`) @returns {Promise<str|{text:str,nextIso:str|null}>} Result text or `{ text,nextIso }` when reminders changed */
export async function handleManageReminders(input = {}, deps = {}, ctx = {}) {
 const mode = String(input.mode || "").trim().toLowerCase(), nowMs = deps.nowDate ? deps.nowDate.getTime() : Date.now();
 const store = await loadReminders(), reminders = Array.isArray(store.reminders) ? store.reminders : [];
 if (mode === "list") {
	const items = reminders.filter((r) => reminderMatchesScope(r, ctx, input.all === true) && (input.includeExpired === true || !isReminderExpired(r, nowMs)));
	if (!items.length) return "No matching sky reminders found.";
	const lines = [`SKY REMINDERS (${items.length}):`, ...items.slice(0, 25).map((r) => {
	 const trig = r.triggerType === "visible_count" ? `${r.minCount || 3}+ ${r.category || "any"}` : r.triggerType;
	 return `- [${r.id}] ${r.title || r.targetQuery || r.eventQuery || trig} | ${trig} | ${r.locationSpec?.snapshot?.name || r.location?.name || "Default"} | next: ${r.nextEventIso ? fmtDateShort(new Date(r.nextEventIso)) : "none"} | ${r.delivery || "soon"} | ${isReminderExpired(r, nowMs) ? "expired" : (r.lastStatus || r.status || "active")}`;
	})];
	return lines.join("\n").slice(0, 3900);
 }
 if (mode === "cancel") {
	const idRaw = String(input.id || "").trim(), qRaw = String(input.target || input.event || input.query || "").trim();
	if (!idRaw && !qRaw) return "Provide a reminder `id` or target/title substring to cancel.";
	const showAll = input.all === true, normQ = normalizeSearchText(qRaw);
	let removed = null, finalList = reminders;
	await enqueueWrite(REMINDERS_PATH, (prev) => {
	 const list = Array.isArray(prev?.reminders) ? prev.reminders.slice() : [];
	 let idx = idRaw ? list.findIndex((r) => r.id === idRaw && reminderMatchesScope(r, ctx, showAll)) : -1;
	 if (idx < 0 && normQ) idx = list.findIndex((r) => reminderMatchesScope(r, ctx, showAll) && [r.title, r.targetQuery, r.eventQuery, ...(r.targets || []).map((t) => t.name || t.query)].filter(Boolean).map(normalizeSearchText).some((h) => h.includes(normQ)));
	 if (idx < 0) return undefined;
	 [removed] = list.splice(idx, 1); finalList = list;
	 return { version: 1, updatedAtMs: Date.now(), reminders: list };
	});
	if (!removed) return `No matching reminder found for "${idRaw || qRaw}".`;
	return { text: `Cancelled reminder [${removed.id}] "${removed.title || removed.targetQuery || removed.eventQuery || removed.triggerType}".`, nextIso: await computeMergedWakeIso(finalList, deps.nowDate ? deps.nowDate.getTime() : Date.now()) };
 }
 if (mode !== "create") throw new Error(`Invalid manage_reminders mode "${input.mode}". Use 'create', 'list', or 'cancel'.`);
 if (reminders.length >= MAX_REMINDERS) return `Reminder limit (${MAX_REMINDERS}) reached. Cancel an existing reminder first.`;
 const settings = (await filesGetJson("state/settings.json")) || {};
 const trigHint = input.triggerType || (input.event ? "event_before" : (input.category || Number.isFinite(input.minCount)) ? "visible_count" : "object_best_vis");
 const needAmStars = trigHint === "object_best_vis", needAmDso = needAmStars || (trigHint === "visible_count" && (input.category === "dsos" || input.category === "any" || !input.category));
 const catalogs = await loadAllCatalogs({ includeAmateurStars: needAmStars, includeAmateurDso: needAmDso, includeCities: needsCityCatalogForLocation(input), autoDownload: deps.autoDownload !== false, settings, fetchFn: deps.fetchFn || fetch });
 const dynamicEvents = await getCachedEvents();
 attachDynamicComets(catalogs, dynamicEvents);
 const loc = resolveLocation(input, settings, catalogs.cities, { defaultTo: "default" });
 if (!loc.tz) { try { loc.tz = await lookupTimezoneForCoords(loc.lat, loc.lon, { fetchFn: deps.fetchFn || fetch }); } catch {} }
 const equipmentMode = ["naked_eye", "amateur", "long_exposure"].includes(input.equipment) ? input.equipment : (settings.equipmentMode || "naked_eye");
 const rawLocQ = normalizeSearchText(typeof input.location === "string" ? input.location : "");
 const hasCoords = Number.isFinite(input.lat) && Number.isFinite(input.lon);
 const hasDefLoc = Boolean(settings.defaultLocation && Number.isFinite(Number(settings.defaultLocation.lat)) && Number.isFinite(Number(settings.defaultLocation.lon)));
 const presetMatch = !hasCoords && rawLocQ && rawLocQ !== "default" && rawLocQ !== "current" && !loc.unresolvedQuery ? findMatchingPreset(settings.presets, input.location)?.preset || null : null;
 const locMode = rawLocQ === "current"
	? "current"
	: (rawLocQ === "default" || (!rawLocQ && !hasCoords))
	 ? (hasDefLoc ? "default" : "current")
	 : presetMatch
		? "preset"
		: loc.unresolvedQuery
		 ? (hasDefLoc ? "default" : "current")
		 : "custom";
 const locSnap = { name: loc.name, lat: loc.lat, lon: loc.lon, tz: loc.tz || null, bortle: loc.bortle, equipmentMode };
 const triggerType = trigHint, targets = [];
 if (triggerType === "object_best_vis") {
	for (const part of String(input.target || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 6)) {
	 const hit = searchCelestialObjects(part, catalogs, new Date(nowMs), 1, { lat: loc.lat, lon: loc.lon })[0];
	 targets.push(hit ? { query: part, name: hit.name || hit.messier || hit.id || part, kind: hit.kind || null, id: hit.id || hit.messier || hit.hip || null, ra: Number.isFinite(hit.ra) ? hit.ra : null, dec: Number.isFinite(hit.dec) ? hit.dec : null, mag: Number.isFinite(hit.mag) ? hit.mag : null, eventType: hit.eventType || null, orbit: hit.orbit || null } : { query: part, name: part });
	}
 }
 const eventQ = String(input.event || (triggerType.startsWith("event_") ? input.target || "" : "")).trim();
 const rawRec = String(input.recurrence || "once").toLowerCase();
 const recurrence = rawRec === "always" || rawRec === "forever" ? "forever" : (["once", "count", "until_date"].includes(rawRec) ? rawRec : "once");
 const isGroup = Boolean(ctx?.groupId), reqDeliv = ["soon", "now", "memory"].includes(input.delivery) ? input.delivery : "soon";
 const downgraded = (isGroup || !ctx?.kinId) && reqDeliv === "now", delivery = downgraded ? "soon" : reqDeliv;
 const useLightSettings = input.useLightSettings !== false, category = ["any", "planets", "dsos", "events"].includes(input.category) ? input.category : "any";
 const minCount = Math.max(1, Math.min(50, Math.round(Number(input.minCount) || 3))), leadMinutes = Math.max(5, Math.min(1440, Math.round(Number(input.leadMinutes) || 30)));
 const twStart = parseTimeMinutes(input.timeWindowStart), twEnd = parseTimeMinutes(input.timeWindowEnd);
 const rem = {
	id: `rem_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`, enabled: true, status: "active", expiredAtMs: null, createdAtMs: nowMs, kinId: ctx?.kinId || null,
	title: triggerType === "visible_count" ? `${minCount}+ ${category}` : triggerType === "object_best_vis" ? targets.map((t) => t.name).join(", ").slice(0, 80) : eventQ.slice(0, 80),
	triggerType, targets: triggerType === "object_best_vis" ? targets : [], matchMode: "all", matchMinCount: Math.max(1, targets.length),
	targetQuery: targets[0]?.query || eventQ, eventQuery: eventQ, minCount, category, leadMinutes, useLightSettings, equipmentMode,
	locationSpec: { mode: locMode, ...(presetMatch ? { presetName: presetMatch.name } : {}), snapshot: locSnap }, location: { ...locSnap }, bortle: loc.bortle,
	timeWindow: normalizeTimeWindow(twStart !== null && twEnd !== null ? { enabled: true, startMin: twStart, endMin: twEnd } : null),
	skyRegion: { enabled: false, mode: "custom", minAz: 0, maxAz: 360, minAlt: 0, maxAlt: 90 },
	recurrence, remainingCount: recurrence === "count" ? Math.max(1, Math.round(Number(input.remainingCount) || 5)) : null,
	untilIso: recurrence === "until_date" ? String(input.untilIso || "").trim() || null : null,
	delivery, destination: isGroup ? { type: "group", groupId: ctx.groupId } : { type: "main" }, nextWakeIso: null
 };
 const feas = checkReminderFeasibility(rem, { loc: locSnap, bortle: loc.bortle, equipmentMode, cats: catalogs, dynamicEvents, nowMs });
 if (!feas.ok) return `Cannot create reminder: ${feas.hardErrors.join(" ")}`;
 let weatherPayload = null;
 if (useLightSettings) { try { weatherPayload = await fetchAndCacheWeather(loc.lat, loc.lon, { forceRefresh: false, fetchFn: deps.fetchFn || fetch }); } catch {} }
 const win = computeNextReminderWindow(rem, { nowMs, settings, cats: catalogs, dynamicEvents, weatherPayload });
 Object.assign(rem, win || { nextWakeIso: null, nextEventIso: null, nextEventEndIso: null, detail: null, lastStatus: formatNoWindowStatus(rem, nowMs + 60000) });
 let capExceeded = false, finalList = reminders;
 await enqueueWrite(REMINDERS_PATH, (prev) => {
	const list = Array.isArray(prev?.reminders) ? prev.reminders.slice() : [];
	if (list.length >= MAX_REMINDERS) { capExceeded = true; return undefined; }
	list.unshift(rem); finalList = list;
	return { version: 1, updatedAtMs: Date.now(), reminders: list };
 });
 if (capExceeded) return `Reminder limit (${MAX_REMINDERS}) reached. Cancel an existing reminder first.`;
 const twLbl = formatTimeWindowLabel(rem.timeWindow);
 const parts = [`Created reminder [${rem.id}] "${rem.title}" (${loc.name}${twLbl ? `, ${twLbl}` : ""}, ${delivery}${downgraded ? " — downgraded from 'now' for group/unscoped chat" : ""}).`, rem.nextEventIso ? `Next window: ${fmtDateShort(new Date(rem.nextEventIso))}${rem.detail ? ` (${rem.detail})` : ""}.` : `Status: ${rem.lastStatus}.`];
 if (loc.fallbackNote) parts.push(`Location Note: ${loc.fallbackNote}`);
 if (feas.softWarnings.length) parts.push(`Note: ${feas.softWarnings.join(" ")}`);
 return { text: parts.join(" ").slice(0, 3900), nextIso: await computeMergedWakeIso(finalList, deps.nowDate ? deps.nowDate.getTime() : Date.now()) };
}
/** List or mutate Stargazer's persistent observing log (`observed`, `favorites`, `pinned`); Uses safe reads and atomic `enqueueWrite` mutations to prevent read-modify-write data loss @param {obj} [input] Action input (`mode`, `query`, `filter`) @param {obj} [deps] test/dependency overrides (`nowDate`, `fetchFn`, `autoDownload`) @param {obj} [ctx] Trigger context (`{ kinId,groupId }`) @returns {Promise<str>} Concise observing log response */
export async function handleObservingLog(input = {}, deps = {}, ctx = {}) {
 const mode = String(input.mode || "").trim().toLowerCase(), settings = (await filesGetJson("state/settings.json")) || {};
 const maxPinned = Math.max(1, Math.min(50, Math.round(Number(settings.maxPinnedObjects) || 10)));
 const normalizeLogDoc = (d) => ({ favorites: Array.isArray(d?.favorites) ? d.favorites.slice() : [], observed: Array.isArray(d?.observed) ? d.observed.slice() : [], pinned: Array.isArray(d?.pinned) ? d.pinned.slice() : (Array.isArray(d?.pinnedObjects) ? d.pinnedObjects.slice() : []) });
 if (mode === "list") {
	const rd = await filesGetJsonSafe("state/observing_log.json");
	if (!rd.ok) throw new Error(`Failed to read state/observing_log.json: ${rd.stderr || rd.code}`);
	const log = normalizeLogDoc(rd.data), filter = String(input.filter || "all").toLowerCase(), qNorm = normalizeSearchText(input.query || "");
	const match = (e) => !qNorm || normalizeSearchText(e.name || "").includes(qNorm) || normalizeSearchText(e.key || "").includes(qNorm), sections = [];
	if (filter === "all" || filter === "observed") { const a = log.observed.filter(match); sections.push(`Observed (${a.length}): ${a.length ? a.slice(0, 25).map((x) => `${x.name}${x.date ? ` (${String(x.date).slice(0, 10)})` : ""}`).join(", ") : "none"}`); }
	if (filter === "all" || filter === "favorites") { const a = log.favorites.filter(match); sections.push(`Favorites (${a.length}): ${a.length ? a.slice(0, 25).map((x) => x.name).join(", ") : "none"}`); }
	if (filter === "all" || filter === "pinned") { const a = log.pinned.filter(match); sections.push(`Pinned (${a.length}/${maxPinned}): ${a.length ? a.slice(0, 25).map((x) => x.name).join(", ") : "none"}`); }
	return sections.join("\n").slice(0, 3900);
 }
 const query = String(input.query || "").trim();
 if (!query) throw new Error(`Missing required 'query' parameter for observing_log mode "${mode}".`);
 const qNorm = normalizeSearchText(query);
 if (mode === "remove_favorite" || mode === "unpin") {
	let fallbackKey = "";
	const rdPreview = await filesGetJsonSafe("state/observing_log.json");
	if (!rdPreview.ok) throw new Error(`Failed to read state/observing_log.json: ${rdPreview.stderr || rdPreview.code}`);
	const previewArr = normalizeLogDoc(rdPreview.data)[mode === "remove_favorite" ? "favorites" : "pinned"];
	if (!previewArr.some((x) => normalizeSearchText(x.name || "").includes(qNorm) || normalizeSearchText(x.key || "").includes(qNorm))) {
	 const catalogs = await loadAllCatalogs({ includeAmateurStars: true, includeAmateurDso: true, includeCities: false, autoDownload: deps.autoDownload !== false, settings, fetchFn: deps.fetchFn || fetch });
	 const hit = searchCelestialObjects(query, catalogs, deps.nowDate || new Date(), 1)[0];
	 if (hit) fallbackKey = objectKey(hit);
	}
	let reply = `"${query}" is not in ${mode === "remove_favorite" ? "Favorites" : "Pinned"}.`;
	await enqueueWrite("state/observing_log.json", (prev) => {
	 const log = normalizeLogDoc(prev), arr = log[mode === "remove_favorite" ? "favorites" : "pinned"];
	 let idx = arr.findIndex((x) => normalizeSearchText(x.name || "") === qNorm || normalizeSearchText(x.key || "") === qNorm);
	 if (idx < 0) idx = arr.findIndex((x) => normalizeSearchText(x.name || "").includes(qNorm) || normalizeSearchText(x.key || "").includes(qNorm));
	 if (idx < 0 && fallbackKey) idx = arr.findIndex((x) => (x.key || objectKey(x)) === fallbackKey);
	 if (idx < 0) return undefined;
	 const [rem] = arr.splice(idx, 1);
	 reply = `${mode === "remove_favorite" ? "Removed from Favorites" : "Unpinned"}: ${rem.name || query}.`;
	 return log;
	});
	return reply;
 }
 if (!["log_observed", "add_favorite", "pin"].includes(mode)) throw new Error(`Invalid observing_log mode "${input.mode}".`);
 const date = deps.nowDate || new Date();
 const catalogs = await loadAllCatalogs({ includeAmateurStars: true, includeAmateurDso: true, includeCities: false, autoDownload: deps.autoDownload !== false, settings, fetchFn: deps.fetchFn || fetch });
 attachDynamicComets(catalogs, await getCachedEvents());
 const hit = searchCelestialObjects(query, catalogs, date, 1)[0];
 if (!hit) return `No celestial object found matching "${query}".`;
 const key = objectKey(hit), name = hit.name || hit.messier || hit.id || hit.bf || (hit.hip ? `HIP ${hit.hip}` : query);
 let reply = "";
 await enqueueWrite("state/observing_log.json", (prev) => {
	const log = normalizeLogDoc(prev);
	if (mode === "log_observed") {
	 if (log.observed.some((x) => x.key === key)) { reply = `${name} is already logged as Observed.`; return undefined; }
	 log.observed.push({ key, name, ra: hit.ra, dec: hit.dec, date: date.toISOString() });
	 reply = `Logged as Observed: ${name} (${date.toISOString().slice(0, 10)}). Total observed: ${log.observed.length}.`; return log;
	}
	if (mode === "add_favorite") {
	 if (log.favorites.some((x) => x.key === key)) { reply = `${name} is already in Favorites.`; return undefined; }
	 log.favorites.push({ key, name, ra: hit.ra, dec: hit.dec });
	 reply = `Added to Favorites: ${name}. Total favorites: ${log.favorites.length}.`; return log;
	}
	if (log.pinned.some((p) => (p.key || objectKey(p)) === key)) { reply = `${name} is already pinned.`; return undefined; }
	if (log.pinned.length >= maxPinned) { reply = `Pinned limit (${maxPinned}) reached. Unpin an object before pinning ${name}.`; return undefined; }
	log.pinned.push({ key, kind: hit.kind, id: hit.id, hip: hit.hip, hr: hit.hr, name, planetName: hit.planetName, eventType: hit.eventType, dateIso: hit.dateIso, ...(hit.orbit ? { orbit: hit.orbit } : {}), ra: hit.ra, dec: hit.dec });
	reply = `Pinned ${name} (${log.pinned.length}/${maxPinned}).`; return log;
 });
 return reply;
}
/* In-App Kin Chat History Retrieval (`app_chat_history`) */
/** Format a single in-app message line with timestamp, speaker, text snippet and compact UI actions tag @param {obj} msg Stored chat message obj @param {num} [maxTextLen] Maximum characters for message text @returns {str} Formatted single-line transcript entry */
function formatAppChatLine(msg, maxTextLen = 450) {
 const ts = Number.isFinite(Number(msg?.ts)) ? fmtDateShort(new Date(Number(msg.ts))) : "—";
 const speaker = msg?.role === "user" ? "User" : "Kin";
 const body = String(msg?.text || "").replace(/\s+/g, " ").trim().slice(0, maxTextLen);
 const actTypes = Array.isArray(msg?.actions) ? msg.actions.map((a) => a?.type).filter(Boolean) : [];
 const actTag = actTypes.length ? ` [actions: ${actTypes.join(", ")}]` : "";
 return `[${ts}] ${speaker}: ${body}${actTag}`;
}
/** Resolve a target thread metadata entry for a single Kin by ID, `"main"` or title match @param {Array<obj>} kinChats Kin's threads sorted by `lastMessageAtMs` descending @param {str} rawChat raw `chat` param from action input @returns {obj|null} Matching thread entry or null if no match */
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
/** Retrieve, paginate or search a calling Kin's own in-app Stargazer chat messages (`mode: "list" | "read" | "search"`); Strictly scoped to `ctx.kinId` (usable in both 1-on-1 and group chats) so one Kin cannot read another Kin's threads @param {obj} [input] Action input (`mode`, `chat`, `query`, `limit`, `offset`) @param {obj} [deps] dependency overrides @param {obj} [ctx] Trigger context (`{ kinId,groupId }`) @returns {Promise<str>} Formatted thread list, paginated transcript or search matches (<= 3,900 chars) */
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
	const msgs = Array.isArray(doc?.messages) ? doc.messages.filter((m) => m && !m.failed && !m.synthetic) : [];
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
	const msgs = Array.isArray(doc?.messages) ? doc.messages.filter((m) => m && !m.failed && !m.synthetic) : [];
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
