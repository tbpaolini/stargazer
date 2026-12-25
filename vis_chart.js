/** @file Annual 52x48 visibility window heatmap calculator, cache manager, hover/tap inspector and CSV/JSON exporter */
import { equatorialToHorizontal, sunPosition, moonPosition, planetPositions, cometPosition, effectiveLimitingMag } from "./astro.js";
import { t, getLanguage, formatLocaleDateTime, getCanvasFontFamily } from "./i18n.js";
const VIS_CACHE_PATH = "cache/vis_charts.json", VERSION = 3, MAX_CACHE_ENTRIES = 15, WEEKS = 52, SLOTS = 48; // 30-min steps 12:00 -> 11:30
const DEG = Math.PI / 180, RAD = 180 / Math.PI;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Get Short Month @param {*} mIdx @returns {*} */
function getShortMonth(mIdx) { try { return new Intl.DateTimeFormat(getLanguage() || "en", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2026, mIdx, 15))); } catch { return MONTHS[mIdx] || ""; } }
export const CHART_PAD = { l: 36, r: 8, t: 8, b: 20 };
const memCache = new Map();
/** Compute great-circle angular separation deg between two equatorial positions @param {num} ra1Hours First right ascension hr @param {num} dec1Deg First declination deg @param {num} ra2Hours Second right ascension hr @param {num} dec2Deg Second declination deg @returns {num} Angular separation deg [0, 180] */
export function angularSeparationDeg(ra1Hours, dec1Deg, ra2Hours, dec2Deg) {
 const a1 = ra1Hours * 15 * DEG, d1 = dec1Deg * DEG, a2 = ra2Hours * 15 * DEG, d2 = dec2Deg * DEG;
 return Math.acos(Math.max(-1, Math.min(1, Math.sin(d1) * Math.sin(d2) + Math.cos(d1) * Math.cos(d2) * Math.cos(a1 - a2)))) * RAD;
}
/** Build a deterministic cache key for an annual visibility chart given obj, location, optics, timezone and year @param {obj} obj Celestial obj record @param {obj} params Location, optics, timezone offset and calendar year @returns {str} Versioned cache key */
export function chartCacheKey(obj, { lat, lon, bortle, equipmentMode, manualMagLimit = null, tzOffsetMin = 0, year }) {
 const id = obj.kind === "star" ? `star:${obj.hip || obj.hr || obj.name}` : `${obj.kind}:${obj.id || obj.name}`;
 return `v${VERSION}|${id}|${lat.toFixed(1)}|${lon.toFixed(1)}|B${Math.round(bortle)}|${equipmentMode}|M${manualMagLimit == null ? "auto" : Number(manualMagLimit).toFixed(1)}|TZ${Math.round(tzOffsetMin || 0)}|${year}`;
}
/** Get Solar Body Position At @param {*} obj @param {*} date @returns {*} */
function getSolarBodyPositionAt(obj, date) {
 if (obj.kind === "sun") return sunPosition(date);
 if (obj.kind === "moon") return moonPosition(date);
 if (obj.kind === "planet") { const found = planetPositions(date).find((p) => p.name === obj.name || p.id === obj.id); if (found) return found; }
 if (obj.eventType === "comet" && obj.orbit) { const cp = cometPosition(obj.orbit, date); if (cp) return cp; }
 return obj;
}
/** Compute a 52-week x 48-slot (30-min) annual visibility heatmap grid for an obj, evaluating solar twilight, lunar glare, Bortle light pollution and alt; Yields periodically so the UI remains responsive @param {obj} obj Celestial obj record @param {obj} [opts] Location, optics, timezone offset, year and optional `onProgress` callback @returns {Promise<obj>} Computed chart data including `grid`, `bestScore` and metadata */
export async function computeAnnualVisibilityGrid(obj, { lat = 0, lon = 0, bortle = 4, equipmentMode = "naked_eye", manualMagLimit = null, tzOffsetMin = null, year = new Date().getUTCFullYear(), onProgress = null, yieldBetweenChunks = true } = {}) {
 const grid = new Uint8Array(WEEKS * SLOTS), resolvedTzMin = Number.isFinite(tzOffsetMin) ? tzOffsetMin : 0, offsetHours = resolvedTzMin / 60;
 const jan1Ms = Date.UTC(year, 0, 1, 0, 0, 0);
 const isMoving = obj.kind === "planet" || obj.kind === "sun" || obj.kind === "moon" || (obj.eventType === "comet" && Boolean(obj.orbit));
 const objMag = Number.isFinite(obj.mag) ? obj.mag : obj.kind === "constellation" ? 2.5 : 8.5;
 const margin = obj.kind === "planet" ? 0.4 : obj.kind === "dso" ? 0.3 : 0;
 for (let w = 0; w < WEEKS; w++) {
	const baseDayMs = jan1Ms + (w * 7 + 3) * 86400000;
	const bodyAtWeek = isMoving ? getSolarBodyPositionAt(obj, new Date(baseDayMs + (12 - offsetHours) * 3600000)) : obj;
	const weekRa = bodyAtWeek.ra, weekDec = bodyAtWeek.dec, weekMag = Number.isFinite(bodyAtWeek.mag) ? bodyAtWeek.mag : objMag;
	for (let s = 0; s < SLOTS; s++) {
		// slot 0 = 12:00 local; slot 24 = 00:00 midnight; slot 47 = 11:30 next morning
		const dt = new Date(baseDayMs + (12 + s * 0.5 - offsetHours) * 3600000);
		const sun = sunPosition(dt), sunH = equatorialToHorizontal(sun.ra, sun.dec, lat, lon, dt, false, { ofDate: true });
		let ra = weekRa, dec = weekDec, mag = weekMag, moonIllum = 1;
		if (obj.kind === "moon") { const mPos = moonPosition(dt); ra = mPos.ra; dec = mPos.dec; moonIllum = mPos.illumination; mag = Number.isFinite(mPos.mag) ? mPos.mag : -12.7; }
		const objH = equatorialToHorizontal(ra, dec, lat, lon, dt, false, { ofDate: obj.kind === "sun" || obj.kind === "moon" });
		let cell = 0;
		if (objH.alt > 0) {
			if (obj.kind === "sun") cell = 3;
			else if (!(sunH.alt > -4 && angularSeparationDeg(ra, dec, sun.ra, sun.dec) < 12)) {
				const base = { sunAlt: sunH.alt, moonAlt: -30, equipmentMode, useDaylight: true, useWeather: false };
				const limNoLp = effectiveLimitingMag({ ...base, bortle: 1, useLightPollution: false, manualMagLimit: null });
				const limWithLp = effectiveLimitingMag({ ...base, bortle, useLightPollution: true, manualMagLimit });
				if (obj.kind === "moon") cell = moonIllum < 0.015 ? 1 : mag <= limWithLp.nelm + 1 ? 3 : mag <= limNoLp.nelm + 1 ? 2 : 1;
				else if (obj.kind === "constellation") cell = limWithLp.daylightFactor < 0.72 && limWithLp.nelm >= 2.5 ? 3 : limNoLp.daylightFactor < 0.72 && limNoLp.nelm >= 2.5 ? 2 : 1;
				else cell = mag <= limWithLp.nelm + margin ? 3 : mag <= limNoLp.nelm + margin ? 2 : 1;
			}
		}
		grid[w * SLOTS + s] = cell;
	}
	if (w % 4 === 3) {
		if (onProgress) onProgress(Math.round(((w + 1) / WEEKS) * 100));
		if (yieldBetweenChunks) await new Promise((r) => setTimeout(r, 0));
	}
 }
 return { version: VERSION, weeks: WEEKS, slots: SLOTS, year, lat: Number(lat.toFixed(3)), lon: Number(lon.toFixed(3)), bortle, equipmentMode, manualMagLimit, tzOffsetMin: resolvedTzMin, data: Array.from(grid).join("") };
}
/** Load a cached annual visibility grid or compute it asynchronously and persist to `cache/vis_charts.json`; Uses `readKinJson` when provided so transient read failures never overwrite existing cached charts @param {obj} obj Target celestial obj @param {obj} opts Location, optics, Bortle, timezone and year params @param {obj} [io] Persistence & progress callbacks (`readKinFile`, `readKinJson`, `writeKinFile`, `isEmbedded`, `onStatus`) @returns {Promise<obj>} Computed or cached visibility chart data */
export async function getOrComputeVisibilityChart(obj, opts, { readKinFile = null, readKinJson = null, writeKinFile = null, isEmbedded = false, onStatus = null } = {}) {
 const key = chartCacheKey(obj, opts);
 if (memCache.has(key)) return { ...memCache.get(key), fromCache: true };
 const cacheSet = (k, val) => {
	if (memCache.size >= MAX_CACHE_ENTRIES && !memCache.has(k)) { const oldest = memCache.keys().next().value; if (oldest !== undefined) memCache.delete(oldest); }
	memCache.set(k, val);
 };
 let persisted = null, readFailed = false;
 if (isEmbedded && (readKinJson || readKinFile)) {
	onStatus?.("loading", t("chart.loading_cache"));
	if (readKinJson) { const res = await readKinJson(VIS_CACHE_PATH); if (!res.ok) readFailed = true; else if (!res.missing) persisted = res.data; }
	else persisted = await readKinFile(VIS_CACHE_PATH);
	if (persisted?.version === VERSION && persisted.entries && Object.hasOwn(persisted.entries, key)) {
		const hit = persisted.entries[key]; cacheSet(key, hit); onStatus?.("ready", t("chart.loaded_cache"));
		return { ...hit, fromCache: true };
	}
 }
 onStatus?.("calculating", t("chart.calc_pct", { pct: 0 }));
 const computed = await computeAnnualVisibilityGrid(obj, { ...opts, onProgress: (pct) => onStatus?.("calculating", t("chart.calc_pct", { pct })) });
 const entry = { ...computed, updatedAtMs: Date.now() };
 cacheSet(key, entry);
 if (isEmbedded && writeKinFile && !readFailed) {
	const entries = persisted?.version === VERSION && persisted.entries && typeof persisted.entries === "object" ? { ...persisted.entries } : {};
	entries[key] = entry;
	const keys = Object.keys(entries);
	if (keys.length > MAX_CACHE_ENTRIES) { keys.sort((a, b) => (entries[a].updatedAtMs || 0) - (entries[b].updatedAtMs || 0)); while (keys.length > MAX_CACHE_ENTRIES) delete entries[keys.shift()]; }
	writeKinFile(VIS_CACHE_PATH, { version: VERSION, entries });
 }
 onStatus?.("ready", "");
 return { ...entry, fromCache: false };
}
/** Slot To Time Label @param {*} slotIdx @returns {*} */
function slotToTimeLabel(slotIdx) {
 const totalMin = (12 * 60 + slotIdx * 30) % 1440;
 return `${String(Math.floor(totalMin / 60)).padStart(2, "0")}:${String(totalMin % 60).padStart(2, "0")}`;
}
/** Extract contiguous observable time intervals (score > 0) for a given week row @param {obj} chartData Visibility chart data @param {num} weekIdx Week index [0, 51] @returns {Array<{startSlot:num,endSlot:num,peakScore:num}>} Observable windows */
export function extractDayWindows(chartData, weekIdx) {
 const wk = Math.max(0, Math.min((chartData.weeks || WEEKS) - 1, weekIdx)), slots = chartData.slots || SLOTS;
 const d = new Date(Date.UTC(chartData.year || new Date().getUTCFullYear(), 0, 1) + (wk * 7 + 3) * 86400000);
 const collectRanges = (minCode) => {
	const ranges = [];
	let startSlot = null;
	for (let s = 0; s < slots; s++) {
		if (chartData.data.charCodeAt(wk * slots + s) - 48 >= minCode) { if (startSlot === null) startSlot = s; }
		else if (startSlot !== null) { ranges.push(`${slotToTimeLabel(startSlot)}–${slotToTimeLabel(s)}`); startSlot = null; }
	}
	if (startSlot !== null) ranges.push(`${slotToTimeLabel(startSlot)}–${slotToTimeLabel(slots)}`);
	return ranges;
 };
 return { dateIso: d.toISOString().slice(0, 10), dateLabel: formatLocaleDateTime(d, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }), withLpRanges: collectRanges(3), noLpRanges: collectRanges(2) };
}
const getStatusLabel = (code) => t(`chart.status_${code}`) || t("chart.status_0");
/** Ret human-readable date, local time, visibility rating and score for a chart cell @param {obj} chartData Visibility chart data @param {num} weekIdx Week index [0, 51] @param {num} slotIdx 30-minute slot index [0, 47] starting at 12:00 local @returns {{dateLabel:str,timeLabel:str,score:num,rating:str}|null} Cell summary */
export function inspectChartPoint(chartData, weekIdx, slotIdx) {
 if (!chartData?.data) return null;
 const weeks = chartData.weeks || WEEKS, slots = chartData.slots || SLOTS;
 const wk = Math.max(0, Math.min(weeks - 1, weekIdx)), sl = Math.max(0, Math.min(slots - 1, slotIdx));
 const code = chartData.data.charCodeAt(wk * slots + sl) - 48, day = extractDayWindows(chartData, wk);
 return { week: wk, slot: sl, dateIso: day.dateIso, dateLabel: day.dateLabel, slotTimeLabel: `${slotToTimeLabel(sl)}${sl >= 24 ? " " + t("chart.next_day") : ""}`, statusCode: code, statusLabel: getStatusLabel(code), withLpRanges: day.withLpRanges, noLpRanges: day.noLpRanges };
}
/** Map a pointer's client coords onto the corresponding `(weekIdx, slotIdx)` heatmap cell @param {HTMLCanvasElement} canvas Heatmap canvas element @param {num} clientX Pointer client X @param {num} clientY Pointer client Y @param {obj} chartData Visibility chart data @returns {{weekIdx:num,slotIdx:num}|null} Hit cell or null if outside plot area */
export function getChartCellFromPoint(canvas, clientX, clientY, chartData) {
 if (!canvas || !chartData) return null;
 const rect = canvas.getBoundingClientRect();
 if (rect.width <= 0 || rect.height <= 0) return null;
 const x = (clientX - rect.left) * (canvas.width / rect.width), y = (clientY - rect.top) * (canvas.height / rect.height);
 const plotW = canvas.width - CHART_PAD.l - CHART_PAD.r, plotH = canvas.height - CHART_PAD.t - CHART_PAD.b;
 if (x < CHART_PAD.l || x > CHART_PAD.l + plotW || y < CHART_PAD.t || y > CHART_PAD.t + plotH) return null;
 const wks = chartData.weeks || WEEKS, sls = chartData.slots || SLOTS;
 return { week: Math.max(0, Math.min(wks - 1, Math.floor(((x - CHART_PAD.l) / plotW) * wks))), slot: Math.max(0, Math.min(sls - 1, Math.floor(((y - CHART_PAD.t) / plotH) * sls))) };
}
/** Serialize a visibility chart into a CSV spreadsheet (weeks x 30-min local time slots) @param {obj} obj Celestial obj record @param {obj} chartData Visibility chart data @param {{locationName?:str,tzLabel?:str}} [opts] Header metadata @returns {str} CSV document */
export function buildVisibilityChartCsv(obj, chartData, { locationName = "", tzLabel = "UTC" } = {}) {
 const name = obj?.name || obj?.messier || obj?.id || "Object";
 const esc = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
 const lines = [`# Stargazer Annual Visibility Chart`, `# Object: ${name}`, `# Location: ${locationName} (${chartData.lat}, ${chartData.lon})`, `# Settings: Bortle ${chartData.bortle}, Equipment=${chartData.equipmentMode}, ManualMag=${chartData.manualMagLimit ?? "Auto"}, Timezone=${tzLabel}, Year=${chartData.year}`, `# Legend: 0=BelowHorizon/SolarGlare 1=TooFaint 2=VisibleWithoutLP 3=VisibleWithLP`, `week,date,visible_with_lp_windows,visible_without_lp_windows,slots_12h_to_1130h_30min`];
 const slots = chartData.slots || SLOTS;
 for (let w = 0; w < (chartData.weeks || WEEKS); w++) {
	const day = extractDayWindows(chartData, w);
	lines.push([w + 1, day.dateIso, esc(day.withLpRanges.join("; ") || "None"), esc(day.noLpRanges.join("; ") || "None"), chartData.data.slice(w * slots, (w + 1) * slots)].join(","));
 }
 return lines.join("\n");
}
/** Serialize a visibility chart into a structured JSON export str @param {obj} obj Celestial obj record @param {obj} chartData Visibility chart data @param {{locationName?:str,tzLabel?:str}} [opts] Metadata opts @returns {str} Pretty-printed JSON str */
export function buildVisibilityChartJson(obj, chartData, { locationName = "", tzLabel = "UTC" } = {}) {
 const slots = chartData.slots || SLOTS, weeks = [];
 for (let w = 0; w < (chartData.weeks || WEEKS); w++) {
	const day = extractDayWindows(chartData, w);
	weeks.push({ week: w + 1, date: day.dateIso, visibleWithLpWindows: day.withLpRanges, visibleWithoutLpWindows: day.noLpRanges, slots: chartData.data.slice(w * slots, (w + 1) * slots) });
 }
 return JSON.stringify({
	object: { name: obj?.name || obj?.messier || obj?.id || "Object", kind: obj?.kind || "", ra: obj?.ra ?? null, dec: obj?.dec ?? null, mag: obj?.mag ?? null },
	location: { name: locationName, lat: chartData.lat, lon: chartData.lon },
	settings: { year: chartData.year, bortle: chartData.bortle, equipmentMode: chartData.equipmentMode, manualMagLimit: chartData.manualMagLimit ?? null, tzOffsetMin: chartData.tzOffsetMin ?? 0, timezone: tzLabel },
	legend: { 0: "Below horizon or solar glare", 1: "Above horizon, too faint / daylight glare", 2: "Visible only without Light Pollution (Dark Sky)", 3: "Visible with active location Light Pollution / optics settings" },
	weeks
 }, null, 2);
}
/** Render the 52x48 annual visibility heatmap, axes, month labels, cur-date crosshair and optional hover highlight onto a 2D canvas @param {HTMLCanvasElement} canvas Target canvas @param {obj} chartData Visibility chart data @param {obj} [opts] Hover cell, nightVision mode and cur date marker */
export function renderVisibilityChart(canvas, chartData, { currentDate = new Date(), nightVision = false, highlightWeek = null, highlightSlot = null } = {}) {
 if (!canvas || !chartData?.data) return;
 const ctx = canvas.getContext("2d"), w = canvas.width, h = canvas.height;
 ctx.clearRect(0, 0, w, h);
 const { l: padL, r: padR, t: padT, b: padB } = CHART_PAD, plotW = w - padL - padR, plotH = h - padT - padB;
 ctx.fillStyle = nightVision ? "#190505" : "#070d1d"; ctx.fillRect(padL, padT, plotW, plotH);
 const cellW = plotW / chartData.weeks, cellH = plotH / chartData.slots, str = chartData.data;
 const colors = nightVision ? ["", "rgba(120, 30, 30, 0.28)", "rgba(180, 60, 45, 0.48)", "rgba(255, 85, 51, 0.90)"] : ["", "rgba(71, 85, 105, 0.50)", "rgba(59, 130, 246, 0.55)", "rgba(250, 204, 21, 0.90)"];
 for (let wk = 0; wk < chartData.weeks; wk++) {
	for (let s = 0; s < chartData.slots; s++) {
		const code = str.charCodeAt(wk * chartData.slots + s) - 48;
		if (code > 0) { ctx.fillStyle = colors[code] || colors[3]; ctx.fillRect(padL + wk * cellW, padT + s * cellH, Math.ceil(cellW), Math.ceil(cellH)); }
	}
 }
 // Horizontal midnight hairline & current day vertical marker
 ctx.strokeStyle = nightVision ? "rgba(255,150,130,.3)" : "rgba(148,163,184,.3)"; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
 ctx.beginPath(); ctx.moveTo(padL, padT + plotH * 0.5); ctx.lineTo(padL + plotW, padT + plotH * 0.5); ctx.stroke();
 const dayOfYear = Math.max(0, Math.min(365, (currentDate.getTime() - Date.UTC(currentDate.getUTCFullYear(), 0, 1)) / 86400000));
 const curX = padL + (dayOfYear / 365) * plotW;
 ctx.strokeStyle = nightVision ? "#ff4433" : "#f8fafc"; ctx.setLineDash([]);
 ctx.beginPath(); ctx.moveTo(curX, padT); ctx.lineTo(curX, padT + plotH); ctx.stroke();
 // Optional hover/tap crosshair highlight
 if (Number.isInteger(highlightWeek) && highlightWeek >= 0 && highlightWeek < chartData.weeks) {
	const hx = padL + highlightWeek * cellW;
	ctx.strokeStyle = nightVision ? "rgba(255,110,90,.85)" : "rgba(255,255,255,.78)"; ctx.lineWidth = 1; ctx.strokeRect(hx, padT, Math.max(2, cellW), plotH);
	if (Number.isInteger(highlightSlot) && highlightSlot >= 0 && highlightSlot < chartData.slots) { ctx.fillStyle = nightVision ? "#ff6655" : "#fff"; ctx.fillRect(hx, padT + highlightSlot * cellH, Math.max(3, cellW), Math.max(3, cellH)); }
 }
 // Y-axis ticks (12h, 18h, 00h, 06h, 12h) & X-axis month labels
 ctx.fillStyle = nightVision ? "#cc5544" : "#94a3b8"; ctx.font = `10px ${getCanvasFontFamily()}`;
 ctx.textAlign = "right"; ctx.textBaseline = "middle";
 for (const [frac, lbl] of [[0, "12h"], [0.25, "18h"], [0.5, "00h"], [0.75, "06h"], [1, "12h"]]) ctx.fillText(lbl, padL - 4, padT + frac * plotH);
 ctx.textAlign = "center"; ctx.textBaseline = "top";
 for (let m = 0; m < 12; m += 2) ctx.fillText(getShortMonth(m), padL + ((m + 0.5) / 12) * plotW, padT + plotH + 4);
}
