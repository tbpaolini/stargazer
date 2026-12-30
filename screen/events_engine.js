/** @file Timezone resolution, date formatting, unified astronomical events engine (merging static ephemeris with USNO eclipses/phases/seasons and COBS bright comets), visibility evaluation, optimal viewing location finder and event search */
import { t, localizeEventText, localizeEventType } from "./i18n.js";
import {
 equatorialToHorizontal,
 sunPosition,
 moonPosition,
 topocentricMoonPosition,
 planetPositions,
 cometPosition,
 upcomingEvents,
 findLocalSolarEclipse,
 findGreatestSolarEclipsePoint,
 findLocalLunarEclipse,
 gmst,
 julianDate,
 utcMsFromParts,
 PERIODIC_COMETS
} from "./astro.js";
import { normalizeSearchText, damerauLevenshtein } from "./search_utils.js";
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Check if a str is a valid non-Etc IANA timezone ID (e.g., "America/Sao_Paulo") @param {unknown} tz Candidate timezone str @returns {bool} True when reliable IANA timezone */
export function isReliableIanaTz(tz) {
 if (typeof tz !== "string") return false;
 const s = tz.trim();
 if (!s || !s.includes("/")) return false;
 if (/^(?:etc\/gmt|etc\/utc|etc\/uct|etc\/greenwich|etc\/universal|etc\/zulu)/i.test(s)) return false;
 return true;
}
/** Clamp Ref Date For Intl @param {*} refDate @returns {*} */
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
/** Resolve UTC offset min for an IANA timezone at a reference date (DST-aware) @param {str} ianaTz IANA timezone name @param {Date} [refDate=new Date()] Ref timestamp @returns {num|null} Offset min east of UTC or null if invalid */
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
/** Resolve active display timezone offset and label from user/location/utc/custom mode @param {str} [mode="user"] Timezone mode ("user"|"location"|"utc"|"custom") @param {num} [customOffsetMin=0] Custom UTC offset min @param {str|null} [locationTz=null] Location IANA timezone if available @param {Date} [refDate=new Date()] Ref timestamp @returns {{offsetMin:num,label:str,iana:str|null}} Resolved timezone info */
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
/** Ret only the resolved UTC offset min for the given timezone mode @param {str} [mode="user"] Timezone mode @param {num} [customOffsetMin=0] Custom offset min @param {str|null} [locationTz=null] Location IANA timezone @param {Date} [refDate=new Date()] Ref date @returns {num} UTC offset min */
export function resolveTzOffsetMinutes(mode = "user", customOffsetMin = 0, locationTz = null, refDate = new Date()) {
 return resolveTzInfo(mode, customOffsetMin, locationTz, refDate).offsetMin;
}
/** Format a UTC offset min as "UTC" or "UTC±HH" / "UTC±HH:MM" @param {num} offsetMin Offset min east of UTC @returns {str} Formatted offset str */
export function formatUtcOffset(offsetMin) {
 const mins = Math.round(Number(offsetMin) || 0);
 if (mins === 0) return "UTC";
 const sign = mins < 0 ? "-" : "+";
 const abs = Math.abs(mins);
 const h = String(Math.floor(abs / 60)).padStart(2, "0");
 const m = String(abs % 60).padStart(2, "0");
 return `UTC${sign}${h}:${m}`;
}
/** Format a compact display label for a timezone offset and mode @param {num} offsetMin Offset min @param {str} [mode="user"] Timezone mode @returns {str} Label str */
export function formatTzLabel(offsetMin, mode = "user") {
 if (mode === "utc") return "UTC";
 return formatUtcOffset(offsetMin);
}
/** Parse a user-entered UTC offset str (e.g., "-3", "UTC+5:30", "GMT-0400") into minutes @param {str} str Raw offset str @returns {num|null} Offset min or null if invalid */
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
/** Shifted Utc Parts @param {*} date @param {*} offsetMin @returns {*} */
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
/** Format a Date into a human-readable date/time str shifted by `offsetMin` @param {Date} date UTC Date to format @param {num} [offsetMin=0] Display UTC offset min @param {obj} [opts] Formatting flags (`includeYear`, `includeTime`, `tzLabel`, `short`) @returns {str} Formatted date/time str */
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
/** Format a Date as `YYYY-MM-DDTHH:MM` suitable for `<input type="datetime-local">` in a given offset @param {Date} date UTC Date instance @param {num} [offsetMin=0] Display UTC offset min @returns {str} Local datetime input value */
export function toDatetimeInputInTz(date, offsetMin = 0) {
 if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
 const p = shiftedUtcParts(date, offsetMin);
 const pad = (n) => String(n).padStart(2, "0");
 return `${String(p.y).padStart(4, "0")}-${pad(p.mon + 1)}-${pad(p.day)}T${pad(p.h)}:${pad(p.min)}`;
}
/** Parse a `YYYY-MM-DDTHH:MM` input value in the given UTC offset back into a UTC Date @param {str} valStr Input str @param {num} [offsetMin=0] Offset min east of UTC @returns {Date|null} Parsed UTC Date or null if invalid */
export function parseDatetimeInputInTz(valStr, offsetMin = 0) {
 const m = String(valStr || "")
 .trim()
 .match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
 if (!m) return null;
 const [, yr, mo, dy, hr, mi, sc = "0"] = m;
 const utcMs =
 utcMsFromParts(Number(yr), Number(mo) - 1, Number(dy), Number(hr), Number(mi), Number(sc)) -
 (Number(offsetMin) || 0) * 60000;
 const d = new Date(utcMs);
 return Number.isNaN(d.getTime()) ? null : d;
}
/** Slugify @param {*} str @returns {*} */
function slugify(str) {
 return normalizeSearchText(str).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
}
/** Lunar Eclipse Reason @param {*} ev @param {*} fallback @returns {*} */
function lunarEclipseReason(ev, fallback = t("ev.reason_moon_above")) {
 return ev.lunarPhase === "total"
 ? t("ev.reason_total_blood")
 : ev.lunarPhase === "partial"
 ? t("info.lunar_partial_pct", { pct: Math.round((ev.maxUmbralObs || 0) * 100) })
 : ev.lunarPhase === "penumbral"
 ? t("info.lunar_penumbral_pct", { pct: Math.round((ev.maxPenumbralObs || 0) * 100) })
 : fallback;
}
/** Build a unified, deduplicated, chronologically sorted list of celestial events by combining offline ephemeris events with cached USNO eclipses/phases/seasons and COBS bright comets @param {Date} [centerDate=new Date()] Anchor date @param {obj} [opts] Location, lookback/lookahead window and dynamic `eventsCache` @returns {Array<obj>} Unified event list */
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
 const solarEcFields = (locEc) => ({ visibleLocally: locEc.visibleLocally, maxObscuration: locEc.maxObscuration, isTotal: locEc.isTotal, isAnnular: locEc.isAnnular, geocentricDate: locEc.geocentricPeakDate });
 const solarEcText = (name, locEc, suf = "") => `${name} — ${locEc.visibleLocally ? `${Math.round(locEc.maxObscuration * 100)}% ${locEc.isTotal ? "total" : locEc.isAnnular ? "annular" : "partial"} from your location` : "not visible from active location"}${suf}.`;
 const pushComet = ({ id, name, designation, alts, orbit, date, ra, dec, pos, mag, summary, source }) => events.push({ kind: "event", eventType: "comet", id, name, designation, alts, orbit, date, dateIso: date ? date.toISOString() : "", windowHours: 720, ra, dec, distAU: pos?.distAU ?? null, helioAU: pos?.helioAU ?? null, elongationDeg: pos?.elongationDeg ?? null, phaseDeg: pos?.phaseDeg ?? null, tailPaDeg: pos?.tailPaDeg ?? null, hasPosition: Number.isFinite(ra) && Number.isFinite(dec), mag, summary, source });
 if (dynamicEvents) {
  for (const ec of dynamicEvents.eclipses || []) {
   const dt = new Date(ec.dateIso), ms = dt.getTime();
   if (Number.isNaN(ms) || ms + 14 * 3600000 < minMs || ms - 14 * 3600000 > maxMs) continue;
   const isLunar = /lunar/i.test(ec.name || "");
   let evDate = dt, extra = {}, sumSuffix = `${ec.name} on ${ec.dateIso.slice(0, 10)} UTC (USNO ephemeris).`;
   if (!isLunar) {
    const locEc = findLocalSolarEclipse(dt, lat, lon); evDate = locEc.visibleLocally ? locEc.localPeakDate : locEc.geocentricPeakDate;
    if (evDate.getTime() < minMs || evDate.getTime() > maxMs) continue;
    extra = solarEcFields(locEc); sumSuffix = solarEcText(ec.name, locEc, " (USNO ephemeris)");
   } else if (ms < minMs || ms > maxMs) continue;
   const pos = isLunar ? moonPosition(evDate) : sunPosition(evDate);
   pushUniqueTimed({ kind: "event", eventType: isLunar ? "lunar_eclipse" : "solar_eclipse", id: `event:eclipse:${ec.dateIso.slice(0, 10)}`, name: ec.name, date: evDate, dateIso: evDate.toISOString(), windowHours: 6, ra: pos.raJ2000 ?? pos.ra, dec: pos.decJ2000 ?? pos.dec, hasPosition: true, mag: isLunar ? -12.0 : -26.7, ...extra, summary: sumSuffix, source: "U.S. Naval Observatory (aa.usno.navy.mil)" });
  }
  for (const mp of dynamicEvents.moonPhases || []) {
   const dt = new Date(mp.dateIso), ms = dt.getTime(); if (Number.isNaN(ms) || ms < minMs || ms > maxMs) continue;
   const pos = moonPosition(dt);
   pushUniqueTimed({ kind: "event", eventType: "moon_phase", id: `event:moon:${slugify(mp.name)}:${mp.dateIso.slice(0, 10)}`, name: mp.name, date: dt, dateIso: mp.dateIso, windowHours: 24, ra: pos.raJ2000 ?? pos.ra, dec: pos.decJ2000 ?? pos.dec, hasPosition: true, mag: -12.0, summary: `Lunar phase (${mp.name}) peaking ${mp.dateIso.slice(0, 16).replace("T", " ")} UTC.`, source: "U.S. Naval Observatory (aa.usno.navy.mil)" });
  }
  for (const sea of dynamicEvents.seasons || []) {
   const dt = new Date(sea.dateIso), ms = dt.getTime(); if (Number.isNaN(ms) || ms < minMs || ms > maxMs) continue;
   const pos = sunPosition(dt);
   pushUniqueTimed({ kind: "event", eventType: "season", id: `event:season:${slugify(sea.name)}:${sea.dateIso.slice(0, 10)}`, name: sea.name, date: dt, dateIso: sea.dateIso, windowHours: 24, ra: pos.raJ2000 ?? pos.ra, dec: pos.decJ2000 ?? pos.dec, hasPosition: true, mag: -26.7, summary: `Astronomical ${sea.name} at ${sea.dateIso.slice(0, 16).replace("T", " ")} UTC.`, source: "U.S. Naval Observatory (aa.usno.navy.mil)" });
  }
  for (const cm of dynamicEvents.comets || []) {
   seenComets.add(slugify(cm.designation || cm.name)); seenComets.add(slugify(cm.name));
   const pos = cm.orbit ? cometPosition(cm.orbit, refDate) : null;
   const ra = pos ? pos.ra : Number.isFinite(cm.ra) ? cm.ra : null, dec = pos ? pos.dec : Number.isFinite(cm.dec) ? cm.dec : null;
   const updMs = cm.updatedAt ? Date.parse(cm.updatedAt) : (dynamicEvents.updatedAt ? Date.parse(dynamicEvents.updatedAt) : NaN);
   const mag = Number.isFinite(updMs) && Math.abs(refDate.getTime() - updMs) > 10 * 86400000 && Number.isFinite(pos?.mag) ? pos.mag : (Number.isFinite(cm.mag) ? cm.mag : pos?.mag ?? null);
   const perihMs = cm.perihelion ? Date.parse(cm.perihelion) : NaN;
   pushComet({ id: `event:comet:${slugify(cm.name)}`, name: /^comet\s/i.test(cm.name || "") ? cm.name : `Comet ${cm.name}`, designation: cm.designation || cm.name || "", alts: cm.designation && cm.designation !== cm.name ? cm.designation : "", orbit: cm.orbit || null, date: Number.isFinite(perihMs) ? new Date(perihMs) : null, ra, dec, pos, mag, summary: `Active observed comet at ~mag ${mag ?? "?"}${pos ? ` (${pos.distAU} AU from Earth)` : ""}${cm.perihelion ? `, perihelion ${cm.perihelion.slice(0, 10)}` : ""}.`, source: "COBS Comet Observation Database (cobs.si)" });
  }
 }
 for (const ec of base.eclipses || []) {
  const isLunar = ec.kind === "lunar_eclipse";
  let evDate = ec.date, evName = ec.name, extra = {}, sum = `${ec.name} on ${ec.date.toISOString().slice(0, 10)} UTC (computed from lunar node geometry).`;
  if (isLunar) {
   const locEc = findLocalLunarEclipse(ec.date, lat, lon); if (locEc.maxPhase === "none") continue;
   evDate = locEc.visibleLocally ? locEc.localPeakDate : locEc.geocentricPeakDate;
   evName = locEc.maxPhase === "total" ? "Total Lunar Eclipse" : locEc.maxPhase === "partial" ? "Partial Lunar Eclipse" : "Penumbral Lunar Eclipse";
   extra = { visibleLocally: locEc.visibleLocally, lunarPhase: locEc.maxPhase, localLunarPhase: locEc.localMaxPhase, maxUmbralObs: locEc.maxUmbralObs, maxUmbralMag: locEc.maxUmbralMag, maxPenumbralObs: locEc.maxPenumbralObs, geocentricDate: locEc.geocentricPeakDate };
   const depthTxt = locEc.maxPhase === "total" ? `total Blood Moon (umbral mag ${locEc.maxUmbralMag.toFixed(2)})` : locEc.maxPhase === "partial" ? `${Math.round(locEc.maxUmbralObs * 100)}% partial umbra` : `${Math.round(locEc.maxPenumbralObs * 100)}% penumbral`;
   sum = `${evName} (${depthTxt}) — ${locEc.visibleLocally ? "visible from your location" : "below horizon during eclipse"}.`;
  } else {
   const locEc = findLocalSolarEclipse(ec.date, lat, lon); evDate = locEc.visibleLocally ? locEc.localPeakDate : locEc.geocentricPeakDate;
   extra = solarEcFields(locEc); sum = solarEcText(ec.name, locEc);
  }
  const pos = isLunar ? moonPosition(evDate) : sunPosition(evDate), iso = evDate.toISOString();
  pushUniqueTimed({ kind: "event", eventType: ec.kind, id: `event:eclipse:${ec.kind}:${iso.slice(0, 10)}`, name: evName, date: evDate, dateIso: iso, windowHours: 6, ra: pos.raJ2000 ?? pos.ra, dec: pos.decJ2000 ?? pos.dec, hasPosition: true, mag: isLunar ? -12.0 : -26.7, ...extra, summary: sum, source: "Built-in Meeus Eclipse Ephemeris" });
 }
 for (const pc of PERIODIC_COMETS) {
  const desigKey = slugify(pc.designation), shortDesig = desigKey.split("-")[0];
  if (seenComets.has(desigKey) || [...seenComets].some((k) => k === shortDesig || k.startsWith(`${shortDesig}-`))) continue;
  const pos = cometPosition(pc.orbit, refDate); if (!pos || pos.mag > 16.5) continue;
  const periodDays = 365.256898 * Math.pow(pc.orbit.q / (1 - pc.orbit.e), 1.5);
  const cycles = Math.round((refMs / 86400000 + 2440587.5 - pc.orbit.tpJd) / periodDays);
  const perihDate = new Date(((pc.orbit.tpJd + cycles * periodDays) - 2440587.5) * 86400000);
  pushComet({ id: `event:comet:${desigKey}`, name: `Comet ${pc.name}`, designation: pc.designation, alts: pc.name, orbit: pc.orbit, date: perihDate, ra: pos.ra, dec: pos.dec, pos, mag: pos.mag, summary: `Periodic comet (${pc.designation}) computed from orbital elements (~mag ${pos.mag}, nearest perihelion ${perihDate.toISOString().slice(0, 10)}).`, source: "Built-in Periodic Comet Ephemeris" });
 }
 for (const mp of base.moonPhases) {
  const pos = moonPosition(mp.date), iso = mp.date.toISOString();
  pushUniqueTimed({ kind: "event", eventType: "moon_phase", id: `event:moon:${slugify(mp.name)}:${iso.slice(0, 10)}`, name: mp.name, date: mp.date, dateIso: iso, windowHours: 24, ra: pos.raJ2000 ?? pos.ra, dec: pos.decJ2000 ?? pos.dec, hasPosition: true, mag: -12.0, summary: `Lunar phase (${mp.name}) computed from Meeus lunar ephemeris.`, source: "Built-in Meeus Ephemeris" });
 }
 for (const sh of base.showers) {
  const iso = sh.date.toISOString();
  pushUniqueTimed({ kind: "event", eventType: "meteor_shower", id: `event:meteor:${slugify(sh.name)}:${iso.slice(0, 4)}`, name: `${sh.name} Meteor Shower`, shortName: sh.name, date: sh.date, dateIso: iso, activeBeforeHours: (sh.activeBeforeDays || 4) * 24, activeAfterHours: (sh.activeAfterDays || 4) * 24, windowHours: 96, ra: sh.radiantRa, dec: sh.radiantDec, hasPosition: true, zhr: sh.zhr, speedKms: sh.speedKms, parent: sh.parent, mag: 1.5, summary: `Annual meteor shower peaking around ${iso.slice(0, 10)} (ZHR ~${sh.zhr}, entry velocity ${sh.speedKms} km/s, parent ${sh.parent}).`, source: "Built-in IMO Meteor Shower Calendar" });
 }
 for (const s of base.seasons) {
	const pos = sunPosition(s.date), iso = s.date.toISOString();
	pushUniqueTimed({ kind: "event", eventType: "season", id: `event:season:${slugify(s.name)}:${iso.slice(0, 10)}`, name: s.name, date: s.date, dateIso: iso, windowHours: 24, ra: pos.raJ2000 ?? pos.ra, dec: pos.decJ2000 ?? pos.dec, hasPosition: true, mag: -26.7, summary: `Solar equinox/solstice marker (${s.name}).`, source: "Built-in Solar Ephemeris" });
 }
 for (const pl of planetPositions(refDate)) {
	let note = "";
	if ((pl.name === "Mercury" || pl.name === "Venus") && pl.elongationDeg >= 18) note = `Well placed (${pl.elongationDeg}° from Sun)`;
	else if (pl.elongationDeg >= 150) note = `Near opposition (${pl.elongationDeg}° from Sun — up all night!)`;
	if (!note) continue;
	events.push({ kind: "event", eventType: "planet_highlight", id: `event:planet:${slugify(pl.name)}`, name: `${pl.name}: ${note}`, planetName: pl.name, date: new Date(refDate.getTime()), dateIso: refDate.toISOString(), windowHours: 72, ra: pl.ra, dec: pl.dec, hasPosition: true, mag: pl.mag, elongationDeg: pl.elongationDeg, summary: `${pl.name} highlight — ${note}, mag ${pl.mag}.`, source: "Built-in Planetary Ephemeris" });
 }
 const fallbackMs = refMs + 60 * 86400000;
 events.sort((a, b) => (a.date ? a.date.getTime() : fallbackMs) - (b.date ? b.date.getTime() : fallbackMs));
 return events;
}
/** Resolve an event's equatorial coords (RA/Dec) at a given timestamp @param {obj} ev Event record @param {Date} [atDate=new Date()] Evaluation timestamp @returns {{ra:num,dec:num,mag?:num}|null} Equatorial pos or null */
export function resolveEventPosition(ev, atDate = new Date(), observer = null) {
 if (!ev) return null;
 if (ev.eventType === "meteor_shower" && Number.isFinite(ev.ra) && Number.isFinite(ev.dec)) return { ra: ev.ra, dec: ev.dec };
 if (ev.eventType === "moon_phase" || ev.eventType === "lunar_eclipse") {
	const m = observer && Number.isFinite(observer.lat) && Number.isFinite(observer.lon) ? topocentricMoonPosition(atDate, observer.lat, observer.lon) : moonPosition(atDate);
	return { ra: m.raJ2000 ?? m.ra, dec: m.decJ2000 ?? m.dec };
 }
 if (ev.eventType === "solar_eclipse" || ev.eventType === "season") {
	const s = sunPosition(atDate);
	return { ra: s.raJ2000 ?? s.ra, dec: s.decJ2000 ?? s.dec };
 }
 if (ev.eventType === "planet_highlight") {
	const p = planetPositions(atDate).find((x) => x.name === ev.planetName || ev.name?.startsWith(x.name));
	if (p) return { ra: p.ra, dec: p.dec, mag: p.mag };
 }
 if (ev.eventType === "comet" && ev.orbit) { const cPos = cometPosition(ev.orbit, atDate); if (cPos) return cPos; }
 return Number.isFinite(ev.ra) && Number.isFinite(ev.dec) ? { ra: ev.ra, dec: ev.dec } : null;
}
/** Evaluate if an event is currently active, upcoming and visible from a specific observer location, horizon setting and limiting mag @param {obj} ev Event record @param {obj} [opts] Observer `lat`, `lon`, `nowDate`, `lim` and `horizonOn` @returns {obj} Visibility status, alt, az and explanatory reason */
export function evaluateEventVisibility(ev, atDate = new Date(), { lat = 0, lon = 0, lim = { nelm: 6.2, daylightFactor: 0 }, horizonOn = true, weatherOn = false, cloudCoverPct = 0 } = {}) {
 const pos = resolveEventPosition(ev, atDate, { lat, lon });
 const diffHours = ev.date ? (atDate.getTime() - ev.date.getTime()) / 3600000 : 0;
 let activeNow = false, peakProximity = 1;
 if (ev.eventType === "comet" || ev.eventType === "planet_highlight") activeNow = Boolean(pos);
 else if (ev.date != null && (ev.activeBeforeHours != null || ev.activeAfterHours != null)) {
	const bH = ev.activeBeforeHours ?? 96, aH = ev.activeAfterHours ?? 96;
	activeNow = diffHours >= -bH && diffHours <= aH;
	peakProximity = activeNow ? Math.max(0.25, 1 - Math.abs(diffHours) / Math.max(24, diffHours < 0 ? bH : aH)) : 0;
 } else activeNow = ev.date != null && Math.abs(diffHours) <= (ev.windowHours ?? 24);
 let alt = null, az = null, compass = "";
 if (pos) { ({ alt, az, compass } = equatorialToHorizontal(pos.ra, pos.dec, lat, lon, atDate)); }
 else if (ev.eventType === "comet") return { visible: false, activeNow: false, peakProximity: 0, reason: t("ev.reason_no_orbit"), alt, az, compass, pos: null };
 const res = (visible, reason, extra) => ({ visible, activeNow, peakProximity, reason, alt, az, compass, pos, ...extra });
 if (!activeNow) return res(false, diffHours < 0 ? t("ev.reason_upcoming") : t("ev.reason_past"), { peakProximity: 0 });
 if (ev.eventType !== "solar_eclipse" && weatherOn && cloudCoverPct > 85) return res(false, t("ev.reason_overcast"));
 if (pos && horizonOn && alt <= 0) return res(false, t("ev.reason_below_horizon"));
 if (ev.eventType === "meteor_shower") return (lim?.daylightFactor ?? 0) >= 0.35 ? res(false, t("ev.reason_daylight_glare")) : res(true, t("ev.reason_active_radiant"));
 if (ev.eventType === "solar_eclipse") return ev.visibleLocally === false ? res(false, t("ev.reason_not_vis_loc")) : res(true, `${t("ev.reason_above_horizon")}${Number.isFinite(ev.maxObscuration) ? ` (${Math.round(ev.maxObscuration * 100)}%)` : ""}`);
 if (ev.eventType === "season") return res(true, t("ev.reason_above_horizon"));
 if (ev.eventType === "lunar_eclipse") return horizonOn && ev.visibleLocally === false ? res(false, t("ev.reason_below_during_ec")) : res(true, lunarEclipseReason(ev));
 if (ev.eventType === "moon_phase") return res(true, t("ev.reason_moon_above"));
 if (ev.eventType === "planet_highlight" || ev.eventType === "comet") {
	const mag = pos?.mag ?? ev.mag;
	if (Number.isFinite(mag) && mag > (lim?.nelm ?? 6.2) + 0.4) return res(false, (lim?.daylightFactor ?? 0) > 0.35 ? t("ev.reason_daylight_glare") : t("ev.reason_too_faint_filter"));
	return res(true, t("ev.reason_visible"));
 }
 return res(true, t("ev.reason_available"));
}
/** Evaluate an event's visibility specifically at its peak/start timestamp for a given location @param {obj} ev Event record @param {{lat?:num,lon?:num,lim?:obj,horizonOn?:bool}} [opts] Observer params @returns {obj} Visibility summary at event time */
export function evaluateEventForLocation(ev, { lat = 0, lon = 0, lim = { nelm: 6.2 }, horizonOn = true, equipmentMode = null } = {}) {
 const dt = ev.date || new Date(), pos = resolveEventPosition(ev, dt, { lat, lon });
 let alt = null, az = null, compass = "";
 if (pos && Number.isFinite(pos.ra) && Number.isFinite(pos.dec)) ({ alt, az, compass } = equatorialToHorizontal(pos.ra, pos.dec, lat, lon, dt));
 const res = (visible, reason) => ({ visible, activeNow: visible, reason, alt, az, compass, pos });
 if (ev.eventType === "solar_eclipse") {
	const vis = Boolean(ev.visibleLocally && (ev.maxObscuration ?? 0) > 0.005), pct = Math.round((ev.maxObscuration || 0) * 100);
	return res(vis, vis ? (ev.isTotal ? t("ev.reason_totality_pct", { pct }) : ev.isAnnular ? t("ev.reason_annular_pct", { pct }) : t("ev.reason_partial_pct", { pct })) : t("ev.reason_not_vis_loc"));
 }
 if (ev.eventType === "lunar_eclipse") {
	let baseVis = ev.visibleLocally;
	if (typeof baseVis !== "boolean") {
		let maxAlt = alt ?? -90;
		for (const dh of [-2.5, -1, 0, 1, 2.5]) { const dtStep = new Date(dt.getTime() + dh * 3600000), m = moonPosition(dtStep); maxAlt = Math.max(maxAlt, equatorialToHorizontal(m.ra, m.dec, lat, lon, dtStep).alt); }
		baseVis = maxAlt > 0;
	}
	const vis = !horizonOn || baseVis;
	return res(vis, vis ? lunarEclipseReason(ev, t("ev.reason_moonrise_night")) : t("ev.reason_below_during_ec"));
 }
 if (ev.eventType === "meteor_shower") { const vis = !horizonOn || (pos ? 90 - Math.abs(lat - pos.dec) : 0) >= 5; return res(vis, vis ? t("ev.reason_radiant_rises") : t("ev.reason_never_rises_lat")); }
 if (ev.eventType === "comet") {
	if (!pos) return res(false, t("ev.reason_no_orbit"));
	if (horizonOn && 90 - Math.abs(lat - pos.dec) < 5) return res(false, t("ev.reason_never_rises_lat"));
	const mag = pos?.mag ?? ev.mag, nelm = lim?.nelm ?? 6.2;
	const bonus = equipmentMode ? (equipmentMode === "long_exposure" ? 5.2 : equipmentMode === "amateur" ? 3.2 : 0) : (nelm > 9 ? 5.2 : nelm > 7.7 ? 3.2 : 0);
	return Number.isFinite(mag) && mag > 8 + bonus ? res(false, t("ev.reason_too_faint_optics")) : res(true, t("ev.reason_observable"));
 }
 if (pos && horizonOn && alt <= 0) {
	if (ev.eventType === "planet_highlight" || ev.eventType === "moon_phase") {
		const baseMs = dt.getTime();
		for (let h = -12; h <= 12; h += 2) {
			const dtStep = new Date(baseMs + h * 3600000), p2 = resolveEventPosition(ev, dtStep, { lat, lon }) || pos;
			if (equatorialToHorizontal(p2.ra, p2.dec, lat, lon, dtStep).alt > 0) return res(true, t("ev.reason_vis_12h"));
		}
	}
	return res(false, t("ev.reason_below_horizon"));
 }
 return res(true, t("ev.reason_visible"));
}
/** Determine the optimal viewing location and timestamp for an event (using greatest eclipse coords for solar eclipses or scanning dark-sky cities for other events) @param {obj} ev Event record @param {Array<obj>} [cities=[]] Candidate city records @returns {{lat:num,lon:num,name:str,date:Date,tz?:str,reason?:str}|null} Best viewing target */
export function findBestViewingLocationAndTime(ev, cities = []) {
 const normLon = (l) => (((l % 360) + 540) % 360) - 180;
 let lat = 0, lon = 0, date = ev.date || new Date(), fallback = t("ev.loc_optimal");
 if (ev.eventType === "solar_eclipse") {
	const g = findGreatestSolarEclipsePoint(ev.geocentricDate || date), loc = findLocalSolarEclipse(g.date, g.lat, g.lon);
	lat = g.lat; lon = g.lon; date = loc.localPeakDate; fallback = `${t("ev.loc_greatest_solar")} (${lat.toFixed(1)}°, ${lon.toFixed(1)}°)`;
 } else if (ev.eventType === "lunar_eclipse" || ev.eventType === "moon_phase") {
	date = ev.geocentricDate || date;
	const m = moonPosition(date);
	lat = Math.max(-75, Math.min(75, m.dec)); lon = normLon(m.ra * 15 - gmst(julianDate(date)) * 15);
	fallback = `${ev.eventType === "lunar_eclipse" ? t("ev.loc_greatest_lunar") : t("ev.loc_sub_lunar")} (${lat.toFixed(1)}°, ${lon.toFixed(1)}°)`;
 } else if (ev.eventType === "meteor_shower") {
	lat = Math.max(-60, Math.min(60, Number.isFinite(ev.dec) ? ev.dec : 30));
	lon = normLon((3 - (date.getUTCHours() + date.getUTCMinutes() / 60)) * 15);
	fallback = `${t("ev.loc_radiant_zenith")} (${lat.toFixed(1)}°, ${lon.toFixed(1)}°)`;
 } else {
	const sun = sunPosition(date), pos = resolveEventPosition(ev, date) || sun, gDeg = gmst(julianDate(date)) * 15;
	lat = Math.max(-65, Math.min(65, Number.isFinite(pos.dec) ? pos.dec : 20));
	if (ev.eventType === "season") lon = normLon(sun.ra * 15 - gDeg);
	else {
		let bestLon = normLon(pos.ra * 15 - gDeg), bestScore = -1e9;
		if (equatorialToHorizontal(sun.ra, sun.dec, lat, bestLon, date, true, { ofDate: true }).alt > -6) {
			for (let testLon = -180; testLon < 180; testLon += 10) {
				const sAlt = equatorialToHorizontal(sun.ra, sun.dec, lat, testLon, date, true, { ofDate: true }).alt;
				const tAlt = equatorialToHorizontal(pos.ra, pos.dec, lat, testLon, date).alt;
				if (tAlt > 2 && sAlt < -2) { const sc = tAlt - Math.abs(sAlt + 10) * 1.5; if (sc > bestScore) { bestScore = sc; bestLon = testLon; } }
			}
		}
		lon = bestLon;
	}
	fallback = `${t("ev.loc_optimal")} (${lat.toFixed(1)}°, ${lon.toFixed(1)}°)`;
 }
 lat = Number(lat.toFixed(2)); lon = Number(lon.toFixed(2));
 let bestCity = null, bestD = Infinity;
 const cosLat = Math.max(0.15, Math.cos(lat * Math.PI / 180));
 for (const c of cities || []) { const d = Math.hypot(c.lat - lat, normLon(c.lon - lon) * cosLat); if (d <= 4 && d < bestD) { bestD = d; bestCity = c; } }
 return { lat, lon, date, label: bestCity ? [bestCity.n, bestCity.s, bestCity.c].filter(Boolean).join(", ") : fallback, tz: bestCity?.tz || null };
}
const EVENT_TYPE_LABELS = { meteor_shower: "Meteor Shower", solar_eclipse: "Solar Eclipse", lunar_eclipse: "Lunar Eclipse", moon_phase: "Lunar Phase", planet_highlight: "Planet Highlight", season: "Season", comet: "Active Comet" };
/** Map an internal eventType code to a human-readable badge label @param {str} eventType Event category key @returns {str} Display label */
export function eventTypeLabel(eventType) { return EVENT_TYPE_LABELS[eventType] || "Celestial Event"; }
/** Filter and rank events by substring and fuzzy Damerau-Levenshtein match on title/type/description @param {Array<obj>} events Event list @param {str} [query=""] User search query @param {{limit?:num}} [opts] Maximum results to return @returns {Array<obj>} Ranked matching events */
export function searchEvents(events, query = "", { limit = 50 } = {}) {
 const qNorm = normalizeSearchText(query);
 if (!qNorm) return events.slice(0, limit);
 const exactMatches = [], fuzzyMatches = [], maxD = qNorm.length >= 6 ? 2 : 1;
 for (const ev of events) {
	const hay = normalizeSearchText([ev.name, localizeEventText(ev.name), eventTypeLabel(ev.eventType), localizeEventType(ev.eventType), ev.parent || "", ev.summary || "", ev.dateIso || ""].join(" "));
	if (hay.includes(qNorm)) {
		const nameNorm = normalizeSearchText(ev.name);
		exactMatches.push({ ev, score: nameNorm.startsWith(qNorm) ? 0 : nameNorm.includes(qNorm) ? 1 : 2, fuzzy: false });
		continue;
	}
	if (qNorm.length >= 3) {
		let bestDist = Infinity;
		for (const w of hay.split(/\s+/)) {
			if (Math.abs(w.length - qNorm.length) > maxD + 1) continue;
			const d = damerauLevenshtein(qNorm, w, maxD);
			if (d <= maxD && d < bestDist) bestDist = d;
		}
		if (bestDist <= maxD) fuzzyMatches.push({ ev, score: 10 + bestDist, fuzzy: true });
	}
 }
 exactMatches.sort((a, b) => a.score - b.score); fuzzyMatches.sort((a, b) => a.score - b.score);
 return [...exactMatches, ...(exactMatches.length ? fuzzyMatches.slice(0, 3) : fuzzyMatches)].slice(0, limit).map((x) => ({ ...x.ev, fuzzy: x.fuzzy }));
}
