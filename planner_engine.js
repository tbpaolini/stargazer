/** @file Visibility Planner helpers: multi-window scan, shared hourly weather interpolator, and RFC 5545 .ics export */
import { buildUnifiedEvents } from "./events_engine.js";
import { parseUntilMs, lonDeltaDeg, optNum, parseTimeMinutes, normalizeTimeWindow } from "./shared_utils.js";
import { SKY_CARDINAL_BOUNDS, resolveReminderLocation, computeNextWindow, SCAN_DAYS_BY_TRIGGER } from "./visibility_engine.js";
const NEAR_NOW_MS = 90 * 60000, RECENT_PAST_DAYS = 7, FORECAST_MAX_MS = 16 * 86400000;
/** Parse an Open-Meteo hourly timestamp (unix seconds or ISO string) into epoch ms. */
export function parseHourlyTimeMs(value) {
 if (typeof value === "number" && Number.isFinite(value)) return value * 1000;
 if (typeof value === "string") {
	if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return Date.parse(value);
	return Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00Z` : `${value}Z`);
 }
 return NaN;
}
/** Estimate horizontal meteorological visibility in meters from precipitation and humidity. */
export function estimateVisibilityMeters(precipMm = 0, humidityPct = 60) {
 if (precipMm > 1.0) return 6000;
 if (precipMm > 0.2) return 10000;
 if (humidityPct >= 92) return 8000;
 if (humidityPct >= 82) return 14000;
 return 24000;
}
/** Binary-search and linearly interpolate an Open-Meteo hourly block at `targetMs`. */
export function interpolateHourlySlot(hourly, targetMs) {
 const times = hourly?.time;
 if (!Array.isArray(times) || !times.length) return null;
 let lo = 0, hi = times.length - 1;
 while (lo <= hi) {
	const mid = (lo + hi) >> 1, mMs = parseHourlyTimeMs(times[mid]);
	if (Number.isNaN(mMs)) break;
	if (mMs < targetMs) lo = mid + 1;
	else if (mMs > targetMs) hi = mid - 1;
	else { lo = hi = mid; break; }
 }
 let i0 = -1, t0 = -Infinity, i1 = -1, t1 = Infinity;
 const start = Math.max(0, Math.min(lo, hi) - 2), end = Math.min(times.length - 1, Math.max(lo, hi) + 2);
 for (let i = start; i <= end; i++) {
	const tMs = parseHourlyTimeMs(times[i]);
	if (Number.isNaN(tMs)) continue;
	if (tMs <= targetMs && tMs > t0) { t0 = tMs; i0 = i; }
	if (tMs >= targetMs && tMs < t1) { t1 = tMs; i1 = i; }
 }
 const has0 = i0 >= 0 && targetMs - t0 <= 3 * 3600000, has1 = i1 >= 0 && t1 - targetMs <= 3 * 3600000;
 if (!has0 && !has1) return null;
 const idx = has0 ? i0 : i1, f = has0 && has1 && t1 > t0 ? (targetMs - t0) / (t1 - t0) : 0;
 const lerp = (arr, def = 0) => {
	const v0 = optNum(arr?.[idx]) ?? def;
	if (!has0 || !has1 || i0 === i1) return v0;
	return Number((v0 + ((optNum(arr?.[i1]) ?? v0) - v0) * f).toFixed(1));
 };
 const precipMm = lerp(hourly.precipitation, 0), humidityPct = Math.round(lerp(hourly.relative_humidity_2m, 60));
 const v0Vis = hourly.visibility?.[has0 ? i0 : i1], v1Vis = hourly.visibility?.[has1 ? i1 : i0];
 const visibilityM = Number.isFinite(v0Vis) && Number.isFinite(v1Vis) ? Math.round(v0Vis + (v1Vis - v0Vis) * f)
	: Number.isFinite(hourly.visibility?.[idx]) ? Number(hourly.visibility[idx]) : estimateVisibilityMeters(precipMm, humidityPct);
 const rawT = hourly.time[idx];
 return {
	cloudCoverPct: Math.round(lerp(hourly.cloud_cover, 0)), cloudLowPct: Math.round(lerp(hourly.cloud_cover_low, 0)),
	cloudMidPct: Math.round(lerp(hourly.cloud_cover_mid, 0)), cloudHighPct: Math.round(lerp(hourly.cloud_cover_high, 0)),
	visibilityM, humidityPct, tempC: lerp(hourly.temperature_2m, 0), precipMm,
	forecastTimeIso: typeof rawT === "number" && Number.isFinite(rawT) ? new Date(rawT * 1000).toISOString() : (rawT ?? null)
 };
}
/** Is Weather Matching Location @param {*} payload @param {*} loc @param {*} maxDeg @returns {*} */
function isWeatherMatchingLocation(payload, loc, maxDeg = 0.35) {
 if (!payload || !loc) return false;
 if (payload.lat == null || payload.lon == null) return true;
 const pLat = Number(payload.lat), pLon = Number(payload.lon);
 return Number.isFinite(pLat) && Number.isFinite(pLon) && Math.abs(pLat - loc.lat) <= maxDeg && lonDeltaDeg(pLon, loc.lon) <= maxDeg;
}
/** Pure Open-Meteo hourly cloud-cover slot selector for Visibility Planner scans. */
export function selectWeatherSlot(payload, targetDate = new Date(), nowMs = Date.now()) {
 if (!payload || !(targetDate instanceof Date) || Number.isNaN(targetDate.getTime())) return null;
 const targetMs = targetDate.getTime(), deltaMs = targetMs - nowMs;
 if (deltaMs < -RECENT_PAST_DAYS * 86400000 || deltaMs > FORECAST_MAX_MS) return null;
 const slot = interpolateHourlySlot(payload.hourly, targetMs);
 if (slot) return { cloudCoverPct: slot.cloudCoverPct, isForecast: deltaMs > 0, isHistorical: deltaMs < 0 };
 if (Math.abs(deltaMs) <= NEAR_NOW_MS && Number.isFinite(Number(payload.cloudCoverPct))) {
	return { cloudCoverPct: Number(payload.cloudCoverPct) || 0, isForecast: false, isHistorical: false };
 }
 return null;
}
/**
 * Normalize a flat visibility-window input payload (from Kin chat actions or 2-pass in-app search)
 * into the canonical query object consumed by `checkReminderFeasibility()` and `findUpcomingWindows()`.
 * Kept in `screen/planner_engine.js` so both `backend/actions.js` and `backend/kin_companion.js` share
 * one parser without introducing a circular backend import.
 * @param {object} [input] Raw action or search parameters
 * @param {object} [ctx] Resolved context `{ settings, catalogs, loc, equipmentMode, nowMs, searchObjectsFn }`
 * @returns {object} Normalized visibility query including `scanDays`, `maxWindows`, and `title`
 */
export function buildVisibilityQueryFromInput(
 input = {},
 { settings = {}, catalogs = null, loc = null, equipmentMode = null, nowMs = Date.now(), searchObjectsFn = null } = {}
) {
 const validTriggers = new Set(["object_best_vis", "event_best_vis", "event_before", "visible_count"]);
 const validMatchModes = new Set(["all", "any", "at_least"]);
 const validCats = new Set(["any", "planets", "dsos", "events"]);
 const validEquip = new Set(["naked_eye", "amateur", "long_exposure"]);
 const rawTarget = String(input.target ?? input.query ?? "").trim();
 const rawEvent = String(input.event ?? "").trim();
 const reqTrig = String(input.triggerType || "").trim();
 // Infer triggerType from provided fields when omitted so callers can omit redundant flags
 const triggerType = validTriggers.has(reqTrig)
	? reqTrig
	: rawEvent
	 ? "event_best_vis"
	 : (!rawTarget && (input.category || Number.isFinite(Number(input.minCount))))
		? "visible_count"
		: "object_best_vis";
 const effEquip = validEquip.has(input.equipment)
	? input.equipment
	: validEquip.has(input.equipmentMode)
	 ? input.equipmentMode
	 : validEquip.has(equipmentMode)
		? equipmentMode
		: validEquip.has(settings?.equipmentMode)
		 ? settings.equipmentMode
		 : "naked_eye";
 const baseLoc = loc || settings?.location || { name: "Default", lat: 40.71, lon: -74.01, bortle: 5 };
 const rawBortle = optNum(input.bortle);
 const effBortle = Math.max(1, Math.min(9, Math.round(rawBortle ?? optNum(baseLoc.bortle) ?? optNum(settings?.bortle) ?? 5)));
 const locSnap = {
	name: String(baseLoc.name || "Default"),
	lat: Number(baseLoc.lat),
	lon: Number(baseLoc.lon),
	tz: baseLoc.tz || null,
	bortle: effBortle,
	equipmentMode: effEquip
 };
 const targets = [];
 if (triggerType === "object_best_vis" && rawTarget) {
	const refDate = new Date(nowMs);
	for (const part of rawTarget.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10)) {
	 const hit = searchObjectsFn && catalogs ? searchObjectsFn(part, catalogs, refDate, locSnap) : null;
	 targets.push(
		hit
		 ? {
			query: part,
			name: hit.name || hit.messier || hit.id || hit.bf || (hit.hip ? `HIP ${hit.hip}` : part),
			kind: hit.kind || null,
			id: hit.id || hit.messier || (hit.hip ? `HIP ${hit.hip}` : null),
			ra: Number.isFinite(hit.ra) ? hit.ra : null,
			dec: Number.isFinite(hit.dec) ? hit.dec : null,
			mag: Number.isFinite(hit.mag) ? hit.mag : null,
			eventType: hit.eventType || null,
			orbit: hit.orbit || null
		 }
		 : { query: part, name: part }
	 );
	}
 }
 const matchMode = validMatchModes.has(input.matchMode) ? input.matchMode : "all";
 const matchMinCount = Math.max(1, Math.min(Math.max(1, targets.length || 1), Math.round(optNum(input.matchMinCount) ?? Math.max(1, targets.length || 1))));
 const eventQuery = triggerType.startsWith("event_") ? (rawEvent || rawTarget) : "";
 const category = validCats.has(input.category) ? input.category : "any";
 const minCount = Math.max(1, Math.min(50, Math.round(optNum(input.minCount) ?? 3)));
 const leadMinutes = Math.max(5, Math.min(720, Math.round(optNum(input.leadMinutes) ?? 30)));
 const useLightSettings = input.useLightSettings !== false;
 const scanDaysRaw = optNum(input.scanDays ?? input.days);
 const scanDays = Math.max(1, Math.min(365, Math.round(scanDaysRaw ?? 90)));
 const maxWindows = Math.max(1, Math.min(10, Math.round(optNum(input.maxWindows) ?? 5)));
 // Time window (local HH:MM, supporting overnight wraparound like 21:00 -> 02:00)
 const twStart = parseTimeMinutes(input.timeWindowStart);
 const twEnd = parseTimeMinutes(input.timeWindowEnd);
 const timeWindow = normalizeTimeWindow(
	twStart !== null && twEnd !== null
	 ? { enabled: true, startMin: twStart, endMin: twEnd }
	 : input.timeWindow
 );
 // Sky region (cardinal preset or explicit azimuth/altitude bounds)
 const presetUpper = String(input.skyRegionPreset || "").trim().toUpperCase();
 const hasPreset = Boolean(presetUpper && SKY_CARDINAL_BOUNDS[presetUpper]);
 const azMin = optNum(input.azMin);
 const azMax = optNum(input.azMax);
 const minAlt = optNum(input.minAlt);
 const maxAlt = optNum(input.maxAlt);
 const hasCustomReg = azMin !== null || azMax !== null || minAlt !== null || maxAlt !== null;
 const skyRegion = hasPreset
	? {
	 enabled: true,
	 mode: "cardinal",
	 cardinal: presetUpper,
	 minAlt: minAlt !== null ? Math.max(0, Math.min(90, minAlt)) : 10,
	 maxAlt: maxAlt !== null ? Math.max(0, Math.min(90, maxAlt)) : 90
	}
	: hasCustomReg
	 ? {
		enabled: true,
		mode: "custom",
		minAz: azMin !== null ? azMin : 0,
		maxAz: azMax !== null ? azMax : 360,
		minAlt: minAlt !== null ? Math.max(0, Math.min(90, minAlt)) : 0,
		maxAlt: maxAlt !== null ? Math.max(0, Math.min(90, maxAlt)) : 90
	 }
	 : { enabled: false, mode: "custom", minAz: 0, maxAz: 360, minAlt: 0, maxAlt: 90 };
 const title = triggerType === "visible_count"
	? `${minCount}+ ${category}`
	: triggerType === "object_best_vis"
	 ? (targets.map((t) => t.name).join(", ") || "Target")
	 : (eventQuery || "Celestial Event");
 return {
	triggerType,
	targets,
	targetQuery: targets[0]?.query || eventQuery,
	matchMode,
	matchMinCount,
	eventQuery,
	category,
	minCount,
	leadMinutes,
	useLightSettings,
	equipmentMode: effEquip,
	locationSpec: { mode: "current", snapshot: locSnap },
	location: { ...locSnap },
	bortle: effBortle,
	timeWindow,
	skyRegion,
	scanDays,
	maxWindows,
	title
 };
}
/** Iteratively find up to `maxWindows` distinct upcoming visibility windows within `scanDays`. */
export function findUpcomingWindows(
 query,
 { maxWindows = 5, scanDays = null, nowMs = Date.now(), settings = {}, cats = null, dynamicEvents = null, weatherPayload = null, selectWeatherFn = selectWeatherSlot, searchObjectsFn = undefined } = {}
) {
 const loc = resolveReminderLocation(query, settings);
 const effScanDays = Number.isFinite(scanDays) && scanDays > 0 ? Math.max(1, Math.min(365, Math.round(scanDays))) : (SCAN_DAYS_BY_TRIGGER[query?.triggerType] || 90);
 if (!loc) return { location: null, windows: [], scanDays: effScanDays };
 const effWeather = isWeatherMatchingLocation(weatherPayload, loc) ? weatherPayload : null;
 const limit = Math.max(1, Math.min(10, Math.round(Number(maxWindows) || 5)));
 let cursorMs = Math.max(nowMs + 60000, Number(query?.searchAfterMs || 0));
 const horizonEndMs = cursorMs + effScanDays * 86400000;
 const isEvent = query?.triggerType === "event_before" || query?.triggerType === "event_best_vis";
 const unifiedCache = isEvent ? buildUnifiedEvents(new Date(cursorMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, startDate: new Date(cursorMs - 48 * 3600000), days: effScanDays + 2 }) : null;
 const untilMs = query?.untilIso ? parseUntilMs(query.untilIso) : NaN;
 const windows = [];
 for (let i = 0; i < limit && cursorMs < horizonEndMs; i++) {
	const remainingDays = Math.max(1, Math.ceil((horizonEndMs - cursorMs) / 86400000));
	const win = computeNextWindow(
		{ ...query, searchAfterMs: cursorMs },
		{ startMs: cursorMs, nowMs, settings, cats, dynamicEvents, weatherPayload: effWeather, unifiedCache, scanDays: remainingDays, selectWeatherFn, ...(searchObjectsFn ? { searchObjectsFn } : {}) }
	);
	if (!win || win.eventStartMs > horizonEndMs || (Number.isFinite(untilMs) && win.eventStartMs > untilMs)) break;
	const isBefore = query?.triggerType === "event_before";
	windows.push({
		startMs: isBefore ? (win.notifyAtMs ?? win.windowStartMs ?? win.eventStartMs) : (win.windowStartMs ?? win.eventStartMs),
		peakMs: isBefore ? win.eventStartMs : (win.peakMs ?? win.eventStartMs),
		endMs: win.eventEndMs ?? (win.eventStartMs + 3600000),
		durationHours: win.durationHours, detail: win.detail, weatherUncertain: Boolean(win.weatherUncertain),
		cloudPct: win.cloudPct ?? null, matchedTargets: win.matchedTargets || [], location: win.location || loc
	});
	cursorMs = Math.max((win.eventEndMs || win.eventStartMs) + 3600000, win.eventStartMs + 6 * 3600000);
 }
 return { location: loc, windows, scanDays: effScanDays };
}
const icsEscape = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/;/g, "\\;").replace(/,/g, "\\,");
const formatIcsUtc = (ms) => {
 const d = new Date(ms), p = (n) => String(n).padStart(2, "0");
 return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
};
const foldIcsLine = (line) => {
 if (line.length <= 73) return line;
 const parts = [];
 for (let i = 0; i < line.length; ) { const c = i === 0 ? 73 : 72; parts.push((i === 0 ? "" : " ") + line.slice(i, i + c)); i += c; }
 return parts.join("\r\n");
};
/** Generate a standards-compliant RFC 5545 `.ics` calendar file for one visibility window. */
export function buildWindowIcs({ title = "Stargazer Observing Window", window: win, location = null, summaryNote = "" } = {}) {
 const loc = location || win?.location || { name: "Observing Site", lat: 0, lon: 0 };
 const startMs = Number(win?.startMs ?? win?.eventStartMs ?? Date.now());
 const rawEndMs = Number(win?.endMs ?? win?.eventEndMs ?? (startMs + 3600000));
 const endMs = rawEndMs > startMs ? rawEndMs : startMs + 3600000;
 const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24) || "window";
 const desc = [win?.detail || "Predicted Stargazer observing window."];
 if (win?.cloudPct != null) desc.push(`Forecast cloud cover: ${win.cloudPct}%`);
 else if (win?.weatherUncertain) desc.push("Weather forecast unavailable (clear-sky model used).");
 if (summaryNote) desc.push(summaryNote);
 return [
	"BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Stargazer//Visibility Planner//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
	"BEGIN:VEVENT", `UID:sg-${slug}-${Math.floor(startMs / 1000)}@stargazer.local`,
	`DTSTAMP:${formatIcsUtc(Date.now())}`, `DTSTART:${formatIcsUtc(startMs)}`, `DTEND:${formatIcsUtc(endMs)}`,
	`SUMMARY:${icsEscape(title)}`, `LOCATION:${icsEscape(loc.name || "")}`,
	...(Number.isFinite(loc.lat) && Number.isFinite(loc.lon) ? [`GEO:${Number(loc.lat).toFixed(4)};${Number(loc.lon).toFixed(4)}`] : []),
	`DESCRIPTION:${icsEscape(desc.join("\n"))}`,
	"BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsEscape(`${title} starts in 30 minutes`)}`, "TRIGGER:-PT30M", "END:VALARM",
	"END:VEVENT", "END:VCALENDAR"
 ].map(foldIcsLine).join("\r\n") + "\r\n";
}
