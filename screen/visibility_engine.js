/** @file Shared astronomical visibility window scanner used by Kindroid reminders and standalone Visibility Planner */
import { equatorialToHorizontal, sunPosition, moonPosition, topocentricMoonPosition, planetPositions, cometPosition, effectiveLimitingMag, extinctionMag, findLocalSolarEclipse, findLocalLunarEclipse } from "./astro.js";
import { buildUnifiedEvents, evaluateEventForLocation, evaluateEventVisibility, resolveEventPosition, searchEvents, resolveIanaOffsetMinutes } from "./events_engine.js";
import { isInSkyRegion, normalizeReminderTargets } from "./reminder_feasibility.js";
import { searchObjectsWithFuzzy } from "./search_utils.js";
import { parseUntilMs, optNum, normalizeTimeWindow, getLocalMinutesOfDay, isMinutesInTimeWindow, clampWakeIntoTimeWindow } from "./shared_utils.js";
export const MAX_TTL_HOURS = 168;
export const MIN_TTL_HOURS = 0.5;
export const OVERCAST_CLOUD_PCT = 80;
export const SCAN_DAYS_BY_TRIGGER = { object_best_vis: 45, visible_count: 14, event_before: 180, event_best_vis: 180 };
const VALID_EQUIP = new Set(["naked_eye", "amateur", "long_exposure"]);
const defaultSearch = (q, cats, dt, loc) => q && cats ? (searchObjectsWithFuzzy(q, cats, dt, { lat: loc.lat, lon: loc.lon, showHidden: true, limit: 1 })[0]?.obj || null) : null;
const mapTgt = (t, h, p) => ({ name: t.name || t.query || "Target", kind: t.kind || p?.kind || "star", id: t.id || t.messier || (t.hip ? `HIP ${t.hip}` : null), ra: p?.ra ?? t.ra ?? null, dec: p?.dec ?? t.dec ?? null, alt: h.alt, az: h.az, compass: h.compass });
const locOff = (dt, loc) => loc?.tz ? (resolveIanaOffsetMinutes(loc.tz, dt) ?? 0) : 0;
export function resolveReminderLocation(r, s = {}) {
 const sp = r?.locationSpec;
 let raw = sp && typeof sp === "object" ? (sp.mode === "default" && s?.defaultLocation?.lat != null && s?.defaultLocation?.lon != null ? { ...s.defaultLocation, bortle: s.defaultLocation.lightSettings?.bortle ?? s.defaultLocation.bortle, equipmentMode: s.equipmentMode } : sp.snapshot?.lat != null && sp.snapshot?.lon != null ? sp.snapshot : null) : null;
 if (!raw) raw = r?.location?.lat != null ? r.location : s?.location || { name: "Default", lat: 40.71, lon: -74.01 };
 const rl = Number(raw.lat), ro = Number(raw.lon);
 if (!Number.isFinite(rl) || !Number.isFinite(ro)) return null;
 const lat = Math.max(-90, Math.min(90, rl)), nl = (((ro + 180) % 360) + 360) % 360 - 180, lon = nl === -180 ? 180 : nl;
 const rb = optNum(raw.bortle), mb = optNum(r?.bortle), sb = optNum(s?.bortle);
 const bortle = rb !== null ? Math.max(1, Math.min(9, Math.round(rb))) : mb !== null ? Math.max(1, Math.min(9, Math.round(mb))) : sb !== null ? Math.max(1, Math.min(9, Math.round(sb))) : 5;
 const eq = (VALID_EQUIP.has(r?.equipmentMode) && r.equipmentMode) || (VALID_EQUIP.has(raw?.equipmentMode) && raw.equipmentMode) || (VALID_EQUIP.has(s?.equipmentMode) && s.equipmentMode) || "naked_eye";
 return { name: String(raw.name || "Active Location"), lat, lon, tz: raw.tz || null, bortle, equipmentMode: eq };
}
export function formatNoWindowStatus(r, startMs = Date.now(), scanDaysOverride = null) {
 const d = Number.isFinite(scanDaysOverride) && scanDaysOverride > 0 ? Math.round(scanDaysOverride) : (SCAN_DAYS_BY_TRIGGER[r?.triggerType] || 180);
 if (r?.recurrence === "until_date" && r.untilIso) {
  const u = parseUntilMs(r.untilIso);
  if (Number.isFinite(u) && u < startMs + d * 86400000) return `No window before ${String(r.untilIso).trim().slice(0, 10)}`;
 }
 return `No window in next ${d} days`;
}
export function resolveObjEqAt(t, dt, loc = null) {
 if (!t) return null;
 const low = String(t.name || t.query || "").trim().toLowerCase();
 if (t.kind === "sun" || low === "sun") return { ...sunPosition(dt), mag: -26.7, kind: "sun" };
 if (t.kind === "moon" || low === "moon") { const m = loc ? topocentricMoonPosition(dt, loc.lat, loc.lon) : moonPosition(dt); return { ...m, mag: Number.isFinite(m.mag) ? m.mag : -12.7, kind: "moon" }; }
 if (t.kind === "planet") { const p = planetPositions(dt).find((x) => x.name.toLowerCase() === low); if (p) return { ...p, kind: "planet" }; }
 if (t.eventType === "comet" && t.orbit) { const p = cometPosition(t.orbit, dt); if (p) return { ...p, mag: Number.isFinite(t.mag) ? t.mag : p.mag, kind: "event", eventType: "comet" }; }
 if (t.kind === "event") { const p = resolveEventPosition(t, dt); if (p) return { ra: p.ra, dec: p.dec, mag: p.mag ?? t.mag ?? 1.5, kind: "event" }; }
 return Number.isFinite(t.ra) && Number.isFinite(t.dec) ? { ra: t.ra, dec: t.dec, mag: t.mag ?? 4.0, kind: t.kind || "star" } : null;
}
export function getLimForDate(dt, loc, bortle, useLight, weatherPayload, nowMs, settings = null, selectWeatherFn = null) {
 const sp = sunPosition(dt), sH = equatorialToHorizontal(sp.ra, sp.dec, loc.lat, loc.lon, dt, true, { ofDate: true });
 const mp = topocentricMoonPosition(dt, loc.lat, loc.lon);
 const mH = equatorialToHorizontal(mp.ra, mp.dec, loc.lat, loc.lon, dt, true, { ofDate: true });
 const slot = useLight && weatherPayload && selectWeatherFn ? selectWeatherFn(weatherPayload, dt, nowMs) : null;
 const cloudPct = slot ? slot.cloudCoverPct : 0;
 const lim = effectiveLimitingMag({ bortle, sunAlt: sH.alt, moonAlt: mH.alt, moonIllum: mp.illumination, cloudCoverPct: cloudPct, equipmentMode: loc.equipmentMode || settings?.equipmentMode || "naked_eye", useLightPollution: Boolean(useLight), useDaylight: Boolean(useLight), useWeather: Boolean(useLight && slot) });
 return { lim, sunAlt: sH.alt, slot, cloudPct, weatherUncertain: Boolean(useLight && !slot) };
}
export function computeTargetWindow(r, loc, bortle, startMs, nowMs, cats, wp, settings, { scanDays = SCAN_DAYS_BY_TRIGGER.object_best_vis, selectWeatherFn = null, searchObjectsFn = defaultSearch } = {}) {
 const resolved = [];
 for (const rt of normalizeReminderTargets(r)) {
  let t = Number.isFinite(rt.ra) && Number.isFinite(rt.dec) ? { kind: rt.kind || "star", name: rt.name || rt.query, id: rt.id || null, ra: rt.ra, dec: rt.dec, mag: rt.mag ?? 3.5, eventType: rt.eventType, orbit: rt.orbit } : null;
  if (!t && rt.query && cats) t = searchObjectsFn(rt.query, cats, new Date(startMs), loc) || null;
  if (t) resolved.push(t);
 }
 if (!resolved.length) return null;
 const tw = normalizeTimeWindow(r.timeWindow), mode = r.matchMode || "all";
 const needed = mode === "any" ? 1 : mode === "at_least" ? Math.max(1, Math.min(resolved.length, Math.round(Number(r.matchMinCount) || 1))) : resolved.length;
 const step = 30 * 60000, effDays = Math.max(1, Math.min(365, Number(scanDays) || 45));
 const passes = (tMs) => {
  const dt = new Date(tMs);
  if (tw.enabled && !isMinutesInTimeWindow(getLocalMinutesOfDay(dt, locOff(dt, loc)), tw)) return null;
  const env = getLimForDate(dt, loc, bortle, r.useLightSettings, wp, nowMs, settings, selectWeatherFn);
  if (r.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) return null;
  const matched = [];
  for (const tgt of resolved) {
   const low = String(tgt.name || "").trim().toLowerCase(), dayObj = tgt.kind === "sun" || tgt.kind === "moon" || low === "venus";
   if (!dayObj && env.sunAlt > -6) continue;
   const pos = resolveObjEqAt(tgt, dt, loc);
   if (!pos) continue;
   const h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt, true, { ofDate: tgt.kind === "sun" || tgt.kind === "moon" });
   if (!isInSkyRegion(h.az, h.alt, r.skyRegion)) continue;
   if (r.useLightSettings && tgt.kind !== "constellation" && !dayObj && Number.isFinite(pos.mag) && pos.mag + extinctionMag(h.alt) * 0.5 > env.lim.nelm + 0.2) continue;
   matched.push({ target: tgt, h, pos, isDayObj: dayObj });
  }
  if (matched.length < needed) return null;
  const minAlt = matched.reduce((m, x) => Math.min(m, x.h.alt), 90), avgAlt = matched.reduce((s, x) => s + x.h.alt, 0) / matched.length;
  const allDay = matched.every((x) => x.isDayObj);
  return { matched, minAlt, env, score: matched.length * 100 + minAlt * 0.6 + avgAlt * 0.4 - (allDay ? 0 : Math.max(0, 18 + env.sunAlt) * 0.6) - env.cloudPct * 0.2 };
 };
 let best = null;
 for (let tMs = startMs; tMs <= startMs + effDays * 86400000; tMs += step) {
  if (best && tMs - best.tMs > 10 * 3600000) break;
  const ok = passes(tMs);
  if (ok && (!best || ok.score > best.score)) best = { tMs, ...ok };
 }
 if (!best) return null;
 let wStart = best.tMs, wEnd = best.tMs, allDay = true;
 for (let t = best.tMs - step; t >= startMs && best.tMs - t <= 12 * 3600000; t -= step) { if (!passes(t)) break; wStart = t; }
 for (let t = best.tMs + step; t <= best.tMs + 24 * 3600000; t += step) { if (!passes(t)) { allDay = false; break; } wEnd = t; }
 const eventEndMs = allDay ? best.tMs + 23 * 3600000 : Math.max(best.tMs + 3600000, wEnd);
 const detail = resolved.length === 1 ? `${best.matched[0].target.name || r.targetQuery} peaks at ${best.matched[0].h.alt.toFixed(0)}° ${best.matched[0].h.compass}` : `${best.matched.map((m) => m.target.name).slice(0, 3).join(", ")}${best.matched.length > 3 ? "…" : ""} (${best.matched.length}/${resolved.length} visible, min ${best.minAlt.toFixed(0)}°)`;
 return { windowStartMs: wStart, peakMs: best.tMs, eventStartMs: best.tMs, eventEndMs, durationHours: Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (allDay ? 24 : (wEnd - wStart) / 3600000) || 2)), detail, weatherUncertain: best.env.weatherUncertain, cloudPct: best.env.slot ? best.env.cloudPct : null, matchedTargets: best.matched.map((m) => mapTgt(m.target, m.h, m.pos)), location: loc };
}
export function computeVisibleCountWindow(r, loc, bortle, startMs, nowMs, cats, dynEv, wp, settings, { scanDays = SCAN_DAYS_BY_TRIGGER.visible_count, selectWeatherFn = null } = {}) {
 const minCount = Math.max(1, Math.min(50, Math.round(Number(r.minCount) || 3))), cat = r.category || "any", step = 60 * 60000, tw = normalizeTimeWindow(r.timeWindow);
 const effDays = Math.max(1, Math.min(365, Number(scanDays) || 14));
 const pool = (cat === "events" || cat === "any") ? buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents: dynEv, days: effDays + 6 }) : [];
 const evalAt = (tMs) => {
  const dt = new Date(tMs);
  if (tw.enabled && !isMinutesInTimeWindow(getLocalMinutesOfDay(dt, locOff(dt, loc)), tw)) return null;
  const env = getLimForDate(dt, loc, bortle, r.useLightSettings, wp, nowMs, settings, selectWeatherFn);
  if (r.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) return null;
  const isDay = env.sunAlt > -6;
  if (cat !== "events" && cat !== "any" && isDay) return null;
  let count = 0; const limMag = r.useLightSettings ? env.lim.nelm : 6.2, sample = [];
  if ((!isDay || cat === "planets") && (cat === "planets" || cat === "any")) for (const p of planetPositions(dt)) if (p.mag <= limMag) { const h = equatorialToHorizontal(p.ra, p.dec, loc.lat, loc.lon, dt); if (isInSkyRegion(h.az, h.alt, r.skyRegion)) { count++; if (sample.length < 5) sample.push(mapTgt(p, h, p)); } }
  if (!isDay && (cat === "dsos" || cat === "any")) for (const d of cats?.dsos || []) if ((d.mag ?? 9.5) <= limMag) { const h = equatorialToHorizontal(d.ra, d.dec, loc.lat, loc.lon, dt); if (isInSkyRegion(h.az, h.alt, r.skyRegion)) { count++; if (sample.length < 5) sample.push(mapTgt(d, h, d)); } }
  if (cat === "events" || cat === "any") for (const ev of pool) {
   if ((cat === "any" && ev.eventType === "planet_highlight") || (isDay && ev.eventType !== "solar_eclipse")) continue;
   const evVis = evaluateEventVisibility(ev, dt, { lat: loc.lat, lon: loc.lon, lim: env.lim, horizonOn: true, weatherOn: Boolean(r.useLightSettings && env.slot), cloudCoverPct: env.cloudPct });
   if (evVis.visible && evVis.pos && isInSkyRegion(evVis.az, evVis.alt, r.skyRegion)) { count++; if (sample.length < 5) sample.push({ name: ev.name || "Event", kind: "event", id: ev.id || null, ra: evVis.pos.ra ?? null, dec: evVis.pos.dec ?? null, alt: evVis.alt, az: evVis.az, compass: evVis.compass || "" }); }
  }
  return { count, env, sample };
 };
 for (let tMs = startMs; tMs <= startMs + effDays * 86400000; tMs += step) {
  const first = evalAt(tMs);
  if (!first || first.count < minCount) continue;
  let wEnd = tMs, allDay = true;
  for (let t = tMs + step; t <= tMs + 24 * 3600000; t += step) { const nx = evalAt(t); if (!nx || nx.count < minCount) { allDay = false; break; } wEnd = t; }
  const eventEndMs = allDay ? tMs + 23 * 3600000 : Math.max(tMs + 3600000, wEnd + step);
  return { windowStartMs: tMs, peakMs: tMs, eventStartMs: tMs, eventEndMs, durationHours: Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (eventEndMs - tMs) / 3600000)), detail: `${first.count} visible ${cat === "any" ? "objects/events" : cat} match criteria`, weatherUncertain: first.env.weatherUncertain, cloudPct: first.env.slot ? first.env.cloudPct : null, matchedTargets: first.sample, location: loc };
 }
 return null;
}
export function computeEventWindow(r, loc, bortle, startMs, nowMs, dynEv, wp, settings, unifiedCache = null, { scanDays = SCAN_DAYS_BY_TRIGGER.event_best_vis, selectWeatherFn = null } = {}) {
 const tw = normalizeTimeWindow(r.timeWindow), effDays = Math.max(1, Math.min(365, Number(scanDays) || 180));
 const all = unifiedCache || buildUnifiedEvents(new Date(startMs), { lat: loc.lat, lon: loc.lon, dynamicEvents: dynEv, startDate: new Date(startMs - 48 * 3600000), days: effDays + 2 });
 const q = String(r.eventQuery || "").trim(), matches = q ? searchEvents(all, q, { limit: 25 }) : all, maxH = startMs + effDays * 86400000;
 for (const ev of matches) {
  const baseMs = ev.date ? ev.date.getTime() : startMs + 3600000;
  if (baseMs > maxH) continue;
  let dur = Math.min(MAX_TTL_HOURS, Math.max(MIN_TTL_HOURS, Number(ev.windowHours || 3))), actMs = baseMs;
  if (ev.eventType === "solar_eclipse") { const ec = findLocalSolarEclipse(ev.date || new Date(baseMs), loc.lat, loc.lon); if (ec.visibleLocally) actMs = ec.localPeakDate.getTime(); dur = 2.5; }
  else if (ev.eventType === "lunar_eclipse") { const le = findLocalLunarEclipse(ev.date || new Date(baseMs), loc.lat, loc.lon); if (le.visibleLocally) actMs = le.localPeakDate.getTime(); dur = 4; }
  const evEndMs = actMs + dur * 3600000;
  if (evEndMs <= startMs) continue;
  const ongoing = actMs < startMs;
  if (ongoing && Number(r.searchAfterMs || 0) > actMs) continue;
  const baseEnv = getLimForDate(new Date(ongoing ? startMs : actMs), loc, bortle, r.useLightSettings, wp, nowMs, settings, selectWeatherFn);
  const vis = evaluateEventForLocation(ev, { lat: loc.lat, lon: loc.lon, lim: baseEnv.lim, horizonOn: true, equipmentMode: loc.equipmentMode });
  if (!vis.visible) continue;
  let notifyAtMs = actMs, eventStartMs = actMs, remDur = dur;
  if (r.triggerType === "event_best_vis" && ev.eventType !== "solar_eclipse" && ev.eventType !== "lunar_eclipse") {
   const s0 = Math.max(startMs, ev.eventType === "comet" ? startMs : actMs - Math.min(72, dur) * 1800000), s1 = Math.min(maxH, ev.eventType === "comet" ? startMs + 30 * 86400000 : evEndMs);
   let best = null;
   for (let tMs = s0; tMs <= s1; tMs += 30 * 60000) {
    const dt = new Date(tMs), off = locOff(dt, loc);
    if (tw.enabled && !isMinutesInTimeWindow(getLocalMinutesOfDay(dt, off), tw)) continue;
    const env = getLimForDate(dt, loc, bortle, r.useLightSettings, wp, nowMs, settings, selectWeatherFn);
    if ((r.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) || (ev.eventType !== "season" && env.sunAlt > -6)) continue;
    const pos = resolveEventPosition(ev, dt);
    if (!pos) continue;
    const h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, dt, true, { ofDate: ev.eventType === "moon_phase" || ev.eventType === "season" });
    if (!isInSkyRegion(h.az, h.alt, r.skyRegion)) continue;
    const score = h.alt - Math.max(0, 18 + env.sunAlt) * 0.6 - env.cloudPct * 0.2;
    if (!best || score > best.score) best = { tMs, h, pos, env, score };
   }
   if (!best) continue;
   return { windowStartMs: best.tMs, peakMs: best.tMs, eventStartMs: best.tMs, notifyAtMs: best.tMs, eventEndMs: Math.max(best.tMs + 3600000, Math.min(evEndMs, best.tMs + 4 * 3600000)), durationHours: Math.min(MAX_TTL_HOURS, Math.max(MIN_TTL_HOURS, 4)), detail: `${ev.name} peaks at ${best.h.alt.toFixed(0)}° ${best.h.compass}`, weatherUncertain: best.env.weatherUncertain, cloudPct: best.env.slot ? best.env.cloudPct : null, matchedTargets: [{ name: ev.name, kind: "event", id: ev.id || null, ra: best.pos.ra, dec: best.pos.dec, alt: best.h.alt, az: best.h.az, compass: best.h.compass }], location: loc };
  }
  if (ongoing) { notifyAtMs = startMs; eventStartMs = startMs; remDur = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (evEndMs - startMs) / 3600000)); }
  else if (r.triggerType === "event_before") { const lm = Math.max(5, Number(r.leadMinutes) || 30) * 60000; notifyAtMs = Math.max(startMs, actMs - lm); remDur = Math.min(MAX_TTL_HOURS, Math.max(1, dur + lm / 3600000)); }
  const cDt = new Date(eventStartMs), off = locOff(cDt, loc);
  if (tw.enabled) {
   if (!isMinutesInTimeWindow(getLocalMinutesOfDay(cDt, off), tw)) continue;
   const cl = clampWakeIntoTimeWindow(notifyAtMs, eventStartMs, off, tw);
   if (cl === null) continue;
   notifyAtMs = Math.max(startMs, cl);
  }
  const pos = resolveEventPosition(ev, cDt); let h = null;
  if (pos) { h = equatorialToHorizontal(pos.ra, pos.dec, loc.lat, loc.lon, cDt, true, { ofDate: ev.eventType === "solar_eclipse" || ev.eventType === "lunar_eclipse" || ev.eventType === "moon_phase" || ev.eventType === "season" }); if (!isInSkyRegion(h.az, h.alt, r.skyRegion)) continue; }
  const env = getLimForDate(cDt, loc, bortle, r.useLightSettings, wp, nowMs, settings, selectWeatherFn);
  if (r.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) continue;
  return { windowStartMs: eventStartMs, peakMs: eventStartMs, eventStartMs, notifyAtMs, eventEndMs: evEndMs, durationHours: remDur, detail: `${ev.name} (${vis.compass || "visible"})`, weatherUncertain: env.weatherUncertain, cloudPct: env.slot ? env.cloudPct : null, matchedTargets: pos && h ? [{ name: ev.name, kind: "event", id: ev.id || null, ra: pos.ra, dec: pos.dec, alt: h.alt, az: h.az, compass: h.compass }] : [], location: loc };
 }
 return null;
}
/** Unified single-window computation shared by backend reminders and standalone planner. */
export function computeNextWindow(query, { startMs = null, nowMs = Date.now(), settings = {}, cats = null, dynamicEvents = null, weatherPayload = null, unifiedCache = null, scanDays = null, selectWeatherFn = null, searchObjectsFn = defaultSearch } = {}) {
 const loc = resolveReminderLocation(query, settings);
 if (!loc) return null;
 const rb = optNum(query.bortle), bortle = rb !== null ? Math.max(1, Math.min(9, Math.round(rb))) : loc.bortle;
 const s0 = Number.isFinite(startMs) ? startMs : Math.max(nowMs + 60000, Number(query.searchAfterMs || 0));
 const days = Number.isFinite(scanDays) && scanDays > 0 ? Math.max(1, Math.min(365, scanDays)) : (SCAN_DAYS_BY_TRIGGER[query.triggerType] || 180);
 const res = query.triggerType === "object_best_vis" ? computeTargetWindow(query, loc, bortle, s0, nowMs, cats, weatherPayload, settings, { scanDays: days, selectWeatherFn, searchObjectsFn }) : query.triggerType === "visible_count" ? computeVisibleCountWindow(query, loc, bortle, s0, nowMs, cats, dynamicEvents, weatherPayload, settings, { scanDays: days, selectWeatherFn }) : computeEventWindow(query, loc, bortle, s0, nowMs, dynamicEvents, weatherPayload, settings, unifiedCache, { scanDays: days, selectWeatherFn });
 if (!res) return null;
 if (query.recurrence === "until_date" && query.untilIso) { const u = parseUntilMs(query.untilIso); if (Number.isFinite(u) && res.eventStartMs > u) return null; }
 return res;
}
