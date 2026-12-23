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
 bvToRgb,
 BORTLE_LABELS
} from "./astro.js";
import { PACK_CONFIG } from "./pack_config.js";
import { STARS_CORE_TSV } from "./data_stars.js";
import { DSO_CORE_TSV } from "./data_dso.js";
import { CONSTELLATIONS } from "./data_constellations.js";
import { CITIES_CORE } from "./data_cities.js";
import { TRIVIA } from "./data_trivia.js";
import {
 getObjectAliases,
 normalizeSearchText,
 searchCitiesWithFuzzy,
 searchObjectsWithFuzzy
} from "./search_utils.js";
import {
 isReliableIanaTz,
 resolveTzInfo,
 formatTzLabel,
 parseCustomTzString,
 formatDateTimeInTz,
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
 refreshStandaloneEvents,
 bindStandaloneControls,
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
 objectKey,
 objectDisplayName,
 isAllowedCustomPackUrl,
 TM_SPEEDS,
 formatPlaybackSpeed,
 stepPlaybackSpeed,
 FILTER_KEYS,
 mk,
 lonDeltaDeg,
 parseCoordQuery,
 copyTextSafe,
 appendTextWithNvEmojis
} from "./shared_utils.js";
import { SkyRenderer } from "./renderer.js";
import { createKinCompanion } from "./visibility_planner_ui.js";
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
 weatherPayload: null,
 weatherHistoryCache: {},
 weather: null,
 weatherHistStatus: "",
 dynamicEvents: null,
 packStatus: { installed: false },
 packSource: {
	useCustomBaseUrl: false,
	customBaseUrl: ""
 },
 showHiddenInSearch: false,
 searchTab: "objects",
 eventsDateEdited: false,
 eventsFilterSpan: "30d",
 eventsFilterDate: "",
 eventsFilterEnd: "",
 favoritesPage: 1,
 configTab: "settings",
 pinnedObjects: [],
 log: { favorites: [], observed: [] }
};
const catalogs = {
 stars: [],
 dsos: [],
 constellations: [],
 cities: [],
 comets: [],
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
 solarEclipse: null,
 dsos: [],
 constellations: [],
 mapEvents: [],
 limiting: null
};
const $ = (id) => document.getElementById(id);
const mkItem = (titleTxt, subTxt, onClick, rightTxt = null, cls = "list-item") => {
 const row = mk("div", cls), left = mk("div"), tEl = mk("strong");
 appendTextWithNvEmojis(tEl, titleTxt);
 left.append(tEl, mk("div", "muted-small", subTxt));
 if (rightTxt !== null) row.append(left, mk("span", "muted-small", rightTxt));
 else row.appendChild(left);
 makeKeyboardActivatable(row);
 row.addEventListener("click", onClick);
 return row;
};
const TOGGLE_UI_MAP = [
 ["tog-lp", "lightPollution"], ["tog-daylight", "daylight"], ["tog-weather", "weather"],
 ["tog-const", "constellations"], ["tog-const-lbl", "constellationLabels"], ["tog-star-lbl", "starLabels"],
 ["tog-dsos", "dsos"], ["tog-mw", "milkyWay"], ["tog-horizon", "horizon"],
 ["tog-sun", "sun"], ["tog-moon", "moon"], ["tog-planets", "planets"],
 ["tog-events", "events"], ["tog-event-anim", "eventAnimations"], ["tog-ui-anim", "uiAnimations"], ["tog-pinned", "pinnedMarkers"],
 ["tog-altaz", "altAzGrid"], ["tog-eq", "eqGrid"], ["tog-ecliptic", "ecliptic"]
];
let renderer;
let toastTimer;
let telemetryTimer;
let zoomHoverTimer;
let zoomFadeTimer;
let histFetchTimer;
let histFetchSeq = 0;
let packSyncInFlight = false;
let editingPresetIndex = -1;
let editingDefaultLights = false;
let lastVisChartData = null;
let popoverPinned = false;
let activeHighlightCell = null;
let unifiedEventsCache = [];
let unifiedEventsKey = "";
let lastHudCloudPct = null;
let lastHudTimeText = "";
let kinCompanion = null;
let helpWindow = null;
function syncHudLocationLabel() {
 const pct = state.toggles.weather && state.weather ? Math.round(state.weather.cloudCoverPct) : null;
 lastHudCloudPct = pct;
 const wTxt = pct !== null ? ` • ${pct}% clouds` : "";
 $("hud-loc-text").textContent = `${state.location.name} • B${state.bortle}${wTxt}`;
}
function compassFromAz(az) {
 const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
 return dirs[Math.round(((az % 360) + 360) % 360 / 45) % 8];
}
function getDisplayTzInfo(refDate = snapshot.date) {
 return resolveTzInfo(state.timezoneMode, state.customTzOffsetMin, state.location?.tz, refDate);
}
const getDisplayTzOffsetMinutes = (refDate = snapshot.date) => getDisplayTzInfo(refDate).offsetMin;
const TZ_FALLBACK_MSG = "Location timezone unavailable — showing UTC";
let tzLookupKey = "", tzLookupInFlight = false;
const lonDiffDeg = lonDeltaDeg;
const nearLoc = (a, lat, lon, eps) => a && Number.isFinite(a.lat) && Number.isFinite(a.lon) && Math.abs(a.lat - lat) < eps && lonDiffDeg(a.lon, lon) < eps;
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
const formatBortleLabel = (b) => `${b} — ${BORTLE_LABELS[Math.max(1, Math.min(9, Math.round(b || 3)))] || ""}`;
function backfillLocationTimezones() {
 let changed = false;
 for (const loc of [state.location, state.defaultLocation, ...(state.presets || []), ...(state.recentLocations || [])]) {
	if (loc && !isReliableIanaTz(loc.tz)) {
	 const tz = findNearestCityTz(loc.lat, loc.lon);
	 if (tz) { loc.tz = tz; changed = true; }
	}
 }
 if (changed) scheduleSaveSettings();
}
function applyResolvedTz(lat, lon, tz) {
 for (const x of [state.location, state.defaultLocation, ...(state.presets || []), ...(state.recentLocations || [])]) {
	if (nearLoc(x, lat, lon, 0.01)) x.tz = tz;
 }
 scheduleSaveSettings();
 syncUiControls();
 if (state.selectedObject) updateInfoSheet();
}
async function ensureLocationTimezone(force = false) {
 const loc = state.location;
 if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon) || isReliableIanaTz(loc.tz)) return;
 const localTz = findNearestCityTz(loc.lat, loc.lon);
 if (localTz) { applyResolvedTz(loc.lat, loc.lon, localTz); return; }
 const key = `${loc.lat.toFixed(3)},${loc.lon.toFixed(3)}`;
 if (!force && (tzLookupInFlight || tzLookupKey === key)) return;
 tzLookupKey = key;
 tzLookupInFlight = true;
 try {
	let tz = null;
	if (isEmbeddedInKindroid()) {
	 const res = await submitMailboxJob("lookup_timezone", { lat: loc.lat, lon: loc.lon });
	 tz = isReliableIanaTz(res?.timezone) ? res.timezone.trim() : null;
	} else {
	 const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${loc.lat.toFixed(3)}&longitude=${loc.lon.toFixed(3)}&timezone=auto&forecast_days=1`);
	 if (res.ok) {
		const json = await res.json();
		tz = isReliableIanaTz(json?.timezone) ? json.timezone.trim() : null;
	 }
	}
	if (tz && nearLoc(state.location, loc.lat, loc.lon, 0.01)) applyResolvedTz(loc.lat, loc.lon, tz);
 } catch {} finally { tzLookupInFlight = false; }
}
function recordRecentLocation() {
 const loc = state.location;
 if (!loc || !Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) return;
 const entry = {
	name: loc.name,
	lat: Number(loc.lat.toFixed(4)),
	lon: Number(loc.lon.toFixed(4)),
	tz: loc.tz || null,
	bortle: state.bortle,
	lightSettings: currentLightSettingsSnapshot()
 };
 state.recentLocations = [
	entry,
	...(state.recentLocations || []).filter(
	 (r) => !(r.name === entry.name || (Math.abs(r.lat - entry.lat) < 0.02 && Math.abs(r.lon - entry.lon) < 0.02))
	)
 ].slice(0, 5);
}
function onLocationChanged() {
 recordRecentLocation();
 state.weatherPayload = null;
 state.weather = null;
 tzLookupKey = "";
 scheduleSaveSettings();
 syncUiControls();
 refreshWeatherDirect();
 ensureLocationTimezone();
}
function makeKeyboardActivatable(el) {
 el.tabIndex = 0;
 el.setAttribute("role", "button");
 el.addEventListener("keydown", (ev) => {
	if (ev.key === "Enter" || ev.key === " ") {
	 if (ev.target !== el && ev.target.closest("button, input, select")) return;
	 ev.preventDefault();
	 el.click();
	}
 });
}
function setStatusStrip(text) {
 const el = $("hud-status-strip");
 const effective = text || (state.tzFallbackWarn ? TZ_FALLBACK_MSG : "");
 if (!effective) {
	el.textContent = "";
	el.classList.add("hidden");
 } else {
	el.textContent = effective;
	el.classList.remove("hidden");
 }
}
/* Desktop-Style Window Z-Index Manager & Custom Modals */
/** Create a shared z-index stacking manager covering floating windows, detached boxes and bubbles @param {obj} [opts] Stacking range opts @returns {{registerWindow:Function,unregisterWindow:Function,bringToFront:Function}} Window manager API */
function createWindowManager({ baseZ = 45, maxZ = 75 } = {}) {
 const wins = new Map();
 let topZ = baseZ;
 const normalize = () => {
	const ordered = [...wins.keys()].sort((a, b) => (Number(a.style.zIndex) || baseZ) - (Number(b.style.zIndex) || baseZ));
	topZ = baseZ;
	for (const el of ordered) el.style.zIndex = String(++topZ);
 };
 const bringToFront = (el) => {
	if (!el) return;
	if (topZ >= maxZ) normalize();
	el.style.zIndex = String(++topZ);
 };
 const registerWindow = (el) => {
	if (!el || wins.has(el)) return;
	const onFocus = () => bringToFront(el);
	el.addEventListener("pointerdown", onFocus, true);
	el.addEventListener("focusin", onFocus, true);
	wins.set(el, onFocus);
	bringToFront(el);
 };
 const unregisterWindow = (el) => {
	const fn = wins.get(el);
	if (!fn) return;
	el.removeEventListener("pointerdown", fn, true);
	el.removeEventListener("focusin", fn, true);
	wins.delete(el);
 };
 return { registerWindow, unregisterWindow, bringToFront };
}
const windowManager = createWindowManager({ baseZ: 45, maxZ: 75 });
let activeConfirmResolve = null;
/** Open a custom in-app confirmation dialog (never using window.confirm/alert) @param {obj} [opts] Dialog text and labels @returns {Promise<bool>} True if confirmed, false if cancelled/dismissed */
function showConfirmDialog({ title = "Confirm", message = "Are you sure?", confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false } = {}) {
 const modal = $("app-confirm-modal");
 if (!modal) return Promise.resolve(false);
 if (activeConfirmResolve) { activeConfirmResolve(false); activeConfirmResolve = null; }
 $("confirm-modal-title").textContent = String(title);
 $("confirm-modal-msg").textContent = String(message);
 const okBtn = $("btn-confirm-ok");
 okBtn.textContent = String(confirmLabel);
 okBtn.className = `mini-btn ${danger ? "danger" : "accent"}`;
 $("btn-confirm-cancel").textContent = String(cancelLabel);
 modal.classList.remove("hidden");
 modal.setAttribute("aria-hidden", "false");
 okBtn.focus();
 return new Promise((resolve) => { activeConfirmResolve = resolve; });
}
/** Open the export fallback modal displaying selectable text and a Copy button when `{ kin:"save" }` fails or is unavailable @param {obj} opts Export file payload @param {str} opts.filename Export filename @param {str} opts.content Full text/JSON content @returns {void} */
function showExportFallbackModal({ filename = "export.txt", content = "" } = {}) {
 const modal = $("app-export-modal");
 if (!modal) return;
 $("export-modal-title").textContent = `Download Unavailable — ${filename}`;
 const ta = $("export-modal-text");
 ta.value = String(content || "");
 modal.classList.remove("hidden");
 modal.setAttribute("aria-hidden", "false");
 ta.focus();
}
const PANEL_TRIGGER_MAP = {
 "search-panel": "btn-search",
 "location-popover": "btn-location",
 "time-machine": "btn-time",
 "config-panel": "btn-settings",
 "tonight-panel": "btn-tonight",
 "kin-panel": "btn-kin-companion"
};
function isPanelOpen(el) {
 return Boolean(el && el.classList.contains("is-open"));
}
function setPanelOpen(el, open) {
 if (!el) return;
 const isPassive = el.id === "toast" || el.id === "nav-telemetry";
 if (!open && !isPassive && document.activeElement && el.contains(document.activeElement)) {
	document.activeElement.blur();
 }
 el.classList.toggle("is-open", Boolean(open));
 el.setAttribute("aria-hidden", open ? "false" : "true");
 if (!isPassive) el.inert = !open;
 const trigId = PANEL_TRIGGER_MAP[el.id];
 if (trigId && $(trigId)) $(trigId).setAttribute("aria-expanded", open ? "true" : "false");
}
function showToast(msg) {
 const el = $("toast");
 el.textContent = msg;
 setPanelOpen(el, true);
 clearTimeout(toastTimer);
 toastTimer = setTimeout(() => setPanelOpen(el, false), 3200);
}
function showNavTelemetry() {
 const el = $("nav-telemetry");
 if (!el) return;
 const az = ((state.camera.az % 360) + 360) % 360;
 const alt = state.camera.alt;
 const fov = state.camera.fov;
 el.textContent = `Az ${az.toFixed(1)}° (${compassFromAz(az)}) • Alt ${alt >= 0 ? "+" : ""}${alt.toFixed(1)}° • FoV ${fov.toFixed(1)}°`;
 setPanelOpen(el, true);
 clearTimeout(telemetryTimer);
 telemetryTimer = setTimeout(() => setPanelOpen(el, false), 1800);
}
function fovToSlider(fov) {
 const clamped = Math.max(5, Math.min(115, fov));
 return Math.round((Math.log(clamped / 115) / Math.log(5 / 115)) * 100);
}
function sliderToFov(val) {
 const t = Math.max(0, Math.min(100, Number(val))) / 100;
 return 115 * Math.pow(5 / 115, t);
}
function syncZoomSlider() {
 const sl = $("zoom-slider");
 if (sl && document.activeElement !== sl) {
	sl.value = String(fovToSlider(state.camera.fov));
 }
}
function setCameraFov(nextFov, { showHud = true } = {}) {
 state.camera.fov = Math.max(5, Math.min(115, nextFov));
 syncZoomSlider();
 if (showHud) showNavTelemetry();
}
let marqueeRafPending = false;
function refreshMarquees() {
 if (marqueeRafPending) return;
 marqueeRafPending = true;
 requestAnimationFrame(() => {
	marqueeRafPending = false;
	const wraps = document.querySelectorAll(".marquee-wrap");
	const measurements = [];
	for (const wrap of wraps) {
	 const inner = wrap.querySelector(".marquee-inner");
	 if (!inner) continue;
	 measurements.push({ wrap, overflow: inner.scrollWidth - wrap.clientWidth, width: wrap.clientWidth });
	}
	for (const { wrap, overflow, width } of measurements) {
	 const prev = Number(wrap.dataset.mOv || 0);
	 if (overflow > 3 && width > 0) {
		if (Math.abs(overflow - prev) > 1 || !wrap.classList.contains("is-overflowing")) {
		 wrap.dataset.mOv = String(overflow);
		 wrap.style.setProperty("--marquee-dist", `${-overflow}px`);
		 wrap.style.setProperty("--marquee-dur", `${Math.max(5.5, 3.2 + overflow / 34).toFixed(2)}s`);
		 wrap.classList.add("is-overflowing");
		}
	 } else if (wrap.classList.contains("is-overflowing") || prev !== 0) {
		wrap.dataset.mOv = "0";
		wrap.classList.remove("is-overflowing");
		wrap.style.removeProperty("--marquee-dist");
		wrap.style.removeProperty("--marquee-dur");
	 }
	}
 });
}
function closePopovers(exceptId = null) {
 for (const id of ["time-machine", "location-popover"]) {
	if (id !== exceptId) setPanelOpen($(id), false);
 }
}
function closeAllDrawers(exceptId = null) {
 for (const id of ["search-panel", "config-panel", "tonight-panel"]) {
	if (id !== exceptId) setPanelOpen($(id), false);
 }
}
function openConfigPanel(tab = "settings") {
 state.configTab = tab === "location" ? "location" : "settings";
 closePopovers();
 closeAllDrawers("config-panel");
 if ((window.innerWidth || 390) < 860 && isPanelOpen($("info-sheet"))) setPanelOpen($("info-sheet"), false);
 const isLoc = state.configTab === "location";
 $("tab-cfg-settings").classList.toggle("active", !isLoc);
 $("tab-cfg-location").classList.toggle("active", isLoc);
 $("cfg-settings-body").classList.toggle("hidden", isLoc);
 $("cfg-location-body").classList.toggle("hidden", !isLoc);
 $("config-panel-title").textContent = isLoc ? "Location & Presets" : "Sky Settings";
 if (isLoc) {
	ensureCitiesLoaded();
	renderCityResults($("city-search-input").value);
	renderPresets();
 }
 syncUiControls();
 setPanelOpen($("config-panel"), true);
 refreshMarquees();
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
function loadCoreCatalogsSync() {
 catalogs.stars = parseStarsTsv(STARS_CORE_TSV, "core");
 catalogs.dsos = parseDsoTsv(DSO_CORE_TSV, "core");
 catalogs.constellations = CONSTELLATIONS.map((c) => ({
	...c,
	lore: c.lore || `${c.en || c.name} (${c.name}) — one of the 88 official IAU constellations.`,
	kind: "constellation",
	type: "IAU Constellation",
	credit: PACK_CONFIG.credits.constellations
 }));
 catalogs.cities = CITIES_CORE;
 catalogs.trivia = TRIVIA;
 coreCache.stars = [...catalogs.stars];
 coreCache.dsos = [...catalogs.dsos];
 coreCache.cities = [...catalogs.cities];
 snapshot.dsos = catalogs.dsos;
 snapshot.constellations = catalogs.constellations;
 updateCitiesHeading();
}
function updateCitiesHeading() {
 const h = $("loc-search-heading");
 if (h) h.textContent = `Search Global Cities (${catalogs.cities.length.toLocaleString()})`;
}
function parseTriviaTsv(text) {
 const lines = String(text || "").split(/\r?\n/);
 const out = {};
 for (let i = 1; i < lines.length; i++) {
	const line = lines[i];
	if (!line) continue;
	const [key, t, w, s] = line.split("\t");
	if (!key || !t) continue;
	out[key] = { t, ...(w ? { w } : {}), ...(s ? { s } : {}) };
 }
 return out;
}
function lookupTriviaForObject(obj) {
 if (!obj) return null;
 const name = objectDisplayName(obj);
 const idSpaced = typeof obj.id === "string" ? obj.id.replace(/^(NGC|IC)0*(\d)/i, "$1 $2") : "";
 return (
	catalogs.trivia[name] ||
	(obj.messier ? catalogs.trivia[obj.messier] : null) ||
	(obj.id ? catalogs.trivia[obj.id] : null) ||
	(idSpaced ? catalogs.trivia[idSpaced] : null) ||
	(obj.name ? catalogs.trivia[obj.name] : null) ||
	null
 );
}
 let citiesPackLoaded = false;
 let citiesLoadPromise = null;
 let lastResolvedPack = null;
 function buildManifestFilesHash(manifest) {
	const f = manifest?.files || {};
	return Object.keys(f).sort().map((k) => `${k}:${f[k].rawBytes}:${f[k].rawSha256}`).join("|");
 }
 function matchesVerifiedStamp(stamp, resolved, manifest) {
	if (!stamp || !resolved || !manifest) return false;
	return (
	 stamp.manifestSource === resolved.manifestSource &&
	 stamp.baseUrl === resolved.baseUrl &&
	 stamp.version === (manifest.version || PACK_CONFIG.version) &&
	 stamp.filesSpecHash === buildManifestFilesHash(manifest)
	);
 }
 async function writeVerifiedStamp(resolved, manifest) {
	if (!isEmbeddedInKindroid() || !resolved || !manifest) return;
	await writeKinFile("packs/verified_stamp.json", {
	 version: manifest.version || PACK_CONFIG.version,
	 manifestSource: resolved.manifestSource,
	 baseUrl: resolved.baseUrl,
	 filesSpecHash: buildManifestFilesHash(manifest),
	 verifiedAtMs: Date.now()
	}).catch(() => {});
 }
 function applyVerifiedPackTexts(validTexts, { preserveCities = false } = {}) {
	catalogs.stars = [...coreCache.stars];
	catalogs.dsos = [...coreCache.dsos];
	if (!preserveCities) {
	 catalogs.cities = [...coreCache.cities];
	 citiesPackLoaded = false;
	}
	catalogs.trivia = { ...TRIVIA };
	if (validTexts.amateur_stars) {
	 catalogs.stars = catalogs.stars.concat(parseStarsTsv(validTexts.amateur_stars, "amateur"));
	}
	if (validTexts.amateur_dso) {
	 catalogs.dsos = catalogs.dsos.concat(parseDsoTsv(validTexts.amateur_dso, "amateur"));
	}
	if (validTexts.cities) {
	 const parsedCities = parseCitiesTsv(validTexts.cities);
	 if (parsedCities.length > 0) {
		catalogs.cities = parsedCities;
		citiesPackLoaded = true;
	 }
	}
	if (validTexts.trivia) {
	 catalogs.trivia = { ...parseTriviaTsv(validTexts.trivia), ...TRIVIA };
	}
	updateCitiesHeading();
	backfillLocationTimezones();
	snapshot.dsos = catalogs.dsos;
	if (renderer) renderer.uploadStars(catalogs.stars);
	if (state.selectedObject && isPanelOpen($("info-sheet"))) updateInfoSheet();
 }
 async function ensureCitiesLoaded() {
	if (isStandalone || !isEmbeddedInKindroid() || citiesPackLoaded) return catalogs.cities;
	if (citiesLoadPromise) return citiesLoadPromise;
	citiesLoadPromise = (async () => {
	 try {
		const resolved = lastResolvedPack || (await resolveScreenManifest());
		const spec = resolved?.manifest?.files?.cities || PACK_CONFIG.files.cities;
		if (!spec) return catalogs.cities;
		const rd = await readPackTextBrowser(spec.targetPath);
		if (rd.status === "ok" && (await verifyTextIntegrityBrowser(rd.text, spec))) {
		 const parsed = parseCitiesTsv(rd.text);
		 if (parsed.length > 0) {
			catalogs.cities = parsed;
			citiesPackLoaded = true;
			updateCitiesHeading();
			backfillLocationTimezones();
			if (isPanelOpen($("location-popover"))) renderLocationPopover();
			if (isPanelOpen($("config-panel")) && state.configTab === "location") renderCityResults($("city-search-input").value);
		 }
		}
	 } catch {} finally {
		citiesLoadPromise = null;
	 }
	 return catalogs.cities;
	})();
	return citiesLoadPromise;
 }
async function verifyTextIntegrityBrowser(text, spec) {
 if (typeof text !== "string" || !spec || !spec.rawBytes || !spec.rawSha256) return false;
 const bytes = new TextEncoder().encode(text);
 if (bytes.byteLength !== spec.rawBytes) return false;
 if (typeof crypto === "undefined" || !crypto.subtle) return false;
 try {
	const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
	const hex = [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
	return hex === String(spec.rawSha256).toLowerCase();
 } catch {
	return false;
 }
}
async function readKinTextWithRetry(path, timeoutMs = 25000) {
 let res = await readKinText(path, timeoutMs);
 if (!res.ok) res = await readKinText(path, timeoutMs);
 return res;
}
function isValidScreenPackParts(targetPath, parts) {
 if (!Array.isArray(parts) || parts.length === 0 || parts.length > 32) return false;
 const prefix = `${targetPath}.part`;
 return parts.every((p) => typeof p === "string" && p.startsWith(prefix) && /^\d+$/.test(p.slice(prefix.length)));
}
async function readPackTextBrowser(targetPath) {
 const metaRes = await readKinTextWithRetry(`${targetPath}.chunks.json`, 6000);
 if (!metaRes.ok) return { status: "error", timeout: metaRes.timeout };
 if (!metaRes.missing && metaRes.body) {
	try {
	 const meta = JSON.parse(metaRes.body);
	 if (meta && meta.chunked === true && isValidScreenPackParts(targetPath, meta.parts)) {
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
	 return { status: "missing" };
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
 if (useCustom && customUrl && isAllowedCustomPackUrl(customUrl)) {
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
async function readAndVerifyAllSequentially(manifest, { keys = null, skipSha = false } = {}) {
 const fileMap = manifest?.files || PACK_CONFIG.files;
 const validTexts = {};
 const invalidKeys = [];
 const readErrors = [];
 for (const [key, spec] of Object.entries(fileMap)) {
	if (keys && !keys.includes(key)) continue;
	const res = await readPackTextBrowser(spec.targetPath);
	if (res.status === "error") {
	 readErrors.push(key);
	 continue;
	}
	if (res.status === "missing") {
	 invalidKeys.push(key);
	 continue;
	}
	let ok = false;
	if (skipSha && spec.rawBytes) {
	 ok = new TextEncoder().encode(res.text).byteLength === spec.rawBytes;
	} else {
	 ok = await verifyTextIntegrityBrowser(res.text, spec);
	}
	if (ok) validTexts[key] = res.text;
	else invalidKeys.push(key);
 }
 return { validTexts, invalidKeys, readErrors };
}
async function verifyAndSyncPackFiles({ autoDownload = false, refreshRemoteManifest = false, silent = false } = {}) {
 if (isStandalone) {
	if (packSyncInFlight) return;
	packSyncInFlight = true;
	try {
	 setStatusStrip("Loading catalogs...");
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
	 if ($("pack-status-text")) $("pack-status-text").textContent = `Catalog load issue: ${err.message}`;
	 if (!silent) showToast(`Catalog load issue: ${err.message}`);
	} finally {
	 setStatusStrip("");
	 packSyncInFlight = false;
	}
	return;
 }
 if (!isEmbeddedInKindroid() || packSyncInFlight) return;
 packSyncInFlight = true;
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
		const warnMsg = `Storage read failed for ${readErrors.join(", ")}. Check connection or Kindroid Apps credits/allowance and tap Verify / Download Pack to retry.`;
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
const storageGuard = { settingsReadFailed: false, logReadFailed: false };
function applyLoadedSettingsDoc(savedSettings) {
 if (!savedSettings || typeof savedSettings !== "object") return;
 const isLoc = (l) => l && typeof l === "object" && Number.isFinite(l.lat) && Number.isFinite(l.lon);
 if (isLoc(savedSettings.location)) state.location = { ...savedSettings.location, lat: Math.max(-90, Math.min(90, savedSettings.location.lat)), lon: Math.max(-180, Math.min(180, savedSettings.location.lon)) };
 if (isLoc(savedSettings.defaultLocation)) state.defaultLocation = { ...savedSettings.defaultLocation, lat: Math.max(-90, Math.min(90, savedSettings.defaultLocation.lat)), lon: Math.max(-180, Math.min(180, savedSettings.defaultLocation.lon)) };
 if (["user", "utc", "location", "custom"].includes(savedSettings.timezoneMode)) state.timezoneMode = savedSettings.timezoneMode;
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
function applyLoadedLogDoc(savedLog) {
 if (!savedLog || typeof savedLog !== "object") return;
 state.log = {
	favorites: Array.isArray(savedLog.favorites) ? savedLog.favorites.slice(0, MAX_FAVORITES_LOG) : [],
	observed: Array.isArray(savedLog.observed) ? savedLog.observed.slice(0, MAX_OBSERVED_LOG) : []
 };
 state.pinnedObjects = Array.isArray(savedLog.pinned) ? savedLog.pinned : (Array.isArray(savedLog.pinnedObjects) ? savedLog.pinnedObjects : []);
}
function updateStorageGuardBanner() {
 const failed = [];
 if (storageGuard.settingsReadFailed) failed.push("settings");
 if (storageGuard.logReadFailed) failed.push("observing log");
 if (failed.length) {
	const hint = storageGuard.lastReadHint ? ` ${storageGuard.lastReadHint}` : " Check connection or Kindroid Apps credits/allowance.";
	setStatusStrip(`Storage read failed (${failed.join(" & ")}) — saving paused to protect your data.${hint} Tap to retry.`);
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
	showToast("Saved data restored — auto-save re-enabled.");
 } else {
	showToast("Storage read still unavailable. Try again shortly.");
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
/** Debounce-persist user settings to `state/settings.json`, aborted when boot read failed @returns {void} */
function scheduleSaveSettings() {
 if (isEmbeddedInKindroid() && storageGuard.settingsReadFailed) {
	showToast("Settings read failed on load — saving paused. Tap the top warning to retry.");
	return;
 }
 clearTimeout(saveTimer);
 saveTimer = setTimeout(() => {
	if (isEmbeddedInKindroid() && storageGuard.settingsReadFailed) return;
	writeKinFile("state/settings.json", {
	 location: state.location,
	 defaultLocation: state.defaultLocation,
	 alwaysOpenDefaultLocation: state.alwaysOpenDefaultLocation,
	 eventsMaxAgeDays: state.eventsMaxAgeDays,
	 eventsAutoRefresh: Boolean(state.eventsAutoRefresh),
	 timezoneMode: state.timezoneMode,
	 customTzOffsetMin: state.customTzOffsetMin,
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
 }, 350);
}
/** Debounce-persist `favorites`, `observed` and `pinned` to `state/observing_log.json`, aborted when boot read failed @returns {void} */
function saveObservingLog() {
 if (isEmbeddedInKindroid() && storageGuard.logReadFailed) {
	showToast("Observing log read failed on load — saving paused. Tap the top warning to retry.");
	return;
 }
 clearTimeout(saveLogTimer);
 saveLogTimer = setTimeout(() => {
	if (isEmbeddedInKindroid() && storageGuard.logReadFailed) return;
	writeKinFile("state/observing_log.json", {
	 favorites: state.log.favorites,
	 observed: state.log.observed,
	 pinned: state.pinnedObjects
	});
 }, 450);
}
function estimateVisKmBrowser(precipMm, humidityPct) {
 if (precipMm > 1.0) return 6;
 if (precipMm > 0.2) return 10;
 if (humidityPct >= 92) return 8;
 if (humidityPct >= 82) return 14;
 return 24;
}
function pickHourlyWeather(hourly, targetMs, isHistorical, isForecast) {
 if (!Array.isArray(hourly?.time) || !hourly.time.length) return null;
 let i0 = -1, t0 = -Infinity, i1 = -1, t1 = Infinity;
 for (let i = 0; i < hourly.time.length; i++) {
	const r = hourly.time[i];
	const tMs = typeof r === "number" ? r * 1000 : typeof r === "string" ? Date.parse(r.endsWith("Z") ? r : `${r}:00Z`) : NaN;
	if (Number.isNaN(tMs)) continue;
	if (tMs <= targetMs && tMs > t0) { t0 = tMs; i0 = i; }
	if (tMs >= targetMs && tMs < t1) { t1 = tMs; i1 = i; }
 }
 const has0 = i0 >= 0 && targetMs - t0 <= 3 * 3600 * 1000;
 const has1 = i1 >= 0 && t1 - targetMs <= 3 * 3600 * 1000;
 if (!has0 && !has1) return null;
 const idx = has0 ? i0 : i1;
 const f = has0 && has1 && t1 > t0 ? (targetMs - t0) / (t1 - t0) : 0;
 const lerp = (arr, def = 0) => {
	const v0 = Number(arr?.[has0 ? i0 : i1] ?? def);
	if (!has0 || !has1 || i0 === i1) return v0;
	return Number((v0 + (Number(arr?.[i1] ?? v0) - v0) * f).toFixed(1));
 };
 const precipMm = lerp(hourly.precipitation, 0);
 const humidityPct = Math.round(lerp(hourly.relative_humidity_2m, 60));
 const v0 = hourly.visibility?.[has0 ? i0 : i1], v1 = hourly.visibility?.[has1 ? i1 : i0];
 const visibilityKm = Number.isFinite(v0) && Number.isFinite(v1)
	? Number(((v0 + (v1 - v0) * f) / 1000).toFixed(1))
	: Number.isFinite(hourly.visibility?.[idx])
	? Number((hourly.visibility[idx] / 1000).toFixed(1))
	: estimateVisKmBrowser(precipMm, humidityPct);
 const rawBest = hourly.time[idx];
 return {
	cloudCoverPct: Math.round(lerp(hourly.cloud_cover, 0)),
	visibilityKm,
	humidityPct,
	tempC: lerp(hourly.temperature_2m, 0),
	isForecast,
	isHistorical,
	forecastTimeIso: typeof rawBest === "number" ? new Date(rawBest * 1000).toISOString() : rawBest
 };
}
let histPendingKey = "";
const histFailedAt = new Map();
function scheduleHistoricalWeatherFetch(targetDate) {
 const lat = state.location.lat;
 const lon = state.location.lon;
 const targetMs = targetDate.getTime();
 const maxArchiveMs = Date.now() - 4 * 86400 * 1000;
 const startMs = Math.max(HISTORY_MIN_MS, targetMs - 3 * 86400 * 1000);
 const endMs = Math.min(maxArchiveMs, startMs + 6 * 86400 * 1000);
 const startDateStr = new Date(startMs).toISOString().slice(0, 10);
 const endDateStr = new Date(endMs).toISOString().slice(0, 10);
 const key = `${lat.toFixed(2)}|${lon.toFixed(2)}|${startDateStr}|${endDateStr}`;
 if (histPendingKey === key) return;
 const failedTs = histFailedAt.get(key);
 if (failedTs && Date.now() - failedTs < 60000) return;
 clearTimeout(histFetchTimer);
 histPendingKey = key;
 const seq = ++histFetchSeq;
 const snapDate = new Date(targetMs);
 histFetchTimer = setTimeout(async () => {
	if (!state.toggles.weather || seq !== histFetchSeq) {
	 if (histPendingKey === key) histPendingKey = "";
	 return;
	}
	try {
	 if (isEmbeddedInKindroid()) {
		await submitMailboxJob("fetch_historical_weather", { lat, lon, targetIso: snapDate.toISOString() });
		if (seq !== histFetchSeq) return;
		const histStore = await readKinFile("cache/weather_history.json");
		if (histStore?.entries && typeof histStore.entries === "object") state.weatherHistoryCache = histStore.entries;
		state.weatherHistStatus = "";
		selectWeatherForScreenDate(snapshot.date);
		syncWeatherSummaryOnly();
		return;
	 }
	 const url =
		`https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
		`&start_date=${startDateStr}&end_date=${endDateStr}` +
		`&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,temperature_2m,precipitation&timezone=UTC`;
	 const res = await fetch(url);
	 if (!res.ok) throw new Error(`HTTP ${res.status}`);
	 const json = await res.json();
	 if (seq !== histFetchSeq) return;
	 state.weatherHistoryCache[key] = {
		lat,
		lon,
		utcOffsetSeconds: json.utc_offset_seconds ?? null,
		hourly: json.hourly || null,
		fetchedAtMs: Date.now()
	 };
	 const keys = Object.keys(state.weatherHistoryCache);
	 if (keys.length > 8) {
		keys.sort((a, b) => (state.weatherHistoryCache[a].fetchedAtMs || 0) - (state.weatherHistoryCache[b].fetchedAtMs || 0));
		while (keys.length > 8) delete state.weatherHistoryCache[keys.shift()];
	 }
	 writeKinFile("cache/weather_history.json", { version: 1, entries: state.weatherHistoryCache });
	 state.weatherHistStatus = "";
	 selectWeatherForScreenDate(snapshot.date);
	 syncWeatherSummaryOnly();
	} catch (err) {
	 histFailedAt.set(key, Date.now());
	 if (histFailedAt.size > MAX_HIST_FAILED) histFailedAt.delete(histFailedAt.keys().next().value);
	 if (seq !== histFetchSeq) return;
	 state.weatherHistStatus = `Archive unavailable (${err.message})`;
	 syncWeatherSummaryOnly();
	} finally {
	 if (histPendingKey === key) histPendingKey = "";
	}
 }, 450);
}
function selectWeatherForScreenDate(targetDate) {
 if (!state.toggles.weather) {
	state.weather = null;
	state.weatherHistStatus = "";
	return;
 }
 const nowMs = Date.now();
 const targetMs = targetDate.getTime();
 const deltaMs = targetMs - nowMs;
 if (targetMs < HISTORY_MIN_MS || deltaMs > 16 * 86400 * 1000) {
	state.weather = null;
	state.weatherHistStatus = "Outside 1940–+16d Open-Meteo range (using clear-sky model).";
	return;
 }
 const payload = state.weatherPayload;
 if (Math.abs(deltaMs) <= 90 * 60000) {
	if (!payload) {
	 state.weather = null;
	 return;
	}
	state.weatherHistStatus = "";
	state.weather = {
	 cloudCoverPct: Number(payload.cloudCoverPct ?? 0),
	 visibilityKm: Number(payload.visibilityKm ?? 24),
	 humidityPct: Number(payload.humidityPct ?? 0),
	 tempC: Number(payload.tempC ?? 0),
	 isForecast: false,
	 isHistorical: false
	};
	return;
 }
 // Recent past (-7 days) & future (+16 days) from forecast payload
 if (deltaMs >= -7 * 86400 * 1000) {
	if (!payload?.hourly) {
	 state.weather = null;
	 return;
	}
	state.weatherHistStatus = "";
	state.weather = pickHourlyWeather(payload.hourly, targetMs, deltaMs < 0, deltaMs > 0);
	return;
 }
 // Deep historical (>7 days ago back to 1940) via ERA5 archive cache
 const dayIso = targetDate.toISOString().slice(0, 10);
 const lat = state.location.lat;
 const lon = state.location.lon;
 const prefix = `${lat.toFixed(2)}|${lon.toFixed(2)}|`;
 let hitSlot = null;
 for (const [k, entry] of Object.entries(state.weatherHistoryCache)) {
	if (!k.startsWith(prefix)) continue;
	const [, , sDay, eDay] = k.split("|");
	if (dayIso >= sDay && dayIso <= eDay) {
	 hitSlot = pickHourlyWeather(entry.hourly, targetMs, true, false);
	 if (hitSlot) break;
	}
 }
 if (hitSlot) {
	state.weatherHistStatus = "";
	state.weather = hitSlot;
 } else {
	state.weather = null;
	state.weatherHistStatus = `Loading ERA5 historical weather for ${dayIso}...`;
	scheduleHistoricalWeatherFetch(targetDate);
 }
}
function syncWeatherSummaryOnly() {
 const el = $("weather-summary");
 if (!el) return;
 if (!state.toggles.weather) {
	el.textContent = "Weather simulation is off (100% offline).";
	return;
 }
 if (state.weather) {
	const modeTag = state.weather.isHistorical
	 ? " Historical (ERA5)"
	 : state.weather.isForecast
	 ? " Forecast"
	 : "";
	el.textContent = `Open-Meteo${modeTag}: ${state.weather.cloudCoverPct}% clouds, ${state.weather.visibilityKm} km vis, ${state.weather.tempC}°C`;
 } else if (state.weatherHistStatus) {
	el.textContent = state.weatherHistStatus;
 } else {
	el.textContent = "Fetching weather & 16-day forecast...";
 }
}
let weatherRefreshInFlight = false;
async function refreshWeatherDirect() {
 if (!state.toggles.weather) {
	state.weather = null;
	syncWeatherSummaryOnly();
	return;
 }
 if (weatherRefreshInFlight) return;
 weatherRefreshInFlight = true;
 try {
	if (isEmbeddedInKindroid()) {
	 await submitMailboxJob("refresh_weather", { lat: state.location.lat, lon: state.location.lon });
	 const cached = await readKinFile("cache/weather.json");
	 if (cached && nearLoc(cached, state.location.lat, state.location.lon, 0.2)) {
		if (isReliableIanaTz(cached.timezone) && !isReliableIanaTz(state.location?.tz)) {
		 applyResolvedTz(state.location.lat, state.location.lon, cached.timezone);
		}
		state.weatherPayload = cached;
		selectWeatherForScreenDate(snapshot.date);
		syncUiControls();
	 }
	 return;
	}
	const url =
	 `https://api.open-meteo.com/v1/forecast?latitude=${state.location.lat.toFixed(3)}&longitude=${state.location.lon.toFixed(3)}` +
	 `&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation` +
	 `&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility,relative_humidity_2m,temperature_2m,precipitation&forecast_days=16&past_days=7&timezone=auto&timeformat=unixtime`;
	const res = await fetch(url);
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const json = await res.json();
	const cur = json.current || {};
	const resolvedTz = isReliableIanaTz(json.timezone) ? json.timezone.trim() : null;
	if (resolvedTz && !isReliableIanaTz(state.location?.tz)) {
	 applyResolvedTz(state.location.lat, state.location.lon, resolvedTz);
	}
	state.weatherPayload = {
	 lat: state.location.lat,
	 lon: state.location.lon,
	 timezone: resolvedTz,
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
 } finally {
	weatherRefreshInFlight = false;
 }
}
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
function clampInfoSheetToViewport() {
 clampFloatingPanel($("info-sheet"));
 clampFloatingPanel($("kin-panel"));
 clampFloatingPanel($("help-window"));
 kinCompanion?.onViewportResize?.();
}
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
function openInfoSheet(obj, placementOpts = {}) {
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
function formatCountdown(targetDate, refDate) {
 if (!targetDate) return "Active";
 const diffMs = targetDate.getTime() - refDate.getTime();
 const absH = Math.abs(diffMs) / 3600000;
 const suffix = diffMs >= 0 ? "from displayed time" : "ago";
 if (absH < 2) return `${Math.round(Math.abs(diffMs) / 60000)}m ${suffix}`;
 if (absH < 48) return `${absH.toFixed(1)}h ${suffix}`;
 return `${Math.round(absH / 24)}d ${suffix}`;
}
function formatDsoDistance(obj) {
 const fmtLy = (ly, suffix = "") => {
	if (ly >= 1e6) return `${(ly / 1e6).toFixed(2)} Mly${suffix}`;
	if (ly >= 1e3) return `${(ly / 1e3).toFixed(1)} kly${suffix}`;
	return `${Math.round(ly).toLocaleString()} ly${suffix}`;
 };
 if (Number.isFinite(obj.distLy) && obj.distLy > 0) return fmtLy(obj.distLy);
 if (Number.isFinite(obj.paxMas) && obj.paxMas > 0) return fmtLy(3261.56 / obj.paxMas, " (via Pax)");
 if (Number.isFinite(obj.redshift) && obj.redshift >= 0.003) {
	const mly = (299792.458 * obj.redshift / 70) * 3.26156;
	return `~${mly >= 100 ? Math.round(mly).toLocaleString() : mly.toFixed(1)} Mly (H₀=70)`;
 }
 return null;
}
function updateInfoSheet() {
 const obj = state.selectedObject;
 if (!obj || !isPanelOpen($("info-sheet"))) return;
 const date = snapshot.date;
 const tzInfo = getDisplayTzInfo(snapshot.date);
 const tzOff = tzInfo.offsetMin;
 const tzLbl = formatTzLabel(tzOff, tzInfo.fallbackToUtc ? "utc" : state.timezoneMode);
 state.tzFallbackWarn = state.timezoneMode === "location" && tzInfo.fallbackToUtc;
 if (!packSyncInFlight) setStatusStrip("");
 const key = objectKey(obj);
 const isEvent = obj.kind === "event";
 const isPinned = state.pinnedObjects.some((p) => objectKey(p) === key);
 const isFollowed = Boolean(state.followObject && objectKey(state.followObject) === key);
 $("info-name").textContent = objectDisplayName(obj);
 const pinLblEl = $("btn-info-pin-lbl");
 if (pinLblEl) pinLblEl.textContent = isPinned ? "Unpin" : "Pin Object";
 else { const pb = $("btn-info-pin"); pb.replaceChildren(); appendTextWithNvEmojis(pb, isPinned ? "📌 Unpin" : "📌 Pin Object"); }
 $("btn-info-follow").textContent = isFollowed ? "Following ✓" : "Follow";
 const grid = $("info-grid");
 grid.replaceChildren();
 const addCell = (lbl, val) => {
	const cell = mk("div", "spec-cell");
	cell.append(mk("div", "spec-label", lbl), mk("div", "spec-val", val));
	grid.appendChild(cell);
 };
 if (isEvent) {
	const vis = evaluateEventVisibility(obj, date, {
	 lat: state.location.lat,
	 lon: state.location.lon,
	 lim: snapshot.limiting,
	 horizonOn: state.toggles.horizon,
	 weatherOn: state.toggles.weather,
	 cloudCoverPct: state.weather?.cloudCoverPct ?? 0
	});
	const isComet = obj.eventType === "comet";
	const pos = vis.pos;
	$("info-swatch").style.background =
	 isComet ? "#5eead4" : obj.eventType === "solar_eclipse" ? "#fb923c" : obj.eventType === "lunar_eclipse" ? "#ef4444" : obj.eventType === "meteor_shower" ? "#facc15" : "#60a5fa";
	$("info-codes").textContent = isComet
	 ? `${obj.designation || "Active Comet"}${obj.date ? " • Perihelion " + formatDateTimeInTz(obj.date, tzOff, { includeDate: true, includeTime: false, includeYear: true }) : ""}`
	 : `${eventTypeLabel(obj.eventType)}${obj.date ? " • " + formatDateTimeInTz(obj.date, tzOff, { includeYear: true }) + " " + tzLbl : ""}`;
	$("info-alts").classList.add("hidden");
	$("info-vis-badge").textContent = vis.visible ? (vis.activeNow ? "Active & Visible" : "Visible Position") : vis.reason;
	$("info-type-badge").textContent = eventTypeLabel(obj.eventType);
	if (isComet) {
	 addCell("Alt / Az", vis.alt != null ? `${vis.alt.toFixed(1)}° / ${vis.az.toFixed(1)}° (${vis.compass})` : "No orbital coords");
	 const effMag = Number.isFinite(obj.mag) ? obj.mag : pos?.mag;
	 addCell("Magnitude", Number.isFinite(effMag) ? effMag.toFixed(1) : "—");
	 if (pos?.distAU != null) addCell("Earth / Sun Dist", `${pos.distAU.toFixed(2)} AU / ${pos.helioAU?.toFixed(2) ?? "?"} AU`);
	 if (pos?.elongationDeg != null) addCell("Elong. / Phase", `${pos.elongationDeg}° / ${pos.phaseDeg ?? "?"}°`);
	 addCell("Perihelion", obj.date ? `${formatDateTimeInTz(obj.date, tzOff, { includeYear: true })} (${formatCountdown(obj.date, date)})` : "Unknown");
	} else {
	 addCell("Event Time", obj.date ? `${formatDateTimeInTz(obj.date, tzOff, { includeYear: true })} (${tzLbl})` : "Ongoing");
	 addCell("Timing", formatCountdown(obj.date, date));
	 addCell("Sky Position", vis.alt != null ? `Alt ${vis.alt.toFixed(1)}° / Az ${vis.az.toFixed(1)}° (${vis.compass})` : "All-sky / No fixed coords");
	 if (obj.eventType === "solar_eclipse") {
		addCell("Local Obscuration", obj.visibleLocally ? `${Math.round((obj.maxObscuration || 0) * 100)}%${obj.isTotal ? " (Total)" : obj.isAnnular ? " (Annular)" : " (Partial)"}` : "Not visible here");
	 } else if (obj.eventType === "lunar_eclipse") {
		const depth = obj.lunarPhase === "total"
		 ? `Total Blood Moon (mag ${Number(obj.maxUmbralMag || 1).toFixed(2)})`
		 : obj.lunarPhase === "partial"
		 ? `Partial (${Math.round((obj.maxUmbralObs || 0) * 100)}% umbra)`
		 : `Penumbral (${Math.round((obj.maxPenumbralObs || 0) * 100)}%)`;
		addCell("Eclipse Depth", obj.visibleLocally === false ? `Below horizon (${depth})` : depth);
	 } else if (obj.zhr != null) addCell("Peak Rate / Speed", `ZHR ~${obj.zhr} • ${obj.speedKms || "?"} km/s`);
	 else if (obj.mag != null) addCell("Magnitude", obj.mag.toFixed(1));
	 if (obj.parent) addCell("Parent Body", obj.parent);
	 if (obj.elongationDeg != null) addCell("Solar Elongation", `${obj.elongationDeg}°`);
	}
	const evTr = lookupTriviaForObject(obj);
 $("info-trivia").textContent = evTr?.t || obj.summary || "Upcoming celestial event.";
	$("info-credit").textContent = `Source: ${obj.source || "Stargazer Ephemeris"}`;
	$("vis-chart-details").classList.add("hidden");
	const jumpBtn = $("btn-info-jump-event");
	jumpBtn.classList.toggle("hidden", !obj.date);
	jumpBtn.replaceChildren();
	appendTextWithNvEmojis(jumpBtn, isComet ? "⏱ Jump to Perihelion" : "⏱ Jump to Event Time");
	$("btn-info-jump-event-loc").classList.remove("hidden");
	$("btn-info-follow").disabled = !pos;
	$("btn-info-pin").disabled = !pos;
	$("btn-info-fav").classList.add("hidden");
	$("btn-info-obs").classList.add("hidden");
	$("btn-info-wiki").classList.add("hidden");
	$("btn-info-simbad").classList.add("hidden");
	refreshMarquees();
	return;
 }
 // Standard celestial object (star, dso, planet, moon, sun, constellation)
 $("vis-chart-details").classList.remove("hidden");
 $("btn-info-jump-event").classList.add("hidden");
 $("btn-info-jump-event-loc").classList.add("hidden");
 $("btn-info-follow").disabled = false;
 $("btn-info-pin").disabled = false;
 $("btn-info-fav").classList.remove("hidden");
 $("btn-info-obs").classList.remove("hidden");
 const resolvedPos = renderer._resolveObjEq(obj, snapshot) || obj;
 const isOfDate = obj.kind === "sun" || obj.kind === "moon";
 const h = equatorialToHorizontal(resolvedPos.ra, resolvedPos.dec, state.location.lat, state.location.lon, date, true, { ofDate: isOfDate });
 const rts = obj.kind === "sun"
	? sunTimes(date, state.location.lat, state.location.lon)
	: obj.kind === "moon"
	? moonRiseTransitSet(date, state.location.lat, state.location.lon)
	: riseTransitSet(resolvedPos.ra, resolvedPos.dec, state.location.lat, state.location.lon, date);
 const codes = [
	obj.messier,
	obj.id && obj.id !== objectDisplayName(obj) ? obj.id : "",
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
	colorLabel = rgb.label;
	tempText = `${bvToKelvin(obj.bv).toLocaleString()} K`;
	swatch.style.background = rgb.hex;
 } else {
	swatch.style.background = obj.color || (obj.kind === "dso" ? "#5eead4" : "#7dd3fc");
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
 const fmtT = (d) => (d ? formatDateTimeInTz(d, tzOff, { includeDate: false, includeTime: true }) : "—");
 const rtsStr = rts.circumpolar ? "Circumpolar" : rts.neverRises ? "Never Rises" : `${fmtT(rts.rise)} / ${fmtT(rts.set)}`;
 addCell("Alt / Az", `${h.alt.toFixed(1)}° / ${h.az.toFixed(1)}° (${h.compass})`);
 if (obj.kind !== "constellation") {
	addCell("Magnitude", Number.isFinite(obj.mag) ? obj.mag.toFixed(2) : "—");
 }
 addCell(`Rise / Set (${tzLbl})`, rtsStr);
 addCell(`Transit (${tzLbl})`, fmtT(rts.transit));
 if (obj.kind === "star") {
	const distStr = Number.isFinite(obj.distPc) ? `${(obj.distPc * 3.26156).toFixed(1)} ly` : "Unknown";
	addCell("Color / Spectral", `${colorLabel}${obj.spect ? " (" + obj.spect + ")" : ""}`);
	addCell("Temp • Distance", `${tempText} • ${distStr}`);
	if (Number.isFinite(obj.distPc) && obj.distPc > 0 && obj.distPc < 10000) {
	 addCell("Parallax", `${(1000 / obj.distPc).toFixed(2)} mas`);
	}
 } else if (obj.kind === "dso") {
	addCell("Morphology / Const.", `${obj.type}${obj.hubble ? ` (${obj.hubble})` : ""}${obj.con ? ` • ${obj.con}` : ""}`);
	const sz = obj.sizeArcmin
	 ? obj.minAxArcmin ? `${obj.sizeArcmin.toFixed(1)}′ × ${obj.minAxArcmin.toFixed(1)}′` : `${obj.sizeArcmin.toFixed(1)}′`
	 : "—";
	addCell("Size / Surf. Br.", `${sz}${Number.isFinite(obj.surfBr) ? ` • ${obj.surfBr.toFixed(1)} m/″²` : ""}`);
	const dsoDist = formatDsoDistance(obj);
	if (dsoDist) addCell("Distance", dsoDist);
	if (Number.isFinite(obj.paxMas) && obj.paxMas > 0) addCell("Parallax", `${obj.paxMas.toFixed(3)} mas`);
	if (Number.isFinite(obj.redshift)) addCell("Redshift (z)", `z = ${obj.redshift.toFixed(5)}`);
 } else if (obj.kind === "constellation") {
	addCell("IAU Code", `${obj.id || "—"} (${obj.name})`);
 } else {
	// Solar System (Sun, Moon, Planets)
	const distStr = obj.kind === "moon" ? `${Math.round(obj.distKm).toLocaleString()} km` : `${obj.distAU} AU`;
	addCell("Distance", distStr);
	if (obj.kind === "moon") {
	 addCell("Phase / Size", `${obj.phaseName} (${Math.round(obj.illumination * 100)}%) • ${(obj.angDiamArcsec / 60).toFixed(1)}′`);
	} else if (obj.kind === "sun") {
	 addCell("Ang. Size / Temp", `${(obj.angDiamArcsec / 60).toFixed(1)}′ • ${obj.tempK || 5778} K`);
	} else {
	 const illumPct = Number.isFinite(obj.phaseDeg)
		? Math.round(((1 + Math.cos((obj.phaseDeg * Math.PI) / 180)) / 2) * 100)
		: null;
	 addCell(
		"Elong. / Phase / Size",
		`${obj.elongationDeg}°${illumPct != null ? ` • ${illumPct}%` : ""}${obj.angDiamArcsec ? ` • ${obj.angDiamArcsec.toFixed(1)}″` : ""}`
	 );
	}
 }
 const name = objectDisplayName(obj);
 const tr = lookupTriviaForObject(obj);
 $("info-trivia").textContent = tr?.t || obj.lore || `${name} (${obj.con || obj.type || "celestial object"}) plotted from offline astronomy catalogs.`;
 $("info-credit").textContent = `Source: ${obj.credit || PACK_CONFIG.credits.stars}`;
 const isFav = state.log.favorites.some((x) => x.key === key);
 const isObs = state.log.observed.some((x) => x.key === key);
 $("btn-info-fav").textContent = isFav ? "★ Favorited" : "☆ Favorite";
 $("btn-info-obs").textContent = isObs ? "✓ Observed" : "✓ Mark Observed";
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
	const visSig = `${lastVisChartData.updatedAtMs || ""}|${snapshot.date.toISOString().slice(0, 15)}|${state.toggles.nightVision ? 1 : 0}|${activeHighlightCell?.week ?? ""}:${activeHighlightCell?.slot ?? ""}`;
	if (visSig !== updateInfoSheet._lastVisSig) {
	 updateInfoSheet._lastVisSig = visSig;
	 renderVisibilityChart($("vis-chart-canvas"), lastVisChartData, {
		currentDate: snapshot.date,
		nightVision: state.toggles.nightVision,
		highlightWeek: activeHighlightCell?.week ?? null,
		highlightSlot: activeHighlightCell?.slot ?? null
	 });
	}
 }
}
function updateVisChartLegendAndNote() {
 const equipTxt =
	state.equipmentMode === "long_exposure"
	 ? "Long Exposure"
	 : state.equipmentMode === "amateur"
	 ? "Bino/Scope"
	 : "Naked Eye";
 const magTxt = state.manualMagLimit != null ? ` • ≤${state.manualMagLimit.toFixed(1)}m` : "";
 $("vis-legend-lp-label").textContent = `Visible (B${state.bortle} • ${equipTxt}${magTxt})`;
 const lpNote = $("vis-chart-lp-note");
 if (!state.toggles.lightPollution) {
	lpNote.textContent = `Note: Sky Light Pollution overlay is toggled Off, but chart models your location's Bortle ${state.bortle} (${equipTxt}) against Dark Sky.`;
	lpNote.classList.remove("hidden");
 } else {
	lpNote.classList.add("hidden");
 }
}
async function loadOrRenderVisibilityChart() {
 const obj = state.selectedObject;
 if (!obj || obj.kind === "event" || !$("vis-chart-details").open) return;
 const statusWrap = $("vis-chart-status");
 const statusText = $("vis-chart-status-text");
 const canvas = $("vis-chart-canvas");
 const expRow = $("vis-chart-export-row");
 updateVisChartLegendAndNote();
 statusWrap.classList.remove("hidden");
 canvas.classList.add("hidden");
 expRow.classList.add("hidden");
 try {
	const chartData = await getOrComputeVisibilityChart(
	 obj,
	 {
		lat: state.location.lat,
		lon: state.location.lon,
		bortle: state.bortle,
		equipmentMode: state.equipmentMode,
		manualMagLimit: state.manualMagLimit,
		tzOffsetMin: getDisplayTzOffsetMinutes(),
		year: snapshot.date.getUTCFullYear()
	 },
	 {
		readKinFile,
		readKinJson,
		writeKinFile,
		isEmbedded: hasPersistentStorage(),
		onStatus: (_stage, msg) => {
		 if (msg) statusText.textContent = msg;
		}
	 }
	);
	if (state.selectedObject !== obj || !$("vis-chart-details").open) return;
	lastVisChartData = chartData;
	statusWrap.classList.add("hidden");
	canvas.classList.remove("hidden");
	expRow.classList.remove("hidden");
	renderVisibilityChart(canvas, chartData, {
	 currentDate: snapshot.date,
	 nightVision: state.toggles.nightVision,
	 highlightWeek: activeHighlightCell?.week ?? null,
	 highlightSlot: activeHighlightCell?.slot ?? null
	});
 } catch (err) {
	statusWrap.classList.add("hidden");
	showToast(`Visibility chart error: ${err.message}`);
 }
}
function showVisPopoverAt(week, slot) {
 if (!lastVisChartData) return;
 const info = inspectChartPoint(lastVisChartData, week, slot);
 if (!info) return;
 activeHighlightCell = { week, slot };
 const body = $("vis-pop-body");
 body.replaceChildren();
 const tzLbl = formatTzLabel(getDisplayTzOffsetMinutes(), state.timezoneMode);
 const hLine = mk("div");
 hLine.appendChild(mk("strong", null, `${info.dateLabel} • ${info.slotTimeLabel} (${tzLbl})`));
 const stLine = mk("div", "muted-small", info.statusLabel);
 const wLp = mk("div", null, `With B${state.bortle}: ${info.withLpRanges.length ? info.withLpRanges.join(", ") : "Not visible"}`);
 const woLp = mk("div", null, `Dark Sky (No LP): ${info.noLpRanges.length ? info.noLpRanges.join(", ") : "Not visible"}`);
 body.append(hLine, stLine, wLp, woLp);
 $("vis-chart-popover").classList.remove("hidden");
 renderVisibilityChart($("vis-chart-canvas"), lastVisChartData, {
	currentDate: snapshot.date,
	nightVision: state.toggles.nightVision,
	highlightWeek: week,
	highlightSlot: slot
 });
}
function hideVisPopover() {
 popoverPinned = false;
 activeHighlightCell = null;
 $("vis-chart-popover").classList.add("hidden");
 if (lastVisChartData && $("vis-chart-details").open) {
	renderVisibilityChart($("vis-chart-canvas"), lastVisChartData, {
	 currentDate: snapshot.date,
	 nightVision: state.toggles.nightVision
	});
 }
}
function slewAndInspect(obj, az, alt, closeId = null) {
 if (closeId) setPanelOpen($(closeId), false);
 const cAlt = Math.max(-80, alt);
 renderer.slewTo(az, cAlt);
 openInfoSheet(obj, { targetAz: az, targetAlt: cAlt });
}
function selectEvent(ev, { fromPanelId = null } = {}) {
 if (fromPanelId) setPanelOpen($(fromPanelId), false);
 const pos = resolveEventPosition(ev, snapshot.date);
 if (pos) {
	const h = equatorialToHorizontal(pos.ra, pos.dec, state.location.lat, state.location.lon, snapshot.date);
	slewAndInspect(ev, h.az, h.alt);
 } else {
	openInfoSheet(ev);
 }
}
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
	? "Show events not visible from active location"
	: "Show objects not currently visible";
 $("events-time-filter").classList.toggle("hidden", tab !== "events");
 if (tab === "objects") {
	$("search-input").placeholder = "Sirius, Dog Star, M31, Orion, Big Dipper...";
	renderObjectSearchResults(q);
 } else if (tab === "favorites") {
	$("search-input").placeholder = "Filter favorites (shows all by default)...";
	renderFavoritesSearchResults(q);
 } else {
	$("search-input").placeholder = "Search events (Perseids, Full Moon, Eclipse, Comet)...";
	renderEventSearchResults(q);
 }
}
function renderObjectSearchResults(q) {
 const box = $("search-results");
 if (!q) {
	box.appendChild(mk("div", "muted-small", "Search stars, constellations, Messier/NGC objects, planets, or comets — or pick a popular target:"));
	const findP = (n) => { const p = snapshot.planets?.find((x) => x.name === n); return p ? { ...p, kind: "planet" } : null; };
	const quick = [
	 snapshot.moon ? { ...snapshot.moon, kind: "moon" } : null, findP("Jupiter"), findP("Saturn"),
	 catalogs.stars.find((s) => s.name === "Sirius"), catalogs.constellations.find((c) => c.id === "Ori" || c.name === "Orion"),
	 catalogs.dsos.find((d) => d.messier === "M31"), catalogs.dsos.find((d) => d.messier === "M42"), catalogs.dsos.find((d) => d.messier === "M45")
	].filter(Boolean);
	for (const o of quick) {
	 const r = renderer._resolveObjEq(o, snapshot) || o, h = equatorialToHorizontal(r.ra, r.dec, state.location.lat, state.location.lon, snapshot.date);
	 const vis = h.alt > 0 || !state.toggles.horizon;
	 box.appendChild(mkItem(objectDisplayName(o), `${o.type || o.kind}${Number.isFinite(o.mag) ? ` • mag ${o.mag.toFixed(1)}` : ""}${vis ? "" : " • Below Horizon"}`, () => slewAndInspect(o, h.az, h.alt, "search-panel"), `${h.alt.toFixed(0)}° ${h.compass}`, `list-item${vis ? "" : " search-item-hidden"}`));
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
	 hint.appendChild(mk("span", null, `${objectDisplayName(top.obj)} is currently hidden (${top.reason}).`));
	 const btn = mk("button", "mini-btn accent", "Show hidden");
	 btn.type = "button";
	 btn.addEventListener("click", () => {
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
	const empty = mk("div", "muted-small", state.showHiddenInSearch
	 ? `No celestial objects found matching "${q}".`
	 : `No currently visible objects matching "${q}". Try enabling "Show objects not currently visible".`);
	empty.style.padding = "8px";
	box.appendChild(empty);
	return;
 }
 for (const item of matches) {
	const o = item.obj, nameStr = objectDisplayName(o);
	const aliasHint = item.aliases?.length ? ` • aka ${item.aliases.slice(0, 2).join(", ")}` : "";
	const magStr = Number.isFinite(o.mag) ? ` • mag ${o.mag.toFixed(1)}` : "";
	const visTag = item.visible ? "" : ` • ${item.reason}`;
	const cls = `list-item${!item.visible ? " search-item-hidden" : item.intense ? " search-item-intense" : ""}`;
	box.appendChild(mkItem(
	 item.fuzzy ? `${nameStr} (closest match)` : nameStr,
	 `${o.type || o.kind}${magStr}${aliasHint}${visTag}`,
	 () => slewAndInspect(o, item.az, item.alt, "search-panel"),
	 `${item.alt.toFixed(0)}° ${item.compass}`,
	 cls
	));
 }
}
function findFullObjectForEntry(ent) {
 const key = ent.key || "";
 if (key.startsWith("star:")) {
	const id = key.slice(5);
	const match = catalogs.stars.find((s) => s.hip === id || s.hr === id || s.name === ent.name);
	if (match) return match;
 } else if (key.startsWith("dso:")) {
	const id = key.slice(4);
	const match = catalogs.dsos.find((d) => d.id === id || d.messier === id || d.name === ent.name);
	if (match) return match;
 } else if (key.startsWith("constellation:")) {
	const id = key.slice(14);
	const match = catalogs.constellations.find((c) => c.id === id || c.name === ent.name);
	if (match) return match;
 } else if (key === "sun:Sun" && snapshot.sun) {
	return { ...snapshot.sun, kind: "sun" };
 } else if (key === "moon:Moon" && snapshot.moon) {
	return { ...snapshot.moon, kind: "moon" };
 } else if (key.startsWith("planet:")) {
	const p = snapshot.planets.find((x) => x.name === ent.name || x.id === ent.id);
	if (p) return { ...p, kind: "planet" };
 } else if (key.startsWith("event:")) {
	const ev = getUnifiedEvents().find((x) => x.id === key);
	if (ev) return ev;
 }
 return { kind: ent.kind || "star", name: ent.name, ra: ent.ra, dec: ent.dec, mag: ent.mag };
}
function renderFavoritesSearchResults(q) {
 const box = $("search-results");
 const pag = $("favorites-pagination");
 const qNorm = q.toLowerCase();
 const allFavs = state.log.favorites || [];
 const filtered = qNorm ? allFavs.filter((f) => String(f.name || "").toLowerCase().includes(qNorm)) : allFavs;
 if (!filtered.length) {
	const empty = document.createElement("div");
	empty.className = "muted-small";
	empty.style.padding = "8px";
	empty.textContent = allFavs.length ? `No favorites matching "${q}".` : "No favorites saved yet. Tap ☆ Favorite in any object's Info Box.";
	box.appendChild(empty);
	return;
 }
 const totalPages = Math.max(1, Math.ceil(filtered.length / FAVORITES_PAGE_SIZE));
 state.favoritesPage = Math.max(1, Math.min(totalPages, state.favoritesPage));
 const startIdx = (state.favoritesPage - 1) * FAVORITES_PAGE_SIZE;
 const pageItems = filtered.slice(startIdx, startIdx + FAVORITES_PAGE_SIZE);
 for (const fav of pageItems) {
	const full = findFullObjectForEntry(fav), h = equatorialToHorizontal(full.ra, full.dec, state.location.lat, state.location.lon, snapshot.date);
	box.appendChild(mkItem(`★ ${fav.name}`, `${full.type || full.kind || "Favorite"} • Alt ${h.alt.toFixed(0)}° ${h.compass}`, () => slewAndInspect(full, h.az, h.alt, "search-panel")));
 }
 if (totalPages > 1) {
	pag.classList.remove("hidden");
	const prev = mk("button", "mini-btn", "◀ Prev");
	prev.disabled = state.favoritesPage <= 1;
	prev.addEventListener("click", () => { state.favoritesPage = Math.max(1, state.favoritesPage - 1); renderFavoritesSearchResults(q); });
	const next = mk("button", "mini-btn", "Next ▶");
	next.disabled = state.favoritesPage >= totalPages;
	next.addEventListener("click", () => { state.favoritesPage = Math.min(totalPages, state.favoritesPage + 1); renderFavoritesSearchResults(q); });
	pag.append(prev, mk("span", "muted-small", `Page ${state.favoritesPage} / ${totalPages} (${filtered.length} favorites)`), next);
 }
}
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
	basisLabel = "custom range";
 } else {
	const anchor = parseDay($("events-filter-date").value || state.eventsFilterDate) || snapshot.date;
	refDate = anchor;
	const span = state.eventsFilterSpan;
	if (span === "1d") { startDate = new Date(anchor.getTime() - 43200000); endDate = new Date(anchor.getTime() + 43200000); }
	else if (span === "90d") { startDate = new Date(anchor.getTime() - 90 * 86400000); endDate = new Date(anchor.getTime() + 90 * 86400000); }
	else if (span === "365d") { startDate = anchor; endDate = new Date(anchor.getTime() + 365 * 86400000); }
	else { startDate = new Date(anchor.getTime() - 30 * 86400000); endDate = new Date(anchor.getTime() + 30 * 86400000); }
	basisLabel = state.eventsDateEdited ? `from ${isoDay(anchor)}` : "displayed time";
 }
 const days = Math.max(1, Math.min(732, Math.ceil((endDate.getTime() - startDate.getTime()) / 86400000)));
 const fmt = (d) => formatDateTimeInTz(d, tzOff, { includeDate: true, includeTime: false, includeYear: true });
 return { refDate, startDate, endDate, days, summary: `Range: ${fmt(startDate)} – ${fmt(endDate)} (${basisLabel})` };
}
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
 $("events-range-summary").textContent = `${win.summary} • ${evaluated.length} match${evaluated.length === 1 ? "" : "es"}`;
 if (!evaluated.length) {
	const empty = mk("div", "muted-small", state.showHiddenInSearch
	 ? (q ? `No celestial events matching "${q}" in selected range.` : "No celestial events found in selected range.")
	 : "No events visible from your location in this range. Toggle 'Show events not visible from active location' or widen the range.");
	empty.style.padding = "8px";
	box.appendChild(empty);
	return;
 }
 for (const { ev, vis } of evaluated) {
	const datePart = ev.date ? `${formatDateTimeInTz(ev.date, tzOff, { includeYear: true })} ${tzLbl}` : "Active now";
	const statusTxt = (ev.eventType === "solar_eclipse" || ev.eventType === "lunar_eclipse") ? vis.reason : (vis.visible ? "" : vis.reason);
	const cls = `list-item${!vis.visible ? " search-item-hidden" : " search-item-intense"}`;
	box.appendChild(mkItem(
	 ev.fuzzy ? `${ev.name} (closest match)` : ev.name,
	 `${eventTypeLabel(ev.eventType)} • ${datePart}${statusTxt ? " • " + statusTxt : ""}`,
	 () => selectEvent(ev, { fromPanelId: "search-panel" }),
	 vis.alt != null ? `${vis.alt.toFixed(0)}° ${vis.compass}` : "Info",
	 cls
	));
 }
}
const formatCityLabel = (c) => {
 const reg = [c.s, c.cn || c.c].filter(Boolean).join(", "), iso = c.c ? ` (${c.c})` : "";
 return (reg ? `${c.n}, ${reg}${iso}` : `${c.n}${iso}`) + (c.fuzzy ? " (closest match)" : "");
};
function renderCityResults(query = "") {
 const list = $("city-results");
 list.replaceChildren();
 const { results, hint } = searchCitiesWithFuzzy(catalogs.cities, query, { limit: 15 });
 if (!results.length) {
	const empty = mk("div", "muted-small", hint || "Type at least 3 characters to search cities.");
	empty.style.padding = "6px 8px"; list.appendChild(empty); return;
 }
 for (const c of results) {
	const item = mk("div", "list-item");
	item.append(mk("span", null, formatCityLabel(c)), mk("span", "muted-small", `Bortle ${c.b}`));
	makeKeyboardActivatable(item);
	item.addEventListener("click", () => {
	 state.location = { name: [c.n, c.s && c.s !== c.n ? c.s : "", c.c].filter(Boolean).join(", "), lat: c.lat, lon: c.lon, tz: c.tz || null };
	 state.bortle = c.b; onLocationChanged(); showToast(`Location: ${state.location.name}`);
	});
	list.appendChild(item);
 }
}
function applyLocationEntry(entry, toastPrefix = "Location") {
 state.location = { name: entry.name, lat: entry.lat, lon: entry.lon, tz: entry.tz || null };
 if (entry.lightSettings) applyLightSettings(entry.lightSettings);
 else if (Number.isFinite(entry.bortle)) state.bortle = entry.bortle;
 setPanelOpen($("location-popover"), false);
 onLocationChanged();
 showToast(`${toastPrefix}: ${state.location.name}`);
}
function renderLocationPopover() {
 const q = ($("loc-pop-input")?.value || "").trim(), resBox = $("loc-pop-results"), quickBox = $("loc-pop-quick");
 resBox.replaceChildren();
 if (q) {
	resBox.classList.remove("hidden"); quickBox.classList.add("hidden");
	const coords = parseCoordQuery(q);
	if (coords) {
	 const name = `Custom (${coords.lat.toFixed(2)}, ${coords.lon.toFixed(2)})`;
	 resBox.appendChild(mkItem(name, `Apply coordinates • Lat ${coords.lat.toFixed(3)}°, Lon ${coords.lon.toFixed(3)}°`, () => applyLocationEntry({ name, lat: coords.lat, lon: coords.lon, tz: null }), "Set"));
	 return;
	}
	const { results, hint } = searchCitiesWithFuzzy(catalogs.cities, q, { limit: 10 });
	if (!results.length) {
	 const empty = mk("div", "muted-small", hint || "Type 3+ chars (or a 2-letter ISO code), or enter lat, lon.");
	 empty.style.padding = "6px 8px"; resBox.appendChild(empty); return;
	}
	for (const c of results) {
	 resBox.appendChild(mkItem(formatCityLabel(c), `${c.lat.toFixed(2)}°, ${c.lon.toFixed(2)}° • ${BORTLE_LABELS[c.b] || "Sky"}`, () => applyLocationEntry({ name: [c.n, c.s && c.s !== c.n ? c.s : "", c.c].filter(Boolean).join(", "), lat: c.lat, lon: c.lon, tz: c.tz || null, bortle: c.b }), `B${c.b}`));
	}
	return;
 }
 resBox.classList.add("hidden"); quickBox.classList.remove("hidden");
 const recBox = $("loc-pop-recents"), recents = (state.recentLocations || []).slice(0, 5);
 recBox.replaceChildren();
 $("loc-pop-recents-wrap").classList.toggle("hidden", recents.length === 0);
 for (const r of recents) {
	const active = nearLoc(r, state.location.lat, state.location.lon, 0.02) && r.name === state.location.name;
	recBox.appendChild(mkItem(active ? `• ${r.name}` : r.name, `${r.lat.toFixed(2)}°, ${r.lon.toFixed(2)}° • B${r.bortle ?? 4}`, () => applyLocationEntry(r), active ? "Active" : "Switch"));
 }
 const presBox = $("loc-pop-presets"), def = state.defaultLocation, presets = [...(state.presets || [])];
 presBox.replaceChildren();
 if (def && !presets.some((p) => nearLoc(p, def.lat, def.lon, 0.02))) presets.unshift(def);
 for (const p of presets) {
	const home = Boolean(def && nearLoc(p, def.lat, def.lon, 0.02) && p.name === def.name);
	presBox.appendChild(mkItem(home ? `🏠 ${p.name}` : p.name, formatLightSummary(p.lightSettings, p.bortle ?? 4), () => applyLocationEntry(p, "Switched to"), home ? "Home" : `B${p.bortle ?? 4}`));
 }
}
function renderDefaultLocationUi() {
 const sum = $("default-loc-summary");
 const editBtn = $("btn-edit-default-light");
 const clearBtn = $("btn-clear-default-loc");
 const editor = $("default-light-editor");
 if (!state.defaultLocation) {
	sum.textContent = "No default location set yet. Select your location below and tap Set Active as Default.";
	editBtn.classList.add("hidden");
	clearBtn.classList.add("hidden");
	editor.classList.add("hidden");
	return;
 }
 const def = state.defaultLocation;
 const ls = def.lightSettings || { bortle: def.bortle ?? 4, lightPollution: true, daylight: true, weather: false, manualMagLimit: null };
 sum.textContent = `${def.name} (${def.lat.toFixed(2)}°, ${def.lon.toFixed(2)}°) • ${formatLightSummary(ls, def.bortle)}`;
 editBtn.classList.remove("hidden");
 clearBtn.classList.remove("hidden");
 if (editingDefaultLights) {
	editor.classList.remove("hidden");
	$("def-bortle-slider").value = String(ls.bortle ?? def.bortle ?? 4);
	$("def-bortle-val").textContent = formatBortleLabel(ls.bortle ?? def.bortle ?? 4);
	const mv = ls.manualMagLimit == null ? 14 : Math.min(14, ls.manualMagLimit);
	$("def-mag-slider").value = String(mv);
	$("def-mag-val").textContent = mv >= 14 ? "Auto" : `${mv.toFixed(1)}m`;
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
	const empty = mk("div", "muted-small", "No saved presets yet.");
	empty.style.padding = "6px 8px";
	list.appendChild(empty);
	return;
 }
 for (let i = 0; i < state.presets.length; i++) {
	const p = state.presets[i], row = mk("div", "list-item");
	if (editingPresetIndex === i) {
	 row.style.flexDirection = "column";
	 row.style.alignItems = "stretch";
	 row.addEventListener("click", (ev) => ev.stopPropagation());
	 const ls = p.lightSettings || defLight(p.bortle ?? 4);
	 const nameIn = mk("input", "input-dark");
	 nameIn.type = "text"; nameIn.value = p.name;
	 const bortleWrap = mk("label", "muted-small", `Bortle: ${formatBortleLabel(ls.bortle ?? 4)}`);
	 const bortleIn = mk("input", "slider");
	 bortleIn.type = "range"; bortleIn.min = "1"; bortleIn.max = "9"; bortleIn.step = "1";
	 bortleIn.value = String(ls.bortle ?? p.bortle ?? 4);
	 bortleIn.addEventListener("input", () => { bortleWrap.textContent = `Bortle: ${formatBortleLabel(bortleIn.value)}`; });
	 const curMag = ls.manualMagLimit == null ? 14 : Math.min(14, ls.manualMagLimit);
	 const magWrap = mk("label", "muted-small", `Mag Filter: ${curMag >= 14 ? "Auto" : curMag.toFixed(1) + "m"}`);
	 const magIn = mk("input", "slider");
	 magIn.type = "range"; magIn.min = "1"; magIn.max = "14"; magIn.step = "0.5"; magIn.value = String(curMag);
	 magIn.addEventListener("input", () => {
		const v = Number(magIn.value);
		magWrap.textContent = `Mag Filter: ${v >= 14 ? "Auto" : v.toFixed(1) + "m"}`;
	 });
	 const togglesRow = mk("div", "toggle-grid");
	 const mkCheck = (labelTxt, checkedVal) => {
		const lbl = mk("label", "toggle"), cb = mk("input");
		cb.type = "checkbox"; cb.checked = checkedVal;
		lbl.append(cb, document.createTextNode(" " + labelTxt));
		return { lbl, cb };
	 };
	 const lpCb = mkCheck("Light Pollution", ls.lightPollution !== false);
	 const dlCb = mkCheck("Daylight", ls.daylight !== false);
	 const wxCb = mkCheck("Weather", Boolean(ls.weather));
	 togglesRow.append(lpCb.lbl, dlCb.lbl, wxCb.lbl);
	 const btnRow = mk("div", "btn-row");
	 const saveBtn = mk("button", "mini-btn accent", "Save Preset");
	 saveBtn.addEventListener("click", (ev) => {
		ev.stopPropagation();
		const nextName = nameIn.value.trim().slice(0, 60);
		if (!nextName) { showToast("Preset name cannot be empty."); return; }
		const bVal = Number(bortleIn.value), mVal = Number(magIn.value);
		p.name = nextName;
		p.bortle = bVal;
		p.lightSettings = { bortle: bVal, lightPollution: lpCb.cb.checked, daylight: dlCb.cb.checked, weather: wxCb.cb.checked, manualMagLimit: mVal >= 14 ? null : mVal };
		editingPresetIndex = -1;
		scheduleSaveSettings();
		syncUiControls();
		renderPresets();
		showToast(`Updated preset "${nextName}"`);
	 });
	 const cancelBtn = mk("button", "mini-btn", "Cancel");
	 cancelBtn.addEventListener("click", (ev) => { ev.stopPropagation(); editingPresetIndex = -1; renderPresets(); });
	 btnRow.append(saveBtn, cancelBtn);
	 row.append(nameIn, bortleWrap, bortleIn, magWrap, magIn, togglesRow, btnRow);
	 list.appendChild(row);
	 setTimeout(() => nameIn.focus(), 0);
	 continue;
	}
	const rowDiv = mk("div", "preset-row");
	const selectBtn = mk("button", "preset-select-btn");
	selectBtn.type = "button";
	selectBtn.append(mk("strong", null, p.name), mk("div", "muted-small", formatLightSummary(p.lightSettings, p.bortle ?? 4)));
	selectBtn.addEventListener("click", () => {
	 state.location = { name: p.name, lat: p.lat, lon: p.lon, tz: p.tz || null };
	 if (p.lightSettings) applyLightSettings(p.lightSettings);
	 else if (Number.isFinite(p.bortle)) state.bortle = p.bortle;
	 onLocationChanged();
	 showToast(`Switched to ${p.name}`);
	});
	const actions = mk("div");
	actions.style.display = "flex"; actions.style.gap = "4px"; actions.style.flexShrink = "0";
	const editBtn = mk("button", "mini-btn", "✎");
	editBtn.type = "button";
	editBtn.title = "Edit preset name & light settings";
	editBtn.setAttribute("aria-label", `Edit ${p.name}`);
	editBtn.addEventListener("click", () => { editingPresetIndex = i; renderPresets(); });
	const del = mk("button", "mini-btn danger", "✕");
	del.type = "button";
	del.title = "Delete preset";
	del.setAttribute("aria-label", `Delete ${p.name}`);
	del.addEventListener("click", async () => {
	 const ok = await showConfirmDialog({ title: "Delete Preset", message: `Delete saved location preset "${p.name}"?`, confirmLabel: "Delete", danger: true });
	 if (!ok) return;
	 state.presets.splice(i, 1);
	 if (editingPresetIndex === i) editingPresetIndex = -1;
	 else if (editingPresetIndex > i) editingPresetIndex--;
	 scheduleSaveSettings();
	 renderPresets();
	 showToast(`Deleted preset "${p.name}".`);
	});
	actions.append(editBtn, del);
	rowDiv.append(selectBtn, actions);
	list.appendChild(rowDiv);
 }
}
function renderPinnedTab() {
 $("guide-max-pinned").value = String(state.maxPinnedObjects);
 const list = $("pinned-list");
 list.replaceChildren();
 if (!state.pinnedObjects.length) {
	const empty = mk("div", "muted-small");
	appendTextWithNvEmojis(empty, "No pinned objects yet. Open any object or event and tap 📌 Pin Object.");
	empty.style.padding = "8px";
	list.appendChild(empty);
	return;
 }
 for (let i = 0; i < state.pinnedObjects.length; i++) {
	const pin = state.pinnedObjects[i], resolved = renderer._resolveObjEq(pin, snapshot) || pin;
	const h = Number.isFinite(resolved.ra) ? equatorialToHorizontal(resolved.ra, resolved.dec, state.location.lat, state.location.lon, snapshot.date) : null;
	const row = mk("div", "list-item"), left = mk("div"), nameEl = mk("strong");
	appendTextWithNvEmojis(nameEl, `📌 ${pin.name}`);
	left.append(
	 nameEl,
	 mk("div", "muted-small", h ? `Alt ${h.alt.toFixed(0)}° ${h.compass}${h.alt <= 0 ? " (below horizon)" : ""}` : "Event marker")
	);
	const rmBtn = mk("button", "mini-btn danger", "✕");
	rmBtn.title = "Unpin object";
	rmBtn.addEventListener("click", (ev) => {
	 ev.stopPropagation(); state.pinnedObjects.splice(i, 1); saveObservingLog(); renderPinnedTab(); updateInfoSheet(); showToast(`Unpinned ${pin.name}.`);
	});
	row.append(left, rmBtn);
	makeKeyboardActivatable(row);
	row.addEventListener("click", () => {
	 const full = findFullObjectForEntry({ key: pin.key || objectKey(pin), ...pin });
	 if (h) slewAndInspect(full, h.az, h.alt, "tonight-panel");
	 else { setPanelOpen($("tonight-panel"), false); openInfoSheet(full); }
	});
	list.appendChild(row);
 }
}
function renderTonightAndLog() {
 const tc = $("tonight-content");
 tc.replaceChildren();
 const tzInfo = getDisplayTzInfo(snapshot.date);
 const tzOff = tzInfo.offsetMin;
 const tzLbl = formatTzLabel(tzOff, tzInfo.fallbackToUtc ? "utc" : state.timezoneMode);
 state.tzFallbackWarn = state.timezoneMode === "location" && tzInfo.fallbackToUtc;
 if (!packSyncInFlight) setStatusStrip("");
 const addSection = (title) => {
	const h = mk("h3", null, title);
	h.style.cssText = "margin:8px 0 2px 0;font-size:12px;color:var(--accent);";
	tc.appendChild(h);
 };
 if (snapshot.moon && snapshot.moonHoriz) {
	addSection("Moon & Solar System");
	tc.appendChild(mkItem(
	 `Moon (${snapshot.moon.phaseName})`,
	 `${Math.round(snapshot.moon.illumination * 100)}% lit • Alt ${snapshot.moonHoriz.alt.toFixed(0)}° ${snapshot.moonHoriz.compass}`,
	 () => slewAndInspect({ ...snapshot.moon, kind: "moon" }, snapshot.moonHoriz.az, snapshot.moonHoriz.alt, "tonight-panel")
	));
 }
 const visPlanets = snapshot.planets
	.map((p) => ({ p, h: equatorialToHorizontal(p.ra, p.dec, state.location.lat, state.location.lon, snapshot.date) }))
	.filter((x) => x.h.alt > 2)
	.sort((a, b) => a.p.mag - b.p.mag);
 for (const { p, h } of visPlanets) {
	tc.appendChild(mkItem(`${p.name} (mag ${p.mag})`, `Planet • Alt ${h.alt.toFixed(0)}° ${h.compass}`, () => slewAndInspect({ ...p, kind: "planet" }, h.az, h.alt, "tonight-panel")));
 }
 addSection("Top Deep-Sky Targets Right Now");
 const limMag = snapshot.limiting?.nelm ?? 6.2;
 const topDsos = catalogs.dsos
	.map((d) => ({ d, h: equatorialToHorizontal(d.ra, d.dec, state.location.lat, state.location.lon, snapshot.date) }))
	.filter((x) => x.h.alt > 12 && (x.d.mag ?? 9) <= limMag + 0.5)
	.sort((a, b) => (a.d.mag ?? 9) - (b.d.mag ?? 9))
	.slice(0, 8);
 if (!topDsos.length) {
	tc.appendChild(mk("div", "muted-small", "Wait for darker skies, lower Bortle, or switch to Binoculars / Scope to reveal DSOs."));
 }
 for (const { d, h } of topDsos) {
	tc.appendChild(mkItem(`${d.messier || d.id}${d.name ? " — " + d.name : ""}`, `${d.type} • mag ${d.mag ?? "?"} • Alt ${h.alt.toFixed(0)}° ${h.compass}`, () => slewAndInspect(d, h.az, h.alt, "tonight-panel")));
 }
 addSection(`Upcoming Celestial Events (${tzLbl})`);
 const nowMs = snapshot.date.getTime();
 const endMs = nowMs + 45 * 86400000;
 const upcoming = getUnifiedEvents(snapshot.date).filter((ev) => !ev.date || (ev.date.getTime() >= nowMs - 3600000 && ev.date.getTime() <= endMs)).slice(0, 20);
 for (const ev of upcoming) {
	tc.appendChild(mkItem(ev.name, `${eventTypeLabel(ev.eventType)}${ev.date ? " • " + formatDateTimeInTz(ev.date, tzOff) : " • Active now"}`, () => selectEvent(ev, { fromPanelId: "tonight-panel" })));
 }
 renderPinnedTab();
 const lc = $("log-content");
 lc.replaceChildren();
 const entries = [
	...state.log.favorites.map((f) => ({ ...f, badge: "★ Favorite" })),
	...state.log.observed.map((o) => ({ ...o, badge: "✓ Observed" }))
 ];
 if (!entries.length) {
	lc.appendChild(mk("div", "muted-small", "Tap any star, planet, or nebula to add Favorites or log Observations."));
	return;
 }
 for (const ent of entries) {
	lc.appendChild(mkItem(ent.name, `${ent.badge}${ent.date ? " • " + ent.date.slice(0, 10) : ""}`, () => {
	 const full = findFullObjectForEntry(ent), h = equatorialToHorizontal(full.ra, full.dec, state.location.lat, state.location.lon, snapshot.date);
	 slewAndInspect(full, h.az, h.alt, "tonight-panel");
	}));
 }
}
function syncTimeMachineSpeedUi() {
 $("tm-play").textContent = !state.timeLive && state.playbackSpeed !== 0 ? "Pause" : "Play";
 $("tm-speed-label").textContent = formatPlaybackSpeed(state.playbackSpeed, { timeLive: state.timeLive });
}
function syncUiControls() {
 document.documentElement.classList.toggle("night-vision", Boolean(state.toggles.nightVision));
 $("app").classList.toggle("night-vision", Boolean(state.toggles.nightVision));
 $("app").classList.toggle("no-animations", state.toggles.uiAnimations === false);
 syncHudLocationLabel();
 $("loc-current-label").textContent = `Active: ${state.location.name} (${state.location.lat.toFixed(2)}°, ${state.location.lon.toFixed(2)}°)`;
 const tierEl = $("tier-label");
 if (tierEl) {
	tierEl.replaceChildren();
	if (state.equipmentMode === "long_exposure") {
	 tierEl.append(mk("span", "tier-long", "Long Exposure"), mk("span", "tier-short", "Long Exp"));
	} else if (state.equipmentMode === "amateur") {
	 tierEl.append(mk("span", "tier-long", "Binoculars / Scope"), mk("span", "tier-short", "Bino/Scope"));
	} else {
	 tierEl.textContent = "Naked Eye";
	}
 }
 $("btn-tier").classList.toggle("active", state.equipmentMode !== "naked_eye");
 if ($("optics-mode-select")) $("optics-mode-select").value = state.equipmentMode;
 $("btn-const").classList.toggle("active", state.toggles.constellations);
 $("btn-horizon").classList.toggle("active", state.toggles.horizon);
 const anyEnvOn = Boolean(state.toggles.weather || state.toggles.daylight || state.toggles.lightPollution);
 $("btn-env-toggle").classList.toggle("active", anyEnvOn);
 $("env-toggle-label").textContent = anyEnvOn ? "Filters On" : "Filters Off";
 $("btn-home").classList.toggle("active", Boolean(state.defaultLocation));
 $("btn-night-vision").classList.toggle("active", Boolean(state.toggles.nightVision));
 $("btn-night-vision").setAttribute("aria-pressed", state.toggles.nightVision ? "true" : "false");
 $("tog-always-default").checked = Boolean(state.alwaysOpenDefaultLocation);
 renderDefaultLocationUi();
 if (isPanelOpen($("location-popover"))) renderLocationPopover();
 const tzInfo = getDisplayTzInfo(snapshot.date);
 const tzOff = tzInfo.offsetMin;
 const tzLbl = formatTzLabel(tzOff, tzInfo.fallbackToUtc ? "utc" : state.timezoneMode);
 state.tzFallbackWarn = state.timezoneMode === "location" && tzInfo.fallbackToUtc;
 if (!packSyncInFlight) setStatusStrip("");
 $("tz-mode-select").value = state.timezoneMode;
 $("tm-tz-select").value = state.timezoneMode;
 $("tm-tz-badge").textContent = tzLbl;
 $("tz-custom-row").classList.toggle("hidden", state.timezoneMode !== "custom");
 if ($("tz-custom-input") && document.activeElement !== $("tz-custom-input") && !$("tz-custom-input").value) {
	$("tz-custom-input").value = formatTzLabel(state.customTzOffsetMin, "custom");
 }
 $("tz-active-summary").textContent = `Active display offset: ${tzLbl}`;
 $("bortle-slider").value = String(state.bortle);
 $("bortle-val").textContent = formatBortleLabel(state.bortle);
 const magDisp = state.manualMagLimit === null || state.manualMagLimit >= 14 ? 14 : state.manualMagLimit;
 $("mag-slider").value = String(magDisp);
 $("mag-val").textContent = magDisp >= 14 ? "Auto" : `${magDisp.toFixed(1)}m`;
 $("reticle-select").value = String(state.fovReticleDeg);
 for (const [id, key] of TOGGLE_UI_MAP) $(id).checked = state.toggles[key];
 $("tog-search-hidden").checked = state.showHiddenInSearch;
 $("settings-max-pinned").value = String(state.maxPinnedObjects);
 $("guide-max-pinned").value = String(state.maxPinnedObjects);
 syncWeatherSummaryOnly();
 syncZoomSlider();
 syncTimeMachineSpeedUi();
 $("events-age-input").value = String(state.eventsMaxAgeDays ?? 7);
 if ($("tog-events-auto-refresh")) $("tog-events-auto-refresh").checked = Boolean(state.eventsAutoRefresh);
 if (state.dynamicEvents?.updatedAtIso) {
	$("events-status-text").textContent =
	 `Updated ${state.dynamicEvents.updatedAtIso.slice(0, 10)} (${(state.dynamicEvents.eclipses || []).length} eclipses, ${(state.dynamicEvents.comets || []).length} comets).`;
 } else {
	$("events-status-text").textContent = isStandalone
	 ? "Offline moon/meteor/planet events active. Tap Update Events Now for USNO & COBS."
	 : "Offline moon/meteor/planet events active. Daily cron checks USNO & COBS.";
 }
 if (isStandalone) {
	syncStandaloneUi({ $, state, catalogs });
 }
 if ($("kin-highlight-bar")) {
	if (state.kinHighlight) {
	 $("kin-highlight-bar").classList.remove("hidden");
	 const hlMeta = [
		state.kinHighlight.location?.name || "",
		state.kinHighlight.datetimeIso ? state.kinHighlight.datetimeIso.slice(0, 16).replace("T", " ") + " UTC" : ""
	 ].filter(Boolean).join(" • ");
	 $("kin-highlight-label").textContent = `Kin Highlight: ${state.kinHighlight.name}${hlMeta ? ` (${hlMeta})` : ""}`;
	} else {
	 $("kin-highlight-bar").classList.add("hidden");
	}
 }
 $("manual-lat").value = state.location.lat.toFixed(2);
 $("manual-lon").value = state.location.lon.toFixed(2);
 kinCompanion?.syncVisibility();
 updateVisChartLegendAndNote();
 refreshMarquees();
}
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
	const maxW = Math.max(260, (window.innerWidth || 390) - origLeft - 8), maxH = Math.max(220, (window.innerHeight || 640) - origTop - 8);
	sheet.style.width = `${Math.round(Math.max(260, Math.min(maxW, origW + ev.clientX - startX)))}px`;
	sheet.style.height = `${Math.round(Math.max(220, Math.min(maxH, origH + ev.clientY - startY)))}px`;
	refreshMarquees();
 });
 const endResize = () => { resizing = false; };
 resizer.addEventListener("pointerup", endResize); resizer.addEventListener("pointercancel", endResize);
}
/**
 * Refresh solar, lunar, planetary, and eclipse ephemeris fields inside `snapshot` for `targetDate`.
 * @param {Date} targetDate Timestamp to compute ephemeris at
 */
function refreshSkySnapshotAt(targetDate) {
 snapshot.sun = sunPosition(targetDate);
 snapshot.sunHoriz = equatorialToHorizontal(snapshot.sun.ra, snapshot.sun.dec, state.location.lat, state.location.lon, targetDate, true, { ofDate: true });
 snapshot.moon = topocentricMoonPosition(targetDate, state.location.lat, state.location.lon);
 snapshot.moonHoriz = equatorialToHorizontal(snapshot.moon.ra, snapshot.moon.dec, state.location.lat, state.location.lon, targetDate, true, { ofDate: true });
 snapshot.planets = planetPositions(targetDate);
 snapshot.solarEclipse = solarEclipseState(targetDate, state.location.lat, state.location.lon);
 snapshot.lunarEclipse = lunarEclipseState(targetDate, state.location.lat, state.location.lon);
 unifiedEventsKey = "";
}
function jumpToEventState(ev, targetDate, bestLoc = null) {
 if (bestLoc) { state.location = { name: bestLoc.label, lat: bestLoc.lat, lon: bestLoc.lon, tz: bestLoc.tz || null }; onLocationChanged(); }
 if (targetDate) { state.timeLive = false; state.playbackSpeed = 0; state.fixedTimeMs = targetDate.getTime(); state.sliderBaseMs = targetDate.getTime(); lastEphemerisMs = 0; snapshot.date = targetDate; $("tm-slider").value = "0"; syncTimeMachineSpeedUi(); selectWeatherForScreenDate(targetDate); }
 const dt = snapshot.date;
 refreshSkySnapshotAt(dt);
 const freshEv = getUnifiedEvents(dt).find((x) => x.id === ev.id) || ev;
 state.selectedObject = freshEv;
 const pos = resolveEventPosition(freshEv, dt);
 if (pos) { const h = equatorialToHorizontal(pos.ra, pos.dec, state.location.lat, state.location.lon, dt); renderer.slewTo(h.az, Math.max(-80, h.alt)); }
 syncUiControls(); updateInfoSheet();
}
/**
 * Jump the sky dome, Time Machine, active location, and selection to a predicted Visibility Planner window.
 * @param {{date?:Date,location?:object|null,targets?:Array<object>}} [options={}] Window target parameters
 */
function jumpToSkyWindow({ date, location = null, targets = [] } = {}) {
 if (location && Number.isFinite(location.lat) && Number.isFinite(location.lon) && !nearLoc(state.location, location.lat, location.lon, 0.02)) {
	state.location = {
	 name: String(location.name || "Observing Site"),
	 lat: location.lat,
	 lon: location.lon,
	 tz: location.tz || null
	};
	if (Number.isFinite(location.bortle)) state.bortle = Math.max(1, Math.min(9, Math.round(location.bortle)));
	if (["naked_eye", "amateur", "long_exposure"].includes(location.equipmentMode)) state.equipmentMode = location.equipmentMode;
	onLocationChanged();
 }
 if (date instanceof Date && !Number.isNaN(date.getTime())) {
	state.timeLive = false;
	state.playbackSpeed = 0;
	state.fixedTimeMs = date.getTime();
	state.sliderBaseMs = date.getTime();
	lastEphemerisMs = 0;
	lastMapEventsMs = 0;
	lastHudTimeText = "";
	snapshot.date = date;
	$("tm-slider").value = "0";
	syncTimeMachineSpeedUi();
	selectWeatherForScreenDate(date);
	// Update top HUD clock immediately so "LIVE" disappears synchronously without waiting for next tick()
	const tzInfo = getDisplayTzInfo(date);
	const tzLabel = formatTzLabel(tzInfo.offsetMin, tzInfo.fallbackToUtc ? "utc" : state.timezoneMode);
	const jumpedTimeText = `${formatDateTimeInTz(date, tzInfo.offsetMin)}${state.timezoneMode === "user" ? "" : ` ${tzLabel}`}`;
	if ($("hud-time-text")) $("hud-time-text").textContent = jumpedTimeText;
	lastHudTimeText = jumpedTimeText;
 }
 const activeDate = snapshot.date;
 refreshSkySnapshotAt(activeDate);
 const firstTarget = targets?.[0];
 if (firstTarget) {
	const horiz = Number.isFinite(firstTarget.az) && Number.isFinite(firstTarget.alt)
	 ? firstTarget
	 : (Number.isFinite(firstTarget.ra) && Number.isFinite(firstTarget.dec)
		? equatorialToHorizontal(firstTarget.ra, firstTarget.dec, state.location.lat, state.location.lon, activeDate)
		: null);
	if (horiz) renderer.slewTo(horiz.az, Math.max(-80, horiz.alt));
	const resolvedObj = firstTarget.kind === "event"
	 ? getUnifiedEvents(activeDate).find((ev) => (firstTarget.id && ev.id === firstTarget.id) || ev.name === firstTarget.name)
	 : searchObjectsWithFuzzy(firstTarget.name, catalogs, activeDate, {
		lat: state.location.lat,
		lon: state.location.lon,
		showHidden: true,
		limit: 1
	 })[0]?.obj;
	if (resolvedObj) {
	 state.selectedObject = resolvedObj;
	 updateInfoSheet();
	}
 }
 syncUiControls();
}
/** Build a condensed sky/session context snapshot for the in-screen Kin Companion prompt @returns {obj} Compact context payload including view, optics, toggles, log summary and active reminders */
function buildCondensedSkyContext() {
 const dt = snapshot.date || new Date();
 const topObjects = [
	...(snapshot.moonHoriz?.alt > 0 ? [{ name: "Moon", kind: "moon", alt: Math.round(snapshot.moonHoriz.alt), az: Math.round(snapshot.moonHoriz.az) }] : []),
	...(snapshot.planets || []).map((p) => ({ name: p.name, kind: "planet", mag: p.mag, ...equatorialToHorizontal(p.ra, p.dec, state.location.lat, state.location.lon, dt) })).filter((x) => x.alt > 2).slice(0, 4),
	...catalogs.stars.slice(0, 80).map((s) => ({ name: s.name || s.id, kind: "star", mag: s.mag, ...equatorialToHorizontal(s.ra, s.dec, state.location.lat, state.location.lon, dt) })).filter((x) => x.name && x.alt > 12).slice(0, 5)
 ].map((o) => ({ name: o.name, kind: o.kind, mag: o.mag ?? null, alt: Math.round(o.alt), az: Math.round(o.az) }));
 const toggles = {};
 for (const k of FILTER_KEYS) toggles[k] = Boolean(state.toggles[k]);
 const sel = state.selectedObject;
 let selectedInfo = null;
 if (sel) {
	const selPos = sel.kind === "event" ? resolveEventPosition(sel, dt) : (Number.isFinite(sel.ra) && Number.isFinite(sel.dec) ? { ra: sel.ra, dec: sel.dec } : null);
	const selH = selPos ? equatorialToHorizontal(selPos.ra, selPos.dec, state.location.lat, state.location.lon, dt, true, { ofDate: sel.kind === "sun" || sel.kind === "moon" }) : null;
	selectedInfo = {
	 name: String(objectDisplayName(sel)).slice(0, 60),
	 kind: sel.kind,
	 ...(sel.type ? { type: sel.type } : {}),
	 ...(sel.con ? { con: sel.con } : {}),
	 ...(Number.isFinite(sel.mag) ? { mag: Number(sel.mag.toFixed(2)) } : {}),
	 ...(selH ? { alt: Math.round(selH.alt), az: Math.round(selH.az) } : {}),
	 ...(sel.summary ? { summary: String(sel.summary).slice(0, 140) } : {})
	};
 }
 return {
	location: { name: String(state.location.name || "").slice(0, 60), lat: Number(state.location.lat.toFixed(3)), lon: Number(state.location.lon.toFixed(3)), bortle: state.bortle },
	timeIso: dt.toISOString(), timeLive: state.timeLive,
	camera: { az: Math.round(state.camera.az), alt: Math.round(state.camera.alt), fov: Math.round(state.camera.fov) },
	nelm: snapshot.limiting?.nelm ?? 6.2,
	weather: state.weather ? `${state.weather.cloudCoverPct}% clouds (${state.weather.rating || "Forecast"})` : "off",
	selected: selectedInfo,
	following: state.followObject ? String(objectDisplayName(state.followObject)).slice(0, 60) : null,
	optics: { mode: state.equipmentMode, bortle: state.bortle, reticle: state.fovReticleDeg, magLimit: state.manualMagLimit },
	toggles,
	logSummary: { observedCount: state.log.observed.length, favoritesCount: state.log.favorites.length, pinned: state.pinnedObjects.slice(0, 8).map((p) => String(p.name || "").slice(0, 40)) },
	reminders: (kinCompanion?.getActiveRemindersSummary?.() || []).map((r) => ({ ...r, title: String(r.title || "").slice(0, 50) })),
	topObjects, topEvents: (snapshot.mapEvents || []).filter((e) => e.visible).slice(0, 5).map((e) => ({ name: String(e.name || "").slice(0, 60), type: e.eventType }))
 };
}
function captureViewSnapshot(actions = null) {
 const list = Array.isArray(actions) ? actions : (actions ? [actions] : null);
 const needsPin = !list || list.some((a) => String(a?.type || "").toLowerCase() === "pin");
 const needsLog = !list || list.some((a) => String(a?.type || "").toLowerCase() === "log_object");
 return {
	camera: { ...state.camera }, location: { ...state.location }, bortle: state.bortle,
	equipmentMode: state.equipmentMode, fovReticleDeg: state.fovReticleDeg, manualMagLimit: state.manualMagLimit,
	timeLive: state.timeLive, fixedTimeMs: state.fixedTimeMs, playbackSpeed: state.playbackSpeed,
	toggles: { ...state.toggles },
	selectedKey: state.selectedObject ? objectKey(state.selectedObject) : null,
	selectedName: state.selectedObject ? objectDisplayName(state.selectedObject) : null,
	followKey: state.followObject ? objectKey(state.followObject) : null,
	followName: state.followObject ? objectDisplayName(state.followObject) : null,
	...(needsPin ? { pinnedObjects: state.pinnedObjects.map((p) => ({ ...p })) } : {}),
	...(needsLog ? {
	 log: {
		observed: state.log.observed.map((o) => ({ ...o })),
		favorites: state.log.favorites.map((f) => ({ ...f }))
	 }
	} : {})
 };
}
function resolveSnapshotObject(key, name) {
 if (!key && !name) return null;
 if (key && key.startsWith("event:")) return getUnifiedEvents(snapshot.date).find((e) => e.id === key) || null;
 if (name) return searchObjectsWithFuzzy(name, catalogs, snapshot.date, { lat: state.location.lat, lon: state.location.lon, showHidden: true, limit: 1 })[0]?.obj || null;
 return null;
}
async function restoreViewSnapshot(snap) {
 if (!snap) return;
 const selObj = snap.selectedObject || resolveSnapshotObject(snap.selectedKey, snap.selectedName);
 const folObj = snap.followObject || resolveSnapshotObject(snap.followKey, snap.followName);
 Object.assign(state, {
	camera: { ...snap.camera }, location: { ...snap.location }, bortle: snap.bortle,
	...(snap.equipmentMode ? { equipmentMode: snap.equipmentMode } : {}),
	...(snap.fovReticleDeg !== undefined ? { fovReticleDeg: snap.fovReticleDeg } : {}),
	...(snap.manualMagLimit !== undefined ? { manualMagLimit: snap.manualMagLimit } : {}),
	timeLive: snap.timeLive, fixedTimeMs: snap.fixedTimeMs, playbackSpeed: snap.playbackSpeed,
	toggles: { ...snap.toggles }, selectedObject: selObj, followObject: folObj
 });
 let logChanged = false;
 if (Array.isArray(snap.pinnedObjects)) {
	state.pinnedObjects = snap.pinnedObjects.map((p) => ({ ...p }));
	logChanged = true;
 }
 if (snap.log && typeof snap.log === "object") {
	state.log = {
	 observed: Array.isArray(snap.log.observed) ? snap.log.observed.map((o) => ({ ...o })) : state.log.observed,
	 favorites: Array.isArray(snap.log.favorites) ? snap.log.favorites.map((f) => ({ ...f })) : state.log.favorites
	};
	logChanged = true;
 }
 if (logChanged) {
	saveObservingLog();
	renderPinnedTab();
	if (isPanelOpen($("tonight-panel"))) renderTonightAndLog();
	if (isPanelOpen($("search-panel")) && state.searchTab === "favorites") renderSearchPanel();
 }
 if (Array.isArray(snap.reminderUndos) && snap.reminderUndos.length) {
	await kinCompanion?.undoReminderActions?.(snap.reminderUndos);
 }
 lastEphemerisMs = 0; lastMapEventsMs = 0; scheduleSaveSettings(); syncUiControls();
 if (selObj) updateInfoSheet(); else setPanelOpen($("info-sheet"), false);
}
/** Execute a sanitized UI action emitted by the in-screen Kin Companion @param {obj} act Sanitized action descriptor @returns {Promise<void>} */
async function executeKinUiAction(act) {
 if (!act || !act.type) return;
 const t = String(act.type).toLowerCase();
 if (t === "slew") {
	state.followObject = null;
	if (Number.isFinite(act.fov)) setCameraFov(Math.max(5, Math.min(115, act.fov)));
	if (Number.isFinite(act.az) && Number.isFinite(act.alt)) renderer.slewTo(((act.az % 360) + 360) % 360, Math.max(-85, Math.min(89, act.alt)));
 } else if (t === "select_object" && act.query) {
	const hit = searchObjectsWithFuzzy(String(act.query).slice(0, 120), catalogs, snapshot.date, { lat: state.location.lat, lon: state.location.lon, lim: snapshot.limiting, showHidden: true, limit: 1 })[0];
	if (hit) slewAndInspect(hit.obj, hit.az, hit.alt);
 } else if (t === "jump_event" && act.query) {
	const ev = searchEvents(getUnifiedEvents(snapshot.date), String(act.query).slice(0, 120), { limit: 1 })[0];
	if (ev) { if (act.bestLocation) { await ensureCitiesLoaded(); const b = findBestViewingLocationAndTime(ev, catalogs.cities); jumpToEventState(ev, b.date, b); } else jumpToEventState(ev, ev.date || snapshot.date); }
 } else if (t === "set_location") {
	if (Number.isFinite(act.lat) && Number.isFinite(act.lon)) {
	 const lat = Math.max(-90, Math.min(90, act.lat)), lon = Math.max(-180, Math.min(180, act.lon));
	 state.location = { name: String(act.name || `Custom (${lat.toFixed(2)}, ${lon.toFixed(2)})`).slice(0, 80), lat, lon, tz: null };
	 onLocationChanged();
	} else if (act.query || act.name) {
	 await ensureCitiesLoaded();
	 const c = searchCitiesWithFuzzy(catalogs.cities, String(act.query || act.name).slice(0, 120), { limit: 1 }).results[0];
	 if (c) { state.location = { name: [c.n, c.s && c.s !== c.n ? c.s : "", c.c].filter(Boolean).join(", "), lat: c.lat, lon: c.lon, tz: c.tz || null }; state.bortle = c.b; onLocationChanged(); }
	}
 } else if (t === "set_time") {
	if (act.live) { state.timeLive = true; state.fixedTimeMs = null; state.playbackSpeed = 0; }
	else if (act.iso) { const ms = Date.parse(act.iso); if (Number.isFinite(ms)) { state.timeLive = false; state.playbackSpeed = 0; state.fixedTimeMs = ms; state.sliderBaseMs = ms; } }
	lastEphemerisMs = 0; lastMapEventsMs = 0; syncTimeMachineSpeedUi(); syncUiControls();
 } else if (t === "playback" && Number.isFinite(act.speed)) {
	if (state.fixedTimeMs === null) state.fixedTimeMs = snapshot.date.getTime();
	state.timeLive = false; state.playbackSpeed = Math.max(-86400, Math.min(86400, Number(act.speed))); syncTimeMachineSpeedUi();
 } else if (t === "pin") {
	if (act.clearAll === true) {
	 state.pinnedObjects = []; saveObservingLog(); renderPinnedTab(); updateInfoSheet();
	} else if (act.remove === true && act.query) {
	 const qNorm = normalizeSearchText(act.query);
	 const hit = searchObjectsWithFuzzy(String(act.query).slice(0, 120), catalogs, snapshot.date, { lat: state.location.lat, lon: state.location.lon, showHidden: true, limit: 1 })[0];
	 const targetKey = hit ? objectKey(hit.obj) : "";
	 const idx = state.pinnedObjects.findIndex((p) => (targetKey && objectKey(p) === targetKey) || normalizeSearchText(p.name || "") === qNorm || normalizeSearchText(p.name || "").includes(qNorm));
	 if (idx >= 0) { state.pinnedObjects.splice(idx, 1); saveObservingLog(); renderPinnedTab(); updateInfoSheet(); }
	} else if (act.query) {
	 const hit = searchObjectsWithFuzzy(String(act.query).slice(0, 120), catalogs, snapshot.date, { lat: state.location.lat, lon: state.location.lon, lim: snapshot.limiting, showHidden: true, limit: 1 })[0];
	 if (hit && state.pinnedObjects.length < state.maxPinnedObjects) { const k = objectKey(hit.obj); if (!state.pinnedObjects.some((p) => objectKey(p) === k)) { state.pinnedObjects.push({ key: k, kind: hit.obj.kind, id: hit.obj.id, hip: hit.obj.hip, hr: hit.obj.hr, name: objectDisplayName(hit.obj), ra: hit.obj.ra, dec: hit.obj.dec }); saveObservingLog(); renderPinnedTab(); updateInfoSheet(); } }
	}
 } else if (t === "follow") {
	if (act.stop === true) {
	 state.followObject = null; updateInfoSheet();
	} else if (act.query) {
	 const hit = searchObjectsWithFuzzy(String(act.query).slice(0, 120), catalogs, snapshot.date, { lat: state.location.lat, lon: state.location.lon, lim: snapshot.limiting, showHidden: true, limit: 1 })[0];
	 if (hit) { state.followObject = hit.obj; slewAndInspect(hit.obj, hit.az, hit.alt); }
	}
 } else if (t === "toggle_filter") {
	for (const k of FILTER_KEYS) if (typeof act[k] === "boolean") state.toggles[k] = act[k];
	if (state.toggles.weather) refreshWeatherDirect(); scheduleSaveSettings(); syncUiControls();
 } else if (t === "set_optics") {
	if (act.equipmentMode && ["naked_eye", "amateur", "long_exposure"].includes(act.equipmentMode)) state.equipmentMode = act.equipmentMode;
	if (Number.isFinite(act.bortle)) state.bortle = Math.max(1, Math.min(9, Math.round(act.bortle)));
	if (Number.isFinite(act.fovReticleDeg)) state.fovReticleDeg = Math.max(0, Math.min(20, Number(act.fovReticleDeg)));
	if (act.manualMagLimit === null) state.manualMagLimit = null;
	else if (Number.isFinite(act.manualMagLimit)) state.manualMagLimit = Math.max(1, Math.min(14, Number(act.manualMagLimit)));
	scheduleSaveSettings(); syncUiControls();
 } else if (t === "log_object" && act.query) {
	const hit = searchObjectsWithFuzzy(String(act.query).slice(0, 120), catalogs, snapshot.date, { lat: state.location.lat, lon: state.location.lon, showHidden: true, limit: 1 })[0];
	if (hit?.obj && hit.obj.kind !== "event") {
	 const obj = hit.obj, key = objectKey(obj), name = objectDisplayName(obj);
	 if (typeof act.favorite === "boolean") {
		const fi = state.log.favorites.findIndex((x) => x.key === key);
		if (act.favorite && fi < 0) {
		 if (state.log.favorites.length >= MAX_FAVORITES_LOG) state.log.favorites.shift();
		 state.log.favorites.push({ key, name, ra: obj.ra, dec: obj.dec });
		} else if (!act.favorite && fi >= 0) state.log.favorites.splice(fi, 1);
	 }
	 if (typeof act.observed === "boolean") {
		const oi = state.log.observed.findIndex((x) => x.key === key);
		if (act.observed && oi < 0) {
		 if (state.log.observed.length >= MAX_OBSERVED_LOG) state.log.observed.shift();
		 state.log.observed.push({ key, name, ra: obj.ra, dec: obj.dec, date: snapshot.date.toISOString() });
		} else if (!act.observed && oi >= 0) state.log.observed.splice(oi, 1);
	 }
	 saveObservingLog(); updateInfoSheet();
	 if (isPanelOpen($("tonight-panel"))) renderTonightAndLog();
	 if (isPanelOpen($("search-panel")) && state.searchTab === "favorites") renderSearchPanel();
	}
 } else if (t === "manage_reminder") {
	return await kinCompanion?.applyReminderAction?.(act);
 }
}
function bindEvents() {
 const onViewportResize = () => {
	renderer.resize();
	clampInfoSheetToViewport();
	refreshMarquees();
 };
 window.addEventListener("resize", onViewportResize);
 new ResizeObserver(onViewportResize).observe($("app"));
 attachDragAndResize($("info-sheet"), $("info-drag-handle"), $("info-resize-handle"));
 windowManager.registerWindow($("info-sheet"));
 $("btn-confirm-ok")?.addEventListener("click", () => {
	const m = $("app-confirm-modal"); m?.classList.add("hidden"); m?.setAttribute("aria-hidden", "true");
	if (activeConfirmResolve) { const r = activeConfirmResolve; activeConfirmResolve = null; r(true); }
 });
 $("btn-confirm-cancel")?.addEventListener("click", () => {
	const m = $("app-confirm-modal"); m?.classList.add("hidden"); m?.setAttribute("aria-hidden", "true");
	if (activeConfirmResolve) { const r = activeConfirmResolve; activeConfirmResolve = null; r(false); }
 });
 $("hud-status-strip")?.addEventListener("click", () => {
	if (storageGuard.settingsReadFailed || storageGuard.logReadFailed) retryFailedStateReads();
 });
 $("btn-export-copy")?.addEventListener("click", async () => {
	const ta = $("export-modal-text");
	if (await copyTextSafe(ta.value)) showToast("Copied export to clipboard!");
	else { ta.select(); showToast("Select text and press Ctrl/Cmd+C to copy."); }
 });
 $("btn-export-close")?.addEventListener("click", () => {
	const m = $("app-export-modal"); m?.classList.add("hidden"); m?.setAttribute("aria-hidden", "true");
 });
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
		state.followObject = null;
	 }
	 const degPerPx = state.camera.fov / Math.max(1, Math.min(renderer.width, renderer.height));
	 state.camera.az = (state.camera.az - dx * degPerPx + 360) % 360;
	 state.camera.alt = Math.max(-88, Math.min(88, state.camera.alt + dy * degPerPx));
	 if (dragMoved) showNavTelemetry();
	} else if (pointers.size === 2) {
	 dragMoved = true;
	 const pts = [...pointers.values()];
	 const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
	 if (lastPinchDist && dist > 0) {
		setCameraFov(state.camera.fov * (lastPinchDist / dist));
	 }
	 lastPinchDist = dist;
	}
 });
 const clearPointer = (ev) => {
	pointers.delete(ev.pointerId);
	if (pointers.size < 2) lastPinchDist = null;
 };
 canvas.addEventListener("pointercancel", clearPointer);
 canvas.addEventListener("lostpointercapture", clearPointer);
 canvas.addEventListener("pointerup", (ev) => {
	clearPointer(ev);
	if (!dragMoved && pointers.size === 0) {
	 const rect = canvas.getBoundingClientRect();
	 const hit = renderer.hitTest(ev.clientX - rect.left, ev.clientY - rect.top, snapshot);
	 if (hit) openInfoSheet(hit);
	 else { setPanelOpen($("info-sheet"), false); closePopovers(); }
	}
 });
 canvas.addEventListener("wheel", (ev) => {
	ev.preventDefault();
	const factor = ev.deltaY > 0 ? 1.1 : 0.9;
	setCameraFov(state.camera.fov * factor);
 }, { passive: false });
 // Desktop vertical zoom rail (semitransparent at rest, opaque on delayed hover / immediate drag)
 const zoomRail = $("zoom-rail");
 const zoomSlider = $("zoom-slider");
 let zoomHovering = false;
 let zoomDragging = false;
 const setZoomOpaqueDelayed = () => {
	clearTimeout(zoomHoverTimer);
	clearTimeout(zoomFadeTimer);
	zoomHoverTimer = setTimeout(() => {
	 if (zoomHovering || zoomDragging) zoomRail.classList.add("opaque");
	}, 300);
 };
 const scheduleZoomFade = () => {
	clearTimeout(zoomHoverTimer);
	clearTimeout(zoomFadeTimer);
	zoomFadeTimer = setTimeout(() => {
	 if (!zoomHovering && !zoomDragging) zoomRail.classList.remove("opaque");
	}, 1200);
 };
 zoomRail.addEventListener("pointerenter", () => { zoomHovering = true; setZoomOpaqueDelayed(); });
 zoomRail.addEventListener("pointerleave", () => { zoomHovering = false; scheduleZoomFade(); });
 zoomRail.addEventListener("focusin", () => { zoomRail.classList.add("opaque"); });
 zoomRail.addEventListener("focusout", () => { zoomHovering = false; scheduleZoomFade(); });
 zoomSlider.addEventListener("pointerdown", () => {
	zoomDragging = true;
	clearTimeout(zoomHoverTimer);
	clearTimeout(zoomFadeTimer);
	zoomRail.classList.add("opaque");
 });
 window.addEventListener("pointerup", () => {
	if (zoomDragging) {
	 zoomDragging = false;
	 scheduleZoomFade();
	}
 });
 zoomSlider.addEventListener("input", (e) => {
	zoomRail.classList.add("opaque");
	state.camera.fov = Math.max(5, Math.min(115, sliderToFov(e.target.value)));
	showNavTelemetry();
 });
 $("btn-zoom-in").addEventListener("click", () => { zoomRail.classList.add("opaque"); setCameraFov(state.camera.fov * 0.85); scheduleZoomFade(); });
 $("btn-zoom-out").addEventListener("click", () => { zoomRail.classList.add("opaque"); setCameraFov(state.camera.fov * 1.18); scheduleZoomFade(); });
 $("btn-zoom-reset").addEventListener("click", () => { zoomRail.classList.add("opaque"); setCameraFov(72); scheduleZoomFade(); });
 // Full keyboard navigation (arrows pan, PageUp/Down zoom, Home resets zoom, Esc closes)
 window.addEventListener("keydown", (ev) => {
	if (ev.key === "Escape") {
	 if (!$("app-confirm-modal")?.classList.contains("hidden")) { $("btn-confirm-cancel")?.click(); return; }
	 if (!$("app-export-modal")?.classList.contains("hidden")) { $("btn-export-close")?.click(); return; }
	 if (!$("vis-chart-popover").classList.contains("hidden")) { hideVisPopover(); return; }
	 if (isPanelOpen($("location-popover"))) { setPanelOpen($("location-popover"), false); return; }
	 if (isPanelOpen($("time-machine"))) { setPanelOpen($("time-machine"), false); return; }
	 if (kinCompanion?.isOpen()) { kinCompanion.close(); return; }
	 if (helpWindow && isPanelOpen($("help-window"))) { setPanelOpen($("help-window"), false); return; }
	 if (isPanelOpen($("info-sheet"))) { setPanelOpen($("info-sheet"), false); return; }
	 closeAllDrawers();
	 return;
	}
	if (ev.target && ev.target.closest("input, textarea, select")) return;
	const panStep = Math.max(1.5, state.camera.fov * 0.08);
	if (ev.key === "ArrowLeft") {
	 ev.preventDefault();
	 state.followObject = null;
	 state.camera.az = (state.camera.az - panStep + 360) % 360;
	 showNavTelemetry();
	} else if (ev.key === "ArrowRight") {
	 ev.preventDefault();
	 state.followObject = null;
	 state.camera.az = (state.camera.az + panStep) % 360;
	 showNavTelemetry();
	} else if (ev.key === "ArrowUp") {
	 ev.preventDefault();
	 state.followObject = null;
	 state.camera.alt = Math.min(88, state.camera.alt + panStep);
	 showNavTelemetry();
	} else if (ev.key === "ArrowDown") {
	 ev.preventDefault();
	 state.followObject = null;
	 state.camera.alt = Math.max(-88, state.camera.alt - panStep);
	 showNavTelemetry();
	} else if (ev.key === "PageUp") {
	 ev.preventDefault();
	 setCameraFov(state.camera.fov * 0.85);
	} else if (ev.key === "PageDown") {
	 ev.preventDefault();
	 setCameraFov(state.camera.fov * 1.18);
	} else if (ev.key === "Home") {
	 ev.preventDefault();
	 setCameraFov(72);
	}
 });
 // Top bar buttons
 $("btn-search").addEventListener("click", () => {
	closePopovers();
	closeAllDrawers("search-panel");
	renderSearchPanel();
	setPanelOpen($("search-panel"), true);
	$("search-input").focus();
 });
 $("close-search").addEventListener("click", () => setPanelOpen($("search-panel"), false));
 $("tab-search-objects").addEventListener("click", () => { state.searchTab = "objects"; renderSearchPanel(); });
 $("tab-search-favorites").addEventListener("click", () => { state.searchTab = "favorites"; state.favoritesPage = 1; renderSearchPanel(); });
 $("tab-search-events").addEventListener("click", () => { state.searchTab = "events"; renderSearchPanel(); });
 $("search-input").addEventListener("input", () => { state.favoritesPage = 1; renderSearchPanel(); });
 $("search-clear").addEventListener("click", () => {
	$("search-input").value = "";
	state.favoritesPage = 1;
	renderSearchPanel();
 });
 $("tog-search-hidden").addEventListener("change", (e) => {
	state.showHiddenInSearch = e.target.checked;
	renderSearchPanel();
 });
 $("events-filter-span").addEventListener("change", (e) => {
	state.eventsFilterSpan = e.target.value;
	if (state.eventsFilterSpan === "custom") {
	 if (!$("events-filter-date").value) $("events-filter-date").value = toDatetimeInputInTz(snapshot.date, getDisplayTzOffsetMinutes()).slice(0, 10);
	 state.eventsFilterDate = $("events-filter-date").value;
	 if (!$("events-filter-end").value) {
		const nextMo = new Date(snapshot.date.getTime() + 30 * 86400000);
		$("events-filter-end").value = toDatetimeInputInTz(nextMo, getDisplayTzOffsetMinutes()).slice(0, 10);
	 }
	 state.eventsFilterEnd = $("events-filter-end").value;
	}
	renderSearchPanel();
 });
 $("events-filter-date").addEventListener("change", (e) => {
	state.eventsDateEdited = true;
	state.eventsFilterDate = e.target.value;
	renderSearchPanel();
 });
 $("events-filter-end").addEventListener("change", (e) => { state.eventsFilterEnd = e.target.value; renderSearchPanel(); });
 $("btn-events-reset-date").addEventListener("click", () => {
	state.eventsDateEdited = false;
	state.eventsFilterDate = "";
	if (state.eventsFilterSpan === "custom") {
	 state.eventsFilterSpan = "30d";
	 $("events-filter-span").value = "30d";
	}
	renderSearchPanel();
 });
 const on = (id, ev, fn) => $(id)?.addEventListener(ev, fn);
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
 on("btn-open-help", "click", () => {
	if (window.innerWidth < 600) setPanelOpen($("config-panel"), false);
	helpWindow?.open();
 });
 on("close-config", "click", () => setPanelOpen($("config-panel"), false));
 on("tab-cfg-settings", "click", () => openConfigPanel("settings"));
 on("tab-cfg-location", "click", () => openConfigPanel("location"));
 on("btn-home", "click", () => {
	if (!state.defaultLocation) { showToast("No Default Location set. Open Location & Presets to set one."); return; }
	applyLocationEntry(state.defaultLocation, "Snapped to Home");
 });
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
	state.timeLive = true; state.fixedTimeMs = null; state.playbackSpeed = 0; state.sliderBaseMs = Date.now();
	lastEphemerisMs = 0; $("tm-slider").value = "0"; syncTimeMachineSpeedUi(); selectWeatherForScreenDate(new Date()); syncUiControls();
 });
 on("tm-slider", "input", (e) => { if (state.timeLive) state.sliderBaseMs = Date.now(); setFixedTime(state.sliderBaseMs + Number(e.target.value) * 60000, false); });
 on("tm-datetime", "change", (e) => { const d = parseDatetimeInputInTz(e.target.value, getDisplayTzOffsetMinutes()); if (d) setFixedTime(d.getTime(), true); });
 on("tm-play", "click", () => { if (state.fixedTimeMs === null) state.fixedTimeMs = snapshot.date.getTime(); state.timeLive = false; state.playbackSpeed = state.playbackSpeed === 0 ? 900 : 0; syncTimeMachineSpeedUi(); });
 on("tm-fwd", "click", () => { if (state.fixedTimeMs === null) state.fixedTimeMs = snapshot.date.getTime(); state.timeLive = false; state.playbackSpeed = stepPlaybackSpeed(state.playbackSpeed, 1); syncTimeMachineSpeedUi(); });
 on("tm-rev", "click", () => { if (state.fixedTimeMs === null) state.fixedTimeMs = snapshot.date.getTime(); state.timeLive = false; state.playbackSpeed = stepPlaybackSpeed(state.playbackSpeed, -1); syncTimeMachineSpeedUi(); });
 const handleTzModeChange = (mode) => {
	state.timezoneMode = mode;
	if (mode === "location" && !isReliableIanaTz(state.location?.tz)) ensureLocationTimezone(true);
	scheduleSaveSettings();
	syncUiControls();
	if (isPanelOpen($("time-machine"))) {
	 $("tm-datetime").value = toDatetimeInputInTz(snapshot.date, getDisplayTzOffsetMinutes());
	}
	if (state.selectedObject) updateInfoSheet();
 };
 $("tz-mode-select").addEventListener("change", (e) => handleTzModeChange(e.target.value));
 $("tm-tz-select").addEventListener("change", (e) => {
	if (e.target.value === "custom") {
	 handleTzModeChange("custom");
	 openConfigPanel("settings");
	 $("tz-custom-input").focus();
	} else {
	 handleTzModeChange(e.target.value);
	}
 });
 $("tz-custom-apply").addEventListener("click", () => {
	const mins = parseCustomTzString($("tz-custom-input").value);
	if (mins === null) {
	 showToast("Invalid offset. Use e.g. UTC-03:00, +05:30, or UTC.");
	 return;
	}
	state.timezoneMode = "custom";
	state.customTzOffsetMin = mins;
	scheduleSaveSettings();
	syncUiControls();
	if (state.selectedObject) updateInfoSheet();
	showToast(`Timezone set to ${formatTzLabel(mins, "custom")}`);
 });
 // Quick bottom bar (3-state optics cycle synced with #optics-mode-select)
 const setOpticsMode = (mode) => {
	state.equipmentMode = mode;
	scheduleSaveSettings();
	syncUiControls();
	if (state.selectedObject) updateInfoSheet();
	const lbl = mode === "long_exposure" ? "Long Exposure Mode (+5.2 mag)" : mode === "amateur" ? "Binoculars / Scope Mode (+3.2 mag)" : "Naked Eye Mode";
	showToast(lbl);
 };
 $("btn-tier").addEventListener("click", () => {
	const order = ["naked_eye", "amateur", "long_exposure"];
	const next = order[(order.indexOf(state.equipmentMode) + 1) % order.length];
	setOpticsMode(next);
 });
 $("optics-mode-select").addEventListener("change", (e) => setOpticsMode(e.target.value));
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
 // Observing Guide & Kin Companion drawers
 $("btn-tonight").addEventListener("click", () => {
	closePopovers();
	closeAllDrawers("tonight-panel");
	renderTonightAndLog();
	setPanelOpen($("tonight-panel"), true);
 });
 on("btn-kin-companion", "click", () => { closePopovers(); closeAllDrawers(); kinCompanion?.open("messages"); });
 on("btn-info-ask-kin", "click", () => { if (state.selectedObject) kinCompanion?.openForSubject(state.selectedObject); });
 on("btn-info-remind-kin", "click", () => { if (state.selectedObject) kinCompanion?.openReminderForSubject(state.selectedObject); });
 on("tog-kin-integration", "change", (e) => {
	state.toggles.kinIntegration = e.target.checked;
	scheduleSaveSettings();
	syncUiControls();
 });
 on("close-tonight", "click", () => setPanelOpen($("tonight-panel"), false));
 const switchGuideTab = (tabName) => {
	for (const n of ["tonight", "pinned", "log"]) {
	 $(`tab-${n}`).classList.toggle("active", tabName === n);
	 $(`${n}-content`).classList.toggle("hidden", tabName !== n);
	}
	if (tabName === "pinned") renderPinnedTab();
 };
 for (const n of ["tonight", "pinned", "log"]) on(`tab-${n}`, "click", () => switchGuideTab(n));
 const updateMaxPinned = (rawVal) => { state.maxPinnedObjects = Math.max(1, Math.min(50, parseInt(rawVal, 10) || 10)); scheduleSaveSettings(); syncUiControls(); };
 on("settings-max-pinned", "change", (e) => updateMaxPinned(e.target.value));
 on("guide-max-pinned", "change", (e) => updateMaxPinned(e.target.value));
 on("btn-clear-all-pinned", "click", async () => {
	if (!state.pinnedObjects.length) { showToast("No pinned markers to clear."); return; }
	const ok = await showConfirmDialog({ title: "Clear All Pinned Markers", message: `Remove all ${state.pinnedObjects.length} pinned marker${state.pinnedObjects.length === 1 ? "" : "s"}?`, confirmLabel: "Clear All", danger: true });
	if (!ok) return;
	state.pinnedObjects = []; saveObservingLog(); renderPinnedTab(); updateInfoSheet(); showToast("Cleared all pinned markers.");
 });
 // Kin Highlight actions
 on("btn-kin-slew", "click", () => {
	const hl = state.kinHighlight;
	if (!hl) return;
	if (hl.location && Number.isFinite(hl.location.lat) && Number.isFinite(hl.location.lon)) {
	 state.location = {
		name: String(hl.location.name || `Custom (${hl.location.lat.toFixed(2)}, ${hl.location.lon.toFixed(2)})`).slice(0, 80),
		lat: Math.max(-90, Math.min(90, hl.location.lat)),
		lon: Math.max(-180, Math.min(180, hl.location.lon)),
		tz: hl.location.tz || null
	 };
	 if (Number.isFinite(hl.location.bortle)) state.bortle = Math.max(1, Math.min(9, Math.round(hl.location.bortle)));
	 onLocationChanged();
	}
	let targetDate = snapshot.date;
	if (hl.datetimeIso) {
	 const ms = Date.parse(hl.datetimeIso);
	 if (Number.isFinite(ms)) {
		state.timeLive = false;
		state.playbackSpeed = 0;
		state.fixedTimeMs = ms;
		state.sliderBaseMs = ms;
		lastEphemerisMs = 0;
		lastMapEventsMs = 0;
		targetDate = new Date(ms);
		syncTimeMachineSpeedUi();
		syncUiControls();
	 }
	}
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
 visCanvas.addEventListener("click", (ev) => {
	if (!lastVisChartData) return;
	const cell = getChartCellFromPoint(visCanvas, ev.clientX, ev.clientY, lastVisChartData);
	if (cell) { popoverPinned = true; showVisPopoverAt(cell.week, cell.slot); }
 });
 on("vis-pop-close", "click", (ev) => { ev.stopPropagation(); hideVisPopover(); });
 document.addEventListener("click", (ev) => { if (!$("vis-chart-popover").classList.contains("hidden") && !ev.target.closest(".vis-chart-wrap")) hideVisPopover(); });
 // Visibility Chart Downloads (CSV / JSON / PNG)
 const downloadVisExport = async (ext, getBody) => {
	if (!lastVisChartData || !state.selectedObject) return;
	const slug = objectDisplayName(state.selectedObject).toLowerCase().replace(/[^a-z0-9]+/g, "_"), body = await getBody();
	if (!body) { showToast("Could not export chart image."); return; }
	const filename = `stargazer_${slug}_${lastVisChartData.year}.${ext}`;
	const res = await saveKinFile(filename, body);
	if (res.ok) showToast(`Visibility ${ext.toUpperCase()} saved!`);
	else if (typeof body === "string") showExportFallbackModal({ filename, content: body });
	else showToast("File save was cancelled or unavailable on this device.");
 };
 const visExportOpts = () => ({ locationName: state.location.name, tzLabel: formatTzLabel(getDisplayTzOffsetMinutes(), state.timezoneMode) });
 on("btn-vis-csv", "click", () => downloadVisExport("csv", () => buildVisibilityChartCsv(state.selectedObject, lastVisChartData, visExportOpts())));
 on("btn-vis-json", "click", () => downloadVisExport("json", () => buildVisibilityChartJson(state.selectedObject, lastVisChartData, visExportOpts())));
 on("btn-vis-png", "click", () => downloadVisExport("png", () => new Promise((resolve) => {
	const src = $("vis-chart-canvas"), out = mk("canvas");
	out.width = src.width * 2; out.height = src.height * 2 + 56;
	const octx = out.getContext("2d");
	octx.fillStyle = state.toggles.nightVision ? "#1a0404" : "#0b1224"; octx.fillRect(0, 0, out.width, out.height);
	octx.fillStyle = state.toggles.nightVision ? "#ff9988" : "#f1f5f9"; octx.font = "600 13px system-ui, sans-serif";
	octx.fillText(`${objectDisplayName(state.selectedObject)} — ${state.location.name} (${lastVisChartData.year})`, 14, 22);
	octx.drawImage(src, 0, 30, out.width, src.height * 2); octx.font = "11px system-ui, sans-serif";
	const nv = Boolean(state.toggles.nightVision);
	const legCols = nv
	 ? [["#dc2626", "Visible (Current LP)"], ["#991b1b", "No LP (Dark Sky)"], ["#3f1212", "Horizon / Daylight"]]
	 : [["#facc15", "Visible (Current LP)"], ["#3b82f6", "No LP (Dark Sky)"], ["#475569", "Horizon / Daylight"]];
	legCols.forEach(([col, lbl], i) => {
	 const lx = 14 + i * 205; octx.fillStyle = col; octx.fillRect(lx, out.height - 18, 10, 10);
	 octx.fillStyle = nv ? "#c87a7a" : "#94a3b8"; octx.fillText(lbl, lx + 15, out.height - 9);
	});
	out.toBlob((blob) => resolve(blob), "image/png");
 })));
 $("btn-info-jump-event").addEventListener("click", () => {
	const ev = state.selectedObject;
	if (!ev || ev.kind !== "event" || !ev.date) return;
	jumpToEventState(ev, ev.date);
	showToast(`Jumped to ${ev.name}`);
 });
 $("btn-info-jump-event-loc").addEventListener("click", () => {
	const ev = state.selectedObject;
	if (!ev || ev.kind !== "event") return;
	const best = findBestViewingLocationAndTime(ev, catalogs.cities);
	jumpToEventState(ev, best.date, best);
	showToast(`Jumped to ${best.label}`);
 });
 $("btn-info-follow").addEventListener("click", () => {
	if (!state.selectedObject) return;
	const key = objectKey(state.selectedObject);
	if (state.followObject && objectKey(state.followObject) === key) {
	 state.followObject = null;
	} else {
	 state.followObject = state.selectedObject;
	 showToast(`Following ${objectDisplayName(state.selectedObject)}`);
	}
	updateInfoSheet();
 });
 $("btn-info-pin").addEventListener("click", () => {
	if (!state.selectedObject) return;
	const obj = state.selectedObject;
	const key = objectKey(obj);
	const idx = state.pinnedObjects.findIndex((p) => objectKey(p) === key);
	if (idx >= 0) {
	 state.pinnedObjects.splice(idx, 1);
	 showToast(`Unpinned ${objectDisplayName(obj)}`);
	} else {
	 if (state.pinnedObjects.length >= state.maxPinnedObjects) {
		showToast(`Pinned limit (${state.maxPinnedObjects}) reached. Unpin an item or raise the limit.`);
		return;
	 }
	 const pos = renderer._resolveObjEq(obj, snapshot) || obj;
	 state.pinnedObjects.push({
		key,
		kind: obj.kind,
		id: obj.id,
		hip: obj.hip,
		hr: obj.hr,
		name: objectDisplayName(obj),
		planetName: obj.planetName,
		eventType: obj.eventType,
		dateIso: obj.dateIso,
		...(obj.orbit ? { orbit: obj.orbit } : {}),
		ra: pos.ra,
		dec: pos.dec
	 });
	 showToast(`Pinned ${objectDisplayName(obj)}`);
	}
	saveObservingLog();
	renderPinnedTab();
	updateInfoSheet();
 });
 $("btn-info-fav").addEventListener("click", () => {
	if (!state.selectedObject || state.selectedObject.kind === "event") return;
	const obj = state.selectedObject, key = objectKey(obj), nm = objectDisplayName(obj);
	const idx = state.log.favorites.findIndex((x) => x.key === key);
	if (idx >= 0) { state.log.favorites.splice(idx, 1); showToast(`Removed ${nm} from favorites.`); }
	else {
	 if (state.log.favorites.length >= MAX_FAVORITES_LOG) state.log.favorites.shift();
	 state.log.favorites.push({ key, name: nm, ra: obj.ra, dec: obj.dec });
	 showToast(`Added ${nm} to favorites.`);
	}
	saveObservingLog();
	updateInfoSheet();
	if (isPanelOpen($("tonight-panel"))) renderTonightAndLog();
	if (isPanelOpen($("search-panel")) && state.searchTab === "favorites") renderSearchPanel();
 });
 $("btn-info-obs").addEventListener("click", () => {
	if (!state.selectedObject || state.selectedObject.kind === "event") return;
	const obj = state.selectedObject, key = objectKey(obj), nm = objectDisplayName(obj);
	const idx = state.log.observed.findIndex((x) => x.key === key);
	if (idx >= 0) { state.log.observed.splice(idx, 1); showToast(`Removed ${nm} from observed log.`); }
	else {
	 if (state.log.observed.length >= MAX_OBSERVED_LOG) state.log.observed.shift();
	 state.log.observed.push({ key, name: nm, ra: obj.ra, dec: obj.dec, date: snapshot.date.toISOString() });
	 showToast(`Logged ${nm} as observed.`);
	}
	saveObservingLog();
	updateInfoSheet();
	if (isPanelOpen($("tonight-panel"))) renderTonightAndLog();
	if (isPanelOpen($("search-panel")) && state.searchTab === "favorites") renderSearchPanel();
 });
 $("btn-info-wiki").addEventListener("click", async () => {
	if (!state.selectedObject) return;
	const name = objectDisplayName(state.selectedObject);
	const tr = lookupTriviaForObject(state.selectedObject);
	const rawSlug = String(tr?.w || name.replace(/\s+/g, "_")).replace(/^\/+/, "").split(/[?#]/)[0];
	const safeSlug = rawSlug.split("/").filter((s) => s && s !== "." && s !== "..").map((s) => encodeURIComponent(decodeURIComponent(s.replace(/%(?![0-9A-Fa-f]{2})/g, "%25")))).join("/");
	if (!safeSlug) return;
	const ok = await openExternalUrl(`https://en.wikipedia.org/wiki/${safeSlug}`);
	if (!ok) { updateInfoSheet(); showToast("External links were cancelled or are unavailable in this session."); }
 });
 $("btn-info-simbad").addEventListener("click", async () => {
	if (!state.selectedObject) return;
	const ident = state.selectedObject.messier || (state.selectedObject.hip ? `HIP ${state.selectedObject.hip}` : objectDisplayName(state.selectedObject));
	const ok = await openExternalUrl(`https://simbad.cfa.harvard.edu/simbad/sim-id?Ident=${encodeURIComponent(ident)}`);
	if (!ok) { updateInfoSheet(); showToast("External links were cancelled or are unavailable in this session."); }
 });
 // Location & Default Location & Presets bindings
 on("city-search-input", "input", (e) => renderCityResults(e.target.value));
 on("btn-apply-coords", "click", () => {
	const lat = parseFloat($("manual-lat").value), lon = parseFloat($("manual-lon").value);
	if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
	 showToast("Enter valid Lat (-90..90) and Lon (-180..180)"); return;
	}
	state.location = { name: `Custom (${lat.toFixed(2)}, ${lon.toFixed(2)})`, lat, lon, tz: null };
	onLocationChanged(); showToast(`Location: ${state.location.name}`);
 });
 const mkLocSnapshot = (name) => ({ name, lat: state.location.lat, lon: state.location.lon, tz: state.location.tz || null, bortle: state.bortle, lightSettings: currentLightSettingsSnapshot() });
 on("btn-set-default-loc", "click", () => { state.defaultLocation = mkLocSnapshot(state.location.name); scheduleSaveSettings(); syncUiControls(); showToast(`Default Location set: ${state.location.name}`); });
 on("btn-clear-default-loc", "click", async () => {
	if (!state.defaultLocation) return;
	const ok = await showConfirmDialog({ title: "Clear Default Location", message: `Clear "${state.defaultLocation.name}" as your Default Location?`, confirmLabel: "Clear", danger: true });
	if (!ok) return;
	state.defaultLocation = null; state.alwaysOpenDefaultLocation = false; editingDefaultLights = false; scheduleSaveSettings(); syncUiControls(); showToast("Default location cleared.");
 });
 on("tog-always-default", "change", (e) => { state.alwaysOpenDefaultLocation = e.target.checked; scheduleSaveSettings(); });
 on("btn-edit-default-light", "click", () => { editingDefaultLights = !editingDefaultLights; renderDefaultLocationUi(); });
 on("def-bortle-slider", "input", (e) => { $("def-bortle-val").textContent = formatBortleLabel(e.target.value); });
 on("def-mag-slider", "input", (e) => { const v = Number(e.target.value); $("def-mag-val").textContent = v >= 14 ? "Auto" : `${v.toFixed(1)}m`; });
 on("btn-save-default-light", "click", () => {
	if (!state.defaultLocation) return;
	const b = Number($("def-bortle-slider").value), m = Number($("def-mag-slider").value);
	state.defaultLocation.bortle = b;
	state.defaultLocation.lightSettings = { bortle: b, lightPollution: $("def-tog-lp").checked, daylight: $("def-tog-daylight").checked, weather: $("def-tog-weather").checked, manualMagLimit: m >= 14 ? null : m };
	editingDefaultLights = false; scheduleSaveSettings(); syncUiControls(); showToast("Saved Default Location light settings.");
 });
 on("btn-cancel-default-light", "click", () => { editingDefaultLights = false; renderDefaultLocationUi(); });
 on("btn-save-preset", "click", () => {
	const customName = ($("preset-name-input").value.trim() || state.location.name).slice(0, 60);
	const idx = state.presets.findIndex((p) => p.name.toLowerCase() === customName.toLowerCase()), entry = mkLocSnapshot(customName);
	if (idx >= 0) { state.presets[idx] = entry; showToast(`Updated preset "${customName}"`); }
	else {
	 if (state.presets.length >= MAX_PRESETS) { showToast(`Preset limit (${MAX_PRESETS}) reached. Delete one first.`); return; }
	 state.presets.push(entry); showToast(`Saved preset "${customName}"`);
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
 on("events-age-input", "change", (e) => { state.eventsMaxAgeDays = Math.max(1, Math.min(90, parseInt(e.target.value, 10) || 7)); scheduleSaveSettings(); syncUiControls(); });
 on("tog-events-auto-refresh", "change", (e) => { state.eventsAutoRefresh = e.target.checked; scheduleSaveSettings(); syncUiControls(); });
 bindStandaloneControls({ $, applyLoadedSettingsDoc, applyLoadedLogDoc, backfillLocationTimezones, syncUiControls, showConfirmDialog, showExportFallbackModal, showToast, getCompanion: () => kinCompanion });
 let eventsRefreshInFlight = false;
 on("btn-refresh-events", "click", async () => {
	if (eventsRefreshInFlight) return;
	eventsRefreshInFlight = true;
	const btn = $("btn-refresh-events");
	if (btn) btn.disabled = true;
	try {
	 $("events-status-text").textContent = "Updating events from USNO & COBS...";
	 state.dynamicEvents = isStandalone
		? await refreshStandaloneEvents({ force: true, maxAgeDays: state.eventsMaxAgeDays, allowAuto: true, current: state.dynamicEvents })
		: await submitMailboxJob("refresh_events", { force: true, maxAgeDays: state.eventsMaxAgeDays }, (p) => { $("events-status-text").textContent = p.detail; });
	 unifiedEventsKey = ""; lastMapEventsMs = 0; syncUiControls(); showToast("Celestial events database updated!");
	} catch (err) { $("events-status-text").textContent = `Events update failed: ${err.message}`; showToast(err.message); }
	finally { eventsRefreshInFlight = false; if (btn) btn.disabled = false; }
 });
 on("tog-custom-pack-url", "change", (e) => { state.packSource.useCustomBaseUrl = e.target.checked; scheduleSaveSettings(); syncUiControls(); });
 on("pack-url-input", "input", (e) => { state.packSource.customBaseUrl = e.target.value.trim(); scheduleSaveSettings(); });
 on("btn-download-pack", "click", () => verifyAndSyncPackFiles({ autoDownload: true, refreshRemoteManifest: Boolean(state.packSource?.useCustomBaseUrl && state.packSource?.customBaseUrl), silent: false }));
 on("btn-remove-pack", "click", async () => {
	const ok = await showConfirmDialog({ title: "Delete Offline Data Packs", message: "Delete downloaded star, DSO, city, and trivia packs? Core offline data stays available and you can re-download anytime.", confirmLabel: "Delete Packs", danger: true });
	if (!ok) return;
	$("pack-delete-confirm")?.classList.add("hidden");
	$("btn-remove-pack").disabled = $("btn-download-pack").disabled = true;
	$("pack-status-text").textContent = "Deleting offline data packs..."; setStatusStrip("Deleting offline data packs...");
	showToast("Deleting offline data packs...");
	try {
	 await submitMailboxJob("remove_amateur_pack", {});
	 state.packStatus = { installed: false }; applyVerifiedPackTexts({}); syncUiControls(); renderCityResults($("city-search-input").value);
	 $("pack-status-text").textContent = "Offline data packs deleted."; showToast("Offline data packs deleted.");
	} catch (err) { $("pack-status-text").textContent = `Delete failed: ${err.message}`; showToast(`Delete failed: ${err.message}`); }
	finally { $("btn-remove-pack").disabled = $("btn-download-pack").disabled = false; setStatusStrip(""); }
 });
}
let lastFrameMs = performance.now();
let lastEphemerisMs = 0;
let lastMapEventsMs = 0;
let lastInfoTickMs = 0;
function tick(nowMs) {
 if (document.hidden) {
	lastFrameMs = nowMs;
	requestAnimationFrame(tick);
	return;
 }
 try {
 const dtSec = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
 lastFrameMs = nowMs;
 let simDate;
 if (state.timeLive) {
	simDate = new Date();
 } else {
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
	snapshot.sun = sunPosition(simDate);
	snapshot.sunHoriz = equatorialToHorizontal(snapshot.sun.ra, snapshot.sun.dec, state.location.lat, state.location.lon, simDate, true, { ofDate: true });
	snapshot.moon = topocentricMoonPosition(simDate, state.location.lat, state.location.lon);
	snapshot.moonHoriz = equatorialToHorizontal(snapshot.moon.ra, snapshot.moon.dec, state.location.lat, state.location.lon, simDate, true, { ofDate: true });
	snapshot.planets = planetPositions(simDate);
	snapshot.solarEclipse = solarEclipseState(simDate, state.location.lat, state.location.lon);
	snapshot.lunarEclipse = lunarEclipseState(simDate, state.location.lat, state.location.lon);
	selectWeatherForScreenDate(simDate);
	const curCloud = state.toggles.weather && state.weather ? Math.round(state.weather.cloudCoverPct) : null;
	if (curCloud !== lastHudCloudPct) {
	 syncHudLocationLabel();
	 syncWeatherSummaryOnly();
	}
	const tzInfo = getDisplayTzInfo(simDate);
	const tzOff = tzInfo.offsetMin;
	const tzLbl = formatTzLabel(tzOff, tzInfo.fallbackToUtc ? "utc" : state.timezoneMode);
	const needWarn = state.timezoneMode === "location" && tzInfo.fallbackToUtc;
	if (needWarn !== state.tzFallbackWarn) {
	 state.tzFallbackWarn = needWarn;
	 if (!packSyncInFlight) setStatusStrip("");
	}
	const liveClock = formatDateTimeInTz(simDate, tzOff, { includeDate: false, includeTime: true });
	const nextTimeTxt = state.timeLive
	 ? (state.timezoneMode === "user" ? `LIVE • ${liveClock}` : `LIVE • ${liveClock} ${tzLbl}`)
	 : `${formatDateTimeInTz(simDate, tzOff)}${state.timezoneMode === "user" ? "" : ` ${tzLbl}`}`;
	if (nextTimeTxt !== lastHudTimeText) {
	 $("hud-time-text").textContent = nextTimeTxt;
	 lastHudTimeText = nextTimeTxt;
	 refreshMarquees();
	}
	if (
	 isPanelOpen($("time-machine")) &&
	 document.activeElement !== $("tm-datetime")
	) {
	 const formatted = toDatetimeInputInTz(simDate, tzOff);
	 if ($("tm-datetime").value !== formatted) {
		$("tm-datetime").value = formatted;
	 }
	}
	// Evaluate active/visible map events (throttled to 1s during fast playback)
	const mapEvInterval = Math.abs(state.playbackSpeed) > 60 ? 1000 : 400;
	if (nowMs - lastMapEventsMs >= mapEvInterval || !snapshot.mapEvents) {
	 lastMapEventsMs = nowMs;
	 const lim = snapshot.limiting || { nelm: 6.2, daylightFactor: 0 };
	 snapshot.mapEvents = state.toggles.events
		? getUnifiedEvents(simDate).map((ev) => {
			const vis = evaluateEventVisibility(ev, simDate, {
			 lat: state.location.lat,
			 lon: state.location.lon,
			 lim,
			 horizonOn: state.toggles.horizon,
			 weatherOn: state.toggles.weather,
			 cloudCoverPct: state.weather?.cloudCoverPct ?? 0
			});
			return { ...ev, ...vis };
		 })
		: [];
	}
	if (state.selectedObject && (state.timeLive || state.playbackSpeed !== 0) && nowMs - lastInfoTickMs >= 1000) {
	 lastInfoTickMs = nowMs;
	 updateInfoSheet();
	}
 }
 renderer.renderFrame(nowMs, snapshot);
 } catch (err) {
	if (!tick._errLogged) {
	 tick._errLogged = true;
	 console.error("Stargazer render frame error:", err);
	}
 } finally {
	requestAnimationFrame(tick);
 }
}
async function ensureEventsUpToDateOnBoot() {
 if (isStandalone) {
	try {
	 const refreshedEvents = await refreshStandaloneEvents({ force: false, maxAgeDays: state.eventsMaxAgeDays, allowAuto: state.eventsAutoRefresh, current: state.dynamicEvents });
	 if (refreshedEvents && typeof refreshedEvents === "object") { state.dynamicEvents = refreshedEvents; unifiedEventsKey = ""; syncUiControls(); }
	} catch {}
	return;
 }
 if (!isEmbeddedInKindroid()) return;
 const ver = Number(state.dynamicEvents?.version || 0);
 const ageMs = Date.now() - Number(state.dynamicEvents?.updatedAtMs || 0);
 const maxAgeMs = Math.max(1, Number(state.eventsMaxAgeDays || 7)) * 86400000;
 if (ver >= 2 && Number.isFinite(ageMs) && ageMs < maxAgeMs) return;
 try {
	const res = await submitMailboxJob("refresh_events", { force: ver < 2, maxAgeDays: state.eventsMaxAgeDays });
	if (res && typeof res === "object") {
	 state.dynamicEvents = res;
	 unifiedEventsKey = "";
	 syncUiControls();
	}
 } catch {}
}
async function boot() {
 renderer = new SkyRenderer($("gl-canvas"), $("hud-canvas"), state);
 loadCoreCatalogsSync();
 bindEvents();
 await loadSavedOrSampleState();
 backfillLocationTimezones();
 renderer.uploadStars(catalogs.stars);
 kinCompanion = createKinCompanion({
	getState: () => state,
	getCatalogs: () => catalogs,
	ensureCitiesLoaded,
	getUnifiedEvents,
	getSnapshotDate: () => snapshot.date,
	getSkyContext: buildCondensedSkyContext,
	executeUiAction: executeKinUiAction,
	captureViewSnapshot,
	restoreViewSnapshot,
	jumpToSkyWindow,
	getWeatherPayload: () => state.weatherPayload,
	pickHourlyWeather,
	getDisplayTzInfo,
	makeDraggableResizable: attachDragAndResize,
	windowManager,
	showConfirmDialog,
	showExportFallbackModal,
	setPanelOpen,
	isPanelOpen,
	showToast
 });
 helpWindow = createHelpWindow({
	makeDraggableResizable: attachDragAndResize,
	windowManager,
	setPanelOpen,
	isPanelOpen,
	showConfirmDialog,
	showToast
 });
 syncUiControls();
 const hasFreshBootWeather = Boolean(state.weather && state.weatherPayload && (!state.timeLive || Date.now() - Number(state.weatherPayload.fetchedAtMs || 0) < 45 * 60000));
 if (state.toggles.weather && !hasFreshBootWeather) refreshWeatherDirect();
 if (!isReliableIanaTz(state.location?.tz)) ensureLocationTimezone();
 requestAnimationFrame(tick);
 // Non-blocking boot discovery & pack sync
 kinCompanion?.init();
 verifyAndSyncPackFiles({ autoDownload: true, silent: true }).finally(() => ensureEventsUpToDateOnBoot());
}
boot();
