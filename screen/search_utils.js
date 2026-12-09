/**
 * Shared Multi-Name Indexing, Bayer/Flamsteed Expansion, Visibility Evaluation,
 * and Damerau-Levenshtein Fuzzy Search for Stargazer (Screen & Backend).
 */

import { OBJECT_ALIASES } from "./data_aliases.js";
import {
  equatorialToHorizontal,
  sunPosition,
  moonPosition,
  planetPositions,
  cometPosition,
  effectiveLimitingMag
} from "./astro.js";

export function normalizeSearchText(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export const BAYER_GREEK_MAP = {
  alp: ["Alpha", "α"],
  bet: ["Beta", "β"],
  gam: ["Gamma", "γ"],
  del: ["Delta", "δ"],
  eps: ["Epsilon", "ε"],
  zet: ["Zeta", "ζ"],
  eta: ["Eta", "η"],
  the: ["Theta", "θ"],
  iot: ["Iota", "ι"],
  kap: ["Kappa", "κ"],
  lam: ["Lambda", "λ"],
  mu: ["Mu", "μ"],
  nu: ["Nu", "ν"],
  xi: ["Xi", "ξ"],
  omi: ["Omicron", "ο"],
  pi: ["Pi", "π"],
  rho: ["Rho", "ρ"],
  sig: ["Sigma", "σ"],
  tau: ["Tau", "τ"],
  ups: ["Upsilon", "υ"],
  phi: ["Phi", "φ"],
  chi: ["Chi", "χ"],
  psi: ["Psi", "ψ"],
  ome: ["Omega", "ω"]
};

export const CON_GENITIVE_MAP = {
  And: "Andromedae", Ant: "Antliae", Aps: "Apodis", Aqr: "Aquarii", Aql: "Aquilae",
  Ara: "Arae", Ari: "Arietis", Aur: "Aurigae", Boo: "Bootis", Cae: "Caeli",
  Cam: "Camelopardalis", Cnc: "Cancri", CVn: "Canum Venaticorum", CMa: "Canis Majoris",
  CMi: "Canis Minoris", Cap: "Capricorni", Car: "Carinae", Cas: "Cassiopeiae",
  Cen: "Centauri", Cep: "Cephei", Cet: "Ceti", Cha: "Chamaeleontis", Cir: "Circini",
  Col: "Columbae", Com: "Comae Berenices", CrA: "Coronae Australis", CrB: "Coronae Borealis",
  Crv: "Corvi", Crt: "Crateris", Cru: "Crucis", Cyg: "Cygni", Del: "Delphini",
  Dor: "Doradus", Dra: "Draconis", Equ: "Equulei", Eri: "Eridani", For: "Fornacis",
  Gem: "Geminorum", Gru: "Gruis", Her: "Herculis", Hor: "Horologii", Hya: "Hydrae",
  Hyi: "Hydri", Ind: "Indi", Lac: "Lacertae", Leo: "Leonis", LMi: "Leonis Minoris",
  Lep: "Leporis", Lib: "Librae", Lup: "Lupi", Lyn: "Lyncis", Lyr: "Lyrae",
  Men: "Mensae", Mic: "Microscopii", Mon: "Monocerotis", Mus: "Muscae", Nor: "Normae",
  Oct: "Octantis", Oph: "Ophiuchi", Ori: "Orionis", Pav: "Pavonis", Peg: "Pegasi",
  Per: "Persei", Phe: "Phoenicis", Pic: "Pictoris", Psc: "Piscium", PsA: "Piscis Austrini",
  Pup: "Puppis", Pyx: "Pyxidis", Ret: "Reticuli", Sge: "Sagittae", Sgr: "Sagittarii",
  Sco: "Scorpii", Scl: "Sculptoris", Sct: "Scuti", Ser: "Serpentis", Sex: "Sextantis",
  Tau: "Tauri", Tel: "Telescopii", Tri: "Trianguli", TrA: "Trianguli Australis",
  Tuc: "Tucanae", UMa: "Ursae Majoris", UMi: "Ursae Minoris", Vel: "Velorum",
  Vir: "Virginis", Vol: "Volantis", Vul: "Vulpeculae"
};

export function expandBayerFlamsteed(bf, con) {
  const raw = String(bf || "").trim();
  if (!raw) return [];
  const out = [raw];
  const m = raw.match(/^(?:(\d+))?\s*([A-Za-z]{2,3})(\d*)\s*([A-Za-z]{2,3})?$/);
  if (m) {
    const [, flamsteed, gAbbr, comp, conPart] = m;
    const gEntry = BAYER_GREEK_MAP[gAbbr.toLowerCase()];
    const conCode = conPart || con || "";
    const genitive = CON_GENITIVE_MAP[conCode] || conCode;
    const compStr = comp || "";
    if (gEntry && conCode) {
      out.push(`${gEntry[0]}${compStr} ${genitive}`);
      out.push(`${gEntry[0]}${compStr} ${conCode}`);
      out.push(`${gEntry[1]}${compStr} ${conCode}`);
    }
    if (flamsteed && conCode) {
      out.push(`${flamsteed} ${conCode}`);
      if (genitive !== conCode) out.push(`${flamsteed} ${genitive}`);
    }
  }
  return out;
}

export function getObjectAliases(obj, { includeCodes = true } = {}) {
  if (!obj) return [];
  const primary = obj.name || obj.messier || obj.id || "";
  const primaryNorm = normalizeSearchText(primary);
  const candidates = [];

  const add = (val) => {
    const s = String(val || "").replace(/\u2005/g, " ").trim();
    if (!s) return;
    candidates.push(s);
  };

  if (Array.isArray(obj.alts)) {
    obj.alts.forEach(add);
  } else if (typeof obj.alts === "string" && obj.alts.trim()) {
    obj.alts.split(/[;,]/).forEach(add);
  }
  if (obj.en && obj.en !== obj.name) add(obj.en);

  for (const key of [obj.name, obj.messier, obj.id]) {
    if (key && OBJECT_ALIASES[key]) {
      OBJECT_ALIASES[key].forEach(add);
    }
  }

  if (obj.bf) {
    expandBayerFlamsteed(obj.bf, obj.con).forEach(add);
  }

  if (includeCodes) {
    if (obj.messier) add(obj.messier);
    if (obj.id && obj.id !== primary) add(obj.id);
    if (obj.hip) add(`HIP ${obj.hip}`);
    if (obj.hr) add(`HR ${obj.hr}`);
  }

  const seen = new Set();
  const out = [];
  for (const item of candidates) {
    const norm = normalizeSearchText(item);
    if (!norm || norm === primaryNorm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(item);
  }
  return out;
}

/**
 * Bounded Damerau-Levenshtein (optimal string alignment) distance.
 * Returns `maxDist + 1` early if the strings are farther apart than `maxDist`.
 */
export function damerauLevenshtein(a, b, maxDist = 2) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  const len1 = s1.length;
  const len2 = s2.length;
  if (Math.abs(len1 - len2) > maxDist) return maxDist + 1;
  if (len1 === 0) return len2;
  if (len2 === 0) return len1;

  const dp = Array.from({ length: len1 + 1 }, () => new Array(len2 + 1).fill(0));
  for (let i = 0; i <= len1; i++) dp[i][0] = i;
  for (let j = 0; j <= len2; j++) dp[0][j] = j;

  for (let i = 1; i <= len1; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= len2; j++) {
      const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && s1[i - 1] === s2[j - 2] && s1[i - 2] === s2[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + cost);
      }
      dp[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist && i < len1 - maxDist) {
      // Lower bound pruning only safe near diagonal; keep simple correctness
    }
  }
  return dp[len1][len2];
}

function minFuzzyDistance(q, termNorms, maxDist) {
  let best = maxDist + 1;
  for (const term of termNorms) {
    if (!term) continue;
    if (Math.abs(term.length - q.length) <= maxDist) {
      const d = damerauLevenshtein(q, term, maxDist);
      if (d < best) best = d;
    }
    if (term.includes(" ")) {
      for (const word of term.split(/\s+/)) {
        if (word.length < 3 || Math.abs(word.length - q.length) > maxDist) continue;
        const d = damerauLevenshtein(q, word, maxDist);
        if (d < best) best = d;
      }
    }
    if (best === 1) break;
  }
  return best;
}

/**
 * Multi-field city search with >= 3 char rule (plus exact 2-char match for
 * 2-letter cities Bo/Ho/Wa/Sé/Ōi & ISO codes) and Damerau-Levenshtein fuzzy fallback.
 */
export function searchCitiesWithFuzzy(cities, query = "", { limit = 15 } = {}) {
  const q = normalizeSearchText(query);
  if (!q) {
    return {
      results: [],
      hint: "Type at least 3 characters (city, state/province, country) or an exact 2-letter ISO/city code."
    };
  }
  if (q.length === 1) {
    return {
      results: [],
      hint: "Keep typing — enter at least 3 characters (or an exact 2-letter code like BR, JP, Bo)."
    };
  }
  if (q.length === 2) {
    const exact2 = cities
      .filter((c) => {
        const n = normalizeSearchText(c.n);
        const a = normalizeSearchText(c.a || c.n);
        const cc = normalizeSearchText(c.c);
        return n === q || a === q || cc === q;
      })
      .sort((a, b) => {
        const aIsCity = normalizeSearchText(a.n) === q || normalizeSearchText(a.a || a.n) === q ? 1 : 0;
        const bIsCity = normalizeSearchText(b.n) === q || normalizeSearchText(b.a || b.n) === q ? 1 : 0;
        return bIsCity - aIsCity || (b.p || 0) - (a.p || 0);
      })
      .slice(0, limit);
    return {
      results: exact2,
      hint: exact2.length ? "" : `No exact 2-letter city or ISO code for "${query.trim()}". Type 3+ characters for partial search.`
    };
  }

  const maxDist = q.length >= 5 ? 2 : 1;
  const precise = [];
  const fuzzy = [];
  const tokens = q.split(/\s+/).filter(Boolean);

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
    else if (tokens.length > 1 && tokens.every((t) => `${nNorm} ${aNorm} ${sNorm} ${cnNorm} ${ccNorm}`.includes(t))) {
      score = 350;
    } else if (sNorm.startsWith(q) || cnNorm.startsWith(q)) score = 300;
    else if (sNorm.includes(q) || cnNorm.includes(q)) score = 200;

    if (score > 0) {
      precise.push({ score, pop: c.p || 0, city: c, fuzzy: false });
    } else {
      const dist = minFuzzyDistance(q, [aNorm, nNorm], maxDist);
      if (dist <= maxDist) {
        fuzzy.push({ dist, pop: c.p || 0, city: c, fuzzy: true });
      }
    }
  }

  precise.sort((a, b) => b.score - a.score || b.pop - a.pop);
  fuzzy.sort((a, b) => a.dist - b.dist || b.pop - a.pop);

  const out = precise.slice(0, limit).map((x) => ({ ...x.city, fuzzy: false }));
  if (fuzzy.length > 0) {
    if (out.length < limit) {
      const rem = limit - out.length;
      for (const f of fuzzy.slice(0, rem)) {
        out.push({ ...f.city, fuzzy: true, fuzzyDist: f.dist });
      }
    } else if (out.length === limit) {
      // Ensure at least one fuzzy match appears when any exists
      out[out.length - 1] = { ...fuzzy[0].city, fuzzy: true, fuzzyDist: fuzzy[0].dist };
    }
  }

  return {
    results: out,
    hint: out.length ? "" : `No matching cities found for "${query.trim()}". Try another city, state/province, country, or ISO code.`
  };
}

/**
 * Evaluate live visibility of a celestial object under current sky conditions.
 */
export function evaluateObjectVisibility(
  obj,
  date,
  { lat = 0, lon = 0, nelm = 6.2, horizonOn = true, weatherOn = false, cloudCoverPct = 0, daylightFactor = 0 } = {}
) {
  const h = equatorialToHorizontal(obj.ra, obj.dec, lat, lon, date);
  const kind = obj.kind || "star";
  const mag = Number.isFinite(obj.mag) ? obj.mag : kind === "constellation" ? 3.0 : 9.0;

  let visible = true;
  let reason = "Visible";

  if (weatherOn && cloudCoverPct > 85 && kind !== "sun") {
    visible = false;
    reason = "Overcast";
  } else if (horizonOn && h.alt <= (kind === "constellation" ? -10 : 0)) {
    visible = false;
    reason = "Below Horizon";
  } else if (kind === "constellation") {
    if (daylightFactor >= 0.75) {
      visible = false;
      reason = "Daylight Glare";
    }
  } else if (kind !== "sun" && kind !== "moon") {
    const margin = kind === "planet" || obj.eventType === "comet" ? 0.4 : kind === "dso" ? 0.3 : 0.0;
    if (mag > nelm + margin) {
      visible = false;
      reason = daylightFactor > 0.35 ? "Daylight Glare" : "Too Faint";
    }
  }

  const intense =
    visible &&
    (kind === "sun" ||
      kind === "moon" ||
      (kind === "planet" && mag <= 0.5) ||
      (obj.eventType === "comet" && mag <= 3.5) ||
      (kind === "star" && mag <= 1.5));

  return { ...h, visible, reason, intense };
}

/**
 * Search stars, planets, Sun, Moon, DSOs, and all 88 constellations across
 * primary names, catalog codes, Bayer/Flamsteed expansions, and aliases,
 * with bounded Damerau-Levenshtein fuzzy matching and visibility sorting.
 */
export function searchObjectsWithFuzzy(
  query,
  catalogs,
  date = new Date(),
  {
    lat = 0,
    lon = 0,
    lim = null,
    horizonOn = true,
    weatherOn = false,
    cloudCoverPct = 0,
    showHidden = false,
    limit = 30
  } = {}
) {
  const q = normalizeSearchText(query);
  if (!q) return [];

  const effLim =
    lim ||
    effectiveLimitingMag({
      bortle: 4,
      sunAlt: -30,
      moonAlt: -30,
      equipmentMode: "amateur",
      useLightPollution: true,
      useDaylight: true,
      useWeather: weatherOn,
      cloudCoverPct
    });

  const maxDist = q.length >= 5 ? 2 : q.length >= 3 ? 1 : 0;
  const precise = [];
  const fuzzy = [];

  const candidates = [];
  const sun = sunPosition(date);
  const moon = moonPosition(date);
  const planets = planetPositions(date);
  candidates.push({ ...sun, kind: "sun" });
  candidates.push({ ...moon, kind: "moon" });
  for (const p of planets) candidates.push({ ...p, kind: "planet" });
  for (const c of catalogs.constellations || []) {
    candidates.push({ ...c, kind: "constellation", type: "Constellation", mag: 2.5 });
  }
  for (const cm of catalogs.comets || []) {
    const pos = cm.orbit ? cometPosition(cm.orbit, date) : null;
    const merged = pos ? { ...cm, ...pos, mag: Number.isFinite(cm.mag) ? cm.mag : pos.mag } : cm;
    if (Number.isFinite(merged.ra) && Number.isFinite(merged.dec)) {
      candidates.push(merged);
    }
  }
  for (const d of catalogs.dsos || []) candidates.push(d);
  for (const s of catalogs.stars || []) candidates.push(s);

  const seenIds = new Set();

  for (const obj of candidates) {
    const primary = obj.name || obj.messier || obj.id || obj.bf || (obj.hip ? `HIP ${obj.hip}` : "");
    const primaryNorm = normalizeSearchText(primary);
    const aliases = getObjectAliases(obj, { includeCodes: true });
    const aliasNorms = aliases.map(normalizeSearchText).filter(Boolean);

    const exactCodeTerms = [
      normalizeSearchText(obj.messier),
      normalizeSearchText(obj.id),
      obj.hip ? `hip ${obj.hip}` : "",
      obj.hip ? `hip${obj.hip}` : "",
      obj.hr ? `hr ${obj.hr}` : "",
      obj.bf ? normalizeSearchText(obj.bf) : ""
    ].filter(Boolean);

    let score = 0;
    const isSolarOrConst = obj.kind === "sun" || obj.kind === "moon" || obj.kind === "planet" || obj.kind === "constellation";
    const magBonus = Number.isFinite(obj.mag) ? Math.max(-5, Math.min(12, 8 - obj.mag)) : 2;

    if (primaryNorm === q || exactCodeTerms.includes(q)) {
      score = (isSolarOrConst ? 1200 : 1050) + magBonus;
    } else if (aliasNorms.includes(q)) {
      score = 980 + magBonus;
    } else if (primaryNorm.startsWith(q)) {
      score = (isSolarOrConst ? 920 : 850) + magBonus;
    } else if (aliasNorms.some((a) => a.startsWith(q))) {
      score = 780 + magBonus;
    } else if (primaryNorm.includes(q) || exactCodeTerms.some((c) => c.includes(q))) {
      score = 680 + magBonus;
    } else if (aliasNorms.some((a) => a.includes(q))) {
      score = 600 + magBonus;
    }

    const uid = `${obj.kind}:${obj.hip || obj.id || obj.messier || primary}:${obj.ra}:${obj.dec}`;
    if (seenIds.has(uid)) continue;

    if (score > 0) {
      seenIds.add(uid);
      precise.push({ score, obj, aliases, fuzzy: false });
    } else if (maxDist > 0) {
      // Only fuzzy-match named objects / aliases / codes (skip unnamed faint stars)
      const searchTerms = [];
      if (primaryNorm && !primaryNorm.startsWith("hip ")) searchTerms.push(primaryNorm);
      for (const a of aliasNorms) {
        if (!a.startsWith("hip ") && !a.startsWith("hr ")) searchTerms.push(a);
      }
      if (searchTerms.length > 0) {
        const dist = minFuzzyDistance(q, searchTerms, maxDist);
        if (dist <= maxDist) {
          seenIds.add(uid);
          fuzzy.push({ dist, magBonus, obj, aliases, fuzzy: true });
        }
      }
    }
  }

  precise.sort((a, b) => b.score - a.score);
  fuzzy.sort((a, b) => a.dist - b.dist || b.magBonus - a.magBonus);

  const annotate = (entry) => {
    const vis = evaluateObjectVisibility(entry.obj, date, {
      lat,
      lon,
      nelm: effLim.nelm,
      horizonOn,
      weatherOn,
      cloudCoverPct,
      daylightFactor: effLim.daylightFactor
    });
    return {
      obj: entry.obj,
      aliases: entry.aliases,
      fuzzy: entry.fuzzy,
      fuzzyDist: entry.dist || 0,
      ...vis
    };
  };

  let combined = precise.slice(0, limit * 2).map(annotate);
  const fuzzyAnnotated = fuzzy.slice(0, 12).map(annotate);

  if (!showHidden) {
    const visiblePrecise = combined.filter((x) => x.visible);
    const visibleFuzzy = fuzzyAnnotated.filter((x) => x.visible);
    let out = visiblePrecise.slice(0, limit);
    if (visibleFuzzy.length > 0) {
      if (out.length < limit) {
        out = out.concat(visibleFuzzy.slice(0, limit - out.length));
      } else {
        out[out.length - 1] = visibleFuzzy[0];
      }
    }
    return out;
  }

  // Show hidden objects at the bottom; ensure at least one fuzzy match is included
  let allAnnotated = combined;
  if (fuzzyAnnotated.length > 0) {
    if (allAnnotated.length < limit) {
      allAnnotated = allAnnotated.concat(fuzzyAnnotated.slice(0, limit - allAnnotated.length));
    } else {
      allAnnotated = allAnnotated.slice(0, limit - 1).concat([fuzzyAnnotated[0]]);
    }
  } else {
    allAnnotated = allAnnotated.slice(0, limit);
  }

  const visList = allAnnotated.filter((x) => x.visible);
  const hidList = allAnnotated.filter((x) => !x.visible);
  return visList.concat(hidList);
}
