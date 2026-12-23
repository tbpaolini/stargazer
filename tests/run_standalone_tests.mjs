#!/usr/bin/env node
/**
 * Automated verification suite for Stargazer standalone builds (GH Pages PWA & offline single-file HTML).
 * Kept separate from tests/run_tests.mjs so Kindroid's original test suite stays intact.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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
  const { findUpcomingWindows, buildWindowIcs } = await import("../standalone/planner_engine.js");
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

  // kindroid target must stay pure and under the original 1,275,000 char soft budget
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
  assert.ok(kinChars <= 1275000, `dist/kindroid exceeds 1,275,000 char budget: ${kinChars}`);

  // web (GH Pages PWA) target
  const webDir = path.join(ROOT, "dist", "web");
  for (const rel of [
    ".nojekyll", "index.html", "styles.css", "standalone.css", "manifest.webmanifest", "sw.js",
    "platform_bridge.js", "visibility_engine.js", "visibility_planner_ui.js", "planner_engine.js", "debug_stub.js",
    "data/events.json", "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png",
    "packs/amateur_stars.tsv.gz", "packs/amateur_dso.tsv.gz", "packs/cities.tsv.gz", "packs/trivia.tsv.gz"
  ]) {
    assert.ok(fs.existsSync(path.join(webDir, rel)), `dist/web missing ${rel}`);
  }
  const webFiles = fs.readdirSync(webDir);
  assert.equal(webFiles.some((f) => f.startsWith("kin_")), false, `dist/web must contain zero kin_* filenames, found: ${webFiles.filter((f) => f.startsWith("kin_"))}`);
  const webHtml = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
  for (const forbidden of ["Ask Kin", "Kin Companion", "kin-highlight-bar", "cfg-kin-card", "pack-delete-confirm"]) {
    assert.equal(webHtml.includes(forbidden), false, `dist/web/index.html must not contain "${forbidden}"`);
  }
  assert.ok(webHtml.includes('<link rel="icon"'), "Web index.html must include a favicon link");
  assert.ok(webHtml.includes("✦") && webHtml.includes("Planner") && webHtml.includes("Find Windows") && webHtml.includes("Included Astronomy Catalogs") && webHtml.includes("Backup &amp; Restore Data"));

  const webCss = fs.readFileSync(path.join(webDir, "standalone.css"), "utf8");
  assert.ok(
    webCss.includes("#94a3b8") && webCss.includes("#0f172a") && webCss.includes(".mini-btn.kin-mini") && webCss.includes(".time-bar"),
    "Standalone CSS must define Moonlight Silver .kin-btn, .mini-btn.kin-mini, and desktop .time-bar offset"
  );

  // offline single-file target
  const offDir = path.join(ROOT, "dist", "offline");
  const offFiles = fs.readdirSync(offDir).sort();
  assert.deepEqual(offFiles, ["LICENSE", "README.md", "stargazer.html"], "dist/offline must contain only stargazer.html, README.md, LICENSE");
  const offHtml = fs.readFileSync(path.join(offDir, "stargazer.html"), "utf8");
  const offBytes = Buffer.byteLength(offHtml);
  assert.ok(offBytes > 3 * 1024 * 1024 && offBytes < 6 * 1024 * 1024, `Expected stargazer.html between 3-6 MB, got ${(offBytes / 1024 / 1024).toFixed(2)} MB`);
  assert.equal(/<script[^>]+src=/.test(offHtml), false, "stargazer.html must have zero external script src attributes");
  assert.equal(/<link[^>]+rel="stylesheet"/.test(offHtml), false, "stargazer.html must inline all stylesheets");
  assert.ok(offHtml.includes('<link rel="icon"'), "Offline stargazer.html must include an inline SVG favicon link");
  assert.ok(offHtml.includes("__SG_EMBEDDED_PACKS__") && offHtml.includes("__SG_EMBEDDED_EVENTS__") && offHtml.includes('"mode":"offline"'));
  const offMarkup = offHtml.replace(/<script[\s\S]*?<\/script>/g, "");
  for (const forbidden of ["Ask Kin", "Kin Companion", "kin-highlight-bar", "cfg-kin-card", "pack-delete-confirm"]) {
    assert.equal(offMarkup.includes(forbidden), false, `stargazer.html markup must not contain "${forbidden}"`);
  }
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

  const platformBridge = await import("../standalone/platform_bridge.js");
  platformBridge.__clearStandaloneStorage();
  const rejected = await platformBridge.importBackupPayload({ app: "other_app" });
  assert.equal(rejected.ok, false, "Backup import must reject foreign app payload");
  const imported = await platformBridge.importBackupPayload({
    app: "stargazer",
    schema: 1,
    settings: { bortle: 2, eventsAutoRefresh: false },
    observingLog: { favorites: [{ name: "Sirius" }], observed: [], pinned: [] },
    watchlists: { version: 1, items: [{ id: "wl_1", title: "Orion Night" }] }
  });
  assert.equal(imported.ok, true);
  assert.equal(imported.settings.bortle, 2);
  assert.equal(imported.log.favorites.length, 1);
  const exported = await platformBridge.exportBackupPayload();
  assert.equal(exported.app, "stargazer");
  assert.equal(exported.settings.eventsAutoRefresh, false);
  assert.equal(exported.watchlists.items[0].title, "Orion Night");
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
    for (const marker of ["jumpToSkyWindow", "jumpedTimeText", "Stargazer render frame error:", "c.s !== c.n"]) {
      assert.ok(src.includes(marker), `${label} must include patched marker "${marker}"`);
    }
  }

  // Planner custom city autocomplete must pass (cities, term, { limit }) and read .results
  const plannerSrc = fs.readFileSync(path.join(ROOT, "standalone", "visibility_planner_ui.js"), "utf8");
  assert.ok(plannerSrc.includes("searchCitiesWithFuzzy(host.getCatalogs()?.cities || [], term, { limit: 8 })"), "Planner custom city search must use (cities, term, opts) signature");

  // Kindroid build keeps original orange .kin-btn
  const kinCss = fs.readFileSync(path.join(ROOT, "dist", "kindroid", "screen", "styles.css"), "utf8");
  assert.ok(kinCss.includes("#ea580c"), "Kindroid styles.css must keep original orange .kin-btn");
});

if (!process.exitCode) {
  console.log(`\nALL ${passed} STANDALONE TESTS PASSED!`);
}
