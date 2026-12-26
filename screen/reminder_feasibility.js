/** @file Shared astronomical feasibility & sky-region validation helper for Screen UI and Backend reminders */
import { t, localizeObjectName, localizeEventText, localizeLocationString } from "./i18n.js";
import { equatorialToHorizontal, sunPosition, effectiveLimitingMag } from "./astro.js";
import { buildUnifiedEvents, evaluateEventForLocation, resolveEventPosition, searchEvents } from "./events_engine.js";
import { searchObjectsWithFuzzy } from "./search_utils.js";
import { optNum as strictOptNum, parseUntilMs, normalizeTimeWindow, formatTimeWindowLabel } from "./shared_utils.js";
import {
 SKY_CARDINAL_BOUNDS, isInSkyRegion, normalizeReminderTargets,
 resolveObjEqAt, isDaytimeObj, isTwilightPlanet, getTargetMaxSunAlt, isDateInTimeWindow, resolveEclipsePeakMs, countVisibleInSkyRegion
} from "./visibility_engine.js";
export { SKY_CARDINAL_BOUNDS, isInSkyRegion, normalizeReminderTargets };
const optNum = (val) => { const n = strictOptNum(val); return n === null ? NaN : n; };
/**
 * Return a display name localized for the active Screen UI language while keeping
 * Node/backend outputs strictly English (`activeLang === "en"`).
 * @param {object|null} obj Resolved celestial target descriptor
 * @returns {string} Display target name
 */
function formatTargetDisplayName(obj) {
 return localizeObjectName(obj) || obj?.name || obj?.query || "";
}
/**
 * Return a localized location name for feasibility diagnostics, falling back safely.
 * @param {object|null} loc Location descriptor
 * @param {string} fallback Fallback string when `loc.name` is empty
 * @returns {string} Display location label
 */
function formatLocationDisplayName(loc, fallback) {
 return loc?.name ? localizeLocationString(loc.name) : fallback;
}
/** Estimate Object Max Alt @param {*} obj @param {*} latDeg @param {*} nowMs @returns {*} */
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
 { loc = { name: t("kin.rem_active_loc"), lat: 35.2, lon: -111.65 }, bortle = 4, equipmentMode = "naked_eye", cats = null, dynamicEvents = null, nowMs = Date.now() } = {}
) {
 const hardErrors = [], softWarnings = [], resolvedTargets = [];
 const lat = Number(loc?.lat), lon = Number(loc?.lon), locName = formatLocationDisplayName(loc, `lat ${lat.toFixed(1)}°`);
 const locOrThis = formatLocationDisplayName(loc, t("feas.this_loc"));
 if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
	return { ok: false, hardErrors: [t("feas.invalid_coords")], softWarnings, resolvedTargets };
 }
 if (reminder.recurrence === "count" && !(Number(reminder.remainingCount) >= 1)) hardErrors.push(t("feas.repeat_min"));
 let untilMs = NaN;
 if (reminder.recurrence === "until_date") {
	untilMs = parseUntilMs(reminder.untilIso);
	if (!Number.isFinite(untilMs)) hardErrors.push(t("feas.until_invalid"));
	else if (untilMs < nowMs) hardErrors.push(t("feas.until_past"));
 }
 const untilDays = Number.isFinite(untilMs) && untilMs >= nowMs ? Math.max(1, Math.ceil((untilMs - nowMs) / 86400000)) : 365;
 const horizonDays = Math.min(365, untilDays), hasShortUntil = reminder.recurrence === "until_date" && Number.isFinite(untilMs) && untilDays < 365;
 if (reminder.skyRegion?.enabled) {
	const minAlt = optNum(reminder.skyRegion.minAlt), maxAlt = optNum(reminder.skyRegion.maxAlt);
	if (Number.isFinite(minAlt) && Number.isFinite(maxAlt) && minAlt > maxAlt) hardErrors.push(t("feas.alt_range"));
	if (Number.isFinite(minAlt) && (minAlt < 0 || minAlt > 89.5)) hardErrors.push(t("feas.alt_bounds"));
 }
 const tw = normalizeTimeWindow(reminder.timeWindow);
 if (tw.enabled && tw.startMin === tw.endMin) hardErrors.push(t("feas.tw_identical"));
 const inTw = (dt) => isDateInTimeWindow(dt, loc, tw);
 const reqMinAlt = reminder.skyRegion?.enabled && Number.isFinite(optNum(reminder.skyRegion.minAlt)) ? Math.max(0, Number(reminder.skyRegion.minAlt)) : 0.5;
 const rB = strictOptNum(reminder.bortle), effBortle = rB !== null ? rB : (strictOptNum(bortle) ?? 4);
 const effEquip = reminder?.equipmentMode || loc?.equipmentMode || equipmentMode || "naked_eye";
 const darkLim = effectiveLimitingMag({ bortle: effBortle, sunAlt: -24, moonAlt: -30, moonIllum: 0, cloudCoverPct: 0, equipmentMode: effEquip, useLightPollution: Boolean(reminder.useLightSettings), useDaylight: Boolean(reminder.useLightSettings), useWeather: false });
 const type = reminder.triggerType || "object_best_vis";
 if (type === "object_best_vis") {
	const rawTargets = normalizeReminderTargets(reminder);
	if (!rawTargets.length) return { ok: false, hardErrors: [t("feas.select_obj")], softWarnings, resolvedTargets };
	const mode = reminder.matchMode || "all";
	const needed = mode === "any" ? 1 : mode === "at_least" ? Math.max(1, Math.min(rawTargets.length, Math.round(Number(reminder.matchMinCount) || 1))) : rawTargets.length;
	let riseCapable = 0;
	for (const rt of rawTargets) {
		let resolved = Number.isFinite(rt.ra) && Number.isFinite(rt.dec) ? { ...rt, name: rt.name || rt.query } : null;
		if (!resolved && cats) {
		const hit = searchObjectsWithFuzzy(rt.query, cats, new Date(nowMs), { lat, lon, showHidden: true, limit: 1 })[0];
		if (hit?.obj) resolved = { ...hit.obj, query: rt.query, name: hit.obj.name || hit.obj.messier || hit.obj.id || rt.query };
		}
		if (!resolved) { hardErrors.push(t("feas.obj_not_found", { query: rt.query })); continue; }
		resolvedTargets.push(resolved);
		const dispName = formatTargetDisplayName(resolved);
		const maxAlt = estimateObjectMaxAlt(resolved, lat, nowMs);
		if (maxAlt < reqMinAlt) {
		if (rawTargets.length === 1 || mode === "all") hardErrors.push(t("feas.never_rises", { name: dispName, minAlt: reqMinAlt.toFixed(0), loc: locName, maxAlt: maxAlt.toFixed(1) }));
		} else {
		riseCapable++;
		if (maxAlt < 10) softWarnings.push(t("feas.barely_skims", { name: dispName, loc: locOrThis, maxAlt: maxAlt.toFixed(1) }));
		}
		if (reminder.useLightSettings && Number.isFinite(resolved.mag) && !isDaytimeObj(resolved) && resolved.kind !== "constellation" && resolved.mag > darkLim.nelm + 0.25) {
		softWarnings.push(t("feas.too_faint", { name: dispName, mag: resolved.mag.toFixed(1), bortle: effBortle, equip: effEquip, limit: darkLim.nelm.toFixed(1) }));
		}
	}
	if (!hardErrors.length && riseCapable < needed) hardErrors.push(t("feas.few_rise", { rise: riseCapable, total: rawTargets.length, minAlt: reqMinAlt.toFixed(0), loc: locOrThis, need: needed }));
	if (!hardErrors.length && resolvedTargets.length && (needed > 1 || reminder.skyRegion?.enabled || hasShortUntil || tw.enabled)) {
		const hasFast = resolvedTargets.some((tgt) => tgt.kind === "moon" || tgt.eventType === "comet");
		const hasTwilight = resolvedTargets.some(isTwilightPlanet);
		// Use finer daily/15-min stepping for twilight-bound planets (Mercury) to match computeTargetWindow parity
		const dayStep = (hasFast || hasTwilight) ? 1 : (reminder.skyRegion?.enabled || tw.enabled) ? 3 : 5;
		const hourStep = hasTwilight ? 0.25 : (reminder.skyRegion?.enabled || tw.enabled) ? 0.5 : 1;
		const useLight = Boolean(reminder.useLightSettings);
		const allDay = resolvedTargets.every(isDaytimeObj);
		const maxAllowedSunAlt = Math.max(...resolvedTargets.map((obj) => getTargetMaxSunAlt(obj, useLight)));
		let sawDarkInTw = !tw.enabled || allDay;
		const scanRange = (startDay, endDay) => {
		for (let day = startDay; day <= endDay; day += dayStep) {
			for (let hr = 0; hr < 24; hr += hourStep) {
			const tMs = nowMs + day * 86400000 + hr * 3600000;
			if (hasShortUntil && endDay === horizonDays && tMs > untilMs) continue;
			const dt = new Date(tMs);
			if (!inTw(dt)) continue;
			const s = sunPosition(dt), sunAlt = equatorialToHorizontal(s.ra, s.dec, lat, lon, dt, true, { ofDate: true }).alt;
			if (!allDay && sunAlt > maxAllowedSunAlt) continue;
			sawDarkInTw = true;
			let count = 0;
			for (const obj of resolvedTargets) {
				if (sunAlt > getTargetMaxSunAlt(obj, useLight)) continue;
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
		const firstDispName = formatTargetDisplayName(resolvedTargets[0]);
		if (hasShortUntil && scanRange(horizonDays, 365)) softWarnings.push(t("feas.no_win_before", { until: reminder.untilIso, loc: locOrThis }));
		else if (tw.enabled && !sawDarkInTw) hardErrors.push(t("feas.daylight_tw", { tw: formatTimeWindowLabel(tw), name: firstDispName }));
		else hardErrors.push(needed > 1 ? t("feas.no_multi_win", { need: needed, loc: locOrThis }) : t("feas.never_enters_win", { name: firstDispName, loc: locOrThis }));
		}
	}
 } else if (type === "event_before" || type === "event_best_vis") {
	const q = String(reminder.eventQuery || reminder.targetQuery || "").trim();
	const qDisp = localizeEventText(q);
	if (!q) return { ok: false, hardErrors: [t("feas.enter_event")], softWarnings, resolvedTargets };
	const all = buildUnifiedEvents(new Date(nowMs), { lat, lon, dynamicEvents, startDate: new Date(nowMs - 48 * 3600000), days: horizonDays + 2 });
	const matches = searchEvents(all, q, { limit: 20 }).filter((ev) => {
		const baseMs = ev.date ? ev.date.getTime() : nowMs + 3600000;
		const winH = ev.eventType === "solar_eclipse" ? 2.5 : ev.eventType === "lunar_eclipse" ? 4 : Number(ev.windowHours || 3);
		return baseMs + winH * 3600000 > nowMs && (!hasShortUntil || baseMs <= untilMs);
	});
	if (!matches.length) softWarnings.push(hasShortUntil ? t("feas.no_ev_until", { query: qDisp, until: reminder.untilIso }) : t("feas.no_ev_365", { query: qDisp }));
	else {
		const localMatches = matches.filter((ev) => evaluateEventForLocation(ev, { lat, lon, lim: darkLim, horizonOn: true }).visible);
		if (!localMatches.length) {
		const first = matches[0];
		if (first.eventType === "solar_eclipse" || first.eventType === "lunar_eclipse") hardErrors.push(t("feas.ev_not_vis", { name: localizeEventText(first.name), loc: locOrThis }));
		else softWarnings.push(hasShortUntil ? t("feas.ev_no_elev_until", { query: qDisp, loc: locOrThis, until: reminder.untilIso }) : t("feas.ev_no_elev_365", { query: qDisp, loc: locOrThis }));
		} else if (reminder.skyRegion?.enabled || tw.enabled) {
		let regionHits = 0, twHits = 0;
		for (const ev of localMatches) {
			const checkMs = Math.max(nowMs, resolveEclipsePeakMs(ev, { lat, lon }, ev.date ? ev.date.getTime() : nowMs)), checkDt = new Date(checkMs);
			if (!inTw(checkDt)) continue;
			twHits++;
			const pos = resolveEventPosition(ev, checkDt, { lat, lon });
			if (!pos || isInSkyRegion(equatorialToHorizontal(pos.ra, pos.dec, lat, lon, checkDt, true).az, equatorialToHorizontal(pos.ra, pos.dec, lat, lon, checkDt, true).alt, reminder.skyRegion)) { regionHits++; break; }
		}
		if (tw.enabled && twHits === 0) hardErrors.push(t("feas.ev_no_tw", { query: qDisp, tw: formatTimeWindowLabel(tw), loc: locOrThis }));
		else if (regionHits === 0) hardErrors.push(t("feas.ev_no_reg", { query: qDisp, loc: locOrThis }));
		}
	}
 } else if (type === "visible_count") {
	const minC = Math.round(Number(reminder.minCount) || 0), cat = reminder.category || "any";
	if (minC < 1) hardErrors.push(t("feas.min_count_1"));
	else if (cat === "planets" && minC > 8) hardErrors.push(t("feas.max_planets", { count: minC }));
	else if (cat === "dsos" && cats?.dsos?.length && minC > cats.dsos.length) hardErrors.push(t("feas.max_dsos", { count: minC, total: cats.dsos.length }));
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
		const catLbl = cat === "any" ? t("feas.cat_any") : (t(`planner.cat_${cat}`) || cat);
		if (reminder.skyRegion?.enabled && geomMax < minC) hardErrors.push(t("feas.no_count_reg", { count: minC, cat: catLbl, loc: locOrThis, peak: geomMax }));
		else if (lightMax < minC) softWarnings.push(t("feas.low_count_sky", { peak: lightMax, count: minC, cat: catLbl, env: reminder.useLightSettings ? t("feas.low_count_env", { bortle: effBortle, equip: effEquip }) : "" }));
	} else if (effBortle >= 8 && effEquip === "naked_eye" && minC > 15) {
		softWarnings.push(t("feas.high_bortle_count", { count: minC, bortle: effBortle }));
	}
 }
 return { ok: hardErrors.length === 0, hardErrors, softWarnings, resolvedTargets };
}
