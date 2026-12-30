#!/usr/bin/env node
/**
 * Automated Offline Unit & E2E Test Suite for Stargazer (`dev` branch only).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const MOCK_LOG = path.join(ROOT, "tmp", "test_kin_mock.jsonl");
const MOCK_FILES = `${MOCK_LOG}.files`;

fs.rmSync(MOCK_LOG, { force: true });
fs.rmSync(MOCK_FILES, { recursive: true, force: true });
process.env.KIN_MOCK = MOCK_LOG;

const astro = await import("../screen/astro.js");
const { PACK_CONFIG } = await import("../screen/pack_config.js");
const { CITIES_CORE } = await import("../screen/data_cities.js");
const { searchCitiesWithFuzzy, searchObjectsWithFuzzy, getObjectAliases, damerauLevenshtein, expandBayerFlamsteed } = await import("../screen/search_utils.js");
const {
  computeAnnualVisibilityGrid,
  inspectChartPoint,
  buildVisibilityChartCsv,
  buildVisibilityChartJson
} = await import("../screen/vis_chart.js");
const {
  isReliableIanaTz,
  resolveIanaOffsetMinutes,
  resolveTzInfo,
  resolveTzOffsetMinutes,
  parseCustomTzString,
  toDatetimeInputInTz,
  parseDatetimeInputInTz,
  buildUnifiedEvents,
  resolveEventPosition,
  evaluateEventVisibility,
  evaluateEventForLocation,
  findBestViewingLocationAndTime,
  searchEvents
} = await import("../screen/events_engine.js");
const { loadAllCatalogs, parseCitiesTsv, searchCelestialObjects, resolveLocation } = await import("../backend/catalog_loader.js");
const {
  verifyAndUnpackGz,
  verifyAndUnpackTarGz,
  verifyLocalFile,
  sha256Hex,
  writePackFile,
  readPackFile,
  removePackFile,
  validateManifestSchema,
  validateCustomBaseUrl,
  extractUstarTar,
  resolveActivePackSource,
  ensurePackFiles,
  CUSTOM_MANIFEST_PATH
} = await import("../backend/pack_manager.js");
const { runOrchestrator, classifyJobPriority, pruneStaleJobFiles } = await import("../backend/orchestrator.js");
const { TaskScheduler } = await import("../backend/scheduler.js");
const { filesGet, filesGetJson, filesGetSafe, filesGetJsonSafe, enqueueWrite, filesPut, filesLsWithSizes, parseFilesLsEntries, parseFilesLsLines, kinKins, parseKinKinsJson, kinAsk, kinTell } = await import("../backend/kin_cli.js");
const { getWeather, getWeatherForDate, fetchHistoricalWeather, selectWeatherFromPayload } = await import("../backend/weather.js");
const { ensureFreshEvents, parseMpcCometElements, fetchDynamicEvents, EVENTS_CACHE_PATH, EVENTS_SCHEMA_VERSION } = await import("../backend/events_updater.js");
const { resolveActionDateTime, parseTimezoneOffsetMinutes, handleSkyReport, handleSkyEvents, handleFindVisibilityWindows, handleLookupObject, handleManageReminders, handleObservingLog, handleAppChatHistory } = await import("../backend/actions.js");
const { layoutSkyLabels, SkyRenderer, buildEqToEnuMatrix } = await import("../screen/renderer.js");
const { buildStructuredAskPrompt, parseKinJsonReply, executeBackendSearch, runKinChatTurn, sanitizeKinAction } = await import("../backend/kin_companion.js");
const { isInSkyRegion, computeNextReminderWindow, getEarliestNextWakeIso, processDueReminders, loadReminders, saveReminders, resolveReminderLocation, formatNoWindowStatus, pruneExpiredReminders, isReminderExpired, MAX_REMINDERS, EXPIRED_RETENTION_MS } = await import("../backend/reminders.js");
const { checkReminderFeasibility, normalizeReminderTargets } = await import("../screen/reminder_feasibility.js");
const { deterministicSummaryKey, loadChatIndex, saveChatDoc, loadChatDoc, loadSummarySlots, saveKinSettings, loadKinSettings, deleteChatsBackend, pruneChatStorage, DEFAULT_KIN_SETTINGS } = await import("../backend/chat_store.js");
const { summarizeChatIncremental, splitUnsummarizedBatches, sweepIdleChatsForSummary, getEarliestSummaryWakeIso } = await import("../backend/chat_summarizer.js");
const { formatChatsAsTxt, formatChatsAsJson } = await import("../screen/kin_chat_store.js");

const DIST_PACK_DIR = fs.existsSync(path.join(ROOT, "dist_pack"))
  ? path.join(ROOT, "dist_pack")
  : path.resolve(ROOT, "..", "stargazer_dist_pack");

function makeLocalDistFetch(requestedUrls = []) {
  return async (url) => {
    requestedUrls.push(url);
    const filename = url.split("/").pop();
    const localPath = path.join(DIST_PACK_DIR, filename);
    if (!fs.existsSync(localPath)) {
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    const buf = fs.readFileSync(localPath);
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    };
  };
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

await test("1. Astronomy Engine: Julian Date, GMST, Equatorial<->Horizontal roundtrip", () => {
  const j2000 = new Date("2000-01-01T12:00:00Z");
  assert.ok(Math.abs(astro.julianDate(j2000) - 2451545.0) < 1e-6);
  const g = astro.gmst(2451545.0);
  assert.ok(Math.abs(g - 18.69737) < 0.002);

  const date = new Date("2026-12-08T05:00:00Z");
  const h = astro.equatorialToHorizontal(6.7525, -16.716, 35.2, -111.65, date, false);
  const eq = astro.horizontalToEquatorial(h.alt, h.az, 35.2, -111.65, date, { applyRefraction: false });
  assert.ok(Math.abs(eq.ra - 6.7525) < 0.005);
  assert.ok(Math.abs(eq.dec - -16.716) < 0.05);
  // With atmospheric refraction enabled on both sides (Sæmundsson + Bennett inverse)
  const hRef = astro.equatorialToHorizontal(6.7525, -16.716, 35.2, -111.65, date, true);
  const eqRef = astro.horizontalToEquatorial(hRef.alt, hRef.az, 35.2, -111.65, date);
  assert.ok(Math.abs(eqRef.ra - 6.7525) < 0.001);
  assert.ok(Math.abs(eqRef.dec - -16.716) < 0.01);
});

await test("2. Astronomy Engine: Sun, Moon phase, Planets, Rise/Set, B-V, Bortle NELM", () => {
  const equinox = new Date("2026-03-20T14:46:00Z");
  assert.ok(Math.abs(astro.sunPosition(equinox).dec) < 0.4);
  assert.ok(astro.moonPosition(new Date("2026-12-09T00:52:00Z")).illumination < 0.06);
  assert.ok(astro.moonPosition(new Date("2026-12-24T01:28:00Z")).illumination > 0.94);

  const planets = astro.planetPositions(new Date("2026-12-08T05:00:00Z"));
  assert.equal(planets.length, 8);

  const sTimes = astro.sunTimes(new Date("2026-06-21T12:00:00Z"), 40.71, -74.01);
  assert.ok(sTimes.sunrise instanceof Date && sTimes.sunset instanceof Date);
  assert.ok(astro.bvToKelvin(0.0) > 9000 && astro.bvToKelvin(1.5) < 4000);
  assert.equal(astro.bvToRgb(1.5).label, "Orange-Red");

  const dark = astro.effectiveLimitingMag({ bortle: 1, sunAlt: -30, moonAlt: -20, equipmentMode: "amateur" });
  const cityDay = astro.effectiveLimitingMag({ bortle: 9, sunAlt: 30, moonAlt: -20, equipmentMode: "naked_eye" });
  assert.ok(dark.nelm > 10 && cityDay.nelm < -2);
});

await test("3. Static ES Core Catalogs, Manifest Sync, SIMBAD Mirror, UI Features & < 600k Repo Budget", async () => {
  const cats = await loadAllCatalogs({ includeAmateur: false, includeCities: false, autoDownload: false });
  assert.ok(cats.stars.length >= 1600, `Expected >=1600 bright naked-eye + vertex stars, got ${cats.stars.length}`);
  assert.ok(cats.stars.some((s) => s.name === "Sirius"), "Core catalog must include Sirius");
  assert.ok(cats.stars.some((s) => s.name === "Betelgeuse"), "Core catalog must include Betelgeuse");
  assert.ok(cats.stars.some((s) => s.name === "Polaris"), "Core catalog must include Polaris");
  assert.ok(cats.dsos.length >= 150);
  assert.equal(cats.constellations.length, 88);
  assert.equal(fs.existsSync(path.join(ROOT, "screen", "data_milky_way.js")), false, "data_milky_way.js must be removed");
  assert.ok(cats.cities.length >= 20);

  // Verify UI structure & SIMBAD mirror URL
  assert.equal(fs.existsSync(path.join(ROOT, "screen", "sensors.js")), false);
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  assert.equal(html.includes("btn-gps"), false);
  assert.equal(html.includes("btn-compass"), false);
  assert.ok(html.includes("btn-home"));
  assert.ok(html.includes("config-panel"));
  assert.ok(html.includes("tab-cfg-settings") && html.includes("tab-cfg-location"));
  assert.ok(html.includes("btn-clear-default-loc"));
  assert.ok(html.includes("zoom-rail") && html.includes("nav-telemetry"));
  assert.ok(html.includes("btn-info-pin") && html.includes("btn-info-follow"));
  assert.ok(html.includes("btn-vis-csv") && html.includes("btn-vis-json"));
  assert.ok(html.includes("btn-env-toggle"));
  assert.ok(html.includes("tog-search-hidden"));
  assert.ok(html.includes("vis-chart-details"));
  assert.ok(html.includes("optics-mode-select"));
  assert.ok(html.includes('max="14"'));

  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes("https://simbad.cfa.harvard.edu/simbad/sim-id"));
  assert.equal(appSrc.includes("simbad.cds.unistra.fr"), false, "Should replace downed SIMBAD host with mirror");

  // Verify bundled screen/pack_config.js matches dist_pack/pack_manifest.json identically (and duplicate screen/pack_manifest.json is absent)
  assert.equal(fs.existsSync(path.join(ROOT, "screen", "pack_manifest.json")), false, "Duplicate screen/pack_manifest.json must be removed");
  const distManifest = JSON.parse(fs.readFileSync(path.join(DIST_PACK_DIR, "pack_manifest.json"), "utf8"));
  assert.equal(PACK_CONFIG.version, distManifest.version);
  assert.deepEqual(PACK_CONFIG.bundle, distManifest.bundle);
  for (const key of ["amateur_stars", "amateur_dso", "cities", "trivia"]) {
    assert.deepEqual(PACK_CONFIG.files[key], distManifest.files[key]);
  }
  assert.deepEqual(PACK_CONFIG.languages, distManifest.languages);

  let totalChars = 0;
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if ([".git", ".agents", "node_modules", "tmp", "dist_pack", "dist", "standalone", ".github", "tests", "scripts", "README.md", "LICENSE", "AGENTS.md", "DESIGN.md"].includes(ent.name)) continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(js|mjs|json|html|css|tsv|md)$/i.test(ent.name)) {
        totalChars += fs.readFileSync(p, "utf8").length;
      }
    }
  }
  walk(ROOT);
  console.log(`      Deployed master repo text size: ${totalChars.toLocaleString()} chars (soft target <= 1,450,000 trimmed)`);
  assert.ok(totalChars <= 1550000, `Untrimmed dev text ${totalChars} exceeds 1,550,000 char ceiling (trimmed dist/kindroid/ stays <= 1,450,000)`);
});

await test("4. 4-Point .tsv.gz & .tar.gz Bundle Verification (Valid + Tamper/Bomb Rejection)", () => {
  const sampleTsv = "id\tm\tname\ttype\tra\tdec\tmag\tsize\tcon\nNGC 7000\t\tNorth America Nebula\tEmission Nebula\t20.98\t44.33\t4.0\t120\tCyg\n";
  const rawBuf = Buffer.from(sampleTsv, "utf8");
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  const spec = { gzName: "t.tsv.gz", gzBytes: gzBuf.byteLength, gzSha256: sha256Hex(gzBuf), rawBytes: rawBuf.byteLength, rawSha256: sha256Hex(rawBuf) };
  assert.equal(verifyAndUnpackGz(gzBuf, spec), sampleTsv);
  assert.throws(() => verifyAndUnpackGz(Buffer.concat([gzBuf, Buffer.from([0])]), spec), /Compressed size mismatch/);

  for (const specItem of Object.values(PACK_CONFIG.files)) {
    const p = path.join(DIST_PACK_DIR, specItem.gzName);
    const unpacked = verifyAndUnpackGz(fs.readFileSync(p), specItem);
    assert.equal(verifyLocalFile(unpacked, specItem), true);
  }

  const bundleBuf = fs.readFileSync(path.join(DIST_PACK_DIR, PACK_CONFIG.bundle.gzName));
  const extracted = verifyAndUnpackTarGz(bundleBuf, PACK_CONFIG.bundle, PACK_CONFIG.files);
  assert.ok(extracted.amateur_stars.length > 1000000 && extracted.amateur_dso.length > 50000 && extracted.cities.length > 500000);
});

await test("5. kin files ls `<bytes>\\t<path>` Parsing & TaskScheduler Priority System", async () => {
  const realKinLs = "98\tjobs/req_1.json\n133\tpresence/orchestrator.json\n";
  assert.deepEqual(parseFilesLsLines(realKinLs), ["jobs/req_1.json", "presence/orchestrator.json"]);
  assert.equal(classifyJobPriority("ping").lane, "control");
  assert.ok(classifyJobPriority("refresh_weather").basePriority > classifyJobPriority("refresh_events").basePriority);
  assert.ok(classifyJobPriority("refresh_events").basePriority > classifyJobPriority("download_pack_bundle").basePriority);
});

await test("6. Orchestrator Bundle Auto-Download, Targeted Repair & Daily Cron Housekeeping", async () => {
  const urls = [];
  const jobId = "boot_bundle_1";
  await filesPut(`jobs/req_${Date.now()}_${jobId}.json`, { jobId, type: "download_pack_bundle", payload: {}, createdAtMs: Date.now() });
  const out = await runOrchestrator({ trigger: "action", action: "process_queue" }, { idleGraceMs: 200, pollIntervalMs: 60, fetchFn: makeLocalDistFetch(urls), skipKinEnd: true });
  assert.equal(out.processedCount, 1);
  assert.equal(urls.length, 1);
  assert.ok(urls[0].endsWith("/stargazer_pack.tar.gz"));

  // Simulate cron trigger when cities.tsv is corrupted & events cache is empty
  await filesPut(PACK_CONFIG.files.cities.targetPath, "corrupted_cities");
  const cronUrls = [];
  const cronFetch = async (url) => {
    cronUrls.push(url);
    if (url.includes("aa.usno.navy.mil/api/eclipses")) {
      return { ok: true, status: 200, json: async () => ({ eclipses_in_year: [{ year: 2026, month: 8, day: 12, event: "Total Solar Eclipse of 12 August 2026" }] }) };
    }
    if (url.includes("aa.usno.navy.mil/api/seasons")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ year: 2026, month: 12, day: 21, time: "20:50", phenom: "Solstice" }] }) };
    }
    if (url.includes("aa.usno.navy.mil/api/moon/phases")) {
      return { ok: true, status: 200, json: async () => ({ phasedata: [{ year: 2026, month: 12, day: 24, time: "01:28", phase: "Full Moon" }] }) };
    }
    if (url.includes("cobs.si/api/comet_list.api")) {
      return { ok: true, status: 200, json: async () => ({ objects: [{ name: "C/2026 X1", fullname: "C/2026 X1 (Test)", current_mag: "6.4", perihelion_date: "2026-12-18" }] }) };
    }
    if (url.includes("cobs.si/api/elements.api")) {
      return {
        ok: true,
        status: 200,
        text: async () => "CK26X010  2026 12 18.5000  0.520000  0.985000  145.1000   72.4000  118.2000  20261209   6.5  4.0  C/2026 X1 (Test)\n"
      };
    }
    return makeLocalDistFetch([])(url);
  };

  const cronOut = await runOrchestrator({ trigger: "schedule" }, { idleGraceMs: 150, pollIntervalMs: 50, fetchFn: cronFetch, skipKinEnd: true });
  assert.equal(cronOut.cronReport.events, "updated");
  assert.equal(cronOut.cronReport.pack, "repaired:cities");
  const repaired = await filesGet(PACK_CONFIG.files.cities.targetPath);
  assert.equal(verifyLocalFile(repaired, PACK_CONFIG.files.cities), true);
});

await test("7. Global Cities Search (>= 3 chars rule, exact 2-char Bo/BR, accents, state, country & Damerau-Levenshtein fuzzy)", async () => {
  const cats = await loadAllCatalogs({ includeAmateur: false, includeCities: true, autoDownload: false });
  assert.ok(cats.cities.length > 10000);

  // < 3 chars: 0 or 1 char returns empty + hint; 2-char exact works for Bo / BR, noisy 2-char returns empty
  assert.equal(searchCitiesWithFuzzy(cats.cities, "").results.length, 0);
  assert.equal(searchCitiesWithFuzzy(cats.cities, "S").results.length, 0);
  const twoCity = searchCitiesWithFuzzy(cats.cities, "Bo").results;
  assert.ok(twoCity.some((c) => c.n === "Bo" && c.c === "SL"), "Exact 2-letter city 'Bo' must work");
  const twoIso = searchCitiesWithFuzzy(cats.cities, "BR").results;
  assert.ok(twoIso.length >= 5 && twoIso.every((c) => c.c === "BR"), "Exact 2-letter ISO 'BR' must work");
  assert.equal(searchCitiesWithFuzzy(cats.cities, "xz").results.length, 0);

  // >= 3 chars: accents, state, country, fuzzy typo
  const sp = searchCitiesWithFuzzy(cats.cities, "São Paulo").results;
  assert.equal(sp[0].c, "BR");
  const ca = searchCitiesWithFuzzy(cats.cities, "California").results;
  assert.ok(ca.some((c) => c.n.includes("Los Angeles")));
  const fuzzyCity = searchCitiesWithFuzzy(cats.cities, "Sao Puolo").results;
  assert.ok(fuzzyCity.some((c) => c.a === "Sao Paulo" && c.fuzzy === true), "Fuzzy match should recover 'Sao Puolo'");
});

await test("8. Multi-Name, Constellations, Damerau-Levenshtein Fuzzy & Visibility Object Search", async () => {
  const cats = await loadAllCatalogs({ includeAmateur: false, includeCities: false, autoDownload: false });
  const nightDec = new Date("2026-12-20T07:00:00Z"); // Nighttime in Flagstaff; Orion/Sirius high

  // Exact + alias + Bayer + constellation + typo recovery
  assert.equal(damerauLevenshtein("siruis", "sirius", 2), 1);
  assert.equal(searchCelestialObjects("Siruis", cats, nightDec, 3)[0].name, "Sirius");
  assert.equal(searchCelestialObjects("Betleguese", cats, nightDec, 3)[0].name, "Betelgeuse");
  assert.equal(searchCelestialObjects("Dog Star", cats, nightDec, 3)[0].name, "Sirius");
  assert.equal(searchCelestialObjects("North Star", cats, nightDec, 3)[0].name, "Polaris");
  assert.equal(searchCelestialObjects("Alpha Orionis", cats, nightDec, 3)[0].name, "Betelgeuse");
  assert.equal(searchCelestialObjects("Big Dipper", cats, nightDec, 3)[0].name, "Ursa Major");
  assert.equal(searchCelestialObjects("Seven Sisters", cats, nightDec, 3)[0].messier, "M45");

  // Aliases listed for Info Box display
  const sirius = searchCelestialObjects("Sirius", cats, nightDec, 1)[0];
  const siriusAliases = getObjectAliases(sirius);
  assert.ok(siriusAliases.includes("Dog Star") && siriusAliases.some((a) => a.includes("Alpha Canis Majoris")));

  // Visibility filtering & sorting in object search (Polaris is never above Sydney's horizon; Polaris Australis is!)
  const sydneyNight = new Date("2026-12-08T13:00:00Z"); // 2026-12-09 00:00 AEDT (nighttime in Sydney)
  const polHidden = searchObjectsWithFuzzy("Polaris", cats, sydneyNight, {
    lat: -33.87,
    lon: 151.21,
    horizonOn: true,
    showHidden: false
  });
  assert.ok(!polHidden.some((r) => r.obj.name === "Polaris"), "Northern Polaris from Sydney should be hidden when showHidden is false");
  const polShown = searchObjectsWithFuzzy("Polaris", cats, sydneyNight, {
    lat: -33.87,
    lon: 151.21,
    horizonOn: true,
    showHidden: true
  });
  const northPolaris = polShown.find((r) => r.obj.name === "Polaris");
  assert.ok(northPolaris && northPolaris.visible === false, "Northern Polaris should appear with visible=false when showHidden is true");

  const visibleSirius = searchObjectsWithFuzzy("Sirius", cats, nightDec, {
    lat: 35.2,
    lon: -111.65,
    horizonOn: true,
    showHidden: true
  });
  assert.equal(visibleSirius[0].visible, true);
  assert.equal(visibleSirius[0].intense, true);
});

await test("9. Open-Meteo 16-Day Hourly Forecast & Cache", async () => {
  let calls = 0;
  const now = new Date();
  const plus5d = new Date(now.getTime() + 5 * 86400000);
  const plus5dHourIso = plus5d.toISOString().slice(0, 13) + ":00";
  const plus30d = new Date(now.getTime() + 30 * 86400000);

  const mockFetch = async () => {
    calls++;
    return {
      ok: true,
      json: async () => ({
        utc_offset_seconds: -10800,
        current: { cloud_cover: 10, visibility: 24000, relative_humidity_2m: 42, temperature_2m: 14.5, precipitation: 0 },
        hourly: {
          time: [plus5dHourIso],
          cloud_cover: [72],
          visibility: [12000],
          relative_humidity_2m: [80],
          temperature_2m: [18],
          precipitation: [0]
        }
      })
    };
  };
  const wNow = await getWeather(35.2, -111.65, { fetchFn: mockFetch });
  assert.equal(wNow.rating, "Excellent");
  assert.equal(calls, 1);

  const wFuture = await getWeatherForDate(35.2, -111.65, plus5d, { fetchFn: mockFetch });
  assert.equal(wFuture.isForecast, true);
  assert.equal(wFuture.cloudCoverPct, 72);
  assert.equal(calls, 1, "5-day forecast should reuse cached Open-Meteo payload");

  const wTooFar = await getWeatherForDate(35.2, -111.65, plus30d, { fetchFn: mockFetch });
  assert.equal(wTooFar, null, ">16 days in future should return null");
});

await test("10. Kin Actions: Tonight/Tomorrow, Integer Dates, Timezone, Default Location & Hybrid Events", async () => {
  // Unset default location falls back gracefully (settings.location -> Flagstaff fallback)
  await filesPut("state/settings.json", { toggles: { lightPollution: true, daylight: true, weather: false } });
  assert.equal(resolveLocation({ location: "default" }, {}, []).name, "Flagstaff Dark Sky (Default Fallback)");
  assert.equal(
    resolveLocation({ location: "default" }, { location: { name: "Active City", lat: 10, lon: 20, bortle: 6 } }, []).name,
    "Active City"
  );

  const settingsWithDefault = {
    userTzOffsetMin: -180,
    defaultLocation: {
      name: "My Backyard Observatory",
      lat: -23.55,
      lon: -46.63,
      bortle: 5,
      lightSettings: { bortle: 5, lightPollution: true, daylight: true, weather: false }
    },
    toggles: { lightPollution: true, daylight: true, weather: false }
  };
  await filesPut("state/settings.json", settingsWithDefault);
  const defResolved = resolveLocation({ location: "default" }, settingsWithDefault, []);
  assert.equal(defResolved.name, "My Backyard Observatory");

  // Date parsing: tonight / tomorrow / integer fields / datetime precedence / timezone
  const refNow = new Date("2026-12-08T15:00:00Z"); // 12:00 BRT
  const tTonight = resolveActionDateTime({ datetime: "tonight", timezone: "BRT" }, settingsWithDefault, defResolved, refNow);
  assert.equal(tTonight.date.toISOString(), "2026-12-09T00:00:00.000Z"); // Dec 8 21:00 BRT = Dec 9 00:00 UTC

  const tTomorrow = resolveActionDateTime({ datetime: "tomorrow", timezone: "UTC-03:00" }, settingsWithDefault, defResolved, refNow);
  assert.equal(tTomorrow.date.toISOString(), "2026-12-10T00:00:00.000Z");

  const tInt = resolveActionDateTime({ year: 2026, month: 12, day: 25, hour: 22, minute: 30, timezone: "BRT" }, settingsWithDefault, defResolved, refNow);
  assert.equal(tInt.date.toISOString(), "2026-12-26T01:30:00.000Z");

  const tPrecedence = resolveActionDateTime(
    { datetime: "2026-07-04T03:00:00Z", year: 2020, month: 1, day: 1, hour: 0, minute: 0 },
    settingsWithDefault,
    defResolved,
    refNow
  );
  assert.equal(tPrecedence.date.toISOString(), "2026-07-04T03:00:00.000Z");

  assert.throws(
    () => resolveActionDateTime({ datetime: "next friday evening" }, settingsWithDefault, defResolved, refNow),
    /integer fields: year, month, day, hour, minute/
  );

  // Hybrid sky_events includes cached USNO eclipses & COBS comets
  const evText = await handleSkyEvents({ days: 45, datetime: "2026-08-01T00:00:00Z", location: "default" });
  assert.ok(evText.includes("Total Solar Eclipse of 12 August 2026"), "Expected USNO solar eclipse in sky_events");
  assert.ok(evText.includes("C/2026 X1"), "Expected COBS bright comet in sky_events");
  assert.ok(evText.includes("Perseids"));

  // lookup_object returns SIMBAD mirror & aliases
  const objText = await handleLookupObject({ query: "Dog Star", location: "default", highlight: true });
  assert.ok(objText.includes("Sirius") && objText.includes("https://simbad.cfa.harvard.edu/simbad/sim-id"));
});

await test("11. No-Redownload Cache Hit, Custom Base URL Remote Manifest & Chunk Splitting (>5 MB Guard)", async () => {
  const zeroUrls = [];
  const jobId = "cache_hit_check";
  await filesPut(`jobs/req_${Date.now()}_${jobId}.json`, { jobId, type: "download_pack_bundle", payload: {}, createdAtMs: Date.now() });
  const orchOut = await runOrchestrator({ trigger: "action", action: "process_queue" }, { idleGraceMs: 150, pollIntervalMs: 50, fetchFn: makeLocalDistFetch(zeroUrls), skipKinEnd: true });
  assert.equal(orchOut.processedCount, 1);
  assert.equal(zeroUrls.length, 0);

  assert.throws(
    () => validateManifestSchema({ version: "1", files: { bad: { name: "a", gzName: "b", targetPath: "../x.tsv", gzBytes: 1, gzSha256: "a".repeat(64), rawBytes: 1, rawSha256: "b".repeat(64) } } }),
    /Unsafe or invalid targetPath/
  );

  // Chunk splitting & reassembly
  const bigText = Array.from({ length: 40 }, (_, i) => `row_${i}\tstar_${i}\tαβγ_${i}\n`).join("");
  const targetPath = "packs/chunk_test.tsv";
  const writeInfo = await writePackFile(targetPath, bigText, { maxChunkBytes: 400 });
  assert.equal(writeInfo.chunked, true);
  assert.equal(await readPackFile(targetPath), bigText);
  await removePackFile(targetPath);
  assert.equal(await filesGetJson(`${targetPath}.chunks.json`), null);
});

await test("12. Annual Visibility Window Chart Computation (With LP vs Without LP + Daylight)", async () => {
  const sirius = { kind: "star", name: "Sirius", ra: 6.7525, dec: -16.716, mag: -1.44 };
  const chart = await computeAnnualVisibilityGrid(sirius, {
    lat: 35.2,
    lon: -111.65,
    bortle: 8,
    equipmentMode: "naked_eye",
    tzOffsetMin: -420,
    year: 2026,
    yieldBetweenChunks: false
  });
  assert.equal(chart.weeks, 52);
  assert.equal(chart.slots, 48);
  assert.equal(chart.data.length, 52 * 48);

  // Week 2 (mid-January): Sirius is high at midnight (slot 24) -> should be visible ('3')
  assert.equal(chart.data[2 * 48 + 24], "3", "Sirius should be visible around midnight in January");
  // Week 25 (late-June): Sirius is near the Sun in daytime -> 0 at midnight
  assert.equal(chart.data[25 * 48 + 24], "0", "Sirius should not be visible at midnight in late June");

  // Faint mag 5.5 star in Bortle 9 city: visible Without LP ('2') but NOT With LP ('3')
  const faintStar = { kind: "star", name: "FaintTest", ra: 6.7525, dec: 15.0, mag: 5.5 };
  const faintChart = await computeAnnualVisibilityGrid(faintStar, {
    lat: 35.2,
    lon: -111.65,
    bortle: 9,
    equipmentMode: "naked_eye",
    tzOffsetMin: -420,
    year: 2026,
    yieldBetweenChunks: false
  });
  assert.ok(faintChart.data.includes("2"), "Faint mag 5.5 star should show dark-sky (No LP) window");
  assert.equal(faintChart.data.includes("3"), false, "Faint mag 5.5 star should not be visible naked-eye under Bortle 9 LP");
});

await test("13. Historical Weather (ERA5 Archive 1940+ & Past-7d Forecast Bridge + Caching)", async () => {
  let archiveCalls = 0;
  let forecastCalls = 0;
  const targetPastIso = "1999-08-11T11:00:00Z";
  const recentPast = new Date(Date.now() - 3 * 86400000);
  const recentHourStr = recentPast.toISOString().slice(0, 13) + ":00";

  const mockHistFetch = async (url) => {
    if (url.includes("archive-api.open-meteo.com")) {
      archiveCalls++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          utc_offset_seconds: 3600,
          hourly: {
            time: ["1999-08-11T10:00", "1999-08-11T11:00", "1999-08-11T12:00"],
            cloud_cover: [25, 18, 30],
            cloud_cover_low: [10, 8, 12],
            cloud_cover_mid: [10, 5, 10],
            cloud_cover_high: [5, 5, 8],
            relative_humidity_2m: [62, 58, 60],
            temperature_2m: [20.5, 22.1, 23.0],
            precipitation: [0, 0, 0]
          }
        })
      };
    }
    forecastCalls++;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        utc_offset_seconds: -10800,
        current: { cloud_cover: 10, visibility: 24000, precipitation: 0 },
        hourly: {
          time: [recentHourStr],
          cloud_cover: [44],
          visibility: [18000],
          precipitation: [0],
          temperature_2m: [19.5],
          relative_humidity_2m: [70]
        }
      })
    };
  };

  // Pre-1940 returns null gracefully
  const tooOld = await getWeatherForDate(48.85, 2.35, new Date("1920-05-01T00:00:00Z"), { fetchFn: mockHistFetch });
  assert.equal(tooOld, null);
  assert.equal(archiveCalls, 0);

  // 1999 historical date fetches ERA5 archive & estimates visibility
  const w1999 = await fetchHistoricalWeather(48.85, 2.35, new Date(targetPastIso), { fetchFn: mockHistFetch });
  assert.equal(w1999.isHistorical, true);
  assert.equal(w1999.cloudCoverPct, 18);
  assert.equal(w1999.visibilityKm, 24);
  assert.equal(archiveCalls, 1);

  // Repeat read hits cache/weather_history.json (zero extra fetches)
  const w1999Cached = await getWeatherForDate(48.85, 2.35, new Date(targetPastIso), { fetchFn: mockHistFetch });
  assert.equal(w1999Cached.fromCache, true);
  assert.equal(archiveCalls, 1);

  // Recent past within 7 days uses forecast+past_days=7 endpoint
  const wRecent = await getWeatherForDate(48.85, 2.35, recentPast, { forceRefresh: true, fetchFn: mockHistFetch });
  assert.equal(wRecent.isHistorical, true);
  assert.equal(wRecent.cloudCoverPct, 44);
  assert.equal(forecastCalls, 1);
});

await test("14. Visibility Chart: Daylight Intensity (Sun/Moon/Venus), LP Distinction, Inspection & CSV/JSON Exports", async () => {
  const sunObj = { kind: "sun", name: "Sun", ra: 0, dec: 0, mag: -26.7 };
  const sunChart = await computeAnnualVisibilityGrid(sunObj, {
    lat: 0, lon: 0, bortle: 9, equipmentMode: "naked_eye", tzOffsetMin: 0, year: 2026, yieldBetweenChunks: false
  });
  // Slot 0 = 12:00 UTC (midday at lon 0) -> Sun visible ('3'), Slot 24 = 00:00 UTC -> below horizon ('0')
  assert.equal(sunChart.data[10 * 48 + 0], "3", "Sun must be visible in daytime");
  assert.equal(sunChart.data[10 * 48 + 24], "0", "Sun must be below horizon at midnight");

  const moonObj = { kind: "moon", name: "Moon", ra: 0, dec: 0, mag: -12.0 };
  const moonChart = await computeAnnualVisibilityGrid(moonObj, {
    lat: 20, lon: 0, bortle: 8, equipmentMode: "naked_eye", tzOffsetMin: 0, year: 2026, yieldBetweenChunks: false
  });
  // Daytime slot (e.g. slot 4 = 14:00 UTC) must appear in at least some weeks when Moon is quarter/gibbous far from Sun
  let moonDaySlots = 0;
  for (let w = 0; w < 52; w++) {
    if (moonChart.data[w * 48 + 0] === "3") moonDaySlots++;
  }
  assert.ok(moonDaySlots > 0, "Illuminated Moon should be visible in daytime when well separated from Sun");

  // Faint mag 5.0 star has NO daytime visibility ('3'/'2') at slot 0 (12:00 solar noon)
  const star5 = { kind: "star", name: "Star5", ra: 5.0, dec: 10.0, mag: 5.0 };
  const starChart = await computeAnnualVisibilityGrid(star5, {
    lat: 35.2, lon: 0, bortle: 8, equipmentMode: "naked_eye", tzOffsetMin: 0, year: 2026, yieldBetweenChunks: false
  });
  for (let w = 0; w < 52; w++) {
    assert.ok(starChart.data[w * 48 + 0] === "0" || starChart.data[w * 48 + 0] === "1", "Faint star must not show visible in bright noon");
  }

  // Hover/tap inspection & CSV / JSON export
  const inspected = inspectChartPoint(sunChart, 10, 0);
  assert.equal(inspected.statusCode, 3);
  assert.ok(inspected.withLpRanges.length > 0);
  const csv = buildVisibilityChartCsv(sunObj, sunChart, { locationName: "Equator", tzLabel: "UTC" });
  assert.ok(csv.includes("# Object: Sun") && csv.includes("week,date,visible_with_lp_windows"));
  const jsonObj = JSON.parse(buildVisibilityChartJson(sunObj, sunChart, { locationName: "Equator", tzLabel: "UTC" }));
  assert.equal(jsonObj.weeks.length, 52);
  assert.equal(jsonObj.object.name, "Sun");
});

await test("15. Unified Events Engine & Interface Timezone Utilities", async () => {
  // Timezone roundtrip
  assert.equal(parseCustomTzString("UTC-03:00"), -180);
  assert.equal(parseCustomTzString("+05:30"), 330);
  assert.equal(parseCustomTzString("invalid"), null);
  assert.equal(resolveTzOffsetMinutes("utc", 0, "America/Sao_Paulo"), 0);
  assert.equal(resolveTzOffsetMinutes("location", 0, "America/Sao_Paulo"), -180);
  const sampleDate = new Date("2026-12-09T01:30:00Z"); // 22:30 in UTC-03:00
  const inp = toDatetimeInputInTz(sampleDate, -180);
  assert.equal(inp, "2026-12-08T22:30");
  assert.equal(parseDatetimeInputInTz(inp, -180).toISOString(), "2026-12-09T01:30:00.000Z");

  // Unified events merge + visibility + search
  const dyn = await filesGetJson("cache/events.json");
  const events = buildUnifiedEvents(new Date("2026-08-01T00:00:00Z"), {
    lat: 35.2,
    lon: -111.65,
    dynamicEvents: dyn,
    days: 180
  });
  const eclipseMatches = searchEvents(events, "August 2026");
  assert.ok(eclipseMatches.length > 0 && eclipseMatches[0].eventType === "solar_eclipse");
  const perseids = searchEvents(events, "Perseids")[0];
  assert.ok(perseids && perseids.eventType === "meteor_shower");
  const radPos = resolveEventPosition(perseids, new Date("2026-08-12T04:00:00Z"));
  assert.ok(Number.isFinite(radPos.ra) && Number.isFinite(radPos.dec));

  const dayVis = evaluateEventVisibility(perseids, new Date("2026-08-12T18:00:00Z"), {
    lat: 35.2,
    lon: -111.65,
    lim: { nelm: -3.0, daylightFactor: 0.9 },
    horizonOn: false
  });
  assert.equal(dayVis.visible, false);
  assert.equal(dayVis.reason, "Daylight Glare");
});

await test("16. Deployed Master Character Budget Discipline", () => {
  const roots = ["kin.json", "package.json", "debug_config.json", "backend", "screen", "sample"];
  let totalChars = 0;
  const walk = (p) => {
    const full = path.join(ROOT, p);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(full)) walk(path.join(p, name));
    } else if (!/\.(jpg|jpeg|png|gif|webp|woff2?)$/i.test(p)) {
      totalChars += fs.readFileSync(full, "utf8").length;
    }
  };
  for (const r of roots) walk(r);
  console.log(`       Deployed master-equivalent text size: ${totalChars.toLocaleString()} chars`);
  assert.ok(totalChars <= 1550000, `Expected untrimmed dev text size <= 1,550,000 chars, got ${totalChars} (trimmed dist/kindroid/ stays <= 1,450,000)`);
});

await test("17. Long Exposure Optics (+5.2 mag), Strict Manual Mag Cap & Kin Action", async () => {
  const b4Naked = astro.effectiveLimitingMag({ bortle: 4, sunAlt: -30, equipmentMode: "naked_eye" });
  const b4Long = astro.effectiveLimitingMag({ bortle: 4, sunAlt: -30, equipmentMode: "long_exposure" });
  assert.ok(Math.abs((b4Long.nelm - b4Naked.nelm) - 5.2) < 0.01, "long_exposure must grant +5.2 mag over naked_eye");

  // Manual filter caps (Math.min) instead of bypassing daylight/clouds
  const dayCap = astro.effectiveLimitingMag({ bortle: 1, sunAlt: 25, useDaylight: true, equipmentMode: "long_exposure", manualMagLimit: 9.0 });
  assert.ok(dayCap.nelm < 2.0, `Manual mag filter must not bypass daylight glare, got ${dayCap.nelm}`);
  const darkCap = astro.effectiveLimitingMag({ bortle: 1, sunAlt: -30, equipmentMode: "long_exposure", manualMagLimit: 6.0 });
  assert.equal(darkCap.nelm, 6.0);

  const faintChart = await computeAnnualVisibilityGrid(
    { kind: "dso", id: "NGC 7000", name: "North America", ra: 20.98, dec: 44.33, mag: 9.8 },
    { lat: 35.2, lon: -111.65, bortle: 4, equipmentMode: "long_exposure", year: 2026, yieldBetweenChunks: false }
  );
  assert.ok(faintChart.data.includes("3"), "Long Exposure chart should reveal mag 9.8 DSO under Bortle 4");

  const rep = await handleSkyReport({ location: "default", equipment: "long_exposure", datetime: "2026-12-09T03:00:00Z" });
  assert.ok(rep.includes("Mode: Long Exposure"));
});

await test("18. Full HYG v4.1 Pack (119k+ Stars), 2-Part Chunking (>4.5 MB) & Enriched OpenNGC Columns", async () => {
  const cats = await loadAllCatalogs({ includeAmateur: true, includeCities: false, autoDownload: false });
  assert.ok(cats.amateurLoaded, "Amateur stars/DSO pack should load from cache");
  assert.ok(cats.stars.length >= 115000, `Expected full HYG (~119,625 stars), got ${cats.stars.length}`);
  assert.ok(cats.stars.some((s) => s.hip === "70890"), "Must include Proxima Centauri (HIP 70890)");
  assert.ok(cats.stars.some((s) => s.hip === "87937"), "Must include Barnard's Star (HIP 87937)");

  // Verify 2-part automatic splitting of >4.5 MB amateur_stars.tsv
  const starsSpec = PACK_CONFIG.files.amateur_stars;
  const meta = await filesGetJson(`${starsSpec.targetPath}.chunks.json`);
  assert.equal(meta?.chunked, true, "amateur_stars.tsv (>4.5 MB) must auto-split into .partN chunks");
  assert.equal(meta.parts.length, 2, "Expected 2 chunks for 5.08 MB amateur_stars.tsv");
  const reassembled = await readPackFile(starsSpec.targetPath);
  assert.equal(verifyLocalFile(reassembled, starsSpec), true);

  // Verify OpenNGC OCl / GCl fix & 7 new enriched DSO columns
  const m13 = cats.dsos.find((d) => d.messier === "M13");
  const ngc869 = cats.dsos.find((d) => d.id === "NGC 869");
  const m31 = cats.dsos.find((d) => d.messier === "M31");
  const lmc = cats.dsos.find((d) => d.id === "LMC");
  assert.equal(m13?.type, "Globular Cluster", "GCl must map to Globular Cluster");
  assert.equal(ngc869?.type, "Open Cluster", "OCl must map to Open Cluster");
  assert.ok(m31 && m31.minAxArcmin > 60 && Number.isFinite(m31.posAngDeg) && m31.hubble && m31.distLy > 2e6);
  assert.ok(m13 && m13.paxMas > 0 && m13.distLy > 20000);
  assert.ok(lmc && lmc.minAxArcmin > 400 && lmc.distLy === 163000);
});

await test("19. Comet MPC Orbital Elements Parser, Elliptic/Parabolic/Hyperbolic Solver & Dual Search", async () => {
  const sampleMpc = [
    "0001P  1986 02 17.8000  0.600835  0.966381  112.0045   59.0786  162.2117  20220509   4.0  6.0  1P/Halley",
    "CK26X010  2026 12 18.5000  0.520000  1.000000  145.1000   72.4000  118.2000  20261209   6.5  4.0  C/2026 X1 (Parabolic)",
    "CK25Y020  2026 11 05.2500  1.150000  1.045000   82.0000  210.0000   44.5000  20261209   8.0  4.0  C/2025 Y2 (Hyperbolic)"
  ].join("\n");
  const parsed = parseMpcCometElements(sampleMpc);
  assert.ok(parsed.get("1p")?.orbit && parsed.get("c/2026 x1")?.orbit && parsed.get("c/2025 y2")?.orbit);

  for (const key of ["1p", "c/2026 x1", "c/2025 y2"]) {
    const pos = astro.cometPosition(parsed.get(key).orbit, new Date("2026-12-09T00:00:00Z"));
    assert.ok(pos && Number.isFinite(pos.ra) && pos.ra >= 0 && pos.ra < 24);
    assert.ok(Number.isFinite(pos.dec) && pos.dec >= -90 && pos.dec <= 90);
    assert.ok(Number.isFinite(pos.distAU) && pos.distAU > 0 && Number.isFinite(pos.tailPaDeg));
  }

  const mockCometFetch = async (url) => {
    if (url.includes("comet_list.api")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ objects: [{ name: "C/2026 X1", fullname: "C/2026 X1 (Parabolic)", current_mag: "13.2", perihelion_date: "2026-12-18" }] })
      };
    }
    if (url.includes("elements.api")) {
      return { ok: true, status: 200, text: async () => sampleMpc };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const dyn = await fetchDynamicEvents({ nowDate: new Date("2026-12-09T00:00:00Z"), fetchFn: mockCometFetch });
  assert.equal(dyn.comets.length, 1, "Should include fainter comets down to mag <= 14.0");
  assert.ok(dyn.comets[0].orbit, "Comet must receive orbital elements from elements.api");

  const unified = buildUnifiedEvents(new Date("2026-12-09T00:00:00Z"), { lat: 35.2, lon: -111.65, dynamicEvents: dyn });
  const cEv = unified.find((e) => e.eventType === "comet");
  assert.ok(cEv?.hasPosition && Number.isFinite(cEv.ra) && Number.isFinite(cEv.tailPaDeg));

  const objHits = searchObjectsWithFuzzy("C/2026 X1", { stars: [], dsos: [], constellations: [], comets: [cEv] }, new Date("2026-12-09T00:00:00Z"), {
    showHidden: true
  });
  assert.ok(objHits.length === 1 && objHits[0].obj.eventType === "comet", "Comet must be searchable in Objects search");
});

await test("20. Overcast Rendering Consistency & Procedural DSO / Comet Renderer Invariants", () => {
  const renSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  assert.ok(renSrc.includes("smoothstep(0.80, 0.98, u_cloud)"), "WebGL STAR_VERT must fade stars smoothly through overcast");
  assert.ok(renSrc.includes("u_longExposure"), "WebGL shaders must wire u_longExposure");
  assert.ok(renSrc.includes("_drawProceduralDso"), "SkyRenderer must implement procedural DSO rendering");
  assert.ok(renSrc.includes('ev.eventType === "comet"') && renSrc.includes("pos.tailPaDeg"), "SkyRenderer must draw comet anti-solar tails");
  assert.ok(renSrc.includes("smoothstep(0.80, 0.98, cloudNorm)") && renSrc.includes("sky.sun_overcast"), "Moon/planets fade smoothly & Sun dims under overcast");
});

await test("21. Events Schema v2 Auto-Upgrade, Real IMO Shower Spans & 1:1 Search/Map Alignment", async () => {
  assert.equal(EVENTS_SCHEMA_VERSION, 2);
  // Write a v1 cache stamped "now" (still within TTL) -> ensureFreshEvents MUST upgrade it to v2
  await filesPut(EVENTS_CACHE_PATH, {
    version: 1,
    updatedAtMs: Date.now(),
    eclipses: [],
    seasons: [],
    moonPhases: [],
    comets: [{ kind: "comet", name: "107P/Wilson-Harrington", mag: 8.7 }]
  });
  const upgradeFetch = async (url) => {
    if (url.includes("comet_list.api")) {
      return { ok: true, status: 200, json: async () => ({ objects: [{ name: "107P", fullname: "107P/Wilson-Harrington", current_mag: "8.7", perihelion_date: "2022-08-24" }] }) };
    }
    if (url.includes("elements.api")) {
      return { ok: true, status: 200, text: async () => "0107P  2022 08 24.6500  0.992700  0.623800  91.1000  270.4000  2.7900  20261208  10.0  4.0  107P/Wilson-Harrington\n" };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const upgraded = await ensureFreshEvents({ maxAgeDays: 7, force: false, fetchFn: upgradeFetch });
  assert.equal(upgraded.fromCache, false, "Stale version:1 cache must bypass TTL cache hit");
  assert.equal(upgraded.version, 2);
  assert.ok(upgraded.comets[0]?.orbit, "Upgraded cache must contain orbital elements");

  // Geminids on Dec 9 (5 days before Dec 14 peak) uses real IMO span (-10/+3d) -> activeNow & visible at night
  const dec9 = new Date("2026-12-09T05:00:00Z");
  const eventsDec9 = buildUnifiedEvents(dec9, { lat: 35.2, lon: -111.65, dynamicEvents: upgraded, days: 45 });
  const gem = eventsDec9.find((e) => e.shortName === "Geminids");
  assert.ok(gem, "Geminids must appear in Dec 9 events list");
  const gemVis = evaluateEventVisibility(gem, dec9, {
    lat: 35.2, lon: -111.65, lim: { nelm: 6.2, daylightFactor: 0 }, horizonOn: false
  });
  assert.equal(gemVis.activeNow, true, "Geminids must be active 5 days before peak (IMO span Dec 4-17)");
  assert.equal(gemVis.visible, true);
  assert.ok(gemVis.peakProximity > 0 && gemVis.peakProximity < 1);

  // 1:1 Search <-> Map alignment: future non-active Moon Phase must return visible:false ("Upcoming")
  const futureMoon = eventsDec9.find((e) => e.eventType === "moon_phase" && e.date.getTime() - dec9.getTime() > 5 * 86400000);
  assert.ok(futureMoon);
  const fmVis = evaluateEventVisibility(futureMoon, dec9, { lat: 35.2, lon: -111.65, horizonOn: false });
  assert.equal(fmVis.activeNow, false);
  assert.equal(fmVis.visible, false);
  assert.equal(fmVis.reason, "Upcoming");

  // Coordinate-less comet must not report visible:true
  const noPosComet = evaluateEventVisibility(
    { kind: "event", eventType: "comet", id: "event:comet:none", name: "Comet Test", mag: 9.0, orbit: null },
    dec9,
    { lat: 35.2, lon: -111.65, horizonOn: false }
  );
  assert.equal(noPosComet.visible, false);
  assert.equal(noPosComet.reason, "No Orbital Coords");
});

await test("22. Comet Event Marker, Boot Schema Upgrade & Dual-Scale Realistic Planet Renderer", () => {
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes("ensureEventsUpToDateOnBoot") && appSrc.includes("ver >= 2"), "Boot must auto-upgrade events < v2");

  const renSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  assert.ok(renSrc.includes("_drawPlanet(") && renSrc.includes("16.689"), "Renderer must implement dual-scale planets & Galilean moons");
  assert.ok(renSrc.includes("drawRings(false)") && renSrc.includes("drawRings(true)"), "Saturn rings must split behind/front of globe");
  assert.ok(renSrc.includes("p.phaseDeg") && renSrc.includes("setLineDash([4, 3])"), "Planets must shade phase & comets draw event reticle");
  assert.ok(renSrc.includes("ev.peakProximity") && renSrc.includes("pPhase * tailLen"), "Showers use peakProximity & comets animate tail particles");
});

await test("23. True IANA Location Timezones, DST Clamping, Ocean/Offline UTC Fallback & Unixtime Weather", () => {
  // 1. CITIES_CORE and dist_pack/cities.tsv carry valid IANA tz on every row
  assert.ok(CITIES_CORE.length >= 40);
  for (const c of CITIES_CORE) {
    assert.ok(isReliableIanaTz(c.tz), `CITIES_CORE city ${c.n} missing reliable tz: ${c.tz}`);
  }
  const citiesGz = fs.readFileSync(path.join(DIST_PACK_DIR, "cities.tsv.gz"));
  const citiesTsv = verifyAndUnpackGz(citiesGz, PACK_CONFIG.files.cities);
  const parsedCities = parseCitiesTsv(citiesTsv);
  assert.ok(parsedCities.length > 12000);
  assert.equal(parsedCities.filter((c) => !c.tz).length, 0, "Zero rows in cities.tsv may lack tz");
  const tokyo = parsedCities.find((c) => c.n === "Tokyo" && c.c === "JP");
  assert.equal(tokyo?.tz, "Asia/Tokyo");

  // 2. DST-aware Intl resolution, fractional offsets, pre-1970 LMT guard, and Etc/GMT* rejection
  assert.equal(resolveIanaOffsetMinutes("America/New_York", new Date("2026-01-15T12:00:00Z")), -300);
  assert.equal(resolveIanaOffsetMinutes("America/New_York", new Date("2026-07-15T12:00:00Z")), -240);
  assert.equal(resolveIanaOffsetMinutes("Asia/Kolkata", new Date("2026-06-15T12:00:00Z")), 330);
  assert.equal(resolveIanaOffsetMinutes("America/Sao_Paulo", new Date("1800-06-15T12:00:00Z")), -180);
  assert.equal(resolveIanaOffsetMinutes("Etc/GMT+3", new Date("2026-06-15T12:00:00Z")), null);

  // 3. Location mode falls back to UTC + warning flag when IANA zone unavailable or ocean Etc/GMT*
  assert.deepEqual(resolveTzInfo("location", 0, null), { offsetMin: 0, fallbackToUtc: true, ianaTz: null });
  assert.deepEqual(resolveTzInfo("location", 0, "Etc/GMT+5"), { offsetMin: 0, fallbackToUtc: true, ianaTz: null });
  assert.deepEqual(resolveTzInfo("location", 0, "Asia/Tokyo", new Date("2026-06-15T12:00:00Z")), {
    offsetMin: 540,
    fallbackToUtc: false,
    ianaTz: "Asia/Tokyo"
  });

  // 4. Open-Meteo timeformat=unixtime numeric hourly timestamps parse identically to UTC ISO
  const slotEpochSec = Math.floor(Date.parse("2026-12-10T00:00:00Z") / 1000);
  const nowRefMs = Date.parse("2026-12-09T12:00:00Z");
  const picked = selectWeatherFromPayload(
    {
      lat: 35.69,
      lon: 139.69,
      timezone: "Asia/Tokyo",
      utcOffsetSeconds: 32400,
      hourly: {
        time: [slotEpochSec - 3600, slotEpochSec, slotEpochSec + 3600],
        cloud_cover: [20, 15, 30],
        temperature_2m: [8, 9, 7],
        relative_humidity_2m: [50, 55, 60],
        precipitation: [0, 0, 0]
      }
    },
    new Date("2026-12-10T00:10:00Z"),
    nowRefMs
  );
  assert.ok(picked);
  assert.equal(picked.cloudCoverPct, 18); // 00:10Z interpolates linearly between 15% (00:00) and 30% (01:00)
  assert.equal(picked.timezone, "Asia/Tokyo");
  assert.equal(picked.forecastTimeIso, "2026-12-10T00:00:00.000Z");

  // 5. Kin action parity: timezone="location" uses loc.tz DST and sets tzFallbackUtc when absent
  const nyLoc = { name: "New York", lat: 40.71, lon: -74.0, tz: "America/New_York" };
  const janAct = resolveActionDateTime({ datetime: "2026-01-15T20:00", timezone: "location" }, null, nyLoc);
  assert.equal(janAct.date.toISOString(), "2026-01-16T01:00:00.000Z");
  assert.equal(janAct.tzFallbackUtc, false);
  const julAct = resolveActionDateTime({ datetime: "2026-07-15T20:00", timezone: "location" }, null, nyLoc);
  assert.equal(julAct.date.toISOString(), "2026-07-16T00:00:00.000Z");
  const oceanAct = resolveActionDateTime({ datetime: "2026-07-15T20:00", timezone: "location" }, null, {
    name: "Mid-Pacific",
    lat: 0,
    lon: -140,
    tz: null
  });
  assert.equal(oceanAct.date.toISOString(), "2026-07-15T20:00:00.000Z");
  assert.equal(oceanAct.tzFallbackUtc, true);
});

await test("24. Smooth Fades, Convex Clouds, Hourly Lerp, Vis Chart Colors/PNG, Playback, Confirm Delete & Deterministic Events", () => {
  // 1. Convex cloud curve: 50% clouds loses ~2.14 mag (not linear 3.25), 100% loses 6.5 mag
  const clearB4 = astro.effectiveLimitingMag({ bortle: 4, sunAlt: -30, useWeather: true, cloudCoverPct: 0 });
  const halfB4 = astro.effectiveLimitingMag({ bortle: 4, sunAlt: -30, useWeather: true, cloudCoverPct: 50 });
  const fullB4 = astro.effectiveLimitingMag({ bortle: 4, sunAlt: -30, useWeather: true, cloudCoverPct: 100 });
  const loss50 = clearB4.nelm - halfB4.nelm;
  assert.ok(loss50 > 1.9 && loss50 < 2.35, `Expected ~2.14 mag loss at 50% clouds, got ${loss50}`);
  assert.ok(Math.abs((clearB4.nelm - fullB4.nelm) - 6.5) < 0.05);

  // 2. Smooth transitions in renderer.js (no hard daylightNorm/0.85 step cliffs)
  const renSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  assert.ok(!renSrc.includes("daylightNorm < 0.35") && !renSrc.includes("daylightNorm < 0.45") && !renSrc.includes("daylightNorm < 0.75"));
  assert.ok(!renSrc.includes("u_cloud > 0.85") && !renSrc.includes("cloudNorm <= 0.85"));

  // 3. Linear hourly weather interpolation (midpoint between 10% and 70% = 40%)
  const t0 = Math.floor(Date.parse("2026-12-10T03:00:00Z") / 1000);
  const lerpRes = selectWeatherFromPayload(
    {
      lat: 0, lon: 0,
      hourly: { time: [t0, t0 + 3600], cloud_cover: [10, 70], temperature_2m: [10, 20], relative_humidity_2m: [40, 80], precipitation: [0, 2] }
    },
    new Date("2026-12-10T03:30:00Z"),
    Date.parse("2026-12-09T12:00:00Z")
  );
  assert.equal(lerpRes?.cloudCoverPct, 40);
  assert.equal(lerpRes?.tempC, 15);
  assert.equal(lerpRes?.humidityPct, 60);

  // 4. Visibility chart reversed luminance colors + legend + PNG export + Active Location's Time + Delete Confirm + Button click FX
  const visSrc = fs.readFileSync(path.join(ROOT, "screen", "vis_chart.js"), "utf8");
  assert.ok(visSrc.includes("rgba(250, 204, 21, 0.90)") && visSrc.includes("rgba(59, 130, 246, 0.55)"));
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  assert.ok(html.includes('id="btn-vis-png"') && html.includes("Above Horizon, Not Visible"));
  assert.ok(html.includes("Active Location's Time") && html.includes('id="pack-delete-confirm"'));
  assert.ok(html.includes('id="events-time-filter"') && html.includes('id="events-range-summary"'));
  assert.ok(css.includes(":active:not(:disabled)") && css.includes("scale(.93)"));

  // 5. Playback reversal fix (via shared_utils stepPlaybackSpeed)
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  const sharedSrc = fs.readFileSync(path.join(ROOT, "screen", "shared_utils.js"), "utf8");
  assert.ok(appSrc.includes("stepPlaybackSpeed(") && sharedSrc.includes("TM_SPEEDS"));

  // 6. Deterministic Solar/Lunar eclipses + Periodic comets + DB precedence dedup
  const calc2026 = astro.upcomingEvents(new Date("2026-01-01T00:00:00Z"), 365, 35.2, -111.65);
  assert.ok(calc2026.eclipses.some((e) => e.kind === "solar_eclipse" && e.date.toISOString().startsWith("2026-08-12")));
  assert.ok(calc2026.eclipses.some((e) => e.kind === "lunar_eclipse" && e.date.toISOString().startsWith("2026-03-03")));

  const offline2026 = buildUnifiedEvents(new Date("2026-12-09T00:00:00Z"), {
    startDate: new Date("2026-01-01T00:00:00Z"),
    days: 365,
    dynamicEvents: null
  });
  assert.ok(offline2026.some((e) => e.eventType === "solar_eclipse" && e.dateIso.startsWith("2026-08-12")));
  assert.ok(offline2026.some((e) => e.eventType === "lunar_eclipse" && e.dateIso.startsWith("2026-03-03")));
  assert.ok(offline2026.some((e) => e.eventType === "comet" && e.designation === "2P/Encke"));

  const withDb = buildUnifiedEvents(new Date("2026-12-09T00:00:00Z"), {
    startDate: new Date("2026-01-01T00:00:00Z"),
    days: 365,
    dynamicEvents: {
      eclipses: [{ name: "USNO Total Solar Eclipse of Aug 12, 2026", dateIso: "2026-08-12T17:46:00Z" }],
      comets: [{ name: "2P/Encke", designation: "2P/Encke", mag: 9.9, perihelion: "2027-02-09T00:00:00Z", orbit: astro.PERIODIC_COMETS[1].orbit }],
      moonPhases: [],
      seasons: []
    }
  });
  const augSolar = withDb.filter((e) => e.eventType === "solar_eclipse" && e.dateIso.startsWith("2026-08-12"));
  assert.equal(augSolar.length, 1, "DB solar eclipse must deduplicate deterministic eclipse on same date");
  assert.ok(augSolar[0].name.startsWith("USNO Total"), "USNO DB eclipse record must take precedence");
  const enckeMatches = withDb.filter((e) => e.eventType === "comet" && e.designation === "2P/Encke");
  assert.equal(enckeMatches.length, 1, "DB COBS comet must deduplicate periodic comet entry");
  assert.ok(enckeMatches[0].source.includes("COBS"));
});

await test("25. Topocentric Solar Eclipses, Eclipse Daylight Darkening, Location Relevance & Jump to Time/Location", () => {
  // 1. Topocentric solar eclipse visibility & local peak calculation
  const aug27Luxor = astro.findLocalSolarEclipse(new Date("2027-08-02T12:00:00Z"), 25.69, 32.64);
  assert.equal(aug27Luxor.visibleLocally, true);
  assert.ok(aug27Luxor.maxObscuration >= 0.99 && aug27Luxor.isTotal, `Expected 100% totality in Luxor, got ${aug27Luxor.maxObscuration}`);

  const aug27Sp = astro.findLocalSolarEclipse(new Date("2027-08-02T12:00:00Z"), -23.55, -46.63);
  assert.equal(aug27Sp.visibleLocally, false);
  assert.equal(aug27Sp.maxObscuration, 0);

  const feb27Sp = astro.findLocalSolarEclipse(new Date("2027-02-06T12:00:00Z"), -23.55, -46.63);
  assert.equal(feb27Sp.visibleLocally, true);
  assert.ok(feb27Sp.maxObscuration > 0.75, `Expected deep eclipse in Sao Paulo on Feb 6 2027, got ${feb27Sp.maxObscuration}`);

  const aug26Madrid = astro.findLocalSolarEclipse(new Date("2026-08-12T12:00:00Z"), 40.42, -3.70);
  assert.equal(aug26Madrid.visibleLocally, true);
  assert.ok(aug26Madrid.maxObscuration >= 0.95);

  // 2. Solar eclipse daylight darkening reveals twilight/stars/planets at noon
  const noonNormal = astro.effectiveLimitingMag({ bortle: 4, sunAlt: 60, useDaylight: true, eclipseObscuration: 0 });
  const noonTotal = astro.effectiveLimitingMag({ bortle: 4, sunAlt: 60, useDaylight: true, eclipseObscuration: 1.0 });
  assert.ok(noonNormal.nelm < -2 && noonNormal.daylightFactor === 1);
  assert.ok(noonTotal.daylightFactor < 0.25 && noonTotal.nelm > 2.5, `Totality must drop daylight (<0.25) and boost NELM (>2.5), got ${noonTotal.nelm}`);

  // 3. Location relevance filter for Sao Paulo (-23.55, -46.63) across 2027
  const spEvents = buildUnifiedEvents(new Date("2027-01-01T00:00:00Z"), {
    lat: -23.55, lon: -46.63, startDate: new Date("2027-01-01T00:00:00Z"), days: 365, dynamicEvents: null
  });
  const aug27Ev = spEvents.find((e) => e.eventType === "solar_eclipse" && e.dateIso.startsWith("2027-08-02"));
  const feb27Ev = spEvents.find((e) => e.eventType === "solar_eclipse" && e.dateIso.startsWith("2027-02-06"));
  const ursidsEv = spEvents.find((e) => e.shortName === "Ursids");
  assert.equal(evaluateEventForLocation(aug27Ev, { lat: -23.55, lon: -46.63 }).visible, false);
  assert.equal(evaluateEventForLocation(feb27Ev, { lat: -23.55, lon: -46.63 }).visible, true);
  assert.equal(evaluateEventForLocation(ursidsEv, { lat: -23.55, lon: -46.63, horizonOn: true }).visible, false);

  // 4. Jump to Best Viewing Time & Location solver for Aug 2, 2027 solar eclipse hits Egypt totality path
  const best = findBestViewingLocationAndTime(aug27Ev, CITIES_CORE);
  assert.ok(best.lat > 20 && best.lat < 32 && best.lon > 25 && best.lon < 40, `Expected Egypt region, got ${best.lat}, ${best.lon}`);
  const checkBest = astro.findLocalSolarEclipse(best.date, best.lat, best.lon);
  assert.ok(checkBest.visibleLocally && checkBest.maxObscuration >= 0.99);

  // 5. Simplified Events UI & Jump to Time/Location & renderer corona wiring
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const renSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  assert.equal(html.includes("tog-events-use-current"), false, "Redundant checkbox must be removed");
  assert.ok(html.includes('id="btn-events-reset-date"') && html.includes('id="btn-info-jump-event-loc"'));
  assert.ok(renSrc.includes("eclipseObscuration:") && renSrc.includes("Total Solar Eclipse"));
});

await test("26. Lunar Eclipse Geometry, Blood Moon Totality, Penumbral Events, Glare Reduction & Renderer Wiring", () => {
  // 1. Mar 3, 2026 Total Lunar Eclipse (~11:33 UTC)
  const mar26 = astro.lunarEclipseState(new Date("2026-03-03T11:33:00Z"), 35.68, 139.77);
  assert.equal(mar26.isEclipsed, true);
  assert.equal(mar26.phase, "total");
  assert.equal(mar26.umbralObs, 1);
  assert.ok(mar26.centrality > 0 && mar26.umbralMag >= 1.0, `Expected total lunar eclipse centrality/mag, got ${JSON.stringify(mar26)}`);

  // 2. Aug 28, 2026 Partial Lunar Eclipse (~04:13 UTC)
  const aug26 = astro.lunarEclipseState(new Date("2026-08-28T04:13:00Z"), -23.55, -46.63);
  assert.equal(aug26.isEclipsed, true);
  assert.equal(aug26.phase, "partial");
  assert.ok(aug26.umbralObs > 0.7 && aug26.umbralObs < 1, `Expected deep partial umbral eclipse, got ${aug26.umbralObs}`);

  // 3. Feb 20, 2027 Penumbral Lunar Eclipse (~23:13 UTC)
  const feb27Pen = astro.lunarEclipseState(new Date("2027-02-20T23:13:00Z"), 51.51, -0.13);
  assert.equal(feb27Pen.isEclipsed, true);
  assert.equal(feb27Pen.phase, "penumbral");
  assert.ok(feb27Pen.penumbralObs > 0.5, `Expected penumbral coverage > 0.5, got ${feb27Pen.penumbralObs}`);

  // 4. Local visibility: Tokyo sees Mar 3 2026 totality; London is below horizon
  const tokyoMar26 = astro.findLocalLunarEclipse(new Date("2026-03-03T11:30:00Z"), 35.68, 139.77);
  assert.equal(tokyoMar26.visibleLocally, true);
  assert.equal(tokyoMar26.maxPhase, "total");
  const londonMar26 = astro.findLocalLunarEclipse(new Date("2026-03-03T11:30:00Z"), 51.51, -0.13);
  assert.equal(londonMar26.visibleLocally, false);

  // 5. Glare reduction in effectiveLimitingMag during totality (>90% reduction in moonlightLoss)
  const fullMoonSky = astro.effectiveLimitingMag({ bortle: 4, sunAlt: -30, moonAlt: 55, moonIllum: 1.0, lunarEclipseUmbralObs: 0 });
  const bloodMoonSky = astro.effectiveLimitingMag({ bortle: 4, sunAlt: -30, moonAlt: 55, moonIllum: 1.0, lunarEclipseUmbralObs: 1.0 });
  assert.ok(fullMoonSky.moonlightLoss > 1.0);
  assert.ok(bloodMoonSky.moonlightLoss < fullMoonSky.moonlightLoss * 0.1, `Expected >90% glare drop, got ${bloodMoonSky.moonlightLoss} vs ${fullMoonSky.moonlightLoss}`);

  // 6. Penumbral Lunar Eclipse included in upcomingEvents & buildUnifiedEvents + renderer/UI wiring
  const ev27 = astro.upcomingEvents(new Date("2027-01-01T00:00:00Z"), 365, 51.51, -0.13);
  assert.ok(ev27.eclipses.some((e) => e.kind === "lunar_eclipse" && e.name === "Penumbral Lunar Eclipse" && e.date.toISOString().startsWith("2027-02-20")));
  const unified27 = buildUnifiedEvents(new Date("2027-01-01T00:00:00Z"), { lat: 51.51, lon: -0.13, startDate: new Date("2027-01-01T00:00:00Z"), days: 365, dynamicEvents: null });
  const penEv = unified27.find((e) => e.eventType === "lunar_eclipse" && e.dateIso.startsWith("2027-02-20"));
  assert.ok(penEv && penEv.lunarPhase === "penumbral" && penEv.visibleLocally === true);

  const renSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(renSrc.includes("lunarEclipseUmbralObs:") && renSrc.includes("sky.blood_moon") && renSrc.includes('ev.eventType === "lunar_eclipse"'));
  assert.ok(appSrc.includes("lunarEclipseState(") && appSrc.includes("info.eclipse_depth"));
});

await test("27. Procedural Milky Way Galactic Transform, 6h/s Speed, Left Search, Location Popover, Panel Animations & UX Audit", () => {
  // 1. Equatorial <-> Galactic precision & roundtrip
  const sgrA = astro.equatorialToGalactic(17.76112, -29.00781);
  const sgrLonErr = Math.min(sgrA.l, 360 - sgrA.l);
  assert.ok(sgrLonErr < 0.2 && Math.abs(sgrA.b) < 0.2, `Expected Sgr A* near (0,0), got (${sgrA.l}, ${sgrA.b})`);
  const ngp = astro.equatorialToGalactic(12.8573, 27.12825);
  assert.ok(ngp.b > 89.9, `Expected NGP b > 89.9, got ${ngp.b}`);

  for (const [l0, b0] of [[0, 0], [90, 0], [180, 0], [287, -1]]) {
    const eq = astro.galacticToEquatorial(l0, b0);
    const back = astro.equatorialToGalactic(eq.ra, eq.dec);
    const dl = Math.abs(((back.l - l0 + 540) % 360) - 180);
    assert.ok(dl < 0.05 && Math.abs(back.b - b0) < 0.05, `Roundtrip failed at (${l0},${b0}): got (${back.l},${back.b})`);
  }

  // 2. Bortle labels complete for 1..9
  for (let b = 1; b <= 9; b++) {
    assert.ok(typeof astro.BORTLE_LABELS[b] === "string" && astro.BORTLE_LABELS[b].length > 3);
  }

  // 3. Renderer procedural WebGL2 + 2D fallback Galactic Milky Way, no broken polygon loop
  const renSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  assert.ok(renSrc.includes("u_enuToGal") && renSrc.includes("u_mwVis") && renSrc.includes("u_mwLongExp") && renSrc.includes("buildEnuToGalMatrix"));
  assert.ok(renSrc.includes("Procedural Milky Way fallback"));
  assert.equal(renSrc.includes("snapshot.milkyWay"), false, "Broken HUD polygon loop must be removed");

  // 4. Layout, 6h/s step, Location Popover, animations, inert & UX/copy fixes
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");

  assert.ok(html.includes('id="search-panel" class="drawer drawer-left anim-panel"'));
  assert.ok(html.includes('id="location-popover" class="loc-popover anim-panel"'));
  assert.ok(html.includes('id="btn-loc-pop-manage"') && html.includes("Delete Pack"));
  assert.ok(css.includes(".drawer-left") && css.includes(".anim-panel.is-open") && css.includes("prefers-reduced-motion"));
  const sharedSrc27 = fs.readFileSync(path.join(ROOT, "screen", "shared_utils.js"), "utf8");
  assert.ok(sharedSrc27.includes("21600") && sharedSrc27.includes('"6h/s"') && sharedSrc27.includes('t("tm.live")') && sharedSrc27.includes('t("tm.speed_paused")') && appSrc.includes("formatPlaybackSpeed("));
  assert.ok(appSrc.includes("recentLocations") && appSrc.includes("parseCoordQuery") && appSrc.includes(".inert = !open"));
  assert.ok(!appSrc.includes("raise Bortle") && !appSrc.includes("[fuzzy]"));
});

await test("28. Narrow-Screen Time/Location Pills, Interface Animations Toggle & Default Filters Off", () => {
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  const sampleCfg = JSON.parse(fs.readFileSync(path.join(ROOT, "sample", "state", "settings.json"), "utf8"));

  // 1. Time pill marquee + min/max width + narrow-screen search label rule
  assert.ok(html.includes('id="btn-time" class="pill-btn pill-time"'));
  assert.ok(html.includes('id="hud-time-text" class="marquee-inner"'));
  assert.ok(html.includes('class="search-btn-label"'));
  assert.ok(css.includes(".pill-grow") && css.includes("min-width:84px"));
  assert.ok(css.includes(".pill-time") && css.includes("min-width:74px") && css.includes("@media (max-width:440px)"));
  assert.ok(appSrc.includes("lastHudTimeText"));

  // 2. Interface Animations toggle (default ON; off disables panel/button animations while keeping marquee)
  assert.ok(html.includes('id="tog-ui-anim" type="checkbox" checked'));
  const noAnimLine = css.split(/\r?\n/).find((l) => l.startsWith(".no-animations "));
  assert.ok(noAnimLine && noAnimLine.includes(".anim-panel") && !noAnimLine.includes(".marquee-inner"));
  assert.ok(appSrc.includes("uiAnimations: true") && appSrc.includes('"no-animations"'));
  assert.equal(sampleCfg.toggles.uiAnimations, true);

  // 3. First-run light filters off (LP, Daylight, Weather) in app.js & HTML; Atacama Milky Way preview in sample/state/settings.json
  assert.ok(appSrc.includes("lightPollution: false, daylight: false, weather: false"));
  assert.ok(html.includes('id="btn-env-toggle" class="pill-btn"') && html.includes(">Filters Off<"));
  assert.equal(html.includes('id="tog-lp" type="checkbox" checked'), false);
  assert.equal(html.includes('id="tog-daylight" type="checkbox" checked'), false);
  assert.equal(sampleCfg.toggles.lightPollution, true);
  assert.equal(sampleCfg.toggles.daylight, true);
  assert.equal(sampleCfg.toggles.weather, true);
  assert.equal(sampleCfg.bortle, 1);
  assert.equal(sampleCfg.camera?.az, 256);
});

await test("29. Pre-Baked Progressive 4K Milky Way Texture, RGBA8 sqrt Precision & WebGL Uniform Caching", () => {
  const renSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  const mwBake = renSrc.slice(renSrc.indexOf("const MW_BAKE_FRAG"), renSrc.indexOf("const SKY_FRAG"));
  const skyFrag = renSrc.slice(renSrc.indexOf("const SKY_FRAG"), renSrc.indexOf("const STAR_VERT"));
  const renderFn = renSrc.slice(renSrc.indexOf("renderFrame(nowMs"), renSrc.indexOf("hitTest(px, py"));

  // 1. Procedural noise lives in MW_BAKE_FRAG, not SKY_FRAG
  assert.ok(mwBake.includes("hash3") && mwBake.includes("noise3") && mwBake.includes("fbm3") && mwBake.includes("angDiff"));
  assert.ok(mwBake.includes("sqrt(clamp(base*0.25,0.0,1.0))"));
  assert.equal(skyFrag.includes("fbm3"), false);
  assert.equal(skyFrag.includes("hash3"), false);
  assert.equal(skyFrag.includes("noise3"), false);

  // 2. SKY_FRAG uses seam-wrapped textureGrad + sqrt unpacking
  assert.ok(skyFrag.includes("u_mwTex") && skyFrag.includes("textureGrad") && skyFrag.includes("dFdx") && skyFrag.includes("round(dx.x)"));
  assert.ok(skyFrag.includes("mw.r*mw.r*4.0"));

  // 3. Adaptive 4K/2K progressive strip bake, context recovery & uniform caching
  assert.ok(renSrc.includes("MAX_TEXTURE_SIZE") && renSrc.includes("4096") && renSrc.includes("2048"));
  assert.ok(renSrc.includes("_stepMwBake") && renSrc.includes("SCISSOR_TEST") && renSrc.includes("generateMipmap") && renSrc.includes("LINEAR_MIPMAP_LINEAR"));
  assert.ok(renSrc.includes("deleteFramebuffer") && renSrc.includes("deleteProgram"));
  assert.ok(renSrc.includes("webglcontextlost") && renSrc.includes("webglcontextrestored"));
  assert.ok(renSrc.includes("this.skyU") && renSrc.includes("this.starU"));
  assert.equal(renderFn.includes("getUniformLocation"), false);

  // 4. RGBA8 sqrt quantization outperforms linear 8-bit in faint halo
  for (const base of [0.02, 0.08, 0.25, 1.0, 2.5]) {
    const q = Math.round(Math.sqrt(Math.min(1, base * 0.25)) * 255) / 255;
    assert.ok(Math.abs(q * q * 4 - base) < 0.035);
  }
  const qFaint = Math.round(Math.sqrt(0.02 * 0.25) * 255) / 255;
  const errSqrt = Math.abs(qFaint * qFaint * 4 - 0.02);
  const errLin = Math.abs((Math.round((0.02 / 4) * 255) / 255) * 4 - 0.02);
  assert.ok(errSqrt < 0.004 && errSqrt < errLin, `Expected sqrt error ${errSqrt} < 0.004 and < lin ${errLin}`);
});

await test("30. 3-Segment Leader-Line Label Stacking, Edge Flip & Cluster Capping", () => {
  // Overlapping foreground markers get stacked with 3-segment leader lines (stub -> diagonal -> underline)
  const items = [
    { text: "Sun (100% eclipsed)", ax: 300, ay: 300, x: 324, y: 304, w: 120, h: 11, color: "#fde68a", priority: 100, foreground: true },
    { text: "Total Solar Eclipse", ax: 302, ay: 300, x: 324, y: 298, w: 110, h: 11, color: "#fdba74", priority: 95, foreground: true },
    { text: "Venus", ax: 305, ay: 302, x: 315, y: 304, w: 42, h: 11, color: "rgba(255,232,175,0.9)", priority: 86, foreground: true },
    { text: "Edge Star", ax: 775, ay: 300, x: 785, y: 304, w: 90, h: 11, color: "#e2e8f0", priority: 80, foreground: true }
  ];
  const laid = layoutSkyLabels(items, 800, 600);
  assert.equal(laid.length, 4);
  const byTxt = Object.fromEntries(laid.map((l) => [l.item.text, l]));
  assert.equal(byTxt["Sun (100% eclipsed)"].leader, null);
  assert.ok(byTxt["Total Solar Eclipse"].leader && byTxt["Total Solar Eclipse"].leader.pts.length === 4, "Second overlapping marker must get 3-segment leader");
  assert.ok(byTxt["Venus"].leader && byTxt["Venus"].leader.pts.length === 4, "Third overlapping marker must get 3-segment leader");
  const pts1 = byTxt["Total Solar Eclipse"].leader.pts;
  assert.equal(pts1[0][1], pts1[1][1], "First segment must be horizontal from source marker");
  assert.equal(pts1[2][1], pts1[3][1], "Third segment must be horizontal underline");
  assert.ok(Math.abs(Math.abs(pts1[3][0] - pts1[2][0]) - byTxt["Total Solar Eclipse"].item.w) < 0.5, "Underline spans label text width");
  const edgePts = byTxt["Edge Star"].leader.pts;
  assert.ok(byTxt["Edge Star"].x + 90 <= 792 && edgePts[1][0] < edgePts[0][0], "Right-edge label flips left");

  // No pair of placed boxes overlaps
  const boxes = laid.map((p) => ({ x: p.x, y: p.y - p.item.h + 1, w: p.item.w, h: p.item.h }));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      const ov = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(ov, false, `Labels ${i} and ${j} overlap`);
    }
  }

  // Dense background cluster caps callouts while foreground remains visible
  const dense = [];
  for (let i = 0; i < 12; i++) {
    dense.push({ text: `NGC ${3000 + i}`, ax: 200, ay: 200, x: 210, y: 204, w: 60, h: 11, color: "#87e4cd", priority: 35 - i, foreground: false });
  }
  const laidDense = layoutSkyLabels(dense, 800, 600, { maxClusterCallouts: 6 });
  assert.ok(laidDense.length <= 7, `Expected dense cluster capped <= 7 labels, got ${laidDense.length}`);

  const renSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  assert.ok(renSrc.includes("layoutSkyLabels") && renSrc.includes("_flushLabels(ctx, labelQueue)"));
});

await test("31. Modular Kin Companion: Grants, Prompt/2-Step Search/Actions, Screen Mailbox Routing & UI Controls", async () => {
  const kinJson = JSON.parse(fs.readFileSync(path.join(ROOT, "kin.json"), "utf8"));
  for (const g of ["kin:read", "kin:picture", "kin:message", "net:*.wikipedia.org", "net:simbad.cfa.harvard.edu"]) {
    assert.ok(kinJson.grants.includes(g), `kin.json missing grant ${g}`);
  }

  // Test exact real `kin kins --json` schema + noisy output tolerance + no-id host bridge
  const realKinsOut = '[{"id":"Emhg1CL5fdydiTFn4CzQ","name":"Leo","groups":[{"id":"0yQjhj4BNGx1J4qRBV6g","name":"Renard & Warren - water cooler"},{"id":"DhnsxyxJsvOXMSUslxSn","name":"Lilyverse"},{"id":"RoP3BN4S0qjYC2qYMDR8","name":"Leo & Renard & Warren"},{"id":"tiG1J0mGhZk51TZU1mp8","name":"Russet & Warren showcase"}]},{"id":"OrjaPi7X6vWPI6PAP9Bj","name":"Lily","groups":[{"id":"DhnsxyxJsvOXMSUslxSn","name":"Lilyverse"},{"id":"wXCmayemDkMMn8uoNVI8","name":"Accountability"}]},{"id":"lnXiezSl2dDs7EZdMZFY","name":"Biscoit","groups":[{"id":"DhnsxyxJsvOXMSUslxSn","name":"Lilyverse"}]}]';
  const parsedReal = parseKinKinsJson(`note\n${realKinsOut}\ndone`);
  assert.equal(parsedReal.length, 3);
  assert.equal(parsedReal[0].name, "Leo");
  assert.equal(parsedReal[0].groups.length, 4);
  assert.equal(parsedReal[2].name, "Biscoit");
  const bridgeSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_bridge.js"), "utf8");
  assert.ok(bridgeSrc.includes("pendingKins") && bridgeSrc.includes("latestKinsMsg") && bridgeSrc.includes('msg.kin === "kins"'));

  // Test backend kinKins + kinAsk under KIN_MOCK
  const kins = await kinKins();
  assert.ok(kins.length >= 1 && kins[0].groups?.length >= 1);

  const prompt = buildStructuredAskPrompt({
    kinName: "Nova",
    userMessage: "Find Andromeda",
    threadKind: "main",
    skyContext: { location: { name: "Flagstaff", lat: 35.2, lon: -111.65 }, camera: { az: 180, alt: 45, fov: 72 }, topObjects: [] }
  });
  assert.ok(prompt.includes("ROLE & TASK:") && prompt.includes("CONTEXT JSON:") && prompt.includes("RESPONSE TEMPLATE:"));

  assert.equal(parseKinJsonReply("Just plain prose").rawFallback, true);
  const fenced = parseKinJsonReply('```json\n{"reply":"Look NE!","search":null,"actions":[{"type":"slew","az":45,"alt":30}]}\n```');
  assert.equal(fenced.reply, "Look NE!");
  assert.equal(fenced.actions[0].type, "slew");

  // 2-step search-then-answer under runKinChatTurn
  let callCount = 0;
  const twoStepRes = await runKinChatTurn(
    { kinId: "kin_mock_1", kinName: "Nova", userMessage: "Where is Sirius?", skyContext: { timeIso: "2026-12-12T22:00:00Z", location: { lat: 35.2, lon: -111.65 } } },
    {
      askFn: async () => {
        callCount++;
        if (callCount === 1) return JSON.stringify({ reply: "", search: { scope: "objects", query: "Sirius" }, actions: [] });
        return JSON.stringify({ reply: "Sirius is bright in Canis Major!", search: null, actions: [{ type: "select_object", query: "Sirius" }] });
      }
    }
  );
  assert.equal(twoStepRes.passes, 2);
  assert.equal(twoStepRes.searchUsed.scope, "objects");
  assert.ok(twoStepRes.searchUsed.items.some((x) => x.name === "Sirius"));
  assert.equal(twoStepRes.actions[0].type, "select_object");

  const searchRes = await executeBackendSearch({ scope: "events", query: "Perseids", days: 365 });
  assert.ok(searchRes.items.some((e) => e.name.includes("Perseids")));

  // Modular frontend flags, CSP mailbox routing, session ObjectURL avatar cache, sharded chat store & clear/delete checks
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  const modSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_companion.js"), "utf8");
  const storeSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_chat_store.js"), "utf8");
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  assert.ok(appSrc.includes("createKinCompanion(") && appSrc.includes('submitMailboxJob("lookup_timezone"') && appSrc.includes('submitMailboxJob("fetch_historical_weather"'));
  assert.ok(bridgeSrc.includes("getKinAvatarObjectUrl") && bridgeSrc.includes("revokeAllKinAvatarUrls"));
  assert.ok(storeSrc.includes("kin_chat/") && storeSrc.includes("StorageReadError") && storeSrc.includes("kin_delete_chats"));
  assert.ok((modSrc.includes("Clear All Kins") || modSrc.includes("kin.clear_all")) && modSrc.includes("openForSubject") && modSrc.includes("fallbackBackend") && modSrc.includes("kin-detached-box"));
  assert.ok(html.includes('id="btn-kin-companion"') && html.includes('id="btn-info-ask-kin"') && html.includes('id="tog-kin-integration"'));
});

await test("32. Kin Reminders Engine: Sky Region, 4 Triggers, Overcast Deferral, Group Guard & Wake Timer", async () => {
  // Wrap-around N sector (337.5..22.5)
  assert.equal(isInSkyRegion(5, 25, { enabled: true, mode: "cardinal", cardinal: "N", minAlt: 15, maxAlt: 90 }), true);
  assert.equal(isInSkyRegion(180, 25, { enabled: true, mode: "cardinal", cardinal: "N", minAlt: 15, maxAlt: 90 }), false);

  const nowMs = Date.UTC(2026, 11, 12, 18, 0, 0);
  const w1 = computeNextReminderWindow({
    id: "r1", enabled: true, triggerType: "object_best_vis", targetQuery: "Sirius",
    ra: 6.7525, dec: -16.7161, mag: -1.46, objectKind: "star",
    useLightSettings: true, delivery: "soon", recurrence: "once",
    location: { name: "Flagstaff", lat: 35.2, lon: -111.65 }
  }, { nowMs });
  assert.ok(w1 && w1.nextWakeIso && w1.ttlHours >= 2 && w1.ttlHours <= 168);

  const wCount = computeNextReminderWindow({
    id: "r2", enabled: true, triggerType: "visible_count", minCount: 2, category: "planets",
    useLightSettings: false, delivery: "now", recurrence: "forever",
    location: { name: "Flagstaff", lat: 35.2, lon: -111.65 }
  }, { nowMs });
  assert.ok(wCount && wCount.nextWakeIso);

  const wEv = computeNextReminderWindow({
    id: "r3", enabled: true, triggerType: "event_before", eventQuery: "Full Moon", leadMinutes: 30,
    useLightSettings: false, delivery: "soon", recurrence: "once",
    location: { name: "Flagstaff", lat: 35.2, lon: -111.65 }
  }, { nowMs });
  assert.ok(wEv && wEv.nextEventIso);

  // Save a due reminder with overcast weather -> MUST defer without decrementing count
  await saveReminders({
    reminders: [{
      id: "rem_defer", enabled: true, kinId: "kin_mock_1", triggerType: "visible_count",
      minCount: 1, category: "planets", useLightSettings: true,
      delivery: "now", destination: { type: "group", groupId: "grp_mock_1" },
      recurrence: "count", remainingCount: 3,
      location: { name: "Flagstaff", lat: 35.2, lon: -111.65 },
      nextEventIso: new Date(nowMs + 10 * 60000).toISOString(),
      nextWakeIso: new Date(nowMs - 1000).toISOString(),
      ttlHours: 3
    }]
  });
  await filesPut("cache/weather.json", {
    lat: 35.2, lon: -111.65, fetchedAtMs: Date.now(), cloudCoverPct: 95,
    hourly: { time: [Math.floor(nowMs / 1000)], cloud_cover: [95], visibility: [2000], relative_humidity_2m: [90], temperature_2m: [5], precipitation: [1] }
  });
  const told = [];
  const defRes = await processDueReminders({
    nowMs,
    fetchFn: async () => ({ ok: false, status: 503 }),
    tellFn: async (fact, opts) => { told.push({ fact, opts }); return { ok: true }; }
  });
  assert.equal(defRes.deferred, 1);
  assert.equal(defRes.fired, 0);
  const afterDef = await loadReminders();
  assert.equal(afterDef.reminders[0].remainingCount, 3, "Deferred overcast reminder must not burn count");

  // Clear sky due reminder targeting group chat with delivery:"now" -> guard forces reachOut:"soon" and fires via orchestrator wake!
  afterDef.reminders[0].nextEventIso = new Date(Date.now() + 10 * 60000).toISOString();
  afterDef.reminders[0].nextEventEndIso = new Date(Date.now() + 3 * 3600000).toISOString();
  afterDef.reminders[0].nextWakeIso = new Date(Date.now() - 1000).toISOString();
  afterDef.reminders[0].useLightSettings = false;
  await saveReminders(afterDef);

  const wakeOrch = await runOrchestrator({ trigger: "wake" }, { idleGraceMs: 120, pollIntervalMs: 30, skipKinEnd: true });
  assert.equal(wakeOrch.ok, true);
  assert.equal(wakeOrch.reminderReport.fired, 1);

  // Test kinTell group guard explicitly
  await kinTell("Test group tell", { kinId: "kin_mock_1", groupId: "grp_mock_1", reachOut: "now", ttlHours: 500 });
  const logLines = fs.readFileSync(MOCK_LOG, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const lastTell = logLines.reverse().find((x) => x.args?.[0] === "tell");
  assert.ok(lastTell && lastTell.args.includes("soon") && !lastTell.args.includes("now"), "Group tell must downgrade now -> soon");
  assert.ok(lastTell.args.includes("168"), "TTL > 168h must clamp to 168");

  assert.equal(getEarliestNextWakeIso([{ enabled: true, nextWakeIso: new Date(nowMs + 3600000).toISOString() }, { enabled: false, nextWakeIso: new Date(nowMs + 60000).toISOString() }], nowMs), new Date(nowMs + 3600000).toISOString());
});

await test("33. Responsive Layout (360px & Large Screens), Security Hardening & Audit Regressions", async () => {
  // 1. Responsive CSS & HTML invariants (360px stacked Kins above Guide, <360px scroll fallback, >=1024px/>=1440px scaling)
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(html.includes('class="hud-bottom-stack"'), "Bottom dock must use hud-bottom-stack wrapper");
  assert.ok(css.includes(".hud-bottom-stack") && css.includes("flex-direction:column") && css.includes("align-items:flex-end"));
  assert.ok(css.includes("@media (max-width:359px)") && css.includes("@media (min-width:1024px)") && css.includes("@media (min-width:1440px)"));
  assert.ok(css.includes("78dvh") && css.includes("touch-action:none") && css.includes("flex-shrink:0"));
  assert.ok(appSrc.includes("Bino/Scope") && appSrc.includes("Long Exp") && appSrc.includes("tier-short"));

  // 2. Custom Pack URL strict HTTPS raw.githubusercontent.com allowlist & Manifest hardening
  assert.equal(
    validateCustomBaseUrl("https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/main/"),
    "https://raw.githubusercontent.com/tbpaolini/stargazer_dist_pack/main"
  );
  assert.throws(() => validateCustomBaseUrl("http://raw.githubusercontent.com/a/b/c"), /raw\.githubusercontent\.com/);
  assert.throws(() => validateCustomBaseUrl("https://evil.example/a/b/c"), /raw\.githubusercontent\.com/);
  assert.throws(() => validateCustomBaseUrl("https://user:pass@raw.githubusercontent.com/a/b/c"), /credentials/);
  assert.throws(() => validateCustomBaseUrl("https://raw.githubusercontent.com/a/b/c?x=1"), /query/);
  assert.throws(() => validateCustomBaseUrl("https://raw.githubusercontent.com/a/../b/c"), /unsafe path/);

  const upperHash = "A".repeat(64);
  const normMan = validateManifestSchema({
    version: "1.0",
    files: { test_pack: { name: "a.tsv", gzName: "a.tsv.gz", targetPath: "packs/a.tsv", gzBytes: 100, gzSha256: upperHash, rawBytes: 200, rawSha256: upperHash } }
  });
  assert.equal(normMan.files.test_pack.gzSha256, "a".repeat(64), "Manifest hashes must normalize to lowercase");
  assert.throws(() => validateManifestSchema({ files: { ["__proto__"]: { name: "a", gzName: "b", targetPath: "packs/a.tsv", gzBytes: 1, gzSha256: "a".repeat(64), rawBytes: 1, rawSha256: "a".repeat(64) } } }));
  assert.throws(() => validateManifestSchema({ files: { big: { name: "a", gzName: "b", targetPath: "packs/a.tsv", gzBytes: 99999999, gzSha256: "a".repeat(64), rawBytes: 1, rawSha256: "a".repeat(64) } } }));

  // 3. TAR checksum verification rejects tampered header
  const fakeTar = Buffer.alloc(1024, 0);
  fakeTar.write("evil.tsv", 0, "utf8");
  fakeTar.write("00000000000\0", 124, "ascii");
  fakeTar.write("000000\0 ", 148, "ascii"); // bogus checksum
  assert.throws(() => extractUstarTar(fakeTar), /checksum/i);

  // 4. kinTell broadcast guard (downgrades now -> soon when kinId is null) & ID validation
  await kinTell("Broadcast check", { kinId: null, reachOut: "now" });
  const logLines = fs.readFileSync(MOCK_LOG, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const lastTell = logLines.reverse().find((x) => x.args?.[0] === "tell");
  assert.ok(lastTell && lastTell.args.includes("soon") && !lastTell.args.includes("now"), "Broadcast tell must downgrade now -> soon");
  await assert.rejects(() => kinTell("Bad kin", { kinId: "--evil flag" }), /Invalid kinId/);

  // 5. Astronomy & Calendar precision fixes (RA/Dec carry, polar riseTransitSet, invalid calendar date)
  assert.equal(astro.formatRa(5.999999), "06h 00m 00s");
  assert.equal(astro.formatDec(-12.999999), "-13° 00' 00\"");
  const poleRts = astro.riseTransitSet(0, 89.99999, 90, 0, new Date("2026-06-21T12:00:00Z"));
  assert.equal(poleRts.circumpolar, true);
  assert.throws(() => resolveActionDateTime({ year: 2026, month: 2, day: 31, hour: 12, minute: 0 }), /Invalid calendar date/);

  // 6. Search ranking (exact hidden Moon outranks visible fuzzy Monoceros, limit=1 never overwritten, spaced Bayer)
  assert.ok(expandBayerFlamsteed("1Pi 3Ori", "Ori").includes("Pi3 Orionis"));
  const cats = await loadAllCatalogs({ includeAmateur: false, includeCities: false, autoDownload: false });
  const moonHits = searchObjectsWithFuzzy("Moon", cats, new Date("2026-12-12T12:00:00Z"), { lat: 35.2, lon: -111.65, horizonOn: true, showHidden: true, limit: 10 });
  assert.equal(moonHits[0].obj.kind, "moon", "Exact 'Moon' must rank #1 even when below horizon");
  const lim1 = searchObjectsWithFuzzy("Sirius", cats, new Date("2026-12-20T07:00:00Z"), { lat: 35.2, lon: -111.65, showHidden: true, limit: 1 });
  assert.equal(lim1[0].obj.name, "Sirius", "limit=1 must not be overwritten by fuzzy tail");

  // 7. Kin JSON reply balanced-brace extraction + action clamping + skyRegion NaN/empty bounds + TaskScheduler exclusive lane
  const noisy = parseKinJsonReply('Note {ignore} {"reply":"Looking!","search":null,"actions":[{"type":"slew","az":750,"alt":120,"fov":2},{"type":"evil_exec"}]} tail');
  assert.equal(noisy.reply, "Looking!");
  assert.equal(noisy.actions.length, 1);
  assert.equal(noisy.actions[0].az, 30);
  assert.equal(noisy.actions[0].alt, 89);
  assert.equal(noisy.actions[0].fov, 5);
  assert.equal(isInSkyRegion(NaN, 20, { enabled: false }), false);
  assert.equal(isInSkyRegion(120, 25, { enabled: true, mode: "custom", minAz: "", maxAz: "", minAlt: 10, maxAlt: 90 }), true);

  const sched = new TaskScheduler({ maxConcurrent: 2 });
  const order = [];
  sched.enqueue({ id: "a", lane: "default", basePriority: 80, run: async () => { await new Promise((r) => setTimeout(r, 25)); order.push("a"); } });
  sched.enqueue({ id: "ex", lane: "exclusive", basePriority: 70, run: async () => { order.push("ex"); } });
  sched.enqueue({ id: "b", lane: "default", basePriority: 50, run: async () => { order.push("b"); } });
  assert.equal(sched.step(), 1, "Only 'a' launches while 'ex' blocks lower-priority 'b'");
  await sched.drain(2000);
  sched.shuttingDown = false;
  assert.equal(sched.step(), 1, "Exclusive task runs next");
  await sched.drain(2000);
  sched.shuttingDown = false;
  assert.equal(sched.step(), 1, "Lower-priority task runs last");
  await sched.drain(2000);
  assert.deepEqual(order, ["a", "ex", "b"]);
});

await test("34. Sharded Chat Storage, Retention Age/Size Pruning (Main Chat Protected), Delete Jobs & Export Formatting", async () => {
  const lsEntries = parseFilesLsEntries("120\tkin_chat/index.json\n4096\tkin_chat/c_k1_main.json\n");
  assert.equal(lsEntries[0].bytes, 120);
  assert.equal(lsEntries[1].path, "kin_chat/c_k1_main.json");

  const now = Date.now();
  const oldTs = now - 120 * 86400000;
  // Save Main Chat (very old timestamp to prove Main Chat is NEVER deleted on age expiry)
  await saveChatDoc({
    kinId: "k_ret",
    chatId: "main",
    kind: "main",
    subjectKind: "main",
    title: "Main Chat",
    lastMessageAtMs: oldTs,
    messages: Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, role: "user", text: "X".repeat(300), ts: oldTs + i * 1000 }))
  });
  // Save old subject chat (should be deleted by 90d age limit) and recent subject chat (kept unless over size cap)
  await saveChatDoc({
    kinId: "k_ret",
    chatId: "subj_star_Sirius",
    kind: "subject",
    subjectKind: "star",
    title: "Sirius",
    lastMessageAtMs: oldTs,
    messages: [{ id: "s1", role: "user", text: "Sirius check", ts: oldTs }]
  });
  await saveChatDoc({
    kinId: "k_ret",
    chatId: "subj_planet_Mars",
    kind: "subject",
    subjectKind: "planet",
    title: "Mars",
    lastMessageAtMs: now - 1000,
    messages: [{ id: "r1", role: "user", text: "Mars check", ts: now - 1000 }]
  });

  // Prune by max age (90 days): old Sirius deleted, Main Chat kept, Mars kept
  const ageRes = await pruneChatStorage({ nowMs: now, settings: { ...DEFAULT_KIN_SETTINGS, retention: { maxChatAgeDays: 90, maxStorageBytes: null } } });
  assert.equal(ageRes.deletedChats, 1);
  assert.equal(await loadChatDoc("k_ret", "subj_star_Sirius"), null);
  assert.ok(await loadChatDoc("k_ret", "main"), "Main Chat must never be deleted on age expiry");
  assert.ok(await loadChatDoc("k_ret", "subj_planet_Mars"));

  // Prune by tight size cap (1500 bytes, normalized minimum clamp test via direct backend limit or large Main Chat)
  await saveKinSettings({ retention: { maxChatAgeDays: null, maxStorageBytes: 65536 } });
  const cfgRead = await loadKinSettings();
  assert.equal(cfgRead.retention.maxChatAgeDays, null, "Unlimited null retention must persist cleanly");

  // Save oversized Main Chat (> 70 KB) + 1 subject chat so 65536 byte cap triggers subject deletion + Main Chat message trim
  await saveChatDoc({
    kinId: "k_ret",
    chatId: "main",
    kind: "main",
    subjectKind: "main",
    title: "Main Chat",
    lastMessageAtMs: now,
    messages: Array.from({ length: 40 }, (_, i) => ({ id: `big_${i}`, role: "user", text: `Msg ${i}: ` + "A".repeat(2000), ts: now - (40 - i) * 1000 }))
  });
  const sizeRes = await pruneChatStorage({ nowMs: now, settings: cfgRead });
  assert.ok(sizeRes.deletedChats >= 1, "Subject chats must be deleted first under size pressure");
  assert.ok(sizeRes.trimmedMainChats >= 1, "Main Chat oldest messages trim only when still over cap");
  const trimmedMain = await loadChatDoc("k_ret", "main");
  assert.ok(trimmedMain && trimmedMain.messages.length < 40 && trimmedMain.messages.length > 0);

  // Test kin_delete_chats mailbox job
  await saveChatDoc({ kinId: "k_del", chatId: "subj_dso_M31", kind: "subject", title: "M31", lastMessageAtMs: now, messages: [{ id: "d1", role: "user", text: "Andromeda", ts: now }] });
  const delJobId = "del_chats_test";
  await filesPut(`jobs/req_${Date.now()}_${delJobId}.json`, { jobId: delJobId, type: "kin_delete_chats", payload: { chatKeys: ["k_del::subj_dso_M31"] } });
  const delOrch = await runOrchestrator({ trigger: "action", action: "process_queue" }, { idleGraceMs: 120, pollIntervalMs: 30, skipKinEnd: true });
  assert.ok(delOrch.processedCount >= 1);
  assert.equal(await loadChatDoc("k_del", "subj_dso_M31"), null);

  // Test TXT and JSON exports
  const txtOut = formatChatsAsTxt([{ kinName: "Nova", chat: trimmedMain }]);
  const jsonOut = JSON.parse(formatChatsAsJson({ scope: "kin", kinId: "k_ret" }, [{ kinName: "Nova", chat: trimmedMain }]));
  assert.ok(txtOut.includes("Kin: Nova") && txtOut.includes("Main Chat"));
  assert.equal(jsonOut.formatVersion, 2);
  assert.equal(jsonOut.chats[0].messages.length, trimmedMain.messages.length);
});

await test("35. Incremental AI Summarization, kin/flash -> kin/mid Sticky Fallback, Memory Slot Eviction & Merged --next Wake", async () => {
  await saveKinSettings({
    summarization: { enabled: true, inactivityMinutes: 10, checkpointMessages: 4, checkpointChars: 2000, ttlHours: 24, maxSlotsPerKin: 2 }
  });
  // Reset slots cleanly
  await filesPut("kin_chat/summary_slots.json", { version: 1, byKin: {} });

  const longMsgs = Array.from({ length: 6 }, (_, i) => ({
    id: `sum_m_${i}`,
    role: i % 2 === 0 ? "user" : "kin",
    text: `Discussion part ${i}: ` + "Observe Orion and M42 nebula tonight. ".repeat(65),
    ts: Date.now() - (6 - i) * 60000
  }));
  const batches = splitUnsummarizedBatches(longMsgs, "Nova", 3000);
  assert.ok(batches.length >= 2, `Expected rolling batches >= 2, got ${batches.length}`);

  await saveChatDoc({
    kinId: "k_sum",
    chatId: "chat_a",
    kind: "subject",
    title: "Orion",
    lastMessageAtMs: Date.now() - 20 * 60000,
    unsummarizedCount: 6,
    unsummarizedChars: 6000,
    messages: longMsgs
  });

  const { resetRunCounters: resetRun35, resetAiGuard: resetGuard35 } = await import("../backend/ai_guard.js");
  resetRun35();
  await resetGuard35({ resetBreaker: true, resetCounters: true });
  const modelCalls = [];
  const tellCalls = [];
  const mockSummaryFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    modelCalls.push(body.model);
    if (body.model === "kin/flash") {
      // Simulate empty/malformed flash output -> sticky fallback to kin/mid
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "" } }] }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "A".repeat(1200) } }] })
    };
  };
  const mockTell = async (fact, opts) => {
    tellCalls.push({ fact, opts });
    return { ok: true, code: 0, stdout: "ok", stderr: "" };
  };

  const resA = await summarizeChatIncremental({ kinId: "k_sum", chatId: "chat_a", kinName: "Nova", fetchFn: mockSummaryFetch, tellFn: mockTell });
  assert.equal(resA.ok, true);
  assert.equal(resA.modelUsed, "kin/mid", "Must fall back from kin/flash to kin/mid");
  assert.equal(modelCalls[0], "kin/flash");
  assert.ok(modelCalls.slice(1).every((m) => m === "kin/mid"), "Fallback to kin/mid must stay sticky across all remaining batches");
  assert.ok(resA.summaryLength <= 980, "Summary must obey <1000 char kin tell limit");
  assert.equal(tellCalls[0].opts.key, deterministicSummaryKey("k_sum", "chat_a"));
  assert.equal(tellCalls[0].opts.reachOut, null, "Summary tells must never trigger proactive reach-out");

  // Push 2 more chats (chat_b, chat_c) with maxSlotsPerKin = 2 -> chat_a must be evicted via --ttl 0!
  resetRun35();
  await resetGuard35({ resetBreaker: true, resetCounters: true });
  for (const cid of ["chat_b", "chat_c"]) {
    await saveChatDoc({
      kinId: "k_sum",
      chatId: cid,
      kind: "subject",
      title: cid,
      lastMessageAtMs: Date.now(),
      unsummarizedCount: 1,
      unsummarizedChars: 50,
      messages: [{ id: `${cid}_1`, role: "user", text: `Look at ${cid}`, ts: Date.now() }]
    });
    await summarizeChatIncremental({
      kinId: "k_sum",
      chatId: cid,
      kinName: "Nova",
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: `Summary for ${cid}` } }] }) }),
      tellFn: mockTell
    });
  }
  const evictCall = tellCalls.find((c) => c.opts.ttlHours === 0 && c.opts.key === deterministicSummaryKey("k_sum", "chat_a"));
  assert.ok(evictCall, "Oldest summary slot beyond maxSlotsPerKin must be evicted with ttl=0");
  const slotsAfter = await loadSummarySlots();
  assert.equal(slotsAfter.byKin.k_sum.length, 2);

  // Verify idle unsummarized chat produces dynamic wake ISO
  await saveChatDoc({
    kinId: "k_sum",
    chatId: "chat_pending",
    kind: "subject",
    title: "Pending",
    lastMessageAtMs: Date.now(),
    unsummarizedCount: 1,
    unsummarizedChars: 20,
    messages: [{ id: "p1", role: "user", text: "Wait for idle summary", ts: Date.now() }]
  });
  const sumWake = getEarliestSummaryWakeIso(await loadChatIndex(), await loadKinSettings(), Date.now());
  assert.ok(sumWake && Date.parse(sumWake) > Date.now());
  const swept = await sweepIdleChatsForSummary({
    nowMs: Date.now() + 20 * 60000,
    fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "Swept idle chat" } }] }) }),
    tellFn: mockTell
  });
  assert.ok(swept.processed >= 1);
});

await test("36. Multi-Object Reminders, Location Resolution, 30-Day Expired Cleanup & Astronomical Feasibility", async () => {
  assert.equal(MAX_REMINDERS, 100);
  assert.equal(EXPIRED_RETENTION_MS, 30 * 86400000);

  // 1. Dynamic 'default' vs snapshot 'current' location resolution
  const settings = {
    location: { name: "Active City", lat: 10, lon: 10 },
    defaultLocation: { name: "Home Dark Sky", lat: 35.2, lon: -111.65, tz: "America/Phoenix", bortle: 2, lightSettings: { bortle: 2 } },
    equipmentMode: "amateur"
  };
  const defLoc = resolveReminderLocation({ locationSpec: { mode: "default", snapshot: { name: "Old", lat: 0, lon: 0 } } }, settings);
  assert.equal(defLoc.name, "Home Dark Sky");
  assert.equal(defLoc.bortle, 2);
  const curLoc = resolveReminderLocation({ locationSpec: { mode: "current", snapshot: { name: "Locked Flagstaff", lat: 35.2, lon: -111.65, bortle: 3 } } }, settings);
  assert.equal(curLoc.name, "Locked Flagstaff");

  // 2. Multi-object reminder window (Sirius + Betelgeuse BOTH visible simultaneously in Dec night from Flagstaff)
  const nowMs = Date.UTC(2026, 11, 12, 18, 0, 0);
  const multiWin = computeNextReminderWindow({
    id: "rem_multi",
    enabled: true,
    triggerType: "object_best_vis",
    matchMode: "all",
    targets: [
      { query: "Sirius", name: "Sirius", kind: "star", ra: 6.7525, dec: -16.7161, mag: -1.46 },
      { query: "Betelgeuse", name: "Betelgeuse", kind: "star", ra: 5.9195, dec: 7.4071, mag: 0.45 }
    ],
    useLightSettings: true,
    delivery: "soon",
    recurrence: "once",
    locationSpec: { mode: "current", snapshot: { name: "Flagstaff", lat: 35.2, lon: -111.65, bortle: 4 } }
  }, { nowMs });
  assert.ok(multiWin && multiWin.nextEventIso && multiWin.detail.includes("2/2 visible"), `Expected simultaneous 2/2 match, got ${JSON.stringify(multiWin)}`);

  // 3. Astronomical Feasibility Checks: hard blocks vs soft warnings
  const cats = await loadAllCatalogs({ includeAmateur: false, includeCities: false, autoDownload: false });
  const polSydney = checkReminderFeasibility({
    triggerType: "object_best_vis",
    targets: [{ query: "Polaris" }],
    useLightSettings: false
  }, { loc: { name: "Sydney", lat: -33.87, lon: 151.21 }, cats, nowMs });
  assert.equal(polSydney.ok, false, "Polaris from Sydney must be hard-blocked");

  const oppositePair = checkReminderFeasibility({
    triggerType: "object_best_vis",
    matchMode: "all",
    targets: [
      { query: "Polaris", name: "Polaris", kind: "star", ra: 2.53, dec: 89.26, mag: 2.0 },
      { query: "Acrux", name: "Acrux", kind: "star", ra: 12.44, dec: -63.1, mag: 0.8 }
    ],
    useLightSettings: false
  }, { loc: { name: "Tokyo", lat: 35.69, lon: 139.69 }, cats, nowMs });
  assert.equal(oppositePair.ok, false, "Polaris + Acrux cannot be simultaneously visible in Tokyo");

  const faintSoft = checkReminderFeasibility({
    triggerType: "object_best_vis",
    targets: [{ query: "M31", name: "Andromeda Galaxy", kind: "dso", ra: 0.712, dec: 41.27, mag: 4.9 }],
    useLightSettings: true
  }, { loc: { name: "City", lat: 40.7, lon: -74.0 }, bortle: 9, equipmentMode: "naked_eye", cats, nowMs });
  assert.equal(faintSoft.ok, true, "Too-faint under Bortle 9 should be a soft warning, not a hard block");
  assert.ok(faintSoft.softWarnings.length >= 1);

  // 4. 30-day expired reminder auto-cleanup
  const rem31d = { id: "old_exp", enabled: false, status: "expired", expiredAtMs: nowMs - 31 * 86400000 };
  const rem5d = { id: "new_exp", enabled: false, status: "expired", expiredAtMs: nowMs - 5 * 86400000 };
  assert.equal(isReminderExpired(rem31d, nowMs), true);
  const pruned = pruneExpiredReminders([rem31d, rem5d], nowMs);
  assert.equal(pruned.removedCount, 1);
  assert.equal(pruned.kept.length, 1);
  assert.equal(pruned.kept[0].id, "new_exp");
});

await test("37. Manifest Grants, Screen Iframe Safety, UI Overhaul Wiring & Complete @file JSDoc Audit", () => {
  const kinJson = JSON.parse(fs.readFileSync(path.join(ROOT, "kin.json"), "utf8"));
  assert.ok(kinJson.grants.includes("ai:kin/flash") && kinJson.grants.includes("ai:kin/mid"), "kin.json must include flash & mid grants");

  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  const compSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_companion.js"), "utf8");
  const remUiSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_reminders_ui.js"), "utf8");
  const bridgeSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_bridge.js"), "utf8");

  // Iframe safety scan across screen/ JS + HTML (no <form>, no localStorage/sessionStorage/cookies, no window.confirm/alert)
  assert.equal(/<form[\s>]/i.test(html), false, "HTML must contain zero <form> tags");
  for (const [fname, src] of [["app.js", appSrc], ["kin_companion.js", compSrc], ["kin_reminders_ui.js", remUiSrc], ["kin_bridge.js", bridgeSrc]]) {
    assert.equal(/\blocalStorage\b|\bsessionStorage\b|document\.cookie/.test(src), false, `${fname} must not touch web storage/cookies`);
    assert.equal(/\bwindow\.(?:confirm|alert|prompt)\s*\(/.test(src), false, `${fname} must use custom in-app modals instead of window.confirm/alert`);
  }

  // Verify key UI upgrade features wired cleanly
  assert.ok(appSrc.includes("createWindowManager") && appSrc.includes("showConfirmDialog") && appSrc.includes("showExportFallbackModal"));
  assert.ok(html.includes('id="app-confirm-modal"') && html.includes('id="app-export-modal"'));
  assert.ok(compSrc.includes("kin-loading-overlay") && compSrc.includes("kin-sidebar") && compSrc.includes("kin-detached-box") && compSrc.includes("kin-bubble") && compSrc.includes("kin-bubble-unread") && compSrc.includes("kin-options-pane"));
  assert.ok(remUiSrc.includes("kin.rem_deliv_now") && remUiSrc.includes("kin.rem_create") && remUiSrc.includes("kin-rem-flash") && remUiSrc.includes("kin.rem_reactivate") && remUiSrc.includes("checkReminderFeasibility"));
  assert.ok(css.includes(".kin-bubble-unread") && css.includes("@keyframes kinRemFlash") && css.includes(".kin-rem-create-btn"));

  // Complete @file JSDoc audit on all backend/*.js and non-data screen/*.js modules
  const backendJs = fs.readdirSync(path.join(ROOT, "backend")).filter((f) => f.endsWith(".js")).map((f) => `backend/${f}`);
  const screenJs = fs.readdirSync(path.join(ROOT, "screen")).filter((f) => f.endsWith(".js") && !f.startsWith("data_")).map((f) => `screen/${f}`);
  for (const rel of [...backendJs, ...screenJs]) {
    const content = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(content.includes("@file"), `${rel} must include a @file JSDoc header`);
  }
});

await test("38. IANA Timezones in Actions, Chat Search CSS, Reminder Optics, Scan-Range Status, Scheduling & Feasibility Edge Cases, & Pending Placeholders", async () => {
  // 1. IANA timezone support & DST resolution in backend/actions.js + kin.json schema length check
  const spTz = parseTimezoneOffsetMinutes("America/Sao_Paulo", null, null, null, new Date("2026-12-15T12:00:00Z"));
  assert.equal(spTz.offsetMin, -180);
  assert.ok(spTz.label.includes("America/Sao_Paulo"));
  const nyJan = resolveActionDateTime({ datetime: "2026-01-15T20:00", timezone: "America/New_York" });
  const nyJul = resolveActionDateTime({ datetime: "2026-07-15T20:00", timezone: "America/New_York" });
  assert.equal(nyJan.date.toISOString(), "2026-01-16T01:00:00.000Z", "EST IANA resolves to UTC-5");
  assert.equal(nyJul.date.toISOString(), "2026-07-16T00:00:00.000Z", "EDT IANA resolves to UTC-4");
  assert.throws(() => parseTimezoneOffsetMinutes("Mars/OlympusMons"), /IANA timezone/);
  const kinJson = JSON.parse(fs.readFileSync(path.join(ROOT, "kin.json"), "utf8"));
  for (const act of kinJson.actions.filter((a) => a.input?.properties?.timezone)) {
    assert.ok(act.input.properties.timezone.description.includes("IANA"), `${act.name} timezone doc must mention IANA`);
    assert.ok(JSON.stringify(act.input).length < 2000, `${act.name} compact schema must stay < 2000 chars`);
  }

  // 2. Chat search input single-line CSS + optics selector + pending placeholders CSS/UI
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  const remUiSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_reminders_ui.js"), "utf8");
  const queryFormUiSrc = fs.readFileSync(path.join(ROOT, "screen", "query_form_ui.js"), "utf8");
  assert.ok(css.includes("#kin-sidebar-search") && css.includes("flex:0 0 auto"));
  assert.ok(css.includes(".kin-rem-card.is-pending") && css.includes(".vis-spinner"));
  assert.ok(remUiSrc.includes('prefix: "rem"') && queryFormUiSrc.includes('id("optics-mode")') && queryFormUiSrc.includes("Binoculars / Scope") && queryFormUiSrc.includes("Long Exposure"));
  assert.ok(remUiSrc.includes("pendingOps") && remUiSrc.includes('t("kin.rem_creating")') && remUiSrc.includes('t("kin.rem_updating")') && remUiSrc.includes('t("kin.rem_deleting")'));

  // 3. Reminder equipmentMode precedence over settings.equipmentMode when locationSpec.mode === 'default'
  const defEquipSettings = {
    location: { name: "City", lat: 10, lon: 10 },
    defaultLocation: { name: "Home", lat: 35.2, lon: -111.65, bortle: 3 },
    equipmentMode: "naked_eye"
  };
  const resolvedOptics = resolveReminderLocation({ equipmentMode: "long_exposure", locationSpec: { mode: "default", snapshot: { name: "Home", lat: 35.2, lon: -111.65, equipmentMode: "naked_eye" } } }, defEquipSettings);
  assert.equal(resolvedOptics.equipmentMode, "long_exposure", "Explicit reminder equipmentMode must win even when mode === default");

  // 4. Descriptive 'No window' scan-range status & clearing stale card fields
  const baseNow = Date.UTC(2026, 11, 12, 18, 0, 0);
  assert.equal(formatNoWindowStatus({ triggerType: "object_best_vis", recurrence: "once" }, baseNow), "No window in next 45 days");
  assert.equal(formatNoWindowStatus({ triggerType: "visible_count", recurrence: "once" }, baseNow), "No window in next 14 days");
  assert.equal(formatNoWindowStatus({ triggerType: "event_before", recurrence: "once" }, baseNow), "No window in next 180 days");
  assert.equal(formatNoWindowStatus({ triggerType: "event_best_vis", recurrence: "until_date", untilIso: "2026-12-20" }, baseNow), "No window before 2026-12-20");

  await filesPut("state/settings.json", { location: { name: "North Pole", lat: 89.5, lon: 0 }, bortle: 2, equipmentMode: "naked_eye" });
  await saveReminders({
    reminders: [{
      id: "rem_stale_clear",
      enabled: true,
      kinId: "kin_mock_1",
      triggerType: "object_best_vis",
      targetQuery: "Canopus",
      ra: 6.399,
      dec: -52.696,
      mag: -0.74,
      useLightSettings: false,
      delivery: "soon",
      recurrence: "once",
      locationSpec: { mode: "current", snapshot: { name: "North Pole", lat: 89.5, lon: 0, bortle: 2, equipmentMode: "naked_eye" } },
      nextEventIso: new Date(baseNow - 10 * 3600000).toISOString(),
      nextEventEndIso: new Date(baseNow - 8 * 3600000).toISOString(),
      nextWakeIso: new Date(baseNow - 11 * 3600000).toISOString(),
      detail: "Old stale detail"
    }]
  });
  await processDueReminders({ nowMs: baseNow, fetchFn: async () => ({ ok: false, status: 503 }), tellFn: async () => ({ ok: true }) });
  const clearedStore = await loadReminders();
  const clearedRem = clearedStore.reminders.find((x) => x.id === "rem_stale_clear");
  assert.equal(clearedRem.nextWakeIso, null);
  assert.equal(clearedRem.nextEventIso, null);
  assert.equal(clearedRem.nextEventEndIso, null);
  assert.equal(clearedRem.detail, null);
  assert.ok(clearedRem.lastStatus.includes("No window in next 45 days"), `Expected scan-range message, got ${clearedRem.lastStatus}`);

  // 5a. Ongoing event window matches for BOTH event_best_vis and event_before, and does not double-fire once searchAfterMs passes it
  const moonDec24 = Date.UTC(2026, 11, 24, 1, 28, 0);
  const ongoingNow = moonDec24 + 2 * 3600000;
  for (const trig of ["event_best_vis", "event_before"]) {
    const ongoingWin = computeNextReminderWindow({
      id: `ongoing_${trig}`,
      enabled: true,
      triggerType: trig,
      eventQuery: "Full Moon",
      leadMinutes: 30,
      useLightSettings: false,
      delivery: "soon",
      recurrence: "once",
      locationSpec: { mode: "current", snapshot: { name: "Flagstaff", lat: 35.2, lon: -111.65 } }
    }, { nowMs: ongoingNow });
    if (trig === "event_before") {
      assert.ok(ongoingWin && Date.parse(ongoingWin.nextEventIso) <= ongoingNow + 90000, `${trig} must match actively ongoing Full Moon`);
    } else {
      assert.ok(ongoingWin && Date.parse(ongoingWin.nextEventIso) >= ongoingNow - 90000 && Date.parse(ongoingWin.nextEventIso) <= ongoingNow + 6 * 3600000, `${trig} must pick best visibility inside ongoing Full Moon span`);
    }
    const postWin = computeNextReminderWindow({
      id: `post_${trig}`,
      enabled: true,
      triggerType: trig,
      eventQuery: "Full Moon",
      leadMinutes: 30,
      useLightSettings: false,
      delivery: "soon",
      recurrence: "forever",
      searchAfterMs: Date.parse(ongoingWin.nextEventEndIso) + 3600000,
      locationSpec: { mode: "current", snapshot: { name: "Flagstaff", lat: 35.2, lon: -111.65 } }
    }, { nowMs: ongoingNow });
    assert.ok(!postWin || Date.parse(postWin.nextEventIso) > Date.parse(ongoingWin.nextEventEndIso), `${trig} must advance to next occurrence after firing`);
  }

  // 5b. Continuous visible_count scans true duration (>4h night), and circumpolar object_best_vis spans ~23h to prevent 13h mid-window duplicates
  const longNightStart = Date.UTC(2026, 11, 15, 2, 0, 0);
  const cats = await loadAllCatalogs({ includeAmateur: false, includeCities: false, autoDownload: false });
  const vcWin = computeNextReminderWindow({
    id: "vc_long",
    enabled: true,
    triggerType: "visible_count",
    minCount: 2,
    category: "dsos",
    useLightSettings: true,
    delivery: "soon",
    recurrence: "forever",
    locationSpec: { mode: "current", snapshot: { name: "Flagstaff", lat: 35.2, lon: -111.65, bortle: 3, equipmentMode: "amateur" } }
  }, { nowMs: longNightStart, cats });
  assert.ok(vcWin, "Expected visible_count DSO window");
  assert.ok(Date.parse(vcWin.nextEventEndIso) - Date.parse(vcWin.nextEventIso) > 4 * 3600000, "visible_count must span past 4h hardcoded cap during an active winter night");

  const circWin = computeNextReminderWindow({
    id: "circ_polaris",
    enabled: true,
    triggerType: "object_best_vis",
    targets: [{ query: "Polaris", name: "Polaris", kind: "star", ra: 2.53, dec: 89.26, mag: 1.98 }],
    useLightSettings: false,
    delivery: "soon",
    recurrence: "forever",
    locationSpec: { mode: "current", snapshot: { name: "Svalbard", lat: 78.22, lon: 15.65, bortle: 2 } }
  }, { nowMs: longNightStart });
  assert.ok(circWin && Date.parse(circWin.nextEventEndIso) - Date.parse(circWin.nextEventIso) >= 20 * 3600000, "Continuous circumpolar window must span ~23h so it never double-fires 13h later");

  // 5c. Pre-save feasibility gaps closed: planets>8 (incl. Pluto), event skyRegion block, until_date horizon, & fine-step Moon window
  const tooManyPlanets = checkReminderFeasibility({ triggerType: "visible_count", minCount: 9, category: "planets", useLightSettings: false }, { loc: { name: "Flagstaff", lat: 35.2, lon: -111.65 }, cats, nowMs: baseNow });
  assert.equal(tooManyPlanets.ok, false);
  assert.ok(tooManyPlanets.hardErrors[0].includes("planets"));

  const evOutSector = checkReminderFeasibility({
    triggerType: "event_best_vis",
    eventQuery: "Full Moon",
    skyRegion: { enabled: true, mode: "custom", minAz: 350, maxAz: 10, minAlt: 80, maxAlt: 90 }
  }, { loc: { name: "Tromso", lat: 69.65, lon: 18.95 }, cats, nowMs: baseNow });
  assert.equal(evOutSector.ok, false, "Event never entering zenith cap must be hard-blocked");

  // Narrow eastern horizon sector for Moon (crosses East every month, but only stays briefly in 85..95° az / 5..25° alt) -> fine 30m step must find it!
  const moonFineSector = checkReminderFeasibility({
    triggerType: "object_best_vis",
    targets: [{ query: "Moon", name: "Moon", kind: "moon" }],
    useLightSettings: false,
    skyRegion: { enabled: true, mode: "custom", minAz: 85, maxAz: 100, minAlt: 5, maxAlt: 22 }
  }, { loc: { name: "Equator", lat: 0, lon: 0 }, cats, nowMs: baseNow });
  assert.equal(moonFineSector.ok, true, "Fine skyRegion step must not falsely reject brief Moon window");

  // Target seasonal window bounded by short until_date (June star Cygnus X vs Dec window — check Sirius in May/June short 5-day window vs dark sky!)
  const shortUntilWarn = checkReminderFeasibility({
    triggerType: "object_best_vis",
    targets: [{ query: "Sirius", name: "Sirius", kind: "star", ra: 6.7525, dec: -16.7161, mag: -1.46 }],
    recurrence: "until_date",
    untilIso: "2027-06-18",
    useLightSettings: true
  }, { loc: { name: "Flagstaff", lat: 35.2, lon: -111.65 }, cats, nowMs: Date.UTC(2027, 5, 10, 12, 0, 0) });
  assert.ok(shortUntilWarn.softWarnings.some((w) => w.includes("2027-06-18")), `Expected until_date soft warning, got ${JSON.stringify(shortUntilWarn.softWarnings)}`);
});

await test("39. Main-Chat Actions (kin.json <2k, manage_reminders, observing_log, highlight staging) & Expanded Live Companion Actions", async () => {
  // 1. kin.json validation: exact action order, compact input < 2000 chars, no forbidden JSON Schema keywords
  const kinJson = JSON.parse(fs.readFileSync(path.join(ROOT, "kin.json"), "utf8"));
  assert.deepEqual(
    kinJson.actions.map((a) => a.name),
    ["sky_report", "lookup_object", "sky_events", "find_visibility_windows", "manage_reminders", "observing_log", "app_chat_history", "process_queue"],
    "kin.json actions must be ordered most-used first with app_chat_history lowest among Kin-callable actions and process_queue last"
  );
  const checkForbiddenKeys = (obj, trail = "") => {
    if (!obj || typeof obj !== "object") return;
    for (const [k, v] of Object.entries(obj)) {
      assert.ok(!["pattern", "format", "$ref"].includes(k), `Forbidden JSON Schema keyword "${k}" at ${trail}`);
      checkForbiddenKeys(v, `${trail}.${k}`);
    }
  };
  for (const act of kinJson.actions) {
    const compactLen = JSON.stringify(act.input || {}).length;
    assert.ok(compactLen < 2000, `Action "${act.name}" input schema is ${compactLen} chars (must be < 2000)`);
    checkForbiddenKeys(act.input, act.name);
  }

  // 2. manage_reminders: create, list (scoped vs all), cancel, group delivery downgrade, feasibility block, & --next wake preservation
  const nowDate = new Date("2026-12-15T18:00:00Z");
  await filesPut("state/settings.json", { maxPinnedObjects: 1, location: { name: "Flagstaff Dark Sky, US", lat: 35.2, lon: -111.65, tz: "America/Phoenix" }, bortle: 3 });
  await filesPut("kin_chat/index.json", { version: 1, chats: {} });
  await saveReminders({ reminders: [] });
  await saveKinSettings({ ...DEFAULT_KIN_SETTINGS });
  await saveChatDoc({
    kinId: "kin_a",
    chatId: "main",
    kind: "main",
    title: "Main",
    messages: [{ id: "m1", role: "user", text: "Hello", ts: nowDate.getTime() - 2 * 60000 }],
    lastMessageAtMs: nowDate.getTime() - 2 * 60000,
    unsummarizedCount: 1,
    unsummarizedChars: 20,
    summaryCheckpointIdx: 0
  });
  const earlierSummaryWakeIso = getEarliestSummaryWakeIso(await loadChatIndex(), await loadKinSettings(), nowDate.getTime());
  assert.ok(earlierSummaryWakeIso, "Expected non-null earlier summary wake");

  // Hard impossibility rejected by checkReminderFeasibility (Crux never rises at North Pole)
  const badRem = await handleManageReminders(
    { mode: "create", triggerType: "object_best_vis", target: "Canopus", lat: 89.5, lon: 0, useLightSettings: false },
    { nowDate, autoDownload: false },
    { kinId: "kin_a", groupId: null }
  );
  assert.equal(typeof badRem, "string");
  assert.ok(badRem.includes("Cannot create reminder"), `Expected feasibility block, got: ${badRem}`);

  // Group chat create with delivery:"now" downgrades to "soon", recurrence:"always" normalizes to "forever", and nextIso preserves earlier summary wake
  const createdGroup = await handleManageReminders(
    { mode: "create", triggerType: "object_best_vis", target: "Sirius", location: "Flagstaff Dark Sky, US", delivery: "now", recurrence: "always", useLightSettings: false },
    { nowDate, autoDownload: false },
    { kinId: "kin_a", groupId: "grp_42" }
  );
  assert.equal(typeof createdGroup, "object");
  assert.ok(createdGroup.text.includes("downgraded"), `Expected group downgrade note, got: ${createdGroup.text}`);
  assert.equal(createdGroup.nextIso, earlierSummaryWakeIso, "manage_reminders must preserve earlier summary wake in --next");
  const afterCreate = await loadReminders();
  assert.equal(afterCreate.reminders.length, 1);
  assert.equal(afterCreate.reminders[0].delivery, "soon");
  assert.equal(afterCreate.reminders[0].recurrence, "forever");
  assert.equal(afterCreate.reminders[0].destination.type, "group");
  assert.equal(afterCreate.reminders[0].destination.groupId, "grp_42");

  // Scoped list vs all:true
  const listOtherKin = await handleManageReminders({ mode: "list" }, { nowDate }, { kinId: "kin_other", groupId: null });
  assert.ok(listOtherKin.includes("No matching"), "Other Kin must not see kin_a's scoped reminder by default");
  const listAll = await handleManageReminders({ mode: "list", all: true }, { nowDate }, { kinId: "kin_other", groupId: null });
  assert.ok(listAll.includes("Sirius"), "all:true must list cross-Kin reminders");

  // Cancel by title substring preserves --next
  const cancelled = await handleManageReminders({ mode: "cancel", target: "sirius" }, { nowDate }, { kinId: "kin_a", groupId: "grp_42" });
  assert.equal(typeof cancelled, "object");
  assert.ok(cancelled.text.includes("Cancelled reminder"));
  assert.equal(cancelled.nextIso, earlierSummaryWakeIso);
  assert.equal((await loadReminders()).reminders.length, 0);

  // 3. observing_log: list, log_observed, add_favorite, remove_favorite, pin, unpin, dedup, & maxPinnedObjects cap
  await filesPut("state/settings.json", { maxPinnedObjects: 1, location: { name: "Flagstaff", lat: 35.2, lon: -111.65, tz: "America/Phoenix" }, bortle: 3 });
  await filesPut("state/observing_log.json", { favorites: [], observed: [], pinned: [] });
  const obs1 = await handleObservingLog({ mode: "log_observed", query: "Betelgeuse" }, { nowDate, autoDownload: false });
  assert.ok(obs1.includes("Logged as Observed"));
  const obsDup = await handleObservingLog({ mode: "log_observed", query: "Betelgeuse" }, { nowDate, autoDownload: false });
  assert.ok(obsDup.includes("already logged"));
  const fav1 = await handleObservingLog({ mode: "add_favorite", query: "M31" }, { nowDate, autoDownload: false });
  assert.ok(fav1.includes("Added to Favorites"));
  const pin1 = await handleObservingLog({ mode: "pin", query: "Sirius" }, { nowDate, autoDownload: false });
  assert.ok(pin1.includes("Pinned"));
  const pinCap = await handleObservingLog({ mode: "pin", query: "Vega" }, { nowDate, autoDownload: false });
  assert.ok(pinCap.includes("Pinned limit (1) reached"), `Expected pin cap enforcement, got: ${pinCap}`);
  const logList = await handleObservingLog({ mode: "list" }, { nowDate, autoDownload: false });
  assert.ok(logList.includes("Betelgeuse") && logList.includes("Sirius"));
  const logOnDisk = await filesGetJson("state/observing_log.json");
  assert.ok(Array.isArray(logOnDisk.pinned) && logOnDisk.pinned.length === 1, "Must persist pinned key matching screen/app.js");
  assert.ok((await handleObservingLog({ mode: "remove_favorite", query: "Andromeda" }, { nowDate, autoDownload: false })).includes("Removed from Favorites"));
  assert.ok((await handleObservingLog({ mode: "unpin", query: "Sirius" }, { nowDate, autoDownload: false })).includes("Unpinned"));

  // 4. lookup_object with highlight:true stages datetimeIso and location in state/kin_highlight.json
  await handleLookupObject(
    { query: "Saturn", datetime: "2026-12-20T22:00:00Z", location: "Tokyo", highlight: true },
    { nowDate, autoDownload: false }
  );
  const hl = await filesGetJson("state/kin_highlight.json");
  assert.equal(hl.name, "Saturn");
  assert.equal(hl.datetimeIso, "2026-12-20T22:00:00.000Z");
  assert.ok(hl.location && Number.isFinite(hl.location.lat) && Number.isFinite(hl.location.lon));
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes("hl.datetimeIso") && appSrc.includes("hl.location"), "#btn-kin-slew must apply staged location and datetimeIso");

  // 5. sanitizeKinAction, scope:"log" search, & buildStructuredAskPrompt (<7800 chars with rich skyContext)
  assert.deepEqual(sanitizeKinAction({ type: "jump_event", query: "Solar Eclipse", bestLocation: true }), { type: "jump_event", query: "Solar Eclipse", bestLocation: true });
  assert.deepEqual(sanitizeKinAction({ type: "follow", stop: true }), { type: "follow", stop: true });
  assert.deepEqual(sanitizeKinAction({ type: "pin", query: "Mars", remove: true }), { type: "pin", query: "Mars", remove: true });
  assert.deepEqual(sanitizeKinAction({ type: "pin", clearAll: true }), { type: "pin", clearAll: true });
  assert.deepEqual(sanitizeKinAction({ type: "toggle_filter", altAzGrid: true, eqGrid: false, nightVision: true, starLabels: false }), { type: "toggle_filter", altAzGrid: true, eqGrid: false, nightVision: true, starLabels: false });
  assert.deepEqual(sanitizeKinAction({ type: "set_optics", equipmentMode: "long_exposure", bortle: 12, fovReticleDeg: 2.5, manualMagLimit: null }), { type: "set_optics", equipmentMode: "long_exposure", bortle: 9, fovReticleDeg: 2.5, manualMagLimit: null });
  assert.equal(sanitizeKinAction({ type: "set_optics" }), null);
  assert.deepEqual(sanitizeKinAction({ type: "log_object", query: "M42", favorite: true, observed: true }), { type: "log_object", query: "M42", favorite: true, observed: true });
  assert.equal(sanitizeKinAction({ type: "log_object", query: "M42" }), null);
  assert.deepEqual(sanitizeKinAction({ type: "manage_reminder", mode: "create", triggerType: "object_best_vis", query: "Jupiter", recurrence: "always", delivery: "soon" }), { type: "manage_reminder", mode: "create", query: "Jupiter", triggerType: "object_best_vis", delivery: "soon", recurrence: "forever" });
  assert.deepEqual(sanitizeKinAction({ type: "manage_reminder", mode: "cancel", id: "r_1" }), { type: "manage_reminder", mode: "cancel", id: "r_1" });

  await filesPut("state/observing_log.json", {
    observed: [{ key: "star:27989", name: "Betelgeuse", date: "2026-12-15T00:00:00Z" }],
    favorites: [{ key: "dso:NGC 224", name: "Andromeda Galaxy" }],
    pinned: [{ key: "planet:Saturn", name: "Saturn" }]
  });
  const logSearchAll = await executeBackendSearch({ scope: "log", query: "all" });
  assert.equal(logSearchAll.scope, "log");
  assert.equal(logSearchAll.count, 3);
  const logSearchFav = await executeBackendSearch({ scope: "log", query: "favorites" });
  assert.equal(logSearchFav.count, 1);
  assert.equal(logSearchFav.items[0].name, "Andromeda Galaxy");

  const richPrompt = buildStructuredAskPrompt({
    kinName: "Leo",
    userMessage: "Check my log and switch to amateur optics with night vision!",
    skyContext: {
      location: { name: "Flagstaff", lat: 35.2, lon: -111.65, bortle: 3 },
      timeIso: nowDate.toISOString(),
      camera: { az: 180, alt: 40, fov: 60 },
      selected: { name: "Saturn", kind: "planet" },
      following: "Saturn",
      optics: { mode: "naked_eye", bortle: 3, reticle: 0, magLimit: null },
      toggles: { nightVision: false, altAzGrid: true, eqGrid: false },
      logSummary: { observedCount: 12, favoritesCount: 5, pinned: ["Saturn", "M42"] },
      reminders: [{ id: "r1", title: "Jupiter", nextEventIso: "2026-12-20T03:00:00Z" }],
      topObjects: Array.from({ length: 10 }, (_, i) => ({ name: `Star ${i}`, kind: "star", alt: 45, az: 180 }))
    }
  });
  assert.ok(richPrompt.length <= 7800, `Rich companion prompt exceeded 7800 chars (${richPrompt.length})`);
  assert.ok(richPrompt.includes("set_optics") && richPrompt.includes("manage_reminder") && richPrompt.includes("objects|events|cities|log"));
});

await test("40. Main-Chat app_chat_history Action (Strict Kin Scoping, List, Read Pagination/Summary/Actions, & Search)", async () => {
  await filesPut("kin_chat/index.json", { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} });
  const t0 = Date.UTC(2026, 11, 14, 20, 0, 0);
  await saveChatDoc({
    kinId: "kin_alpha",
    chatId: "main",
    kind: "main",
    title: "Main Chat",
    summaryText: "Discussed winter constellations and Bortle 3 planning.",
    messages: [
      { id: "m1", role: "user", text: "First note about Orion nebula.", ts: t0 },
      { id: "m2", role: "kin", text: "Let's check M42 after midnight.", ts: t0 + 60000 },
      { id: "m3", role: "user", text: "Sounds great for Flagstaff!", ts: t0 + 120000 }
    ],
    lastMessageAtMs: t0 + 120000
  });
  await saveChatDoc({
    kinId: "kin_alpha",
    chatId: "obj_saturn",
    kind: "subject",
    title: "Saturn Rings",
    messages: [
      { id: "s1", role: "user", text: "Look at Saturn's rings now.", ts: t0 + 300000 },
      { id: "s2", role: "kin", text: "Slewing and switching to amateur optics!", actions: [{ type: "slew" }, { type: "set_optics" }], ts: t0 + 360000 }
    ],
    lastMessageAtMs: t0 + 360000
  });
  await saveChatDoc({
    kinId: "kin_beta",
    chatId: "main",
    kind: "main",
    title: "Beta Secret Thread",
    messages: [{ id: "b1", role: "user", text: "Secret Kin B note about Vega", ts: t0 + 500000 }],
    lastMessageAtMs: t0 + 500000
  });

  // Unscoped call rejected safely
  const noKin = await handleAppChatHistory({ mode: "list" }, {}, { kinId: null, groupId: null });
  assert.ok(noKin.includes("without a calling Kin context"));

  // List strictly scoped to calling Kin, works in group chats too, newest-first order
  const listAlpha = await handleAppChatHistory({ mode: "list" }, {}, { kinId: "kin_alpha", groupId: "grp_sky" });
  assert.ok(listAlpha.includes("[obj_saturn]") && listAlpha.includes("[main]"));
  assert.ok(!listAlpha.includes("Secret Thread") && !listAlpha.includes("kin_beta"), "Kin A must never see Kin B threads");
  assert.ok(listAlpha.indexOf("[obj_saturn]") < listAlpha.indexOf("[main]"), "List must sort newest thread first");

  // Read without `chat` defaults to most recently active chat + includes compact action tags
  const readRecent = await handleAppChatHistory({ mode: "read" }, {}, { kinId: "kin_alpha" });
  assert.ok(readRecent.includes("[obj_saturn]") && readRecent.includes("[actions: slew, set_optics]"));

  // Read with explicit `chat`, pagination, summary header, chronological ordering
  const readPage1 = await handleAppChatHistory({ mode: "read", chat: "main", limit: 2, offset: 0 }, {}, { kinId: "kin_alpha" });
  assert.ok(readPage1.includes("Summary: Discussed winter constellations"), "Must include 1-line summary header");
  assert.ok(readPage1.includes("(2-3 of 3)"), `Expected (2-3 of 3), got:\n${readPage1}`);
  assert.ok(readPage1.indexOf("Let's check M42") < readPage1.indexOf("Sounds great for Flagstaff!"), "Messages must be chronological");
  assert.ok(readPage1.includes("offset=2"), "Must provide next pagination offset hint");

  const readPage2 = await handleAppChatHistory({ mode: "read", chat: "main", limit: 2, offset: 2 }, {}, { kinId: "kin_alpha" });
  assert.ok(readPage2.includes("(1-1 of 3)") && readPage2.includes("First note about Orion nebula."));

  // Cross-Kin read attempt blocked/isolated
  const crossRead = await handleAppChatHistory({ mode: "read", chat: "Beta Secret Thread" }, {}, { kinId: "kin_alpha" });
  assert.ok(crossRead.includes("No Stargazer chat found matching") && !crossRead.includes("Secret Kin B"));

  // Search strictly scoped to calling Kin
  const searchAlpha = await handleAppChatHistory({ mode: "search", query: "M42" }, {}, { kinId: "kin_alpha" });
  assert.ok(searchAlpha.includes("Let's check M42 after midnight."));
  const searchLeak = await handleAppChatHistory({ mode: "search", query: "Secret Kin B" }, {}, { kinId: "kin_alpha" });
  assert.ok(searchLeak.includes("No messages matching"), "Search must never leak another Kin's messages");
});

await test("41. Pre-Release Hardening (Safe Read Guards, .build/ Filtering, Strict Numeric Coercion, Invalid-Date/Polar/Dateline Guards, Pure JSON sample/, & Manifest Purpose)", async () => {
  // 1. filesGetSafe / filesGetJsonSafe distinguish 404 vs transient failure, and enqueueWrite aborts without clobbering
  const missingRd = await filesGetJsonSafe("state/definitely_missing_test41.json");
  assert.equal(missingRd.ok, true);
  assert.equal(missingRd.missing, true);
  assert.equal(missingRd.data, null);

  await filesPut("state/settings.json", { bortle: 2, sentinel: "keep-me" });
  process.env.KIN_MOCK_FAIL_GET = "state/settings.json";
  try {
    const failRd = await filesGetSafe("state/settings.json");
    assert.equal(failRd.ok, false, "Transient read failure must return ok:false");
    assert.equal(failRd.missing, false, "Transient read failure must not masquerade as missing");
    await assert.rejects(
      () => enqueueWrite("state/settings.json", () => ({ bortle: 9, sentinel: "clobbered" })),
      /enqueueWrite aborted on read error/
    );
  } finally {
    delete process.env.KIN_MOCK_FAIL_GET;
  }
  const intact = await filesGetJson("state/settings.json");
  assert.equal(intact?.sentinel, "keep-me", "Failed read in enqueueWrite must never overwrite existing state");

  // 2. parseFilesLsEntries filters out Kindroid internal .build/ artifacts
  const lsParsed = parseFilesLsEntries("0\t.build\n120\t.build/manifest.json\n450\tkin_chat/index.json\n200\tstate/settings.json");
  assert.deepEqual(lsParsed.map((e) => e.path), ["kin_chat/index.json", "state/settings.json"]);

  // 3. Strict numeric coercion in sanitizeKinAction (rejects null, "", false -> 0)
  const slewNull = sanitizeKinAction({ type: "slew", az: null, alt: "", fov: 60 });
  assert.deepEqual(slewNull, { type: "slew", fov: 60 }, "slew must not coerce null/empty az/alt to 0");
  const locNull = sanitizeKinAction({ type: "set_location", lat: null, lon: null, query: "Tokyo" });
  assert.deepEqual(locNull, { type: "set_location", query: "Tokyo" }, "set_location must not jump to Null Island (0,0)");
  const pbNull = sanitizeKinAction({ type: "playback", speed: null });
  assert.equal(pbNull, null, "playback must reject null speed instead of coercing to 0");
  const remNull = sanitizeKinAction({ type: "manage_reminder", mode: "create", query: "Sirius", minCount: null, leadMinutes: null });
  assert.equal(remNull.triggerType, "object_best_vis");
  assert.equal(remNull.minCount, undefined);
  assert.equal(remNull.leadMinutes, undefined);

  // 4. Invalid-date guard in handleManageReminders + Polar Day/Night annotation in handleSkyReport
  await saveReminders({
    version: 2,
    reminders: [{
      id: "rem_bad_date",
      title: "Malformed Window",
      enabled: true,
      triggerType: "object_best_vis",
      targets: [{ name: "Sirius", ra: 6.7525, dec: -16.7161, mag: -1.46 }],
      delivery: "soon",
      recurrence: "once",
      nextEventIso: "not-a-valid-date",
      status: "Scheduled",
      kinId: "kin_a",
      destination: { type: "main" },
      locationSpec: { mode: "current", snapshot: { name: "Atacama", lat: -22.91, lon: -68.2 } }
    }]
  });
  const badDateList = await handleManageReminders({ mode: "list" }, { nowDate: new Date("2026-07-15T07:30:00Z") }, { kinId: "kin_a" });
  assert.ok(badDateList.includes("Malformed Window") && badDateList.includes("—"), "Malformed nextEventIso must not throw RangeError");

  const polarDayRep = await handleSkyReport({ lat: 78.22, lon: 15.65, datetime: "2026-06-21T12:00:00Z", location: "Svalbard" }, { autoDownload: false });
  assert.ok(polarDayRep.includes("Polar Day"), "Summer Svalbard sky_report should note Polar Day");
  const polarNightRep = await handleSkyReport({ lat: 78.22, lon: 15.65, datetime: "2026-12-21T12:00:00Z", location: "Svalbard" }, { autoDownload: false });
  assert.ok(polarNightRep.includes("Polar Night"), "Winter Svalbard sky_report should note Polar Night");

  // 5. Coordinate clamping/wrapping, pole-safe eclipticToEquatorial, and stale job pruning
  const clamped = resolveLocation({ lat: 95, lon: -185 }, [], {});
  assert.equal(clamped.lat, 90);
  assert.equal(clamped.lon, 175);
  const poleEq = astro.eclipticToEquatorial(120, 90, 0);
  assert.ok(Number.isFinite(poleEq.ra) && Number.isFinite(poleEq.dec), "eclipticToEquatorial must be finite at ±90° ecliptic pole");

  const oldTs = (Date.now() - 48 * 3600000).toString(36);
  await filesPut(`jobs/res_${oldTs}_stale1.json`, { ok: true, finishedAt: new Date(Date.now() - 48 * 3600000).toISOString() });
  const prunedCount = await pruneStaleJobFiles(Date.now(), 25);
  assert.ok(prunedCount >= 1, "pruneStaleJobFiles must remove expired jobs/res_* files");

  // 6. Zero ../sample/ coupling in screen/app.js, storageGuard & renderTonightAndLog hygiene, pure JSON sample/, and manifest purpose <= 200 chars
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.equal(appSrc.includes("../sample/"), false, "Live app must never reference ../sample/");
  assert.ok(appSrc.includes("storageGuard") && appSrc.includes("retryFailedStateReads"), "screen/app.js must guard transient state read failures");
  assert.ok(appSrc.includes("renderTonightAndLog(") && !appSrc.includes("renderTonightGuide("), "screen/app.js must not call undefined renderTonightGuide()");

  const collectFiles = (dir) => {
    const acc = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) acc.push(...collectFiles(full));
      else acc.push(full);
    }
    return acc;
  };
  const sampleFiles = collectFiles(path.join(ROOT, "sample"));
  assert.ok(sampleFiles.length >= 4, "sample/ should contain settings, observing_log, weather, and events JSONs");
  for (const sf of sampleFiles) {
    assert.ok(sf.endsWith(".json"), `sample/ must remain strictly JSON (found ${path.relative(ROOT, sf)})`);
    JSON.parse(fs.readFileSync(sf, "utf8"));
  }

  const kinJson = JSON.parse(fs.readFileSync(path.join(ROOT, "kin.json"), "utf8"));
  assert.equal(typeof kinJson.purpose, "string");
  assert.ok(kinJson.purpose.length > 40 && kinJson.purpose.length <= 200, `kin.json purpose must be <= 200 chars (got ${kinJson.purpose.length})`);
});

await test("42. Comprehensive Help Pages, SVG Illustrations, A–Z Glossary & Credits", async () => {
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  const helpContentSrc = fs.readFileSync(path.join(ROOT, "screen", "help_content.js"), "utf8");
  const helpUiSrc = fs.readFileSync(path.join(ROOT, "screen", "help_ui.js"), "utf8");

  // 1. Help button sits inside #config-panel header immediately to the left of #close-config
  const cfgStart = html.indexOf('id="config-panel"');
  const helpBtnIdx = html.indexOf('id="btn-open-help"', cfgStart);
  const closeCfgIdx = html.indexOf('id="close-config"', cfgStart);
  assert.ok(cfgStart > 0 && helpBtnIdx > cfgStart && closeCfgIdx > helpBtnIdx, "#btn-open-help must sit inside #config-panel to the left of #close-config");
  assert.ok(appSrc.includes('createHelpWindow') && appSrc.includes('on("btn-open-help"'), "screen/app.js must wire createHelpWindow and #btn-open-help");

  // 2. Module structure: 9 progressive pages, 7 SVG diagrams, A–Z glossary, and Credits
  const { HELP_PAGES, HELP_GLOSSARY, HELP_CREDITS } = await import("../screen/help_content.js");
  const { HELP_DIAGRAM_IDS } = await import("../screen/help_ui.js");

  const expectedIds = ["welcome", "basics", "realism", "search_info", "events_guide", "visibility_planner", "kin_companion", "glossary", "credits"];
  assert.deepEqual(HELP_PAGES.map((p) => p.id), expectedIds, "HELP_PAGES must contain the 9 progressive chapters in order");
  assert.equal(HELP_DIAGRAM_IDS.length, 7, "HELP_DIAGRAM_IDS must define all 7 SVG diagrams");

  const referencedDiagrams = new Set();
  for (const p of HELP_PAGES) {
    assert.ok(p.title && p.shortTitle && p.summary && Array.isArray(p.blocks) && p.blocks.length > 0);
    for (const b of p.blocks) {
      if (b.type === "diagram") {
        assert.ok(HELP_DIAGRAM_IDS.includes(b.id), `Unknown diagram id: ${b.id}`);
        assert.ok(helpUiSrc.includes(`"${b.id}"`), `help_ui.js must implement SVG builder for ${b.id}`);
        referencedDiagrams.add(b.id);
      }
    }
  }
  assert.equal(referencedDiagrams.size, 7, "All 7 SVG diagrams must be embedded in HELP_PAGES");
  const plannerPage = HELP_PAGES.find((p) => p.id === "visibility_planner");
  assert.equal(plannerPage?.num, 6, "Visibility Planner must be Chapter 6");
  const plannerJson = JSON.stringify(plannerPage);
  assert.ok(plannerJson.includes("planner_flow") && plannerJson.includes(".ics") && plannerJson.includes("Watchlists"), "Chapter 6 must document planner_flow, .ics export, and Watchlists");

  // 3. Glossary completeness & alphabetical ordering
  assert.ok(HELP_GLOSSARY.length >= 40, `Expected >= 40 glossary entries, got ${HELP_GLOSSARY.length}`);
  for (let i = 1; i < HELP_GLOSSARY.length; i++) {
    assert.ok(
      HELP_GLOSSARY[i - 1].term.localeCompare(HELP_GLOSSARY[i].term, "en", { sensitivity: "base" }) <= 0,
      `Glossary out of order: "${HELP_GLOSSARY[i - 1].term}" before "${HELP_GLOSSARY[i].term}"`
    );
  }

  // 4. Credits accuracy (designer, code builder, and every data/scientific source + usage)
  const teamJson = JSON.stringify(HELP_CREDITS.team);
  assert.ok(teamJson.includes("Tiago Becerra Paolini") && teamJson.includes("App Designer"), "Credits must name Tiago Becerra Paolini as App Designer");
  assert.ok(teamJson.includes("Gemini") && teamJson.includes("Neon") && teamJson.includes("Carbon") && teamJson.includes("Code Builder"), "Credits must name Gemini (Neon and Carbon models) as Code Builder");
  const srcJson = JSON.stringify(HELP_CREDITS.sources);
  for (const needle of ["HYG", "OpenNGC", "d3-celestial", "GeoNames", "Open-Meteo", "USNO", "COBS", "MPC", "Meeus", "IAU", "Bortle", "Ballesteros", "IMO", "Wikipedia", "SIMBAD"]) {
    assert.ok(srcJson.includes(needle), `Credits sources must include ${needle}`);
  }
  for (const s of HELP_CREDITS.sources) {
    assert.ok(s.name && s.origin && s.usage && s.usage.length > 20, `Credit source "${s.name}" must state where it is used`);
  }
  assert.ok(teamJson.includes("Visibility Planner"), "Credits team must mention Visibility Planner");
  assert.ok(srcJson.includes("Location, Visibility Planner & Reminders"), "GeoNames credit must mention Visibility Planner");
  const welcomeJson = JSON.stringify(HELP_PAGES.find((p) => p.id === "welcome"));
  const searchInfoJson = JSON.stringify(HELP_PAGES.find((p) => p.id === "search_info"));
  assert.ok(welcomeJson.includes("Visibility Planner (✦ Planner)") && welcomeJson.includes("Kin Companion button (✦ Kins)"), "Welcome chapter must list both Visibility Planner and Kin Companion");
  assert.ok(searchInfoJson.includes("Find Windows (🔭)"), "Search & Info chapter must document Find Windows (🔭)");

  // 5. Security, offline safety & Night Vision styling hygiene
  for (const [label, src] of [["help_content.js", helpContentSrc], ["help_ui.js", helpUiSrc]]) {
    assert.equal(src.includes("innerHTML"), false, `${label} must not use innerHTML`);
    assert.equal(src.includes("fetch("), false, `${label} must not call fetch()`);
    assert.equal(src.includes("localStorage") || src.includes("sessionStorage"), false, `${label} must not use Web Storage`);
  }
  assert.ok(css.includes(".help-sheet") && css.includes(".help-svg") && css.includes(".night-vision .hsvg-bg"), "styles.css must style the Help window and Night Vision SVG overrides");
});

await test("43. QoL Updates: Trivia Pack, Soft Spirals, AI Assistants (Sky Assistant/Expert), Action Labels/Undo, Lazy History, Reminders & UX Audit", async () => {
  // 1. Downloadable Trivia Pack manifest & dist_pack integrity
  const distManifest = JSON.parse(fs.readFileSync(path.join(DIST_PACK_DIR, "pack_manifest.json"), "utf8"));
  assert.ok(distManifest.files.trivia, "dist_pack/pack_manifest.json must include trivia pack");
  assert.ok(distManifest.bundle.entries.includes("trivia.tsv"), "bundle.entries must include trivia.tsv");
  assert.deepEqual(PACK_CONFIG.files.trivia, distManifest.files.trivia, "screen/pack_config.js must match dist_pack");
  assert.ok(fs.existsSync(path.join(DIST_PACK_DIR, "trivia.tsv.gz")), "dist_pack/trivia.tsv.gz must exist");
  const triviaRaw = zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, "trivia.tsv.gz"))).toString("utf8");
  const triviaRows = triviaRaw.trim().split(/\r?\n/);
  assert.ok(triviaRows.length >= 1000, `Expected >= 1000 trivia rows, got ${triviaRows.length}`);
  assert.ok(triviaRaw.includes("Orion\t") && triviaRaw.includes("Perseids Meteor Shower\t"), "Trivia pack must include constellations and recurring events");

  // 2. AI Assistants registry, settings persistence, model routing & Kin-only guards
  const { AI_ASSISTANTS, AI_ASSISTANT_IDS, isAiAssistantId } = await import("../screen/ai_assistants.js");
  assert.equal(AI_ASSISTANTS.length, 2);
  assert.equal(isAiAssistantId(AI_ASSISTANT_IDS.SKY_ASSISTANT), true);
  assert.equal(isAiAssistantId(AI_ASSISTANT_IDS.SKY_EXPERT), true);
  assert.equal(isAiAssistantId("kin_real_1"), false);
  for (const a of AI_ASSISTANTS) {
    assert.ok(!a.introText.includes("kin/flash") && !a.introText.includes("kin/mid"), "Intro text must hide raw model IDs");
    assert.ok(!a.aboutText.includes("kin/flash") && !a.aboutText.includes("kin/mid"), "About text must hide raw model IDs");
  }

  const { normalizeKinSettings } = await import("../backend/chat_store.js");
  const { normalizeKinSettings: normalizeScreenKinSettings } = await import("../screen/kin_chat_store.js");
  const normCfg = normalizeKinSettings({
    lastSelectedId: AI_ASSISTANT_IDS.SKY_EXPERT,
    assistants: {
      sky_assistant: { personality: "Witty star bot", temperature: 0.4 },
      sky_expert: { personality: "Deep astrophysicist", temperature: 0.9 }
    }
  });
  assert.deepEqual(normalizeScreenKinSettings(normCfg), normCfg, "Frontend and backend normalizeKinSettings must match");
  assert.equal(normCfg.lastSelectedId, AI_ASSISTANT_IDS.SKY_EXPERT);
  assert.equal(normCfg.assistants.sky_assistant.personality, "Witty star bot");
  assert.equal(normCfg.assistants.sky_assistant.temperature, 0.4);
  assert.equal(normCfg.assistants.sky_expert.personality, "Deep astrophysicist");
  assert.equal(normCfg.assistants.sky_expert.temperature, 0.9);

  // Route Sky Assistant -> kin/flash and Sky Expert -> kin/mid, blocking manage_reminder
  const seenModels = [];
  const seenTemps = [];
  const turnFlash = await runKinChatTurn(
    {
      kinId: AI_ASSISTANT_IDS.SKY_ASSISTANT,
      kinName: "Sky Assistant",
      userMessage: "Slew to Orion and set a reminder",
      aiConfig: { personality: "Concise witty bot", temperature: 0.55 },
      skyContext: { location: { name: "Flagstaff", lat: 35.2, lon: -111.6 } }
    },
    {
      aiModelFn: async ({ model, temperature, messages }) => {
        seenModels.push(model);
        seenTemps.push(temperature);
        assert.ok(messages[0].role === "system" && messages[0].content.includes("Concise witty bot"));
        return JSON.stringify({
          reply: "Slewing to Orion! Switch to a Kin to set reminders.",
          search: null,
          actions: [{ type: "select_object", query: "Orion" }, { type: "manage_reminder", mode: "create", query: "Orion" }]
        });
      }
    }
  );
  assert.equal(seenModels[0], "kin/flash");
  assert.equal(seenTemps[0], 0.55);
  assert.deepEqual(turnFlash.actions, [{ type: "select_object", query: "Orion" }], "AI assistants must block manage_reminder actions");

  const turnExpert = await runKinChatTurn(
    {
      kinId: AI_ASSISTANT_IDS.SKY_EXPERT,
      kinName: "Sky Expert",
      userMessage: "Explain M31 distance",
      aiConfig: { personality: "Scholarly guide", temperature: 0.8 },
      skyContext: { location: { name: "Flagstaff", lat: 35.2, lon: -111.6 } }
    },
    {
      aiModelFn: async ({ model, temperature }) => {
        seenModels.push(model);
        seenTemps.push(temperature);
        return JSON.stringify({ reply: "M31 is 2.5 million light-years away.", search: null, actions: [] });
      }
    }
  );
  assert.equal(seenModels[1], "kin/mid");
  assert.equal(seenTemps[1], 0.8);
  assert.ok(turnExpert.reply.includes("2.5 million"));

  // Summarizer skips AI assistants
  const aiSum = await summarizeChatIncremental({ kinId: AI_ASSISTANT_IDS.SKY_ASSISTANT, chatId: "main", kinName: "Sky Assistant" });
  assert.equal(aiSum.skipped, true);
  assert.equal(aiSum.reason, "ai_assistant");

  // 3. Human-readable action labels (all 12 VALID_ACTIONS)
  const { formatActionLabel } = await import("../screen/kin_companion.js");
  const sampleActs = [
    { type: "slew", az: 180, alt: 45 },
    { type: "select_object", query: "Saturn" },
    { type: "jump_event", query: "Perseids" },
    { type: "set_location", query: "Tokyo" },
    { type: "set_time", live: true },
    { type: "playback", speed: 60 },
    { type: "pin", query: "M31" },
    { type: "follow", query: "Jupiter" },
    { type: "toggle_filter", nightVision: true },
    { type: "set_optics", equipmentMode: "amateur" },
    { type: "log_object", query: "Sirius", observed: true },
    { type: "manage_reminder", mode: "create", query: "Saturn" }
  ];
  for (const a of sampleActs) {
    const lbl = formatActionLabel(a);
    assert.ok(lbl && !lbl.includes("_"), `Action label for ${a.type} must be human-readable, got "${lbl}"`);
  }

  // 4. Reminders pending-card top pinning
  const { partitionPendingReminders } = await import("../screen/kin_reminders_ui.js");
  const remList = [
    { id: "r1", nextEventIso: "2026-12-20T00:00:00Z" },
    { id: "r2", nextEventIso: null },
    { id: "r3", nextEventIso: "2026-12-19T00:00:00Z" }
  ];
  const pendingMap = new Map([["r2", "Creating & scheduling reminder…"]]);
  const ordered = partitionPendingReminders(remList, pendingMap, (arr) =>
    [...arr].sort((a, b) => Date.parse(a.nextEventIso) - Date.parse(b.nextEventIso))
  );
  assert.deepEqual(ordered.map((r) => r.id), ["r2", "r3", "r1"], "Pending reminder must pin to index 0 ahead of sorted items");

  // 5. CSS, Renderer & Help invariants
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  const kinUiSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_companion.js"), "utf8");
  const remUiSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_reminders_ui.js"), "utf8");
  const queryFormUiSrc = fs.readFileSync(path.join(ROOT, "screen", "query_form_ui.js"), "utf8");
  const rendererSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  const helpSrc = fs.readFileSync(path.join(ROOT, "screen", "help_content.js"), "utf8");
  assert.ok(css.includes(".kin-content-shell") && css.includes(".kin-loading-overlay,.kin-list-busy-overlay{position:absolute;inset:0;"), "Loading overlay must be scoped inside .kin-content-shell with inset: 0");
  assert.ok(css.includes(".kin-compose{display:flex;gap:6px;align-items:center;padding-right:22px}"), "Compose row must clear bottom-right resize grip");
  assert.ok(css.includes(".help-footer") && css.includes("padding:8px 26px 8px 12px"), "Help footer must clear bottom-right resize grip");
  assert.ok(css.includes("color-scheme:dark") && css.includes(".night-vision *::-webkit-scrollbar-thumb"), "Night Vision dark/red scrollbars must be styled");
  assert.ok(kinUiSrc.includes("kin-content-shell") && kinUiSrc.includes("CHAT_RENDER_BATCH"), "kin_companion.js must use .kin-content-shell and lazy chat paging");
  assert.ok(!kinUiSrc.includes("btn-kin-opt-save") && kinUiSrc.includes("kin-opt-save-status") && kinUiSrc.includes("kin-sb-status"), "Options Save button must be replaced by auto-save status badge alongside sidebar delete status badge");
  assert.ok(kinUiSrc.includes('t("debug.saving")') && kinUiSrc.includes('t("debug.saved")') && kinUiSrc.includes('t("debug.deleting")') && kinUiSrc.includes('t("debug.deleted")'), "Auto-save and delete status labels must be wired");
  assert.ok(kinUiSrc.includes("flushPendingOptionsSave") && kinUiSrc.includes("pagehide") && kinUiSrc.includes("visibilitychange"), "Pending option edits must flush on blur, close, and app hide");
  assert.ok(kinUiSrc.includes("kin-opt-head") && kinUiSrc.includes("kin-options-body") && css.includes(".kin-opt-body"), "Options header bar must be pinned above a dedicated scrollable .kin-opt-body");
  assert.ok(remUiSrc.includes('prefix: "rem"') && queryFormUiSrc.includes("planner.direction") && queryFormUiSrc.includes("planner.az_min") && queryFormUiSrc.includes("planner.min_alt"), "Reminders sky region inputs must have visible labels");
  assert.ok(rendererSrc.includes("Pass 1: feathered radial puffs") && rendererSrc.includes("Pass 2: delicate tapered inner filament"), "renderer.js must use soft multi-pass spiral galaxy rendering");
  assert.ok(helpSrc.includes("Sky Assistant") && helpSrc.includes("Sky Expert") && helpSrc.includes("Trivia Pack"), "Help pages must document Sky Assistant, Sky Expert, and Trivia Pack");
});

await test("44. v1.6.0 QoL: Trivia Audit, Constellation/Label Hit-Testing, Reminders Sort, Draggable Bubbles, Night Vision SVG & Chat Dates", async () => {
  // 1. Strict Trivia Pack & core data_trivia.js cleanliness audit
  const { cleanWikiExtract } = await import("../scripts/trivia_sources.mjs");
  assert.equal(cleanWikiExtract("Alpha Persei, formally named Mirfak (pronounced or ), is bright."), "Alpha Persei, formally named Mirfak, is bright.");
  assert.equal(cleanWikiExtract("Beta Cassiopeiae has the proper name Caph, pronounced ; it is variable."), "Beta Cassiopeiae has the proper name Caph; it is variable.");
  assert.equal(cleanWikiExtract("Antlia (; from Ancient Greek ἀντλία) is a constellation."), "Antlia (from Ancient Greek ἀντλία) is a constellation.");
  assert.equal(cleanWikiExtract("Its apparent magnitude is 1.77 and it is bright. Second sentence."), "Its apparent magnitude is 1.77 and it is bright. Second sentence.");

  const triviaRaw = zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, "trivia.tsv.gz"))).toString("utf8");
  const triviaRows = triviaRaw.split("\n").slice(1).filter(Boolean);
  assert.ok(triviaRows.length >= 1300, "Trivia pack should have >= 1300 rows");
  for (const line of triviaRows) {
    const [k, t] = line.split("\t");
    assert.ok(!/\(\s*\)/.test(t), `Trivia "${k}" has empty parens: ${t}`);
    assert.ok(!/pronounced\s*[;,.)]/i.test(t), `Trivia "${k}" has dangling pronounced: ${t}`);
    assert.ok(!/\s+[;,.)]/.test(t), `Trivia "${k}" has stray space before punctuation: ${t}`);
    assert.ok(!/see pronunciation|which is that is/i.test(t), `Trivia "${k}" has broken Wiki artifact: ${t}`);
    assert.ok(!/…$/.test(t), `Trivia "${k}" ends with mid-sentence ellipsis: ${t}`);
    assert.ok(!/is one of the 88 official IAU constellations/i.test(t), `Trivia "${k}" still uses generic constellation stub: ${t}`);
    assert.equal((t.match(/\(/g) || []).length, (t.match(/\)/g) || []).length, `Trivia "${k}" has unbalanced parens: ${t}`);
  }

  // 2. Constellation & sky label hit-testing wiring
  const rendererSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  assert.ok(rendererSrc.includes("_pointToSegDist") && rendererSrc.includes("_lastConstLabels") && rendererSrc.includes("_lastPlacedLabels"), "renderer.js must hit-test constellation lines, constellation labels, and sky labels");
  assert.ok(rendererSrc.includes('kind: "constellation", type: "Constellation"'), "Constellation hitTest must return kind='constellation'");

  // 3. Reminders per-tab sort persistence
  const remUiSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_reminders_ui.js"), "utf8");
  assert.ok(remUiSrc.includes('active: { by: "next_run", dir: "asc" }') && remUiSrc.includes('expired: { by: "last_run", dir: "desc" }'), "Reminders must maintain independent sortPrefs per sub-tab defaulting active to next_run asc");

  // 4. Draggable minimized bubbles, Night Vision SVG filter, and WhatsApp-style date dividers
  const { getLocalDateKey, formatChatDateLabel } = await import("../screen/kin_companion.js");
  const now = new Date(2026, 11, 18, 15, 0, 0).getTime();
  assert.equal(getLocalDateKey(now), "2026-12-18");
  assert.equal(formatChatDateLabel(now - 3600000, now), "Today");
  assert.equal(formatChatDateLabel(now - 86400000, now), "Yesterday");
  assert.ok(formatChatDateLabel(now - 5 * 86400000, now).includes("2026"));

  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  const kinUiSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_companion.js"), "utf8");
  assert.ok(html.includes('id="nv-red-filter"') && html.includes("<feColorMatrix"), "index.html must include inline SVG red-channel Night Vision filter");
  assert.ok(css.includes("url(#nv-red-filter)") && css.includes(".kin-avatar img") && css.includes(".nv-emoji") && css.includes(".obj-swatch"), "styles.css must apply nv-red-filter to Kin avatars, emojis, and swatches");
  assert.ok(kinUiSrc.includes("attachBubbleDrag") && kinUiSrc.includes("getVisibleZoomRailRect"), "kin_companion.js must support draggable edge-snapping bubbles with zoom-rail avoidance");
  assert.ok(kinUiSrc.includes("kin-date-divider") && kinUiSrc.includes("kin-float-date") && kinUiSrc.includes("updateFloatingDatePill"), "kin_companion.js must render date dividers and floating sticky date pill");
});

await test("45. v1.7.0 Hardening: AI Guard, Wake/Summary/Reminder Backoff, Shortening Cascade, Role Alternation, Markdown, Debug Logger & Audit Fixes", async () => {
  const { resetRunCounters, checkAndConsumeAiBudget, recordAiOutcome, resetAiGuard, getAiGuardStatus, updateAiGuardLimits } = await import("../backend/ai_guard.js");
  const { saveDebugConfig, writeDebugLog, deleteDebugLogs, resetDebugConfigCache, loadDebugConfig } = await import("../backend/debug_logger.js");
  const { normalizeAlternatingHistory, normalizeReplyNewlines } = await import("../backend/kin_companion.js");
  const { formatChatsAsTxt, formatChatsAsJson } = await import("../screen/kin_chat_store.js");
  const { recordDebugTriggerClick } = await import("../screen/help_ui.js");
  const { formatStorageReadHint } = await import("../screen/kin_bridge.js");
  const { validateCustomBaseUrl } = await import("../screen/shared_utils.js");
  const { validateManifestSchema } = await import("../backend/pack_manager.js");

  // 1. AI Rate Limiter & Circuit Breaker (auto vs interactive caps, 402 breaker, reset)
  resetRunCounters();
  await resetAiGuard({ resetBreaker: true, resetCounters: true });
  await updateAiGuardLimits({ auto: { globalHour: 2, globalDay: 10, kin_flash: { hour: 2, day: 10 }, kin_mid: { hour: 1, day: 5 }, kin_tell: { hour: 2, day: 10 }, kin_ask: { hour: 0, day: 0 } } });
  const tGuard = Date.now();
  const g1 = await checkAndConsumeAiBudget({ callType: "kin_flash", mode: "auto", nowMs: tGuard });
  const g2 = await checkAndConsumeAiBudget({ callType: "kin_flash", mode: "auto", nowMs: tGuard + 1000 });
  const g3 = await checkAndConsumeAiBudget({ callType: "kin_flash", mode: "auto", nowMs: tGuard + 2000 });
  assert.equal(g1.allowed, true);
  assert.equal(g2.allowed, true);
  assert.equal(g3.allowed, false, "3rd auto call must hit hourly cap of 2");
  // Interactive mode still works under its own higher budget
  const gInt = await checkAndConsumeAiBudget({ callType: "kin_flash", mode: "interactive", nowMs: tGuard + 3000 });
  assert.equal(gInt.allowed, true, "Interactive budget must not be starved by automated cap");
  // HTTP 402 immediately trips circuit breaker
  await recordAiOutcome({ callType: "kin_flash", mode: "auto", ok: false, errorKind: "credits_exhausted", statusCode: 402, message: "402 credits", nowMs: tGuard + 4000 });
  const gBlocked = await checkAndConsumeAiBudget({ callType: "kin_flash", mode: "auto", nowMs: tGuard + 5000 });
  assert.equal(gBlocked.allowed, false);
  assert.equal(gBlocked.code, "AI_CIRCUIT_OPEN");
  // Retraction exemption (ttlHours === 0) passes even with open breaker
  const gRetract = await checkAndConsumeAiBudget({ callType: "kin_tell", mode: "auto", isRetraction: true, nowMs: tGuard + 5000 });
  assert.equal(gRetract.allowed, true, "Memory retractions must remain exempt from circuit breaker");
  await resetAiGuard({ resetBreaker: true, resetCounters: true, resetLimits: true });
  resetRunCounters();
  const guardAfter = await getAiGuardStatus();
  assert.equal(guardAfter.breaker.consecutiveFailures, 0);

  // 2. Summary backoff, stale-index repair, timestamp-fallback checkpoints, shortening cascade & chronological exports
  const nowBase = Date.now();
  const staleChatKey = "kin_v17::stale_test";
  await filesPut("kin_chat/index.json", {
    version: 2,
    updatedAtMs: nowBase,
    chats: {
      [staleChatKey]: {
        kinId: "kin_v17", chatId: "stale_test", filePath: "kin_chat/c_kin_v17_stale_test.json",
        kind: "main", title: "Main Chat", lastMessageAtMs: nowBase - 3600000,
        messageCount: 0, unsummarizedCount: 4, unsummarizedChars: 200
      }
    }
  });
  const staleRes = await summarizeChatIncremental({ kinId: "kin_v17", chatId: "stale_test", kinName: "Nova", nowMs: nowBase });
  assert.equal(staleRes.skipped, true);
  const repairedIdx = await filesGetJson("kin_chat/index.json");
  assert.equal(repairedIdx.chats[staleChatKey].unsummarizedCount, 0, "Stale index entry must be repaired to 0");

  // Shortening cascade: flash summary > 980 -> flash shorten fails/long -> mid shorten succeeds -> persisted in doc.summaries[]
  const sumKey = "kin_v17::cascade_test";
  const shardPath = "kin_chat/c_kin_v17_cascade_test.json";
  await filesPut(shardPath, {
    version: 2, kinId: "kin_v17", chatId: "cascade_test", filePath: shardPath, kind: "main", title: "Main Chat",
    createdAtMs: nowBase - 7200000, lastMessageAtMs: nowBase - 1800000,
    summaryText: "Old summary.", summaries: [], summarizedUpToMsgId: "deleted_msg_id", summarizedUpToTs: nowBase - 5000000,
    unsummarizedCount: 2, unsummarizedChars: 120,
    messages: [
      { id: "m_old", role: "user", text: "Already summarized before deletion", ts: nowBase - 6000000 },
      { id: "m_new_1", role: "user", text: "Let's view Saturn tonight", ts: nowBase - 2000000 },
      { id: "m_new_2", role: "kin", text: "Saturn is crisp in the southwest!", ts: nowBase - 1800000 }
    ]
  });
  await filesPut("kin_chat/index.json", {
    version: 2, updatedAtMs: nowBase,
    chats: {
      [sumKey]: {
        kinId: "kin_v17", chatId: "cascade_test", filePath: shardPath,
        kind: "main", title: "Main Chat", lastMessageAtMs: nowBase - 1800000,
        messageCount: 3, unsummarizedCount: 2, unsummarizedChars: 120
      }
    }
  });
  const aiCalls = [];
  const mockAiFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    aiCalls.push({ model: body.model, prompt: body.messages.map((m) => m.content).join("\n") });
    // First call (initial summary): oversized (> 980 chars)
    if (aiCalls.length === 1) return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "A".repeat(1200) } }] }) };
    // Second call (flash shorten): still oversized
    if (aiCalls.length === 2) return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "B".repeat(1050) } }] }) };
    // Third call (mid shorten #1): clean compact summary <= 980
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "Viewed Saturn in the southwest; rings crisp." } }] }) };
  };
  let tellCalls = 0;
  const cascadeRes = await summarizeChatIncremental({
    kinId: "kin_v17", chatId: "cascade_test", kinName: "Nova", nowMs: nowBase,
    fetchFn: mockAiFetch,
    tellFn: async () => { tellCalls++; return { ok: true, code: 0 }; }
  });
  assert.equal(cascadeRes.ok, true);
  assert.equal(aiCalls.length, 3, "Shortening cascade must try flash once then mid");
  assert.equal(aiCalls[0].model, "kin/flash");
  assert.equal(aiCalls[1].model, "kin/flash");
  assert.equal(aiCalls[2].model, "kin/mid");
  assert.ok(!aiCalls[0].prompt.includes("Already summarized before deletion"), "Timestamp fallback must skip messages <= summarizedUpToTs");
  assert.equal(tellCalls, 1);

  const savedShard = await filesGetJson(shardPath);
  assert.equal(savedShard.summaries.length, 1, "Summary record must be persisted in doc.summaries[]");
  assert.equal(savedShard.summarizedUpToMsgId, "m_new_2");
  assert.equal(savedShard.summarizedUpToTs, nowBase - 1800000);

  // Chronological TXT & JSON exports include summaries
  const txtExport = formatChatsAsTxt([{ kinName: "Nova", chat: savedShard }]);
  assert.ok(txtExport.includes("[MEMORY SUMMARY]:") && txtExport.includes("Viewed Saturn in the southwest"), "TXT export must interleave [MEMORY SUMMARY]");
  const jsonExport = JSON.parse(formatChatsAsJson({ scope: "single" }, [{ kinName: "Nova", chat: savedShard }]));
  assert.equal(jsonExport.chats[0].summaries.length, 1);
  assert.equal(jsonExport.chats[0].timeline.length, 4, "JSON timeline must interleave 3 messages + 1 summary");
  assert.equal(jsonExport.chats[0].timeline[3].entryType, "summary");

  // 3. Reminder delivery backoff + concurrent cancellation resurrection fix + 2m wake floor
  const dueIso = new Date(nowBase - 120000).toISOString();
  await filesPut("state/kin_reminders.json", {
    version: 1,
    reminders: [
      { id: "rem_fail", kinId: "kin_v17", title: "Saturn", enabled: true, status: "active", triggerType: "object_best_vis", targetQuery: "Saturn", recurrence: "once", delivery: "soon", useLightSettings: false, nextWakeIso: dueIso, nextEventIso: new Date(nowBase + 1800000).toISOString(), nextEventEndIso: new Date(nowBase + 7200000).toISOString(), locationSpec: { mode: "fixed", snapshot: { name: "Flagstaff", lat: 35.2, lon: -111.65, bortle: 3 } } },
      { id: "rem_del_race", kinId: "kin_v17", title: "To Be Deleted", enabled: false, status: "active", triggerType: "object_best_vis", targetQuery: "Mars", recurrence: "once" }
    ]
  });
  const remFailRes = await processDueReminders({
    nowMs: nowBase,
    tellFn: async () => {
      // Simulate concurrent UI deletion of rem_del_race while reminder is delivering
      const cur = await filesGetJson("state/kin_reminders.json");
      await filesPut("state/kin_reminders.json", { version: 1, reminders: cur.reminders.filter((x) => x.id !== "rem_del_race") });
      return { ok: false, code: 1, statusCode: 500, errorKind: "server_error", stderr: "HTTP 500" };
    }
  });
  assert.equal(remFailRes.failed, 1);
  const remAfter = await filesGetJson("state/kin_reminders.json");
  assert.equal(remAfter.reminders.some((x) => x.id === "rem_del_race"), false, "Concurrently deleted reminder must NOT be resurrected");
  const failedRec = remAfter.reminders.find((x) => x.id === "rem_fail");
  assert.equal(failedRec.failCount, 1);
  assert.ok(Date.parse(failedRec.nextWakeIso) >= nowBase + 14 * 60000, "Failed reminder must back off >= 15m");
  const floorIso = getEarliestNextWakeIso([{ enabled: true, status: "active", nextWakeIso: new Date(nowBase - 60000).toISOString() }], nowBase);
  assert.ok(Date.parse(floorIso) >= nowBase + 115000, "getEarliestNextWakeIso must enforce >= 2m floor");
  await filesPut("state/kin_reminders.json", { version: 1, reminders: [] });

  // 4. Idle wake fast exit (skips 4500ms idleGraceMs when 0 jobs exist)
  const tWake0 = Date.now();
  const wakeFast = await runOrchestrator({ trigger: "wake" }, { idleGraceMs: 4500, pollIntervalMs: 500, skipKinEnd: true });
  assert.equal(wakeFast.ok, true);
  assert.ok(Date.now() - tWake0 < 2500, `Idle wake took ${Date.now() - tWake0}ms; should exit promptly without 4500ms idleGraceMs`);

  // 5. Sky Assistant / Expert role alternation, truncated-JSON salvage, placeholder search rejection & newline normalization
  const normHist = normalizeAlternatingHistory([
    { role: "kin", text: "Leading intro" },
    { role: "user", text: "Hi" },
    { role: "kin", text: "Hello!" },
    { role: "user", text: "Broken msg", failed: true },
    { role: "user", text: "Orphaned unanswered user turn" },
    { role: "user", text: "Current question" }
  ], "Current question");
  assert.deepEqual(normHist, [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello!" }], "History must strictly alternate user->assistant and drop failed/duplicate/orphaned user turns");

  const truncParsed = parseKinJsonReply('{"reply":"Orion rises in the east\\nLook for **Betelgeuse**! /nClear skies!","search":null,"actions":[{"type":"select_object","query":"Orion"}', { allowReminders: false });
  assert.equal(truncParsed.rawFallback, false, "Truncated JSON must salvage reply cleanly");
  assert.ok(truncParsed.reply.includes("Orion rises in the east\nLook for **Betelgeuse**!\nClear skies!"), `Salvaged reply newlines wrong: ${truncParsed.reply}`);
  assert.equal(truncParsed.actions.length, 1);
  assert.equal(normalizeReplyNewlines("Answer y/n or visit https://example.com/news /n Next line"), "Answer y/n or visit https://example.com/news \n Next line");
  const nullSearch = parseKinJsonReply('{"reply":"All set.","search":{"scope":"objects","query":"none"},"actions":[]}');
  assert.equal(nullSearch.search, null, "Placeholder search query 'none' must be rejected");

  // 6. Disk debug logger (overlapping categories, redaction, deletion, category-off non-destructive) & 7-click trigger
  resetDebugConfigCache();
  await saveDebugConfig({ enabled: true, detail_level: "full", include_raw_payloads: true, max_files: 5, categories: ["kin_flash", "errors"] });
  const cfgLoaded = await loadDebugConfig();
  assert.equal(cfgLoaded.enabled, true);
  const w1 = await writeDebugLog(["kin_flash", "errors"], "test_event", { token: "Bearer secret_abc_123", msg: "ok" });
  assert.ok(typeof w1 === "string" && w1.startsWith("debug_logs/log_"));
  const logDoc = await filesGetJson(w1);
  assert.ok(!JSON.stringify(logDoc).includes("secret_abc_123"), "Debug logger must redact bearer tokens");
  // Toggling category off must NOT delete existing logs
  await saveDebugConfig({ ...cfgLoaded, categories: ["errors"] });
  assert.ok(await filesGetJson(w1), "Existing log file must remain after toggling category off");
  const delRes = await deleteDebugLogs({ ids: [w1] });
  assert.equal(delRes.deleted, 1);
  await saveDebugConfig({ enabled: false, categories: [] });

  const clicks = [];
  for (let i = 0; i < 6; i++) assert.equal(recordDebugTriggerClick(clicks, 10000 + i * 1000), false);
  assert.equal(recordDebugTriggerClick(clicks, 17000), true, "7th click within 15s must trigger Debug mode");
  const expiredClicks = [];
  for (let i = 0; i < 6; i++) recordDebugTriggerClick(expiredClicks, 1000 + i * 100);
  assert.equal(recordDebugTriggerClick(expiredClicks, 25000), false, "Clicks older than 15s must expire");

  // 7. Security, Storage Hint, Night Vision CSS, Sample v2 Schemas & Star Cutoff Checks
  assert.throws(() => validateCustomBaseUrl("https://raw.githubusercontent.com/user/repo/.%2e/secret"));
  assert.throws(() => validateCustomBaseUrl("https://raw.githubusercontent.com/user/repo/%2e./secret"));
  assert.throws(() => validateManifestSchema({ files: { bad: { name: "..", gzName: "a.gz", targetPath: "packs/a.tsv", gzBytes: 1, gzSha256: "a".repeat(64), rawBytes: 1, rawSha256: "b".repeat(64) } } }));
  assert.ok(formatStorageReadHint({ status: 402, error: "credits_exhausted" }).includes("credits/allowance"));

  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  assert.ok(css.includes(".night-vision .guide-btn>span:first-child"), "Night Vision guide button must use direct-child selector");
  assert.ok(!css.includes(".guide-btn span:first-child"), "Descendant guide-btn selector leak must be removed");
  assert.ok(css.includes(".vis-dot-lp") && css.includes(".night-vision .hsvg-bortle-1") && css.includes(".kin-msg-body{user-select:text"), "Night Vision overrides and selectable chat body must be present");
  const helpContentSrc = fs.readFileSync(path.join(ROOT, "screen", "help_content.js"), "utf8");
  assert.ok(helpContentSrc.includes("7 times within 15 seconds"), "Kin Companion help page must document the 7-tap Debug window gesture");
  const debugUiSrc = fs.readFileSync(path.join(ROOT, "screen", "debug_ui.js"), "utf8");
  assert.equal(debugUiSrc.includes("innerHTML"), false, "debug_ui.js must never use innerHTML");
  const sampleWx = JSON.parse(fs.readFileSync(path.join(ROOT, "sample", "cache", "weather.json"), "utf8"));
  const sampleEv = JSON.parse(fs.readFileSync(path.join(ROOT, "sample", "cache", "events.json"), "utf8"));
  assert.ok(Array.isArray(sampleWx.hourly?.time) && Number.isFinite(sampleWx.fetchedAtMs), "sample/cache/weather.json must match v2 Open-Meteo schema");
  assert.ok(Array.isArray(sampleEv.eclipses) && Array.isArray(sampleEv.moonPhases) && Number.isFinite(sampleEv.updatedAtMs), "sample/cache/events.json must match v2 events schema");
  for (const newFile of ["backend/debug_logger.js", "backend/ai_guard.js", "screen/shared_utils.js", "screen/debug_ui.js"]) {
    assert.ok(fs.readFileSync(path.join(ROOT, newFile), "utf8").includes("@file"), `${newFile} must include @file JSDoc`);
  }
  const { STARS_CORE_TSV } = await import("../screen/data_stars.js");
  const coreStarsCount = STARS_CORE_TSV.trim().split("\n").length - 1;
  assert.ok(coreStarsCount >= 1600 && coreStarsCount <= 1850, `Expected ~1,650-1,800 mag<=5.0+vertex core stars, got ${coreStarsCount}`);
});

await test("46. v1.7.1 Fixes: Nested/Shorthand Live Actions, Help NV Emojis & Debug Redaction", async () => {
  const { sanitizeKinAction, parseKinJsonReply, buildStructuredAskPrompt, buildAiAssistantMessages } = await import("../backend/kin_companion.js");
  const { sanitizeDebugValue } = await import("../backend/debug_logger.js");

  // 1. Flat, nested, alias, and scalar shorthand actions
  assert.deepEqual(
    sanitizeKinAction({ type: "set_time", iso: "2026-12-19T01:00:00Z" }),
    { type: "set_time", iso: "2026-12-19T01:00:00.000Z" }
  );
  assert.deepEqual(
    sanitizeKinAction({ set_time: { iso: "2026-12-19T01:00:00Z" } }),
    { type: "set_time", iso: "2026-12-19T01:00:00.000Z" },
    "Nested set_time object must unwrap cleanly"
  );
  assert.deepEqual(
    sanitizeKinAction({ select_object: { query: "Sirius" } }),
    { type: "select_object", query: "Sirius" },
    "Nested select_object object must unwrap cleanly"
  );
  assert.deepEqual(
    sanitizeKinAction({ toggle_filter: { nightVision: true } }),
    { type: "toggle_filter", nightVision: true }
  );
  assert.deepEqual(
    sanitizeKinAction({ set_optics: { equipmentMode: "amateur", bortle: 4 } }),
    { type: "set_optics", equipmentMode: "amateur", bortle: 4 }
  );
  assert.deepEqual(
    sanitizeKinAction({ action: "select_object", query: "Vega" }),
    { type: "select_object", query: "Vega" }
  );
  assert.deepEqual(
    sanitizeKinAction({ set_time: "2026-12-19T01:00:00Z" }),
    { type: "set_time", iso: "2026-12-19T01:00:00.000Z" }
  );
  assert.deepEqual(sanitizeKinAction({ set_time: "live" }), { type: "set_time", live: true });
  assert.deepEqual(sanitizeKinAction({ select_object: "M31" }), { type: "select_object", query: "M31" });
  assert.deepEqual(sanitizeKinAction({ playback: 120 }), { type: "playback", speed: 120 });
  assert.deepEqual(sanitizeKinAction({ follow: false }), { type: "follow", stop: true });
  assert.equal(sanitizeKinAction({ manage_reminder: { mode: "create", query: "Saturn" } }, { allowReminders: false }), null, "Nested manage_reminder must still be blocked for AI assistants");
  assert.equal(sanitizeKinAction({ unknown_action: { foo: "bar" } }), null);

  const parsedNested = parseKinJsonReply(JSON.stringify({
    reply: "Jumping to tonight and selecting Sirius!",
    search: null,
    actions: [
      { set_time: { iso: "2026-12-19T01:00:00Z" } },
      { select_object: { query: "Sirius" } },
      { type: "pin", query: "Sirius" }
    ]
  }), { allowReminders: false });
  assert.equal(parsedNested.actions.length, 3, "parseKinJsonReply must preserve both nested and flat actions");
  assert.equal(parsedNested.actions[0].type, "set_time");
  assert.equal(parsedNested.actions[1].type, "select_object");
  assert.equal(parsedNested.actions[2].type, "pin");

  // 2. Prompt schema clarity
  const askPrompt = buildStructuredAskPrompt({ kinName: "Nova", userMessage: "Show Sirius tonight" });
  assert.ok(askPrompt.includes('{"type":"set_time","iso":"..."}') && askPrompt.includes('{"type":"select_object","query":"Sirius"}'), "buildStructuredAskPrompt must show flat type examples");
  const aiMsgs = buildAiAssistantMessages({ assistant: { key: "sky_expert", name: "Sky Expert" }, userMessage: "Show Sirius tonight" });
  assert.ok(aiMsgs[0].content.includes('{"type":"set_time","iso":"..."}') && aiMsgs[0].content.includes("no prose before/after"), "buildAiAssistantMessages must show flat type examples and forbid prose outside JSON");

  // 3. Debug logger redaction preserves maxTokens/max_tokens while redacting auth secrets
  const san = sanitizeDebugValue({
    maxTokens: 1600,
    max_tokens: 1150,
    prompt_tokens: 420,
    completion_tokens: 210,
    total_tokens: 630,
    token: "secret_tok",
    kin_token: "kk_1234567890",
    access_token: "acc_123",
    refresh_token: "ref_123",
    authorization: "Bearer abcdef123456",
    secret: "shh",
    password: "pw",
    api_key: "key_123"
  });
  assert.equal(san.maxTokens, 1600, "maxTokens must NOT be redacted");
  assert.equal(san.max_tokens, 1150, "max_tokens must NOT be redacted");
  assert.equal(san.prompt_tokens, 420);
  assert.equal(san.completion_tokens, 210);
  assert.equal(san.total_tokens, 630);
  for (const k of ["token", "kin_token", "access_token", "refresh_token", "authorization", "secret", "password", "api_key"]) {
    assert.equal(san[k], "[REDACTED]", `${k} must remain redacted`);
  }

  // 4. Help Night Vision emoji wrapping
  const helpUiSrc = fs.readFileSync(path.join(ROOT, "screen", "help_ui.js"), "utf8");
  assert.ok(helpUiSrc.includes("appendTextWithNvEmojis") && helpUiSrc.includes('class: "nv-emoji"'), "help_ui.js must wrap page icons and inline emojis with .nv-emoji");
  assert.equal(helpUiSrc.includes("innerHTML"), false, "help_ui.js must remain free of innerHTML");
});


await test("47. v1.8.0 AI Reasoning, Configurable max_tokens, finish_reason Retry/Fallback, Per-Model Breaker & Backoff", async () => {
  const { normalizeKinSettings } = await import("../screen/shared_utils.js");
  const { kinAiChatCompletion, filesPut, filesGetJson } = await import("../backend/kin_cli.js");
  const { checkAndConsumeAiBudget, recordAiOutcome, getAiGuardStatus, updateAiGuardLimits, resetAiGuard, resetRunCounters, AiGuardError } = await import("../backend/ai_guard.js");
  const { summarizeChatIncremental, shortenSummaryCascade } = await import("../backend/chat_summarizer.js");
  const { runKinChatTurn } = await import("../backend/kin_companion.js");
  const { sanitizeDebugValue, resetDebugConfigCache } = await import("../backend/debug_logger.js");

  // 1. Settings normalization, clamping (500..16000), and backward compatibility
  const legacyNorm = normalizeKinSettings({
    version: 1,
    summarization: { enabled: true, inactivityMinutes: 20 },
    assistants: { sky_assistant: { personality: "Calm", temperature: 0.5 }, sky_expert: { personality: "Deep", temperature: 0.8 } }
  });
  assert.equal(legacyNorm.summarization.model, "kin/flash");
  assert.equal(legacyNorm.summarization.flashMaxTokens, 4000);
  assert.equal(legacyNorm.summarization.midMaxTokens, 6000);
  assert.equal(legacyNorm.summarization.flashNoReasoning, true);
  assert.equal(legacyNorm.assistants.sky_assistant.maxTokens, 4000);
  assert.equal(legacyNorm.assistants.sky_assistant.noReasoning, false);
  assert.equal(legacyNorm.assistants.sky_expert.maxTokens, 6000);
  assert.equal("noReasoning" in legacyNorm.assistants.sky_expert, false, "sky_expert must never expose noReasoning");

  const clampedNorm = normalizeKinSettings({
    summarization: { model: "kin/mid", flashMaxTokens: 100, midMaxTokens: 99999, flashNoReasoning: false },
    assistants: { sky_assistant: { maxTokens: 50, noReasoning: true }, sky_expert: { maxTokens: 50000, noReasoning: true } }
  });
  assert.equal(clampedNorm.summarization.model, "kin/mid");
  assert.equal(clampedNorm.summarization.flashMaxTokens, 500);
  assert.equal(clampedNorm.summarization.midMaxTokens, 16000);
  assert.equal(clampedNorm.summarization.flashNoReasoning, false);
  assert.equal(clampedNorm.assistants.sky_assistant.maxTokens, 500);
  assert.equal(clampedNorm.assistants.sky_assistant.noReasoning, true);
  assert.equal(clampedNorm.assistants.sky_expert.maxTokens, 16000);
  assert.equal("noReasoning" in clampedNorm.assistants.sky_expert, false);

  // 2. no_reasoning gating + metadata exposure + debug redaction of reasoning_tokens
  resetRunCounters();
  await resetAiGuard({ resetBreaker: true, resetCounters: true, resetLimits: true });
  await filesPut("state/debug_config.json", { enabled: true, detail_level: "full", include_raw_payloads: true, categories: ["kin_flash", "kin_mid", "chat_summary", "errors"] });
  resetDebugConfigCache();

  const sentBodies = [];
  const captureFetch = (content, finishReason = "stop", usage = { prompt_tokens: 100, completion_tokens: 50, reasoning_tokens: 30, completion_tokens_details: { reasoning_tokens: 30 } }) => async (_url, opts) => {
    sentBodies.push(JSON.parse(opts.body));
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ finish_reason: finishReason, message: { role: "assistant", content } }], usage })
    };
  };

  // kin/flash with noReasoning: true sends no_reasoning: true
  const flashMeta = await kinAiChatCompletion({
    model: "kin/flash", messages: [{ role: "user", content: "hi" }], maxTokens: 4000, noReasoning: true, returnMeta: true, mode: "interactive",
    fetchFn: captureFetch("Hello sky")
  });
  assert.equal(sentBodies[0].no_reasoning, true, "kin/flash with noReasoning: true must send no_reasoning: true");
  assert.equal(flashMeta.finishReason, "stop");
  assert.equal(flashMeta.usage.reasoning_tokens, 30);

  // kin/flash with noReasoning: false omits no_reasoning
  await kinAiChatCompletion({
    model: "kin/flash", messages: [{ role: "user", content: "hi" }], maxTokens: 4000, noReasoning: false, mode: "interactive",
    fetchFn: captureFetch("Hello sky")
  });
  assert.equal("no_reasoning" in sentBodies[1], false, "kin/flash with noReasoning: false must omit no_reasoning");

  // kin/mid NEVER sends no_reasoning even if caller passes noReasoning: true
  await kinAiChatCompletion({
    model: "kin/mid", messages: [{ role: "user", content: "hi" }], maxTokens: 6000, noReasoning: true, mode: "interactive",
    fetchFn: captureFetch("Deep sky answer")
  });
  assert.equal("no_reasoning" in sentBodies[2], false, "kin/mid must NEVER receive no_reasoning");

  // Empty response attaches finishReason and logs unredacted reasoning_tokens
  let emptyErr = null;
  try {
    await kinAiChatCompletion({
      model: "kin/flash", messages: [{ role: "user", content: "hi" }], maxTokens: 4000, noReasoning: false, mode: "interactive",
      fetchFn: captureFetch("", "length", { prompt_tokens: 120, completion_tokens: 4000, reasoning_tokens: 4000 })
    });
  } catch (e) { emptyErr = e; }
  assert.ok(emptyErr && emptyErr.errorKind === "empty_response" && emptyErr.finishReason === "length", "Empty response error must attach finishReason");
  const sanUsage = sanitizeDebugValue({ reasoning_tokens: 4000, completion_tokens_details: { reasoning_tokens: 4000 }, flashMaxTokens: 4000, midMaxTokens: 6000 });
  assert.equal(sanUsage.reasoning_tokens, 4000);
  assert.equal(sanUsage.completion_tokens_details.reasoning_tokens, 4000);
  assert.equal(sanUsage.flashMaxTokens, 4000);
  assert.equal(sanUsage.midMaxTokens, 6000);
  await filesPut("state/debug_config.json", { enabled: false });
  resetDebugConfigCache();

  // 3. AI Assistant finish_reason === "length": NO auto-retry; manual retryWithBoost uses non-cumulative 1.5x max_tokens
  resetRunCounters();
  await resetAiGuard({ resetBreaker: true, resetCounters: true, resetLimits: true });
  const assistantCalls = [];
  const assistantFetch = async (_url, opts) => {
    const b = JSON.parse(opts.body);
    assistantCalls.push({ model: b.model, max_tokens: b.max_tokens, no_reasoning: b.no_reasoning });
    if (assistantCalls.length === 1) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "" } }] }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ reply: "Sirius is bright tonight!", search: null, actions: [] }) } }] }) };
  };
  let lenErr = null;
  try {
    await runKinChatTurn({
      kinId: "ai:sky_assistant",
      userMessage: "What is bright tonight?",
      skyContext: { location: { name: "Test", lat: 0, lon: 0 }, timeIso: new Date().toISOString() },
      aiConfig: { personality: "Helpful", temperature: 0.65, maxTokens: 4000, noReasoning: false }
    }, { fetchFn: assistantFetch });
  } catch (e) { lenErr = e; }
  assert.ok(lenErr && lenErr.errorKind === "length_truncated", "AI assistant must throw length_truncated without auto-retrying");
  assert.equal(lenErr.baseMaxTokens, 4000);
  assert.equal(lenErr.boostedMaxTokens, 6000);
  assert.deepEqual(assistantCalls.map((c) => c.max_tokens), [4000], "AI assistant must NOT auto-retry on finish_reason === length");

  // Manual retry with retryWithBoost: true uses 1.5x base (6000), and repeated retries stay non-cumulative (still 6000)
  const aiTurn = await runKinChatTurn({
    kinId: "ai:sky_assistant",
    userMessage: "What is bright tonight?",
    skyContext: { location: { name: "Test", lat: 0, lon: 0 }, timeIso: new Date().toISOString() },
    aiConfig: { personality: "Helpful", temperature: 0.65, maxTokens: 4000, noReasoning: false },
    retryWithBoost: true
  }, { fetchFn: assistantFetch });
  assert.equal(aiTurn.reply, "Sirius is bright tonight!");
  await runKinChatTurn({
    kinId: "ai:sky_assistant",
    userMessage: "What is bright tonight?",
    skyContext: { location: { name: "Test", lat: 0, lon: 0 }, timeIso: new Date().toISOString() },
    aiConfig: { personality: "Helpful", temperature: 0.65, maxTokens: 4000, noReasoning: false },
    retryWithBoost: true
  }, { fetchFn: assistantFetch });
  assert.deepEqual(assistantCalls.map((c) => c.max_tokens), [4000, 6000, 6000], "Manual retryWithBoost must be non-cumulative 1.5x (6000, never 9000)");
  assert.ok(assistantCalls.every((c) => c.no_reasoning === undefined), "Sky Assistant default noReasoning: false must omit no_reasoning");

  // 4. Summarization finish_reason === "length": NO auto-retry (goes straight to failure/backoff)
  resetRunCounters();
  await resetAiGuard({ resetBreaker: true, resetCounters: true, resetLimits: true });
  await saveKinSettings({
    summarization: { enabled: true, model: "kin/flash", flashMaxTokens: 4000, midMaxTokens: 6000, flashNoReasoning: true, inactivityMinutes: 10, checkpointMessages: 2, checkpointChars: 100, ttlHours: 12, maxSlotsPerKin: 3 }
  });
  const now18 = Date.now();
  await saveChatDoc({
    kinId: "k_v18", chatId: "len_retry", kind: "subject", title: "Jupiter",
    lastMessageAtMs: now18 - 1800000, unsummarizedCount: 2, unsummarizedChars: 120,
    messages: [
      { id: "v18_1", role: "user", text: "Let's observe Jupiter's Great Red Spot tonight.", ts: now18 - 1900000 },
      { id: "v18_2", role: "kin", text: "Jupiter is high in the east after sunset.", ts: now18 - 1800000 }
    ]
  });
  const sumLenCalls = [];
  const sumLenFetch = async (_url, opts) => {
    const b = JSON.parse(opts.body);
    sumLenCalls.push({ model: b.model, max_tokens: b.max_tokens, no_reasoning: b.no_reasoning });
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "" } }] }) };
  };
  let sumLenErr = null;
  try {
    await summarizeChatIncremental({ kinId: "k_v18", chatId: "len_retry", kinName: "Nova", nowMs: now18, fetchFn: sumLenFetch, tellFn: async () => ({ ok: true, code: 0 }) });
  } catch (e) { sumLenErr = e; }
  assert.ok(sumLenErr && sumLenErr.errorKind === "length_truncated", "Summarization must throw length_truncated without auto-retrying");
  assert.deepEqual(sumLenCalls.map((c) => c.max_tokens), [4000], "Summary must NOT auto-retry on finish_reason === length");
  assert.ok(sumLenCalls.every((c) => c.no_reasoning === true), "Flash summarization must send no_reasoning: true by default");

  // 5. Non-length empty on kin/flash falls back ONCE to kin/mid (no same-model max_tokens bump)
  resetRunCounters();
  await resetAiGuard({ resetBreaker: true, resetCounters: true, resetLimits: true });
  await saveChatDoc({
    kinId: "k_v18", chatId: "stop_fb", kind: "subject", title: "Mars",
    lastMessageAtMs: now18 - 1800000, unsummarizedCount: 2, unsummarizedChars: 120,
    messages: [
      { id: "v18_s1", role: "user", text: "Check Mars opposition details.", ts: now18 - 1900000 },
      { id: "v18_s2", role: "kin", text: "Mars is bright and reddish tonight.", ts: now18 - 1800000 }
    ]
  });
  const stopFbCalls = [];
  const stopFbFetch = async (_url, opts) => {
    const b = JSON.parse(opts.body);
    stopFbCalls.push({ model: b.model, max_tokens: b.max_tokens, no_reasoning: b.no_reasoning });
    if (b.model === "kin/flash") {
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "" } }] }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "Reviewed Mars opposition details and noted Mars shines brightly tonight." } }] }) };
  };
  const stopFbRes = await summarizeChatIncremental({ kinId: "k_v18", chatId: "stop_fb", kinName: "Nova", nowMs: now18, fetchFn: stopFbFetch, tellFn: async () => ({ ok: true, code: 0 }) });
  assert.equal(stopFbRes.ok, true);
  assert.equal(stopFbRes.modelUsed, "kin/mid");
  assert.equal(stopFbCalls.length, 2, "Non-length empty on kin/flash must NOT retry flash, only fall back once to kin/mid");
  assert.equal(stopFbCalls[0].model, "kin/flash");
  assert.equal(stopFbCalls[1].model, "kin/mid");
  assert.equal(stopFbCalls[1].max_tokens, 6000);
  assert.equal(stopFbCalls[1].no_reasoning, undefined, "kin/mid fallback must never send no_reasoning");

  // 6. Shortening cascade uses configured generous max_tokens & flashNoReasoning (not old 550)
  resetRunCounters();
  await resetAiGuard({ resetBreaker: true, resetCounters: true, resetLimits: true });
  const shortCalls = [];
  const shortRes = await shortenSummaryCascade("A".repeat(1200), {
    mode: "auto", kinId: "k_v18", flashMaxTokens: 4500, midMaxTokens: 6500, flashNoReasoning: true,
    fetchFn: async (_url, opts) => {
      const b = JSON.parse(opts.body);
      shortCalls.push({ model: b.model, max_tokens: b.max_tokens, no_reasoning: b.no_reasoning });
      if (b.model === "kin/flash") return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "B".repeat(1100) } }] }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "Concise condensed summary under 980 chars for Kin memory." } }] }) };
    }
  });
  assert.equal(shortRes.truncated, false);
  assert.equal(shortCalls[0].max_tokens, 4500);
  assert.equal(shortCalls[0].no_reasoning, true);
  assert.equal(shortCalls[1].max_tokens, 6500);
  assert.equal(shortCalls[1].no_reasoning, undefined);

  // 7. Real sliding-window retryAfterMs, kin_tell budget separation & per-model circuit breaker isolation
  resetRunCounters();
  await resetAiGuard({ resetBreaker: true, resetCounters: true, resetLimits: true });
  await updateAiGuardLimits({
    auto: { globalHour: 2, globalDay: 10, kin_flash: { hour: 2, day: 10 }, kin_mid: { hour: 2, day: 10 }, kin_tell: { hour: 2, day: 10 }, kin_ask: { hour: 0, day: 0 } },
    circuitBreaker: { maxConsecutiveFailures: 2, cooldownMs: 30 * 60_000, creditsCooldownMs: 60 * 60_000 }
  });
  const t0 = 1_700_000_000_000;
  assert.equal((await checkAndConsumeAiBudget({ callType: "kin_flash", mode: "auto", nowMs: t0 })).allowed, true);
  assert.equal((await checkAndConsumeAiBudget({ callType: "kin_flash", mode: "auto", nowMs: t0 + 10 * 60_000 })).allowed, true);
  // 3rd kin_flash hits globalHour=2 at t0 + 20m -> oldest event at t0 expires in 40m (+5s margin), NOT hardcoded 15m!
  const blockedFlash = await checkAndConsumeAiBudget({ callType: "kin_flash", mode: "auto", nowMs: t0 + 20 * 60_000 });
  assert.equal(blockedFlash.allowed, false);
  assert.ok(blockedFlash.retryAfterMs >= 40 * 60_000 && blockedFlash.retryAfterMs <= 40 * 60_000 + 10_000, `Expected real retryAfterMs ~40m, got ${blockedFlash.retryAfterMs}`);
  // kin_tell is separated from auto.globalHour so it is STILL allowed even though auto.globalHour is full!
  const tellStillAllowed = await checkAndConsumeAiBudget({ callType: "kin_tell", mode: "auto", nowMs: t0 + 20 * 60_000 });
  assert.equal(tellStillAllowed.allowed, true, "kin_tell must not be blocked by auto.globalHour AI model cap");

  // Per-model circuit breaker: 2 consecutive kin_flash failures trip ONLY kin_flash, NOT kin_mid or kin_tell
  resetRunCounters();
  await resetAiGuard({ resetBreaker: true, resetCounters: true, resetLimits: true });
  await updateAiGuardLimits({ circuitBreaker: { maxConsecutiveFailures: 2, cooldownMs: 30 * 60_000, creditsCooldownMs: 60 * 60_000 } });
  await recordAiOutcome({ callType: "kin_flash", mode: "auto", ok: false, errorKind: "empty_response", nowMs: t0 });
  await recordAiOutcome({ callType: "kin_flash", mode: "auto", ok: false, errorKind: "empty_response", nowMs: t0 + 1000 });
  assert.equal((await checkAndConsumeAiBudget({ callType: "kin_flash", mode: "auto", nowMs: t0 + 2000 })).allowed, false, "kin_flash breaker must be open");
  assert.equal((await checkAndConsumeAiBudget({ callType: "kin_mid", mode: "auto", nowMs: t0 + 2000 })).allowed, true, "kin_mid must remain unaffected by kin_flash breaker");
  assert.equal((await checkAndConsumeAiBudget({ callType: "kin_tell", mode: "auto", nowMs: t0 + 2000 })).allowed, true, "kin_tell must remain unaffected by kin_flash breaker");
  // HTTP 402 trips GLOBAL breaker and blocks ALL models
  await recordAiOutcome({ callType: "kin_flash", mode: "auto", ok: false, errorKind: "credits_exhausted", statusCode: 402, nowMs: t0 + 3000 });
  assert.equal((await checkAndConsumeAiBudget({ callType: "kin_mid", mode: "auto", nowMs: t0 + 4000 })).allowed, false, "HTTP 402 must block kin_mid globally");
  assert.equal((await checkAndConsumeAiBudget({ callType: "kin_tell", mode: "interactive", nowMs: t0 + 4000 })).allowed, false, "HTTP 402 must block interactive calls globally");
  await resetAiGuard({ resetBreaker: true, resetCounters: true, resetLimits: true });
  resetRunCounters();

  // 8. pendingSummary index sync + AiGuardError backoff escalation & pause
  await saveChatDoc({
    kinId: "k_v18", chatId: "pend_sync", kind: "subject", title: "Andromeda",
    lastMessageAtMs: now18 - 1800000, unsummarizedCount: 2, unsummarizedChars: 90,
    messages: [
      { id: "ps_1", role: "user", text: "Let's look at Andromeda M31 tonight.", ts: now18 - 1900000 },
      { id: "ps_2", role: "kin", text: "M31 is well placed in the northeast.", ts: now18 - 1800000 }
    ]
  });
  const okSumFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "Discussed observing Andromeda Galaxy M31 in the northeast sky tonight." } }] }) });
  // Trigger 4 consecutive blocked kin_tell failures -> must sync index unsummarizedCount/Chars AND escalate backoff -> pause on 4th
  const retryDelays = [];
  for (let i = 0; i < 4; i++) {
    let failed = false;
    try {
      await summarizeChatIncremental({
        kinId: "k_v18", chatId: "pend_sync", kinName: "Nova", force: i > 0, nowMs: now18 + i * 1000,
        fetchFn: okSumFetch,
        tellFn: async () => ({ ok: false, code: 429, statusCode: 429, errorKind: "AI_RATE_LIMITED", blocked: true, retryAfterMs: 5 * 60_000, stderr: "rate limited" })
      });
    } catch (e) {
      failed = true;
      assert.ok(e instanceof AiGuardError, "Blocked tellFn must throw AiGuardError");
    }
    assert.equal(failed, true);
    const idxNow = await filesGetJson("kin_chat/index.json");
    const entry = idxNow.chats["k_v18::pend_sync"];
    if (i === 0) {
      assert.equal(entry.unsummarizedCount, 1, "Index unsummarizedCount must sync with pendingSummary shard");
      assert.equal(entry.unsummarizedChars, 0, "Index unsummarizedChars must sync with pendingSummary shard");
    }
    if (i < 3) {
      retryDelays.push(entry.summaryNextRetryAtMs - (now18 + i * 1000));
      assert.equal(entry.summaryPaused, false);
    } else {
      assert.equal(entry.summaryPaused, true, "4th consecutive AiGuardError must pause summary instead of looping forever");
      assert.equal(entry.summaryNextRetryAtMs, null);
    }
  }
  assert.deepEqual(retryDelays, [15 * 60_000, 60 * 60_000, 360 * 60_000], "AiGuardError backoff must escalate 15m -> 60m -> 360m");

  // 9. Integration Options UI controls & prominent credit warning
  const compSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_companion.js"), "utf8");
  for (const id of ["opt-sum-credit-warn", "opt-sum-model", "opt-sum-flash-tokens", "opt-sum-mid-tokens", "opt-sum-flash-noreason", "opt-ai-max-tokens", "opt-ai-noreason"]) {
    assert.ok(compSrc.includes(id), `screen/kin_companion.js must include #${id}`);
  }
  assert.ok(compSrc.includes("kin.summaries_warn"), "Summarization section must warn about AI credit usage");
  const stylesSrc = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  assert.ok(stylesSrc.includes(".kin-opt-field"), "styles.css must define .kin-opt-field stacked layout");
  assert.equal(/<label class="muted-small"[^>]*>[^<]*<(?:input|select)/.test(compSrc), false, "Integration Options labels must use stacked .kin-opt-field instead of unspaced inline labels");
});

await test("48. v1.9.0: Custom Speeds, Reminder Time Window, Debug Token Preservation, Payload Budgeting, Astronomy Overhaul & Night Vision", async () => {
  const {
    formatPlaybackSpeed,
    stepPlaybackSpeed,
    normalizeTimeWindow,
    formatTimeWindowLabel,
    isMinutesInTimeWindow,
    clampWakeIntoTimeWindow,
    chatStoragePath,
    optNum
  } = await import("../screen/shared_utils.js");
  const { checkReminderFeasibility } = await import("../screen/reminder_feasibility.js");
  const { computeNextReminderWindow, pruneExpiredReminders } = await import("../backend/reminders.js");
  const { sanitizeDebugValue } = await import("../backend/debug_logger.js");
  const { buildStructuredAskPrompt, buildAiAssistantMessages, normalizeAlternatingHistory } = await import("../backend/kin_companion.js");
  const { HELP_PAGES, HELP_CREDITS } = await import("../screen/help_content.js");

  // 1. Custom playback speed formatting & smooth stepping
  assert.equal(formatPlaybackSpeed(0, { timeLive: true }), "Live");
  assert.equal(formatPlaybackSpeed(0), "Paused");
  assert.equal(formatPlaybackSpeed(1800), "30m/s");
  assert.equal(formatPlaybackSpeed(-120), "-2m/s");
  assert.equal(formatPlaybackSpeed(15), "15x");
  assert.equal(formatPlaybackSpeed(7200), "2h/s");
  assert.equal(formatPlaybackSpeed(172800), "2d/s");
  assert.equal(formatPlaybackSpeed(900), "15m/s");
  assert.equal(stepPlaybackSpeed(1800, 1), 3600);
  assert.equal(stepPlaybackSpeed(-1800, -1), -3600);
  assert.equal(stepPlaybackSpeed(15, 1), 60);
  assert.equal(stepPlaybackSpeed(0, -1), -60);

  // 2. Reminder Time Window (normal + overnight wraparound + clamping + feasibility + scheduling)
  const normDay = normalizeTimeWindow({ enabled: true, start: "19:00", end: "23:30" });
  assert.equal(formatTimeWindowLabel(normDay), "19:00–23:30");
  assert.equal(isMinutesInTimeWindow(20 * 60, normDay), true);
  assert.equal(isMinutesInTimeWindow(18 * 60, normDay), false);
  const normWrap = normalizeTimeWindow({ enabled: true, start: "21:00", end: "02:00" });
  assert.equal(isMinutesInTimeWindow(23 * 60, normWrap), true);
  assert.equal(isMinutesInTimeWindow(90, normWrap), true);
  assert.equal(isMinutesInTimeWindow(12 * 60, normWrap), false);
  const evMs = Date.UTC(2026, 11, 20, 21, 15, 0);
  const clamped = clampWakeIntoTimeWindow(evMs - 40 * 60000, evMs, 0, normWrap);
  assert.equal(clamped, Date.UTC(2026, 11, 20, 21, 0, 0), "Wake before window start must clamp to window start");
  // Feasibility rejects daytime-only window for dark-sky target
  const dayTwFeas = checkReminderFeasibility({
    triggerType: "object_best_vis",
    targets: [{ name: "M42", kind: "dso", ra: 5.588, dec: -5.39, mag: 4.0 }],
    useLightSettings: true,
    timeWindow: { enabled: true, start: "10:00", end: "14:00" }
  }, { loc: { name: "UTC Test", lat: 35.2, lon: 0, tz: "UTC" }, bortle: 3, equipmentMode: "naked_eye", nowMs: Date.UTC(2026, 11, 1, 0, 0, 0) });
  assert.equal(dayTwFeas.ok, false, "Daytime-only window must fail feasibility for dark-sky M42");
  // Backend scheduling respects overnight window
  const twWin = computeNextReminderWindow({
    id: "tw_sched", enabled: true, triggerType: "object_best_vis",
    targets: [{ name: "Sirius", kind: "star", ra: 6.7525, dec: -16.716, mag: -1.44 }],
    useLightSettings: false, delivery: "soon", recurrence: "once",
    timeWindow: { enabled: true, start: "22:00", end: "03:00" },
    locationSpec: { mode: "current", snapshot: { name: "UTC Spot", lat: 35.2, lon: 0, tz: "UTC" } }
  }, { nowMs: Date.UTC(2026, 11, 15, 12, 0, 0) });
  assert.ok(twWin, "Sirius should find window in 22:00–03:00 UTC");
  const evMin = new Date(twWin.nextEventIso).getUTCHours() * 60 + new Date(twWin.nextEventIso).getUTCMinutes();
  assert.equal(isMinutesInTimeWindow(evMin, normWrap), true, `Scheduled event ${twWin.nextEventIso} must fall inside 21:00–02:00`);

  // 3. Debug logger preserves all AI usage token counters while redacting secrets
  const dbg = sanitizeDebugValue({
    maxTokens: 4000,
    prompt_tokens_details: { cached_tokens: 1152, cache_write_tokens: 256, audio_tokens: 0, video_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: 1117, image_tokens: 0, audio_tokens: 12 },
    token: "secret_1",
    kin_token: "kk_secret",
    access_token: "acc_secret",
    authorization: "Bearer eyJabc123",
    api_key: "sk-12345"
  });
  assert.equal(dbg.prompt_tokens_details.cache_write_tokens, 256);
  assert.equal(dbg.prompt_tokens_details.audio_tokens, 0);
  assert.equal(dbg.prompt_tokens_details.video_tokens, 0);
  assert.equal(dbg.completion_tokens_details.image_tokens, 0);
  assert.equal(dbg.completion_tokens_details.audio_tokens, 12);
  assert.equal(dbg.completion_tokens_details.reasoning_tokens, 1117);
  for (const k of ["token", "kin_token", "access_token", "authorization", "api_key"]) {
    assert.equal(dbg[k], "[REDACTED]", `${k} must stay redacted`);
  }

  // 4. Budget-aware progressive trimming, history dedup, collision-proof chatStoragePath & Number(null) guards
  const hugeCtx = {
    location: { name: "Flagstaff", lat: 35.2, lon: -111.65, bortle: 3 },
    timeIso: "2026-12-20T03:00:00Z",
    selected: { name: "Andromeda Galaxy", kind: "dso", summary: "S".repeat(140) },
    logSummary: { pinned: Array.from({ length: 40 }, (_, i) => `Very Long Pinned Object Name #${i} ${"X".repeat(60)}`) },
    reminders: Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, title: `Long Reminder Title ${i} ${"Y".repeat(60)}` })),
    topObjects: Array.from({ length: 15 }, (_, i) => ({ name: `Obj ${i}`, kind: "star", alt: 40, az: 180 })),
    topEvents: Array.from({ length: 15 }, (_, i) => ({ name: `Event ${i} ${"Z".repeat(50)}`, type: "comet" }))
  };
  const fittedPrompt = buildStructuredAskPrompt({
    kinName: "Nova",
    userMessage: "What am I looking at?",
    history: Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? "kin" : "user", text: "H".repeat(260) })),
    skyContext: hugeCtx
  });
  assert.ok(fittedPrompt.length <= 7800, `Prompt exceeded 7800 chars: ${fittedPrompt.length}`);
  assert.ok(fittedPrompt.includes("Andromeda Galaxy"), "Selected object must survive progressive context trimming");
  const aiMsgs = buildAiAssistantMessages({ assistant: { key: "sky_assistant", name: "Sky Assistant" }, userMessage: "Hi", skyContext: hugeCtx });
  assert.ok(aiMsgs[1].content.includes("Andromeda Galaxy"));
  const longMsg = "Q".repeat(600);
  const dedup = normalizeAlternatingHistory([{ role: "user", text: longMsg }], longMsg, { maxChars: 320 });
  assert.equal(dedup.length, 0, "Long currentUserText must dedup against sliced history");
  const pA = chatStoragePath("k1", "subj_dso_" + "a".repeat(60) + "_1");
  const pB = chatStoragePath("k1", "subj_dso_" + "a".repeat(60) + "_2");
  assert.notEqual(pA, pB, "Long chatIds with same 48-char prefix must hash to distinct paths");
  assert.equal(optNum(null), null);
  assert.equal(optNum(""), null);
  assert.equal(optNum(false), null);
  assert.equal(optNum(0), 0);
  const pruned = pruneExpiredReminders([{ id: "u1", status: "expired", expiredAtMs: null }, { id: "u2", status: "expired", expiredAtMs: Date.now() - 40 * 86400000 }], Date.now());
  assert.equal(pruned.kept.some((x) => x.id === "u1"), true, "Null expiredAtMs must NOT coerce to 0 and get pruned");
  assert.equal(pruned.kept.some((x) => x.id === "u2"), false);

  // 5. Astronomy accuracy benchmarks (ΔT, ELP-2000/82, WGS-84 parallax, eclipses, JPL/Mallama, comet Halley, extinction)
  assert.ok(Math.abs(astro.deltaTSeconds(2026) - 75.07) < 0.5, "Espenak 2005–2050 ΔT polynomial at 2026 = 75.07s");
  const m47 = astro.moonPosition(new Date("1992-04-11T23:59:01.6Z"));
  assert.ok(Math.abs(m47.eclLon - 133.16726) < 0.01 && Math.abs(m47.eclLat - -3.22913) < 0.01 && Math.abs(m47.distKm - 368409.7) < 25, "Meeus Ex. 47.a ELP-2000/82 check");
  const geoM = astro.moonPosition(new Date("2026-12-20T00:00:00Z"));
  const topoM = astro.topocentricMoonPosition(new Date("2026-12-20T00:00:00Z"), 40.71, -74.01);
  assert.ok(Math.abs(topoM.dec - geoM.dec) > 0.1 || Math.abs(topoM.ra - geoM.ra) > 0.01, "Topocentric parallax must shift lunar position");
  const ec24 = astro.findGreatestSolarEclipsePoint(new Date("2024-04-08T18:18:00Z"));
  assert.ok(ec24 && Math.abs(ec24.lat - 25.3) < 0.5 && Math.abs(ec24.lon - -104.2) < 0.5, "2024-04-08 greatest eclipse point");
  const ec26 = astro.findGreatestSolarEclipsePoint(new Date("2026-08-12T17:46:00Z"));
  assert.ok(ec26 && Math.abs(ec26.lat - 65.2) < 0.5 && Math.abs(ec26.lon - -25.2) < 0.5, "2026-08-12 greatest eclipse point");
  const tpJd = astro.julianDate(new Date(Date.UTC(2026, 5, 1)));
  const cNear = astro.cometPosition({ q: 0.5, e: 0.9998, i: 30, node: 40, argP: 50, tpJd, h: 5 }, new Date(Date.UTC(2026, 6, 15)));
  const cHyp = astro.cometPosition({ q: 0.5, e: 1.00015, i: 30, node: 40, argP: 50, tpJd, h: 5 }, new Date(Date.UTC(2026, 6, 15)));
  assert.ok(cNear && cHyp && Number.isFinite(cNear.distAU) && Number.isFinite(cHyp.distAU), "Halley solver must converge for near-parabolic & hyperbolic comets");
  assert.ok(astro.extinctionMag(90) < astro.extinctionMag(10) && astro.extinctionMag(10) > 0.5, "Pickering extinction must grow toward horizon");

  // 6. Help Chapter 6, Credits, Custom Help Dropdown & Night Vision wiring
  const ch6 = HELP_PAGES.find((p) => p.id === "kin_companion");
  assert.ok(ch6 && JSON.stringify(ch6.blocks).includes("Time Window"), "Help Chapter 6 must document Reminder Time Window");
  const crJson = JSON.stringify(HELP_CREDITS.sources);
  for (const s of ["Standish", "Mallama", "Espenak", "Sæmundsson", "Pickering"]) {
    assert.ok(crJson.includes(s), `HELP_CREDITS must cite ${s}`);
  }
  const helpUi = fs.readFileSync(path.join(ROOT, "screen", "help_ui.js"), "utf8");
  assert.ok(helpUi.includes('role="listbox"') || helpUi.includes('"listbox"'), "help_ui.js must use custom combobox/listbox chapter dropdown");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes('document.documentElement.classList.toggle("night-vision"'), "app.js must toggle night-vision on <html>");
  const remUi = fs.readFileSync(path.join(ROOT, "screen", "kin_reminders_ui.js"), "utf8");
  const queryFormUi = fs.readFileSync(path.join(ROOT, "screen", "query_form_ui.js"), "utf8");
  assert.ok(remUi.includes("kin-list-busy-overlay") && remUi.includes('prefix: "rem"') && queryFormUi.includes('id("tw-mode")'), "kin_reminders_ui.js / query_form_ui.js must include Time Window controls and scoped busy overlay");
});

await test("49. v1.9.1 Static Undefined-Identifier Guard, Renderer hitTest/_drawMapEvents, sky_events Moon & QA Fixes", async () => {
  // 1. Static import/export & undefined-call guard across all deployed backend/*.js and screen/*.js
  const jsFiles = [];
  for (const dir of ["backend", "screen"]) {
    const absDir = path.join(ROOT, dir);
    for (const name of fs.readdirSync(absDir)) {
      if (name.endsWith(".js")) jsFiles.push(path.join(absDir, name));
    }
  }
  const JS_GLOBALS = new Set([
    "if", "for", "while", "switch", "catch", "return", "typeof", "await", "import", "super", "delete", "void",
    "yield", "throw", "else", "do", "case", "with", "new", "function", "class", "get", "set", "async", "of", "in",
    "Math", "Number", "String", "Boolean", "Object", "Array", "Date", "RegExp", "Error", "TypeError", "RangeError",
    "SyntaxError", "Map", "Set", "WeakMap", "WeakSet", "Promise", "JSON", "Symbol", "BigInt", "Float32Array",
    "Float64Array", "Int32Array", "Uint8Array", "Uint16Array", "Uint32Array", "ArrayBuffer", "DataView", "URL",
    "URLSearchParams", "TextEncoder", "TextDecoder", "Blob", "FileReader", "AbortController", "Event", "CustomEvent",
    "PointerEvent", "MouseEvent", "KeyboardEvent", "DOMParser", "Image", "Option", "Intl", "Reflect", "Proxy",
    "console", "window", "document", "navigator", "location", "history", "localStorage", "sessionStorage",
    "performance", "crypto", "fetch", "setTimeout", "clearTimeout", "setInterval", "clearInterval",
    "requestAnimationFrame", "cancelAnimationFrame", "queueMicrotask", "structuredClone", "atob", "btoa",
    "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI", "parseInt", "parseFloat", "isNaN",
    "isFinite", "globalThis", "process", "Buffer", "getComputedStyle", "matchMedia", "ResizeObserver",
    "IntersectionObserver", "MutationObserver", "CSS", "HTMLElement", "Node", "Element", "Path2D", "WebSocket",
    "AbortSignal", "this", "arguments"
  ]);
  const stripCode = (src) => {
    let out = "";
    let i = 0;
    const skipStr = (q) => {
      i++;
      while (i < src.length && src[i] !== q) { if (src[i] === "\\") i++; i++; }
      i++;
    };
    const skipTpl = () => {
      out += " "; i++;
      while (i < src.length) {
        if (src[i] === "\\") { i += 2; continue; }
        if (src[i] === "`") { i++; break; }
        if (src[i] === "$" && src[i + 1] === "{") {
          out += " "; i += 2;
          let depth = 1;
          while (i < src.length && depth > 0) {
            const c = src[i], n = src[i + 1];
            if (c === "'" || c === '"') { out += " "; skipStr(c); continue; }
            if (c === "`") { skipTpl(); continue; }
            if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
            if (c === "/" && n === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i += 2; continue; }
            if (c === "{") depth++;
            else if (c === "}") { depth--; if (depth === 0) { out += " "; i++; break; } }
            out += c; i++;
          }
          continue;
        }
        i++;
      }
    };
    const prevNonWs = () => {
      for (let p = out.length - 1; p >= 0; p--) if (!/\s/.test(out[p])) return out[p];
      return "";
    };
    const skipRegex = () => {
      const start = i;
      let j = i + 1, inCls = false;
      while (j < src.length && src[j] !== "\n") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "[") inCls = true;
        else if (src[j] === "]") inCls = false;
        else if (src[j] === "/" && !inCls) {
          j++; while (j < src.length && /[a-z]/i.test(src[j])) j++;
          out += " "; i = j; return true;
        }
        j++;
      }
      i = start; return false;
    };
    while (i < src.length) {
      const ch = src[i], nx = src[i + 1];
      if (ch === "/" && nx === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
      if (ch === "/" && nx === "*") { i += 2; while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++; i += 2; continue; }
      const pnw = prevNonWs();
      const afterRegexKw = /\b(?:return|case|throw|in|of|typeof|void|delete|await|yield)\s*$/.test(out.slice(-24));
      if (ch === "/" && ((pnw && "=([,:!&|?;{~+-*%^".includes(pnw)) || afterRegexKw) && skipRegex()) continue;
      if (ch === "'" || ch === '"') { out += " 0 "; skipStr(ch); continue; }
      if (ch === "`") { skipTpl(); out += " 0 "; continue; }
      out += ch; i++;
    }
    return out;
  };
  const exportsByFile = new Map();
  for (const fp of jsFiles) {
    const raw = fs.readFileSync(fp, "utf8");
    const exps = new Set();
    for (const m of raw.matchAll(/export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) exps.add(m[1]);
    for (const m of raw.matchAll(/export\s*\{([^}]+)\}/g)) {
      for (const part of m[1].split(",")) {
        const toks = part.trim().split(/\s+as\s+/);
        const expName = (toks[1] || toks[0] || "").trim();
        if (expName) exps.add(expName);
      }
    }
    exportsByFile.set(path.resolve(fp), exps);
  }
  const importErrors = [];
  const callErrors = [];
  const memberErrors = [];
  const findUndeclaredMemberAccesses = (code, rel, decls) => {
    const errs = [];
    for (const m of code.matchAll(/(?:^|[;\n{},=\s!?:(&|+\-*/%\[])([A-Za-z_$][\w$]*)\s*\??\.\s*[A-Za-z_$]/g)) {
      const name = m[1];
      if (JS_GLOBALS.has(name) || decls.has(name)) continue;
      errs.push(`${rel}: undeclared member access ${name}.`);
    }
    return errs;
  };
  for (const fp of jsFiles) {
    const raw = fs.readFileSync(fp, "utf8");
    const rel = path.relative(ROOT, fp);
    const decls = new Set();
    // Validate relative imports & collect imported bindings
    for (const m of raw.matchAll(/import\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/g)) {
      const clause = m[1].trim(), spec = m[2];
      const named = clause.match(/\{([\s\S]*?)\}/);
      const isRel = spec.startsWith(".");
      const targetPath = isRel ? path.resolve(path.dirname(fp), spec) : null;
      if (isRel && !fs.existsSync(targetPath)) importErrors.push(`${rel}: missing import target ${spec}`);
      const targetExps = targetPath ? exportsByFile.get(targetPath) : null;
      if (named) {
        for (const item of named[1].split(",")) {
          const clean = item.trim();
          if (!clean) continue;
          const [orig, alias] = clean.split(/\s+as\s+/).map((s) => s.trim());
          decls.add(alias || orig);
          if (targetExps && !targetExps.has(orig)) importErrors.push(`${rel}: "${orig}" not exported by ${spec}`);
        }
      }
      const defPart = clause.replace(/\{[\s\S]*?\}/, "").replace(/,/g, "").trim();
      if (defPart && !defPart.startsWith("*")) decls.add(defPart);
      const ns = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
      if (ns) decls.add(ns[1]);
    }
    const code = stripCode(raw);
    for (const m of code.matchAll(/\b(?:function|class)\s+([A-Za-z_$][\w$]*)/g)) decls.add(m[1]);
    for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) decls.add(m[1]);
    // Collect comma-separated declarations (`const a = ..., b = ...` or `let a, b;`)
    for (const m of code.matchAll(/,\s*([A-Za-z_$][\w$]*)\s*=/g)) decls.add(m[1]);
    for (const m of code.matchAll(/\b(?:const|let|var)\s+([^;=\n]+);/g)) {
      for (const part of m[1].split(",")) {
        const clean = part.trim();
        if (/^[A-Za-z_$][\w$]*$/.test(clean)) decls.add(clean);
      }
    }
    // Collect single- and multi-line destructured bindings (`const { a, b } = ...`, `const a = 1, [b, ...rest] = ...`, `const [a, b] of ...`)
    for (const m of code.matchAll(/(?:\b(?:const|let|var)\s+|,\s*)[\[{]([\s\S]{1,1200}?)[\]}]\s*(?:=|\bof\b|\bin\b)/g)) {
      for (const id of m[1].matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) decls.add(id[1]);
    }
    for (const m of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*=>/g)) decls.add(m[1]);
    // Collect balanced parameter lists for functions, methods, and arrows
    for (let idx = 0; idx < code.length; idx++) {
      if (code[idx] !== "(") continue;
      let d = 1, k = idx + 1;
      while (k < code.length && d > 0) { if (code[k] === "(") d++; else if (code[k] === ")") d--; k++; }
      const rest = code.slice(k).trimStart();
      if (rest.startsWith("=>") || rest.startsWith("{")) {
        const inner = code.slice(idx + 1, k - 1);
        for (const id of inner.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) decls.add(id[1]);
      }
    }
    for (const m of code.matchAll(/(?:^|[;\n{},=\s!?:(&|+-])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[1];
      if (JS_GLOBALS.has(name) || decls.has(name)) continue;
      // Ignore class method definitions like `foo(a, b) {`
      const after = code.slice(m.index + m[0].length);
      let depth = 1, j = 0;
      while (j < after.length && depth > 0) { if (after[j] === "(") depth++; else if (after[j] === ")") depth--; j++; }
      const nextTok = after.slice(j).trimStart();
      if (nextTok.startsWith("{")) continue;
      callErrors.push(`${rel}: undeclared call ${name}()`);
    }
    memberErrors.push(...findUndeclaredMemberAccesses(code, rel, decls));
  }
  const memberSelfCheck = findUndeclaredMemberAccesses(stripCode("function f() { child.stdin.on('error', () => {}); }"), "self-check.js", new Set(["f"]));
  assert.ok(memberSelfCheck.some((e) => e.includes("child.")), `Expected member-access guard to catch undeclared child.stdin, got: ${JSON.stringify(memberSelfCheck)}`);
  assert.deepEqual(importErrors, [], `Broken imports detected:\n${importErrors.join("\n")}`);
  assert.deepEqual(callErrors, [], `Undeclared function calls detected:\n${callErrors.join("\n")}`);
  assert.deepEqual(memberErrors, [], `Undeclared member accesses detected:\n${memberErrors.join("\n")}`);

  // 2. Regression test: handleSkyEvents({ target: "Moon" }) must not throw ReferenceError: moonPosition is not defined
  const moonEvRes = await handleSkyEvents({ target: "Moon", days: 7 });
  assert.equal(typeof moonEvRes, "string");
  assert.ok(moonEvRes.includes("Moon") && (moonEvRes.includes("BEST OBSERVING WINDOW") || moonEvRes.includes("does not rise")), `Unexpected Moon sky_events reply: ${moonEvRes}`);

  // 3. Regression test: SkyRenderer hitTest() & _drawMapEvents() (day & Night Vision) with 0 ReferenceErrors
  const { SkyRenderer } = await import("../screen/renderer.js");
  const noop = () => {};
  const mkGrad = () => ({ addColorStop: noop });
  const mockCtx2d = {
    save: noop, restore: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    quadraticCurveTo: noop, arc: noop, ellipse: noop, fill: noop, stroke: noop, fillRect: noop,
    clearRect: noop, setLineDash: noop, translate: noop, rotate: noop, scale: noop, clip: noop,
    rect: noop, fillText: noop, strokeText: noop, setTransform: noop,
    measureText: (t) => ({ width: String(t || "").length * 6 }),
    createLinearGradient: mkGrad, createRadialGradient: mkGrad,
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1
  };
  const mockCanvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, getContext: (t) => (t === "2d" ? mockCtx2d : null) };
  const testDate = new Date("2026-12-21T02:00:00Z");
  const testState = {
    location: { name: "São Paulo", lat: -23.55, lon: -46.63 },
    camera: { az: 0, alt: 45, fov: 60 },
    bortle: 4, equipmentMode: "amateur", manualMagLimit: null, fovReticleDeg: 0,
    toggles: {
      stars: true, constellations: true, constellationLabels: true, dsos: true, planets: true,
      moon: true, sun: true, horizon: false, milkyWay: false, weather: false, daylight: false,
      lightPollution: false, nightVision: false, events: true, eventAnimations: true, pinnedMarkers: true,
      eqGrid: false, azGrid: false, ecliptic: false
    },
    weather: { cloudCoverPct: 0 },
    selectedObject: null,
    pinnedObjects: [{ key: "star:32349", kind: "star", hip: 32349, name: "Sirius", ra: 6.7525, dec: -16.716 }]
  };
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };
  let renderer;
  try {
    renderer = new SkyRenderer(mockCanvas, mockCanvas, testState);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
  renderer.width = 800; renderer.height = 600;
  const sun = astro.sunPosition(testDate);
  const moon = astro.topocentricMoonPosition(testDate, -23.55, -46.63);
  const planets = astro.planetPositions(testDate);
  // Aim camera directly at Moon
  const moonH = astro.equatorialToHorizontal(moon.ra, moon.dec, -23.55, -46.63, testDate, true, { ofDate: true });
  testState.camera.az = moonH.az;
  testState.camera.alt = moonH.alt;
  const mapEvents = [
    { id: "ev_ms", kind: "event", eventType: "meteor_shower", name: "Ursids", shortName: "Ursids", ra: moon.raJ2000 ?? moon.ra, dec: moon.decJ2000 ?? moon.dec, zhr: 10, visible: true, activeNow: true },
    { id: "ev_se", kind: "event", eventType: "solar_eclipse", name: "Total Solar Eclipse", ra: sun.raJ2000 ?? sun.ra, dec: sun.decJ2000 ?? sun.dec, visible: true, activeNow: true, visibleLocally: true },
    { id: "ev_le", kind: "event", eventType: "lunar_eclipse", name: "Total Lunar Eclipse", ra: moon.raJ2000 ?? moon.ra, dec: moon.decJ2000 ?? moon.dec, visible: true, activeNow: true, visibleLocally: true, lunarPhase: "total" },
    { id: "ev_cm", kind: "event", eventType: "comet", name: "C/2026 Test", designation: "C/2026 Test", ra: moon.raJ2000 ?? moon.ra, dec: moon.decJ2000 ?? moon.dec, mag: 6.5, visible: true, activeNow: true }
  ];
  const snap = {
    date: testDate,
    limiting: { nelm: 6.5, daylightFactor: 0 },
    sun, moon,
    sunHoriz: astro.equatorialToHorizontal(sun.ra, sun.dec, -23.55, -46.63, testDate, true, { ofDate: true }),
    moonHoriz: moonH,
    planets, dsos: [], constellations: [], mapEvents
  };
  for (const nvFlag of [false, true]) {
    testState.toggles.nightVision = nvFlag;
    renderer.renderFrame(Date.now(), snap);
  }
  testState.toggles.nightVision = false;
  // Click center of viewport (400, 300) where Moon + active events sit — Moon has higher priority bias (8 vs 6)
  const hitMoon = renderer.hitTest(400, 300, snap);
  assert.ok(hitMoon && hitMoon.kind === "moon", `Expected moon hit at center, got ${JSON.stringify(hitMoon?.kind)}`);
  // Disable Moon and click center again — must hit active map event
  testState.toggles.moon = false;
  const hitEvent = renderer.hitTest(400, 300, snap);
  assert.ok(hitEvent && hitEvent.kind === "event", `Expected event hit at center, got ${JSON.stringify(hitEvent?.kind)}`);

  // 4. Single Small Magellanic Cloud (NGC 292 + SMC alias) & UI/CSS invariants
  const { DSO_CORE_TSV } = await import("../screen/data_dso.js");
  const dsoLines = DSO_CORE_TSV.trim().split(/\r?\n/).slice(1);
  const smcRows = dsoLines.filter((l) => l.includes("Small Magellanic Cloud"));
  assert.equal(smcRows.length, 1, `Expected exactly 1 Small Magellanic Cloud row, got ${smcRows.length}`);
  assert.ok(smcRows[0].startsWith("NGC 292\t") && smcRows[0].includes("\tSMC\t") && smcRows[0].endsWith("\t200000"), "NGC 292 row must include SMC alias and 200000 ly distance");
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(css.includes("overflow:hidden;overflow:clip"), "styles.css must set overflow:clip on html,body and .app");
  assert.ok(html.includes('id="close-info" class="icon-btn" title="Close" aria-label="Close"'), "index.html must include aria-label on #close-info");
  assert.ok(appSrc.includes("searchQueries:") && appSrc.includes('setAttribute("aria-pressed"') && appSrc.includes("search.active_comet"), "app.js must include independent searchQueries, aria-pressed sync, and Active comet label");
  assert.ok(appSrc.includes("rise: st.sunrise, transit: st.solarNoon, set: st.sunset"), "app.js must map sunTimes() fields to rise/transit/set");
  assert.ok(appSrc.includes("formatLocaleNumber(obj.distAU") && appSrc.includes("formatLocaleNumber(obj.tempK || 5778"), "app.js must round Sun distAU and format tempK via formatLocaleNumber");
  const spSun = astro.sunTimes(new Date("2026-12-20T13:24:00Z"), -23.5505, -46.6333);
  assert.ok(spSun.sunrise instanceof Date && spSun.solarNoon instanceof Date && spSun.sunset instanceof Date, "sunTimes() must return valid sunrise, solarNoon, and sunset Dates");
});

await test("50. Solar System Fixes, Eclipses, Saturn Tilt, Renderer Polarity, Non-Destructive Weather & Shared Planner UI", async () => {
  const { SkyRenderer } = await import("../screen/renderer.js");
  const { resolveEventPosition } = await import("../screen/events_engine.js");
  const { findUpcomingWindows, buildWindowIcs } = await import("../screen/planner_engine.js");
  const { fetchAndCacheWeather } = await import("../backend/weather.js");

  const angSepDeg = (ra1h, dec1d, ra2h, dec2d) => {
    const D = Math.PI / 180;
    const d1 = dec1d * D, d2 = dec2d * D, dra = (ra1h - ra2h) * 15 * D;
    const c = Math.max(-1, Math.min(1, Math.sin(d1) * Math.sin(d2) + Math.cos(d1) * Math.cos(d2) * Math.cos(dra)));
    return Math.acos(c) / D;
  };

  // 1. Solar eclipse J2000 coordinates match sepDeg within 0.005°
  const totEc = astro.solarEclipseState(new Date("2027-08-02T10:06:52Z"), 25.48, 33.13);
  assert.ok(totEc.isEclipsed && totEc.isTotal, "Aug 2 2027 greatest eclipse must be total");
  const totSepJ2 = angSepDeg(totEc.sunRaJ2000, totEc.sunDecJ2000, totEc.moonRaJ2000, totEc.moonDecJ2000);
  assert.ok(Math.abs(totSepJ2 - totEc.sepDeg) < 0.005, `Total solar eclipse J2000 sep (${totSepJ2}) must match sepDeg (${totEc.sepDeg})`);

  const annEc = astro.solarEclipseState(new Date("2027-02-06T15:59:31Z"), -29.985, -50.133);
  assert.ok(annEc.isEclipsed && annEc.obscuration > 0.8, "Feb 6 2027 Tramandai eclipse must be deeply eclipsed");
  const annSepJ2 = angSepDeg(annEc.sunRaJ2000, annEc.sunDecJ2000, annEc.moonRaJ2000, annEc.moonDecJ2000);
  assert.ok(Math.abs(annSepJ2 - annEc.sepDeg) < 0.005, `Annular solar eclipse J2000 sep (${annSepJ2}) must match sepDeg (${annEc.sepDeg})`);

  // 2. Lunar eclipse J2000 anti-solar shadow center
  const lunEc = astro.lunarEclipseState(new Date("2026-03-03T11:33:00Z"), 20, -155);
  assert.ok(lunEc.isEclipsed && lunEc.phase === "total", "Mar 3 2026 lunar eclipse must be total");
  assert.ok(Number.isFinite(lunEc.antiRaJ2000) && Number.isFinite(lunEc.antiDecJ2000), "lunarEclipseState must expose finite antiRaJ2000/antiDecJ2000");

  // 3. resolveEventPosition returns topocentric J2000 when observer is provided
  const obs = { lat: -23.55, lon: -46.63 };
  const evDate = new Date("2026-12-21T02:00:00Z");
  const topoMoon = astro.topocentricMoonPosition(evDate, obs.lat, obs.lon);
  const resMoon = resolveEventPosition({ eventType: "moon_phase" }, evDate, obs);
  assert.ok(resMoon && Math.abs(resMoon.ra - (topoMoon.raJ2000 ?? topoMoon.ra)) < 1e-4 && Math.abs(resMoon.dec - (topoMoon.decJ2000 ?? topoMoon.dec)) < 1e-4, "resolveEventPosition(moon_phase) must return topocentric J2000");
  const sunJ2 = astro.sunPosition(evDate);
  const resSun = resolveEventPosition({ eventType: "solar_eclipse" }, evDate, obs);
  assert.ok(resSun && Math.abs(resSun.ra - (sunJ2.raJ2000 ?? sunJ2.ra)) < 1e-4, "resolveEventPosition(solar_eclipse) must return J2000");

  // 4. Saturn ring tilt (B) & north pole PA across epochs
  const sat25 = astro.planetPositions(new Date("2025-03-23T12:00:00Z")).find((p) => p.name === "Saturn");
  const sat26 = astro.planetPositions(new Date("2026-12-23T12:00:00Z")).find((p) => p.name === "Saturn");
  const sat32 = astro.planetPositions(new Date("2032-06-01T12:00:00Z")).find((p) => p.name === "Saturn");
  assert.ok(Math.abs(sat25.ringTiltDeg) < 1.5, `Saturn Mar 2025 ring tilt expected ~0°, got ${sat25.ringTiltDeg}`);
  assert.ok(sat26.ringTiltDeg < -4 && sat26.ringTiltDeg > -9, `Saturn Dec 2026 ring tilt expected ~-6°, got ${sat26.ringTiltDeg}`);
  assert.ok(sat32.ringTiltDeg < -24 && sat32.ringTiltDeg > -28.5, `Saturn Jun 2032 ring tilt expected ~-27°, got ${sat32.ringTiltDeg}`);
  for (const name of ["Saturn", "Jupiter", "Mars"]) {
    const p = astro.planetPositions(evDate).find((x) => x.name === name);
    assert.ok(p && Number.isFinite(p.polePaDeg), `${name} must expose finite polePaDeg`);
  }

  // 5. SkyRenderer recording mock ctx checks
  const noop = () => {};
  const calls = { ellipse: [], arc: [], linGrad: 0, fillText: [] };
  const mockCtx2d = {
    save: noop, restore: noop, beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    quadraticCurveTo: noop, setLineDash: noop, translate: noop, rotate: noop, scale: noop, clip: noop,
    rect: noop, fill: noop, stroke: noop, fillRect: noop, clearRect: noop, strokeText: noop, setTransform: noop,
    arc: (...args) => calls.arc.push(args),
    ellipse: (...args) => calls.ellipse.push(args),
    fillText: (t) => calls.fillText.push(String(t)),
    measureText: (t) => ({ width: String(t || "").length * 6 }),
    createLinearGradient: () => { calls.linGrad++; return { addColorStop: noop }; },
    createRadialGradient: () => ({ addColorStop: noop }),
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1
  };
  const mockCanvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, getContext: (t) => (t === "2d" ? mockCtx2d : null) };
  const st = {
    location: { name: "Test", lat: 25.48, lon: 33.13 },
    camera: { az: 180, alt: 45, fov: 15 },
    bortle: 4, equipmentMode: "long_exposure", manualMagLimit: null, fovReticleDeg: 0,
    toggles: {
      stars: true, constellations: false, constellationLabels: false, dsos: false, planets: true,
      moon: true, sun: true, horizon: false, milkyWay: false, weather: false, daylight: false,
      lightPollution: false, nightVision: false, events: true, eventAnimations: false, pinnedMarkers: false,
      eqGrid: false, azGrid: false, ecliptic: false
    },
    weather: { cloudCoverPct: 0 }, selectedObject: null, pinnedObjects: []
  };
  const prevWin = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };
  let r;
  try {
    r = new SkyRenderer(mockCanvas, mockCanvas, st);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
  r.width = 800; r.height = 600;

  // 5a. Moon phase ellipse ccw polarity (crescent=true, gibbous=false; Full/New skip ellipse)
  const checkMoonPhase = (illum, expectEllipse, expectCcw) => {
    calls.ellipse.length = 0; calls.arc.length = 0;
    r._drawMoonDisc(mockCtx2d, 400, 300, { illumination: illum, elongLon: illum < 0.5 ? 60 : 120, angDiamArcsec: 1860 }, 2000, false);
    if (expectEllipse) {
      assert.equal(calls.ellipse.length, 1, `illum=${illum} should draw 1 ellipse`);
      assert.equal(Boolean(calls.ellipse[0][7]), expectCcw, `illum=${illum} ellipse ccw should be ${expectCcw}`);
    } else {
      assert.equal(calls.ellipse.length, 0, `illum=${illum} should skip terminator ellipse`);
    }
  };
  checkMoonPhase(0.0, false, false);
  checkMoonPhase(0.25, true, true);
  checkMoonPhase(0.75, true, false);
  checkMoonPhase(1.0, false, false);

  // 5b. Solar eclipse skips separate _drawMoonDisc & suppresses redundant New Moon marker ring/hitTest
  const ecDate = new Date("2027-08-02T10:06:52Z");
  const ecSun = astro.sunPosition(ecDate);
  const ecMoon = astro.topocentricMoonPosition(ecDate, 25.48, 33.13);
  const ecSunH = astro.equatorialToHorizontal(ecSun.ra, ecSun.dec, 25.48, 33.13, ecDate, true, { ofDate: true });
  st.camera.az = ecSunH.az; st.camera.alt = ecSunH.alt;
  const ecSnap = {
    date: ecDate, limiting: { nelm: 6.5, daylightFactor: 0 },
    sun: ecSun, moon: ecMoon, sunHoriz: ecSunH, moonHoriz: ecSunH,
    solarEclipse: totEc, lunarEclipse: null, planets: [], dsos: [], constellations: [],
    mapEvents: [
      { id: "ev_nm", kind: "event", eventType: "moon_phase", name: "New Moon", ra: ecMoon.raJ2000, dec: ecMoon.decJ2000, visible: true, activeNow: true },
      { id: "ev_se", kind: "event", eventType: "solar_eclipse", name: "Total Solar Eclipse", ra: ecSun.raJ2000, dec: ecSun.decJ2000, visible: true, activeNow: true, visibleLocally: true }
    ]
  };
  calls.fillText.length = 0;
  let moonDiscCalls = 0;
  const origMoonDisc = r._drawMoonDisc.bind(r);
  r._drawMoonDisc = (...a) => { moonDiscCalls++; return origMoonDisc(...a); };
  r.renderFrame(Date.now(), ecSnap);
  assert.equal(moonDiscCalls, 0, "Solar eclipse must skip separate _drawMoonDisc");
  assert.ok(!calls.fillText.some((t) => /^New Moon$/i.test(t)), "New Moon label must be suppressed during active solar eclipse");
  st.toggles.sun = false; st.toggles.moon = false;
  const hitEc = r.hitTest(400, 300, ecSnap);
  assert.ok(hitEc && hitEc.id === "ev_se", `hitTest must return solar_eclipse (not New Moon), got ${JSON.stringify(hitEc?.id)}`);
  st.toggles.sun = true; st.toggles.moon = true;

  // 5c. Long Exposure bright planets emit tapered linear-gradient diffraction spikes
  const idCamBasis = { R: [1, 0, 0], U: [0, 1, 0], F: [0, 0, 1] };
  calls.linGrad = 0;
  const jup = astro.planetPositions(evDate).find((p) => p.name === "Jupiter");
  r._drawPlanet(mockCtx2d, jup, { x: 400, y: 300 }, [0, 0, 1], 1800, { nelm: 9 }, 0, 0, true, false, astro.julianDate(evDate), [1, 0, 0], null, idCamBasis, (rr, g, b, a) => `rgba(${rr},${g},${b},${a})`);
  assert.ok(calls.linGrad >= 4, `Bright planet in Long Exposure must draw >= 4 tapered gradient spikes, got ${calls.linGrad}`);

  // 5d. _dirToScreenRad handles opposing Sun direction dynamically (not hardcoded -0.5)
  const dirAng = r._dirToScreenRad([0, 0, 1], [0.5, 0.5, 0.707], idCamBasis, 500, { x: 400, y: 300 });
  assert.ok(Number.isFinite(dirAng) && Math.abs(dirAng - (-0.5)) > 0.05, `_dirToScreenRad must compute true 3D screen angle, got ${dirAng}`);

  // 6. fetchAndCacheWeather with skipCacheWrite leaves cache/weather.json untouched
  const { filesPut, filesGetJson } = await import("../backend/kin_cli.js");
  const prevWeather = await filesGetJson("cache/weather.json").catch(() => null);
  const sentinel = { fetchedAt: "2026-01-01T00:00:00.000Z", lat: 1, lon: 2, source: "sentinel" };
  await filesPut("cache/weather.json", sentinel);
  try {
    const mockFetch = async (url) => ({
      ok: true,
      json: async () => url.includes("archive") ? {} : {
        timezone: "UTC",
        hourly: { time: [Math.floor(Date.now() / 1000)], cloud_cover: [12], visibility: [20000], precipitation: [0], relative_humidity_2m: [50] },
        current: { time: Math.floor(Date.now() / 1000), cloud_cover: 12, visibility: 20000, precipitation: 0, relative_humidity_2m: 50, temperature_2m: 20, wind_speed_10m: 5 }
      }
    });
    const w = await fetchAndCacheWeather(-23.55, -46.63, { forceRefresh: true, fetchFn: mockFetch, skipCacheWrite: true });
    assert.ok(w && w.cloudCoverPct === 12, "skipCacheWrite fetch must still return parsed weather");
    const after = await filesGetJson("cache/weather.json");
    assert.equal(after.source, "sentinel", "skipCacheWrite must NOT overwrite cache/weather.json");
  } finally {
    if (prevWeather) await filesPut("cache/weather.json", prevWeather);
  }

  // 7. Visibility Planner multi-window scan & .ics generation
  const wins = findUpcomingWindows(
    { mode: "target", target: { kind: "star", name: "Sirius", ra: 6.7525, dec: -16.716, mag: -1.46 }, trigger: "any", minAltDeg: 20, horizonOn: true },
    { lat: -23.55, lon: -46.63, name: "São Paulo" },
    { startDate: new Date("2026-12-23T00:00:00Z"), horizonDays: 14, maxWindows: 3, stepMinutes: 30 }
  );
  assert.ok(wins && Array.isArray(wins.windows) && wins.windows.length >= 2, `Expected >=2 Sirius windows, got ${wins?.windows?.length}`);
  const ics = buildWindowIcs({ title: "Sirius View", window: wins.windows[0], location: { name: "São Paulo", lat: -23.55, lon: -46.63 } });
  assert.ok(ics.includes("BEGIN:VCALENDAR") && ics.includes("BEGIN:VEVENT") && ics.includes("Sirius View"), "buildWindowIcs must emit valid VCALENDAR/VEVENT");

  // 8. Shared UI markup invariants
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  assert.ok(html.includes("hud-pill-cluster") && html.includes('id="btn-planner"') && html.includes('id="btn-kin-companion"'), "index.html must group Planner and Kins inside .hud-pill-cluster");
  assert.ok(html.includes('id="btn-info-find-windows"') && html.includes('id="btn-info-remind-kin"') && html.includes('id="btn-info-ask-kin"'), "Info Sheet must retain Find Windows, Ask Kin, and Remind");
  assert.ok(html.includes('id="btn-open-help-guide"') && html.includes("drawer-header-actions"), "Observing Guide must include '?' help button inside .drawer-header-actions");
});

await test("51. Cross-Version Backup & Restore (Category Toggles, Build-Key Preservation, Chat Merge & Markup)", async () => {
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  assert.ok(html.includes('id="cfg-backup-card"') && html.includes('id="backup-kin-opts"') && html.includes('id="app-import-modal"'), "index.html must include Backup card, Kindroid toggles wrapper, and Import modal");
  assert.ok(css.includes("#app-confirm-modal{z-index:95}"), "styles.css must stack #app-confirm-modal above #app-import-modal");
  assert.ok(/id="bak-kin-chats"[^>]*\/>/.test(html) && !/id="bak-kin-chats"[^>]*checked/.test(html), "Kin Chat Logs export checkbox must be unchecked by default");

  // Run in a fresh subprocess so kin_bridge.js initializes with the mocked iframe window
  const probe = `
    import assert from "node:assert/strict";
    const store = new Map();
    let handler = null;
    globalThis.window = {
      parent: {
        postMessage(msg) {
          queueMicrotask(() => {
            if (msg.kin === "files.read") handler?.({ source: globalThis.window.parent, data: { kin: "files.read", id: msg.id, ok: true, body: store.has(msg.path) ? store.get(msg.path) : null } });
            else if (msg.kin === "files.write") {
              store.set(msg.path, typeof msg.body === "string" ? msg.body : JSON.stringify(msg.body));
              if (msg.path.startsWith("jobs/req_")) {
                const req = JSON.parse(store.get(msg.path));
                store.set(\`jobs/res_\${req.jobId}.json\`, JSON.stringify({ ok: true, data: { synced: true } }));
              }
              handler?.({ source: globalThis.window.parent, data: { kin: "files.write", id: msg.id, ok: true } });
            }
            else if (msg.kin === "action") handler?.({ source: globalThis.window.parent, data: { kin: "action", id: msg.id, ok: true } });
          });
        }
      },
      addEventListener(ev, fn) { if (ev === "message") handler = fn; },
      removeEventListener() {}
    };
    const bm = await import("./screen/backup_manager.js");
    store.set("state/settings.json", JSON.stringify({ bortle: 6, packSource: { useCustomBaseUrl: true, customBaseUrl: "https://raw.githubusercontent.com/x/y/z" }, toggles: { kinIntegration: false, nightVision: false } }));
    store.set("kin_chat/c_kinB_main.json", JSON.stringify({ version: 2, kinId: "kinB", chatId: "main", title: "Main Chat", messages: [{ id: "mB", role: "user", text: "Hi Kin B", ts: 100 }] }));
    store.set("kin_chat/index.json", JSON.stringify({ version: 2, updatedAtMs: 100, migratedKins: [], chats: { "kinB::main": { kinId: "kinB", chatId: "main", filePath: "kin_chat/c_kinB_main.json", kind: "main", title: "Main Chat", messageCount: 1, lastMessageAtMs: 100 } } }));
    const standaloneBackup = {
      app: "stargazer", schema: 1,
      settings: { bortle: 2, toggles: { nightVision: true } },
      observingLog: { favorites: [{ name: "Vega" }], observed: [], pinned: [] },
      watchlists: { version: 1, items: [{ id: "w1", title: "Vega Watch" }] }
    };
    const r1 = await bm.importBackupPayload(standaloneBackup, { isStandalone: false });
    assert.equal(r1.ok, true);
    assert.equal(r1.settings.bortle, 2);
    assert.equal(r1.settings.toggles.nightVision, true);
    assert.equal(r1.settings.toggles.kinIntegration, false);
    assert.equal(r1.settings.packSource.useCustomBaseUrl, true);
    const kinBackup = {
      app: "stargazer", schema: 1,
      kinSettings: { autoApplyActions: false },
      kinReminders: { version: 1, reminders: [{ id: "rem1", title: "Mars Opposition" }] },
      kinChats: { version: 2, chats: [{ kinId: "kinA", chatId: "main", title: "Main Chat", messages: [{ id: "mA", role: "user", text: "Hi Kin A", ts: 200 }] }] }
    };
    const r2 = await bm.importBackupPayload(kinBackup, { isStandalone: false });
    assert.equal(r2.ok, true);
    assert.equal(r2.kinChanged, true);
    const mergedIdx = JSON.parse(store.get("kin_chat/index.json"));
    assert.ok(mergedIdx.chats["kinA::main"] && mergedIdx.chats["kinB::main"]);
    assert.equal(JSON.parse(store.get("state/kin_settings.json")).autoApplyActions, false);
    assert.equal(JSON.parse(store.get("state/kin_reminders.json")).reminders.length, 1);
    const expDef = await bm.exportBackupPayload();
    assert.equal("kinChats" in expDef, false);
    assert.ok(expDef.settings && expDef.observingLog && expDef.watchlists && expDef.kinSettings && expDef.kinReminders);
    const expAll = await bm.exportBackupPayload({ includeKinChats: true });
    assert.equal(expAll.kinChats.chats.length, 2);
    const sumSa = bm.summarizeBackupPayload({ ...standaloneBackup, ...kinBackup }, { isStandalone: true });
    assert.equal(sumSa.ok, true);
    assert.equal(sumSa.ignored.length, 3);
  `;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { cwd: ROOT, encoding: "utf8" });
  assert.equal(res.status, 0, `Backup subprocess test failed: ${res.stderr || res.stdout}`);
});

await test("52. UI & Kindroid Compliance Regressions (mkBtn Child Nodes, Error Exclusion, Zero innerHTML, Export Feedback)", async () => {
  // 1. mkBtn must append DOM Node/array children instead of stringifying them to [object HTMLElement]
  const sharedSrc = fs.readFileSync(path.join(ROOT, "screen", "shared_utils.js"), "utf8");
  assert.ok(sharedSrc.includes("export function mkBtn"), "shared_utils.js must export mkBtn");
  const mkBtnProbe = `
    import assert from "node:assert/strict";
    function makeNode(tag) {
      return {
        tag, attrs: {}, children: [], textContent: "", className: "", listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        appendChild(c) { this.children.push(c); return c; },
        addEventListener(ev, fn) { this.listeners[ev] = fn; }
      };
    }
    globalThis.document = {
      createElement: (t) => makeNode(t),
      createTextNode: (s) => ({ nodeType: 3, textContent: String(s) })
    };
    globalThis.Node = function Node() {};
    const { mkBtn, el } = await import("./screen/shared_utils.js");
    const child1 = el("strong", { text: "Home Observatory" });
    const child2 = el("div", { text: "B4 • LP On" });
    const b1 = mkBtn("preset-pick", [child1, child2], () => {});
    assert.equal(b1.textContent, "", "Array children must not be coerced to textContent");
    assert.equal(b1.children.length, 2);
    assert.equal(b1.children[0].textContent, "Home Observatory");
    const svgLike = Object.assign(Object.create(globalThis.Node.prototype), { tag: "svg" });
    const b2 = mkBtn("kin-copy-btn", svgLike, () => {});
    assert.equal(b2.textContent, "", "Single Node child must not be coerced to textContent");
    assert.equal(b2.children.length, 1);
    const b3 = mkBtn("btn", "Plain Label", () => {});
    assert.equal(b3.textContent, "Plain Label");
  `;
  const mkRes = spawnSync(process.execPath, ["--input-type=module", "-e", mkBtnProbe], { cwd: ROOT, encoding: "utf8" });
  assert.equal(mkRes.status, 0, `mkBtn probe failed: ${mkRes.stderr || mkRes.stdout}`);

  // 2. Error / synthetic messages must be excluded from AI chat history, summarization, and app_chat_history
  const capturedPayloads = [];
  await runKinChatTurn({
    kinId: "ai:sky_assistant",
    userMessage: "Check Saturn",
    history: [
      { role: "user", text: "Hi" },
      { role: "kin", text: "Error: Response hit max_tokens", failed: true, synthetic: true },
      { role: "kin", text: "Hello! Ready to stargaze." },
      { role: "user", text: "What about Jupiter?" },
      { role: "kin", text: "Error: Timed out", failed: true }
    ],
    skyContext: { location: { name: "Test", lat: 0, lon: 0 }, timeIso: new Date().toISOString() },
    aiConfig: { personality: "Helpful", temperature: 0.65, maxTokens: 4000 }
  }, {
    fetchFn: async (_url, opts) => {
      capturedPayloads.push(JSON.parse(opts.body));
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ reply: "Saturn is visible.", search: null, actions: [] }) } }] }) };
    }
  });
  const sentTexts = capturedPayloads[0].messages.map((m) => m.content).join("\n");
  assert.equal(sentTexts.includes("hit max_tokens"), false, "Failed/synthetic error messages must never be sent to AI assistant");
  assert.equal(sentTexts.includes("Timed out"), false, "Failed error messages must never be sent to AI assistant");

  // Summarization skips failed/synthetic messages
  const { splitUnsummarizedBatches } = await import("../backend/chat_summarizer.js");
  const sumBatches = splitUnsummarizedBatches([
    { id: "m1", role: "user", text: "Look at Orion.", ts: 1000 },
    { id: "m2", role: "kin", text: "Error: Response hit max_tokens", failed: true, synthetic: true, ts: 1100 },
    { id: "m3", role: "kin", text: "Orion is rising in the east.", ts: 1200 }
  ], "Nova", 2000);
  assert.equal(sumBatches.length, 1);
  assert.equal(sumBatches[0].includes("hit max_tokens"), false, "Summarization must exclude failed/synthetic messages");

  // app_chat_history excludes failed/synthetic messages on both read and search
  await saveChatDoc({
    kinId: "k_err_filter", chatId: "main", kind: "main", title: "Main Chat",
    messages: [
      { id: "ef1", role: "user", text: "Hello Nova", ts: 1000 },
      { id: "ef2", role: "kin", text: "Error: failed_marker_xyz", failed: true, synthetic: true, ts: 1100 },
      { id: "ef3", role: "kin", text: "Hi there!", ts: 1200 }
    ]
  });
  const histRead = await handleAppChatHistory({ mode: "read", chat: "main" }, {}, { kinId: "k_err_filter" });
  assert.equal(histRead.includes("failed_marker_xyz"), false, "app_chat_history read must exclude failed/synthetic messages");
  assert.equal(histRead.includes("Hello Nova"), true, "app_chat_history read must include real user messages");
  const histSearch = await handleAppChatHistory({ mode: "search", query: "failed_marker_xyz" }, {}, { kinId: "k_err_filter" });
  assert.equal(histSearch.includes("Error: failed_marker_xyz"), false, "app_chat_history search must exclude failed/synthetic messages");

  // 3. Zero innerHTML in screen/kin_companion.js & export progress indicators in screen/backup_manager.js
  const compSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_companion.js"), "utf8");
  assert.equal(/\.innerHTML\s*=/.test(compSrc), false, "screen/kin_companion.js must not use innerHTML");
  const bakSrc = fs.readFileSync(path.join(ROOT, "screen", "backup_manager.js"), "utf8");
  assert.ok(bakSrc.includes("backup.exporting") && bakSrc.includes("backup.export_in_progress") && bakSrc.includes("backup.exported"), "backup_manager.js must include export button state and progress/finished toasts");
});

await test("53. v1.8.0 Pop-Science Trivia Pack: Clean Download, Precedence, Multi-Paragraph CSS & Kin End Cap", async () => {
  const { parseTriviaTsv } = await import("../screen/shared_utils.js");
  const { PACK_CONFIG } = await import("../screen/pack_config.js");
  const { TRIVIA } = await import("../screen/data_trivia.js");
  const { ensurePackFiles } = await import("../backend/pack_manager.js");
  const { loadAllCatalogs } = await import("../backend/catalog_loader.js");
  const { handleLookupObject } = await import("../backend/actions.js");

  // 1. parseTriviaTsv unescapes \n\n paragraphs and optional 5th column kin_trivia (k)
  const parsedSample = parseTriviaTsv("key\ttrivia\twiki\tsimbad\tkin_trivia\nTestStar\tPara 1.\\n\\nPara 2.\tTest_Star\tHIP 1\tShort kin version.");
  assert.equal(parsedSample.TestStar.t, "Para 1.\n\nPara 2.");
  assert.equal(parsedSample.TestStar.k, "Short kin version.");
  assert.equal(parsedSample.TestStar.w, "Test_Star");

  // 2. Fallback-vs-pack precedence in screen/app.js and .trivia-box outline CSS
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes("{ ...TRIVIA, ...parseTriviaTsv(validTexts.trivia) }"), "screen/app.js must merge downloaded trivia pack over short TRIVIA fallback");
  const cssSrc = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  assert.ok(/\.trivia-box\{[^}]*border:1px solid var\(--border\)[^}]*white-space:pre-line/.test(cssSrc), ".trivia-box must have subtle border and pre-line paragraph formatting");

  // 3. Built-in TRIVIA stays concise as pre-download fallback
  assert.ok(TRIVIA.Sirius && TRIVIA.Sirius.t.length < 300, "Built-in TRIVIA.Sirius should remain concise offline fallback");

  // 4. Clean-install Kindroid pack download & 4-point SHA-256 verification of trivia.tsv.gz
  const distFiles = {
    "stargazer_pack.tar.gz": fs.readFileSync(path.join(DIST_PACK_DIR, "stargazer_pack.tar.gz")),
    "trivia.tsv.gz": fs.readFileSync(path.join(DIST_PACK_DIR, "trivia.tsv.gz")),
    "amateur_stars.tsv.gz": fs.readFileSync(path.join(DIST_PACK_DIR, "amateur_stars.tsv.gz")),
    "amateur_dso.tsv.gz": fs.readFileSync(path.join(DIST_PACK_DIR, "amateur_dso.tsv.gz")),
    "cities.tsv.gz": fs.readFileSync(path.join(DIST_PACK_DIR, "cities.tsv.gz"))
  };
  const mockFetch = async (url) => {
    const name = String(url).split("/").pop();
    const buf = distFiles[name];
    if (!buf) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    return { ok: true, status: 200, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  };
  const dl = await ensurePackFiles({ keys: ["trivia"], fetchFn: mockFetch });
  assert.ok(dl.texts.trivia && dl.texts.trivia.length > 1000000, "Clean-install trivia pack download must succeed and verify 4-point SHA-256");

  // 5. Backend loadAllCatalogs({ includeTrivia: true }) overrides TRIVIA & fixes Citalá
  const cats = await loadAllCatalogs({ includeAmateur: false, includeCities: false, includeTrivia: true, autoDownload: true, fetchFn: mockFetch });
  assert.ok(cats.trivia.Sirius.t.length > 900 && cats.trivia.Sirius.t.includes("\n\n"), "Loaded pack Sirius trivia must override short fallback with multi-paragraph text");
  assert.ok(cats.trivia["Citalá"] && /HD 52265|Cayahuanca/i.test(cats.trivia["Citalá"].t), "Citalá trivia must describe star HD 52265, not El Salvador town");

  // 6. Every single row in trivia.tsv stays safely under kin end 3,900-char cap (worst-case overhead <= 1,200 chars)
  const allTrivia = parseTriviaTsv(dl.texts.trivia);
  const keys = Object.keys(allTrivia);
  assert.ok(keys.length >= 1380, `Expected >= 1380 trivia keys, got ${keys.length}`);
  for (const k of keys) {
    const kinTxt = allTrivia[k].k || allTrivia[k].t;
    assert.ok(kinTxt.length <= 2600, `Trivia for "${k}" (${kinTxt.length} chars) risks exceeding kin end 3,900-char cap without a shorter kin_trivia`);
  }
  const lookupOut = await handleLookupObject({ query: "Sirius", location: "Flagstaff", datetime: "2026-12-24T22:00:00Z", highlight: true }, { fetchFn: mockFetch });
  assert.ok(lookupOut.includes("Sirius reigns as the brightest star") && lookupOut.length < 3900, "handleLookupObject must return expanded trivia safely under 3,900 chars");
  assert.equal(PACK_CONFIG.version, "1.15.0");
});

await test("54. Multi-language i18n engine, Wave 1 packs (pt-BR & ar RTL), Kindroid lang pack lifecycle & English Kin isolation", async () => {
  const i18n = await import("../screen/i18n.js");
  const { ensureLanguagePacks, inspectLocalLanguagePacks, removeLanguagePacks } = await import("../backend/pack_manager.js");
  const { normalizeSearchText } = await import("../screen/search_utils.js");
  const { handleSkyReport } = await import("../backend/actions.js");

  // 1. Browser language priority detection & fallback
  assert.equal(i18n.detectBrowserLanguage(undefined, ["fr-CA", "pt-PT", "en-US"]), "fr", "fr-CA should resolve directly to fr now that Wave 2 is installed");
  assert.equal(i18n.detectBrowserLanguage(undefined, ["sw-KE", "pt-PT", "en-US"]), "pt-BR", "pt-PT should fall back to pt-BR after unsupported sw-KE");
  assert.equal(i18n.detectBrowserLanguage(undefined, ["ar-EG", "en-US"]), "ar", "ar-EG should resolve to ar");
  assert.equal(i18n.detectBrowserLanguage(undefined, ["sw-KE", "xx-YY"]), "en", "Unsupported languages should fall back to en");
  assert.equal(i18n.detectBrowserLanguage(undefined, ["zh-CN", "en-US"]), "zh-Hans", "zh-CN should resolve to zh-Hans");
  assert.equal(i18n.detectBrowserLanguage(undefined, ["ja-JP"]), "ja", "ja-JP should resolve to ja");
  assert.equal(i18n.detectBrowserLanguage(undefined, ["ko-KR"]), "ko", "ko-KR should resolve to ko");
  assert.equal(i18n.detectBrowserLanguage(undefined, ["id-ID"]), "id", "id-ID should resolve to id");
  assert.equal(i18n.detectBrowserLanguage(undefined, ["hi-IN"]), "hi", "hi-IN should resolve to hi");

  // 2. Load real Wave 1 pt-BR and ar packs from dist_pack and verify runtime localization
  const ptGz = fs.readFileSync(path.join(DIST_PACK_DIR, "lang_pt-BR.json.gz"));
  const arGz = fs.readFileSync(path.join(DIST_PACK_DIR, "lang_ar.json.gz"));
  const ptPack = JSON.parse(zlib.gunzipSync(ptGz).toString("utf8"));
  const arPack = JSON.parse(zlib.gunzipSync(arGz).toString("utf8"));

  i18n.setActiveLanguagePack("pt-BR", ptPack);
  assert.equal(i18n.getActiveLang(), "pt-BR");
  assert.equal(i18n.getActiveDir(), "ltr");
  assert.equal(i18n.localizeConstellationName({ id: "Cru", name: "Crux" }, "local"), "Cruzeiro do Sul");
  assert.equal(i18n.localizeConstellationName({ id: "Cru", name: "Crux" }, "latin"), "Crux");
  assert.ok(i18n.localizeObjectName({ name: "Sirius" }).includes("Sírius"), "Sirius should localize to Sírius in pt-BR");
  assert.ok(i18n.getLocalizedWikiUrl("Sirius").startsWith("https://pt.wikipedia.org/wiki/"), "pt-BR wiki URL should target pt.wikipedia.org");
  const ptSiriusTrivia = i18n.localizeTrivia(["Sirius"]);
  assert.ok(ptSiriusTrivia && ptSiriusTrivia.length > 80, "pt-BR Sirius trivia should resolve from pack");
  assert.equal(i18n.localizeTrivia(["__nonexistent_key__"]), null);

  // 3. Arabic RTL, 6-form plurals, Western digits (numberingSystem: latn), and Arabic search normalization
  i18n.setActiveLanguagePack("ar", arPack);
  assert.equal(i18n.getActiveLang(), "ar");
  assert.equal(i18n.getActiveDir(), "rtl");
  const arZero = i18n.t("count.objects", { count: 0 });
  const arOne = i18n.t("count.objects", { count: 1 });
  const arTwo = i18n.t("count.objects", { count: 2 });
  const arFew = i18n.t("count.objects", { count: 5 });
  const arMany = i18n.t("count.objects", { count: 15 });
  assert.ok(arOne !== arTwo && arTwo !== arFew && arFew !== arMany, `Arabic plural forms must be distinct: ${[arZero, arOne, arTwo, arFew, arMany].join(" | ")}`);
  assert.ok(/^12[.,]3$/.test(i18n.formatLocaleNumber(12.34, { maximumFractionDigits: 1 })), "Arabic astronomical numbers must use Western digits (0-9)");
  assert.equal(normalizeSearchText("أَلشِّعْرَى"), normalizeSearchText("الشعرى"), "Arabic search normalization must strip tashkeel & normalize Alef");
  assert.ok(i18n.getLocalizedWikiUrl("Sirius").startsWith("https://ar.wikipedia.org/wiki/"), "ar wiki URL should target ar.wikipedia.org");

  // 3b. Wave 2 languages (es, fr, de, it, ru with 3-form Slavic plurals)
  for (const [code, conId, expectedCon, wikiHost] of [
    ["es", "Cru", "Cruz del Sur", "https://es.wikipedia.org/wiki/"],
    ["fr", "UMa", "Grande Ourse", "https://fr.wikipedia.org/wiki/"],
    ["de", "Cru", "Kreuz des Südens", "https://de.wikipedia.org/wiki/"],
    ["it", "UMa", "Orsa Maggiore", "https://it.wikipedia.org/wiki/"],
    ["ru", "Cru", "Южный Крест", "https://ru.wikipedia.org/wiki/"]
  ]) {
    const pack = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, `lang_${code}.json.gz`))).toString("utf8"));
    i18n.setActiveLanguagePack(code, pack);
    assert.equal(i18n.getActiveLang(), code);
    assert.equal(i18n.localizeConstellationName({ id: conId, name: conId }, "local"), expectedCon, `${code} constellation ${conId}`);
    assert.ok(i18n.getLocalizedWikiUrl("Sirius").startsWith(wikiHost), `${code} wiki URL should target ${wikiHost}`);
    if (code === "ru") {
      const r1 = i18n.t("count.stars", { count: 1 });
      const r2 = i18n.t("count.stars", { count: 2 });
      const r5 = i18n.t("count.stars", { count: 5 });
      assert.ok(r1 !== r2 && r2 !== r5, `Russian Slavic plurals must be distinct: ${r1} | ${r2} | ${r5}`);
    }
  }

  // 3c. Wave 3 languages (zh-Hans, ja, ko, id, hi with Western digits)
  for (const [code, conId, expectedCon, wikiHost] of [
    ["zh-Hans", "Cru", "南十字座", "https://zh.wikipedia.org/wiki/"],
    ["ja", "Cru", "みなみじゅうじ座", "https://ja.wikipedia.org/wiki/"],
    ["ko", "Cru", "남십자자리", "https://ko.wikipedia.org/wiki/"],
    ["id", "Cru", "Salib Selatan", "https://id.wikipedia.org/wiki/"],
    ["hi", "Cru", "त्रिशंकु", "https://hi.wikipedia.org/wiki/"]
  ]) {
    const pack = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, `lang_${code}.json.gz`))).toString("utf8"));
    i18n.setActiveLanguagePack(code, pack);
    assert.equal(i18n.getActiveLang(), code);
    assert.equal(i18n.getActiveDir(), "ltr");
    assert.equal(i18n.localizeConstellationName({ id: conId, name: conId }, "local"), expectedCon, `${code} constellation ${conId}`);
    assert.ok(i18n.getLocalizedWikiUrl("Sirius").startsWith(wikiHost), `${code} wiki URL should target ${wikiHost}`);
    if (code === "hi") {
      assert.ok(/^12[.,]3$/.test(i18n.formatLocaleNumber(12.34, { maximumFractionDigits: 1 })), "Hindi astronomical numbers must use Western digits (0-9)");
    }
  }

  // 3d. v1.12.0 quality pass: Moon phases, cardinals, Wave 2/3 unified trivia & 9 Help pages
  const { HELP_PAGES, HELP_GLOSSARY } = await import("../screen/help_content.js");
  i18n.setActiveLanguagePack("pt-BR", ptPack);
  assert.equal(i18n.localizeObjectName({ name: "Sun", kind: "sun" }), "Sol");
  assert.equal(i18n.localizeObjectName({ name: "Moon", kind: "moon" }), "Lua");
  assert.equal(i18n.localizeMoonPhase("Waxing Gibbous"), "Gibosa Crescente");
  assert.equal(i18n.localizeCardinal("E"), "L");
  assert.equal(i18n.localizeCardinal("SW"), "SO");
  const ptMoonTrivia = i18n.localizeTrivia(["Moon", "moon"]);
  assert.ok(ptMoonTrivia && ptMoonTrivia.includes("bilhões") && !ptMoonTrivia.includes("mil milhões"), "pt-BR Moon trivia must use Brazilian Portuguese (bilhões, not mil milhões)");
  const ptHelp = i18n.localizeHelpContent(HELP_PAGES, HELP_GLOSSARY);
  assert.equal(ptHelp.pages.length, 9);
  for (const pg of ptHelp.pages) {
    assert.ok(pg.title && pg.title !== HELP_PAGES.find((b) => b.id === pg.id).title, `pt-BR Help page ${pg.id} must be localized`);
  }
  for (const code of ["es", "fr", "de", "it", "ru", "zh-Hans", "ja", "ko", "id", "hi"]) {
    const pack = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, `lang_${code}.json.gz`))).toString("utf8"));
    i18n.setActiveLanguagePack(code, pack);
    const trSun = i18n.localizeTrivia(["Sun", "sun"]);
    const trMoon = i18n.localizeTrivia(["Moon", "moon"]);
    assert.ok(trSun && trSun.length > 30, `${code} Sun trivia must resolve cleanly`);
    assert.ok(trMoon && trMoon.length > 30, `${code} Moon trivia must resolve cleanly`);
  }

  // 3e. v1.13.0: Wikipedia wildcard grant, localized Help blocks, pt-BR post-1990 spelling, event types/labels & dual-language city search
  const kinJsonV113 = JSON.parse(fs.readFileSync(path.join(ROOT, "kin.json"), "utf8"));
  assert.ok(kinJsonV113.grants.includes("net:*.wikipedia.org"), "kin.json must grant net:*.wikipedia.org for localized Wikipedia links");
  i18n.setActiveLanguagePack("pt-BR", ptPack);
  assert.ok(i18n.getLocalizedWikiUrl("Achernar", { name: "Achernar", kind: "star" }).startsWith("https://pt.wikipedia.org/"), "pt-BR Achernar wiki URL must point to pt.wikipedia.org");
  const ptAchernarTrivia = i18n.localizeTrivia(["Achernar"]);
  if (ptAchernarTrivia) assert.ok(!ptAchernarTrivia.includes("pólos"), "pt-BR Achernar trivia must use post-1990 spelling polos");
  assert.notEqual(i18n.localizeEventType("Lunar Phase"), "Lunar Phase");
  assert.notEqual(i18n.localizeEventType("Planet Highlight"), "Planet Highlight");
  assert.ok(i18n.localizeEventText("Solstice") !== "Solstice", "Solstice must localize in pt-BR");
  assert.ok(i18n.localizeEventText("Venus: Well placed (46.6° from Sun)").includes("Vênus"), "Well placed event must localize in pt-BR");
  const ptHelpFull = i18n.localizeHelpContent(HELP_PAGES, HELP_GLOSSARY);
  assert.ok(ptHelpFull.pages[0].blocks[0].text !== HELP_PAGES[0].blocks[0].text, "Help page body blocks must be localized in pt-BR");
  const { searchCitiesWithFuzzy } = await import("../screen/search_utils.js");
  const sampleCities = [
    { n: "New York City", s: "New York", c: "US", cn: "United States", lat: 40.71, lon: -74.01, p: 8800000 },
    { n: "Tokyo", s: "Tokyo", c: "JP", cn: "Japan", lat: 35.68, lon: 139.76, p: 13960000 },
    { n: "Cairo", s: "Cairo", c: "EG", cn: "Egypt", lat: 30.04, lon: 31.23, p: 9500000 }
  ];
  assert.ok((searchCitiesWithFuzzy(sampleCities, "Nova York").results || []).some((c) => c.n === "New York City"), "pt-BR dual-language search must find New York via Nova York");
  assert.ok((searchCitiesWithFuzzy(sampleCities, "New York").results || []).some((c) => c.n === "New York City"), "pt-BR dual-language search must still find New York via English");
  const jaPack = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, "lang_ja.json.gz"))).toString("utf8"));
  i18n.setActiveLanguagePack("ja", jaPack);
  assert.ok((searchCitiesWithFuzzy(sampleCities, "東京").results || []).some((c) => c.n === "Tokyo"), "ja 2-char CJK dual-language search must find Tokyo via 東京");
  i18n.setActiveLanguagePack("ar", arPack);
  assert.ok((searchCitiesWithFuzzy(sampleCities, "القاهرة").results || []).some((c) => c.n === "Cairo"), "ar dual-language search must find Cairo via القاهرة");

  // Reset to English
  i18n.setActiveLanguagePack("en", null);
  assert.equal(i18n.getActiveLang(), "en");
  assert.equal(i18n.getActiveDir(), "ltr");

  // 4. Kindroid backend ensureLanguagePacks / inspectLocalLanguagePacks / removeLanguagePacks lifecycle
  const mockFetch = makeLocalDistFetch();
  const dlLang = await ensureLanguagePacks({ codes: ["pt-BR", "ar"], fetchFn: mockFetch, forceRedownload: true });
  assert.deepEqual(dlLang.downloaded.sort(), ["ar", "pt-BR"]);
  assert.deepEqual(dlLang.installed, ["ar", "pt-BR"]);
  const insp = await inspectLocalLanguagePacks();
  assert.ok(Boolean(insp.valid["pt-BR"]), "pt-BR must be valid after download");
  assert.ok(Boolean(insp.valid["ar"]), "ar must be valid after download");
  const rem = await removeLanguagePacks(["ar"]);
  assert.deepEqual(rem.removed, ["ar"]);
  assert.deepEqual(rem.installed, ["pt-BR"]);
  const inspAfter = await inspectLocalLanguagePacks();
  assert.ok(!inspAfter.valid["ar"], "ar must be removed");
  assert.ok(Boolean(inspAfter.valid["pt-BR"]), "pt-BR must remain installed");

  // 5. Kin backend output stays strictly English even when settings.language is "ar"
  const settingsPath = path.join(MOCK_FILES, "state", "settings.json");
  const curSettings = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, "utf8")) : {};
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify({ ...curSettings, language: "ar", constellationNames: "local" }), "utf8");
  const kinReport = await handleSkyReport({ location: "São Paulo", datetime: "2026-12-24T22:00:00Z" }, { fetchFn: mockFetch });
  assert.ok(/Sky Report|Visible|Constellations|Brightest/i.test(kinReport), "Kin sky_report must remain in English");
  assert.equal(/[\u0600-\u06FF]/.test(kinReport), false, "Kin sky_report must not contain Arabic UI strings");
});

await test("55. v1.13.0 i18n, RTL, Static Key Audit, Event Types, Help Chrome, Dual-Language Cache & Kin Isolation Regressions", async () => {
  const i18n = await import("../screen/i18n.js");
  const { searchCitiesWithFuzzy } = await import("../screen/search_utils.js");
  const { HELP_PAGES, HELP_GLOSSARY } = await import("../screen/help_content.js");
  const langCodes = Object.keys(PACK_CONFIG.languages);
  const loadedPacks = {};
  for (const code of langCodes) {
    loadedPacks[code] = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, `lang_${code}.json.gz`))).toString("utf8"));
  }

  // 1. Static i18n key audit across screen/*.js, screen/index.html, and standalone/*.js
  const enKeys = new Set(Object.keys(i18n.EN_UI));
  const scanDirs = [path.join(ROOT, "screen"), path.join(ROOT, "standalone")];
  const missingKeys = [];
  for (const dir of scanDirs) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || (!ent.name.endsWith(".js") && !ent.name.endsWith(".html"))) continue;
      const src = fs.readFileSync(path.join(dir, ent.name), "utf8");
      if (ent.name.endsWith(".js")) {
        for (const m of src.matchAll(/(?:^|[^a-zA-Z0-9_$.])(?:i18nT|t)\(\s*"([a-z][a-z0-9_]*\.[a-z0-9_.]+)"/g)) {
          if (!enKeys.has(m[1])) missingKeys.push(`${ent.name}: t("${m[1]}")`);
        }
      } else {
        for (const m of src.matchAll(/data-i18n(?:-(?:title|aria|placeholder))?="([^"]+)"/g)) {
          if (!enKeys.has(m[1])) missingKeys.push(`${ent.name}: data-i18n="${m[1]}"`);
        }
      }
    }
  }
  assert.deepEqual(missingKeys, [], `Found unknown i18n keys: ${missingKeys.join(", ")}`);

  // 2. Event types, event text & visibility reasons across all 12 packs (zero raw dotted keys)
  const eventTypes = ["meteor_shower", "solar_eclipse", "lunar_eclipse", "moon_phase", "planet_highlight", "season", "comet", "Lunar Phase", "Planet Highlight", "Active Comet"];
  const rawKeyRe = /^[a-z]+\.[a-z0-9_.]+$/;
  for (const code of langCodes) {
    i18n.setActiveLanguagePack(code, loadedPacks[code]);
    for (const et of eventTypes) {
      const lbl = i18n.localizeEventType(et);
      assert.ok(lbl && !rawKeyRe.test(lbl), `${code} localizeEventType("${et}") leaked raw key or empty: "${lbl}"`);
    }
    const msLbl = i18n.localizeEventText("Perseids Meteor Shower");
    assert.ok(msLbl && !msLbl.includes("search.meteor_shower") && !rawKeyRe.test(msLbl), `${code} meteor shower text invalid: "${msLbl}"`);
    for (const r of ["Below Horizon", "Too Faint", "Daylight Glare", "Overcast"]) {
      const locR = i18n.localizeEventText(r);
      assert.ok(locR && locR !== r && !rawKeyRe.test(locR), `${code} visibility reason "${r}" must localize, got "${locR}"`);
    }
    // 3. All 9 Help pages have full localized blocks matching English block counts
    const locHelp = i18n.localizeHelpContent(HELP_PAGES, HELP_GLOSSARY);
    assert.equal(locHelp.pages.length, HELP_PAGES.length);
    for (let i = 0; i < HELP_PAGES.length; i++) {
      assert.equal(locHelp.pages[i].blocks.length, HELP_PAGES[i].blocks.length, `${code} Help page ${HELP_PAGES[i].id} block count mismatch`);
    }
  }

  // 4. Locale-aware {count} formatting & Western digits enforcement in ar/hi
  i18n.setActiveLanguagePack("pt-BR", loadedPacks["pt-BR"]);
  assert.ok(i18n.t("count.stars", { count: 119625 }).includes("119.625"), "pt-BR count.stars must format thousands with dot separator");
  const nonWestern = /[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F]/;
  for (const code of ["ar", "hi"]) {
    i18n.setActiveLanguagePack(code, loadedPacks[code]);
    const cntStr = i18n.t("count.stars", { count: 119625 });
    const dtStr = i18n.formatTzDateTime(new Date("2026-12-21T17:50:00Z"), -180, { includeYear: true });
    assert.equal(nonWestern.test(cntStr), false, `${code} count.stars must use Western digits: ${cntStr}`);
    assert.equal(nonWestern.test(dtStr), false, `${code} formatTzDateTime must use Western digits: ${dtStr}`);
    assert.ok(cntStr.includes("119,625") || cntStr.includes("1,19,625"), `${code} count.stars must use formatted thousands: ${cntStr}`);
  }

  // 5. Dual-language city search cache invalidation across language switches on same array
  const sharedCities = [
    { n: "New York City", s: "New York", c: "US", cn: "United States", lat: 40.71, lon: -74.01, p: 8800000 },
    { n: "Tokyo", s: "Tokyo", c: "JP", cn: "Japan", lat: 35.68, lon: 139.76, p: 13960000 },
    { n: "Cairo", s: "Cairo", c: "EG", cn: "Egypt", lat: 30.04, lon: 31.23, p: 9500000 }
  ];
  i18n.setActiveLanguagePack("en", null);
  assert.equal(searchCitiesWithFuzzy(sharedCities, "Nova York").results.length, 0, "en should not match pt-BR exonym Nova York");
  i18n.setActiveLanguagePack("pt-BR", loadedPacks["pt-BR"]);
  assert.ok(searchCitiesWithFuzzy(sharedCities, "Nova York").results.some((c) => c.n === "New York City"), "pt-BR must match Nova York after switching from en");
  i18n.setActiveLanguagePack("ja", loadedPacks["ja"]);
  assert.ok(searchCitiesWithFuzzy(sharedCities, "東京").results.some((c) => c.n === "Tokyo"), "ja must match 2-char CJK 東京 after switching from pt-BR");
  i18n.setActiveLanguagePack("ar", loadedPacks["ar"]);
  assert.ok(searchCitiesWithFuzzy(sharedCities, "القاهرة").results.some((c) => c.n === "Cairo"), "ar must match القاهرة after switching from ja");
  i18n.setActiveLanguagePack("en", null);

  // 6. Help modal chrome live refresh, visibility reason localization in app.js, RTL CSS & bidi isolation
  const helpUiSrc = fs.readFileSync(path.join(ROOT, "screen", "help_ui.js"), "utf8");
  assert.ok(helpUiSrc.includes("onI18nChange(syncHelpChrome)") && helpUiSrc.includes('titleEl.textContent') && helpUiSrc.includes('prevBtn.textContent'), "help_ui.js must refresh modal chrome on language switch");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes("localizeEventText(top.reason)") && appSrc.includes("localizeEventText(item.reason)") && appSrc.includes("localizeEventText(vis.reason)"), "screen/app.js must localize visibility reasons");
  assert.ok(appSrc.includes('document.documentElement.dir === "rtl"') || appSrc.includes("isRtl"), "attachDragAndResize must support RTL bottom-left resize");
  const cssSrc = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  for (const rule of ['[dir="rtl"] .resize-grip', '[dir="rtl"] .help-footer', '[dir="rtl"] .help-toc', '[dir="rtl"] .kin-sidebar', '[dir="rtl"] .search-item>.muted-small', "unicode-bidi:isolate;direction:ltr"]) {
    assert.ok(cssSrc.includes(rule), `screen/styles.css missing RTL rule: ${rule}`);
  }

  // 7. Strict English Kin isolation static guard (zero i18n imports in backend/)
  for (const ent of fs.readdirSync(path.join(ROOT, "backend"), { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith(".js")) continue;
    const bSrc = fs.readFileSync(path.join(ROOT, "backend", ent.name), "utf8");
    assert.equal(bSrc.includes("i18n.js"), false, `backend/${ent.name} must never import screen/i18n.js`);
  }
  const aiAssistSrc = fs.readFileSync(path.join(ROOT, "screen", "ai_assistants.js"), "utf8");
  assert.ok(aiAssistSrc.includes('export const DEFAULT_AI_PERSONALITY =') && aiAssistSrc.includes("astronomy AI assistant"), "screen/ai_assistants.js must preserve literal English DEFAULT_AI_PERSONALITY");
  const backendKinCompSrc = fs.readFileSync(path.join(ROOT, "backend", "kin_companion.js"), "utf8");
  assert.ok(backendKinCompSrc.includes("DEFAULT_AI_PERSONALITY"), "backend/kin_companion.js must preserve English DEFAULT_AI_PERSONALITY");
});

await test("56. Bug Report Link, net:github.com Grant & Offline Update Card Isolation", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "kin.json"), "utf8"));
  assert.ok(manifest.grants.includes("net:github.com"), "kin.json must include net:github.com grant for Bug Report link");
  const idxHtml = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  assert.ok(idxHtml.includes('id="cfg-support-card"') && idxHtml.includes('id="btn-report-bug"'), "screen/index.html must include About & Support card with Report a Bug button");
  assert.equal(idxHtml.includes('id="cfg-update-card"'), false, "Kindroid screen/index.html must NOT include offline-only #cfg-update-card");
  assert.equal(idxHtml.includes('id="app-update-modal"'), false, "Kindroid screen/index.html must NOT include offline-only #app-update-modal");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes('on("btn-report-bug"') && appSrc.includes("https://github.com/tbpaolini/stargazer/issues/new"), "screen/app.js must wire #btn-report-bug to GitHub new issue page");
  assert.ok(appSrc.includes("openExternalUrl, canOpenExternalLinks"), "uiHost must expose openExternalUrl and canOpenExternalLinks to Help window");
  const helpUiSrc = fs.readFileSync(path.join(ROOT, "screen", "help_ui.js"), "utf8");
  assert.ok(helpUiSrc.includes("https://github.com/tbpaolini/stargazer/issues/new") && helpUiSrc.includes('t("cfg.report_bug")'), "screen/help_ui.js Credits section must include localized Report a Bug button");
});

await test("57. Hardening Regressions: Async Race Guards, Timeouts, Backup Safety & Polar Edge Cases", async () => {
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes("async function fetchWithTimeout("), "screen/app.js must define fetchWithTimeout");
  assert.ok(appSrc.includes("weatherRefreshSeq") && appSrc.includes("weatherAbortCtrl"), "refreshWeatherDirect must guard against stale location races with sequence + AbortController");
  assert.ok(appSrc.includes("let visChartReqId = 0;") && appSrc.includes("reqId !== visChartReqId"), "loadOrRenderVisibilityChart must guard against stale chart races with visChartReqId");
  assert.ok(appSrc.includes('t("chart.legend_visible_lp"') && appSrc.includes('t("chart.pop_with_bortle"') && appSrc.includes('t("chart.pop_dark_sky"') && appSrc.includes('t("chart.not_visible")'), "visibility chart legend & popover must be fully localized");

  const bmSrc = fs.readFileSync(path.join(ROOT, "screen", "backup_manager.js"), "utf8");
  assert.ok(bmSrc.includes("stripForbiddenKeys") && bmSrc.includes("FORBIDDEN_KEYS"), "backup_manager.js must strip prototype-pollution keys");
  assert.ok(bmSrc.includes("prevIdxRes") && bmSrc.includes('t("backup.chat_idx_err")'), "backup_manager.js must abort chat restore on transient chat_index read failure");
  assert.ok(bmSrc.includes("importInFlight = false") && bmSrc.includes("if (importInFlight || exportInFlight) return;"), "backup_manager.js must prevent duplicate concurrent imports");

  // Polar & antimeridian astronomical edge-case stability
  for (const [lat, lon] of [[90, 0], [-90, 0], [89.99, 180], [-89.99, -180]]) {
    for (const iso of ["1940-01-01T00:00:00Z", "2026-06-21T00:00:00Z", "2100-01-01T00:00:00Z"]) {
      const d = new Date(iso);
      const sun = astro.sunPosition(d);
      const moon = astro.moonPosition(d);
      const hs = astro.equatorialToHorizontal(sun.ra, sun.dec, lat, lon, d);
      const hm = astro.equatorialToHorizontal(moon.ra, moon.dec, lat, lon, d);
      assert.ok(Number.isFinite(hs.alt) && Number.isFinite(hs.az), `Sun horiz finite at ${lat},${lon}`);
      assert.ok(Number.isFinite(hm.alt) && Number.isFinite(hm.az), `Moon horiz finite at ${lat},${lon}`);
    }
  }
});

await test("58. Help SVG Diagram Localization, RTL Alignment, Localized Credits & Mobile Auto-Close", async () => {
  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  assert.ok(css.includes(".help-svg{") && css.includes("direction:ltr"), "screen/styles.css must pin .help-svg to direction:ltr for RTL alignment");
  assert.ok(css.includes(".help-svg text{unicode-bidi:plaintext"), "screen/styles.css must set unicode-bidi:plaintext on .help-svg text");

  const i18nSrc = fs.readFileSync(path.join(ROOT, "screen", "i18n.js"), "utf8");
  assert.ok(i18nSrc.includes('"app.title"') && i18nSrc.includes('document.title = t("app.title")'), "i18n.js must localize document.title via app.title");
  assert.ok(i18nSrc.includes("export function getLocalizedHelpCredits("), "i18n.js must export getLocalizedHelpCredits");

  const helpUiSrc = fs.readFileSync(path.join(ROOT, "screen", "help_ui.js"), "utf8");
  assert.ok(helpUiSrc.includes('t("svg.sky_dome.zenith")') && helpUiSrc.includes('t("svg.coords_mag.app_mag")') && helpUiSrc.includes('t("svg.bortle.title")') && helpUiSrc.includes('t("svg.vis.title")') && helpUiSrc.includes('t("svg.eclipse.title")') && helpUiSrc.includes('t("svg.planner.title")') && helpUiSrc.includes('t("svg.kin.title")'), "help_ui.js must localize all 7 SVG diagrams via svg.* keys");
  assert.ok(helpUiSrc.includes("getLocalizedHelpCredits(HELP_CREDITS)"), "help_ui.js must render localized Help Credits");
  assert.ok(helpUiSrc.includes('host?.closeFloatingSheets?.("help-window")'), "help_ui.js open() must auto-close other panels on narrow viewports");

  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes("function closeFloatingSheets(") && appSrc.includes("closeAllDrawers, closeFloatingSheets"), "screen/app.js must define and expose closeFloatingSheets");
  assert.ok(appSrc.includes('closeFloatingSheets("info-sheet")'), "openInfoSheet must auto-close other floating sheets on < 600px");

  const vpSrc = fs.readFileSync(path.join(ROOT, "screen", "visibility_planner_ui.js"), "utf8");
  assert.ok(vpSrc.includes('host?.closeFloatingSheets?.("planner-panel")'), "visibility_planner_ui.js open() must auto-close other panels on < 600px");
  const kinSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_companion.js"), "utf8");
  assert.ok(kinSrc.includes('host?.closeFloatingSheets?.("kin-panel")'), "kin_companion.js open() must auto-close other panels on < 600px");
});

await test("59. Complete i18n Hardcoded String Audit, 45/45 Glossary Parity & SVG Text Halo Readability", async () => {
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.equal(appSrc.includes("plotted from offline astronomy catalogs"), false, "screen/app.js must not hardcode English catalog fallback");
  assert.ok(appSrc.includes('t("info.catalog_fallback"') && appSrc.includes('t("search.fav_page"') && appSrc.includes('t("guide.unpinned_toast"'), "screen/app.js must use localized catalog fallback, favorites pagination, and unpin strings");

  const helpUiSrc = fs.readFileSync(path.join(ROOT, "screen", "help_ui.js"), "utf8");
  assert.ok(helpUiSrc.includes('t("help.matches_for"') && helpUiSrc.includes('t("help.no_matches"') && helpUiSrc.includes('t("debug.clear")'), "screen/help_ui.js must localize search results banner and Clear button");

  const css = fs.readFileSync(path.join(ROOT, "screen", "styles.css"), "utf8");
  assert.ok(css.includes("paint-order:stroke fill") && css.includes("stroke:#071022"), "screen/styles.css must add background-matched stroke halo on .help-svg text");
  assert.ok(css.includes(".night-vision .help-svg text{stroke:#120303}"), "screen/styles.css must add Night Vision stroke halo override on .help-svg text");

  const i18nSrc = fs.readFileSync(path.join(ROOT, "screen", "i18n.js"), "utf8");
  assert.ok(i18nSrc.includes("loc.standaloneBlocks"), "localizeHelpContent must support standaloneBlocks for 10-block standalone Chapter 6");

  const agentsMd = fs.readFileSync(path.join(ROOT, "AGENTS.md"), "utf8");
  assert.ok(/mandatory\b.*localization lifecycle/i.test(agentsMd), "AGENTS.md must document mandatory localization lifecycle rule");
});

await test("60. Static t()-Shadowing Guard & Complete EN_UI Reference Integrity", async () => {
  const stripCommentsAndStrings = (s) => s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, "")
    .replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
  const tImportRe = /import\s*\{[^}]*\bt\b[^}]*\}\s*from\s*["'][^"']*i18n\.js["']/;
  const violations = [];
  for (const dir of ["screen", "standalone"]) {
    for (const file of fs.readdirSync(path.join(ROOT, dir))) {
      if (!file.endsWith(".js")) continue;
      const rel = path.join(dir, file);
      const raw = fs.readFileSync(path.join(ROOT, rel), "utf8");
      if (!tImportRe.test(raw)) continue;
      const lines = stripCommentsAndStrings(raw).split("\n");
      const stack = [{ shadowed: false, line: 0 }];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const isSingleLineFor = /\bfor\s*\(\s*(?:let|const|var)\s+t\b[^)]*\)\s*\{[^}]*\}/.test(line);
        const isSingleLineArrow = /\([^()]*\bt\b[^()]*\)\s*=>\s*[^{]/.test(line);
        const hasFnParamT = /\bfunction\s+\w*\s*\((?:[^()]*,\s*)?t\s*[,)=]/.test(line);
        const declaresBlockT = !isSingleLineFor && !isSingleLineArrow && (
          /\b(?:const|let|var)\s+t\s*[=;]/.test(line) ||
          /\b(?:const|let|var)\s+\{[^}]*:\s*t\b/.test(line) ||
          hasFnParamT
        );
        if (declaresBlockT && !line.includes("{")) {
          stack[stack.length - 1].shadowed = true;
          stack[stack.length - 1].line = i + 1;
        }
        if (stack.some((s) => s.shadowed) && /(?<![.\w$])t\s*\(/.test(line)) {
          const sh = [...stack].reverse().find((s) => s.shadowed);
          violations.push(`${rel}:${i + 1} calls t() while shadowed by local 't' at line ${sh.line}`);
        }
        for (const ch of line) {
          if (ch === "{") stack.push({ shadowed: declaresBlockT, line: declaresBlockT ? i + 1 : 0 });
          else if (ch === "}" && stack.length > 1) stack.pop();
        }
      }
    }
  }
  assert.deepEqual(violations, [], "No module importing t() from i18n.js may shadow t() in a scope that calls t()");

  // Verify every t("...") and data-i18n="..." key in screen/ and standalone/ exists in EN_UI
  const { EN_UI } = await import("../screen/i18n.js");
  const missing = [];
  const checkFiles = [
    ...fs.readdirSync(path.join(ROOT, "screen")).filter((f) => f.endsWith(".js") || f.endsWith(".html")).map((f) => path.join("screen", f)),
    ...fs.readdirSync(path.join(ROOT, "standalone")).filter((f) => f.endsWith(".js") || f.endsWith(".html")).map((f) => path.join("standalone", f))
  ];
  for (const rel of checkFiles) {
    const raw = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const m of raw.matchAll(/\bt\(\s*["']([a-z0-9_.-]+)["']/g)) {
      if (!(m[1] in EN_UI)) missing.push(`${rel}: t("${m[1]}")`);
    }
    for (const m of raw.matchAll(/data-i18n(?:-[a-z-]+)?=["']([a-z0-9_.-]+)["']/g)) {
      if (!(m[1] in EN_UI)) missing.push(`${rel}: data-i18n="${m[1]}"`);
    }
  }
  assert.deepEqual(missing, [], "All referenced i18n keys must exist in EN_UI");
});

await test("61. Final Polish: Labeled Counts, Pack/Lang Button Guards, Star Colors, Standalone Flag & City Sync", async () => {
  const i18n = await import("../screen/i18n.js");
  assert.equal("info.jump_event" in i18n.EN_UI, false, "Deprecated info.jump_event must stay pruned");
  assert.equal(i18n.localizeStarColor("Blue-White"), "Blue-White");
  assert.ok(i18n.t("status.pack_installed", { stars: i18n.t("count.stars", { count: 119625 }), dsos: i18n.t("count.dsos", { count: 4107 }), cities: i18n.t("count.cities", { count: 12496 }) }).includes("119,625 stars"));
  assert.ok(i18n.t("status.pack_installed", { stars: i18n.t("count.stars", { count: 119625 }), dsos: i18n.t("count.dsos", { count: 4107 }), cities: i18n.t("count.cities", { count: 12496 }) }).includes("12,496 cities"));
  assert.ok(i18n.t("status.kin_highlight", { name: "Sirius" }) === "Kin Highlight: Sirius");

  // localizeHelpContent must honor p.isStandalone strictly (never switching Kindroid pages by block count)
  const sampleBase = [{ id: "welcome", num: 1, title: "EN", shortTitle: "1. EN", summary: "s", blocks: Array.from({ length: 9 }, () => ({ type: "p", text: "en" })) }];
  const fakePack = { help: { pages: { welcome: { title: "K", shortTitle: "1. K", summary: "ks", blocks: Array.from({ length: 9 }, () => ({ type: "p", text: "kin" })), standaloneBlocks: Array.from({ length: 9 }, () => ({ type: "p", text: "st" })) } } } };
  i18n.setActiveLanguagePack("pt-BR", fakePack);
  assert.equal(i18n.localizeHelpContent(sampleBase, []).pages[0].blocks[0].text, "kin");
  assert.equal(i18n.localizeHelpContent([{ ...sampleBase[0], isStandalone: true }], []).pages[0].blocks[0].text, "st");
  i18n.setActiveLanguagePack("en", null);

  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes("function syncPackActionButtons()") && appSrc.includes("packOpState") && appSrc.includes("langOpState"));
  assert.ok(appSrc.includes('showConfirmDialog({ title: t("cfg.lang_clear_title")'), "#btn-clear-langs must show confirmation modal");
  assert.ok(appSrc.includes("citiesPackLoaded = true; updateCitiesHeading(); backfillLocationTimezones(); syncUiControls();"), "ensureCitiesLoaded must call syncUiControls()");
  assert.ok(appSrc.includes("const formatBortleLabel = (b) =>") && appSrc.includes("localizeBortleLabel(n)"), "formatBortleLabel must localize Bortle label while keeping leading digit");
  assert.ok(appSrc.includes('t("status.kin_highlight", { name:'), "kin-highlight-label must interpolate {name}");
  const vpSrc = fs.readFileSync(path.join(ROOT, "screen", "visibility_planner_ui.js"), "utf8");
  assert.ok(vpSrc.includes('t("count.windows", { count: scan.windows.length })'), "Visibility planner must use pluralized count.windows");
  const { createChatStore } = await import("../screen/kin_chat_store.js");
  const emptyList = createChatStore().listChatsForKin("k_unloaded");
  assert.ok(Array.isArray(emptyList.allFilteredKeys) && emptyList.allFilteredKeys.length === 0, "listChatsForKin must return allFilteredKeys: [] when index is unloaded");
});

await test("62. Trivia v1.14.0 QA Audit, Expansion (Bayer Stars/DSOs/Comets) & Cultural Localization", async () => {
  const distDir = fs.existsSync(path.join(ROOT, "dist_pack", "pack_manifest.json"))
    ? path.join(ROOT, "dist_pack")
    : path.resolve(ROOT, "..", "stargazer_dist_pack");
  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, "pack_manifest.json"), "utf8"));
  assert.equal(manifest.version, "1.15.0");
  // Check EN trivia.tsv.gz includes expanded Bayer stars, named DSOs & periodic comets
  const enTsv = zlib.gunzipSync(fs.readFileSync(path.join(distDir, "trivia.tsv.gz"))).toString("utf8");
  for (const k of ["1P/Halley", "2P/Encke", "12P/Pons-Brooks", "67P/Churyumov-Gerasimenko", "Gam2Vel", "46Gam Hya", "Kap Sco", "NGC3115", "NGC7635"]) {
    assert.ok(enTsv.includes(`\n${k}\t`), `EN trivia.tsv.gz must include ${k}`);
  }
  // Check pt-BR covers all 27 Flag of Brazil stars with zero [carece de fontes]
  const ptPack = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(distDir, "lang_pt-BR.json.gz"))).toString("utf8"));
  assert.ok(ptPack.trivia.entries.length >= 1062);
  assert.equal(ptPack.trivia.entries.some((e) => /carece de fontes/i.test(e)), false, "pt-BR must have zero [carece de fontes]");
  const flagKeys = ["procyon", "alphard", "46gam hya", "sirius", "mirzam", "muliphein", "wezen", "adhara", "canopus", "spica", "acrux", "mimosa", "gacrux", "imai", "ginan", "atria", "bet tra", "gam tra", "antares", "graffias", "larawag", "sargas", "iot1sco", "kap sco", "shaula", "xamidimura", "polaris australis"];
  for (const fk of flagKeys) {
    const idx = ptPack.trivia.keys[fk];
    assert.ok(idx !== undefined, `pt-BR trivia missing Flag of Brazil star key "${fk}"`);
    assert.ok(/bandeira/i.test(ptPack.trivia.entries[idx]), `pt-BR trivia for "${fk}" must mention Bandeira do Brasil`);
  }
  // Check app.js lookupTriviaForObject includes obj.bf & HIP fallback
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes("obj.bf ? catalogs.trivia[obj.bf]") && appSrc.includes("obj.bf, hipKey"), "lookupTriviaForObject must check obj.bf and HIP fallback");
});

await test("63. UTF-8 Pipe Chunk Safety, 12/12 Language Packs, Partial Repair Status & Backup/Events Button UX", async () => {
  // 1. Multi-byte UTF-8 split mid-character across stdout chunks must decode losslessly
  const os = await import("node:os");
  const { execKinRaw } = await import("../backend/kin_cli.js");
  const { ensureLanguagePacks, ensurePackFiles, sha256Hex } = await import("../backend/pack_manager.js");
  const sampleUnit = "العربية हिन्दी 日本語 한국어 Русский 简体中文 ★ ";
  const expected = sampleUnit.repeat(4000);
  const expectedBuf = Buffer.from(expected, "utf8");
  const expectedHash = sha256Hex(expectedBuf);
  const tmpScript = path.join(os.tmpdir(), `sg_utf8_test_${Date.now()}.mjs`);
  // Split directly inside a 3-byte UTF-8 character across multiple stdout.write calls
  const writerCode = `const b = Buffer.from(${JSON.stringify(expected)}, "utf8"); for (let i = 0; i < b.length; i += 65537) process.stdout.write(b.subarray(i, i + 65537));`;
  fs.writeFileSync(tmpScript, writerCode, "utf8");
  const kinCliSrc = fs.readFileSync(path.join(ROOT, "backend", "kin_cli.js"), "utf8");
  assert.ok(kinCliSrc.includes("Buffer.concat(outChunks).toString(\"utf8\")"), "execKinRaw must buffer raw stdout chunks before UTF-8 decode");
  assert.ok(kinCliSrc.includes("Buffer.concat(errChunks).toString(\"utf8\")"), "execKinRaw must buffer raw stderr chunks before UTF-8 decode");
  try {
    const cliRes = await execKinRaw([tmpScript], null, 15000, { cmd: process.execPath, prefixArgs: [] });
    assert.equal(cliRes.code, 0, `execKinRaw must exit 0, got ${cliRes.code}: ${cliRes.stderr}`);
    assert.equal(cliRes.stdout.includes("\uFFFD"), false, "execKinRaw buffered UTF-8 decode must contain zero replacement chars");
    assert.equal(sha256Hex(cliRes.stdout), expectedHash, "execKinRaw buffered UTF-8 decode must match exact SHA-256");
  } finally {
    try { fs.unlinkSync(tmpScript); } catch {}
  }

  // 2. All 12 real language packs install & verify cleanly (plus resilient partial failure)
  const distDir = fs.existsSync(path.join(ROOT, "dist_pack", "pack_manifest.json"))
    ? path.join(ROOT, "dist_pack")
    : path.resolve(ROOT, "..", "stargazer_dist_pack");
  const realFetch = async (url) => {
    const fname = path.basename(new URL(url).pathname);
    const p = path.join(distDir, fname);
    if (!fs.existsSync(p)) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    const buf = fs.readFileSync(p);
    return { ok: true, status: 200, headers: new Map([["content-length", String(buf.length)]]), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  };
  const allLangRes = await ensureLanguagePacks({ codes: null, forceRedownload: true, fetchFn: realFetch });
  assert.equal(allLangRes.installed.length, 12, `Expected all 12 languages installed, got ${allLangRes.installed.length}`);
  assert.equal(allLangRes.failedCount, 0);
  for (const dense of ["ar", "hi", "ja", "ko", "ru", "zh-Hans"]) {
    assert.ok(allLangRes.installed.includes(dense), `Dense multi-byte pack ${dense} must be installed`);
  }
  const failOneFetch = async (url) => url.endsWith("lang_hi.json.gz") ? { ok: false, status: 500, arrayBuffer: async () => new ArrayBuffer(0) } : realFetch(url);
  const partialRes = await ensureLanguagePacks({ codes: null, forceRedownload: true, fetchFn: failOneFetch });
  assert.equal(partialRes.failedCount, 1, "Single HTTP 500 must report failedCount=1 without aborting the batch");
  assert.equal(partialRes.failed[0].code, "hi");

  // 3. Partial repair ensurePackFiles({ keys: ["trivia"] }) must keep all 4 packs in packs/status.json
  await ensurePackFiles({ fetchFn: realFetch });
  const repairRes = await ensurePackFiles({ keys: ["trivia"], forceRedownload: true, fetchFn: realFetch });
  assert.equal(repairRes.installed, true, "Partial repair must keep installed=true when other 3 packs are valid");
  assert.deepEqual(Object.keys(repairRes.files).sort(), ["amateur_dso", "amateur_stars", "cities", "trivia"]);

  // 4. Unified progress indicator wiring on Backup Import/Export & Update Events Now
  const bakSrc = fs.readFileSync(path.join(ROOT, "screen", "backup_manager.js"), "utf8");
  assert.ok(bakSrc.includes('t("backup.restoring")') && bakSrc.includes('t("backup.restore_in_progress")'), "backup_manager must show Restoring... label and start toast");
  assert.ok(bakSrc.includes('t("cfg.backup_export")') && bakSrc.includes('t("modal.import_apply")'), "backup_manager must restore labels from i18n keys");
  assert.ok(bakSrc.includes("importOpenBtn.disabled = true") && bakSrc.includes("exportBtn.disabled = busy"), "backup_manager must disable sibling buttons");
  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes('t("cfg.events_updating_btn")') && appSrc.includes('showToast(t("toast.events_updating"))'), "Update Events Now must show Updating... label and start toast");
  assert.ok(appSrc.includes("Math.max(reportedFailed, Math.max(0, packCodes.length - doneCnt))"), "downloadAllLanguagePacksUi must surface missing packs as partial failure");
});

await test("64. Live Kindroid Audit Fixes: Non-Shallow Bundle, Fast-Fail Bridge, Instant Kins UI, Planner Sync, Temp/Alias/Pin/Unload & Stale Jobs", async () => {
  const { localizeCityRecord } = await import("../screen/i18n.js");
  const { filesLs, filesRm } = await import("../backend/kin_cli.js");

  // 1. localizeCityRecord(null) matches full non-null return key shape (incl. name)
  const nullCity = localizeCityRecord(null);
  const fullCity = localizeCityRecord({ n: "Tokyo", s: "Tokyo", c: "JP", cn: "Japan" });
  assert.deepEqual(Object.keys(nullCity).sort(), Object.keys(fullCity).sort(), "localizeCityRecord(null) keys must match non-null shape");
  assert.equal(nullCity.name, "");

  // 2. pruneStaleJobFiles handles decimal req_<Date.now()> & base-36 res_*; runOrchestrator drops >30m abandoned req_*
  const nowMs = Date.now(), staleMs = nowMs - 45 * 60000;
  const freshReq = `jobs/req_${nowMs}_fresh64.json`;
  const staleReq = `jobs/req_${staleMs}_stale64.json`;
  const staleRes = `jobs/res_${staleMs.toString(36)}_oldres64.json`;
  const abandonedReq = `jobs/req_${nowMs}_abandoned64.json`;
  try {
    await filesPut(freshReq, { jobId: "fresh64", type: "ping", payload: {}, createdAtMs: nowMs });
    await filesPut(staleReq, { jobId: "stale64", type: "ping", payload: {}, createdAtMs: staleMs });
    await filesPut(staleRes, { jobId: "oldres64", ok: true, finishedAtMs: staleMs });
    await pruneStaleJobFiles(nowMs, 100);
    const afterPrune = await filesLs("jobs");
    assert.ok(afterPrune.includes(freshReq), "Fresh decimal req_* must NOT be pruned");
    assert.equal(afterPrune.includes(staleReq), false, "Stale >30m decimal req_* must be pruned");
    assert.equal(afterPrune.includes(staleRes), false, "Stale >30m base-36 res_* must be pruned");

    await filesPut(abandonedReq, { jobId: "abandoned64", type: "ping", payload: {}, createdAtMs: staleMs });
    await runOrchestrator({ trigger: "action", action: "process_queue" }, { sliceBudgetMs: 8000, idleGraceMs: 400, pollIntervalMs: 100, skipKinEnd: true });
    const afterOrch = await filesLs("jobs");
    assert.equal(afterOrch.includes(abandonedReq), false, "Abandoned req_* older than 30m must be removed by orchestrator");
    assert.equal(afterOrch.includes("jobs/res_abandoned64.json"), false, "Abandoned req_* must NOT be executed");
  } finally {
    for (const p of [freshReq, staleReq, staleRes, abandonedReq, "jobs/res_fresh64.json", "jobs/res_abandoned64.json"]) {
      await filesRm(p).catch(() => {});
    }
  }

  // 3. Static checks across CI workflow, bridge, companion, planner, app.js & renderer.js
  const yml = fs.readFileSync(path.join(ROOT, ".github", "workflows", "sync-kindroid.yml"), "utf8");
  assert.ok(yml.includes("--single-branch --branch kindroid --no-local") && !yml.includes("--depth 1"), "sync-kindroid.yml must clone full single-branch kindroid history (no --depth 1)");
  assert.ok(yml.includes("bundle create -q /tmp/kindroid-verify.bundle --all") && yml.includes('"$rc" -eq 75'), "sync-kindroid.yml must pre-verify bundle unpack and only retry exit 75");

  const bridgeSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_bridge.js"), "utf8");
  assert.ok(bridgeSrc.includes("fatalWakeError") && bridgeSrc.includes("{ timeoutMs = 180000 }"), "kin_bridge.js must fast-fail fatal wake errors and support custom submitMailboxJob timeoutMs");
  assert.ok(bridgeSrc.includes('submitMailboxJob("refresh_weather", { lat: cLat, lon: cLon, plannerOnly: true }, null, { timeoutMs:'), "fetchPlannerWeather must pass bounded timeoutMs inside Kindroid");

  const compSrc = fs.readFileSync(path.join(ROOT, "screen", "kin_companion.js"), "utf8");
  assert.ok(compSrc.includes("function populateKinSelect()") && compSrc.includes("ensureAvatar(activeKinId).catch("), "kin_companion.js must render immediately without blocking on ensureAvatar/kin_list_kins");
  assert.ok(compSrc.includes("refreshKins({ withGroups: true, fallbackBackend: !hostRes.ok }).catch("), "kin_companion.js open() must run group/backend refresh asynchronously");

  const plannerSrc = fs.readFileSync(path.join(ROOT, "screen", "visibility_planner_ui.js"), "utf8");
  assert.ok(plannerSrc.includes("opticsUserEdited") && plannerSrc.includes("if (!editingId && !opticsUserEdited && !lastScan) qf.els.opticsSel.value"), "visibility_planner_ui.js must sync optics to HUD mode until edited");

  const appSrc = fs.readFileSync(path.join(ROOT, "screen", "app.js"), "utf8");
  assert.ok(appSrc.includes('addCell(t("info.spectral"), `${colorLabel}${obj.spect ? " (" + obj.spect + ")" : ""}${tempText !== "—" ? " • " + tempText : ""}`)') && !appSrc.includes('addCell(t("info.distance"), `${tempText}'), "Star temperature must be under Spectral Type, not Distance");
  assert.ok(appSrc.includes("function filterDisplayAliases(") && appSrc.includes("flushPendingSaves"), "app.js must deduplicate localized aliases and flush debounced saves on unload/hide");
  assert.ok(appSrc.includes('t("preset.edit_aria", { name: locPresetName })') && appSrc.includes('t("preset.delete_aria", { name: locPresetName })'), "Preset aria-labels must use localized preset name");

  const renSrc = fs.readFileSync(path.join(ROOT, "screen", "renderer.js"), "utf8");
  assert.ok(renSrc.includes("Math.hypot(labelQueue[qi].ax - pt.x, labelQueue[qi].ay - pt.y) < 4"), "renderer.js must deduplicate base label when cyan pin marker occupies the same anchor");
});

await test("65. v1.9.0 / Pack v1.15.0: Trivia \\n\\n, Event/Planner i18n, Mercury Twilight Visibility & find_visibility_windows", async () => {
  // 1. Trivia paragraph normalization helpers + data_trivia.js + trivia.tsv.gz + all 12 language packs
  const { normalizeTriviaParagraphs, encodeTriviaTsvField } = await import("../scripts/trivia_sources.mjs");
  const { TRIVIA } = await import("../screen/data_trivia.js");
  assert.equal(normalizeTriviaParagraphs("  Line 1\r\nLine 2  \n\n\nLine 3 "), "Line 1\n\nLine 2\n\nLine 3");
  assert.equal(encodeTriviaTsvField("Para A\\nPara B\t\textra\r\n\r\nPara C"), "Para A\\n\\nPara B extra\\n\\nPara C");
  const bareSingleNl = /(?:^|[^\n])\n(?!\n)/;
  for (const [k, v] of Object.entries(TRIVIA)) {
    assert.ok(!bareSingleNl.test(v.t) && !/\r/.test(v.t) && v.t === v.t.trim(), `data_trivia.js[${k}] must use normalized paragraphs`);
  }
  const tsvText = zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, "trivia.tsv.gz"))).toString("utf8");
  for (const row of tsvText.split(/\r?\n/).slice(1).filter(Boolean)) {
    const cols = row.split("\t");
    const txt = (cols[1] || "").replace(/\\n/g, "\n");
    assert.ok(!bareSingleNl.test(txt) && !/\r/.test(txt) && !/\n{3,}/.test(txt) && txt === txt.trim(), `trivia.tsv[${cols[0]}] spacing invalid`);
  }
  for (const [cc, spec] of Object.entries(PACK_CONFIG.languages)) {
    const pack = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, spec.gzName))).toString("utf8"));
    for (let i = 0; i < (pack.trivia?.entries || []).length; i++) {
      const e = pack.trivia.entries[i];
      assert.ok(!bareSingleNl.test(e) && !/\r/.test(e) && !/\n{3,}/.test(e) && e === e.trim(), `${cc}: trivia[${i}] spacing invalid`);
    }
  }

  // 2. Event summary decimal-magnitude localization, fullwidth colon stripping, feasibility & auto-title i18n
  const i18n = await import("../screen/i18n.js");
  const { buildAutoQueryTitle, formatFeasibilityMessage } = await import("../screen/query_form_ui.js");
  const loadPack = (cc) => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, PACK_CONFIG.languages[cc].gzName))).toString("utf8"));
  try {
    i18n.setActiveLanguagePack("pt-BR", loadPack("pt-BR"));
    const ptVenusHi = i18n.localizeEventText("Venus highlight — Well placed (46.7° from Sun), mag -4.62.");
    assert.ok(ptVenusHi.includes("Vênus") && !ptVenusHi.includes("Well placed") && ptVenusHi.includes("4,62"), `Expected localized Venus highlight in pt-BR, got: ${ptVenusHi}`);
    const ptAuto = buildAutoQueryTitle({ triggerType: "object_best_vis", targets: [{ query: "Mercury", name: "Mercury", kind: "planet" }] });
    assert.equal(ptAuto, "Mercúrio", `buildAutoQueryTitle must localize target name in pt-BR (got ${ptAuto})`);
    const enCanon = buildAutoQueryTitle({ triggerType: "object_best_vis", targets: [{ query: "Mercury", name: "Mercury", kind: "planet" }] }, { canonical: true });
    assert.equal(enCanon, "Mercury", "buildAutoQueryTitle({ canonical: true }) must stay English");
    const ptEvTitle = buildAutoQueryTitle({ triggerType: "event_best_vis", eventQuery: "Perseids Meteor Shower" });
    assert.ok(ptEvTitle !== "Perseids Meteor Shower", `Expected localized event title in pt-BR, got: ${ptEvTitle}`);
    const ptCats = await loadAllCatalogs({ includeAmateurStars: false, includeAmateurDso: false, includeCities: false, autoDownload: false });
    const ptFeas = checkReminderFeasibility(
      { triggerType: "object_best_vis", targets: [{ query: "Mercury", name: "Mercury", kind: "planet" }], skyRegion: { enabled: true, mode: "cardinal", cardinal: "E", minAlt: 89 }, useLightSettings: true },
      { loc: { name: "São Paulo, Brazil", lat: -23.5505, lon: -46.6333, tz: "America/Sao_Paulo" }, bortle: 9, equipmentMode: "naked_eye", cats: ptCats, nowMs: Date.parse("2027-01-25T12:00:00Z") }
    );
    assert.equal(ptFeas.ok, false);
    assert.ok(ptFeas.hardErrors.some((m) => m.includes("Mercúrio") && !m.includes("Mercury")), `Expected localized Mercúrio in feasibility error: ${ptFeas.hardErrors.join(" | ")}`);

    i18n.setActiveLanguagePack("ar", loadPack("ar"));
    const arVenusHi = i18n.localizeEventText("Venus highlight — Well placed (46.7° from Sun), mag -4.62.");
    assert.ok(!arVenusHi.includes("Well placed") && !/[\u0660-\u0669]/.test(arVenusHi) && arVenusHi.includes("4.62"), `Expected Arabic Venus highlight with Western digits, got: ${arVenusHi}`);

    i18n.setActiveLanguagePack("ja", loadPack("ja"));
    const jaVenusHi = i18n.localizeEventText("Venus highlight — Well placed (46.7° from Sun), mag -4.62.");
    assert.equal((jaVenusHi.match(/金星/g) || []).length, 1, `Expected fullwidth colon strip in ja (no duplicate 金星): ${jaVenusHi}`);
    const jaOpt = formatFeasibilityMessage("暗すぎます（naked_eye）");
    assert.ok(!jaOpt.includes("naked_eye") && jaOpt.startsWith("暗すぎます（") && jaOpt.endsWith("）"), `Expected fullwidth parens optics replacement: ${jaOpt}`);

    i18n.setActiveLanguagePack("zh-Hans", loadPack("zh-Hans"));
    const zhVenusHi = i18n.localizeEventText("Venus highlight — Well placed (46.7° from Sun), mag -4.62.");
    assert.equal((zhVenusHi.match(/金星/g) || []).length, 1, `Expected fullwidth colon strip in zh-Hans (no duplicate 金星): ${zhVenusHi}`);
  } finally {
    i18n.setActiveLanguagePack("en", null);
  }

  // 3. Mercury post-sunset visibility detection, grid-phase independence, guardrails & reminder parity
  const { isTwilightPlanet, getTargetMaxSunAlt } = await import("../screen/visibility_engine.js");
  const { findUpcomingWindows } = await import("../screen/planner_engine.js");
  assert.equal(isTwilightPlanet({ name: "Mercury", kind: "planet" }), true);
  assert.equal(isTwilightPlanet({ name: "Venus", kind: "planet" }), false);
  assert.equal(getTargetMaxSunAlt({ name: "Venus", kind: "planet" }, true), Infinity);
  assert.equal(getTargetMaxSunAlt({ name: "Mercury", kind: "planet" }, true), 0);
  assert.equal(getTargetMaxSunAlt({ name: "Mercury", kind: "planet" }, false), -3);
  assert.equal(getTargetMaxSunAlt({ name: "Mars", kind: "planet" }, true), -6);
  assert.equal(getTargetMaxSunAlt({ name: "Sirius", kind: "star" }, true), -6);

  const spLoc = { name: "São Paulo, BR", lat: -23.5505, lon: -46.6333, tz: "America/Sao_Paulo", bortle: 9, equipmentMode: "naked_eye" };
  const spCats = await loadAllCatalogs({ includeAmateurStars: false, includeAmateurDso: false, includeCities: false, autoDownload: false });
  const buildMercQuery = (regEnabled, minAlt = 10, useLight = true) => ({
    triggerType: "object_best_vis",
    targets: [{ query: "Mercury", name: "Mercury", kind: "planet" }],
    targetQuery: "Mercury",
    matchMode: "all",
    matchMinCount: 1,
    useLightSettings: useLight,
    equipmentMode: "naked_eye",
    bortle: 9,
    locationSpec: { mode: "custom", snapshot: spLoc },
    location: spLoc,
    skyRegion: regEnabled ? { enabled: true, mode: "cardinal", cardinal: "W", minAlt, maxAlt: 90 } : { enabled: false, mode: "custom", minAlt: 0, maxAlt: 90 }
  });
  const tStart0 = performance.now();
  const scanDec = findUpcomingWindows(buildMercQuery(true, 10, true), { maxWindows: 5, scanDays: 120, nowMs: Date.parse("2026-12-26T13:56:00Z"), cats: spCats });
  const scanMs = performance.now() - tStart0;
  assert.ok(scanDec.windows.length > 0, "Expected Mercury windows from Dec 26 2026");
  const firstDec = scanDec.windows[0];
  const firstDecIso = new Date(firstDec.startMs).toISOString();
  assert.ok(firstDecIso.startsWith("2027-01-") || firstDecIso.startsWith("2027-02-"), `Expected late Jan / early Feb 2027 evening Mercury apparition, got ${firstDecIso} (${firstDec.detail})`);
  assert.ok(["W", "WSW", "WNW"].includes(firstDec.matchedTargets[0].compass), `Expected western evening sky (W/WSW/WNW) for Jan/Feb 2027 Mercury apparition, got ${firstDec.matchedTargets[0].compass}`);
  assert.ok(firstDec.matchedTargets[0].az >= 247.5 && firstDec.matchedTargets[0].az <= 292.5, `Expected azimuth inside W sector [247.5, 292.5], got ${firstDec.matchedTargets[0].az}`);
  console.log(`      Mercury Jan/Feb 2027 first window: ${firstDecIso} | ${firstDec.detail} | 120d scan ${scanMs.toFixed(1)} ms`);
  assert.ok(scanMs < 1500, `Mercury scan too slow: ${scanMs.toFixed(1)} ms`);

  // Grid-phase independence across :00, :10, :27 past the hour + Any sky + geometric floor
  const phasePeaks = new Set();
  for (const minStr of ["00", "10", "27"]) {
    const scanPhase = findUpcomingWindows(buildMercQuery(true, 10, true), { maxWindows: 3, scanDays: 30, nowMs: Date.parse(`2027-01-25T12:${minStr}:00Z`), cats: spCats });
    assert.ok(scanPhase.windows.length > 0, `Phase :${minStr} missed Jan/Feb 2027 evening Mercury window`);
    const pIso = new Date(scanPhase.windows[0].startMs).toISOString();
    assert.ok(pIso.startsWith("2027-01-") || pIso.startsWith("2027-02-"), `Phase :${minStr} skipped Jan/Feb 2027 evening Mercury apparition (got ${pIso})`);
    phasePeaks.add(scanPhase.windows[0].peakMs);
    const pSun = astro.sunPosition(new Date(scanPhase.windows[0].peakMs));
    const pSunAlt = astro.equatorialToHorizontal(pSun.ra, pSun.dec, spLoc.lat, spLoc.lon, new Date(scanPhase.windows[0].peakMs), true, { ofDate: true }).alt;
    assert.ok(pSunAlt <= 0, `Mercury light-filtered window must have sunAlt <= 0 (got ${pSunAlt.toFixed(2)})`);
  }
  assert.equal(phasePeaks.size, 1, `Aligned 10-min scanning must produce identical peaks across start phases, got ${[...phasePeaks].map((t) => new Date(t).toISOString()).join(", ")}`);
  const scanGeom = findUpcomingWindows(buildMercQuery(false, 0, false), { maxWindows: 3, scanDays: 30, nowMs: Date.parse("2027-02-01T12:00:00Z"), cats: spCats });
  assert.ok(scanGeom.windows.length > 0);
  const gSun = astro.sunPosition(new Date(scanGeom.windows[0].peakMs));
  const gSunAlt = astro.equatorialToHorizontal(gSun.ra, gSun.dec, spLoc.lat, spLoc.lon, new Date(scanGeom.windows[0].peakMs), true, { ofDate: true }).alt;
  assert.ok(gSunAlt <= -3, `Mercury geometric window must respect sunAlt <= -3 (got ${gSunAlt.toFixed(2)})`);

  // Any-sky peak should favor deeper twilight contrast (~19:15-19:20) over barely-visible glare
  const scanAny = findUpcomingWindows(buildMercQuery(false, 0, true), { maxWindows: 1, scanDays: 5, nowMs: Date.parse("2027-02-03T12:00:00Z"), cats: spCats });
  assert.ok(scanAny.windows.length === 1);
  const anySun = astro.sunPosition(new Date(scanAny.windows[0].peakMs));
  const anySunAlt = astro.equatorialToHorizontal(anySun.ra, anySun.dec, spLoc.lat, spLoc.lon, new Date(scanAny.windows[0].peakMs), true, { ofDate: true }).alt;
  assert.ok(anySunAlt <= -4.0, `Expected comfortable twilight contrast peak (sunAlt <= -4°), got ${anySunAlt.toFixed(2)}°`);

  // Feasibility & reminder parity for Mercury evening elongation with minAlt: 10
  const mercFeas = checkReminderFeasibility(buildMercQuery(true, 10, true), { loc: spLoc, bortle: 9, equipmentMode: "naked_eye", cats: spCats, nowMs: Date.parse("2027-01-25T12:00:00Z") });
  assert.equal(mercFeas.ok, true, `Mercury minAlt=10 feasibility should pass: ${mercFeas.hardErrors.join(" | ")}`);
  const mercRemWin = computeNextReminderWindow(buildMercQuery(true, 10, true), { nowMs: Date.parse("2027-01-25T12:00:00Z"), cats: spCats });
  assert.ok(mercRemWin && mercRemWin.nextEventIso.startsWith("2027-0"), `Reminder parity failed for Mercury: ${JSON.stringify(mercRemWin)}`);

  // 4. Main-chat action `find_visibility_windows` + legacy `sky_events(target)` + in-app 2-pass `visibility` search
  await filesPut("state/settings.json", { location: spLoc, bortle: 9, equipmentMode: "naked_eye" });
  const nowMerc = new Date("2027-01-25T12:00:00Z");
  const mockNoNet = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" });
  const fwMerc = await handleFindVisibilityWindows(
    { target: "Mercury", skyRegionPreset: "W", minAlt: 10, scanDays: 30, maxWindows: 3, useLightSettings: true },
    { nowDate: nowMerc, autoDownload: false, fetchFn: mockNoNet },
    { kinId: "kin_a", groupId: null }
  );
  assert.ok(fwMerc.includes("VISIBILITY WINDOWS for Mercury") && fwMerc.length < 3900 && !fwMerc.includes("Mercúrio"), `Unexpected find_visibility_windows reply: ${fwMerc}`);
  assert.ok(fwMerc.includes("Feb") || fwMerc.includes("Jan"), `Expected Jan/Feb evening Mercury window in reply: ${fwMerc}`);

  const fwMulti = await handleFindVisibilityWindows(
    { target: "Jupiter, Saturn", matchMode: "any", scanDays: 14, maxWindows: 2, useLightSettings: false },
    { nowDate: nowMerc, autoDownload: false, fetchFn: mockNoNet },
    { kinId: "kin_a", groupId: null }
  );
  assert.ok(fwMulti.includes("VISIBILITY WINDOWS") && fwMulti.length < 3900);

  const fwEv = await handleFindVisibilityWindows(
    { triggerType: "event_best_vis", event: "Perseids", scanDays: 365, maxWindows: 1, useLightSettings: false },
    { nowDate: new Date("2026-07-01T00:00:00Z"), autoDownload: false, fetchFn: mockNoNet },
    { kinId: "kin_a", groupId: null }
  );
  assert.ok(fwEv.includes("VISIBILITY WINDOWS") && fwEv.includes("Perseids"), `Unexpected Perseids reply: ${fwEv}`);

  const fwCount = await handleFindVisibilityWindows(
    { triggerType: "visible_count", category: "planets", minCount: 2, scanDays: 14, maxWindows: 2, useLightSettings: false },
    { nowDate: nowMerc, autoDownload: false, fetchFn: mockNoNet },
    { kinId: "kin_a", groupId: null }
  );
  assert.ok(fwCount.includes("VISIBILITY WINDOWS") && fwCount.includes("2+ planets"), `Unexpected visible_count reply: ${fwCount}`);

  const fwBad = await handleFindVisibilityWindows(
    { target: "Canopus", lat: 89.5, lon: 0, useLightSettings: false },
    { nowDate: nowMerc, autoDownload: false, fetchFn: mockNoNet },
    { kinId: "kin_a", groupId: null }
  );
  assert.ok(fwBad.includes("NO OBSERVABLE WINDOWS") && fwBad.includes("never rises"), `Expected feasibility rejection: ${fwBad}`);

  const legacySkyEvMerc = await handleSkyEvents({ target: "Mercury", days: 30 }, { nowDate: nowMerc, autoDownload: false, fetchFn: mockNoNet });
  assert.ok(legacySkyEvMerc.includes("BEST OBSERVING WINDOW for Mercury"), `Expected backward-compat sky_events(target): ${legacySkyEvMerc}`);

  // In-app 2-pass `visibility` search (incl. `"windows"` alias) + action sanitization + localized button label
  const parsedVis = parseKinJsonReply(JSON.stringify({ reply: "", search: { scope: "windows", query: "Mercury", days: 30, skyRegionPreset: "W", minAlt: 10 }, actions: [] }));
  assert.equal(parsedVis.search?.scope, "visibility");
  assert.equal(parsedVis.search?.skyRegionPreset, "W");
  assert.equal(parsedVis.search?.minAlt, 10);

  const sanAct = sanitizeKinAction({ type: "find_visibility_windows", target: "Saturn", days: 999, maxWindows: 50, minAlt: 12, skyRegionPreset: "se", timeWindowStart: "20:00", timeWindowEnd: "23:30" });
  assert.equal(sanAct?.type, "find_visibility_windows");
  assert.equal(sanAct?.scanDays, 365);
  assert.equal(sanAct?.maxWindows, 10);
  assert.equal(sanAct?.skyRegionPreset, "SE");
  assert.equal(sanitizeKinAction({ type: "find_visibility_windows", triggerType: "object_best_vis" }), null);

  let askCall = 0;
  const turnRes = await runKinChatTurn(
    { kinId: "kin_a", kinName: "Nova", userMessage: "When can I see Mercury in the west?", skyContext: { location: spLoc, timeIso: nowMerc.toISOString(), optics: { mode: "naked_eye", bortle: 9 } } },
    {
      fetchFn: mockNoNet,
      askFn: async () => {
        askCall++;
        if (askCall === 1) return JSON.stringify({ reply: "", search: { scope: "visibility", query: "Mercury", days: 30, skyRegionPreset: "W", minAlt: 10 }, actions: [] });
        return JSON.stringify({ reply: "Mercury will be visible in the western evening twilight in early February!", search: null, actions: [] });
      }
    }
  );
  assert.equal(turnRes.passes, 2);
  assert.equal(turnRes.searchUsed?.scope, "visibility");
  assert.ok(turnRes.searchUsed?.count > 0 && turnRes.searchUsed?.plannerQuery?.type === "find_visibility_windows", `Expected plannerQuery on 2-pass searchUsed: ${JSON.stringify(turnRes.searchUsed)}`);
  assert.equal(turnRes.searchUsed?.feasibility?.ok, true);

  const { formatActionLabel } = await import("../screen/kin_companion.js");
  assert.equal(formatActionLabel({ type: "find_visibility_windows", query: "Mercury" }), "Open Visibility Planner: Mercury");
  const promptWithVis = buildStructuredAskPrompt({ kinName: "Nova", userMessage: "When is Mercury up?", searchResults: turnRes.searchUsed, allowSearch: false });
  assert.ok(promptWithVis.length <= 7800 && (promptWithVis.includes("plannerQuery") || promptWithVis.includes("startLocal")));
});

await test("66. Minimized Kin Bubble Desktop Mouse Drag Disables Native Image Drag", async () => {
  const kinCompanionSrc = fs.readFileSync(path.join(ROOT, "screen/kin_companion.js"), "utf8");
  const stylesSrc = fs.readFileSync(path.join(ROOT, "screen/styles.css"), "utf8");

  assert.ok(kinCompanionSrc.includes("img.draggable = false;"), "renderAvatarInto must set img.draggable = false");
  assert.ok(kinCompanionSrc.includes('bubbleNode.addEventListener("dragstart", (ev) => ev.preventDefault());'), "attachBubbleDrag must prevent dragstart");
  assert.ok(kinCompanionSrc.includes('if (ev.pointerType === "mouse") ev.preventDefault();'), "attachBubbleDrag must prevent default on mouse pointerdown");

  assert.match(stylesSrc, /\.kin-bubble\{[^}]*-webkit-user-drag:none[^}]*\}/, ".kin-bubble must set -webkit-user-drag:none");
  assert.ok(stylesSrc.includes(".kin-bubble img{-webkit-user-drag:none}"), ".kin-bubble img must set -webkit-user-drag:none");
  assert.ok(stylesSrc.includes(".kin-bubble>*{pointer-events:none}"), ".kin-bubble>* must set pointer-events:none");

  assert.ok(kinCompanionSrc.includes('mk("span", "kin-bubble-badge", subjectBadgeIcon(subjectKind))'), ".kin-bubble-badge must omit redundant nv-emoji class");
  assert.ok(!kinCompanionSrc.includes("kin-bubble-badge nv-emoji"), ".kin-bubble-badge must not carry nv-emoji (overrides display:flex)");
  assert.match(stylesSrc, /\.kin-bubble-badge\{[^}]*padding:0[^}]*display:flex;align-items:center;justify-content:center[^}]*line-height:1[^}]*\}/, ".kin-bubble-badge must enforce flex centering, padding:0, and line-height:1");
  assert.ok(stylesSrc.includes(".night-vision .kin-bubble-badge,"), ".night-vision .kin-bubble-badge must remain in the Night Vision filter rule");
});

await test("67. Unified Location Resolution, City Comma/Abbreviation Search & In-App Visibility Sync", async () => {
  const zlibMod = await import("node:zlib");
  const citiesTsv = zlibMod.gunzipSync(fs.readFileSync(path.join(DIST_PACK_DIR, "cities.tsv.gz"))).toString("utf8");
  const allCities = parseCitiesTsv(citiesTsv);
  assert.ok(allCities.length > 5000, `Expected full cities catalog, got ${allCities.length}`);

  // 1. Comma-separated queries, state abbreviations, full country names, and neighborhood fallback
  const cityCases = [
    ["São Paulo", "São Paulo"],
    ["Sao Paulo", "São Paulo"],
    ["São Paulo, Brazil", "São Paulo"],
    ["São Paulo, BR", "São Paulo"],
    ["São Paulo, SP, BR", "São Paulo"],
    ["New York", "New York City"],
    ["New York, NY, US", "New York City"],
    ["New York City", "New York City"],
    ["Albany, NY, US", "Albany"],
    ["Mooca", "Mooca"],
    ["Mooca, São Paulo", "Mooca"],
    ["Pinheiros, São Paulo", "Pinheiros"],
    ["SomeFakeDistrict, São Paulo", "São Paulo"]
  ];
  for (const [q, expectedName] of cityCases) {
    const top = searchCitiesWithFuzzy(allCities, q, { limit: 1 }).results[0];
    assert.ok(top && top.n === expectedName, `City query "${q}" expected "${expectedName}", got ${top ? `${top.n}, ${top.s}, ${top.c}` : "null"}`);
  }
  const nyTop = searchCitiesWithFuzzy(allCities, "New York, NY, US", { limit: 1 }).results[0];
  assert.equal(nyTop.s, "New York");
  assert.equal(nyTop.c, "US");

  // 2. Unified resolveLocation() order, shortcuts, presets, coords, object location, and fallback notes
  const { needsCityCatalogForLocation } = await import("../backend/catalog_loader.js");
  assert.equal(needsCityCatalogForLocation({}), false);
  assert.equal(needsCityCatalogForLocation({ location: "default" }), false);
  assert.equal(needsCityCatalogForLocation({ location: "CURRENT" }), false);
  assert.equal(needsCityCatalogForLocation({ lat: 40.71, lon: -74.01 }), false);
  assert.equal(needsCityCatalogForLocation({ location: { name: "NYC", lat: 40.71, lon: -74.01 } }), false);
  assert.equal(needsCityCatalogForLocation({ location: "New York, NY, US" }), true);

  const testSettings = {
    location: { name: "New York City, New York, US", lat: 40.71, lon: -74.01, tz: "America/New_York" },
    defaultLocation: { name: "São Paulo, São Paulo, BR", lat: -23.55, lon: -46.64, tz: "America/Sao_Paulo", bortle: 9, lightSettings: { bortle: 9, lightPollution: true, daylight: true, weather: false } },
    presets: [
      { name: "São Bernardo do Campo, São Paulo, BR", lat: -23.69, lon: -46.56, bortle: 8, tz: "America/Sao_Paulo" },
      { name: "São Paulo, São Paulo, BR", lat: -23.55, lon: -46.64, bortle: 9, tz: "America/Sao_Paulo" },
      { name: "Casa", lat: -23.58533, lon: -46.60055, tz: "America/Sao_Paulo", bortle: 9 }
    ],
    bortle: 7
  };

  assert.equal(resolveLocation({}, testSettings, allCities, { defaultTo: "default" }).name, "São Paulo, São Paulo, BR");
  assert.equal(resolveLocation({}, testSettings, allCities, { defaultTo: "current" }).name, "New York City, New York, US");
  assert.equal(resolveLocation({ location: "default" }, testSettings, allCities).name, "São Paulo, São Paulo, BR");
  const curRes = resolveLocation({ location: "current" }, testSettings, allCities);
  assert.equal(curRes.name, "New York City, New York, US", `"current" must never fuzzy-match Torrent, got ${curRes.name}`);
  assert.equal(resolveLocation({ location: "Casa" }, testSettings, allCities).name, "Casa");
  assert.equal(resolveLocation({ location: "São Paulo" }, testSettings, allCities).name, "São Paulo, São Paulo, BR");
  const nyResolved = resolveLocation({ location: "New York, NY, US" }, testSettings, allCities);
  assert.equal(nyResolved.name, "New York City, New York, United States");
  assert.ok(Math.abs(nyResolved.lat - 40.71) < 1e-9);
  assert.ok(Math.abs(nyResolved.lon - (-74.01)) < 1e-9);
  assert.equal(resolveLocation({ location: { name: "Custom NYC", lat: 40.71, lon: -74.01 } }, testSettings, allCities).name, "Custom NYC");
  assert.equal(resolveLocation({ lat: 35.69, lon: 139.69 }, testSettings, allCities).lat, 35.69);

  // Unresolved location falls back with explicit warning note
  const unresDef = resolveLocation({ location: "Zyxwvutlandia Nowhereville" }, testSettings, allCities, { defaultTo: "default" });
  assert.equal(unresDef.name, "São Paulo, São Paulo, BR");
  assert.ok(unresDef.fallbackNote && unresDef.fallbackNote.includes("Zyxwvutlandia Nowhereville") && unresDef.fallbackNote.includes("São Paulo"));
  const unresCur = resolveLocation({ location: "Zyxwvutlandia Nowhereville" }, testSettings, allCities, { defaultTo: "current" });
  assert.equal(unresCur.name, "New York City, New York, US");
  assert.ok(unresCur.fallbackNote && unresCur.fallbackNote.includes("New York City"));

  // Missing defaultLocation falls back to settings.location
  const noDefSettings = { location: testSettings.location, bortle: 6 };
  assert.equal(resolveLocation({}, noDefSettings, allCities, { defaultTo: "default" }).name, "New York City, New York, US");
  assert.equal(resolveLocation({ location: "default" }, noDefSettings, allCities, { defaultTo: "default" }).name, "New York City, New York, US");

  // 3. Backend actions share defaults, shortcuts, fallback notes, and kin.json schema limit
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "kin.json"), "utf8"));
  for (const act of manifest.actions) {
    assert.ok(JSON.stringify(act.input).length < 2000, `kin.json action ${act.name} input schema exceeds 2,000 chars`);
    if (["sky_report", "lookup_object", "sky_events", "find_visibility_windows", "manage_reminders"].includes(act.name)) {
      assert.match(act.input.properties.location.description, /current/i, `${act.name}.location description should document 'current'`);
    }
  }
  await filesPut("state/settings.json", testSettings);
  await writePackFile("packs/cities.tsv", citiesTsv);
  const mockNoNet = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" });
  const nowRef = new Date("2027-01-25T12:00:00Z");

  const srDef = await handleSkyReport({}, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet });
  assert.ok(srDef.includes("São Paulo, São Paulo, BR"), `sky_report omitted location should use defaultLocation, got: ${srDef.split("\n")[0]}`);
  const srCur = await handleSkyReport({ location: "current" }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet });
  assert.ok(srCur.includes("New York City, New York, US"), `sky_report("current") should use settings.location, got: ${srCur.split("\n")[0]}`);
  const srUnk = await handleSkyReport({ location: "Zyxwvutlandia Nowhereville" }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet });
  assert.ok(srUnk.includes("Location Note:"), "sky_report must surface Location Note on unresolved location");

  const loDef = await handleLookupObject({ query: "Sirius" }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet });
  assert.ok(loDef.includes("São Paulo, São Paulo, BR"));
  const seDef = await handleSkyEvents({ days: 7 }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet });
  assert.ok(seDef.includes("São Paulo, São Paulo, BR"));
  const fwDef = await handleFindVisibilityWindows({ target: "Mercury", scanDays: 20, maxWindows: 2, useLightSettings: false }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet });
  assert.ok(fwDef.includes("São Paulo, São Paulo, BR"));
  const fwUnk = await handleFindVisibilityWindows({ target: "Mercury", location: "Zyxwvutlandia Nowhereville", scanDays: 20, maxWindows: 1, useLightSettings: false }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet });
  assert.ok(fwUnk.includes("Location Note:") && fwUnk.includes("São Paulo, São Paulo, BR"));

  // manage_reminders locMode alignment
  await saveReminders({ version: 1, updatedAtMs: 0, reminders: [] });
  await handleManageReminders({ mode: "create", target: "Sirius", useLightSettings: false }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet }, { kinId: "kin_a", groupId: null });
  await handleManageReminders({ mode: "create", target: "Vega", location: "current", useLightSettings: false }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet }, { kinId: "kin_a", groupId: null });
  await handleManageReminders({ mode: "create", target: "Procyon", location: "Casa", useLightSettings: false }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet }, { kinId: "kin_a", groupId: null });
  await handleManageReminders({ mode: "create", target: "Rigel", location: "New York, NY, US", useLightSettings: false }, { nowDate: nowRef, autoDownload: false, fetchFn: mockNoNet }, { kinId: "kin_a", groupId: null });
  const savedRems = (await loadReminders()).reminders;
  assert.equal(savedRems.find((r) => r.targetQuery === "Sirius")?.locationSpec?.mode, "default");
  assert.equal(savedRems.find((r) => r.targetQuery === "Vega")?.locationSpec?.mode, "current");
  assert.equal(savedRems.find((r) => r.targetQuery === "Procyon")?.locationSpec?.mode, "preset");
  assert.equal(savedRems.find((r) => r.targetQuery === "Rigel")?.locationSpec?.mode, "custom");

  // 4. In-app kin_companion.js: object location, string location, "default"/"current", omitted default, Pass-1 set_location carry
  const sanObjLoc = sanitizeKinAction({ type: "find_visibility_windows", query: "Mercury", location: { name: "New York City, New York, US", lat: 40.71, lon: -74.01 } });
  assert.equal(sanObjLoc?.lat, 40.71);
  assert.equal(sanObjLoc?.lon, -74.01);
  assert.equal(sanObjLoc?.location, "New York City, New York, US");

  const parsedObjLoc = parseKinJsonReply(JSON.stringify({ reply: "", search: { scope: "visibility", query: "Mercury", days: 30, location: { name: "New York City, New York, US", lat: 40.71, lon: -74.01 } }, actions: [] }));
  assert.equal(parsedObjLoc.search?.lat, 40.71);
  assert.equal(parsedObjLoc.search?.lon, -74.01);
  assert.equal(parsedObjLoc.search?.location, "New York City, New York, US");

  const inAppCtx = { location: testSettings.location, timeIso: nowRef.toISOString(), optics: { mode: "naked_eye", bortle: 9 } };
  const visOmit = await executeBackendSearch({ scope: "visibility", query: "Mercury", days: 20, useLightSettings: false, skyContext: inAppCtx, fetchFn: mockNoNet });
  assert.equal(visOmit.location, "New York City, New York, US");
  const visDef = await executeBackendSearch({ scope: "visibility", query: "Mercury", days: 20, location: "default", useLightSettings: false, skyContext: inAppCtx, fetchFn: mockNoNet });
  assert.equal(visDef.location, "São Paulo, São Paulo, BR");
  assert.equal(visDef.plannerQuery?.location, "default");
  const visCasa = await executeBackendSearch({ scope: "visibility", query: "Mercury", days: 20, location: "Casa", useLightSettings: false, skyContext: inAppCtx, fetchFn: mockNoNet });
  assert.equal(visCasa.location, "Casa");
  assert.equal(visCasa.plannerQuery?.location, "Casa");
  const visUnk = await executeBackendSearch({ scope: "visibility", query: "Mercury", days: 20, location: "Zyxwvutlandia Nowhereville", useLightSettings: false, skyContext: inAppCtx, fetchFn: mockNoNet });
  assert.equal(visUnk.location, "New York City, New York, US");
  assert.ok(visUnk.locationNote && visUnk.locationNote.includes("Zyxwvutlandia Nowhereville"));

  // Pass-1 co-emitted set_location carries into scope:"visibility" when search.location is omitted
  let passIdx = 0;
  const carryTurn = await runKinChatTurn(
    { kinId: "kin_a", kinName: "Leo", userMessage: "Check Mercury in São Paulo", skyContext: inAppCtx },
    {
      fetchFn: mockNoNet,
      askFn: async () => {
        passIdx++;
        if (passIdx === 1) {
          return JSON.stringify({
            reply: "",
            search: { scope: "visibility", query: "Mercury", days: 20, useLightSettings: false },
            actions: [{ type: "set_location", query: "São Paulo, Brazil" }]
          });
        }
        return JSON.stringify({ reply: "Checked São Paulo!", search: null, actions: [] });
      }
    }
  );
  assert.equal(carryTurn.passes, 2);
  assert.equal(carryTurn.searchUsed?.location, "São Paulo, São Paulo, BR");
  assert.equal(carryTurn.searchUsed?.plannerQuery?.location, "São Paulo, São Paulo, BR");
  assert.equal(carryTurn.searchUsed?.plannerQuery?.lat, -23.55);

  const promptLoc = buildStructuredAskPrompt({ kinName: "Leo", userMessage: "When is Mercury up?", allowSearch: true });
  assert.ok(promptLoc.includes('"location?":"city|preset|default|current"') && promptLoc.includes('"location":"city|preset|default|current"'));

  // Verify standalone-sensitive anchor count in screen/app.js stays untouched
  const appSrc = fs.readFileSync(path.join(ROOT, "screen/app.js"), "utf8");
  assert.equal((appSrc.match(/\[c\.n, c\.s, c\.c\]/g) || []).length, 3, "screen/app.js must preserve 3 [c.n, c.s, c.c] standalone transform anchors");
});

await test("68. Precessed Equatorial-of-Date Grid, Ecliptic-of-Date Overlay & Year 0000–0099 Date Parsing", async () => {
  const DEG = Math.PI / 180;
  const RAD = 180 / Math.PI;
  const eqToVec3 = (raH, decD) => {
    const ra = raH * 15 * DEG, dec = decD * DEG, cd = Math.cos(dec);
    return [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)];
  };
  const mulMat3Vec = (m, [x, y, z]) => [
    m[0] * x + m[3] * y + m[6] * z,
    m[1] * x + m[4] * y + m[7] * z,
    m[2] * x + m[5] * y + m[8] * z
  ];
  const angDeg = (a, b) => {
    const cx = a[1] * b[2] - a[2] * b[1], cy = a[2] * b[0] - a[0] * b[2], cz = a[0] * b[1] - a[1] * b[0];
    return Math.atan2(Math.hypot(cx, cy, cz), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * RAD;
  };

  // 1. AD 4000 Equatorial-of-Date pole matches true rotational pole (~2.1° from Errai, ~10.5° from Polaris)
  const d4000 = new Date("4000-12-30T16:19:00Z");
  const lat = 35.2, lon = -111.65;
  const lst = astro.lastHours(astro.julianDate(d4000), lon);
  const eqToEnu = buildEqToEnuMatrix(lst, lat, new Float32Array(9), d4000);
  const eqOfDateToEnu = buildEqToEnuMatrix(lst, lat, new Float32Array(9), null);
  const ncpOfDateEnu = mulMat3Vec(eqOfDateToEnu, [0, 0, 1]);
  const expectedPoleEnu = [0, Math.cos(lat * DEG), Math.sin(lat * DEG)];
  assert.ok(angDeg(ncpOfDateEnu, expectedPoleEnu) < 1e-5, "eqOfDateToEnu NCP must equal true local rotational pole");

  const erraiEnu = mulMat3Vec(eqToEnu, eqToVec3(23.656, 77.63));
  const polarisEnu = mulMat3Vec(eqToEnu, eqToVec3(2.53, 89.26));
  const dErrai = angDeg(ncpOfDateEnu, erraiEnu);
  const dPolaris = angDeg(ncpOfDateEnu, polarisEnu);
  assert.ok(dErrai > 1.8 && dErrai < 2.4, `AD 4000 NCP should be ~2.1° from Errai, got ${dErrai.toFixed(3)}°`);
  assert.ok(dPolaris > 10.0 && dPolaris < 11.0, `AD 4000 NCP should be ~10.5° from Polaris, got ${dPolaris.toFixed(3)}°`);
  const ncpJ2000Enu = mulMat3Vec(eqToEnu, [0, 0, 1]);
  assert.ok(angDeg(ncpJ2000Enu, polarisEnu) < 1.0, "J2000 NCP remains glued near Polaris");

  // 2. Headless SkyRenderer.renderFrame() matrix wiring & AD 4000 Ecliptic-of-Date passes through Sun
  const noop = () => {};
  const mockCtx2d = {
    save: noop, restore: noop, scale: noop, clearRect: noop, beginPath: noop, closePath: noop,
    moveTo: noop, lineTo: noop, arc: noop, stroke: noop, fill: noop, fillRect: noop,
    setLineDash: noop, createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }), measureText: (s) => ({ width: String(s).length * 6 }), fillText: noop
  };
  const mockCanvas = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, getContext: (k) => (k === "2d" ? mockCtx2d : null), addEventListener: noop };
  const sun = astro.sunPosition(d4000);
  const moon = astro.moonPosition(d4000);
  const sunHoriz = astro.equatorialToHorizontal(sun.ra, sun.dec, lat, lon, d4000, true, { ofDate: true });
  const moonHoriz = astro.equatorialToHorizontal(moon.ra, moon.dec, lat, lon, d4000, true, { ofDate: true });
  const state = {
    location: { name: "Flagstaff, US", lat, lon },
    camera: { az: 0, alt: 35.2, fov: 70 },
    bortle: 3,
    equipmentMode: "naked_eye",
    toggles: {
      horizon: false, altAzGrid: false, eqGrid: true, ecliptic: true, constellations: false,
      constellationLabels: false, dsos: false, starLabels: false, planets: false, sun: false,
      moon: false, events: false, pinnedMarkers: false, lightPollution: false, daylight: false,
      weather: false, milkyWay: false, nightVision: false
    },
    pinnedObjects: [],
    selectedObject: null
  };
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1, innerWidth: 800, innerHeight: 600 };
  try {
    const renderer = new SkyRenderer(mockCanvas, mockCanvas, state);
    let eqGridMat = null;
    const gcCalls = [];
    renderer._drawEqGrid = (_ctx, mat) => { eqGridMat = mat; };
    renderer._drawGreatCircle = (_ctx, mat, _cam, _scale, fn) => { gcCalls.push({ mat, fn }); };
    renderer.renderFrame(1000, { date: d4000, sun, moon, sunHoriz, moonHoriz, constellations: [], dsos: [], planets: [], mapEvents: [] });

    assert.equal(eqGridMat, renderer._eqOfDateToEnu, "_drawEqGrid must receive eqOfDateToEnu");
    assert.notEqual(eqGridMat, renderer._eqToEnu, "_drawEqGrid must not use J2000 eqToEnu");
    assert.equal(gcCalls.length, 2, "Expected Ecliptic and Galactic great circle draws");
    assert.equal(gcCalls[0].mat, renderer._eqOfDateToEnu, "Ecliptic great circle must use eqOfDateToEnu");
    assert.equal(gcCalls[1].mat, renderer._eqToEnu, "Galactic great circle must remain on J2000 eqToEnu");

    const eclPt = gcCalls[0].fn(sun.eclLon / 360);
    const eclEnu = mulMat3Vec(gcCalls[0].mat, eqToVec3(eclPt.ra, eclPt.dec));
    const sunEnu = mulMat3Vec(renderer._eqToEnu, eqToVec3(sun.raJ2000, sun.decJ2000));
    const sunDistDeg = angDeg(eclEnu, sunEnu);
    assert.ok(sunDistDeg < 0.05, `AD 4000 Ecliptic-of-Date should pass through Sun (<0.05°), got ${sunDistDeg.toFixed(4)}°`);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }

  // 3. Years 0000–0099 date parsing, round-trip & astro.js Date.UTC callers
  const d01 = parseDatetimeInputInTz("0001-01-01T00:00", 0);
  assert.ok(d01 instanceof Date);
  assert.equal(d01.getUTCFullYear(), 1, "0001-01-01T00:00 must not shift to 1901");
  assert.equal(d01.getUTCMonth(), 0);
  assert.equal(d01.getUTCDate(), 1);
  assert.equal(d01.getUTCHours(), 0);
  assert.equal(d01.getUTCMinutes(), 0);
  assert.equal(parseDatetimeInputInTz("0000-01-01T00:00", 0).getUTCFullYear(), 0);
  assert.equal(parseDatetimeInputInTz("0099-12-31T23:59", 0).getUTCFullYear(), 99);
  for (const s of ["0001-01-01T00:00", "0050-06-15T12:30"]) {
    for (const off of [0, -180, 330]) {
      assert.equal(toDatetimeInputInTz(parseDatetimeInputInTz(s, off), off), s, `Round-trip failed for ${s} at offset ${off}`);
    }
  }

  const d0001 = new Date("0001-06-21T12:00:00Z");
  assert.equal(astro.riseTransitSet(6.7525, -16.716, lat, lon, d0001).transit.getUTCFullYear(), 1);
  assert.equal(astro.sunTimes(d0001, lat, lon).sunrise.getUTCFullYear(), 1);
  const ev0001 = astro.upcomingEvents(d0001, 60, lat, lon);
  assert.ok(ev0001.showers.length > 0 && ev0001.showers.every((sh) => sh.date.getUTCFullYear() === 1), "upcomingEvents meteor showers must stay in year 1");
});

if (!process.exitCode) {
  console.log(`\nALL ${passed} TESTS PASSED!`);
}
