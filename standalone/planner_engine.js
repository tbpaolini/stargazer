/** @file Standalone Visibility Planner helpers: iterative multi-window scan, browser weather slot adapter, and RFC 5545 .ics calendar export */
import { buildUnifiedEvents } from "../screen/events_engine.js";
import { parseUntilMs } from "../screen/shared_utils.js";
import { resolveReminderLocation, computeNextWindow, SCAN_DAYS_BY_TRIGGER } from "./visibility_engine.js";

const NEAR_NOW_MS = 90 * 60 * 1000;
const RECENT_PAST_DAYS = 7;
const FORECAST_MAX_MS = 16 * 86400 * 1000;

function parseHourlyTimeMs(t) {
  if (typeof t === "number" && Number.isFinite(t)) return t * 1000;
  if (typeof t === "string") {
    if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(t)) return Date.parse(t);
    return Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t) ? `${t}:00Z` : `${t}Z`);
  }
  return NaN;
}

/**
 * Check whether an Open-Meteo weather payload's coordinates are close enough to a target location to be valid.
 * @param {object|null} payload Cached or live Open-Meteo payload
 * @param {{lat:number,lon:number}|null} location Target observer location
 * @param {number} [maxDeg=0.35] Maximum allowed coordinate delta in degrees
 * @returns {boolean} True when coordinates match or payload omits coordinates (legacy test fixtures)
 */
function isWeatherMatchingLocation(payload, location, maxDeg = 0.35) {
  if (!payload || !location) return false;
  if (payload.lat === undefined || payload.lon === undefined || payload.lat === null || payload.lon === null) {
    return true;
  }
  const payloadLat = Number(payload.lat);
  const payloadLon = Number(payload.lon);
  if (!Number.isFinite(payloadLat) || !Number.isFinite(payloadLon)) return false;
  const latDelta = Math.abs(payloadLat - location.lat);
  const rawLonDelta = Math.abs(payloadLon - location.lon);
  const lonDelta = Math.min(rawLonDelta, 360 - rawLonDelta);
  return latDelta <= maxDeg && lonDelta <= maxDeg;
}

/** Pure Open-Meteo weather slot selector for browser Visibility Planner scans. */
export function selectWeatherSlot(payload, targetDate = new Date(), nowMs = Date.now()) {
  if (!payload || !(targetDate instanceof Date) || Number.isNaN(targetDate.getTime())) return null;
  const targetMs = targetDate.getTime();
  const deltaMs = targetMs - nowMs;
  if (deltaMs < -RECENT_PAST_DAYS * 86400 * 1000 || deltaMs > FORECAST_MAX_MS) return null;
  const times = payload.hourly?.time;
  if (Array.isArray(times) && times.length) {
    let i0 = -1, t0 = -Infinity, i1 = -1, t1 = Infinity;
    for (let i = 0; i < times.length; i++) {
      const tMs = parseHourlyTimeMs(times[i]);
      if (Number.isNaN(tMs)) continue;
      if (tMs <= targetMs && tMs > t0) { t0 = tMs; i0 = i; }
      if (tMs >= targetMs && tMs < t1) { t1 = tMs; i1 = i; }
    }
    const has0 = i0 >= 0 && targetMs - t0 <= 3 * 3600 * 1000;
    const has1 = i1 >= 0 && t1 - targetMs <= 3 * 3600 * 1000;
    if (has0 || has1) {
      const clouds = payload.hourly?.cloud_cover;
      const v0 = Number(clouds?.[has0 ? i0 : i1] ?? 0) || 0;
      const v1 = has0 && has1 && i0 !== i1 ? (Number(clouds?.[i1] ?? v0) || 0) : v0;
      const fraction = has0 && has1 && t1 > t0 ? (targetMs - t0) / (t1 - t0) : 0;
      return { cloudCoverPct: Math.round(v0 + (v1 - v0) * fraction), isForecast: deltaMs > 0, isHistorical: deltaMs < 0 };
    }
  }
  if (Math.abs(deltaMs) <= NEAR_NOW_MS && Number.isFinite(Number(payload.cloudCoverPct))) {
    return { cloudCoverPct: Number(payload.cloudCoverPct) || 0, isForecast: false, isHistorical: false };
  }
  return null;
}

/** Iteratively find up to `maxWindows` distinct upcoming visibility windows within `scanDays`. */
export function findUpcomingWindows(
  query,
  { maxWindows = 5, scanDays = null, nowMs = Date.now(), settings = {}, cats = null, dynamicEvents = null, weatherPayload = null, selectWeatherFn = selectWeatherSlot, searchObjectsFn = undefined } = {}
) {
  const loc = resolveReminderLocation(query, settings);
  const effScanDays = Number.isFinite(scanDays) && scanDays > 0
    ? Math.max(1, Math.min(365, Math.round(scanDays)))
    : (SCAN_DAYS_BY_TRIGGER[query?.triggerType] || 90);
  if (!loc) return { location: null, windows: [], scanDays: effScanDays };
  const effectiveWeatherPayload = isWeatherMatchingLocation(weatherPayload, loc) ? weatherPayload : null;
  const limit = Math.max(1, Math.min(10, Math.round(Number(maxWindows) || 5)));
  let cursorMs = Math.max(nowMs + 60000, Number(query?.searchAfterMs || 0));
  const horizonEndMs = cursorMs + effScanDays * 86400000;
  const isEventTrigger = query?.triggerType === "event_before" || query?.triggerType === "event_best_vis";
  const unifiedCache = isEventTrigger
    ? buildUnifiedEvents(new Date(cursorMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, startDate: new Date(cursorMs - 48 * 3600000), days: effScanDays + 2 })
    : null;
  const untilMs = query?.untilIso ? parseUntilMs(query.untilIso) : NaN;
  const windows = [];
  for (let i = 0; i < limit && cursorMs < horizonEndMs; i++) {
    const remainingDays = Math.max(1, Math.ceil((horizonEndMs - cursorMs) / 86400000));
    const win = computeNextWindow(
      { ...query, searchAfterMs: cursorMs },
      { startMs: cursorMs, nowMs, settings, cats, dynamicEvents, weatherPayload: effectiveWeatherPayload, unifiedCache, scanDays: remainingDays, selectWeatherFn, ...(searchObjectsFn ? { searchObjectsFn } : {}) }
    );
    if (!win || win.eventStartMs > horizonEndMs) break;
    if (Number.isFinite(untilMs) && win.eventStartMs > untilMs) break;
    const isEventBefore = query?.triggerType === "event_before";
    windows.push({
      startMs: isEventBefore ? (win.notifyAtMs ?? win.windowStartMs ?? win.eventStartMs) : (win.windowStartMs ?? win.eventStartMs),
      peakMs: isEventBefore ? win.eventStartMs : (win.peakMs ?? win.eventStartMs),
      endMs: win.eventEndMs ?? (win.eventStartMs + 3600000),
      durationHours: win.durationHours,
      detail: win.detail,
      weatherUncertain: Boolean(win.weatherUncertain),
      cloudPct: win.cloudPct ?? null,
      matchedTargets: win.matchedTargets || [],
      location: win.location || loc
    });
    cursorMs = Math.max((win.eventEndMs || win.eventStartMs) + 3600000, win.eventStartMs + 6 * 3600000);
  }
  return { location: loc, windows, scanDays: effScanDays };
}

function icsEscape(str) {
  return String(str ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function formatIcsUtc(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function foldIcsLine(line) {
  const max = 73;
  if (line.length <= max) return line;
  const parts = [];
  let i = 0;
  while (i < line.length) {
    parts.push((i === 0 ? "" : " ") + line.slice(i, i + (i === 0 ? max : max - 1)));
    i += (i === 0 ? max : max - 1);
  }
  return parts.join("\r\n");
}

/** Generate a standards-compliant RFC 5545 `.ics` calendar file for one visibility window. */
export function buildWindowIcs({ title = "Stargazer Observing Window", window: win, location = null, summaryNote = "" } = {}) {
  const loc = location || win?.location || { name: "Observing Site", lat: 0, lon: 0 };
  const startMs = Number(win?.startMs ?? win?.eventStartMs ?? Date.now());
  const rawEndMs = Number(win?.endMs ?? win?.eventEndMs ?? (startMs + 3600000));
  const endMs = rawEndMs > startMs ? rawEndMs : startMs + 3600000;
  const stamp = formatIcsUtc(Date.now());
  const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 24) || "window";
  const uid = `sg-${slug}-${Math.floor(startMs / 1000)}@stargazer.local`;
  const descLines = [win?.detail || "Predicted Stargazer observing window."];
  if (win?.cloudPct !== null && win?.cloudPct !== undefined) descLines.push(`Forecast cloud cover: ${win.cloudPct}%`);
  else if (win?.weatherUncertain) descLines.push("Weather forecast unavailable (clear-sky model used).");
  if (summaryNote) descLines.push(summaryNote);
  const rawLines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Stargazer//Visibility Planner//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${formatIcsUtc(startMs)}`,
    `DTEND:${formatIcsUtc(endMs)}`,
    `SUMMARY:${icsEscape(title)}`,
    `LOCATION:${icsEscape(loc.name || "")}`,
    ...(Number.isFinite(loc.lat) && Number.isFinite(loc.lon) ? [`GEO:${Number(loc.lat).toFixed(4)};${Number(loc.lon).toFixed(4)}`] : []),
    `DESCRIPTION:${icsEscape(descLines.join("\n"))}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${icsEscape(`${title} starts in 30 minutes`)}`,
    "TRIGGER:-PT30M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR"
  ];
  return rawLines.map(foldIcsLine).join("\r\n") + "\r\n";
}
