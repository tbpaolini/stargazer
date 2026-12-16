/**
 * @file Annual 52x48 visibility window heatmap calculator, cache manager, hover/tap inspector, and CSV/JSON exporter.
 */
import {
 equatorialToHorizontal,
 sunPosition,
 moonPosition,
 planetPositions,
 effectiveLimitingMag
} from "./astro.js";
const VIS_CACHE_PATH = "cache/vis_charts.json";
const VERSION = 3;
const MAX_CACHE_ENTRIES = 15;
const WEEKS = 52;
const SLOTS = 48; // 30-min steps from 12:00 -> 00:00 -> 11:30 in active timezone
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const CHART_PAD = { l: 36, r: 8, t: 8, b: 20 };
const memCache = new Map();
/**
 * Compute great-circle angular separation in degrees between two equatorial positions.
 * @param {number} ra1Hours First right ascension in hours.
 * @param {number} dec1Deg First declination in degrees.
 * @param {number} ra2Hours Second right ascension in hours.
 * @param {number} dec2Deg Second declination in degrees.
 * @returns {number} Angular separation in degrees [0, 180].
 */
export function angularSeparationDeg(ra1Hours, dec1Deg, ra2Hours, dec2Deg) {
 const a1 = ra1Hours * 15 * DEG;
 const d1 = dec1Deg * DEG;
 const a2 = ra2Hours * 15 * DEG;
 const d2 = dec2Deg * DEG;
 const cosSep = Math.max(-1, Math.min(1, Math.sin(d1) * Math.sin(d2) + Math.cos(d1) * Math.cos(d2) * Math.cos(a1 - a2)));
 return Math.acos(cosSep) * RAD;
}
/**
 * Build a deterministic cache key for an annual visibility chart given object, location, optics, timezone, and year.
 * @param {object} obj Celestial object record.
 * @param {object} params Location, optics, timezone offset, and calendar year.
 * @returns {string} Versioned cache key.
 */
export function chartCacheKey(
 obj,
 { lat, lon, bortle, equipmentMode, manualMagLimit = null, tzOffsetMin = 0, year }
) {
 const id = obj.kind === "star" ? `star:${obj.hip || obj.hr || obj.name}` : `${obj.kind}:${obj.id || obj.name}`;
 const mKey = manualMagLimit == null ? "auto" : Number(manualMagLimit).toFixed(1);
 return `v${VERSION}|${id}|${lat.toFixed(1)}|${lon.toFixed(1)}|B${Math.round(bortle)}|${equipmentMode}|M${mKey}|TZ${Math.round(tzOffsetMin || 0)}|${year}`;
}
function getSolarBodyPositionAt(obj, date) {
 if (obj.kind === "sun") return sunPosition(date);
 if (obj.kind === "moon") return moonPosition(date);
 if (obj.kind === "planet") {
  const found = planetPositions(date).find((p) => p.name === obj.name || p.id === obj.id);
  if (found) return found;
 }
 return obj;
}
/**
 * Compute a 52-week x 48-slot (30-min) annual visibility heatmap grid for an object,
 * evaluating solar twilight, lunar glare, Bortle light pollution, and altitude.
 * Yields periodically so the UI remains responsive.
 * @param {object} obj Celestial object record.
 * @param {object} [opts] Location, optics, timezone offset, year, and optional `onProgress` callback.
 * @returns {Promise<object>} Computed chart data including `grid`, `bestScore`, and metadata.
 */
export async function computeAnnualVisibilityGrid(
 obj,
 {
  lat = 0,
  lon = 0,
  bortle = 4,
  equipmentMode = "naked_eye",
  manualMagLimit = null,
  tzOffsetMin = null,
  year = new Date().getUTCFullYear(),
  onProgress = null,
  yieldBetweenChunks = true
 } = {}
) {
 const grid = new Uint8Array(WEEKS * SLOTS);
 const resolvedTzMin = Number.isFinite(tzOffsetMin) ? tzOffsetMin : 0;
 const offsetHours = resolvedTzMin / 60;
 const jan1Ms = Date.UTC(year, 0, 1, 0, 0, 0);
 const isMoving = obj.kind === "planet" || obj.kind === "sun" || obj.kind === "moon";
 const objMag = Number.isFinite(obj.mag) ? obj.mag : obj.kind === "constellation" ? 2.5 : 8.5;
 const margin = obj.kind === "planet" ? 0.4 : obj.kind === "dso" ? 0.3 : 0.0;
 for (let w = 0; w < WEEKS; w++) {
  const baseDayMs = jan1Ms + (w * 7 + 3) * 86400000;
  const midDate = new Date(baseDayMs + (12 - offsetHours) * 3600000);
  const bodyAtWeek = isMoving ? getSolarBodyPositionAt(obj, midDate) : obj;
  const weekRa = bodyAtWeek.ra;
  const weekDec = bodyAtWeek.dec;
  const weekMag = Number.isFinite(bodyAtWeek.mag) ? bodyAtWeek.mag : objMag;
  for (let s = 0; s < SLOTS; s++) {
   // slot 0 = 12:00 local; slot 24 = 00:00 midnight; slot 47 = 11:30 next morning
   const localHour = 12 + s * 0.5;
   const utcMs = baseDayMs + (localHour - offsetHours) * 3600000;
   const dt = new Date(utcMs);
   const sun = sunPosition(dt);
   const sunH = equatorialToHorizontal(sun.ra, sun.dec, lat, lon, dt, false);
   let ra = weekRa;
   let dec = weekDec;
   let mag = weekMag;
   let moonIllum = 1;
   if (obj.kind === "moon") {
    const mPos = moonPosition(dt);
    ra = mPos.ra;
    dec = mPos.dec;
    moonIllum = mPos.illumination;
    // Daytime crescent loses surface contrast rapidly unless illuminated fraction is substantial
    mag = -12.7 + 5.0 * Math.log10(1 / Math.max(0.02, moonIllum));
   }
   const objH = equatorialToHorizontal(ra, dec, lat, lon, dt, false);
   let cell = 0;
   if (objH.alt > 0) {
    if (obj.kind === "sun") {
     cell = 3;
    } else {
     const sunSep = angularSeparationDeg(ra, dec, sun.ra, sun.dec);
     const inSolarGlare = sunH.alt > -4 && sunSep < 12;
     if (!inSolarGlare) {
      const limNoLp = effectiveLimitingMag({
       bortle: 1,
       sunAlt: sunH.alt,
       moonAlt: -30,
       equipmentMode,
       useLightPollution: false,
       useDaylight: true,
       useWeather: false,
       manualMagLimit: null
      });
      const limWithLp = effectiveLimitingMag({
       bortle,
       sunAlt: sunH.alt,
       moonAlt: -30,
       equipmentMode,
       useLightPollution: true,
       useDaylight: true,
       useWeather: false,
       manualMagLimit
      });
      if (obj.kind === "moon") {
       if (moonIllum < 0.015) {
        cell = 1;
       } else if (mag <= limWithLp.nelm + 1.0) {
        cell = 3;
       } else if (mag <= limNoLp.nelm + 1.0) {
        cell = 2;
       } else {
        cell = 1;
       }
      } else if (obj.kind === "constellation") {
       const visWith = limWithLp.daylightFactor < 0.72 && limWithLp.nelm >= 2.5;
       const visNo = limNoLp.daylightFactor < 0.72 && limNoLp.nelm >= 2.5;
       cell = visWith ? 3 : visNo ? 2 : 1;
      } else if (mag <= limWithLp.nelm + margin) {
       cell = 3;
      } else if (mag <= limNoLp.nelm + margin) {
       cell = 2;
      } else {
       cell = 1;
      }
     }
    }
   }
   grid[w * SLOTS + s] = cell;
  }
  if (onProgress && w % 4 === 3) {
   onProgress(Math.round(((w + 1) / WEEKS) * 100));
  }
  if (yieldBetweenChunks && w % 4 === 3) {
   await new Promise((r) => setTimeout(r, 0));
  }
 }
 return {
  version: VERSION,
  weeks: WEEKS,
  slots: SLOTS,
  year,
  lat: Number(lat.toFixed(3)),
  lon: Number(lon.toFixed(3)),
  bortle,
  equipmentMode,
  manualMagLimit,
  tzOffsetMin: resolvedTzMin,
  data: Array.from(grid).join("")
 };
}
/**
 * Load a cached annual visibility grid or compute it asynchronously and persist to `cache/vis_charts.json`.
 * Uses `readKinJson` when provided so transient read failures never overwrite existing cached charts.
 * @param {object} obj Target celestial object.
 * @param {object} opts Location, optics, Bortle, timezone, and year parameters.
 * @param {object} [io] Persistence & progress callbacks (`readKinFile`, `readKinJson`, `writeKinFile`, `isEmbedded`, `onStatus`).
 * @returns {Promise<object>} Computed or cached visibility chart data.
 */
/**
 * Fetch an annual visibility chart from memory or `cache/vis_charts.json`, or compute
 * and persist it safely (skipping cache write if the underlying read failed).
 * @param {object} obj Celestial object record.
 * @param {object} params Location, optics, timezone, year, and progress callback.
 * @returns {Promise<object>} Visibility chart data.
 */
export async function getOrComputeVisibilityChart(
 obj,
 opts,
 { readKinFile = null, readKinJson = null, writeKinFile = null, isEmbedded = false, onStatus = null } = {}
) {
 const key = chartCacheKey(obj, opts);
 if (memCache.has(key)) {
  return { ...memCache.get(key), fromCache: true };
 }
 const cacheSet = (k, val) => {
  if (memCache.size >= MAX_CACHE_ENTRIES && !memCache.has(k)) {
   const oldest = memCache.keys().next().value;
   if (oldest !== undefined) memCache.delete(oldest);
  }
  memCache.set(k, val);
 };
 let persisted = null;
 let readFailed = false;
 if (isEmbedded && (readKinJson || readKinFile)) {
  if (onStatus) onStatus("loading", "Loading cached chart...");
  if (readKinJson) {
   const res = await readKinJson(VIS_CACHE_PATH);
   if (!res.ok) readFailed = true;
   else if (!res.missing) persisted = res.data;
  } else {
   persisted = await readKinFile(VIS_CACHE_PATH);
  }
  if (persisted && persisted.version === VERSION && persisted.entries && Object.hasOwn(persisted.entries, key)) {
   const hit = persisted.entries[key];
   cacheSet(key, hit);
   if (onStatus) onStatus("ready", "Loaded from cache");
   return { ...hit, fromCache: true };
  }
 }
 if (onStatus) onStatus("calculating", "Calculating annual visibility (0%)...");
 const computed = await computeAnnualVisibilityGrid(obj, {
  ...opts,
  onProgress: (pct) => {
   if (onStatus) onStatus("calculating", `Calculating annual visibility (${pct}%)...`);
  }
 });
 const entry = { ...computed, updatedAtMs: Date.now() };
 cacheSet(key, entry);
 if (isEmbedded && writeKinFile && !readFailed) {
  const entries =
   persisted?.version === VERSION && persisted.entries && typeof persisted.entries === "object"
    ? { ...persisted.entries }
    : {};
  entries[key] = entry;
  const keys = Object.keys(entries);
  if (keys.length > MAX_CACHE_ENTRIES) {
   keys.sort((a, b) => (entries[a].updatedAtMs || 0) - (entries[b].updatedAtMs || 0));
   while (keys.length > MAX_CACHE_ENTRIES) {
    delete entries[keys.shift()];
   }
  }
  writeKinFile(VIS_CACHE_PATH, { version: VERSION, entries });
 }
 if (onStatus) onStatus("ready", "");
 return { ...entry, fromCache: false };
}
function slotToTimeLabel(slotIdx) {
 const totalMin = ((12 * 60 + slotIdx * 30) % (24 * 60));
 const hh = String(Math.floor(totalMin / 60)).padStart(2, "0");
 const mm = String(totalMin % 60).padStart(2, "0");
 return `${hh}:${mm}`;
}
/**
 * Extract contiguous observable time intervals (score > 0) for a given week row.
 * @param {object} chartData Visibility chart data.
 * @param {number} weekIdx Week index [0, 51].
 * @returns {Array<{startSlot:number,endSlot:number,peakScore:number}>} Observable windows.
 */
export function extractDayWindows(chartData, weekIdx) {
 const wk = Math.max(0, Math.min((chartData.weeks || WEEKS) - 1, weekIdx));
 const slots = chartData.slots || SLOTS;
 const jan1Ms = Date.UTC(chartData.year || new Date().getUTCFullYear(), 0, 1);
 const d = new Date(jan1Ms + (wk * 7 + 3) * 86400000);
 const dateIso = d.toISOString().slice(0, 10);
 const dateLabel = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
 const collectRanges = (minCode) => {
  const ranges = [];
  let startSlot = null;
  for (let s = 0; s < slots; s++) {
   const code = chartData.data.charCodeAt(wk * slots + s) - 48;
   if (code >= minCode) {
    if (startSlot === null) startSlot = s;
   } else if (startSlot !== null) {
    ranges.push(`${slotToTimeLabel(startSlot)}–${slotToTimeLabel(s)}`);
    startSlot = null;
   }
  }
  if (startSlot !== null) {
   ranges.push(`${slotToTimeLabel(startSlot)}–${slotToTimeLabel(slots)}`);
  }
  return ranges;
 };
 return {
  dateIso,
  dateLabel,
  withLpRanges: collectRanges(3),
  noLpRanges: collectRanges(2)
 };
}
/**
 * Return human-readable date, local time, visibility rating, and score for a chart cell.
 * @param {object} chartData Visibility chart data.
 * @param {number} weekIdx Week index [0, 51].
 * @param {number} slotIdx 30-minute slot index [0, 47] starting at 12:00 local.
 * @returns {{dateLabel:string,timeLabel:string,score:number,rating:string}|null} Cell summary.
 */
export function inspectChartPoint(chartData, weekIdx, slotIdx) {
 if (!chartData || !chartData.data) return null;
 const weeks = chartData.weeks || WEEKS;
 const slots = chartData.slots || SLOTS;
 const wk = Math.max(0, Math.min(weeks - 1, weekIdx));
 const sl = Math.max(0, Math.min(slots - 1, slotIdx));
 const code = chartData.data.charCodeAt(wk * slots + sl) - 48;
 const day = extractDayWindows(chartData, wk);
 const nextSuffix = sl >= 24 ? " (next day)" : "";
 let statusLabel = "Below horizon or solar glare";
 if (code === 1) statusLabel = "Above horizon, too faint / bright sky";
 else if (code === 2) statusLabel = "Visible only without Light Pollution";
 else if (code === 3) statusLabel = "Visible with current light settings";
 return {
  week: wk,
  slot: sl,
  dateIso: day.dateIso,
  dateLabel: day.dateLabel,
  slotTimeLabel: `${slotToTimeLabel(sl)}${nextSuffix}`,
  statusCode: code,
  statusLabel,
  withLpRanges: day.withLpRanges,
  noLpRanges: day.noLpRanges
 };
}
/**
 * Map a pointer's client coordinates onto the corresponding `(weekIdx, slotIdx)` heatmap cell.
 * @param {HTMLCanvasElement} canvas Heatmap canvas element.
 * @param {number} clientX Pointer client X.
 * @param {number} clientY Pointer client Y.
 * @param {object} chartData Visibility chart data.
 * @returns {{weekIdx:number,slotIdx:number}|null} Hit cell or null if outside plot area.
 */
export function getChartCellFromPoint(canvas, clientX, clientY, chartData) {
 if (!canvas || !chartData) return null;
 const rect = canvas.getBoundingClientRect();
 if (rect.width <= 0 || rect.height <= 0) return null;
 const scaleX = canvas.width / rect.width;
 const scaleY = canvas.height / rect.height;
 const x = (clientX - rect.left) * scaleX;
 const y = (clientY - rect.top) * scaleY;
 const plotW = canvas.width - CHART_PAD.l - CHART_PAD.r;
 const plotH = canvas.height - CHART_PAD.t - CHART_PAD.b;
 if (x < CHART_PAD.l || x > CHART_PAD.l + plotW || y < CHART_PAD.t || y > CHART_PAD.t + plotH) {
  return null;
 }
 const week = Math.max(
  0,
  Math.min((chartData.weeks || WEEKS) - 1, Math.floor(((x - CHART_PAD.l) / plotW) * (chartData.weeks || WEEKS)))
 );
 const slot = Math.max(
  0,
  Math.min((chartData.slots || SLOTS) - 1, Math.floor(((y - CHART_PAD.t) / plotH) * (chartData.slots || SLOTS)))
 );
 return { week, slot };
}
/**
 * Serialize a visibility chart into a CSV spreadsheet (weeks x 30-min local time slots).
 * @param {object} obj Celestial object record.
 * @param {object} chartData Visibility chart data.
 * @param {{locationName?:string,tzLabel?:string}} [opts] Header metadata.
 * @returns {string} CSV document.
 */
export function buildVisibilityChartCsv(obj, chartData, { locationName = "", tzLabel = "UTC" } = {}) {
 const name = obj?.name || obj?.messier || obj?.id || "Object";
 const esc = (v) => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
 };
 const lines = [
  `# Stargazer Annual Visibility Chart`,
  `# Object: ${name}`,
  `# Location: ${locationName} (${chartData.lat}, ${chartData.lon})`,
  `# Settings: Bortle ${chartData.bortle}, Equipment=${chartData.equipmentMode}, ManualMag=${chartData.manualMagLimit ?? "Auto"}, Timezone=${tzLabel}, Year=${chartData.year}`,
  `# Legend: 0=BelowHorizon/SolarGlare 1=TooFaint 2=VisibleWithoutLP 3=VisibleWithLP`,
  `week,date,visible_with_lp_windows,visible_without_lp_windows,slots_12h_to_1130h_30min`
 ];
 const slots = chartData.slots || SLOTS;
 for (let w = 0; w < (chartData.weeks || WEEKS); w++) {
  const day = extractDayWindows(chartData, w);
  const slice = chartData.data.slice(w * slots, (w + 1) * slots);
  lines.push([
   w + 1,
   day.dateIso,
   esc(day.withLpRanges.join("; ") || "None"),
   esc(day.noLpRanges.join("; ") || "None"),
   slice
  ].join(","));
 }
 return lines.join("\n");
}
/**
 * Serialize a visibility chart into a structured JSON export string.
 * @param {object} obj Celestial object record.
 * @param {object} chartData Visibility chart data.
 * @param {{locationName?:string,tzLabel?:string}} [opts] Metadata options.
 * @returns {string} Pretty-printed JSON string.
 */
export function buildVisibilityChartJson(obj, chartData, { locationName = "", tzLabel = "UTC" } = {}) {
 const slots = chartData.slots || SLOTS;
 const weeks = [];
 for (let w = 0; w < (chartData.weeks || WEEKS); w++) {
  const day = extractDayWindows(chartData, w);
  weeks.push({
   week: w + 1,
   date: day.dateIso,
   visibleWithLpWindows: day.withLpRanges,
   visibleWithoutLpWindows: day.noLpRanges,
   slots: chartData.data.slice(w * slots, (w + 1) * slots)
  });
 }
 return JSON.stringify(
  {
   object: {
    name: obj?.name || obj?.messier || obj?.id || "Object",
    kind: obj?.kind || "",
    ra: obj?.ra ?? null,
    dec: obj?.dec ?? null,
    mag: obj?.mag ?? null
   },
   location: {
    name: locationName,
    lat: chartData.lat,
    lon: chartData.lon
   },
   settings: {
    year: chartData.year,
    bortle: chartData.bortle,
    equipmentMode: chartData.equipmentMode,
    manualMagLimit: chartData.manualMagLimit ?? null,
    tzOffsetMin: chartData.tzOffsetMin ?? 0,
    timezone: tzLabel
   },
   legend: {
    "0": "Below horizon or solar glare",
    "1": "Above horizon, too faint / daylight glare",
    "2": "Visible only without Light Pollution (Dark Sky)",
    "3": "Visible with active location Light Pollution / optics settings"
   },
   weeks
  },
  null,
  2
 );
}
/**
 * Render the 52x48 annual visibility heatmap, axes, month labels, current-date crosshair,
 * and optional hover highlight onto a 2D canvas.
 * @param {HTMLCanvasElement} canvas Target canvas.
 * @param {object} chartData Visibility chart data.
 * @param {object} [opts] Hover cell, nightVision mode, and current date marker.
 */
export function renderVisibilityChart(
 canvas,
 chartData,
 { currentDate = new Date(), nightVision = false, highlightWeek = null, highlightSlot = null } = {}
) {
 if (!canvas || !chartData || !chartData.data) return;
 const ctx = canvas.getContext("2d");
 const w = canvas.width;
 const h = canvas.height;
 ctx.clearRect(0, 0, w, h);
 const padL = CHART_PAD.l;
 const padR = CHART_PAD.r;
 const padT = CHART_PAD.t;
 const padB = CHART_PAD.b;
 const plotW = w - padL - padR;
 const plotH = h - padT - padB;
 ctx.fillStyle = nightVision ? "#190505" : "#070d1d";
 ctx.fillRect(padL, padT, plotW, plotH);
 const cellW = plotW / chartData.weeks;
 const cellH = plotH / chartData.slots;
 const str = chartData.data;
 for (let wk = 0; wk < chartData.weeks; wk++) {
  for (let s = 0; s < chartData.slots; s++) {
   const code = str.charCodeAt(wk * chartData.slots + s) - 48;
   if (code <= 0) continue;
   if (code === 1) {
    ctx.fillStyle = nightVision ? "rgba(120, 30, 30, 0.28)" : "rgba(71, 85, 105, 0.50)";
   } else if (code === 2) {
    // Visible only WITHOUT light pollution (dimmer cool blue)
    ctx.fillStyle = nightVision ? "rgba(180, 60, 45, 0.48)" : "rgba(59, 130, 246, 0.55)";
   } else {
    // Visible WITH light pollution / active light settings (bright gold)
    ctx.fillStyle = nightVision ? "rgba(255, 85, 51, 0.90)" : "rgba(250, 204, 21, 0.90)";
   }
   ctx.fillRect(padL + wk * cellW, padT + s * cellH, Math.ceil(cellW), Math.ceil(cellH));
  }
 }
 // Horizontal midnight hairline
 ctx.strokeStyle = nightVision ? "rgba(255, 150, 130, 0.3)" : "rgba(148, 163, 184, 0.3)";
 ctx.lineWidth = 1;
 ctx.setLineDash([3, 3]);
 ctx.beginPath();
 ctx.moveTo(padL, padT + plotH * 0.5);
 ctx.lineTo(padL + plotW, padT + plotH * 0.5);
 ctx.stroke();
 // Current day vertical marker
 const startOfYear = Date.UTC(currentDate.getUTCFullYear(), 0, 1);
 const dayOfYear = Math.max(0, Math.min(365, (currentDate.getTime() - startOfYear) / 86400000));
 const curX = padL + (dayOfYear / 365) * plotW;
 ctx.strokeStyle = nightVision ? "#ff9988" : "#f8fafc";
 ctx.setLineDash([]);
 ctx.beginPath();
 ctx.moveTo(curX, padT);
 ctx.lineTo(curX, padT + plotH);
 ctx.stroke();
 // Optional hover/tap crosshair highlight
 if (Number.isInteger(highlightWeek) && highlightWeek >= 0 && highlightWeek < chartData.weeks) {
  const hx = padL + highlightWeek * cellW;
  ctx.strokeStyle = nightVision ? "rgba(255, 190, 160, 0.85)" : "rgba(255, 255, 255, 0.78)";
  ctx.lineWidth = 1;
  ctx.strokeRect(hx, padT, Math.max(2, cellW), plotH);
  if (Number.isInteger(highlightSlot) && highlightSlot >= 0 && highlightSlot < chartData.slots) {
   const hy = padT + highlightSlot * cellH;
   ctx.fillStyle = "#ffffff";
   ctx.fillRect(hx, hy, Math.max(3, cellW), Math.max(3, cellH));
  }
 }
 // Y-axis ticks (12h, 18h, 00h, 06h, 12h)
 ctx.fillStyle = nightVision ? "#cc5544" : "#94a3b8";
 ctx.font = "10px system-ui, sans-serif";
 ctx.textAlign = "right";
 ctx.textBaseline = "middle";
 const yTicks = [
  [0, "12h"],
  [0.25, "18h"],
  [0.5, "00h"],
  [0.75, "06h"],
  [1, "12h"]
 ];
 for (const [frac, lbl] of yTicks) {
  ctx.fillText(lbl, padL - 4, padT + frac * plotH);
 }
 // X-axis month labels
 ctx.textAlign = "center";
 ctx.textBaseline = "top";
 for (let m = 0; m < 12; m += 2) {
  const mx = padL + ((m + 0.5) / 12) * plotW;
  ctx.fillText(MONTHS[m], mx, padT + plotH + 4);
 }
}
