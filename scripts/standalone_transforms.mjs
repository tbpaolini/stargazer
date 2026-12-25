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

/** Transform Shared Utils @param {*} source @returns {*} */
function transformSharedUtils(source) {
  return replaceExact(
    source,
    'import { DEFAULT_AI_PERSONALITY } from "./ai_assistants.js";',
    'const DEFAULT_AI_PERSONALITY = "";',
    "shared_utils: stub DEFAULT_AI_PERSONALITY import"
  );
}

/** Transform Help Ui @param {*} source @param {*} mode @returns {*} */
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

/** Transform App @param {*} source @param {*} mode */
function transformApp(source, mode) {
  let output = source;

  // Standalone bridge hooks & runtime flag
  output = replaceExact(
    output,
    " isEmbeddedInKindroid,\n canOpenExternalLinks,",
    " isEmbeddedInKindroid,\n getRuntimeMode,\n hasPersistentStorage,\n loadStandalonePacks,\n loadStandaloneLanguagePack,\n downloadAllStandaloneLanguages,\n listCachedStandaloneLanguages,\n clearCachedStandaloneLanguages,\n refreshStandaloneEvents,\n syncStandaloneUi,\n canOpenExternalLinks,",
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
    output = replaceExact(output, 'from "./kin_companion.js"', 'from "./companion_stub.js"', "app: swap kin_companion.js");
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
\t setStatusStrip(t("status.loading_catalogs"));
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
\t if ($("pack-status-text")) $("pack-status-text").textContent = t("status.catalog_load_issue", { err: err.message });
\t if (!silent) showToast(t("status.catalog_load_issue", { err: err.message }));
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
	$("events-status-text").textContent =
	 t("status.events_updated", { date: state.dynamicEvents.updatedAtIso.slice(0, 10), eclipses: t("count.eclipses", { count: (state.dynamicEvents.eclipses || []).length }), comets: t("count.comets", { count: (state.dynamicEvents.comets || []).length }) });
 } else {
	$("events-status-text").textContent = t("cfg.events_offline_full");
 }
 const useCustomSource = Boolean(state.packSource?.useCustomBaseUrl && state.packSource?.customBaseUrl);
 $("pack-manifest-mode").textContent = useCustomSource
	? t("status.manifest_remote", { url: state.packSource.customBaseUrl })
	: t("status.manifest_local");
 const packCountTxt = state.packStatus?.installed
	? t("status.pack_installed", { stars: t("count.stars", { count: catalogs.stars.length }), dsos: t("count.dsos", { count: catalogs.dsos.length }), cities: t("count.cities", { count: catalogs.cities.length }) })
	: t("status.pack_core", { stars: t("count.stars", { count: catalogs.stars.length }), dsos: t("count.dsos", { count: catalogs.dsos.length }), cities: t("count.cities", { count: catalogs.cities.length }) });
 $("pack-status-text").textContent = packCountTxt;
 $("btn-remove-pack").classList.toggle("hidden", !state.packStatus?.installed);
 $("tog-custom-pack-url").checked = Boolean(state.packSource?.useCustomBaseUrl);
 $("pack-url-input").value = state.packSource?.customBaseUrl || "";
 $("pack-url-input").disabled = !state.packSource?.useCustomBaseUrl;
 if (state.kinHighlight) {
	$("kin-highlight-bar").classList.remove("hidden");
	const hlMeta = [
	 state.kinHighlight.location?.name ? localizeLocationString(state.kinHighlight.location.name) : "",
	 state.kinHighlight.datetimeIso ? state.kinHighlight.datetimeIso.slice(0, 16).replace("T", " ") + " UTC" : ""
	].filter(Boolean).join(" • ");
	$("kin-highlight-label").textContent = \`\${t("status.kin_highlight", { name: localizedDisplayName(state.kinHighlight) || state.kinHighlight.name })}\${hlMeta ? \` (\${hlMeta})\` : ""}\`;
 } else {
	$("kin-highlight-bar").classList.add("hidden");
 }
 syncPackActionButtons();`,
    ` $("events-age-input").value = String(state.eventsMaxAgeDays ?? 7);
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
	 $("kin-highlight-label").textContent = \`\${t("status.kin_highlight", { name: localizedDisplayName(state.kinHighlight) || state.kinHighlight.name })}\${hlMeta ? \` (\${hlMeta})\` : ""}\`;
	} else {
	 $("kin-highlight-bar").classList.add("hidden");
	}
 }
 syncPackActionButtons();`,
    "app: syncUiControls standalone summary and guards"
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
 on("tog-events-auto-refresh", "change", (e) => { state.eventsAutoRefresh = e.target.checked; scheduleSaveSettings(); syncUiControls(); });`,
    "app: bind eventsAutoRefresh"
  );
  output = replaceExact(
    output,
    "getCompanion: () => kinCompanion });",
    "getCompanion: () => kinCompanion, isStandalone });",
    "app: pass isStandalone to bindBackupControls"
  );
  output = replaceExact(
    output,
    '\t state.dynamicEvents = await submitMailboxJob("refresh_events", { force: true, maxAgeDays: state.eventsMaxAgeDays }, (p) => { $("events-status-text").textContent = p.detail; });',
    '\t state.dynamicEvents = isStandalone\n\t\t? await refreshStandaloneEvents({ force: true, maxAgeDays: state.eventsMaxAgeDays, allowAuto: true, current: state.dynamicEvents })\n\t\t: await submitMailboxJob("refresh_events", { force: true, maxAgeDays: state.eventsMaxAgeDays }, (p) => { $("events-status-text").textContent = p.detail; });',
    "app: route manual events refresh to standalone helper"
  );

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
  if (mode === "web" && (baseName === "visibility_planner_ui.js" || baseName === "query_form_ui.js" || baseName === "backup_manager.js")) {
    return source.replace(/from "\.\/kin_bridge\.js"/g, 'from "./platform_bridge.js"');
  }
  if (baseName === "app.js") return transformApp(source, mode);
  return source;
}
