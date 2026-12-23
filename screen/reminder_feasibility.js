/** @file Shared astronomical feasibility & sky-region validation helper for Screen UI and Backend reminders */
import { equatorialToHorizontal, sunPosition, effectiveLimitingMag } from "./astro.js";
import { buildUnifiedEvents, evaluateEventForLocation, resolveEventPosition, searchEvents } from "./events_engine.js";
import { searchObjectsWithFuzzy } from "./search_utils.js";
import { optNum as strictOptNum, parseUntilMs, normalizeTimeWindow, formatTimeWindowLabel } from "./shared_utils.js";
import { resolveObjEqAt, isDaytimeObj, isDateInTimeWindow, resolveEclipsePeakMs, countVisibleInSkyRegion } from "./visibility_engine.js";
const optNum = (val) => { const n = strictOptNum(val); return n === null ? NaN : n; };
/* Sky Region & Target Normalization Helpers */
export const SKY_CARDINAL_BOUNDS = {
 N: [337.5, 22.5], NE: [22.5, 67.5], E: [67.5, 112.5], SE: [112.5, 157.5],
 S: [157.5, 202.5], SW: [202.5, 247.5], W: [247.5, 292.5], NW: [292.5, 337.5]
};
/** Test if horizontal coords fall inside an enabled reminder sky region (handling 0/360 wrap). */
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
		kind: t.kind || null, id: t.id || null, ra: strictOptNum(t.ra), dec: strictOptNum(t.dec),
		mag: strictOptNum(t.mag), eventType: t.eventType || null, orbit: t.orbit || null
		});
	}
 }
 if (!list.length) {
	const q = String(reminder.targetQuery || "").trim();
	if (q || strictOptNum(reminder.ra) !== null) {
		list.push({
		query: q || "Target", name: q || "Target", kind: reminder.objectKind || null, id: reminder.objectId || null,
		ra: strictOptNum(reminder.ra), dec: strictOptNum(reminder.dec), mag: strictOptNum(reminder.mag), eventType: null, orbit: null
		});
	}
 }
 return list;
}
function estimateObjectMaxAlt(obj, latDeg, nowMs) {
 const isMoving = obj.kind === "sun" || obj.kind === "moon" || obj.kind === "planet" || obj.eventType === "comet";
 if (!isMoving && Number.isFinite(obj.dec)) return 90 - Math.abs(latDeg - obj.dec);
 let maxAlt = -90;
 const step = obj.eventType === "comet" ? 5 : 15;
 for (let d = 0; d < 365; d += step) {
	const pos = resolveObjEqAt(obj, new Date(nowMs + d * 86400000));
	if (pos) maxAlt = Math.max(maxAlt, 90 - Math.abs(latDeg - pos.dec));
 }
 return maxAlt;
}
/* Pre-Save Astronomical Feasibility Verification */
/** Evaluate if a reminder or query is astronomically achievable at its resolved location. */
export function checkReminderFeasibility(
 reminder,
 { loc = { name: "Active Location", lat: 35.2, lon: -111.65 }, bortle = 4, equipmentMode = "naked_eye", cats = null, dynamicEvents = null, nowMs = Date.now() } = {}
) {
 const hardErrors = [], softWarnings = [], resolvedTargets = [];
 const lat = Number(loc?.lat), lon = Number(loc?.lon), locName = loc.name || `lat ${lat.toFixed(1)}°`;
 if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
	return { ok: false, hardErrors: ["Location coordinates are missing or invalid."], softWarnings, resolvedTargets };
 }
 if (reminder.recurrence === "count" && !(Number(reminder.remainingCount) >= 1)) hardErrors.push("Repeat count must be at least 1.");
 let untilMs = NaN;
 if (reminder.recurrence === "until_date") {
	untilMs = parseUntilMs(reminder.untilIso);
	if (!Number.isFinite(untilMs)) hardErrors.push("Choose a valid 'Until date'.");
	else if (untilMs < nowMs) hardErrors.push("The chosen 'Until date' is already in the past.");
 }
 const untilDays = Number.isFinite(untilMs) && untilMs >= nowMs ? Math.max(1, Math.ceil((untilMs - nowMs) / 86400000)) : 365;
 const horizonDays = Math.min(365, untilDays), hasShortUntil = reminder.recurrence === "until_date" && Number.isFinite(untilMs) && untilDays < 365;
 if (reminder.skyRegion?.enabled) {
	const minAlt = optNum(reminder.skyRegion.minAlt), maxAlt = optNum(reminder.skyRegion.maxAlt);
	if (Number.isFinite(minAlt) && Number.isFinite(maxAlt) && minAlt > maxAlt) hardErrors.push("Sky region Min Altitude cannot exceed Max Altitude.");
	if (Number.isFinite(minAlt) && (minAlt < 0 || minAlt > 89.5)) hardErrors.push("Sky region Min Altitude must be between 0° and 89°.");
 }
 const tw = normalizeTimeWindow(reminder.timeWindow);
 if (tw.enabled && tw.startMin === tw.endMin) hardErrors.push("Time window start and end times cannot be identical.");
 const inTw = (dt) => isDateInTimeWindow(dt, loc, tw);
 const reqMinAlt = reminder.skyRegion?.enabled && Number.isFinite(optNum(reminder.skyRegion.minAlt)) ? Math.max(0, Number(reminder.skyRegion.minAlt)) : 0.5;
 const rB = strictOptNum(reminder.bortle), effBortle = rB !== null ? rB : (strictOptNum(bortle) ?? 4);
 const effEquip = reminder?.equipmentMode || loc?.equipmentMode || equipmentMode || "naked_eye";
 const darkLim = effectiveLimitingMag({ bortle: effBortle, sunAlt: -24, moonAlt: -30, moonIllum: 0, cloudCoverPct: 0, equipmentMode: effEquip, useLightPollution: Boolean(reminder.useLightSettings), useDaylight: Boolean(reminder.useLightSettings), useWeather: false });
 const type = reminder.triggerType || "object_best_vis";
 if (type === "object_best_vis") {
	const rawTargets = normalizeReminderTargets(reminder);
	if (!rawTargets.length) return { ok: false, hardErrors: ["Select at least one celestial object."], softWarnings, resolvedTargets };
	const mode = reminder.matchMode || "all";
	const needed = mode === "any" ? 1 : mode === "at_least" ? Math.max(1, Math.min(rawTargets.length, Math.round(Number(reminder.matchMinCount) || 1))) : rawTargets.length;
	let riseCapable = 0;
	for (const rt of rawTargets) {
		let resolved = Number.isFinite(rt.ra) && Number.isFinite(rt.dec) ? { ...rt, name: rt.name || rt.query } : null;
		if (!resolved && cats) {
		const hit = searchObjectsWithFuzzy(rt.query, cats, new Date(nowMs), { lat, lon, showHidden: true, limit: 1 })[0];
		if (hit?.obj) resolved = { ...hit.obj, query: rt.query, name: hit.obj.name || hit.obj.messier || hit.obj.id || rt.query };
		}
		if (!resolved) { hardErrors.push(`Could not find celestial object "${rt.query}" in Stargazer's catalogs.`); continue; }
		resolvedTargets.push(resolved);
		const maxAlt = estimateObjectMaxAlt(resolved, lat, nowMs);
		if (maxAlt < reqMinAlt) {
		if (rawTargets.length === 1 || mode === "all") hardErrors.push(`${resolved.name} never rises to ${reqMinAlt.toFixed(0)}° from ${locName} (max altitude ${maxAlt.toFixed(1)}°).`);
		} else {
		riseCapable++;
		if (maxAlt < 10) softWarnings.push(`${resolved.name} barely skims the horizon from ${loc.name || "this location"} (max ${maxAlt.toFixed(1)}° altitude).`);
		}
		if (reminder.useLightSettings && Number.isFinite(resolved.mag) && !isDaytimeObj(resolved) && resolved.kind !== "constellation" && resolved.mag > darkLim.nelm + 0.25) {
		softWarnings.push(`${resolved.name} (mag ${resolved.mag.toFixed(1)}) is fainter than your Bortle ${effBortle} (${effEquip}) dark-sky limit (${darkLim.nelm.toFixed(1)}).`);
		}
	}
	if (!hardErrors.length && riseCapable < needed) hardErrors.push(`Only ${riseCapable} of ${rawTargets.length} selected objects ever rise above ${reqMinAlt.toFixed(0)}° at ${loc.name || "this location"} (need ${needed}).`);
	if (!hardErrors.length && resolvedTargets.length && (needed > 1 || reminder.skyRegion?.enabled || hasShortUntil || tw.enabled)) {
		const hasFast = resolvedTargets.some((t) => t.kind === "moon" || t.eventType === "comet");
		const dayStep = hasFast ? 1 : (reminder.skyRegion?.enabled || tw.enabled) ? 3 : 5;
		const hourStep = (reminder.skyRegion?.enabled || tw.enabled) ? 0.5 : 1;
		const allDay = resolvedTargets.every(isDaytimeObj);
		let sawDarkInTw = !tw.enabled || allDay;
		const scanRange = (startDay, endDay) => {
		for (let day = startDay; day <= endDay; day += dayStep) {
			for (let hr = 0; hr < 24; hr += hourStep) {
			const tMs = nowMs + day * 86400000 + hr * 3600000;
			if (hasShortUntil && endDay === horizonDays && tMs > untilMs) continue;
			const dt = new Date(tMs);
			if (!inTw(dt)) continue;
			const s = sunPosition(dt), sunAlt = equatorialToHorizontal(s.ra, s.dec, lat, lon, dt, true, { ofDate: true }).alt;
			if (!allDay && sunAlt > -6) continue;
			sawDarkInTw = true;
			let count = 0;
			for (const obj of resolvedTargets) {
				if (!isDaytimeObj(obj) && sunAlt > -6) continue;
				const pos = resolveObjEqAt(obj, dt, { lat, lon });
				if (!pos) continue;
				const h = equatorialToHorizontal(pos.ra, pos.dec, lat, lon, dt, true, { ofDate: obj.kind === "sun" || obj.kind === "moon" });
				if (isInSkyRegion(h.az, h.alt, reminder.skyRegion)) count++;
			}
			if (count >= needed) return true;
			}
		}
		return false;
		};
		if (!scanRange(0, horizonDays)) {
		if (hasShortUntil && scanRange(horizonDays, 365)) softWarnings.push(`No matching observing window occurs before ${reminder.untilIso} from ${loc.name || "this location"}.`);
		else if (tw.enabled && !sawDarkInTw) hardErrors.push(`Configured time window (${formatTimeWindowLabel(tw)}) only covers daylight hours, when ${resolvedTargets[0].name} cannot be observed.`);
		else hardErrors.push(needed > 1 ? `No date over the next 365 days has at least ${needed} of the selected objects simultaneously visible in your chosen region/time window from ${loc.name || "this location"}.` : `${resolvedTargets[0].name} never enters your configured region/time window from ${loc.name || "this location"}.`);
		}
	}
 } else if (type === "event_before" || type === "event_best_vis") {
	const q = String(reminder.eventQuery || reminder.targetQuery || "").trim();
	if (!q) return { ok: false, hardErrors: ["Enter an event name to watch for."], softWarnings, resolvedTargets };
	const all = buildUnifiedEvents(new Date(nowMs), { lat, lon, dynamicEvents, startDate: new Date(nowMs - 48 * 3600000), days: horizonDays + 2 });
	const matches = searchEvents(all, q, { limit: 20 }).filter((ev) => {
		const baseMs = ev.date ? ev.date.getTime() : nowMs + 3600000;
		const winH = ev.eventType === "solar_eclipse" ? 2.5 : ev.eventType === "lunar_eclipse" ? 4 : Number(ev.windowHours || 3);
		return baseMs + winH * 3600000 > nowMs && (!hasShortUntil || baseMs <= untilMs);
	});
	if (!matches.length) softWarnings.push(`No upcoming events matching "${q}" found ${hasShortUntil ? `before ${reminder.untilIso}` : "in the next 365 days"}.`);
	else {
		const localMatches = matches.filter((ev) => evaluateEventForLocation(ev, { lat, lon, lim: darkLim, horizonOn: true }).visible);
		if (!localMatches.length) {
		const first = matches[0];
		if (first.eventType === "solar_eclipse" || first.eventType === "lunar_eclipse") hardErrors.push(`"${first.name}" is not visible from ${loc.name || "this location"}.`);
		else softWarnings.push(`No upcoming "${q}" window reaches observable elevation from ${loc.name || "this location"} ${hasShortUntil ? `before ${reminder.untilIso}` : "in the next 365 days"}.`);
		} else if (reminder.skyRegion?.enabled || tw.enabled) {
		let regionHits = 0, twHits = 0;
		for (const ev of localMatches) {
			const checkMs = Math.max(nowMs, resolveEclipsePeakMs(ev, { lat, lon }, ev.date ? ev.date.getTime() : nowMs)), checkDt = new Date(checkMs);
			if (!inTw(checkDt)) continue;
			twHits++;
			const pos = resolveEventPosition(ev, checkDt, { lat, lon });
			if (!pos || isInSkyRegion(equatorialToHorizontal(pos.ra, pos.dec, lat, lon, checkDt, true).az, equatorialToHorizontal(pos.ra, pos.dec, lat, lon, checkDt, true).alt, reminder.skyRegion)) { regionHits++; break; }
		}
		if (tw.enabled && twHits === 0) hardErrors.push(`No matching "${q}" event falls within your configured time window (${formatTimeWindowLabel(tw)}) at ${loc.name || "this location"}.`);
		else if (regionHits === 0) hardErrors.push(`No matching "${q}" event enters your configured sky region from ${loc.name || "this location"}.`);
		}
	}
 } else if (type === "visible_count") {
	const minC = Math.round(Number(reminder.minCount) || 0), cat = reminder.category || "any";
	if (minC < 1) hardErrors.push("Minimum visible count must be at least 1.");
	else if (cat === "planets" && minC > 8) hardErrors.push(`At most 8 planets (incl. Pluto) can be observed from Earth (requested ${minC}).`);
	else if (cat === "dsos" && cats?.dsos?.length && minC > cats.dsos.length) hardErrors.push(`Requested ${minC} deep-sky objects, but only ${cats.dsos.length} exist in loaded catalogs.`);
	else if (reminder.skyRegion?.enabled || reminder.useLightSettings || tw.enabled) {
		const scanDays = Math.min(horizonDays, 30);
		const eventPool = (cat === "events" || cat === "any") ? buildUnifiedEvents(new Date(nowMs), { lat, lon, dynamicEvents, days: scanDays + 5 }) : [];
		const lightMag = reminder.useLightSettings ? darkLim.nelm : 6.2;
		const dsoPool = (cat === "dsos" || cat === "any") ? (cats?.dsos || []).filter((d) => (d.mag ?? 9.5) <= lightMag + (reminder.skyRegion?.enabled ? 12 : 0)) : [];
		let geomMax = 0, lightMax = 0;
		for (let d = 0; d <= scanDays && (geomMax < minC || lightMax < minC); d += 3) {
		for (let hr = 0; hr < 24 && (geomMax < minC || lightMax < minC); hr += 2) {
			const dt = new Date(nowMs + d * 86400000 + hr * 3600000);
			if (!inTw(dt)) continue;
			const sunPos = sunPosition(dt), sunAlt = equatorialToHorizontal(sunPos.ra, sunPos.dec, lat, lon, dt, true, { ofDate: true }).alt;
			if (cat !== "events" && sunAlt > -6) continue;
			const counts = countVisibleInSkyRegion(dt, { category: cat, loc: { lat, lon }, skyRegion: reminder.skyRegion, isDay: sunAlt > -6, lightMag, geomMode: true, dsoPool, eventPool, lim: darkLim, sampleLimit: 0 });
			if (counts.geomCount > geomMax) geomMax = counts.geomCount;
			if (counts.lightCount > lightMax) lightMax = counts.lightCount;
		}
		}
		if (reminder.skyRegion?.enabled && geomMax < minC) hardErrors.push(`Sampled skies never contain ${minC} visible ${cat === "any" ? "objects/events" : cat} inside your configured sky region from ${loc.name || "this location"} (peak ${geomMax}).`);
		else if (lightMax < minC) softWarnings.push(`Sampled clear skies only reached ${lightMax} of ${minC} ${cat === "any" ? "objects/events" : cat}${reminder.useLightSettings ? ` under Bortle ${effBortle} (${effEquip})` : ""}.`);
	} else if (effBortle >= 8 && effEquip === "naked_eye" && minC > 15) {
		softWarnings.push(`Finding ${minC}+ naked-eye targets simultaneously under Bortle ${effBortle} may rarely or never trigger.`);
	}
 }
 return { ok: hardErrors.length === 0, hardErrors, softWarnings, resolvedTargets };
}
