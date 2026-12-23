/** @file Standalone astronomical visibility window scanner used by the Visibility Planner */
import {
  equatorialToHorizontal,
  sunPosition,
  moonPosition,
  topocentricMoonPosition,
  planetPositions,
  cometPosition,
  effectiveLimitingMag,
  extinctionMag,
  findLocalSolarEclipse,
  findLocalLunarEclipse
} from "../screen/astro.js";
import {
  buildUnifiedEvents,
  evaluateEventForLocation,
  evaluateEventVisibility,
  resolveEventPosition,
  searchEvents,
  resolveIanaOffsetMinutes
} from "../screen/events_engine.js";
import { isInSkyRegion, normalizeReminderTargets } from "../screen/reminder_feasibility.js";
import { searchObjectsWithFuzzy } from "../screen/search_utils.js";
import {
  parseUntilMs,
  optNum,
  normalizeTimeWindow,
  getLocalMinutesOfDay,
  isMinutesInTimeWindow,
  clampWakeIntoTimeWindow
} from "../screen/shared_utils.js";

/** Maximum observing window duration in hours. */
export const MAX_TTL_HOURS = 168;
/** Minimum observing window duration in hours. */
export const MIN_TTL_HOURS = 0.5;
/** Cloud cover percentage threshold treated as overcast when weather filtering is active. */
export const OVERCAST_CLOUD_PCT = 80;
/** Default forward scan horizon (in days) keyed by trigger type. */
export const SCAN_DAYS_BY_TRIGGER = {
  object_best_vis: 45,
  visible_count: 14,
  event_before: 180,
  event_best_vis: 180
};

const VALID_EQUIP_MODES = new Set(["naked_eye", "amateur", "long_exposure"]);

/**
 * Default catalog search adapter used when the caller does not inject one.
 * @param {string} query Search string (object name, catalog ID, or alias)
 * @param {object} catalogs Loaded astronomy catalogs
 * @param {Date} refDate Reference date for horizontal position evaluation
 * @param {{lat:number,lon:number}} location Observer coordinates
 * @returns {object|null} Best matching celestial object or null
 */
function defaultSearchObject(query, catalogs, refDate, location) {
  if (!query || !catalogs) return null;
  const matches = searchObjectsWithFuzzy(query, catalogs, refDate, {
    lat: location.lat,
    lon: location.lon,
    showHidden: true,
    limit: 1
  });
  return matches[0]?.obj || null;
}

/**
 * Normalize a matched celestial target and its horizontal coordinates for window results.
 * @param {object} target Source target record
 * @param {{alt:number,az:number,compass:string}} horiz Computed horizontal position
 * @param {object|null} resolvedPos Resolved equatorial position at the window timestamp
 * @returns {{name:string,kind:string,id:string|null,ra:number|null,dec:number|null,alt:number,az:number,compass:string}} Normalized matched target entry
 */
function formatMatchedTarget(target, horiz, resolvedPos) {
  return {
    name: target.name || target.query || "Target",
    kind: target.kind || resolvedPos?.kind || "star",
    id: target.id || target.messier || (target.hip ? `HIP ${target.hip}` : null),
    ra: resolvedPos?.ra ?? target.ra ?? null,
    dec: resolvedPos?.dec ?? target.dec ?? null,
    alt: horiz.alt,
    az: horiz.az,
    compass: horiz.compass
  };
}

/**
 * Resolve the IANA timezone offset (minutes east of UTC) for a location at a given date.
 * @param {Date} date Target timestamp
 * @param {{tz?:string|null}} location Observer location
 * @returns {number} UTC offset in minutes (0 if timezone is unset or unavailable)
 */
function resolveLocationOffsetMin(date, location) {
  return location?.tz ? (resolveIanaOffsetMinutes(location.tz, date) ?? 0) : 0;
}

/**
 * Clamp a padded window end timestamp so it never overruns an active local time window cutoff.
 * @param {number} lastValidMs Last sample timestamp known to satisfy the time window
 * @param {number} proposedEndMs Padded end timestamp (e.g. `lastValidMs + stepMs`)
 * @param {{tz?:string|null}} location Observer location
 * @param {{enabled:boolean,startMin?:number,endMin?:number}} timeWindow Normalized local time window
 * @returns {number} End timestamp clamped to the local time-window cutoff when enabled
 */
function clampEndToTimeWindow(lastValidMs, proposedEndMs, location, timeWindow) {
  if (!timeWindow?.enabled || proposedEndMs <= lastValidMs) return proposedEndMs;
  const endDate = new Date(proposedEndMs);
  if (isMinutesInTimeWindow(getLocalMinutesOfDay(endDate, resolveLocationOffsetMin(endDate, location)), timeWindow)) {
    return proposedEndMs;
  }
  const oneMinMs = 60000;
  let clampedMs = lastValidMs;
  for (let ms = lastValidMs + oneMinMs; ms <= proposedEndMs; ms += oneMinMs) {
    const dt = new Date(ms);
    if (!isMinutesInTimeWindow(getLocalMinutesOfDay(dt, resolveLocationOffsetMin(dt, location)), timeWindow)) {
      break;
    }
    clampedMs = ms;
  }
  return Math.max(lastValidMs + oneMinMs, clampedMs);
}

/**
 * Resolve the geographic location, timezone, Bortle class, and optics mode for a reminder or planner query.
 * When `locationSpec.mode === "default"`, dynamically follows `settings.defaultLocation` (with fallback snapshot).
 * @param {object} reminder Reminder or planner query object
 * @param {object} [settings={}] Active Stargazer `state/settings.json` document
 * @returns {{name:string,lat:number,lon:number,tz:string|null,bortle:number,equipmentMode:string}|null} Resolved location or null if coordinates are invalid
 */
export function resolveReminderLocation(reminder, settings = {}) {
  const locationSpec = reminder?.locationSpec;
  let rawLocation = null;

  if (locationSpec && typeof locationSpec === "object") {
    if (
      locationSpec.mode === "default" &&
      settings?.defaultLocation?.lat != null &&
      settings?.defaultLocation?.lon != null
    ) {
      rawLocation = {
        ...settings.defaultLocation,
        bortle: settings.defaultLocation.lightSettings?.bortle ?? settings.defaultLocation.bortle,
        equipmentMode: settings.equipmentMode
      };
    } else if (locationSpec.snapshot?.lat != null && locationSpec.snapshot?.lon != null) {
      rawLocation = locationSpec.snapshot;
    }
  }

  if (!rawLocation) {
    rawLocation = reminder?.location?.lat != null
      ? reminder.location
      : settings?.location || { name: "Default", lat: 40.71, lon: -74.01 };
  }

  const rawLat = Number(rawLocation.lat);
  const rawLon = Number(rawLocation.lon);
  if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) return null;

  const lat = Math.max(-90, Math.min(90, rawLat));
  const wrappedLon = (((rawLon + 180) % 360) + 360) % 360 - 180;
  const lon = wrappedLon === -180 ? 180 : wrappedLon;

  const rawBortle = optNum(rawLocation.bortle);
  const queryBortle = optNum(reminder?.bortle);
  const settingsBortle = optNum(settings?.bortle);
  const bortle = rawBortle !== null
    ? Math.max(1, Math.min(9, Math.round(rawBortle)))
    : queryBortle !== null
      ? Math.max(1, Math.min(9, Math.round(queryBortle)))
      : settingsBortle !== null
        ? Math.max(1, Math.min(9, Math.round(settingsBortle)))
        : 5;

  const equipmentMode =
    (VALID_EQUIP_MODES.has(reminder?.equipmentMode) && reminder.equipmentMode) ||
    (VALID_EQUIP_MODES.has(rawLocation?.equipmentMode) && rawLocation.equipmentMode) ||
    (VALID_EQUIP_MODES.has(settings?.equipmentMode) && settings.equipmentMode) ||
    "naked_eye";

  return {
    name: String(rawLocation.name || "Active Location"),
    lat,
    lon,
    tz: rawLocation.tz || null,
    bortle,
    equipmentMode
  };
}

/**
 * Format a descriptive "no window" status message including the scan horizon or `untilIso` bound.
 * @param {object} reminder Reminder or planner query record
 * @param {number} [startMs=Date.now()] Scan start epoch timestamp in milliseconds
 * @param {number|null} [scanDaysOverride=null] Optional explicit scan horizon override in days
 * @returns {string} User-facing status text
 */
export function formatNoWindowStatus(reminder, startMs = Date.now(), scanDaysOverride = null) {
  const scanDays = Number.isFinite(scanDaysOverride) && scanDaysOverride > 0
    ? Math.round(scanDaysOverride)
    : (SCAN_DAYS_BY_TRIGGER[reminder?.triggerType] || 180);

  if (reminder?.recurrence === "until_date" && reminder.untilIso) {
    const untilMs = parseUntilMs(reminder.untilIso);
    if (Number.isFinite(untilMs) && untilMs < startMs + scanDays * 86400000) {
      return `No window before ${String(reminder.untilIso).trim().slice(0, 10)}`;
    }
  }
  return `No window in next ${scanDays} days`;
}

/**
 * Resolve a target's equatorial coordinates (RA/Dec) and magnitude at a specific timestamp.
 * Handles dynamic Solar System bodies, comets, unified events, and fixed catalog objects.
 * @param {object} target Target descriptor
 * @param {Date} date Evaluation timestamp
 * @param {{lat:number,lon:number}|null} [location=null] Observer coordinates (used for topocentric Moon)
 * @returns {{ra:number,dec:number,mag?:number,kind:string,eventType?:string}|null} Equatorial state or null if unresolved
 */
export function resolveObjEqAt(target, date, location = null) {
  if (!target) return null;
  const lowerName = String(target.name || target.query || "").trim().toLowerCase();

  if (target.kind === "sun" || lowerName === "sun") {
    return { ...sunPosition(date), mag: -26.7, kind: "sun" };
  }
  if (target.kind === "moon" || lowerName === "moon") {
    const moon = location ? topocentricMoonPosition(date, location.lat, location.lon) : moonPosition(date);
    return { ...moon, mag: Number.isFinite(moon.mag) ? moon.mag : -12.7, kind: "moon" };
  }
  if (target.kind === "planet") {
    const planet = planetPositions(date).find((entry) => entry.name.toLowerCase() === lowerName);
    if (planet) return { ...planet, kind: "planet" };
  }
  if (target.eventType === "comet" && target.orbit) {
    const comet = cometPosition(target.orbit, date);
    if (comet) {
      return {
        ...comet,
        mag: Number.isFinite(target.mag) ? target.mag : comet.mag,
        kind: "event",
        eventType: "comet"
      };
    }
  }
  if (target.kind === "event") {
    const eventPos = resolveEventPosition(target, date);
    if (eventPos) {
      return {
        ra: eventPos.ra,
        dec: eventPos.dec,
        mag: eventPos.mag ?? target.mag ?? 1.5,
        kind: "event"
      };
    }
  }

  return Number.isFinite(target.ra) && Number.isFinite(target.dec)
    ? { ra: target.ra, dec: target.dec, mag: target.mag ?? 4.0, kind: target.kind || "star" }
    : null;
}

/**
 * Compute effective limiting magnitude and sky/weather conditions at a given timestamp and site.
 * @param {Date} date Evaluation timestamp
 * @param {{lat:number,lon:number,equipmentMode?:string}} location Resolved observer location
 * @param {number} bortle Bortle sky class (1–9)
 * @param {boolean} useLight Whether daylight, light pollution, and weather filtering apply
 * @param {object|null} weatherPayload Cached Open-Meteo weather payload
 * @param {number} nowMs Current epoch time in milliseconds
 * @param {object|null} [settings=null] Optional settings fallback
 * @param {Function|null} [selectWeatherFn=null] Optional weather slot selector callback
 * @returns {{lim:object,sunAlt:number,slot:object|null,cloudPct:number,weatherUncertain:boolean}} Atmospheric visibility state
 */
export function getLimForDate(
  date,
  location,
  bortle,
  useLight,
  weatherPayload,
  nowMs,
  settings = null,
  selectWeatherFn = null
) {
  const sun = sunPosition(date);
  const sunHoriz = equatorialToHorizontal(sun.ra, sun.dec, location.lat, location.lon, date, true, { ofDate: true });
  const moon = topocentricMoonPosition(date, location.lat, location.lon);
  const moonHoriz = equatorialToHorizontal(moon.ra, moon.dec, location.lat, location.lon, date, true, { ofDate: true });
  const slot = useLight && weatherPayload && selectWeatherFn ? selectWeatherFn(weatherPayload, date, nowMs) : null;
  const cloudPct = slot ? slot.cloudCoverPct : 0;

  const lim = effectiveLimitingMag({
    bortle,
    sunAlt: sunHoriz.alt,
    moonAlt: moonHoriz.alt,
    moonIllum: moon.illumination,
    cloudCoverPct: cloudPct,
    equipmentMode: location.equipmentMode || settings?.equipmentMode || "naked_eye",
    useLightPollution: Boolean(useLight),
    useDaylight: Boolean(useLight),
    useWeather: Boolean(useLight && slot)
  });

  return {
    lim,
    sunAlt: sunHoriz.alt,
    slot,
    cloudPct,
    weatherUncertain: Boolean(useLight && !slot)
  };
}

/**
 * Scan forward in 30-minute steps to find the next best observing window for one or more celestial targets.
 * Supports `all`, `any`, and `at_least` matching modes plus local time windows and sky-region constraints.
 * @param {object} reminder Reminder or planner query record
 * @param {object} location Resolved observer location
 * @param {number} bortle Effective Bortle class (1–9)
 * @param {number} startMs Scan start epoch timestamp in milliseconds
 * @param {number} nowMs Current epoch timestamp in milliseconds
 * @param {object|null} catalogs Loaded star, DSO, constellation, and city catalogs
 * @param {object|null} weatherPayload Cached Open-Meteo weather payload
 * @param {object} settings Active settings document
 * @param {object} [opts={}] Optional scan controls (`scanDays`, `selectWeatherFn`, `searchObjectsFn`)
 * @returns {object|null} Window metadata object or null if no window matches inside `scanDays`
 */
export function computeTargetWindow(
  reminder,
  location,
  bortle,
  startMs,
  nowMs,
  catalogs,
  weatherPayload,
  settings,
  {
    scanDays = SCAN_DAYS_BY_TRIGGER.object_best_vis,
    selectWeatherFn = null,
    searchObjectsFn = defaultSearchObject
  } = {}
) {
  const resolvedTargets = [];
  for (const rawTarget of normalizeReminderTargets(reminder)) {
    let target = Number.isFinite(rawTarget.ra) && Number.isFinite(rawTarget.dec)
      ? {
          kind: rawTarget.kind || "star",
          name: rawTarget.name || rawTarget.query,
          id: rawTarget.id || null,
          ra: rawTarget.ra,
          dec: rawTarget.dec,
          mag: rawTarget.mag ?? 3.5,
          eventType: rawTarget.eventType,
          orbit: rawTarget.orbit
        }
      : null;

    if (!target && rawTarget.query && catalogs) {
      target = searchObjectsFn(rawTarget.query, catalogs, new Date(startMs), location) || null;
    }
    if (target) resolvedTargets.push(target);
  }
  if (!resolvedTargets.length) return null;

  const timeWindow = normalizeTimeWindow(reminder.timeWindow);
  const matchMode = reminder.matchMode || "all";
  const requiredCount = matchMode === "any"
    ? 1
    : matchMode === "at_least"
      ? Math.max(1, Math.min(resolvedTargets.length, Math.round(Number(reminder.matchMinCount) || 1)))
      : resolvedTargets.length;

  const stepMs = 30 * 60000;
  const effectiveDays = Math.max(1, Math.min(365, Number(scanDays) || 45));

  const evaluateAt = (timeMs) => {
    const date = new Date(timeMs);
    if (timeWindow.enabled && !isMinutesInTimeWindow(getLocalMinutesOfDay(date, resolveLocationOffsetMin(date, location)), timeWindow)) {
      return null;
    }
    const env = getLimForDate(date, location, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFn);
    if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) return null;

    const matched = [];
    for (const target of resolvedTargets) {
      const lowerName = String(target.name || "").trim().toLowerCase();
      const isDaytimeObject = target.kind === "sun" || target.kind === "moon" || lowerName === "venus";
      if (!isDaytimeObject && env.sunAlt > -6) continue;

      const resolvedPos = resolveObjEqAt(target, date, location);
      if (!resolvedPos) continue;

      const horiz = equatorialToHorizontal(
        resolvedPos.ra,
        resolvedPos.dec,
        location.lat,
        location.lon,
        date,
        true,
        { ofDate: target.kind === "sun" || target.kind === "moon" }
      );
      if (!isInSkyRegion(horiz.az, horiz.alt, reminder.skyRegion)) continue;

      if (
        reminder.useLightSettings &&
        target.kind !== "constellation" &&
        !isDaytimeObject &&
        Number.isFinite(resolvedPos.mag) &&
        resolvedPos.mag + extinctionMag(horiz.alt) * 0.5 > env.lim.nelm + 0.2
      ) {
        continue;
      }
      matched.push({ target, horiz, resolvedPos, isDaytimeObject });
    }

    if (matched.length < requiredCount) return null;

    const minAlt = matched.reduce((minSoFar, item) => Math.min(minSoFar, item.horiz.alt), 90);
    const avgAlt = matched.reduce((sum, item) => sum + item.horiz.alt, 0) / matched.length;
    const allDaytime = matched.every((item) => item.isDaytimeObject);
    const twilightPenalty = allDaytime ? 0 : Math.max(0, 18 + env.sunAlt) * 0.6;
    const score = matched.length * 100 + minAlt * 0.6 + avgAlt * 0.4 - twilightPenalty - env.cloudPct * 0.2;
    return { matched, minAlt, env, score };
  };

  let best = null;
  for (let timeMs = startMs; timeMs <= startMs + effectiveDays * 86400000; timeMs += stepMs) {
    if (best && timeMs - best.timeMs > 10 * 3600000) break;
    const candidate = evaluateAt(timeMs);
    if (candidate && (!best || candidate.score > best.score)) {
      best = { timeMs, ...candidate };
    }
  }
  if (!best) return null;

  let windowStartMs = best.timeMs;
  let windowEndMs = best.timeMs;
  let staysVisibleAllDay = true;

  for (let timeMs = best.timeMs - stepMs; timeMs >= startMs && best.timeMs - timeMs <= 12 * 3600000; timeMs -= stepMs) {
    if (!evaluateAt(timeMs)) break;
    windowStartMs = timeMs;
  }
  for (let timeMs = best.timeMs + stepMs; timeMs <= best.timeMs + 24 * 3600000; timeMs += stepMs) {
    if (!evaluateAt(timeMs)) {
      staysVisibleAllDay = false;
      break;
    }
    windowEndMs = timeMs;
  }

  const rawEventEndMs = staysVisibleAllDay
    ? windowStartMs + 24 * 3600000
    : clampEndToTimeWindow(windowEndMs, windowEndMs + stepMs, location, timeWindow);
  const eventEndMs = Math.max(windowStartMs + stepMs, rawEventEndMs);
  const detail = resolvedTargets.length === 1
    ? `${best.matched[0].target.name || reminder.targetQuery} peaks at ${best.matched[0].horiz.alt.toFixed(0)}° ${best.matched[0].horiz.compass}`
    : `${best.matched.map((item) => item.target.name).slice(0, 3).join(", ")}${best.matched.length > 3 ? "…" : ""} (${best.matched.length}/${resolvedTargets.length} visible, min ${best.minAlt.toFixed(0)}°)`;
  const durationHours = Math.max(
    MIN_TTL_HOURS,
    Math.min(MAX_TTL_HOURS, (eventEndMs - windowStartMs) / 3600000)
  );

  return {
    windowStartMs,
    peakMs: best.timeMs,
    eventStartMs: best.timeMs,
    eventEndMs,
    durationHours,
    detail,
    weatherUncertain: best.env.weatherUncertain,
    cloudPct: best.env.slot ? best.env.cloudPct : null,
    matchedTargets: best.matched.map((item) => formatMatchedTarget(item.target, item.horiz, item.resolvedPos)),
    location
  };
}

/**
 * Scan forward in 1-hour steps to find when at least `minCount` planets, DSOs, or events are simultaneously visible.
 * @param {object} reminder Reminder or planner query record
 * @param {object} location Resolved observer location
 * @param {number} bortle Effective Bortle class (1–9)
 * @param {number} startMs Scan start epoch timestamp in milliseconds
 * @param {number} nowMs Current epoch timestamp in milliseconds
 * @param {object|null} catalogs Loaded star, DSO, constellation, and city catalogs
 * @param {object|null} dynamicEvents Dynamic USNO/COBS events document
 * @param {object|null} weatherPayload Cached Open-Meteo weather payload
 * @param {object} settings Active settings document
 * @param {object} [opts={}] Optional scan controls (`scanDays`, `selectWeatherFn`)
 * @returns {object|null} Window metadata object or null if no window matches inside `scanDays`
 */
export function computeVisibleCountWindow(
  reminder,
  location,
  bortle,
  startMs,
  nowMs,
  catalogs,
  dynamicEvents,
  weatherPayload,
  settings,
  { scanDays = SCAN_DAYS_BY_TRIGGER.visible_count, selectWeatherFn = null } = {}
) {
  const minCount = Math.max(1, Math.min(50, Math.round(Number(reminder.minCount) || 3)));
  const category = reminder.category || "any";
  const stepMs = 60 * 60000;
  const timeWindow = normalizeTimeWindow(reminder.timeWindow);
  const effectiveDays = Math.max(1, Math.min(365, Number(scanDays) || 14));
  const eventPool = (category === "events" || category === "any")
    ? buildUnifiedEvents(new Date(startMs), { lat: location.lat, lon: location.lon, dynamicEvents, days: effectiveDays + 6 })
    : [];

  const evaluateAt = (timeMs) => {
    const date = new Date(timeMs);
    if (timeWindow.enabled && !isMinutesInTimeWindow(getLocalMinutesOfDay(date, resolveLocationOffsetMin(date, location)), timeWindow)) {
      return null;
    }
    const env = getLimForDate(date, location, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFn);
    if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) return null;

    const isDaytime = env.sunAlt > -6;
    if (category !== "events" && category !== "any" && isDaytime) return null;

    let count = 0;
    const limitingMag = reminder.useLightSettings ? env.lim.nelm : 6.2;
    const sample = [];

    if ((!isDaytime || category === "planets") && (category === "planets" || category === "any")) {
      for (const planet of planetPositions(date)) {
        if (planet.mag <= limitingMag) {
          const horiz = equatorialToHorizontal(planet.ra, planet.dec, location.lat, location.lon, date);
          if (isInSkyRegion(horiz.az, horiz.alt, reminder.skyRegion)) {
            count++;
            if (sample.length < 5) sample.push(formatMatchedTarget(planet, horiz, planet));
          }
        }
      }
    }

    if (!isDaytime && (category === "dsos" || category === "any")) {
      for (const dso of catalogs?.dsos || []) {
        if ((dso.mag ?? 9.5) <= limitingMag) {
          const horiz = equatorialToHorizontal(dso.ra, dso.dec, location.lat, location.lon, date);
          if (isInSkyRegion(horiz.az, horiz.alt, reminder.skyRegion)) {
            count++;
            if (sample.length < 5) sample.push(formatMatchedTarget(dso, horiz, dso));
          }
        }
      }
    }

    if (category === "events" || category === "any") {
      for (const event of eventPool) {
        if ((category === "any" && event.eventType === "planet_highlight") || (isDaytime && event.eventType !== "solar_eclipse")) {
          continue;
        }
        const eventVis = evaluateEventVisibility(event, date, {
          lat: location.lat,
          lon: location.lon,
          lim: env.lim,
          horizonOn: true,
          weatherOn: Boolean(reminder.useLightSettings && env.slot),
          cloudCoverPct: env.cloudPct
        });
        if (eventVis.visible && eventVis.pos && isInSkyRegion(eventVis.az, eventVis.alt, reminder.skyRegion)) {
          count++;
          if (sample.length < 5) {
            sample.push({
              name: event.name || "Event",
              kind: "event",
              id: event.id || null,
              ra: eventVis.pos.ra ?? null,
              dec: eventVis.pos.dec ?? null,
              alt: eventVis.alt,
              az: eventVis.az,
              compass: eventVis.compass || ""
            });
          }
        }
      }
    }

    return { count, env, sample };
  };

  for (let timeMs = startMs; timeMs <= startMs + effectiveDays * 86400000; timeMs += stepMs) {
    const firstMatch = evaluateAt(timeMs);
    if (!firstMatch || firstMatch.count < minCount) continue;

    let windowEndMs = timeMs;
    let staysVisibleAllDay = true;
    for (let nextMs = timeMs + stepMs; nextMs <= timeMs + 24 * 3600000; nextMs += stepMs) {
      const nextMatch = evaluateAt(nextMs);
      if (!nextMatch || nextMatch.count < minCount) {
        staysVisibleAllDay = false;
        break;
      }
      windowEndMs = nextMs;
    }

    const eventEndMs = staysVisibleAllDay
      ? timeMs + 24 * 3600000
      : clampEndToTimeWindow(windowEndMs, Math.max(timeMs + stepMs, windowEndMs + stepMs), location, timeWindow);
    const durationHours = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (eventEndMs - timeMs) / 3600000));
    return {
      windowStartMs: timeMs,
      peakMs: timeMs,
      eventStartMs: timeMs,
      eventEndMs,
      durationHours,
      detail: `${firstMatch.count} visible ${category === "any" ? "objects/events" : category} match criteria`,
      weatherUncertain: firstMatch.env.weatherUncertain,
      cloudPct: firstMatch.env.slot ? firstMatch.env.cloudPct : null,
      matchedTargets: firstMatch.sample,
      location
    };
  }
  return null;
}

/**
 * Find the next visible window for a celestial event (`event_best_vis` or `event_before`).
 * Accounts for local eclipse peaks, ongoing events, local time windows, sky regions, and weather.
 * @param {object} reminder Reminder or planner query record
 * @param {object} location Resolved observer location
 * @param {number} bortle Effective Bortle class (1–9)
 * @param {number} startMs Scan start epoch timestamp in milliseconds
 * @param {number} nowMs Current epoch timestamp in milliseconds
 * @param {object|null} dynamicEvents Dynamic USNO/COBS events document
 * @param {object|null} weatherPayload Cached Open-Meteo weather payload
 * @param {object} settings Active settings document
 * @param {Array<object>|null} [unifiedCache=null] Precomputed unified events list for multi-window scans
 * @param {object} [opts={}] Optional scan controls (`scanDays`, `selectWeatherFn`)
 * @returns {object|null} Window metadata object or null if no matching event occurs inside `scanDays`
 */
export function computeEventWindow(
  reminder,
  location,
  bortle,
  startMs,
  nowMs,
  dynamicEvents,
  weatherPayload,
  settings,
  unifiedCache = null,
  { scanDays = SCAN_DAYS_BY_TRIGGER.event_best_vis, selectWeatherFn = null } = {}
) {
  const timeWindow = normalizeTimeWindow(reminder.timeWindow);
  const effectiveDays = Math.max(1, Math.min(365, Number(scanDays) || 180));
  const allEvents = unifiedCache || buildUnifiedEvents(new Date(startMs), {
    lat: location.lat,
    lon: location.lon,
    dynamicEvents,
    startDate: new Date(startMs - 48 * 3600000),
    days: effectiveDays + 2
  });
  const queryText = String(reminder.eventQuery || "").trim();
  const candidates = queryText ? searchEvents(allEvents, queryText, { limit: 25 }) : allEvents;
  const maxHorizonMs = startMs + effectiveDays * 86400000;

  for (const event of candidates) {
    const baseMs = event.date ? event.date.getTime() : startMs + 3600000;
    if (baseMs > maxHorizonMs) continue;

    let durationHours = Math.min(MAX_TTL_HOURS, Math.max(MIN_TTL_HOURS, Number(event.windowHours || 3)));
    let activeMs = baseMs;

    if (event.eventType === "solar_eclipse") {
      const localEclipse = findLocalSolarEclipse(event.date || new Date(baseMs), location.lat, location.lon);
      if (localEclipse.visibleLocally) activeMs = localEclipse.localPeakDate.getTime();
      durationHours = 2.5;
    } else if (event.eventType === "lunar_eclipse") {
      const localEclipse = findLocalLunarEclipse(event.date || new Date(baseMs), location.lat, location.lon);
      if (localEclipse.visibleLocally) activeMs = localEclipse.localPeakDate.getTime();
      durationHours = 4;
    }

    const eventEndMs = activeMs + durationHours * 3600000;
    if (eventEndMs <= startMs) continue;

    const isOngoing = activeMs < startMs;
    if (isOngoing && Number(reminder.searchAfterMs || 0) > activeMs) continue;

    const baseEnv = getLimForDate(
      new Date(isOngoing ? startMs : activeMs),
      location,
      bortle,
      reminder.useLightSettings,
      weatherPayload,
      nowMs,
      settings,
      selectWeatherFn
    );
    const locVis = evaluateEventForLocation(event, {
      lat: location.lat,
      lon: location.lon,
      lim: baseEnv.lim,
      horizonOn: true,
      equipmentMode: location.equipmentMode
    });
    if (!locVis.visible) continue;

    let notifyAtMs = activeMs;
    let eventStartMs = activeMs;
    let remainingDurationHours = durationHours;

    if (
      reminder.triggerType === "event_best_vis" &&
      event.eventType !== "solar_eclipse" &&
      event.eventType !== "lunar_eclipse"
    ) {
      const eventStepMs = 30 * 60000;
      const scanStartMs = Math.max(startMs, event.eventType === "comet" ? startMs : activeMs - Math.min(72, durationHours) * 1800000);
      const scanEndMs = Math.min(maxHorizonMs, event.eventType === "comet" ? startMs + 30 * 86400000 : eventEndMs);
      const evaluateEventSample = (timeMs) => {
        const sampleDate = new Date(timeMs);
        const offsetMin = resolveLocationOffsetMin(sampleDate, location);
        if (timeWindow.enabled && !isMinutesInTimeWindow(getLocalMinutesOfDay(sampleDate, offsetMin), timeWindow)) return null;

        const env = getLimForDate(sampleDate, location, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFn);
        if ((reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) || (event.eventType !== "season" && env.sunAlt > -6)) {
          return null;
        }
        const eventPos = resolveEventPosition(event, sampleDate);
        if (!eventPos) return null;

        const horiz = equatorialToHorizontal(
          eventPos.ra,
          eventPos.dec,
          location.lat,
          location.lon,
          sampleDate,
          true,
          { ofDate: event.eventType === "moon_phase" || event.eventType === "season" }
        );
        if (!isInSkyRegion(horiz.az, horiz.alt, reminder.skyRegion)) return null;

        const score = horiz.alt - Math.max(0, 18 + env.sunAlt) * 0.6 - env.cloudPct * 0.2;
        return { timeMs, horiz, eventPos, env, score };
      };

      let bestSample = null;
      for (let timeMs = scanStartMs; timeMs <= scanEndMs; timeMs += eventStepMs) {
        const sample = evaluateEventSample(timeMs);
        if (sample && (!bestSample || sample.score > bestSample.score)) {
          bestSample = sample;
        }
      }

      if (!bestSample) continue;
      let winStartMs = bestSample.timeMs;
      let winEndMs = bestSample.timeMs;
      for (let timeMs = bestSample.timeMs - eventStepMs; timeMs >= scanStartMs && bestSample.timeMs - timeMs <= 12 * 3600000; timeMs -= eventStepMs) {
        if (!evaluateEventSample(timeMs)) break;
        winStartMs = timeMs;
      }
      for (let timeMs = bestSample.timeMs + eventStepMs; timeMs <= scanEndMs && timeMs - bestSample.timeMs <= 12 * 3600000; timeMs += eventStepMs) {
        if (!evaluateEventSample(timeMs)) break;
        winEndMs = timeMs;
      }
      const paddedEndMs = Math.min(eventEndMs, clampEndToTimeWindow(winEndMs, winEndMs + eventStepMs, location, timeWindow));
      const finalEndMs = Math.max(winStartMs + eventStepMs, paddedEndMs);
      const exactDurationHours = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (finalEndMs - winStartMs) / 3600000));
      return {
        windowStartMs: winStartMs,
        peakMs: bestSample.timeMs,
        eventStartMs: bestSample.timeMs,
        notifyAtMs: winStartMs,
        eventEndMs: finalEndMs,
        durationHours: exactDurationHours,
        detail: `${event.name} peaks at ${bestSample.horiz.alt.toFixed(0)}° ${bestSample.horiz.compass}`,
        weatherUncertain: bestSample.env.weatherUncertain,
        cloudPct: bestSample.env.slot ? bestSample.env.cloudPct : null,
        matchedTargets: [{
          name: event.name,
          kind: "event",
          id: event.id || null,
          ra: bestSample.eventPos.ra,
          dec: bestSample.eventPos.dec,
          alt: bestSample.horiz.alt,
          az: bestSample.horiz.az,
          compass: bestSample.horiz.compass
        }],
        location
      };
    }

    if (isOngoing) {
      notifyAtMs = startMs;
      eventStartMs = startMs;
      remainingDurationHours = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (eventEndMs - startMs) / 3600000));
    } else if (reminder.triggerType === "event_before") {
      const leadMs = Math.max(5, Number(reminder.leadMinutes) || 30) * 60000;
      notifyAtMs = Math.max(startMs, activeMs - leadMs);
      remainingDurationHours = Math.max(MIN_TTL_HOURS, Math.min(MAX_TTL_HOURS, (eventEndMs - notifyAtMs) / 3600000));
    }

    const checkDate = new Date(eventStartMs);
    const offsetMin = resolveLocationOffsetMin(checkDate, location);
    if (timeWindow.enabled) {
      if (!isMinutesInTimeWindow(getLocalMinutesOfDay(checkDate, offsetMin), timeWindow)) continue;
      const clampedMs = clampWakeIntoTimeWindow(notifyAtMs, eventStartMs, offsetMin, timeWindow);
      if (clampedMs === null) continue;
      notifyAtMs = Math.max(startMs, clampedMs);
    }

    const eventPos = resolveEventPosition(event, checkDate);
    let horiz = null;
    if (eventPos) {
      horiz = equatorialToHorizontal(
        eventPos.ra,
        eventPos.dec,
        location.lat,
        location.lon,
        checkDate,
        true,
        {
          ofDate: event.eventType === "solar_eclipse" ||
            event.eventType === "lunar_eclipse" ||
            event.eventType === "moon_phase" ||
            event.eventType === "season"
        }
      );
      if (!isInSkyRegion(horiz.az, horiz.alt, reminder.skyRegion)) continue;
    }

    const env = getLimForDate(checkDate, location, bortle, reminder.useLightSettings, weatherPayload, nowMs, settings, selectWeatherFn);
    if (reminder.useLightSettings && env.slot && env.cloudPct >= OVERCAST_CLOUD_PCT) continue;

    return {
      windowStartMs: eventStartMs,
      peakMs: eventStartMs,
      eventStartMs,
      notifyAtMs,
      eventEndMs,
      durationHours: remainingDurationHours,
      detail: `${event.name} (${locVis.compass || "visible"})`,
      weatherUncertain: env.weatherUncertain,
      cloudPct: env.slot ? env.cloudPct : null,
      matchedTargets: eventPos && horiz
        ? [{
            name: event.name,
            kind: "event",
            id: event.id || null,
            ra: eventPos.ra,
            dec: eventPos.dec,
            alt: horiz.alt,
            az: horiz.az,
            compass: horiz.compass
          }]
        : [],
      location
    };
  }
  return null;
}

/**
 * Unified single-window visibility computation shared by Kindroid backend reminders and the standalone Visibility Planner.
 * Dispatches to target, visible-count, or event window evaluators based on `query.triggerType`.
 * @param {object} query Reminder or planner query record
 * @param {object} [opts={}] Evaluation context (`startMs`, `nowMs`, `settings`, `cats`, `dynamicEvents`, `weatherPayload`, `unifiedCache`, `scanDays`, `selectWeatherFn`, `searchObjectsFn`)
 * @returns {object|null} Next matching visibility window or null
 */
export function computeNextWindow(
  query,
  {
    startMs = null,
    nowMs = Date.now(),
    settings = {},
    cats = null,
    dynamicEvents = null,
    weatherPayload = null,
    unifiedCache = null,
    scanDays = null,
    selectWeatherFn = null,
    searchObjectsFn = defaultSearchObject
  } = {}
) {
  const location = resolveReminderLocation(query, settings);
  if (!location) return null;

  const explicitBortle = optNum(query.bortle);
  const bortle = explicitBortle !== null ? Math.max(1, Math.min(9, Math.round(explicitBortle))) : location.bortle;
  const effectiveStartMs = Number.isFinite(startMs) ? startMs : Math.max(nowMs + 60000, Number(query.searchAfterMs || 0));
  const effectiveDays = Number.isFinite(scanDays) && scanDays > 0
    ? Math.max(1, Math.min(365, scanDays))
    : (SCAN_DAYS_BY_TRIGGER[query.triggerType] || 180);

  let result;
  if (query.triggerType === "object_best_vis") {
    result = computeTargetWindow(query, location, bortle, effectiveStartMs, nowMs, cats, weatherPayload, settings, {
      scanDays: effectiveDays,
      selectWeatherFn,
      searchObjectsFn
    });
  } else if (query.triggerType === "visible_count") {
    result = computeVisibleCountWindow(query, location, bortle, effectiveStartMs, nowMs, cats, dynamicEvents, weatherPayload, settings, {
      scanDays: effectiveDays,
      selectWeatherFn
    });
  } else {
    result = computeEventWindow(query, location, bortle, effectiveStartMs, nowMs, dynamicEvents, weatherPayload, settings, unifiedCache, {
      scanDays: effectiveDays,
      selectWeatherFn
    });
  }

  if (!result) return null;
  if (query.recurrence === "until_date" && query.untilIso) {
    const untilMs = parseUntilMs(query.untilIso);
    if (Number.isFinite(untilMs) && result.eventStartMs > untilMs) return null;
  }
  return result;
}
