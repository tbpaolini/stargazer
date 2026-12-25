/** @file Backend Kin reminders scheduler: persistence, schedule delegation to visibility_engine, overcast deferral, and 30-day expired cleanup */
import { filesGetJson, filesGetJsonSafe, filesPut, enqueueWrite, kinTell, debugLog } from "./kin_cli.js";
import { writeDebugLog } from "./debug_logger.js";
import { loadAllCatalogs, searchCelestialObjects, attachDynamicComets } from "./catalog_loader.js";
import { getCachedEvents } from "./events_updater.js";
import { fetchAndCacheWeather, selectWeatherFromPayload } from "./weather.js";
import { buildUnifiedEvents, resolveIanaOffsetMinutes, formatDateTimeInTz, formatUtcOffset } from "../screen/events_engine.js";
import { isInSkyRegion, normalizeReminderTargets } from "../screen/reminder_feasibility.js";
import {
 MAX_TTL_HOURS, MIN_TTL_HOURS, OVERCAST_CLOUD_PCT, SCAN_DAYS_BY_TRIGGER,
 resolveReminderLocation, formatNoWindowStatus, getLimForDate, computeNextWindow
} from "../screen/visibility_engine.js";
import {
 REMINDERS_PATH, EXPIRED_RETENTION_MS, parseUntilMs, isReminderExpired, optNum,
 normalizeTimeWindow, clampWakeIntoTimeWindow, lonDeltaDeg
} from "../screen/shared_utils.js";
export {
 isInSkyRegion, REMINDERS_PATH, EXPIRED_RETENTION_MS, isReminderExpired,
 MAX_TTL_HOURS, MIN_TTL_HOURS, OVERCAST_CLOUD_PCT, SCAN_DAYS_BY_TRIGGER,
 resolveReminderLocation, formatNoWindowStatus
};
export const MAX_REMINDERS = 100;
const REMINDER_BACKOFF_MS = [15 * 60000, 60 * 60000, 6 * 3600000, 24 * 3600000];
const MAX_REMINDER_FAILURES = 5;
/** Load stored Kin reminders from `state/kin_reminders.json`. */
export async function loadReminders() {
 const rd = await filesGetJsonSafe(REMINDERS_PATH);
 if (!rd.ok) throw new Error(`Failed to read ${REMINDERS_PATH}: ${rd.stderr || rd.code}`);
 return rd.data && Array.isArray(rd.data.reminders) ? rd.data : { version: 1, reminders: [] };
}
/** Persist reminders up to MAX_REMINDERS into `state/kin_reminders.json`. */
export async function saveReminders(store) {
 const list = Array.isArray(store?.reminders) ? store.reminders.slice(0, MAX_REMINDERS) : [];
 await filesPut(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: list });
}
/** Remove reminders whose expiration timestamp is at least 30 days old. */
export function pruneExpiredReminders(reminders = [], nowMs = Date.now()) {
 const kept = []; let removedCount = 0;
 for (const r of reminders) {
	if (!r) continue;
	const expMs = r.expiredAtMs != null ? Number(r.expiredAtMs) : NaN;
	if (isReminderExpired(r, nowMs) && Number.isFinite(expMs) && expMs > 0 && nowMs - expMs >= EXPIRED_RETENTION_MS) removedCount++;
	else kept.push(r);
 }
 return { kept, removedCount };
}
/** Build No Window Patch @param {*} reminder @param {*} startMs @param {*} prefix @returns {*} */
function buildNoWindowPatch(reminder, startMs, prefix = "") {
 const msg = formatNoWindowStatus(reminder, startMs);
 return { nextWakeIso: null, nextEventIso: null, nextEventEndIso: null, detail: null, lastStatus: prefix ? `${prefix}; ${msg}` : msg };
}
/** Backend Search Object @param {*} query @param {*} catalogs @param {*} refDate @param {*} loc @returns {*} */
function backendSearchObject(query, catalogs, refDate, loc) {
 return searchCelestialObjects(query, catalogs, refDate, 1, { lat: loc.lat, lon: loc.lon })[0] || null;
}
/** Compute next observing window and `--next` wake time for one reminder. */
export function computeNextReminderWindow(reminder, { nowMs = Date.now(), settings = {}, cats = null, dynamicEvents = null, weatherPayload = null, unifiedCache = null } = {}) {
 const loc = resolveReminderLocation(reminder, settings);
 if (!loc) return null;
 const startMs = Math.max(nowMs + 60000, Number(reminder.searchAfterMs || 0));
 const res = computeNextWindow(reminder, { startMs, nowMs, settings, cats, dynamicEvents, weatherPayload, unifiedCache, selectWeatherFn: selectWeatherFromPayload, searchObjectsFn: backendSearchObject });
 if (!res) return null;
 if (reminder.recurrence === "until_date" && reminder.untilIso) {
	const untilMs = parseUntilMs(reminder.untilIso);
	if (Number.isFinite(untilMs) && res.eventStartMs > untilMs) return null;
 }
 const delivery = reminder.delivery || "soon", leadMs = delivery === "soon" ? 40 * 60000 : delivery === "now" ? 2 * 60000 : 60 * 60000;
 let wakeMs = Math.max(nowMs + 60000, (res.notifyAtMs ?? res.eventStartMs) - leadMs);
 const tw = normalizeTimeWindow(reminder.timeWindow);
 if (tw.enabled) {
	const off = loc.tz ? (resolveIanaOffsetMinutes(loc.tz, new Date(res.eventStartMs)) ?? 0) : 0;
	const clamped = clampWakeIntoTimeWindow(wakeMs, res.eventStartMs, off, tw);
	if (clamped !== null) wakeMs = Math.max(nowMs + 60000, clamped);
 }
 let ttlHours = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, Number(res.durationHours || 2)));
 if (delivery === "soon" && ttlHours < 2) ttlHours = 2;
 return { nextEventIso: new Date(res.eventStartMs).toISOString(), nextEventEndIso: new Date(res.eventEndMs).toISOString(), nextWakeIso: new Date(wakeMs).toISOString(), ttlHours: Number(ttlHours.toFixed(2)), detail: res.detail, weatherUncertain: Boolean(res.weatherUncertain) };
}
/** Find the earliest pending `nextWakeIso` across all enabled reminders. */
export function getEarliestNextWakeIso(reminders = [], nowMs = Date.now()) {
 let minMs = Infinity;
 for (const r of reminders) {
	if (!r || !r.enabled || r.status === "paused" || !r.nextWakeIso) continue;
	const ms = Date.parse(r.nextWakeIso);
	if (Number.isFinite(ms) && ms < minMs) minMs = ms;
 }
 return Number.isFinite(minMs) ? new Date(Math.max(nowMs + 120000, minMs)).toISOString() : null;
}
/** Format Event Time For Location @param {*} evMs @param {*} loc @returns {*} */
function formatEventTimeForLocation(evMs, loc) {
 const dt = new Date(evMs), off = loc?.tz ? resolveIanaOffsetMinutes(loc.tz, dt) : null;
 if (off !== null) return `${formatDateTimeInTz(dt, off, { includeDate: true, includeTime: true, includeYear: true })} ${formatUtcOffset(off)}`;
 return `${dt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
/** Prune expired reminders (>30d), recompute schedules, and deliver due `kin tell` reminders. */
export async function processDueReminders({ nowMs = Date.now(), fetchFn = fetch, tellFn = kinTell, forceRecompute = false, forceWeatherRefresh = false } = {}) {
 const store = await loadReminders(), rawReminders = store.reminders || [];
 if (!rawReminders.length) return { fired: 0, deferred: 0, failed: 0, pruned: 0, checked: 0, earliestNextWakeIso: null };
 const preStamped = rawReminders.map((r) => {
	if (!r) return r;
	const untilMs = parseUntilMs(r.untilIso);
	if (r.recurrence === "until_date" && Number.isFinite(untilMs) && nowMs > untilMs && !(r.expiredAtMs > 0)) return { ...r, enabled: false, status: "expired", expiredAtMs: untilMs, nextWakeIso: null, lastStatus: r.lastStatus || "Expired" };
	return r;
 });
 const { kept: reminders, removedCount: pruned } = pruneExpiredReminders(preStamped, nowMs);
 let changed = pruned > 0;
 if (!reminders.length) {
	if (changed) await saveReminders({ reminders });
	return { fired: 0, deferred: 0, failed: 0, pruned, checked: 0, earliestNextWakeIso: null };
 }
 const settings = (await filesGetJson("state/settings.json")) || {}, enabledList = reminders.filter((r) => r && r.enabled);
 const needsAmateurStars = enabledList.some((r) => r.triggerType === "object_best_vis" && normalizeReminderTargets(r).some((t) => !Number.isFinite(t.ra)));
 const needsAmateurDso = needsAmateurStars || enabledList.some((r) => r.triggerType === "visible_count" && (r.category === "dsos" || r.category === "any" || !r.category));
 const cats = await loadAllCatalogs({ includeAmateurStars: needsAmateurStars, includeAmateurDso: needsAmateurDso, includeCities: false, autoDownload: false, settings, fetchFn });
 const dynamicEvents = await getCachedEvents();
 attachDynamicComets(cats, dynamicEvents);
 const weatherByLoc = new Map(), unifiedByLoc = new Map();
 const lonKey = (lon) => (lonDeltaDeg(lon, -180) === 0 ? 180 : (((Number(lon) + 180) % 360) + 360) % 360 - 180).toFixed(1);
 const getWeatherForLoc = async (loc) => {
	const lk = `${Number(loc.lat).toFixed(1)},${lonKey(loc.lon)}`;
	if (weatherByLoc.has(lk)) return weatherByLoc.get(lk);
	let wp = null;
	try { wp = await fetchAndCacheWeather(loc.lat, loc.lon, { forceRefresh: Boolean(forceWeatherRefresh), fetchFn }); } catch (err) { debugLog("rem_weather_warn", { error: err.message }); }
	weatherByLoc.set(lk, wp); return wp;
 };
 let fired = 0, deferred = 0, failed = 0;
 for (const r of reminders) {
	if (!r) continue;
	if (!r.createdAtMs) { r.createdAtMs = nowMs; changed = true; }
	if (!r.enabled) continue;
	const loc = resolveReminderLocation(r, settings);
	if (!loc) { r.enabled = false; r.status = "paused"; r.lastStatus = "Invalid coordinates"; changed = true; continue; }
	const weatherPayload = r.useLightSettings ? await getWeatherForLoc(loc) : null, untilMs = parseUntilMs(r.untilIso);
	if (r.recurrence === "until_date" && Number.isFinite(untilMs) && nowMs > untilMs) { r.enabled = false; r.status = "expired"; r.expiredAtMs = r.expiredAtMs || nowMs; r.nextWakeIso = null; r.lastStatus = "Expired"; changed = true; continue; }
	if (r.recurrence === "count" && Number(r.remainingCount) <= 0) { r.enabled = false; r.status = "expired"; r.expiredAtMs = r.expiredAtMs || nowMs; r.nextWakeIso = null; r.lastStatus = "Completed"; changed = true; continue; }
	const isEv = r.triggerType === "event_before" || r.triggerType === "event_best_vis";
	const getUnified = () => {
		if (!isEv) return null;
		const startMs = Math.max(nowMs + 60000, Number(r.searchAfterMs || 0)), uk = `${loc.lat.toFixed(1)},${lonKey(loc.lon)},${Math.floor(startMs / 86400000)}`;
		if (!unifiedByLoc.has(uk)) unifiedByLoc.set(uk, buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, startDate: new Date(startMs - 48 * 3600000), days: 182 }));
		return unifiedByLoc.get(uk);
	};
	const existingWakeMs = r.nextWakeIso ? Date.parse(r.nextWakeIso) : NaN;
	if (!Number.isFinite(existingWakeMs) || (forceRecompute && existingWakeMs > nowMs + 120000)) {
		const scanStartMs = Math.max(nowMs + 60000, Number(r.searchAfterMs || 0));
		Object.assign(r, computeNextReminderWindow(r, { nowMs, settings, cats, dynamicEvents, weatherPayload, unifiedCache: getUnified() }) || buildNoWindowPatch(r, scanStartMs));
		changed = true; if (!r.nextWakeIso) continue;
	}
	const wakeMs = Date.parse(r.nextWakeIso);
	if (Number.isFinite(wakeMs) && wakeMs <= nowMs + 90000) {
		const evMs = Date.parse(r.nextEventIso || r.nextWakeIso), evEndMs = Date.parse(r.nextEventEndIso || "") || (evMs + 2 * 3600000);
		if (!Number.isFinite(evMs) || (evEndMs < nowMs && evMs < nowMs - 2 * 3600000)) {
		r.searchAfterMs = nowMs + 60000;
		const nextWin = computeNextReminderWindow(r, { nowMs, settings, cats, dynamicEvents, weatherPayload, unifiedCache: getUnified() });
		Object.assign(r, nextWin ? { ...nextWin, lastStatus: "Missed stale window; rescheduled" } : buildNoWindowPatch(r, r.searchAfterMs, "Missed stale window"));
		changed = true; continue;
		}
		const env = getLimForDate(new Date(evMs), loc, optNum(r.bortle) ?? loc.bortle ?? 5, r.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFromPayload);
		if (r.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) {
		r.searchAfterMs = evMs + 6 * 3600000;
		const dw = computeNextReminderWindow(r, { nowMs, settings, cats, dynamicEvents, weatherPayload, unifiedCache: getUnified() });
		Object.assign(r, dw ? { ...dw, lastStatus: `Deferred (${env.cloudPct}% overcast)` } : buildNoWindowPatch(r, r.searchAfterMs, `Deferred (${env.cloudPct}% overcast)`));
		deferred++; changed = true; continue;
		}
		const cloudTxt = env.slot ? `${env.cloudPct}% clouds (${env.slot.rating})` : "clear sky assumed (beyond forecast)";
		const fact = `Stargazer Reminder (${r.title || r.targetQuery || r.eventQuery || r.triggerType}): ${r.detail || "Sky target ready"} for ${loc.name} around ${formatEventTimeForLocation(evMs, loc)}. Conditions: ${cloudTxt}.`;
		const isGroup = r.destination?.type === "group" && typeof r.destination.groupId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(r.destination.groupId);
		const safeKinId = typeof r.kinId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(r.kinId) ? r.kinId : null;
		const reachOut = r.delivery === "memory" ? null : ((isGroup || !safeKinId) && r.delivery === "now" ? "soon" : (r.delivery || "soon"));
		const safeRemId = String(r.id || "0").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 30);
		const tellRes = await tellFn(fact, { kinId: safeKinId, groupId: isGroup ? r.destination.groupId : null, key: `sg_rem_${safeRemId}`, ttlHours: r.ttlHours || 2, reachOut, mode: "auto" });
		if (tellRes.ok) {
		fired++; r.failCount = 0; r.lastFailAtMs = null; r.firedCount = (r.firedCount || 0) + 1;
		r.lastFiredIso = new Date(nowMs).toISOString(); r.lastStatus = `Sent (${reachOut || "memory"})`;
		if (r.recurrence === "once") { r.enabled = false; r.status = "expired"; r.expiredAtMs = nowMs; r.nextWakeIso = null; }
		else if (r.recurrence === "count") { r.remainingCount = Math.max(0, Number(r.remainingCount || 1) - 1); if (r.remainingCount <= 0) { r.enabled = false; r.status = "expired"; r.expiredAtMs = nowMs; r.nextWakeIso = null; } }
		if (r.enabled) {
			r.status = "active"; r.searchAfterMs = Math.max(evMs, Date.parse(r.nextEventEndIso || "") || evMs) + 3600000;
			Object.assign(r, computeNextReminderWindow(r, { nowMs: nowMs + 60000, settings, cats, dynamicEvents, weatherPayload, unifiedCache: getUnified() }) || buildNoWindowPatch(r, r.searchAfterMs));
		}
		} else {
		failed++; r.failCount = Number(r.failCount || 0) + 1; r.lastFailAtMs = nowMs;
		const errText = String(tellRes.stderr || tellRes.error || tellRes.code || "delivery error");
		const isCredits = tellRes.errorKind === "credits_exhausted" || tellRes.statusCode === 402 || /402|credit|exhausted|rate_limited|circuit_open/i.test(errText);
		if (r.failCount >= MAX_REMINDER_FAILURES) { r.enabled = false; r.status = "paused"; r.nextWakeIso = null; r.lastStatus = `Paused after ${r.failCount} failures: ${errText.slice(0, 120)}`; }
		else {
			const baseDelay = REMINDER_BACKOFF_MS[Math.min(r.failCount - 1, REMINDER_BACKOFF_MS.length - 1)];
			const delayMs = isCredits ? Math.max(60 * 60000, baseDelay) : baseDelay;
			r.nextWakeIso = new Date(nowMs + delayMs).toISOString();
			r.lastStatus = `Delivery failed (${r.failCount}/${MAX_REMINDER_FAILURES}, retry in ${Math.round(delayMs / 60000)}m): ${errText.slice(0, 100)}`;
		}
		await writeDebugLog(["reminders", "errors"], "reminder_delivery_failed", { id: r.id, title: r.title, failCount: r.failCount, error: errText, nextWakeIso: r.nextWakeIso });
		}
		changed = true;
	}
 }
 let finalReminders = reminders;
 if (changed) {
	const updatedById = new Map(reminders.map((r) => [r.id, r])), prunedIds = new Set(rawReminders.filter((r) => !updatedById.has(r.id)).map((r) => r.id));
	await enqueueWrite(REMINDERS_PATH, (prev) => {
		const latest = Array.isArray(prev?.reminders) ? prev.reminders : [];
		finalReminders = latest.filter((cur) => cur && !prunedIds.has(cur.id)).map((cur) => (updatedById.has(cur.id) ? updatedById.get(cur.id) : cur)).slice(0, MAX_REMINDERS);
		return { version: 1, updatedAtMs: Date.now(), reminders: finalReminders };
	});
 }
 if (fired || deferred || failed || pruned) await writeDebugLog("reminders", "reminders_processed", { fired, deferred, failed, pruned, checked: finalReminders.length });
 return { fired, deferred, failed, pruned, checked: finalReminders.length, earliestNextWakeIso: getEarliestNextWakeIso(finalReminders, nowMs) };
}
