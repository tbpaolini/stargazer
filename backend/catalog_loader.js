/** @file Catalog TSV parsers (`stars`, `dso`, `cities`), hybrid core + Amateur Pack loader and location/obj resolvers */
import { debugLog } from "./kin_cli.js";
import { inspectLocalPackFiles, ensurePackFiles, resolveActivePackSource } from "./pack_manager.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { STARS_CORE_TSV } from "../screen/data_stars.js";
import { DSO_CORE_TSV } from "../screen/data_dso.js";
import { CONSTELLATIONS } from "../screen/data_constellations.js";
import { CITIES_CORE } from "../screen/data_cities.js";
import { TRIVIA } from "../screen/data_trivia.js";
import {
 normalizeSearchText,
 searchCitiesWithFuzzy,
 searchObjectsWithFuzzy
} from "../screen/search_utils.js";
import { parseCitiesTsv, parseStarsTsv, parseDsoTsv, lonDeltaDeg } from "../screen/shared_utils.js";
export { parseCitiesTsv, parseStarsTsv, parseDsoTsv };
/** Load static core catalogs and optionally merge verified runtime Amateur Pack / global cities TSVs @param {obj} [opts] Loader opts (`includeAmateur`, `includeAmateurStars`, `includeAmateurDso`, `includeCities`, `autoDownload`, `settings`, `fetchFn`) @returns {Promise<{stars:Array<obj>,dsos:Array<obj>,constellations:Array<obj>,cities:Array<obj>,trivia:obj,amateurLoaded:bool,citiesPackLoaded:bool}>} Merged catalogs bundle */
export async function loadAllCatalogs({
 includeAmateur = true,
 includeAmateurStars = includeAmateur,
 includeAmateurDso = includeAmateur,
 includeCities = true,
 autoDownload = true,
 settings = null,
 fetchFn = fetch
} = {}) {
 let stars = parseStarsTsv(STARS_CORE_TSV, "core");
 let dsos = parseDsoTsv(DSO_CORE_TSV, "core");
 const constellations = CONSTELLATIONS.map((c) => ({
 ...c,
 lore: c.lore || `${c.en || c.name} (${c.name}) — one of the 88 official IAU constellations.`,
 kind: "constellation",
 type: "IAU Constellation",
 credit: PACK_CONFIG.credits.constellations
 }));
 let cities = CITIES_CORE;
 const trivia = TRIVIA;
 let amateurLoaded = false;
 let citiesPackLoaded = false;
 const requestedKeys = [];
 if (includeAmateurStars) requestedKeys.push("amateur_stars");
 if (includeAmateurDso) requestedKeys.push("amateur_dso");
 if (includeCities) requestedKeys.push("cities");
 if (requestedKeys.length > 0) {
 let valid = {};
 if (autoDownload) {
	try {
	const res = await ensurePackFiles({ keys: requestedKeys, settings, fetchFn });
	valid = res.texts || {};
	} catch (err) {
	debugLog("auto_download_fallback", { error: err.message });
	try {
	 const activeSource = await resolveActivePackSource({ settings, fetchFn });
	 valid = (await inspectLocalPackFiles(requestedKeys, activeSource?.manifest)).valid;
	} catch {}
	}
 } else {
	let activeSource = null;
	try {
	activeSource = await resolveActivePackSource({ settings, fetchFn });
	} catch (err) {
	debugLog("resolve_source_fallback", { error: err.message });
	}
	valid = (await inspectLocalPackFiles(requestedKeys, activeSource?.manifest)).valid;
 }
 if (valid.amateur_stars) {
	stars = stars.concat(parseStarsTsv(valid.amateur_stars, "amateur"));
	amateurLoaded = true;
 }
 if (valid.amateur_dso) {
	dsos = dsos.concat(parseDsoTsv(valid.amateur_dso, "amateur"));
	amateurLoaded = true;
 }
 if (valid.cities) {
	const parsedCities = parseCitiesTsv(valid.cities);
	if (parsedCities.length > 0) {
	cities = parsedCities;
	citiesPackLoaded = true;
	}
 }
 }
 return { stars, dsos, constellations, cities, trivia, amateurLoaded, citiesPackLoaded };
}
/** Search a cities array with accent-folding and fuzzy fallback @param {Array<obj>} cities City catalog array @param {str} [query] Search query str @param {num} [limit] Maximum results to return @returns {Array<obj>} Matching city records */
export function searchCitiesList(cities, query = "", limit = 15) {
 return searchCitiesWithFuzzy(cities, query, { limit }).results;
}
/** Find the nearest city's IANA timezone within ~0.05° (handling ±180° International Date Line wraparound) @param {num} lat Latitude deg @param {num} lon Longitude deg @param {Array<obj>} [cities] Cities catalog @returns {str|null} Matched IANA timezone or null */
function backfillCityTz(lat, lon, cities = []) {
 if (!Number.isFinite(lat) || !Number.isFinite(lon) || !cities.length) return null;
 let best = null;
 let bestD = Infinity;
 for (const c of cities) {
 if (!c.tz) continue;
 const dLat = Math.abs(c.lat - lat);
 const dLon = lonDeltaDeg(c.lon, lon);
 const d = dLat + dLon;
 if (dLat < 0.05 && dLon < 0.05 && d < bestD) {
	bestD = d;
	best = c.tz;
 }
 }
 return best;
}
function clampCoordLat(v) {
 return Math.max(-90, Math.min(90, Number(v)));
}
function clampCoordLon(v) {
 const n = (((Number(v) + 180) % 360) + 360) % 360 - 180;
 return n === -180 ? 180 : n;
}
/** Clamp a numeric Bortle class into `[1, 9]` @param {any} val Raw Bortle input @param {num} [fallback] def Bortle class @returns {num} Clamped integer Bortle class */
function clampBortle(val, fallback = 5) {
 const n = Number(val);
 return Number.isFinite(n) ? Math.max(1, Math.min(9, Math.round(n))) : fallback;
}
/** Resolve observer location from explicit coords, city/preset/`"def"` name or saved settings; Clamps all latitudes to `[-90, 90]` and normalizes longitudes to `(-180, 180]` @param {obj} [input] Action input (`lat`, `lon`, `location`, `bortle`) @param {obj|null} [settings] Saved Stargazer settings @param {Array<obj>} [cities] Cities catalog for lookup and timezone backfill @returns {{name:str,lat:num,lon:num,tz:str|null,bortle:num,lightSettings?:obj|null}} Resolved location */
export function resolveLocation(input = {}, settings = null, cities = []) {
 if (Number.isFinite(input.lat) && Number.isFinite(input.lon)) {
 const lat = clampCoordLat(input.lat);
 const lon = clampCoordLon(input.lon);
 return {
	name: input.location || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
	lat,
	lon,
	tz: backfillCityTz(lat, lon, cities),
	bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : settings?.bortle ?? 5, 5)
 };
 }
 if (input.location) {
 const q = normalizeSearchText(input.location);
 if (q === "default") {
	const def = settings?.defaultLocation;
	if (!def || !Number.isFinite(def.lat) || !Number.isFinite(def.lon)) {
	throw new Error(
	 "No default location is configured yet. Open Stargazer's Location panel to set a Default Location first."
	);
	}
	const lat = clampCoordLat(def.lat), lon = clampCoordLon(def.lon);
	return {
	name: def.name || "Default Location",
	lat,
	lon,
	tz: def.tz || backfillCityTz(lat, lon, cities),
	bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : def.bortle ?? settings?.bortle ?? 4, 4),
	lightSettings: def.lightSettings || null
	};
 }
 const presets = settings?.presets || [];
 const presetMatch = q
	? presets.find((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && normalizeSearchText(p.name).includes(q))
	: null;
 if (presetMatch) {
	const lat = clampCoordLat(presetMatch.lat), lon = clampCoordLon(presetMatch.lon);
	return {
	name: presetMatch.name,
	lat,
	lon,
	tz: presetMatch.tz || backfillCityTz(lat, lon, cities),
	bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : presetMatch.bortle ?? settings?.bortle ?? 5, 5),
	lightSettings: presetMatch.lightSettings || null
	};
 }
 const matches = searchCitiesList(cities, input.location, 1);
 if (matches.length > 0) {
	const m = matches[0];
	const parts = [m.n, m.s, m.cn || m.c].filter(Boolean);
	return {
	name: parts.join(", "),
	lat: clampCoordLat(m.lat),
	lon: clampCoordLon(m.lon),
	tz: m.tz || null,
	bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : m.b, 5)
	};
 }
 }
 if (settings?.location && Number.isFinite(settings.location.lat) && Number.isFinite(settings.location.lon)) {
 const lat = clampCoordLat(settings.location.lat), lon = clampCoordLon(settings.location.lon);
 return {
	name: settings.location.name || "Saved Location",
	lat,
	lon,
	tz: settings.location.tz || backfillCityTz(lat, lon, cities),
	bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : settings.bortle ?? 4, 4)
 };
 }
 return {
 name: "Flagstaff Dark Sky (Default Fallback)",
 lat: 35.2,
 lon: -111.65,
 tz: "America/Phoenix",
 bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : 3, 3)
 };
}
/** Search stars, planets, Sun/Moon, DSOs, constellations and cached comets using multi-name & fuzzy matching @param {str} query Object name, alias, Bayer/Flamsteed designation or catalog code @param {obj} catalogs Loaded catalogs bundle @param {Date} [date] Time for Solar System & comet positions @param {num} [limit] Maximum results to return @param {obj} [visOpts] observer `{ lat,lon,lim }` for visibility scoring @returns {Array<obj>} Matched celestial obj records */
export function searchCelestialObjects(query, catalogs, date = new Date(), limit = 5, visOpts = {}) {
 const res = searchObjectsWithFuzzy(query, catalogs, date, {
 ...visOpts,
 showHidden: true,
 limit
 });
 return res.map((x) => x.obj);
}
