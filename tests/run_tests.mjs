#!/usr/bin/env node
/**
 * Automated Offline Unit & E2E Test Suite for Stargazer (`dev` branch only).
 * Tests:
 *  1. Pure-JS Astronomy Engine accuracy (JD, GMST, Equatorial<->Horizontal)
 *  2. Sun, Moon, Planets, Rise/Set, B-V, Bortle NELM
 *  3. Core Catalogs, Bundled Manifest Sync, Sensor Removal & < 600,000-char Repo Budget
 *  4. 4-Point .tsv.gz & .tar.gz Bundle Verification (Valid + Tamper/Bomb Rejection)
 *  5. kin files ls `<bytes>\t<path>` Parsing & TaskScheduler Priority Ordering + Aging
 *  6. Orchestrator Bundle Auto-Download, Targeted Single-File Repair & On-Access Verification
 *  7. Global Cities Search (Name, Accents, State/Province, Country, ISO Code, Partial, Empty)
 *  8. Opt-in Weather Client (Mocked Open-Meteo + Cache)
 *  9. E2E Astronomical Positions & Kin Actions Across Multiple Times & Locations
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

// Clean mock state before starting
fs.rmSync(MOCK_LOG, { force: true });
fs.rmSync(MOCK_FILES, { recursive: true, force: true });
process.env.KIN_MOCK = MOCK_LOG;

const astro = await import("../screen/astro.js");
const { PACK_CONFIG } = await import("../screen/pack_config.js");
const { loadAllCatalogs, searchCelestialObjects, searchCitiesList, resolveLocation } = await import("../backend/catalog_loader.js");
const {
  verifyAndUnpackGz,
  verifyAndUnpackTarGz,
  verifyLocalFile,
  sha256Hex,
  writePackFile,
  readPackFile,
  removePackFile,
  validateManifestSchema,
  resolveActivePackSource,
  ensurePackFiles,
  CUSTOM_MANIFEST_PATH
} = await import("../backend/pack_manager.js");
const { runOrchestrator, classifyJobPriority } = await import("../backend/orchestrator.js");
const { TaskScheduler } = await import("../backend/scheduler.js");
const { filesGet, filesGetJson, filesPut, filesLs, filesRm, parseFilesLsLines } = await import("../backend/kin_cli.js");
const { getWeather } = await import("../backend/weather.js");

// Mock fetch serving real local dist_pack/ files for offline E2E download tests
function makeLocalDistFetch(requestedUrls = []) {
  return async (url) => {
    requestedUrls.push(url);
    const filename = url.split("/").pop();
    const localPath = path.join(ROOT, "dist_pack", filename);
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
  assert.ok(Math.abs(g - 18.69737) < 0.002, `Expected GMST ~18.697, got ${g}`);

  const date = new Date("2026-12-08T05:00:00Z");
  const h = astro.equatorialToHorizontal(6.7525, -16.716, 35.2, -111.65, date, false);
  const eq = astro.horizontalToEquatorial(h.alt, h.az, 35.2, -111.65, date);
  assert.ok(Math.abs(eq.ra - 6.7525) < 0.005);
  assert.ok(Math.abs(eq.dec - -16.716) < 0.05);
});

await test("2. Astronomy Engine: Sun, Moon phase, Planets, Rise/Set, B-V, Bortle NELM", () => {
  const equinox = new Date("2026-03-20T14:46:00Z");
  const sunEq = astro.sunPosition(equinox);
  assert.ok(Math.abs(sunEq.dec) < 0.4, `Sun dec at equinox should be ~0°, got ${sunEq.dec}`);

  const moonNew = astro.moonPosition(new Date("2026-12-09T00:52:00Z"));
  assert.ok(moonNew.illumination < 0.06, `Expected near-New Moon illumination, got ${moonNew.illumination}`);
  assert.ok(moonNew.distKm > 350000 && moonNew.distKm < 410000);

  const moonFull = astro.moonPosition(new Date("2026-12-24T01:28:00Z"));
  assert.ok(moonFull.illumination > 0.94, `Expected near-Full Moon illumination, got ${moonFull.illumination}`);

  const planets = astro.planetPositions(new Date("2026-12-08T05:00:00Z"));
  assert.equal(planets.length, 8);
  for (const p of planets) {
    assert.ok(Number.isFinite(p.ra) && Number.isFinite(p.dec) && Number.isFinite(p.mag));
  }

  const sTimes = astro.sunTimes(new Date("2026-06-21T12:00:00Z"), 40.71, -74.01);
  assert.ok(sTimes.sunrise instanceof Date && sTimes.sunset instanceof Date);

  assert.ok(astro.bvToKelvin(0.0) > 9000);
  assert.ok(astro.bvToKelvin(1.5) < 4000);
  assert.equal(astro.bvToRgb(1.5).label, "Orange-Red");

  const dark = astro.effectiveLimitingMag({ bortle: 1, sunAlt: -30, moonAlt: -20, equipmentMode: "amateur" });
  const cityDay = astro.effectiveLimitingMag({ bortle: 9, sunAlt: 30, moonAlt: -20, equipmentMode: "naked_eye" });
  assert.ok(dark.nelm > 10 && cityDay.nelm < -2);
});

await test("3. Core Catalogs, Bundled Manifest Sync, Sensor Removal & < 600k Repo Budget", async () => {
  const cats = await loadAllCatalogs({ includeAmateur: false, includeCities: false, autoDownload: false });
  assert.ok(cats.stars.length >= 4800, `Expected >=4800 naked-eye stars, got ${cats.stars.length}`);
  assert.ok(cats.dsos.length >= 150, `Expected >=150 core DSOs, got ${cats.dsos.length}`);
  assert.equal(cats.constellations.length, 88);
  assert.ok(cats.cities.length >= 30);

  // Verify compass & GPS were completely removed
  assert.equal(fs.existsSync(path.join(ROOT, "screen", "sensors.js")), false, "screen/sensors.js should be deleted");
  const html = fs.readFileSync(path.join(ROOT, "screen", "index.html"), "utf8");
  assert.equal(html.includes("btn-gps"), false, "btn-gps should be removed");
  assert.equal(html.includes("btn-compass"), false, "btn-compass should be removed");
  assert.ok(html.includes("preset-name-input"), "preset-name-input should exist");

  // Verify bundled screen/pack_manifest.json matches dist_pack/pack_manifest.json & screen/pack_config.js
  const screenManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "screen", "pack_manifest.json"), "utf8"));
  const distManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "dist_pack", "pack_manifest.json"), "utf8"));
  assert.deepEqual(screenManifest, distManifest);
  assert.equal(PACK_CONFIG.bundle.gzSha256, screenManifest.bundle.gzSha256);
  for (const key of ["amateur_stars", "amateur_dso", "cities"]) {
    assert.equal(PACK_CONFIG.files[key].rawSha256, screenManifest.files[key].rawSha256);
    assert.equal(PACK_CONFIG.files[key].gzSha256, screenManifest.files[key].gzSha256);
  }

  // Verify total committed text (excluding tests/ and dist_pack/) stays < 600,000 chars
  let totalChars = 0;
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if ([".git", "node_modules", "tmp", "dist_pack", "tests", "scripts", "AGENTS.md", "DESIGN.md"].includes(ent.name)) continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(js|mjs|json|html|css|tsv|md)$/i.test(ent.name)) {
        totalChars += fs.readFileSync(p, "utf8").length;
      }
    }
  }
  walk(ROOT);
  console.log(`      Committed repo text size: ${totalChars.toLocaleString()} / 600,000 chars`);
  assert.ok(totalChars < 600000, `Repo text ${totalChars} exceeds 600,000 char App Library threshold`);
});

await test("4. 4-Point .tsv.gz & .tar.gz Bundle Verification (Valid + Tamper/Bomb Rejection)", () => {
  const sampleTsv = "id\tm\tname\ttype\tra\tdec\tmag\tsize\tcon\nNGC 7000\t\tNorth America Nebula\tEmission Nebula\t20.98\t44.33\t4.0\t120\tCyg\n";
  const rawBuf = Buffer.from(sampleTsv, "utf8");
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  const spec = {
    gzName: "test.tsv.gz",
    gzBytes: gzBuf.byteLength,
    gzSha256: sha256Hex(gzBuf),
    rawBytes: rawBuf.byteLength,
    rawSha256: sha256Hex(rawBuf)
  };

  assert.equal(verifyAndUnpackGz(gzBuf, spec), sampleTsv);
  assert.throws(() => verifyAndUnpackGz(Buffer.concat([gzBuf, Buffer.from([0])]), spec), /Compressed size mismatch/);

  const flippedGz = Buffer.from(gzBuf);
  flippedGz[flippedGz.length - 1] ^= 0xff;
  assert.throws(() => verifyAndUnpackGz(flippedGz, spec), /Compressed SHA-256 mismatch/);

  const hugeRaw = Buffer.from("A".repeat(spec.rawBytes + 2048), "utf8");
  const hugeGz = zlib.gzipSync(hugeRaw);
  assert.throws(() =>
    verifyAndUnpackGz(hugeGz, {
      gzName: "bomb.tsv.gz",
      gzBytes: hugeGz.byteLength,
      gzSha256: sha256Hex(hugeGz),
      rawBytes: spec.rawBytes,
      rawSha256: spec.rawSha256
    })
  );

  assert.throws(() => verifyAndUnpackGz(gzBuf, { ...spec, rawBytes: spec.rawBytes + 1 }), /Uncompressed size mismatch/);
  assert.throws(() => verifyAndUnpackGz(gzBuf, { ...spec, rawSha256: "0".repeat(64) }), /Uncompressed SHA-256 mismatch/);

  // Verify real dist_pack/*.tsv.gz files
  for (const specItem of Object.values(PACK_CONFIG.files)) {
    const p = path.join(ROOT, "dist_pack", specItem.gzName);
    assert.ok(fs.existsSync(p), `Missing ${p}`);
    const unpacked = verifyAndUnpackGz(fs.readFileSync(p), specItem);
    assert.equal(verifyLocalFile(unpacked, specItem), true);
  }

  // Verify real dist_pack/stargazer_pack.tar.gz bundle
  const bundlePath = path.join(ROOT, "dist_pack", PACK_CONFIG.bundle.gzName);
  assert.ok(fs.existsSync(bundlePath), `Missing ${bundlePath}`);
  const bundleBuf = fs.readFileSync(bundlePath);
  const extracted = verifyAndUnpackTarGz(bundleBuf, PACK_CONFIG.bundle, PACK_CONFIG.files);
  assert.ok(extracted.amateur_stars.length > 1000000);
  assert.ok(extracted.amateur_dso.length > 50000);
  assert.ok(extracted.cities.length > 500000);

  // Tampered .tar.gz bundle must be rejected
  const tamperedBundle = Buffer.from(bundleBuf);
  tamperedBundle[tamperedBundle.length - 10] ^= 0xaa;
  assert.throws(() => verifyAndUnpackTarGz(tamperedBundle, PACK_CONFIG.bundle, PACK_CONFIG.files), /Bundle compressed SHA-256 mismatch/);
});

await test("5. kin files ls `<bytes>\\t<path>` Parsing & TaskScheduler Priority System", async () => {
  const realKinLs = [
    "98\tjobs/req_1796672217569_mxdo8zj5_7kaio.json",
    "98\tjobs/req_1796672467332_mxdoec90_y7qyk.json",
    "133\tpresence/orchestrator.json",
    "743\tstate/settings.json"
  ].join("\n");
  const parsed = parseFilesLsLines(realKinLs);
  assert.deepEqual(parsed, [
    "jobs/req_1796672217569_mxdo8zj5_7kaio.json",
    "jobs/req_1796672467332_mxdoec90_y7qyk.json",
    "presence/orchestrator.json",
    "state/settings.json"
  ]);

  // Verify priority classification tiers
  assert.equal(classifyJobPriority("ping").lane, "control");
  assert.ok(classifyJobPriority("refresh_weather").basePriority > classifyJobPriority("download_pack_bundle").basePriority);
  assert.ok(classifyJobPriority("download_pack_files").basePriority > classifyJobPriority("download_pack_bundle").basePriority);

  // Verify TaskScheduler executes higher-priority tasks before lower-priority tasks on shared key
  const order = [];
  const sched = new TaskScheduler({ maxConcurrent: 1 });
  sched.enqueue({
    id: "low_bg",
    lane: "default",
    basePriority: 50,
    keys: ["pack_io"],
    run: async () => { order.push("low_bg"); }
  });
  sched.enqueue({
    id: "high_interactive",
    lane: "default",
    basePriority: 85,
    keys: ["pack_io"],
    run: async () => { order.push("high_interactive"); }
  });
  sched.enqueue({
    id: "ctrl_ping",
    lane: "control",
    basePriority: 100,
    keys: [],
    run: async () => { order.push("ctrl_ping"); }
  });

  sched.step();
  await new Promise((r) => setTimeout(r, 20));
  sched.step();
  await sched.drain(1000);
  // Control + high_interactive launch on first tick; low_bg launches second
  assert.equal(order[order.length - 1], "low_bg");
  assert.ok(order.includes("ctrl_ping") && order.includes("high_interactive"));
});

await test("6. Orchestrator Bundle Auto-Download, Targeted Single-File Repair & On-Access Verification", async () => {
  const urls = [];
  const mockFetch = makeLocalDistFetch(urls);

  // Queue a full bundle download job (simulating first boot)
  const jobId = "boot_bundle_1";
  await filesPut(`jobs/req_${Date.now()}_${jobId}.json`, {
    jobId,
    type: "download_pack_bundle",
    payload: {},
    createdAtMs: Date.now()
  });

  const out = await runOrchestrator(
    { trigger: "action", action: "process_queue" },
    { idleGraceMs: 250, pollIntervalMs: 80, fetchFn: mockFetch, skipKinEnd: true }
  );
  assert.equal(out.ok, true);
  assert.equal(out.processedCount, 1);

  const res = await filesGetJson(`jobs/res_${jobId}.json`);
  assert.equal(res.ok, true, `Expected bundle job ok, got: ${res?.error}`);
  assert.equal(res.data.method, "bundle");
  assert.equal(urls.length, 1, "All-missing boot should download ONLY the single .tar.gz bundle");
  assert.ok(urls[0].endsWith("/stargazer_pack.tar.gz"));

  // Corrupt ONE file (`packs/cities.tsv`) and test targeted repair on access via loadAllCatalogs!
  await filesPut(PACK_CONFIG.files.cities.targetPath, "corrupted_city_data");
  const urls2 = [];
  const cats = await loadAllCatalogs({
    includeAmateur: true,
    includeCities: true,
    autoDownload: true,
    fetchFn: makeLocalDistFetch(urls2)
  });
  assert.equal(urls2.length, 1, "Single corrupt file should trigger downloading ONLY that individual .tsv.gz");
  assert.ok(urls2[0].endsWith("/cities.tsv.gz"));
  assert.equal(cats.citiesPackLoaded, true);
  assert.ok(cats.cities.length > 10000, `Expected >10,000 global cities, got ${cats.cities.length}`);
  assert.ok(cats.stars.length > 80000, `Expected >80,000 stars (core + amateur), got ${cats.stars.length}`);

  // Verify the repaired file in kin files now passes SHA-256 check
  const repairedCities = await filesGet(PACK_CONFIG.files.cities.targetPath);
  assert.equal(verifyLocalFile(repairedCities, PACK_CONFIG.files.cities), true);
});

await test("7. Global Cities Search (Name, Accents, State/Province, Country, ISO Code, Partial, Empty)", async () => {
  const cats = await loadAllCatalogs({ includeAmateur: false, includeCities: true, autoDownload: false });
  assert.ok(cats.cities.length > 10000);

  // Accent normalization: "Sao Paulo" and "São Paulo" both match São Paulo
  const spAscii = searchCitiesList(cats.cities, "Sao Paulo", 5);
  const spAccent = searchCitiesList(cats.cities, "São Paulo", 5);
  assert.equal(spAscii[0].c, "BR");
  assert.equal(spAccent[0].c, "BR");

  // Search by full country name ("Brazil", "Japan")
  const brazil = searchCitiesList(cats.cities, "Brazil", 10);
  assert.ok(brazil.length >= 10 && brazil.every((c) => c.c === "BR"));

  // Search by ISO code ("JP")
  const jp = searchCitiesList(cats.cities, "JP", 10);
  assert.ok(jp.length >= 10 && jp.every((c) => c.c === "JP"));

  // Search by state/province ("California")
  const ca = searchCitiesList(cats.cities, "California", 10);
  assert.ok(ca.length >= 5 && ca.some((c) => c.n.includes("Los Angeles")));

  // Partial typing ("Flagst")
  const partial = searchCitiesList(cats.cities, "Flagst", 5);
  assert.ok(partial.some((c) => c.n.includes("Flagstaff")));

  // Empty-state no-match
  const none = searchCitiesList(cats.cities, "zzzz_nonexistent_city_12345", 5);
  assert.equal(none.length, 0);

  // resolveLocation works with accented / state / country queries
  const resolved = resolveLocation({ location: "São Paulo" }, null, cats.cities);
  assert.ok(Math.abs(resolved.lat - -23.55) < 0.2 && Math.abs(resolved.lon - -46.63) < 0.2);
});

await test("8. Opt-in Weather Client (Mocked Open-Meteo + Cache)", async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    return {
      ok: true,
      json: async () => ({
        current: {
          cloud_cover: 10,
          cloud_cover_low: 5,
          cloud_cover_mid: 5,
          cloud_cover_high: 0,
          visibility: 24000,
          relative_humidity_2m: 42,
          temperature_2m: 14.5,
          precipitation: 0
        }
      })
    };
  };
  const w1 = await getWeather(35.2, -111.65, { fetchFn: mockFetch });
  assert.equal(w1.rating, "Excellent");
  assert.equal(w1.cloudCoverPct, 10);
  assert.equal(calls, 1);

  const w2 = await getWeather(35.2, -111.65, { fetchFn: mockFetch });
  assert.equal(w2.fromCache, true);
  assert.equal(calls, 1);
});

await test("9. E2E Astronomical Positions & Kin Actions Across Multiple Times & Locations", async () => {
  // 9a. Verify Sun is high at local solar noon and well below horizon at local midnight
  const nyNoon = new Date("2026-06-21T17:00:00Z"); // ~1pm EDT in New York
  const nyMidnight = new Date("2026-06-21T04:30:00Z"); // ~12:30am EDT in New York
  const sunNoon = astro.sunPosition(nyNoon);
  const sunMid = astro.sunPosition(nyMidnight);
  const hNoon = astro.equatorialToHorizontal(sunNoon.ra, sunNoon.dec, 40.71, -74.01, nyNoon);
  const hMid = astro.equatorialToHorizontal(sunMid.ra, sunMid.dec, 40.71, -74.01, nyMidnight);
  assert.ok(hNoon.alt > 65, `Expected summer noon Sun > 65° in NY, got ${hNoon.alt.toFixed(1)}°`);
  assert.ok(hMid.alt < -20, `Expected midnight Sun < -20° in NY, got ${hMid.alt.toFixed(1)}°`);

  // 9b. Verify Polaris altitude ≈ observer latitude in North, below horizon in South
  const polarisRa = 2.53;
  const polarisDec = 89.26;
  const tTest = new Date("2026-12-08T05:00:00Z");
  const polNorth = astro.equatorialToHorizontal(polarisRa, polarisDec, 51.51, -0.13, tTest); // London
  const polSouth = astro.equatorialToHorizontal(polarisRa, polarisDec, -33.87, 151.21, tTest); // Sydney
  assert.ok(Math.abs(polNorth.alt - 51.51) < 1.5, `Polaris alt from London should be ~51.5°, got ${polNorth.alt.toFixed(1)}°`);
  assert.ok(polSouth.alt < -30, `Polaris should be below horizon in Sydney, got ${polSouth.alt.toFixed(1)}°`);

  // 9c. Verify Sirius seasonal visibility (visible Dec midnight, below horizon Jun midnight in Flagstaff)
  const siriusRa = 6.7525;
  const siriusDec = -16.716;
  const siriusDecNight = astro.equatorialToHorizontal(siriusRa, siriusDec, 35.2, -111.65, new Date("2026-12-20T07:00:00Z"));
  const siriusJunNight = astro.equatorialToHorizontal(siriusRa, siriusDec, 35.2, -111.65, new Date("2026-06-20T07:00:00Z"));
  assert.ok(siriusDecNight.alt > 25, `Sirius should be well above horizon on Dec night, got ${siriusDecNight.alt.toFixed(1)}°`);
  assert.ok(siriusJunNight.alt < -25, `Sirius should be below horizon on Jun night, got ${siriusJunNight.alt.toFixed(1)}°`);

  // 9d. E2E Kin Actions via backend/main.js
  function runMain(payload) {
    const res = spawnSync(process.execPath, [path.join(ROOT, "backend", "main.js")], {
      cwd: ROOT,
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: { ...process.env, KIN_MOCK: MOCK_LOG }
    });
    assert.equal(res.status, 0, `backend/main.js failed: ${res.stderr}`);
    return res.stdout.trim();
  }

  // Sky report from São Paulo at night
  const r1 = runMain({
    trigger: "action",
    action: "sky_report",
    input: { location: "São Paulo", datetime: "2026-12-08T03:00:00Z" }
  });
  assert.ok(r1.includes("SKY REPORT") && r1.includes("São Paulo"));
  assert.ok(r1.length < 4000);

  // Lookup Betelgeuse + highlight
  const r2 = runMain({
    trigger: "action",
    action: "lookup_object",
    input: { query: "Betelgeuse", datetime: "2026-12-08T05:00:00Z", location: "Flagstaff", highlight: true }
  });
  assert.ok(r2.includes("Betelgeuse") && (r2.includes("Source:") || r2.includes("Credit:")));
  assert.ok(r2.includes("Screen Highlight: Pinned"));
  const hl = await filesGetJson("state/kin_highlight.json");
  assert.equal(hl.name, "Betelgeuse");

  // Sky events in December (Geminids) and August (Perseids)
  const r3Dec = runMain({
    trigger: "action",
    action: "sky_events",
    input: { days: 45, datetime: "2026-12-01T00:00:00Z", location: "Flagstaff" }
  });
  assert.ok(r3Dec.includes("UPCOMING SKY EVENTS") && r3Dec.includes("Geminids"));

  const r3Aug = runMain({
    trigger: "action",
    action: "sky_events",
    input: { days: 30, datetime: "2026-08-01T00:00:00Z", location: "London" }
  });
  assert.ok(r3Aug.includes("UPCOMING SKY EVENTS") && r3Aug.includes("Perseids"));
});

await test("10. No-Redownload Cache Hit, Custom Base URL Remote Manifest & Path Traversal Rejection", async () => {
  // 10a. All 3 pack files are already installed & valid from Test 6; running download_pack_bundle / ensure_pack MUST hit cache with 0 network calls!
  const zeroUrls = [];
  const jobId = "cache_hit_check";
  await filesPut(`jobs/req_${Date.now()}_${jobId}.json`, {
    jobId,
    type: "download_pack_bundle",
    payload: {},
    createdAtMs: Date.now()
  });
  const orchOut = await runOrchestrator(
    { trigger: "action", action: "process_queue" },
    { idleGraceMs: 200, pollIntervalMs: 60, fetchFn: makeLocalDistFetch(zeroUrls), skipKinEnd: true }
  );
  assert.equal(orchOut.processedCount, 1);
  assert.equal(zeroUrls.length, 0, "Expected 0 network calls when cached files match local manifest");
  const cacheRes = await filesGetJson(`jobs/res_${jobId}.json`);
  assert.equal(cacheRes.ok, true);
  assert.equal(cacheRes.data.method, "cached");
  assert.equal(cacheRes.data.manifestSource, "local");

  // 10b. Default config uses local manifest and never fetches remote pack_manifest.json
  const defaultSrc = await resolveActivePackSource({
    settings: { packSource: { useCustomBaseUrl: false, customBaseUrl: "https://example.com/ignored" } },
    fetchFn: async () => { throw new Error("Should not fetch remote manifest in default mode"); }
  });
  assert.equal(defaultSrc.mode, "local");
  assert.equal(defaultSrc.manifest.files.cities.rawSha256, PACK_CONFIG.files.cities.rawSha256);

  // 10c. Custom base URL fetches remote pack_manifest.json, caches it, validates against it, and rejects path traversal
  assert.throws(
    () =>
      validateManifestSchema({
        version: "1.0.0",
        files: {
          evil: {
            name: "evil.tsv",
            gzName: "evil.tsv.gz",
            targetPath: "../escape.tsv",
            gzBytes: 10,
            gzSha256: "a".repeat(64),
            rawBytes: 10,
            rawSha256: "b".repeat(64)
          }
        }
      }),
    /Unsafe or invalid targetPath/
  );

  const customUrl = "https://raw.githubusercontent.com/custom-user/custom-pack/v2";
  const customCities = "name\tascii\tadmin1\tcountry\tcc\tlat\tlon\tbortle\tpop\nCustom Observatory\tCustom Observatory\tTestState\tTestland\tTL\t10.00\t20.00\t1\t500\n";
  const customBuf = Buffer.from(customCities, "utf8");
  const customGz = zlib.gzipSync(customBuf, { level: 9 });
  const remoteManifest = {
    version: "9.9.9-custom",
    files: {
      cities: {
        name: "cities.tsv",
        gzName: "cities.tsv.gz",
        targetPath: "packs/cities.tsv",
        gzBytes: customGz.byteLength,
        gzSha256: sha256Hex(customGz),
        rawBytes: customBuf.byteLength,
        rawSha256: sha256Hex(customBuf)
      }
    }
  };

  const customFetched = [];
  const customFetch = async (url) => {
    customFetched.push(url);
    if (url === `${customUrl}/pack_manifest.json`) {
      return { ok: true, status: 200, json: async () => remoteManifest };
    }
    if (url === `${customUrl}/cities.tsv.gz`) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => customGz.buffer.slice(customGz.byteOffset, customGz.byteOffset + customGz.byteLength)
      };
    }
    return { ok: false, status: 404 };
  };

  const customRes = await ensurePackFiles({
    useCustomBaseUrl: true,
    baseUrl: customUrl,
    refreshRemoteManifest: true,
    fetchFn: customFetch
  });
  assert.equal(customRes.manifestSource, "remote");
  assert.equal(customRes.version, "9.9.9-custom");
  assert.ok(customFetched.includes(`${customUrl}/pack_manifest.json`));
  assert.ok(customFetched.includes(`${customUrl}/cities.tsv.gz`));
  const cachedManifest = await filesGetJson(CUSTOM_MANIFEST_PATH);
  assert.equal(cachedManifest.baseUrl, customUrl);

  // Clean up test state: switch back to local manifest and restore canonical cities.tsv
  await filesPut("state/settings.json", {
    packSource: { useCustomBaseUrl: false, customBaseUrl: customUrl }
  });
  const restored = await ensurePackFiles({
    useCustomBaseUrl: false,
    fetchFn: makeLocalDistFetch([])
  });
  assert.equal(restored.manifestSource, "local");
  assert.equal(restored.downloaded.includes("cities"), true);
});

await test("11. Large-File Chunk Splitting & Reassembly (>5 MB Limit Guard)", async () => {
  const sampleLines = [];
  for (let i = 0; i < 40; i++) {
    sampleLines.push(`row_${i}\tvalue_${i}\tstar_${i}\tαβγ_${i}\n`);
  }
  const bigText = sampleLines.join("");
  const targetPath = "packs/chunk_test.tsv";

  // Force splitting with maxChunkBytes = 400
  const writeInfo = await writePackFile(targetPath, bigText, { maxChunkBytes: 400 });
  assert.equal(writeInfo.chunked, true);
  assert.ok(writeInfo.parts.length >= 3, `Expected >=3 chunks, got ${writeInfo.parts.length}`);
  assert.equal(writeInfo.totalBytes, Buffer.byteLength(bigText, "utf8"));

  for (const p of writeInfo.parts) {
    const partBody = await filesGet(p);
    assert.ok(typeof partBody === "string" && Buffer.byteLength(partBody, "utf8") <= 400);
  }

  const reassembled = await readPackFile(targetPath);
  assert.equal(reassembled, bigText);
  assert.equal(sha256Hex(reassembled), sha256Hex(bigText));

  // Verify cleanup removes all parts and metadata
  await removePackFile(targetPath);
  assert.equal(await filesGetJson(`${targetPath}.chunks.json`), null);
  for (const p of writeInfo.parts) {
    assert.equal(await filesGet(p), null);
  }
});

if (!process.exitCode) {
  console.log(`\nALL ${passed} TESTS PASSED!`);
}
