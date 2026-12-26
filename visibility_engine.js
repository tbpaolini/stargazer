/** @file Shared astronomical visibility window scanner & feasibility helpers for Kin reminders and Visibility Planner */
import { t, localizeCardinal, localizeObjectName, localizeEventText } from "./i18n.js";
import {
 equatorialToHorizontal, sunPosition, moonPosition, topocentricMoonPosition,
 planetPositions, cometPosition, effectiveLimitingMag, extinctionMag,
 findLocalSolarEclipse, findLocalLunarEclipse
} from "./astro.js";
import {
 buildUnifiedEvents, evaluateEventForLocation, evaluateEventVisibility,
 resolveEventPosition, searchEvents, resolveIanaOffsetMinutes
} from "./events_engine.js";
import { searchObjectsWithFuzzy } from "./search_utils.js";
import {
 parseUntilMs, optNum, normalizeTimeWindow,
 getLocalMinutesOfDay, isMinutesInTimeWindow, clampWakeIntoTimeWindow
} from "./shared_utils.js";
/** Cardinal sector azimuth bounds (`[minAz, maxAz]` degrees, wrapping 360->0 at N). */
export const SKY_CARDINAL_BOUNDS = {
 N: [337.5, 22.5], NE: [22.5, 67.5], E: [67.5, 112.5], SE: [112.5, 157.5],
 S: [157.5, 202.5], SW: [202.5, 247.5], W: [247.5, 292.5], NW: [292.5, 337.5]
};
/** Test if horizontal coords fall inside an enabled sky region (handling 0/360 wrap). */
export function isInSkyRegion(azDeg, altDeg, skyRegion) {
 if (!Number.isFinite(azDeg) || !Number.isFinite(altDeg)) return false;
 if (!skyRegion || !skyRegion.enabled) return altDeg > 0;
 const minAltVal = optNum(skyRegion.minAlt), maxAltVal = optNum(skyRegion.maxAlt);
 const minAlt = Number.isFinite(minAltVal) ? minAltVal : 0, maxAlt = Number.isFinite(maxAltVal) ? maxAltVal : 90;
 if (altDeg < minAlt || altDeg > maxAlt) return false;
 let minAz = optNum(skyRegion.minAz), maxAz = optNum(skyRegion.maxAz);
 if (skyRegion.mode === "cardinal" && SKY_CARDINAL_BOUNDS[skyRegion.cardinal]) [minAz, maxAz] = SKY_CARDINAL_BOUNDS[skyRegion.cardinal];
 if (!Number.isFinite(minAz) || !Number.isFinite(maxAz)) return true;
 const az = ((azDeg % 360) + 360) % 360, a0 = ((minAz % 360) + 360) % 360, a1 = ((maxAz % 360) + 360) % 360;
 return a0 === a1 ? true : a0 <= a1 ? az >= a0 && az <= a1 : az >= a0 || az <= a1;
}
/** Normalize single-target (v1) and multi-target (v2) reminder entries into a uniform array. */
export function normalizeReminderTargets(reminder = {}) {
 const list = [];
 if (Array.isArray(reminder.targets) && reminder.targets.length > 0) {
	for (const t of reminder.targets) {
		if (!t || typeof t !== "object") continue;
		const query = String(t.query || t.name || t.id || "").trim();
		if (!query && !Number.isFinite(t.ra)) continue;
		list.push({
		query: query || t.name || "Target", name: String(t.name || query || "Target").trim(),
		kind: t.kind || null, id: t.id || null, ra: optNum(t.ra), dec: optNum(t.dec),
		mag: optNum(t.mag), eventType: t.eventType || null, orbit: t.orbit || null
		});
	}
 }
 if (!list.length) {
	const q = String(reminder.targetQuery || "").trim();
	if (q || optNum(reminder.ra) !== null) {
		list.push({
		query: q || "Target", name: q || "Target", kind: reminder.objectKind || null, id: reminder.objectId || null,
		ra: optNum(reminder.ra), dec: optNum(reminder.dec), mag: optNum(reminder.mag), eventType: null, orbit: null
		});
	}
 }
 return list;
}
/** Max/min window duration (hours), overcast cutoff (%), and default scan days by trigger. */
export const MAX_TTL_HOURS = 168;
export const MIN_TTL_HOURS = 0.5;
export const OVERCAST_CLOUD_PCT = 80;
export const SCAN_DAYS_BY_TRIGGER = { object_best_vis: 45, visible_count: 14, event_before: 180, event_best_vis: 180 };
const VALID_EQUIP = new Set(["naked_eye", "amateur", "long_exposure"]);
const defaultSearchObject = (q, cats, refDate, loc) => (!q || !cats ? null : searchObjectsWithFuzzy(q, cats, refDate, { lat: loc.lat, lon: loc.lon, showHidden: true, limit: 1 })[0]?.obj || null);
const formatMatchedTarget = (t, h, pos) => ({
 name: t.name || t.query || "Target", kind: t.kind || pos?.kind || "star",
 id: t.id || t.messier || (t.hip ? `HIP ${t.hip}` : null),
 ra: pos?.ra ?? t.ra ?? null, dec: pos?.dec ?? t.dec ?? null, alt: h.alt, az: h.az, compass: h.compass
});
const locOffsetMin = (date, loc) => (loc?.tz ? (resolveIanaOffsetMinutes(loc.tz, date) ?? 0) : 0);
/** Test whether a UTC Date falls inside an enabled local time window at `loc`. */
export const isDateInTimeWindow = (dt, loc, tw) => !tw?.enabled || isMinutesInTimeWindow(getLocalMinutesOfDay(dt, locOffsetMin(dt, loc)), tw);
/** Return true if a target (Sun, Moon, or Venus) can be observed during daylight/twilight.
 * @param {object|null} obj Target descriptor
 * @returns {boolean} True when no solar depression gate applies
 */
export function isDaytimeObj(obj) {
 const low = String(obj?.name || "").trim().toLowerCase();
 return obj?.kind === "sun" || obj?.kind === "moon" || low === "venus";
}
/** Return true for Mercury, a bright inner planet routinely observable during civil twilight.
 * @param {object|null} obj Target descriptor
 * @returns {boolean} True when target is Mercury
 */
export function isTwilightPlanet(obj) {
 const low = String(obj?.name || obj?.query || "").trim().toLowerCase();
 return low === "mercury" && (!obj?.kind || obj.kind === "planet");
}
/** Return the maximum allowable solar altitude (degrees) for observing a given target.
 * - Sun, Moon, Venus: `Infinity` (no solar depression gate).
 * - Mercury: `0°` when `useLightSettings` is true (sky-brightness & extinction filter glare),
 *   or `-3°` in pure geometric mode so midday/bright-sunset false positives are avoided.
 * - All other targets (outer planets, stars, DSOs, constellations, comets, events): `-6°`.
 * @param {object|null} obj Target descriptor
 * @param {boolean} [useLightSettings=true] Whether sky-brightness filtering is active
 * @returns {number} Maximum solar altitude in degrees
 */
export function getTargetMaxSunAlt(obj, useLightSettings = true) {
 if (isDaytimeObj(obj)) return Infinity;
 if (isTwilightPlanet(obj)) return useLightSettings ? 0 : -3;
 return -6;
}
/** Resolve a solar or lunar eclipse's local peak timestamp (falling back to `fallbackMs`). */
export function resolveEclipsePeakMs(ev, loc, fallbackMs) {
 const refDt = ev?.date || new Date(fallbackMs);
 if (ev?.eventType === "solar_eclipse") {
	const ec = findLocalSolarEclipse(refDt, loc.lat, loc.lon);
	if (ec.visibleLocally) return ec.localPeakDate.getTime();
 } else if (ev?.eventType === "lunar_eclipse") {
	const le = findLocalLunarEclipse(refDt, loc.lat, loc.lon);
	if (le.visibleLocally) return le.localPeakDate.getTime();
 }
 return fallbackMs;
}
/** Clamp End To Time Window @param {*} lastValidMs @param {*} proposedEndMs @param {*} loc @param {*} tw @returns {*} */
function clampEndToTimeWindow(lastValidMs, proposedEndMs, loc, tw) {
 if (!tw?.enabled || proposedEndMs <= lastValidMs) return proposedEndMs;
 if (isDateInTimeWindow(new Date(proposedEndMs), loc, tw)) return proposedEndMs;
 let clamped = lastValidMs;
 for (let ms = lastValidMs + 60000; ms <= proposedEndMs; ms += 60000) {
	if (!isDateInTimeWindow(new Date(ms), loc, tw)) break;
	clamped = ms;
 }
 return Math.max(lastValidMs + 60000, clamped);
}
/** Expand Window Bounds @param {*} peakMs @param {*} minMs @param {*} maxBackMs @param {*} maxFwdMs @param {*} maxEndMs @param {*} stepMs @param {*} evalFn @param {*} loc @param {*} tw @returns {*} */
function expandWindowBounds(peakMs, minMs, maxBackMs, maxFwdMs, maxEndMs, stepMs, evalFn, loc, tw) {
 let winStartMs = peakMs, winEndMs = peakMs, staysAllDay = maxEndMs === Infinity;
 for (let t = peakMs - stepMs; t >= minMs && peakMs - t <= maxBackMs; t -= stepMs) {
	if (!evalFn(t)) break;
	winStartMs = t;
 }
 const fwdLim = Math.min(peakMs + maxFwdMs, maxEndMs);
 for (let t = peakMs + stepMs; t <= fwdLim; t += stepMs) {
	if (!evalFn(t)) { staysAllDay = false; break; }
	winEndMs = t;
 }
 const rawEnd = staysAllDay ? winStartMs + 24 * 3600000 : clampEndToTimeWindow(winEndMs, winEndMs + stepMs, loc, tw);
 const eventEndMs = Math.max(winStartMs + stepMs, Number.isFinite(maxEndMs) ? Math.min(maxEndMs, rawEnd) : rawEnd);
 return { winStartMs, eventEndMs, durationHours: Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (eventEndMs - winStartMs) / 3600000)) };
}
/** Resolve location, timezone, Bortle class, and optics mode for a reminder or planner query. */
export function resolveReminderLocation(reminder, settings = {}) {
 const spec = reminder?.locationSpec;
 let raw = null;
 if (spec && typeof spec === "object") {
	if (spec.mode === "default" && settings?.defaultLocation?.lat != null && settings?.defaultLocation?.lon != null) {
		raw = { ...settings.defaultLocation, bortle: settings.defaultLocation.lightSettings?.bortle ?? settings.defaultLocation.bortle, equipmentMode: settings.equipmentMode };
	} else if (spec.snapshot?.lat != null && spec.snapshot?.lon != null) raw = spec.snapshot;
 }
 if (!raw) raw = reminder?.location?.lat != null ? reminder.location : settings?.location || { name: "Default", lat: 40.71, lon: -74.01 };
 const rawLat = Number(raw.lat), rawLon = Number(raw.lon);
 if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) return null;
 const lat = Math.max(-90, Math.min(90, rawLat));
 const wLon = (((rawLon + 180) % 360) + 360) % 360 - 180;
 const bortle = Math.max(1, Math.min(9, Math.round(optNum(raw.bortle) ?? optNum(reminder?.bortle) ?? optNum(settings?.bortle) ?? 5)));
 const equipmentMode = (VALID_EQUIP.has(reminder?.equipmentMode) && reminder.equipmentMode) || (VALID_EQUIP.has(raw?.equipmentMode) && raw.equipmentMode) || (VALID_EQUIP.has(settings?.equipmentMode) && settings.equipmentMode) || "naked_eye";
 return { name: String(raw.name || t("kin.rem_active_loc")), lat, lon: wLon === -180 ? 180 : wLon, tz: raw.tz || null, bortle, equipmentMode };
}
/** Format a "no window" status message respecting scan horizon or `untilIso`. */
export function formatNoWindowStatus(reminder, startMs = Date.now(), scanDaysOverride = null) {
 const scanDays = Number.isFinite(scanDaysOverride) && scanDaysOverride > 0 ? Math.round(scanDaysOverride) : (SCAN_DAYS_BY_TRIGGER[reminder?.triggerType] || 180);
 if (reminder?.recurrence === "until_date" && reminder.untilIso) {
	const untilMs = parseUntilMs(reminder.untilIso);
	if (Number.isFinite(untilMs) && untilMs < startMs + scanDays * 86400000) return t("vis.no_win_before", { date: String(reminder.untilIso).trim().slice(0, 10) });
 }
 return t("vis.no_win_days", { days: scanDays });
}
/** Resolve a target's equatorial coords and magnitude at `date` (J2000 for events/planets/stars, of-date for Sun/Moon). */
export function resolveObjEqAt(target, date, loc = null) {
 if (!target) return null;
 const low = String(target.name || target.query || "").trim().toLowerCase();
 if (target.kind === "sun" || low === "sun") return { ...sunPosition(date), mag: -26.7, kind: "sun" };
 if (target.kind === "moon" || low === "moon") {
	const moon = loc ? topocentricMoonPosition(date, loc.lat, loc.lon) : moonPosition(date);
	return { ...moon, mag: Number.isFinite(moon.mag) ? moon.mag : -12.7, kind: "moon" };
 }
 if (target.kind === "planet") {
	const p = planetPositions(date).find((x) => x.name.toLowerCase() === low);
	if (p) return { ...p, kind: "planet" };
 }
 if (target.eventType === "comet" && target.orbit) {
	const c = cometPosition(target.orbit, date);
	if (c) return { ...c, mag: Number.isFinite(target.mag) ? target.mag : c.mag, kind: "event", eventType: "comet" };
 }
 if (target.kind === "event") {
	const ep = resolveEventPosition(target, date, loc);
	if (ep) return { ra: ep.ra, dec: ep.dec, mag: ep.mag ?? target.mag ?? 1.5, kind: "event" };
 }
 return Number.isFinite(target.ra) && Number.isFinite(target.dec) ? { ra: target.ra, dec: target.dec, mag: target.mag ?? 4.0, kind: target.kind || "star" } : null;
}
/** Compute effective limiting magnitude and sky/weather conditions at `date` and `loc`. */
export function getLimForDate(date, loc, bortle, useLight, weatherPayload, nowMs, settings = null, selectWeatherFn = null) {
 const sun = sunPosition(date), sunH = equatorialToHorizontal(sun.ra, sun.dec, loc.lat, loc.lon, date, true, { ofDate: true });
 const moon = topocentricMoonPosition(date, loc.lat, loc.lon), moonH = equatorialToHorizontal(moon.ra, moon.dec, loc.lat, loc.lon, date, true, { ofDate: true });
 const slot = useLight && weatherPayload && selectWeatherFn ? selectWeatherFn(weatherPayload, date, nowMs) : null;
 const cloudPct = slot ? slot.cloudCoverPct : 0;
 const lim = effectiveLimitingMag({
	bortle, sunAlt: sunH.alt, moonAlt: moonH.alt, moonIllum: moon.illumination, cloudCoverPct: cloudPct,
	equipmentMode: loc.equipmentMode || settings?.equipmentMode || "naked_eye",
	useLightPollution: Boolean(useLight), useDaylight: Boolean(useLight), useWeather: Boolean(useLight && slot)
 });
 return { lim, sunAlt: sunH.alt, slot, cloudPct, weatherUncertain: Boolean(useLight && !slot) };
}
/** Count planets, DSOs, and events matching a sky region (and optionally limiting magnitude) at `dt`. */
export function countVisibleInSkyRegion(dt, { category = "any", loc, skyRegion, isDay = false, lightMag = 6.2, geomMode = false, dsoPool = [], eventPool = [], lim = null, weatherOn = false, cloudPct = 0, sampleLimit = 5 }) {
 let geomCount = 0, lightCount = 0;
 const sample = [];
 const checkList = (items, maxMag) => {
	for (const item of items) {
		const m = item.mag ?? maxMag;
		if (!geomMode && m > lightMag) continue;
		const h = equatorialToHorizontal(item.ra, item.dec, loc.lat, loc.lon, dt);
		if (!isInSkyRegion(h.az, h.alt, skyRegion)) continue;
		geomCount++;
		if (m <= lightMag) { lightCount++; if (sample.length < sampleLimit) sample.push(formatMatchedTarget(item, h, item)); }
	}
 };
 if ((!isDay || category === "planets") && (category === "planets" || category === "any")) checkList(planetPositions(dt), 99);
 if (!isDay && (category === "dsos" || category === "any")) checkList(dsoPool, 9.5);
 if (category === "events" || category === "any") {
	const geomLim = { nelm: 16, daylightFactor: 0 };
	for (const ev of eventPool) {
		if ((category === "any" && ev.eventType === "planet_highlight") || (!geomMode && isDay && ev.eventType !== "solar_eclipse")) continue;
		const evVis = evaluateEventVisibility(ev, dt, { lat: loc.lat, lon: loc.lon, lim: geomMode ? geomLim : lim, horizonOn: true, weatherOn: !geomMode && weatherOn, cloudCoverPct: cloudPct });
		if (!evVis.visible || !evVis.pos || !isInSkyRegion(evVis.az, evVis.alt, skyRegion)) continue;
		geomCount++;
		if (!geomMode || evaluateEventVisibility(ev, dt, { lat: loc.lat, lon: loc.lon, lim, horizonOn: true, weatherOn: false }).visible) {
		lightCount++;
		if (sample.length < sampleLimit) sample.push({ name: ev.name || "Event", kind: "event", id: ev.id || null, ra: evVis.pos.ra ?? null, dec: evVis.pos.dec ?? null, alt: evVis.alt, az: evVis.az, compass: evVis.compass || "" });
		}
	}
 }
 return { geomCount, lightCount, sample };
}
/** Scan forward for the next best observing window for one or more targets.
 * Uses a 10-minute step aligned to clean clock boundaries when all targets are twilight-bound
 * inner planets (Mercury) to prevent 30-minute phase aliasing from skipping short twilight windows;
 * all other target sets retain the fast 30-minute step.
 * @param {object} reminder Reminder or planner query configuration
 * @param {object} loc Resolved observer location
 * @param {number} bortle Effective Bortle class (1-9)
 * @param {number} startMs Scan start epoch ms
 * @param {number} nowMs Current reference epoch ms
 * @param {object|null} catalogs Loaded astronomical catalogs
 * @param {object|null} weatherPayload Open-Meteo hourly weather payload
 * @param {object|null} settings User settings fallback
 * @param {object} [opts] Optional `{ scanDays, selectWeatherFn, searchObjectsFn }`
 * @returns {object|null} Best observing window descriptor or null if none found
 */
export function computeTargetWindow(
 reminder, loc, bortle, startMs, nowMs, catalogs, weatherPayload, settings,
 { scanDays = SCAN_DAYS_BY_TRIGGER.object_best_vis, selectWeatherFn = null, searchObjectsFn = defaultSearchObject } = {}
) {
 const resolvedTargets = [];
 for (const rt of normalizeReminderTargets(reminder)) {
	let target = Number.isFinite(rt.ra) && Number.isFinite(rt.dec) ? { kind: rt.kind || "star", name: rt.name || rt.query, id: rt.id || null, ra: rt.ra, dec: rt.dec, mag: rt.mag ?? 3.5, eventType: rt.eventType, orbit: rt.orbit } : null;
	if (!target && rt.query && catalogs) target = searchObjectsFn(rt.query, catalogs, new Date(startMs), loc) || null;
	if (target) resolvedTargets.push(target);
 }
 if (!resolvedTargets.length) return null;
 const tw = normalizeTimeWindow(reminder.timeWindow), mode = reminder.matchMode || "all";
 const needed = mode === "any" ? 1 : mode === "at_least" ? Math.max(1, Math.min(resolvedTargets.length, Math.round(Number(reminder.matchMinCount) || 1))) : resolvedTargets.length;
 const allTwilight = resolvedTargets.every(isTwilightPlanet);
 const stepMs = allTwilight ? 10 * 60000 : 30 * 60000;
 // Align twilight-planet scans to clean 10-minute clock boundaries to eliminate phase aliasing
 const scanStartMs = allTwilight ? Math.ceil(startMs / stepMs) * stepMs : startMs;
 const effDays = Math.max(1, Math.min(365, Number(scanDays) || 45));
 const evaluateAt = (timeMs) => {
	const dt = new Date(timeMs);
	if (!isDateInTimeWindow(dt, loc, tw)) return null;
	const env = getLimForDate(dt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFn);
	if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) return null;
	const matched = [];
	for (const target of resolvedTargets) {
		const isDayObj = isDaytimeObj(target);
		if (env.sunAlt > getTargetMaxSunAlt(target, Boolean(reminder.useLightSettings))) continue;
		const pos = resolveObjEqAt(target, dt, loc);
		if (!pos) continue;
		const horiz = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt, true, { ofDate: target.kind === "sun" || target.kind === "moon" });
		if (!isInSkyRegion(horiz.az, horiz.alt, reminder.skyRegion)) continue;
		const effMag = Number.isFinite(pos.mag) ? pos.mag + extinctionMag(horiz.alt) * 0.5 : null;
		if (reminder.useLightSettings && target.kind !== "constellation" && !isDayObj && effMag !== null && effMag > env.lim.nelm + 0.2) continue;
		matched.push({ target, horiz, pos, isDayObj, contrastMargin: effMag !== null ? env.lim.nelm - effMag : null });
	}
	if (matched.length < needed) return null;
	const minAlt = matched.reduce((a, it) => Math.min(a, it.horiz.alt), 90);
	const avgAlt = matched.reduce((a, it) => a + it.horiz.alt, 0) / matched.length;
	const twPen = matched.every((it) => it.isDayObj) ? 0 : Math.max(0, 18 + env.sunAlt) * 0.6;
	// Reward comfortable contrast margin over sky brightness for twilight planets so peaks avoid marginal glare
	let contrastBonus = 0;
	if (reminder.useLightSettings && matched.some((it) => isTwilightPlanet(it.target))) {
		const margins = matched.filter((it) => it.contrastMargin !== null).map((it) => it.contrastMargin);
		if (margins.length) contrastBonus = Math.min(4, Math.max(0, Math.min(...margins))) * 1.6;
	}
	return { matched, minAlt, env, score: matched.length * 100 + minAlt * 0.6 + avgAlt * 0.4 + contrastBonus - twPen - env.cloudPct * 0.2 };
 };
 let best = null;
 for (let timeMs = scanStartMs; timeMs <= startMs + effDays * 86400000; timeMs += stepMs) {
	if (best && timeMs - best.timeMs > 10 * 3600000) break;
	const cand = evaluateAt(timeMs);
	if (cand && (!best || cand.score > best.score)) best = { timeMs, ...cand };
 }
 if (!best) return null;
 const b = expandWindowBounds(best.timeMs, startMs, 12 * 3600000, 24 * 3600000, Infinity, stepMs, evaluateAt, loc, tw);
 const detail = resolvedTargets.length === 1
	? t("vis.peaks_at", { name: localizeObjectName(best.matched[0].target) || reminder.targetQuery, alt: best.matched[0].horiz.alt.toFixed(0), dir: localizeCardinal(best.matched[0].horiz.compass) })
	: t("vis.multi_visible", { names: `${best.matched.map((it) => localizeObjectName(it.target) || it.target.name).slice(0, 3).join(", ")}${best.matched.length > 3 ? "…" : ""}`, matched: best.matched.length, total: resolvedTargets.length, minAlt: best.minAlt.toFixed(0) });
 return {
	windowStartMs: b.winStartMs, peakMs: best.timeMs, eventStartMs: best.timeMs, eventEndMs: b.eventEndMs, durationHours: b.durationHours,
	detail, weatherUncertain: best.env.weatherUncertain, cloudPct: best.env.slot ? best.env.cloudPct : null,
	matchedTargets: best.matched.map((it) => formatMatchedTarget(it.target, it.horiz, it.pos)), location: loc
 };
}
/** Scan forward in 1-hour steps until at least `minCount` planets, DSOs, or events are visible. */
export function computeVisibleCountWindow(
 reminder, loc, bortle, startMs, nowMs, catalogs, dynamicEvents, weatherPayload, settings,
 { scanDays = SCAN_DAYS_BY_TRIGGER.visible_count, selectWeatherFn = null } = {}
) {
 const minCount = Math.max(1, Math.min(50, Math.round(Number(reminder.minCount) || 3)));
 const category = reminder.category || "any", stepMs = 3600000, tw = normalizeTimeWindow(reminder.timeWindow);
 const effDays = Math.max(1, Math.min(365, Number(scanDays) || 14));
 const eventPool = (category === "events" || category === "any") ? buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, days: effDays + 6 }) : [];
 const evaluateAt = (timeMs) => {
	const dt = new Date(timeMs);
	if (!isDateInTimeWindow(dt, loc, tw)) return null;
	const env = getLimForDate(dt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFn);
	if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) return null;
	const isDay = env.sunAlt > -6;
	if (category !== "events" && category !== "any" && isDay) return null;
	const res = countVisibleInSkyRegion(dt, { category, loc, skyRegion: reminder.skyRegion, isDay, lightMag: reminder.useLightSettings ? env.lim.nelm : 6.2, dsoPool: catalogs?.dsos || [], eventPool, lim: env.lim, weatherOn: Boolean(reminder.useLightSettings && env.slot), cloudPct: env.cloudPct });
	return { count: res.lightCount, env, sample: res.sample };
 };
 for (let timeMs = startMs; timeMs <= startMs + effDays * 86400000; timeMs += stepMs) {
	const first = evaluateAt(timeMs);
	if (!first || first.count < minCount) continue;
	let winEndMs = timeMs, staysAllDay = true;
	for (let nextMs = timeMs + stepMs; nextMs <= timeMs + 24 * 3600000; nextMs += stepMs) {
		const next = evaluateAt(nextMs);
		if (!next || next.count < minCount) { staysAllDay = false; break; }
		winEndMs = nextMs;
	}
	const eventEndMs = staysAllDay ? timeMs + 24 * 3600000 : clampEndToTimeWindow(winEndMs, Math.max(timeMs + stepMs, winEndMs + stepMs), loc, tw);
	return {
		windowStartMs: timeMs, peakMs: timeMs, eventStartMs: timeMs, eventEndMs,
		durationHours: Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (eventEndMs - timeMs) / 3600000)),
		detail: t("vis.count_match", { count: first.count, cat: category === "any" ? t("feas.cat_any") : (t(`planner.cat_${category}`) || category) }),
		weatherUncertain: first.env.weatherUncertain, cloudPct: first.env.slot ? first.env.cloudPct : null, matchedTargets: first.sample, location: loc
	};
 }
 return null;
}
/** Find the next visible window for a celestial event (`event_best_vis` or `event_before`). */
export function computeEventWindow(
 reminder, loc, bortle, startMs, nowMs, dynamicEvents, weatherPayload, settings, unifiedCache = null,
 { scanDays = SCAN_DAYS_BY_TRIGGER.event_best_vis, selectWeatherFn = null } = {}
) {
 const tw = normalizeTimeWindow(reminder.timeWindow), effDays = Math.max(1, Math.min(365, Number(scanDays) || 180));
 const allEvents = unifiedCache || buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, startDate: new Date(startMs - 48 * 3600000), days: effDays + 2 });
 const qText = String(reminder.eventQuery || "").trim();
 const candidates = qText ? searchEvents(allEvents, qText, { limit: 25 }) : allEvents;
 const maxHorizonMs = startMs + effDays * 86400000;
 for (const ev of candidates) {
	const baseMs = ev.date ? ev.date.getTime() : startMs + 3600000;
	if (baseMs > maxHorizonMs) continue;
	const isEc = ev.eventType === "solar_eclipse" || ev.eventType === "lunar_eclipse";
	let durationHours = ev.eventType === "solar_eclipse" ? 2.5 : ev.eventType === "lunar_eclipse" ? 4 : Math.min(MAX_TTL_HOURS, Math.max(MIN_TTL_HOURS, Number(ev.windowHours || 3)));
	const activeMs = isEc ? resolveEclipsePeakMs(ev, loc, baseMs) : baseMs;
	const eventEndMs = activeMs + durationHours * 3600000;
	if (eventEndMs <= startMs) continue;
	const isOngoing = activeMs < startMs;
	if (isOngoing && Number(reminder.searchAfterMs || 0) > activeMs) continue;
	const baseEnv = getLimForDate(new Date(isOngoing ? startMs : activeMs), loc, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFn);
	const locVis = evaluateEventForLocation(ev, { lat: loc.lat, lon: loc.lon, lim: baseEnv.lim, horizonOn: true, equipmentMode: loc.equipmentMode });
	if (!locVis.visible) continue;
	if (reminder.triggerType === "event_best_vis" && !isEc) {
		const stepMs = 30 * 60000;
		const scanStart = Math.max(startMs, ev.eventType === "comet" ? startMs : activeMs - Math.min(72, durationHours) * 1800000);
		const scanEnd = Math.min(maxHorizonMs, ev.eventType === "comet" ? startMs + 30 * 86400000 : eventEndMs);
		const evalSample = (timeMs) => {
		const dt = new Date(timeMs);
		if (!isDateInTimeWindow(dt, loc, tw)) return null;
		const env = getLimForDate(dt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFn);
		if ((reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) || (ev.eventType !== "season" && env.sunAlt > -6)) return null;
		const pos = resolveEventPosition(ev, dt, loc);
		if (!pos) return null;
		const h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt, true);
		return isInSkyRegion(h.az, h.alt, reminder.skyRegion) ? { timeMs, h, pos, env, score: h.alt - Math.max(0, 18 + env.sunAlt) * 0.6 - env.cloudPct * 0.2 } : null;
		};
		let best = null;
		for (let t = scanStart; t <= scanEnd; t += stepMs) { const s = evalSample(t); if (s && (!best || s.score > best.score)) best = s; }
		if (!best) continue;
		const b = expandWindowBounds(best.timeMs, scanStart, 12 * 3600000, 12 * 3600000, Math.min(scanEnd, eventEndMs), stepMs, evalSample, loc, tw);
		return {
		windowStartMs: b.winStartMs, peakMs: best.timeMs, eventStartMs: best.timeMs, notifyAtMs: b.winStartMs, eventEndMs: b.eventEndMs, durationHours: b.durationHours,
		detail: t("vis.peaks_at", { name: localizeEventText(ev.name), alt: best.h.alt.toFixed(0), dir: localizeCardinal(best.h.compass) }), weatherUncertain: best.env.weatherUncertain, cloudPct: best.env.slot ? best.env.cloudPct : null,
		matchedTargets: [{ name: ev.name, kind: "event", id: ev.id || null, ra: best.pos.ra, dec: best.pos.dec, alt: best.h.alt, az: best.h.az, compass: best.h.compass }], location: loc
		};
	}
	let notifyAtMs = isOngoing ? startMs : (reminder.triggerType === "event_before" ? Math.max(startMs, activeMs - Math.max(5, Number(reminder.leadMinutes) || 30) * 60000) : activeMs);
	const eventStartMs = isOngoing ? startMs : activeMs;
	const remHours = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (eventEndMs - notifyAtMs) / 3600000));
	const checkDt = new Date(eventStartMs);
	if (tw.enabled) {
		if (!isDateInTimeWindow(checkDt, loc, tw)) continue;
		const clamped = clampWakeIntoTimeWindow(notifyAtMs, eventStartMs, locOffsetMin(checkDt, loc), tw);
		if (clamped === null) continue;
		notifyAtMs = Math.max(startMs, clamped);
	}
	const pos = resolveEventPosition(ev, checkDt, loc);
	let h = null;
	if (pos) { h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, checkDt, true); if (!isInSkyRegion(h.az, h.alt, reminder.skyRegion)) continue; }
	const env = getLimForDate(checkDt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFn);
	if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) continue;
	return {
		windowStartMs: eventStartMs, peakMs: eventStartMs, eventStartMs, notifyAtMs, eventEndMs, durationHours: remHours,
		detail: `${localizeEventText(ev.name)} (${locVis.compass ? localizeCardinal(locVis.compass) : t("ev.reason_visible").toLowerCase()})`, weatherUncertain: env.weatherUncertain, cloudPct: env.slot ? env.cloudPct : null,
		matchedTargets: pos && h ? [{ name: ev.name, kind: "event", id: ev.id || null, ra: pos.ra, dec: pos.dec, alt: h.alt, az: h.az, compass: h.compass }] : [], location: loc
	};
 }
 return null;
}
/** Unified single-window visibility computation shared by backend reminders and Visibility Planner. */
export function computeNextWindow(
 query,
 { startMs = null, nowMs = Date.now(), settings = {}, cats = null, dynamicEvents = null, weatherPayload = null, unifiedCache = null, scanDays = null, selectWeatherFn = null, searchObjectsFn = defaultSearchObject } = {}
) {
 const loc = resolveReminderLocation(query, settings);
 if (!loc) return null;
 const qB = optNum(query.bortle), bortle = qB !== null ? Math.max(1, Math.min(9, Math.round(qB))) : loc.bortle;
 const effStartMs = Number.isFinite(startMs) ? startMs : Math.max(nowMs + 60000, Number(query.searchAfterMs || 0));
 const effDays = Number.isFinite(scanDays) && scanDays > 0 ? Math.max(1, Math.min(365, scanDays)) : (SCAN_DAYS_BY_TRIGGER[query.triggerType] || 180);
 if (query.triggerType === "object_best_vis") return computeTargetWindow(query, loc, bortle, effStartMs, nowMs, cats, weatherPayload, settings, { scanDays: effDays, selectWeatherFn, searchObjectsFn });
 if (query.triggerType === "visible_count") return computeVisibleCountWindow(query, loc, bortle, effStartMs, nowMs, cats, dynamicEvents, weatherPayload, settings, { scanDays: effDays, selectWeatherFn });
 return computeEventWindow(query, loc, bortle, effStartMs, nowMs, dynamicEvents, weatherPayload, settings, unifiedCache, { scanDays: effDays, selectWeatherFn });
}
