/**
 * Stargazer Screen Application Controller
 * Coordinates offline ES data modules, verified Amateur/Cities pack loading,
 * Open-Meteo current + 16-day forecast weather, hybrid dynamic celestial events,
 * Default Location & light-profile Presets, draggable Info Box + Annual Visibility
 * Window Chart, and multi-name Damerau-Levenshtein fuzzy search.
 */

import {
  equatorialToHorizontal,
  sunPosition,
  moonPosition,
  planetPositions,
  riseTransitSet,
  bvToKelvin,
  bvToRgb,
  upcomingEvents,
  formatRa,
  formatDec
} from "./astro.js";
import { PACK_CONFIG } from "./pack_config.js";
import { STARS_CORE_TSV } from "./data_stars.js";
import { DSO_CORE_TSV } from "./data_dso.js";
import { CONSTELLATIONS } from "./data_constellations.js";
import { MILKY_WAY } from "./data_milky_way.js";
import { CITIES_CORE } from "./data_cities.js";
import { TRIVIA } from "./data_trivia.js";
import {
  getObjectAliases,
  searchCitiesWithFuzzy,
  searchObjectsWithFuzzy
} from "./search_utils.js";
import {
  getOrComputeVisibilityChart,
  renderVisibilityChart
} from "./vis_chart.js";
import {
  isEmbeddedInKindroid,
  canOpenExternalLinks,
  readKinFile,
  readKinText,
  writeKinFile,
  openExternalUrl,
  submitMailboxJob
} from "./kin_bridge.js";
import { SkyRenderer } from "./renderer.js";

const DEFAULT_SETTINGS = {
  location: { name: "Flagstaff Dark Sky, US", lat: 35.2, lon: -111.65 },
  defaultLocation: null,
  alwaysOpenDefaultLocation: false,
  eventsMaxAgeDays: 7,
  presets: [
    {
      name: "Flagstaff Dark Sky, US",
      lat: 35.2,
      lon: -111.65,
      bortle: 3,
      lightSettings: { bortle: 3, lightPollution: true, daylight: true, weather: false, manualMagLimit: null }
    },
    {
      name: "San Pedro de Atacama, CL",
      lat: -22.91,
      lon: -68.2,
      bortle: 1,
      lightSettings: { bortle: 1, lightPollution: true, daylight: true, weather: false, manualMagLimit: null }
    },
    {
      name: "Tokyo, JP",
      lat: 35.69,
      lon: 139.69,
      bortle: 9,
      lightSettings: { bortle: 9, lightPollution: true, daylight: true, weather: false, manualMagLimit: null }
    }
  ],
  bortle: 3,
  equipmentMode: "naked_eye",
  manualMagLimit: null,
  fovReticleDeg: 0,
  toggles: {
    constellations: true,
    constellationLabels: true,
    starLabels: true,
    dsos: true,
    milkyWay: true,
    horizon: true,
    daylight: true,
    sun: true,
    moon: true,
    planets: true,
    lightPollution: true,
    weather: false,
    altAzGrid: false,
    eqGrid: false,
    ecliptic: false,
    nightVision: false
  }
};

const state = {
  location: { ...DEFAULT_SETTINGS.location },
  defaultLocation: null,
  alwaysOpenDefaultLocation: false,
  eventsMaxAgeDays: 7,
  presets: [...DEFAULT_SETTINGS.presets],
  bortle: 3,
  equipmentMode: "naked_eye",
  manualMagLimit: null,
  fovReticleDeg: 0,
  toggles: { ...DEFAULT_SETTINGS.toggles },
  camera: { az: 180, alt: 32, fov: 72 },
  timeOffsetMs: 0,
  timeLive: true,
  playbackSpeed: 0,
  selectedObject: null,
  trackedObject: null,
  kinHighlight: null,
  weatherPayload: null,
  weather: null,
  dynamicEvents: null,
  packStatus: { installed: false },
  packSource: {
    useCustomBaseUrl: false,
    customBaseUrl: ""
  },
  showHiddenInSearch: false,
  log: { favorites: [], observed: [] }
};

const catalogs = {
  stars: [],
  dsos: [],
  constellations: [],
  milkyWay: [],
  cities: [],
  trivia: {}
};

const coreCache = {
  stars: [],
  dsos: [],
  cities: []
};

const snapshot = {
  date: new Date(),
  sun: null,
  sunHoriz: null,
  moon: null,
  moonHoriz: null,
  planets: [],
  dsos: [],
  constellations: [],
  milkyWay: [],
  limiting: null
};

const $ = (id) => document.getElementById(id);

let renderer;
let toastTimer;
let packSyncInFlight = false;
let editingPresetIndex = -1;
let editingDefaultLights = false;
let lastVisChartData = null;

function setStatusStrip(text) {
  const el = $("hud-status-strip");
  if (!text) {
    el.textContent = "";
    el.classList.add("hidden");
  } else {
    el.textContent = text;
    el.classList.remove("hidden");
  }
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3200);
}

function closeAllDrawers(exceptId = null) {
  for (const id of ["search-panel", "location-panel", "settings-panel", "tonight-panel"]) {
    if (id !== exceptId) $(id).classList.add("hidden");
  }
}

function currentLightSettingsSnapshot() {
  return {
    bortle: state.bortle,
    lightPollution: Boolean(state.toggles.lightPollution),
    daylight: Boolean(state.toggles.daylight),
    weather: Boolean(state.toggles.weather),
    manualMagLimit: state.manualMagLimit
  };
}

function applyLightSettings(ls) {
  if (!ls || typeof ls !== "object") return;
  if (Number.isFinite(ls.bortle)) state.bortle = Math.max(1, Math.min(9, ls.bortle));
  if (typeof ls.lightPollution === "boolean") state.toggles.lightPollution = ls.lightPollution;
  if (typeof ls.daylight === "boolean") state.toggles.daylight = ls.daylight;
  if (typeof ls.weather === "boolean") state.toggles.weather = ls.weather;
  if (ls.manualMagLimit !== undefined) state.manualMagLimit = ls.manualMagLimit;
}

function formatLightSummary(ls, fallbackBortle = 4) {
  const b = ls?.bortle ?? fallbackBortle;
  const lp = ls?.lightPollution === false ? "LP Off" : "LP On";
  const dl = ls?.daylight === false ? "Day Off" : "Day On";
  const wx = ls?.weather ? "Wx On" : "Wx Off";
  const mag = Number.isFinite(ls?.manualMagLimit) ? `${ls.manualMagLimit}m` : "Auto";
  return `B${b} • ${lp} • ${dl} • ${wx} • Mag ${mag}`;
}

function toLocalDatetimeInputValue(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function parseCitiesTsv(tsvText) {
  if (!tsvText) return [];
  const lines = tsvText.split(/\r?\n/);
  const cities = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const [name, ascii, admin1, country, cc, lat, lon, bortle, pop] = line.split("\t");
    const latNum = parseFloat(lat);
    const lonNum = parseFloat(lon);
    if (!name || !Number.isFinite(latNum) || !Number.isFinite(lonNum)) continue;
    cities.push({
      n: name,
      a: ascii || name,
      s: admin1 || "",
      cn: country || cc || "",
      c: cc || "",
      lat: latNum,
      lon: lonNum,
      b: parseInt(bortle, 10) || 6,
      p: parseInt(pop, 10) || 0
    });
  }
  return cities;
}

function parseStarsTsv(text, tier = "core") {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const [hip, hr, ra, dec, mag, bv, dist, spect, con, bf, name] = line.split("\t");
    const raN = parseFloat(ra);
    const decN = parseFloat(dec);
    const magN = parseFloat(mag);
    if (!Number.isFinite(raN) || !Number.isFinite(decN) || !Number.isFinite(magN)) continue;
    out.push({
      kind: "star",
      tier,
      hip: hip || "",
      hr: hr || "",
      ra: raN,
      dec: decN,
      mag: magN,
      bv: bv !== "" ? parseFloat(bv) : null,
      distPc: dist !== "" ? parseFloat(dist) : null,
      spect: spect || "",
      con: con || "",
      bf: bf || "",
      name: name || "",
      credit: PACK_CONFIG.credits.stars
    });
  }
  return out;
}

function parseDsoTsv(text, tier = "core") {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const [id, m, name, type, ra, dec, mag, size, con, alts] = line.split("\t");
    const raN = parseFloat(ra);
    const decN = parseFloat(dec);
    if (!Number.isFinite(raN) || !Number.isFinite(decN)) continue;
    out.push({
      kind: "dso",
      tier,
      id: id || m,
      messier: m || "",
      name: name || "",
      alts: alts || "",
      type: type || "Deep-Sky Object",
      ra: raN,
      dec: decN,
      mag: mag !== "" ? parseFloat(mag) : null,
      sizeArcmin: size !== "" ? parseFloat(size) : null,
      con: con || "",
      credit: PACK_CONFIG.credits.dso
    });
  }
  return out;
}

function loadCoreCatalogsSync() {
  catalogs.stars = parseStarsTsv(STARS_CORE_TSV, "core");
  catalogs.dsos = parseDsoTsv(DSO_CORE_TSV, "core");
  catalogs.constellations = CONSTELLATIONS.map((c) => ({
    ...c,
    kind: "constellation",
    type: "IAU Constellation",
    credit: PACK_CONFIG.credits.constellations
  }));
  catalogs.milkyWay = MILKY_WAY;
  catalogs.cities = CITIES_CORE;
  catalogs.trivia = TRIVIA;

  coreCache.stars = [...catalogs.stars];
  coreCache.dsos = [...catalogs.dsos];
  coreCache.cities = [...catalogs.cities];

  snapshot.dsos = catalogs.dsos;
  snapshot.constellations = catalogs.constellations;
  snapshot.milkyWay = catalogs.milkyWay;
}

function applyVerifiedPackTexts(validTexts) {
  catalogs.stars = [...coreCache.stars];
  catalogs.dsos = [...coreCache.dsos];
  catalogs.cities = [...coreCache.cities];

  if (validTexts.amateur_stars) {
    catalogs.stars = catalogs.stars.concat(parseStarsTsv(validTexts.amateur_stars, "amateur"));
  }
  if (validTexts.amateur_dso) {
    catalogs.dsos = catalogs.dsos.concat(parseDsoTsv(validTexts.amateur_dso, "amateur"));
  }
  if (validTexts.cities) {
    const parsedCities = parseCitiesTsv(validTexts.cities);
    if (parsedCities.length > 0) catalogs.cities = parsedCities;
  }
  snapshot.dsos = catalogs.dsos;
  if (renderer) renderer.uploadStars(catalogs.stars);
}

async function verifyTextIntegrityBrowser(text, spec) {
  if (typeof text !== "string" || !spec || !spec.rawBytes || !spec.rawSha256) return false;
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength !== spec.rawBytes) return false;
  if (typeof crypto !== "undefined" && crypto.subtle) {
    try {
      const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
      const hex = [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
      return hex === spec.rawSha256;
    } catch {
      return true;
    }
  }
  return true;
}

async function readKinTextWithRetry(path, timeoutMs = 25000) {
  let res = await readKinText(path, timeoutMs);
  if (!res.ok) res = await readKinText(path, timeoutMs);
  return res;
}

async function readPackTextBrowser(targetPath) {
  const metaRes = await readKinTextWithRetry(`${targetPath}.chunks.json`, 6000);
  if (metaRes.ok && !metaRes.missing && metaRes.body) {
    try {
      const meta = JSON.parse(metaRes.body);
      if (meta && meta.chunked === true && Array.isArray(meta.parts) && meta.parts.length > 0) {
        const chunks = [];
        for (const partPath of meta.parts) {
          const partRes = await readKinTextWithRetry(partPath, 25000);
          if (!partRes.ok) return { status: "error", timeout: partRes.timeout };
          if (partRes.missing) return { status: "missing" };
          chunks.push(partRes.body);
        }
        return { status: "ok", text: chunks.join("") };
      }
    } catch {
      // Fall through to single-file read
    }
  }

  const singleRes = await readKinTextWithRetry(targetPath, 25000);
  if (!singleRes.ok) return { status: "error", timeout: singleRes.timeout };
  if (singleRes.missing) return { status: "missing" };
  return { status: "ok", text: singleRes.body };
}

async function resolveScreenManifest() {
  const useCustom = Boolean(state.packSource?.useCustomBaseUrl);
  const customUrl = String(state.packSource?.customBaseUrl || "").trim().replace(/\/+$/, "");
  if (useCustom && customUrl) {
    const cached = await readKinFile("packs/custom_manifest.json");
    if (cached && cached.baseUrl === customUrl && cached.manifest?.files) {
      return { manifestSource: "remote", baseUrl: customUrl, manifest: cached.manifest, needsRemoteFetch: false };
    }
    return { manifestSource: "remote", baseUrl: customUrl, manifest: null, needsRemoteFetch: true };
  }
  return {
    manifestSource: "local",
    baseUrl: PACK_CONFIG.baseUrl,
    manifest: { version: PACK_CONFIG.version, bundle: PACK_CONFIG.bundle, files: PACK_CONFIG.files },
    needsRemoteFetch: false
  };
}

async function readAndVerifyAllSequentially(manifest) {
  const fileMap = manifest?.files || PACK_CONFIG.files;
  const validTexts = {};
  const invalidKeys = [];
  const readErrors = [];

  for (const [key, spec] of Object.entries(fileMap)) {
    const res = await readPackTextBrowser(spec.targetPath);
    if (res.status === "error") {
      readErrors.push(key);
      continue;
    }
    if (res.status === "missing") {
      invalidKeys.push(key);
      continue;
    }
    const ok = await verifyTextIntegrityBrowser(res.text, spec);
    if (ok) validTexts[key] = res.text;
    else invalidKeys.push(key);
  }

  return { validTexts, invalidKeys, readErrors };
}

async function verifyAndSyncPackFiles({ autoDownload = false, refreshRemoteManifest = false, silent = false } = {}) {
  if (!isEmbeddedInKindroid() || packSyncInFlight) return;
  packSyncInFlight = true;
  try {
    let resolved = await resolveScreenManifest();
    let activeManifest = resolved.manifest;

    let validTexts = {};
    let invalidKeys = [];
    let readErrors = [];

    if (!resolved.needsRemoteFetch && !refreshRemoteManifest && activeManifest) {
      const scan = await readAndVerifyAllSequentially(activeManifest);
      validTexts = scan.validTexts;
      invalidKeys = scan.invalidKeys;
      readErrors = scan.readErrors;
      applyVerifiedPackTexts(validTexts);

      if (readErrors.length > 0 && invalidKeys.length === 0) {
        const warnMsg = `Storage read timed out for ${readErrors.join(", ")}. Tap Verify / Download Pack to retry.`;
        $("pack-status-text").textContent = warnMsg;
        setStatusStrip("");
        if (!silent) showToast(warnMsg);
        return;
      }

      if (invalidKeys.length === 0) {
        state.packStatus = {
          installed: true,
          version: activeManifest.version || PACK_CONFIG.version,
          manifestSource: resolved.manifestSource
        };
        syncUiControls();
        renderCityResults($("city-search-input").value);
        return;
      }
    }

    if (!autoDownload) {
      state.packStatus = { installed: false, missing: invalidKeys };
      syncUiControls();
      return;
    }

    const useCustom = resolved.manifestSource === "remote";
    const jobType =
      !useCustom && !refreshRemoteManifest && invalidKeys.length > 0 && activeManifest && invalidKeys.length < Object.keys(activeManifest.files).length
        ? "download_pack_files"
        : "ensure_pack";

    const jobPayload = {
      useCustomBaseUrl: useCustom,
      baseUrl: useCustom ? resolved.baseUrl : undefined,
      keys: jobType === "download_pack_files" ? invalidKeys : undefined,
      refreshRemoteManifest: useCustom && (resolved.needsRemoteFetch || refreshRemoteManifest)
    };

    const statusMsg = useCustom
      ? "Syncing custom pack & remote manifest..."
      : invalidKeys.length > 0 && activeManifest && invalidKeys.length < Object.keys(activeManifest.files).length
        ? `Repairing ${invalidKeys.length} offline data file(s)...`
        : "Checking & syncing offline sky bundle...";
    setStatusStrip(statusMsg);
    $("pack-status-text").textContent = statusMsg;

    const res = await submitMailboxJob(jobType, jobPayload, (prog) => {
      setStatusStrip(prog.detail);
      $("pack-status-text").textContent = prog.detail;
    });

    resolved = await resolveScreenManifest();
    activeManifest = resolved.manifest || { version: PACK_CONFIG.version, files: PACK_CONFIG.files };
    const refreshed = await readAndVerifyAllSequentially(activeManifest);
    applyVerifiedPackTexts(refreshed.validTexts);

    const allValid = refreshed.invalidKeys.length === 0 && refreshed.readErrors.length === 0;
    state.packStatus = allValid
      ? { ...res, installed: true, manifestSource: resolved.manifestSource }
      : { installed: false };
    syncUiControls();
    renderCityResults($("city-search-input").value);
    setStatusStrip("");
    if (!silent) {
      showToast(
        allValid
          ? `Offline pack verified (${resolved.manifestSource} manifest)!`
          : "Pack synced with partial read/verification issues."
      );
    }
  } catch (err) {
    setStatusStrip("");
    $("pack-status-text").textContent = `Pack sync failed: ${err.message}`;
    if (!silent) showToast(err.message);
  } finally {
    packSyncInFlight = false;
  }
}

async function fetchSampleJson(url) {
  try {
    const r = await fetch(url);
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function loadSavedOrSampleState() {
  let savedSettings = await readKinFile("state/settings.json");
  let savedLog = await readKinFile("state/observing_log.json");
  const kinHl = await readKinFile("state/kin_highlight.json");
  const packStatus = await readKinFile("packs/status.json");
  const cachedWeather = await readKinFile("cache/weather.json");
  const cachedEvents = await readKinFile("cache/events.json");

  let usingSample = false;
  if (!savedSettings) {
    savedSettings = await fetchSampleJson("../sample/state/settings.json");
    usingSample = Boolean(savedSettings);
  }
  if (!savedLog) {
    savedLog = await fetchSampleJson("../sample/state/observing_log.json");
  }

  if (savedSettings) {
    if (savedSettings.location) state.location = savedSettings.location;
    if (savedSettings.defaultLocation) state.defaultLocation = savedSettings.defaultLocation;
    if (typeof savedSettings.alwaysOpenDefaultLocation === "boolean") {
      state.alwaysOpenDefaultLocation = savedSettings.alwaysOpenDefaultLocation;
    }
    if (Number.isFinite(savedSettings.eventsMaxAgeDays)) {
      state.eventsMaxAgeDays = savedSettings.eventsMaxAgeDays;
    }
    if (Array.isArray(savedSettings.presets)) state.presets = savedSettings.presets;
    if (Number.isFinite(savedSettings.bortle)) state.bortle = savedSettings.bortle;
    if (savedSettings.equipmentMode) state.equipmentMode = savedSettings.equipmentMode;
    if (savedSettings.manualMagLimit !== undefined) state.manualMagLimit = savedSettings.manualMagLimit;
    if (Number.isFinite(savedSettings.fovReticleDeg)) state.fovReticleDeg = savedSettings.fovReticleDeg;
    if (savedSettings.toggles) state.toggles = { ...state.toggles, ...savedSettings.toggles };

    if (savedSettings.packSource && typeof savedSettings.packSource === "object") {
      state.packSource = {
        useCustomBaseUrl: Boolean(savedSettings.packSource.useCustomBaseUrl),
        customBaseUrl: String(savedSettings.packSource.customBaseUrl || "").trim()
      };
    } else if (typeof savedSettings.packBaseUrlOverride === "string" && savedSettings.packBaseUrlOverride.trim()) {
      state.packSource = {
        useCustomBaseUrl: true,
        customBaseUrl: savedSettings.packBaseUrlOverride.trim()
      };
    }

    if (usingSample && savedSettings.previewIso) {
      const d = new Date(savedSettings.previewIso);
      if (!Number.isNaN(d.getTime())) {
        state.timeLive = false;
        state.timeOffsetMs = d.getTime() - Date.now();
      }
    }

    // Apply Default Location & its saved light profile on boot if configured
    if (!usingSample && state.alwaysOpenDefaultLocation && state.defaultLocation) {
      state.location = {
        name: state.defaultLocation.name,
        lat: state.defaultLocation.lat,
        lon: state.defaultLocation.lon
      };
      if (state.defaultLocation.lightSettings) {
        applyLightSettings(state.defaultLocation.lightSettings);
      } else if (Number.isFinite(state.defaultLocation.bortle)) {
        state.bortle = state.defaultLocation.bortle;
      }
    }
  }

  if (savedLog) {
    state.log = {
      favorites: Array.isArray(savedLog.favorites) ? savedLog.favorites : [],
      observed: Array.isArray(savedLog.observed) ? savedLog.observed : []
    };
  }
  if (kinHl && kinHl.name) {
    state.kinHighlight = kinHl;
  }
  if (cachedWeather && Math.abs((cachedWeather.lat ?? 999) - state.location.lat) < 0.2) {
    state.weatherPayload = cachedWeather;
    selectWeatherForScreenDate(snapshot.date);
  }
  if (cachedEvents) {
    state.dynamicEvents = cachedEvents;
  }
  if (packStatus && packStatus.installed) {
    state.packStatus = packStatus;
  }
}

let saveTimer = null;
function scheduleSaveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    writeKinFile("state/settings.json", {
      location: state.location,
      defaultLocation: state.defaultLocation,
      alwaysOpenDefaultLocation: state.alwaysOpenDefaultLocation,
      eventsMaxAgeDays: state.eventsMaxAgeDays,
      userTzOffsetMin: -new Date().getTimezoneOffset(),
      presets: state.presets,
      bortle: state.bortle,
      equipmentMode: state.equipmentMode,
      manualMagLimit: state.manualMagLimit,
      fovReticleDeg: state.fovReticleDeg,
      toggles: state.toggles,
      packSource: {
        useCustomBaseUrl: Boolean(state.packSource?.useCustomBaseUrl),
        customBaseUrl: String(state.packSource?.customBaseUrl || "").trim()
      }
    });
  }, 350);
}

function saveObservingLog() {
  writeKinFile("state/observing_log.json", state.log);
}

function selectWeatherForScreenDate(targetDate) {
  const payload = state.weatherPayload;
  if (!payload || !state.toggles.weather) {
    state.weather = null;
    return;
  }
  const nowMs = Date.now();
  const targetMs = targetDate.getTime();
  const deltaMs = targetMs - nowMs;

  if (deltaMs < -90 * 60000 || deltaMs > 16 * 86400 * 1000) {
    state.weather = null;
    return;
  }

  if (Math.abs(deltaMs) <= 90 * 60000) {
    state.weather = {
      cloudCoverPct: Number(payload.cloudCoverPct ?? 0),
      visibilityKm: Number(payload.visibilityKm ?? 24),
      humidityPct: Number(payload.humidityPct ?? 0),
      tempC: Number(payload.tempC ?? 0),
      isForecast: false
    };
    return;
  }

  const hourly = payload.hourly;
  if (!hourly || !Array.isArray(hourly.time) || !hourly.time.length) {
    state.weather = null;
    return;
  }

  let bestIdx = -1;
  let bestDiff = Infinity;
  for (let i = 0; i < hourly.time.length; i++) {
    const tStr = hourly.time[i];
    const tMs = Date.parse(tStr.endsWith("Z") ? tStr : `${tStr}:00Z`);
    if (Number.isNaN(tMs)) continue;
    const d = Math.abs(tMs - targetMs);
    if (d < bestDiff) {
      bestDiff = d;
      bestIdx = i;
    }
  }
  if (bestIdx < 0 || bestDiff > 3 * 3600000) {
    state.weather = null;
    return;
  }

  state.weather = {
    cloudCoverPct: Number(hourly.cloud_cover?.[bestIdx] ?? 0),
    visibilityKm: Number(((hourly.visibility?.[bestIdx] ?? 24000) / 1000).toFixed(1)),
    humidityPct: Number(hourly.relative_humidity_2m?.[bestIdx] ?? 0),
    tempC: Number(hourly.temperature_2m?.[bestIdx] ?? 0),
    isForecast: true,
    forecastTimeIso: hourly.time[bestIdx]
  };
}

async function refreshWeatherDirect() {
  if (!state.toggles.weather) {
    state.weather = null;
    return;
  }
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${state.location.lat.toFixed(3)}&longitude=${state.location.lon.toFixed(3)}` +
      `&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation` +
      `&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation&forecast_days=16&timezone=UTC`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const cur = json.current || {};
    state.weatherPayload = {
      lat: state.location.lat,
      lon: state.location.lon,
      utcOffsetSeconds: json.utc_offset_seconds ?? null,
      cloudCoverPct: Number(cur.cloud_cover ?? 0),
      visibilityKm: Number(((cur.visibility ?? 24000) / 1000).toFixed(1)),
      humidityPct: Number(cur.relative_humidity_2m ?? 0),
      tempC: Number(cur.temperature_2m ?? 0),
      hourly: json.hourly || null,
      fetchedAtMs: Date.now()
    };
    writeKinFile("cache/weather.json", state.weatherPayload);
    selectWeatherForScreenDate(snapshot.date);
    syncUiControls();
  } catch (err) {
    showToast(`Weather fetch unavailable: ${err.message}`);
  }
}

function objectKey(obj) {
  return obj.kind === "star" ? `star:${obj.hip || obj.hr || obj.name}` : `${obj.kind}:${obj.id || obj.name}`;
}

function objectDisplayName(obj) {
  return obj.name || obj.messier || obj.id || obj.bf || (obj.hip ? `HIP ${obj.hip}` : "Unknown Star");
}

function openInfoSheet(obj) {
  state.selectedObject = obj;
  lastVisChartData = null;
  const sheet = $("info-sheet");
  sheet.classList.remove("hidden");
  // Reset collapsible chart to collapsed when switching objects
  const details = $("vis-chart-details");
  details.open = false;
  $("vis-chart-canvas").classList.add("hidden");
  $("vis-chart-status").classList.add("hidden");
  updateInfoSheet();
}

function updateInfoSheet() {
  const obj = state.selectedObject;
  if (!obj || $("info-sheet").classList.contains("hidden")) return;

  const name = objectDisplayName(obj);
  const date = snapshot.date;
  const h = equatorialToHorizontal(obj.ra, obj.dec, state.location.lat, state.location.lon, date);
  const rts = riseTransitSet(obj.ra, obj.dec, state.location.lat, state.location.lon, date);

  $("info-name").textContent = name;
  const codes = [
    obj.messier,
    obj.id && obj.id !== name ? obj.id : "",
    obj.hip ? `HIP ${obj.hip}` : "",
    obj.hr ? `HR ${obj.hr}` : "",
    obj.bf
  ].filter(Boolean).join(" • ");
  $("info-codes").textContent = codes || (obj.con ? `Constellation ${obj.con}` : "Solar System");

  const aliases = getObjectAliases(obj, { includeCodes: false });
  const altsEl = $("info-alts");
  if (aliases.length > 0) {
    altsEl.textContent = `Also known as: ${aliases.slice(0, 8).join(", ")}`;
    altsEl.classList.remove("hidden");
  } else {
    altsEl.textContent = "";
    altsEl.classList.add("hidden");
  }

  const swatch = $("info-swatch");
  let colorLabel = "Neutral";
  let tempText = "—";
  if (obj.kind === "star") {
    const rgb = bvToRgb(obj.bv);
    const k = bvToKelvin(obj.bv);
    swatch.style.background = rgb.hex;
    colorLabel = rgb.label;
    tempText = `${k.toLocaleString()} K`;
  } else {
    swatch.style.background = obj.color || "#7dd3fc";
    colorLabel = obj.kind === "dso" ? "Deep Sky" : obj.kind === "constellation" ? "Constellation" : "Solar System";
    tempText = obj.tempK ? `${obj.tempK} K` : "—";
  }

  const lim = snapshot.limiting?.nelm ?? 6.2;
  const objMag = Number.isFinite(obj.mag) ? obj.mag : 4.5;
  let visText = "Visible";
  if (obj.kind !== "sun" && state.toggles.weather && (state.weather?.cloudCoverPct ?? 0) > 85) {
    visText = "Overcast";
  } else if (state.toggles.horizon && h.alt <= 0) {
    visText = "Below Horizon";
  } else if (obj.kind === "constellation" && (snapshot.limiting?.daylightFactor ?? 0) >= 0.75) {
    visText = "Daylight Glare";
  } else if (obj.kind !== "sun" && obj.kind !== "moon" && obj.kind !== "constellation") {
    const margin = obj.kind === "planet" ? 0.4 : obj.kind === "dso" ? 0.3 : 0.0;
    if (objMag > lim + margin) {
      visText = snapshot.limiting?.daylightFactor > 0.35 ? "Daylight Glare" : "Too Faint for Filter";
    }
  }

  $("info-vis-badge").textContent = visText;
  $("info-type-badge").textContent = obj.type || (obj.kind === "star" ? `Star ${obj.spect || ""}`.trim() : obj.kind);

  const fmtT = (d) => (d ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—");
  const distStr =
    obj.kind === "moon"
      ? `${Math.round(obj.distKm).toLocaleString()} km`
      : obj.kind === "planet" || obj.kind === "sun"
      ? `${obj.distAU} AU`
      : Number.isFinite(obj.distPc)
      ? `${(obj.distPc * 3.26156).toFixed(1)} ly`
      : "Unknown";

  const specs = [
    ["Alt / Az", `${h.alt.toFixed(1)}° / ${h.az.toFixed(1)}° (${h.compass})`],
    ["Magnitude", Number.isFinite(obj.mag) ? obj.mag.toFixed(2) : "—"],
    ["Rise / Set", rts.circumpolar ? "Circumpolar" : rts.neverRises ? "Never Rises" : `${fmtT(rts.rise)} / ${fmtT(rts.set)}`],
    ["Transit", fmtT(rts.transit)],
    ["Color / Class", obj.kind === "star" ? `${colorLabel}${obj.spect ? " (" + obj.spect + ")" : ""}` : colorLabel],
    ["Temp / Distance", obj.kind === "star" ? `${tempText} • ${distStr}` : distStr]
  ];

  const grid = $("info-grid");
  grid.replaceChildren();
  for (const [lbl, val] of specs) {
    const cell = document.createElement("div");
    cell.className = "spec-cell";
    const l = document.createElement("div");
    l.className = "spec-label";
    l.textContent = lbl;
    const v = document.createElement("div");
    v.className = "spec-val";
    v.textContent = val;
    cell.append(l, v);
    grid.appendChild(cell);
  }

  const tr =
    catalogs.trivia[name] ||
    catalogs.trivia[obj.messier] ||
    catalogs.trivia[obj.id] ||
    null;
  $("info-trivia").textContent =
    tr?.t ||
    obj.lore ||
    `${name} (${obj.con || obj.type || "celestial object"}) plotted from offline astronomy catalogs.`;
  $("info-credit").textContent = `Source: ${obj.credit || PACK_CONFIG.credits.stars}`;

  const key = objectKey(obj);
  const isFav = state.log.favorites.some((x) => x.key === key);
  const isObs = state.log.observed.some((x) => x.key === key);
  $("btn-info-fav").textContent = isFav ? "★ Favorited" : "☆ Favorite";
  $("btn-info-obs").textContent = isObs ? "✓ Observed" : "✓ Mark Observed";
  $("btn-info-track").textContent = state.trackedObject && objectKey(state.trackedObject) === key ? "Tracking ✓" : "Track";

  const wikiBtn = $("btn-info-wiki");
  const simbadBtn = $("btn-info-simbad");
  if (canOpenExternalLinks()) {
    wikiBtn.classList.remove("hidden");
    simbadBtn.classList.remove("hidden");
  } else {
    wikiBtn.classList.add("hidden");
    simbadBtn.classList.add("hidden");
  }

  if (lastVisChartData && $("vis-chart-details").open) {
    renderVisibilityChart($("vis-chart-canvas"), lastVisChartData, {
      currentDate: snapshot.date,
      nightVision: state.toggles.nightVision
    });
  }
}

async function loadOrRenderVisibilityChart() {
  const obj = state.selectedObject;
  if (!obj || !$("vis-chart-details").open) return;
  const statusWrap = $("vis-chart-status");
  const statusText = $("vis-chart-status-text");
  const canvas = $("vis-chart-canvas");

  statusWrap.classList.remove("hidden");
  canvas.classList.add("hidden");

  try {
    const chartData = await getOrComputeVisibilityChart(
      obj,
      {
        lat: state.location.lat,
        lon: state.location.lon,
        bortle: state.bortle,
        equipmentMode: state.equipmentMode,
        year: snapshot.date.getUTCFullYear()
      },
      {
        readKinFile,
        writeKinFile,
        isEmbedded: isEmbeddedInKindroid(),
        onStatus: (_stage, msg) => {
          if (msg) statusText.textContent = msg;
        }
      }
    );
    // Guard against user closing or switching objects mid-calculation
    if (state.selectedObject !== obj || !$("vis-chart-details").open) return;
    lastVisChartData = chartData;
    statusWrap.classList.add("hidden");
    canvas.classList.remove("hidden");
    renderVisibilityChart(canvas, chartData, {
      currentDate: snapshot.date,
      nightVision: state.toggles.nightVision
    });
  } catch (err) {
    statusWrap.classList.add("hidden");
    showToast(`Visibility chart error: ${err.message}`);
  }
}

function searchObjectsUi(query) {
  const box = $("search-results");
  box.replaceChildren();
  const q = String(query || "").trim();
  if (!q) return;

  const matches = searchObjectsWithFuzzy(q, catalogs, snapshot.date, {
    lat: state.location.lat,
    lon: state.location.lon,
    lim: snapshot.limiting,
    horizonOn: state.toggles.horizon,
    weatherOn: state.toggles.weather,
    cloudCoverPct: state.weather?.cloudCoverPct ?? 0,
    showHidden: state.showHiddenInSearch,
    limit: 30
  });

  if (matches.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted-small";
    empty.style.padding = "8px";
    empty.textContent = state.showHiddenInSearch
      ? `No celestial objects found matching "${q}".`
      : `No currently visible objects matching "${q}". Try enabling "Show objects not currently visible".`;
    box.appendChild(empty);
    return;
  }

  for (const item of matches) {
    const o = item.obj;
    const row = document.createElement("div");
    row.className = "list-item";
    if (!item.visible) row.classList.add("search-item-hidden");
    else if (item.intense) row.classList.add("search-item-intense");

    const left = document.createElement("div");
    const title = document.createElement("strong");
    const nameStr = objectDisplayName(o);
    title.textContent = item.fuzzy ? `${nameStr} (closest match)` : nameStr;

    const sub = document.createElement("div");
    sub.className = "muted-small";
    const aliasHint = item.aliases?.length ? ` • aka ${item.aliases.slice(0, 2).join(", ")}` : "";
    const magStr = Number.isFinite(o.mag) ? ` • mag ${o.mag.toFixed(1)}` : "";
    const visTag = item.visible ? "" : ` • ${item.reason}`;
    sub.textContent = `${o.type || o.kind}${magStr}${aliasHint}${visTag}`;
    left.append(title, sub);

    const right = document.createElement("span");
    right.className = "muted-small";
    right.textContent = `${item.alt.toFixed(0)}° ${item.compass}`;

    row.append(left, right);
    row.addEventListener("click", () => {
      $("search-panel").classList.add("hidden");
      renderer.slewTo(item.az, Math.max(-80, item.alt));
      openInfoSheet(o);
    });
    box.appendChild(row);
  }
}

function renderCityResults(query = "") {
  const list = $("city-results");
  list.replaceChildren();

  const { results, hint } = searchCitiesWithFuzzy(catalogs.cities, query, { limit: 15 });
  if (results.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted-small";
    empty.style.padding = "6px 8px";
    empty.textContent = hint || "Type at least 3 characters to search cities.";
    list.appendChild(empty);
    return;
  }

  for (const c of results) {
    const item = document.createElement("div");
    item.className = "list-item";
    const left = document.createElement("span");
    const regionPart = [c.s, c.cn || c.c].filter(Boolean).join(", ");
    const isoPart = c.c ? ` (${c.c})` : "";
    const fuzzyTag = c.fuzzy ? " [fuzzy]" : "";
    left.textContent = (regionPart ? `${c.n}, ${regionPart}${isoPart}` : `${c.n}${isoPart}`) + fuzzyTag;
    const right = document.createElement("span");
    right.className = "muted-small";
    right.textContent = `Bortle ${c.b}`;
    item.append(left, right);
    item.addEventListener("click", () => {
      const label = [c.n, c.s, c.c].filter(Boolean).join(", ");
      state.location = { name: label, lat: c.lat, lon: c.lon };
      state.bortle = c.b;
      scheduleSaveSettings();
      syncUiControls();
      refreshWeatherDirect();
      showToast(`Location: ${state.location.name}`);
    });
    list.appendChild(item);
  }
}

function renderDefaultLocationUi() {
  const sum = $("default-loc-summary");
  const editBtn = $("btn-edit-default-light");
  const editor = $("default-light-editor");

  if (!state.defaultLocation) {
    sum.textContent = "No default location set yet. Select your location below and tap Set Active as Default.";
    editBtn.classList.add("hidden");
    editor.classList.add("hidden");
    return;
  }

  const def = state.defaultLocation;
  const ls = def.lightSettings || { bortle: def.bortle ?? 4, lightPollution: true, daylight: true, weather: false, manualMagLimit: null };
  sum.textContent = `${def.name} (${def.lat.toFixed(2)}°, ${def.lon.toFixed(2)}°) • ${formatLightSummary(ls, def.bortle)}`;
  editBtn.classList.remove("hidden");

  if (editingDefaultLights) {
    editor.classList.remove("hidden");
    $("def-bortle-slider").value = String(ls.bortle ?? def.bortle ?? 4);
    $("def-bortle-val").textContent = String(ls.bortle ?? def.bortle ?? 4);
    const mv = ls.manualMagLimit == null ? 10 : ls.manualMagLimit;
    $("def-mag-slider").value = String(mv);
    $("def-mag-val").textContent = mv >= 10 ? "Auto" : `${mv.toFixed(1)}m`;
    $("def-tog-lp").checked = ls.lightPollution !== false;
    $("def-tog-daylight").checked = ls.daylight !== false;
    $("def-tog-weather").checked = Boolean(ls.weather);
  } else {
    editor.classList.add("hidden");
  }
}

function renderPresets() {
  const list = $("presets-list");
  list.replaceChildren();
  if (state.presets.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted-small";
    empty.style.padding = "6px 8px";
    empty.textContent = "No saved presets yet.";
    list.appendChild(empty);
    return;
  }

  for (let i = 0; i < state.presets.length; i++) {
    const p = state.presets[i];
    const row = document.createElement("div");
    row.className = "list-item";

    if (editingPresetIndex === i) {
      row.style.flexDirection = "column";
      row.style.alignItems = "stretch";
      row.addEventListener("click", (ev) => ev.stopPropagation());

      const ls = p.lightSettings || {
        bortle: p.bortle ?? 4,
        lightPollution: true,
        daylight: true,
        weather: false,
        manualMagLimit: null
      };

      const nameIn = document.createElement("input");
      nameIn.type = "text";
      nameIn.className = "input-dark";
      nameIn.value = p.name;

      const bortleWrap = document.createElement("label");
      bortleWrap.className = "muted-small";
      bortleWrap.textContent = `Bortle: ${ls.bortle ?? 4}`;
      const bortleIn = document.createElement("input");
      bortleIn.type = "range";
      bortleIn.min = "1";
      bortleIn.max = "9";
      bortleIn.step = "1";
      bortleIn.value = String(ls.bortle ?? p.bortle ?? 4);
      bortleIn.className = "slider";
      bortleIn.addEventListener("input", () => {
        bortleWrap.textContent = `Bortle: ${bortleIn.value}`;
      });

      const magWrap = document.createElement("label");
      magWrap.className = "muted-small";
      const curMag = ls.manualMagLimit == null ? 10 : ls.manualMagLimit;
      magWrap.textContent = `Mag Filter: ${curMag >= 10 ? "Auto" : curMag.toFixed(1) + "m"}`;
      const magIn = document.createElement("input");
      magIn.type = "range";
      magIn.min = "1";
      magIn.max = "10";
      magIn.step = "0.5";
      magIn.value = String(curMag);
      magIn.className = "slider";
      magIn.addEventListener("input", () => {
        const v = Number(magIn.value);
        magWrap.textContent = `Mag Filter: ${v >= 10 ? "Auto" : v.toFixed(1) + "m"}`;
      });

      const togglesRow = document.createElement("div");
      togglesRow.className = "toggle-grid";
      const mkCheck = (labelTxt, checkedVal) => {
        const lbl = document.createElement("label");
        lbl.className = "toggle";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = checkedVal;
        lbl.append(cb, document.createTextNode(" " + labelTxt));
        return { lbl, cb };
      };
      const lpCb = mkCheck("Light Pollution", ls.lightPollution !== false);
      const dlCb = mkCheck("Daylight", ls.daylight !== false);
      const wxCb = mkCheck("Weather", Boolean(ls.weather));
      togglesRow.append(lpCb.lbl, dlCb.lbl, wxCb.lbl);

      const btnRow = document.createElement("div");
      btnRow.className = "btn-row";
      const saveBtn = document.createElement("button");
      saveBtn.className = "mini-btn accent";
      saveBtn.textContent = "Save Preset";
      saveBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const nextName = nameIn.value.trim();
        if (!nextName) {
          showToast("Preset name cannot be empty.");
          return;
        }
        const bVal = Number(bortleIn.value);
        const mVal = Number(magIn.value);
        p.name = nextName;
        p.bortle = bVal;
        p.lightSettings = {
          bortle: bVal,
          lightPollution: lpCb.cb.checked,
          daylight: dlCb.cb.checked,
          weather: wxCb.cb.checked,
          manualMagLimit: mVal >= 10 ? null : mVal
        };
        editingPresetIndex = -1;
        scheduleSaveSettings();
        syncUiControls();
        renderPresets();
        showToast(`Updated preset "${nextName}"`);
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.className = "mini-btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        editingPresetIndex = -1;
        renderPresets();
      });

      btnRow.append(saveBtn, cancelBtn);
      row.append(nameIn, bortleWrap, bortleIn, magWrap, magIn, togglesRow, btnRow);
      list.appendChild(row);
      setTimeout(() => nameIn.focus(), 0);
      continue;
    }

    const left = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = p.name;
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = formatLightSummary(p.lightSettings, p.bortle ?? 4);
    left.append(title, sub);

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.gap = "4px";

    const editBtn = document.createElement("button");
    editBtn.className = "mini-btn";
    editBtn.title = "Edit preset name & light settings";
    editBtn.textContent = "✎";
    editBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      editingPresetIndex = i;
      renderPresets();
    });

    const del = document.createElement("button");
    del.className = "mini-btn";
    del.title = "Delete preset";
    del.textContent = "✕";
    del.addEventListener("click", (ev) => {
      ev.stopPropagation();
      state.presets.splice(i, 1);
      if (editingPresetIndex === i) editingPresetIndex = -1;
      scheduleSaveSettings();
      renderPresets();
    });

    actions.append(editBtn, del);
    row.append(left, actions);
    row.addEventListener("click", () => {
      state.location = { name: p.name, lat: p.lat, lon: p.lon };
      if (p.lightSettings) applyLightSettings(p.lightSettings);
      else if (Number.isFinite(p.bortle)) state.bortle = p.bortle;
      scheduleSaveSettings();
      syncUiControls();
      refreshWeatherDirect();
      showToast(`Switched to ${p.name}`);
    });
    list.appendChild(row);
  }
}

function renderTonightAndLog() {
  const tc = $("tonight-content");
  tc.replaceChildren();

  const ev = upcomingEvents(snapshot.date, 30, state.location.lat, state.location.lon);
  const addSection = (title) => {
    const h = document.createElement("h3");
    h.style.margin = "8px 0 2px 0";
    h.style.fontSize = "12px";
    h.style.color = "var(--accent)";
    h.textContent = title;
    tc.appendChild(h);
  };

  if (snapshot.moon && snapshot.moonHoriz) {
    addSection("Moon & Solar System");
    const moonRow = document.createElement("div");
    moonRow.className = "list-item";
    const left = document.createElement("div");
    const t = document.createElement("strong");
    t.textContent = `Moon (${snapshot.moon.phaseName})`;
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = `${Math.round(snapshot.moon.illumination * 100)}% lit • Alt ${snapshot.moonHoriz.alt.toFixed(0)}° ${snapshot.moonHoriz.compass}`;
    left.append(t, sub);
    moonRow.appendChild(left);
    moonRow.addEventListener("click", () => {
      $("tonight-panel").classList.add("hidden");
      renderer.slewTo(snapshot.moonHoriz.az, Math.max(-80, snapshot.moonHoriz.alt));
      openInfoSheet({ ...snapshot.moon, kind: "moon" });
    });
    tc.appendChild(moonRow);
  }

  const visPlanets = snapshot.planets
    .map((p) => ({ p, h: equatorialToHorizontal(p.ra, p.dec, state.location.lat, state.location.lon, snapshot.date) }))
    .filter((x) => x.h.alt > 2)
    .sort((a, b) => a.p.mag - b.p.mag);

  for (const { p, h } of visPlanets) {
    const row = document.createElement("div");
    row.className = "list-item";
    const left = document.createElement("div");
    const t = document.createElement("strong");
    t.textContent = `${p.name} (mag ${p.mag})`;
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = `Planet • Alt ${h.alt.toFixed(0)}° ${h.compass}`;
    left.append(t, sub);
    row.appendChild(left);
    row.addEventListener("click", () => {
      $("tonight-panel").classList.add("hidden");
      renderer.slewTo(h.az, h.alt);
      openInfoSheet({ ...p, kind: "planet" });
    });
    tc.appendChild(row);
  }

  addSection("Top Deep-Sky Targets Right Now");
  const limMag = snapshot.limiting?.nelm ?? 6.2;
  const topDsos = catalogs.dsos
    .map((d) => ({ d, h: equatorialToHorizontal(d.ra, d.dec, state.location.lat, state.location.lon, snapshot.date) }))
    .filter((x) => x.h.alt > 12 && (x.d.mag ?? 9) <= limMag + 0.5)
    .sort((a, b) => (a.d.mag ?? 9) - (b.d.mag ?? 9))
    .slice(0, 8);

  if (!topDsos.length) {
    const empty = document.createElement("div");
    empty.className = "muted-small";
    empty.textContent = "Wait for darker skies or raise Bortle / Amateur filter to reveal DSOs.";
    tc.appendChild(empty);
  }
  for (const { d, h } of topDsos) {
    const row = document.createElement("div");
    row.className = "list-item";
    const left = document.createElement("div");
    const t = document.createElement("strong");
    t.textContent = `${d.messier || d.id}${d.name ? " — " + d.name : ""}`;
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = `${d.type} • mag ${d.mag ?? "?"} • Alt ${h.alt.toFixed(0)}° ${h.compass}`;
    left.append(t, sub);
    row.appendChild(left);
    row.addEventListener("click", () => {
      $("tonight-panel").classList.add("hidden");
      renderer.slewTo(h.az, h.alt);
      openInfoSheet(d);
    });
    tc.appendChild(row);
  }

  addSection("Upcoming Events (30 Days)");
  for (const mp of ev.moonPhases) {
    const row = document.createElement("div");
    row.className = "list-item";
    row.textContent = `${mp.name} • ${mp.date.toLocaleDateString()} ${mp.date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    tc.appendChild(row);
  }
  for (const sh of ev.showers) {
    const row = document.createElement("div");
    row.className = "list-item";
    row.textContent = `☄ ${sh.name} Shower Peak (${sh.date.toISOString().slice(0, 10)}) • ZHR ~${sh.zhr}`;
    tc.appendChild(row);
  }
  if (state.dynamicEvents) {
    const nowMs = snapshot.date.getTime();
    const endMs = nowMs + 180 * 86400000;
    for (const ec of (state.dynamicEvents.eclipses || []).filter((e) => {
      const t = Date.parse(e.dateIso);
      return t >= nowMs && t <= endMs;
    })) {
      const row = document.createElement("div");
      row.className = "list-item";
      row.textContent = `🌑 ${ec.name} (${ec.dateIso.slice(0, 10)})`;
      tc.appendChild(row);
    }
    for (const cm of (state.dynamicEvents.comets || []).slice(0, 5)) {
      const row = document.createElement("div");
      row.className = "list-item";
      row.textContent = `☄ Active Comet: ${cm.name} (mag ${cm.mag})`;
      tc.appendChild(row);
    }
  }

  // My Log tab
  const lc = $("log-content");
  lc.replaceChildren();
  const entries = [
    ...state.log.favorites.map((f) => ({ ...f, badge: "★ Favorite" })),
    ...state.log.observed.map((o) => ({ ...o, badge: "✓ Observed" }))
  ];
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "muted-small";
    empty.textContent = "Tap any star, planet, or nebula to add Favorites or log Observations.";
    lc.appendChild(empty);
    return;
  }
  for (const ent of entries) {
    const item = document.createElement("div");
    item.className = "list-item";
    const left = document.createElement("div");
    const t = document.createElement("strong");
    t.textContent = ent.name;
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = `${ent.badge}${ent.date ? " • " + ent.date.slice(0, 10) : ""}`;
    left.append(t, sub);
    item.appendChild(left);
    item.addEventListener("click", () => {
      const h = equatorialToHorizontal(ent.ra, ent.dec, state.location.lat, state.location.lon, snapshot.date);
      $("tonight-panel").classList.add("hidden");
      renderer.slewTo(h.az, Math.max(-80, h.alt));
    });
    lc.appendChild(item);
  }
}

function syncUiControls() {
  $("app").classList.toggle("night-vision", state.toggles.nightVision);
  const weatherTxt = state.toggles.weather && state.weather ? ` • ${state.weather.cloudCoverPct}% clouds` : "";
  $("hud-loc-text").textContent = `${state.location.name} • B${state.bortle}${weatherTxt}`;
  $("loc-current-label").textContent = `Active: ${state.location.name} (${state.location.lat.toFixed(2)}°, ${state.location.lon.toFixed(2)}°)`;
  $("tier-label").textContent = state.equipmentMode === "amateur" ? "Amateur" : "Naked Eye";
  $("btn-tier").classList.toggle("active", state.equipmentMode === "amateur");
  $("btn-const").classList.toggle("active", state.toggles.constellations);
  $("btn-horizon").classList.toggle("active", state.toggles.horizon);

  const anyEnvOn = Boolean(state.toggles.weather || state.toggles.daylight || state.toggles.lightPollution);
  $("btn-env-toggle").classList.toggle("active", anyEnvOn);
  $("env-toggle-label").textContent = anyEnvOn ? "Filters On" : "Filters Off";

  $("btn-home").classList.toggle("active", Boolean(state.defaultLocation));
  $("tog-always-default").checked = Boolean(state.alwaysOpenDefaultLocation);
  renderDefaultLocationUi();

  $("bortle-slider").value = String(state.bortle);
  $("bortle-val").textContent = String(state.bortle);
  $("mag-slider").value = state.manualMagLimit === null ? "10" : String(state.manualMagLimit);
  $("mag-val").textContent = state.manualMagLimit === null ? "Auto" : `${state.manualMagLimit.toFixed(1)}m`;
  $("reticle-select").value = String(state.fovReticleDeg);

  $("tog-lp").checked = state.toggles.lightPollution;
  $("tog-daylight").checked = state.toggles.daylight;
  $("tog-weather").checked = state.toggles.weather;
  $("tog-const").checked = state.toggles.constellations;
  $("tog-const-lbl").checked = state.toggles.constellationLabels;
  $("tog-star-lbl").checked = state.toggles.starLabels;
  $("tog-dsos").checked = state.toggles.dsos;
  $("tog-mw").checked = state.toggles.milkyWay;
  $("tog-horizon").checked = state.toggles.horizon;
  $("tog-sun").checked = state.toggles.sun;
  $("tog-moon").checked = state.toggles.moon;
  $("tog-planets").checked = state.toggles.planets;
  $("tog-altaz").checked = state.toggles.altAzGrid;
  $("tog-eq").checked = state.toggles.eqGrid;
  $("tog-ecliptic").checked = state.toggles.ecliptic;
  $("tog-search-hidden").checked = state.showHiddenInSearch;

  $("weather-summary").textContent = state.toggles.weather
    ? state.weather
      ? `Open-Meteo${state.weather.isForecast ? " Forecast" : ""}: ${state.weather.cloudCoverPct}% clouds, ${state.weather.visibilityKm} km vis, ${state.weather.tempC}°C`
      : state.weatherPayload
      ? "Date is outside 16-day Open-Meteo forecast range (using clear-sky model)."
      : "Fetching weather & 16-day forecast..."
    : "Weather simulation is off (100% offline).";

  $("events-age-input").value = String(state.eventsMaxAgeDays ?? 7);
  if (state.dynamicEvents?.updatedAtIso) {
    $("events-status-text").textContent =
      `Updated ${state.dynamicEvents.updatedAtIso.slice(0, 10)} (${(state.dynamicEvents.eclipses || []).length} eclipses, ${(state.dynamicEvents.comets || []).length} comets).`;
  } else {
    $("events-status-text").textContent = "Offline moon/meteor/planet events active. Daily cron checks USNO & COBS.";
  }

  const useCustomSource = Boolean(state.packSource?.useCustomBaseUrl && state.packSource?.customBaseUrl);
  $("pack-manifest-mode").textContent = useCustomSource
    ? `Validation Mode: Remote Manifest (${state.packSource.customBaseUrl})`
    : "Validation Mode: Local Bundled Manifest (tamper-hardened default)";

  const packCountTxt = state.packStatus?.installed
    ? `Installed (${catalogs.stars.length.toLocaleString()} stars, ${catalogs.dsos.length.toLocaleString()} DSOs, ${catalogs.cities.length.toLocaleString()} cities) — 4-point SHA-256 verified`
    : `Core offline bundle active (${catalogs.stars.length.toLocaleString()} naked-eye stars, ${catalogs.dsos.length} DSOs, ${catalogs.cities.length} cities).`;
  $("pack-status-text").textContent = packCountTxt;
  $("btn-remove-pack").classList.toggle("hidden", !state.packStatus?.installed);
  $("tog-custom-pack-url").checked = Boolean(state.packSource?.useCustomBaseUrl);
  $("pack-url-input").value = state.packSource?.customBaseUrl || "";
  $("pack-url-input").disabled = !state.packSource?.useCustomBaseUrl;

  if (state.kinHighlight) {
    $("kin-highlight-bar").classList.remove("hidden");
    $("kin-highlight-label").textContent = `Kin Highlight: ${state.kinHighlight.name}`;
  } else {
    $("kin-highlight-bar").classList.add("hidden");
  }

  $("manual-lat").value = state.location.lat.toFixed(2);
  $("manual-lon").value = state.location.lon.toFixed(2);
}

function makeInfoSheetDraggable() {
  const sheet = $("info-sheet");
  const handle = $("info-drag-handle");
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  handle.addEventListener("pointerdown", (ev) => {
    if (ev.target.closest("button")) return;
    dragging = true;
    handle.setPointerCapture(ev.pointerId);
    const rect = sheet.getBoundingClientRect();
    sheet.style.left = `${rect.left}px`;
    sheet.style.top = `${rect.top}px`;
    sheet.style.right = "auto";
    sheet.style.bottom = "auto";
    sheet.style.margin = "0";
    startX = ev.clientX;
    startY = ev.clientY;
    origLeft = rect.left;
    origTop = rect.top;
  });

  handle.addEventListener("pointermove", (ev) => {
    if (!dragging) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    const maxL = Math.max(0, window.innerWidth - sheet.offsetWidth);
    const maxT = Math.max(0, window.innerHeight - 60);
    const nextL = Math.max(0, Math.min(maxL, origLeft + dx));
    const nextT = Math.max(0, Math.min(maxT, origTop + dy));
    sheet.style.left = `${nextL}px`;
    sheet.style.top = `${nextT}px`;
  });

  const endDrag = () => { dragging = false; };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
}

function bindEvents() {
  window.addEventListener("resize", () => renderer.resize());
  makeInfoSheetDraggable();

  // Pointer & touch drag + pinch zoom on HUD canvas
  const canvas = $("hud-canvas");
  const pointers = new Map();
  let lastPinchDist = null;
  let dragMoved = false;
  let downPos = null;

  canvas.addEventListener("pointerdown", (ev) => {
    canvas.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 1) {
      dragMoved = false;
      downPos = { x: ev.clientX, y: ev.clientY };
    } else if (pointers.size === 2) {
      const pts = [...pointers.values()];
      lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  });

  canvas.addEventListener("pointermove", (ev) => {
    if (!pointers.has(ev.pointerId)) return;
    const prev = pointers.get(ev.pointerId);
    const dx = ev.clientX - prev.x;
    const dy = ev.clientY - prev.y;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

    if (pointers.size === 1) {
      if (downPos && Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y) > 6) {
        dragMoved = true;
        state.trackedObject = null;
      }
      const degPerPx = state.camera.fov / Math.min(renderer.width, renderer.height);
      state.camera.az = (state.camera.az - dx * degPerPx + 360) % 360;
      state.camera.alt = Math.max(-88, Math.min(88, state.camera.alt + dy * degPerPx));
    } else if (pointers.size === 2) {
      dragMoved = true;
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (lastPinchDist && dist > 0) {
        state.camera.fov = Math.max(5, Math.min(115, state.camera.fov * (lastPinchDist / dist)));
      }
      lastPinchDist = dist;
    }
  });

  canvas.addEventListener("pointerup", (ev) => {
    pointers.delete(ev.pointerId);
    if (pointers.size < 2) lastPinchDist = null;
    if (!dragMoved && pointers.size === 0) {
      const rect = canvas.getBoundingClientRect();
      const hit = renderer.hitTest(ev.clientX - rect.left, ev.clientY - rect.top, snapshot);
      if (hit) openInfoSheet(hit);
      else $("info-sheet").classList.add("hidden");
    }
  });

  canvas.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const factor = ev.deltaY > 0 ? 1.1 : 0.9;
    state.camera.fov = Math.max(5, Math.min(115, state.camera.fov * factor));
  }, { passive: false });

  // Top bar buttons
  $("btn-search").addEventListener("click", () => {
    closeAllDrawers("search-panel");
    $("search-panel").classList.remove("hidden");
    $("search-input").focus();
  });
  $("close-search").addEventListener("click", () => $("search-panel").classList.add("hidden"));
  $("search-input").addEventListener("input", (e) => searchObjectsUi(e.target.value));
  $("search-clear").addEventListener("click", () => {
    $("search-input").value = "";
    $("search-results").replaceChildren();
  });
  $("tog-search-hidden").addEventListener("change", (e) => {
    state.showHiddenInSearch = e.target.checked;
    searchObjectsUi($("search-input").value);
  });

  $("btn-location").addEventListener("click", () => {
    closeAllDrawers("location-panel");
    renderCityResults($("city-search-input").value);
    renderPresets();
    syncUiControls();
    $("location-panel").classList.remove("hidden");
  });
  $("close-location").addEventListener("click", () => $("location-panel").classList.add("hidden"));

  $("btn-home").addEventListener("click", () => {
    if (!state.defaultLocation) {
      showToast("No Default Location set. Open Location & Presets to set one.");
      return;
    }
    const def = state.defaultLocation;
    state.location = { name: def.name, lat: def.lat, lon: def.lon };
    if (def.lightSettings) applyLightSettings(def.lightSettings);
    else if (Number.isFinite(def.bortle)) state.bortle = def.bortle;
    scheduleSaveSettings();
    syncUiControls();
    refreshWeatherDirect();
    showToast(`Snapped to Home: ${def.name}`);
  });

  $("btn-settings").addEventListener("click", () => {
    closeAllDrawers("settings-panel");
    syncUiControls();
    $("settings-panel").classList.remove("hidden");
  });
  $("close-settings").addEventListener("click", () => $("settings-panel").classList.add("hidden"));

  $("btn-night-vision").addEventListener("click", () => {
    state.toggles.nightVision = !state.toggles.nightVision;
    scheduleSaveSettings();
    syncUiControls();
  });

  // Time Machine
  $("btn-time").addEventListener("click", () => {
    const bar = $("time-machine");
    bar.classList.toggle("hidden");
    if (!bar.classList.contains("hidden") && document.activeElement !== $("tm-datetime")) {
      $("tm-datetime").value = toLocalDatetimeInputValue(snapshot.date);
    }
  });
  $("tm-close").addEventListener("click", () => $("time-machine").classList.add("hidden"));
  $("tm-now").addEventListener("click", () => {
    state.timeLive = true;
    state.timeOffsetMs = 0;
    state.playbackSpeed = 0;
    $("tm-slider").value = "0";
    $("tm-speed-label").textContent = "1×";
    $("tm-play").textContent = "Play";
    selectWeatherForScreenDate(new Date());
    syncUiControls();
  });
  $("tm-slider").addEventListener("input", (e) => {
    state.timeLive = false;
    state.timeOffsetMs = Number(e.target.value) * 60000;
    selectWeatherForScreenDate(new Date(Date.now() + state.timeOffsetMs));
  });
  $("tm-datetime").addEventListener("change", (e) => {
    const d = new Date(e.target.value);
    if (!Number.isNaN(d.getTime())) {
      state.timeLive = false;
      state.timeOffsetMs = d.getTime() - Date.now();
      selectWeatherForScreenDate(d);
    }
  });
  const speeds = [0, 60, 900, 3600, 86400];
  const speedLabels = ["1×", "1m/s", "15m/s", "1h/s", "1d/s"];
  $("tm-play").addEventListener("click", () => {
    state.timeLive = false;
    state.playbackSpeed = state.playbackSpeed === 0 ? 900 : 0;
    $("tm-play").textContent = state.playbackSpeed ? "Pause" : "Play";
    const idx = speeds.indexOf(Math.abs(state.playbackSpeed));
    $("tm-speed-label").textContent = (state.playbackSpeed < 0 ? "-" : "") + (speedLabels[idx] || "1×");
  });
  $("tm-fwd").addEventListener("click", () => {
    state.timeLive = false;
    const cur = Math.abs(state.playbackSpeed);
    const nextIdx = Math.min(speeds.length - 1, speeds.indexOf(cur) + 1);
    state.playbackSpeed = speeds[nextIdx];
    $("tm-play").textContent = state.playbackSpeed ? "Pause" : "Play";
    $("tm-speed-label").textContent = speedLabels[nextIdx];
  });
  $("tm-rev").addEventListener("click", () => {
    state.timeLive = false;
    const cur = Math.abs(state.playbackSpeed);
    const nextIdx = Math.min(speeds.length - 1, Math.max(1, speeds.indexOf(cur) + 1));
    state.playbackSpeed = -speeds[nextIdx];
    $("tm-play").textContent = "Pause";
    $("tm-speed-label").textContent = `-${speedLabels[nextIdx]}`;
  });

  // Quick bottom bar
  $("btn-tier").addEventListener("click", () => {
    state.equipmentMode = state.equipmentMode === "naked_eye" ? "amateur" : "naked_eye";
    scheduleSaveSettings();
    syncUiControls();
    showToast(state.equipmentMode === "amateur" ? "Amateur Optics Mode" : "Naked Eye Mode");
  });
  $("btn-const").addEventListener("click", () => {
    state.toggles.constellations = !state.toggles.constellations;
    scheduleSaveSettings();
    syncUiControls();
  });
  $("btn-horizon").addEventListener("click", () => {
    state.toggles.horizon = !state.toggles.horizon;
    scheduleSaveSettings();
    syncUiControls();
  });
  $("btn-env-toggle").addEventListener("click", () => {
    const anyOn = Boolean(state.toggles.weather || state.toggles.daylight || state.toggles.lightPollution);
    const nextVal = !anyOn;
    state.toggles.weather = nextVal;
    state.toggles.daylight = nextVal;
    state.toggles.lightPollution = nextVal;
    if (nextVal) refreshWeatherDirect();
    else state.weather = null;
    scheduleSaveSettings();
    syncUiControls();
    showToast(nextVal ? "Sky filters enabled (Weather, Daylight, Light Pollution)" : "Sky filters disabled (Clear Dark Sky)");
  });

  $("btn-tonight").addEventListener("click", () => {
    closeAllDrawers("tonight-panel");
    renderTonightAndLog();
    $("tonight-panel").classList.remove("hidden");
  });
  $("close-tonight").addEventListener("click", () => $("tonight-panel").classList.add("hidden"));
  $("tab-tonight").addEventListener("click", () => {
    $("tab-tonight").classList.add("active");
    $("tab-log").classList.remove("active");
    $("tonight-content").classList.remove("hidden");
    $("log-content").classList.add("hidden");
  });
  $("tab-log").addEventListener("click", () => {
    $("tab-log").classList.add("active");
    $("tab-tonight").classList.remove("active");
    $("log-content").classList.remove("hidden");
    $("tonight-content").classList.add("hidden");
  });

  // Kin Highlight actions
  $("btn-kin-slew").addEventListener("click", () => {
    if (!state.kinHighlight) return;
    const h = equatorialToHorizontal(state.kinHighlight.ra, state.kinHighlight.dec, state.location.lat, state.location.lon, snapshot.date);
    renderer.slewTo(h.az, Math.max(-80, h.alt));
    openInfoSheet(state.kinHighlight);
  });
  $("btn-kin-dismiss").addEventListener("click", () => {
    state.kinHighlight = null;
    writeKinFile("state/kin_highlight.json", {});
    syncUiControls();
  });

  // Object Info Sheet actions
  $("close-info").addEventListener("click", () => $("info-sheet").classList.add("hidden"));
  $("vis-chart-details").addEventListener("toggle", () => {
    if ($("vis-chart-details").open) {
      loadOrRenderVisibilityChart();
    }
  });
  $("btn-info-track").addEventListener("click", () => {
    if (!state.selectedObject) return;
    const key = objectKey(state.selectedObject);
    if (state.trackedObject && objectKey(state.trackedObject) === key) state.trackedObject = null;
    else state.trackedObject = state.selectedObject;
    updateInfoSheet();
  });
  $("btn-info-fav").addEventListener("click", () => {
    if (!state.selectedObject) return;
    const key = objectKey(state.selectedObject);
    const idx = state.log.favorites.findIndex((x) => x.key === key);
    if (idx >= 0) state.log.favorites.splice(idx, 1);
    else state.log.favorites.push({ key, name: objectDisplayName(state.selectedObject), ra: state.selectedObject.ra, dec: state.selectedObject.dec });
    saveObservingLog();
    updateInfoSheet();
  });
  $("btn-info-obs").addEventListener("click", () => {
    if (!state.selectedObject) return;
    const key = objectKey(state.selectedObject);
    const idx = state.log.observed.findIndex((x) => x.key === key);
    if (idx >= 0) state.log.observed.splice(idx, 1);
    else state.log.observed.push({ key, name: objectDisplayName(state.selectedObject), ra: state.selectedObject.ra, dec: state.selectedObject.dec, date: snapshot.date.toISOString() });
    saveObservingLog();
    updateInfoSheet();
  });
  $("btn-info-wiki").addEventListener("click", async () => {
    if (!state.selectedObject) return;
    const name = objectDisplayName(state.selectedObject);
    const tr = catalogs.trivia[name] || catalogs.trivia[state.selectedObject.messier];
    const slug = tr?.w || encodeURIComponent(name.replace(/\s+/g, "_"));
    const ok = await openExternalUrl(`https://en.wikipedia.org/wiki/${slug}`);
    if (!ok) syncUiControls();
  });
  $("btn-info-simbad").addEventListener("click", async () => {
    if (!state.selectedObject) return;
    const ident = state.selectedObject.messier || (state.selectedObject.hip ? `HIP ${state.selectedObject.hip}` : objectDisplayName(state.selectedObject));
    const ok = await openExternalUrl(`https://simbad.cfa.harvard.edu/simbad/sim-id?Ident=${encodeURIComponent(ident)}`);
    if (!ok) syncUiControls();
  });

  // Location & Default Location & Presets bindings
  $("city-search-input").addEventListener("input", (e) => renderCityResults(e.target.value));
  $("btn-apply-coords").addEventListener("click", () => {
    const lat = parseFloat($("manual-lat").value);
    const lon = parseFloat($("manual-lon").value);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      showToast("Enter valid Lat (-90..90) and Lon (-180..180)");
      return;
    }
    const customLabel = $("preset-name-input").value.trim() || `Custom (${lat.toFixed(2)}, ${lon.toFixed(2)})`;
    state.location = { name: customLabel, lat, lon };
    scheduleSaveSettings();
    syncUiControls();
    refreshWeatherDirect();
  });

  $("btn-set-default-loc").addEventListener("click", () => {
    state.defaultLocation = {
      name: state.location.name,
      lat: state.location.lat,
      lon: state.location.lon,
      bortle: state.bortle,
      lightSettings: currentLightSettingsSnapshot()
    };
    scheduleSaveSettings();
    syncUiControls();
    showToast(`Default Location set: ${state.location.name}`);
  });
  $("tog-always-default").addEventListener("change", (e) => {
    state.alwaysOpenDefaultLocation = e.target.checked;
    scheduleSaveSettings();
  });
  $("btn-edit-default-light").addEventListener("click", () => {
    editingDefaultLights = !editingDefaultLights;
    renderDefaultLocationUi();
  });
  $("def-bortle-slider").addEventListener("input", (e) => {
    $("def-bortle-val").textContent = e.target.value;
  });
  $("def-mag-slider").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    $("def-mag-val").textContent = v >= 10 ? "Auto" : `${v.toFixed(1)}m`;
  });
  $("btn-save-default-light").addEventListener("click", () => {
    if (!state.defaultLocation) return;
    const b = Number($("def-bortle-slider").value);
    const m = Number($("def-mag-slider").value);
    state.defaultLocation.bortle = b;
    state.defaultLocation.lightSettings = {
      bortle: b,
      lightPollution: $("def-tog-lp").checked,
      daylight: $("def-tog-daylight").checked,
      weather: $("def-tog-weather").checked,
      manualMagLimit: m >= 10 ? null : m
    };
    editingDefaultLights = false;
    scheduleSaveSettings();
    syncUiControls();
    showToast("Saved Default Location light settings.");
  });
  $("btn-cancel-default-light").addEventListener("click", () => {
    editingDefaultLights = false;
    renderDefaultLocationUi();
  });

  $("btn-save-preset").addEventListener("click", () => {
    const customName = $("preset-name-input").value.trim() || state.location.name;
    const existingIdx = state.presets.findIndex((p) => p.name.toLowerCase() === customName.toLowerCase());
    const entry = {
      name: customName,
      lat: state.location.lat,
      lon: state.location.lon,
      bortle: state.bortle,
      lightSettings: currentLightSettingsSnapshot()
    };
    if (existingIdx >= 0) {
      state.presets[existingIdx] = entry;
      showToast(`Updated preset "${customName}"`);
    } else {
      state.presets.push(entry);
      showToast(`Saved preset "${customName}"`);
    }
    state.location.name = customName;
    $("preset-name-input").value = "";
    scheduleSaveSettings();
    syncUiControls();
    renderPresets();
  });

  // Settings bindings
  $("bortle-slider").addEventListener("input", (e) => {
    state.bortle = Number(e.target.value);
    scheduleSaveSettings();
    syncUiControls();
  });
  $("mag-slider").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    state.manualMagLimit = v >= 10 ? null : v;
    scheduleSaveSettings();
    syncUiControls();
  });
  $("reticle-select").addEventListener("change", (e) => {
    state.fovReticleDeg = Number(e.target.value);
    scheduleSaveSettings();
  });

  const toggleMap = [
    ["tog-lp", "lightPollution"],
    ["tog-daylight", "daylight"],
    ["tog-weather", "weather"],
    ["tog-const", "constellations"],
    ["tog-const-lbl", "constellationLabels"],
    ["tog-star-lbl", "starLabels"],
    ["tog-dsos", "dsos"],
    ["tog-mw", "milkyWay"],
    ["tog-horizon", "horizon"],
    ["tog-sun", "sun"],
    ["tog-moon", "moon"],
    ["tog-planets", "planets"],
    ["tog-altaz", "altAzGrid"],
    ["tog-eq", "eqGrid"],
    ["tog-ecliptic", "ecliptic"]
  ];
  for (const [id, key] of toggleMap) {
    $(id).addEventListener("change", (e) => {
      state.toggles[key] = e.target.checked;
      scheduleSaveSettings();
      syncUiControls();
      if (key === "weather") {
        if (e.target.checked) refreshWeatherDirect();
        else state.weather = null;
      }
    });
  }

  $("events-age-input").addEventListener("change", (e) => {
    const val = Math.max(1, Math.min(90, parseInt(e.target.value, 10) || 7));
    state.eventsMaxAgeDays = val;
    scheduleSaveSettings();
    syncUiControls();
  });
  $("btn-refresh-events").addEventListener("click", async () => {
    try {
      $("events-status-text").textContent = "Updating events from USNO & COBS...";
      const res = await submitMailboxJob(
        "refresh_events",
        { force: true, maxAgeDays: state.eventsMaxAgeDays },
        (prog) => {
          $("events-status-text").textContent = prog.detail;
        }
      );
      state.dynamicEvents = res;
      syncUiControls();
      showToast("Celestial events database updated!");
    } catch (err) {
      $("events-status-text").textContent = `Events update failed: ${err.message}`;
      showToast(err.message);
    }
  });

  $("tog-custom-pack-url").addEventListener("change", (e) => {
    state.packSource.useCustomBaseUrl = e.target.checked;
    scheduleSaveSettings();
    syncUiControls();
  });
  $("pack-url-input").addEventListener("input", (e) => {
    state.packSource.customBaseUrl = e.target.value.trim();
    scheduleSaveSettings();
  });
  $("btn-download-pack").addEventListener("click", async () => {
    await verifyAndSyncPackFiles({
      autoDownload: true,
      refreshRemoteManifest: Boolean(state.packSource?.useCustomBaseUrl && state.packSource?.customBaseUrl),
      silent: false
    });
  });
  $("btn-remove-pack").addEventListener("click", async () => {
    try {
      await submitMailboxJob("remove_amateur_pack", {});
      state.packStatus = { installed: false };
      applyVerifiedPackTexts({});
      syncUiControls();
      renderCityResults($("city-search-input").value);
      showToast("Offline data pack removed.");
    } catch (err) {
      showToast(err.message);
    }
  });
}

let lastFrameMs = performance.now();
let lastEphemerisMs = 0;

function tick(nowMs) {
  const dtSec = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
  lastFrameMs = nowMs;

  if (!state.timeLive && state.playbackSpeed !== 0) {
    state.timeOffsetMs += state.playbackSpeed * 1000 * dtSec;
  }
  const simDate = state.timeLive ? new Date() : new Date(Date.now() + state.timeOffsetMs);
  snapshot.date = simDate;

  if (nowMs - lastEphemerisMs > 400 || Math.abs(state.playbackSpeed) > 60) {
    lastEphemerisMs = nowMs;
    snapshot.sun = sunPosition(simDate);
    snapshot.sunHoriz = equatorialToHorizontal(snapshot.sun.ra, snapshot.sun.dec, state.location.lat, state.location.lon, simDate);
    snapshot.moon = moonPosition(simDate);
    snapshot.moonHoriz = equatorialToHorizontal(snapshot.moon.ra, snapshot.moon.dec, state.location.lat, state.location.lon, simDate);
    snapshot.planets = planetPositions(simDate);
    selectWeatherForScreenDate(simDate);

    $("hud-time-text").textContent = state.timeLive
      ? "LIVE"
      : simDate.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

    if (
      !$("time-machine").classList.contains("hidden") &&
      document.activeElement !== $("tm-datetime")
    ) {
      const formatted = toLocalDatetimeInputValue(simDate);
      if ($("tm-datetime").value !== formatted) {
        $("tm-datetime").value = formatted;
      }
    }

    if (state.selectedObject) updateInfoSheet();
  }

  renderer.renderFrame(nowMs, snapshot);
  requestAnimationFrame(tick);
}

async function boot() {
  renderer = new SkyRenderer($("gl-canvas"), $("hud-canvas"), state);
  loadCoreCatalogsSync();
  bindEvents();
  await loadSavedOrSampleState();
  renderer.uploadStars(catalogs.stars);
  syncUiControls();
  if (state.toggles.weather) refreshWeatherDirect();
  requestAnimationFrame(tick);
  // Non-blocking boot integrity check & auto-download when embedded in Kindroid
  verifyAndSyncPackFiles({ autoDownload: true, silent: true });
}

boot();
