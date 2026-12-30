#!/usr/bin/env node
/**
 * Automated verification suite for Stargazer standalone builds (GH Pages PWA & offline single-file HTML).
 * Kept separate from tests/run_tests.mjs so Kindroid's original test suite stays intact.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_PACK_DIR = fs.existsSync(path.join(ROOT, "dist_pack"))
  ? path.join(ROOT, "dist_pack")
  : path.resolve(ROOT, "..", "stargazer_dist_pack");

const astro = await import("../screen/astro.js");

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    process.exitCode = 1;
    console.error(`FAIL  ${name}`);
    console.error(err?.stack || err);
  }
}

await test("1. Standalone Visibility Planner Engine: Multi-Window Scanning, Mode 4 Lead Time & RFC 5545 .ics Export", async () => {
  const { findUpcomingWindows, buildWindowIcs } = await import("../screen/planner_engine.js");
  const nowMs = Date.UTC(2026, 11, 22, 0, 0, 0);
  const settings = {
    location: { name: "Flagstaff, US", lat: 35.2, lon: -111.65, tz: "America/Phoenix" },
    bortle: 3,
    equipmentMode: "naked_eye"
  };
  const catalogs = {
    stars: [{ name: "Sirius", kind: "star", ra: 6.752, dec: -16.72, mag: -1.44 }],
    dsos: [{ name: "Orion Nebula", messier: "M42", kind: "dso", ra: 5.588, dec: -5.39, mag: 4.0 }],
    constellations: [],
    comets: []
  };

  // Single target multi-window
  const singleScan = findUpcomingWindows({
    triggerType: "object_best_vis",
    targets: [{ query: "Sirius", name: "Sirius", kind: "star", ra: 6.752, dec: -16.72, mag: -1.44 }],
    useLightSettings: true,
    skyRegion: { enabled: true, mode: "cardinal", cardinal: "S", minAlt: 15 },
    timeWindow: { enabled: true, start: "20:00", end: "03:00" }
  }, { maxWindows: 3, scanDays: 30, nowMs, settings, cats: catalogs });
  assert.equal(singleScan.windows.length, 3, "Expected 3 distinct nightly windows for Sirius");
  assert.ok(singleScan.windows[1].startMs > singleScan.windows[0].endMs, "Windows must be strictly ordered and non-overlapping");
  assert.ok(singleScan.windows[0].matchedTargets.length === 1 && singleScan.windows[0].matchedTargets[0].name === "Sirius");

  // Multi-target any
  const multiAnyScan = findUpcomingWindows({
    triggerType: "object_best_vis",
    matchMode: "any",
    targets: [
      { query: "Sirius", name: "Sirius", kind: "star", ra: 6.752, dec: -16.72, mag: -1.44 },
      { query: "M42", name: "Orion Nebula", kind: "dso", ra: 5.588, dec: -5.39, mag: 4.0 }
    ],
    useLightSettings: true
  }, { maxWindows: 2, scanDays: 14, nowMs, settings, cats: catalogs });
  assert.equal(multiAnyScan.windows.length, 2, "Multi-target any scan must return 2 windows");

  // Multi-target all
  const multiAllScan = findUpcomingWindows({
    triggerType: "object_best_vis",
    matchMode: "all",
    targets: [
      { query: "Sirius", name: "Sirius", kind: "star", ra: 6.752, dec: -16.72, mag: -1.44 },
      { query: "M42", name: "Orion Nebula", kind: "dso", ra: 5.588, dec: -5.39, mag: 4.0 }
    ],
    useLightSettings: true
  }, { maxWindows: 1, scanDays: 14, nowMs, settings, cats: catalogs });
  assert.ok(multiAllScan.windows.length >= 1, "Multi-target all scan should find a combined window for Sirius and M42");
  assert.equal(multiAllScan.windows[0].matchedTargets.length, 2, "Both targets must be present in combined all-match window");

  // Visible count
  const visibleCountScan = findUpcomingWindows({
    triggerType: "visible_count",
    category: "planets",
    minCount: 1,
    useLightSettings: false
  }, { maxWindows: 2, scanDays: 14, nowMs, settings, cats: catalogs });
  assert.ok(visibleCountScan.windows.length >= 1, "Visible count planets scan should find at least one window");

  // Event best visibility
  const eventScan = findUpcomingWindows({
    triggerType: "event_best_vis",
    eventQuery: "Full Moon",
    useLightSettings: false
  }, { maxWindows: 2, scanDays: 90, nowMs, settings, cats: catalogs });
  assert.ok(eventScan.windows.length >= 1, "Event scan should find at least one Full Moon");

  // Mode 4 (event_before) must start at notifyAtMs (lead time before peakMs)
  const mode4Now = Date.UTC(2026, 11, 20, 0, 0, 0);
  const mode4Scan = findUpcomingWindows(
    { triggerType: "event_before", eventQuery: "Full Moon", leadMinutes: 45, useLightSettings: false, locationSpec: { mode: "current" } },
    { maxWindows: 1, scanDays: 30, nowMs: mode4Now, settings }
  );
  assert.ok(mode4Scan.windows.length >= 1, "Expected Mode 4 (event_before) window for Full Moon");
  assert.ok(mode4Scan.windows[0].startMs < mode4Scan.windows[0].peakMs, "event_before window startMs must precede peakMs by leadMinutes");
  assert.equal(Math.round((mode4Scan.windows[0].peakMs - mode4Scan.windows[0].startMs) / 60000), 45, "event_before lead time must be 45 minutes");

  // RFC 5545 .ics export
  const icsText = buildWindowIcs({
    title: "Sirius; Peak, Night",
    window: singleScan.windows[0],
    location: settings.location,
    summaryNote: "Binoculars"
  });
  assert.ok(icsText.includes("\r\n") && icsText.includes("BEGIN:VCALENDAR") && icsText.includes("END:VCALENDAR"));
  assert.ok(icsText.includes("BEGIN:VEVENT") && icsText.includes("BEGIN:VALARM") && icsText.includes("TRIGGER:-PT30M"));
  assert.ok(icsText.includes("SUMMARY:Sirius\\; Peak\\, Night"), "ICS summary must escape semicolons and commas");
  assert.ok(/DTSTART:\d{8}T\d{6}Z/.test(icsText) && /DTEND:\d{8}T\d{6}Z/.test(icsText));
});

await test("2. Pure-Node ESM Bundler & Multi-Target Builds (kindroid, web, offline)", () => {
  const buildArgs = [path.join(ROOT, "scripts", "build_targets.mjs"), "--target", "all"];
  if (fs.existsSync(DIST_PACK_DIR)) buildArgs.push("--packs-dir", DIST_PACK_DIR);
  const res = spawnSync(process.execPath, buildArgs, { cwd: ROOT, encoding: "utf8" });
  assert.equal(res.status, 0, `build_targets.mjs failed: ${res.stderr || res.stdout}`);

  // kindroid target must stay pure and under the original 1,450,000 char soft budget
  const kinDir = path.join(ROOT, "dist", "kindroid");
  assert.ok(fs.existsSync(path.join(kinDir, "kin.json")) && fs.existsSync(path.join(kinDir, "backend", "main.js")));
  for (const forbidden of ["standalone", "scripts", "tests", "README.md", "LICENSE"]) {
    assert.equal(fs.existsSync(path.join(kinDir, forbidden)), false, `kindroid target must not include ${forbidden}`);
  }
  let kinChars = 0;
  const walkTextChars = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, ent.name);
      if (ent.isDirectory()) walkTextChars(fullPath);
      else if (!/\.(jpg|jpeg|png|gif|webp|woff2?|gz)$/i.test(ent.name)) {
        kinChars += fs.readFileSync(fullPath, "utf8").length;
      }
    }
  };
  walkTextChars(kinDir);
  assert.ok(kinChars <= 1450000, `dist/kindroid exceeds 1,450,000 char budget: ${kinChars}`);

  // web (GH Pages PWA) target
  const webDir = path.join(ROOT, "dist", "web");
  for (const rel of [
    ".nojekyll", "index.html", "styles.css", "standalone.css", "manifest.webmanifest", "sw.js",
    "platform_bridge.js", "visibility_engine.js", "visibility_planner_ui.js", "planner_engine.js", "query_form_ui.js", "companion_stub.js", "debug_stub.js",
    "data/events.json", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
    "packs/amateur_stars.tsv.gz", "packs/amateur_dso.tsv.gz", "packs/cities.tsv.gz", "packs/trivia.tsv.gz"
  ]) {
    assert.ok(fs.existsSync(path.join(webDir, rel)), `dist/web missing ${rel}`);
  }
  const webFiles = fs.readdirSync(webDir);
  assert.equal(webFiles.some((f) => f.startsWith("kin_")), false, `dist/web must contain zero kin_* filenames, found: ${webFiles.filter((f) => f.startsWith("kin_"))}`);
  const webHtml = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
  for (const forbidden of ["Ask Kin", "Kin Companion", "btn-kin-companion", "btn-info-ask-kin", "btn-info-remind-kin", "kin-highlight-bar", "cfg-kin-card", "pack-delete-confirm", "backup-kin-opts", "bak-kin-settings", "bak-kin-reminders", "bak-kin-chats"]) {
    assert.equal(webHtml.includes(forbidden), false, `dist/web/index.html must not contain "${forbidden}"`);
  }
  assert.ok(webHtml.includes('<link rel="icon"'), "Web index.html must include a favicon link");
  assert.ok(webHtml.includes('id="btn-planner"') && webHtml.includes('id="btn-info-find-windows"') && webHtml.includes('id="btn-open-help-guide"') && webHtml.includes('id="cfg-backup-card"') && webHtml.includes('id="app-import-modal"') && webHtml.includes("Included Astronomy Catalogs") && webHtml.includes("Backup &amp; Restore Data"));

  const webStyles = fs.readFileSync(path.join(webDir, "styles.css"), "utf8");
  assert.ok(
    webStyles.includes(".planner-btn") && webStyles.includes("#94a3b8") && webStyles.includes("#0f172a") && webStyles.includes(".mini-btn.planner-mini"),
    "styles.css must define Moonlight Silver .planner-btn and .mini-btn.planner-mini"
  );
  const webCss = fs.readFileSync(path.join(webDir, "standalone.css"), "utf8");
  assert.ok(
    webCss.includes(".catalog-summary-grid") && webCss.includes("overflow:clip") && webCss.includes(".app-modal{position:fixed") && webCss.includes(".time-bar"),
    "Standalone CSS must define catalog summary grid, overflow:clip, fixed .app-modal, and desktop .time-bar offset"
  );

  // offline single-file target
  const offDir = path.join(ROOT, "dist", "offline");
  const offFiles = fs.readdirSync(offDir).sort();
  assert.deepEqual(offFiles, ["LICENSE", "README.md", "stargazer.html", "version.json"], "dist/offline must contain only stargazer.html, README.md, LICENSE, version.json");
  const offHtml = fs.readFileSync(path.join(offDir, "stargazer.html"), "utf8");
  const offBytes = Buffer.byteLength(offHtml);
  assert.ok(offBytes > 3 * 1024 * 1024 && offBytes < 6 * 1024 * 1024, `Expected stargazer.html between 3-6 MB, got ${(offBytes / 1024 / 1024).toFixed(2)} MB`);
  assert.equal(/<script[^>]+src=/.test(offHtml), false, "stargazer.html must have zero external script src attributes");
  assert.equal(/<link[^>]+rel="stylesheet"/.test(offHtml), false, "stargazer.html must inline all stylesheets");
  assert.ok(offHtml.includes('<link rel="icon"'), "Offline stargazer.html must include an inline SVG favicon link");
  assert.ok(offHtml.includes("__SG_EMBEDDED_PACKS__") && offHtml.includes("__SG_EMBEDDED_EVENTS__") && offHtml.includes('"mode":"offline"'));
  const offMarkup = offHtml.replace(/<script[\s\S]*?<\/script>/g, "");
  for (const forbidden of ["Ask Kin", "Kin Companion", "kin-highlight-bar", "cfg-kin-card", "pack-delete-confirm", "backup-kin-opts", "bak-kin-chats"]) {
    assert.equal(offMarkup.includes(forbidden), false, `stargazer.html markup must not contain "${forbidden}"`);
  }
  assert.ok(offMarkup.includes('id="cfg-backup-card"') && offMarkup.includes('id="app-import-modal"'), "stargazer.html must include Backup card and Import modal");
});

await test("3. Standalone Help Content & Backup/Restore Payload Validation", async () => {
  const standaloneHelp = await import("../standalone/help_standalone.js");
  assert.equal(standaloneHelp.HELP_PAGES.length, 8, "Standalone help must have 8 chapters");
  assert.equal(standaloneHelp.HELP_PAGES[5].id, "visibility_planner", "Chapter 6 must be visibility_planner");
  assert.ok(standaloneHelp.HELP_CUSTOM_DIAGRAMS?.planner_flow?.cols?.length === 3, "planner_flow diagram spec must have 3 columns");
  const allStandaloneHelpText = JSON.stringify({
    pages: standaloneHelp.HELP_PAGES,
    credits: standaloneHelp.HELP_CREDITS,
    diagrams: standaloneHelp.HELP_CUSTOM_DIAGRAMS
  });
  assert.equal(/\bKindroid\b/i.test(allStandaloneHelpText), false, "Standalone help must contain zero Kindroid references");
  assert.equal(/\bKin Companion\b|\bAsk Kin\b|\bKins\b/i.test(allStandaloneHelpText), false, "Standalone help must contain zero Kin Companion/Kins references");
  const standaloneWelcome = JSON.stringify(standaloneHelp.HELP_PAGES.find((p) => p.id === "welcome"));
  assert.ok(standaloneWelcome.includes("Visibility Planner button (✦ Planner)"), "Standalone welcome chapter must include Visibility Planner button (✦ Planner)");
  const standaloneSearchInfo = JSON.stringify(standaloneHelp.HELP_PAGES.find((p) => p.id === "search_info"));
  const findWinMatches = standaloneSearchInfo.match(/Find Windows \(🔭\)/g) || [];
  assert.equal(findWinMatches.length, 1, `Standalone search_info must include Find Windows (🔭) exactly once, found ${findWinMatches.length}`);

  const platformBridge = await import("../dist/web/platform_bridge.js");
  const backupMgr = await import("../dist/web/backup_manager.js");
  platformBridge.__clearStandaloneStorage();
  const rejected = await backupMgr.importBackupPayload({ app: "other_app" }, { isStandalone: true });
  assert.equal(rejected.ok, false, "Backup import must reject foreign app payload");
  const kinOnly = await backupMgr.importBackupPayload({ app: "stargazer", schema: 1, kinSettings: { autoApplyActions: false }, kinChats: { version: 2, chats: [] } }, { isStandalone: true });
  assert.equal(kinOnly.ok, false, "Standalone must reject backup containing only Kindroid categories");
  await platformBridge.writeKinFile("state/settings.json", { bortle: 7, eventsAutoRefresh: false });
  const imported = await backupMgr.importBackupPayload({
    app: "stargazer",
    schema: 1,
    settings: { bortle: 2 },
    observingLog: { favorites: [{ name: "Sirius" }], observed: [], pinned: [] },
    watchlists: { version: 1, items: [{ id: "wl_1", title: "Orion Night" }] },
    kinSettings: { autoApplyActions: false },
    kinReminders: { version: 1, reminders: [{ id: "r1" }] },
    kinChats: { version: 2, chats: [{ kinId: "k1", chatId: "main", messages: [] }] }
  }, { isStandalone: true });
  assert.equal(imported.ok, true);
  assert.equal(imported.settings.bortle, 2);
  assert.equal(imported.settings.eventsAutoRefresh, false, "Standalone must preserve local eventsAutoRefresh when absent in backup");
  assert.equal(imported.log.favorites.length, 1);
  assert.equal(imported.ignored.length, 3, "Standalone must ignore all 3 Kindroid-only backup categories");
  const exported = await backupMgr.exportBackupPayload({ isStandalone: true });
  assert.equal(exported.app, "stargazer");
  assert.equal("kinSettings" in exported || "kinReminders" in exported || "kinChats" in exported, false, "Standalone export must omit Kindroid-only categories");
  assert.equal(exported.settings.eventsAutoRefresh, false);
  assert.equal(exported.watchlists.items[0].title, "Orion Night");
  const offBackupSrc = fs.readFileSync(path.join(ROOT, "dist", "web", "backup_manager.js"), "utf8");
  assert.ok((offBackupSrc.includes('isStandalone ? "Present categories replace local data. Omitted categories stay untouched."') || offBackupSrc.includes('isStandalone ? t("backup.replace_standalone")')), "Standalone restore prompt must omit Kindroid chat merge wording");
  platformBridge.__clearStandaloneStorage();
});

await test("4. Built Standalone Renderer & Planner Regressions (hitTest, _drawMapEvents, app.js transforms, Kindroid orange preserved)", async () => {
  // Import directly from dist/web/renderer.js to verify the build-time standalone transform output
  const { SkyRenderer } = await import("../dist/web/renderer.js");
  const drawnTexts = [];
  const noop = () => {};
  const makeGrad = () => ({ addColorStop: noop });
  const mockCtx2d = {
    save: noop, restore: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    quadraticCurveTo: noop, arc: noop, ellipse: noop, stroke: noop, fill: noop, fillRect: noop,
    strokeRect: noop, clearRect: noop, translate: noop, rotate: noop, scale: noop,
    setLineDash: noop, createRadialGradient: makeGrad, createLinearGradient: makeGrad,
    measureText: (text) => ({ width: String(text).length * 6 }),
    fillText: (text) => drawnTexts.push(String(text))
  };
  const mockCanvas = {
    width: 1280, height: 720, clientWidth: 1280, clientHeight: 720,
    style: {},
    getContext: (kind) => (kind === "2d" ? mockCtx2d : null),
    addEventListener: noop
  };
  const refDate = new Date("2026-12-22T22:00:00Z");
  const location = { name: "Flagstaff Dark Sky, US", lat: 35.2, lon: -111.65 };
  const starHoriz = astro.equatorialToHorizontal(2.53, 89.26, location.lat, location.lon, refDate);
  const planetObj = { name: "Saturn", ra: starHoriz.az === 0 ? 0 : 0.1, dec: starHoriz.alt > 0 ? 45 : 0, mag: 0.8, angDiamArcsec: 18 };
  const planetHoriz = astro.equatorialToHorizontal(planetObj.ra, planetObj.dec, location.lat, location.lon, refDate);
  const state = {
    location,
    camera: { az: starHoriz.az, alt: starHoriz.alt, fov: 72 },
    bortle: 3,
    equipmentMode: "naked_eye",
    toggles: {
      horizon: false, sun: false, moon: false, planets: true, dsos: false,
      events: true, eventAnimations: false, pinnedMarkers: false,
      constellations: false, constellationLabels: false, weather: false,
      daylight: false, nightVision: false
    },
    pinnedObjects: [],
    selectedObject: null
  };
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1, innerWidth: 1280, innerHeight: 720 };
  try {
    const renderer = new SkyRenderer(mockCanvas, mockCanvas, state);
    renderer.starDataCpu = [{ name: "Polaris", ra: 2.53, dec: 89.26, mag: 1.97, kind: "star" }];
    const baseSnapshot = { date: refDate, limiting: { nelm: 6.2, daylightFactor: 0 }, planets: [planetObj], mapEvents: [], constellations: [] };

    // Bug 1: hitTest must use lastHours + precession without throwing ReferenceError: lmst is not defined
    const centerHit = renderer.hitTest(640, 360, baseSnapshot);
    assert.ok(centerHit && centerHit.name === "Polaris", `Expected Polaris hit at center, got ${centerHit?.name}`);
    const emptyHit = renderer.hitTest(5, 5, baseSnapshot);
    assert.equal(emptyHit, null, "Expected null hit on empty corner sky");

    state.camera.az = planetHoriz.az;
    state.camera.alt = planetHoriz.alt;
    const planetHit = renderer.hitTest(640, 360, baseSnapshot);
    assert.ok(planetHit && planetHit.name === "Saturn", `Expected Saturn hit at center, got ${planetHit?.name}`);

    // Bug 2: _drawMapEvents must not throw ReferenceError: nv is not defined in either normal or Night Vision mode
    const mockEvents = [
      { id: "ms1", eventType: "meteor_shower", name: "Ursids", shortName: "Ursids", zhr: 10, ra: planetObj.ra, dec: planetObj.dec, visible: true, activeNow: true },
      { id: "se1", eventType: "solar_eclipse", name: "Solar Eclipse", ra: planetObj.ra, dec: planetObj.dec, visible: true, activeNow: true, visibleLocally: true },
      { id: "le1", eventType: "lunar_eclipse", name: "Lunar Eclipse", lunarPhase: "total", ra: planetObj.ra, dec: planetObj.dec, visible: true, activeNow: true, visibleLocally: true },
      { id: "cm1", eventType: "comet", name: "C/2026 Test", designation: "C/2026 T1", ra: planetObj.ra, dec: planetObj.dec, mag: 6.0, visible: true, activeNow: true }
    ];
    const eqToEnu = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const camBasis = { R: [1, 0, 0], U: [0, 1, 0], F: [0, 0, 1] };
    const redTint = (r, g, b, a) => `rgba(${r},${g},${b},${a})`;
    renderer._projectVecEnu = () => ({ x: 640, y: 360, cz: 1 });
    renderer._skyPaToScreenRad = () => 0;
    for (const nvMode of [false, true]) {
      drawnTexts.length = 0;
      state.toggles.nightVision = nvMode;
      renderer._drawMapEvents(mockCtx2d, { ...baseSnapshot, mapEvents: mockEvents }, eqToEnu, camBasis, 500, { nelm: 8.5 }, 0, 0.2, 0, 1000, redTint, null);
      assert.equal(drawnTexts.length, 4, `Expected 4 rendered event labels for nv=${nvMode}, got ${drawnTexts.length}`);
      if (nvMode) {
        assert.ok(drawnTexts.some((t) => t.startsWith("✦")), "Meteor shower/comet must use monochrome ✦ in Night Vision");
        assert.ok(drawnTexts.some((t) => t.startsWith("●")), "Solar eclipse must use monochrome ● in Night Vision");
        assert.ok(drawnTexts.some((t) => t.startsWith("◉")), "Lunar eclipse must use monochrome ◉ in Night Vision");
      }
    }
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }

  // Patched standalone app.js checks across both web and offline outputs
  const webAppSrc = fs.readFileSync(path.join(ROOT, "dist", "web", "app.js"), "utf8");
  const offHtmlSrc = fs.readFileSync(path.join(ROOT, "dist", "offline", "stargazer.html"), "utf8");
  for (const [label, src] of [["dist/web/app.js", webAppSrc], ["dist/offline/stargazer.html", offHtmlSrc]]) {
    for (const marker of ["jumpToSkyWindow", "applyTimeJump", "Stargazer render frame error:", "c.s !== c.n"]) {
      assert.ok(src.includes(marker), `${label} must include patched marker "${marker}"`);
    }
  }

  // Planner custom city autocomplete must pass (cities, term, { limit }) and read .results
  const queryFormSrc = fs.readFileSync(path.join(ROOT, "screen", "query_form_ui.js"), "utf8");
  assert.ok(queryFormSrc.includes("searchCitiesWithFuzzy(host.getCatalogs()?.cities || [], term, { limit: 8 })"), "Shared query_form_ui.js custom city search must use (cities, term, opts) signature");

  // Kindroid build keeps original orange .kin-btn
  const kinCss = fs.readFileSync(path.join(ROOT, "dist", "kindroid", "screen", "styles.css"), "utf8");
  assert.ok(kinCss.includes("#ea580c"), "Kindroid styles.css must keep original orange .kin-btn");
});

await test("5. Per-Location 16-Day Weather Fetching, Caching, Overcast Skipping & Clear-Sky Fallback", async () => {
  const { fetchPlannerWeather, __clearPlannerWeatherCache } = await import("../standalone/platform_bridge.js");
  const { findUpcomingWindows } = await import("../screen/planner_engine.js");
  __clearPlannerWeatherCache();

  const nowMs = Date.UTC(2026, 11, 22, 0, 0, 0);
  const startUnix = Math.floor(nowMs / 1000);
  const hourlyTimes = [];
  const hourlyClouds = [];
  // 16 days of hourly forecast: days 0..2 overcast (95%), day 3..15 clear (10%)
  for (let h = 0; h <= 16 * 24; h++) {
    hourlyTimes.push(startUnix + h * 3600);
    hourlyClouds.push(h < 72 ? 95 : 10);
  }

  let fetchCalls = 0;
  const mockFetchOk = async (url) => {
    fetchCalls++;
    assert.ok(url.includes("api.open-meteo.com/v1/forecast") && url.includes("forecast_days=16"), `Unexpected Open-Meteo URL: ${url}`);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        timezone: "America/Phoenix",
        utc_offset_seconds: -25200,
        current: { cloud_cover: 95 },
        hourly: { time: hourlyTimes, cloud_cover: hourlyClouds }
      })
    };
  };

  // Live fetch + cache hit for Flagstaff
  const first = await fetchPlannerWeather(35.2, -111.65, { nowMs, fetchFn: mockFetchOk });
  assert.equal(first.source, "live", "First weather fetch must hit live endpoint");
  assert.equal(fetchCalls, 1);
  assert.ok(first.payload && first.payload.lat === 35.2 && first.payload.lon === -111.65);

  const second = await fetchPlannerWeather(35.2, -111.65, { nowMs: nowMs + 10 * 60000, fetchFn: mockFetchOk });
  assert.equal(second.source, "cache", "Second weather fetch within 45 min TTL must hit cache");
  assert.equal(fetchCalls, 1, "Cached fetch must not make another HTTP call");

  // Reuse existingPayload if coordinates match, ignore if distant (Tokyo vs Flagstaff)
  __clearPlannerWeatherCache();
  const reused = await fetchPlannerWeather(35.21, -111.64, { existingPayload: first.payload, nowMs: nowMs + 5 * 60000, fetchFn: mockFetchOk });
  assert.equal(reused.source, "cache", "Nearby existingPayload (<0.2 deg) must be reused");
  assert.equal(fetchCalls, 1);

  const tokyoFetch = await fetchPlannerWeather(35.69, 139.69, { existingPayload: first.payload, nowMs: nowMs + 5 * 60000, fetchFn: mockFetchOk });
  assert.equal(tokyoFetch.source, "live", "Distant existingPayload must NOT be reused for Tokyo");
  assert.equal(fetchCalls, 2);

  // Graceful offline/HTTP failure fallback
  __clearPlannerWeatherCache();
  const failed = await fetchPlannerWeather(51.5, -0.12, { nowMs, fetchFn: async () => { throw new Error("network down"); } });
  assert.equal(failed.source, "unavailable");
  assert.equal(failed.payload, null);

  // Overcast days 0..2 skipped; day 3 clear night (10% clouds) returned with cloudPct: 10
  const flagstaffSettings = {
    location: { name: "Flagstaff, US", lat: 35.2, lon: -111.65, tz: "America/Phoenix" },
    bortle: 3,
    equipmentMode: "naked_eye"
  };
  const cats = { stars: [{ name: "Sirius", kind: "star", ra: 6.752, dec: -16.72, mag: -1.44 }], dsos: [], constellations: [], comets: [] };
  const weatherScan = findUpcomingWindows({
    triggerType: "object_best_vis",
    targets: [{ query: "Sirius", name: "Sirius", kind: "star", ra: 6.752, dec: -16.72, mag: -1.44 }],
    useLightSettings: true
  }, { maxWindows: 1, scanDays: 10, nowMs, settings: flagstaffSettings, cats, weatherPayload: first.payload });
  assert.equal(weatherScan.windows.length, 1, "Expected 1 clear window after overcast days");
  assert.ok(weatherScan.windows[0].startMs >= nowMs + 70 * 3600000, "Overcast days 0..2 (>=80% clouds) must be skipped");
  assert.equal(weatherScan.windows[0].cloudPct, 10, "Clear forecast window must report 10% clouds");

  // Beyond 16d forecast falls back to clear-sky model (cloudPct: null, weatherUncertain: true)
  const beyondScan = findUpcomingWindows({
    triggerType: "object_best_vis",
    targets: [{ query: "Sirius", name: "Sirius", kind: "star", ra: 6.752, dec: -16.72, mag: -1.44 }],
    useLightSettings: true,
    searchAfterMs: nowMs + 18 * 86400000
  }, { maxWindows: 1, scanDays: 10, nowMs, settings: flagstaffSettings, cats, weatherPayload: first.payload });
  assert.equal(beyondScan.windows.length, 1, "Beyond-16d scan must fall back to clear-sky model");
  assert.equal(beyondScan.windows[0].cloudPct, null, "Beyond-16d window must have null cloudPct");
  assert.equal(beyondScan.windows[0].weatherUncertain, true, "Beyond-16d window must flag weatherUncertain");

  // Coordinate-mismatched weatherPayload (Flagstaff overcast payload passed to Tokyo) must be ignored
  const tokyoMismatch = findUpcomingWindows({
    triggerType: "object_best_vis",
    targets: [{ query: "Sirius", name: "Sirius", kind: "star", ra: 6.752, dec: -16.72, mag: -1.44 }],
    locationSpec: { mode: "custom", snapshot: { name: "Tokyo, JP", lat: 35.69, lon: 139.69, tz: "Asia/Tokyo", bortle: 9, equipmentMode: "naked_eye" } },
    useLightSettings: true
  }, { maxWindows: 1, scanDays: 5, nowMs, settings: flagstaffSettings, cats, weatherPayload: first.payload });
  assert.equal(tokyoMismatch.windows.length, 1);
  assert.equal(tokyoMismatch.windows[0].cloudPct, null, "Mismatched weatherPayload coordinates must be ignored");

  // Window durationHours must match (endMs - startMs) and never overrun custom local timeWindow.end
  const polarisCats = { stars: [{ name: "Polaris", kind: "star", ra: 2.53, dec: 89.26, mag: 1.97 }], dsos: [], constellations: [], comets: [] };
  const polarisTw = findUpcomingWindows({
    triggerType: "object_best_vis",
    targets: [{ query: "Polaris", name: "Polaris", kind: "star", ra: 2.53, dec: 89.26, mag: 1.97 }],
    useLightSettings: true,
    timeWindow: { enabled: true, start: "22:00", end: "02:00" }
  }, { maxWindows: 2, scanDays: 10, nowMs, settings: flagstaffSettings, cats: polarisCats });
  assert.ok(polarisTw.windows.length >= 1, "Expected Polaris overnight window");
  for (const w of polarisTw.windows) {
    const spanHours = (w.endMs - w.startMs) / 3600000;
    assert.ok(Math.abs(spanHours - w.durationHours) < 0.05, `durationHours (${w.durationHours}) must match header span (${spanHours})`);
    const endLocalMin = ((new Date(w.endMs).getUTCHours() - 7 + 24) % 24) * 60 + new Date(w.endMs).getUTCMinutes();
    assert.ok(endLocalMin <= 120 || endLocalMin >= 22 * 60, `Window end (${endLocalMin}m) must not overrun 02:00 local cutoff`);
  }

  // Mode 3 Perseids (event_best_vis) must end before daytime (sunAlt <= -6 at last sample) and match durationHours
  const perseidsScan = findUpcomingWindows({
    triggerType: "event_best_vis",
    eventQuery: "Perseids",
    useLightSettings: true
  }, { maxWindows: 1, scanDays: 365, nowMs, settings: flagstaffSettings, cats: polarisCats });
  assert.equal(perseidsScan.windows.length, 1, "Expected 1 Perseids window within 365 days");
  const pWin = perseidsScan.windows[0];
  const pSpanH = (pWin.endMs - pWin.startMs) / 3600000;
  assert.ok(Math.abs(pSpanH - pWin.durationHours) < 0.05, `Perseids durationHours (${pWin.durationHours}) must match span (${pSpanH})`);
  const pLastSample = new Date(pWin.endMs - 30 * 60000);
  const pSun = astro.sunPosition(pLastSample);
  const pSunAlt = astro.equatorialToHorizontal(pSun.ra, pSun.dec, flagstaffSettings.location.lat, flagstaffSettings.location.lon, pLastSample, true, { ofDate: true }).alt;
  assert.ok(pSunAlt <= -5.5, `Perseids window must not extend into daytime (sunAlt=${pSunAlt.toFixed(1)}° at end-30m)`);

  // Built web & offline outputs include spinner styles, fetchPlannerWeather, viewport clip & fixed modal
  const webStyles = fs.readFileSync(path.join(ROOT, "dist", "web", "styles.css"), "utf8");
  const webCss = fs.readFileSync(path.join(ROOT, "dist", "web", "standalone.css"), "utf8");
  const webBridge = fs.readFileSync(path.join(ROOT, "dist", "web", "platform_bridge.js"), "utf8");
  const offHtml = fs.readFileSync(path.join(ROOT, "dist", "offline", "stargazer.html"), "utf8");
  assert.ok(webStyles.includes(".planner-scanning-card"), "dist/web/styles.css must include .planner-scanning-card");
  assert.ok(webCss.includes("overflow:clip") && webCss.includes(".app-modal{position:fixed"), "dist/web/standalone.css must include overflow:clip and fixed .app-modal");
  assert.ok(webBridge.includes("fetchPlannerWeather"), "dist/web/platform_bridge.js must export fetchPlannerWeather");
  assert.ok(offHtml.includes("planner-scanning-card") && offHtml.includes("fetchPlannerWeather") && offHtml.includes("overflow:clip"), "dist/offline/stargazer.html must include spinner, fetchPlannerWeather, and overflow:clip");
  __clearPlannerWeatherCache();
});

await test("6. Acyclic Screen ESM Dependency Graph & Null-Free appendQueryFormRows", async () => {
  const screenDir = path.join(ROOT, "screen");
  const files = fs.readdirSync(screenDir).filter((f) => f.endsWith(".js"));
  const depsOf = new Map();
  for (const f of files) {
    const src = fs.readFileSync(path.join(screenDir, f), "utf8");
    const deps = new Set();
    for (const m of src.matchAll(/^\s*(?:import|export)\b[^;"'\n]*\bfrom\s*["'](\.[^"']+)["']/gm)) {
      const target = path.basename(m[1]);
      if (files.includes(target)) deps.add(target);
    }
    depsOf.set(f, [...deps]);
  }
  const visiting = new Set(), visited = new Set(), cycles = [];
  const walk = (node, stack) => {
    if (visited.has(node)) return;
    if (visiting.has(node)) { cycles.push([...stack.slice(stack.indexOf(node)), node]); return; }
    visiting.add(node);
    for (const next of depsOf.get(node) || []) walk(next, [...stack, next]);
    visiting.delete(node);
    visited.add(node);
  };
  for (const f of files) walk(f, [f]);
  assert.deepEqual(cycles, [], `Expected acyclic screen/*.js ESM graph, found cycles: ${JSON.stringify(cycles)}`);

  // Verify appendQueryFormRows never passes null/undefined directly to card.append()
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: (tag) => {
      const node = { tag, children: [], style: {}, setAttribute() {}, appendChild(c) { node.children.push(c); return c; } };
      return node;
    },
    createTextNode: (t) => String(t)
  };
  try {
    const { appendQueryFormRows } = await import("../screen/query_form_ui.js");
    const appended = [];
    const mockCard = { append: (...args) => appended.push(...args) };
    const mkN = (name) => ({ node: name });
    const mockQf = {
      els: {
        triggerSel: mkN("trigger"), objectsBox: mkN("objects"), eventWrap: mkN("event"),
        countRow: mkN("count"), leadRow: mkN("lead"), locModeSel: mkN("locMode"),
        locPresetSel: mkN("locPreset"), locCustomWrap: mkN("locCustom"), locSummary: mkN("locSummary"),
        opticsSel: mkN("optics"), useLightChk: mkN("useLight"), regionModeSel: mkN("regMode"),
        regionBox: mkN("regBox"), twModeSel: mkN("twMode"), twBox: mkN("twBox"), twHint: mkN("twHint")
      }
    };
    appendQueryFormRows(mockCard, mockQf, {});
    assert.equal(appended.some((arg) => arg === null || arg === undefined || arg === false || arg === "null"), false, "appendQueryFormRows must filter nullish optional rows before card.append()");
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

await test("7. Standalone v1.13.0 Regressions: Network-First PWA SW, Sequential Help Chapters (1-8) & Locale Catalog Stats", async () => {
  const zlib = await import("node:zlib");
  const i18n = await import("../screen/i18n.js");
  const { HELP_PAGES: STANDALONE_PAGES, HELP_GLOSSARY, HELP_CREDITS: HELP_CREDITS_ST } = await import("../standalone/help_standalone.js");
  const distPackDir = fs.existsSync(path.join(ROOT, "dist_pack"))
    ? path.join(ROOT, "dist_pack")
    : path.resolve(ROOT, "..", "stargazer_dist_pack");

  // 1. Standalone Help chapters must remain sequentially numbered 1..8 across localized packs
  assert.equal(STANDALONE_PAGES.length, 8);
  for (const code of ["pt-BR", "es", "fr", "de", "it", "ru", "zh-Hans", "ja", "ko", "id", "hi", "ar"]) {
    const pack = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(distPackDir, `lang_${code}.json.gz`))).toString("utf8"));
    i18n.setActiveLanguagePack(code, pack);
    const { pages } = i18n.localizeHelpContent(STANDALONE_PAGES, HELP_GLOSSARY);
    assert.equal(pages.length, 8, `${code} standalone help must have 8 pages`);
    for (let i = 0; i < pages.length; i++) {
      assert.ok(pages[i].shortTitle.startsWith(`${i + 1}. `), `${code} standalone chapter ${i + 1} shortTitle must start with "${i + 1}. ", got "${pages[i].shortTitle}"`);
    }
    const serialized = JSON.stringify({ pages, credits: i18n.getLocalizedHelpCredits(HELP_CREDITS_ST) });
    assert.equal(/\b(?:Kindroid|Kin Companion|Kins|Pacote Amador|Amateur Pack|Kin Chat Logs)\b/i.test(serialized), false, `${code} standalone localized Help/Credits must not contain Kindroid-only terms`);
  }
  i18n.setActiveLanguagePack("en", null);

  // 2. Built dist/web/sw.js must use networkFirst for app shell, pack_manifest.json, and lang_*.json.gz
  const swSrc = fs.readFileSync(path.join(ROOT, "dist", "web", "sw.js"), "utf8");
  assert.ok(swSrc.includes("function networkFirst("), "dist/web/sw.js must define networkFirst()");
  assert.ok(swSrc.includes("/pack_manifest.json") && swSrc.includes("lang_[^/]+\\.json\\.gz"), "dist/web/sw.js must route pack_manifest.json and lang_*.json.gz through networkFirst");
  assert.ok(swSrc.includes("event.respondWith(networkFirst(req, req.mode === \"navigate\"))"), "dist/web/sw.js must use networkFirst for app shell");

  // 3. standalone/platform_bridge.js must validate integrity inside fallback URL loop & format stat cards via i18nFmtNum
  const pbSrc = fs.readFileSync(path.join(ROOT, "standalone", "platform_bridge.js"), "utf8");
  assert.ok(pbSrc.includes("for (const url of urls)") && pbSrc.includes("Compressed size mismatch") && pbSrc.includes("SHA-256 mismatch"), "platform_bridge.js must validate language packs inside the fallback URL loop");
  assert.ok(pbSrc.includes('i18nFmtNum(catalogs.stars.length)') && pbSrc.includes('i18nFmtNum(triviaCount)'), "syncStandaloneUi must format catalog stat cards with i18nFmtNum");
});

await test("8. Offline-Only Update Check: version.json, Build Isolation, Interval & Modal Suppression", async () => {
  const pb = await import("../standalone/platform_bridge.js");

  // 1. dist/offline/version.json must exist and match embedded __SG_CONFIG__ in dist/offline/stargazer.html
  const verPath = path.join(ROOT, "dist", "offline", "version.json");
  assert.ok(fs.existsSync(verPath), "dist/offline/version.json must be generated");
  const verJson = JSON.parse(fs.readFileSync(verPath, "utf8"));
  assert.ok(Number.isFinite(Date.parse(verJson.buildTime)), "version.json must contain valid ISO buildTime");
  assert.ok(typeof verJson.commit === "string" && verJson.commit.length >= 4, "version.json must contain commit sha");
  assert.ok(verJson.downloadUrl.endsWith("/offline/stargazer.html"), "version.json must include raw downloadUrl");

  const offHtml = fs.readFileSync(path.join(ROOT, "dist", "offline", "stargazer.html"), "utf8");
  assert.ok(offHtml.includes('id="cfg-update-card"') && offHtml.includes('id="app-update-modal"'), "dist/offline/stargazer.html must include update Settings card and modal");
  assert.ok(offHtml.includes(verJson.buildTime) && offHtml.includes("offline/version.json"), "dist/offline/stargazer.html must embed matching buildTime and versionUrl");
  assert.ok(offHtml.includes('id="btn-report-bug"'), "dist/offline/stargazer.html must include Report a Bug button");

  // 2. Web PWA must NOT include offline-only update UI or version.json
  const webHtml = fs.readFileSync(path.join(ROOT, "dist", "web", "index.html"), "utf8");
  assert.equal(webHtml.includes('id="cfg-update-card"'), false, "dist/web/index.html must NOT include offline-only #cfg-update-card");
  assert.equal(webHtml.includes('id="app-update-modal"'), false, "dist/web/index.html must NOT include offline-only #app-update-modal");
  assert.ok(webHtml.includes('id="btn-report-bug"'), "dist/web/index.html must include Report a Bug button");

  // 3. Version comparison logic
  const localCfg = { buildTime: "2026-12-25T00:00:00.000Z", commit: "aaaa111" };
  assert.equal(pb.isNewerOfflineBuild(localCfg, { buildTime: "2026-12-25T00:00:00.000Z", commit: "aaaa111" }), false, "Same commit/time must not flag update");
  assert.equal(pb.isNewerOfflineBuild(localCfg, { buildTime: "2026-12-26T00:00:00.000Z", commit: "aaaa111" }), false, "Same commit with newer timestamp must not flag update");
  assert.equal(pb.isNewerOfflineBuild(localCfg, { buildTime: "2026-12-24T00:00:00.000Z", commit: "bbbb222" }), false, "Older buildTime must not flag update");
  assert.equal(pb.isNewerOfflineBuild(localCfg, { buildTime: "2026-12-26T00:00:00.000Z", commit: "bbbb222" }), true, "Newer buildTime + different commit must flag update");

  // 4. Interval & enabled/suppressModal persistence + mocked checkForOfflineUpdate
  pb.__clearStandaloneStorage();
  const def = pb.getOfflineUpdateSettings();
  assert.equal(def.enabled, true);
  assert.equal(def.intervalDays, 7);
  assert.equal(def.suppressModal, false);
  const t0 = Date.parse("2026-12-25T12:00:00Z");
  assert.equal(pb.shouldAutoCheckOfflineUpdate(def, t0), true, "Never-checked enabled settings must be due");
  pb.saveOfflineUpdateSettings({ enabled: false });
  assert.equal(pb.shouldAutoCheckOfflineUpdate(pb.getOfflineUpdateSettings(), t0), false, "Disabled auto-check must never be due");
  pb.saveOfflineUpdateSettings({ enabled: true, intervalDays: 3, suppressModal: true });
  assert.equal(pb.getOfflineUpdateSettings().suppressModal, true);

  let fetches = 0;
  const mockFetchNewer = async () => {
    fetches++;
    return {
      ok: true,
      json: async () => ({ buildTime: "2026-12-28T00:00:00.000Z", commit: "cccc333", downloadUrl: verJson.downloadUrl })
    };
  };
  const r1 = await pb.checkForOfflineUpdate({ force: false, fetchFn: mockFetchNewer, nowMs: t0, localCfg });
  assert.equal(r1.ok, true);
  assert.equal(r1.updateAvailable, true);
  assert.equal(r1.remoteCommit, "cccc333");
  assert.equal(fetches, 1);

  // Within 3-day interval, non-forced check skips fetch but preserves cached updateAvailable
  const r2 = await pb.checkForOfflineUpdate({ force: false, fetchFn: mockFetchNewer, nowMs: t0 + 2 * 86400000, localCfg });
  assert.equal(r2.skipped, true);
  assert.equal(r2.updateAvailable, true);
  assert.equal(fetches, 1, "Interval check before expiry must not re-fetch");

  // After 3-day interval, auto check runs again
  const r3 = await pb.checkForOfflineUpdate({ force: false, fetchFn: mockFetchNewer, nowMs: t0 + 3 * 86400000 + 1000, localCfg });
  assert.equal(r3.skipped, undefined);
  assert.equal(fetches, 2, "Interval check after expiry must fetch");

  // 5. Regression: checkForOfflineUpdate() without localCfg must read build metadata & versionUrl from window.__SG_CONFIG__ via getCfg()
  const prevWindow = globalThis.window;
  const customVersionUrl = "https://example.invalid/custom/version.json";
  globalThis.window = {
    __SG_CONFIG__: {
      mode: "offline",
      buildTime: verJson.buildTime,
      commit: verJson.commit,
      versionUrl: customVersionUrl,
      downloadUrl: verJson.downloadUrl
    }
  };
  try {
    const requestedUrls = [];
    let remotePayload = { buildTime: verJson.buildTime, commit: verJson.commit, downloadUrl: verJson.downloadUrl };
    const fetchFn = async (url) => {
      requestedUrls.push(String(url));
      return { ok: true, json: async () => remotePayload };
    };

    const sameRes = await pb.checkForOfflineUpdate({ force: true, fetchFn });
    assert.equal(sameRes.ok, true);
    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0].startsWith(`${customVersionUrl}?t=`), `Expected fetch URL to use custom versionUrl, got ${requestedUrls[0]}`);
    assert.equal(sameRes.updateAvailable, false, "Matching window.__SG_CONFIG__ buildTime and commit must not flag an update");
    assert.equal(sameRes.localBuildTime, verJson.buildTime);
    assert.equal(sameRes.localCommit, verJson.commit);

    const newerBuildTime = new Date(Date.parse(verJson.buildTime) + 86400000).toISOString();
    const newerCommit = verJson.commit === "fffffff" ? "eeeeeee" : "fffffff";
    remotePayload = { buildTime: newerBuildTime, commit: newerCommit, downloadUrl: verJson.downloadUrl };
    const newerRes = await pb.checkForOfflineUpdate({ force: true, fetchFn });
    assert.equal(newerRes.ok, true);
    assert.equal(requestedUrls.length, 2);
    assert.ok(requestedUrls[1].startsWith(`${customVersionUrl}?t=`), `Expected fetch URL to use custom versionUrl, got ${requestedUrls[1]}`);
    assert.equal(newerRes.updateAvailable, true, "Newer remote buildTime with different commit must flag an update");
    assert.equal(newerRes.localBuildTime, verJson.buildTime);
    assert.equal(newerRes.localCommit, verJson.commit);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }

  pb.__clearStandaloneStorage();
});

await test("9. Kindroid-Only Trimming: Comment/Indent Strip, Entrypoint Headers, Template Safety & CI Workflow", async () => {
  const kDir = path.join(ROOT, "dist", "kindroid");
  const kMain = fs.readFileSync(path.join(kDir, "backend", "main.js"), "utf8");
  const kApp = fs.readFileSync(path.join(kDir, "screen", "app.js"), "utf8");
  const kIdx = fs.readFileSync(path.join(kDir, "screen", "index.html"), "utf8");
  const kStars = fs.readFileSync(path.join(kDir, "screen", "data_stars.js"), "utf8");
  const devStars = fs.readFileSync(path.join(ROOT, "screen", "data_stars.js"), "utf8");

  assert.ok(kMain.startsWith("#!/usr/bin/env node\n// Full documented source code: https://github.com/tbpaolini/stargazer\n"), "dist/kindroid/backend/main.js must preserve shebang + repo header");
  assert.ok(kApp.startsWith("// Full documented source code: https://github.com/tbpaolini/stargazer\n"), "dist/kindroid/screen/app.js must start with repo header");
  assert.ok(kIdx.startsWith("<!doctype html>\n<!-- Full documented source code: https://github.com/tbpaolini/stargazer -->"), "dist/kindroid/screen/index.html must keep <!doctype html> first followed by repo header");
  assert.equal(kApp.includes("/**"), false, "dist/kindroid/screen/app.js must strip JSDoc comments");
  assert.equal(kStars.split("\n").length >= devStars.split("\n").length - 5, true, "dist/kindroid/screen/data_stars.js must preserve multi-line STARS_CORE_TSV template literal");
  assert.ok(kApp.length < fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8").length - 5000, "Trimmed screen/app.js must be meaningfully smaller than dev");

  const wf = fs.readFileSync(path.join(ROOT, ".github", "workflows", "sync-kindroid.yml"), "utf8");
  assert.ok(wf.includes('branches: ["dev"]') && wf.includes("Tiago Becerra Paolini") && wf.includes("secrets.KIN_TOKEN") && wf.includes("kin.mjs send ."), "sync-kindroid.yml must auto-sync and deploy on push to dev");
});

await test("10. Hardening: IndexedDB Cleanup, Pack Timeout & Trimmed Kindroid Module Import Smoke", async () => {
  const pbSrc = fs.readFileSync(path.join(ROOT, "standalone", "platform_bridge.js"), "utf8");
  assert.ok(pbSrc.includes("fetchWithTimeout(`${cfg.packsBaseUrl}/${spec.gzName}`, 25000)"), "loadStandalonePacks must use fetchWithTimeout");
  assert.ok(pbSrc.includes("finally { try { db?.close(); } catch {} }"), "loadStandalonePacks must close IndexedDB in finally");

  // Import key trimmed dist/kindroid/ modules at runtime to verify comment/indent stripping never breaks ESM syntax
  for (const rel of ["screen/astro.js", "screen/vis_chart.js", "screen/events_engine.js", "screen/i18n.js", "screen/pack_config.js", "backend/ai_guard.js"]) {
    const mod = await import(pathToFileURL(path.join(ROOT, "dist", "kindroid", rel)).href);
    assert.ok(mod && Object.keys(mod).length > 0, `Trimmed dist/kindroid/${rel} must import cleanly`);
  }
});

await test("11. Web-Only Social/SEO Metadata, Crawlability, SW Exclusion & Target Isolation", async () => {
  const { PACK_CONFIG } = await import("../screen/pack_config.js");
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const webDir = path.join(ROOT, "dist", "web");
  const offDir = path.join(ROOT, "dist", "offline");
  const kinDir = path.join(ROOT, "dist", "kindroid");

  // 1. Web preview images, robots.txt, sitemap.xml, and .nojekyll must exist
  for (const name of ["og-preview.jpg", "og-preview-square.jpg"]) {
    const fp = path.join(webDir, name);
    assert.ok(fs.existsSync(fp), `dist/web/${name} must exist`);
    const buf = fs.readFileSync(fp);
    assert.ok(buf.byteLength > 1000 && buf[0] === 0xff && buf[1] === 0xd8, `dist/web/${name} must be a valid JPEG`);
  }
  assert.ok(fs.existsSync(path.join(webDir, ".nojekyll")), "dist/web/.nojekyll must be preserved");
  const robotsTxt = fs.readFileSync(path.join(webDir, "robots.txt"), "utf8");
  assert.ok(
    robotsTxt.includes("User-agent: *") &&
    robotsTxt.includes("Allow: /") &&
    robotsTxt.includes("Sitemap: https://tbpaolini.github.io/stargazer/sitemap.xml"),
    "dist/web/robots.txt must allow crawling and link sitemap.xml"
  );
  const sitemapXml = fs.readFileSync(path.join(webDir, "sitemap.xml"), "utf8");
  assert.ok(
    sitemapXml.includes("<loc>https://tbpaolini.github.io/stargazer/</loc>") &&
    /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(sitemapXml),
    "dist/web/sitemap.xml must include canonical URL and YYYY-MM-DD lastmod"
  );

  // 2. dist/web/index.html SEO, OG, Twitter Cards, JSON-LD, and <noscript>
  const webHtml = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
  const wideUrl = "https://tbpaolini.github.io/stargazer/og-preview.jpg";
  const squareUrl = "https://tbpaolini.github.io/stargazer/og-preview-square.jpg";
  for (const marker of [
    '<meta name="description"',
    '<link rel="canonical" href="https://tbpaolini.github.io/stargazer/"',
    '<meta name="application-name" content="Stargazer"',
    '<meta name="robots" content="index, follow"',
    '<link rel="author" href="https://github.com/tbpaolini"',
    '<link rel="license" href="https://github.com/tbpaolini/stargazer/blob/dev/LICENSE"',
    '<meta property="og:type" content="website"',
    '<meta property="og:site_name" content="Stargazer"',
    '<meta property="og:url" content="https://tbpaolini.github.io/stargazer/"',
    '<meta property="og:title"',
    '<meta property="og:description"',
    '<meta property="og:locale" content="en_US"',
    '<meta name="twitter:card" content="summary_large_image"',
    '<meta name="twitter:title"',
    '<meta name="twitter:description"',
    `<meta name="twitter:image" content="${wideUrl}"`,
    '<meta name="twitter:image:alt"'
  ]) {
    assert.ok(webHtml.includes(marker), `dist/web/index.html missing ${marker}`);
  }
  const wideIdx = webHtml.indexOf(`<meta property="og:image" content="${wideUrl}"`);
  const squareIdx = webHtml.indexOf(`<meta property="og:image" content="${squareUrl}"`);
  assert.ok(wideIdx !== -1 && squareIdx !== -1 && wideIdx < squareIdx, "og:image must list og-preview.jpg before og-preview-square.jpg");
  for (const loc of ["pt_BR", "es_ES", "fr_FR", "de_DE", "it_IT", "ru_RU", "zh_CN", "ja_JP", "ko_KR", "id_ID", "hi_IN", "ar_AR"]) {
    assert.ok(webHtml.includes(`<meta property="og:locale:alternate" content="${loc}"`), `dist/web/index.html missing og:locale:alternate ${loc}`);
  }

  const ldMatch = webHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ldMatch, "dist/web/index.html must contain application/ld+json script");
  const ld = JSON.parse(ldMatch[1]);
  assert.equal(ld["@context"], "https://schema.org");
  assert.equal(ld["@type"], "WebApplication");
  assert.equal(ld.softwareVersion, pkg.version);
  assert.equal(ld.isAccessibleForFree, true);
  assert.equal(ld.offers?.price, "0");
  assert.equal(ld.author?.name, "Tiago Becerra Paolini");
  assert.equal(ld.author?.url, "https://github.com/tbpaolini");
  assert.deepEqual(ld.inLanguage, ["en", ...Object.keys(PACK_CONFIG.languages || {})]);
  assert.deepEqual(ld.image, [wideUrl, squareUrl]);
  assert.equal(ld.screenshot, wideUrl);
  assert.ok(Array.isArray(ld.featureList) && ld.featureList.length >= 6);

  const noscriptMatch = webHtml.match(/<noscript>([\s\S]*?)<\/noscript>/);
  assert.ok(noscriptMatch, "dist/web/index.html must include a <noscript> fallback");
  assert.ok(
    noscriptMatch[1].includes("https://github.com/tbpaolini/stargazer") &&
    noscriptMatch[1].includes("https://github.com/tbpaolini/stargazer/blob/offline/stargazer.html"),
    "<noscript> must link to the GitHub repo and single-file offline edition"
  );

  // 3. Service Worker must exclude preview images and crawl files from APP_SHELL and bypass them in fetch
  const swSrc = fs.readFileSync(path.join(webDir, "sw.js"), "utf8");
  const shellMatch = swSrc.match(/const APP_SHELL = (\[[\s\S]*?\]);/);
  assert.ok(shellMatch, "dist/web/sw.js must define APP_SHELL array");
  const appShell = JSON.parse(shellMatch[1]);
  for (const excluded of ["og-preview.jpg", "og-preview-square.jpg", "robots.txt", "sitemap.xml"]) {
    assert.equal(appShell.some((entry) => entry.includes(excluded)), false, `APP_SHELL must exclude ${excluded}`);
  }
  assert.ok(swSrc.includes("og-preview(-square)?\\.jpg|robots\\.txt|sitemap\\.xml"), "dist/web/sw.js must bypass SEO and social preview assets on fetch");

  // 4. PWA manifest enrichment
  const manifest = JSON.parse(fs.readFileSync(path.join(webDir, "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.id, "./");
  assert.equal(manifest.lang, "en");
  assert.ok(Array.isArray(manifest.categories) && manifest.categories.includes("education"));
  assert.ok(
    Array.isArray(manifest.screenshots) &&
    manifest.screenshots.some((s) => s.src === "./og-preview.jpg" && s.sizes === "1200x630" && s.type === "image/jpeg" && s.form_factor === "wide"),
    "manifest.webmanifest must include wide screenshot referencing ./og-preview.jpg"
  );

  // 5. Strict isolation: offline & kindroid targets must contain none of the web-only SEO/OG metadata or assets
  const offHtml = fs.readFileSync(path.join(offDir, "stargazer.html"), "utf8");
  const kinHtml = fs.readFileSync(path.join(kinDir, "screen", "index.html"), "utf8");
  for (const [label, html] of [["dist/offline/stargazer.html", offHtml], ["dist/kindroid/screen/index.html", kinHtml]]) {
    for (const forbidden of ["og:image", "twitter:card", "application/ld+json", "<noscript>"]) {
      assert.equal(html.includes(forbidden), false, `${label} must NOT include ${forbidden}`);
    }
  }
  for (const [label, dir] of [["dist/offline", offDir], ["dist/kindroid", kinDir]]) {
    for (const forbiddenFile of ["og-preview.jpg", "og-preview-square.jpg", "robots.txt", "sitemap.xml"]) {
      assert.equal(fs.existsSync(path.join(dir, forbiddenFile)), false, `${label} must NOT contain ${forbiddenFile}`);
    }
  }
});

await test("12. Standalone Builds Include Precessed Grid, Ecliptic-of-Date & Year 0000–0099 Fixes", async () => {
  const { parseDatetimeInputInTz, toDatetimeInputInTz } = await import("../dist/web/events_engine.js");
  const d01 = parseDatetimeInputInTz("0001-01-01T00:00", 0);
  assert.ok(d01 instanceof Date && d01.getUTCFullYear() === 1, "dist/web/events_engine.js must parse 0001 without shifting to 1901");
  assert.equal(toDatetimeInputInTz(d01, 0), "0001-01-01T00:00", "dist/web/events_engine.js must round-trip 0001-01-01T00:00");
  assert.equal(toDatetimeInputInTz(parseDatetimeInputInTz("0050-06-15T12:30", -180), -180), "0050-06-15T12:30");

  const webRendererSrc = fs.readFileSync(path.join(ROOT, "dist", "web", "renderer.js"), "utf8");
  const offHtmlSrc = fs.readFileSync(path.join(ROOT, "dist", "offline", "stargazer.html"), "utf8");
  for (const [label, src] of [["dist/web/renderer.js", webRendererSrc], ["dist/offline/stargazer.html", offHtmlSrc]]) {
    assert.ok(src.includes("_eqOfDateToEnu"), `${label} must allocate _eqOfDateToEnu`);
    assert.ok(src.includes("this._drawEqGrid(ctx, eqOfDateToEnu"), `${label} must draw Equatorial Grid with eqOfDateToEnu`);
    assert.ok(src.includes("this._drawGreatCircle(ctx, eqOfDateToEnu, camBasis, scale, (t) => eclipticToEquatorial(t * 360, 0, T)"), `${label} must draw Ecliptic-of-Date with eqOfDateToEnu and T`);
    assert.ok(src.includes("this._drawGreatCircle(ctx, eqToEnu, camBasis, scale, (t) => galacticToEquatorial(t * 360, 0)"), `${label} must keep Galactic great circle on J2000 eqToEnu`);
  }
  assert.ok(offHtmlSrc.includes("utcMsFromParts"), "dist/offline/stargazer.html must include utcMsFromParts");
});

if (!process.exitCode) {
  console.log(`\nALL ${passed} STANDALONE TESTS PASSED!`);
}
