/** @file Catalog TSV parsers (`stars`, `dso`, `cities`), hybrid core + Amateur Pack loader and location/obj resolvers */
import { debugLog } from "./kin_cli.js";
import { inspectLocalPackFiles, ensurePackFiles, resolveActivePackSource } from "./pack_manager.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { STARS_CORE_TSV } from "../screen/data_stars.js";
import { DSO_CORE_TSV } from "../screen/data_dso.js";
import { CONSTELLATIONS } from "../screen/data_constellations.js";
import { CITIES_CORE } from "../screen/data_cities.js";
import { TRIVIA } from "../screen/data_trivia.js";
import { normalizeSearchText, searchCitiesWithFuzzy, searchObjectsWithFuzzy } from "../screen/search_utils.js";
import { parseCitiesTsv, parseStarsTsv, parseDsoTsv, parseTriviaTsv, lonDeltaDeg } from "../screen/shared_utils.js";
import { cometPosition } from "../screen/astro.js";
export { parseCitiesTsv, parseStarsTsv, parseDsoTsv };
/** Load core catalogs and optionally merge runtime TSV packs @param {obj} [opts] Loader opts @returns {Promise<obj>} Merged catalogs */
export async function loadAllCatalogs({ includeAmateur = true, includeAmateurStars = includeAmateur, includeAmateurDso = includeAmateur, includeCities = true, includeTrivia = false, autoDownload = true, settings = null, fetchFn = fetch } = {}) {
 let stars = parseStarsTsv(STARS_CORE_TSV, "core"), dsos = parseDsoTsv(DSO_CORE_TSV, "core"), cities = CITIES_CORE, trivia = TRIVIA, amateurLoaded = false, citiesPackLoaded = false;
 const constellations = CONSTELLATIONS.map((c) => ({ ...c, lore: c.lore || `${c.en || c.name} (${c.name}) — one of the 88 official IAU constellations.`, kind: "constellation", type: "IAU Constellation", credit: PACK_CONFIG.credits.constellations }));
 const requestedKeys = [["amateur_stars", includeAmateurStars], ["amateur_dso", includeAmateurDso], ["cities", includeCities], ["trivia", includeTrivia]].filter(([, v]) => v).map(([k]) => k);
 if (requestedKeys.length) {
	let valid = {};
	const readLocal = async () => { try { return (await inspectLocalPackFiles(requestedKeys, (await resolveActivePackSource({ settings, fetchFn }))?.manifest)).valid; } catch (err) { debugLog("resolve_source_fallback", { error: err.message }); return {}; } };
	if (autoDownload) { try { valid = (await ensurePackFiles({ keys: requestedKeys, settings, fetchFn })).texts || {}; } catch (err) { debugLog("auto_download_fallback", { error: err.message }); valid = await readLocal(); } }
	else valid = await readLocal();
	if (valid.amateur_stars) { stars = stars.concat(parseStarsTsv(valid.amateur_stars, "amateur")); amateurLoaded = true; }
	if (valid.amateur_dso) { dsos = dsos.concat(parseDsoTsv(valid.amateur_dso, "amateur")); amateurLoaded = true; }
	if (valid.cities) { const parsedCities = parseCitiesTsv(valid.cities); if (parsedCities.length) { cities = parsedCities; citiesPackLoaded = true; } }
	if (valid.trivia) trivia = { ...TRIVIA, ...parseTriviaTsv(valid.trivia) };
 }
 return { stars, dsos, constellations, cities, trivia, amateurLoaded, citiesPackLoaded };
}
/** Search a cities array with accent-folding and fuzzy fallback @param {Array<obj>} cities City catalog array @param {str} [query] Search query str @param {num} [limit] Maximum results to return @returns {Array<obj>} Matching city records */
export function searchCitiesList(cities, query = "", limit = 15) { return searchCitiesWithFuzzy(cities, query, { limit }).results; }
/** Find the nearest city's IANA timezone within ~0.05° (handling ±180° International Date Line wraparound) @param {num} lat Latitude deg @param {num} lon Longitude deg @param {Array<obj>} [cities] Cities catalog @returns {str|null} Matched IANA timezone or null */
function backfillCityTz(lat, lon, cities = []) {
 if (!Number.isFinite(lat) || !Number.isFinite(lon) || !cities.length) return null;
 let best = null, bestD = Infinity;
 for (const c of cities) {
	if (!c.tz) continue;
	const dLat = Math.abs(c.lat - lat), dLon = lonDeltaDeg(c.lon, lon), d = dLat + dLon;
	if (dLat < 0.05 && dLon < 0.05 && d < bestD) { bestD = d; best = c.tz; }
 }
 return best;
}
const clampCoordLat = (v) => Math.max(-90, Math.min(90, Number(v)));
const clampCoordLon = (v) => { const n = (((Number(v) + 180) % 360) + 360) % 360 - 180; return n === -180 ? 180 : n; };
/** Clamp a numeric Bortle class into `[1, 9]` @param {any} val Raw Bortle input @param {num} [fallback] def Bortle class @returns {num} Clamped integer Bortle class */
const clampBortle = (val, fallback = 5) => { const n = Number(val); return Number.isFinite(n) ? Math.max(1, Math.min(9, Math.round(n))) : fallback; };
/** Resolve observer location from coords, city, preset, `"default"`, or settings @param {obj} [input] Input @param {obj|null} [settings] Settings @param {Array<obj>} [cities] Cities @returns {obj} */
export function resolveLocation(input = {}, settings = null, cities = []) {
 const buildLoc = (name, rawLat, rawLon, rawTz, rawBortle, fbBortle = 5, lightSettings) => {
	const lat = clampCoordLat(rawLat), lon = clampCoordLon(rawLon);
	return { name, lat, lon, tz: rawTz || backfillCityTz(lat, lon, cities), bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : rawBortle, fbBortle), ...(lightSettings !== undefined ? { lightSettings: lightSettings || null } : {}) };
 };
 if (Number.isFinite(input.lat) && Number.isFinite(input.lon)) {
	const lat = clampCoordLat(input.lat), lon = clampCoordLon(input.lon);
	return buildLoc(input.location || `${lat.toFixed(2)}, ${lon.toFixed(2)}`, lat, lon, null, settings?.bortle ?? 5, 5);
 }
 if (input.location) {
	const q = normalizeSearchText(input.location);
	if (q === "default") {
		const def = settings?.defaultLocation;
		if (!def || !Number.isFinite(def.lat) || !Number.isFinite(def.lon)) throw new Error("No default location is configured yet. Open Stargazer's Location panel to set a Default Location first.");
		return buildLoc(def.name || "Default Location", def.lat, def.lon, def.tz, def.bortle ?? settings?.bortle ?? 4, 4, def.lightSettings);
	}
	const pMatch = q ? (settings?.presets || []).find((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && normalizeSearchText(p.name).includes(q)) : null;
	if (pMatch) return buildLoc(pMatch.name, pMatch.lat, pMatch.lon, pMatch.tz, pMatch.bortle ?? settings?.bortle ?? 5, 5, pMatch.lightSettings);
	const m = searchCitiesList(cities, input.location, 1)[0];
	if (m) return { name: [m.n, m.s, m.cn || m.c].filter(Boolean).join(", "), lat: clampCoordLat(m.lat), lon: clampCoordLon(m.lon), tz: m.tz || null, bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : m.b, 5) };
 }
 if (settings?.location && Number.isFinite(settings.location.lat) && Number.isFinite(settings.location.lon)) {
	return buildLoc(settings.location.name || "Saved Location", settings.location.lat, settings.location.lon, settings.location.tz, settings.bortle ?? 4, 4);
 }
 return { name: "Flagstaff Dark Sky (Default Fallback)", lat: 35.2, lon: -111.65, tz: "America/Phoenix", bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : 3, 3) };
}
/** Fuzzy/multi-name search across loaded catalogs & comets @param {str} query Query @param {obj} catalogs Catalogs @param {Date} [date] Time @param {num} [limit] Max @param {obj} [visOpts] Vis ctx @returns {Array<obj>} */
export function searchCelestialObjects(query, catalogs, date = new Date(), limit = 5, visOpts = {}) {
 return searchObjectsWithFuzzy(query, catalogs, date, { ...visOpts, showHidden: true, limit }).map((x) => x.obj);
}
/** Attach active COBS comets from `cache/events.json` onto a loaded catalogs bundle @param {obj} catalogs Loaded catalogs obj @param {obj|null} dynamicEvents Cached events payload @param {Date|null} [date] Optional eval date for live ephemeris fields @returns {obj} Updated catalogs obj */
export function attachDynamicComets(catalogs, dynamicEvents, date = null) {
 if (!catalogs || !dynamicEvents?.comets?.length) return catalogs;
 const updMs = Date.parse(dynamicEvents.updatedAt || "");
 catalogs.comets = dynamicEvents.comets.map((cm) => {
	if (!cm?.orbit) return null;
	if (!date) return { kind: "event", eventType: "comet", name: cm.name, designation: cm.designation || cm.name, orbit: cm.orbit, mag: cm.mag };
	const pos = cometPosition(cm.orbit, date); if (!pos) return null;
	const perihMs = cm.perihelion ? Date.parse(cm.perihelion) : NaN, cmUpdMs = cm.updatedAt ? Date.parse(cm.updatedAt) : updMs;
	const far = Number.isFinite(cmUpdMs) && Math.abs(date.getTime() - cmUpdMs) > 10 * 86400000;
	return { kind: "event", eventType: "comet", id: `event:comet:${String(cm.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, name: /^comet\s/i.test(cm.name || "") ? cm.name : `Comet ${cm.name}`, designation: cm.designation || cm.name, alts: cm.designation ? [cm.designation] : [], orbit: cm.orbit, ...pos, mag: far && Number.isFinite(pos.mag) ? pos.mag : (Number.isFinite(cm.mag) ? cm.mag : pos.mag), date: Number.isFinite(perihMs) ? new Date(perihMs) : null, credit: "COBS Comet Observation Database (cobs.si)" };
 }).filter(Boolean);
 return catalogs;
}
