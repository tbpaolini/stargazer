#!/usr/bin/env node
/**
 * Automated Offline Test Suite for Stargazer (`dev` branch only).
 * Tests:
 *  1. Pure-JS Astronomy Engine accuracy (JD, GMST, Sun/Moon/Planets, B-V, Bortle NELM, rise/set)
 *  2. Catalog integrity & < 600,000-char Kindroid App Library repo size budget
 *  3. 4-point .gz Amateur Pack verification (valid + 5 tamper/bomb failure modes)
 *  4. End-to-end Kin actions (sky_report, lookup_object + highlight, sky_events) via KIN_MOCK
 *  5. Single-runner orchestrator & mailbox lifecycle via KIN_MOCK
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
const { loadAllCatalogs, searchCelestialObjects } = await import("../backend/catalog_loader.js");
const { verifyAndUnpackGz, sha256Hex, runOrchestrator } = await import("../backend/orchestrator.js");
const { filesGetJson, filesPut, filesLs } = await import("../backend/kin_cli.js");
const { getWeather } = await import("../backend/weather.js");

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
  // J2000.0 GMST ~ 18.69737 hours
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

  const moon = astro.moonPosition(new Date("2026-12-09T00:52:00Z")); // Near New Moon Dec 2026
  assert.ok(moon.illumination < 0.06, `Expected near-New Moon illumination, got ${moon.illumination}`);
  assert.ok(moon.distKm > 350000 && moon.distKm < 410000);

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

await test("3. Core Catalogs & < 600,000-char App Library Repo Budget", async () => {
  const cats = await loadAllCatalogs({ includeAmateur: false });
  assert.ok(cats.stars.length >= 4800, `Expected >=4800 naked-eye stars, got ${cats.stars.length}`);
  assert.ok(cats.dsos.length >= 150, `Expected >=150 core DSOs, got ${cats.dsos.length}`);
  assert.equal(cats.constellations.length, 88);
  assert.ok(cats.cities.length >= 100);

  const sirius = searchCelestialObjects("Sirius", cats, new Date(), 1);
  assert.equal(sirius[0].name, "Sirius");
  const m31 = searchCelestialObjects("M31", cats, new Date(), 1);
  assert.equal(m31[0].messier, "M31");

  // Verify total committed text (excluding tests/ and dist_pack/) stays < 600,000 chars
  let totalChars = 0;
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if ([".git", "node_modules", "tmp", "dist_pack", "tests"].includes(ent.name)) continue;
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

await test("4. 4-Point .gz Amateur Pack Integrity Verification (Valid + Tamper/Bomb Rejection)", () => {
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

  // Valid pack succeeds
  assert.equal(verifyAndUnpackGz(gzBuf, spec), sampleTsv);

  // Point 1: wrong compressed byte size
  assert.throws(() => verifyAndUnpackGz(Buffer.concat([gzBuf, Buffer.from([0])]), spec), /Compressed size mismatch/);

  // Point 2: wrong compressed SHA-256 (same size, flipped 1 byte)
  const flippedGz = Buffer.from(gzBuf);
  flippedGz[flippedGz.length - 1] ^= 0xff;
  assert.throws(() => verifyAndUnpackGz(flippedGz, spec), /Compressed SHA-256 mismatch/);

  // Point 3: gzip bomb / oversized output rejected by bounded gunzip
  const hugeRaw = Buffer.from("A".repeat(spec.rawBytes + 2048), "utf8");
  const hugeGz = zlib.gzipSync(hugeRaw);
  const bombSpec = {
    gzName: "bomb.tsv.gz",
    gzBytes: hugeGz.byteLength,
    gzSha256: sha256Hex(hugeGz),
    rawBytes: spec.rawBytes,
    rawSha256: spec.rawSha256
  };
  assert.throws(() => verifyAndUnpackGz(hugeGz, bombSpec));

  // Point 4a/4b: wrong rawBytes or rawSha256
  assert.throws(
    () => verifyAndUnpackGz(gzBuf, { ...spec, rawBytes: spec.rawBytes + 1 }),
    /Uncompressed size mismatch/
  );
  assert.throws(
    () => verifyAndUnpackGz(gzBuf, { ...spec, rawSha256: "0".repeat(64) }),
    /Uncompressed SHA-256 mismatch/
  );

  // Also verify real generated dist_pack/ files match screen/pack_config.js 4-point hashes!
  for (const specItem of Object.values(PACK_CONFIG.files)) {
    const p = path.join(ROOT, "dist_pack", specItem.gzName);
    assert.ok(fs.existsSync(p), `Missing ${p}`);
    const realGz = fs.readFileSync(p);
    const unpacked = verifyAndUnpackGz(realGz, specItem);
    assert.ok(unpacked.length > 1000);
  }
});

await test("5. Opt-in Weather Client (Mocked Open-Meteo + Cache)", async () => {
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

  // Second call hits 20-min kin files cache
  const w2 = await getWeather(35.2, -111.65, { fetchFn: mockFetch });
  assert.equal(w2.fromCache, true);
  assert.equal(calls, 1);
});

await test("6. End-to-End Kin Actions (sky_report, lookup_object + highlight, sky_events) via backend/main.js", async () => {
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

  const r1 = runMain({
    trigger: "action",
    action: "sky_report",
    input: { location: "Flagstaff", datetime: "2026-12-08T05:00:00Z" }
  });
  assert.ok(r1.includes("SKY REPORT") && r1.includes("Flagstaff"));
  assert.ok(r1.length < 4000);

  const r2 = runMain({
    trigger: "action",
    action: "lookup_object",
    input: { query: "Betelgeuse", datetime: "2026-12-08T05:00:00Z", highlight: true }
  });
  assert.ok(r2.includes("Betelgeuse") && r2.includes("Source:") || r2.includes("Credit:"));
  assert.ok(r2.includes("Screen Highlight: Pinned"));

  const hl = await filesGetJson("state/kin_highlight.json");
  assert.equal(hl.name, "Betelgeuse");

  const r3 = runMain({
    trigger: "action",
    action: "sky_events",
    input: { days: 45, datetime: "2026-12-01T00:00:00Z", location: "Flagstaff" }
  });
  assert.ok(r3.includes("UPCOMING SKY EVENTS") && r3.includes("Geminids"));
});

await test("7. Single-Runner Orchestrator & Mailbox Lifecycle (KIN_MOCK)", async () => {
  const jobId = "testjob1";
  await filesPut(`jobs/req_${Date.now()}_${jobId}.json`, {
    jobId,
    type: "ping",
    createdAtMs: Date.now()
  });

  const out = await runOrchestrator(
    { trigger: "action", action: "process_queue" },
    { idleGraceMs: 250, pollIntervalMs: 100 }
  );

  assert.equal(out.ok, true);
  assert.equal(out.processedCount, 1);
  assert.equal(out.remaining, 0);
  assert.equal(out.nextIso, null);

  const res = await filesGetJson(`jobs/res_${jobId}.json`);
  assert.equal(res.ok, true);
  assert.equal(res.data.pong, true);

  const presence = await filesGetJson("presence/orchestrator.json");
  assert.equal(presence.status, "exited");

  const remainingReqs = (await filesLs("jobs")).filter((p) => p.startsWith("jobs/req_"));
  assert.equal(remainingReqs.length, 0);
});

if (!process.exitCode) {
  console.log(`\nALL ${passed} TESTS PASSED!`);
}
