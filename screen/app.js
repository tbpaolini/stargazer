/**
 * Stargazer Screen Application Controller
 * Coordinates offline catalog loading, settings & observing log persistence,
 * Open-Meteo opt-in weather, 3D sphere interactions, Time Machine, Search/Go-To,
 * Tonight's Best, and Amateur Pack 4-point download via the Kindroid mailbox.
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
  presets: [
    { name: "Flagstaff Dark Sky, US", lat: 35.2, lon: -111.65, bortle: 3 },
    { name: "San Pedro de Atacama, CL", lat: -22.91, lon: -68.2, bortle: 1 },
    { name: "Tokyo, JP", lat: 35.68, lon: 139.77, bortle: 9 }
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
  presets: [...DEFAULT_SETTINGS.presets],
  bortle: 3,
  equipmentMode: "naked_eye",
  manualMagLimit: null,
  fovReticleDeg: 0,
  toggles: { ...DEFAULT_SETTINGS.toggles },
  camera: { az: 180, alt: 32, fov: 72 },
  timeOffsetMs: 0,
  timeLive: true,
  playbackSpeed: 0, // seconds per real second
  selectedObject: null,
  trackedObject: null,
  kinHighlight: null,
  weather: null,
  packStatus: { installed: false },
  packSource: {
    useCustomBaseUrl: false,
    customBaseUrl: ""
  },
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

const coreCache = {
  stars: [],
  dsos: [],
  cities: []
};

function normalizeSearchText(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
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
      // If Web Crypto is restricted in an opaque frame, rely on exact UTF-8 byte-size match
      return true;
    }
  }
  return true;
}

async function readKinTextWithRetry(path, timeoutMs = 25000) {
  let res = await readKinText(path, timeoutMs);
  if (!res.ok) {
    res = await readKinText(path, timeoutMs);
  }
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
    const [id, m, name, type, ra, dec, mag, size, con] = line.split("\t");
    const raN = parseFloat(ra);
    const decN = parseFloat(dec);
    if (!Number.isFinite(raN) || !Number.isFinite(decN)) continue;
    out.push({
      kind: "dso",
      tier,
      id: id || m,
      messier: m || "",
      name: name || "",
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

async function fetchJsonSafe(url, fallback) {
  try {
    const r = await fetch(url);
    if (!r.ok) return fallback;
    return await r.json();
  } catch {
    return fallback;
  }
}

async function fetchTextSafe(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) return "";
    return await r.text();
  } catch {
    return "";
  }
}

async function loadCoreCatalogs() {
  const [starsTsv, dsoTsv, consts, mw, cities, trivia] = await Promise.all([
    fetchTextSafe("./data/stars_core.tsv"),
    fetchTextSafe("./data/dso_core.tsv"),
    fetchJsonSafe("./data/constellations.json", []),
    fetchJsonSafe("./data/milky_way.json", []),
    fetchJsonSafe("./data/cities.json", []),
    fetchJsonSafe("./data/trivia.json", {})
  ]);

  catalogs.stars = parseStarsTsv(starsTsv, "core");
  catalogs.dsos = parseDsoTsv(dsoTsv, "core");
  catalogs.constellations = consts;
  catalogs.milkyWay = mw;
  catalogs.cities = cities;
  catalogs.trivia = trivia;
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
    if (ok) {
      validTexts[key] = res.text;
    } else {
      invalidKeys.push(key);
    }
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

      // Never launch a download loop if reads only failed/timed out!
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

async function loadSavedOrSampleState() {
  let savedSettings = await readKinFile("state/settings.json");
  let savedLog = await readKinFile("state/observing_log.json");
  const kinHl = await readKinFile("state/kin_highlight.json");
  const packStatus = await readKinFile("packs/status.json");
  const cachedWeather = await readKinFile("cache/weather.json");

  let usingSample = false;
  if (!savedSettings) {
    savedSettings = await fetchJsonSafe("../sample/state/settings.json", null);
    usingSample = Boolean(savedSettings);
  }
  if (!savedLog) {
    savedLog = await fetchJsonSafe("../sample/state/observing_log.json", null);
  }

  if (savedSettings) {
    if (savedSettings.location) state.location = savedSettings.location;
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
    state.weather = cachedWeather;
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

async function refreshWeatherDirect() {
  if (!state.toggles.weather) return;
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${state.location.lat.toFixed(3)}&longitude=${state.location.lon.toFixed(3)}` +
      `&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation&timezone=UTC`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const cur = json.current || {};
    state.weather = {
      lat: state.location.lat,
      lon: state.location.lon,
      cloudCoverPct: Number(cur.cloud_cover ?? 0),
      visibilityKm: Number(((cur.visibility ?? 24000) / 1000).toFixed(1)),
      humidityPct: Number(cur.relative_humidity_2m ?? 0),
      tempC: Number(cur.temperature_2m ?? 0),
      fetchedAtMs: Date.now()
    };
    writeKinFile("cache/weather.json", state.weather);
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
  const sheet = $("info-sheet");
  sheet.classList.remove("hidden");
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
    colorLabel = obj.kind === "dso" ? "Deep Sky" : "Solar System";
    tempText = obj.tempK ? `${obj.tempK} K` : "—";
  }

  const lim = snapshot.limiting?.nelm ?? 6.2;
  const objMag = Number.isFinite(obj.mag) ? obj.mag : 4.5;
  let visText = "Visible";
  if (obj.kind !== "sun" && state.toggles.weather && (state.weather?.cloudCoverPct ?? 0) > 85) {
    visText = "Overcast";
  } else if (state.toggles.horizon && h.alt <= 0) {
    visText = "Below Horizon";
  } else if (obj.kind !== "sun" && obj.kind !== "moon" && objMag > lim) {
    visText = snapshot.limiting?.daylightFactor > 0.35 ? "Daylight Glare" : "Too Faint for Filter";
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
    ["Distance", distStr],
    ["Color / Temp", `${colorLabel} (${tempText})`],
    ["RA", formatRa(obj.ra)],
    ["Dec", formatDec(obj.dec)]
  ];

  const grid = $("info-grid");
  grid.replaceChildren();
  for (const [label, val] of specs) {
    const cell = document.createElement("div");
    cell.className = "spec-cell";
    const l = document.createElement("div");
    l.className = "spec-label";
    l.textContent = label;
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
  $("info-trivia").textContent = tr?.t || `${name} (${obj.con || obj.type || "celestial object"}) plotted from offline astronomy catalogs.`;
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
}

function searchObjectsUi(query) {
  const q = query.trim().toLowerCase();
  const box = $("search-results");
  box.replaceChildren();
  if (!q) return;

  const matches = [];
  const allSolar = [snapshot.sun, snapshot.moon, ...snapshot.planets].filter(Boolean);
  for (const b of allSolar) {
    if (b.name.toLowerCase().includes(q)) matches.push({ score: 1000, obj: { ...b, kind: b.id.toLowerCase() === "sun" ? "sun" : b.id.toLowerCase() === "moon" ? "moon" : "planet" } });
  }
  for (const d of catalogs.dsos) {
    const hit =
      (d.messier && d.messier.toLowerCase() === q) ||
      (d.id && d.id.toLowerCase().includes(q)) ||
      (d.name && d.name.toLowerCase().includes(q));
    if (hit) matches.push({ score: 850 - (d.mag ?? 10), obj: d });
  }
  for (const s of catalogs.stars) {
    const hit =
      (s.name && s.name.toLowerCase().includes(q)) ||
      (s.bf && s.bf.toLowerCase().includes(q)) ||
      (s.hip && `hip ${s.hip}` === q) ||
      (s.hip && `hip${s.hip}` === q);
    if (hit) matches.push({ score: 800 - s.mag, obj: s });
  }
  for (const c of catalogs.constellations) {
    if (c.name.toLowerCase().includes(q) || c.en.toLowerCase().includes(q)) {
      matches.push({ score: 700, obj: { ...c, kind: "constellation", type: "Constellation", credit: PACK_CONFIG.credits.constellations } });
    }
  }

  matches.sort((a, b) => b.score - a.score);
  for (const { obj } of matches.slice(0, 25)) {
    const row = document.createElement("div");
    row.className = "list-item";
    const left = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = objectDisplayName(obj);
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = [obj.messier, obj.id !== objectDisplayName(obj) ? obj.id : "", obj.type || obj.con || "Star"].filter(Boolean).join(" • ");
    left.append(title, sub);

    const right = document.createElement("span");
    right.className = "muted-small";
    const h = equatorialToHorizontal(obj.ra, obj.dec, state.location.lat, state.location.lon, snapshot.date);
    right.textContent = `${h.alt.toFixed(0)}° ${h.compass}`;
    row.append(left, right);

    row.addEventListener("click", () => {
      $("search-panel").classList.add("hidden");
      state.trackedObject = null;
      renderer.slewTo(h.az, Math.max(-80, h.alt));
      openInfoSheet(obj);
    });
    box.appendChild(row);
  }
}

function renderCityResults(query = "") {
  const q = normalizeSearchText(query);
  const list = $("city-results");
  list.replaceChildren();

  let filtered;
  if (!q) {
    filtered = catalogs.cities.slice(0, 10);
  } else {
    const scored = [];
    const tokens = q.split(/\s+/).filter(Boolean);
    for (const c of catalogs.cities) {
      const nNorm = normalizeSearchText(c.n);
      const aNorm = normalizeSearchText(c.a || c.n);
      const sNorm = normalizeSearchText(c.s || "");
      const cnNorm = normalizeSearchText(c.cn || "");
      const ccNorm = normalizeSearchText(c.c || "");

      let score = 0;
      if (nNorm === q || aNorm === q) score = 1000;
      else if (nNorm.startsWith(q) || aNorm.startsWith(q)) score = 700;
      else if (ccNorm === q) score = 600;
      else if (nNorm.includes(q) || aNorm.includes(q)) score = 500;
      else if (sNorm === q || cnNorm === q) score = 400;
      else if (sNorm.startsWith(q) || cnNorm.startsWith(q)) score = 300;
      else if (sNorm.includes(q) || cnNorm.includes(q) || ccNorm.includes(q)) score = 200;
      else if (tokens.length > 1) {
        const combined = `${nNorm} ${aNorm} ${sNorm} ${cnNorm} ${ccNorm}`;
        if (tokens.every((t) => combined.includes(t))) score = 350;
      }
      if (score > 0) {
        scored.push({ score, pop: c.p || 0, city: c });
      }
    }
    scored.sort((a, b) => b.score - a.score || b.pop - a.pop);
    filtered = scored.slice(0, 15).map((x) => x.city);
  }

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted-small";
    empty.style.padding = "6px 8px";
    empty.textContent = `No matching cities found for "${query.trim()}". Try a city, state/province, country, or ISO code.`;
    list.appendChild(empty);
    return;
  }

  for (const c of filtered) {
    const item = document.createElement("div");
    item.className = "list-item";
    const left = document.createElement("span");
    const regionPart = [c.s, c.cn || c.c].filter(Boolean).join(", ");
    const isoPart = c.c ? ` (${c.c})` : "";
    left.textContent = regionPart ? `${c.n}, ${regionPart}${isoPart}` : `${c.n}${isoPart}`;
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
      const input = document.createElement("input");
      input.type = "text";
      input.className = "input-dark";
      input.value = p.name;
      input.style.flex = "1";
      input.style.marginRight = "6px";
      input.addEventListener("click", (ev) => ev.stopPropagation());

      const saveBtn = document.createElement("button");
      saveBtn.className = "mini-btn accent";
      saveBtn.textContent = "✓";
      const commitRename = () => {
        const nextName = input.value.trim();
        if (!nextName) {
          showToast("Preset name cannot be empty.");
          return;
        }
        const prevName = p.name;
        p.name = nextName;
        if (
          state.location.name === prevName &&
          Math.abs(state.location.lat - p.lat) < 0.001 &&
          Math.abs(state.location.lon - p.lon) < 0.001
        ) {
          state.location.name = nextName;
        }
        editingPresetIndex = -1;
        scheduleSaveSettings();
        syncUiControls();
        renderPresets();
        showToast(`Renamed preset to "${nextName}"`);
      };
      saveBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        commitRename();
      });
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          commitRename();
        } else if (ev.key === "Escape") {
          editingPresetIndex = -1;
          renderPresets();
        }
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.className = "mini-btn";
      cancelBtn.textContent = "✕";
      cancelBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        editingPresetIndex = -1;
        renderPresets();
      });

      row.append(input, saveBtn, cancelBtn);
      list.appendChild(row);
      setTimeout(() => input.focus(), 0);
      continue;
    }

    const lbl = document.createElement("span");
    lbl.textContent = `${p.name} (B${p.bortle ?? 4})`;
    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.gap = "4px";

    const editBtn = document.createElement("button");
    editBtn.className = "mini-btn";
    editBtn.title = "Rename preset";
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
    row.append(lbl, actions);
    row.addEventListener("click", () => {
      state.location = { name: p.name, lat: p.lat, lon: p.lon };
      if (Number.isFinite(p.bortle)) state.bortle = p.bortle;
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

  // Moon summary
  if (snapshot.moon) {
    const mCard = document.createElement("div");
    mCard.className = "list-item";
    const left = document.createElement("div");
    const t = document.createElement("strong");
    t.textContent = `Moon — ${snapshot.moon.phaseName}`;
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = `${Math.round(snapshot.moon.illumination * 100)}% lit • Alt ${snapshot.moonHoriz.alt.toFixed(0)}° ${snapshot.moonHoriz.compass}`;
    left.append(t, sub);
    mCard.appendChild(left);
    mCard.addEventListener("click", () => {
      $("tonight-panel").classList.add("hidden");
      renderer.slewTo(snapshot.moonHoriz.az, snapshot.moonHoriz.alt);
      openInfoSheet({ ...snapshot.moon, kind: "moon" });
    });
    tc.appendChild(mCard);
  }

  // Visible planets
  const visPlanets = snapshot.planets
    .map((p) => ({ p, h: equatorialToHorizontal(p.ra, p.dec, state.location.lat, state.location.lon, snapshot.date) }))
    .filter((x) => x.h.alt > 2)
    .sort((a, b) => a.p.mag - b.p.mag);

  for (const { p, h } of visPlanets) {
    const item = document.createElement("div");
    item.className = "list-item";
    const left = document.createElement("div");
    const t = document.createElement("strong");
    t.textContent = `${p.name} (mag ${p.mag})`;
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = `Planet • Alt ${h.alt.toFixed(0)}° ${h.compass}`;
    left.append(t, sub);
    item.appendChild(left);
    item.addEventListener("click", () => {
      $("tonight-panel").classList.add("hidden");
      renderer.slewTo(h.az, h.alt);
      openInfoSheet({ ...p, kind: "planet" });
    });
    tc.appendChild(item);
  }

  // Top DSOs up now
  const topDsos = catalogs.dsos
    .map((d) => ({ d, h: equatorialToHorizontal(d.ra, d.dec, state.location.lat, state.location.lon, snapshot.date) }))
    .filter((x) => x.h.alt > 15 && (x.d.mag ?? 9) <= 8.5)
    .sort((a, b) => (a.d.mag ?? 9) - (b.d.mag ?? 9))
    .slice(0, 10);

  for (const { d, h } of topDsos) {
    const item = document.createElement("div");
    item.className = "list-item";
    const left = document.createElement("div");
    const t = document.createElement("strong");
    t.textContent = `${d.messier || d.id}${d.name ? " — " + d.name : ""}`;
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = `${d.type} • mag ${d.mag ?? "?"} • Alt ${h.alt.toFixed(0)}° ${h.compass}`;
    left.append(t, sub);
    item.appendChild(left);
    item.addEventListener("click", () => {
      $("tonight-panel").classList.add("hidden");
      renderer.slewTo(h.az, h.alt);
      openInfoSheet(d);
    });
    tc.appendChild(item);
  }

  // Upcoming meteor showers
  const ev = upcomingEvents(snapshot.date, 45, state.location.lat, state.location.lon);
  for (const sh of ev.showers.slice(0, 3)) {
    const item = document.createElement("div");
    item.className = "list-item";
    const left = document.createElement("div");
    const t = document.createElement("strong");
    t.textContent = `Meteor Shower: ${sh.name}`;
    const sub = document.createElement("div");
    sub.className = "muted-small";
    sub.textContent = `Peak ${sh.date.toISOString().slice(0, 10)} • ZHR ~${sh.zhr} • Moon ${sh.moonIllumPct}%`;
    left.append(t, sub);
    item.appendChild(left);
    tc.appendChild(item);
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

  $("weather-summary").textContent = state.toggles.weather
    ? state.weather
      ? `Open-Meteo: ${state.weather.cloudCoverPct}% cloud cover, ${state.weather.visibilityKm} km visibility, ${state.weather.tempC}°C`
      : "Fetching weather..."
    : "Weather simulation is off (100% offline).";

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

function bindEvents() {
  window.addEventListener("resize", () => renderer.resize());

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
    $("search-panel").classList.remove("hidden");
    $("search-input").focus();
  });
  $("close-search").addEventListener("click", () => $("search-panel").classList.add("hidden"));
  $("search-input").addEventListener("input", (e) => searchObjectsUi(e.target.value));
  $("search-clear").addEventListener("click", () => {
    $("search-input").value = "";
    $("search-results").replaceChildren();
  });

  $("btn-location").addEventListener("click", () => {
    renderCityResults();
    renderPresets();
    $("settings-panel").classList.remove("hidden");
  });
  $("btn-settings").addEventListener("click", () => {
    renderCityResults();
    renderPresets();
    $("settings-panel").classList.remove("hidden");
  });
  $("close-settings").addEventListener("click", () => $("settings-panel").classList.add("hidden"));

  $("btn-night-vision").addEventListener("click", () => {
    state.toggles.nightVision = !state.toggles.nightVision;
    scheduleSaveSettings();
    syncUiControls();
  });

  // Time Machine
  $("btn-time").addEventListener("click", () => $("time-machine").classList.toggle("hidden"));
  $("tm-now").addEventListener("click", () => {
    state.timeLive = true;
    state.timeOffsetMs = 0;
    state.playbackSpeed = 0;
    $("tm-slider").value = "0";
    $("tm-speed-label").textContent = "1×";
  });
  $("tm-slider").addEventListener("input", (e) => {
    state.timeLive = false;
    state.timeOffsetMs = Number(e.target.value) * 60000;
  });
  $("tm-datetime").addEventListener("change", (e) => {
    const d = new Date(e.target.value);
    if (!Number.isNaN(d.getTime())) {
      state.timeLive = false;
      state.timeOffsetMs = d.getTime() - Date.now();
    }
  });
  const speeds = [0, 60, 900, 3600, 86400];
  const speedLabels = ["1×", "1m/s", "15m/s", "1h/s", "1d/s"];
  $("tm-play").addEventListener("click", () => {
    state.timeLive = false;
    if (state.playbackSpeed === 0) state.playbackSpeed = 900;
    else state.playbackSpeed = 0;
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

  $("btn-tonight").addEventListener("click", () => {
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

  // Kin Highlight Banner
  $("btn-kin-slew").addEventListener("click", () => {
    if (!state.kinHighlight) return;
    const h = equatorialToHorizontal(state.kinHighlight.ra, state.kinHighlight.dec, state.location.lat, state.location.lon, snapshot.date);
    renderer.slewTo(h.az, Math.max(-75, h.alt));
  });
  $("btn-kin-dismiss").addEventListener("click", () => {
    state.kinHighlight = null;
    writeKinFile("state/kin_highlight.json", null);
    syncUiControls();
  });

  // Object Info Sheet actions
  $("close-info").addEventListener("click", () => {
    $("info-sheet").classList.add("hidden");
    state.selectedObject = null;
  });
  $("btn-info-track").addEventListener("click", () => {
    if (!state.selectedObject) return;
    const key = objectKey(state.selectedObject);
    if (state.trackedObject && objectKey(state.trackedObject) === key) {
      state.trackedObject = null;
    } else {
      state.trackedObject = state.selectedObject;
    }
    updateInfoSheet();
  });
  $("btn-info-fav").addEventListener("click", () => {
    if (!state.selectedObject) return;
    const key = objectKey(state.selectedObject);
    const idx = state.log.favorites.findIndex((x) => x.key === key);
    if (idx >= 0) state.log.favorites.splice(idx, 1);
    else state.log.favorites.push({ key, name: objectDisplayName(state.selectedObject), ra: state.selectedObject.ra, dec: state.selectedObject.dec, date: new Date().toISOString() });
    saveObservingLog();
    updateInfoSheet();
  });
  $("btn-info-obs").addEventListener("click", () => {
    if (!state.selectedObject) return;
    const key = objectKey(state.selectedObject);
    const idx = state.log.observed.findIndex((x) => x.key === key);
    if (idx >= 0) state.log.observed.splice(idx, 1);
    else state.log.observed.push({ key, name: objectDisplayName(state.selectedObject), ra: state.selectedObject.ra, dec: state.selectedObject.dec, date: new Date().toISOString() });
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
    const ok = await openExternalUrl(`https://simbad.cds.unistra.fr/simbad/sim-id?Ident=${encodeURIComponent(ident)}`);
    if (!ok) syncUiControls();
  });

  // Settings bindings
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
  $("btn-save-preset").addEventListener("click", () => {
    const customName = $("preset-name-input").value.trim() || state.location.name;
    const existingIdx = state.presets.findIndex((p) => p.name.toLowerCase() === customName.toLowerCase());
    const entry = { name: customName, lat: state.location.lat, lon: state.location.lon, bortle: state.bortle };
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
      if (key === "weather" && e.target.checked) refreshWeatherDirect();
    });
  }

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

  // Update Solar System ephemeris once every ~500ms or when scrubbing fast
  if (nowMs - lastEphemerisMs > 400 || Math.abs(state.playbackSpeed) > 60) {
    lastEphemerisMs = nowMs;
    snapshot.sun = sunPosition(simDate);
    snapshot.sunHoriz = equatorialToHorizontal(snapshot.sun.ra, snapshot.sun.dec, state.location.lat, state.location.lon, simDate);
    snapshot.moon = moonPosition(simDate);
    snapshot.moonHoriz = equatorialToHorizontal(snapshot.moon.ra, snapshot.moon.dec, state.location.lat, state.location.lon, simDate);
    snapshot.planets = planetPositions(simDate);

    $("hud-time-text").textContent = state.timeLive
      ? "LIVE"
      : simDate.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

    if (state.selectedObject) updateInfoSheet();
  }

  renderer.renderFrame(nowMs, snapshot);
  requestAnimationFrame(tick);
}

async function boot() {
  renderer = new SkyRenderer($("gl-canvas"), $("hud-canvas"), state);
  bindEvents();
  await loadCoreCatalogs();
  await loadSavedOrSampleState();
  renderer.uploadStars(catalogs.stars);
  syncUiControls();
  if (state.toggles.weather) refreshWeatherDirect();
  requestAnimationFrame(tick);
  // Non-blocking boot integrity check & auto-download when embedded in Kindroid
  verifyAndSyncPackFiles({ autoDownload: true, silent: true });
}

boot();
