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
export function searchCitiesList(cities, query = "", limit = 15) {
 return searchCitiesWithFuzzy(cities, query, { limit }).results;
}
function backfillCityTz(lat, lon, cities = []) {
 if (!Number.isFinite(lat) || !Number.isFinite(lon) || !cities.length) return null;
 let best = null;
 let bestD = Infinity;
 for (const c of cities) {
  if (!c.tz) continue;
  const d = Math.abs(c.lat - lat) + Math.abs(c.lon - lon);
  if (Math.abs(c.lat - lat) < 0.05 && Math.abs(c.lon - lon) < 0.05 && d < bestD) {
   bestD = d;
   best = c.tz;
  }
 }
 return best;
}
function clampBortle(val, fallback = 5) {
 const n = Number(val);
 return Number.isFinite(n) ? Math.max(1, Math.min(9, Math.round(n))) : fallback;
}
export function resolveLocation(input = {}, settings = null, cities = []) {
 if (Number.isFinite(input.lat) && Number.isFinite(input.lon)) {
  const lat = Math.max(-90, Math.min(90, input.lat));
  const lon = Math.max(-180, Math.min(180, input.lon));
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
   return {
    name: def.name || "Default Location",
    lat: def.lat,
    lon: def.lon,
    tz: def.tz || backfillCityTz(def.lat, def.lon, cities),
    bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : def.bortle ?? settings?.bortle ?? 4, 4),
    lightSettings: def.lightSettings || null
   };
  }
  const presets = settings?.presets || [];
  const presetMatch = q
   ? presets.find((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && normalizeSearchText(p.name).includes(q))
   : null;
  if (presetMatch) {
   return {
    name: presetMatch.name,
    lat: presetMatch.lat,
    lon: presetMatch.lon,
    tz: presetMatch.tz || backfillCityTz(presetMatch.lat, presetMatch.lon, cities),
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
    lat: m.lat,
    lon: m.lon,
    tz: m.tz || null,
    bortle: clampBortle(Number.isFinite(input.bortle) ? input.bortle : m.b, 5)
   };
  }
 }
 if (settings?.location && Number.isFinite(settings.location.lat) && Number.isFinite(settings.location.lon)) {
  return {
   name: settings.location.name || "Saved Location",
   lat: settings.location.lat,
   lon: settings.location.lon,
   tz: settings.location.tz || backfillCityTz(settings.location.lat, settings.location.lon, cities),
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
export function searchCelestialObjects(query, catalogs, date = new Date(), limit = 5, visOpts = {}) {
 const res = searchObjectsWithFuzzy(query, catalogs, date, {
  ...visOpts,
  showHidden: true,
  limit
 });
 return res.map((x) => x.obj);
}
