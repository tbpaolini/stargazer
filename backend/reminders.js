/**
 * @file Backend Kin reminders scheduler: location resolution, multi-object window evaluation, overcast deferral, and 30-day expired cleanup.
 */
import { filesGetJson, filesGetJsonSafe, filesPut, enqueueWrite, kinTell, debugLog } from "./kin_cli.js";
import { loadAllCatalogs, searchCelestialObjects } from "./catalog_loader.js";
import { getCachedEvents } from "./events_updater.js";
import { fetchAndCacheWeather, selectWeatherFromPayload } from "./weather.js";
import {
  equatorialToHorizontal,
  sunPosition,
  moonPosition,
  planetPositions,
  cometPosition,
  effectiveLimitingMag,
  findLocalSolarEclipse,
  findLocalLunarEclipse
} from "../screen/astro.js";
import {
  buildUnifiedEvents,
  evaluateEventForLocation,
  evaluateEventVisibility,
  resolveEventPosition,
  searchEvents,
  resolveIanaOffsetMinutes,
  formatDateTimeInTz,
  formatUtcOffset
} from "../screen/events_engine.js";
import { isInSkyRegion, normalizeReminderTargets } from "../screen/reminder_feasibility.js";

export { isInSkyRegion, normalizeReminderTargets };

export const REMINDERS_PATH = "state/kin_reminders.json";
export const MAX_TTL_HOURS = 168;
export const MIN_TTL_HOURS = 0.5;
export const OVERCAST_CLOUD_PCT = 80;
export const MAX_REMINDERS = 100;
export const EXPIRED_RETENTION_MS = 30 * 86400000;
export const SCAN_DAYS_BY_TRIGGER = {
  object_best_vis: 45,
  visible_count: 14,
  event_before: 180,
  event_best_vis: 180
};
const VALID_EQUIP_MODES = new Set(["naked_eye", "amateur", "long_exposure"]);

/* -------------------------------------------------------------------------- */
/* Persistence, Location Resolution, & Lifecycle Cleanup                      */
/* -------------------------------------------------------------------------- */

/**
 * Load stored Kin reminders from `state/kin_reminders.json`.
 * @returns {Promise<{version: number, updatedAtMs?: number, reminders: Array<object>}>} Reminder store object.
 */
export async function loadReminders() {
  const rd = await filesGetJsonSafe(REMINDERS_PATH);
  if (!rd.ok) {
    throw new Error(`Failed to read ${REMINDERS_PATH}: ${rd.stderr || rd.code}`);
  }
  const store = rd.data;
  return store && Array.isArray(store.reminders) ? store : { version: 1, reminders: [] };
}

/**
 * Persist reminders up to MAX_REMINDERS into `state/kin_reminders.json`.
 * @param {object} store Reminder container object `{ reminders: [...] }`.
 * @returns {Promise<void>}
 */
export async function saveReminders(store) {
  const list = Array.isArray(store?.reminders) ? store.reminders.slice(0, MAX_REMINDERS) : [];
  await filesPut(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: list });
}

function parseUntilMs(untilIso) {
  if (!untilIso || typeof untilIso !== "string") return NaN;
  const s = untilIso.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T23:59:59.999Z`) : Date.parse(s);
}

/**
 * Determine whether a reminder is in an expired/completed lifecycle state.
 * @param {object} reminder Reminder record.
 * @param {number} [nowMs] Reference epoch ms.
 * @returns {boolean} True when expired or completed.
 */
export function isReminderExpired(reminder, nowMs = Date.now()) {
  if (!reminder) return false;
  if (reminder.status === "expired") return true;
  if (reminder.recurrence === "once" && Number(reminder.firedCount || 0) >= 1 && !reminder.enabled) return true;
  if (reminder.recurrence === "count" && reminder.remainingCount != null && Number(reminder.remainingCount) <= 0 && !reminder.enabled) return true;
  if (reminder.recurrence === "until_date" && reminder.untilIso) {
    const uMs = parseUntilMs(reminder.untilIso);
    if (Number.isFinite(uMs) && nowMs > uMs) return true;
  }
  return false;
}

/**
 * Remove reminders whose expiration timestamp is at least 30 days old.
 * @param {Array<object>} reminders Reminder list.
 * @param {number} [nowMs] Current epoch ms.
 * @returns {{kept: Array<object>, removedCount: number}} Pruned reminders and deletion count.
 */
export function pruneExpiredReminders(reminders = [], nowMs = Date.now()) {
  const kept = [];
  let removedCount = 0;
  for (const r of reminders) {
    if (!r) continue;
    const expMs = Number(r.expiredAtMs);
    if (isReminderExpired(r, nowMs) && Number.isFinite(expMs) && nowMs - expMs >= EXPIRED_RETENTION_MS) {
      removedCount++;
    } else {
      kept.push(r);
    }
  }
  return { kept, removedCount };
}

/**
 * Resolve the geographic location, timezone, Bortle class, and optics mode for a reminder.
 * `"default"` dynamically follows `settings.defaultLocation` (with fallback snapshot).
 * @param {object} reminder Reminder object.
 * @param {object} [settings] Active Stargazer `state/settings.json`.
 * @returns {{name: string, lat: number, lon: number, tz: string|null, bortle: number, equipmentMode: string}|null} Resolved location or null if invalid.
 */
export function resolveReminderLocation(reminder, settings = {}) {
  const spec = reminder?.locationSpec;
  let raw = null;
  if (spec && typeof spec === "object") {
    if (spec.mode === "default" && settings?.defaultLocation?.lat != null && settings?.defaultLocation?.lon != null) {
      raw = {
        ...settings.defaultLocation,
        bortle: settings.defaultLocation.lightSettings?.bortle ?? settings.defaultLocation.bortle,
        equipmentMode: settings.equipmentMode
      };
    } else if (spec.snapshot?.lat != null && spec.snapshot?.lon != null) {
      raw = spec.snapshot;
    }
  }
  if (!raw) {
    raw = reminder?.location?.lat != null ? reminder.location : settings?.location || { name: "Default", lat: 40.71, lon: -74.01 };
  }
  const rawLat = Number(raw.lat), rawLon = Number(raw.lon);
  if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) return null;
  const lat = Math.max(-90, Math.min(90, rawLat));
  const normLon = (((rawLon + 180) % 360) + 360) % 360 - 180;
  const lon = normLon === -180 ? 180 : normLon;
  const bortle = Number.isFinite(Number(raw.bortle)) ? Math.max(1, Math.min(9, Math.round(Number(raw.bortle)))) : (Number.isFinite(Number(reminder?.bortle)) ? Math.max(1, Math.min(9, Math.round(Number(reminder.bortle)))) : (Number.isFinite(Number(settings?.bortle)) ? Math.max(1, Math.min(9, Math.round(Number(settings.bortle)))) : 5));
  const explicitEquip = VALID_EQUIP_MODES.has(reminder?.equipmentMode) ? reminder.equipmentMode : null;
  const rawEquip = VALID_EQUIP_MODES.has(raw?.equipmentMode) ? raw.equipmentMode : null;
  const cfgEquip = VALID_EQUIP_MODES.has(settings?.equipmentMode) ? settings.equipmentMode : "naked_eye";
  return {
    name: String(raw.name || "Active Location"),
    lat,
    lon,
    tz: raw.tz || null,
    bortle,
    equipmentMode: explicitEquip || rawEquip || cfgEquip
  };
}

/**
 * Format a descriptive "no window" status message including the trigger-specific scan range or `untilIso` bound.
 * @param {object} reminder Reminder record.
 * @param {number} [startMs] Scan start epoch ms.
 * @returns {string} User-facing status text.
 */
export function formatNoWindowStatus(reminder, startMs = Date.now()) {
  const scanDays = SCAN_DAYS_BY_TRIGGER[reminder?.triggerType] || 180;
  if (reminder?.recurrence === "until_date" && reminder.untilIso) {
    const untilMs = parseUntilMs(reminder.untilIso);
    if (Number.isFinite(untilMs) && untilMs < startMs + scanDays * 86400000) {
      return `No window before ${String(reminder.untilIso).trim().slice(0, 10)}`;
    }
  }
  return `No window in next ${scanDays} days`;
}

function buildNoWindowPatch(reminder, startMs, prefix = "") {
  const msg = formatNoWindowStatus(reminder, startMs);
  return {
    nextWakeIso: null,
    nextEventIso: null,
    nextEventEndIso: null,
    detail: null,
    lastStatus: prefix ? `${prefix}; ${msg}` : msg
  };
}

/* -------------------------------------------------------------------------- */
/* Astronomical Window Computation                                            */
/* -------------------------------------------------------------------------- */

function resolveObjEqAt(target, dt) {
  if (!target) return null;
  const lowName = String(target.name || target.query || "").trim().toLowerCase();
  if (target.kind === "sun" || lowName === "sun") return { ...sunPosition(dt), mag: -26.7, kind: "sun" };
  if (target.kind === "moon" || lowName === "moon") return { ...moonPosition(dt), mag: -12.0, kind: "moon" };
  if (target.kind === "planet") {
    const p = planetPositions(dt).find((x) => x.name.toLowerCase() === lowName);
    if (p) return { ...p, kind: "planet" };
  }
  if (target.eventType === "comet" && target.orbit) {
    const p = cometPosition(target.orbit, dt);
    if (p) return { ...p, mag: Number.isFinite(target.mag) ? target.mag : p.mag, kind: "event", eventType: "comet" };
  }
  if (target.kind === "event") {
    const p = resolveEventPosition(target, dt);
    if (p) return { ra: p.ra, dec: p.dec, mag: p.mag ?? target.mag ?? 1.5, kind: "event" };
  }
  if (Number.isFinite(target.ra) && Number.isFinite(target.dec)) {
    return { ra: target.ra, dec: target.dec, mag: target.mag ?? 4.0, kind: target.kind || "star" };
  }
  return null;
}

function getLimForDate(dt, loc, bortle, useLight, weatherPayload, nowMs, settings = null) {
  const sunPos = sunPosition(dt), sunH = equatorialToHorizontal(sunPos.ra, sunPos.dec, loc.lat, loc.lon, dt);
  const moonPos = moonPosition(dt), moonH = equatorialToHorizontal(moonPos.ra, moonPos.dec, loc.lat, loc.lon, dt);
  const slot = useLight && weatherPayload ? selectWeatherFromPayload(weatherPayload, dt, nowMs) : null;
  const cloudPct = slot ? slot.cloudCoverPct : 0;
  const eqMode = loc.equipmentMode || settings?.equipmentMode || "naked_eye";
  const lim = effectiveLimitingMag({
    bortle,
    sunAlt: sunH.alt,
    moonAlt: moonH.alt,
    moonIllum: moonPos.illumination,
    cloudCoverPct: cloudPct,
    equipmentMode: eqMode,
    useLightPollution: Boolean(useLight),
    useDaylight: Boolean(useLight),
    useWeather: Boolean(useLight && slot)
  });
  return { lim, sunAlt: sunH.alt, slot, cloudPct, weatherUncertain: Boolean(useLight && !slot) };
}

function computeTargetWindow(reminder, loc, bortle, startMs, nowMs, cats, weatherPayload, settings) {
  const rawTargets = normalizeReminderTargets(reminder);
  const resolvedTargets = [];
  for (const rt of rawTargets) {
    let target = Number.isFinite(rt.ra) && Number.isFinite(rt.dec)
      ? { kind: rt.kind || "star", name: rt.name || rt.query, ra: rt.ra, dec: rt.dec, mag: rt.mag ?? 3.5, eventType: rt.eventType, orbit: rt.orbit }
      : null;
    if (!target && rt.query && cats) {
      target = searchCelestialObjects(rt.query, cats, new Date(startMs), 1, { lat: loc.lat, lon: loc.lon })[0] || null;
    }
    if (target) resolvedTargets.push(target);
  }
  if (!resolvedTargets.length) return null;

  const mode = reminder.matchMode || "all";
  const needed = mode === "any" ? 1 : mode === "at_least" ? Math.max(1, Math.min(resolvedTargets.length, Math.round(Number(reminder.matchMinCount) || 1))) : resolvedTargets.length;
  const stepMs = 30 * 60000;

  const passesAt = (tMs) => {
    const dt = new Date(tMs);
    const env = getLimForDate(dt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings);
    if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) return null;
    const matched = [];
    for (const target of resolvedTargets) {
      const lowName = String(target.name || "").trim().toLowerCase();
      const isDayObj = target.kind === "sun" || target.kind === "moon" || lowName === "venus";
      if (!isDayObj && env.sunAlt > -6) continue;
      const pos = resolveObjEqAt(target, dt);
      if (!pos) continue;
      const h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt);
      if (!isInSkyRegion(h.az, h.alt, reminder.skyRegion)) continue;
      if (reminder.useLightSettings && Number.isFinite(pos.mag) && pos.mag > env.lim.nelm + 0.2) continue;
      matched.push({ target, h, isDayObj });
    }
    if (matched.length < needed) return null;
    const minAlt = matched.reduce((m, x) => Math.min(m, x.h.alt), 90);
    const avgAlt = matched.reduce((s, x) => s + x.h.alt, 0) / matched.length;
    const allDay = matched.every((x) => x.isDayObj);
    const score = matched.length * 100 + minAlt * 0.6 + avgAlt * 0.4 - (allDay ? 0 : Math.max(0, 18 + env.sunAlt) * 0.6) - env.cloudPct * 0.2;
    return { matched, minAlt, env, score };
  };

  let best = null;
  for (let tMs = startMs; tMs <= startMs + 45 * 86400000; tMs += stepMs) {
    if (best && tMs - best.tMs > 10 * 3600000 && best.minAlt >= 15) break;
    const ok = passesAt(tMs);
    if (!ok) continue;
    if (!best || ok.score > best.score) {
      best = { tMs, score: ok.score, minAlt: ok.minAlt, matched: ok.matched, weatherUncertain: ok.env.weatherUncertain };
    }
  }
  if (!best) return null;

  let wStart = best.tMs, wEnd = best.tMs;
  for (let t = best.tMs - stepMs; t >= startMs && best.tMs - t <= 12 * 3600000; t -= stepMs) {
    if (!passesAt(t)) break;
    wStart = t;
  }
  let continuousAllDay = true;
  for (let t = best.tMs + stepMs; t <= best.tMs + 24 * 3600000; t += stepMs) {
    if (!passesAt(t)) { continuousAllDay = false; break; }
    wEnd = t;
  }

  const eventEndMs = continuousAllDay
    ? best.tMs + 23 * 3600000
    : Math.max(best.tMs + 3600000, wEnd);

  const detail = resolvedTargets.length === 1
    ? `${best.matched[0].target.name || reminder.targetQuery} peaks at ${best.matched[0].h.alt.toFixed(0)}° ${best.matched[0].h.compass}`
    : `${best.matched.map((m) => m.target.name).slice(0, 3).join(", ")}${best.matched.length > 3 ? "…" : ""} (${best.matched.length}/${resolvedTargets.length} visible, min ${best.minAlt.toFixed(0)}°)`;

  return {
    eventStartMs: best.tMs,
    eventEndMs,
    durationHours: Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (continuousAllDay ? 24 : (wEnd - wStart) / 3600000) || 2)),
    detail,
    weatherUncertain: best.weatherUncertain
  };
}

function computeVisibleCountWindow(reminder, loc, bortle, startMs, nowMs, cats, dynamicEvents, weatherPayload, settings) {
  const minCount = Math.max(1, Math.min(50, Math.round(Number(reminder.minCount) || 3))), category = reminder.category || "any", stepMs = 60 * 60000;
  const eventsPool = (category === "events" || category === "any") ? buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, days: 20 }) : [];

  const evaluateAt = (tMs) => {
    const dt = new Date(tMs), env = getLimForDate(dt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings);
    if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) return null;
    if (category !== "events" && env.sunAlt > -6) return null;
    let count = 0;
    const limitMag = reminder.useLightSettings ? env.lim.nelm : 6.2;
    if (category === "planets" || category === "any") {
      for (const p of planetPositions(dt)) {
        if (p.mag <= limitMag) {
          const h = equatorialToHorizontal(p.ra, p.dec, loc.lat, loc.lon, dt);
          if (isInSkyRegion(h.az, h.alt, reminder.skyRegion)) count++;
        }
      }
    }
    if (category === "dsos" || category === "any") {
      for (const d of cats?.dsos || []) {
        if ((d.mag ?? 9.5) <= limitMag) {
          const h = equatorialToHorizontal(d.ra, d.dec, loc.lat, loc.lon, dt);
          if (isInSkyRegion(h.az, h.alt, reminder.skyRegion)) count++;
        }
      }
    }
    if (category === "events" || category === "any") {
      for (const ev of eventsPool) {
        if (category === "any" && ev.eventType === "planet_highlight") continue;
        const evVis = evaluateEventVisibility(ev, dt, { lat: loc.lat, lon: loc.lon, lim: env.lim, horizonOn: true, weatherOn: Boolean(reminder.useLightSettings && env.slot), cloudCoverPct: env.cloudPct });
        if (!evVis.visible || !evVis.pos) continue;
        if (isInSkyRegion(evVis.az, evVis.alt, reminder.skyRegion)) count++;
      }
    }
    return { count, env };
  };

  for (let tMs = startMs; tMs <= startMs + 14 * 86400000; tMs += stepMs) {
    const first = evaluateAt(tMs);
    if (!first || first.count < minCount) continue;
    // Scan forward hour-by-hour while the visible-count condition remains satisfied (cap 24h)
    let wEnd = tMs;
    let continuousAllDay = true;
    for (let t = tMs + stepMs; t <= tMs + 24 * 3600000; t += stepMs) {
      const next = evaluateAt(t);
      if (!next || next.count < minCount) { continuousAllDay = false; break; }
      wEnd = t;
    }
    const eventEndMs = continuousAllDay ? tMs + 23 * 3600000 : Math.max(tMs + 3600000, wEnd + stepMs);
    const durationHours = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (eventEndMs - tMs) / 3600000));
    return {
      eventStartMs: tMs,
      eventEndMs,
      durationHours,
      detail: `${first.count} visible ${category === "any" ? "objects/events" : category} match criteria`,
      weatherUncertain: first.env.weatherUncertain
    };
  }
  return null;
}

function computeEventWindow(reminder, loc, bortle, startMs, nowMs, dynamicEvents, weatherPayload, settings, unifiedCache = null) {
  const all = unifiedCache || buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, startDate: new Date(startMs - 48 * 3600000), days: 182 });
  const q = String(reminder.eventQuery || "").trim(), matches = q ? searchEvents(all, q, { limit: 25 }) : all;
  const maxHorizonMs = startMs + 180 * 86400000;
  for (const ev of matches) {
    if (reminder.eventTypeFilter && reminder.eventTypeFilter !== "any" && ev.eventType !== reminder.eventTypeFilter) continue;
    const baseMs = ev.date ? ev.date.getTime() : startMs + 3600000;
    if (baseMs > maxHorizonMs) continue;
    let durationHours = Math.min(MAX_TTL_HOURS, Math.max(MIN_TTL_HOURS, Number(ev.windowHours || 3)));
    let actualEventMs = baseMs;
    if (ev.eventType === "solar_eclipse") {
      const ec = findLocalSolarEclipse(ev.date || new Date(baseMs), loc.lat, loc.lon);
      if (ec.visibleLocally) actualEventMs = ec.localPeakDate.getTime();
      durationHours = 2.5;
    } else if (ev.eventType === "lunar_eclipse") {
      const le = findLocalLunarEclipse(ev.date || new Date(baseMs), loc.lat, loc.lon);
      if (le.visibleLocally) actualEventMs = le.localPeakDate.getTime();
      durationHours = 4;
    }
    const evEndMs = actualEventMs + durationHours * 3600000;
    if (evEndMs <= startMs) continue;
    const isOngoing = actualEventMs < startMs;
    if (isOngoing && Number(reminder.searchAfterMs || 0) > actualEventMs) continue;

    const baseEnv = getLimForDate(new Date(isOngoing ? startMs : baseMs), loc, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings);
    const vis = evaluateEventForLocation(ev, { lat: loc.lat, lon: loc.lon, lim: baseEnv.lim, horizonOn: true });
    if (!vis.visible) continue;

    let notifyAtMs = actualEventMs;
    let eventStartMs = actualEventMs;
    let remDuration = durationHours;
    if (isOngoing) {
      notifyAtMs = startMs;
      eventStartMs = startMs;
      remDuration = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (evEndMs - startMs) / 3600000));
    } else if (reminder.triggerType === "event_before") {
      const leadMs = Math.max(5, Number(reminder.leadMinutes) || 30) * 60000;
      notifyAtMs = Math.max(startMs, actualEventMs - leadMs);
      remDuration = Math.min(MAX_TTL_HOURS, Math.max(1, durationHours + leadMs / 3600000));
    }

    const checkDt = new Date(eventStartMs), pos = resolveEventPosition(ev, checkDt);
    if (pos) {
      const h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, checkDt);
      if (!isInSkyRegion(h.az, h.alt, reminder.skyRegion)) continue;
    }
    const env = getLimForDate(checkDt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings);
    if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) continue;
    return { eventStartMs, notifyAtMs, eventEndMs: evEndMs, durationHours: remDuration, detail: `${ev.name} (${vis.compass || "visible"})`, weatherUncertain: env.weatherUncertain };
  }
  return null;
}

/**
 * Compute the next observing window and `--next` wake time for one reminder.
 * @param {object} reminder Reminder record.
 * @param {object} [opts] Evaluation dependencies & reference timestamp.
 * @returns {{nextEventIso: string, nextEventEndIso: string, nextWakeIso: string, ttlHours: number, detail: string, weatherUncertain: boolean}|null} Schedule window or null.
 */
export function computeNextReminderWindow(reminder, { nowMs = Date.now(), settings = {}, cats = null, dynamicEvents = null, weatherPayload = null, unifiedCache = null } = {}) {
  const loc = resolveReminderLocation(reminder, settings);
  if (!loc) return null;
  const bortle = Number.isFinite(Number(reminder.bortle)) ? Number(reminder.bortle) : loc.bortle;
  const startMs = Math.max(nowMs + 60000, Number(reminder.searchAfterMs || 0));
  const res = reminder.triggerType === "object_best_vis"
    ? computeTargetWindow(reminder, loc, bortle, startMs, nowMs, cats, weatherPayload, settings)
    : reminder.triggerType === "visible_count"
    ? computeVisibleCountWindow(reminder, loc, bortle, startMs, nowMs, cats, dynamicEvents, weatherPayload, settings)
    : computeEventWindow(reminder, loc, bortle, startMs, nowMs, dynamicEvents, weatherPayload, settings, unifiedCache);
  if (!res) return null;
  if (reminder.recurrence === "until_date" && reminder.untilIso) {
    const untilMs = parseUntilMs(reminder.untilIso);
    if (Number.isFinite(untilMs) && res.eventStartMs > untilMs) return null;
  }
  const delivery = reminder.delivery || "soon", leadMs = delivery === "soon" ? 40 * 60000 : delivery === "now" ? 2 * 60000 : 60 * 60000;
  const wakeBaseMs = res.notifyAtMs ?? res.eventStartMs;
  const wakeMs = Math.max(nowMs + 60000, wakeBaseMs - leadMs);
  let ttlHours = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, Number(res.durationHours || 2)));
  if (delivery === "soon" && ttlHours < 2) ttlHours = 2;
  return {
    nextEventIso: new Date(res.eventStartMs).toISOString(),
    nextEventEndIso: new Date(res.eventEndMs).toISOString(),
    nextWakeIso: new Date(wakeMs).toISOString(),
    ttlHours: Number(ttlHours.toFixed(2)),
    detail: res.detail,
    weatherUncertain: Boolean(res.weatherUncertain)
  };
}

/**
 * Find the earliest pending `nextWakeIso` across all enabled reminders.
 * @param {Array<object>} reminders Reminder list.
 * @param {number} [nowMs] Current epoch ms.
 * @returns {string|null} Earliest ISO timestamp or null.
 */
export function getEarliestNextWakeIso(reminders = [], nowMs = Date.now()) {
  let minMs = Infinity;
  for (const r of reminders) {
    if (!r || !r.enabled || !r.nextWakeIso) continue;
    const ms = Date.parse(r.nextWakeIso);
    if (Number.isFinite(ms) && ms < minMs) minMs = ms;
  }
  return Number.isFinite(minMs) ? new Date(Math.max(nowMs + 30000, minMs)).toISOString() : null;
}

/* -------------------------------------------------------------------------- */
/* Due Reminder Processing & Delivery (`kin tell`)                            */
/* -------------------------------------------------------------------------- */

function formatEventTimeForLocation(evMs, loc) {
  const dt = new Date(evMs);
  const off = loc?.tz ? resolveIanaOffsetMinutes(loc.tz, dt) : null;
  if (off !== null) {
    return `${formatDateTimeInTz(dt, off, { includeDate: true, includeTime: true, includeYear: true })} ${formatUtcOffset(off)}`;
  }
  return `${dt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Prune expired reminders (>30d), recompute schedules, and deliver due `kin tell` reminders.
 * @param {object} [opts] Execution and mock dependency overrides.
 * @returns {Promise<{fired: number, deferred: number, pruned: number, checked: number, earliestNextWakeIso: string|null}>} Processing report.
 */
export async function processDueReminders({ nowMs = Date.now(), fetchFn = fetch, tellFn = kinTell, forceRecompute = false } = {}) {
  const store = await loadReminders();
  const rawReminders = store.reminders || [];
  if (!rawReminders.length) return { fired: 0, deferred: 0, pruned: 0, checked: 0, earliestNextWakeIso: null };

  const { kept: reminders, removedCount: pruned } = pruneExpiredReminders(rawReminders, nowMs);
  let changed = pruned > 0;
  if (!reminders.length) {
    if (changed) await saveReminders({ reminders });
    return { fired: 0, deferred: 0, pruned, checked: 0, earliestNextWakeIso: null };
  }

  const settings = (await filesGetJson("state/settings.json")) || {};
  const enabledList = reminders.filter((r) => r && r.enabled);
  const needsAmateurStars = enabledList.some((r) => r.triggerType === "object_best_vis" && normalizeReminderTargets(r).some((t) => !Number.isFinite(t.ra)));
  const needsAmateurDso = needsAmateurStars || enabledList.some((r) => r.triggerType === "visible_count" && (r.category === "dsos" || r.category === "any" || !r.category));
  const cats = await loadAllCatalogs({ includeAmateurStars: needsAmateurStars, includeAmateurDso: needsAmateurDso, includeCities: false, autoDownload: false, settings, fetchFn });
  const dynamicEvents = await getCachedEvents();
  if (dynamicEvents?.comets?.length) {
    cats.comets = dynamicEvents.comets.filter((c) => c?.orbit).map((c) => ({ kind: "event", eventType: "comet", name: c.name, designation: c.designation || c.name, orbit: c.orbit, mag: c.mag }));
  }

  const weatherByLoc = new Map();
  const unifiedByLoc = new Map();
  const normLonKey = (lon) => {
    const n = (((Number(lon) + 180) % 360) + 360) % 360 - 180;
    return (n === -180 ? 180 : n).toFixed(1);
  };
  const getWeatherForLoc = async (loc) => {
    const lk = `${Number(loc.lat).toFixed(1)},${normLonKey(loc.lon)}`;
    if (weatherByLoc.has(lk)) return weatherByLoc.get(lk);
    let wp = null;
    try { wp = await fetchAndCacheWeather(loc.lat, loc.lon, { forceRefresh: forceRecompute, fetchFn }); } catch (err) { debugLog("rem_weather_warn", { error: err.message }); }
    weatherByLoc.set(lk, wp);
    return wp;
  };

  let fired = 0, deferred = 0;
  for (const r of reminders) {
    if (!r) continue;
    if (!r.createdAtMs) { r.createdAtMs = nowMs; changed = true; }
    if (!r.enabled) continue;
    const loc = resolveReminderLocation(r, settings);
    if (!loc) { r.enabled = false; r.status = "paused"; r.lastStatus = "Invalid coordinates"; changed = true; continue; }
    const weatherPayload = r.useLightSettings ? await getWeatherForLoc(loc) : null;
    const untilMs = parseUntilMs(r.untilIso);
    if (r.recurrence === "until_date" && Number.isFinite(untilMs) && nowMs > untilMs) {
      r.enabled = false; r.status = "expired"; r.expiredAtMs = r.expiredAtMs || nowMs; r.nextWakeIso = null; r.lastStatus = "Expired"; changed = true; continue;
    }
    if (r.recurrence === "count" && Number(r.remainingCount) <= 0) {
      r.enabled = false; r.status = "expired"; r.expiredAtMs = r.expiredAtMs || nowMs; r.nextWakeIso = null; r.lastStatus = "Completed"; changed = true; continue;
    }

    const getUnified = () => {
      const startMs = Math.max(nowMs + 60000, Number(r.searchAfterMs || 0));
      const uk = `${loc.lat.toFixed(1)},${normLonKey(loc.lon)},${Math.floor(startMs / 86400000)}`;
      if (!unifiedByLoc.has(uk)) unifiedByLoc.set(uk, buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, startDate: new Date(startMs - 48 * 3600000), days: 182 }));
      return unifiedByLoc.get(uk);
    };

    const existingWakeMs = r.nextWakeIso ? Date.parse(r.nextWakeIso) : NaN;
    if (!Number.isFinite(existingWakeMs) || (forceRecompute && existingWakeMs > nowMs + 120000)) {
      const scanStartMs = Math.max(nowMs + 60000, Number(r.searchAfterMs || 0));
      const next = computeNextReminderWindow(r, { nowMs, settings, cats, dynamicEvents, weatherPayload, unifiedCache: (r.triggerType === "event_before" || r.triggerType === "event_best_vis") ? getUnified() : null });
      Object.assign(r, next || buildNoWindowPatch(r, scanStartMs));
      changed = true;
      if (!r.nextWakeIso) continue;
    }

    const wakeMs = Date.parse(r.nextWakeIso);
    if (Number.isFinite(wakeMs) && wakeMs <= nowMs + 90000) {
      const evMs = Date.parse(r.nextEventIso || r.nextWakeIso);
      const evEndMs = Date.parse(r.nextEventEndIso || "") || (evMs + 2 * 3600000);
      if (!Number.isFinite(evMs) || (evEndMs < nowMs && evMs < nowMs - 2 * 3600000)) {
        r.searchAfterMs = nowMs + 60000;
        const nextWin = computeNextReminderWindow(r, { nowMs, settings, cats, dynamicEvents, weatherPayload });
        if (nextWin) { Object.assign(r, nextWin); r.lastStatus = "Missed stale window; rescheduled"; }
        else Object.assign(r, buildNoWindowPatch(r, r.searchAfterMs, "Missed stale window"));
        changed = true;
        continue;
      }
      const env = getLimForDate(new Date(evMs), loc, r.bortle ?? loc.bortle ?? 5, r.useLightSettings, weatherPayload, nowMs, settings);
      if (r.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) {
        r.searchAfterMs = evMs + 6 * 3600000;
        const dw = computeNextReminderWindow(r, { nowMs, settings, cats, dynamicEvents, weatherPayload });
        if (dw) { Object.assign(r, dw); r.lastStatus = `Deferred (${env.cloudPct}% overcast)`; }
        else Object.assign(r, buildNoWindowPatch(r, r.searchAfterMs, `Deferred (${env.cloudPct}% overcast)`));
        deferred++;
        changed = true;
        continue;
      }

      const cloudTxt = env.slot ? `${env.cloudPct}% clouds (${env.slot.rating})` : "clear sky assumed (beyond forecast)";
      const whenTxt = formatEventTimeForLocation(evMs, loc);
      const fact = `Stargazer Reminder (${r.title || r.targetQuery || r.eventQuery || r.triggerType}): ${r.detail || "Sky target ready"} for ${loc.name} around ${whenTxt}. Conditions: ${cloudTxt}.`;
      const isGroup = r.destination?.type === "group" && typeof r.destination.groupId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(r.destination.groupId);
      const safeKinId = typeof r.kinId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(r.kinId) ? r.kinId : null;
      const reachOut = r.delivery === "memory" ? null : ((isGroup || !safeKinId) && r.delivery === "now" ? "soon" : (r.delivery || "soon"));
      const safeRemId = String(r.id || "0").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 30);
      const tellRes = await tellFn(fact, { kinId: safeKinId, groupId: isGroup ? r.destination.groupId : null, key: `sg_rem_${safeRemId}`, ttlHours: r.ttlHours || 2, reachOut });

      if (tellRes.ok) {
        fired++;
        r.firedCount = (r.firedCount || 0) + 1;
        r.lastFiredIso = new Date(nowMs).toISOString();
        r.lastStatus = `Sent (${reachOut || "memory"})`;
        if (r.recurrence === "once") {
          r.enabled = false; r.status = "expired"; r.expiredAtMs = nowMs; r.nextWakeIso = null;
        } else if (r.recurrence === "count") {
          r.remainingCount = Math.max(0, Number(r.remainingCount || 1) - 1);
          if (r.remainingCount <= 0) { r.enabled = false; r.status = "expired"; r.expiredAtMs = nowMs; r.nextWakeIso = null; }
        }
        if (r.enabled) {
          r.status = "active";
          r.searchAfterMs = Math.max(evMs, Date.parse(r.nextEventEndIso || "") || evMs) + 3600000;
          const nw = computeNextReminderWindow(r, { nowMs: nowMs + 60000, settings, cats, dynamicEvents, weatherPayload });
          Object.assign(r, nw || buildNoWindowPatch(r, r.searchAfterMs));
        }
      } else {
        r.lastStatus = `Delivery failed: ${tellRes.stderr || tellRes.code}`;
        r.nextWakeIso = new Date(nowMs + 15 * 60000).toISOString();
      }
      changed = true;
    }
  }

  let finalReminders = reminders;
  if (changed) {
    const updatedById = new Map(reminders.map((r) => [r.id, r]));
    const prunedIds = new Set(rawReminders.filter((r) => !updatedById.has(r.id)).map((r) => r.id));
    await enqueueWrite(REMINDERS_PATH, (prev) => {
      const latest = Array.isArray(prev?.reminders) ? prev.reminders : [];
      const seen = new Set();
      const merged = [];
      for (const cur of latest) {
        if (!cur || prunedIds.has(cur.id)) continue;
        seen.add(cur.id);
        merged.push(updatedById.has(cur.id) ? updatedById.get(cur.id) : cur);
      }
      for (const r of reminders) {
        if (!seen.has(r.id)) merged.push(r);
      }
      finalReminders = merged.slice(0, MAX_REMINDERS);
      return { version: 1, updatedAtMs: Date.now(), reminders: finalReminders };
    });
  }
  return { fired, deferred, pruned, checked: finalReminders.length, earliestNextWakeIso: getEarliestNextWakeIso(finalReminders, nowMs) };
}
