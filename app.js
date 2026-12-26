/** @file Stargazer main Screen controller: WebGL sky viewport, HUD, time machine, location/presets, search, info sheet, window stacking manager and modular Kin Companion host */
import {
 equatorialToHorizontal,
 sunPosition,
 topocentricMoonPosition,
 planetPositions,
 solarEclipseState,
 lunarEclipseState,
 riseTransitSet,
 sunTimes,
 moonRiseTransitSet,
 bvToKelvin,
 bvToRgb
} from "./astro.js";
import { PACK_CONFIG } from "./pack_config.js";
import {
 DEFAULT_LANG,
 getAvailableLanguageCodes,
 getLanguageMeta,
 resolveLanguageCode,
 getActiveLang,
 isRtl,
 setConstellationNameMode,
 setActiveLanguagePack,
 t,
 tDom,
 localizeBortleLabel,
 localizeCardinal,
 localizeMoonPhase,
 localizeConstellationName,
 localizeObjectName,
 localizeObjectType,
 localizeStarColor,
 localizeEventText,
 localizeEventType,
 localizeTrivia,
 formatLocaleNumber,
 formatTzDateTime,
 getCanvasFontFamily,
 getLocalizedWikiUrl,
 localizeCityRecord,
 localizeLocationString
} from "./i18n.js";
import { STARS_CORE_TSV } from "./data_stars.js";
import { DSO_CORE_TSV } from "./data_dso.js";
import { CONSTELLATIONS } from "./data_constellations.js";
import { CITIES_CORE } from "./data_cities.js";
import { TRIVIA } from "./data_trivia.js";
import {
 getObjectAliases,
 normalizeSearchText,
 findMatchingPreset,
 searchCitiesWithFuzzy,
 searchObjectsWithFuzzy
} from "./search_utils.js";
import {
 isReliableIanaTz,
 resolveTzInfo,
 formatTzLabel,
 parseCustomTzString,
 toDatetimeInputInTz,
 parseDatetimeInputInTz,
 buildUnifiedEvents,
 resolveEventPosition,
 evaluateEventVisibility,
 evaluateEventForLocation,
 findBestViewingLocationAndTime,
 eventTypeLabel,
 searchEvents
} from "./events_engine.js";
import {
 getOrComputeVisibilityChart,
 renderVisibilityChart,
 getChartCellFromPoint,
 inspectChartPoint,
 buildVisibilityChartCsv,
 buildVisibilityChartJson
} from "./vis_chart.js";
import {
 isEmbeddedInKindroid,
 getRuntimeMode,
 hasPersistentStorage,
 loadStandalonePacks,
 loadStandaloneLanguagePack,
 downloadAllStandaloneLanguages,
 listCachedStandaloneLanguages,
 clearCachedStandaloneLanguages,
 refreshStandaloneEvents,
 syncStandaloneUi,
 canOpenExternalLinks,
 readKinFile,
 readKinJson,
 readKinText,
 writeKinFile,
 openExternalUrl,
 saveKinFile,
 submitMailboxJob,
 formatStorageReadHint
} from "./platform_bridge.js";
const isStandalone = getRuntimeMode() !== "kindroid";
import {
 parseCitiesTsv,
 parseStarsTsv,
 parseDsoTsv,
 parseTriviaTsv,
 objectKey,
 objectDisplayName,
 isAllowedCustomPackUrl,
 TM_SPEEDS,
 formatPlaybackSpeed,
 stepPlaybackSpeed,
 FILTER_KEYS,
 mk,
 el,
 mkBtn,
 lonDeltaDeg,
 parseCoordQuery,
 copyTextSafe,
 appendTextWithNvEmojis
} from "./shared_utils.js";
import { interpolateHourlySlot } from "./planner_engine.js";
import { SkyRenderer } from "./renderer.js";
import { createKinCompanion } from "./companion_stub.js";
import { createVisibilityPlanner } from "./visibility_planner_ui.js";
import { bindBackupControls } from "./backup_manager.js";
import { createHelpWindow } from "./help_ui.js";
const FAVORITES_PAGE_SIZE = 15;
const HISTORY_MIN_MS = Date.UTC(1940, 0, 1, 0, 0, 0);
const MAX_OBSERVED_LOG = 2000;
const MAX_FAVORITES_LOG = 500;
const MAX_PRESETS = 50;
const MAX_HIST_FAILED = 64;
const defLight = (bortle) => ({ bortle, lightPollution: false, daylight: false, weather: false, manualMagLimit: null });
const DEFAULT_SETTINGS = {
 location: { name: "Flagstaff Dark Sky, US", lat: 35.2, lon: -111.65, tz: "America/Phoenix" },
 defaultLocation: null,
 alwaysOpenDefaultLocation: false,
 recentLocations: [],
 eventsMaxAgeDays: 7,
 eventsAutoRefresh: true,
 timezoneMode: "user",
 customTzOffsetMin: 0,
 language: "auto",
 constellationNames: "local",
 maxPinnedObjects: 10,
 presets: [
	{ name: "Flagstaff Dark Sky, US", lat: 35.2, lon: -111.65, tz: "America/Phoenix", bortle: 3, lightSettings: defLight(3) },
	{ name: "San Pedro de Atacama, CL", lat: -22.91, lon: -68.2, tz: "America/Santiago", bortle: 1, lightSettings: defLight(1) },
	{ name: "Tokyo, JP", lat: 35.69, lon: 139.69, tz: "Asia/Tokyo", bortle: 9, lightSettings: defLight(9) }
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
	daylight: false,
	sun: true,
	moon: true,
	planets: true,
	events: true,
	eventAnimations: true,
	uiAnimations: true,
	pinnedMarkers: true,
	lightPollution: false,
	weather: false,
	altAzGrid: false,
	eqGrid: false,
	ecliptic: false,
	nightVision: false,
	kinIntegration: null
 }
};
const state = {
 location: { ...DEFAULT_SETTINGS.location },
 defaultLocation: null,
 alwaysOpenDefaultLocation: false,
 recentLocations: [],
 eventsMaxAgeDays: 7,
 eventsAutoRefresh: true,
 timezoneMode: "user",
 customTzOffsetMin: 0,
 language: "auto",
 constellationNames: "local",
 maxPinnedObjects: 10,
 presets: [...DEFAULT_SETTINGS.presets],
 bortle: 3,
 equipmentMode: "naked_eye",
 manualMagLimit: null,
 fovReticleDeg: 0,
 toggles: { ...DEFAULT_SETTINGS.toggles },
 camera: { az: 180, alt: 32, fov: 72 },
 timeLive: true,
 fixedTimeMs: null,
 sliderBaseMs: Date.now(),
 playbackSpeed: 0,
 selectedObject: null,
 followObject: null,
 kinHighlight: null,
 weatherPayload: null, weatherHistoryCache: {}, weather: null, weatherHistStatus: "", dynamicEvents: null,
 packStatus: { installed: false }, packSource: { useCustomBaseUrl: false, customBaseUrl: "" },
 showHiddenInSearch: false, searchTab: "objects", searchQueries: { objects: "", favorites: "", events: "" },
 eventsDateEdited: false, eventsFilterSpan: "30d", eventsFilterDate: "", eventsFilterEnd: "",
 favoritesPage: 1, configTab: "settings", pinnedObjects: [], log: { favorites: [], observed: [] }
};
const catalogs = { stars: [], dsos: [], constellations: [], cities: [], comets: [], trivia: {} };
const coreCache = { stars: [], dsos: [], cities: [] };
const snapshot = { date: new Date(), sun: null, sunHoriz: null, moon: null, moonHoriz: null, planets: [], solarEclipse: null, dsos: [], constellations: [], mapEvents: [], limiting: null };
const $ = (id) => document.getElementById(id);
const mkItem = (titleTxt, subTxt, onClick, rightTxt = null, cls = "list-item") => {
 const row = mk("div", cls), left = mk("div"), tEl = mk("strong");
 appendTextWithNvEmojis(tEl, titleTxt); left.append(tEl, mk("div", "muted-small", subTxt));
 if (rightTxt !== null) row.append(left, mk("span", "muted-small", rightTxt)); else row.appendChild(left);
 makeKeyboardActivatable(row); row.addEventListener("click", onClick); return row;
};
const TOGGLE_UI_MAP = [
 ["tog-lp", "lightPollution"], ["tog-daylight", "daylight"], ["tog-weather", "weather"],
 ["tog-const", "constellations"], ["tog-const-lbl", "constellationLabels"], ["tog-star-lbl", "starLabels"],
 ["tog-dsos", "dsos"], ["tog-mw", "milkyWay"], ["tog-horizon", "horizon"],
 ["tog-sun", "sun"], ["tog-moon", "moon"], ["tog-planets", "planets"],
 ["tog-events", "events"], ["tog-event-anim", "eventAnimations"], ["tog-ui-anim", "uiAnimations"], ["tog-pinned", "pinnedMarkers"],
 ["tog-altaz", "altAzGrid"], ["tog-eq", "eqGrid"], ["tog-ecliptic", "ecliptic"]
];
let renderer, toastTimer, telemetryTimer, zoomHoverTimer, zoomFadeTimer, histFetchTimer, histFetchSeq = 0;
let packSyncInFlight = false, packOpState = null, langOpState = null, eventsRefreshInFlight = false, editingPresetIndex = -1, editingDefaultLights = false, lastVisChartData = null;
let popoverPinned = false, activeHighlightCell = null, unifiedEventsCache = [], unifiedEventsKey = "";
let lastHudCloudPct = null, lastHudTimeText = "", kinCompanion = null, visibilityPlanner = null, helpWindow = null;
/** Sync Hud Location Label @returns {*} */
function syncHudLocationLabel() {
 const pct = state.toggles.weather && state.weather ? Math.round(state.weather.cloudCoverPct) : null;
 lastHudCloudPct = pct;
 $("hud-loc-text").textContent = `${localizeLocationString(state.location.name)} • B${state.bortle}${pct !== null ? ` • ${t("weather.clouds_pct", { pct })}` : ""}`;
}
/** Compass From Az @param {*} az @returns {*} */
function compassFromAz(az) { return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((az % 360) + 360) % 360 / 45) % 8]; }
/** Get Display Tz Info @param {*} refDate @returns {*} */
function getDisplayTzInfo(refDate = snapshot.date) { return resolveTzInfo(state.timezoneMode, state.customTzOffsetMin, state.location?.tz, refDate); }
const getDisplayTzOffsetMinutes = (refDate = snapshot.date) => getDisplayTzInfo(refDate).offsetMin;
const tzFallbackMsg = () => t("tz.fallback_utc");
let tzLookupKey = "", tzLookupInFlight = false;
const lonDiffDeg = lonDeltaDeg;
const nearLoc = (a, lat, lon, eps) => a && Number.isFinite(a.lat) && Number.isFinite(a.lon) && Math.abs(a.lat - lat) < eps && lonDiffDeg(a.lon, lon) < eps;
/** Find Nearest City Tz @param {*} lat @param {*} lon @returns {*} */
function findNearestCityTz(lat, lon) {
 if (!Number.isFinite(lat) || !Number.isFinite(lon) || !catalogs.cities?.length) return null;
 let best = null, bestD = Infinity;
 for (const c of catalogs.cities) {
  if (!isReliableIanaTz(c.tz) || !nearLoc(c, lat, lon, 0.05)) continue;
  const d = Math.abs(c.lat - lat) + lonDiffDeg(c.lon, lon);
  if (d < bestD) { bestD = d; best = c.tz; }
 }
 return best;
}
const formatBortleLabel = (b) => { const n = Math.max(1, Math.min(9, Math.round(Number(b) || 3))); return `${n} — ${localizeBortleLabel(n)}`; };
/** Backfill Location Timezones */
function backfillLocationTimezones() {
 let changed = false;
 for (const loc of [state.location, state.defaultLocation, ...(state.presets || []), ...(state.recentLocations || [])]) {
  if (loc && !isReliableIanaTz(loc.tz)) { const tz = findNearestCityTz(loc.lat, loc.lon); if (tz) { loc.tz = tz; changed = true; } }
 }
 if (changed) scheduleSaveSettings();
}
/** Apply Resolved Tz @param {*} lat @param {*} lon @param {*} tz */
function applyResolvedTz(lat, lon, tz) {
 for (const x of [state.location, state.defaultLocation, ...(state.presets || []), ...(state.recentLocations || [])]) if (nearLoc(x, lat, lon, 0.01)) x.tz = tz;
 scheduleSaveSettings(); syncUiControls(); if (state.selectedObject) updateInfoSheet();
}
/** Ensure Location Timezone @param {*} force @returns {Promise<*>} */
async function ensureLocationTimezone(force = false) {
 const loc = state.location;
 if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon) || isReliableIanaTz(loc.tz)) return;
 const localTz = findNearestCityTz(loc.lat, loc.lon);
 if (localTz) { applyResolvedTz(loc.lat, loc.lon, localTz); return; }
 const key = `${loc.lat.toFixed(3)},${loc.lon.toFixed(3)}`;
 if (!force && (tzLookupInFlight || tzLookupKey === key)) return;
 tzLookupKey = key; tzLookupInFlight = true;
 try {
  let tz = null;
  if (isEmbeddedInKindroid()) { const res = await submitMailboxJob("lookup_timezone", { lat: loc.lat, lon: loc.lon }); tz = isReliableIanaTz(res?.timezone) ? res.timezone.trim() : null; }
  else { const res = await fetchWithTimeout(`https://api.open-meteo.com/v1/forecast?latitude=${loc.lat.toFixed(3)}&longitude=${loc.lon.toFixed(3)}&timezone=auto&forecast_days=1`, 10000); if (res.ok) { const json = await res.json(); tz = isReliableIanaTz(json?.timezone) ? json.timezone.trim() : null; } }
  if (tz && nearLoc(state.location, loc.lat, loc.lon, 0.01)) applyResolvedTz(loc.lat, loc.lon, tz);
 } catch {} finally { tzLookupInFlight = false; }
}
/** Record Recent Location */
function recordRecentLocation() {
 const loc = state.location;
 if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) return;
 const entry = { name: loc.name, lat: Number(loc.lat.toFixed(4)), lon: Number(loc.lon.toFixed(4)), tz: loc.tz || null, bortle: state.bortle, lightSettings: currentLightSettingsSnapshot() };
 state.recentLocations = [entry, ...(state.recentLocations || []).filter((r) => !(r.name === entry.name || (Math.abs(r.lat - entry.lat) < 0.02 && Math.abs(r.lon - entry.lon) < 0.02)))].slice(0, 5);
}
/** On Location Changed */
function onLocationChanged() {
 recordRecentLocation(); state.weatherPayload = null; state.weather = null; tzLookupKey = "";
 scheduleSaveSettings(); syncUiControls(); refreshWeatherDirect(); ensureLocationTimezone();
}
/** Make Keyboard Activatable @param {*} node */
function makeKeyboardActivatable(node) {
 node.tabIndex = 0; node.setAttribute("role", "button");
 node.addEventListener("keydown", (ev) => {
  if ((ev.key === "Enter" || ev.key === " ") && !(ev.target !== node && ev.target.closest("button, input, select"))) { ev.preventDefault(); node.click(); }
 });
}
/** Set Status Strip @param {*} text @returns {*} */
function setStatusStrip(text) {
 const node = $("hud-status-strip"), effective = text || (state.tzFallbackWarn ? tzFallbackMsg() : "");
 node.textContent = effective; node.classList.toggle("hidden", !effective);
}
/* Desktop-Style Window Z-Index Manager & Custom Modals */
/** Create a shared z-index stacking manager covering floating windows, detached boxes and bubbles @param {obj} [opts] Stacking range opts @returns {{registerWindow:Function,unregisterWindow:Function,bringToFront:Function}} Window manager API */
function createWindowManager({ baseZ = 45, maxZ = 75 } = {}) {
 const wins = new Map(); let topZ = baseZ;
 const normalize = () => { const ordered = [...wins.keys()].sort((a, b) => (Number(a.style.zIndex) || baseZ) - (Number(b.style.zIndex) || baseZ)); topZ = baseZ; for (const node of ordered) node.style.zIndex = String(++topZ); };
 const bringToFront = (node) => { if (!node) return; if (topZ >= maxZ) normalize(); node.style.zIndex = String(++topZ); };
 const registerWindow = (node) => {
  if (!node || wins.has(node)) return;
  const onFocus = () => bringToFront(node);
  node.addEventListener("pointerdown", onFocus, true); node.addEventListener("focusin", onFocus, true);
  wins.set(node, onFocus); bringToFront(node);
 };
 const unregisterWindow = (node) => {
  const fn = wins.get(node); if (!fn) return;
  node.removeEventListener("pointerdown", fn, true); node.removeEventListener("focusin", fn, true); wins.delete(node);
 };
 return { registerWindow, unregisterWindow, bringToFront };
}
const windowManager = createWindowManager({ baseZ: 45, maxZ: 75 });
let activeConfirmResolve = null;
/** Open a custom in-app confirmation dialog (never using window.confirm/alert) @param {obj} [opts] Dialog text and labels @returns {Promise<bool>} True if confirmed, false if cancelled/dismissed */
function showConfirmDialog({ title = t("ui.confirm"), message = t("ui.are_you_sure"), confirmLabel = t("ui.confirm"), cancelLabel = t("ui.cancel"), danger = false } = {}) {
 const modal = $("app-confirm-modal"); if (!modal) return Promise.resolve(false);
 if (activeConfirmResolve) { activeConfirmResolve(false); activeConfirmResolve = null; }
 $("confirm-modal-title").textContent = String(title); $("confirm-modal-msg").textContent = String(message);
 const okBtn = $("btn-confirm-ok"); okBtn.textContent = String(confirmLabel); okBtn.className = `mini-btn ${danger ? "danger" : "accent"}`;
 $("btn-confirm-cancel").textContent = String(cancelLabel);
 modal.classList.remove("hidden"); modal.setAttribute("aria-hidden", "false"); okBtn.focus();
 return new Promise((resolve) => { activeConfirmResolve = resolve; });
}
/** Open the export fallback modal displaying selectable text and a Copy button when `{ kin:"save" }` fails or is unavailable @param {obj} opts Export file payload @returns {void} */
function showExportFallbackModal({ filename = "export.txt", content = "" } = {}) {
 const modal = $("app-export-modal"); if (!modal) return;
 $("export-modal-title").textContent = t("modal.download_unavailable", { filename });
 const ta = $("export-modal-text"); ta.value = String(content || "");
 modal.classList.remove("hidden"); modal.setAttribute("aria-hidden", "false"); ta.focus();
}
const PANEL_TRIGGER_MAP = { "search-panel": "btn-search", "location-popover": "btn-location", "time-machine": "btn-time", "config-panel": "btn-settings", "tonight-panel": "btn-tonight", "kin-panel": "btn-kin-companion", "planner-panel": "btn-planner" };
/** Is Panel Open @param {*} node @returns {*} */
function isPanelOpen(node) { return Boolean(node && node.classList.contains("is-open")); }
/** Set Panel Open @param {*} node @param {*} open @returns {*} */
function setPanelOpen(node, open) {
 if (!node) return;
 const isPassive = node.id === "toast" || node.id === "nav-telemetry";
 if (!open && !isPassive && document.activeElement && node.contains(document.activeElement)) document.activeElement.blur();
 node.classList.toggle("is-open", Boolean(open)); node.setAttribute("aria-hidden", open ? "false" : "true");
 if (!isPassive) node.inert = !open;
 const trigId = PANEL_TRIGGER_MAP[node.id]; if (trigId && $(trigId)) $(trigId).setAttribute("aria-expanded", open ? "true" : "false");
}
/** Show Toast @param {*} msg @returns {*} */
function showToast(msg) {
 const node = $("toast"); node.textContent = msg; setPanelOpen(node, true);
 clearTimeout(toastTimer); toastTimer = setTimeout(() => setPanelOpen(node, false), 3200);
}
/** Show Nav Telemetry @returns {*} */
function showNavTelemetry() {
 const node = $("nav-telemetry"); if (!node) return;
 const az = ((state.camera.az % 360) + 360) % 360, alt = state.camera.alt;
 node.textContent = `${t("ui.az_short")} ${formatLocaleNumber(az, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}° (${localizeCardinal(compassFromAz(az))}) • ${t("ui.alt_short")} ${alt >= 0 ? "+" : ""}${formatLocaleNumber(alt, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}° • ${t("ui.fov_short")} ${formatLocaleNumber(state.camera.fov, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}°`;
 setPanelOpen(node, true); clearTimeout(telemetryTimer); telemetryTimer = setTimeout(() => setPanelOpen(node, false), 1800);
}
/** Fov To Slider @param {*} fov @returns {*} */
function fovToSlider(fov) { return Math.round((Math.log(Math.max(5, Math.min(115, fov)) / 115) / Math.log(5 / 115)) * 100); }
/** Slider To Fov @param {*} val @returns {*} */
function sliderToFov(val) { return 115 * Math.pow(5 / 115, Math.max(0, Math.min(100, Number(val))) / 100); }
/** Sync Zoom Slider */
function syncZoomSlider() { const sl = $("zoom-slider"); if (sl && document.activeElement !== sl) sl.value = String(fovToSlider(state.camera.fov)); }
/** Set Camera Fov @param {*} nextFov @param {object} opts2 */
function setCameraFov(nextFov, { showHud = true } = {}) { state.camera.fov = Math.max(5, Math.min(115, nextFov)); syncZoomSlider(); if (showHud) showNavTelemetry(); }
let marqueeRafPending = false;
/** Refresh Marquees */
function refreshMarquees() {
 if (marqueeRafPending) return; marqueeRafPending = true;
 requestAnimationFrame(() => {
  marqueeRafPending = false;
  const measurements = [];
  for (const wrap of document.querySelectorAll(".marquee-wrap")) {
   const inner = wrap.querySelector(".marquee-inner");
   if (inner) measurements.push({ wrap, overflow: inner.scrollWidth - wrap.clientWidth, width: wrap.clientWidth });
  }
  for (const { wrap, overflow, width } of measurements) {
   const prev = Number(wrap.dataset.mOv || 0);
   if (overflow > 3 && width > 0) {
    if (Math.abs(overflow - prev) > 1 || !wrap.classList.contains("is-overflowing")) {
     wrap.dataset.mOv = String(overflow); wrap.style.setProperty("--marquee-dist", `${(isRtl() ? 1 : -1) * overflow}px`);
     wrap.style.setProperty("--marquee-dur", `${Math.max(5.5, 3.2 + overflow / 34).toFixed(2)}s`); wrap.classList.add("is-overflowing");
    }
   } else if (wrap.classList.contains("is-overflowing") || prev !== 0) {
    wrap.dataset.mOv = "0"; wrap.classList.remove("is-overflowing"); wrap.style.removeProperty("--marquee-dist"); wrap.style.removeProperty("--marquee-dur");
   }
  }
 });
}
/** Close Popovers @param {*} exceptId @returns {*} */
function closePopovers(exceptId = null) { for (const id of ["time-machine", "location-popover"]) if (id !== exceptId) setPanelOpen($(id), false); }
/** Close All Drawers @param {*} exceptId @returns {*} */
function closeAllDrawers(exceptId = null) { for (const id of ["search-panel", "config-panel", "tonight-panel"]) if (id !== exceptId) setPanelOpen($(id), false); }
function closeFloatingSheets(exceptId = null) {
 for (const id of ["help-window", "info-sheet", "planner-panel", "kin-panel"]) {
  if (id === exceptId) continue;
  const el = $(id);
  if (!el || !isPanelOpen(el)) continue;
  if (id === "help-window") helpWindow?.close?.();
  else if (id === "planner-panel") visibilityPlanner?.close?.();
  else if (id === "kin-panel") kinCompanion?.close?.();
  else setPanelOpen(el, false);
 }
}
/** Open Config Panel @param {*} tab @returns {*} */
function openConfigPanel(tab = "settings") {
 state.configTab = tab === "location" ? "location" : "settings"; closePopovers(); closeAllDrawers("config-panel"); if (window.innerWidth < 600) closeFloatingSheets();
 if ((window.innerWidth || 390) < 860 && isPanelOpen($("info-sheet"))) setPanelOpen($("info-sheet"), false);
 const isLoc = state.configTab === "location";
 $("tab-cfg-settings").classList.toggle("active", !isLoc); $("tab-cfg-location").classList.toggle("active", isLoc);
 $("cfg-settings-body").classList.toggle("hidden", isLoc); $("cfg-location-body").classList.toggle("hidden", !isLoc);
 $("config-panel-title").textContent = isLoc ? t("cfg.tab_location") : t("cfg.title");
 if (state.packStatus?.installed && !citiesPackLoaded) ensureCitiesLoaded();
 if (isLoc) { ensureCitiesLoaded(); renderCityResults($("city-search-input").value); renderPresets(); }
 syncUiControls(); setPanelOpen($("config-panel"), true); refreshMarquees();
}
/** Current Light Settings Snapshot @returns {*} */
function currentLightSettingsSnapshot() { return { bortle: state.bortle, lightPollution: Boolean(state.toggles.lightPollution), daylight: Boolean(state.toggles.daylight), weather: Boolean(state.toggles.weather), manualMagLimit: state.manualMagLimit }; }
/** Apply Light Settings @param {*} ls @returns {*} */
function applyLightSettings(ls) {
 if (!ls || typeof ls !== "object") return;
 if (Number.isFinite(ls.bortle)) state.bortle = Math.max(1, Math.min(9, ls.bortle));
 if (typeof ls.lightPollution === "boolean") state.toggles.lightPollution = ls.lightPollution;
 if (typeof ls.daylight === "boolean") state.toggles.daylight = ls.daylight;
 if (typeof ls.weather === "boolean") state.toggles.weather = ls.weather;
 if (ls.manualMagLimit !== undefined) state.manualMagLimit = ls.manualMagLimit;
}
/** Format Light Summary @param {*} ls @param {*} fallbackBortle @returns {*} */
function formatLightSummary(ls, fallbackBortle = 4) { return `B${ls?.bortle ?? fallbackBortle} • ${ls?.lightPollution === false ? t("loc.lp_off") : t("loc.lp_on")} • ${ls?.daylight === false ? t("loc.day_off") : t("loc.day_on")} • ${ls?.weather === false ? t("loc.wx_off") : t("loc.wx_on")} • ${ls?.manualMagLimit != null && ls.manualMagLimit < 14 ? `${t("info.mag")} ≤${Number(ls.manualMagLimit).toFixed(1)}` : t("loc.mag_auto_short")}`; }
/** Load Core Catalogs Sync @returns {*} */
function loadCoreCatalogsSync() {
 catalogs.stars = parseStarsTsv(STARS_CORE_TSV, "core"); catalogs.dsos = parseDsoTsv(DSO_CORE_TSV, "core");
 catalogs.constellations = CONSTELLATIONS.map((c) => ({ ...c, lore: c.lore || `${c.en || c.name} (${c.name}) — one of the 88 official IAU constellations.`, kind: "constellation", type: "IAU Constellation", credit: PACK_CONFIG.credits.constellations }));
 catalogs.cities = CITIES_CORE; catalogs.trivia = TRIVIA;
 coreCache.stars = [...catalogs.stars]; coreCache.dsos = [...catalogs.dsos]; coreCache.cities = [...catalogs.cities];
 snapshot.dsos = catalogs.dsos; snapshot.constellations = catalogs.constellations; updateCitiesHeading();
}
/** Update Cities Heading @returns {*} */
function updateCitiesHeading() { const h = $("loc-search-heading"); if (h) h.textContent = t("cfg.cities_heading", { count: formatLocaleNumber(catalogs.cities.length) }); }
/** Return the localized user-facing display name for any sky object, constellation, or event. */
function localizedDisplayName(obj) {
 if (!obj) return "";
 if (obj.kind === "constellation") return localizeConstellationName(obj);
 if (obj.kind === "event") return localizeEventText(obj.name || "");
 const loc = localizeObjectName(obj);
 return loc || objectDisplayName(obj);
}
/** Deduplicate aliases against the localized display name while keeping the canonical English name when distinct. */
function filterDisplayAliases(obj, rawAliases, dispName) {
 const dispNorm = normalizeSearchText(dispName), seen = new Set(dispNorm ? [dispNorm] : []), out = [];
 const canon = obj?.name ? String(obj.name).trim() : "";
 if (canon && !seen.has(normalizeSearchText(canon))) { seen.add(normalizeSearchText(canon)); out.push(canon); }
 for (const a of rawAliases || []) {
  const n = normalizeSearchText(a);
  if (n && !seen.has(n)) { seen.add(n); out.push(a); }
 }
 return out;
}
/** Lookup Trivia For Object @param {*} obj @returns {*} */
function lookupTriviaForObject(obj) {
 if (!obj) return null;
 const name = objectDisplayName(obj), idSpaced = typeof obj.id === "string" ? obj.id.replace(/^(NGC|IC)0*(\d)/i, "$1 $2") : "", hipKey = obj.hip ? `HIP ${obj.hip}` : null;
 const base = catalogs.trivia[name] || (obj.messier ? catalogs.trivia[obj.messier] : null) || (obj.id ? catalogs.trivia[obj.id] : null) || (idSpaced ? catalogs.trivia[idSpaced] : null) || (obj.name ? catalogs.trivia[obj.name] : null) || (obj.bf ? catalogs.trivia[obj.bf] : null) || (hipKey ? catalogs.trivia[hipKey] : null) || null;
 const locText = localizeTrivia([name, obj.messier, obj.id, idSpaced, obj.name, obj.bf, hipKey, obj.kind === "constellation" ? obj.id : null]);
 if (locText) return { ...(base || {}), t: locText };
 return base;
}
let citiesPackLoaded = false, citiesLoadPromise = null, lastResolvedPack = null;
/** Build Manifest Files Hash @param {*} manifest @returns {*} */
function buildManifestFilesHash(manifest) { const f = manifest?.files || {}; return Object.keys(f).sort().map((k) => `${k}:${f[k].rawBytes}:${f[k].rawSha256}`).join("|"); }
/** Matches Verified Stamp @param {*} stamp @param {*} resolved @param {*} manifest @returns {*} */
function matchesVerifiedStamp(stamp, resolved, manifest) { return Boolean(stamp && resolved && manifest && stamp.manifestSource === resolved.manifestSource && stamp.baseUrl === resolved.baseUrl && stamp.version === (manifest.version || PACK_CONFIG.version) && stamp.filesSpecHash === buildManifestFilesHash(manifest)); }
/** Write Verified Stamp @param {*} resolved @param {*} manifest @returns {Promise<*>} */
async function writeVerifiedStamp(resolved, manifest) {
 if (!isEmbeddedInKindroid() || !resolved || !manifest) return;
 await writeKinFile("packs/verified_stamp.json", { version: manifest.version || PACK_CONFIG.version, manifestSource: resolved.manifestSource, baseUrl: resolved.baseUrl, filesSpecHash: buildManifestFilesHash(manifest), verifiedAtMs: Date.now() }).catch(() => {});
}
/** Apply Verified Pack Texts @param {*} validTexts @param {object} opts2 @returns {*} */
function applyVerifiedPackTexts(validTexts, { preserveCities = false } = {}) {
 catalogs.stars = [...coreCache.stars]; catalogs.dsos = [...coreCache.dsos];
 if (!preserveCities) { catalogs.cities = [...coreCache.cities]; citiesPackLoaded = false; }
 catalogs.trivia = { ...TRIVIA };
 if (validTexts.amateur_stars) catalogs.stars = catalogs.stars.concat(parseStarsTsv(validTexts.amateur_stars, "amateur"));
 if (validTexts.amateur_dso) catalogs.dsos = catalogs.dsos.concat(parseDsoTsv(validTexts.amateur_dso, "amateur"));
 if (validTexts.cities) { const parsedCities = parseCitiesTsv(validTexts.cities); if (parsedCities.length > 0) { catalogs.cities = parsedCities; citiesPackLoaded = true; } }
 if (validTexts.trivia) catalogs.trivia = { ...TRIVIA, ...parseTriviaTsv(validTexts.trivia) };
 updateCitiesHeading(); backfillLocationTimezones(); snapshot.dsos = catalogs.dsos;
 if (renderer) renderer.uploadStars(catalogs.stars);
 if (state.selectedObject && isPanelOpen($("info-sheet"))) updateInfoSheet();
}
/** Ensure Cities Loaded @returns {Promise<*>} */
async function ensureCitiesLoaded() {
	if (isStandalone || !isEmbeddedInKindroid() || citiesPackLoaded) return catalogs.cities;
 if (citiesLoadPromise) return citiesLoadPromise;
 citiesLoadPromise = (async () => {
  try {
   const resolved = lastResolvedPack || (await resolveScreenManifest()), spec = resolved?.manifest?.files?.cities || PACK_CONFIG.files.cities;
   if (!spec) return catalogs.cities;
   const rd = await readPackTextBrowser(spec.targetPath);
   if (rd.status === "ok" && (await verifyTextIntegrityBrowser(rd.text, spec))) {
    const parsed = parseCitiesTsv(rd.text);
    if (parsed.length > 0) {
     catalogs.cities = parsed; citiesPackLoaded = true; updateCitiesHeading(); backfillLocationTimezones(); syncUiControls();
     if (isPanelOpen($("location-popover"))) renderLocationPopover();
     if (isPanelOpen($("config-panel")) && state.configTab === "location") renderCityResults($("city-search-input").value);
    }
   }
  } catch {} finally { citiesLoadPromise = null; }
  return catalogs.cities;
 })();
 return citiesLoadPromise;
}
/** Verify Text Integrity Browser @param {*} text @param {*} spec @returns {Promise<*>} */
async function verifyTextIntegrityBrowser(text, spec) {
 if (typeof text !== "string" || !spec || !spec.rawBytes || !spec.rawSha256) return false;
 const bytes = new TextEncoder().encode(text);
 if (bytes.byteLength !== spec.rawBytes || typeof crypto === "undefined" || !crypto.subtle) return false;
 try { const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join(""); return hex === String(spec.rawSha256).toLowerCase(); } catch { return false; }
}
/** Read Kin Text With Retry @param {*} path @param {*} timeoutMs @returns {Promise<*>} */
async function readKinTextWithRetry(path, timeoutMs = 25000) { let res = await readKinText(path, timeoutMs); if (!res.ok) res = await readKinText(path, timeoutMs); return res; }
/** Is Valid Screen Pack Parts @param {*} targetPath @param {*} parts @returns {*} */
function isValidScreenPackParts(targetPath, parts) {
 if (!Array.isArray(parts) || !parts.length || parts.length > 32) return false;
 const prefix = `${targetPath}.part`; return parts.every((p) => typeof p === "string" && p.startsWith(prefix) && /^\d+$/.test(p.slice(prefix.length)));
}
/** Read Pack Text Browser @param {*} targetPath @returns {Promise<*>} */
async function readPackTextBrowser(targetPath) {
 const metaRes = await readKinTextWithRetry(`${targetPath}.chunks.json`, 6000);
 if (!metaRes.ok) return { status: "error", timeout: metaRes.timeout };
 if (!metaRes.missing && metaRes.body) {
  try {
   const meta = JSON.parse(metaRes.body);
   if (meta?.chunked === true && isValidScreenPackParts(targetPath, meta.parts)) {
    const chunks = [];
    for (const partPath of meta.parts) {
     const partRes = await readKinTextWithRetry(partPath, 25000);
     if (!partRes.ok) return { status: "error", timeout: partRes.timeout };
     if (partRes.missing) return { status: "missing" };
     chunks.push(partRes.body);
    }
    return { status: "ok", text: chunks.join("") };
   }
  } catch { return { status: "missing" }; }
 }
 const singleRes = await readKinTextWithRetry(targetPath, 25000);
 if (!singleRes.ok) return { status: "error", timeout: singleRes.timeout };
 return singleRes.missing ? { status: "missing" } : { status: "ok", text: singleRes.body };
}
/** Resolve Screen Manifest @returns {Promise<*>} */
async function resolveScreenManifest() {
 const useCustom = Boolean(state.packSource?.useCustomBaseUrl), customUrl = String(state.packSource?.customBaseUrl || "").trim().replace(/\/+$/, "");
 if (useCustom && customUrl && isAllowedCustomPackUrl(customUrl)) {
  const cached = await readKinFile("packs/custom_manifest.json");
  return cached && cached.baseUrl === customUrl && cached.manifest?.files
   ? { manifestSource: "remote", baseUrl: customUrl, manifest: cached.manifest, needsRemoteFetch: false }
   : { manifestSource: "remote", baseUrl: customUrl, manifest: null, needsRemoteFetch: true };
 }
 return { manifestSource: "local", baseUrl: PACK_CONFIG.baseUrl, manifest: { version: PACK_CONFIG.version, bundle: PACK_CONFIG.bundle, files: PACK_CONFIG.files }, needsRemoteFetch: false };
}
/** Read And Verify All Sequentially @param {*} manifest @param {object} opts2 @returns {Promise<*>} */
async function readAndVerifyAllSequentially(manifest, { keys = null, skipSha = false } = {}) {
 const validTexts = {}, invalidKeys = [], readErrors = [];
 for (const [key, spec] of Object.entries(manifest?.files || PACK_CONFIG.files)) {
  if (keys && !keys.includes(key)) continue;
  const res = await readPackTextBrowser(spec.targetPath);
  if (res.status === "error") { readErrors.push(key); continue; }
  if (res.status === "missing") { invalidKeys.push(key); continue; }
  const ok = skipSha && spec.rawBytes ? new TextEncoder().encode(res.text).byteLength === spec.rawBytes : await verifyTextIntegrityBrowser(res.text, spec);
  if (ok) validTexts[key] = res.text; else invalidKeys.push(key);
 }
 return { validTexts, invalidKeys, readErrors };
}
/** Keep pack & language action buttons synchronized with active in-flight guards and phase labels. */
function syncPackActionButtons() {
 const dlPack = $("btn-download-pack"), rmPack = $("btn-remove-pack");
 const packBusy = Boolean(packSyncInFlight || packOpState);
 if (dlPack) {
  dlPack.disabled = packBusy;
  dlPack.textContent = packOpState === "verifying" ? t("cfg.packs_verifying_btn")
   : packOpState === "downloading" ? t("cfg.packs_downloading_btn")
   : t("cfg.packs_verify_btn");
 }
 if (rmPack) {
  rmPack.disabled = packBusy;
  rmPack.textContent = packOpState === "deleting" ? t("cfg.packs_deleting_btn") : t("cfg.pack_delete_btn");
 }
 const langSel = $("lang-select"), dlLangs = $("btn-download-all-langs"), clrLangs = $("btn-clear-langs");
 const langBusy = Boolean(langSyncInFlight || langOpState);
 if (langSel) langSel.disabled = langBusy;
 if (dlLangs) {
  dlLangs.disabled = langBusy;
  dlLangs.textContent = langOpState?.kind === "downloading_all"
   ? (langOpState.total > 0 ? t("cfg.lang_downloading_prog_btn", { done: langOpState.done, total: langOpState.total }) : t("cfg.lang_downloading_btn"))
   : t("cfg.lang_download_all");
 }
 if (clrLangs) {
  clrLangs.disabled = langBusy;
  clrLangs.textContent = langOpState?.kind === "removing" ? t("cfg.lang_removing_btn") : t("cfg.lang_clear_cache");
 }
 const evBtn = $("btn-refresh-events");
 if (evBtn) {
  evBtn.disabled = Boolean(eventsRefreshInFlight);
  evBtn.textContent = eventsRefreshInFlight ? t("cfg.events_updating_btn") : t("cfg.events_update_now");
 }
}
/** Verify And Sync Pack Files @param {object} opts @returns {Promise<*>} */
async function verifyAndSyncPackFiles({ autoDownload = false, refreshRemoteManifest = false, silent = false } = {}) {
 if (isStandalone) {
	if (packSyncInFlight) return;
	packSyncInFlight = true;
	try {
	 setStatusStrip(t("status.loading_catalogs"));
	 const packResult = await loadStandalonePacks((statusMessage) => setStatusStrip(statusMessage));
	 if (packResult?.validTexts) {
		applyVerifiedPackTexts(packResult.validTexts);
		state.packStatus = {
		 installed: true,
		 version: packResult.version || PACK_CONFIG.version,
		 manifestSource: packResult.modeLabel || getRuntimeMode()
		};
		syncUiControls();
		renderCityResults($("city-search-input")?.value || "");
	 }
	} catch (err) {
	 if ($("pack-status-text")) $("pack-status-text").textContent = t("status.catalog_load_issue", { err: err.message });
	 if (!silent) showToast(t("status.catalog_load_issue", { err: err.message }));
	} finally {
	 setStatusStrip("");
	 packSyncInFlight = false;
	}
	return;
 }
 if (!isEmbeddedInKindroid() || packSyncInFlight) return;
 if (packOpState) return;
 packSyncInFlight = true;
 packOpState = "verifying";
 syncPackActionButtons();
 if (!silent) showToast(t("cfg.packs_syncing_toast"));
 try {
	let resolved = await resolveScreenManifest();
	lastResolvedPack = resolved;
	let activeManifest = resolved.manifest;
	let validTexts = {};
	let invalidKeys = [];
	let readErrors = [];
	if (!resolved.needsRemoteFetch && !refreshRemoteManifest && activeManifest) {
	 const stampRes = silent ? await readKinJson("packs/verified_stamp.json", 3500) : null;
	 const stampMatched = Boolean(silent && stampRes?.ok && matchesVerifiedStamp(stampRes.data, resolved, activeManifest));
	 const bootKeys = silent ? Object.keys(activeManifest.files || {}).filter((k) => k !== "cities") : null;
	 const scan = await readAndVerifyAllSequentially(activeManifest, { keys: bootKeys, skipSha: stampMatched });
	 validTexts = scan.validTexts;
	 invalidKeys = scan.invalidKeys;
	 readErrors = scan.readErrors;
	 applyVerifiedPackTexts(validTexts, { preserveCities: Boolean(bootKeys) });
	 if (readErrors.length > 0 && invalidKeys.length === 0) {
		const warnMsg = t("pack.read_failed_hint", { keys: readErrors.join(", ") });
		$("pack-status-text").textContent = warnMsg;
		setStatusStrip("");
		if (!silent) showToast(warnMsg);
		return;
	 }
	 if (invalidKeys.length === 0) {
		if (!stampMatched && !bootKeys) await writeVerifiedStamp(resolved, activeManifest);
		state.packStatus = {
		 installed: true,
		 version: activeManifest.version || PACK_CONFIG.version,
		 manifestSource: resolved.manifestSource
		};
		syncUiControls();
		renderCityResults($("city-search-input").value);
		if (!citiesPackLoaded) ensureCitiesLoaded();
		if (!silent) showToast(t("pack.verified_manifest", { source: resolved.manifestSource }));
		return;
	 }
	}
	if (!autoDownload) {
	 state.packStatus = { installed: false, missing: invalidKeys };
	 syncUiControls();
	 return;
	}
	packOpState = "downloading";
	syncPackActionButtons();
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
	 ? t("status.syncing_custom")
	 : invalidKeys.length > 0 && activeManifest && invalidKeys.length < Object.keys(activeManifest.files).length
		? t("status.repairing_files", { count: invalidKeys.length })
		: t("status.checking_bundle");
	setStatusStrip(statusMsg);
	$("pack-status-text").textContent = statusMsg;
	const res = await submitMailboxJob(jobType, jobPayload, (prog) => {
	 setStatusStrip(prog.detail);
	 $("pack-status-text").textContent = prog.detail;
	});
	resolved = await resolveScreenManifest();
	lastResolvedPack = resolved;
	activeManifest = resolved.manifest || { version: PACK_CONFIG.version, files: PACK_CONFIG.files };
	const refreshed = await readAndVerifyAllSequentially(activeManifest);
	applyVerifiedPackTexts(refreshed.validTexts);
	const allValid = refreshed.invalidKeys.length === 0 && refreshed.readErrors.length === 0;
	if (allValid) await writeVerifiedStamp(resolved, activeManifest);
	state.packStatus = allValid
	 ? { ...res, installed: true, manifestSource: resolved.manifestSource }
	 : { installed: false };
	syncUiControls();
	renderCityResults($("city-search-input").value);
	setStatusStrip("");
	if (!silent) {
	 showToast(
		allValid
		 ? t("pack.verified_manifest", { source: resolved.manifestSource })
		 : t("pack.partial_issues")
	 );
	}
 } catch (err) {
	setStatusStrip("");
	$("pack-status-text").textContent = t("status.pack_sync_failed", { err: err.message });
	if (!silent) showToast(err.message);
 } finally {
	packSyncInFlight = false;
	packOpState = null;
	syncPackActionButtons();
 }
}
const storageGuard = { settingsReadFailed: false, logReadFailed: false };
/** Apply Loaded Settings Doc @param {*} savedSettings */
function applyLoadedSettingsDoc(savedSettings) {
 if (!savedSettings || typeof savedSettings !== "object") return;
 const isLoc = (l) => l && typeof l === "object" && Number.isFinite(l.lat) && Number.isFinite(l.lon);
 if (isLoc(savedSettings.location)) state.location = { ...savedSettings.location, lat: Math.max(-90, Math.min(90, savedSettings.location.lat)), lon: Math.max(-180, Math.min(180, savedSettings.location.lon)) };
 if (isLoc(savedSettings.defaultLocation)) state.defaultLocation = { ...savedSettings.defaultLocation, lat: Math.max(-90, Math.min(90, savedSettings.defaultLocation.lat)), lon: Math.max(-180, Math.min(180, savedSettings.defaultLocation.lon)) };
 if (["user", "utc", "location", "custom"].includes(savedSettings.timezoneMode)) state.timezoneMode = savedSettings.timezoneMode;
 if (typeof savedSettings.language === "string" && savedSettings.language.trim()) state.language = savedSettings.language.trim();
 if (savedSettings.constellationNames === "latin" || savedSettings.constellationNames === "local") { state.constellationNames = savedSettings.constellationNames; setConstellationNameMode(state.constellationNames); }
 if (["naked_eye", "amateur", "long_exposure"].includes(savedSettings.equipmentMode)) state.equipmentMode = savedSettings.equipmentMode;
 if (typeof savedSettings.alwaysOpenDefaultLocation === "boolean") state.alwaysOpenDefaultLocation = savedSettings.alwaysOpenDefaultLocation;
 if (Number.isFinite(savedSettings.eventsMaxAgeDays)) state.eventsMaxAgeDays = Math.max(1, Math.min(90, Math.round(savedSettings.eventsMaxAgeDays)));
 if (typeof savedSettings.eventsAutoRefresh === "boolean") state.eventsAutoRefresh = savedSettings.eventsAutoRefresh;
 if (Number.isFinite(savedSettings.customTzOffsetMin)) state.customTzOffsetMin = Math.max(-720, Math.min(840, Math.round(savedSettings.customTzOffsetMin)));
 if (Number.isFinite(savedSettings.bortle)) state.bortle = Math.max(1, Math.min(9, Math.round(savedSettings.bortle)));
 if (Number.isFinite(savedSettings.fovReticleDeg)) state.fovReticleDeg = Math.max(0, Math.min(20, savedSettings.fovReticleDeg));
 if (Number.isFinite(savedSettings.maxPinnedObjects)) state.maxPinnedObjects = Math.max(1, Math.min(50, Math.round(savedSettings.maxPinnedObjects)));
 if (Array.isArray(savedSettings.presets)) state.presets = savedSettings.presets.filter(isLoc).slice(0, MAX_PRESETS).map((p) => ({ ...p, name: String(p.name || "").slice(0, 60) }));
 if (Array.isArray(savedSettings.recentLocations)) state.recentLocations = savedSettings.recentLocations.filter(isLoc).slice(0, 5);
 if (savedSettings.manualMagLimit === null || (Number.isFinite(savedSettings.manualMagLimit) && savedSettings.manualMagLimit >= 1 && savedSettings.manualMagLimit <= 14)) {
	state.manualMagLimit = savedSettings.manualMagLimit;
 }
 if (savedSettings.toggles && typeof savedSettings.toggles === "object" && !Array.isArray(savedSettings.toggles)) {
	for (const k of Object.keys(state.toggles)) {
	 if (typeof savedSettings.toggles[k] === "boolean") state.toggles[k] = savedSettings.toggles[k];
	}
 }
 if (savedSettings.camera && typeof savedSettings.camera === "object") {
	if (Number.isFinite(savedSettings.camera.az)) state.camera.az = ((savedSettings.camera.az % 360) + 360) % 360;
	if (Number.isFinite(savedSettings.camera.alt)) state.camera.alt = Math.max(-85, Math.min(89, savedSettings.camera.alt));
	if (Number.isFinite(savedSettings.camera.fov)) state.camera.fov = Math.max(5, Math.min(120, savedSettings.camera.fov));
 }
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
 if (savedSettings.previewIso) {
	const d = new Date(savedSettings.previewIso);
	if (!Number.isNaN(d.getTime())) {
	 state.timeLive = false;
	 state.fixedTimeMs = d.getTime();
	 state.sliderBaseMs = d.getTime();
	 state.playbackSpeed = 0;
	 snapshot.date = d;
	}
 }
 // Apply Default Location & its saved light profile on boot if configured
 if (state.alwaysOpenDefaultLocation && state.defaultLocation) {
	state.location = {
	 name: state.defaultLocation.name,
	 lat: state.defaultLocation.lat,
	 lon: state.defaultLocation.lon,
	 tz: state.defaultLocation.tz || null
	};
	if (state.defaultLocation.lightSettings) {
	 applyLightSettings(state.defaultLocation.lightSettings);
	} else if (Number.isFinite(state.defaultLocation.bortle)) {
	 state.bortle = state.defaultLocation.bortle;
	}
 }
}
/** Apply Loaded Log Doc @param {*} savedLog */
function applyLoadedLogDoc(savedLog) {
 if (!savedLog || typeof savedLog !== "object") return;
 state.log = {
	favorites: Array.isArray(savedLog.favorites) ? savedLog.favorites.slice(0, MAX_FAVORITES_LOG) : [],
	observed: Array.isArray(savedLog.observed) ? savedLog.observed.slice(0, MAX_OBSERVED_LOG) : []
 };
 state.pinnedObjects = Array.isArray(savedLog.pinned) ? savedLog.pinned : (Array.isArray(savedLog.pinnedObjects) ? savedLog.pinnedObjects : []);
}
/** Update Storage Guard Banner */
function updateStorageGuardBanner() {
 const failed = [];
 if (storageGuard.settingsReadFailed) failed.push(t("storage.item_settings"));
 if (storageGuard.logReadFailed) failed.push(t("storage.item_log"));
 if (failed.length) {
	const hint = storageGuard.lastReadHint ? ` ${storageGuard.lastReadHint}` : t("storage.check_conn_hint");
	setStatusStrip(t("storage.paused_banner", { items: failed.join(" & "), hint }));
 } else {
	setStatusStrip("");
 }
}
/** Retry any failed boot storage reads and re-enable persistence once reads succeed @returns {Promise<void>} */
async function retryFailedStateReads() {
 if (!isEmbeddedInKindroid() || (!storageGuard.settingsReadFailed && !storageGuard.logReadFailed)) return;
 if (storageGuard.settingsReadFailed) {
	const res = await readKinJson("state/settings.json", 8000);
	if (res.ok) {
	 storageGuard.settingsReadFailed = false;
	 if (!res.missing && res.data) applyLoadedSettingsDoc(res.data);
	} else {
	 storageGuard.lastReadHint = formatStorageReadHint(res);
	}
 }
 if (storageGuard.logReadFailed) {
	const res = await readKinJson("state/observing_log.json", 8000);
	if (res.ok) {
	 storageGuard.logReadFailed = false;
	 if (!res.missing && res.data) applyLoadedLogDoc(res.data);
	} else {
	 storageGuard.lastReadHint = formatStorageReadHint(res);
	}
 }
 updateStorageGuardBanner();
 syncUiControls();
 if (!storageGuard.settingsReadFailed && !storageGuard.logReadFailed) {
	showToast(t("toast.storage_restored"));
 } else {
	showToast(t("toast.storage_read_unavailable"));
 }
}
/** Load persisted state and cached feeds concurrently on boot via safe `readKinJson` reads; Guards against overwriting user settings or observing logs if a transient read failure occurs @returns {Promise<void>} */
async function loadSavedOrSampleState() {
 const [settingsRes, logRes, kinHl, packStatus, cachedWeather, cachedHist, cachedEvents] = await Promise.all([
	readKinJson("state/settings.json", 8000),
	readKinJson("state/observing_log.json", 8000),
	readKinFile("state/kin_highlight.json"),
	readKinFile("packs/status.json"),
	readKinFile("cache/weather.json"),
	readKinFile("cache/weather_history.json"),
	readKinFile("cache/events.json")
 ]);
 if (hasPersistentStorage()) {
	if (!settingsRes.ok) { if (isEmbeddedInKindroid()) { storageGuard.settingsReadFailed = true; storageGuard.lastReadHint = formatStorageReadHint(settingsRes); } }
	else if (!settingsRes.missing && settingsRes.data) applyLoadedSettingsDoc(settingsRes.data);
	if (!logRes.ok) { if (isEmbeddedInKindroid()) { storageGuard.logReadFailed = true; storageGuard.lastReadHint = formatStorageReadHint(logRes); } }
	else if (!logRes.missing && logRes.data) applyLoadedLogDoc(logRes.data);
	if (storageGuard.settingsReadFailed || storageGuard.logReadFailed) updateStorageGuardBanner();
 }
 if (kinHl && kinHl.name) {
	state.kinHighlight = kinHl;
 }
 if (cachedHist?.entries && typeof cachedHist.entries === "object") {
	state.weatherHistoryCache = cachedHist.entries;
 }
 if (cachedWeather && nearLoc(cachedWeather, state.location.lat, state.location.lon, 0.2)) {
	state.weatherPayload = cachedWeather;
	const effDate = state.timeLive ? snapshot.date : new Date(state.fixedTimeMs);
	selectWeatherForScreenDate(effDate);
 }
 if (cachedEvents) {
	state.dynamicEvents = cachedEvents;
 }
 if (packStatus && packStatus.installed) {
	state.packStatus = packStatus;
 }
}
let saveTimer = null;
let saveLogTimer = null;
/** Immediately persist current settings to `state/settings.json` unless boot read failed. */
function persistSettingsNow() {
 if (isEmbeddedInKindroid() && storageGuard.settingsReadFailed) return;
 clearTimeout(saveTimer); saveTimer = null;
 writeKinFile("state/settings.json", {
	 location: state.location,
	 defaultLocation: state.defaultLocation,
	 alwaysOpenDefaultLocation: state.alwaysOpenDefaultLocation,
	 eventsMaxAgeDays: state.eventsMaxAgeDays,
	 eventsAutoRefresh: Boolean(state.eventsAutoRefresh),
	 timezoneMode: state.timezoneMode,
	 customTzOffsetMin: state.customTzOffsetMin,
	 language: state.language || "auto",
	 constellationNames: state.constellationNames || "local",
	 maxPinnedObjects: state.maxPinnedObjects,
	 userTzOffsetMin: -new Date().getTimezoneOffset(),
	 presets: state.presets,
	 recentLocations: state.recentLocations,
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
}
/** Immediately persist `favorites`, `observed`, and `pinned` unless boot read failed. */
function persistObservingLogNow() {
 if (isEmbeddedInKindroid() && storageGuard.logReadFailed) return;
 clearTimeout(saveLogTimer); saveLogTimer = null;
 writeKinFile("state/observing_log.json", {
	 favorites: state.log.favorites,
	 observed: state.log.observed,
	 pinned: state.pinnedObjects
 });
}
/** Flush any pending debounced settings or observing log saves before unload/hide. */
function flushPendingSaves() {
 if (saveTimer) persistSettingsNow();
 if (saveLogTimer) persistObservingLogNow();
}
/** Debounce-persist user settings to `state/settings.json`, aborted when boot read failed @returns {void} */
function scheduleSaveSettings() {
 if (isEmbeddedInKindroid() && storageGuard.settingsReadFailed) {
	showToast(t("toast.settings_read_failed"));
	return;
 }
 clearTimeout(saveTimer);
 saveTimer = setTimeout(persistSettingsNow, 350);
}
/** Debounce-persist `favorites`, `observed` and `pinned` to `state/observing_log.json`, aborted when boot read failed @returns {void} */
function saveObservingLog() {
 if (isEmbeddedInKindroid() && storageGuard.logReadFailed) {
	showToast(t("toast.log_read_failed"));
	return;
 }
 clearTimeout(saveLogTimer);
 saveLogTimer = setTimeout(persistObservingLogNow, 450);
}
/** Pick Hourly Weather @param {*} hourly @param {*} targetMs @param {*} isHistorical @param {*} isForecast @returns {*} */
function pickHourlyWeather(hourly, targetMs, isHistorical, isForecast) {
 const slot = interpolateHourlySlot(hourly, targetMs);
 if (!slot) return null;
 return {
	cloudCoverPct: slot.cloudCoverPct,
	visibilityKm: Number((slot.visibilityM / 1000).toFixed(1)),
	humidityPct: slot.humidityPct,
	tempC: slot.tempC,
	isForecast,
	isHistorical,
	forecastTimeIso: slot.forecastTimeIso
 };
}
let histPendingKey = "";
const histFailedAt = new Map();
const applyWeatherPayload = () => { selectWeatherForScreenDate(snapshot.date); syncUiControls(); };
/** Schedule Historical Weather Fetch @param {*} targetDate */
function scheduleHistoricalWeatherFetch(targetDate) {
 const { lat, lon } = state.location, targetMs = targetDate.getTime(), maxArchiveMs = Date.now() - 4 * 86400000;
 const startMs = Math.max(HISTORY_MIN_MS, targetMs - 3 * 86400000), endMs = Math.min(maxArchiveMs, startMs + 6 * 86400000);
 const startDateStr = new Date(startMs).toISOString().slice(0, 10), endDateStr = new Date(endMs).toISOString().slice(0, 10);
 const key = `${lat.toFixed(2)}|${lon.toFixed(2)}|${startDateStr}|${endDateStr}`;
 if (histPendingKey === key || (histFailedAt.get(key) && Date.now() - histFailedAt.get(key) < 60000)) return;
 clearTimeout(histFetchTimer); histPendingKey = key;
 const seq = ++histFetchSeq, snapDate = new Date(targetMs);
 histFetchTimer = setTimeout(async () => {
	if (!state.toggles.weather || seq !== histFetchSeq) { if (histPendingKey === key) histPendingKey = ""; return; }
	try {
		if (isEmbeddedInKindroid()) {
			await submitMailboxJob("fetch_historical_weather", { lat, lon, targetIso: snapDate.toISOString() });
			if (seq !== histFetchSeq) return;
			const histStore = await readKinFile("cache/weather_history.json");
			if (histStore?.entries && typeof histStore.entries === "object") state.weatherHistoryCache = histStore.entries;
		} else {
			const res = await fetchWithTimeout(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&start_date=${startDateStr}&end_date=${endDateStr}&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,temperature_2m,precipitation&timezone=UTC`, 12000);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const json = await res.json();
			if (seq !== histFetchSeq) return;
			state.weatherHistoryCache[key] = { lat, lon, utcOffsetSeconds: json.utc_offset_seconds ?? null, hourly: json.hourly || null, fetchedAtMs: Date.now() };
			const keys = Object.keys(state.weatherHistoryCache);
			if (keys.length > 8) { keys.sort((a, b) => (state.weatherHistoryCache[a].fetchedAtMs || 0) - (state.weatherHistoryCache[b].fetchedAtMs || 0)); while (keys.length > 8) delete state.weatherHistoryCache[keys.shift()]; }
			writeKinFile("cache/weather_history.json", { version: 1, entries: state.weatherHistoryCache });
		}
		state.weatherHistStatus = ""; selectWeatherForScreenDate(snapshot.date); syncWeatherSummaryOnly();
	} catch (err) {
		histFailedAt.set(key, Date.now());
		if (histFailedAt.size > MAX_HIST_FAILED) histFailedAt.delete(histFailedAt.keys().next().value);
		if (seq !== histFetchSeq) return;
		state.weatherHistStatus = t("weather.archive_unavail", { err: err.message }); syncWeatherSummaryOnly();
	} finally { if (histPendingKey === key) histPendingKey = ""; }
 }, 450);
}
/** Select Weather For Screen Date @param {*} targetDate */
function selectWeatherForScreenDate(targetDate) {
 if (!state.toggles.weather) { state.weather = null; state.weatherHistStatus = ""; return; }
 const targetMs = targetDate.getTime(), deltaMs = targetMs - Date.now();
 if (targetMs < HISTORY_MIN_MS || deltaMs > 16 * 86400000) { state.weather = null; state.weatherHistStatus = t("weather.outside_range"); return; }
 const payload = state.weatherPayload;
 if (Math.abs(deltaMs) <= 90 * 60000) {
	if (!payload) { state.weather = null; return; }
	state.weatherHistStatus = "";
	state.weather = { cloudCoverPct: Number(payload.cloudCoverPct ?? 0), visibilityKm: Number(payload.visibilityKm ?? 24), humidityPct: Number(payload.humidityPct ?? 0), tempC: Number(payload.tempC ?? 0), isForecast: false, isHistorical: false };
	return;
 }
 // Recent past (-7 days) & future (+16 days) from forecast payload
 if (deltaMs >= -7 * 86400000) { state.weatherHistStatus = ""; state.weather = payload?.hourly ? pickHourlyWeather(payload.hourly, targetMs, deltaMs < 0, deltaMs > 0) : null; return; }
 // Deep historical (>7 days ago back to 1940) via ERA5 archive cache
 const dayIso = targetDate.toISOString().slice(0, 10), prefix = `${state.location.lat.toFixed(2)}|${state.location.lon.toFixed(2)}|`;
 let hitSlot = null;
 for (const [k, entry] of Object.entries(state.weatherHistoryCache)) {
	if (!k.startsWith(prefix)) continue;
	const [, , sDay, eDay] = k.split("|");
	if (dayIso >= sDay && dayIso <= eDay && (hitSlot = pickHourlyWeather(entry.hourly, targetMs, true, false))) break;
 }
 if (hitSlot) { state.weatherHistStatus = ""; state.weather = hitSlot; }
 else { state.weather = null; state.weatherHistStatus = t("weather.loading_era5", { date: dayIso }); scheduleHistoricalWeatherFetch(targetDate); }
}
/** Sync Weather Summary Only @returns {*} */
function syncWeatherSummaryOnly() {
 const el = $("weather-summary");
 if (!el) return;
 if (!state.toggles.weather) { el.textContent = t("weather.off"); return; }
 el.textContent = state.weather
	? t("weather.summary_line", { tag: state.weather.isHistorical ? t("weather.tag_era5") : state.weather.isForecast ? t("weather.tag_forecast") : "", clouds: state.weather.cloudCoverPct, vis: state.weather.visibilityKm, temp: state.weather.tempC })
	: state.weatherHistStatus || t("weather.fetching_16d");
}
/** Fetch With Timeout @param {*} url @param {*} ms @param {*} ctrl @returns {Promise<*>} */
async function fetchWithTimeout(url, ms = 12000, ctrl = null) {
 const ac = ctrl || new AbortController();
 const timer = setTimeout(() => ac.abort(), ms);
 try { return await fetch(url, { signal: ac.signal }); }
 finally { clearTimeout(timer); }
}
let weatherRefreshSeq = 0, weatherAbortCtrl = null;
/** Refresh Weather Direct @returns {Promise<*>} */
async function refreshWeatherDirect() {
 if (!state.toggles.weather) { weatherRefreshSeq++; if (weatherAbortCtrl) { weatherAbortCtrl.abort(); weatherAbortCtrl = null; } state.weather = null; syncWeatherSummaryOnly(); return; }
 const seq = ++weatherRefreshSeq;
 if (weatherAbortCtrl) { weatherAbortCtrl.abort(); weatherAbortCtrl = null; }
 const ctrl = new AbortController();
 weatherAbortCtrl = ctrl;
 try {
	const { lat, lon } = state.location;
	if (isEmbeddedInKindroid()) {
		await submitMailboxJob("refresh_weather", { lat, lon });
		if (seq !== weatherRefreshSeq || !state.toggles.weather || !nearLoc(state.location, lat, lon, 0.05)) return;
		const cached = await readKinFile("cache/weather.json");
		if (seq !== weatherRefreshSeq || !state.toggles.weather || !nearLoc(state.location, lat, lon, 0.05)) return;
		if (cached && nearLoc(cached, lat, lon, 0.2)) {
			if (isReliableIanaTz(cached.timezone) && !isReliableIanaTz(state.location?.tz)) applyResolvedTz(lat, lon, cached.timezone);
			state.weatherPayload = cached; applyWeatherPayload();
		}
		return;
	}
	const res = await fetchWithTimeout(`https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation&forecast_days=16&past_days=7&timezone=auto&timeformat=unixtime`, 12000, ctrl);
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const json = await res.json(), cur = json.current || {}, resolvedTz = isReliableIanaTz(json.timezone) ? json.timezone.trim() : null;
	if (seq !== weatherRefreshSeq || !state.toggles.weather || !nearLoc(state.location, lat, lon, 0.05)) return;
	if (resolvedTz && !isReliableIanaTz(state.location?.tz)) applyResolvedTz(lat, lon, resolvedTz);
	state.weatherPayload = { lat, lon, timezone: resolvedTz, utcOffsetSeconds: json.utc_offset_seconds ?? null, cloudCoverPct: Number(cur.cloud_cover ?? 0), visibilityKm: Number(((cur.visibility ?? 24000) / 1000).toFixed(1)), humidityPct: Number(cur.relative_humidity_2m ?? 0), tempC: Number(cur.temperature_2m ?? 0), hourly: json.hourly || null, fetchedAtMs: Date.now() };
	writeKinFile("cache/weather.json", state.weatherPayload); applyWeatherPayload();
 } catch (err) { if (seq === weatherRefreshSeq && err?.name !== "AbortError") showToast(t("toast.weather_unavailable", { err: err.message })); }
 finally { if (weatherAbortCtrl === ctrl) weatherAbortCtrl = null; }
}
/** Get Unified Events @param {*} refDate @returns {*} */
function getUnifiedEvents(refDate = snapshot.date) {
 const key = `${refDate.toISOString().slice(0, 10)}|${state.location.lat.toFixed(1)}|${state.location.lon.toFixed(1)}|${state.dynamicEvents?.updatedAtIso || ""}`;
 if (key !== unifiedEventsKey) {
	unifiedEventsKey = key;
	unifiedEventsCache = buildUnifiedEvents(refDate, {
	 lat: state.location.lat,
	 lon: state.location.lon,
	 dynamicEvents: state.dynamicEvents,
	 days: 180
	});
	catalogs.comets = unifiedEventsCache.filter((ev) => ev.eventType === "comet" && ev.orbit);
 }
 return unifiedEventsCache;
}
/** Clamp Floating Panel @param {*} el */
function clampFloatingPanel(el) {
 if (!el || !isPanelOpen(el)) return;
 const vw = window.innerWidth || 390;
 const vh = window.innerHeight || 640;
 const maxW = Math.max(260, vw - 16);
 const maxH = Math.max(220, vh - 16);
 const rect = el.getBoundingClientRect();
 const w = Math.max(260, Math.min(maxW, rect.width || 370));
 const h = Math.max(220, Math.min(maxH, rect.height || 430));
 if (el.dataset.moved === "1" || (el.style.width && el.style.width !== "auto")) {
	el.style.width = `${Math.round(w)}px`;
	el.style.height = `${Math.round(h)}px`;
 }
 if (el.style.left && el.style.left !== "auto" && el.dataset.moved === "1") {
	const curL = parseFloat(el.style.left) || 8;
	const curT = parseFloat(el.style.top) || 8;
	el.style.left = `${Math.round(Math.max(8, Math.min(vw - w - 8, curL)))}px`;
	el.style.top = `${Math.round(Math.max(8, Math.min(vh - h - 8, curT)))}px`;
 }
}
/** Clamp Info Sheet To Viewport */
function clampInfoSheetToViewport() {
 clampFloatingPanel($("info-sheet"));
 clampFloatingPanel($("planner-panel"));
 clampFloatingPanel($("kin-panel"));
 clampFloatingPanel($("help-window"));
 kinCompanion?.onViewportResize?.();
}
/** Position Info Sheet For Object @param {*} obj @param {object} opts2 */
function positionInfoSheetForObject(obj, { targetAz = null, targetAlt = null } = {}) {
 const sheet = $("info-sheet");
 const vw = window.innerWidth || 390;
 const vh = window.innerHeight || 640;
 const pad = 10;
 const topSafe = 54;
 const botSafe = 58;
 const clear = vw >= 760 ? 64 : 28;
 // Reset to clean pixel size clamped inside viewport
 const defW = Math.min(370, vw - 16);
 const curW = sheet.style.width ? parseFloat(sheet.style.width) : defW;
 const w = Math.max(260, Math.min(vw - 16, curW));
 const curH = sheet.style.height ? parseFloat(sheet.style.height) : Math.min(460, Math.round(vh * 0.72));
 const h = Math.max(220, Math.min(vh - 16, curH));
 sheet.style.width = `${Math.round(w)}px`;
 sheet.style.height = `${Math.round(h)}px`;
 sheet.style.right = "auto";
 sheet.style.bottom = "auto";
 sheet.style.margin = "0";
 let pt = null;
 if (Number.isFinite(targetAz) && Number.isFinite(targetAlt)) {
	pt = { x: renderer.width * 0.5, y: renderer.height * 0.5 };
 } else {
	pt = renderer.projectObjectToScreen(obj, snapshot);
 }
 let left = Math.round((vw - w) * 0.5);
 let top = Math.max(topSafe, vh - botSafe - h);
 if (sheet.dataset.moved === "1") {
	clampInfoSheetToViewport();
	return;
 }
 if (pt) {
	const clampX = (x) => Math.max(pad, Math.min(vw - pad - w, x));
	const clampY = (y) => Math.max(topSafe, Math.min(vh - botSafe - h, y));
	// 1. On wide screens, prefer docking cleanly to the right/left of the centered target
	if (vw >= 760 && pt.x + clear + w <= vw - pad) {
	 left = pt.x + clear;
	 top = clampY(pt.y - h * 0.45);
	} else if (vw >= 760 && pt.x - clear - w >= pad) {
	 left = pt.x - clear - w;
	 top = clampY(pt.y - h * 0.45);
	}
	// 2. Below object
	else if (pt.y + clear + h <= vh - botSafe) {
	 left = clampX(pt.x - w * 0.5);
	 top = Math.max(topSafe, pt.y + clear);
	}
	// 3. Above object
	else if (pt.y - clear - h >= topSafe) {
	 left = clampX(pt.x - w * 0.5);
	 top = pt.y - clear - h;
	}
	// 4. Nudge camera down in altitude so object rises and opens room below
	else if (!state.followObject) {
	 const yDesired = vh - botSafe - h - clear;
	 if (yDesired >= topSafe + 20) {
		const minDim = Math.min(renderer.width, renderer.height);
		const fovRad = (state.camera.fov * Math.PI) / 180;
		const scale = (minDim * 0.5) / Math.tan(fovRad * 0.25);
		const degPerPx = (2 * (180 / Math.PI)) / Math.max(100, scale);
		const shiftDeg = (pt.y - yDesired) * degPerPx;
		const nextAlt = Math.max(-88, Math.min(88, state.camera.alt - shiftDeg));
		if (Math.abs(nextAlt - state.camera.alt) > 0.5) {
		 state.camera.alt = nextAlt;
		 top = yDesired + clear;
		 left = clampX(pt.x - w * 0.5);
		}
	 }
	}
 }
 sheet.style.left = `${Math.round(Math.max(8, Math.min(vw - w - 8, left)))}px`;
 sheet.style.top = `${Math.round(Math.max(8, Math.min(vh - h - 8, top)))}px`;
}
/** Open Info Sheet @param {*} obj @param {*} placementOpts @returns {*} */
function openInfoSheet(obj, placementOpts = {}) {
 if (window.innerWidth < 600) { closeAllDrawers(); closeFloatingSheets("info-sheet"); }
 state.selectedObject = obj;
 lastVisChartData = null;
 popoverPinned = false;
 activeHighlightCell = null;
 $("vis-chart-popover").classList.add("hidden");
 const sheet = $("info-sheet");
 const bodyEl = sheet.querySelector(".sheet-body");
 if (bodyEl) bodyEl.scrollTop = 0;
 setPanelOpen(sheet, true);
 windowManager.bringToFront(sheet);
 const details = $("vis-chart-details");
 details.open = false;
 $("vis-chart-canvas").classList.add("hidden");
 $("vis-chart-status").classList.add("hidden");
 $("vis-chart-export-row").classList.add("hidden");
 updateInfoSheet();
 positionInfoSheetForObject(obj, placementOpts);
 refreshMarquees();
}
/** Format Countdown @param {*} targetDate @param {*} refDate @returns {*} */
function formatCountdown(targetDate, refDate) {
 if (!targetDate) return t("time.active");
 const diffMs = targetDate.getTime() - refDate.getTime();
 const absH = Math.abs(diffMs) / 3600000;
 const val = absH < 2 ? `${Math.round(Math.abs(diffMs) / 60000)}m` : absH < 48 ? `${absH.toFixed(1)}h` : `${Math.round(absH / 24)}d`;
 return diffMs >= 0 ? t("time.from_displayed", { val }) : t("time.ago", { val });
}
/** Format Dso Distance @param {*} obj @returns {*} */
function formatDsoDistance(obj) {
 const fmtLy = (ly, suffix = "") => {
	if (ly >= 1e6) return `${(ly / 1e6).toFixed(2)} Mly${suffix}`;
	if (ly >= 1e3) return `${(ly / 1e3).toFixed(1)} kly${suffix}`;
	return `${formatLocaleNumber(Math.round(ly))} ${t("info.unit_ly")}${suffix}`;
 };
 if (Number.isFinite(obj.distLy) && obj.distLy > 0) return fmtLy(obj.distLy);
 if (Number.isFinite(obj.paxMas) && obj.paxMas > 0) return fmtLy(3261.56 / obj.paxMas, t("info.via_pax"));
 if (Number.isFinite(obj.redshift) && obj.redshift >= 0.003) {
	const mly = (299792.458 * obj.redshift / 70) * 3.26156;
	return `~${formatLocaleNumber(mly >= 100 ? Math.round(mly) : mly, { maximumFractionDigits: mly >= 100 ? 0 : 1 })} Mly (H₀=70)`;
 }
 return null;
}
/** Get Display Tz Meta @param {*} dt @returns {*} */
function getDisplayTzMeta(dt = snapshot.date) {
	const info = getDisplayTzInfo(dt), tzOff = info.offsetMin;
	const tzLbl = formatTzLabel(tzOff, info.fallbackToUtc ? "utc" : state.timezoneMode);
	state.tzFallbackWarn = state.timezoneMode === "location" && info.fallbackToUtc;
	return { info, tzOff, tzLbl };
}
/** Ev Vis Opts @param {*} lim @returns {*} */
function evVisOpts(lim = snapshot.limiting || { nelm: 6.2, daylightFactor: 0 }) {
	return { lat: state.location.lat, lon: state.location.lon, lim, horizonOn: state.toggles.horizon, weatherOn: state.toggles.weather, cloudCoverPct: state.weather?.cloudCoverPct ?? 0 };
}
/** Render Vis Chart Now @param {*} extra */
function renderVisChartNow(extra = {}) {
	if (!lastVisChartData) return;
	renderVisibilityChart($("vis-chart-canvas"), lastVisChartData, { currentDate: snapshot.date, nightVision: state.toggles.nightVision, ...extra });
}
/** Update Info Sheet */
function updateInfoSheet() {
	const obj = state.selectedObject; if (!obj || !isPanelOpen($("info-sheet"))) return;
	const date = snapshot.date, { tzOff, tzLbl } = getDisplayTzMeta(date);
	if (!packSyncInFlight) setStatusStrip("");
	const key = objectKey(obj), isEvent = obj.kind === "event", isPinned = state.pinnedObjects.some((p) => objectKey(p) === key);
	const isFollowed = Boolean(state.followObject && objectKey(state.followObject) === key);
	$("info-name").textContent = localizedDisplayName(obj);
	const pinLblEl = $("btn-info-pin-lbl");
	if (pinLblEl) pinLblEl.textContent = isPinned ? t("info.unpin") : t("info.pin");
	else { const pb = $("btn-info-pin"); pb.replaceChildren(); appendTextWithNvEmojis(pb, `📌 ${isPinned ? t("info.unpin") : t("info.pin")}`); }
	$("btn-info-follow").textContent = isFollowed ? `${t("info.following")} ✓` : t("info.follow");
	const grid = $("info-grid"); grid.replaceChildren();
	const addCell = (lbl, val) => grid.appendChild(el("div", { class: "spec-cell" }, mk("div", "spec-label", lbl), mk("div", "spec-val", val)));
	if (isEvent) {
		const vis = evaluateEventVisibility(obj, date, evVisOpts()), isComet = obj.eventType === "comet", pos = vis.pos;
		$("info-swatch").style.background = isComet ? "#5eead4" : obj.eventType === "solar_eclipse" ? "#fb923c" : obj.eventType === "lunar_eclipse" ? "#ef4444" : obj.eventType === "meteor_shower" ? "#facc15" : "#60a5fa";
		$("info-codes").textContent = isComet ? `${obj.designation || t("ev.active_comet")}${obj.date ? " • " + t("search.perihelion_date", { date: formatTzDateTime(obj.date, tzOff, { includeDate: true, includeTime: false, includeYear: true }) }) : ""}` : `${localizeEventType(obj.eventType)}${obj.date ? " • " + formatTzDateTime(obj.date, tzOff, { includeYear: true }) + " " + tzLbl : ""}`;
		$("info-alts").classList.add("hidden"); $("info-vis-badge").textContent = vis.visible ? t("info.visible_now") : localizeEventText(vis.reason); $("info-type-badge").textContent = localizeEventType(obj.eventType);
		if (isComet) {
			addCell(t("info.alt_az"), vis.alt != null ? `${vis.alt.toFixed(1)}° / ${vis.az.toFixed(1)}° (${localizeCardinal(vis.compass)})` : "—");
			const effMag = Number.isFinite(obj.mag) ? obj.mag : pos?.mag; addCell(t("info.mag"), Number.isFinite(effMag) ? effMag.toFixed(1) : "—");
			if (pos?.distAU != null) addCell(t("info.earth_sun_dist"), `${formatLocaleNumber(pos.distAU, { maximumFractionDigits: 2 })} ${t("info.unit_au")} / ${pos.helioAU != null ? formatLocaleNumber(pos.helioAU, { maximumFractionDigits: 2 }) : "?"} ${t("info.unit_au")}`);
			if (pos?.elongationDeg != null) addCell(t("info.elong_phase"), `${pos.elongationDeg}° / ${pos.phaseDeg ?? "?"}°`);
			addCell(t("info.perihelion"), obj.date ? `${formatTzDateTime(obj.date, tzOff, { includeYear: true })} (${formatCountdown(obj.date, date)})` : "—");
		} else {
			addCell(t("info.event_time"), obj.date ? `${formatTzDateTime(obj.date, tzOff, { includeYear: true })} (${tzLbl})` : t("search.active_now"));
			addCell(t("info.timing"), formatCountdown(obj.date, date));
			addCell(t("info.sky_position"), vis.alt != null ? `${vis.alt.toFixed(1)}° / ${vis.az.toFixed(1)}° (${localizeCardinal(vis.compass)})` : "—");
			if (obj.eventType === "solar_eclipse") addCell(t("info.local_obscuration"), obj.visibleLocally ? `${Math.round((obj.maxObscuration || 0) * 100)}%` : t("info.not_visible_here"));
			else if (obj.eventType === "lunar_eclipse") {
				const depth = obj.lunarPhase === "total" ? t("info.lunar_total_mag", { mag: Number(obj.maxUmbralMag || 1).toFixed(2) }) : obj.lunarPhase === "partial" ? t("info.lunar_partial_pct", { pct: Math.round((obj.maxUmbralObs || 0) * 100) }) : t("info.lunar_penumbral_pct", { pct: Math.round((obj.maxPenumbralObs || 0) * 100) });
				addCell(t("info.eclipse_depth"), obj.visibleLocally === false ? `${t("info.below_horizon")} (${depth})` : depth);
			} else if (obj.zhr != null) addCell(t("info.peak_rate"), `ZHR ~${obj.zhr} • ${obj.speedKms || "?"} km/s`);
			else if (obj.mag != null) addCell(t("info.mag"), obj.mag.toFixed(1));
			if (obj.parent) addCell(t("info.parent_body"), obj.parent);
			if (obj.elongationDeg != null) addCell(t("info.solar_elongation"), `${obj.elongationDeg}°`);
		}
		const evTr = lookupTriviaForObject(obj); $("info-trivia").textContent = evTr?.t || localizeEventText(obj.summary || "") || t("info.upcoming_ev_fallback"); $("info-credit").textContent = t("info.source", { src: obj.source || "Stargazer Ephemeris" });
		$("vis-chart-details").classList.add("hidden");
		const jumpBtn = $("btn-info-jump-event"); jumpBtn.classList.toggle("hidden", !obj.date); jumpBtn.replaceChildren(); appendTextWithNvEmojis(jumpBtn, isComet ? `⏱ ${t("info.jump_perihelion")}` : `⏱ ${t("info.jump_event_time")}`);
		$("btn-info-jump-event-loc").classList.remove("hidden"); $("btn-info-follow").disabled = !pos; $("btn-info-pin").disabled = !pos;
		for (const id of ["btn-info-fav", "btn-info-obs", "btn-info-wiki", "btn-info-simbad"]) $(id).classList.add("hidden");
		refreshMarquees(); return;
	}
	// Standard celestial object (star, dso, planet, moon, sun, constellation)
	$("vis-chart-details").classList.remove("hidden"); $("btn-info-jump-event").classList.add("hidden"); $("btn-info-jump-event-loc").classList.add("hidden");
	$("btn-info-follow").disabled = false; $("btn-info-pin").disabled = false; $("btn-info-fav").classList.remove("hidden"); $("btn-info-obs").classList.remove("hidden");
	const resolvedPos = renderer._resolveObjEq(obj, snapshot) || obj, isOfDate = obj.kind === "sun" || obj.kind === "moon";
	const h = equatorialToHorizontal(resolvedPos.ra, resolvedPos.dec, state.location.lat, state.location.lon, date, true, { ofDate: isOfDate && !Number.isFinite(resolvedPos.raJ2000) });
	const rts = obj.kind === "sun" ? (() => { const st = sunTimes(date, state.location.lat, state.location.lon); return { rise: st.sunrise, transit: st.solarNoon, set: st.sunset, circumpolar: st.polarDay, neverRises: st.polarNight }; })()
		: obj.kind === "moon" ? moonRiseTransitSet(date, state.location.lat, state.location.lon) : riseTransitSet(resolvedPos.ra, resolvedPos.dec, state.location.lat, state.location.lon, date);
	const codes = [obj.messier, obj.id && obj.id !== objectDisplayName(obj) ? obj.id : "", obj.hip ? `HIP ${obj.hip}` : "", obj.hr ? `HR ${obj.hr}` : "", obj.bf].filter(Boolean).join(" • ");
	$("info-codes").textContent = codes || (obj.con ? t("info.constellation_prefix", { con: obj.con }) : t("info.solar_system"));
	const aliases = filterDisplayAliases(obj, getObjectAliases(obj, { includeCodes: false }), localizedDisplayName(obj)), altsEl = $("info-alts");
	if (aliases.length > 0) { altsEl.textContent = t("info.also_known_as", { names: aliases.slice(0, 8).join(", ") }); altsEl.classList.remove("hidden"); } else { altsEl.textContent = ""; altsEl.classList.add("hidden"); }
	const swatch = $("info-swatch"); let colorLabel = t("info.color_neutral"), tempText = "—";
	if (obj.kind === "star") { const rgb = bvToRgb(obj.bv); colorLabel = localizeStarColor(rgb.label); tempText = `${formatLocaleNumber(bvToKelvin(obj.bv))} K`; swatch.style.background = rgb.hex; }
	else swatch.style.background = obj.color || (obj.kind === "dso" ? "#5eead4" : "#7dd3fc");
	const lim = snapshot.limiting?.nelm ?? 6.2, objMag = Number.isFinite(obj.mag) ? obj.mag : 4.5; let visText = t("info.visible_now");
	if (obj.kind !== "sun" && state.toggles.weather && (state.weather?.cloudCoverPct ?? 0) > 85) visText = t("info.overcast");
	else if (state.toggles.horizon && h.alt <= 0) visText = t("info.below_horizon");
	else if (obj.kind === "constellation" && (snapshot.limiting?.daylightFactor ?? 0) >= 0.75) visText = t("info.too_faint");
	else if (obj.kind !== "sun" && obj.kind !== "moon" && obj.kind !== "constellation" && objMag > lim + (obj.kind === "planet" ? 0.4 : obj.kind === "dso" ? 0.3 : 0)) visText = t("info.too_faint");
	$("info-vis-badge").textContent = visText; $("info-type-badge").textContent = localizeObjectType(obj.type || (obj.kind === "star" ? `Star ${obj.spect || ""}`.trim() : obj.kind));
	const fmtT = (d) => (d ? formatTzDateTime(d, tzOff, { includeDate: false, includeTime: true }) : "—");
	addCell(t("info.alt_az"), `${formatLocaleNumber(h.alt, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}° / ${formatLocaleNumber(h.az, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}° (${localizeCardinal(h.compass)})`);
	if (obj.kind !== "constellation") addCell(t("info.mag"), Number.isFinite(obj.mag) ? formatLocaleNumber(obj.mag, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—");
	addCell(`${t("info.rise_set")} (${tzLbl})`, rts.circumpolar ? t("info.circumpolar") : rts.neverRises ? t("info.never_rises") : `${fmtT(rts.rise)} / ${fmtT(rts.set)}`);
	addCell(`${t("info.transit")} (${tzLbl})`, fmtT(rts.transit));
	if (obj.kind === "star") {
		addCell(t("info.spectral"), `${colorLabel}${obj.spect ? " (" + obj.spect + ")" : ""}${tempText !== "—" ? " • " + tempText : ""}`);
		addCell(t("info.distance"), Number.isFinite(obj.distPc) ? `${formatLocaleNumber(obj.distPc * 3.26156, { maximumFractionDigits: 1 })} ${t("info.unit_ly")}` : "—");
		if (Number.isFinite(obj.distPc) && obj.distPc > 0 && obj.distPc < 10000) addCell(t("info.parallax"), `${formatLocaleNumber(1000 / obj.distPc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mas`);
	} else if (obj.kind === "dso") {
		addCell(t("info.type"), `${localizeObjectType(obj.type)}${obj.hubble ? ` (${obj.hubble})` : ""}${obj.con ? ` • ${obj.con}` : ""}`);
		const sz = obj.sizeArcmin ? (obj.minAxArcmin ? `${obj.sizeArcmin.toFixed(1)}′ × ${obj.minAxArcmin.toFixed(1)}′` : `${obj.sizeArcmin.toFixed(1)}′`) : "—";
		addCell(t("info.size"), `${sz}${Number.isFinite(obj.surfBr) ? ` • ${obj.surfBr.toFixed(1)} m/″²` : ""}`);
		const dsoDist = formatDsoDistance(obj); if (dsoDist) addCell(t("info.distance"), dsoDist);
		if (Number.isFinite(obj.paxMas) && obj.paxMas > 0) addCell(t("info.parallax"), `${obj.paxMas.toFixed(3)} mas`);
		if (Number.isFinite(obj.redshift)) addCell(t("info.redshift"), `z = ${obj.redshift.toFixed(5)}`);
	} else if (obj.kind === "constellation") addCell(t("info.constellation"), `${obj.id || "—"} (${obj.name})`);
	else {
		addCell(t("info.distance"), obj.kind === "moon" ? `${formatLocaleNumber(Math.round(obj.distKm))} km` : `${Number.isFinite(obj.distAU) ? formatLocaleNumber(obj.distAU, { maximumFractionDigits: 4 }) : obj.distAU} ${t("info.unit_au")}`);
		if (obj.kind === "moon") addCell(t("info.phase"), `${localizeMoonPhase(obj.phaseName)} (${Math.round(obj.illumination * 100)}%) • ${formatLocaleNumber(obj.angDiamArcsec / 60, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}′`);
		else if (obj.kind === "sun") addCell(t("info.size"), `${formatLocaleNumber(obj.angDiamArcsec / 60, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}′ • ${formatLocaleNumber(obj.tempK || 5778)} K`);
		else { const ip = Number.isFinite(obj.phaseDeg) ? Math.round(((1 + Math.cos((obj.phaseDeg * Math.PI) / 180)) / 2) * 100) : null; addCell(t("info.phase"), `${obj.elongationDeg}°${ip != null ? ` • ${ip}%` : ""}${obj.angDiamArcsec ? ` • ${obj.angDiamArcsec.toFixed(1)}″` : ""}`); }
	}
	const name = objectDisplayName(obj), tr = lookupTriviaForObject(obj);
	$("info-trivia").textContent = tr?.t || obj.lore || t("info.catalog_fallback", { name, meta: obj.con ? localizeConstellationName(obj.con) : (obj.type ? localizeObjectType(obj.type) : t("info.celestial_object")) });
	$("info-credit").textContent = t("info.source", { src: obj.credit || PACK_CONFIG.credits.stars });
	$("btn-info-fav").textContent = state.log.favorites.some((x) => x.key === key) ? t("info.favorited") : t("info.favorite");
	$("btn-info-obs").textContent = state.log.observed.some((x) => x.key === key) ? t("info.observed") : t("info.mark_observed");
	const canExt = canOpenExternalLinks(); $("btn-info-wiki").classList.toggle("hidden", !canExt); $("btn-info-simbad").classList.toggle("hidden", !canExt);
	if (lastVisChartData && $("vis-chart-details").open) {
		const visSig = `${lastVisChartData.updatedAtMs || ""}|${snapshot.date.toISOString().slice(0, 15)}|${state.toggles.nightVision ? 1 : 0}|${activeHighlightCell?.week ?? ""}:${activeHighlightCell?.slot ?? ""}`;
		if (visSig !== updateInfoSheet._lastVisSig) { updateInfoSheet._lastVisSig = visSig; renderVisChartNow({ highlightWeek: activeHighlightCell?.week ?? null, highlightSlot: activeHighlightCell?.slot ?? null }); }
	}
}
/** Update Vis Chart Legend And Note */
function updateVisChartLegendAndNote() {
	const equipTxt = state.equipmentMode === "long_exposure" ? t("tier.long_exposure") : state.equipmentMode === "amateur" ? t("tier.amateur") : t("tier.naked_eye");
	$("vis-legend-lp-label").textContent = t("chart.legend_visible_lp", { bortle: state.bortle, equip: equipTxt, mag: state.manualMagLimit != null ? ` • ≤${state.manualMagLimit.toFixed(1)}m` : "" });
	const lpNote = $("vis-chart-lp-note");
	if (!state.toggles.lightPollution) { lpNote.textContent = t("cfg.vis_lp_note", { bortle: state.bortle, equip: equipTxt }); lpNote.classList.remove("hidden"); }
	else lpNote.classList.add("hidden");
}
let visChartReqId = 0;
/** Load Or Render Visibility Chart @returns {Promise<*>} */
async function loadOrRenderVisibilityChart() {
	const obj = state.selectedObject; if (!obj || obj.kind === "event" || !$("vis-chart-details").open) return;
	const reqId = ++visChartReqId;
	const statusWrap = $("vis-chart-status"), statusText = $("vis-chart-status-text"), canvas = $("vis-chart-canvas"), expRow = $("vis-chart-export-row");
	updateVisChartLegendAndNote(); statusWrap.classList.remove("hidden"); canvas.classList.add("hidden"); expRow.classList.add("hidden");
	try {
		const chartData = await getOrComputeVisibilityChart(obj, { lat: state.location.lat, lon: state.location.lon, bortle: state.bortle, equipmentMode: state.equipmentMode, manualMagLimit: state.manualMagLimit, tzOffsetMin: getDisplayTzOffsetMinutes(), year: snapshot.date.getUTCFullYear() }, {
		readKinFile,
		readKinJson,
		writeKinFile,
		isEmbedded: hasPersistentStorage(),
		onStatus: (_stage, msg) => { if (reqId === visChartReqId && msg) statusText.textContent = msg; }
		});
		if (reqId !== visChartReqId || state.selectedObject !== obj || !$("vis-chart-details").open) return;
		lastVisChartData = chartData; statusWrap.classList.add("hidden"); canvas.classList.remove("hidden"); expRow.classList.remove("hidden");
		renderVisChartNow({ highlightWeek: activeHighlightCell?.week ?? null, highlightSlot: activeHighlightCell?.slot ?? null });
	} catch (err) { if (reqId === visChartReqId) { statusWrap.classList.add("hidden"); showToast(t("chart.error", { err: err.message })); } }
}
/** Show Vis Popover At @param {*} week @param {*} slot */
function showVisPopoverAt(week, slot) {
	if (!lastVisChartData) return;
	const info = inspectChartPoint(lastVisChartData, week, slot); if (!info) return;
	activeHighlightCell = { week, slot };
	const tzLbl = formatTzLabel(getDisplayTzOffsetMinutes(), state.timezoneMode);
	$("vis-chart-popover").classList.remove("hidden");
	$("vis-pop-body").replaceChildren(el("div", null, mk("strong", null, `${info.dateLabel} • ${info.slotTimeLabel} (${tzLbl})`)), mk("div", "muted-small", info.statusLabel), mk("div", null, t("chart.pop_with_bortle", { bortle: state.bortle, ranges: info.withLpRanges.length ? info.withLpRanges.join(", ") : t("chart.not_visible") })), mk("div", null, t("chart.pop_dark_sky", { ranges: info.noLpRanges.length ? info.noLpRanges.join(", ") : t("chart.not_visible") })));
	renderVisChartNow({ highlightWeek: week, highlightSlot: slot });
}
/** Hide Vis Popover */
function hideVisPopover() {
	popoverPinned = false; activeHighlightCell = null; $("vis-chart-popover").classList.add("hidden");
	if ($("vis-chart-details").open) renderVisChartNow();
}
/** Slew And Inspect @param {*} obj @param {*} az @param {*} alt @param {*} closeId */
function slewAndInspect(obj, az, alt, closeId = null) {
 if (closeId) setPanelOpen($(closeId), false);
 const cAlt = Math.max(-80, alt);
 renderer.slewTo(az, cAlt);
 openInfoSheet(obj, { targetAz: az, targetAlt: cAlt });
}
/** Select Event @param {*} ev @param {object} opts2 */
function selectEvent(ev, { fromPanelId = null } = {}) {
 if (fromPanelId) setPanelOpen($(fromPanelId), false);
 const pos = resolveEventPosition(ev, snapshot.date, state.location);
 if (pos) {
	const h = equatorialToHorizontal(pos.ra, pos.dec, state.location.lat, state.location.lon, snapshot.date);
	slewAndInspect(ev, h.az, h.alt);
 } else {
	openInfoSheet(ev);
 }
}
/** Render Search Panel */
function renderSearchPanel() {
 const tab = state.searchTab;
 $("tab-search-objects").classList.toggle("active", tab === "objects");
 $("tab-search-favorites").classList.toggle("active", tab === "favorites");
 $("tab-search-events").classList.toggle("active", tab === "events");
 const q = $("search-input").value.trim();
 const box = $("search-results");
 const pag = $("favorites-pagination");
 box.replaceChildren();
 pag.replaceChildren();
 pag.classList.add("hidden");
 $("search-hidden-wrap").classList.toggle("hidden", tab === "favorites");
 $("search-hidden-label").textContent = tab === "events"
	? t("search.show_hidden_events")
	: t("search.show_hidden");
 $("events-time-filter").classList.toggle("hidden", tab !== "events");
 if (tab === "objects") {
	$("search-input").placeholder = t("search.placeholder");
	renderObjectSearchResults(q);
 } else if (tab === "favorites") {
	$("search-input").placeholder = t("search.fav_placeholder");
	renderFavoritesSearchResults(q);
 } else {
	$("search-input").placeholder = t("search.events_placeholder");
	renderEventSearchResults(q);
 }
}
/** Render Object Search Results @param {*} q @returns {*} */
function renderObjectSearchResults(q) {
 const box = $("search-results");
 if (!q) {
	box.appendChild(mk("div", "muted-small", t("search.popular_prompt")));
	const findP = (n) => { const p = snapshot.planets?.find((x) => x.name === n); return p ? { ...p, kind: "planet" } : null; };
	const quick = [
	 snapshot.moon ? { ...snapshot.moon, kind: "moon" } : null, findP("Jupiter"), findP("Saturn"),
	 catalogs.stars.find((s) => s.name === "Sirius"), catalogs.constellations.find((c) => c.id === "Ori" || c.name === "Orion"),
	 catalogs.dsos.find((d) => d.messier === "M31"), catalogs.dsos.find((d) => d.messier === "M42"), catalogs.dsos.find((d) => d.messier === "M45")
	].filter(Boolean);
	for (const o of quick) {
	 const r = renderer._resolveObjEq(o, snapshot) || o, h = equatorialToHorizontal(r.ra, r.dec, state.location.lat, state.location.lon, snapshot.date);
	 const vis = h.alt > 0 || !state.toggles.horizon;
	 box.appendChild(mkItem(localizedDisplayName(o), `${localizeObjectType(o.type || o.kind)}${Number.isFinite(o.mag) ? ` • ${t("ui.mag_short")} ${o.mag.toFixed(1)}` : ""}${vis ? "" : ` • ${t("info.below_horizon")}`}`, () => slewAndInspect(o, h.az, h.alt, "search-panel"), `${h.alt.toFixed(0)}° ${localizeCardinal(h.compass)}`, `list-item${vis ? "" : " search-item-hidden"}`));
	}
	return;
 }
 getUnifiedEvents(snapshot.date);
 const matches = searchObjectsWithFuzzy(q, catalogs, snapshot.date, {
	lat: state.location.lat, lon: state.location.lon, lim: snapshot.limiting,
	horizonOn: state.toggles.horizon, weatherOn: state.toggles.weather, cloudCoverPct: state.weather?.cloudCoverPct ?? 0,
	showHidden: state.showHiddenInSearch, limit: 30
 });
 // If hidden objects are excluded and an exact/non-fuzzy match exists below horizon, surface an inline hint
 if (!state.showHiddenInSearch && !matches.some((m) => !m.fuzzy)) {
	const hiddenExact = searchObjectsWithFuzzy(q, catalogs, snapshot.date, {
	 lat: state.location.lat, lon: state.location.lon, lim: snapshot.limiting,
	 horizonOn: state.toggles.horizon, weatherOn: state.toggles.weather, cloudCoverPct: state.weather?.cloudCoverPct ?? 0,
	 showHidden: true, limit: 5
	}).filter((m) => !m.fuzzy && !m.visible);
	if (hiddenExact.length > 0) {
	 const top = hiddenExact[0];
	 const hint = mk("div", "search-hidden-hint");
	 hint.appendChild(mk("span", null, t("search.hidden_hint", { name: localizedDisplayName(top.obj), reason: localizeEventText(top.reason) })));
	 	const btn = mkBtn("mini-btn accent", t("search.show_hidden_btn"), () => {
		state.showHiddenInSearch = true;
		const chk = $("tog-search-hidden");
		if (chk) chk.checked = true;
		renderSearchPanel();
	});
	hint.appendChild(btn);
	box.appendChild(hint);
	}
 }
 if (matches.length === 0) {
	box.appendChild(el("div", { class: "muted-small", style: "padding:8px;", text: state.showHiddenInSearch ? t("search.no_results") : t("search.no_visible_match", { query: q }) }));
	return;
 }
 for (const item of matches) {
	const o = item.obj, nameStr = localizedDisplayName(o);
	const dispAliases = filterDisplayAliases(o, item.aliases, nameStr);
	const aliasHint = dispAliases.length ? ` • ${t("info.aka")} ${dispAliases.slice(0, 2).join(", ")}` : "";
	const magStr = Number.isFinite(o.mag) ? ` • ${t("ui.mag_short")} ${o.mag.toFixed(1)}` : "";
	const visTag = item.visible ? "" : ` • ${localizeEventText(item.reason)}`;
	const cls = `list-item${!item.visible ? " search-item-hidden" : item.intense ? " search-item-intense" : ""}`;
	box.appendChild(mkItem(item.fuzzy ? `${nameStr} (${t("info.closest_match")})` : nameStr, `${localizeObjectType(o.type || o.kind)}${magStr}${aliasHint}${visTag}`, () => slewAndInspect(o, item.az, item.alt, "search-panel"), `${item.alt.toFixed(0)}° ${localizeCardinal(item.compass)}`, cls));
 }
}
/** Find Full Object For Entry @param {*} ent @returns {*} */
function findFullObjectForEntry(ent) {
 const key = ent.key || "";
 if (key.startsWith("star:")) { const id = key.slice(5); const m = catalogs.stars.find((s) => s.hip === id || s.hr === id || s.name === ent.name); if (m) return m; }
 else if (key.startsWith("dso:")) { const id = key.slice(4); const m = catalogs.dsos.find((d) => d.id === id || d.messier === id || d.name === ent.name); if (m) return m; }
 else if (key.startsWith("constellation:")) { const id = key.slice(14); const m = catalogs.constellations.find((c) => c.id === id || c.name === ent.name); if (m) return m; }
 else if (key === "sun:Sun" && snapshot.sun) return { ...snapshot.sun, kind: "sun" };
 else if (key === "moon:Moon" && snapshot.moon) return { ...snapshot.moon, kind: "moon" };
 else if (key.startsWith("planet:")) { const p = snapshot.planets.find((x) => x.name === ent.name || x.id === ent.id); if (p) return { ...p, kind: "planet" }; }
 else if (key.startsWith("event:")) { const ev = getUnifiedEvents().find((x) => x.id === key); if (ev) return ev; }
 return { kind: ent.kind || "star", name: ent.name, ra: ent.ra, dec: ent.dec, mag: ent.mag };
}
/** Render Favorites Search Results @param {*} q */
function renderFavoritesSearchResults(q) {
 const box = $("search-results"), pag = $("favorites-pagination"), qNorm = q.toLowerCase(), allFavs = state.log.favorites || [];
 const filtered = qNorm ? allFavs.filter((f) => String(f.name || "").toLowerCase().includes(qNorm)) : allFavs;
 if (!filtered.length) {
	box.appendChild(el("div", { class: "muted-small", style: "padding:8px;", text: allFavs.length ? t("search.no_fav_match", { query: q }) : t("search.no_favorites") }));
	return;
 }
 const totalPages = Math.max(1, Math.ceil(filtered.length / FAVORITES_PAGE_SIZE));
 state.favoritesPage = Math.max(1, Math.min(totalPages, state.favoritesPage));
 const startIdx = (state.favoritesPage - 1) * FAVORITES_PAGE_SIZE;
 for (const fav of filtered.slice(startIdx, startIdx + FAVORITES_PAGE_SIZE)) {
	const full = findFullObjectForEntry(fav), h = equatorialToHorizontal(full.ra, full.dec, state.location.lat, state.location.lon, snapshot.date);
	box.appendChild(mkItem(`★ ${localizedDisplayName(full) || fav.name}`, `${localizeObjectType(full.type || full.kind) || t("search.tab_favorites")} • ${t("ui.alt_short")} ${h.alt.toFixed(0)}° ${localizeCardinal(h.compass)}`, () => slewAndInspect(full, h.az, h.alt, "search-panel")));
 }
 if (totalPages > 1) {
	pag.classList.remove("hidden");
	pag.append(
	 mkBtn("mini-btn", t("help.prev"), () => { state.favoritesPage = Math.max(1, state.favoritesPage - 1); renderFavoritesSearchResults(q); }, { disabled: state.favoritesPage <= 1 }),
	 mk("span", "muted-small", t("search.fav_page", { cur: state.favoritesPage, total: totalPages, count: filtered.length })),
	 mkBtn("mini-btn", t("help.next"), () => { state.favoritesPage = Math.min(totalPages, state.favoritesPage + 1); renderFavoritesSearchResults(q); }, { disabled: state.favoritesPage >= totalPages })
	);
 }
}
/** Get Events Search Window @param {*} tzOff */
function getEventsSearchWindow(tzOff) {
 const isoDay = (d) => toDatetimeInputInTz(d, tzOff).slice(0, 10);
 const parseDay = (s) => parseDatetimeInputInTz(`${s}T12:00`, tzOff);
 const dispIso = isoDay(snapshot.date);
 if (!state.eventsDateEdited || !state.eventsFilterDate) {
	state.eventsFilterDate = dispIso;
	$("events-filter-date").value = dispIso;
 }
 $("events-filter-end").classList.toggle("hidden", state.eventsFilterSpan !== "custom");
 let startDate, endDate, refDate, basisLabel;
 if (state.eventsFilterSpan === "custom") {
	const d0 = parseDay($("events-filter-date").value || state.eventsFilterDate) || snapshot.date;
	const d1 = parseDay($("events-filter-end").value || state.eventsFilterEnd) || new Date(d0.getTime() + 30 * 86400000);
	const sMs = Math.min(d0.getTime(), d1.getTime()), eMs = Math.min(sMs + 730 * 86400000, Math.max(d0.getTime(), d1.getTime()) + 86400000);
	startDate = new Date(sMs - 43200000);
	endDate = new Date(eMs - 43200000);
	refDate = snapshot.date.getTime() >= startDate.getTime() && snapshot.date.getTime() <= endDate.getTime()
	 ? snapshot.date : new Date((startDate.getTime() + endDate.getTime()) / 2);
	basisLabel = t("search.span_custom");
 } else {
	const anchor = parseDay($("events-filter-date").value || state.eventsFilterDate) || snapshot.date;
	refDate = anchor;
	const span = state.eventsFilterSpan;
	if (span === "1d") { startDate = new Date(anchor.getTime() - 43200000); endDate = new Date(anchor.getTime() + 43200000); }
	else if (span === "90d") { startDate = new Date(anchor.getTime() - 90 * 86400000); endDate = new Date(anchor.getTime() + 90 * 86400000); }
	else if (span === "365d") { startDate = anchor; endDate = new Date(anchor.getTime() + 365 * 86400000); }
	else { startDate = new Date(anchor.getTime() - 30 * 86400000); endDate = new Date(anchor.getTime() + 30 * 86400000); }
	basisLabel = state.eventsDateEdited ? isoDay(anchor) : t("search.displayed_time");
 }
 const days = Math.max(1, Math.min(732, Math.ceil((endDate.getTime() - startDate.getTime()) / 86400000)));
 const fmt = (d) => formatTzDateTime(d, tzOff, { includeDate: true, includeTime: false, includeYear: true });
 return { refDate, startDate, endDate, days, summary: t("search.range_summary", { start: fmt(startDate), end: fmt(endDate), basis: basisLabel }) };
}
/** Render Event Search Results @param {*} q */
function renderEventSearchResults(q) {
 const box = $("search-results");
 const tzInfo = getDisplayTzInfo(snapshot.date);
 const tzOff = tzInfo.offsetMin;
 const tzLbl = formatTzLabel(tzOff, tzInfo.fallbackToUtc ? "utc" : state.timezoneMode);
 state.tzFallbackWarn = state.timezoneMode === "location" && tzInfo.fallbackToUtc;
 if (!packSyncInFlight) setStatusStrip("");
 const win = getEventsSearchWindow(tzOff);
 const allEvents = buildUnifiedEvents(win.refDate, {
	lat: state.location.lat,
	lon: state.location.lon,
	dynamicEvents: state.dynamicEvents,
	startDate: win.startDate,
	days: win.days
 });
 const candidates = searchEvents(allEvents, q, { limit: 80 });
 const evaluated = [];
 for (const ev of candidates) {
	const vis = evaluateEventForLocation(ev, {
	 lat: state.location.lat,
	 lon: state.location.lon,
	 lim: snapshot.limiting,
	 horizonOn: state.toggles.horizon
	});
	if (!state.showHiddenInSearch && !vis.visible) continue;
	evaluated.push({ ev, vis });
 }
 evaluated.sort((a, b) => Number(b.vis.visible) - Number(a.vis.visible));
 $("events-range-summary").textContent = `${win.summary} • ${t("search.matches", { count: evaluated.length })}`;
 if (!evaluated.length) {
	box.appendChild(el("div", { class: "muted-small", style: "padding:8px;", text: state.showHiddenInSearch
	 ? t("search.no_events")
	 : t("search.no_events_loc") }));
	return;
 }
 for (const { ev, vis } of evaluated) {
	const isComet = ev.eventType === "comet";
	const datePart = isComet
	 ? (ev.date ? t("search.perihelion_date", { date: formatTzDateTime(ev.date, tzOff, { includeDate: true, includeTime: false, includeYear: true }) }) : t("search.active_now"))
	 : (ev.date ? `${formatTzDateTime(ev.date, tzOff, { includeYear: true })} ${tzLbl}` : t("search.active_now"));
	const typeLbl = isComet ? t("search.active_comet") : localizeEventType(ev.eventType);
	const statusTxt = (ev.eventType === "solar_eclipse" || ev.eventType === "lunar_eclipse") ? localizeEventText(vis.reason) : (vis.visible ? "" : localizeEventText(vis.reason));
	const cls = `list-item${!vis.visible ? " search-item-hidden" : " search-item-intense"}`;
	box.appendChild(mkItem(
	 ev.fuzzy ? `${localizeEventText(ev.name)} (${t("info.closest_match")})` : localizeEventText(ev.name),
	 `${typeLbl} • ${datePart}${statusTxt ? " • " + statusTxt : ""}`,
	 () => selectEvent(ev, { fromPanelId: "search-panel" }),
	 vis.alt != null ? `${vis.alt.toFixed(0)}° ${localizeCardinal(vis.compass)}` : t("search.info_btn"),
	 cls
	));
 }
}
const formatCityLabel = (c) => {
 const reg = [c.s, c.cn || c.c].filter(Boolean).join(", "), iso = c.c ? ` (${c.c})` : "";
 const lc = localizeCityRecord(c); const lreg = lc.state || lc.country; return (lreg ? `${lc.name}, ${lreg}${iso}` : `${lc.name}${iso}`) + (c.fuzzy ? ` (${t("info.closest_match")})` : "");
};
/** Render City Results @param {*} query */
function renderCityResults(query = "") {
 const list = $("city-results");
 list.replaceChildren();
 const { results, hint } = searchCitiesWithFuzzy(catalogs.cities, query, { limit: 15 });
 if (!results.length) {
	list.appendChild(el("div", { class: "muted-small", style: "padding:6px 8px;", text: hint || t("loc.search_hint") }));
	return;
 }
 for (const c of results) {
	const item = mk("div", "list-item");
	item.append(mk("span", null, formatCityLabel(c)), mk("span", "muted-small", `B${c.b}`));
	makeKeyboardActivatable(item);
	item.addEventListener("click", () => {
	 state.location = { name: [c.n, c.s && c.s !== c.n ? c.s : "", c.c].filter(Boolean).join(", "), lat: c.lat, lon: c.lon, tz: c.tz || null };
	 state.bortle = c.b; onLocationChanged(); showToast(`${t("ui.location_prefix")}: ${localizeLocationString(state.location.name)}`);
	});
	list.appendChild(item);
 }
}
/** Apply Location Entry @param {*} entry @param {*} toastPrefix */
function applyLocationEntry(entry, toastPrefix = t("ui.location_prefix")) {
 state.location = { name: entry.name, lat: entry.lat, lon: entry.lon, tz: entry.tz || null };
 if (entry.lightSettings) applyLightSettings(entry.lightSettings);
 else if (Number.isFinite(entry.bortle)) state.bortle = entry.bortle;
 setPanelOpen($("location-popover"), false);
 onLocationChanged();
 showToast(`${toastPrefix}: ${localizeLocationString(state.location.name)}`);
}
/** Render Location Popover */
function renderLocationPopover() {
 const q = ($("loc-pop-input")?.value || "").trim(), resBox = $("loc-pop-results"), quickBox = $("loc-pop-quick");
 resBox.replaceChildren();
 if (q) {
	resBox.classList.remove("hidden"); quickBox.classList.add("hidden");
	const coords = parseCoordQuery(q);
	if (coords) {
	 const name = `${t("ui.custom_loc")} (${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)})`;
	 resBox.appendChild(mkItem(name, `${t("ui.apply_coords")} • ${t("loc.lat")} ${coords.lat.toFixed(3)}°, ${t("loc.lon")} ${coords.lon.toFixed(3)}°`, () => applyLocationEntry({ name, lat: coords.lat, lon: coords.lon, tz: null }), t("hud.set")));
	 return;
	}
	const { results, hint } = searchCitiesWithFuzzy(catalogs.cities, q, { limit: 10 });
	if (!results.length) {
	 resBox.appendChild(el("div", { class: "muted-small", style: "padding:6px 8px;", text: hint || t("loc.search_hint") }));
	 return;
	}
	for (const c of results) {
	 resBox.appendChild(mkItem(formatCityLabel(c), `${c.lat.toFixed(2)}°, ${c.lon.toFixed(2)}° • ${localizeBortleLabel(c.b)}`, () => applyLocationEntry({ name: [c.n, c.s && c.s !== c.n ? c.s : "", c.c].filter(Boolean).join(", "), lat: c.lat, lon: c.lon, tz: c.tz || null, bortle: c.b }), `B${c.b}`));
	}
	return;
 }
 resBox.classList.add("hidden"); quickBox.classList.remove("hidden");
 const recBox = $("loc-pop-recents"), recents = (state.recentLocations || []).slice(0, 5);
 recBox.replaceChildren();
 $("loc-pop-recents-wrap").classList.toggle("hidden", recents.length === 0);
 for (const r of recents) {
	const active = nearLoc(r, state.location.lat, state.location.lon, 0.02) && r.name === state.location.name;
	const rDisp = localizeLocationString(r.name); recBox.appendChild(mkItem(active ? `• ${rDisp}` : rDisp, `${r.lat.toFixed(2)}°, ${r.lon.toFixed(2)}° • B${r.bortle ?? 4}`, () => applyLocationEntry(r), active ? t("ui.active") : t("ui.switch")));
 }
 const presBox = $("loc-pop-presets"), def = state.defaultLocation, presets = [...(state.presets || [])];
 presBox.replaceChildren();
 if (def && !presets.some((p) => nearLoc(p, def.lat, def.lon, 0.02))) presets.unshift(def);
 for (const p of presets) {
	const home = Boolean(def && nearLoc(p, def.lat, def.lon, 0.02) && p.name === def.name);
	const pDisp = localizeLocationString(p.name); presBox.appendChild(mkItem(home ? `🏠 ${pDisp}` : pDisp, formatLightSummary(p.lightSettings, p.bortle ?? 4), () => applyLocationEntry(p, t("ui.switched_to")), home ? t("ui.home") : `B${p.bortle ?? 4}`));
 }
}
/** Render Default Location Ui */
function renderDefaultLocationUi() {
 const sum = $("default-loc-summary"), editBtn = $("btn-edit-default-light"), clearBtn = $("btn-clear-default-loc"), editor = $("default-light-editor");
 if (!state.defaultLocation) {
	sum.textContent = t("loc.no_default_hint");
	editBtn.classList.add("hidden"); clearBtn.classList.add("hidden"); editor.classList.add("hidden");
	return;
 }
 const def = state.defaultLocation, ls = def.lightSettings || { bortle: def.bortle ?? 4, lightPollution: true, daylight: true, weather: false, manualMagLimit: null };
 sum.textContent = `${localizeLocationString(def.name)} (${def.lat.toFixed(2)}°, ${def.lon.toFixed(2)}°) • ${formatLightSummary(ls, def.bortle)}`;
 editBtn.classList.remove("hidden"); clearBtn.classList.remove("hidden");
 if (editingDefaultLights) {
	editor.classList.remove("hidden");
	$("def-bortle-slider").value = String(ls.bortle ?? def.bortle ?? 4);
	$("def-bortle-val").textContent = formatBortleLabel(ls.bortle ?? def.bortle ?? 4);
	const mv = ls.manualMagLimit == null ? 14 : Math.min(14, ls.manualMagLimit);
	$("def-mag-slider").value = String(mv);
	$("def-mag-val").textContent = mv >= 14 ? t("loc.mag_auto_short") : `${mv.toFixed(1)}m`;
	$("def-tog-lp").checked = ls.lightPollution !== false;
	$("def-tog-daylight").checked = ls.daylight !== false;
	$("def-tog-weather").checked = Boolean(ls.weather);
 } else editor.classList.add("hidden");
}
/** Render Presets @returns {*} */
function renderPresets() {
 const list = $("presets-list");
 list.replaceChildren();
 if (!state.presets.length) { list.appendChild(el("div", { class: "muted-small", style: "padding:6px 8px;", text: t("locpop.no_presets") })); return; }
 for (let i = 0; i < state.presets.length; i++) {
	const p = state.presets[i];
	if (editingPresetIndex === i) {
	 const row = el("div", { class: "list-item", style: "flex-direction:column;align-items:stretch;" });
	 row.addEventListener("click", (ev) => ev.stopPropagation());
	 const ls = p.lightSettings || defLight(p.bortle ?? 4), curMag = ls.manualMagLimit == null ? 14 : Math.min(14, ls.manualMagLimit);
	 const nameIn = el("input", { class: "input-dark", type: "text", value: p.name });
	 const bortleWrap = mk("label", "muted-small", `${t("cfg.bortle_scale")} ${formatBortleLabel(ls.bortle ?? 4)}`);
	 const bortleIn = el("input", { class: "slider", type: "range", min: "1", max: "9", step: "1", value: String(ls.bortle ?? p.bortle ?? 4) });
	 bortleIn.addEventListener("input", () => { bortleWrap.textContent = `${t("cfg.bortle_scale")} ${formatBortleLabel(bortleIn.value)}`; });
	 const magWrap = mk("label", "muted-small", `${t("cfg.mag_filter")} ${curMag >= 14 ? t("loc.mag_auto_short") : curMag.toFixed(1) + "m"}`);
	 const magIn = el("input", { class: "slider", type: "range", min: "1", max: "14", step: "0.5", value: String(curMag) });
	 magIn.addEventListener("input", () => { const v = Number(magIn.value); magWrap.textContent = `${t("cfg.mag_filter")} ${v >= 14 ? t("loc.mag_auto_short") : v.toFixed(1) + "m"}`; });
	 const mkChk = (txt, checked) => { const cb = el("input", { type: "checkbox", checked }); return { lbl: el("label", { class: "toggle" }, cb, document.createTextNode(" " + txt)), cb }; };
	 const lpCb = mkChk(t("cfg.tog_lp"), ls.lightPollution !== false), dlCb = mkChk(t("cfg.tog_daylight"), ls.daylight !== false), wxCb = mkChk(t("cfg.tog_weather"), Boolean(ls.weather));
	 const saveBtn = mkBtn("mini-btn accent", t("loc.save_preset"), (ev) => {
		ev.stopPropagation();
		const nextName = nameIn.value.trim().slice(0, 60);
		if (!nextName) { showToast(t("preset.name_empty")); return; }
		const bVal = Number(bortleIn.value), mVal = Number(magIn.value), oldName = p.name;
		const isActive = state.location.name === oldName && Math.abs(state.location.lat - p.lat) < 1e-4 && Math.abs(state.location.lon - p.lon) < 1e-4;
		p.name = nextName; p.bortle = bVal;
		p.lightSettings = { bortle: bVal, lightPollution: lpCb.cb.checked, daylight: dlCb.cb.checked, weather: wxCb.cb.checked, manualMagLimit: mVal >= 14 ? null : mVal };
		if (isActive) { state.location.name = nextName; applyLightSettings(p.lightSettings); }
		editingPresetIndex = -1; scheduleSaveSettings(); syncUiControls(); renderPresets(); showToast(t("loc.updated_preset", { name: nextName }));
	 });
	 const cancelBtn = mkBtn("mini-btn", t("hud.cancel"), (ev) => { ev.stopPropagation(); editingPresetIndex = -1; renderPresets(); });
	 row.append(nameIn, bortleWrap, bortleIn, magWrap, magIn, el("div", { class: "toggle-grid" }, lpCb.lbl, dlCb.lbl, wxCb.lbl), el("div", { class: "btn-row" }, saveBtn, cancelBtn));
	 list.appendChild(row); setTimeout(() => nameIn.focus(), 0); continue;
	}
	const selectBtn = mkBtn("preset-select-btn", [mk("strong", null, localizeLocationString(p.name)), mk("div", "muted-small", formatLightSummary(p.lightSettings, p.bortle ?? 4))], () => {
	 state.location = { name: p.name, lat: p.lat, lon: p.lon, tz: p.tz || null };
	 if (p.lightSettings) applyLightSettings(p.lightSettings); else if (Number.isFinite(p.bortle)) state.bortle = p.bortle;
	 onLocationChanged(); showToast(`${t("ui.switched_to")}: ${localizeLocationString(p.name)}`);
	});
	const locPresetName = localizeLocationString(p.name);
	const editBtn = mkBtn("mini-btn", "✎", () => { editingPresetIndex = i; renderPresets(); }, { title: t("loc.edit_preset_title"), "aria-label": t("preset.edit_aria", { name: locPresetName }) });
	const delBtn = mkBtn("mini-btn danger", "✕", async () => {
	 if (!(await showConfirmDialog({ title: t("preset.delete_title"), message: t("preset.delete_msg", { name: locPresetName }), confirmLabel: t("hud.delete"), danger: true }))) return;
	 state.presets.splice(i, 1);
	 if (editingPresetIndex === i) editingPresetIndex = -1; else if (editingPresetIndex > i) editingPresetIndex--;
	 scheduleSaveSettings(); renderPresets();
	 if (isPanelOpen($("location-popover"))) renderLocationPopover();
	 showToast(t("preset.deleted", { name: locPresetName }));
	}, { title: t("preset.delete_title"), "aria-label": t("preset.delete_aria", { name: locPresetName }) });
	list.appendChild(el("div", { class: "preset-row" }, selectBtn, el("div", { style: "display:flex;gap:4px;flex-shrink:0;" }, editBtn, delBtn)));
 }
}
/** Render Pinned Tab */
function renderPinnedTab() {
 $("guide-max-pinned").value = String(state.maxPinnedObjects);
 const list = $("pinned-list");
 list.replaceChildren();
 if (!state.pinnedObjects.length) {
	const empty = el("div", { class: "muted-small", style: "padding:8px;" });
	appendTextWithNvEmojis(empty, t("guide.no_pinned"));
	list.appendChild(empty); return;
 }
 for (let i = 0; i < state.pinnedObjects.length; i++) {
	const pin = state.pinnedObjects[i], resolved = renderer._resolveObjEq(pin, snapshot) || pin;
	const h = Number.isFinite(resolved.ra) ? equatorialToHorizontal(resolved.ra, resolved.dec, state.location.lat, state.location.lon, snapshot.date) : null;
	const pinDisp = localizedDisplayName(pin) || pin.name;
	const nameEl = mk("strong"); appendTextWithNvEmojis(nameEl, `📌 ${pinDisp}`);
	const selectBtn = mkBtn("preset-select-btn", [nameEl, mk("div", "muted-small", h ? `${t("ui.alt_short")} ${h.alt.toFixed(0)}° ${localizeCardinal(h.compass)}${h.alt <= 0 ? ` (${t("info.below_horizon")})` : ""}` : t("guide.event_marker"))], () => {
	 const full = findFullObjectForEntry({ key: pin.key || objectKey(pin), ...pin });
	 if (h) slewAndInspect(full, h.az, h.alt, "tonight-panel");
	 else { setPanelOpen($("tonight-panel"), false); openInfoSheet(full); }
	});
	const rmBtn = mkBtn("mini-btn danger", "✕", (ev) => { ev.stopPropagation(); state.pinnedObjects.splice(i, 1); saveObservingLog(); renderPinnedTab(); updateInfoSheet(); showToast(t("guide.unpinned_toast", { name: pinDisp })); }, { title: t("guide.unpin_title"), "aria-label": t("guide.unpin_aria", { name: pinDisp }) });
	list.appendChild(el("div", { class: "preset-row" }, selectBtn, rmBtn));
 }
}
/** Render Tonight And Log */
function renderTonightAndLog() {
	const tc = $("tonight-content"); tc.replaceChildren();
	const { tzOff, tzLbl } = getDisplayTzMeta(snapshot.date);
	if (!packSyncInFlight) setStatusStrip("");
	const addSection = (title) => { const h = mk("h3", null, title); h.style.cssText = "margin:8px 0 2px 0;font-size:12px;color:var(--accent);"; tc.appendChild(h); };
	if (snapshot.moon && snapshot.moonHoriz) {
		addSection(t("guide.sec_solar_system"));
		tc.appendChild(mkItem(`${localizeObjectName({ kind: "moon", name: "Moon" })} (${localizeMoonPhase(snapshot.moon.phaseName)})`, `${t("guide.pct_lit", { pct: Math.round(snapshot.moon.illumination * 100) })} • ${t("ui.alt_short")} ${snapshot.moonHoriz.alt.toFixed(0)}° ${localizeCardinal(snapshot.moonHoriz.compass)}`, () => slewAndInspect({ ...snapshot.moon, kind: "moon" }, snapshot.moonHoriz.az, snapshot.moonHoriz.alt, "tonight-panel")));
	}
	for (const { p, h } of snapshot.planets.map((p) => ({ p, h: equatorialToHorizontal(p.ra, p.dec, state.location.lat, state.location.lon, snapshot.date) })).filter((x) => x.h.alt > 2).sort((a, b) => a.p.mag - b.p.mag)) {
		tc.appendChild(mkItem(`${localizeObjectName(p)} (${t("ui.mag_short")} ${p.mag})`, `${localizeObjectType("Planet")} • ${t("ui.alt_short")} ${h.alt.toFixed(0)}° ${localizeCardinal(h.compass)}`, () => slewAndInspect({ ...p, kind: "planet" }, h.az, h.alt, "tonight-panel")));
	}
	addSection(t("guide.sec_dso"));
	const limMag = snapshot.limiting?.nelm ?? 6.2;
	const topDsos = catalogs.dsos.map((d) => ({ d, h: equatorialToHorizontal(d.ra, d.dec, state.location.lat, state.location.lon, snapshot.date) })).filter((x) => x.h.alt > 12 && (x.d.mag ?? 9) <= limMag + 0.5).sort((a, b) => (a.d.mag ?? 9) - (b.d.mag ?? 9)).slice(0, 8);
	if (!topDsos.length) tc.appendChild(mk("div", "muted-small", t("guide.dso_hint")));
	for (const { d, h } of topDsos) tc.appendChild(mkItem(`${d.messier || d.id}${d.name ? " — " + localizeObjectName(d) : ""}`, `${localizeObjectType(d.type)} • ${t("ui.mag_short")} ${d.mag ?? "?"} • ${t("ui.alt_short")} ${h.alt.toFixed(0)}° ${localizeCardinal(h.compass)}`, () => slewAndInspect(d, h.az, h.alt, "tonight-panel")));
	addSection(t("guide.sec_events", { tz: tzLbl }));
	const nowMs = snapshot.date.getTime(), endMs = nowMs + 45 * 86400000;
	for (const ev of getUnifiedEvents(snapshot.date).filter((ev) => !ev.date || (ev.date.getTime() >= nowMs - 3600000 && ev.date.getTime() <= endMs)).slice(0, 20)) {
		tc.appendChild(mkItem(localizeEventText(ev.name), `${localizeEventType(ev.eventType)}${ev.date ? " • " + formatTzDateTime(ev.date, tzOff) : " • " + t("search.active_now")}`, () => selectEvent(ev, { fromPanelId: "tonight-panel" })));
	}
	renderPinnedTab();
	const lc = $("log-content"); lc.replaceChildren();
	const entries = [...state.log.favorites.map((f) => ({ ...f, badge: t("guide.fav_badge") })), ...state.log.observed.map((o) => ({ ...o, badge: t("guide.obs_badge") }))];
	if (!entries.length) { lc.appendChild(mk("div", "muted-small", t("guide.log_empty"))); return; }
	for (const ent of entries) lc.appendChild(mkItem(localizedDisplayName(findFullObjectForEntry(ent)) || ent.name, `${ent.badge}${ent.date ? " • " + ent.date.slice(0, 10) : ""}`, () => { const full = findFullObjectForEntry(ent), h = equatorialToHorizontal(full.ra, full.dec, state.location.lat, state.location.lon, snapshot.date); slewAndInspect(full, h.az, h.alt, "tonight-panel"); }));
}
/** Sync Time Machine Speed Ui */
function syncTimeMachineSpeedUi() {
	$("tm-play").textContent = !state.timeLive && state.playbackSpeed !== 0 ? t("tm.pause") : t("tm.play");
	$("tm-speed-label").textContent = formatPlaybackSpeed(state.playbackSpeed, { timeLive: state.timeLive });
}
/** Sync Ui Controls */
function syncUiControls() {
	const nv = Boolean(state.toggles.nightVision);
	document.documentElement.classList.toggle("night-vision", nv);
	$("app").classList.toggle("night-vision", nv);
	$("app").classList.toggle("no-animations", state.toggles.uiAnimations === false);
	syncHudLocationLabel();
	$("loc-current-label").textContent = t("loc.active_prefix", { name: localizeLocationString(state.location.name), lat: state.location.lat.toFixed(2), lon: state.location.lon.toFixed(2) });
	updateCitiesHeading();
	const tierEl = $("tier-label");
	if (tierEl) {
		tierEl.replaceChildren();
		if (state.equipmentMode === "long_exposure") tierEl.append(mk("span", "tier-long", t("tier.long_exposure")), mk("span", "tier-short", getActiveLang() === "en" ? "Long Exp" : t("tier.long_exposure")));
		else if (state.equipmentMode === "amateur") tierEl.append(mk("span", "tier-long", t("tier.amateur")), mk("span", "tier-short", getActiveLang() === "en" ? "Bino/Scope" : t("tier.amateur")));
		else tierEl.textContent = t("tier.naked_eye");
	}
	$("btn-tier").classList.toggle("active", state.equipmentMode !== "naked_eye");
	if ($("optics-mode-select")) $("optics-mode-select").value = state.equipmentMode;
	$("btn-const").classList.toggle("active", state.toggles.constellations); $("btn-const").setAttribute("aria-pressed", state.toggles.constellations ? "true" : "false");
	$("btn-horizon").classList.toggle("active", state.toggles.horizon); $("btn-horizon").setAttribute("aria-pressed", state.toggles.horizon ? "true" : "false");
	const anyEnvOn = Boolean(state.toggles.weather || state.toggles.daylight || state.toggles.lightPollution);
	$("btn-env-toggle").classList.toggle("active", anyEnvOn); $("env-toggle-label").textContent = anyEnvOn ? t("dock.filters_on") : t("dock.filters_off");
	$("btn-home").classList.toggle("active", Boolean(state.defaultLocation));
	$("btn-night-vision").classList.toggle("active", nv); $("btn-night-vision").setAttribute("aria-pressed", nv ? "true" : "false");
	$("tog-always-default").checked = Boolean(state.alwaysOpenDefaultLocation);
	renderDefaultLocationUi();
	if (isPanelOpen($("location-popover"))) renderLocationPopover();
	const { tzLbl } = getDisplayTzMeta(snapshot.date);
	if (!packSyncInFlight) setStatusStrip("");
	$("tz-mode-select").value = state.timezoneMode; $("tm-tz-select").value = state.timezoneMode; $("tm-tz-badge").textContent = tzLbl;
	$("tz-custom-row").classList.toggle("hidden", state.timezoneMode !== "custom");
	if ($("tz-custom-input") && document.activeElement !== $("tz-custom-input") && !$("tz-custom-input").value) $("tz-custom-input").value = formatTzLabel(state.customTzOffsetMin, "custom");
	$("tz-active-summary").textContent = `${t("cfg.tz_interface")}: ${tzLbl}`;
	$("bortle-slider").value = String(state.bortle); $("bortle-val").textContent = formatBortleLabel(state.bortle);
	const magDisp = state.manualMagLimit === null || state.manualMagLimit >= 14 ? 14 : state.manualMagLimit;
	$("mag-slider").value = String(magDisp); $("mag-val").textContent = magDisp >= 14 ? t("cfg.mag_auto") : `${magDisp.toFixed(1)}m`;
	$("reticle-select").value = String(state.fovReticleDeg);
	for (const [id, key] of TOGGLE_UI_MAP) $(id).checked = state.toggles[key];
	$("tog-search-hidden").checked = state.showHiddenInSearch;
	$("settings-max-pinned").value = String(state.maxPinnedObjects); $("guide-max-pinned").value = String(state.maxPinnedObjects);
	syncWeatherSummaryOnly(); syncZoomSlider(); syncTimeMachineSpeedUi();
 $("events-age-input").value = String(state.eventsMaxAgeDays ?? 7);
 if ($("tog-events-auto-refresh")) $("tog-events-auto-refresh").checked = Boolean(state.eventsAutoRefresh);
 if (state.dynamicEvents?.updatedAtIso) {
	$("events-status-text").textContent =
	 t("status.events_updated", { date: state.dynamicEvents.updatedAtIso.slice(0, 10), eclipses: t("count.eclipses", { count: (state.dynamicEvents.eclipses || []).length }), comets: t("count.comets", { count: (state.dynamicEvents.comets || []).length }) });
 } else {
	$("events-status-text").textContent = t("cfg.events_offline_full");
 }
 if (isStandalone) {
	syncStandaloneUi({ $, state, catalogs });
 }
 if ($("kin-highlight-bar")) {
	if (state.kinHighlight) {
	 $("kin-highlight-bar").classList.remove("hidden");
	 const hlMeta = [
		state.kinHighlight.location?.name ? localizeLocationString(state.kinHighlight.location.name) : "",
		state.kinHighlight.datetimeIso ? state.kinHighlight.datetimeIso.slice(0, 16).replace("T", " ") + " UTC" : ""
	 ].filter(Boolean).join(" • ");
	 $("kin-highlight-label").textContent = `${t("status.kin_highlight", { name: localizedDisplayName(state.kinHighlight) || state.kinHighlight.name })}${hlMeta ? ` (${hlMeta})` : ""}`;
	} else {
	 $("kin-highlight-bar").classList.add("hidden");
	}
 }
 syncPackActionButtons();
 $("manual-lat").value = state.location.lat.toFixed(2);
 $("manual-lon").value = state.location.lon.toFixed(2);
 kinCompanion?.syncVisibility();
 updateVisChartLegendAndNote();
 refreshMarquees();
}
/** Attach Drag And Resize @param {*} sheet @param {*} handle @param {*} resizer @returns {*} */
function attachDragAndResize(sheet, handle, resizer) {
 let dragging = false, resizing = false, startX = 0, startY = 0, origLeft = 0, origTop = 0, origW = 0, origH = 0;
 const lockBox = () => {
	const r = sheet.getBoundingClientRect();
	sheet.dataset.moved = "1";
	Object.assign(sheet.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, right: "auto", bottom: "auto", margin: "0" });
	return r;
 };
 handle.addEventListener("pointerdown", (ev) => { if (ev.target.closest("button, select, input")) return; dragging = true; handle.setPointerCapture(ev.pointerId); const r = lockBox(); startX = ev.clientX; startY = ev.clientY; origLeft = r.left; origTop = r.top; });
 handle.addEventListener("pointermove", (ev) => {
	if (!dragging) return;
	const maxL = Math.max(8, (window.innerWidth || 390) - sheet.offsetWidth - 8), maxT = Math.max(8, (window.innerHeight || 640) - sheet.offsetHeight - 8);
	sheet.style.left = `${Math.max(8, Math.min(maxL, origLeft + ev.clientX - startX))}px`;
	sheet.style.top = `${Math.max(8, Math.min(maxT, origTop + ev.clientY - startY))}px`;
 });
 const endDrag = () => { dragging = false; };
 handle.addEventListener("pointerup", endDrag); handle.addEventListener("pointercancel", endDrag);
 resizer.addEventListener("pointerdown", (ev) => { ev.stopPropagation(); resizing = true; resizer.setPointerCapture(ev.pointerId); const r = lockBox(); startX = ev.clientX; startY = ev.clientY; origLeft = r.left; origTop = r.top; origW = r.width; origH = r.height; });
 resizer.addEventListener("pointermove", (ev) => {
	if (!resizing) return;
	const maxH = Math.max(220, (window.innerHeight || 640) - origTop - 8);
	if (isRtl()) {
	 const rightEdge = origLeft + origW, maxW = Math.max(260, rightEdge - 8);
	 const nextW = Math.round(Math.max(260, Math.min(maxW, origW + (startX - ev.clientX))));
	 sheet.style.width = `${nextW}px`;
	 sheet.style.left = `${Math.round(rightEdge - nextW)}px`;
	} else {
	 const maxW = Math.max(260, (window.innerWidth || 390) - origLeft - 8);
	 sheet.style.width = `${Math.round(Math.max(260, Math.min(maxW, origW + ev.clientX - startX)))}px`;
	}
	sheet.style.height = `${Math.round(Math.max(220, Math.min(maxH, origH + ev.clientY - startY)))}px`;
	refreshMarquees();
 });
 const endResize = () => { resizing = false; };
 resizer.addEventListener("pointerup", endResize); resizer.addEventListener("pointercancel", endResize);
}
/** Update Ephemeris At @param {*} dt */
function updateEphemerisAt(dt) {
	snapshot.sun = sunPosition(dt);
	snapshot.sunHoriz = equatorialToHorizontal(snapshot.sun.ra, snapshot.sun.dec, state.location.lat, state.location.lon, dt, true, { ofDate: true });
	snapshot.moon = topocentricMoonPosition(dt, state.location.lat, state.location.lon);
	snapshot.moonHoriz = equatorialToHorizontal(snapshot.moon.ra, snapshot.moon.dec, state.location.lat, state.location.lon, dt, true, { ofDate: true });
	snapshot.planets = planetPositions(dt);
	snapshot.solarEclipse = solarEclipseState(dt, state.location.lat, state.location.lon);
	snapshot.lunarEclipse = lunarEclipseState(dt, state.location.lat, state.location.lon);
}
/** Update Map Events At @param {*} dt */
function updateMapEventsAt(dt) {
	const opts = evVisOpts();
	snapshot.mapEvents = state.toggles.events ? getUnifiedEvents(dt).map((ev) => ({ ...ev, ...evaluateEventVisibility(ev, dt, opts) })) : [];
}
/** Refresh Sky Snapshot At @param {*} dt */
function refreshSkySnapshotAt(dt) {
	updateEphemerisAt(dt); unifiedEventsKey = ""; updateMapEventsAt(dt); lastMapEventsMs = performance.now();
}
/** Apply Time Jump @param {*} date */
function applyTimeJump(date) {
	if (!(date instanceof Date) || Number.isNaN(date.getTime())) return;
	state.timeLive = false; state.playbackSpeed = 0; state.fixedTimeMs = date.getTime(); state.sliderBaseMs = date.getTime();
	lastEphemerisMs = 0; lastMapEventsMs = 0; lastHudTimeText = ""; snapshot.date = date;
	$("tm-slider").value = "0"; syncTimeMachineSpeedUi(); selectWeatherForScreenDate(date);
	const tzInfo = getDisplayTzInfo(date), tzLabel = formatTzLabel(tzInfo.offsetMin, tzInfo.fallbackToUtc ? "utc" : state.timezoneMode);
	const txt = `${formatTzDateTime(date, tzInfo.offsetMin)}${state.timezoneMode === "user" ? "" : ` ${tzLabel}`}`;
	if ($("hud-time-text")) $("hud-time-text").textContent = txt;
	lastHudTimeText = txt;
}
/** Jump To Event State @param {*} ev @param {*} targetDate @param {*} bestLoc */
function jumpToEventState(ev, targetDate, bestLoc = null) {
	if (bestLoc) { state.location = { name: bestLoc.label, lat: bestLoc.lat, lon: bestLoc.lon, tz: bestLoc.tz || null }; onLocationChanged(); }
	if (targetDate) applyTimeJump(targetDate);
	const dt = snapshot.date; refreshSkySnapshotAt(dt);
	const freshEv = getUnifiedEvents(dt).find((x) => x.id === ev.id) || ev; state.selectedObject = freshEv;
	const pos = resolveEventPosition(freshEv, dt, state.location);
	if (pos) { const h = equatorialToHorizontal(pos.ra, pos.dec, state.location.lat, state.location.lon, dt); renderer.slewTo(h.az, Math.max(-80, h.alt)); }
	syncUiControls(); updateInfoSheet();
}
/** Jump To Sky Window @param {object} opts */
function jumpToSkyWindow({ date, location, targets } = {}) {
	if (location && Number.isFinite(location.lat) && Number.isFinite(location.lon)) {
		state.location = { name: location.name || t("planner.custom_coords_name", { lat: location.lat.toFixed(2), lon: location.lon.toFixed(2) }), lat: location.lat, lon: location.lon, tz: location.tz || null };
		if (Number.isFinite(location.bortle)) state.bortle = Math.max(1, Math.min(9, Math.round(location.bortle)));
		onLocationChanged();
	}
	if (date) applyTimeJump(date);
	const activeDate = snapshot.date; refreshSkySnapshotAt(activeDate);
	const firstTarget = targets?.[0];
	if (firstTarget) {
		const horiz = Number.isFinite(firstTarget.az) && Number.isFinite(firstTarget.alt) ? firstTarget
			: (Number.isFinite(firstTarget.ra) && Number.isFinite(firstTarget.dec) ? equatorialToHorizontal(firstTarget.ra, firstTarget.dec, state.location.lat, state.location.lon, activeDate) : null);
		if (horiz) renderer.slewTo(horiz.az, Math.max(-80, horiz.alt));
		const resolvedObj = firstTarget.kind === "event"
			? getUnifiedEvents(activeDate).find((ev) => (firstTarget.id && ev.id === firstTarget.id) || ev.name === firstTarget.name)
			: searchObjectsWithFuzzy(firstTarget.name, catalogs, activeDate, { lat: state.location.lat, lon: state.location.lon, showHidden: true, limit: 1 })[0]?.obj;
		if (resolvedObj) { state.selectedObject = resolvedObj; updateInfoSheet(); }
	}
	syncUiControls();
}
/** Build a condensed sky/session context snapshot for the in-screen Kin Companion prompt @returns {obj} Compact context payload including view, optics, toggles, log summary and active reminders */
function buildCondensedSkyContext() {
	const dt = snapshot.date || new Date(), { lat, lon } = state.location;
	const topObjects = [
		...(snapshot.moonHoriz?.alt > 0 ? [{ name: "Moon", kind: "moon", alt: Math.round(snapshot.moonHoriz.alt), az: Math.round(snapshot.moonHoriz.az) }] : []),
		...(snapshot.planets || []).map((p) => ({ name: p.name, kind: "planet", mag: p.mag, ...equatorialToHorizontal(p.ra, p.dec, lat, lon, dt) })).filter((x) => x.alt > 2).slice(0, 4),
		...catalogs.stars.slice(0, 80).map((s) => ({ name: s.name || s.id, kind: "star", mag: s.mag, ...equatorialToHorizontal(s.ra, s.dec, lat, lon, dt) })).filter((x) => x.name && x.alt > 12).slice(0, 5)
	].map((o) => ({ name: o.name, kind: o.kind, mag: o.mag ?? null, alt: Math.round(o.alt), az: Math.round(o.az) }));
	const toggles = {}; for (const k of FILTER_KEYS) toggles[k] = Boolean(state.toggles[k]);
	const sel = state.selectedObject; let selectedInfo = null;
	if (sel) {
		const selPos = sel.kind === "event" ? resolveEventPosition(sel, dt, state.location) : (Number.isFinite(sel.ra) && Number.isFinite(sel.dec) ? { ra: sel.ra, dec: sel.dec } : null);
		const selH = selPos ? equatorialToHorizontal(selPos.ra, selPos.dec, lat, lon, dt, true, { ofDate: sel.kind === "sun" || sel.kind === "moon" }) : null;
		selectedInfo = { name: String(objectDisplayName(sel)).slice(0, 60), kind: sel.kind, ...(sel.type ? { type: sel.type } : {}), ...(sel.con ? { con: sel.con } : {}), ...(Number.isFinite(sel.mag) ? { mag: Number(sel.mag.toFixed(2)) } : {}), ...(selH ? { alt: Math.round(selH.alt), az: Math.round(selH.az) } : {}), ...(sel.summary ? { summary: String(sel.summary).slice(0, 140) } : {}) };
	}
	return {
		location: { name: String(state.location.name || "").slice(0, 60), lat: Number(lat.toFixed(3)), lon: Number(lon.toFixed(3)), bortle: state.bortle, ...(state.location.tz ? { tz: state.location.tz } : {}) },
		timeIso: dt.toISOString(), timeLive: state.timeLive, camera: { az: Math.round(state.camera.az), alt: Math.round(state.camera.alt), fov: Math.round(state.camera.fov) },
		nelm: snapshot.limiting?.nelm ?? 6.2, weather: state.weather ? `${state.weather.cloudCoverPct}% clouds (${state.weather.rating || "Forecast"})` : "off",
		selected: selectedInfo, following: state.followObject ? String(objectDisplayName(state.followObject)).slice(0, 60) : null,
		optics: { mode: state.equipmentMode, bortle: state.bortle, reticle: state.fovReticleDeg, magLimit: state.manualMagLimit }, toggles,
		logSummary: { observedCount: state.log.observed.length, favoritesCount: state.log.favorites.length, pinned: state.pinnedObjects.slice(0, 8).map((p) => String(p.name || "").slice(0, 40)) },
		reminders: (kinCompanion?.getActiveRemindersSummary?.() || []).map((r) => ({ ...r, title: String(r.title || "").slice(0, 50) })),
		topObjects, topEvents: (snapshot.mapEvents || []).filter((e) => e.visible).slice(0, 5).map((e) => ({ name: String(e.name || "").slice(0, 60), type: e.eventType }))
	};
}
/** Capture View Snapshot @param {*} actions @returns {*} */
function captureViewSnapshot(actions = null) {
	const list = Array.isArray(actions) ? actions : (actions ? [actions] : null);
	const needsPin = !list || list.some((a) => String(a?.type || "").toLowerCase() === "pin");
	const needsLog = !list || list.some((a) => String(a?.type || "").toLowerCase() === "log_object");
	return {
		camera: { ...state.camera }, location: { ...state.location }, bortle: state.bortle, equipmentMode: state.equipmentMode, fovReticleDeg: state.fovReticleDeg, manualMagLimit: state.manualMagLimit,
		timeLive: state.timeLive, fixedTimeMs: state.fixedTimeMs, playbackSpeed: state.playbackSpeed, toggles: { ...state.toggles },
		selectedKey: state.selectedObject ? objectKey(state.selectedObject) : null, selectedName: state.selectedObject ? objectDisplayName(state.selectedObject) : null,
		followKey: state.followObject ? objectKey(state.followObject) : null, followName: state.followObject ? objectDisplayName(state.followObject) : null,
		...(needsPin ? { pinnedObjects: state.pinnedObjects.map((p) => ({ ...p })) } : {}),
		...(needsLog ? { log: { observed: state.log.observed.map((o) => ({ ...o })), favorites: state.log.favorites.map((f) => ({ ...f })) } } : {})
	};
}
/** Resolve Snapshot Object @param {*} key @param {*} name @returns {*} */
function resolveSnapshotObject(key, name) {
	if (!key && !name) return null;
	if (key && key.startsWith("event:")) return getUnifiedEvents(snapshot.date).find((e) => e.id === key) || null;
	return name ? (searchObjectsWithFuzzy(name, catalogs, snapshot.date, { lat: state.location.lat, lon: state.location.lon, showHidden: true, limit: 1 })[0]?.obj || null) : null;
}
/** Restore View Snapshot @param {*} snap @returns {Promise<*>} */
async function restoreViewSnapshot(snap) {
	if (!snap) return;
	const selObj = snap.selectedObject || resolveSnapshotObject(snap.selectedKey, snap.selectedName);
	const folObj = snap.followObject || resolveSnapshotObject(snap.followKey, snap.followName);
	Object.assign(state, {
		camera: { ...snap.camera }, location: { ...snap.location }, bortle: snap.bortle,
		...(snap.equipmentMode ? { equipmentMode: snap.equipmentMode } : {}), ...(snap.fovReticleDeg !== undefined ? { fovReticleDeg: snap.fovReticleDeg } : {}), ...(snap.manualMagLimit !== undefined ? { manualMagLimit: snap.manualMagLimit } : {}),
		timeLive: snap.timeLive, fixedTimeMs: snap.fixedTimeMs, playbackSpeed: snap.playbackSpeed, toggles: { ...snap.toggles }, selectedObject: selObj, followObject: folObj
	});
	let logChanged = false;
	if (Array.isArray(snap.pinnedObjects)) { state.pinnedObjects = snap.pinnedObjects.map((p) => ({ ...p })); logChanged = true; }
	if (snap.log && typeof snap.log === "object") { state.log = { observed: Array.isArray(snap.log.observed) ? snap.log.observed.map((o) => ({ ...o })) : state.log.observed, favorites: Array.isArray(snap.log.favorites) ? snap.log.favorites.map((f) => ({ ...f })) : state.log.favorites }; logChanged = true; }
	if (logChanged) { saveObservingLog(); renderPinnedTab(); if (isPanelOpen($("tonight-panel"))) renderTonightAndLog(); if (isPanelOpen($("search-panel")) && state.searchTab === "favorites") renderSearchPanel(); }
	if (Array.isArray(snap.reminderUndos) && snap.reminderUndos.length) await kinCompanion?.undoReminderActions?.(snap.reminderUndos);
	lastEphemerisMs = 0; lastMapEventsMs = 0; scheduleSaveSettings(); syncUiControls();
	if (selObj) updateInfoSheet(); else setPanelOpen($("info-sheet"), false);
}
/** Build Pinned Record @param {*} obj @param {*} pos @returns {*} */
function buildPinnedRecord(obj, pos = null) {
	const p = pos || renderer._resolveObjEq(obj, snapshot) || obj;
	return { key: objectKey(obj), kind: obj.kind, id: obj.id, hip: obj.hip, hr: obj.hr, name: objectDisplayName(obj), planetName: obj.planetName, eventType: obj.eventType, dateIso: obj.dateIso, ...(obj.orbit ? { orbit: obj.orbit } : {}), ra: p.ra, dec: p.dec };
}
/** Mutate Observing List @param {*} listName @param {*} obj @param {*} forceState @returns {*} */
function mutateObservingList(listName, obj, forceState = null) {
	if (!obj || obj.kind === "event") return null;
	const isFav = listName === "favorites", arr = state.log[listName], cap = isFav ? MAX_FAVORITES_LOG : MAX_OBSERVED_LOG;
	const key = objectKey(obj), nm = objectDisplayName(obj), idx = arr.findIndex((x) => x.key === key), wantAdd = forceState === null ? idx < 0 : Boolean(forceState);
	let changed = false;
	if (wantAdd && idx < 0) { if (arr.length >= cap) arr.shift(); arr.push(isFav ? { key, name: nm, ra: obj.ra, dec: obj.dec } : { key, name: nm, ra: obj.ra, dec: obj.dec, date: snapshot.date.toISOString() }); changed = true; }
	else if (!wantAdd && idx >= 0) { arr.splice(idx, 1); changed = true; }
	return { added: wantAdd && idx < 0, changed, name: nm };
}
/** Execute a sanitized UI action emitted by the in-screen Kin Companion @param {obj} act Sanitized action descriptor @returns {Promise<void>} */
async function executeKinUiAction(act) {
	if (!act || !act.type) return;
	const actType = String(act.type).toLowerCase();
	const findTarget = (q, withLim = false) => searchObjectsWithFuzzy(String(q).slice(0, 120), catalogs, snapshot.date, { lat: state.location.lat, lon: state.location.lon, ...(withLim ? { lim: snapshot.limiting } : {}), showHidden: true, limit: 1 })[0];
	if (actType === "slew") { state.followObject = null; if (Number.isFinite(act.fov)) setCameraFov(Math.max(5, Math.min(115, act.fov))); if (Number.isFinite(act.az) && Number.isFinite(act.alt)) renderer.slewTo(((act.az % 360) + 360) % 360, Math.max(-85, Math.min(89, act.alt))); }
	else if (actType === "select_object" && act.query) { const hit = findTarget(act.query, true); if (hit) slewAndInspect(hit.obj, hit.az, hit.alt); }
	else if (actType === "jump_event" && act.query) {
		const ev = searchEvents(getUnifiedEvents(snapshot.date), String(act.query).slice(0, 120), { limit: 1 })[0];
		if (ev) { if (act.bestLocation) { await ensureCitiesLoaded(); const b = findBestViewingLocationAndTime(ev, catalogs.cities); jumpToEventState(ev, b.date, b); } else jumpToEventState(ev, ev.date || snapshot.date); }
	} else if (actType === "set_location") {
		if (Number.isFinite(act.lat) && Number.isFinite(act.lon)) { const lat = Math.max(-90, Math.min(90, act.lat)), lon = Math.max(-180, Math.min(180, act.lon)); state.location = { name: String(act.name || t("planner.custom_coords_name", { lat: lat.toFixed(2), lon: lon.toFixed(2) })).slice(0, 80), lat, lon, tz: null }; onLocationChanged(); }
		else if (act.query || act.name) {
			const rawLoc = String(act.query || act.name).trim(), qLoc = normalizeSearchText(rawLoc);
			if (qLoc === "current") { /* keep active location */ }
			else if (qLoc === "default") {
				const def = state.defaultLocation;
				if (def && Number.isFinite(Number(def.lat)) && Number.isFinite(Number(def.lon))) {
					state.location = { name: def.name || "Default Location", lat: Number(def.lat), lon: Number(def.lon), tz: def.tz || null };
					if (def.lightSettings) applyLightSettings(def.lightSettings);
					else if (Number.isFinite(Number(def.bortle))) state.bortle = Math.max(1, Math.min(9, Math.round(Number(def.bortle))));
					onLocationChanged();
				}
			} else {
				const pHit = findMatchingPreset(state.presets, rawLoc)?.preset || null;
				if (pHit) {
					state.location = { name: pHit.name, lat: Number(pHit.lat), lon: Number(pHit.lon), tz: pHit.tz || null };
					if (pHit.lightSettings) applyLightSettings(pHit.lightSettings);
					else if (Number.isFinite(Number(pHit.bortle))) state.bortle = Math.max(1, Math.min(9, Math.round(Number(pHit.bortle))));
					onLocationChanged();
				} else {
					await ensureCitiesLoaded();
					const c = searchCitiesWithFuzzy(catalogs.cities, rawLoc.slice(0, 120), { limit: 1 }).results[0];
					if (c) { state.location = { name: [c.n, c.s && c.s !== c.n ? c.s : "", c.c].filter(Boolean).join(", "), lat: c.lat, lon: c.lon, tz: c.tz || null }; state.bortle = c.b; onLocationChanged(); }
				}
			}
		}
	} else if (actType === "set_time") {
		if (act.live) { state.timeLive = true; state.fixedTimeMs = null; state.playbackSpeed = 0; lastEphemerisMs = 0; lastMapEventsMs = 0; syncTimeMachineSpeedUi(); }
		else if (act.iso) { const ms = Date.parse(act.iso); if (Number.isFinite(ms)) applyTimeJump(new Date(ms)); }
		syncUiControls();
	} else if (actType === "playback" && Number.isFinite(act.speed)) { if (state.fixedTimeMs === null) state.fixedTimeMs = snapshot.date.getTime(); state.timeLive = false; state.playbackSpeed = Math.max(-86400, Math.min(86400, Number(act.speed))); syncTimeMachineSpeedUi(); }
	else if (actType === "pin") {
		if (act.clearAll === true) { state.pinnedObjects = []; saveObservingLog(); renderPinnedTab(); updateInfoSheet(); }
		else if (act.remove === true && act.query) {
			const qNorm = normalizeSearchText(act.query), hit = findTarget(act.query), targetKey = hit ? objectKey(hit.obj) : "";
			const idx = state.pinnedObjects.findIndex((p) => (targetKey && objectKey(p) === targetKey) || normalizeSearchText(p.name || "") === qNorm || normalizeSearchText(p.name || "").includes(qNorm));
			if (idx >= 0) { state.pinnedObjects.splice(idx, 1); saveObservingLog(); renderPinnedTab(); updateInfoSheet(); }
		} else if (act.query) {
			const hit = findTarget(act.query, true);
			if (hit && state.pinnedObjects.length < state.maxPinnedObjects && !state.pinnedObjects.some((p) => objectKey(p) === objectKey(hit.obj))) { state.pinnedObjects.push(buildPinnedRecord(hit.obj, hit.obj)); saveObservingLog(); renderPinnedTab(); updateInfoSheet(); }
		}
	} else if (actType === "follow") {
		if (act.stop === true) { state.followObject = null; updateInfoSheet(); }
		else if (act.query) { const hit = findTarget(act.query, true); if (hit) { state.followObject = hit.obj; slewAndInspect(hit.obj, hit.az, hit.alt); } }
	} else if (actType === "toggle_filter") {
		for (const k of FILTER_KEYS) if (typeof act[k] === "boolean") state.toggles[k] = act[k];
		if (state.toggles.weather) refreshWeatherDirect(); scheduleSaveSettings(); syncUiControls();
	} else if (actType === "set_optics") {
		if (act.equipmentMode && ["naked_eye", "amateur", "long_exposure"].includes(act.equipmentMode)) state.equipmentMode = act.equipmentMode;
		if (Number.isFinite(act.bortle)) state.bortle = Math.max(1, Math.min(9, Math.round(act.bortle)));
		if (Number.isFinite(act.fovReticleDeg)) state.fovReticleDeg = Math.max(0, Math.min(20, Number(act.fovReticleDeg)));
		if (act.manualMagLimit === null) state.manualMagLimit = null; else if (Number.isFinite(act.manualMagLimit)) state.manualMagLimit = Math.max(1, Math.min(14, Number(act.manualMagLimit)));
		scheduleSaveSettings(); syncUiControls();
	} else if (actType === "log_object" && act.query) {
		const hit = findTarget(act.query);
		if (hit?.obj && hit.obj.kind !== "event") {
			if (typeof act.favorite === "boolean") mutateObservingList("favorites", hit.obj, act.favorite);
			if (typeof act.observed === "boolean") mutateObservingList("observed", hit.obj, act.observed);
			saveObservingLog(); updateInfoSheet();
			if (isPanelOpen($("tonight-panel"))) renderTonightAndLog();
			if (isPanelOpen($("search-panel")) && state.searchTab === "favorites") renderSearchPanel();
		}
	} else if (actType === "manage_reminder") return await kinCompanion?.applyReminderAction?.(act);
	else if (actType === "find_visibility_windows") await visibilityPlanner?.openWithQuery?.(act, { autoScan: true });
}
/** Bind Events */
function bindEvents() {
 const on = (id, ev, fn) => $(id)?.addEventListener(ev, fn);
 const onViewportResize = () => { renderer.resize(); clampInfoSheetToViewport(); refreshMarquees(); };
 window.addEventListener("resize", onViewportResize);
 new ResizeObserver(onViewportResize).observe($("app"));
 attachDragAndResize($("info-sheet"), $("info-drag-handle"), $("info-resize-handle"));
 windowManager.registerWindow($("info-sheet"));
 on("btn-confirm-ok", "click", () => { const m = $("app-confirm-modal"); m?.classList.add("hidden"); m?.setAttribute("aria-hidden", "true"); if (activeConfirmResolve) { const r = activeConfirmResolve; activeConfirmResolve = null; r(true); } });
 on("btn-confirm-cancel", "click", () => { const m = $("app-confirm-modal"); m?.classList.add("hidden"); m?.setAttribute("aria-hidden", "true"); if (activeConfirmResolve) { const r = activeConfirmResolve; activeConfirmResolve = null; r(false); } });
 on("hud-status-strip", "click", () => { if (storageGuard.settingsReadFailed || storageGuard.logReadFailed) retryFailedStateReads(); });
 on("btn-export-copy", "click", async () => { const ta = $("export-modal-text"); if (await copyTextSafe(ta.value)) showToast(t("toast.export_copied")); else { ta.select(); showToast(t("toast.export_copy_manual")); } });
 on("btn-export-close", "click", () => { const m = $("app-export-modal"); m?.classList.add("hidden"); m?.setAttribute("aria-hidden", "true"); });
 // Pointer & touch drag + pinch zoom on HUD canvas
 const canvas = $("hud-canvas"), pointers = new Map();
 let lastPinchDist = null, dragMoved = false, downPos = null;
 canvas.addEventListener("pointerdown", (ev) => {
	canvas.setPointerCapture(ev.pointerId); pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
	if (pointers.size === 1) { dragMoved = false; downPos = { x: ev.clientX, y: ev.clientY }; }
	else if (pointers.size === 2) { const pts = [...pointers.values()]; lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y); }
 });
 canvas.addEventListener("pointermove", (ev) => {
	if (!pointers.has(ev.pointerId)) return;
	const prev = pointers.get(ev.pointerId), dx = ev.clientX - prev.x, dy = ev.clientY - prev.y;
	pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
	if (pointers.size === 1) {
	 if (downPos && Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y) > 6) { dragMoved = true; state.followObject = null; }
	 const degPerPx = state.camera.fov / Math.max(1, Math.min(renderer.width, renderer.height));
	 state.camera.az = (state.camera.az - dx * degPerPx + 360) % 360;
	 state.camera.alt = Math.max(-88, Math.min(88, state.camera.alt + dy * degPerPx));
	 if (dragMoved) showNavTelemetry();
	} else if (pointers.size === 2) {
	 dragMoved = true;
	 const pts = [...pointers.values()], dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
	 if (lastPinchDist && dist > 0) setCameraFov(state.camera.fov * (lastPinchDist / dist));
	 lastPinchDist = dist;
	}
 });
 const clearPointer = (ev) => { pointers.delete(ev.pointerId); if (pointers.size < 2) lastPinchDist = null; };
 canvas.addEventListener("pointercancel", clearPointer);
 canvas.addEventListener("lostpointercapture", clearPointer);
 canvas.addEventListener("pointerup", (ev) => {
	clearPointer(ev);
	if (!dragMoved && pointers.size === 0) {
	 const rect = canvas.getBoundingClientRect(), hit = renderer.hitTest(ev.clientX - rect.left, ev.clientY - rect.top, snapshot);
	 if (hit) openInfoSheet(hit.key ? findFullObjectForEntry(hit) : hit);
	 else { setPanelOpen($("info-sheet"), false); closePopovers(); }
	}
 });
 canvas.addEventListener("wheel", (ev) => { ev.preventDefault(); setCameraFov(state.camera.fov * (ev.deltaY > 0 ? 1.1 : 0.9)); }, { passive: false });
 // Desktop vertical zoom rail (semitransparent at rest, opaque on delayed hover / immediate drag)
 const zoomRail = $("zoom-rail"), zoomSlider = $("zoom-slider");
 let zoomHovering = false, zoomDragging = false;
 const setZoomOpaqueDelayed = () => { clearTimeout(zoomHoverTimer); clearTimeout(zoomFadeTimer); zoomHoverTimer = setTimeout(() => { if (zoomHovering || zoomDragging) zoomRail.classList.add("opaque"); }, 300); };
 const scheduleZoomFade = () => { clearTimeout(zoomHoverTimer); clearTimeout(zoomFadeTimer); zoomFadeTimer = setTimeout(() => { if (!zoomHovering && !zoomDragging) zoomRail.classList.remove("opaque"); }, 1200); };
 zoomRail.addEventListener("pointerenter", () => { zoomHovering = true; setZoomOpaqueDelayed(); });
 zoomRail.addEventListener("pointerleave", () => { zoomHovering = false; scheduleZoomFade(); });
 zoomRail.addEventListener("focusin", () => zoomRail.classList.add("opaque"));
 zoomRail.addEventListener("focusout", () => { zoomHovering = false; scheduleZoomFade(); });
 zoomSlider.addEventListener("pointerdown", () => { zoomDragging = true; clearTimeout(zoomHoverTimer); clearTimeout(zoomFadeTimer); zoomRail.classList.add("opaque"); });
 window.addEventListener("pointerup", () => { if (zoomDragging) { zoomDragging = false; scheduleZoomFade(); } });
 zoomSlider.addEventListener("input", (e) => { zoomRail.classList.add("opaque"); state.camera.fov = Math.max(5, Math.min(115, sliderToFov(e.target.value))); showNavTelemetry(); });
 on("btn-zoom-in", "click", () => { zoomRail.classList.add("opaque"); setCameraFov(state.camera.fov * 0.85); scheduleZoomFade(); });
 on("btn-zoom-out", "click", () => { zoomRail.classList.add("opaque"); setCameraFov(state.camera.fov * 1.18); scheduleZoomFade(); });
 on("btn-zoom-reset", "click", () => { zoomRail.classList.add("opaque"); setCameraFov(72); scheduleZoomFade(); });
 // Full keyboard navigation (arrows pan, PageUp/Down zoom, Home resets zoom, Esc closes)
 window.addEventListener("keydown", (ev) => {
	if (ev.key === "Escape") {
	 if (!$("app-confirm-modal")?.classList.contains("hidden")) { $("btn-confirm-cancel")?.click(); return; }
	 if (!$("app-export-modal")?.classList.contains("hidden")) { $("btn-export-close")?.click(); return; }
	 if (!$("app-import-modal")?.classList.contains("hidden")) { $("btn-import-cancel")?.click(); return; }
	 if (!$("vis-chart-popover").classList.contains("hidden")) { hideVisPopover(); return; }
	 if (isPanelOpen($("location-popover"))) { setPanelOpen($("location-popover"), false); return; }
	 if (isPanelOpen($("time-machine"))) { setPanelOpen($("time-machine"), false); return; }
	 if (visibilityPlanner?.isOpen()) { visibilityPlanner.close(); return; }
	 if (kinCompanion?.isOpen()) { kinCompanion.close(); return; }
	 if (helpWindow && isPanelOpen($("help-window"))) { setPanelOpen($("help-window"), false); return; }
	 if (isPanelOpen($("info-sheet"))) { setPanelOpen($("info-sheet"), false); return; }
	 closeAllDrawers(); return;
	}
	if (ev.target && ev.target.closest("input, textarea, select")) return;
	const panStep = Math.max(1.5, state.camera.fov * 0.08);
	if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") { ev.preventDefault(); state.followObject = null; state.camera.az = (state.camera.az + (ev.key === "ArrowRight" ? panStep : -panStep) + 360) % 360; showNavTelemetry(); }
	else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") { ev.preventDefault(); state.followObject = null; state.camera.alt = Math.max(-88, Math.min(88, state.camera.alt + (ev.key === "ArrowUp" ? panStep : -panStep))); showNavTelemetry(); }
	else if (ev.key === "PageUp") { ev.preventDefault(); setCameraFov(state.camera.fov * 0.85); }
	else if (ev.key === "PageDown") { ev.preventDefault(); setCameraFov(state.camera.fov * 1.18); }
	else if (ev.key === "Home") { ev.preventDefault(); setCameraFov(72); }
 });
 // Top bar buttons
 on("btn-search", "click", () => { closePopovers(); closeAllDrawers("search-panel"); if (window.innerWidth < 600) closeFloatingSheets(); $("search-input").value = state.searchQueries[state.searchTab] || ""; renderSearchPanel(); setPanelOpen($("search-panel"), true); $("search-input").focus(); });
 on("close-search", "click", () => setPanelOpen($("search-panel"), false));
 const switchSearchTab = (tab) => { state.searchQueries[state.searchTab] = $("search-input").value; state.searchTab = tab; if (tab === "favorites") state.favoritesPage = 1; $("search-input").value = state.searchQueries[tab] || ""; renderSearchPanel(); };
 for (const tab of ["objects", "favorites", "events"]) on(`tab-search-${tab}`, "click", () => switchSearchTab(tab));
 on("search-input", "input", () => { state.searchQueries[state.searchTab] = $("search-input").value; state.favoritesPage = 1; renderSearchPanel(); });
 on("search-clear", "click", () => { $("search-input").value = ""; state.searchQueries[state.searchTab] = ""; state.favoritesPage = 1; renderSearchPanel(); });
 on("tog-search-hidden", "change", (e) => { state.showHiddenInSearch = e.target.checked; renderSearchPanel(); });
 on("events-filter-span", "change", (e) => {
	state.eventsFilterSpan = e.target.value;
	if (state.eventsFilterSpan === "custom") {
	 if (!$("events-filter-date").value) $("events-filter-date").value = toDatetimeInputInTz(snapshot.date, getDisplayTzOffsetMinutes()).slice(0, 10);
	 state.eventsFilterDate = $("events-filter-date").value;
	 if (!$("events-filter-end").value) $("events-filter-end").value = toDatetimeInputInTz(new Date(snapshot.date.getTime() + 30 * 86400000), getDisplayTzOffsetMinutes()).slice(0, 10);
	 state.eventsFilterEnd = $("events-filter-end").value;
	}
	renderSearchPanel();
 });
 on("events-filter-date", "change", (e) => { state.eventsDateEdited = true; state.eventsFilterDate = e.target.value; renderSearchPanel(); });
 on("events-filter-end", "change", (e) => { state.eventsFilterEnd = e.target.value; renderSearchPanel(); });
 on("btn-events-reset-date", "click", () => {
	state.eventsDateEdited = false; state.eventsFilterDate = "";
	if (state.eventsFilterSpan === "custom") { state.eventsFilterSpan = "30d"; $("events-filter-span").value = "30d"; }
	renderSearchPanel();
 });
 on("btn-location", "click", () => {
	const pop = $("location-popover"), open = !isPanelOpen(pop);
	closePopovers("location-popover"); closeAllDrawers();
	if (open) { ensureCitiesLoaded(); $("loc-pop-input").value = ""; renderLocationPopover(); setPanelOpen(pop, true); $("loc-pop-input").focus(); }
	else setPanelOpen(pop, false);
 });
 on("loc-pop-close", "click", () => setPanelOpen($("location-popover"), false));
 on("loc-pop-input", "input", () => renderLocationPopover());
 on("loc-pop-clear", "click", () => { $("loc-pop-input").value = ""; renderLocationPopover(); $("loc-pop-input").focus(); });
 on("btn-loc-pop-manage", "click", () => { setPanelOpen($("location-popover"), false); openConfigPanel("location"); });
 on("btn-settings", "click", () => openConfigPanel("settings"));
 on("btn-open-help", "click", () => { if (window.innerWidth < 600) setPanelOpen($("config-panel"), false); helpWindow?.open(); });
 on("close-config", "click", () => setPanelOpen($("config-panel"), false));
 on("tab-cfg-settings", "click", () => openConfigPanel("settings"));
 on("tab-cfg-location", "click", () => openConfigPanel("location"));
 on("btn-home", "click", () => { if (!state.defaultLocation) { showToast(t("toast.no_default_loc")); return; } applyLocationEntry(state.defaultLocation, t("toast.snapped_home")); });
 on("btn-night-vision", "click", () => { state.toggles.nightVision = !state.toggles.nightVision; scheduleSaveSettings(); syncUiControls(); });
 // Time Machine & Timezone controls
 const setFixedTime = (ms, resetSlider = true) => {
	state.timeLive = false; state.playbackSpeed = 0; state.fixedTimeMs = ms; lastEphemerisMs = 0;
	if (resetSlider) { state.sliderBaseMs = ms; $("tm-slider").value = "0"; }
	syncTimeMachineSpeedUi(); selectWeatherForScreenDate(new Date(ms)); syncWeatherSummaryOnly();
 };
 on("btn-time", "click", () => {
	const bar = $("time-machine"), open = !isPanelOpen(bar);
	closePopovers("time-machine"); closeAllDrawers(); setPanelOpen(bar, open);
	if (open) { syncTimeMachineSpeedUi(); if (document.activeElement !== $("tm-datetime")) $("tm-datetime").value = toDatetimeInputInTz(snapshot.date, getDisplayTzOffsetMinutes()); }
 });
 on("tm-close", "click", () => setPanelOpen($("time-machine"), false));
 on("tm-now", "click", () => {
	const now = new Date();
	state.timeLive = true; state.fixedTimeMs = null; state.playbackSpeed = 0; state.sliderBaseMs = now.getTime();
	snapshot.date = now; lastEphemerisMs = 0; lastHudTimeText = ""; $("tm-slider").value = "0";
	const tzInfo = getDisplayTzInfo(now), tzOff = tzInfo.offsetMin, tzLbl = formatTzLabel(tzOff, tzInfo.fallbackToUtc ? "utc" : state.timezoneMode);
	const liveClock = formatTzDateTime(now, tzOff, { includeDate: false, includeTime: true });
	$("hud-time-text").textContent = state.timezoneMode === "user" ? `${t("hud.live")} • ${liveClock}` : `${t("hud.live")} • ${liveClock} ${tzLbl}`;
	syncTimeMachineSpeedUi(); selectWeatherForScreenDate(now); syncUiControls();
 });
 on("tm-slider", "input", (e) => { if (state.timeLive) state.sliderBaseMs = Date.now(); setFixedTime(state.sliderBaseMs + Number(e.target.value) * 60000, false); });
 on("tm-datetime", "change", (e) => { const d = parseDatetimeInputInTz(e.target.value, getDisplayTzOffsetMinutes()); if (d) setFixedTime(d.getTime(), true); });
 on("tm-play", "click", () => { if (state.fixedTimeMs === null) state.fixedTimeMs = snapshot.date.getTime(); state.timeLive = false; state.playbackSpeed = state.playbackSpeed === 0 ? 900 : 0; syncTimeMachineSpeedUi(); });
 on("tm-fwd", "click", () => { if (state.fixedTimeMs === null) state.fixedTimeMs = snapshot.date.getTime(); state.timeLive = false; state.playbackSpeed = stepPlaybackSpeed(state.playbackSpeed, 1); syncTimeMachineSpeedUi(); });
 on("tm-rev", "click", () => { if (state.fixedTimeMs === null) state.fixedTimeMs = snapshot.date.getTime(); state.timeLive = false; state.playbackSpeed = stepPlaybackSpeed(state.playbackSpeed, -1); syncTimeMachineSpeedUi(); });
 const handleTzModeChange = (mode) => {
	state.timezoneMode = mode;
	if (mode === "location" && !isReliableIanaTz(state.location?.tz)) ensureLocationTimezone(true);
	scheduleSaveSettings(); syncUiControls();
	if (isPanelOpen($("time-machine"))) $("tm-datetime").value = toDatetimeInputInTz(snapshot.date, getDisplayTzOffsetMinutes());
	if (state.selectedObject) updateInfoSheet();
 };
 on("tz-mode-select", "change", (e) => handleTzModeChange(e.target.value));
 on("tm-tz-select", "change", (e) => { if (e.target.value === "custom") { handleTzModeChange("custom"); openConfigPanel("settings"); $("tz-custom-input").focus(); } else handleTzModeChange(e.target.value); });
 on("tz-custom-apply", "click", () => {
	const mins = parseCustomTzString($("tz-custom-input").value);
	if (mins === null) { showToast(t("toast.tz_invalid")); return; }
	state.timezoneMode = "custom"; state.customTzOffsetMin = mins; scheduleSaveSettings(); syncUiControls();
	if (state.selectedObject) updateInfoSheet();
	showToast(t("toast.tz_set", { tz: formatTzLabel(mins, "custom") }));
 });
 // Quick bottom bar (3-state optics cycle synced with #optics-mode-select)
 const setOpticsMode = (mode) => {
	state.equipmentMode = mode; scheduleSaveSettings(); syncUiControls();
	if (state.selectedObject) updateInfoSheet();
	showToast(mode === "long_exposure" ? t("toast.optics_long_exposure") : mode === "amateur" ? t("toast.optics_amateur") : t("toast.optics_naked_eye"));
 };
 on("btn-tier", "click", () => { const order = ["naked_eye", "amateur", "long_exposure"]; setOpticsMode(order[(order.indexOf(state.equipmentMode) + 1) % order.length]); });
 on("optics-mode-select", "change", (e) => setOpticsMode(e.target.value));
 on("btn-const", "click", () => { state.toggles.constellations = !state.toggles.constellations; scheduleSaveSettings(); syncUiControls(); });
 on("btn-horizon", "click", () => { state.toggles.horizon = !state.toggles.horizon; scheduleSaveSettings(); syncUiControls(); });
 on("btn-env-toggle", "click", () => {
	const nextVal = !Boolean(state.toggles.weather || state.toggles.daylight || state.toggles.lightPollution);
	state.toggles.weather = state.toggles.daylight = state.toggles.lightPollution = nextVal;
	if (nextVal) refreshWeatherDirect(); else state.weather = null;
	scheduleSaveSettings(); syncUiControls();
	showToast(nextVal ? t("toast.filters_enabled") : t("toast.filters_disabled"));
 });
 // Observing Guide & Kin Companion drawers
 on("btn-tonight", "click", () => { closePopovers(); closeAllDrawers("tonight-panel"); if (window.innerWidth < 600) closeFloatingSheets(); renderTonightAndLog(); setPanelOpen($("tonight-panel"), true); });
 on("btn-planner", "click", () => { closePopovers(); closeAllDrawers(); visibilityPlanner?.open("finder"); });
 on("btn-kin-companion", "click", () => { closePopovers(); closeAllDrawers(); kinCompanion?.open("messages"); });
 on("btn-info-find-windows", "click", () => { if (state.selectedObject) visibilityPlanner?.openForSubject(state.selectedObject); });
 on("btn-info-ask-kin", "click", () => { if (state.selectedObject) kinCompanion?.openForSubject(state.selectedObject); });
 on("btn-info-remind-kin", "click", () => { if (state.selectedObject) kinCompanion?.openReminderForSubject(state.selectedObject); });
 on("tog-kin-integration", "change", (e) => { state.toggles.kinIntegration = e.target.checked; scheduleSaveSettings(); syncUiControls(); });
 on("btn-open-help-guide", "click", () => { if (window.innerWidth < 600) setPanelOpen($("tonight-panel"), false); helpWindow?.open(); });
 on("close-tonight", "click", () => setPanelOpen($("tonight-panel"), false));
 const switchGuideTab = (tabName) => {
	for (const n of ["tonight", "pinned", "log"]) { $(`tab-${n}`).classList.toggle("active", tabName === n); $(`${n}-content`).classList.toggle("hidden", tabName !== n); }
	if (tabName === "pinned") renderPinnedTab();
 };
 for (const n of ["tonight", "pinned", "log"]) on(`tab-${n}`, "click", () => switchGuideTab(n));
 const updateMaxPinned = (rawVal) => { state.maxPinnedObjects = Math.max(1, Math.min(50, parseInt(rawVal, 10) || 10)); scheduleSaveSettings(); syncUiControls(); };
 on("settings-max-pinned", "change", (e) => updateMaxPinned(e.target.value));
 on("guide-max-pinned", "change", (e) => updateMaxPinned(e.target.value));
 on("btn-clear-all-pinned", "click", async () => {
	if (!state.pinnedObjects.length) { showToast(t("toast.no_pins_clear")); return; }
	if (!(await showConfirmDialog({ title: t("toast.clear_pins_title"), message: t("toast.clear_pins_msg", { count: state.pinnedObjects.length }), confirmLabel: t("toast.clear_pins_btn"), danger: true }))) return;
	state.pinnedObjects = []; saveObservingLog(); renderPinnedTab(); updateInfoSheet(); showToast(t("toast.cleared_pins"));
 });
 // Kin Highlight actions
 on("btn-kin-slew", "click", () => {
	const hl = state.kinHighlight;
	if (!hl) return;
	if (hl.location && Number.isFinite(hl.location.lat) && Number.isFinite(hl.location.lon)) {
	 state.location = { name: String(hl.location.name || t("planner.custom_coords_name", { lat: hl.location.lat.toFixed(2), lon: hl.location.lon.toFixed(2) })).slice(0, 80), lat: Math.max(-90, Math.min(90, hl.location.lat)), lon: Math.max(-180, Math.min(180, hl.location.lon)), tz: hl.location.tz || null };
	 if (Number.isFinite(hl.location.bortle)) state.bortle = Math.max(1, Math.min(9, Math.round(hl.location.bortle)));
	 onLocationChanged();
	}
	let targetDate = snapshot.date;
	if (hl.datetimeIso) { const ms = Date.parse(hl.datetimeIso); if (Number.isFinite(ms)) { targetDate = new Date(ms); applyTimeJump(targetDate); syncUiControls(); } }
	const h = equatorialToHorizontal(hl.ra, hl.dec, state.location.lat, state.location.lon, targetDate);
	slewAndInspect(hl, h.az, h.alt);
 });
 on("btn-kin-dismiss", "click", () => { state.kinHighlight = null; writeKinFile("state/kin_highlight.json", {}); syncUiControls(); });
 // Object / Event Info Sheet actions
 on("close-info", "click", () => setPanelOpen($("info-sheet"), false));
 on("vis-chart-details", "toggle", () => { if ($("vis-chart-details").open) loadOrRenderVisibilityChart(); else hideVisPopover(); });
 // Visibility Chart Hover & Tap inspection (preserves native contextmenu!)
 const visCanvas = $("vis-chart-canvas");
 visCanvas.addEventListener("pointermove", (ev) => {
	if (ev.pointerType === "touch" || popoverPinned || !lastVisChartData) return;
	const cell = getChartCellFromPoint(visCanvas, ev.clientX, ev.clientY, lastVisChartData);
	if (cell) showVisPopoverAt(cell.week, cell.slot); else hideVisPopover();
 });
 visCanvas.addEventListener("pointerleave", (ev) => { if (ev.pointerType !== "touch" && !popoverPinned) hideVisPopover(); });
 visCanvas.addEventListener("click", (ev) => { if (!lastVisChartData) return; const cell = getChartCellFromPoint(visCanvas, ev.clientX, ev.clientY, lastVisChartData); if (cell) { popoverPinned = true; showVisPopoverAt(cell.week, cell.slot); } });
 on("vis-pop-close", "click", (ev) => { ev.stopPropagation(); hideVisPopover(); });
 document.addEventListener("click", (ev) => { if (!$("vis-chart-popover").classList.contains("hidden") && !ev.target.closest(".vis-chart-wrap")) hideVisPopover(); });
 // Visibility Chart Downloads (CSV / JSON / PNG)
 const downloadVisExport = async (ext, getBody) => {
	if (!lastVisChartData || !state.selectedObject) return;
	const slug = objectDisplayName(state.selectedObject).toLowerCase().replace(/[^a-z0-9]+/g, "_"), body = await getBody();
	if (!body) { showToast(t("chart.export_error")); return; }
	const filename = `stargazer_${slug}_${lastVisChartData.year}.${ext}`, res = await saveKinFile(filename, body);
	if (res.ok) showToast(t("chart.export_saved", { ext: ext.toUpperCase() }));
	else if (typeof body === "string") showExportFallbackModal({ filename, content: body });
	else showToast(t("chart.export_unavailable"));
 };
 const visExportOpts = () => ({ locationName: state.location.name, tzLabel: formatTzLabel(getDisplayTzOffsetMinutes(), state.timezoneMode) });
 on("btn-vis-csv", "click", () => downloadVisExport("csv", () => buildVisibilityChartCsv(state.selectedObject, lastVisChartData, visExportOpts())));
 on("btn-vis-json", "click", () => downloadVisExport("json", () => buildVisibilityChartJson(state.selectedObject, lastVisChartData, visExportOpts())));
 on("btn-vis-png", "click", () => downloadVisExport("png", () => new Promise((resolve) => {
	const src = $("vis-chart-canvas"), out = mk("canvas");
	out.width = src.width * 2; out.height = src.height * 2 + 56;
	const octx = out.getContext("2d"), nv = Boolean(state.toggles.nightVision);
	octx.fillStyle = nv ? "#1a0404" : "#0b1224"; octx.fillRect(0, 0, out.width, out.height);
	const fontFam = getCanvasFontFamily();
	octx.fillStyle = nv ? "#ff9988" : "#f1f5f9"; octx.font = `600 13px ${fontFam}`;
	octx.fillText(`${localizedDisplayName(state.selectedObject)} — ${localizeLocationString(state.location.name)} (${lastVisChartData.year})`, 14, 22);
	octx.drawImage(src, 0, 30, out.width, src.height * 2); octx.font = `11px ${fontFam}`;
	const legCols = nv ? [["#dc2626", t("chart.png_visible_lp")], ["#991b1b", t("chart.png_no_lp")], ["#3f1212", t("chart.png_horizon")]] : [["#facc15", t("chart.png_visible_lp")], ["#3b82f6", t("chart.png_no_lp")], ["#475569", t("chart.png_horizon")]];
	legCols.forEach(([col, lbl], i) => { const lx = 14 + i * 205; octx.fillStyle = col; octx.fillRect(lx, out.height - 18, 10, 10); octx.fillStyle = nv ? "#c87a7a" : "#94a3b8"; octx.fillText(lbl, lx + 15, out.height - 9); });
	out.toBlob((blob) => resolve(blob), "image/png");
 })));
 on("btn-info-jump-event", "click", () => { const ev = state.selectedObject; if (!ev || ev.kind !== "event" || !ev.date) return; jumpToEventState(ev, ev.date); showToast(t("toast.jumped_to", { name: localizeEventText(ev.name) })); });
 on("btn-info-jump-event-loc", "click", () => { const ev = state.selectedObject; if (!ev || ev.kind !== "event") return; const best = findBestViewingLocationAndTime(ev, catalogs.cities); jumpToEventState(ev, best.date, best); showToast(t("toast.jumped_to", { name: localizeLocationString(best.label) })); });
 on("btn-info-follow", "click", () => {
	if (!state.selectedObject) return;
	if (state.followObject && objectKey(state.followObject) === objectKey(state.selectedObject)) state.followObject = null;
	else { state.followObject = state.selectedObject; showToast(t("toast.following", { name: localizedDisplayName(state.selectedObject) })); }
	updateInfoSheet();
 });
 on("btn-info-pin", "click", () => {
	if (!state.selectedObject) return;
	const obj = state.selectedObject, key = objectKey(obj), idx = state.pinnedObjects.findIndex((p) => objectKey(p) === key);
	if (idx >= 0) { state.pinnedObjects.splice(idx, 1); showToast(t("toast.unpinned", { name: localizedDisplayName(obj) })); }
	else {
	 if (state.pinnedObjects.length >= state.maxPinnedObjects) { showToast(t("toast.pin_limit", { max: state.maxPinnedObjects })); return; }
	 state.pinnedObjects.push(buildPinnedRecord(obj)); showToast(t("toast.pinned", { name: localizedDisplayName(obj) }));
	}
	saveObservingLog(); renderPinnedTab(); updateInfoSheet();
 });
 const toggleLogBtn = (listName, addKey, rmKey) => {
	const res = mutateObservingList(listName, state.selectedObject);
	if (!res) return;
	showToast(t(res.added ? addKey : rmKey, { name: localizedDisplayName(state.selectedObject) || res.name }));
	saveObservingLog(); updateInfoSheet();
	if (isPanelOpen($("tonight-panel"))) renderTonightAndLog();
	if (isPanelOpen($("search-panel")) && state.searchTab === "favorites") renderSearchPanel();
 };
 on("btn-info-fav", "click", () => toggleLogBtn("favorites", "toast.fav_added", "toast.fav_removed"));
 on("btn-info-obs", "click", () => toggleLogBtn("observed", "toast.obs_added", "toast.obs_removed"));
 on("btn-info-wiki", "click", async () => {
	if (!state.selectedObject) return;
	const name = objectDisplayName(state.selectedObject), tr = lookupTriviaForObject(state.selectedObject);
	const rawSlug = String(tr?.w || name.replace(/\s+/g, "_")).replace(/^\/+/, "").split(/[?#]/)[0];
	const safeSlug = rawSlug.split("/").filter((s) => s && s !== "." && s !== "..").map((s) => encodeURIComponent(decodeURIComponent(s.replace(/%(?![0-9A-Fa-f]{2})/g, "%25")))).join("/");
	if (!safeSlug) return;
	if (!(await openExternalUrl(getLocalizedWikiUrl(safeSlug, state.selectedObject)))) { updateInfoSheet(); showToast(t("info.wiki_cancelled")); }
 });
 on("btn-info-simbad", "click", async () => {
	if (!state.selectedObject) return;
	const ident = state.selectedObject.messier || (state.selectedObject.hip ? `HIP ${state.selectedObject.hip}` : objectDisplayName(state.selectedObject));
	if (!(await openExternalUrl(`https://simbad.cfa.harvard.edu/simbad/sim-id?Ident=${encodeURIComponent(ident)}`))) { updateInfoSheet(); showToast(t("info.wiki_cancelled")); }
 });
 on("btn-report-bug", "click", async () => {
	if (!(await openExternalUrl("https://github.com/tbpaolini/stargazer/issues/new"))) showToast(t("info.wiki_cancelled"));
 });
 // Location & Default Location & Presets bindings
 on("city-search-input", "input", (e) => renderCityResults(e.target.value));
 on("btn-apply-coords", "click", () => {
	const lat = parseFloat($("manual-lat").value), lon = parseFloat($("manual-lon").value);
	if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
	 showToast(t("toast.invalid_coords")); return;
	}
	state.location = { name: t("planner.custom_coords_name", { lat: lat.toFixed(2), lon: lon.toFixed(2) }), lat, lon, tz: null };
	onLocationChanged(); showToast(`${t("ui.location_prefix")}: ${localizeLocationString(state.location.name)}`);
 });
 const mkLocSnapshot = (name) => ({ name, lat: state.location.lat, lon: state.location.lon, tz: state.location.tz || null, bortle: state.bortle, lightSettings: currentLightSettingsSnapshot() });
 on("btn-set-default-loc", "click", () => { state.defaultLocation = mkLocSnapshot(state.location.name); scheduleSaveSettings(); syncUiControls(); showToast(t("status.default_loc_set", { name: localizeLocationString(state.location.name) })); });
 on("btn-clear-default-loc", "click", async () => {
	if (!state.defaultLocation) return;
	const ok = await showConfirmDialog({ title: t("toast.clear_default_title"), message: t("toast.clear_default_msg", { name: localizeLocationString(state.defaultLocation.name) }), confirmLabel: t("toast.clear_default_btn"), danger: true });
	if (!ok) return;
	state.defaultLocation = null; state.alwaysOpenDefaultLocation = false; editingDefaultLights = false; scheduleSaveSettings(); syncUiControls(); showToast(t("toast.default_cleared"));
 });
 on("tog-always-default", "change", (e) => { state.alwaysOpenDefaultLocation = e.target.checked; scheduleSaveSettings(); });
 on("btn-edit-default-light", "click", () => { editingDefaultLights = !editingDefaultLights; renderDefaultLocationUi(); });
 on("def-bortle-slider", "input", (e) => { $("def-bortle-val").textContent = formatBortleLabel(e.target.value); });
 on("def-mag-slider", "input", (e) => { const v = Number(e.target.value); $("def-mag-val").textContent = v >= 14 ? t("loc.mag_auto_short") : `${v.toFixed(1)}m`; });
 on("btn-save-default-light", "click", () => {
	if (!state.defaultLocation) return;
	const b = Number($("def-bortle-slider").value), m = Number($("def-mag-slider").value);
	state.defaultLocation.bortle = b;
	state.defaultLocation.lightSettings = { bortle: b, lightPollution: $("def-tog-lp").checked, daylight: $("def-tog-daylight").checked, weather: $("def-tog-weather").checked, manualMagLimit: m >= 14 ? null : m };
	editingDefaultLights = false; scheduleSaveSettings(); syncUiControls(); showToast(t("toast.default_lights_saved"));
 });
 on("btn-cancel-default-light", "click", () => { editingDefaultLights = false; renderDefaultLocationUi(); });
 on("btn-save-preset", "click", () => {
	const customName = ($("preset-name-input").value.trim() || state.location.name).slice(0, 60);
	const idx = state.presets.findIndex((p) => p.name.toLowerCase() === customName.toLowerCase()), entry = mkLocSnapshot(customName);
	if (idx >= 0) { state.presets[idx] = entry; showToast(t("preset.updated", { name: customName })); }
	else {
	 if (state.presets.length >= MAX_PRESETS) { showToast(t("toast.preset_limit", { max: MAX_PRESETS })); return; }
	 state.presets.push(entry); showToast(t("toast.preset_saved", { name: customName }));
	}
	state.location.name = customName; $("preset-name-input").value = ""; scheduleSaveSettings(); syncUiControls(); renderPresets();
 });
 // Settings bindings
 on("bortle-slider", "input", (e) => { state.bortle = Number(e.target.value); scheduleSaveSettings(); syncUiControls(); });
 on("mag-slider", "input", (e) => { const v = Number(e.target.value); state.manualMagLimit = v >= 14 ? null : v; scheduleSaveSettings(); syncUiControls(); });
 on("reticle-select", "change", (e) => { state.fovReticleDeg = Number(e.target.value); scheduleSaveSettings(); });
 for (const [id, key] of TOGGLE_UI_MAP) {
	on(id, "change", (e) => {
	 state.toggles[key] = e.target.checked; scheduleSaveSettings(); syncUiControls();
	 if (key === "weather") { if (e.target.checked) refreshWeatherDirect(); else { state.weather = null; syncWeatherSummaryOnly(); } }
	});
 }
 on("lang-select", "change", (e) => {
  state.language = e.target.value || "auto";
  scheduleSaveSettings();
  applyLanguageSelection(state.language, { silent: false, autoDownload: true });
 });
 on("const-name-mode-select", "change", (e) => {
  state.constellationNames = e.target.value === "latin" ? "latin" : "local";
  setConstellationNameMode(state.constellationNames);
  scheduleSaveSettings();
  if (state.selectedObject && isPanelOpen($("info-sheet"))) updateInfoSheet();
 });
 on("btn-download-all-langs", "click", () => { downloadAllLanguagePacksUi(); });
 on("btn-clear-langs", "click", () => { clearDownloadedLanguagePacksUi(); });
 on("events-age-input", "change", (e) => { state.eventsMaxAgeDays = Math.max(1, Math.min(90, parseInt(e.target.value, 10) || 7)); scheduleSaveSettings(); syncUiControls(); });
 on("tog-events-auto-refresh", "change", (e) => { state.eventsAutoRefresh = e.target.checked; scheduleSaveSettings(); syncUiControls(); });
 bindBackupControls({ $, applyLoadedSettingsDoc, applyLoadedLogDoc, backfillLocationTimezones, syncUiControls, showConfirmDialog, showExportFallbackModal, showToast, getPlanner: () => visibilityPlanner, getCompanion: () => kinCompanion, isStandalone });
 on("btn-refresh-events", "click", async () => {
	if (eventsRefreshInFlight) return;
	eventsRefreshInFlight = true;
	syncPackActionButtons();
	showToast(t("toast.events_updating"));
	try {
	 $("events-status-text").textContent = t("toast.events_updating");
	 state.dynamicEvents = isStandalone
		? await refreshStandaloneEvents({ force: true, maxAgeDays: state.eventsMaxAgeDays, allowAuto: true, current: state.dynamicEvents })
		: await submitMailboxJob("refresh_events", { force: true, maxAgeDays: state.eventsMaxAgeDays }, (p) => { $("events-status-text").textContent = p.detail; });
	 unifiedEventsKey = ""; lastMapEventsMs = 0; syncUiControls(); showToast(t("toast.events_updated"));
	} catch (err) { $("events-status-text").textContent = t("toast.events_failed", { err: err.message }); showToast(err.message); }
	finally { eventsRefreshInFlight = false; syncPackActionButtons(); }
 });
 on("tog-custom-pack-url", "change", (e) => { state.packSource.useCustomBaseUrl = e.target.checked; scheduleSaveSettings(); syncUiControls(); });
 on("pack-url-input", "input", (e) => { state.packSource.customBaseUrl = e.target.value.trim(); scheduleSaveSettings(); });
 on("btn-download-pack", "click", () => verifyAndSyncPackFiles({ autoDownload: true, refreshRemoteManifest: Boolean(state.packSource?.useCustomBaseUrl && state.packSource?.customBaseUrl), silent: false }));
 on("btn-remove-pack", "click", async () => {
	if (packSyncInFlight || packOpState) return;
	const ok = await showConfirmDialog({ title: t("toast.packs_delete_title"), message: t("toast.packs_delete_msg"), confirmLabel: t("toast.packs_delete_btn"), danger: true });
	if (!ok || packSyncInFlight || packOpState) return;
	$("pack-delete-confirm")?.classList.add("hidden");
	packOpState = "deleting";
	syncPackActionButtons();
	$("pack-status-text").textContent = t("toast.packs_deleting"); setStatusStrip(t("toast.packs_deleting"));
	showToast(t("toast.packs_deleting"));
	try {
	 await submitMailboxJob("remove_amateur_pack", {});
	 state.packStatus = { installed: false }; applyVerifiedPackTexts({}); syncUiControls(); renderCityResults($("city-search-input").value);
	 showToast(t("toast.packs_deleted"));
	} catch (err) { $("pack-status-text").textContent = t("toast.delete_failed", { err: err.message }); showToast(t("toast.delete_failed", { err: err.message })); }
	finally { packOpState = null; syncPackActionButtons(); setStatusStrip(""); }
 });
 window.addEventListener("pagehide", flushPendingSaves);
 document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushPendingSaves(); });
}
let lastFrameMs = performance.now();
let lastEphemerisMs = 0;
let lastMapEventsMs = 0;
let lastInfoTickMs = 0;
/** Tick @param {*} nowMs */
function tick(nowMs) {
 if (document.hidden) { lastFrameMs = nowMs; requestAnimationFrame(tick); return; }
 try {
	const dtSec = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
	lastFrameMs = nowMs;
	let simDate;
	if (state.timeLive) simDate = new Date();
	else {
	 if (state.fixedTimeMs === null || !Number.isFinite(state.fixedTimeMs)) state.fixedTimeMs = Date.now();
	 if (state.playbackSpeed !== 0) {
		const clampedSpeed = Math.max(-86400, Math.min(86400, Number(state.playbackSpeed) || 0));
		state.fixedTimeMs = Math.max(-8e15, Math.min(8e15, state.fixedTimeMs + clampedSpeed * 1000 * dtSec));
	 }
	 simDate = new Date(state.fixedTimeMs);
	}
	snapshot.date = simDate;
	const ephemInterval = Math.abs(state.playbackSpeed) > 60 ? 80 : 400;
	if (!snapshot.sunHoriz || nowMs - lastEphemerisMs >= ephemInterval) {
	 lastEphemerisMs = nowMs;
	 updateEphemerisAt(simDate);
	 selectWeatherForScreenDate(simDate);
	 const curCloud = state.toggles.weather && state.weather ? Math.round(state.weather.cloudCoverPct) : null;
	 if (curCloud !== lastHudCloudPct) { syncHudLocationLabel(); syncWeatherSummaryOnly(); }
	 const prevWarn = state.tzFallbackWarn, { tzOff, tzLbl } = getDisplayTzMeta(simDate);
	 if (state.tzFallbackWarn !== prevWarn && !packSyncInFlight) setStatusStrip("");
	 const liveClock = formatTzDateTime(simDate, tzOff, { includeDate: false, includeTime: true });
	 const nextTimeTxt = state.timeLive
		? (state.timezoneMode === "user" ? `${t("hud.live")} • ${liveClock}` : `${t("hud.live")} • ${liveClock} ${tzLbl}`)
		: `${formatTzDateTime(simDate, tzOff)}${state.timezoneMode === "user" ? "" : ` ${tzLbl}`}`;
	 if (nextTimeTxt !== lastHudTimeText) { $("hud-time-text").textContent = nextTimeTxt; lastHudTimeText = nextTimeTxt; refreshMarquees(); }
	 if (isPanelOpen($("time-machine")) && document.activeElement !== $("tm-datetime")) {
		const formatted = toDatetimeInputInTz(simDate, tzOff);
		if ($("tm-datetime").value !== formatted) $("tm-datetime").value = formatted;
	 }
	 // Evaluate active/visible map events (throttled to 1s during fast playback)
	 const mapEvInterval = Math.abs(state.playbackSpeed) > 60 ? 1000 : 400;
	 if (nowMs - lastMapEventsMs >= mapEvInterval || !snapshot.mapEvents) { lastMapEventsMs = nowMs; updateMapEventsAt(simDate); }
	 if (state.selectedObject && (state.timeLive || state.playbackSpeed !== 0) && nowMs - lastInfoTickMs >= 1000) { lastInfoTickMs = nowMs; updateInfoSheet(); }
	}
	renderer.renderFrame(nowMs, snapshot);
 } catch (err) {
	if (!tick._errLogged) { tick._errLogged = true; console.error("Stargazer render frame error:", err); }
 } finally {
	requestAnimationFrame(tick);
 }
}
/** Ensure Events Up To Date On Boot @returns {Promise<*>} */
async function ensureEventsUpToDateOnBoot() {
 if (isStandalone) {
	try {
	 const refreshedEvents = await refreshStandaloneEvents({ force: false, maxAgeDays: state.eventsMaxAgeDays, allowAuto: state.eventsAutoRefresh, current: state.dynamicEvents });
	 if (refreshedEvents && typeof refreshedEvents === "object") { state.dynamicEvents = refreshedEvents; unifiedEventsKey = ""; syncUiControls(); }
	} catch {}
	return;
 }
 if (!isEmbeddedInKindroid()) return;
 const ver = Number(state.dynamicEvents?.version || 0), ageMs = Date.now() - Number(state.dynamicEvents?.updatedAtMs || 0);
 if (ver >= 2 && Number.isFinite(ageMs) && ageMs < Math.max(1, Number(state.eventsMaxAgeDays || 7)) * 86400000) return;
 try {
	const res = await submitMailboxJob("refresh_events", { force: ver < 2, maxAgeDays: state.eventsMaxAgeDays });
	if (res && typeof res === "object") { state.dynamicEvents = res; unifiedEventsKey = ""; syncUiControls(); }
 } catch {}
}

/* === Language Pack Selection, On-Demand Download & Caching === */
let langSyncInFlight = false;
let cachedLangCodes = new Set();

/** Format Bytes Short @param {*} bytes @returns {*} */
function formatBytesShort(bytes) {
 const n = Number(bytes) || 0;
 if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
 return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** Populate Language Select */
function populateLanguageSelect() {
 const sel = $("lang-select");
 if (!sel) return;
 const avail = getAvailableLanguageCodes();
 const detected = resolveLanguageCode("auto", avail);
 const detMeta = getLanguageMeta(detected);
 sel.replaceChildren();
 const optAuto = document.createElement("option");
 optAuto.value = "auto";
 optAuto.textContent = t("cfg.language_auto", { resolved: detMeta.nativeName });
 sel.appendChild(optAuto);
 for (const code of avail) {
  const meta = getLanguageMeta(code);
  const opt = document.createElement("option");
  opt.value = code;
  opt.textContent = meta.nativeName;
  sel.appendChild(opt);
 }
 sel.value = avail.includes(state.language) ? state.language : "auto";
}

/** Sync Language Ui */
function syncLanguageUi() {
 populateLanguageSelect();
 const modeSel = $("const-name-mode-select");
 if (modeSel) modeSel.value = state.constellationNames === "latin" ? "latin" : "local";
 const statusEl = $("lang-pack-status");
 const dlAllBtn = $("btn-download-all-langs");
 const clearBtn = $("btn-clear-langs");
 const packCodes = Object.keys(PACK_CONFIG?.languages || {});
 if (dlAllBtn) dlAllBtn.classList.toggle("hidden", packCodes.length === 0);
 if (clearBtn) clearBtn.classList.toggle("hidden", cachedLangCodes.size === 0);
 if (statusEl) {
  const active = getActiveLang();
  if (packCodes.length === 0) {
   statusEl.textContent = t("cfg.lang_status_bundled");
  } else if (active === DEFAULT_LANG) {
   statusEl.textContent = cachedLangCodes.size > 0
    ? `${t("cfg.lang_status_bundled")} ${t("cfg.lang_installed_summary", { count: cachedLangCodes.size })}`
    : t("cfg.lang_status_bundled");
  } else {
   const spec = PACK_CONFIG.languages?.[active];
   const sz = formatBytesShort(spec?.gzBytes || 0);
   statusEl.textContent = cachedLangCodes.size >= packCodes.length
    ? t("cfg.lang_all_installed", { count: packCodes.length })
    : `${t("cfg.lang_status_cached", { size: sz })} (${cachedLangCodes.size}/${packCodes.length})`;
  }
 }
 syncPackActionButtons();
}

/** Refresh Cached Language List @returns {Promise<*>} */
async function refreshCachedLanguageList() {
 const packCodes = Object.keys(PACK_CONFIG?.languages || {});
 if (packCodes.length === 0) { cachedLangCodes = new Set(); return; }
 if (typeof listCachedStandaloneLanguages === "function") {
  cachedLangCodes = new Set(await listCachedStandaloneLanguages());
  return;
 }
 if (isEmbeddedInKindroid()) {
  const stRes = await readKinJson("packs/lang_status.json");
  if (stRes?.ok && Array.isArray(stRes.data?.installed)) {
   cachedLangCodes = new Set(stRes.data.installed.filter((c) => packCodes.includes(c)));
  }
 }
}

/** Load Kindroid Language Pack @param {*} code @param {object} opts2 @returns {Promise<*>} */
async function loadKindroidLanguagePack(code, { autoDownload = true } = {}) {
 const spec = PACK_CONFIG?.languages?.[code];
 if (!spec) return { ok: false, error: t("cfg.lang_unsupported") };
 const rd = await readPackTextBrowser(spec.targetPath);
 if (rd.status === "ok" && (await verifyTextIntegrityBrowser(rd.text, spec))) {
  cachedLangCodes.add(code);
  return { ok: true, data: JSON.parse(rd.text), cached: true };
 }
 if (!autoDownload || !isEmbeddedInKindroid()) return { ok: false, error: t("cfg.lang_not_downloaded") };
 const meta = getLanguageMeta(code);
 setStatusStrip(t("cfg.lang_status_downloading", { lang: meta.nativeName }));
 await submitMailboxJob("download_language", {
  code,
  useCustomBaseUrl: Boolean(state.packSource?.useCustomBaseUrl && state.packSource?.customBaseUrl),
  baseUrl: state.packSource?.customBaseUrl || ""
 }, (p) => { if (p?.detail) setStatusStrip(p.detail); });
 const rd2 = await readPackTextBrowser(spec.targetPath);
 if (rd2.status === "ok" && (await verifyTextIntegrityBrowser(rd2.text, spec))) {
  cachedLangCodes.add(code);
  return { ok: true, data: JSON.parse(rd2.text), cached: false };
 }
 return { ok: false, error: t("cfg.lang_verify_failed") };
}

/** Apply Language Selection @param {*} settingVal @param {object} opts2 @returns {Promise<*>} */
async function applyLanguageSelection(settingVal, { silent = false, autoDownload = true } = {}) {
 if (langSyncInFlight || langOpState) return false;
 const avail = getAvailableLanguageCodes();
 const target = resolveLanguageCode(settingVal, avail);
 if (target === DEFAULT_LANG) {
  setActiveLanguagePack(DEFAULT_LANG, null);
  tDom(document);
  syncUiControls();
  syncLanguageUi();
  if (state.selectedObject && isPanelOpen($("info-sheet"))) updateInfoSheet();
  if (isPanelOpen($("search-panel"))) renderSearchPanel();
  refreshMarquees();
  if (!silent) showToast(t("cfg.lang_toast_applied", { lang: "English" }));
  return true;
 }
 langSyncInFlight = true;
 langOpState = { kind: "switching" };
 syncPackActionButtons();
 const meta = getLanguageMeta(target);
 try {
  if (!silent && !cachedLangCodes.has(target)) showToast(t("cfg.lang_switching_toast", { lang: meta.nativeName }));
  setStatusStrip(t("status.loading_language", { lang: meta.nativeName }));
  let res;
  if (typeof loadStandaloneLanguagePack === "function") {
   res = await loadStandaloneLanguagePack(target);
  } else {
   res = await loadKindroidLanguagePack(target, { autoDownload });
  }
  if (res?.ok && res.data) {
   cachedLangCodes.add(target);
   setActiveLanguagePack(target, res.data);
   tDom(document);
   syncUiControls();
   syncLanguageUi();
   if (state.selectedObject && isPanelOpen($("info-sheet"))) updateInfoSheet();
   refreshMarquees();
   if (!silent) showToast(res.cached ? t("cfg.lang_toast_applied", { lang: meta.nativeName }) : t("cfg.lang_toast_downloaded", { lang: meta.nativeName }));
   return true;
  }
  if (!silent) showToast(t("cfg.lang_toast_failed", { lang: meta.nativeName, error: res?.error || t("bridge.offline_unreach") }));
  return false;
 } catch (err) {
  if (!silent) showToast(t("cfg.lang_toast_failed", { lang: meta.nativeName, error: err?.message || t("bridge.unknown_err") }));
  return false;
 } finally {
  setStatusStrip("");
  langSyncInFlight = false;
  langOpState = null;
  syncLanguageUi();
 }
}

/** Download All Language Packs Ui @returns {Promise<*>} */
async function downloadAllLanguagePacksUi() {
 const packCodes = Object.keys(PACK_CONFIG?.languages || {});
 if (packCodes.length === 0 || langSyncInFlight || langOpState) return;
 langSyncInFlight = true;
 langOpState = { kind: "downloading_all", done: 0, total: packCodes.length };
 syncPackActionButtons();
 showToast(t("cfg.lang_download_start_toast"));
 try {
  if (typeof downloadAllStandaloneLanguages === "function") {
   const res = await downloadAllStandaloneLanguages((done, total) => {
    langOpState = { kind: "downloading_all", done, total };
    syncPackActionButtons();
    setStatusStrip(t("cfg.lang_downloading_all", { done, total }));
   });
   for (const c of res.downloaded || []) cachedLangCodes.add(c);
   const doneCnt = cachedLangCodes.size;
   const reportedFailed = Array.isArray(res.failed) ? res.failed.length : 0;
   const failed = Math.max(reportedFailed, Math.max(0, packCodes.length - doneCnt));
   if (failed > 0) showToast(t("cfg.lang_download_partial_toast", { done: doneCnt, total: packCodes.length, failed }));
   else showToast(t("cfg.lang_all_installed", { count: cachedLangCodes.size }));
  } else if (isEmbeddedInKindroid()) {
   const res = await submitMailboxJob("download_all_languages", {
    useCustomBaseUrl: Boolean(state.packSource?.useCustomBaseUrl && state.packSource?.customBaseUrl),
    baseUrl: state.packSource?.customBaseUrl || ""
   }, (p) => {
    if (p?.detail) {
     setStatusStrip(p.detail);
     const m = String(p.detail).match(/(\d+)\s*\/\s*(\d+)/);
     if (m) { langOpState = { kind: "downloading_all", done: Number(m[1]), total: Number(m[2]) }; syncPackActionButtons(); }
    }
   });
   for (const c of res?.installed || []) cachedLangCodes.add(c);
   const doneCnt = Array.isArray(res?.installed) ? res.installed.length : cachedLangCodes.size;
   const reportedFailed = Array.isArray(res?.failed) ? res.failed.length : (Number(res?.failedCount) || 0);
   const failed = Math.max(reportedFailed, Math.max(0, packCodes.length - doneCnt));
   if (failed > 0) showToast(t("cfg.lang_download_partial_toast", { done: doneCnt, total: packCodes.length, failed }));
   else showToast(t("cfg.lang_all_installed", { count: cachedLangCodes.size }));
  }
 } catch (err) {
  showToast(t("cfg.lang_toast_failed", { lang: t("debug.all"), error: err?.message || t("bridge.unknown_err") }));
 } finally {
  setStatusStrip("");
  langSyncInFlight = false;
  langOpState = null;
  syncLanguageUi();
 }
}

/** Clear Downloaded Language Packs Ui @returns {Promise<*>} */
async function clearDownloadedLanguagePacksUi() {
 if (langSyncInFlight || langOpState) return;
 const ok = await showConfirmDialog({ title: t("cfg.lang_clear_title"), message: t("cfg.lang_clear_msg"), confirmLabel: t("cfg.lang_clear_btn"), danger: true });
 if (!ok || langSyncInFlight || langOpState) return;
 langSyncInFlight = true;
 langOpState = { kind: "removing" };
 syncPackActionButtons();
 showToast(t("cfg.lang_clearing_toast"));
 try {
  if (typeof clearCachedStandaloneLanguages === "function") {
   await clearCachedStandaloneLanguages();
  } else if (isEmbeddedInKindroid()) {
   await submitMailboxJob("remove_language", {});
  }
  cachedLangCodes = new Set();
  if (getActiveLang() !== DEFAULT_LANG) {
   state.language = "en";
   scheduleSaveSettings();
   setActiveLanguagePack(DEFAULT_LANG, null);
   tDom(document);
   syncUiControls();
  }
  showToast(t("cfg.lang_cleared_toast"));
 } catch (err) {
  showToast(err?.message || t("toast.lang_clear_failed"));
 } finally {
  langSyncInFlight = false;
  langOpState = null;
  syncLanguageUi();
 }
}

/** Init Language On Boot @returns {Promise<*>} */
async function initLanguageOnBoot() {
 setConstellationNameMode(state.constellationNames === "latin" ? "latin" : "local");
 await refreshCachedLanguageList();
 syncLanguageUi();
 const target = resolveLanguageCode(state.language || "auto");
 if (target !== DEFAULT_LANG) {
  await applyLanguageSelection(state.language || "auto", { silent: true, autoDownload: true });
 } else {
  tDom(document);
  refreshMarquees();
 }
}

/** Boot @returns {Promise<*>} */
async function boot() {
 renderer = new SkyRenderer($("gl-canvas"), $("hud-canvas"), state);
 loadCoreCatalogsSync(); bindEvents(); await loadSavedOrSampleState(); backfillLocationTimezones();
 renderer.uploadStars(catalogs.stars);
 const uiHost = { makeDraggableResizable: attachDragAndResize, windowManager, setPanelOpen, isPanelOpen, closeAllDrawers, closeFloatingSheets, showConfirmDialog, showToast, openExternalUrl, canOpenExternalLinks };
 const dataHost = { ...uiHost, getState: () => state, getCatalogs: () => catalogs, ensureCitiesLoaded, getUnifiedEvents, getSnapshotDate: () => snapshot.date, captureViewSnapshot, restoreViewSnapshot, showExportFallbackModal };
 kinCompanion = createKinCompanion({ ...dataHost, getSkyContext: buildCondensedSkyContext, executeUiAction: executeKinUiAction });
 visibilityPlanner = createVisibilityPlanner({ ...dataHost, jumpToSkyWindow, getWeatherPayload: () => state.weatherPayload, pickHourlyWeather, getDisplayTzInfo });
 helpWindow = createHelpWindow(uiHost);
 syncUiControls();
 const hasFreshBootWeather = Boolean(state.weather && state.weatherPayload && (!state.timeLive || Date.now() - Number(state.weatherPayload.fetchedAtMs || 0) < 45 * 60000));
 if (state.toggles.weather && !hasFreshBootWeather) refreshWeatherDirect();
 if (!isReliableIanaTz(state.location?.tz)) ensureLocationTimezone();
 requestAnimationFrame(tick);
 // Non-blocking boot discovery & pack sync
 visibilityPlanner?.init(); kinCompanion?.init();
 initLanguageOnBoot().finally(() => verifyAndSyncPackFiles({ autoDownload: true, silent: true }).finally(() => ensureEventsUpToDateOnBoot()));
}
boot();
