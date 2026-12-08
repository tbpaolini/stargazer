/**
 * Lazy-computed Annual Visibility Window Chart (Noon -> Midnight -> Noon)
 * with LRU caching in `cache/vis_charts.json` and 2D Canvas renderer.
 *
 * Compares visibility WITH light pollution vs WITHOUT light pollution across all
 * 52 weeks of the year, always accounting for daylight (solar altitude >= -6°).
 */

import {
  equatorialToHorizontal,
  sunPosition,
  moonPosition,
  planetPositions,
  effectiveLimitingMag
} from "./astro.js";

const VIS_CACHE_PATH = "cache/vis_charts.json";
const MAX_CACHE_ENTRIES = 15;
const WEEKS = 52;
const SLOTS = 48; // 30-min steps from 12:00 local solar noon -> 00:00 midnight -> 11:30 noon

const memCache = new Map();

export function chartCacheKey(obj, { lat, lon, bortle, equipmentMode, year }) {
  const id = obj.kind === "star" ? `star:${obj.hip || obj.hr || obj.name}` : `${obj.kind}:${obj.id || obj.name}`;
  return `${id}|${lat.toFixed(1)}|${lon.toFixed(1)}|B${Math.round(bortle)}|${equipmentMode}|${year}`;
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
 * Compute 52x48 annual visibility grid:
 *   0 = daytime (sunAlt >= -6°) OR object below horizon (alt <= 0°)
 *   1 = night/twilight & object above horizon, but fainter than dark-sky limit
 *   2 = visible WITHOUT Light Pollution (passes dark-sky + daylight limit)
 *   3 = visible WITH current Bortle Light Pollution (also counted inside "No LP")
 */
export async function computeAnnualVisibilityGrid(
  obj,
  {
    lat = 0,
    lon = 0,
    bortle = 4,
    equipmentMode = "naked_eye",
    year = new Date().getUTCFullYear(),
    onProgress = null,
    yieldBetweenChunks = true
  } = {}
) {
  const grid = new Uint8Array(WEEKS * SLOTS);
  const solarOffsetHours = lon / 15; // local solar time = UTC + lon/15
  const jan1Ms = Date.UTC(year, 0, 1, 0, 0, 0);
  const isMoving = obj.kind === "planet" || obj.kind === "sun" || obj.kind === "moon";
  const objMag = Number.isFinite(obj.mag) ? obj.mag : obj.kind === "constellation" ? 2.5 : 8.5;

  for (let w = 0; w < WEEKS; w++) {
    const baseDayMs = jan1Ms + (w * 7 + 3) * 86400000;
    const midDate = new Date(baseDayMs + (12 - solarOffsetHours) * 3600000);
    const bodyAtWeek = isMoving ? getSolarBodyPositionAt(obj, midDate) : obj;
    const ra = bodyAtWeek.ra;
    const dec = bodyAtWeek.dec;
    const mag = Number.isFinite(bodyAtWeek.mag) ? bodyAtWeek.mag : objMag;

    for (let s = 0; s < SLOTS; s++) {
      // slot 0 = 12:00 local solar time; slot 24 = 00:00 next night; slot 47 = 11:30 next day
      const localHour = 12 + s * 0.5;
      const utcMs = baseDayMs + (localHour - solarOffsetHours) * 3600000;
      const dt = new Date(utcMs);

      const sun = sunPosition(dt);
      const sunH = equatorialToHorizontal(sun.ra, sun.dec, lat, lon, dt, false);
      const objH = equatorialToHorizontal(ra, dec, lat, lon, dt, false);

      let cell = 0;
      if (objH.alt > 0 && (obj.kind === "sun" || sunH.alt < -6)) {
        const limNoLp = effectiveLimitingMag({
          bortle: 1,
          sunAlt: sunH.alt,
          moonAlt: -30,
          equipmentMode,
          useLightPollution: false,
          useDaylight: true,
          useWeather: false
        });
        const limWithLp = effectiveLimitingMag({
          bortle,
          sunAlt: sunH.alt,
          moonAlt: -30,
          equipmentMode,
          useLightPollution: true,
          useDaylight: true,
          useWeather: false
        });

        const margin = obj.kind === "planet" ? 0.4 : obj.kind === "dso" ? 0.3 : 0.0;
        if (obj.kind === "sun" || obj.kind === "moon") {
          cell = sunH.alt < -6 || obj.kind === "sun" || obj.kind === "moon" ? 3 : 0;
        } else if (obj.kind === "constellation") {
          cell = limWithLp.daylightFactor < 0.72 ? 3 : limNoLp.daylightFactor < 0.72 ? 2 : 1;
        } else if (mag <= limWithLp.nelm + margin) {
          cell = 3;
        } else if (mag <= limNoLp.nelm + margin) {
          cell = 2;
        } else {
          cell = 1;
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
    weeks: WEEKS,
    slots: SLOTS,
    year,
    bortle,
    equipmentMode,
    data: Array.from(grid).join("")
  };
}

export async function getOrComputeVisibilityChart(
  obj,
  opts,
  { readKinFile = null, writeKinFile = null, isEmbedded = false, onStatus = null } = {}
) {
  const key = chartCacheKey(obj, opts);

  if (memCache.has(key)) {
    return { ...memCache.get(key), fromCache: true };
  }

  let persisted = null;
  if (isEmbedded && readKinFile) {
    if (onStatus) onStatus("loading", "Loading cached chart...");
    persisted = await readKinFile(VIS_CACHE_PATH);
    if (persisted && persisted.entries && persisted.entries[key]) {
      const hit = persisted.entries[key];
      memCache.set(key, hit);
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
  memCache.set(key, entry);

  if (isEmbedded && writeKinFile) {
    const entries = persisted?.entries && typeof persisted.entries === "object" ? { ...persisted.entries } : {};
    entries[key] = entry;
    // Prune oldest beyond MAX_CACHE_ENTRIES
    const keys = Object.keys(entries);
    if (keys.length > MAX_CACHE_ENTRIES) {
      keys.sort((a, b) => (entries[a].updatedAtMs || 0) - (entries[b].updatedAtMs || 0));
      while (keys.length > MAX_CACHE_ENTRIES) {
        delete entries[keys.shift()];
      }
    }
    writeKinFile(VIS_CACHE_PATH, { version: 1, entries });
  }

  if (onStatus) onStatus("ready", "");
  return { ...entry, fromCache: false };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function renderVisibilityChart(canvas, chartData, { currentDate = new Date(), nightVision = false } = {}) {
  if (!canvas || !chartData || !chartData.data) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const padL = 34;
  const padR = 8;
  const padT = 8;
  const padB = 20;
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
        ctx.fillStyle = nightVision ? "rgba(120, 30, 30, 0.25)" : "rgba(30, 41, 59, 0.45)";
      } else if (code === 2) {
        // Visible only WITHOUT light pollution
        ctx.fillStyle = nightVision ? "rgba(255, 110, 60, 0.45)" : "rgba(250, 204, 21, 0.55)";
      } else {
        // Visible WITH light pollution (also visible without LP)
        ctx.fillStyle = nightVision ? "rgba(255, 68, 51, 0.85)" : "rgba(56, 189, 248, 0.85)";
      }
      ctx.fillRect(
        padL + wk * cellW,
        padT + s * cellH,
        Math.ceil(cellW),
        Math.ceil(cellH)
      );
    }
  }

  // Horizontal midnight hairline (slot 24)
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
