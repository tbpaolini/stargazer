#!/usr/bin/env node
/** @file Offline catalog generator fetching and compressing HYG, OpenNGC, cities, and trivia packs */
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
import { compileExpandedTriviaTsv, normalizeTriviaParagraphs } from "./trivia_sources.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SCREEN_DIR = path.join(ROOT, "screen");
const DIST_PACK = path.join(ROOT, "dist_pack");
const CACHE_DIR = path.join(ROOT, "tmp", "catalog_sources");

fs.mkdirSync(DIST_PACK, { recursive: true });
fs.mkdirSync(CACHE_DIR, { recursive: true });

/** Escape Template Literal @param {*} s @returns {*} */
function escapeTemplateLiteral(s) {
  return s.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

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
  cities15000: [
    "https://download.geonames.org/export/dump/cities15000.zip"
  ],
  admin1: [
    "https://download.geonames.org/export/dump/admin1CodesASCII.txt"
  ],
  countryInfo: [
    "https://download.geonames.org/export/dump/countryInfo.txt"
  ]
};

/** Fetch With Fallback @param {*} urls @param {*} cacheFile @returns {Promise<*>} */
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

/** Parse Delimited Line @param {*} line @param {*} sep */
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

/** Sanitize Field @param {*} val @returns {*} */
function sanitizeField(val) {
  return String(val ?? "")
    .replace(/[\t\r\n]+/g, " ")
    .trim();
}

/** Round Str @param {*} num @param {*} decimals @returns {*} */
function roundStr(num, decimals) {
  if (!Number.isFinite(num)) return "";
  return Number(num.toFixed(decimals)).toString();
}

/** Parse Hms To Hours @param {*} str @returns {*} */
function parseHmsToHours(str) {
  if (!str) return NaN;
  const parts = str.trim().split(":").map(Number);
  if (parts.length < 2 || parts.some(Number.isNaN)) return NaN;
  const [h, m, s = 0] = parts;
  return h + m / 60 + s / 3600;
}

/** Parse Dms To Deg @param {*} str @returns {*} */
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

/** Deg Lon To Ra Hours @param {*} lonDeg @returns {*} */
function degLonToRaHours(lonDeg) {
  let d = ((lonDeg % 360) + 360) % 360;
  return d / 15;
}

/** Collect Constellation Vertices @param {*} constellations @returns {*} */
function collectConstellationVertices(constellations) {
  const verts = [];
  for (const c of constellations || []) {
    for (const seg of c.lines || []) {
      for (const pt of seg) {
        if (Array.isArray(pt) && pt.length >= 2) verts.push([pt[0], pt[1]]);
      }
    }
  }
  return verts;
}

/** Is Near Constellation Vertex @param {*} raHours @param {*} decDeg @param {*} verts @returns {*} */
function isNearConstellationVertex(raHours, decDeg, verts) {
  const cosDec = Math.max(0.05, Math.cos((decDeg * Math.PI) / 180));
  for (let i = 0; i < verts.length; i++) {
    const [vRa, vDec] = verts[i];
    if (Math.abs(decDeg - vDec) > 0.25) continue;
    let dRa = Math.abs(raHours - vRa);
    if (dRa > 12) dRa = 24 - dRa;
    if (dRa * 15 * cosDec <= 0.25) return true;
  }
  return false;
}

/** Build Stars @param {*} hygBuf @param {*} constellations */
function buildStars(hygBuf, constellations = []) {
  console.log("[build] Parsing HYG stars...");
  const constVerts = collectConstellationVertices(constellations);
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
    if (!Number.isFinite(mag)) continue;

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

    if (mag <= 5.0 || (mag <= 6.5 && isNearConstellationVertex(ra, dec, constVerts))) {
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

  const dataStarsSrc = `export const STARS_CORE_TSV = \`${escapeTemplateLiteral(coreTsv)}\`;\n`;
  fs.writeFileSync(path.join(SCREEN_DIR, "data_stars.js"), dataStarsSrc, "utf8");
  console.log(`[ok] data_stars.js: ${coreRows.length} stars (${dataStarsSrc.length} chars)`);
  console.log(`[ok] amateur_stars.tsv: ${amateurRows.length} stars (${amateurTsv.length} chars)`);
  return { coreTsv, amateurTsv };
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
  OCl: "Open Cluster",
  Gb: "Globular Cluster",
  GCl: "Globular Cluster",
  PN: "Planetary Nebula",
  HII: "Emission Nebula",
  EmN: "Emission Nebula",
  RfN: "Reflection Nebula",
  Neb: "Nebula",
  SNR: "Supernova Remnant",
  "Cl+N": "Cluster + Nebula",
  "*Ass": "Star Association",
  DrkN: "Dark Nebula",
  Nova: "Nova",
  Dup: "Duplicate",
  NonEx: "Nonexistent",
  "*": "Star",
  "**": "Double Star"
};

const CURATED_DSO_DIST_LY = {
  M31: 2540000, M32: 2490000, M110: 2690000, M33: 2730000,
  M42: 1344, M43: 1600, M45: 444, M1: 6500, M8: 4100, M16: 5700,
  M17: 5500, M20: 4100, M27: 1360, M57: 2570, M78: 1350, M97: 2030,
  M13: 22200, M4: 7200, M5: 24500, M15: 33600, M22: 10600,
  M7: 980, M6: 1600, M44: 577, M35: 2800, M37: 4500, M67: 2800,
  M51: 23500000, M81: 11800000, M82: 11900000, M101: 20900000, M104: 31100000,
  LMC: 163000, SMC: 200000, "Mel 25": 153, Coalsack: 600,
  "NGC 5139": 17090, "NGC 104": 14500, "NGC 3372": 8500, "NGC 2070": 160000,
  "NGC 7000": 2590, "NGC 2237": 5200, "NGC 2244": 5200, "NGC 6960": 2400,
  "NGC 6992": 2400, "NGC 7293": 655, "NGC 6543": 3300, "NGC 869": 7500,
  "NGC 884": 7500, "NGC 253": 11400000, "NGC 5128": 12400000,
  "IC 434": 1375, "NGC 2024": 1350, "NGC 1499": 1000
};

/** Build Dsos @param {*} ngcBuf */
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
    const minAx = parseFloat(cols[idx.MinAx]);
    const pa = parseFloat(cols[idx.PosAng]);
    const hubble = sanitizeField(cols[idx.Hubble]).slice(0, 10);
    const surfBr = parseFloat(cols[idx.SurfBr]);
    const pax = parseFloat(cols[idx.Pax]);
    const redshift = parseFloat(cols[idx.Redshift]);
    const con = sanitizeField(cols[idx.Const]);
    const allCommon = sanitizeField(cols[idx["Common names"]])
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const common = allCommon[0] || "";
    const alts = allCommon.slice(1).join(", ");
    const typeLabel = DSO_TYPE_MAP[rawType] || rawType;

    const isCore = Boolean(mCode) || ICONIC_NON_MESSIER.has(name);
    const isAmateur =
      !isCore &&
      ((Number.isFinite(mag) && mag <= 13.5) ||
        (Number.isFinite(majAx) && majAx >= 4 && (!Number.isFinite(mag) || mag <= 14.5)));

    if (!isCore && !isAmateur) continue;

    const cleanId = name.replace(/^(NGC|IC)0+/, "$1 ");
    const distLy = CURATED_DSO_DIST_LY[mCode] ?? CURATED_DSO_DIST_LY[cleanId] ?? "";
    const row = [
      cleanId,
      mCode,
      common,
      typeLabel,
      roundStr(ra, 4),
      roundStr(dec, 3),
      Number.isFinite(mag) ? roundStr(mag, 2) : "",
      Number.isFinite(majAx) ? roundStr(majAx, 1) : "",
      con,
      alts,
      Number.isFinite(minAx) ? roundStr(minAx, 1) : "",
      Number.isFinite(pa) ? roundStr(pa, 0) : "",
      hubble,
      Number.isFinite(surfBr) ? roundStr(surfBr, 1) : "",
      Number.isFinite(pax) && pax > 0 ? roundStr(pax, 3) : "",
      Number.isFinite(redshift) ? roundStr(redshift, 5) : "",
      distLy ? String(distLy) : ""
    ];

    seen.add(cleanId);
    if (isCore) {
      core.push({ sortMag: Number.isFinite(mag) ? mag : 99, tsv: row.join("\t") });
    } else {
      amateur.push({ sortMag: Number.isFinite(mag) ? mag : 13.5, tsv: row.join("\t") });
    }
  }

  // Ensure LMC, SMC, Hyades, Coalsack, and Pleiades (M45) are present
  const extras = [
    ["Mel 22", "M45", "Pleiades", "Open Cluster", "3.7900", "24.117", "1.60", "110.0", "Tau", "Seven Sisters, Subaru", "110.0", "", "", "", "", "", "444"],
    ["LMC", "", "Large Magellanic Cloud", "Galaxy", "5.3928", "-69.756", "0.90", "645.0", "Dor", "", "550.0", "170", "SB(s)m", "", "", "", "163000"],
    ["SMC", "", "Small Magellanic Cloud", "Galaxy", "0.8772", "-72.800", "2.70", "320.0", "Tuc", "", "205.0", "45", "SB(s)m", "", "", "", "200000"],
    ["Mel 25", "", "Hyades", "Open Cluster", "4.4500", "15.867", "0.50", "330.0", "Tau", "", "330.0", "", "", "", "", "", "153"],
    ["Coalsack", "", "Coalsack Nebula", "Dark Nebula", "12.8833", "-63.000", "4.00", "420.0", "Cru", "", "300.0", "", "", "", "", "", "600"]
  ];
  for (const ex of extras) {
    if (!seen.has(ex[0])) {
      core.push({ sortMag: parseFloat(ex[6]), tsv: ex.join("\t") });
    }
  }

  core.sort((a, b) => a.sortMag - b.sortMag);
  amateur.sort((a, b) => a.sortMag - b.sortMag);

  const headerLine = "id\tm\tname\ttype\tra\tdec\tmag\tsize\tcon\talts\tminAx\tpa\thubble\tsurfBr\tpax\tz\tdistLy";
  const coreTsv = [headerLine, ...core.map((r) => r.tsv)].join("\n");
  const amateurTsv = [headerLine, ...amateur.map((r) => r.tsv)].join("\n");

  const dataDsoSrc = `export const DSO_CORE_TSV = \`${escapeTemplateLiteral(coreTsv)}\`;\n`;
  fs.writeFileSync(path.join(SCREEN_DIR, "data_dso.js"), dataDsoSrc, "utf8");
  console.log(`[ok] data_dso.js: ${core.length} objects (${dataDsoSrc.length} chars)`);
  console.log(`[ok] amateur_dso.tsv: ${amateur.length} objects (${amateurTsv.length} chars)`);
  return { coreTsv, amateurTsv };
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

const CONSTELLATION_ALTS = {
  And: ["Chained Maiden"],
  Aqr: ["Water Bearer"],
  Aql: ["Eagle"],
  Ari: ["Ram"],
  Aur: ["Charioteer"],
  Boo: ["Herdsman"],
  Cnc: ["Crab"],
  CMa: ["Great Dog"],
  CMi: ["Little Dog"],
  Cap: ["Sea Goat"],
  Car: ["Keel"],
  Cas: ["Cassie", "W Constellation", "Queen"],
  Cen: ["Centaur"],
  Cru: ["Southern Cross", "Cross"],
  Cyg: ["Northern Cross", "Swan"],
  Dra: ["Dragon"],
  Eri: ["River"],
  Gem: ["Twins"],
  Her: ["Kneeler"],
  Hya: ["Water Snake"],
  Leo: ["Lion"],
  Lib: ["Scales"],
  Lyr: ["Harp", "Lyre"],
  Oph: ["Serpent Bearer"],
  Ori: ["Hunter"],
  Peg: ["Great Square", "Winged Horse"],
  Per: ["Hero"],
  Psc: ["Fishes"],
  PsA: ["Southern Fish"],
  Sgr: ["Archer", "Teapot"],
  Sco: ["Scorpion", "Scorpio"],
  Tau: ["Bull"],
  UMa: ["Big Dipper", "Plough", "Great Bear", "Ursa Major"],
  UMi: ["Little Dipper", "Little Bear", "Ursa Minor"],
  Vir: ["Virgin", "Maiden"]
};

/** Build Constellations @param {*} linesBuf @param {*} metaBuf */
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
      alts: CONSTELLATION_ALTS[id] || [],
      ra: meta.ra,
      dec: meta.dec,
      lines: lineMap.get(id) || [],
      lore: CONSTELLATION_LORE[id] || ""
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  const src = `export const CONSTELLATIONS = ${JSON.stringify(out)};\n`;
  fs.writeFileSync(path.join(SCREEN_DIR, "data_constellations.js"), src, "utf8");
  console.log(`[ok] data_constellations.js: ${out.length} constellations (${src.length} chars)`);
  return out;
}

/** Build Cities @param {*} citiesZipBuf @param {*} admin1Buf @param {*} countryInfoBuf */
function buildCities(citiesZipBuf, admin1Buf, countryInfoBuf) {
  console.log("[build] Parsing GeoNames global cities (pop >= 50,000 + capitals + dark-sky reserves)...");

  // Extract cities15000.txt from ZIP using central directory (handles data descriptors cleanly)
  function extractZipFile(buf, targetName) {
    let eocdOffset = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset < 0) throw new Error("ZIP EOCD not found");
    const cdCount = buf.readUInt16LE(eocdOffset + 10);
    let pos = buf.readUInt32LE(eocdOffset + 16);
    for (let i = 0; i < cdCount; i++) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error("Invalid ZIP central directory header");
      const method = buf.readUInt16LE(pos + 10);
      const compSize = buf.readUInt32LE(pos + 20);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const localOff = buf.readUInt32LE(pos + 42);
      const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
      pos += 46 + nameLen + extraLen + commentLen;
      if (name === targetName || name.endsWith("/" + targetName)) {
        const lNameLen = buf.readUInt16LE(localOff + 26);
        const lExtraLen = buf.readUInt16LE(localOff + 28);
        const dataStart = localOff + 30 + lNameLen + lExtraLen;
        const compBuf = buf.subarray(dataStart, dataStart + compSize);
        if (method === 0) return compBuf;
        if (method === 8) return zlib.inflateRawSync(compBuf);
        throw new Error(`Unsupported ZIP compression method: ${method}`);
      }
    }
    throw new Error(`File ${targetName} not found in ZIP`);
  }

  // Parse countryInfo.txt: ISO2 -> full country name
  const countryMap = new Map();
  for (const line of countryInfoBuf.toString("utf8").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const cols = line.split("\t");
    if (cols[0] && cols[4]) countryMap.set(cols[0].trim(), sanitizeField(cols[4]));
  }
  countryMap.set("AQ", "Antarctica");

  // Parse admin1CodesASCII.txt: "CC.CODE" -> state/province name
  const admin1Map = new Map();
  for (const line of admin1Buf.toString("utf8").split(/\r?\n/)) {
    if (!line) continue;
    const cols = line.split("\t");
    if (cols[0] && cols[1]) admin1Map.set(cols[0].trim(), sanitizeField(cols[1]));
  }

  function popToBortle(pop) {
    if (pop >= 2000000) return 9;
    if (pop >= 500000) return 8;
    if (pop >= 150000) return 7;
    if (pop >= 50000) return 6;
    if (pop >= 15000) return 5;
    return 4;
  }

  const citiesTxt = extractZipFile(citiesZipBuf, "cities15000.txt").toString("utf8");
  const allCities = [];
  const seenKeys = new Set();

  for (const line of citiesTxt.split(/\r?\n/)) {
    if (!line) continue;
    const cols = line.split("\t");
    if (cols.length < 15) continue;
    const name = sanitizeField(cols[1]);
    const ascii = sanitizeField(cols[2]) || name;
    const lat = parseFloat(cols[4]);
    const lon = parseFloat(cols[5]);
    const fcode = sanitizeField(cols[7]);
    const cc = sanitizeField(cols[8]);
    const admin1Code = sanitizeField(cols[10]);
    const pop = parseInt(cols[14], 10) || 0;
    const tz = sanitizeField(cols[17] || "");

    if (!name || !cc || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (pop < 50000 && fcode !== "PPLC") continue;

    const country = countryMap.get(cc) || cc;
    const admin1 = admin1Map.get(`${cc}.${admin1Code}`) || "";
    const bortle = popToBortle(pop);
    const dedupKey = `${ascii.toLowerCase()}|${cc}|${lat.toFixed(1)}|${lon.toFixed(1)}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    allCities.push({
      name,
      ascii,
      admin1,
      country,
      cc,
      lat: Number(lat.toFixed(2)),
      lon: Number(lon.toFixed(2)),
      bortle,
      pop,
      tz
    });
  }

  // Curated global dark-sky reserves & observatories (preserved with exact Bortle 1-3)
  const darkSkyReserves = [
    ["Flagstaff (Dark Sky City)", "Flagstaff (Dark Sky City)", "Arizona", "United States", "US", 35.2, -111.65, 3, 76000, "America/Phoenix"],
    ["Mauna Kea Summit", "Mauna Kea Summit", "Hawaii", "United States", "US", 19.82, -155.47, 1, 1000, "Pacific/Honolulu"],
    ["Big Bend Dark Sky Park", "Big Bend Dark Sky Park", "Texas", "United States", "US", 29.25, -103.25, 1, 500, "America/Chicago"],
    ["Banff", "Banff", "Alberta", "Canada", "CA", 51.18, -115.57, 3, 8300, "America/Edmonton"],
    ["Yellowknife", "Yellowknife", "Northwest Territories", "Canada", "CA", 62.45, -114.37, 3, 20000, "America/Yellowknife"],
    ["Alto Paraíso de Goiás (Chapada)", "Alto Paraiso de Goias (Chapada)", "Goias", "Brazil", "BR", -14.13, -47.51, 2, 7700, "America/Sao_Paulo"],
    ["San Pedro de Atacama", "San Pedro de Atacama", "Antofagasta", "Chile", "CL", -22.91, -68.2, 1, 11000, "America/Santiago"],
    ["La Silla Observatory", "La Silla Observatory", "Coquimbo", "Chile", "CL", -29.26, -70.73, 1, 500, "America/Santiago"],
    ["Galloway Forest Park", "Galloway Forest Park", "Scotland", "United Kingdom", "GB", 55.08, -4.46, 2, 500, "Europe/London"],
    ["Kerry Dark Sky Reserve", "Kerry Dark Sky Reserve", "Munster", "Ireland", "IE", 51.85, -10.22, 2, 1000, "Europe/Dublin"],
    ["Pic du Midi", "Pic du Midi", "Occitanie", "France", "FR", 42.94, 0.14, 2, 500, "Europe/Paris"],
    ["La Palma (Roque de los Muchachos)", "La Palma (Roque de los Muchachos)", "Canary Islands", "Spain", "ES", 28.76, -17.89, 1, 2000, "Atlantic/Canary"],
    ["Tenerife (Teide Observatory)", "Tenerife (Teide Observatory)", "Canary Islands", "Spain", "ES", 28.27, -16.64, 2, 2000, "Atlantic/Canary"],
    ["Alqueva Dark Sky Reserve", "Alqueva Dark Sky Reserve", "Evora", "Portugal", "PT", 38.42, -7.49, 2, 1500, "Europe/Lisbon"],
    ["Westhavelland Dark Sky Park", "Westhavelland Dark Sky Park", "Brandenburg", "Germany", "DE", 52.71, 12.35, 3, 2000, "Europe/Berlin"],
    ["Zermatt", "Zermatt", "Valais", "Switzerland", "CH", 46.02, 7.75, 3, 5800, "Europe/Zurich"],
    ["Tromsø", "Tromso", "Troms", "Norway", "NO", 69.65, 18.96, 4, 77000, "Europe/Oslo"],
    ["Sutherland (SALT)", "Sutherland (SALT)", "Northern Cape", "South Africa", "ZA", -32.38, 20.81, 1, 2800, "Africa/Johannesburg"],
    ["NamibRand Nature Reserve", "NamibRand Nature Reserve", "Hardap", "Namibia", "NA", -24.95, 16.06, 1, 500, "Africa/Windhoek"],
    ["Hanle Dark Sky Reserve", "Hanle Dark Sky Reserve", "Ladakh", "India", "IN", 32.78, 78.96, 1, 1800, "Asia/Kolkata"],
    ["Ishigaki Dark Sky Park", "Ishigaki Dark Sky Park", "Okinawa", "Japan", "JP", 24.41, 124.16, 2, 47000, "Asia/Tokyo"],
    ["Coonabarabran (Siding Spring)", "Coonabarabran (Siding Spring)", "New South Wales", "Australia", "AU", -31.27, 149.06, 1, 3300, "Australia/Sydney"],
    ["Aoraki Mt John (Tekapo)", "Aoraki Mt John (Tekapo)", "Canterbury", "New Zealand", "NZ", -43.99, 170.46, 1, 600, "Pacific/Auckland"],
    ["McMurdo Station", "McMurdo Station", "Ross Island", "Antarctica", "AQ", -77.85, 166.67, 2, 1000, "Antarctica/McMurdo"]
  ];

  for (const [name, ascii, admin1, country, cc, lat, lon, bortle, pop, tz] of darkSkyReserves) {
    const dedupKey = `${ascii.toLowerCase()}|${cc}|${lat.toFixed(1)}|${lon.toFixed(1)}`;
    if (!seenKeys.has(dedupKey)) {
      seenKeys.add(dedupKey);
      allCities.push({ name, ascii, admin1, country, cc, lat, lon, bortle, pop, tz });
    }
  }

  allCities.sort((a, b) => b.pop - a.pop);

  const headerLine = "name\tascii\tadmin1\tcountry\tcc\tlat\tlon\tbortle\tpop\ttz";
  const citiesTsv = [
    headerLine,
    ...allCities.map((c) =>
      [c.name, c.ascii, c.admin1, c.country, c.cc, c.lat, c.lon, c.bortle, c.pop, c.tz].join("\t")
    )
  ].join("\n");

  const missingTzCount = allCities.filter((c) => !c.tz).length;
  console.log(`[ok] dist_pack/cities.tsv: ${allCities.length} global cities & reserves (${citiesTsv.length} chars, missingTz=${missingTzCount})`);

  // Compact ~45-city fallback in screen/data/cities.json for instant offline boot before pack loads
  const fallbackNames = new Set([
    "New York City", "Los Angeles", "London", "Paris", "Tokyo", "São Paulo", "Rio de Janeiro",
    "Sydney", "Cairo", "Mumbai", "Beijing", "Moscow", "Mexico City", "Buenos Aires",
    "Toronto", "Berlin", "Madrid", "Rome", "Seoul", "Singapore", "Cape Town", "Nairobi",
    "Auckland", "Reykjavík", "Santiago", "Lima", "Bangkok", "Istanbul", "Dubai",
    "Flagstaff (Dark Sky City)", "Mauna Kea Summit", "San Pedro de Atacama",
    "La Palma (Roque de los Muchachos)", "NamibRand Nature Reserve", "Aoraki Mt John (Tekapo)",
    "Alto Paraíso de Goiás (Chapada)", "Sutherland (SALT)", "Hanle Dark Sky Reserve",
    "Coonabarabran (Siding Spring)", "McMurdo Station"
  ]);

  const fallbackCities = allCities
    .filter((c) => fallbackNames.has(c.name))
    .slice(0, 45)
    .map((c) => ({
      n: c.name,
      a: c.ascii,
      s: c.admin1,
      cn: c.country,
      c: c.cc,
      lat: c.lat,
      lon: c.lon,
      b: c.bortle,
      p: c.pop,
      tz: c.tz
    }));

  const src = `export const CITIES_CORE = ${JSON.stringify(fallbackCities)};\n`;
  fs.writeFileSync(path.join(SCREEN_DIR, "data_cities.js"), src, "utf8");
  console.log(`[ok] data_cities.js (fallback): ${fallbackCities.length} locations (${src.length} chars)`);

  return citiesTsv;
}

/** Build Trivia */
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

  const src = `export const TRIVIA = ${JSON.stringify(trivia)};\n`;
  fs.writeFileSync(path.join(SCREEN_DIR, "data_trivia.js"), src, "utf8");
  console.log(`[ok] data_trivia.js: ${Object.keys(trivia).length} entries (${src.length} chars)`);
  return trivia;
}

/** Sha256 Hex @param {*} buf @returns {*} */
function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/** Create Ustar Tar @param {*} entries */
function createUstarTar(entries) {
  const chunks = [];
  for (const { name, data } of entries) {
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, Math.min(name.length, 100), "utf8");
    header.write("0000644\0", 100, 8, "ascii"); // mode
    header.write("0000000\0", 108, 8, "ascii"); // uid
    header.write("0000000\0", 116, 8, "ascii"); // gid
    header.write(data.byteLength.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii"); // size
    header.write("00000000000\0", 136, 12, "ascii"); // mtime = 0 (deterministic)
    header.fill(0x20, 148, 156); // checksum spaces
    header.write("0", 156, 1, "ascii"); // regular file
    header.write("ustar\0", 257, 6, "ascii"); // ustar magic
    header.write("00", 263, 2, "ascii"); // version

    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");

    chunks.push(header);
    chunks.push(data);
    const rem = data.byteLength % 512;
    if (rem > 0) chunks.push(Buffer.alloc(512 - rem, 0));
  }
  chunks.push(Buffer.alloc(1024, 0)); // two 512-byte EOF blocks
  return Buffer.concat(chunks);
}

/** Write Amateur Pack @param {*} amateurStarsTsv @param {*} amateurDsoTsv @param {*} citiesTsv @param {*} triviaTsv */
function writeAmateurPack(amateurStarsTsv, amateurDsoTsv, citiesTsv, triviaTsv) {
  const files = [
    {
      key: "amateur_stars",
      name: "amateur_stars.tsv",
      targetPath: "packs/amateur_stars.tsv",
      description: "Full HYG v4.1 extended stars (mag > 5.0, 119k+ total catalog)",
      content: amateurStarsTsv
    },
    {
      key: "amateur_dso",
      name: "amateur_dso.tsv",
      targetPath: "packs/amateur_dso.tsv",
      description: "Extended OpenNGC deep-sky objects (mag <= 13.5) with morphology, size, PA, parallax & redshift",
      content: amateurDsoTsv
    },
    {
      key: "cities",
      name: "cities.tsv",
      targetPath: "packs/cities.tsv",
      description: "Global cities (pop >= 50k), national capitals & dark-sky reserves",
      content: citiesTsv
    },
    {
      key: "trivia",
      name: "trivia.tsv",
      targetPath: "packs/trivia.tsv",
      description: "Expanded astronomical trivia for named stars, Messier/NGC/IC DSOs, 88 constellations & celestial events",
      content: triviaTsv
    }
  ];

  const tarEntries = [];
  const manifest = {
    version: "1.7.0",
    generatedAt: new Date().toISOString(),
    bundle: null,
    files: {}
  };

  for (const item of files) {
    const rawBuf = Buffer.from(item.content, "utf8");
    const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });

    fs.writeFileSync(path.join(DIST_PACK, item.name), rawBuf);
    fs.writeFileSync(path.join(DIST_PACK, `${item.name}.gz`), gzBuf);
    tarEntries.push({ name: item.name, data: rawBuf });

    manifest.files[item.key] = {
      name: item.name,
      gzName: `${item.name}.gz`,
      targetPath: item.targetPath,
      gzBytes: gzBuf.byteLength,
      gzSha256: sha256Hex(gzBuf),
      rawBytes: rawBuf.byteLength,
      rawSha256: sha256Hex(rawBuf),
      description: item.description
    };
    console.log(
      `[pack] ${item.name}.gz: ${gzBuf.byteLength} B (raw ${rawBuf.byteLength} B) sha256=${manifest.files[item.key].gzSha256.slice(0, 12)}...`
    );
  }

  // Build combined .tar.gz bundle containing all uncompressed .tsv files
  const tarBuf = createUstarTar(tarEntries);
  const tarGzBuf = zlib.gzipSync(tarBuf, { level: 9 });
  const bundleGzName = "stargazer_pack.tar.gz";
  fs.writeFileSync(path.join(DIST_PACK, bundleGzName), tarGzBuf);

  manifest.bundle = {
    gzName: bundleGzName,
    gzBytes: tarGzBuf.byteLength,
    gzSha256: sha256Hex(tarGzBuf),
    rawBytes: tarBuf.byteLength,
    rawSha256: sha256Hex(tarBuf),
    entries: files.map((f) => f.name)
  };
  console.log(
    `[pack] ${bundleGzName}: ${tarGzBuf.byteLength} B (tar ${tarBuf.byteLength} B) sha256=${manifest.bundle.gzSha256.slice(0, 12)}...`
  );

  const manifestJson = JSON.stringify(manifest, null, 2);
  fs.writeFileSync(path.join(DIST_PACK, "pack_manifest.json"), manifestJson, "utf8");
  const legacyManifest = path.join(ROOT, "screen", "pack_manifest.json");
  if (fs.existsSync(legacyManifest)) fs.unlinkSync(legacyManifest);

  // Preserve existing baseUrl in screen/pack_config.js and rewrite with bundled manifest
  const packConfigPath = path.join(ROOT, "screen", "pack_config.js");
  let existingBaseUrl = "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/6eebbf7df094f7bdb81261a73a2805e6cc118203";
  if (fs.existsSync(packConfigPath)) {
    const m = fs.readFileSync(packConfigPath, "utf8").match(/baseUrl:\s*"([^"]+)"/);
    if (m) existingBaseUrl = m[1];
  }

  const packConfigSrc = `/**
 * @file Configuration & bundled 4-point integrity manifest for Stargazer downloadable packs.
 * Both the combined .tar.gz bundle and individual .tsv.gz files are verified against
 * these bundled byte sizes and SHA-256 hashes (preventing remote manifest tampering).
 */
export const PACK_CONFIG = {
  version: ${JSON.stringify(manifest.version)},
  baseUrl: ${JSON.stringify(existingBaseUrl)},
  credits: {
    stars: "HYG Database v4 (Astronexus — Hipparcos, Yale Bright Star Catalog, Gliese)",
    dso: "OpenNGC (Mattia Verga — Messier, NGC, IC)",
    constellations: "IAU / d3-celestial",
    cities: "GeoNames (CC-BY-4.0) + curated dark-sky reserves",
    trivia: "Wikipedia (CC-BY-SA-4.0), IAU & OpenNGC/HYG astronomical notes"
  },
  bundle: ${JSON.stringify(manifest.bundle, null, 2).replace(/\n/g, "\n  ")},
  files: ${JSON.stringify(manifest.files, null, 2).replace(/\n/g, "\n  ")}
};
`;
  fs.writeFileSync(packConfigPath, packConfigSrc, "utf8");
  console.log("[ok] Updated dist_pack/pack_manifest.json and screen/pack_config.js");
}

/** Report Char Budget */
function reportCharBudget() {
  let totalChars = 0;
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if ([".git", "node_modules", "tmp", "dist_pack", "tests", "scripts", "AGENTS.md", "DESIGN.md"].includes(ent.name)) continue;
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

/** Main @returns {Promise<*>} */
async function main() {
  const [hygBuf, ngcBuf, linesBuf, metaBuf, citiesZipBuf, admin1Buf, countryInfoBuf] = await Promise.all([
    fetchWithFallback(SOURCES.hyg, "hyg.csv.gz"),
    fetchWithFallback(SOURCES.openNgc, "NGC.csv"),
    fetchWithFallback(SOURCES.constLines, "constellations.lines.json"),
    fetchWithFallback(SOURCES.constMeta, "constellations.json"),
    fetchWithFallback(SOURCES.cities15000, "cities15000.zip"),
    fetchWithFallback(SOURCES.admin1, "admin1CodesASCII.txt"),
    fetchWithFallback(SOURCES.countryInfo, "countryInfo.txt")
  ]);

  const constellations = buildConstellations(linesBuf, metaBuf);
  const starsOut = buildStars(hygBuf, constellations);
  const dsoOut = buildDsos(ngcBuf);
  const citiesTsv = buildCities(citiesZipBuf, admin1Buf, countryInfoBuf);
  const coreTrivia = buildTrivia();
  // Ensure every core trivia entry uses normalized `\n\n` paragraph breaks before packing
  for (const entry of Object.values(coreTrivia)) {
    if (entry && typeof entry.t === "string") entry.t = normalizeTriviaParagraphs(entry.t);
  }
  console.log("[build] Compiling expanded downloadable trivia pack (Wikipedia REST + curated fallbacks)...");
  const triviaRes = await compileExpandedTriviaTsv({
    coreTrivia,
    coreStarsTsv: starsOut.coreTsv,
    amateurStarsTsv: starsOut.amateurTsv,
    coreDsoTsv: dsoOut.coreTsv,
    amateurDsoTsv: dsoOut.amateurTsv,
    constellations,
    cacheDir: CACHE_DIR
  });
  console.log(`[ok] trivia.tsv: ${triviaRes.count} entries (${triviaRes.wikiHits} Wikipedia-enriched)`);
  writeAmateurPack(starsOut.amateurTsv, dsoOut.amateurTsv, citiesTsv, triviaRes.tsv);
  reportCharBudget();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
