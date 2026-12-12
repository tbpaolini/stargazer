/**
 * Modular Kindroid Sky Reminders engine for Stargazer.
 * Computes upcoming visibility/event windows, evaluates sky-region & weather filters
 * with overcast deferral, dispatches `kin tell` reminders, and coordinates
 * single-runner `--next` wake timestamps.
 */

import { filesGetJson, filesPut, kinTell, debugLog } from "./kin_cli.js";
import { loadAllCatalogs, searchCelestialObjects } from "./catalog_loader.js";
import { getCachedEvents } from "./events_updater.js";
import { fetchAndCacheWeather, selectWeatherFromPayload } from "./weather.js";
import { equatorialToHorizontal, sunPosition, moonPosition, planetPositions, effectiveLimitingMag, findLocalSolarEclipse, findLocalLunarEclipse } from "../screen/astro.js";
import { buildUnifiedEvents, evaluateEventForLocation, resolveEventPosition, searchEvents } from "../screen/events_engine.js";

export const REMINDERS_PATH = "state/kin_reminders.json";
export const MAX_TTL_HOURS = 168;
export const MIN_TTL_HOURS = 0.5;
export const OVERCAST_CLOUD_PCT = 80;

const CARDINAL_BOUNDS = { N: [337.5, 22.5], NE: [22.5, 67.5], E: [67.5, 112.5], SE: [112.5, 157.5], S: [157.5, 202.5], SW: [202.5, 247.5], W: [247.5, 292.5], NW: [292.5, 337.5] };

export function isInSkyRegion(azDeg, altDeg, skyRegion) {
  if (!skyRegion || !skyRegion.enabled) return altDeg > 0;
  const minAlt = Number.isFinite(Number(skyRegion.minAlt)) ? Number(skyRegion.minAlt) : 0;
  const maxAlt = Number.isFinite(Number(skyRegion.maxAlt)) ? Number(skyRegion.maxAlt) : 90;
  if (altDeg < minAlt || altDeg > maxAlt) return false;
  let minAz = Number(skyRegion.minAz), maxAz = Number(skyRegion.maxAz);
  if (skyRegion.mode === "cardinal" && CARDINAL_BOUNDS[skyRegion.cardinal]) [minAz, maxAz] = CARDINAL_BOUNDS[skyRegion.cardinal];
  if (!Number.isFinite(minAz) || !Number.isFinite(maxAz)) return true;
  const az = ((azDeg % 360) + 360) % 360, a0 = ((minAz % 360) + 360) % 360, a1 = ((maxAz % 360) + 360) % 360;
  return a0 === a1 ? true : a0 <= a1 ? az >= a0 && az <= a1 : az >= a0 || az <= a1;
}

export async function loadReminders() {
  const store = await filesGetJson(REMINDERS_PATH);
  return store && Array.isArray(store.reminders) ? store : { version: 1, reminders: [] };
}

export async function saveReminders(store) {
  await filesPut(REMINDERS_PATH, { version: 1, updatedAtMs: Date.now(), reminders: store.reminders || [] });
}

function resolveObjEqAt(target, dt) {
  if (!target) return null;
  if (target.kind === "sun" || target.name === "Sun") return { ...sunPosition(dt), mag: -26.7, kind: "sun" };
  if (target.kind === "moon" || target.name === "Moon") return { ...moonPosition(dt), mag: -12.0, kind: "moon" };
  if (target.kind === "planet") { const p = planetPositions(dt).find((x) => x.name === target.name); if (p) return { ...p, kind: "planet" }; }
  if (target.kind === "event") { const p = resolveEventPosition(target, dt); if (p) return { ra: p.ra, dec: p.dec, mag: p.mag ?? target.mag ?? 1.5, kind: "event" }; }
  if (Number.isFinite(target.ra) && Number.isFinite(target.dec)) return { ra: target.ra, dec: target.dec, mag: target.mag ?? 4.0, kind: target.kind || "star" };
  return null;
}

function getLimForDate(dt, loc, bortle, useLight, weatherPayload, nowMs) {
  const sunPos = sunPosition(dt), sunH = equatorialToHorizontal(sunPos.ra, sunPos.dec, loc.lat, loc.lon, dt);
  const moonPos = moonPosition(dt), moonH = equatorialToHorizontal(moonPos.ra, moonPos.dec, loc.lat, loc.lon, dt);
  const slot = useLight && weatherPayload ? selectWeatherFromPayload(weatherPayload, dt, nowMs) : null;
  const cloudPct = slot ? slot.cloudCoverPct : 0;
  const lim = effectiveLimitingMag({ bortle, sunAlt: sunH.alt, moonAlt: moonH.alt, moonIllum: moonPos.illumination, cloudCoverPct: cloudPct, equipmentMode: loc.equipmentMode || "naked_eye", useLightPollution: Boolean(useLight), useDaylight: Boolean(useLight), useWeather: Boolean(useLight && slot) });
  return { lim, sunAlt: sunH.alt, slot, cloudPct, weatherUncertain: Boolean(useLight && !slot) };
}

function computeTargetWindow(reminder, loc, bortle, startMs, nowMs, cats, weatherPayload) {
  let target = Number.isFinite(reminder.ra) && Number.isFinite(reminder.dec) ? { kind: reminder.objectKind || "star", name: reminder.targetQuery, ra: reminder.ra, dec: reminder.dec, mag: reminder.mag ?? 3.5 } : null;
  if (!target && reminder.targetQuery && cats) target = searchCelestialObjects(reminder.targetQuery, cats, new Date(startMs), 1, { lat: loc.lat, lon: loc.lon })[0] || null;
  if (!target) return null;
  const isDayObj = target.kind === "sun" || target.kind === "moon" || target.name === "Venus", stepMs = 30 * 60000;
  let best = null;
  for (let tMs = startMs; tMs <= startMs + 45 * 86400000; tMs += stepMs) {
    const dt = new Date(tMs), pos = resolveObjEqAt(target, dt);
    if (!pos) continue;
    const h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt);
    if (!isInSkyRegion(h.az, h.alt, reminder.skyRegion)) continue;
    const env = getLimForDate(dt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs);
    if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) continue;
    if (!isDayObj && env.sunAlt > -6) continue;
    if (reminder.useLightSettings && Number.isFinite(pos.mag) && pos.mag > env.lim.nelm + 0.2) continue;
    const score = h.alt - (isDayObj ? 0 : Math.max(0, 18 + env.sunAlt) * 0.6) - env.cloudPct * 0.2;
    if (!best || score > best.score) best = { tMs, score, alt: h.alt, az: h.az, compass: h.compass, weatherUncertain: env.weatherUncertain };
    if (best && tMs - best.tMs > 10 * 3600000 && best.alt >= 15) break;
  }
  if (!best) return null;
  let wStart = best.tMs, wEnd = best.tMs;
  for (let t = best.tMs - stepMs; t >= startMs && best.tMs - t <= 12 * 3600000; t -= stepMs) {
    const dt = new Date(t), pos = resolveObjEqAt(target, dt);
    if (!pos || !isInSkyRegion(equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt).az, equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt).alt, reminder.skyRegion)) break;
    wStart = t;
  }
  for (let t = best.tMs + stepMs; t <= best.tMs + 12 * 3600000; t += stepMs) {
    const dt = new Date(t), pos = resolveObjEqAt(target, dt);
    if (!pos || !isInSkyRegion(equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt).az, equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt).alt, reminder.skyRegion)) break;
    wEnd = t;
  }
  return { eventStartMs: best.tMs, eventEndMs: Math.max(best.tMs + 3600000, wEnd), durationHours: Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (wEnd - wStart) / 3600000 || 2)), detail: `${target.name || reminder.targetQuery} peaks at ${best.alt.toFixed(0)}° ${best.compass}`, weatherUncertain: best.weatherUncertain };
}

function computeVisibleCountWindow(reminder, loc, bortle, startMs, nowMs, cats, dynamicEvents, weatherPayload) {
  const minCount = Math.max(1, Number(reminder.minCount) || 3), category = reminder.category || "any", stepMs = 60 * 60000;
  const eventsPool = (category === "events" || category === "any") ? buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, days: 20 }) : [];
  for (let tMs = startMs; tMs <= startMs + 14 * 86400000; tMs += stepMs) {
    const dt = new Date(tMs), env = getLimForDate(dt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs);
    if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) continue;
    if (category !== "events" && env.sunAlt > -6) continue;
    let count = 0;
    const limitMag = reminder.useLightSettings ? env.lim.nelm : 6.2;
    if (category === "planets" || category === "any") for (const p of planetPositions(dt)) { if (p.mag <= limitMag) { const h = equatorialToHorizontal(p.ra, p.dec, loc.lat, loc.lon, dt); if (isInSkyRegion(h.az, h.alt, reminder.skyRegion)) count++; } }
    if (category === "dsos" || category === "any") for (const d of cats?.dsos || []) { if ((d.mag ?? 9.5) <= limitMag) { const h = equatorialToHorizontal(d.ra, d.dec, loc.lat, loc.lon, dt); if (isInSkyRegion(h.az, h.alt, reminder.skyRegion)) count++; if (count >= minCount) break; } }
    if ((category === "events" || category === "any") && count < minCount) for (const ev of eventsPool) { const pos = resolveEventPosition(ev, dt); if (!pos || (ev.date && Math.abs(dt.getTime() - ev.date.getTime()) > (ev.windowHours ?? 24) * 3600000)) continue; const h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt); if (isInSkyRegion(h.az, h.alt, reminder.skyRegion)) count++; }
    if (count >= minCount) return { eventStartMs: tMs, eventEndMs: tMs + 4 * 3600000, durationHours: 4, detail: `${count} visible ${category === "any" ? "objects/events" : category} match criteria`, weatherUncertain: env.weatherUncertain };
  }
  return null;
}

function computeEventWindow(reminder, loc, bortle, startMs, nowMs, dynamicEvents, weatherPayload) {
  const all = buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents, startDate: new Date(startMs), days: 180 });
  const q = String(reminder.eventQuery || "").trim(), matches = q ? searchEvents(all, q, { limit: 25 }) : all;
  for (const ev of matches) {
    if (reminder.eventTypeFilter && reminder.eventTypeFilter !== "any" && ev.eventType !== reminder.eventTypeFilter) continue;
    const baseMs = ev.date ? ev.date.getTime() : startMs + 3600000;
    if (baseMs < startMs) continue;
    const vis = evaluateEventForLocation(ev, { lat: loc.lat, lon: loc.lon, horizonOn: true });
    if (!vis.visible) continue;
    let eventStartMs = baseMs, durationHours = Math.min(MAX_TTL_HOURS, Math.max(MIN_TTL_HOURS, Number(ev.windowHours || 3)));
    if (reminder.triggerType === "event_before") {
      const leadMs = Math.max(5, Number(reminder.leadMinutes) || 30) * 60000;
      eventStartMs = Math.max(startMs, baseMs - leadMs);
      durationHours = Math.min(MAX_TTL_HOURS, Math.max(1, durationHours + leadMs / 3600000));
    } else if (ev.eventType === "solar_eclipse") {
      const ec = findLocalSolarEclipse(ev.date || new Date(baseMs), loc.lat, loc.lon);
      if (ec.visibleLocally) eventStartMs = ec.localPeakDate.getTime(); durationHours = 2.5;
    } else if (ev.eventType === "lunar_eclipse") {
      const le = findLocalLunarEclipse(ev.date || new Date(baseMs), loc.lat, loc.lon);
      if (le.visibleLocally) eventStartMs = le.peakDate.getTime(); durationHours = 4;
    }
    const dt = new Date(eventStartMs), pos = resolveEventPosition(ev, dt);
    if (pos) { const h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt); if (!isInSkyRegion(h.az, h.alt, reminder.skyRegion)) continue; }
    const env = getLimForDate(dt, loc, bortle, reminder.useLightSettings, weatherPayload, nowMs);
    if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) continue;
    return { eventStartMs, eventEndMs: eventStartMs + durationHours * 3600000, durationHours, detail: `${ev.name} (${vis.compass || "visible"})`, weatherUncertain: env.weatherUncertain };
  }
  return null;
}

export function computeNextReminderWindow(reminder, { nowMs = Date.now(), settings = {}, cats = null, dynamicEvents = null, weatherPayload = null } = {}) {
  const loc = reminder.location?.lat != null ? reminder.location : settings.location || { name: "Default", lat: 40.71, lon: -74.01 };
  const bortle = Number.isFinite(reminder.bortle) ? reminder.bortle : Number.isFinite(settings.bortle) ? settings.bortle : 5;
  const startMs = Math.max(nowMs + 60000, Number(reminder.searchAfterMs || 0));
  const res = reminder.triggerType === "object_best_vis" ? computeTargetWindow(reminder, loc, bortle, startMs, nowMs, cats, weatherPayload)
    : reminder.triggerType === "visible_count" ? computeVisibleCountWindow(reminder, loc, bortle, startMs, nowMs, cats, dynamicEvents, weatherPayload)
    : computeEventWindow(reminder, loc, bortle, startMs, nowMs, dynamicEvents, weatherPayload);
  if (!res) return null;
  if (reminder.recurrence === "until_date" && reminder.untilIso) { const untilMs = Date.parse(reminder.untilIso); if (Number.isFinite(untilMs) && res.eventStartMs > untilMs) return null; }
  const delivery = reminder.delivery || "soon", leadMs = delivery === "soon" ? 40 * 60000 : delivery === "now" ? 2 * 60000 : 60 * 60000;
  const wakeMs = Math.max(nowMs + 60000, res.eventStartMs - leadMs);
  let ttlHours = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, Number(res.durationHours || 2)));
  if (delivery === "soon" && ttlHours < 2) ttlHours = 2;
  return { nextEventIso: new Date(res.eventStartMs).toISOString(), nextEventEndIso: new Date(res.eventEndMs).toISOString(), nextWakeIso: new Date(wakeMs).toISOString(), ttlHours: Number(ttlHours.toFixed(2)), detail: res.detail, weatherUncertain: Boolean(res.weatherUncertain) };
}

export function getEarliestNextWakeIso(reminders = [], nowMs = Date.now()) {
  let minMs = Infinity;
  for (const r of reminders) {
    if (!r || !r.enabled || !r.nextWakeIso) continue;
    const ms = Date.parse(r.nextWakeIso);
    if (Number.isFinite(ms) && ms > nowMs - 120000 && ms < minMs) minMs = ms;
  }
  return Number.isFinite(minMs) ? new Date(Math.max(nowMs + 30000, minMs)).toISOString() : null;
}

export async function processDueReminders({ nowMs = Date.now(), fetchFn = fetch, tellFn = kinTell, forceRecompute = false } = {}) {
  const store = await loadReminders(), reminders = store.reminders || [];
  if (!reminders.length) return { fired: 0, deferred: 0, checked: 0, earliestNextWakeIso: null };
  const settings = (await filesGetJson("state/settings.json")) || {};
  const cats = await loadAllCatalogs({ includeAmateur: true, includeCities: false, autoDownload: false, settings, fetchFn });
  const dynamicEvents = await getCachedEvents();
  const weatherByLoc = new Map();
  const getWeatherForLoc = async (loc) => {
    const lk = `${Number(loc.lat).toFixed(1)},${Number(loc.lon).toFixed(1)}`;
    if (weatherByLoc.has(lk)) return weatherByLoc.get(lk);
    let wp = null;
    try { wp = await fetchAndCacheWeather(loc.lat, loc.lon, { forceRefresh: forceRecompute, fetchFn }); } catch (err) { debugLog("rem_weather_warn", { error: err.message }); }
    weatherByLoc.set(lk, wp); return wp;
  };
  let fired = 0, deferred = 0, changed = false;
  for (const r of reminders) {
    if (!r || !r.enabled) continue;
    const loc = r.location?.lat != null ? r.location : settings.location || { name: "Default", lat: 40.71, lon: -74.01 };
    const weatherPayload = r.useLightSettings ? await getWeatherForLoc(loc) : null;
    if (r.recurrence === "until_date" && r.untilIso && nowMs > Date.parse(r.untilIso)) { r.enabled = false; r.nextWakeIso = null; r.lastStatus = "Expired"; changed = true; continue; }
    if (r.recurrence === "count" && Number(r.remainingCount) <= 0) { r.enabled = false; r.nextWakeIso = null; r.lastStatus = "Completed"; changed = true; continue; }
    if (!r.nextWakeIso || (forceRecompute && Date.parse(r.nextWakeIso) > nowMs + 120000)) {
      const next = computeNextReminderWindow(r, { nowMs, settings, cats, dynamicEvents, weatherPayload });
      Object.assign(r, next || { nextWakeIso: null, nextEventIso: null, lastStatus: "No window in scan range" });
      changed = true;
      if (!r.nextWakeIso) continue;
    }
    const wakeMs = Date.parse(r.nextWakeIso);
    if (Number.isFinite(wakeMs) && wakeMs <= nowMs + 90000) {
      const evMs = Date.parse(r.nextEventIso || r.nextWakeIso);
      const env = getLimForDate(new Date(evMs), loc, r.bortle ?? settings.bortle ?? 5, r.useLightSettings, weatherPayload, nowMs);
      if (r.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) {
        r.searchAfterMs = evMs + 6 * 3600000;
        const dw = computeNextReminderWindow(r, { nowMs, settings, cats, dynamicEvents, weatherPayload });
        Object.assign(r, dw || { nextWakeIso: null });
        r.lastStatus = `Deferred (${env.cloudPct}% overcast)`; deferred++; changed = true; continue;
      }
      const cloudTxt = env.slot ? `${env.cloudPct}% clouds (${env.slot.rating})` : "clear sky assumed (beyond forecast)";
      const fact = `Stargazer Reminder (${r.title || r.targetQuery || r.eventQuery || r.triggerType}): ${r.detail || "Sky target ready"} for ${loc.name || "active location"} around ${new Date(evMs).toISOString().slice(0, 16).replace("T", " ")} UTC. Conditions: ${cloudTxt}.`;
      const isGroup = r.destination?.type === "group" && r.destination.groupId;
      const reachOut = r.delivery === "memory" ? null : (isGroup && r.delivery === "now" ? "soon" : (r.delivery || "soon"));
      const tellRes = await tellFn(fact, { kinId: r.kinId || null, groupId: isGroup ? r.destination.groupId : null, key: `sg_rem_${r.id}`, ttlHours: r.ttlHours || 2, reachOut });
      if (tellRes.ok) {
        fired++; r.firedCount = (r.firedCount || 0) + 1; r.lastFiredIso = new Date(nowMs).toISOString(); r.lastStatus = `Sent (${reachOut || "memory"})`;
        if (r.recurrence === "once") { r.enabled = false; r.nextWakeIso = null; }
        else if (r.recurrence === "count") { r.remainingCount = Math.max(0, Number(r.remainingCount || 1) - 1); if (r.remainingCount <= 0) { r.enabled = false; r.nextWakeIso = null; } }
        if (r.enabled) {
          r.searchAfterMs = Math.max(evMs, Date.parse(r.nextEventEndIso || "") || evMs) + 3600000;
          Object.assign(r, computeNextReminderWindow(r, { nowMs: nowMs + 60000, settings, cats, dynamicEvents, weatherPayload }) || { nextWakeIso: null });
        }
      } else r.lastStatus = `Delivery failed: ${tellRes.stderr || tellRes.code}`;
      changed = true;
    }
  }
  if (changed) await saveReminders({ reminders });
  return { fired, deferred, checked: reminders.length, earliestNextWakeIso: getEarliestNextWakeIso(reminders, nowMs) };
}
