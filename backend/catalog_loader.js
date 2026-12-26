/** @file Catalog TSV parsers (`stars`, `dso`, `cities`), hybrid core + Amateur Pack loader and location/obj resolvers */
import { debugLog } from "./kin_cli.js";
import { inspectLocalPackFiles, ensurePackFiles, resolveActivePackSource } from "./pack_manager.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { STARS_CORE_TSV } from "../screen/data_stars.js";
import { DSO_CORE_TSV } from "../screen/data_dso.js";
import { CONSTELLATIONS } from "../screen/data_constellations.js";
import { CITIES_CORE } from "../screen/data_cities.js";
import { TRIVIA } from "../screen/data_trivia.js";
import { normalizeSearchText, findMatchingPreset, searchCitiesWithFuzzy, searchObjectsWithFuzzy } from "../screen/search_utils.js";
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
/** Check whether a location input needs the full `cities.tsv` catalog loaded.
 * Returns `false` for explicit coordinates, omitted locations, and the `"default"` / `"current"` shortcuts.
 * @param {object} [input] Action or search input payload
 * @returns {boolean} True if named city lookup may be needed
 */
export function needsCityCatalogForLocation(input = {}) {
 if (!input || typeof input !== "object") return false;
 if (Number.isFinite(Number(input.lat)) && Number.isFinite(Number(input.lon)) && input.lat !== "" && input.lon !== "" && input.lat !== null && input.lon !== null) return false;
 if (input.location && typeof input.location === "object" && !Array.isArray(input.location)) {
	const olat = input.location.lat, olon = input.location.lon;
	if (Number.isFinite(Number(olat)) && Number.isFinite(Number(olon)) && olat !== "" && olon !== "" && olat !== null && olon !== null) return false;
	const objName = normalizeSearchText(input.location.name || input.location.query || "");
	return Boolean(objName && objName !== "default" && objName !== "current");
 }
 const raw = normalizeSearchText(typeof input.location === "string" ? input.location : "");
 return Boolean(raw && raw !== "default" && raw !== "current");
}
/** Check whether a saved location object has finite numeric coordinates.
 * @param {any} loc Candidate location record
 * @returns {boolean} True if both `lat` and `lon` are finite numbers
 */
const isValidSavedLoc = (loc) => Boolean(loc && typeof loc === "object" && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon)));
/** Check whether a query exactly matches a saved location's full name or first comma-separated segment.
 * @param {object|null} loc Saved location record
 * @param {string} rawQuery Raw query string
 * @returns {boolean} True on exact or first-segment match
 */
function matchesSavedLocName(loc, rawQuery) {
 if (!isValidSavedLoc(loc) || !loc.name || !rawQuery) return false;
 const q = normalizeSearchText(rawQuery).replace(/[,;/()]+/g, " ").replace(/\s+/g, " ").trim();
 const pNorm = normalizeSearchText(loc.name).replace(/[,;/()]+/g, " ").replace(/\s+/g, " ").trim();
 if (!q || !pNorm) return false;
 const pFirst = normalizeSearchText(String(loc.name).split(/[,;]+/)[0] || "");
 return pNorm === q || (Boolean(pFirst) && pFirst === q);
}
/** Resolve observer location from coords, nested location object, `"default"`, `"current"`, saved presets, or city search.
 * Defaults to `settings.defaultLocation -> current/settings.location -> Flagstaff` when `defaultTo === "default"` (Kindroid main chat),
 * or `current/settings.location -> settings.defaultLocation -> Flagstaff` when `defaultTo === "current"` (in-app chat).
 * Never fuzzy-matches `"current"` or `"default"` against `cities.tsv`. When a named query matches nothing, falls back using
 * `defaultTo` and attaches `unresolvedQuery` + `fallbackNote` so callers can report the fallback clearly.
 * @param {object} [input] Action or search input (`lat`, `lon`, `location`, `name`, `bortle`)
 * @param {object|null} [settings] Saved user settings
 * @param {Array<object>} [cities] Cities catalog array
 * @param {{defaultTo?:"default"|"current",currentLocation?:object|null}} [opts] Fallback precedence options
 * @returns {object} Resolved location with optional `unresolvedQuery` and `fallbackNote`
 */
export function resolveLocation(input = {}, settings = null, cities = [], { defaultTo = "default", currentLocation = null } = {}) {
 const safeInput = input && typeof input === "object" ? input : {};
 const safeSettings = settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {};
 const safeCities = Array.isArray(cities) ? cities : [];
 const defLoc = isValidSavedLoc(safeSettings.defaultLocation) ? safeSettings.defaultLocation : null;
 const curLoc = isValidSavedLoc(currentLocation) ? currentLocation : (isValidSavedLoc(safeSettings.location) ? safeSettings.location : null);
 const buildLoc = (name, rawLat, rawLon, rawTz, rawBortle, fbBortle = 5, lightSettings) => {
	const lat = clampCoordLat(rawLat), lon = clampCoordLon(rawLon);
	return { name, lat, lon, tz: rawTz || backfillCityTz(lat, lon, safeCities), bortle: clampBortle(Number.isFinite(safeInput.bortle) ? safeInput.bortle : rawBortle, fbBortle), ...(lightSettings !== undefined ? { lightSettings: lightSettings || null } : {}) };
 };
 const buildSaved = (saved, fbName, fbBortle = 4) => buildLoc(
	saved.name || fbName,
	saved.lat,
	saved.lon,
	saved.tz || null,
	saved.lightSettings?.bortle ?? saved.bortle ?? safeSettings.bortle ?? fbBortle,
	fbBortle,
	saved.lightSettings
 );
 const fallbackByMode = (mode) => {
	if (mode === "current") {
		if (curLoc) return buildSaved(curLoc, "Saved Location", 4);
		if (defLoc) return buildSaved(defLoc, "Default Location", 4);
	} else {
		if (defLoc) return buildSaved(defLoc, "Default Location", 4);
		if (curLoc) return buildSaved(curLoc, "Saved Location", 4);
	}
	return { name: "Flagstaff Dark Sky (Default Fallback)", lat: 35.2, lon: -111.65, tz: "America/Phoenix", bortle: clampBortle(Number.isFinite(safeInput.bortle) ? safeInput.bortle : 3, 3) };
 };
 if (Number.isFinite(safeInput.lat) && Number.isFinite(safeInput.lon)) {
	const lat = clampCoordLat(safeInput.lat), lon = clampCoordLon(safeInput.lon);
	const locName = (typeof safeInput.location === "string" ? safeInput.location.trim() : (safeInput.location?.name || safeInput.name || "")).trim() || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
	return buildLoc(locName, lat, lon, null, safeSettings.bortle ?? 5, 5);
 }
 if (safeInput.location && typeof safeInput.location === "object" && !Array.isArray(safeInput.location)) {
	const objLoc = safeInput.location;
	const oLat = Number(objLoc.lat), oLon = Number(objLoc.lon);
	if (objLoc.lat !== "" && objLoc.lon !== "" && objLoc.lat != null && objLoc.lon != null && Number.isFinite(oLat) && Number.isFinite(oLon)) {
		const lat = clampCoordLat(oLat), lon = clampCoordLon(oLon);
		const locName = String(objLoc.name || safeInput.name || `${lat.toFixed(2)}, ${lon.toFixed(2)}`).trim();
		return buildLoc(locName, lat, lon, objLoc.tz || null, objLoc.bortle ?? safeSettings.bortle ?? 5, 5, objLoc.lightSettings);
	}
 }
 const rawLoc = (typeof safeInput.location === "string"
	? safeInput.location
	: (safeInput.location && typeof safeInput.location === "object" ? (safeInput.location.name || safeInput.location.query || "") : "")
 ).trim();
 if (rawLoc) {
	const q = normalizeSearchText(rawLoc);
	if (q === "default") return fallbackByMode("default");
	if (q === "current") return fallbackByMode("current");
	const pHit = findMatchingPreset(safeSettings.presets, rawLoc);
	if (pHit) return buildSaved(pHit.preset, pHit.preset.name, 5);
	if (matchesSavedLocName(defLoc, rawLoc)) return buildSaved(defLoc, "Default Location", 4);
	if (matchesSavedLocName(curLoc, rawLoc)) return buildSaved(curLoc, "Saved Location", 4);
	const m = searchCitiesList(safeCities, rawLoc, 1)[0];
	if (m) return { name: [m.n, m.s, m.cn || m.c].filter(Boolean).join(", "), lat: clampCoordLat(m.lat), lon: clampCoordLon(m.lon), tz: m.tz || null, bortle: clampBortle(Number.isFinite(safeInput.bortle) ? safeInput.bortle : m.b, 5) };
	const fb = fallbackByMode(defaultTo);
	return { ...fb, unresolvedQuery: rawLoc, fallbackNote: `Location "${rawLoc}" was not found; fell back to ${fb.name}.` };
 }
 return fallbackByMode(defaultTo);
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
