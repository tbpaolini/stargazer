/** @file Dynamic celestial events updater fetching USNO eclipses/seasons/moon phases and COBS bright comets + MPC orbital elements */
import { filesGetJson, filesPut, debugLog } from "./kin_cli.js";
import { writeDebugLog } from "./debug_logger.js";
import { readResponseBytesBounded } from "./pack_manager.js";
import { julianDate } from "../screen/astro.js";
export const EVENTS_CACHE_PATH = "cache/events.json", EVENTS_SCHEMA_VERSION = 2, DEFAULT_EVENTS_MAX_AGE_DAYS = 7;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
/** Build Fetch Opts @returns {*} */
function buildFetchOpts() {
 const opts = { headers: { "User-Agent": "Stargazer-Kindroid/1.4" } };
 if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") opts.signal = AbortSignal.timeout(15000);
 return opts;
}
/** Fetch Safe @param {*} url @param {*} fetchFn @param {*} asJson @returns {Promise<*>} */
async function fetchSafe(url, fetchFn, asJson = true) {
 const res = await fetchFn(url, buildFetchOpts());
 if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
 if (typeof res.arrayBuffer === "function" || (res.body && typeof res.body.getReader === "function")) {
	const txt = (await readResponseBytesBounded(res, MAX_FEED_BYTES, url)).toString("utf8");
	return asJson ? JSON.parse(txt) : txt;
 }
 return asJson ? res.json() : res.text();
}
/** Parse Usno Utc Date Iso @param {*} year @param {*} month @param {*} day @param {*} timeStr @returns {*} */
function parseUsnoUtcDateIso(year, month, day, timeStr = "12:00") {
 const [hh = "12", mm = "00"] = String(timeStr || "12:00").split(":");
 const hNum = parseInt(hh, 10), mNum = parseInt(mm, 10);
 const d = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number.isFinite(hNum) ? hNum : 12, Number.isFinite(mNum) ? mNum : 0, 0));
 return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
const normalizeCometKey = (str) => String(str || "").toLowerCase().replace(/\s*\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
/** Parse MPC-formatted comet orbital element rows into a multi-key lookup map; Rejects malformed or non-finite orbital params (`q <= 0`, `e < 0`, `NaN` angles/dates) @param {str} text Raw MPC elements text from COBS @returns {Map<str, {orbit:obj,designation:str}>} Lookup map keyed by designation/norm. name */
export function parseMpcCometElements(text) {
 const map = new Map();
 if (!text) return map;
 const rx = /^\s*(\S+)\s+(\d{4})\s+(\d{1,2})\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)(?:\s+(\d{8}))?\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+(.+?)\s*$/;
 for (const line of String(text).split(/\r?\n/)) {
	if (!line || line.startsWith("#")) continue;
	const m = line.match(rx); if (!m) continue;
	const yr = parseInt(m[2], 10), mo = parseInt(m[3], 10), dayFrac = parseFloat(m[4]), q = parseFloat(m[5]), e = parseFloat(m[6]);
	const omegaDeg = parseFloat(m[7]), nodeDeg = parseFloat(m[8]), inclDeg = parseFloat(m[9]), H = parseFloat(m[11]), k = parseFloat(m[12]);
	const rawName = m[13].replace(/\s{2,}.*$/, "").trim(); // strip trailing citation column
	if (![yr, mo, dayFrac, q, e, omegaDeg, nodeDeg, inclDeg].every(Number.isFinite) || q <= 0 || e < 0) continue;
	const tpMs = Date.UTC(yr, mo - 1, 1) + (dayFrac - 1) * 86400000;
	if (!Number.isFinite(tpMs)) continue;
	const tpJd = julianDate(new Date(tpMs)); if (!Number.isFinite(tpJd)) continue;
	const orbit = { tpJd: Number(tpJd.toFixed(6)), q, e, omegaDeg, nodeDeg, inclDeg, H: Number.isFinite(H) ? H : null, k: Number.isFinite(k) ? k : null };
	const keys = new Set([m[1].toLowerCase(), rawName.toLowerCase(), normalizeCometKey(rawName)]);
	const slashIdx = rawName.indexOf("/");
	if (slashIdx > 0 && /^\d+[PD]/i.test(rawName.slice(0, slashIdx))) keys.add(rawName.slice(0, slashIdx).toLowerCase());
	for (const key of keys) if (key) map.set(key, { orbit, designation: rawName });
 }
 return map;
}
/** Fetch upcoming USNO eclipses/seasons/moon phases (cur + next year) and COBS bright comets @param {obj} [opts] Fetch opts (`nowDate`, `fetchFn`) @returns {Promise<obj>} norm. `version: 2` dynamic events payload */
export async function fetchDynamicEvents({ nowDate = new Date(), fetchFn = fetch } = {}) {
 const year = nowDate.getUTCFullYear(), eclipses = [], seasons = [], moonPhases = [], comets = [], sources = [], errors = [], tasks = [];
 const addSource = (label) => { if (!sources.includes(label)) sources.push(label); };
 const usnoSpecs = [
	["eclipses/solar/year?year=", "eclipses_in_year", "solar_eclipse", "event", (it) => `Solar Eclipse (${it.year}-${it.month}-${it.day})`, () => "12:00", eclipses, "USNO Eclipses", "usno_eclipses_"],
	["seasons?year=", "data", "season", "phenom", () => "Season Event", (it) => it.time || "12:00", seasons, "USNO Seasons", "usno_seasons_"],
	["moon/phases/year?year=", "phasedata", "moon_phase", "phase", () => "Moon Phase", (it) => it.time || "12:00", moonPhases, "USNO Moon Phases", "usno_moon_"]
 ];
 for (const yr of [year, year + 1]) {
	for (const [ep, field, kind, nameKey, fb, getTime, target, srcLbl, errPfx] of usnoSpecs) {
		tasks.push(fetchSafe(`https://aa.usno.navy.mil/api/${ep}${yr}`, fetchFn).then((json) => {
			for (const item of Array.isArray(json?.[field]) ? json[field] : []) {
				if (!item?.year || !item.month || !item.day) continue;
				const dateIso = parseUsnoUtcDateIso(item.year, item.month, item.day, getTime(item));
				if (dateIso) target.push({ kind, name: String(item[nameKey] || fb(item)), dateIso });
			}
			addSource(srcLbl);
		}).catch((err) => { errors.push(`${errPfx}${yr}: ${err.message}`); }));
	}
 }
 tasks.push((async () => {
	try {
		const [listRes, elemRes] = await Promise.allSettled([
			fetchSafe("https://cobs.si/api/comet_list.api?is-observed=true", fetchFn),
			fetchSafe("https://cobs.si/api/elements.api?format=mpc&is-observed=true&is-active=true", fetchFn, false)
		]);
		if (listRes.status !== "fulfilled") throw listRes.reason;
		const elemMap = elemRes.status === "fulfilled" ? parseMpcCometElements(elemRes.value) : new Map();
		if (elemRes.status !== "fulfilled") errors.push(`cobs_elements: ${elemRes.reason?.message || String(elemRes.reason)}`);
		const bright = [];
		for (const c of Array.isArray(listRes.value?.objects) ? listRes.value.objects : []) {
			if (!c || typeof c !== "object") continue;
			const mag = parseFloat(c.current_mag); if (!Number.isFinite(mag) || mag > 14) continue;
			const rawName = String(c.name || c.fullname || "Comet"), full = String(c.fullname || rawName);
			const match = elemMap.get(String(c.fullname || "").toLowerCase()) || elemMap.get(rawName.toLowerCase()) || elemMap.get(normalizeCometKey(full)) || elemMap.get(normalizeCometKey(rawName)) || null;
			bright.push({ kind: "comet", name: full, designation: String(match?.designation || c.name || c.fullname || ""), mag: Number(mag.toFixed(1)), perihelion: typeof c.perihelion_date === "string" ? c.perihelion_date : null, orbit: match ? { ...match.orbit, magFallback: Number(mag.toFixed(1)) } : null });
		}
		bright.sort((a, b) => a.mag - b.mag); comets.push(...bright.slice(0, 25)); sources.push("COBS Comet Database");
	} catch (err) { errors.push(`cobs_comets: ${err.message}`); }
 })());
 await Promise.allSettled(tasks);
 if (!sources.length) throw new Error(`All dynamic event sources failed: ${errors.join("; ")}`);
 for (const list of [eclipses, seasons, moonPhases]) list.sort((a, b) => a.dateIso.localeCompare(b.dateIso));
 return { version: EVENTS_SCHEMA_VERSION, updatedAtMs: Date.now(), updatedAtIso: new Date().toISOString(), eclipses, seasons, moonPhases, comets, sources, partialErrors: errors };
}
/** Read cached dynamic events from `cache/events.json` @returns {Promise<obj|null>} Cached dynamic events obj or null */
export async function getCachedEvents() { return filesGetJson(EVENTS_CACHE_PATH); }
/** Ret cached dynamic events when fresh and matching `EVENTS_SCHEMA_VERSION`, otherwise fetch and cache @param {obj} [opts] Refresh opts (`maxAgeDays`, `force`, `nowDate`, `fetchFn`) @returns {Promise<obj>} Fresh or cached dynamic events payload (`fromCache` flag included) */
export async function ensureFreshEvents({ maxAgeDays = DEFAULT_EVENTS_MAX_AGE_DAYS, force = false, nowDate = new Date(), fetchFn = fetch } = {}) {
 const ttlMs = Math.max(1, Math.min(90, Number(maxAgeDays) || DEFAULT_EVENTS_MAX_AGE_DAYS)) * 86400000;
 const cached = await filesGetJson(EVENTS_CACHE_PATH);
 if (!force && cached && (cached.version || 1) >= EVENTS_SCHEMA_VERSION && Number.isFinite(cached.updatedAtMs) && Date.now() - cached.updatedAtMs < ttlMs) return { ...cached, fromCache: true };
 try {
	const fresh = await fetchDynamicEvents({ nowDate, fetchFn });
	if (cached && fresh.partialErrors?.length) {
		for (const [src, key] of [["USNO Eclipses", "eclipses"], ["USNO Seasons", "seasons"], ["USNO Moon Phases", "moonPhases"], ["COBS Comet Database", "comets"]]) if (!fresh.sources.includes(src) && Array.isArray(cached[key])) fresh[key] = cached[key];
	}
	await filesPut(EVENTS_CACHE_PATH, fresh);
	debugLog("events_refreshed", { eclipses: fresh.eclipses.length, comets: fresh.comets.length, sources: fresh.sources });
	await writeDebugLog("events", "events_refreshed", { eclipses: fresh.eclipses.length, comets: fresh.comets.length, sources: fresh.sources, partialErrors: fresh.partialErrors });
	return { ...fresh, fromCache: false };
 } catch (err) {
	await writeDebugLog(["events", "errors"], "events_refresh_failed", { error: err.message, usedCache: Boolean(cached) });
	if (cached) { debugLog("events_refresh_failed_using_cache", { error: err.message }); return { ...cached, fromCache: true, refreshError: err.message }; }
	throw err;
 }
}
