#!/usr/bin/env node
/**
 * Build script for Stargazer offline astronomy catalogs.
 * Downloads public-domain / CC-BY-SA-4.0 catalogs (HYG, OpenNGC, d3-celestial),
 * compiles compact core bundles into `screen/data/` (< 600k chars total repo),
 * and generates gzipped Amateur Astronomy Packs in `dist_pack/` with 4-point
 * SHA-256 & byte-size integrity metadata written to `screen/pack_config.js`.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SCREEN_DATA = path.join(ROOT, "screen", "data");
const DIST_PACK = path.join(ROOT, "dist_pack");
const CACHE_DIR = path.join(ROOT, "tmp", "catalog_sources");

fs.mkdirSync(SCREEN_DATA, { recursive: true });
fs.mkdirSync(DIST_PACK, { recursive: true });
fs.mkdirSync(CACHE_DIR, { recursive: true });

const SOURCES = {
  hyg: [
    "https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv",
    "https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv.gz",
    "https://codeberg.org/astronexus/hyg/raw/branch/main/data/hyg/CURRENT/hygdata_v41.csv.gz"
  ],
  openNgc: [
    "https://raw.githubusercontent.com/mattiaverga/OpenNGC/master/database_files/NGC.csv"
  ],
  constLines: [
    "https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/constellations.lines.json"
  ],
  constMeta: [
    "https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/constellations.json"
  ],
  milkyWay: [
    "https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/mw.json"
  ]
};

async function fetchWithFallback(urls, cacheFile) {
  const cached = path.join(CACHE_DIR, cacheFile);
  if (fs.existsSync(cached) && fs.statSync(cached).size > 1024) {
    console.log(`[cache] ${cacheFile}`);
    return fs.readFileSync(cached);
  }
  let lastErr;
  for (const url of urls) {
    try {
      console.log(`[fetch] ${url}`);
      const res = await fetch(url, {
        headers: { "User-Agent": "Stargazer-Catalog-Builder/1.0" }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const headStr = buf.slice(0, 64).toString("utf8").trimStart();
      if (headStr.startsWith("<")) {
        throw new Error("Received HTML instead of data file");
      }
      fs.writeFileSync(cached, buf);
      return buf;
    } catch (err) {
      console.warn(`[warn] Failed ${url}: ${err.message}`);
      lastErr = err;
    }
  }
  throw new Error(`All sources failed for ${cacheFile}: ${lastErr?.message}`);
}

function parseDelimitedLine(line, sep = ",") {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function sanitizeField(val) {
  return String(val ?? "")
    .replace(/[\t\r\n]+/g, " ")
    .trim();
}

function roundStr(num, decimals) {
  if (!Number.isFinite(num)) return "";
  return Number(num.toFixed(decimals)).toString();
}

function parseHmsToHours(str) {
  if (!str) return NaN;
  const parts = str.trim().split(":").map(Number);
  if (parts.length < 2 || parts.some(Number.isNaN)) return NaN;
  const [h, m, s = 0] = parts;
  return h + m / 60 + s / 3600;
}

function parseDmsToDeg(str) {
  if (!str) return NaN;
  const s = str.trim();
  const sign = s.startsWith("-") ? -1 : 1;
  const clean = s.replace(/^[+-]/, "");
  const parts = clean.split(":").map(Number);
  if (parts.length < 2 || parts.some(Number.isNaN)) return NaN;
  const [d, m, sec = 0] = parts;
  return sign * (d + m / 60 + sec / 3600);
}

function degLonToRaHours(lonDeg) {
  let d = ((lonDeg % 360) + 360) % 360;
  return d / 15;
}

function buildStars(hygBuf) {
  console.log("[build] Parsing HYG stars...");
  const isGz = hygBuf.length >= 2 && hygBuf[0] === 0x1f && hygBuf[1] === 0x8b;
  const csvText = (isGz ? zlib.gunzipSync(hygBuf) : hygBuf).toString("utf8");
  const lines = csvText.split(/\r?\n/);
  const header = parseDelimitedLine(lines[0], ",").map((h) => h.trim());
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));

  const coreRows = [];
  const amateurRows = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = parseDelimitedLine(line, ",");
    const id = cols[idx.id] ?? "";
    const proper = sanitizeField(cols[idx.proper]);
    if (id === "0" || proper === "Sol") continue;

    const mag = parseFloat(cols[idx.mag]);
    if (!Number.isFinite(mag) || mag > 9.0) continue;

    const ra = parseFloat(cols[idx.ra]);
    const dec = parseFloat(cols[idx.dec]);
    if (!Number.isFinite(ra) || !Number.isFinite(dec)) continue;

    const hip = sanitizeField(cols[idx.hip]);
    const hr = sanitizeField(cols[idx.hr]);
    const bvRaw = parseFloat(cols[idx.ci]);
    const bv = Number.isFinite(bvRaw) ? roundStr(bvRaw, 2) : "";
    const distRaw = parseFloat(cols[idx.dist]);
    const dist =
      Number.isFinite(distRaw) && distRaw > 0 && distRaw < 99999
        ? roundStr(distRaw, distRaw >= 10 ? 0 : 1)
        : "";
    const spect = sanitizeField(cols[idx.spect]).slice(0, 7);
    const con = sanitizeField(cols[idx.con]).slice(0, 4);
    const bf = sanitizeField(cols[idx.bf]).replace(/\s+/g, " ");

    const row = [
      hip,
      hr,
      roundStr(ra, 3),
      roundStr(dec, 2),
      roundStr(mag, 2),
      bv,
      dist,
      spect,
      con,
      bf,
      proper
    ];

    if (mag <= 6.0) {
      coreRows.push({ mag, tsv: row.join("\t") });
    } else {
      amateurRows.push({ mag, tsv: row.join("\t") });
    }
  }

  coreRows.sort((a, b) => a.mag - b.mag);
  amateurRows.sort((a, b) => a.mag - b.mag);

  const headerLine = "hip\thr\tra\tdec\tmag\tbv\tdist\tspect\tcon\tbf\tname";
  const coreTsv = [headerLine, ...coreRows.map((r) => r.tsv)].join("\n");
  const amateurTsv = [headerLine, ...amateurRows.map((r) => r.tsv)].join("\n");

  fs.writeFileSync(path.join(SCREEN_DATA, "stars_core.tsv"), coreTsv, "utf8");
  console.log(`[ok] stars_core.tsv: ${coreRows.length} stars (${coreTsv.length} chars)`);
  console.log(`[ok] amateur_stars.tsv: ${amateurRows.length} stars (${amateurTsv.length} chars)`);
  return amateurTsv;
}

const ICONIC_NON_MESSIER = new Set([
  "NGC0869", "NGC0884", "NGC5139", "NGC0104", "NGC3372", "NGC0292", "NGC2070",
  "NGC4755", "NGC0253", "NGC7000", "NGC2237", "NGC2244", "NGC6960", "NGC6992",
  "IC2602", "IC2391", "NGC6231", "NGC3532", "NGC2516", "NGC2808", "NGC6397",
  "NGC6752", "NGC4945", "NGC5128", "NGC6543", "NGC7293", "NGC3242", "NGC2392",
  "NGC6826", "NGC4565", "NGC0891", "NGC4631", "NGC7331", "IC0434", "NGC2024",
  "NGC1977", "NGC1499", "NGC6888", "NGC6946", "NGC2403", "NGC0055", "NGC0300",
  "NGC1316", "NGC1365", "NGC1851", "Mel025", "Mel111"
]);

const DSO_TYPE_MAP = {
  G: "Galaxy",
  GPair: "Galaxy Pair",
  GTrpl: "Galaxy Triplet",
  GGroup: "Galaxy Group",
  OC: "Open Cluster",
  Gb: "Globular Cluster",
  PN: "Planetary Nebula",
  HII: "Emission Nebula",
  EmN: "Emission Nebula",
  RfN: "Reflection Nebula",
  Neb: "Nebula",
  SNR: "Supernova Remnant",
  "Cl+N": "Cluster + Nebula",
  "*Ass": "Star Association",
  DrkN: "Dark Nebula",
  Dup: "Duplicate",
  NonEx: "Nonexistent",
  "*": "Star",
  "**": "Double Star"
};

function buildDsos(ngcBuf) {
  console.log("[build] Parsing OpenNGC DSOs...");
  const text = ngcBuf.toString("utf8");
  const lines = text.split(/\r?\n/);
  const header = parseDelimitedLine(lines[0], ";").map((h) => h.trim());
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));

  const core = [];
  const amateur = [];
  const seen = new Set();

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = parseDelimitedLine(line, ";");
    const name = sanitizeField(cols[idx.Name]);
    const rawType = sanitizeField(cols[idx.Type]);
    if (!name || rawType === "NonEx" || rawType === "Dup" || rawType === "*" || rawType === "**") {
      continue;
    }

    const ra = parseHmsToHours(cols[idx.RA]);
    const dec = parseDmsToDeg(cols[idx.Dec]);
    if (!Number.isFinite(ra) || !Number.isFinite(dec)) continue;

    const mRaw = sanitizeField(cols[idx.M]);
    const mCode = mRaw ? `M${parseInt(mRaw, 10)}` : "";
    const vMag = parseFloat(cols[idx["V-Mag"]]);
    const bMag = parseFloat(cols[idx["B-Mag"]]);
    const mag = Number.isFinite(vMag) ? vMag : Number.isFinite(bMag) ? bMag : NaN;
    const majAx = parseFloat(cols[idx.MajAx]);
    const con = sanitizeField(cols[idx.Const]);
    const common = sanitizeField(cols[idx["Common names"]]).split(",")[0].trim();
    const typeLabel = DSO_TYPE_MAP[rawType] || rawType;

    const isCore = Boolean(mCode) || ICONIC_NON_MESSIER.has(name);
    const isAmateur =
      !isCore &&
      ((Number.isFinite(mag) && mag <= 12.2) ||
        (Number.isFinite(majAx) && majAx >= 6 && (!Number.isFinite(mag) || mag <= 13.5)));

    if (!isCore && !isAmateur) continue;

    const cleanId = name.replace(/^(NGC|IC)0+/, "$1 ");
    const row = [
      cleanId,
      mCode,
      common,
      typeLabel,
      roundStr(ra, 4),
      roundStr(dec, 3),
      Number.isFinite(mag) ? roundStr(mag, 2) : "",
      Number.isFinite(majAx) ? roundStr(majAx, 1) : "",
      con
    ];

    seen.add(cleanId);
    if (isCore) {
      core.push({ sortMag: Number.isFinite(mag) ? mag : 99, tsv: row.join("\t") });
    } else {
      amateur.push({ sortMag: Number.isFinite(mag) ? mag : 13, tsv: row.join("\t") });
    }
  }

  // Ensure LMC, SMC, Hyades, and Coalsack are present
  const extras = [
    ["LMC", "", "Large Magellanic Cloud", "Galaxy", "5.3928", "-69.756", "0.90", "645.0", "Dor"],
    ["SMC", "", "Small Magellanic Cloud", "Galaxy", "0.8772", "-72.800", "2.70", "320.0", "Tuc"],
    ["Mel 25", "", "Hyades", "Open Cluster", "4.4500", "15.867", "0.50", "330.0", "Tau"],
    ["Coalsack", "", "Coalsack Nebula", "Dark Nebula", "12.8833", "-63.000", "4.00", "420.0", "Cru"]
  ];
  for (const ex of extras) {
    if (!seen.has(ex[0])) {
      core.push({ sortMag: parseFloat(ex[6]), tsv: ex.join("\t") });
    }
  }

  core.sort((a, b) => a.sortMag - b.sortMag);
  amateur.sort((a, b) => a.sortMag - b.sortMag);

  const headerLine = "id\tm\tname\ttype\tra\tdec\tmag\tsize\tcon";
  const coreTsv = [headerLine, ...core.map((r) => r.tsv)].join("\n");
  const amateurTsv = [headerLine, ...amateur.map((r) => r.tsv)].join("\n");

  fs.writeFileSync(path.join(SCREEN_DATA, "dso_core.tsv"), coreTsv, "utf8");
  console.log(`[ok] dso_core.tsv: ${core.length} objects (${coreTsv.length} chars)`);
  console.log(`[ok] amateur_dso.tsv: ${amateur.length} objects (${amateurTsv.length} chars)`);
  return amateurTsv;
}

const CONSTELLATION_LORE = {
  And: "Home to the Andromeda Galaxy (M31), the nearest major spiral galaxy visible to the unaided eye.",
  Aqr: "A sprawling zodiac constellation rich in globular clusters and the Helix & Saturn Nebulae.",
  Aql: "Soaring across the Milky Way, anchored by bright white Altair in the Summer Triangle.",
  Ari: "First sign of the classical zodiac, home to the orange giant Hamal.",
  Aur: "Pentagon of winter stars led by golden Capella and three open clusters (M36, M37, M38).",
  Boo: "The Herdsman, led by brilliant orange-gold Arcturus, the brightest star in the northern sky.",
  Cnc: "Faint zodiac constellation sheltering the Beehive Cluster (M44), visible as a misty patch.",
  CMa: "Features Sirius, the brightest night star in Earth's sky, and open cluster M41.",
  Cap: "Ancient sea-goat constellation hosting bright globular cluster M30.",
  Car: "Deep southern Milky Way treasure trove containing Canopus and the mighty Carina Nebula.",
  Cas: "Distinctive W-shaped northern constellation riding high in the Milky Way.",
  Cen: "Southern powerhouse with Alpha Centauri (closest star system) and Omega Centauri.",
  Cep: "Royal northern house containing the prototype Cepheid variable star Delta Cephei.",
  Cet: "Vast celestial whale housing variable red giant Mira and barred spiral galaxy M77.",
  Cru: "The Southern Cross — iconic compact asterism pointing toward the south celestial pole alongside the Coalsack.",
  Cyg: "The Northern Cross flying down the Milky Way, led by supergiant Deneb and colorful double Albireo.",
  Dra: "Winding polar dragon wrapping around the northern ecliptic pole; Thuban was an ancient pole star.",
  Gem: "Twin stars Castor and Pollux crowning winter skies, with open cluster M35 at the foot.",
  Her: "Home to the Great Hercules Globular Cluster (M13), containing over 300,000 stars.",
  Leo: "Regal spring constellation led by blue-white Regulus and the Leo Triplet of galaxies.",
  Lyr: "Compact harp constellation anchored by brilliant Vega and the Ring Nebula (M57).",
  Oph: "The Serpent Bearer straddling the celestial equator, rich in summer globular clusters.",
  Ori: "Unmistakable winter hunter featuring Betelgeuse, Rigel, the Belt, and the Great Orion Nebula (M42).",
  Peg: "Dominated by the Great Square of Pegasus, guiding star-hoppers to Andromeda.",
  Per: "Heroic Milky Way constellation hosting the Double Cluster and the August Perseid radiant.",
  Sgr: "Points directly toward the Galactic Center of the Milky Way, bursting with nebulae and clusters.",
  Sco: "Striking summer scorpion led by fiery red supergiant Antares near the Milky Way core.",
  Tau: "Home to Aldebaran, the V-shaped Hyades, the Pleiades (M45), and the Crab Nebula (M1).",
  UMa: "Contains the Big Dipper / Plough, whose pointer stars aim straight at Polaris.",
  UMi: "Holds Polaris, the North Star, within a degree of the north celestial pole.",
  Vir: "Second-largest constellation, housing white-blue Spica and the massive Virgo Galaxy Cluster."
};

function buildConstellations(linesBuf, metaBuf) {
  console.log("[build] Parsing 88 IAU constellations...");
  const linesGeo = JSON.parse(linesBuf.toString("utf8"));
  const metaGeo = JSON.parse(metaBuf.toString("utf8"));

  const metaMap = new Map();
  for (const feat of metaGeo.features) {
    const id = feat.id;
    const props = feat.properties || {};
    const [lon, lat] = feat.geometry?.coordinates || [0, 0];
    metaMap.set(id, {
      id,
      name: props.name || id,
      en: props.en || props.name || id,
      ra: Number(degLonToRaHours(lon).toFixed(3)),
      dec: Number(lat.toFixed(2))
    });
  }

  const lineMap = new Map();
  for (const feat of linesGeo.features) {
    const id = feat.id;
    const polylines = [];
    const coords = feat.geometry?.coordinates || [];
    for (const seg of coords) {
      if (!Array.isArray(seg) || seg.length < 2) continue;
      polylines.push(
        seg.map(([lon, lat]) => [
          Number(degLonToRaHours(lon).toFixed(3)),
          Number(lat.toFixed(2))
        ])
      );
    }
    lineMap.set(id, polylines);
  }

  const out = [];
  for (const [id, meta] of metaMap.entries()) {
    out.push({
      id: meta.id,
      name: meta.name,
      en: meta.en,
      ra: meta.ra,
      dec: meta.dec,
      lines: lineMap.get(id) || [],
      lore: CONSTELLATION_LORE[id] || `${meta.en} (${meta.name}) — one of the 88 official IAU constellations.`
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  const jsonStr = JSON.stringify(out);
  fs.writeFileSync(path.join(SCREEN_DATA, "constellations.json"), jsonStr, "utf8");
  console.log(`[ok] constellations.json: ${out.length} constellations (${jsonStr.length} chars)`);
}

function buildMilkyWay(mwBuf) {
  console.log("[build] Simplifying Milky Way contours...");
  const mwGeo = JSON.parse(mwBuf.toString("utf8"));
  const tiers = [];

  for (const feat of mwGeo.features) {
    const id = feat.id || feat.properties?.id || "";
    // Keep outer band (ol1) and brighter inner galactic core band (ol2 / ol3)
    if (id !== "ol1" && id !== "ol2" && id !== "ol3") continue;
    const level = id === "ol1" ? 1 : id === "ol2" ? 2 : 3;
    const polys = [];

    const geomType = feat.geometry?.type;
    const rawPolys =
      geomType === "MultiPolygon"
        ? feat.geometry.coordinates
        : geomType === "Polygon"
        ? [feat.geometry.coordinates]
        : [];

    for (const poly of rawPolys) {
      const outerRing = poly[0];
      if (!outerRing || outerRing.length < 4) continue;
      const simplified = [];
      let prevLon = null;
      let prevLat = null;
      for (const [lon, lat] of outerRing) {
        if (
          prevLon === null ||
          Math.abs(lon - prevLon) >= 1.1 ||
          Math.abs(lat - prevLat) >= 1.1
        ) {
          simplified.push([
            Number(degLonToRaHours(lon).toFixed(2)),
            Number(lat.toFixed(1))
          ]);
          prevLon = lon;
          prevLat = lat;
        }
      }
      if (simplified.length >= 4) {
        polys.push(simplified);
      }
    }
    if (polys.length > 0) {
      tiers.push({ level, polygons: polys });
    }
  }

  const jsonStr = JSON.stringify(tiers);
  fs.writeFileSync(path.join(SCREEN_DATA, "milky_way.json"), jsonStr, "utf8");
  console.log(`[ok] milky_way.json: ${tiers.length} tiers (${jsonStr.length} chars)`);
}

function buildCities() {
  // Curated global cities & dark-sky reserves: [name, country, lat, lon, bortle]
  const raw = [
    ["New York", "US", 40.71, -74.01, 9],
    ["Los Angeles", "US", 34.05, -118.24, 9],
    ["Chicago", "US", 41.88, -87.63, 9],
    ["Houston", "US", 29.76, -95.37, 9],
    ["Phoenix", "US", 33.45, -112.07, 8],
    ["Denver", "US", 39.74, -104.99, 7],
    ["Seattle", "US", 47.61, -122.33, 8],
    ["San Francisco", "US", 37.77, -122.42, 8],
    ["Miami", "US", 25.76, -80.19, 8],
    ["Boston", "US", 42.36, -71.06, 8],
    ["Anchorage", "US", 61.22, -149.9, 6],
    ["Honolulu", "US", 21.31, -157.86, 6],
    ["Flagstaff (Dark Sky City)", "US", 35.2, -111.65, 3],
    ["Mauna Kea Summit", "US", 19.82, -155.47, 1],
    ["Big Bend Dark Sky Park", "US", 29.25, -103.25, 1],
    ["Toronto", "CA", 43.65, -79.38, 8],
    ["Vancouver", "CA", 49.28, -123.12, 8],
    ["Montreal", "CA", 45.5, -73.57, 8],
    ["Banff", "CA", 51.18, -115.57, 3],
    ["Yellowknife", "CA", 62.45, -114.37, 3],
    ["Mexico City", "MX", 19.43, -99.13, 9],
    ["Guadalajara", "MX", 20.66, -103.35, 8],
    ["Cancun", "MX", 21.16, -86.85, 6],
    ["Sao Paulo", "BR", -23.55, -46.63, 9],
    ["Rio de Janeiro", "BR", -22.91, -43.17, 9],
    ["Brasilia", "BR", -15.79, -47.88, 7],
    ["Belo Horizonte", "BR", -19.92, -43.94, 8],
    ["Curitiba", "BR", -25.43, -49.27, 8],
    ["Porto Alegre", "BR", -30.03, -51.23, 8],
    ["Salvador", "BR", -12.97, -38.5, 8],
    ["Manaus", "BR", -3.12, -60.02, 7],
    ["Florianopolis", "BR", -27.6, -48.55, 6],
    ["Alto Paraiso (Chapada)", "BR", -14.13, -47.51, 2],
    ["Buenos Aires", "AR", -34.6, -58.38, 9],
    ["Cordoba", "AR", -31.42, -64.18, 7],
    ["Bariloche", "AR", -41.13, -71.31, 3],
    ["Ushuaia", "AR", -54.8, -68.3, 3],
    ["Santiago", "CL", -33.45, -70.67, 8],
    ["San Pedro de Atacama", "CL", -22.91, -68.2, 1],
    ["La Silla Observatory", "CL", -29.26, -70.73, 1],
    ["Bogota", "CO", 4.71, -74.07, 9],
    ["Lima", "PE", -12.05, -77.04, 9],
    ["Cusco", "PE", -13.53, -71.97, 4],
    ["Quito", "EC", -0.18, -78.47, 7],
    ["Montevideo", "UY", -34.9, -56.16, 7],
    ["London", "GB", 51.51, -0.13, 9],
    ["Edinburgh", "GB", 55.95, -3.19, 7],
    ["Manchester", "GB", 53.48, -2.24, 8],
    ["Galloway Forest Park", "GB", 55.08, -4.46, 2],
    ["Dublin", "IE", 53.35, -6.26, 7],
    ["Kerry Dark Sky Reserve", "IE", 51.85, -10.22, 2],
    ["Paris", "FR", 48.86, 2.35, 9],
    ["Lyon", "FR", 45.76, 4.84, 8],
    ["Marseille", "FR", 43.3, 5.37, 8],
    ["Pic du Midi", "FR", 42.94, 0.14, 2],
    ["Madrid", "ES", 40.42, -3.7, 9],
    ["Barcelona", "ES", 41.39, 2.17, 8],
    ["La Palma (Roque)", "ES", 28.76, -17.89, 1],
    ["Tenerife (Teide)", "ES", 28.27, -16.64, 2],
    ["Lisbon", "PT", 38.72, -9.14, 8],
    ["Porto", "PT", 41.15, -8.61, 7],
    ["Alqueva Dark Sky", "PT", 38.42, -7.49, 2],
    ["Berlin", "DE", 52.52, 13.4, 8],
    ["Munich", "DE", 48.14, 11.58, 8],
    ["Hamburg", "DE", 53.55, 10.0, 8],
    ["Westhavelland Dark Sky", "DE", 52.71, 12.35, 3],
    ["Rome", "IT", 41.9, 12.5, 8],
    ["Milan", "IT", 45.46, 9.19, 9],
    ["Florence", "IT", 43.77, 11.26, 7],
    ["Zurich", "CH", 47.37, 8.54, 7],
    ["Zermatt", "CH", 46.02, 7.75, 3],
    ["Vienna", "AT", 48.21, 16.37, 8],
    ["Amsterdam", "NL", 52.37, 4.9, 8],
    ["Brussels", "BE", 50.85, 4.35, 8],
    ["Prague", "CZ", 50.08, 14.44, 8],
    ["Warsaw", "PL", 52.23, 21.01, 8],
    ["Budapest", "HU", 47.5, 19.04, 8],
    ["Athens", "GR", 37.98, 23.73, 8],
    ["Istanbul", "TR", 41.01, 28.98, 9],
    ["Stockholm", "SE", 59.33, 18.07, 7],
    ["Oslo", "NO", 59.91, 10.75, 7],
    ["Tromso", "NO", 69.65, 18.96, 4],
    ["Copenhagen", "DK", 55.68, 12.57, 7],
    ["Helsinki", "FI", 60.17, 24.94, 7],
    ["Reykjavik", "IS", 64.15, -21.94, 5],
    ["Moscow", "RU", 55.76, 37.62, 9],
    ["Cairo", "EG", 30.04, 31.24, 9],
    ["Marrakech", "MA", 31.63, -7.98, 6],
    ["Ouarzazate (Atlas)", "MA", 30.92, -6.91, 2],
    ["Nairobi", "KE", -1.29, 36.82, 7],
    ["Cape Town", "ZA", -33.92, 18.42, 7],
    ["Sutherland (SALT)", "ZA", -32.38, 20.81, 1],
    ["Windhoek", "NA", -22.56, 17.08, 5],
    ["NamibRand Nature Reserve", "NA", -24.95, 16.06, 1],
    ["Dubai", "AE", 25.2, 55.27, 9],
    ["Tel Aviv", "IL", 32.09, 34.78, 8],
    ["Riyadh", "SA", 24.71, 46.68, 8],
    ["Mumbai", "IN", 19.08, 72.88, 9],
    ["New Delhi", "IN", 28.61, 77.21, 9],
    ["Bengaluru", "IN", 12.97, 77.59, 8],
    ["Hanle Dark Sky Reserve", "IN", 32.78, 78.96, 1],
    ["Bangkok", "TH", 13.76, 100.5, 9],
    ["Singapore", "SG", 1.35, 103.82, 9],
    ["Jakarta", "ID", -6.21, 106.85, 9],
    ["Manila", "PH", 14.6, 120.98, 9],
    ["Ho Chi Minh City", "VN", 10.82, 106.63, 9],
    ["Beijing", "CN", 39.9, 116.41, 9],
    ["Shanghai", "CN", 31.23, 121.47, 9],
    ["Hong Kong", "HK", 22.32, 114.17, 9],
    ["Taipei", "TW", 25.03, 121.57, 8],
    ["Seoul", "KR", 37.57, 126.98, 9],
    ["Tokyo", "JP", 35.68, 139.77, 9],
    ["Osaka", "JP", 34.69, 135.5, 9],
    ["Sapporo", "JP", 43.06, 141.35, 7],
    ["Ishigaki Dark Sky Park", "JP", 24.41, 124.16, 2],
    ["Sydney", "AU", -33.87, 151.21, 8],
    ["Melbourne", "AU", -37.81, 144.96, 8],
    ["Brisbane", "AU", -27.47, 153.03, 7],
    ["Perth", "AU", -31.95, 115.86, 7],
    ["Coonabarabran (Siding Spring)", "AU", -31.27, 149.06, 1],
    ["Alice Springs", "AU", -23.7, 133.88, 2],
    ["Auckland", "NZ", -36.85, 174.76, 7],
    ["Wellington", "NZ", -41.29, 174.78, 6],
    ["Aoraki Mt John (Tekapo)", "NZ", -43.99, 170.46, 1],
    ["McMurdo Station", "AQ", -77.85, 166.67, 2]
  ];

  const cities = raw.map(([n, c, lat, lon, bortle]) => ({ n, c, lat, lon, b: bortle }));
  const jsonStr = JSON.stringify(cities);
  fs.writeFileSync(path.join(SCREEN_DATA, "cities.json"), jsonStr, "utf8");
  console.log(`[ok] cities.json: ${cities.length} locations (${jsonStr.length} chars)`);
}

function buildTrivia() {
  const trivia = {
    Sun: {
      t: "A G2V yellow dwarf star holding 99.86% of the Solar System's mass. Light takes 8 minutes 20 seconds to reach Earth.",
      w: "Sun",
      s: "Sun"
    },
    Moon: {
      t: "Earth's only natural satellite, tidally locked so the same near side always faces us. Slowly receding by ~3.8 cm per year.",
      w: "Moon",
      s: "Moon"
    },
    Mercury: {
      t: "The smallest, innermost planet. Never strays more than 28° from the Sun, making it a challenging twilight catch.",
      w: "Mercury_(planet)",
      s: "Mercury"
    },
    Venus: {
      t: "Earth's twin in size, shrouded in reflective sulfuric acid clouds—the brightest natural object in the night sky after the Moon.",
      w: "Venus",
      s: "Venus"
    },
    Mars: {
      t: "The Red Planet, colored by iron oxide dust. Hosts Olympus Mons, the tallest volcano in the Solar System.",
      w: "Mars",
      s: "Mars"
    },
    Jupiter: {
      t: "The Solar System's largest planet. Even small binoculars reveal its four Galilean moons: Io, Europa, Ganymede, and Callisto.",
      w: "Jupiter",
      s: "Jupiter"
    },
    Saturn: {
      t: "Famous for its icy ring system spanning 282,000 km across yet often only tens of meters thick. Rings are visible in small telescopes.",
      w: "Saturn",
      s: "Saturn"
    },
    Uranus: {
      t: "An ice giant rotating nearly on its side (98° axial tilt). Just barely visible to sharp naked eyes under Bortle 1–2 dark skies.",
      w: "Uranus",
      s: "Uranus"
    },
    Neptune: {
      t: "The farthest major planet, predicted mathematically before it was seen in 1846. Requires binoculars or a telescope.",
      w: "Neptune",
      s: "Neptune"
    },
    Pluto: {
      t: "Largest known dwarf planet in the Kuiper Belt, featuring the nitrogen-ice heart plain Tombaugh Regio.",
      w: "Pluto",
      s: "Pluto"
    },
    Sirius: {
      t: "Brightest star in Earth's night sky (Alpha Canis Majoris). Actually a binary system with white dwarf Sirius B, just 8.6 ly away.",
      w: "Sirius",
      s: "* alf CMa"
    },
    Canopus: {
      t: "Second-brightest night star and a luminous F-type supergiant ~310 ly away, long used as a navigation beacon for spacecraft.",
      w: "Canopus",
      s: "* alf Car"
    },
    "Rigil Kentaurus": {
      t: "Alpha Centauri A/B, our Sun's closest bright stellar neighbor at 4.37 ly (alongside red dwarf Proxima Centauri at 4.24 ly).",
      w: "Alpha_Centauri",
      s: "* alf Cen"
    },
    Arcturus: {
      t: "Brightest star in the northern celestial hemisphere—an ancient red-orange giant passing swiftly through the Milky Way's disk.",
      w: "Arcturus",
      s: "* alf Boo"
    },
    Vega: {
      t: "A rapidly spinning blue-white star only 25 ly away that served as the zero-point reference for the visual magnitude scale.",
      w: "Vega",
      s: "* alf Lyr"
    },
    Capella: {
      t: "Appears as one bright golden star in Auriga, yet is actually a quadruple system of two giant pairs and two red dwarfs.",
      w: "Capella",
      s: "* alf Aur"
    },
    Rigel: {
      t: "A dazzling blue supergiant ~860 ly away at Orion's foot, shining roughly 120,000 times brighter than our Sun.",
      w: "Rigel",
      s: "* bet Ori"
    },
    Procyon: {
      t: "Brightest star in Canis Minor ('before the dog', rising just ahead of Sirius in northern latitudes) at 11.5 ly away.",
      w: "Procyon",
      s: "* alf CMi"
    },
    Betelgeuse: {
      t: "A colossal red supergiant at Orion's shoulder—if placed at our Sun's center, its surface would engulf the asteroid belt.",
      w: "Betelgeuse",
      s: "* alf Ori"
    },
    Achernar: {
      t: "The flattest known star in the Milky Way: spinning so fast its equatorial diameter is over 35% wider than its polar diameter.",
      w: "Achernar",
      s: "* alf Eri"
    },
    Hadar: {
      t: "Beta Centauri, one of the two 'Southern Pointers' aimed straight at the Southern Cross.",
      w: "Beta_Centauri",
      s: "* bet Cen"
    },
    Altair: {
      t: "A fast-spinning A-type star just 16.7 ly away forming the southern vertex of the Summer Triangle.",
      w: "Altair",
      s: "* alf Aql"
    },
    Acrux: {
      t: "Brightest star of the Southern Cross (Crux), a triple star system ~320 ly away.",
      w: "Acrux",
      s: "* alf Cru"
    },
    Aldebaran: {
      t: "The fiery orange eye of Taurus, sitting in front of—though physically much closer than—the Hyades star cluster.",
      w: "Aldebaran",
      s: "* alf Tau"
    },
    Antares: {
      t: "A massive red supergiant ('Rival of Mars') glowing at the heart of Scorpius ~550 ly away.",
      w: "Antares",
      s: "* alf Sco"
    },
    Spica: {
      t: "A close spectroscopic binary of two hot blue stars orbiting each other every 4 days, distorting each other into egg shapes.",
      w: "Spica",
      s: "* alf Vir"
    },
    Pollux: {
      t: "The brightest star in Gemini and the closest giant star to Earth at 33.8 ly, hosting a confirmed exoplanet.",
      w: "Pollux_(star)",
      s: "* bet Gem"
    },
    Fomalhaut: {
      t: "Known as the 'Lonely Star of Autumn', surrounded by a famous icy debris ring 25 ly from Earth.",
      w: "Fomalhaut",
      s: "* alf PsA"
    },
    Deneb: {
      t: "One of the most luminous stars in the Milky Way (~200,000 Suns) marking the tail of Cygnus.",
      w: "Deneb",
      s: "* alf Cyg"
    },
    Regulus: {
      t: "Brightest star in Leo, sitting almost directly on the ecliptic so the Moon and planets occasionally occult it.",
      w: "Regulus",
      s: "* alf Leo"
    },
    Polaris: {
      t: "The current North Star, a triple system anchored by a Cepheid variable supergiant ~430 ly away within 0.7° of the pole.",
      w: "Polaris",
      s: "* alf UMi"
    },
    Castor: {
      t: "Appears as one bright star next to Pollux, but is an intricate six-star sextuple system.",
      w: "Castor_(star)",
      s: "* alf Gem"
    },
    Bellatrix: {
      t: "Orion's 'Amazon Star', a luminous B2 blue giant ~250 ly away.",
      w: "Bellatrix",
      s: "* gam Ori"
    },
    Alnilam: {
      t: "The central jewel of Orion's Belt—a colossal blue supergiant ~2,000 ly away.",
      w: "Alnilam",
      s: "* eps Ori"
    },
    Mizar: {
      t: "Famous double star in the Big Dipper's handle paired with Alcor—a classic naked-eye eyesight test and 6-star system.",
      w: "Mizar_and_Alcor",
      s: "* zet UMa"
    },
    Albireo: {
      t: "Often called the prettiest double star in the sky: a striking gold-and-sapphire pair in any small telescope.",
      w: "Albireo",
      s: "* bet Cyg"
    },
    Algol: {
      t: "The 'Demon Star' in Perseus, an eclipsing binary whose brightness visibly dips every 2.87 days.",
      w: "Algol",
      s: "* bet Per"
    },
    M1: {
      t: "Crab Nebula — expanding remnant of a bright supernova witnessed by astronomers in 1054 AD, powered by a pulsar.",
      w: "Crab_Nebula",
      s: "M 1"
    },
    M13: {
      t: "Great Hercules Cluster — a dense spherical ball of ~300,000 ancient stars 22,200 ly away.",
      w: "Messier_13",
      s: "M 13"
    },
    M31: {
      t: "Andromeda Galaxy — the most distant object easily visible to the naked eye at 2.5 million light-years.",
      w: "Andromeda_Galaxy",
      s: "M 31"
    },
    M42: {
      t: "Great Orion Nebula — a stellar nursery 1,344 ly away where thousands of newborn stars and protoplanetary disks are forming.",
      w: "Orion_Nebula",
      s: "M 42"
    },
    M44: {
      t: "Beehive Cluster (Praesepe) — a nearby open star cluster ~600 ly away visible as a soft glow to the naked eye.",
      w: "Beehive_Cluster",
      s: "M 44"
    },
    M45: {
      t: "The Pleiades (Seven Sisters) — young hot blue stars wrapped in delicate wisps of reflection nebulosity.",
      w: "Pleiades",
      s: "M 45"
    },
    M51: {
      t: "Whirlpool Galaxy — classic grand-design spiral galaxy interacting gravitationally with companion NGC 5195.",
      w: "Whirlpool_Galaxy",
      s: "M 51"
    },
    M57: {
      t: "Ring Nebula — glowing shell of ionized gas shed by a dying Sun-like star, looking like a tiny smoke ring in telescopes.",
      w: "Ring_Nebula",
      s: "M 57"
    },
    M8: {
      t: "Lagoon Nebula — a vast glowing emission nebula and star cluster sitting near the Milky Way core in Sagittarius.",
      w: "Lagoon_Nebula",
      s: "M 8"
    },
    M20: {
      t: "Trifid Nebula — a striking tri-lobed emission, reflection, and dark nebula trio in Sagittarius.",
      w: "Trifid_Nebula",
      s: "M 20"
    },
    M27: {
      t: "Dumbbell Nebula — the first planetary nebula ever discovered (1764) and one of the brightest in small telescopes.",
      w: "Dumbbell_Nebula",
      s: "M 27"
    },
    M81: {
      t: "Bode's Galaxy — bright grand-design spiral 12 million ly away, often framed alongside starburst neighbor M82.",
      w: "Messier_81",
      s: "M 81"
    },
    M104: {
      t: "Sombrero Galaxy — edge-on spiral famous for its huge glowing central bulge and dark equatorial dust lane.",
      w: "Sombrero_Galaxy",
      s: "M 104"
    },
    "NGC 5139": {
      t: "Omega Centauri — the largest and brightest globular cluster in the Milky Way, packing ~10 million stars.",
      w: "Omega_Centauri",
      s: "NGC 5139"
    },
    LMC: {
      t: "Large Magellanic Cloud — a satellite dwarf galaxy of the Milky Way ~163,000 ly away hosting the Tarantula Nebula.",
      w: "Large_Magellanic_Cloud",
      s: "LMC"
    },
    SMC: {
      t: "Small Magellanic Cloud — a dwarf irregular satellite galaxy ~200,000 ly away gracing southern dark skies.",
      w: "Small_Magellanic_Cloud",
      s: "SMC"
    }
  };

  const jsonStr = JSON.stringify(trivia);
  fs.writeFileSync(path.join(SCREEN_DATA, "trivia.json"), jsonStr, "utf8");
  console.log(`[ok] trivia.json: ${Object.keys(trivia).length} entries (${jsonStr.length} chars)`);
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function writeAmateurPack(amateurStarsTsv, amateurDsoTsv) {
  const files = [
    { key: "amateur_stars", name: "amateur_stars.tsv", content: amateurStarsTsv },
    { key: "amateur_dso", name: "amateur_dso.tsv", content: amateurDsoTsv }
  ];

  const manifest = {
    version: "1.0.0",
    generatedAt: new Date().toISOString(),
    files: {}
  };

  for (const item of files) {
    const rawBuf = Buffer.from(item.content, "utf8");
    const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });

    fs.writeFileSync(path.join(DIST_PACK, item.name), rawBuf);
    fs.writeFileSync(path.join(DIST_PACK, `${item.name}.gz`), gzBuf);

    manifest.files[item.key] = {
      gzName: `${item.name}.gz`,
      gzBytes: gzBuf.byteLength,
      gzSha256: sha256Hex(gzBuf),
      rawBytes: rawBuf.byteLength,
      rawSha256: sha256Hex(rawBuf)
    };
    console.log(
      `[pack] ${item.name}.gz: ${gzBuf.byteLength} B (raw ${rawBuf.byteLength} B) sha256=${manifest.files[item.key].gzSha256.slice(0, 12)}...`
    );
  }

  fs.writeFileSync(
    path.join(DIST_PACK, "pack_manifest.json"),
    JSON.stringify(manifest, null, 2),
    "utf8"
  );

  // Update screen/pack_config.js with exact 4-point hashes and byte sizes
  const packConfigPath = path.join(ROOT, "screen", "pack_config.js");
  let cfgSrc = fs.readFileSync(packConfigPath, "utf8");
  for (const key of ["amateur_stars", "amateur_dso"]) {
    const m = manifest.files[key];
    const re = new RegExp(`(${key}:\\s*\\{[\\s\\S]*?gzBytes:\\s*)\\d+(,\\s*gzSha256:\\s*)"[^"]*"(,\\s*rawBytes:\\s*)\\d+(,\\s*rawSha256:\\s*)"[^"]*"`, "m");
    cfgSrc = cfgSrc.replace(
      re,
      `$1${m.gzBytes}$2"${m.gzSha256}"$3${m.rawBytes}$4"${m.rawSha256}"`
    );
  }
  fs.writeFileSync(packConfigPath, cfgSrc, "utf8");
  console.log("[ok] Updated screen/pack_config.js with 4-point hashes & byte sizes");
}

function reportCharBudget() {
  let totalChars = 0;
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if ([".git", "node_modules", "tmp", "dist_pack", "tests"].includes(ent.name)) continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(js|mjs|json|html|css|tsv|md)$/i.test(ent.name)) {
        totalChars += fs.readFileSync(p, "utf8").length;
      }
    }
  }
  walk(ROOT);
  console.log(`[budget] Current committed-equivalent text size (excluding tests/dist_pack): ${totalChars.toLocaleString()} / 600,000 chars`);
}

async function main() {
  const [hygBuf, ngcBuf, linesBuf, metaBuf, mwBuf] = await Promise.all([
    fetchWithFallback(SOURCES.hyg, "hyg.csv.gz"),
    fetchWithFallback(SOURCES.openNgc, "NGC.csv"),
    fetchWithFallback(SOURCES.constLines, "constellations.lines.json"),
    fetchWithFallback(SOURCES.constMeta, "constellations.json"),
    fetchWithFallback(SOURCES.milkyWay, "mw.json")
  ]);

  const amateurStarsTsv = buildStars(hygBuf);
  const amateurDsoTsv = buildDsos(ngcBuf);
  buildConstellations(linesBuf, metaBuf);
  buildMilkyWay(mwBuf);
  buildCities();
  buildTrivia();
  writeAmateurPack(amateurStarsTsv, amateurDsoTsv);
  reportCharBudget();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
