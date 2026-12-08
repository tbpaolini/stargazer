/**
 * Fast Kin action handlers: sky_report, lookup_object, sky_events.
 */

import { filesGetJson, filesPut } from "./kin_cli.js";
import { loadAllCatalogs, resolveLocation, searchCelestialObjects } from "./catalog_loader.js";
import { getWeather } from "./weather.js";
import { PACK_CONFIG } from "../screen/pack_config.js";
import {
  equatorialToHorizontal,
  sunPosition,
  sunTimes,
  moonPosition,
  planetPositions,
  riseTransitSet,
  bvToKelvin,
  bvToRgb,
  effectiveLimitingMag,
  upcomingEvents,
  formatRa,
  formatDec
} from "../screen/astro.js";

function parseDateInput(dtStr) {
  if (!dtStr) return new Date();
  const d = new Date(dtStr);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid datetime: "${dtStr}". Use ISO 8601 format like 2026-12-07T22:00:00Z.`);
  }
  return d;
}

function fmtUtcTime(d) {
  if (!d) return "—";
  return d.toISOString().slice(11, 16) + " UTC";
}

function fmtDateShort(d) {
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

async function loadContext(input, deps = {}) {
  const settings = (await filesGetJson("state/settings.json")) || {};
  const catalogs = await loadAllCatalogs({
    includeAmateur: true,
    includeCities: true,
    autoDownload: deps.autoDownload !== false,
    settings,
    fetchFn: deps.fetchFn || fetch
  });
  const date = parseDateInput(input.datetime);
  const loc = resolveLocation(input, settings, catalogs.cities);
  const equipmentMode = input.equipment || settings.equipmentMode || (catalogs.amateurLoaded ? "amateur" : "naked_eye");
  const useLightPollution = settings.useLightPollution !== false;
  const useDaylight = settings.useDaylight !== false;
  const useWeather = Boolean(settings.useWeather);

  let weather = null;
  const isNearNow = Math.abs(date.getTime() - Date.now()) < 3 * 3600 * 1000;
  if (useWeather && isNearNow) {
    try {
      weather = await getWeather(loc.lat, loc.lon, { fetchFn: deps.fetchFn || fetch });
    } catch {
      weather = null;
    }
  }

  return { settings, catalogs, date, loc, equipmentMode, useLightPollution, useDaylight, useWeather, weather };
}

export async function handleSkyReport(input = {}, deps = {}) {
  const { catalogs, date, loc, equipmentMode, useLightPollution, useDaylight, useWeather, weather } =
    await loadContext(input, deps);

  const sun = sunPosition(date);
  const sunH = equatorialToHorizontal(sun.ra, sun.dec, loc.lat, loc.lon, date);
  const sTimes = sunTimes(date, loc.lat, loc.lon);

  const moon = moonPosition(date);
  const moonH = equatorialToHorizontal(moon.ra, moon.dec, loc.lat, loc.lon, date);
  const moonRts = riseTransitSet(moon.ra, moon.dec, loc.lat, loc.lon, date);

  const lim = effectiveLimitingMag({
    bortle: loc.bortle,
    sunAlt: sunH.alt,
    moonAlt: moonH.alt,
    moonIllum: moon.illumination,
    cloudCoverPct: weather?.cloudCoverPct ?? 0,
    equipmentMode,
    useLightPollution,
    useDaylight,
    useWeather: Boolean(weather)
  });

  const planets = planetPositions(date)
    .map((p) => {
      const h = equatorialToHorizontal(p.ra, p.dec, loc.lat, loc.lon, date);
      return { ...p, ...h };
    })
    .filter((p) => p.alt > 2 && p.mag <= lim.nelm + 0.3)
    .sort((a, b) => a.mag - b.mag);

  const stars = catalogs.stars
    .filter((s) => s.mag <= Math.min(lim.nelm, 4.0))
    .map((s) => ({ ...s, ...equatorialToHorizontal(s.ra, s.dec, loc.lat, loc.lon, date) }))
    .filter((s) => s.alt > 8)
    .sort((a, b) => a.mag - b.mag)
    .slice(0, 10);

  const dsos = catalogs.dsos
    .filter((d) => (d.mag ?? 9) <= lim.nelm + 0.5)
    .map((d) => ({ ...d, ...equatorialToHorizontal(d.ra, d.dec, loc.lat, loc.lon, date) }))
    .filter((d) => d.alt > 12)
    .sort((a, b) => (a.mag ?? 9) - (b.mag ?? 9))
    .slice(0, 8);

  const consts = catalogs.constellations
    .map((c) => ({ ...c, ...equatorialToHorizontal(c.ra, c.dec, loc.lat, loc.lon, date) }))
    .filter((c) => c.alt > 20)
    .sort((a, b) => b.alt - a.alt)
    .slice(0, 8);

  const skyState =
    sunH.alt >= 0
      ? `Daylight (Sun ${sunH.alt.toFixed(1)}° ${sunH.compass})`
      : sunH.alt >= -6
      ? `Civil Twilight (Sun ${sunH.alt.toFixed(1)}°)`
      : sunH.alt >= -12
      ? `Nautical Twilight (Sun ${sunH.alt.toFixed(1)}°)`
      : sunH.alt >= -18
      ? `Astronomical Twilight (Sun ${sunH.alt.toFixed(1)}°)`
      : "Astronomical Darkness";

  const lines = [
    `SKY REPORT — ${loc.name} (${loc.lat.toFixed(2)}°, ${loc.lon.toFixed(2)}°) @ ${fmtDateShort(date)}`,
    `Conditions: ${skyState} | Bortle ${loc.bortle} | Mode: ${equipmentMode === "amateur" ? "Amateur Optics" : "Naked Eye"} | Est. Limiting Mag: ${lim.nelm}`,
    `Sun: Sunset ${fmtUtcTime(sTimes.sunset)} | Astro Dusk ${fmtUtcTime(sTimes.astroDusk)} | Dawn ${fmtUtcTime(sTimes.astroDawn)} | Sunrise ${fmtUtcTime(sTimes.sunrise)}`,
    `Moon: ${moon.phaseName} (${Math.round(moon.illumination * 100)}% lit) — ${moonH.alt > 0 ? `Up at Alt ${moonH.alt.toFixed(1)}° ${moonH.compass}` : `Below horizon (Alt ${moonH.alt.toFixed(1)}°)`} | Rise ${fmtUtcTime(moonRts.rise)} / Set ${fmtUtcTime(moonRts.set)}`
  ];

  if (weather) {
    lines.push(
      `Weather (Open-Meteo): ${weather.rating} — Cloud cover ${weather.cloudCoverPct}%, Visibility ${weather.visibilityKm} km, Temp ${weather.tempC}°C`
    );
  }

  lines.push(
    planets.length
      ? `Planets Visible: ${planets.map((p) => `${p.name} (mag ${p.mag}, Alt ${p.alt.toFixed(0)}° ${p.compass})`).join("; ")}`
      : "Planets Visible: None currently clear of horizon/glare."
  );

  lines.push(
    stars.length
      ? `Brightest Stars Up: ${stars.map((s) => `${s.name || s.bf || "HIP " + s.hip} (${s.con}, mag ${s.mag.toFixed(1)}, ${s.alt.toFixed(0)}° ${s.compass})`).join("; ")}`
      : "Brightest Stars Up: Washed out by daylight/clouds (only Sun/Moon/brightest planets)."
  );

  if (consts.length && sunH.alt < -6) {
    lines.push(`Prominent Constellations: ${consts.map((c) => `${c.name} (${c.alt.toFixed(0)}° ${c.compass})`).join(", ")}`);
  }

  if (dsos.length && sunH.alt < -6) {
    lines.push(
      `Top Deep-Sky Targets: ${dsos.map((d) => `${d.messier || d.id}${d.name ? " " + d.name : ""} (${d.type}, mag ${d.mag ?? "?"}, ${d.alt.toFixed(0)}° ${d.compass})`).join("; ")}`
    );
  }

  return lines.join("\n").slice(0, 3900);
}

export async function handleLookupObject(input = {}, deps = {}) {
  const query = String(input.query || "").trim();
  if (!query) {
    throw new Error("Missing required 'query' parameter.");
  }

  const { catalogs, date, loc, equipmentMode, useLightPollution, useDaylight, weather } =
    await loadContext(input, deps);

  const matches = searchCelestialObjects(query, catalogs, date, 3);
  if (!matches.length) {
    return `No celestial object found matching "${query}" in Stargazer's offline catalogs${catalogs.amateurLoaded ? " (including Amateur Pack)" : ""}.`;
  }

  const obj = matches[0];
  const horiz = equatorialToHorizontal(obj.ra, obj.dec, loc.lat, loc.lon, date);
  const rts = riseTransitSet(obj.ra, obj.dec, loc.lat, loc.lon, date);

  const sun = sunPosition(date);
  const sunH = equatorialToHorizontal(sun.ra, sun.dec, loc.lat, loc.lon, date);
  const moon = moonPosition(date);
  const moonH = equatorialToHorizontal(moon.ra, moon.dec, loc.lat, loc.lon, date);
  const lim = effectiveLimitingMag({
    bortle: loc.bortle,
    sunAlt: sunH.alt,
    moonAlt: moonH.alt,
    moonIllum: moon.illumination,
    cloudCoverPct: weather?.cloudCoverPct ?? 0,
    equipmentMode,
    useLightPollution,
    useDaylight,
    useWeather: Boolean(weather)
  });

  const objMag = Number.isFinite(obj.mag) ? obj.mag : 4.5;
  let verdict = "Visible";
  if (obj.kind !== "sun" && weather && weather.cloudCoverPct > 85) {
    verdict = `Obscured by overcast clouds (${weather.cloudCoverPct}%)`;
  } else if (horiz.alt <= 0) {
    verdict = `Below horizon (Alt ${horiz.alt.toFixed(1)}°)`;
  } else if (obj.kind !== "sun" && obj.kind !== "moon" && objMag > lim.nelm) {
    verdict = sunH.alt > -6
      ? "Washed out by daylight/twilight"
      : `Too faint for current limit (mag ${objMag.toFixed(2)} > NELM ${lim.nelm})`;
  }

  const label = obj.name || obj.messier || obj.id || obj.bf || `HIP ${obj.hip}`;
  const codes = [
    obj.messier,
    obj.id && obj.id !== obj.messier ? obj.id : "",
    obj.hip ? `HIP ${obj.hip}` : "",
    obj.hr ? `HR ${obj.hr}` : "",
    obj.bf
  ]
    .filter(Boolean)
    .join(" / ");

  const lines = [
    `OBJECT: ${label}${codes ? ` [${codes}]` : ""} — ${obj.type || (obj.kind === "star" ? "Star" : obj.kind)}`,
    `Location & Time: ${loc.name} @ ${fmtDateShort(date)}`,
    `Status: ${verdict}`,
    `Position: Alt ${horiz.alt.toFixed(1)}°, Az ${horiz.az.toFixed(1)}° (${horiz.compass}) | RA ${formatRa(obj.ra)}, Dec ${formatDec(obj.dec)}`,
    `Rise/Transit/Set: ${
      rts.circumpolar
        ? `Circumpolar (never sets) | Transit ${fmtUtcTime(rts.transit)}`
        : rts.neverRises
        ? "Never rises from this latitude"
        : `Rise ${fmtUtcTime(rts.rise)} | Transit ${fmtUtcTime(rts.transit)} | Set ${fmtUtcTime(rts.set)}`
    }`
  ];

  if (Number.isFinite(obj.mag)) {
    lines.push(`Apparent Magnitude: ${obj.mag.toFixed(2)}`);
  }

  if (obj.kind === "star") {
    const rgb = bvToRgb(obj.bv);
    const tempK = bvToKelvin(obj.bv);
    const distLy = Number.isFinite(obj.distPc) ? `${(obj.distPc * 3.26156).toFixed(1)} ly (${obj.distPc} pc)` : "Unknown";
    lines.push(`Color & Temp: ${rgb.label} (~${tempK.toLocaleString()} K)${obj.spect ? ` | Spectral: ${obj.spect}` : ""}`);
    lines.push(`Distance: ${distLy}${obj.con ? ` | Constellation: ${obj.con}` : ""}`);
  } else if (obj.kind === "planet") {
    lines.push(`Distance from Earth: ${obj.distAU} AU | Angular Diameter: ${obj.angDiamArcsec}" | Sun Elongation: ${obj.elongationDeg}°`);
  } else if (obj.kind === "moon") {
    lines.push(`Phase: ${obj.phaseName} (${Math.round(obj.illumination * 100)}% lit, Age ${obj.ageDays.toFixed(1)}d) | Distance: ${Math.round(obj.distKm).toLocaleString()} km`);
  } else if (obj.kind === "dso") {
    lines.push(`Constellation: ${obj.con || "—"} | Apparent Size: ${obj.sizeArcmin ? obj.sizeArcmin + "'" : "—"}`);
  }

  const triviaEntry =
    catalogs.trivia[label] ||
    catalogs.trivia[obj.messier] ||
    catalogs.trivia[obj.id] ||
    (obj.kind === "constellation" ? { t: obj.lore } : null);
  if (triviaEntry?.t) {
    lines.push(`Trivia: ${triviaEntry.t}`);
  }

  lines.push(`Credit: ${obj.credit || PACK_CONFIG.credits.stars}`);

  if (input.highlight === true) {
    await filesPut("state/kin_highlight.json", {
      query,
      kind: obj.kind,
      id: obj.id || obj.hip || label,
      name: label,
      ra: obj.ra,
      dec: obj.dec,
      setAtMs: Date.now()
    });
    lines.push("Screen Highlight: Pinned on your Stargazer star map.");
  }

  return lines.join("\n").slice(0, 3900);
}

export async function handleSkyEvents(input = {}, deps = {}) {
  const { catalogs, date, loc } = await loadContext(input, deps);
  const days = Math.max(1, Math.min(180, Number(input.days) || 30));

  if (input.target) {
    const matches = searchCelestialObjects(input.target, catalogs, date, 1);
    if (!matches.length) {
      return `Could not find target "${input.target}" to compute its best observing window.`;
    }
    const obj = matches[0];
    let best = null;
    for (let h = 0; h <= days * 24; h += 3) {
      const dt = new Date(date.getTime() + h * 3600000);
      const sun = sunPosition(dt);
      const sunH = equatorialToHorizontal(sun.ra, sun.dec, loc.lat, loc.lon, dt);
      if (sunH.alt > -10) continue;
      const tH = equatorialToHorizontal(obj.ra, obj.dec, loc.lat, loc.lon, dt);
      if (tH.alt > 15 && (!best || tH.alt > best.alt)) {
        best = { dt, alt: tH.alt, az: tH.az, compass: tH.compass };
      }
    }
    const label = obj.name || obj.messier || obj.id || input.target;
    if (!best) {
      return `${label} does not rise above 15° in dark skies from ${loc.name} within the next ${days} days.`;
    }
    return `BEST OBSERVING WINDOW for ${label} from ${loc.name}: ${fmtDateShort(best.dt)} — Altitude ${best.alt.toFixed(1)}° ${best.compass} in dark sky.`;
  }

  const ev = upcomingEvents(date, days, loc.lat, loc.lon);
  const lines = [`UPCOMING SKY EVENTS — ${loc.name} (Next ${days} days from ${date.toISOString().slice(0, 10)})`];

  if (ev.moonPhases.length) {
    lines.push(
      `Moon Phases: ${ev.moonPhases.map((m) => `${m.name} (${m.date.toISOString().slice(0, 16).replace("T", " ")} UTC)`).join(" | ")}`
    );
  }
  if (ev.showers.length) {
    lines.push(
      `Meteor Showers: ${ev.showers.map((s) => `${s.name} peak ${s.date.toISOString().slice(0, 10)} (ZHR ~${s.zhr}, radiant ${s.radiantAltAtPeak}°, Moon ${s.moonIllumPct}%)`).join("; ")}`
    );
  } else {
    lines.push("Meteor Showers: No major peaks in this window.");
  }
  if (ev.seasons.length) {
    lines.push(`Seasonal Events: ${ev.seasons.map((s) => `${s.name} (${s.date.toISOString().slice(0, 10)})`).join(", ")}`);
  }
  const topPlanets = ev.planets
    .filter((p) => p.elongationDeg >= 15)
    .sort((a, b) => a.mag - b.mag)
    .slice(0, 5);
  lines.push(
    `Planetary Highlights Now: ${topPlanets.map((p) => `${p.name} (mag ${p.mag}, ${p.note}, Alt ${p.alt}° ${p.compass})`).join("; ")}`
  );

  return lines.join("\n").slice(0, 3900);
}
