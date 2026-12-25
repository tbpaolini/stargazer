import { localizeConstellationAlts, localizeObjectName, localizeObjectAliases, localizeCityRecord, getLanguage, t } from "./i18n.js";
/** @file Multi-name astronomical obj & global city search utilities; Supports NFD accent folding, Bayer/Flamsteed Greek & constellation genitive expansion, common alias lookup, Damerau-Levenshtein typo tolerance and live visibility tagging */
import { OBJECT_ALIASES } from "./data_aliases.js";
import { equatorialToHorizontal, sunPosition, moonPosition, planetPositions, cometPosition, effectiveLimitingMag } from "./astro.js";
/** Normalize text for accent-insensitive, case-insensitive search matching @param {unknown} str Input str @returns {str} Folded lowercase trimmed str */
export function normalizeSearchText(str) {
 return String(str || "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f\u064B-\u065F\u0670]/g, "")
  .replace(/[أإآ]/g, "ا")
  .replace(/ة/g, "ه")
  .replace(/ى/g, "ي")
  .toLowerCase()
  .trim();
}
export const BAYER_GREEK_MAP = { alp: ["Alpha", "α"], bet: ["Beta", "β"], gam: ["Gamma", "γ"], del: ["Delta", "δ"], eps: ["Epsilon", "ε"], zet: ["Zeta", "ζ"], eta: ["Eta", "η"], the: ["Theta", "θ"], iot: ["Iota", "ι"], kap: ["Kappa", "κ"], lam: ["Lambda", "λ"], mu: ["Mu", "μ"], nu: ["Nu", "ν"], xi: ["Xi", "ξ"], omi: ["Omicron", "ο"], pi: ["Pi", "π"], rho: ["Rho", "ρ"], sig: ["Sigma", "σ"], tau: ["Tau", "τ"], ups: ["Upsilon", "υ"], phi: ["Phi", "φ"], chi: ["Chi", "χ"], psi: ["Psi", "ψ"], ome: ["Omega", "ω"] };
export const CON_GENITIVE_MAP = {
 And: "Andromedae", Ant: "Antliae", Aps: "Apodis", Aqr: "Aquarii", Aql: "Aquilae", Ara: "Arae", Ari: "Arietis", Aur: "Aurigae", Boo: "Bootis", Cae: "Caeli", Cam: "Camelopardalis", Cnc: "Cancri", CVn: "Canum Venaticorum", CMa: "Canis Majoris", CMi: "Canis Minoris", Cap: "Capricorni", Car: "Carinae", Cas: "Cassiopeiae", Cen: "Centauri", Cep: "Cephei", Cet: "Ceti", Cha: "Chamaeleontis", Cir: "Circini", Col: "Columbae", Com: "Comae Berenices", CrA: "Coronae Australis", CrB: "Coronae Borealis", Crv: "Corvi", Crt: "Crateris", Cru: "Crucis", Cyg: "Cygni", Del: "Delphini", Dor: "Doradus", Dra: "Draconis", Equ: "Equulei", Eri: "Eridani", For: "Fornacis", Gem: "Geminorum", Gru: "Gruis", Her: "Herculis", Hor: "Horologii", Hya: "Hydrae", Hyi: "Hydri", Ind: "Indi", Lac: "Lacertae", Leo: "Leonis", LMi: "Leonis Minoris", Lep: "Leporis", Lib: "Librae", Lup: "Lupi", Lyn: "Lyncis", Lyr: "Lyrae", Men: "Mensae", Mic: "Microscopii", Mon: "Monocerotis", Mus: "Muscae", Nor: "Normae", Oct: "Octantis", Oph: "Ophiuchi", Ori: "Orionis", Pav: "Pavonis", Peg: "Pegasi", Per: "Persei", Phe: "Phoenicis", Pic: "Pictoris", Psc: "Piscium", PsA: "Piscis Austrini", Pup: "Puppis", Pyx: "Pyxidis", Ret: "Reticuli", Sge: "Sagittae", Sgr: "Sagittarii", Sco: "Scorpii", Scl: "Sculptoris", Sct: "Scuti", Ser: "Serpentis", Sex: "Sextantis", Tau: "Tauri", Tel: "Telescopii", Tri: "Trianguli", TrA: "Trianguli Australis", Tuc: "Tucanae", UMa: "Ursae Majoris", UMi: "Ursae Minoris", Vel: "Velorum", Vir: "Virginis", Vol: "Volantis", Vul: "Vulpeculae"
};
/** Expand Bayer/Flamsteed code into Greek name, symbol, and genitive aliases @param {str} bf Code @param {str} con IAU abbr @returns {str[]} */
export function expandBayerFlamsteed(bf, con) {
 const raw = String(bf || "").trim();
 if (!raw) return [];
 const out = [raw], m = raw.match(/^(?:(\d+))?\s*([A-Za-z]{2,3})\s*(\d*)\s*([A-Za-z]{2,3})?$/);
 if (m) {
	const [, flamsteed, gAbbr, comp = "", conPart] = m, gEntry = BAYER_GREEK_MAP[gAbbr.toLowerCase()];
	const conCode = conPart || con || "", genitive = CON_GENITIVE_MAP[conCode] || conCode;
	if (gEntry && conCode) out.push(`${gEntry[0]}${comp} ${genitive}`, `${gEntry[0]}${comp} ${conCode}`, `${gEntry[1]}${comp} ${conCode}`);
	if (flamsteed && conCode) { out.push(`${flamsteed} ${conCode}`); if (genitive !== conCode) out.push(`${flamsteed} ${genitive}`); }
 }
 return out;
}
/** Collect deduplicated aliases for a celestial object @param {obj} obj Record @param {{includeCodes?:bool}} [opts] Opts @returns {str[]} */
export function getObjectAliases(obj, { includeCodes = true } = {}) {
 if (!obj) return [];
 const primary = obj.name || obj.messier || obj.id || "", primaryNorm = normalizeSearchText(primary), candidates = [];
 const add = (val) => { const s = String(val || "").replace(/\u2005/g, " ").trim(); if (s) candidates.push(s); };
 if (obj.kind === "constellation") { localizeConstellationAlts(obj).forEach(add); }
 else {
  const locN = localizeObjectName(obj); if (locN) add(locN);
  localizeObjectAliases(obj.name || obj.id || "", []).forEach(add);
 }
 if (Array.isArray(obj.alts)) obj.alts.forEach(add); else if (typeof obj.alts === "string" && obj.alts.trim()) obj.alts.split(/[;,]/).forEach(add);
 if (obj.en && obj.en !== obj.name) add(obj.en);
 for (const key of [obj.name, obj.messier, obj.id]) if (key && OBJECT_ALIASES[key]) OBJECT_ALIASES[key].forEach(add);
 if (obj.bf) expandBayerFlamsteed(obj.bf, obj.con).forEach(add);
 if (includeCodes) {
	if (obj.messier) add(obj.messier);
	if (obj.id && obj.id !== primary) add(obj.id);
	if (obj.hip) add(`HIP ${obj.hip}`);
	if (obj.hr) add(`HR ${obj.hr}`);
 }
 const seen = new Set(), out = [];
 for (const item of candidates) { const norm = normalizeSearchText(item); if (norm && norm !== primaryNorm && !seen.has(norm)) { seen.add(norm); out.push(item); } }
 return out;
}
const cityNormCache = new WeakMap(), objNormCache = new WeakMap();
/** Get City Norm @param {*} c @returns {*} */
function getCityNorm(c) {
 const lang = getLanguage();
 let cached = cityNormCache.get(c);
 if (cached && cached.lang === lang) return cached;
 const n = normalizeSearchText(c.n), a = normalizeSearchText(c.a || c.n), s = normalizeSearchText(c.s || ""), cn = normalizeSearchText(c.cn || ""), cc = normalizeSearchText(c.c || "");
 const loc = localizeCityRecord(c);
 const ln = normalizeSearchText(loc.city || ""), ls = normalizeSearchText(loc.state || ""), lcn = normalizeSearchText(loc.country || "");
 const hay = `${n} ${a} ${s} ${cn} ${cc} ${ln} ${ls} ${lcn}`.trim();
 const fuzzyTerms = [a, n, ln].filter(Boolean);
 cityNormCache.set(c, (cached = { lang, n, a, s, cn, cc, ln, ls, lcn, hay, fuzzyTerms }));
 return cached;
}
/** Get Obj Norm @param {*} obj @returns {*} */
function getObjNorm(obj) {
 const lang = getLanguage();
 let cached = objNormCache.get(obj);
 if (cached && cached.lang === lang) return cached;
 const primary = obj.name || obj.messier || obj.id || obj.bf || (obj.hip ? `HIP ${obj.hip}` : ""), primaryNorm = normalizeSearchText(primary);
 const aliases = getObjectAliases(obj, { includeCodes: true }), aliasNorms = aliases.map(normalizeSearchText).filter(Boolean);
 const exactCodeTerms = [normalizeSearchText(obj.messier), normalizeSearchText(obj.id), obj.hip ? `hip ${obj.hip}` : "", obj.hip ? `hip${obj.hip}` : "", obj.hr ? `hr ${obj.hr}` : "", obj.bf ? normalizeSearchText(obj.bf) : ""].filter(Boolean);
 const fuzzyTerms = [...(primaryNorm && !primaryNorm.startsWith("hip ") ? [primaryNorm] : []), ...aliasNorms.filter((a) => !a.startsWith("hip ") && !a.startsWith("hr "))];
 objNormCache.set(obj, (cached = { lang, primary, primaryNorm, aliases, aliasNorms, exactCodeTerms, fuzzyTerms }));
 return cached;
}
/** Bounded Damerau-Levenshtein distance with early exit @param {str} a Str 1 @param {str} b Str 2 @param {num} [maxDist=2] Max @returns {num} */
export function damerauLevenshtein(a, b, maxDist = 2) {
 const s1 = String(a || ""), s2 = String(b || ""), len1 = s1.length, len2 = s2.length;
 if (Math.abs(len1 - len2) > maxDist) return maxDist + 1;
 if (!len1) return len2;
 if (!len2) return len1;
 let prev2 = new Int32Array(len2 + 1), prev1 = new Int32Array(len2 + 1), curr = new Int32Array(len2 + 1), prevRowMin = 0;
 for (let j = 0; j <= len2; j++) prev1[j] = j;
 for (let i = 1; i <= len1; i++) {
	curr[0] = i;
	let rowMin = i;
	const c1 = s1.charCodeAt(i - 1), c1Prev = i > 1 ? s1.charCodeAt(i - 2) : -1;
	for (let j = 1; j <= len2; j++) {
		const c2 = s2.charCodeAt(j - 1), cost = c1 === c2 ? 0 : 1;
		let val = Math.min(prev1[j] + 1, curr[j - 1] + 1, prev1[j - 1] + cost);
		if (i > 1 && j > 1 && c1 === s2.charCodeAt(j - 2) && c1Prev === c2) val = Math.min(val, prev2[j - 2] + cost);
		curr[j] = val;
		if (val < rowMin) rowMin = val;
	}
	if (Math.min(prevRowMin, rowMin) > maxDist) return maxDist + 1;
	prevRowMin = rowMin; [prev2, prev1, curr] = [prev1, curr, prev2];
 }
 return prev1[len2];
}
/** Min Fuzzy Distance @param {*} q @param {*} termNorms @param {*} maxDist @returns {*} */
function minFuzzyDistance(q, termNorms, maxDist) {
 let best = maxDist + 1;
 for (const term of termNorms) {
	if (!term) continue;
	if (Math.abs(term.length - q.length) <= maxDist) best = Math.min(best, damerauLevenshtein(q, term, maxDist));
	if (term.includes(" ")) {
		for (const word of term.split(/\s+/)) if (word.length >= 3 && Math.abs(word.length - q.length) <= maxDist) best = Math.min(best, damerauLevenshtein(q, word, maxDist));
	}
	if (best === 1) break;
 }
 return best;
}
/** Append Fuzzy @param {*} list @param {*} fuzzyList @param {*} limit @returns {*} */
function appendFuzzy(list, fuzzyList, limit) {
 if (!fuzzyList.length) return list.slice(0, limit);
 if (list.length < limit) return list.concat(fuzzyList.slice(0, limit - list.length));
 return limit > 1 ? list.slice(0, limit - 1).concat([fuzzyList[0]]) : list.slice(0, limit);
}
/** Search global cities across name, ASCII, region, country, and ISO with fuzzy fallback @param {Array<obj>} cities Cities @param {str} [query=""] Query @param {{limit?:num}} [opts] Opts @returns {obj} */
export function searchCitiesWithFuzzy(cities, query = "", { limit = 15 } = {}) {
 const q = normalizeSearchText(query).slice(0, 120);
 if (!q) return { results: [], hint: t("cities.hint_empty") };
 if (q.length === 1) return { results: [], hint: t("cities.hint_short") };
 const isNonAscii = /[^\x00-\x7F]/.test(q);
 if (q.length === 2 && !isNonAscii) {
	const exact2 = cities.filter((c) => { const cn = getCityNorm(c); return cn.n === q || cn.a === q || cn.ln === q || cn.cc === q; })
		.sort((a, b) => { const an = getCityNorm(a), bn = getCityNorm(b); return ((bn.n === q || bn.a === q || bn.ln === q ? 1 : 0) - (an.n === q || an.a === q || an.ln === q ? 1 : 0)) || (b.p || 0) - (a.p || 0); }).slice(0, limit);
	return { results: exact2, hint: exact2.length ? "" : t("cities.hint_no_code", { query: query.trim() }) };
 }
 const maxDist = q.length >= 5 ? 2 : 1, precise = [], fuzzy = [], tokens = q.split(/\s+/).filter(Boolean);
 for (const c of cities) {
	const { n: nNorm, a: aNorm, s: sNorm, cn: cnNorm, cc: ccNorm, ln: lnNorm, ls: lsNorm, lcn: lcnNorm, hay, fuzzyTerms } = getCityNorm(c);
	let score = 0;
	if (nNorm === q || aNorm === q || (lnNorm && lnNorm === q)) score = 1000;
	else if (nNorm.startsWith(q) || aNorm.startsWith(q) || (lnNorm && lnNorm.startsWith(q))) score = 700;
	else if (ccNorm === q) score = 600;
	else if (nNorm.includes(q) || aNorm.includes(q) || (lnNorm && lnNorm.includes(q))) score = 500;
	else if (sNorm === q || cnNorm === q || (lsNorm && lsNorm === q) || (lcnNorm && lcnNorm === q)) score = 400;
	else if (tokens.length > 1 && tokens.every((t) => hay.includes(t))) score = 350;
	else if (sNorm.startsWith(q) || cnNorm.startsWith(q) || (lsNorm && lsNorm.startsWith(q)) || (lcnNorm && lcnNorm.startsWith(q))) score = 300;
	else if (sNorm.includes(q) || cnNorm.includes(q) || (lsNorm && lsNorm.includes(q)) || (lcnNorm && lcnNorm.includes(q))) score = 200;
	if (score > 0) precise.push({ score, pop: c.p || 0, city: c });
	else if (q.length >= 3) { const dist = minFuzzyDistance(q, fuzzyTerms, maxDist); if (dist <= maxDist) fuzzy.push({ dist, pop: c.p || 0, city: c }); }
 }
 precise.sort((a, b) => b.score - a.score || b.pop - a.pop); fuzzy.sort((a, b) => a.dist - b.dist || b.pop - a.pop);
 const out = appendFuzzy(precise.slice(0, limit).map((x) => ({ ...x.city, fuzzy: false })), fuzzy.map((f) => ({ ...f.city, fuzzy: true, fuzzyDist: f.dist })), limit);
 return { results: out, hint: out.length ? "" : t("cities.hint_no_match", { query: query.trim() }) };
}
/** Check if object is above horizon and brighter than active NELM @param {obj} obj Object @param {obj} ctx Observer ctx @returns {{visible:bool,alt:num,az:num,reason:str}} */
export function evaluateObjectVisibility(obj, date, { lat = 0, lon = 0, nelm = 6.2, horizonOn = true, weatherOn = false, cloudCoverPct = 0, daylightFactor = 0 } = {}) {
 const h = equatorialToHorizontal(obj.ra, obj.dec, lat, lon, date), kind = obj.kind || "star";
 const mag = Number.isFinite(obj.mag) ? obj.mag : kind === "constellation" ? 3 : 9;
 let visible = true, reason = "Visible";
 if (weatherOn && cloudCoverPct > 85 && kind !== "sun") { visible = false; reason = "Overcast"; }
 else if (horizonOn && h.alt <= (kind === "constellation" ? -10 : 0)) { visible = false; reason = "Below Horizon"; }
 else if (kind === "constellation") { if (daylightFactor >= 0.75) { visible = false; reason = "Daylight Glare"; } }
 else if (kind !== "sun" && kind !== "moon") {
	const margin = kind === "planet" || obj.eventType === "comet" ? 0.4 : kind === "dso" ? 0.3 : 0;
	if (mag > nelm + margin) { visible = false; reason = daylightFactor > 0.35 ? "Daylight Glare" : "Too Faint"; }
 }
 const intense = visible && (kind === "sun" || kind === "moon" || (kind === "planet" && mag <= 0.5) || (obj.eventType === "comet" && mag <= 3.5) || (kind === "star" && mag <= 1.5));
 return { ...h, visible, reason, intense };
}
/** Multi-name & fuzzy search across stars, DSOs, Solar System, comets, and constellations @param {obj} catalogs Pools @param {str} [query=""] Query @param {obj} [opts] Limit/vis ctx @returns {Array<obj>} */
export function searchObjectsWithFuzzy(query, catalogs, date = new Date(), { lat = 0, lon = 0, lim = null, horizonOn = true, weatherOn = false, cloudCoverPct = 0, showHidden = false, limit = 30 } = {}) {
 const q = normalizeSearchText(query).slice(0, 120);
 if (!q) return [];
 const allowCatalogCodeStars = /^(?:hip|hr|\d)/.test(q);
 const effLim = lim || effectiveLimitingMag({ bortle: 4, sunAlt: -30, moonAlt: -30, equipmentMode: "amateur", useLightPollution: true, useDaylight: true, useWeather: weatherOn, cloudCoverPct });
 const maxDist = q.length >= 5 ? 2 : q.length >= 3 ? 1 : 0, precise = [], fuzzy = [], seenIds = new Set();
 const candidates = [{ ...sunPosition(date), kind: "sun" }, { ...moonPosition(date), kind: "moon" }, ...planetPositions(date).map((p) => ({ ...p, kind: "planet" })), ...(catalogs.constellations || []).map((c) => ({ ...c, kind: "constellation", type: "Constellation", mag: 2.5 }))];
 for (const cm of catalogs.comets || []) {
	const pos = cm.orbit ? cometPosition(cm.orbit, date) : null;
	const merged = pos ? { ...cm, ...pos, mag: Number.isFinite(cm.mag) ? cm.mag : pos.mag } : cm;
	if (Number.isFinite(merged.ra) && Number.isFinite(merged.dec)) candidates.push(merged);
 }
 for (const d of catalogs.dsos || []) candidates.push(d);
 for (const s of catalogs.stars || []) candidates.push(s);
 for (const obj of candidates) {
	if (obj.kind === "star" && !obj.name && !obj.bf && !allowCatalogCodeStars) continue;
	const { primary, primaryNorm, aliases, aliasNorms, exactCodeTerms, fuzzyTerms } = getObjNorm(obj);
	let score = 0, exactMatch = false;
	const isSolarOrConst = obj.kind === "sun" || obj.kind === "moon" || obj.kind === "planet" || obj.kind === "constellation";
	const magBonus = Number.isFinite(obj.mag) ? Math.max(-5, Math.min(12, 8 - obj.mag)) : 2;
	if (primaryNorm === q || exactCodeTerms.includes(q)) { score = (isSolarOrConst ? 1200 : 1050) + magBonus; exactMatch = true; }
	else if (aliasNorms.includes(q)) { score = 980 + magBonus; exactMatch = true; }
	else if (primaryNorm.startsWith(q)) score = (isSolarOrConst ? 920 : 850) + magBonus;
	else if (aliasNorms.some((a) => a.startsWith(q))) score = 780 + magBonus;
	else if (primaryNorm.includes(q) || exactCodeTerms.some((c) => c.includes(q))) score = 680 + magBonus;
	else if (aliasNorms.some((a) => a.includes(q))) score = 600 + magBonus;
	const uid = `${obj.kind}:${obj.hip || obj.id || obj.messier || primary}:${obj.ra}:${obj.dec}`;
	if (seenIds.has(uid)) continue;
	if (score > 0) { seenIds.add(uid); precise.push({ score, exactMatch, obj, aliases, fuzzy: false }); }
	else if (maxDist > 0 && fuzzyTerms.length) {
		const dist = minFuzzyDistance(q, fuzzyTerms, maxDist);
		if (dist <= maxDist) { seenIds.add(uid); fuzzy.push({ dist, magBonus, obj, aliases, fuzzy: true }); }
	}
 }
 precise.sort((a, b) => b.score - a.score); fuzzy.sort((a, b) => a.dist - b.dist || b.magBonus - a.magBonus);
 const visOpts = { lat, lon, nelm: effLim.nelm, horizonOn, weatherOn, cloudCoverPct, daylightFactor: effLim.daylightFactor };
 const annotate = (e) => ({ obj: e.obj, aliases: e.aliases, fuzzy: e.fuzzy, fuzzyDist: e.dist || 0, _tier: e.fuzzy ? 2 : e.exactMatch ? 0 : 1, ...evaluateObjectVisibility(e.obj, date, visOpts) });
 const combined = precise.slice(0, limit * 2).map(annotate), fuzzyAnnotated = fuzzy.slice(0, 12).map(annotate);
 if (!showHidden) return appendFuzzy(combined.filter((x) => x.visible).slice(0, limit), fuzzyAnnotated.filter((x) => x.visible), limit);
 // Rank exact primary/alias/code matches ahead of partial and fuzzy matches (visible first within each tier)
 return appendFuzzy(combined, fuzzyAnnotated, limit).sort((a, b) => a._tier - b._tier || (b.visible ? 1 : 0) - (a.visible ? 1 : 0));
}
