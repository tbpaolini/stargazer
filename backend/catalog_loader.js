/**
 * @file Catalog TSV parsers (`stars`, `dso`, `cities`), hybrid core + Amateur Pack loader, and location/object resolvers.
 */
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
export { normalizeSearchText };
/**
 * Parse a tab-separated global cities catalog into normalized city records.
 * @param {string} tsvText Raw TSV text (with header row).
 * @returns {Array<object>} Parsed city entries (`n`, `a`, `s`, `cn`, `c`, `lat`, `lon`, `b`, `p`, `tz`).
 */
export function parseCitiesTsv(tsvText) {
 if (!tsvText) return [];
 const lines = tsvText.split(/\r?\n/);
 const cities = [];
 for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line) continue;
  const [name, ascii, admin1, country, cc, lat, lon, bortle, pop, tz] = line.split("\t");
  const latNum = parseFloat(lat);
  const lonNum = parseFloat(lon);
  if (!name || !Number.isFinite(latNum) || !Number.isFinite(lonNum)) continue;
  cities.push({
   n: name,
   a: ascii || name,
   s: admin1 || "",
   cn: country || cc || "",
   c: cc || "",
   lat: latNum,
   lon: lonNum,
   b: parseInt(bortle, 10) || 6,
   p: parseInt(pop, 10) || 0,
   tz: tz || ""
  });
 }
 return cities;
}
function optFloat(v) {
 if (v === undefined || v === null || v === "") return null;
 const n = parseFloat(v);
 return Number.isFinite(n) ? n : null;
}
/**
 * Parse a tab-separated HYG star catalog into normalized star objects.
 * @param {string} tsvText Raw TSV text (with header row).
 * @param {string} [tier] Catalog tier tag (`"core"` or `"amateur"`).
 * @returns {Array<object>} Parsed star objects.
 */
export function parseStarsTsv(tsvText, tier = "core") {
 if (!tsvText) return [];
 const lines = tsvText.split(/\r?\n/);
 const stars = [];
 for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line) continue;
  const [hip, hr, ra, dec, mag, bv, dist, spect, con, bf, name] = line.split("\t");
  const raNum = parseFloat(ra);
  const decNum = parseFloat(dec);
  const magNum = parseFloat(mag);
  if (!Number.isFinite(raNum) || !Number.isFinite(decNum) || !Number.isFinite(magNum)) continue;
  stars.push({
   kind: "star",
   tier,
   hip: hip || "",
   hr: hr || "",
   ra: raNum,
   dec: decNum,
   mag: magNum,
   bv: optFloat(bv),
   distPc: optFloat(dist),
   spect: spect || "",
   con: con || "",
   bf: bf || "",
   name: name || "",
   credit: PACK_CONFIG.credits.stars
  });
 }
 return stars;
}
/**
 * Parse a tab-separated OpenNGC deep-sky catalog into normalized DSO objects.
 * @param {string} tsvText Raw TSV text (with header row).
 * @param {string} [tier] Catalog tier tag (`"core"` or `"amateur"`).
 * @returns {Array<object>} Parsed deep-sky objects.
 */
export function parseDsoTsv(tsvText, tier = "core") {
 if (!tsvText) return [];
 const lines = tsvText.split(/\r?\n/);
 const dsos = [];
 for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line) continue;
  const [id, m, name, type, ra, dec, mag, size, con, alts, minAx, pa, hubble, surfBr, pax, z, distLy] =
   line.split("\t");
  const raNum = parseFloat(ra);
  const decNum = parseFloat(dec);
  if (!Number.isFinite(raNum) || !Number.isFinite(decNum)) continue;
  dsos.push({
   kind: "dso",
   tier,
   id: id || m,
   messier: m || "",
   name: name || "",
   alts: alts || "",
   type: type || "Deep-Sky Object",
   ra: raNum,
   dec: decNum,
   mag: optFloat(mag),
   sizeArcmin: optFloat(size),
   minAxArcmin: optFloat(minAx),
   posAngDeg: optFloat(pa),
   hubble: hubble || "",
   surfBr: optFloat(surfBr),
   paxMas: optFloat(pax),
   redshift: optFloat(z),
   distLy: optFloat(distLy),
   con: con || "",
   credit: PACK_CONFIG.credits.dso
  });
 }
 return dsos;
}
/**
 * Load static core catalogs and optionally merge verified runtime Amateur Pack / global cities TSVs.
 * @param {object} [opts] Loader options (`includeAmateur`, `includeAmateurStars`, `includeAmateurDso`, `includeCities`, `autoDownload`, `settings`, `fetchFn`).
 * @returns {Promise<{stars: Array<object>, dsos: Array<object>, constellations: Array<object>, cities: Array<object>, trivia: object, amateurLoaded: boolean, citiesPackLoaded: boolean}>} Merged catalogs bundle.
 */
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
/**
 * Search a cities array with accent-folding and fuzzy fallback.
 * @param {Array<object>} cities City catalog array.
 * @param {string} [query] Search query string.
 * @param {number} [limit] Maximum results to return.
 * @returns {Array<object>} Matching city records.
 */
export function searchCitiesList(cities, query = "", limit = 15) {
 return searchCitiesWithFuzzy(cities, query, { limit }).results;
}

/**
 * Find the nearest city's IANA timezone within ~0.05° (handling ±180° International Date Line wraparound).
 * @param {number} lat Latitude in degrees.
 * @param {number} lon Longitude in degrees.
 * @param {Array<object>} [cities] Cities catalog.
 * @returns {string|null} Matched IANA timezone or null.
 */
function backfillCityTz(lat, lon, cities = []) {
 if (!Number.isFinite(lat) || !Number.isFinite(lon) || !cities.length) return null;
 let best = null;
 let bestD = Infinity;
 for (const c of cities) {
  if (!c.tz) continue;
  const dLat = Math.abs(c.lat - lat);
  const dLon = Math.abs((((c.lon - lon) % 360) + 540) % 360 - 180);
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

/**
 * Clamp a numeric Bortle class into `[1, 9]`.
 * @param {any} val Raw Bortle input.
 * @param {number} [fallback] Default Bortle class.
 * @returns {number} Clamped integer Bortle class.
 */
function clampBortle(val, fallback = 5) {
 const n = Number(val);
 return Number.isFinite(n) ? Math.max(1, Math.min(9, Math.round(n))) : fallback;
}

/**
 * Resolve observer location from explicit coordinates, city/preset/`"default"` name, or saved settings.
 * Clamps all latitudes to `[-90, 90]` and normalizes longitudes to `(-180, 180]`.
 * @param {object} [input] Action input (`lat`, `lon`, `location`, `bortle`).
 * @param {object|null} [settings] Saved Stargazer settings.
 * @param {Array<object>} [cities] Cities catalog for lookup and timezone backfill.
 * @returns {{name: string, lat: number, lon: number, tz: string|null, bortle: number, lightSettings?: object|null}} Resolved location.
 */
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

/**
 * Search stars, planets, Sun/Moon, DSOs, constellations, and cached comets using multi-name & fuzzy matching.
 * @param {string} query Object name, alias, Bayer/Flamsteed designation, or catalog code.
 * @param {object} catalogs Loaded catalogs bundle.
 * @param {Date} [date] Observation timestamp for Solar System & comet positions.
 * @param {number} [limit] Maximum results to return.
 * @param {object} [visOpts] Optional observer `{ lat, lon, lim }` for visibility scoring.
 * @returns {Array<object>} Matched celestial object records.
 */
export function searchCelestialObjects(query, catalogs, date = new Date(), limit = 5, visOpts = {}) {
 const res = searchObjectsWithFuzzy(query, catalogs, date, {
  ...visOpts,
  showHidden: true,
  limit
 });
 return res.map((x) => x.obj);
}
