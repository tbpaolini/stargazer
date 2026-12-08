/**
 * Backend catalog loader & fuzzy celestial object search.
 * Reads committed core catalogs from `screen/data/` and merges any downloaded
 * Amateur Astronomy Pack files from `kin files` (`packs/amateur_*.tsv`).
 */

import fs from "node:fs";
import path from "node:path";
import { ROOT_DIR, debugLog } from "./kin_cli.js";
import { inspectLocalPackFiles, ensurePackFiles, resolveActivePackSource } from "./pack_manager.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import { sunPosition, moonPosition, planetPositions } from "../screen/astro.js";

const DATA_DIR = path.join(ROOT_DIR, "screen", "data");

export function normalizeSearchText(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function parseCitiesTsv(tsvText) {
  if (!tsvText) return [];
  const lines = tsvText.split(/\r?\n/);
  const cities = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const [name, ascii, admin1, country, cc, lat, lon, bortle, pop] = line.split("\t");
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
      p: parseInt(pop, 10) || 0
    });
  }
  return cities;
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
      bv: bv !== "" ? parseFloat(bv) : null,
      distPc: dist !== "" ? parseFloat(dist) : null,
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
    const [id, m, name, type, ra, dec, mag, size, con] = line.split("\t");
    const raNum = parseFloat(ra);
    const decNum = parseFloat(dec);
    if (!Number.isFinite(raNum) || !Number.isFinite(decNum)) continue;
    dsos.push({
      kind: "dso",
      tier,
      id: id || m,
      messier: m || "",
      name: name || "",
      type: type || "Deep-Sky Object",
      ra: raNum,
      dec: decNum,
      mag: mag !== "" ? parseFloat(mag) : null,
      sizeArcmin: size !== "" ? parseFloat(size) : null,
      con: con || "",
      credit: PACK_CONFIG.credits.dso
    });
  }
  return dsos;
}

export async function loadAllCatalogs({
  includeAmateur = true,
  includeCities = true,
  autoDownload = true,
  settings = null,
  fetchFn = fetch
} = {}) {
  const coreStarsTsv = fs.readFileSync(path.join(DATA_DIR, "stars_core.tsv"), "utf8");
  const coreDsoTsv = fs.readFileSync(path.join(DATA_DIR, "dso_core.tsv"), "utf8");
  const constellations = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "constellations.json"), "utf8"));
  let cities = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "cities.json"), "utf8"));
  const trivia = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "trivia.json"), "utf8"));

  let stars = parseStarsTsv(coreStarsTsv, "core");
  let dsos = parseDsoTsv(coreDsoTsv, "core");
  let amateurLoaded = false;
  let citiesPackLoaded = false;

  const requestedKeys = [];
  if (includeAmateur) requestedKeys.push("amateur_stars", "amateur_dso");
  if (includeCities) requestedKeys.push("cities");

  if (requestedKeys.length > 0) {
    let activeSource = null;
    try {
      activeSource = await resolveActivePackSource({ settings, fetchFn });
    } catch (err) {
      debugLog("resolve_source_fallback", { error: err.message });
    }

    let { valid, invalidKeys } = await inspectLocalPackFiles(requestedKeys, activeSource?.manifest);
    if (invalidKeys.length > 0 && autoDownload) {
      try {
        const res = await ensurePackFiles({ keys: requestedKeys, settings, fetchFn });
        valid = res.texts || valid;
      } catch (err) {
        debugLog("auto_download_fallback", { error: err.message, invalidKeys });
      }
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
  const q = normalizeSearchText(query);
  if (!q) {
    return cities.slice(0, limit);
  }
  const scored = [];
  for (const c of cities) {
    const nNorm = normalizeSearchText(c.n);
    const aNorm = normalizeSearchText(c.a || c.n);
    const sNorm = normalizeSearchText(c.s || "");
    const cnNorm = normalizeSearchText(c.cn || "");
    const ccNorm = normalizeSearchText(c.c || "");

    let score = 0;
    if (nNorm === q || aNorm === q) score = 1000;
    else if (nNorm.startsWith(q) || aNorm.startsWith(q)) score = 700;
    else if (ccNorm === q) score = 600;
    else if (nNorm.includes(q) || aNorm.includes(q)) score = 500;
    else if (sNorm === q || cnNorm === q) score = 400;
    else if (sNorm.startsWith(q) || cnNorm.startsWith(q)) score = 300;
    else if (sNorm.includes(q) || cnNorm.includes(q) || ccNorm.includes(q)) score = 200;
    else {
      // Multi-term partial match across combined label (e.g. "sao paulo brazil" or "austin tx")
      const combined = `${nNorm} ${aNorm} ${sNorm} ${cnNorm} ${ccNorm}`;
      const tokens = q.split(/\s+/).filter(Boolean);
      if (tokens.length > 1 && tokens.every((t) => combined.includes(t))) {
        score = 350;
      }
    }
    if (score > 0) {
      scored.push({ score, pop: c.p || 0, city: c });
    }
  }
  scored.sort((a, b) => b.score - a.score || b.pop - a.pop);
  return scored.slice(0, limit).map((x) => x.city);
}

export function resolveLocation(input = {}, settings = null, cities = []) {
  if (Number.isFinite(input.lat) && Number.isFinite(input.lon)) {
    return {
      name: input.location || `${input.lat.toFixed(2)}, ${input.lon.toFixed(2)}`,
      lat: Math.max(-90, Math.min(90, input.lat)),
      lon: Math.max(-180, Math.min(180, input.lon)),
      bortle: Number.isFinite(input.bortle) ? input.bortle : settings?.bortle ?? 5
    };
  }

  if (input.location) {
    const q = normalizeSearchText(input.location);
    const presets = settings?.presets || [];
    const presetMatch = presets.find((p) => normalizeSearchText(p.name).includes(q));
    if (presetMatch) {
      return {
        name: presetMatch.name,
        lat: presetMatch.lat,
        lon: presetMatch.lon,
        bortle: Number.isFinite(input.bortle) ? input.bortle : presetMatch.bortle ?? settings?.bortle ?? 5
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
        bortle: Number.isFinite(input.bortle) ? input.bortle : m.b
      };
    }
  }

  if (settings?.location && Number.isFinite(settings.location.lat) && Number.isFinite(settings.location.lon)) {
    return {
      name: settings.location.name || "Saved Location",
      lat: settings.location.lat,
      lon: settings.location.lon,
      bortle: Number.isFinite(input.bortle) ? input.bortle : settings.bortle ?? 4
    };
  }

  // Fallback default: Greenwich / Dark-Sky friendly sample
  return {
    name: "Flagstaff Dark Sky (Default)",
    lat: 35.2,
    lon: -111.65,
    bortle: Number.isFinite(input.bortle) ? input.bortle : 3
  };
}

function normCode(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Find matching celestial objects across Solar System, Stars, DSOs, and Constellations. */
export function searchCelestialObjects(query, catalogs, date = new Date(), limit = 5) {
  const raw = String(query || "").trim();
  if (!raw) return [];
  const qLower = raw.toLowerCase();
  const qNorm = normCode(raw);

  const candidates = [];

  // 1. Sun, Moon, Planets
  const solarBodies = [
    { ...sunPosition(date), kind: "sun" },
    { ...moonPosition(date), kind: "moon" },
    ...planetPositions(date).map((p) => ({ ...p, kind: "planet" }))
  ];
  for (const b of solarBodies) {
    const nl = b.name.toLowerCase();
    if (nl === qLower) candidates.push({ score: 1000, obj: b });
    else if (nl.includes(qLower)) candidates.push({ score: 700, obj: b });
  }

  // 2. Constellations
  for (const c of catalogs.constellations) {
    const idL = c.id.toLowerCase();
    const nameL = c.name.toLowerCase();
    const enL = c.en.toLowerCase();
    if (nameL === qLower || enL === qLower || idL === qLower) {
      candidates.push({
        score: 920,
        obj: { ...c, kind: "constellation", type: "IAU Constellation", credit: PACK_CONFIG.credits.constellations }
      });
    } else if (nameL.includes(qLower) || enL.includes(qLower)) {
      candidates.push({
        score: 620,
        obj: { ...c, kind: "constellation", type: "IAU Constellation", credit: PACK_CONFIG.credits.constellations }
      });
    }
  }

  // 3. DSOs (Messier, NGC, IC, Common name)
  for (const d of catalogs.dsos) {
    const mNorm = normCode(d.messier);
    const idNorm = normCode(d.id);
    const nameL = d.name.toLowerCase();
    let score = 0;
    if ((mNorm && mNorm === qNorm) || (idNorm && idNorm === qNorm) || (nameL && nameL === qLower)) {
      score = 980;
    } else if (nameL && nameL.includes(qLower)) {
      score = 720 - (d.mag ?? 10);
    } else if ((mNorm && mNorm.startsWith(qNorm) && qNorm.length >= 2) || (idNorm && idNorm.startsWith(qNorm) && qNorm.length >= 4)) {
      score = 650 - (d.mag ?? 10);
    }
    if (score > 0) candidates.push({ score, obj: d });
  }

  // 4. Stars (Proper name, HIP, HR, Bayer/Flamsteed)
  for (const s of catalogs.stars) {
    const nameL = s.name.toLowerCase();
    const bfNorm = normCode(s.bf);
    const hipCode = s.hip ? `hip${s.hip}` : "";
    const hrCode = s.hr ? `hr${s.hr}` : "";
    let score = 0;
    if (
      (nameL && nameL === qLower) ||
      (hipCode && hipCode === qNorm) ||
      (hrCode && hrCode === qNorm) ||
      (bfNorm && bfNorm === qNorm)
    ) {
      score = 990 - s.mag;
    } else if (nameL && nameL.includes(qLower)) {
      score = 750 - s.mag;
    } else if (bfNorm && qNorm.length >= 4 && bfNorm.includes(qNorm)) {
      score = 600 - s.mag;
    }
    if (score > 0) candidates.push({ score, obj: s });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, limit).map((c) => c.obj);
}
