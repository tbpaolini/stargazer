/**
 * @file Build-time source transforms applied exclusively to standalone build outputs (dist/web and dist/offline).
 * Keeps dev's Kindroid source files under screen/ and backend/ untouched relative to 119b36f.
 */
import path from "node:path";

/**
 * Replace an exact substring once, throwing immediately if the expected anchor is absent.
 * @param {string} source Original module source
 * @param {string} needle Exact substring to match
 * @param {string} replacement Replacement text
 * @param {string} label Human-readable diagnostic label
 * @returns {string} Transformed module source
 */
function replaceExact(source, needle, replacement, label) {
  const index = source.indexOf(needle);
  if (index === -1) {
    throw new Error(`[standalone-transform] Pattern not found (${label})`);
  }
  return source.slice(0, index) + replacement + source.slice(index + needle.length);
}

/**
 * Replace every occurrence of an exact substring, asserting the exact expected match count.
 * @param {string} source Original module source
 * @param {string} needle Exact substring to match
 * @param {string} replacement Replacement text
 * @param {number} expectedCount Expected number of occurrences
 * @param {string} label Human-readable diagnostic label
 * @returns {string} Transformed module source
 */
function replaceAllExact(source, needle, replacement, expectedCount, label) {
  const parts = source.split(needle);
  const actualCount = parts.length - 1;
  if (actualCount !== expectedCount) {
    throw new Error(`[standalone-transform] Expected ${expectedCount} match(es) for ${label}, found ${actualCount}`);
  }
  return parts.join(replacement);
}

function transformSharedUtils(source) {
  return replaceExact(
    source,
    'import { DEFAULT_AI_PERSONALITY } from "./ai_assistants.js";',
    'const DEFAULT_AI_PERSONALITY = "";',
    "shared_utils: stub DEFAULT_AI_PERSONALITY import"
  );
}

function transformHelpUi(source, mode) {
  let output = replaceExact(
    source,
    'import { HELP_PAGES, HELP_GLOSSARY, HELP_CREDITS } from "./help_content.js";',
    'import { HELP_PAGES, HELP_GLOSSARY, HELP_CREDITS, HELP_CUSTOM_DIAGRAMS } from "./help_content.js";',
    "help_ui: import HELP_CUSTOM_DIAGRAMS"
  );
  if (mode === "web") {
    output = replaceExact(
      output,
      'from "./debug_ui.js"',
      'from "./debug_stub.js"',
      "help_ui: swap debug_ui.js to debug_stub.js"
    );
  }
  const customDiagramBlock = ` const customDiagram = HELP_CUSTOM_DIAGRAMS?.[id];
 if (customDiagram && Array.isArray(customDiagram.cols)) {
  const columnLeftPositions = [16, 153, 290];
  return sWrap(customDiagram.ariaLabel || customDiagram.title || "",
   sT(210, 20, customDiagram.title || "", "hsvg-lbl-strong", "middle"),
   ...customDiagram.cols.flatMap((column, columnIndex) => {
    const columnLeftX = columnLeftPositions[columnIndex] ?? 16;
    const columnCenterX = columnLeftX + 57;
    return [
     sR(columnLeftX, 42, 114, 106, column.accent ? "hsvg-box-accent" : "hsvg-box", 10),
     sT(columnCenterX, 66, column.title || "", column.accent ? "hsvg-lbl-gold" : "hsvg-lbl-strong", "middle"),
     ...(column.items || []).map((itemText, itemIndex) =>
      sT(columnCenterX, 86 + itemIndex * 16, itemText, itemIndex === column.accentItem ? "hsvg-lbl-accent" : "hsvg-lbl-muted", "middle")
     )
    ];
   }),
   sL(130, 95, 153, 95, "hsvg-stroke-accent", 2),
   sL(267, 95, 290, 95, "hsvg-stroke-gold", 2),
   sT(210, 173, customDiagram.footer || "", "hsvg-lbl-muted", "middle")
  );
 }
 const cols = [`;
  output = replaceExact(output, " const cols = [", customDiagramBlock, "help_ui: inject custom diagram renderer");
  output = replaceExact(
    output,
    " const debugPane = createDebugPane({ host, onBack: () => setDebugMode(false) });",
    " const debugPane = typeof createDebugPane === \"function\" ? createDebugPane({ host, onBack: () => setDebugMode(false) }) : null;",
    "help_ui: guard createDebugPane"
  );
  output = replaceExact(
    output,
    " function setDebugMode(on) {\n debugMode = Boolean(on);",
    " function setDebugMode(on) {\n if (!debugPane) return;\n debugMode = Boolean(on);",
    "help_ui: guard setDebugMode"
  );
  output = replaceExact(
    output,
    " if (debugMode) return;\n if (recordDebugTriggerClick(badgeClicks, Date.now())) setDebugMode(true);",
    " if (!debugPane || debugMode) return;\n if (recordDebugTriggerClick(badgeClicks, Date.now())) setDebugMode(true);",
    "help_ui: guard badge click debug trigger"
  );
  output = replaceExact(
    output,
    " }, head, toolbar, mainLayout, footer, debugPane.el, resizeHandle);",
    " }, head, toolbar, mainLayout, footer, debugPane?.el || null, resizeHandle);",
    "help_ui: guard debugPane.el child"
  );
  return output;
}

function transformRenderer(source) {
  let output = replaceExact(
    source,
    " const events = snapshot.mapEvents || [], animate = Boolean(this.state.toggles.eventAnimations);",
    " const events = snapshot.mapEvents || [], animate = Boolean(this.state.toggles.eventAnimations);\n const isNightVision = Boolean(this.state.toggles.nightVision);",
    "renderer: declare isNightVision in _drawMapEvents"
  );
  const nvReplacements = [
    ["`${nv ? \"✦\" : \"☄\"} ${ev.shortName || ev.name}", "`${isNightVision ? \"✦\" : \"☄\"} ${ev.shortName || ev.name}", "renderer: meteor_shower nv"],
    ["`${nv ? \"●\" : \"🌑\"} ${ev.name}`", "`${isNightVision ? \"●\" : \"🌑\"} ${ev.name}`", "renderer: solar_eclipse nv"],
    ["`${nv ? (isPen ? \"○\" : \"◉\") : (isPen ? \"🌕\" : \"🩸\")} ${ev.name}`", "`${isNightVision ? (isPen ? \"○\" : \"◉\") : (isPen ? \"🌕\" : \"🩸\")} ${ev.name}`", "renderer: lunar_eclipse nv"],
    ["`${nv ? \"✦\" : \"☄\"} ${ev.designation || ev.name}`", "`${isNightVision ? \"✦\" : \"☄\"} ${ev.designation || ev.name}`", "renderer: comet nv"]
  ];
  for (const [needle, replacement, label] of nvReplacements) {
    output = replaceAllExact(output, needle, replacement, 1, label);
  }
  output = replaceExact(
    output,
    "eqToEnu = buildEqToEnuMatrix(lmst(jd, st.location.lon), st.location.lat);",
    "eqToEnu = buildEqToEnuMatrix(lastHours(jd, st.location.lon), st.location.lat, undefined, snapshot.date);",
    "renderer: fix hitTest lmst -> lastHours with precession"
  );
  return output;
}

function transformApp(source, mode) {
  let output = source;

  // Standalone bridge hooks & runtime flag
  output = replaceExact(
    output,
    " isEmbeddedInKindroid,\n canOpenExternalLinks,",
    " isEmbeddedInKindroid,\n getRuntimeMode,\n hasPersistentStorage,\n loadStandalonePacks,\n refreshStandaloneEvents,\n bindStandaloneControls,\n syncStandaloneUi,\n canOpenExternalLinks,",
    "app: import standalone bridge hooks"
  );
  output = replaceExact(
    output,
    '} from "./kin_bridge.js";',
    '} from "./kin_bridge.js";\nconst isStandalone = getRuntimeMode() !== "kindroid";',
    "app: define isStandalone flag"
  );
  if (mode === "web") {
    output = replaceExact(output, 'from "./kin_bridge.js"', 'from "./platform_bridge.js"', "app: swap kin_bridge.js");
    output = replaceExact(output, 'from "./kin_companion.js"', 'from "./visibility_planner_ui.js"', "app: swap kin_companion.js");
  }

  // eventsAutoRefresh setting default & state field
  output = replaceAllExact(
    output,
    " eventsMaxAgeDays: 7,",
    " eventsMaxAgeDays: 7,\n eventsAutoRefresh: true,",
    2,
    "app: add eventsAutoRefresh to DEFAULT_SETTINGS and state"
  );

  // Skip Kindroid mailbox pack loader in standalone builds
  output = replaceExact(
    output,
    "\tif (!isEmbeddedInKindroid() || citiesPackLoaded) return catalogs.cities;",
    "\tif (isStandalone || !isEmbeddedInKindroid() || citiesPackLoaded) return catalogs.cities;",
    "app: bypass mailbox cities load in standalone"
  );
  const standalonePackLoader = ` if (isStandalone) {
\tif (packSyncInFlight) return;
\tpackSyncInFlight = true;
\ttry {
\t setStatusStrip("Loading catalogs...");
\t const packResult = await loadStandalonePacks((statusMessage) => setStatusStrip(statusMessage));
\t if (packResult?.validTexts) {
\t\tapplyVerifiedPackTexts(packResult.validTexts);
\t\tstate.packStatus = {
\t\t installed: true,
\t\t version: packResult.version || PACK_CONFIG.version,
\t\t manifestSource: packResult.modeLabel || getRuntimeMode()
\t\t};
\t\tsyncUiControls();
\t\trenderCityResults($("city-search-input")?.value || "");
\t }
\t} catch (err) {
\t if ($("pack-status-text")) $("pack-status-text").textContent = \`Catalog load issue: \${err.message}\`;
\t if (!silent) showToast(\`Catalog load issue: \${err.message}\`);
\t} finally {
\t setStatusStrip("");
\t packSyncInFlight = false;
\t}
\treturn;
 }
 if (!isEmbeddedInKindroid() || packSyncInFlight) return;`;
  output = replaceExact(
    output,
    " if (!isEmbeddedInKindroid() || packSyncInFlight) return;",
    standalonePackLoader,
    "app: inject standalone pack loader"
  );

  // Load/save eventsAutoRefresh and allow browser storage persistence
  output = replaceExact(
    output,
    " if (Number.isFinite(savedSettings.eventsMaxAgeDays)) state.eventsMaxAgeDays = Math.max(1, Math.min(90, Math.round(savedSettings.eventsMaxAgeDays)));",
    " if (Number.isFinite(savedSettings.eventsMaxAgeDays)) state.eventsMaxAgeDays = Math.max(1, Math.min(90, Math.round(savedSettings.eventsMaxAgeDays)));\n if (typeof savedSettings.eventsAutoRefresh === \"boolean\") state.eventsAutoRefresh = savedSettings.eventsAutoRefresh;",
    "app: restore eventsAutoRefresh setting"
  );
  output = replaceExact(
    output,
    ` if (isEmbeddedInKindroid()) {
\tif (!settingsRes.ok) { storageGuard.settingsReadFailed = true; storageGuard.lastReadHint = formatStorageReadHint(settingsRes); }
\telse if (!settingsRes.missing && settingsRes.data) applyLoadedSettingsDoc(settingsRes.data);
\tif (!logRes.ok) { storageGuard.logReadFailed = true; storageGuard.lastReadHint = formatStorageReadHint(logRes); }
\telse if (!logRes.missing && logRes.data) applyLoadedLogDoc(logRes.data);
\tif (storageGuard.settingsReadFailed || storageGuard.logReadFailed) updateStorageGuardBanner();
 }`,
    ` if (hasPersistentStorage()) {
\tif (!settingsRes.ok) { if (isEmbeddedInKindroid()) { storageGuard.settingsReadFailed = true; storageGuard.lastReadHint = formatStorageReadHint(settingsRes); } }
\telse if (!settingsRes.missing && settingsRes.data) applyLoadedSettingsDoc(settingsRes.data);
\tif (!logRes.ok) { if (isEmbeddedInKindroid()) { storageGuard.logReadFailed = true; storageGuard.lastReadHint = formatStorageReadHint(logRes); } }
\telse if (!logRes.missing && logRes.data) applyLoadedLogDoc(logRes.data);
\tif (storageGuard.settingsReadFailed || storageGuard.logReadFailed) updateStorageGuardBanner();
 }`,
    "app: enable persistent browser storage on boot"
  );
  output = replaceExact(
    output,
    "\t eventsMaxAgeDays: state.eventsMaxAgeDays,",
    "\t eventsMaxAgeDays: state.eventsMaxAgeDays,\n\t eventsAutoRefresh: Boolean(state.eventsAutoRefresh),",
    "app: persist eventsAutoRefresh setting"
  );
  output = replaceExact(
    output,
    "\t\twriteKinFile,\n\t\tisEmbedded: isEmbeddedInKindroid(),",
    "\t\twriteKinFile,\n\t\tisEmbedded: hasPersistentStorage(),",
    "app: enable visibility chart caching in standalone"
  );

  // Deduplicate identical city/state names (e.g. "Tokyo, JP" instead of "Tokyo, Tokyo, JP")
  output = replaceAllExact(
    output,
    "[c.n, c.s, c.c]",
    '[c.n, c.s && c.s !== c.n ? c.s : "", c.c]',
    3,
    "app: deduplicate city and admin1 names"
  );

  // syncUiControls standalone UI sync & null guards for removed Kindroid DOM nodes
  output = replaceExact(
    output,
    ` $("events-age-input").value = String(state.eventsMaxAgeDays ?? 7);
 if (state.dynamicEvents?.updatedAtIso) {
\t$("events-status-text").textContent =
\t \`Updated \${state.dynamicEvents.updatedAtIso.slice(0, 10)} (\${(state.dynamicEvents.eclipses || []).length} eclipses, \${(state.dynamicEvents.comets || []).length} comets).\`;
 } else {
\t$("events-status-text").textContent = "Offline moon/meteor/planet events active. Daily cron checks USNO & COBS.";
 }
 const useCustomSource = Boolean(state.packSource?.useCustomBaseUrl && state.packSource?.customBaseUrl);
 $("pack-manifest-mode").textContent = useCustomSource
\t? \`Validation Mode: Remote Manifest (\${state.packSource.customBaseUrl})\`
\t: "Validation Mode: Local Bundled Manifest (tamper-hardened default)";
 const packCountTxt = state.packStatus?.installed
\t? \`Installed (\${catalogs.stars.length.toLocaleString()} stars, \${catalogs.dsos.length.toLocaleString()} DSOs, \${catalogs.cities.length.toLocaleString()} cities) — 4-point SHA-256 verified\`
\t: \`Core offline bundle active (\${catalogs.stars.length.toLocaleString()} naked-eye stars, \${catalogs.dsos.length} DSOs, \${catalogs.cities.length} cities).\`;
 $("pack-status-text").textContent = packCountTxt;
 $("btn-remove-pack").classList.toggle("hidden", !state.packStatus?.installed);
 $("tog-custom-pack-url").checked = Boolean(state.packSource?.useCustomBaseUrl);
 $("pack-url-input").value = state.packSource?.customBaseUrl || "";
 $("pack-url-input").disabled = !state.packSource?.useCustomBaseUrl;
 if (state.kinHighlight) {
\t$("kin-highlight-bar").classList.remove("hidden");
\tconst hlMeta = [
\t state.kinHighlight.location?.name || "",
\t state.kinHighlight.datetimeIso ? state.kinHighlight.datetimeIso.slice(0, 16).replace("T", " ") + " UTC" : ""
\t].filter(Boolean).join(" • ");
\t$("kin-highlight-label").textContent = \`Kin Highlight: \${state.kinHighlight.name}\${hlMeta ? \` (\${hlMeta})\` : ""}\`;
 } else {
\t$("kin-highlight-bar").classList.add("hidden");
 }`,
    ` $("events-age-input").value = String(state.eventsMaxAgeDays ?? 7);
 if ($("tog-events-auto-refresh")) $("tog-events-auto-refresh").checked = Boolean(state.eventsAutoRefresh);
 if (state.dynamicEvents?.updatedAtIso) {
\t$("events-status-text").textContent =
\t \`Updated \${state.dynamicEvents.updatedAtIso.slice(0, 10)} (\${(state.dynamicEvents.eclipses || []).length} eclipses, \${(state.dynamicEvents.comets || []).length} comets).\`;
 } else {
\t$("events-status-text").textContent = isStandalone
\t ? "Offline moon/meteor/planet events active. Tap Update Events Now for USNO & COBS."
\t : "Offline moon/meteor/planet events active. Daily cron checks USNO & COBS.";
 }
 if (isStandalone) {
\tsyncStandaloneUi({ $, state, catalogs });
 }
 if ($("kin-highlight-bar")) {
\tif (state.kinHighlight) {
\t $("kin-highlight-bar").classList.remove("hidden");
\t const hlMeta = [
\t\tstate.kinHighlight.location?.name || "",
\t\tstate.kinHighlight.datetimeIso ? state.kinHighlight.datetimeIso.slice(0, 16).replace("T", " ") + " UTC" : ""
\t ].filter(Boolean).join(" • ");
\t $("kin-highlight-label").textContent = \`Kin Highlight: \${state.kinHighlight.name}\${hlMeta ? \` (\${hlMeta})\` : ""}\`;
\t} else {
\t $("kin-highlight-bar").classList.add("hidden");
\t}
 }`,
    "app: syncUiControls standalone summary and guards"
  );

  // Add refreshSkySnapshotAt and jumpToSkyWindow with synchronous HUD clock update
  output = replaceExact(
    output,
    `function jumpToEventState(ev, targetDate, bestLoc = null) {
 if (bestLoc) { state.location = { name: bestLoc.label, lat: bestLoc.lat, lon: bestLoc.lon, tz: bestLoc.tz || null }; onLocationChanged(); }
 if (targetDate) { state.timeLive = false; state.playbackSpeed = 0; state.fixedTimeMs = targetDate.getTime(); state.sliderBaseMs = targetDate.getTime(); lastEphemerisMs = 0; snapshot.date = targetDate; $("tm-slider").value = "0"; syncTimeMachineSpeedUi(); selectWeatherForScreenDate(targetDate); }
 const dt = snapshot.date;
 snapshot.sun = sunPosition(dt); snapshot.sunHoriz = equatorialToHorizontal(snapshot.sun.ra, snapshot.sun.dec, state.location.lat, state.location.lon, dt, true, { ofDate: true });
 snapshot.moon = topocentricMoonPosition(dt, state.location.lat, state.location.lon); snapshot.moonHoriz = equatorialToHorizontal(snapshot.moon.ra, snapshot.moon.dec, state.location.lat, state.location.lon, dt, true, { ofDate: true });
 snapshot.solarEclipse = solarEclipseState(dt, state.location.lat, state.location.lon); snapshot.lunarEclipse = lunarEclipseState(dt, state.location.lat, state.location.lon);
 unifiedEventsKey = "";
 const freshEv = getUnifiedEvents(dt).find((x) => x.id === ev.id) || ev;
 state.selectedObject = freshEv;
 const pos = resolveEventPosition(freshEv, dt);
 if (pos) { const h = equatorialToHorizontal(pos.ra, pos.dec, state.location.lat, state.location.lon, dt); renderer.slewTo(h.az, Math.max(-80, h.alt)); }
 syncUiControls(); updateInfoSheet();
}`,
    `/**
 * Refresh solar, lunar, planetary, and eclipse ephemeris fields inside \`snapshot\` for \`targetDate\`.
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
\tstate.location = {
\t name: String(location.name || "Observing Site"),
\t lat: location.lat,
\t lon: location.lon,
\t tz: location.tz || null
\t};
\tif (Number.isFinite(location.bortle)) state.bortle = Math.max(1, Math.min(9, Math.round(location.bortle)));
\tif (["naked_eye", "amateur", "long_exposure"].includes(location.equipmentMode)) state.equipmentMode = location.equipmentMode;
\tonLocationChanged();
 }
 if (date instanceof Date && !Number.isNaN(date.getTime())) {
\tstate.timeLive = false;
\tstate.playbackSpeed = 0;
\tstate.fixedTimeMs = date.getTime();
\tstate.sliderBaseMs = date.getTime();
\tlastEphemerisMs = 0;
\tlastMapEventsMs = 0;
\tlastHudTimeText = "";
\tsnapshot.date = date;
\t$("tm-slider").value = "0";
\tsyncTimeMachineSpeedUi();
\tselectWeatherForScreenDate(date);
\t// Update top HUD clock immediately so "LIVE" disappears synchronously without waiting for next tick()
\tconst tzInfo = getDisplayTzInfo(date);
\tconst tzLabel = formatTzLabel(tzInfo.offsetMin, tzInfo.fallbackToUtc ? "utc" : state.timezoneMode);
\tconst jumpedTimeText = \`\${formatDateTimeInTz(date, tzInfo.offsetMin)}\${state.timezoneMode === "user" ? "" : \` \${tzLabel}\`}\`;
\tif ($("hud-time-text")) $("hud-time-text").textContent = jumpedTimeText;
\tlastHudTimeText = jumpedTimeText;
 }
 const activeDate = snapshot.date;
 refreshSkySnapshotAt(activeDate);
 const firstTarget = targets?.[0];
 if (firstTarget) {
\tconst horiz = Number.isFinite(firstTarget.az) && Number.isFinite(firstTarget.alt)
\t ? firstTarget
\t : (Number.isFinite(firstTarget.ra) && Number.isFinite(firstTarget.dec)
\t\t? equatorialToHorizontal(firstTarget.ra, firstTarget.dec, state.location.lat, state.location.lon, activeDate)
\t\t: null);
\tif (horiz) renderer.slewTo(horiz.az, Math.max(-80, horiz.alt));
\tconst resolvedObj = firstTarget.kind === "event"
\t ? getUnifiedEvents(activeDate).find((ev) => (firstTarget.id && ev.id === firstTarget.id) || ev.name === firstTarget.name)
\t : searchObjectsWithFuzzy(firstTarget.name, catalogs, activeDate, {
\t\tlat: state.location.lat,
\t\tlon: state.location.lon,
\t\tshowHidden: true,
\t\tlimit: 1
\t })[0]?.obj;
\tif (resolvedObj) {
\t state.selectedObject = resolvedObj;
\t updateInfoSheet();
\t}
 }
 syncUiControls();
}`,
    "app: add refreshSkySnapshotAt and jumpToSkyWindow"
  );

  // Update pointermove telemetry ordering so HUD reads updated az/alt
  output = replaceExact(
    output,
    `\tif (pointers.size === 1) {
\t if (downPos && Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y) > 6) {
\t\tdragMoved = true;
\t\tstate.followObject = null;
\t\tshowNavTelemetry();
\t }
\t const degPerPx = state.camera.fov / Math.max(1, Math.min(renderer.width, renderer.height));
\t state.camera.az = (state.camera.az - dx * degPerPx + 360) % 360;
\t state.camera.alt = Math.max(-88, Math.min(88, state.camera.alt + dy * degPerPx));
\t} else if (pointers.size === 2) {`,
    `\tif (pointers.size === 1) {
\t if (downPos && Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y) > 6) {
\t\tdragMoved = true;
\t\tstate.followObject = null;
\t }
\t const degPerPx = state.camera.fov / Math.max(1, Math.min(renderer.width, renderer.height));
\t state.camera.az = (state.camera.az - dx * degPerPx + 360) % 360;
\t state.camera.alt = Math.max(-88, Math.min(88, state.camera.alt + dy * degPerPx));
\t if (dragMoved) showNavTelemetry();
\t} else if (pointers.size === 2) {`,
    "app: update pointermove telemetry after camera move"
  );

  // Null-safe event binder for removed Kindroid DOM elements + standalone bindings
  output = replaceExact(
    output,
    " const on = (id, ev, fn) => $(id).addEventListener(ev, fn);",
    " const on = (id, ev, fn) => $(id)?.addEventListener(ev, fn);",
    "app: make bindEvents helper null-safe"
  );
  output = replaceExact(
    output,
    ' on("events-age-input", "change", (e) => { state.eventsMaxAgeDays = Math.max(1, Math.min(90, parseInt(e.target.value, 10) || 7)); scheduleSaveSettings(); syncUiControls(); });',
    ` on("events-age-input", "change", (e) => { state.eventsMaxAgeDays = Math.max(1, Math.min(90, parseInt(e.target.value, 10) || 7)); scheduleSaveSettings(); syncUiControls(); });
 on("tog-events-auto-refresh", "change", (e) => { state.eventsAutoRefresh = e.target.checked; scheduleSaveSettings(); syncUiControls(); });
 bindStandaloneControls({ $, applyLoadedSettingsDoc, applyLoadedLogDoc, backfillLocationTimezones, syncUiControls, showConfirmDialog, showExportFallbackModal, showToast, getCompanion: () => kinCompanion });`,
    "app: bind eventsAutoRefresh and standalone backup controls"
  );
  output = replaceExact(
    output,
    '\t state.dynamicEvents = await submitMailboxJob("refresh_events", { force: true, maxAgeDays: state.eventsMaxAgeDays }, (p) => { $("events-status-text").textContent = p.detail; });',
    '\t state.dynamicEvents = isStandalone\n\t\t? await refreshStandaloneEvents({ force: true, maxAgeDays: state.eventsMaxAgeDays, allowAuto: true, current: state.dynamicEvents })\n\t\t: await submitMailboxJob("refresh_events", { force: true, maxAgeDays: state.eventsMaxAgeDays }, (p) => { $("events-status-text").textContent = p.detail; });',
    "app: route manual events refresh to standalone helper"
  );

  // Guard tick() animation loop with try/catch/finally so an unexpected frame error cannot permanently freeze the loop
  const tickStartAnchor = " if (document.hidden) {\n\tlastFrameMs = nowMs;\n\trequestAnimationFrame(tick);\n\treturn;\n }\n";
  const tickEndAnchor = " renderer.renderFrame(nowMs, snapshot);\n requestAnimationFrame(tick);\n}";
  const tickStartIndex = output.indexOf(tickStartAnchor);
  const tickEndIndex = output.indexOf(tickEndAnchor, tickStartIndex);
  if (tickStartIndex === -1 || tickEndIndex === -1) {
    throw new Error("[standalone-transform] Pattern not found (app: tick() try/catch guard)");
  }
  const tickBodyStart = tickStartIndex + tickStartAnchor.length;
  const tickBody = output.slice(tickBodyStart, tickEndIndex + " renderer.renderFrame(nowMs, snapshot);".length);
  output =
    output.slice(0, tickBodyStart) +
    " try {\n" +
    tickBody +
    '\n } catch (err) {\n\tif (!tick._errLogged) {\n\t tick._errLogged = true;\n\t console.error("Stargazer render frame error:", err);\n\t}\n } finally {\n\trequestAnimationFrame(tick);\n }\n}' +
    output.slice(tickEndIndex + tickEndAnchor.length);

  // Standalone boot events refresh
  output = replaceExact(
    output,
    "async function ensureEventsUpToDateOnBoot() {\n if (!isEmbeddedInKindroid()) return;",
    `async function ensureEventsUpToDateOnBoot() {
 if (isStandalone) {
\ttry {
\t const refreshedEvents = await refreshStandaloneEvents({ force: false, maxAgeDays: state.eventsMaxAgeDays, allowAuto: state.eventsAutoRefresh, current: state.dynamicEvents });
\t if (refreshedEvents && typeof refreshedEvents === "object") { state.dynamicEvents = refreshedEvents; unifiedEventsKey = ""; syncUiControls(); }
\t} catch {}
\treturn;
 }
 if (!isEmbeddedInKindroid()) return;`,
    "app: inject standalone boot events refresh"
  );

  // Expose planner host callbacks in boot()
  output = replaceExact(
    output,
    "\tcaptureViewSnapshot,\n\trestoreViewSnapshot,\n\tmakeDraggableResizable: attachDragAndResize,",
    "\tcaptureViewSnapshot,\n\trestoreViewSnapshot,\n\tjumpToSkyWindow,\n\tgetWeatherPayload: () => state.weatherPayload,\n\tpickHourlyWeather,\n\tgetDisplayTzInfo,\n\tmakeDraggableResizable: attachDragAndResize,",
    "app: expose Visibility Planner host callbacks"
  );

  return output;
}

/**
 * Transform a `screen/*.js` module for standalone web (GH Pages) or single-file offline builds.
 * Throws if an expected anchor is missing so upstream refactors fail loudly instead of silently drifting.
 * @param {string} filenameOrPath Module filename or absolute path
 * @param {string} source Original module source from screen/
 * @param {{mode?:"web"|"offline"}} [options={}] Target build mode
 * @returns {string} Transformed source code for standalone output
 */
export function transformScreenModuleForStandalone(filenameOrPath, source, { mode = "web" } = {}) {
  const baseName = path.basename(filenameOrPath);
  if (baseName === "shared_utils.js") return transformSharedUtils(source);
  if (baseName === "help_ui.js") return transformHelpUi(source, mode);
  if (baseName === "renderer.js") return transformRenderer(source);
  if (baseName === "app.js") return transformApp(source, mode);
  return source;
}
