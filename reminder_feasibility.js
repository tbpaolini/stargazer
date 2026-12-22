/** @file Shared astronomical feasibility & sky-region validation helper for Screen UI and Backend reminders */
import {
 equatorialToHorizontal,
 sunPosition,
 moonPosition,
 planetPositions,
 cometPosition,
 effectiveLimitingMag,
 findLocalSolarEclipse,
 findLocalLunarEclipse
} from "./astro.js";
import { buildUnifiedEvents, evaluateEventForLocation, evaluateEventVisibility, resolveEventPosition, searchEvents, resolveIanaOffsetMinutes } from "./events_engine.js";
import { searchObjectsWithFuzzy } from "./search_utils.js";
import { optNum as strictOptNum, normalizeTimeWindow, formatTimeWindowLabel, getLocalMinutesOfDay, isMinutesInTimeWindow } from "./shared_utils.js";
const optNum = (val) => { const n = strictOptNum(val); return n === null ? NaN : n; };
/* Sky Region & Target Normalization Helpers */
export const SKY_CARDINAL_BOUNDS = {
 N: [337.5, 22.5], NE: [22.5, 67.5], E: [67.5, 112.5], SE: [112.5, 157.5],
 S: [157.5, 202.5], SW: [202.5, 247.5], W: [247.5, 292.5], NW: [292.5, 337.5]
};
/** Test if horizontal coords fall inside an enabled reminder sky region (handling 0/360 wrap) @param {num} azDeg az deg (0..360) @param {num} altDeg alt deg (-90..90) @param {obj|null|undef} skyRegion Region config obj @returns {bool} True when coords satisfy alt & az sector bounds */
export function isInSkyRegion(azDeg, altDeg, skyRegion) {
 if (!Number.isFinite(azDeg) || !Number.isFinite(altDeg)) return false;
 if (!skyRegion || !skyRegion.enabled) return altDeg > 0;
 const minAltVal = optNum(skyRegion.minAlt), maxAltVal = optNum(skyRegion.maxAlt);
 const minAlt = Number.isFinite(minAltVal) ? minAltVal : 0;
 const maxAlt = Number.isFinite(maxAltVal) ? maxAltVal : 90;
 if (altDeg < minAlt || altDeg > maxAlt) return false;
 let minAz = optNum(skyRegion.minAz), maxAz = optNum(skyRegion.maxAz);
 if (skyRegion.mode === "cardinal" && SKY_CARDINAL_BOUNDS[skyRegion.cardinal]) {
	[minAz, maxAz] = SKY_CARDINAL_BOUNDS[skyRegion.cardinal];
 }
 if (!Number.isFinite(minAz) || !Number.isFinite(maxAz)) return true;
 const az = ((azDeg % 360) + 360) % 360;
 const a0 = ((minAz % 360) + 360) % 360;
 const a1 = ((maxAz % 360) + 360) % 360;
 return a0 === a1 ? true : a0 <= a1 ? az >= a0 && az <= a1 : az >= a0 || az <= a1;
}
/** Normalize single-target (v1) and multi-target (v2) reminder entries into a uniform array @param {obj} reminder Reminder record or draft obj @returns {Array<{query:str,name:str,kind:str|null,id:str|null,ra:num|null,dec:num|null,mag:num|null,eventType:str|null,orbit:obj|null}>} Target descriptors */
export function normalizeReminderTargets(reminder = {}) {
 const list = [];
 if (Array.isArray(reminder.targets) && reminder.targets.length > 0) {
	for (const t of reminder.targets) {
	 if (!t || typeof t !== "object") continue;
	 const query = String(t.query || t.name || t.id || "").trim();
	 if (!query && !Number.isFinite(t.ra)) continue;
	 list.push({
		query: query || t.name || "Target",
		name: String(t.name || query || "Target").trim(),
		kind: t.kind || null,
		id: t.id || null,
		ra: strictOptNum(t.ra),
		dec: strictOptNum(t.dec),
		mag: strictOptNum(t.mag),
		eventType: t.eventType || null,
		orbit: t.orbit || null
	 });
	}
 }
 if (!list.length) {
	const q = String(reminder.targetQuery || "").trim();
	if (q || strictOptNum(reminder.ra) !== null) {
	 list.push({
		query: q || "Target",
		name: q || "Target",
		kind: reminder.objectKind || null,
		id: reminder.objectId || null,
		ra: strictOptNum(reminder.ra),
		dec: strictOptNum(reminder.dec),
		mag: strictOptNum(reminder.mag),
		eventType: null,
		orbit: null
	 });
	}
 }
 return list;
}
function resolveObjAt(obj, dt) {
 const low = String(obj.name || obj.query || "").trim().toLowerCase();
 if (obj.kind === "sun" || low === "sun") return { ...sunPosition(dt), mag: -26.7, kind: "sun" };
 if (obj.kind === "moon" || low === "moon") { const m = moonPosition(dt); return { ...m, mag: Number.isFinite(m.mag) ? m.mag : -12.7, kind: "moon" }; }
 if (obj.kind === "planet") {
	const p = planetPositions(dt).find((x) => x.name.toLowerCase() === low);
	if (p) return { ...p, kind: "planet" };
 }
 if (obj.eventType === "comet" && obj.orbit) {
	const c = cometPosition(obj.orbit, dt);
	if (c) return { ...c, mag: Number.isFinite(obj.mag) ? obj.mag : c.mag, kind: "event", eventType: "comet" };
 }
 if (Number.isFinite(obj.ra) && Number.isFinite(obj.dec)) {
	return { ra: obj.ra, dec: obj.dec, mag: obj.mag ?? 4.0, kind: obj.kind || "star" };
 }
 return null;
}
function estimateObjectMaxAlt(obj, latDeg, nowMs) {
 const isMoving = obj.kind === "sun" || obj.kind === "moon" || obj.kind === "planet" || obj.eventType === "comet";
 if (!isMoving && Number.isFinite(obj.dec)) {
	return 90 - Math.abs(latDeg - obj.dec);
 }
 let maxAlt = -90;
 const step = obj.eventType === "comet" ? 5 : 15;
 for (let d = 0; d < 365; d += step) {
	const dt = new Date(nowMs + d * 86400000);
	const pos = resolveObjAt(obj, dt);
	if (!pos) continue;
	const mAlt = 90 - Math.abs(latDeg - pos.dec);
	if (mAlt > maxAlt) maxAlt = mAlt;
 }
 return maxAlt;
}
/* Pre-Save Astronomical Feasibility Verification */
/** Evaluate if a reminder is astronomically and logically achievable at its resolved location; Distinguishes hard impossibilities (`hardErrors`) from non-blocking warnings (`softWarnings`) @param {obj} reminder Candidate reminder payload @param {obj} [opts] Astronomical context @param {obj} [opts.loc] Resolved `{ name,lat,lon,bortle,equipmentMode }` @param {num} [opts.bortle] Bortle scale 1..9 @param {str} [opts.equipmentMode] Optics tier (`naked_eye` | `amateur` | `long_exposure`) @param {obj|null} [opts.cats] Loaded celestial catalogs (`stars`, `dsos`, `constellations`, `comets`) @param {obj|null} [opts.dynamicEvents] Cached dynamic USNO/COBS events @param {num} [opts.nowMs] Now ms @returns {{ok:bool,hardErrors:str[],softWarnings:str[],resolvedTargets:Array<obj>}} Feasibility report */
export function checkReminderFeasibility(
 reminder,
 { loc = { name: "Active Location", lat: 35.2, lon: -111.65 }, bortle = 4, equipmentMode = "naked_eye", cats = null, dynamicEvents = null, nowMs = Date.now() } = {}
) {
 const hardErrors = [];
 const softWarnings = [];
 const lat = Number(loc?.lat), lon = Number(loc?.lon);
 if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
	hardErrors.push("Location coordinates are missing or invalid.");
	return { ok: false, hardErrors, softWarnings, resolvedTargets: [] };
 }
 if (reminder.recurrence === "count" && !(Number(reminder.remainingCount) >= 1)) {
	hardErrors.push("Repeat count must be at least 1.");
 }
 let untilMs = NaN;
 if (reminder.recurrence === "until_date") {
	const s = String(reminder.untilIso || "").trim();
	untilMs = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T23:59:59.999Z`) : Date.parse(s);
	if (!Number.isFinite(untilMs)) hardErrors.push("Choose a valid 'Until date'.");
	else if (untilMs < nowMs) hardErrors.push("The chosen 'Until date' is already in the past.");
 }
 const untilDays = Number.isFinite(untilMs) && untilMs >= nowMs ? Math.max(1, Math.ceil((untilMs - nowMs) / 86400000)) : 365;
 const horizonDays = Math.min(365, untilDays);
 const hasShortUntil = reminder.recurrence === "until_date" && Number.isFinite(untilMs) && untilDays < 365;
 if (reminder.skyRegion?.enabled) {
	const minAlt = optNum(reminder.skyRegion.minAlt), maxAlt = optNum(reminder.skyRegion.maxAlt);
	if (Number.isFinite(minAlt) && Number.isFinite(maxAlt) && minAlt > maxAlt) {
	 hardErrors.push("Sky region Min Altitude cannot exceed Max Altitude.");
	}
	if (Number.isFinite(minAlt) && (minAlt < 0 || minAlt > 89.5)) {
	 hardErrors.push("Sky region Min Altitude must be between 0° and 89°.");
	}
 }
 const tw = normalizeTimeWindow(reminder.timeWindow);
 if (tw.enabled && tw.startMin === tw.endMin) {
	hardErrors.push("Time window start and end times cannot be identical.");
 }
 const offAt = (dt) => (loc?.tz ? (resolveIanaOffsetMinutes(loc.tz, dt) ?? 0) : 0);
 const inTw = (dt) => !tw.enabled || isMinutesInTimeWindow(getLocalMinutesOfDay(dt, offAt(dt)), tw);
 const reqMinAlt = reminder.skyRegion?.enabled && Number.isFinite(optNum(reminder.skyRegion.minAlt)) ? Math.max(0, Number(reminder.skyRegion.minAlt)) : 0.5;
 const rB = strictOptNum(reminder.bortle);
 const effBortle = rB !== null ? rB : (strictOptNum(bortle) ?? 4);
 const effEquip = reminder?.equipmentMode || loc?.equipmentMode || equipmentMode || "naked_eye";
 const darkLim = effectiveLimitingMag({
	bortle: effBortle,
	sunAlt: -24,
	moonAlt: -30,
	moonIllum: 0,
	cloudCoverPct: 0,
	equipmentMode: effEquip,
	useLightPollution: Boolean(reminder.useLightSettings),
	useDaylight: Boolean(reminder.useLightSettings),
	useWeather: false
 });
 const resolvedTargets = [];
 const type = reminder.triggerType || "object_best_vis";
 if (type === "object_best_vis") {
	const rawTargets = normalizeReminderTargets(reminder);
	if (!rawTargets.length) {
	 hardErrors.push("Select at least one celestial object.");
	 return { ok: false, hardErrors, softWarnings, resolvedTargets };
	}
	const mode = reminder.matchMode || "all";
	const needed = mode === "any" ? 1 : mode === "at_least" ? Math.max(1, Math.min(rawTargets.length, Math.round(Number(reminder.matchMinCount) || 1))) : rawTargets.length;
	const riseCapable = [];
	for (const rt of rawTargets) {
	 let resolved = Number.isFinite(rt.ra) && Number.isFinite(rt.dec) ? { ...rt, name: rt.name || rt.query } : null;
	 if (!resolved && cats) {
		const hit = searchObjectsWithFuzzy(rt.query, cats, new Date(nowMs), { lat, lon, showHidden: true, limit: 1 })[0];
		if (hit?.obj) {
		 resolved = { ...hit.obj, query: rt.query, name: hit.obj.name || hit.obj.messier || hit.obj.id || rt.query };
		}
	 }
	 if (!resolved) {
		hardErrors.push(`Could not find celestial object "${rt.query}" in Stargazer's catalogs.`);
		continue;
	 }
	 resolvedTargets.push(resolved);
	 const maxAlt = estimateObjectMaxAlt(resolved, lat, nowMs);
	 if (maxAlt < reqMinAlt) {
		if (rawTargets.length === 1 || mode === "all") {
		 hardErrors.push(`${resolved.name} never rises to ${reqMinAlt.toFixed(0)}° from ${loc.name || `lat ${lat.toFixed(1)}°`} (max altitude ${maxAlt.toFixed(1)}°).`);
		}
	 } else {
		riseCapable.push({ resolved, maxAlt });
		if (maxAlt < 10) {
		 softWarnings.push(`${resolved.name} barely skims the horizon from ${loc.name || "this location"} (max ${maxAlt.toFixed(1)}° altitude).`);
		}
	 }
	 if (reminder.useLightSettings && Number.isFinite(resolved.mag) && resolved.kind !== "sun" && resolved.kind !== "moon" && resolved.kind !== "constellation") {
		if (resolved.mag > darkLim.nelm + 0.25) {
		 softWarnings.push(`${resolved.name} (mag ${resolved.mag.toFixed(1)}) is fainter than your Bortle ${effBortle} (${effEquip}) dark-sky limit (${darkLim.nelm.toFixed(1)}).`);
		}
	 }
	}
	if (!hardErrors.length && riseCapable.length < needed) {
	 hardErrors.push(`Only ${riseCapable.length} of ${rawTargets.length} selected objects ever rise above ${reqMinAlt.toFixed(0)}° at ${loc.name || "this location"} (need ${needed}).`);
	}
	// Fine overlap/sky-region scan over bounded horizon (uses 30-min steps when skyRegion is enabled or fast targets exist)
	if (!hardErrors.length && resolvedTargets.length && (needed > 1 || reminder.skyRegion?.enabled || hasShortUntil || tw.enabled)) {
	 const hasFastTarget = resolvedTargets.some((t) => t.kind === "moon" || t.eventType === "comet");
	 const dayStep = hasFastTarget ? 1 : (reminder.skyRegion?.enabled || tw.enabled) ? 3 : 5;
	 const hourStep = (reminder.skyRegion?.enabled || tw.enabled) ? 0.5 : 1;
	 const allDayObjects = resolvedTargets.every((t) => {
		const ln = String(t.name || "").toLowerCase();
		return t.kind === "sun" || t.kind === "moon" || ln === "venus";
	 });
	 let sawDarkInTw = !tw.enabled || allDayObjects;
	 const scanRange = (startDay, endDay) => {
		for (let day = startDay; day <= endDay; day += dayStep) {
		 for (let hr = 0; hr < 24; hr += hourStep) {
			const tMs = nowMs + day * 86400000 + hr * 3600000;
			if (hasShortUntil && endDay === horizonDays && tMs > untilMs) continue;
			const dt = new Date(tMs);
			if (!inTw(dt)) continue;
			const s = sunPosition(dt);
			const sunAlt = equatorialToHorizontal(s.ra, s.dec, lat, lon, dt, true, { ofDate: true }).alt;
			if (!allDayObjects && sunAlt > -6) continue;
			sawDarkInTw = true;
			let count = 0;
			for (const obj of resolvedTargets) {
			 const ln = String(obj.name || "").toLowerCase();
			 const isDay = obj.kind === "sun" || obj.kind === "moon" || ln === "venus";
			 if (!isDay && sunAlt > -6) continue;
			 const pos = resolveObjAt(obj, dt);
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
		const laterOk = hasShortUntil ? scanRange(horizonDays, 365) : false;
		if (laterOk) {
		 softWarnings.push(`No matching observing window occurs before ${reminder.untilIso} from ${loc.name || "this location"}.`);
		} else if (tw.enabled && !sawDarkInTw) {
		 hardErrors.push(`Configured time window (${formatTimeWindowLabel(tw)}) only covers daylight hours, when ${resolvedTargets[0].name} cannot be observed.`);
		} else {
		 hardErrors.push(
			needed > 1
			 ? `No date over the next 365 days has at least ${needed} of the selected objects simultaneously visible in your chosen region/time window from ${loc.name || "this location"}.`
			 : `${resolvedTargets[0].name} never enters your configured region/time window from ${loc.name || "this location"}.`
		 );
		}
	 }
	}
 } else if (type === "event_before" || type === "event_best_vis") {
	const q = String(reminder.eventQuery || reminder.targetQuery || "").trim();
	if (!q) {
	 hardErrors.push("Enter an event name to watch for.");
	 return { ok: false, hardErrors, softWarnings, resolvedTargets };
	}
	const all = buildUnifiedEvents(new Date(nowMs), { lat, lon, dynamicEvents, startDate: new Date(nowMs - 48 * 3600000), days: horizonDays + 2 });
	const matches = searchEvents(all, q, { limit: 20 }).filter((ev) => {
	 const baseMs = ev.date ? ev.date.getTime() : nowMs + 3600000;
	 const winH = ev.eventType === "solar_eclipse" ? 2.5 : ev.eventType === "lunar_eclipse" ? 4 : Number(ev.windowHours || 3);
	 const endMs = baseMs + winH * 3600000;
	 if (endMs <= nowMs) return false;
	 if (hasShortUntil && baseMs > untilMs) return false;
	 return true;
	});
	if (!matches.length) {
	 softWarnings.push(`No upcoming events matching "${q}" found ${hasShortUntil ? `before ${reminder.untilIso}` : "in the next 365 days"}.`);
	} else {
	 const localMatches = matches.filter((ev) => evaluateEventForLocation(ev, { lat, lon, lim: darkLim, horizonOn: true }).visible);
	 if (!localMatches.length) {
		const first = matches[0];
		if (first.eventType === "solar_eclipse" || first.eventType === "lunar_eclipse") {
		 hardErrors.push(`"${first.name}" is not visible from ${loc.name || "this location"}.`);
		} else {
		 softWarnings.push(`No upcoming "${q}" window reaches observable elevation from ${loc.name || "this location"} ${hasShortUntil ? `before ${reminder.untilIso}` : "in the next 365 days"}.`);
		}
	 } else if (reminder.skyRegion?.enabled || tw.enabled) {
		let regionHits = 0;
		let twHits = 0;
		for (const ev of localMatches) {
		 let checkMs = ev.date ? ev.date.getTime() : nowMs;
		 if (ev.eventType === "solar_eclipse") {
			const ec = findLocalSolarEclipse(ev.date || new Date(nowMs), lat, lon);
			if (ec.visibleLocally) checkMs = ec.localPeakDate.getTime();
		 } else if (ev.eventType === "lunar_eclipse") {
			const le = findLocalLunarEclipse(ev.date || new Date(nowMs), lat, lon);
			if (le.visibleLocally) checkMs = le.localPeakDate.getTime();
		 }
		 if (checkMs < nowMs) checkMs = nowMs;
		 const checkDt = new Date(checkMs);
		 if (!inTw(checkDt)) continue;
		 twHits++;
		 const pos = resolveEventPosition(ev, checkDt);
		 if (!pos) { regionHits++; break; }
		 const h = equatorialToHorizontal(pos.ra, pos.dec, lat, lon, checkDt, true, { ofDate: ev.eventType === "solar_eclipse" || ev.eventType === "lunar_eclipse" || ev.eventType === "moon_phase" || ev.eventType === "season" });
		 if (isInSkyRegion(h.az, h.alt, reminder.skyRegion)) { regionHits++; break; }
		}
		if (tw.enabled && twHits === 0) {
		 hardErrors.push(`No matching "${q}" event falls within your configured time window (${formatTimeWindowLabel(tw)}) at ${loc.name || "this location"}.`);
		} else if (regionHits === 0) {
		 hardErrors.push(`No matching "${q}" event enters your configured sky region from ${loc.name || "this location"}.`);
		}
	 }
	}
 } else if (type === "visible_count") {
	const minC = Math.round(Number(reminder.minCount) || 0);
	const cat = reminder.category || "any";
	if (minC < 1) {
	 hardErrors.push("Minimum visible count must be at least 1.");
	} else if (cat === "planets" && minC > 8) {
	 hardErrors.push(`At most 8 planets (incl. Pluto) can be observed from Earth (requested ${minC}).`);
	} else if (cat === "dsos" && cats?.dsos?.length && minC > cats.dsos.length) {
	 hardErrors.push(`Requested ${minC} deep-sky objects, but only ${cats.dsos.length} exist in loaded catalogs.`);
	} else if (reminder.skyRegion?.enabled || reminder.useLightSettings || tw.enabled) {
	 const scanDays = Math.min(horizonDays, 30);
	 const eventsPool = (cat === "events" || cat === "any") ? buildUnifiedEvents(new Date(nowMs), { lat, lon, dynamicEvents, days: scanDays + 5 }) : [];
	 const lightMag = reminder.useLightSettings ? darkLim.nelm : 6.2;
	 const dsoPool = (cat === "dsos" || cat === "any") ? (cats?.dsos || []).filter((d) => (d.mag ?? 9.5) <= lightMag + (reminder.skyRegion?.enabled ? 12 : 0)) : [];
	 let geomMax = 0, lightMax = 0;
	 for (let d = 0; d <= scanDays; d += 3) {
		for (let hr = 0; hr < 24; hr += 2) {
		 const dt = new Date(nowMs + d * 86400000 + hr * 3600000);
		 if (!inTw(dt)) continue;
		 const sunPos = sunPosition(dt);
		 const sunAlt = equatorialToHorizontal(sunPos.ra, sunPos.dec, lat, lon, dt, true, { ofDate: true }).alt;
		 if (cat !== "events" && sunAlt > -6) continue;
		 let gCnt = 0, lCnt = 0;
		 if (cat === "planets" || cat === "any") {
			for (const p of planetPositions(dt)) {
			 const h = equatorialToHorizontal(p.ra, p.dec, lat, lon, dt);
			 if (!isInSkyRegion(h.az, h.alt, reminder.skyRegion)) continue;
			 gCnt++;
			 if (p.mag <= lightMag) lCnt++;
			}
		 }
		 if (cat === "dsos" || cat === "any") {
			for (const dso of dsoPool) {
			 const h = equatorialToHorizontal(dso.ra, dso.dec, lat, lon, dt);
			 if (!isInSkyRegion(h.az, h.alt, reminder.skyRegion)) continue;
			 gCnt++;
			 if ((dso.mag ?? 9.5) <= lightMag) lCnt++;
			}
		 }
		 if (cat === "events" || cat === "any") {
			for (const ev of eventsPool) {
			 if (cat === "any" && ev.eventType === "planet_highlight") continue;
			 const evGeom = evaluateEventVisibility(ev, dt, { lat, lon, lim: { nelm: 16, daylightFactor: 0 }, horizonOn: true, weatherOn: false });
			 if (!evGeom.visible || !evGeom.pos || !isInSkyRegion(evGeom.az, evGeom.alt, reminder.skyRegion)) continue;
			 gCnt++;
			 const evLight = evaluateEventVisibility(ev, dt, { lat, lon, lim: darkLim, horizonOn: true, weatherOn: false });
			 if (evLight.visible) lCnt++;
			}
		 }
		 if (gCnt > geomMax) geomMax = gCnt;
		 if (lCnt > lightMax) lightMax = lCnt;
		 if (geomMax >= minC && lightMax >= minC) break;
		}
		if (geomMax >= minC && lightMax >= minC) break;
	 }
	 if (reminder.skyRegion?.enabled && geomMax < minC) {
		hardErrors.push(`Sampled skies never contain ${minC} visible ${cat === "any" ? "objects/events" : cat} inside your configured sky region from ${loc.name || "this location"} (peak ${geomMax}).`);
	 } else if (lightMax < minC) {
		softWarnings.push(`Sampled clear skies only reached ${lightMax} of ${minC} ${cat === "any" ? "objects/events" : cat}${reminder.useLightSettings ? ` under Bortle ${effBortle} (${effEquip})` : ""}.`);
	 }
	} else if (effBortle >= 8 && effEquip === "naked_eye" && minC > 15) {
	 softWarnings.push(`Finding ${minC}+ naked-eye targets simultaneously under Bortle ${effBortle} may rarely or never trigger.`);
	}
 }
 return { ok: hardErrors.length === 0, hardErrors, softWarnings, resolvedTargets };
}
