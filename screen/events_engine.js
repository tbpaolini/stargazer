/**
 * @file Timezone resolution, date formatting, unified astronomical events engine
 * (merging static ephemeris with USNO eclipses/phases/seasons and COBS bright comets),
 * visibility evaluation, optimal viewing location finder, and event search.
 */
import {
 equatorialToHorizontal,
 sunPosition,
 moonPosition,
 planetPositions,
 cometPosition,
 upcomingEvents,
 findLocalSolarEclipse,
 findGreatestSolarEclipsePoint,
 findLocalLunarEclipse,
 gmst,
 julianDate,
 PERIODIC_COMETS
} from "./astro.js";
/**
 * @file Timezone resolution, date formatting, unified astronomical events engine
 * (merging static ephemeris with USNO eclipses/phases/seasons and COBS bright comets),
 * visibility evaluation, optimal viewing location finder, and event search.
 */
import { normalizeSearchText, damerauLevenshtein } from "./search_utils.js";
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/**
 * Check whether a string is a valid non-Etc IANA timezone identifier (e.g., "America/Sao_Paulo").
 * @param {unknown} tz Candidate timezone string.
 * @returns {boolean} True when reliable IANA timezone.
 */
export function isReliableIanaTz(tz) {
 if (typeof tz !== "string") return false;
 const s = tz.trim();
 if (!s || !s.includes("/")) return false;
 if (/^(?:etc\/gmt|etc\/utc|etc\/uct|etc\/greenwich|etc\/universal|etc\/zulu)/i.test(s)) return false;
 return true;
}
function clampRefDateForIntl(refDate) {
 const d = refDate instanceof Date && !Number.isNaN(refDate.getTime()) ? refDate : new Date();
 const yr = d.getUTCFullYear();
 const curYr = new Date().getUTCFullYear();
 if (yr >= 1970 && yr <= curYr + 5) return d;
 const mon = d.getUTCMonth();
 let day = d.getUTCDate();
 const isLeap = curYr % 4 === 0 && (curYr % 100 !== 0 || curYr % 400 === 0);
 if (mon === 1 && day === 29 && !isLeap) day = 28;
 return new Date(Date.UTC(curYr, mon, day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
}
/**
 * Resolve UTC offset in minutes for an IANA timezone at a reference date (DST-aware).
 * @param {string} ianaTz IANA timezone name.
 * @param {Date} [refDate=new Date()] Reference timestamp.
 * @returns {number|null} Offset in minutes east of UTC, or null if invalid.
 */
export function resolveIanaOffsetMinutes(ianaTz, refDate = new Date()) {
 if (!isReliableIanaTz(ianaTz)) return null;
 try {
  const safeDate = clampRefDateForIntl(refDate);
  const parts = new Intl.DateTimeFormat("en-US", {
   timeZone: ianaTz.trim(),
   timeZoneName: "shortOffset"
  }).formatToParts(safeDate);
  const tzPart = parts.find((p) => p.type === "timeZoneName")?.value;
  if (!tzPart) return null;
  if (tzPart === "GMT" || tzPart === "UTC") return 0;
  const m = tzPart.match(/^(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?$/);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3] || "0", 10));
 } catch {
  return null;
 }
}
/**
 * Resolve active display timezone offset and label from user/location/utc/custom mode.
 * @param {string} [mode="user"] Timezone mode ("user"|"location"|"utc"|"custom").
 * @param {number} [customOffsetMin=0] Custom UTC offset in minutes.
 * @param {string|null} [locationTz=null] Location IANA timezone if available.
 * @param {Date} [refDate=new Date()] Reference timestamp.
 * @returns {{offsetMin:number,label:string,iana:string|null}} Resolved timezone info.
 */
export function resolveTzInfo(mode = "user", customOffsetMin = 0, locationTz = null, refDate = new Date()) {
 const m = String(mode || "user").toLowerCase();
 if (m === "utc") return { offsetMin: 0, fallbackToUtc: false, ianaTz: "UTC" };
 if (m === "location") {
  const off = resolveIanaOffsetMinutes(locationTz, refDate);
  if (off !== null) return { offsetMin: off, fallbackToUtc: false, ianaTz: locationTz.trim() };
  return { offsetMin: 0, fallbackToUtc: true, ianaTz: null };
 }
 if (m === "custom") {
  const val = Math.round(Number(customOffsetMin) || 0);
  return { offsetMin: Math.max(-720, Math.min(840, val)), fallbackToUtc: false, ianaTz: null };
 }
 const d = refDate instanceof Date && !Number.isNaN(refDate.getTime()) ? refDate : new Date();
 return { offsetMin: -d.getTimezoneOffset(), fallbackToUtc: false, ianaTz: null };
}
/**
 * Return only the resolved UTC offset in minutes for the given timezone mode.
 * @param {string} [mode="user"] Timezone mode.
 * @param {number} [customOffsetMin=0] Custom offset in minutes.
 * @param {string|null} [locationTz=null] Location IANA timezone.
 * @param {Date} [refDate=new Date()] Reference date.
 * @returns {number} UTC offset in minutes.
 */
export function resolveTzOffsetMinutes(mode = "user", customOffsetMin = 0, locationTz = null, refDate = new Date()) {
 return resolveTzInfo(mode, customOffsetMin, locationTz, refDate).offsetMin;
}
/**
 * Format a UTC offset in minutes as "UTC" or "UTC±HH" / "UTC±HH:MM".
 * @param {number} offsetMin Offset in minutes east of UTC.
 * @returns {string} Formatted offset string.
 */
export function formatUtcOffset(offsetMin) {
 const mins = Math.round(Number(offsetMin) || 0);
 if (mins === 0) return "UTC";
 const sign = mins < 0 ? "-" : "+";
 const abs = Math.abs(mins);
 const h = String(Math.floor(abs / 60)).padStart(2, "0");
 const m = String(abs % 60).padStart(2, "0");
 return `UTC${sign}${h}:${m}`;
}
/**
 * Format a compact display label for a timezone offset and mode.
 * @param {number} offsetMin Offset in minutes.
 * @param {string} [mode="user"] Timezone mode.
 * @returns {string} Label string.
 */
export function formatTzLabel(offsetMin, mode = "user") {
 if (mode === "utc") return "UTC";
 return formatUtcOffset(offsetMin);
}
/**
 * Parse a user-entered UTC offset string (e.g., "-3", "UTC+5:30", "GMT-0400") into minutes.
 * @param {string} str Raw offset string.
 * @returns {number|null} Offset in minutes, or null if invalid.
 */
export function parseCustomTzString(str) {
 const raw = String(str || "").trim().toUpperCase();
 if (!raw) return null;
 if (raw === "UTC" || raw === "GMT" || raw === "Z") return 0;
 const m = raw.match(/^(?:UTC|GMT)?\s*([+-])?\s*(\d{1,2})(?::?(\d{2}))?$/);
 if (!m) return null;
 if (!m[1] && Number(m[2]) !== 0) return null;
 const sign = m[1] === "-" ? -1 : 1;
 const hrs = parseInt(m[2], 10);
 const mins = parseInt(m[3] || "0", 10);
 if (hrs > 14 || mins >= 60) return null;
 const total = sign * (hrs * 60 + mins);
 if (total < -720 || total > 840) return null;
 return total;
}
function shiftedUtcParts(date, offsetMin) {
 const d = new Date(date.getTime() + (Number(offsetMin) || 0) * 60000);
 return {
  y: d.getUTCFullYear(),
  mon: d.getUTCMonth(),
  day: d.getUTCDate(),
  h: d.getUTCHours(),
  min: d.getUTCMinutes(),
  s: d.getUTCSeconds()
 };
}
/**
 * Format a Date into a human-readable date/time string shifted by `offsetMin`.
 * @param {Date} date UTC Date to format.
 * @param {number} [offsetMin=0] Display UTC offset in minutes.
 * @param {object} [opts] Formatting flags (`includeYear`, `includeTime`, `tzLabel`, `short`).
 * @returns {string} Formatted date/time string.
 */
export function formatDateTimeInTz(
 date,
 offsetMin = 0,
 { includeDate = true, includeTime = true, includeYear = false } = {}
) {
 if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "—";
 const p = shiftedUtcParts(date, offsetMin);
 const pad = (n) => String(n).padStart(2, "0");
 const datePart = includeYear
  ? `${SHORT_MONTHS[p.mon]} ${p.day}, ${p.y}`
  : `${SHORT_MONTHS[p.mon]} ${p.day}`;
 const timePart = `${pad(p.h)}:${pad(p.min)}`;
 if (includeDate && includeTime) return `${datePart}, ${timePart}`;
 if (includeDate) return datePart;
 return timePart;
}
/**
 * Format a Date as `YYYY-MM-DDTHH:MM` suitable for `<input type="datetime-local">` in a given offset.
 * @param {Date} date UTC Date instance.
 * @param {number} [offsetMin=0] Display UTC offset in minutes.
 * @returns {string} Local datetime input value.
 */
export function toDatetimeInputInTz(date, offsetMin = 0) {
 if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
 const p = shiftedUtcParts(date, offsetMin);
 const pad = (n) => String(n).padStart(2, "0");
 return `${String(p.y).padStart(4, "0")}-${pad(p.mon + 1)}-${pad(p.day)}T${pad(p.h)}:${pad(p.min)}`;
}
/**
 * Parse a `YYYY-MM-DDTHH:MM` input value in the given UTC offset back into a UTC Date.
 * @param {string} valStr Input string.
 * @param {number} [offsetMin=0] Offset in minutes east of UTC.
 * @returns {Date|null} Parsed UTC Date or null if invalid.
 */
export function parseDatetimeInputInTz(valStr, offsetMin = 0) {
 const m = String(valStr || "")
  .trim()
  .match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
 if (!m) return null;
 const [, yr, mo, dy, hr, mi, sc = "0"] = m;
 const utcMs =
  Date.UTC(Number(yr), Number(mo) - 1, Number(dy), Number(hr), Number(mi), Number(sc)) -
  (Number(offsetMin) || 0) * 60000;
 const d = new Date(utcMs);
 return Number.isNaN(d.getTime()) ? null : d;
}
function slugify(str) {
 return normalizeSearchText(str).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
}
function lunarEclipseReason(ev, fallback = "Moon Above Horizon") {
 return ev.lunarPhase === "total"
  ? "Total (Blood Moon)"
  : ev.lunarPhase === "partial"
  ? `Partial (${Math.round((ev.maxUmbralObs || 0) * 100)}% umbra)`
  : ev.lunarPhase === "penumbral"
  ? `Penumbral (${Math.round((ev.maxPenumbralObs || 0) * 100)}%)`
  : fallback;
}
/**
 * Build a unified, deduplicated, chronologically sorted list of celestial events
 * by combining offline ephemeris events with cached USNO eclipses/phases/seasons
 * and COBS bright comets.
 * @param {Date} [centerDate=new Date()] Anchor date.
 * @param {object} [opts] Location, lookback/lookahead window, and dynamic `eventsCache`.
 * @returns {Array<object>} Unified event list.
 */
export function buildUnifiedEvents(
 refDate = new Date(),
 { lat = 0, lon = 0, dynamicEvents = null, days = 180, startDate = null } = {}
) {
 const refMs = refDate.getTime();
 const minMs = startDate instanceof Date && !Number.isNaN(startDate.getTime()) ? startDate.getTime() : refMs - 7 * 86400000;
 const maxMs = startDate instanceof Date && !Number.isNaN(startDate.getTime()) ? minMs + days * 86400000 : refMs + days * 86400000;
 const spanDays = Math.max(1, Math.min(732, Math.ceil((maxMs - minMs) / 86400000)));
 const base = upcomingEvents(new Date(minMs), spanDays, lat, lon);
 const events = [];
 const seenTimed = [];
 const seenComets = new Set();
 const isDupTimed = (type, tMs) =>
  seenTimed.some((x) => x.eventType === type && Math.abs(x.timeMs - tMs) < (type.includes("eclipse") ? 24 : 18) * 3600000);
 const pushUniqueTimed = (ev) => {
  const t = ev.date ? ev.date.getTime() : null;
  if (t != null && ["moon_phase", "season", "solar_eclipse", "lunar_eclipse"].includes(ev.eventType)) {
   if (isDupTimed(ev.eventType, t)) return;
   seenTimed.push({ eventType: ev.eventType, timeMs: t });
  }
  events.push(ev);
 };
 // Prefer USNO eclipses, seasons, moon phases & COBS comets first so DB records win dedup
 if (dynamicEvents) {
  for (const ec of dynamicEvents.eclipses || []) {
   const dt = new Date(ec.dateIso);
   const ms = dt.getTime();
   if (Number.isNaN(ms) || ms < minMs || ms > maxMs) continue;
   const isLunar = /lunar/i.test(ec.name || "");
   let evDate = dt, extra = {}, sumSuffix = `${ec.name} on ${ec.dateIso.slice(0, 10)} UTC (USNO ephemeris).`;
   if (!isLunar) {
    const locEc = findLocalSolarEclipse(dt, lat, lon);
    evDate = locEc.visibleLocally ? locEc.localPeakDate : locEc.geocentricPeakDate;
    const pct = Math.round(locEc.maxObscuration * 100);
    extra = {
     visibleLocally: locEc.visibleLocally,
     maxObscuration: locEc.maxObscuration,
     isTotal: locEc.isTotal,
     isAnnular: locEc.isAnnular,
     geocentricDate: locEc.geocentricPeakDate
    };
    sumSuffix = `${ec.name} — ${locEc.visibleLocally ? `${pct}% ${locEc.isTotal ? "total" : locEc.isAnnular ? "annular" : "partial"} from your location` : "not visible from active location"} (USNO ephemeris).`;
   }
   const pos = isLunar ? moonPosition(evDate) : sunPosition(evDate);
   pushUniqueTimed({
    kind: "event",
    eventType: isLunar ? "lunar_eclipse" : "solar_eclipse",
    id: `event:eclipse:${ec.dateIso.slice(0, 10)}`,
    name: ec.name,
    date: evDate,
    dateIso: evDate.toISOString(),
    windowHours: 6,
    ra: pos.ra,
    dec: pos.dec,
    hasPosition: true,
    mag: isLunar ? -12.0 : -26.7,
    ...extra,
    summary: sumSuffix,
    source: "U.S. Naval Observatory (aa.usno.navy.mil)"
   });
  }
  for (const mp of dynamicEvents.moonPhases || []) {
   const dt = new Date(mp.dateIso);
   const ms = dt.getTime();
   if (Number.isNaN(ms) || ms < minMs || ms > maxMs) continue;
   const pos = moonPosition(dt);
   pushUniqueTimed({
    kind: "event",
    eventType: "moon_phase",
    id: `event:moon:${slugify(mp.name)}:${mp.dateIso.slice(0, 10)}`,
    name: mp.name,
    date: dt,
    dateIso: mp.dateIso,
    windowHours: 24,
    ra: pos.ra,
    dec: pos.dec,
    hasPosition: true,
    mag: -12.0,
    summary: `Lunar phase (${mp.name}) peaking ${mp.dateIso.slice(0, 16).replace("T", " ")} UTC.`,
    source: "U.S. Naval Observatory (aa.usno.navy.mil)"
   });
  }
  for (const sea of dynamicEvents.seasons || []) {
   const dt = new Date(sea.dateIso);
   const ms = dt.getTime();
   if (Number.isNaN(ms) || ms < minMs || ms > maxMs) continue;
   const pos = sunPosition(dt);
   pushUniqueTimed({
    kind: "event",
    eventType: "season",
    id: `event:season:${slugify(sea.name)}:${sea.dateIso.slice(0, 10)}`,
    name: sea.name,
    date: dt,
    dateIso: sea.dateIso,
    windowHours: 24,
    ra: pos.ra,
    dec: pos.dec,
    hasPosition: true,
    mag: -26.7,
    summary: `Astronomical ${sea.name} at ${sea.dateIso.slice(0, 16).replace("T", " ")} UTC.`,
    source: "U.S. Naval Observatory (aa.usno.navy.mil)"
   });
  }
  for (const cm of dynamicEvents.comets || []) {
   seenComets.add(slugify(cm.designation || cm.name));
   seenComets.add(slugify(cm.name));
   const pos = cm.orbit ? cometPosition(cm.orbit, refDate) : null;
   const ra = pos ? pos.ra : Number.isFinite(cm.ra) ? cm.ra : null;
   const dec = pos ? pos.dec : Number.isFinite(cm.dec) ? cm.dec : null;
   const dispName = /^comet\s/i.test(cm.name || "") ? cm.name : `Comet ${cm.name}`;
   const mag = Number.isFinite(cm.mag) ? cm.mag : pos?.mag ?? null;
   const perihMs = cm.perihelion ? Date.parse(cm.perihelion) : NaN;
   const perihDate = Number.isFinite(perihMs) ? new Date(perihMs) : null;
   events.push({
    kind: "event",
    eventType: "comet",
    id: `event:comet:${slugify(cm.name)}`,
    name: dispName,
    designation: cm.designation || cm.name || "",
    alts: cm.designation && cm.designation !== cm.name ? cm.designation : "",
    orbit: cm.orbit || null,
    date: perihDate,
    dateIso: perihDate ? perihDate.toISOString() : "",
    windowHours: 720,
    ra,
    dec,
    distAU: pos?.distAU ?? null,
    helioAU: pos?.helioAU ?? null,
    elongationDeg: pos?.elongationDeg ?? null,
    phaseDeg: pos?.phaseDeg ?? null,
    tailPaDeg: pos?.tailPaDeg ?? null,
    hasPosition: Number.isFinite(ra) && Number.isFinite(dec),
    mag,
    summary: `Active observed comet at ~mag ${mag ?? "?"}${pos ? ` (${pos.distAU} AU from Earth)` : ""}${
     cm.perihelion ? `, perihelion ${cm.perihelion.slice(0, 10)}` : ""
    }.`,
    source: "COBS Comet Observation Database (cobs.si)"
   });
  }
 }
 for (const ec of base.eclipses || []) {
  const isLunar = ec.kind === "lunar_eclipse";
  let evDate = ec.date, evName = ec.name, extra = {}, sum = `${ec.name} on ${ec.date.toISOString().slice(0, 10)} UTC (computed from lunar node geometry).`;
  if (isLunar) {
   const locEc = findLocalLunarEclipse(ec.date, lat, lon);
   if (locEc.maxPhase === "none") continue;
   evDate = locEc.visibleLocally ? locEc.localPeakDate : locEc.geocentricPeakDate;
   evName = locEc.maxPhase === "total" ? "Total Lunar Eclipse" : locEc.maxPhase === "partial" ? "Partial Lunar Eclipse" : "Penumbral Lunar Eclipse";
   extra = {
    visibleLocally: locEc.visibleLocally,
    lunarPhase: locEc.maxPhase,
    localLunarPhase: locEc.localMaxPhase,
    maxUmbralObs: locEc.maxUmbralObs,
    maxUmbralMag: locEc.maxUmbralMag,
    maxPenumbralObs: locEc.maxPenumbralObs,
    geocentricDate: locEc.geocentricPeakDate
   };
   const depthTxt = locEc.maxPhase === "total"
    ? `total Blood Moon (umbral mag ${locEc.maxUmbralMag.toFixed(2)})`
    : locEc.maxPhase === "partial"
    ? `${Math.round(locEc.maxUmbralObs * 100)}% partial umbra`
    : `${Math.round(locEc.maxPenumbralObs * 100)}% penumbral`;
   sum = `${evName} (${depthTxt}) — ${locEc.visibleLocally ? "visible from your location" : "below horizon during eclipse"}.`;
  } else {
   const locEc = findLocalSolarEclipse(ec.date, lat, lon);
   evDate = locEc.visibleLocally ? locEc.localPeakDate : locEc.geocentricPeakDate;
   const pct = Math.round(locEc.maxObscuration * 100);
   extra = {
    visibleLocally: locEc.visibleLocally,
    maxObscuration: locEc.maxObscuration,
    isTotal: locEc.isTotal,
    isAnnular: locEc.isAnnular,
    geocentricDate: locEc.geocentricPeakDate
   };
   sum = `${ec.name} — ${locEc.visibleLocally ? `${pct}% ${locEc.isTotal ? "total" : locEc.isAnnular ? "annular" : "partial"} from your location` : "not visible from active location"}.`;
  }
  const pos = isLunar ? moonPosition(evDate) : sunPosition(evDate);
  const iso = evDate.toISOString();
  pushUniqueTimed({
   kind: "event",
   eventType: ec.kind,
   id: `event:eclipse:${ec.kind}:${iso.slice(0, 10)}`,
   name: evName,
   date: evDate,
   dateIso: iso,
   windowHours: 6,
   ra: pos.ra,
   dec: pos.dec,
   hasPosition: true,
   mag: isLunar ? -12.0 : -26.7,
   ...extra,
   summary: sum,
   source: "Built-in Meeus Eclipse Ephemeris"
  });
 }
 for (const pc of PERIODIC_COMETS) {
  const desigKey = slugify(pc.designation);
  const shortDesig = desigKey.split("-")[0];
  if (seenComets.has(desigKey) || [...seenComets].some((k) => k === shortDesig || k.startsWith(`${shortDesig}-`))) continue;
  const pos = cometPosition(pc.orbit, refDate);
  if (!pos || pos.mag > 16.5) continue;
  const periodDays = 365.256898 * Math.pow(pc.orbit.q / (1 - pc.orbit.e), 1.5);
  const cycles = Math.round((refMs / 86400000 + 2440587.5 - pc.orbit.tpJd) / periodDays);
  const nearestPerihMs = ((pc.orbit.tpJd + cycles * periodDays) - 2440587.5) * 86400000;
  const perihDate = new Date(nearestPerihMs);
  events.push({
   kind: "event",
   eventType: "comet",
   id: `event:comet:${desigKey}`,
   name: `Comet ${pc.name}`,
   designation: pc.designation,
   alts: pc.name,
   orbit: pc.orbit,
   date: perihDate,
   dateIso: perihDate.toISOString(),
   windowHours: 720,
   ra: pos.ra,
   dec: pos.dec,
   distAU: pos.distAU,
   helioAU: pos.helioAU,
   elongationDeg: pos.elongationDeg,
   phaseDeg: pos.phaseDeg,
   tailPaDeg: pos.tailPaDeg,
   hasPosition: true,
   mag: pos.mag,
   summary: `Periodic comet (${pc.designation}) computed from orbital elements (~mag ${pos.mag}, nearest perihelion ${perihDate.toISOString().slice(0, 10)}).`,
   source: "Built-in Periodic Comet Ephemeris"
  });
 }
 for (const mp of base.moonPhases) {
  const pos = moonPosition(mp.date);
  const iso = mp.date.toISOString();
  pushUniqueTimed({
   kind: "event",
   eventType: "moon_phase",
   id: `event:moon:${slugify(mp.name)}:${iso.slice(0, 10)}`,
   name: mp.name,
   date: mp.date,
   dateIso: iso,
   windowHours: 24,
   ra: pos.ra,
   dec: pos.dec,
   hasPosition: true,
   mag: -12.0,
   summary: `Lunar phase (${mp.name}) computed from Meeus lunar ephemeris.`,
   source: "Built-in Meeus Ephemeris"
  });
 }
 for (const sh of base.showers) {
  const iso = sh.date.toISOString();
  pushUniqueTimed({
   kind: "event",
   eventType: "meteor_shower",
   id: `event:meteor:${slugify(sh.name)}:${iso.slice(0, 4)}`,
   name: `${sh.name} Meteor Shower`,
   shortName: sh.name,
   date: sh.date,
   dateIso: iso,
   activeBeforeHours: (sh.activeBeforeDays || 4) * 24,
   activeAfterHours: (sh.activeAfterDays || 4) * 24,
   windowHours: 96,
   ra: sh.radiantRa,
   dec: sh.radiantDec,
   hasPosition: true,
   zhr: sh.zhr,
   speedKms: sh.speedKms,
   parent: sh.parent,
   mag: 1.5,
   summary: `Annual meteor shower peaking around ${iso.slice(0, 10)} (ZHR ~${sh.zhr}, entry velocity ${sh.speedKms} km/s, parent ${sh.parent}).`,
   source: "Built-in IMO Meteor Shower Calendar"
  });
 }
 for (const s of base.seasons) {
  const pos = sunPosition(s.date);
  const iso = s.date.toISOString();
  pushUniqueTimed({
   kind: "event",
   eventType: "season",
   id: `event:season:${slugify(s.name)}:${iso.slice(0, 10)}`,
   name: s.name,
   date: s.date,
   dateIso: iso,
   windowHours: 24,
   ra: pos.ra,
   dec: pos.dec,
   hasPosition: true,
   mag: -26.7,
   summary: `Solar equinox/solstice marker (${s.name}).`,
   source: "Built-in Solar Ephemeris"
  });
 }
 for (const pl of base.planets) {
  if (pl.elongationDeg < 18 && pl.note === `Too close to Sun (${pl.elongationDeg}°)`) continue;
  if (pl.note === "Normal visibility") continue;
  events.push({
   kind: "event",
   eventType: "planet_highlight",
   id: `event:planet:${slugify(pl.name)}`,
   name: `${pl.name}: ${pl.note}`,
   planetName: pl.name,
   date: new Date(refDate.getTime()),
   dateIso: refDate.toISOString(),
   windowHours: 72,
   ra: pl.ra,
   dec: pl.dec,
   hasPosition: true,
   mag: pl.mag,
   elongationDeg: pl.elongationDeg,
   summary: `${pl.name} highlight — ${pl.note}, mag ${pl.mag}.`,
   source: "Built-in Planetary Ephemeris"
  });
 }
 events.sort((a, b) => {
  const ta = a.date ? a.date.getTime() : refMs + 60 * 86400000;
  const tb = b.date ? b.date.getTime() : refMs + 60 * 86400000;
  return ta - tb;
 });
 return events;
}
/**
 * Resolve an event's equatorial coordinates (RA/Dec) at a given timestamp.
 * @param {object} ev Event record.
 * @param {Date} [atDate=new Date()] Evaluation timestamp.
 * @returns {{ra:number,dec:number,mag?:number}|null} Equatorial position or null.
 */
export function resolveEventPosition(ev, atDate = new Date()) {
 if (!ev) return null;
 if (ev.eventType === "meteor_shower" && Number.isFinite(ev.ra) && Number.isFinite(ev.dec)) {
  return { ra: ev.ra, dec: ev.dec };
 }
 if (ev.eventType === "moon_phase" || ev.eventType === "lunar_eclipse") {
  const m = moonPosition(atDate);
  return { ra: m.ra, dec: m.dec };
 }
 if (ev.eventType === "solar_eclipse" || ev.eventType === "season") {
  const s = sunPosition(atDate);
  return { ra: s.ra, dec: s.dec };
 }
 if (ev.eventType === "planet_highlight") {
  const p = planetPositions(atDate).find(
   (x) => x.name === ev.planetName || ev.name?.startsWith(x.name)
  );
  if (p) return { ra: p.ra, dec: p.dec, mag: p.mag };
 }
 if (ev.eventType === "comet" && ev.orbit) {
  const cPos = cometPosition(ev.orbit, atDate);
  if (cPos) return cPos;
 }
 if (Number.isFinite(ev.ra) && Number.isFinite(ev.dec)) {
  return { ra: ev.ra, dec: ev.dec };
 }
 return null;
}
/**
 * Evaluate whether an event is currently active, upcoming, and visible from a
 * specific observer location, horizon setting, and limiting magnitude.
 * @param {object} ev Event record.
 * @param {object} [opts] Observer `lat`, `lon`, `nowDate`, `lim`, and `horizonOn`.
 * @returns {object} Visibility status, altitude, azimuth, and explanatory reason.
 */
export function evaluateEventVisibility(
 ev,
 atDate = new Date(),
 { lat = 0, lon = 0, lim = { nelm: 6.2, daylightFactor: 0 }, horizonOn = true, weatherOn = false, cloudCoverPct = 0 } = {}
) {
 const pos = resolveEventPosition(ev, atDate);
 const diffHours = ev.date ? (atDate.getTime() - ev.date.getTime()) / 3600000 : 0;
 let activeNow = false;
 let peakProximity = 1;
 if (ev.eventType === "comet" || ev.eventType === "planet_highlight") {
  activeNow = Boolean(pos);
 } else if (ev.date != null && (ev.activeBeforeHours != null || ev.activeAfterHours != null)) {
  const bH = ev.activeBeforeHours ?? 96;
  const aH = ev.activeAfterHours ?? 96;
  activeNow = diffHours >= -bH && diffHours <= aH;
  const span = Math.max(24, diffHours < 0 ? bH : aH);
  peakProximity = activeNow ? Math.max(0.25, 1 - Math.abs(diffHours) / span) : 0;
 } else {
  activeNow = ev.date != null && Math.abs(diffHours) <= (ev.windowHours ?? 24);
 }
 let alt = null;
 let az = null;
 let compass = "";
 if (pos) {
  const h = equatorialToHorizontal(pos.ra, pos.dec, lat, lon, atDate);
  alt = h.alt;
  az = h.az;
  compass = h.compass;
 } else if (ev.eventType === "comet") {
  return { visible: false, activeNow: false, peakProximity: 0, reason: "No Orbital Coords", alt: null, az: null, compass: "", pos: null };
 }
 if (!activeNow) {
  return {
   visible: false,
   activeNow: false,
   peakProximity: 0,
   reason: diffHours < 0 ? "Upcoming" : "Past",
   alt,
   az,
   compass,
   pos
  };
 }
 if (ev.eventType !== "solar_eclipse" && weatherOn && cloudCoverPct > 85) {
  return { visible: false, activeNow, peakProximity, reason: "Overcast", alt, az, compass, pos };
 }
 if (pos && horizonOn && alt <= 0) {
  return { visible: false, activeNow, peakProximity, reason: "Below Horizon", alt, az, compass, pos };
 }
 if (ev.eventType === "meteor_shower") {
  if ((lim?.daylightFactor ?? 0) >= 0.35) {
   return { visible: false, activeNow, peakProximity, reason: "Daylight Glare", alt, az, compass, pos };
  }
  return { visible: true, activeNow, peakProximity, reason: "Active Radiant", alt, az, compass, pos };
 }
 if (ev.eventType === "solar_eclipse") {
  if (ev.visibleLocally === false) {
   return { visible: false, activeNow, peakProximity, reason: "Not visible from location", alt, az, compass, pos };
  }
  const pct = Number.isFinite(ev.maxObscuration) ? ` (${Math.round(ev.maxObscuration * 100)}%)` : "";
  return { visible: true, activeNow, peakProximity, reason: `Above Horizon${pct}`, alt, az, compass, pos };
 }
 if (ev.eventType === "season") {
  return { visible: true, activeNow, peakProximity, reason: "Above Horizon", alt, az, compass, pos };
 }
 if (ev.eventType === "lunar_eclipse") {
  if (horizonOn && ev.visibleLocally === false) {
   return { visible: false, activeNow, peakProximity, reason: "Below horizon during eclipse", alt, az, compass, pos };
  }
  return { visible: true, activeNow, peakProximity, reason: lunarEclipseReason(ev), alt, az, compass, pos };
 }
 if (ev.eventType === "moon_phase") {
  return { visible: true, activeNow, peakProximity, reason: "Moon Above Horizon", alt, az, compass, pos };
 }
 if (ev.eventType === "planet_highlight" || ev.eventType === "comet") {
  const mag = pos?.mag ?? ev.mag;
  const margin = 0.4;
  if (Number.isFinite(mag) && mag > (lim?.nelm ?? 6.2) + margin) {
   return {
    visible: false,
    activeNow,
    peakProximity,
    reason: (lim?.daylightFactor ?? 0) > 0.35 ? "Daylight Glare" : "Too Faint for Filter",
    alt,
    az,
    compass,
    pos
   };
  }
  return { visible: true, activeNow, peakProximity, reason: "Visible", alt, az, compass, pos };
 }
 return { visible: true, activeNow, peakProximity, reason: "Available", alt, az, compass, pos };
}
/**
 * Evaluate an event's visibility specifically at its peak/start timestamp for a given location.
 * @param {object} ev Event record.
 * @param {{lat?:number,lon?:number,lim?:object,horizonOn?:boolean}} [opts] Observer parameters.
 * @returns {object} Visibility summary at event time.
 */
export function evaluateEventForLocation(ev, { lat = 0, lon = 0, lim = { nelm: 6.2 }, horizonOn = true } = {}) {
 const dt = ev.date || new Date();
 const pos = resolveEventPosition(ev, dt);
 let alt = null, az = null, compass = "";
 if (pos && Number.isFinite(pos.ra) && Number.isFinite(pos.dec)) {
  const h = equatorialToHorizontal(pos.ra, pos.dec, lat, lon, dt);
  alt = h.alt; az = h.az; compass = h.compass;
 }
 if (ev.eventType === "solar_eclipse") {
  const vis = Boolean(ev.visibleLocally && (ev.maxObscuration ?? 0) > 0.005);
  const pct = Math.round((ev.maxObscuration || 0) * 100);
  const reason = vis ? (ev.isTotal ? `Totality (${pct}%)` : ev.isAnnular ? `Annular (${pct}%)` : `Partial (${pct}%)`) : "Not visible from location";
  return { visible: vis, activeNow: vis, reason, alt, az, compass, pos };
 }
 if (ev.eventType === "lunar_eclipse") {
  let baseVis = ev.visibleLocally;
  if (typeof baseVis !== "boolean") {
   let maxAlt = alt ?? -90;
   for (const dh of [-2.5, -1, 0, 1, 2.5]) {
    const t = new Date(dt.getTime() + dh * 3600000);
    const m = moonPosition(t);
    maxAlt = Math.max(maxAlt, equatorialToHorizontal(m.ra, m.dec, lat, lon, t).alt);
   }
   baseVis = maxAlt > 0;
  }
  const vis = !horizonOn || baseVis;
  return { visible: vis, activeNow: vis, reason: vis ? lunarEclipseReason(ev, "Visible at Moonrise/Night") : "Below horizon during eclipse", alt, az, compass, pos };
 }
 if (ev.eventType === "meteor_shower") {
  const maxAlt = pos ? 90 - Math.abs(lat - pos.dec) : 0;
  const vis = !horizonOn || maxAlt >= 5;
  return { visible: vis, activeNow: vis, reason: vis ? "Radiant Rises" : "Never rises at latitude", alt, az, compass, pos };
 }
 if (ev.eventType === "comet") {
  if (!pos) return { visible: false, activeNow: false, reason: "No Orbital Coords", alt: null, az: null, compass: "", pos: null };
  const maxAlt = 90 - Math.abs(lat - pos.dec);
  if (horizonOn && maxAlt < 5) return { visible: false, activeNow: false, reason: "Never rises at latitude", alt, az, compass, pos };
  const mag = pos?.mag ?? ev.mag;
  const darkSkyLimit = 7.6 + ((lim?.nelm ?? 6.2) > 9 ? 5.2 : (lim?.nelm ?? 6.2) > 7.7 ? 3.2 : 0);
  if (Number.isFinite(mag) && mag > darkSkyLimit + 0.4) {
   return { visible: false, activeNow: false, reason: "Too faint for optics", alt, az, compass, pos };
  }
  return { visible: true, activeNow: true, reason: "Observable", alt, az, compass, pos };
 }
 if (pos && horizonOn && alt <= 0) {
  if (ev.eventType === "planet_highlight" || ev.eventType === "moon_phase") {
   const baseMs = (ev.date || new Date()).getTime();
   let maxAlt24 = alt;
   for (let h = -12; h <= 12; h += 2) {
    const dt = new Date(baseMs + h * 3600000);
    const p2 = resolveEventPosition(ev, dt) || pos;
    const a2 = equatorialToHorizontal(p2.ra, p2.dec, lat, lon, dt).alt;
    if (a2 > maxAlt24) maxAlt24 = a2;
   }
   if (maxAlt24 > 0) {
    return { visible: true, activeNow: true, reason: "Visible within 12h", alt, az, compass, pos };
   }
  }
  return { visible: false, activeNow: false, reason: "Below Horizon", alt, az, compass, pos };
 }
 return { visible: true, activeNow: true, reason: "Visible", alt, az, compass, pos };
}
/**
 * Determine the optimal viewing location and timestamp for an event (using greatest
 * eclipse coordinates for solar eclipses, or scanning dark-sky cities for other events).
 * @param {object} ev Event record.
 * @param {Array<object>} [cities=[]] Candidate city records.
 * @returns {{lat:number,lon:number,name:string,date:Date,tz?:string,reason?:string}|null} Best viewing target.
 */
export function findBestViewingLocationAndTime(ev, cities = []) {
 const normLon = (l) => (((l % 360) + 540) % 360) - 180;
 let lat = 0, lon = 0, date = ev.date || new Date(), fallback = "Optimal Sky";
 if (ev.eventType === "solar_eclipse") {
  const g = findGreatestSolarEclipsePoint(ev.geocentricDate || date);
  const loc = findLocalSolarEclipse(g.date, g.lat, g.lon);
  lat = g.lat; lon = g.lon; date = loc.localPeakDate;
  fallback = `Greatest Eclipse (${lat.toFixed(1)}°, ${lon.toFixed(1)}°)`;
 } else if (ev.eventType === "lunar_eclipse" || ev.eventType === "moon_phase") {
  date = ev.geocentricDate || date;
  const m = moonPosition(date);
  lat = Math.max(-75, Math.min(75, m.dec));
  lon = normLon(m.ra * 15 - gmst(julianDate(date)) * 15);
  fallback = `${ev.eventType === "lunar_eclipse" ? "Greatest Lunar Eclipse" : "Sub-Lunar Zenith"} (${lat.toFixed(1)}°, ${lon.toFixed(1)}°)`;
 } else if (ev.eventType === "meteor_shower") {
  lat = Math.max(-60, Math.min(60, Number.isFinite(ev.dec) ? ev.dec : 30));
  const utcH = date.getUTCHours() + date.getUTCMinutes() / 60;
  lon = normLon((3 - utcH) * 15);
  fallback = `Pre-Dawn Radiant Zenith (${lat.toFixed(1)}°, ${lon.toFixed(1)}°)`;
 } else {
  const sun = sunPosition(date);
  const pos = resolveEventPosition(ev, date) || sun;
  lat = Math.max(-65, Math.min(65, Number.isFinite(pos.dec) ? pos.dec : 20));
  const gDeg = gmst(julianDate(date)) * 15;
  if (ev.eventType === "season") {
   lon = normLon(sun.ra * 15 - gDeg);
  } else {
   const cosSep = Math.sin(sun.dec * Math.PI / 180) * Math.sin(pos.dec * Math.PI / 180) +
    Math.cos(sun.dec * Math.PI / 180) * Math.cos(pos.dec * Math.PI / 180) * Math.cos((sun.ra - pos.ra) * 15 * Math.PI / 180);
   const sepDeg = Math.acos(Math.max(-1, Math.min(1, cosSep))) * 180 / Math.PI;
   if (sepDeg < 95) {
    let bestLon = normLon(pos.ra * 15 - gDeg), bestScore = -1e9;
    for (let testLon = -180; testLon < 180; testLon += 10) {
     const sAlt = equatorialToHorizontal(sun.ra, sun.dec, lat, testLon, date).alt;
     const tAlt = equatorialToHorizontal(pos.ra, pos.dec, lat, testLon, date).alt;
     if (tAlt > 2 && sAlt < -2) {
      const sc = tAlt - Math.abs(sAlt + 10) * 1.5;
      if (sc > bestScore) { bestScore = sc; bestLon = testLon; }
     }
    }
    lon = bestLon;
   } else {
    lon = normLon(pos.ra * 15 - gDeg);
   }
  }
  fallback = `Optimal Sky (${lat.toFixed(1)}°, ${lon.toFixed(1)}°)`;
 }
 lat = Number(lat.toFixed(2));
 lon = Number(lon.toFixed(2));
 let bestCity = null, bestD = Infinity;
 for (const c of cities || []) {
  const d = Math.hypot(c.lat - lat, normLon(c.lon - lon));
  if (d <= 4.0 && d < bestD) { bestD = d; bestCity = c; }
 }
 const label = bestCity ? [bestCity.n, bestCity.s, bestCity.c].filter(Boolean).join(", ") : fallback;
 return { lat, lon, date, label, tz: bestCity?.tz || null };
}
/**
 * Map an internal eventType code to a human-readable badge label.
 * @param {string} eventType Event category key.
 * @returns {string} Display label.
 */
export function eventTypeLabel(eventType) {
 switch (eventType) {
  case "meteor_shower": return "Meteor Shower";
  case "solar_eclipse": return "Solar Eclipse";
  case "lunar_eclipse": return "Lunar Eclipse";
  case "moon_phase": return "Lunar Phase";
  case "planet_highlight": return "Planet Highlight";
  case "season": return "Season";
  case "comet": return "Active Comet";
  default: return "Celestial Event";
 }
}
/**
 * Filter and rank events by substring and fuzzy Damerau-Levenshtein match on title/type/description.
 * @param {Array<object>} events Event list.
 * @param {string} [query=""] User search query.
 * @param {{limit?:number}} [opts] Maximum results to return.
 * @returns {Array<object>} Ranked matching events.
 */
export function searchEvents(events, query = "", { limit = 50 } = {}) {
 const qNorm = normalizeSearchText(query);
 if (!qNorm) return events.slice(0, limit);
 const exactMatches = [];
 const fuzzyMatches = [];
 for (const ev of events) {
  const hay = normalizeSearchText(
   [ev.name, eventTypeLabel(ev.eventType), ev.parent || "", ev.summary || "", ev.dateIso || ""].join(" ")
  );
  if (hay.includes(qNorm)) {
   const nameNorm = normalizeSearchText(ev.name);
   const score = nameNorm.startsWith(qNorm) ? 0 : nameNorm.includes(qNorm) ? 1 : 2;
   exactMatches.push({ ev, score, fuzzy: false });
   continue;
  }
  if (qNorm.length >= 3) {
   const words = hay.split(/\s+/);
   let bestDist = Infinity;
   const maxD = qNorm.length >= 6 ? 2 : 1;
   for (const w of words) {
    if (Math.abs(w.length - qNorm.length) > maxD + 1) continue;
    const d = damerauLevenshtein(qNorm, w, maxD);
    if (d <= maxD && d < bestDist) bestDist = d;
   }
   if (bestDist <= maxD) {
    fuzzyMatches.push({ ev, score: 10 + bestDist, fuzzy: true });
   }
  }
 }
 exactMatches.sort((a, b) => a.score - b.score);
 fuzzyMatches.sort((a, b) => a.score - b.score);
 return [...exactMatches, ...(exactMatches.length ? fuzzyMatches.slice(0, 3) : fuzzyMatches)]
  .slice(0, limit)
  .map((x) => ({ ...x.ev, fuzzy: x.fuzzy }));
}
