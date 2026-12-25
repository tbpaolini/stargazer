#!/usr/bin/env node
/** @file Standalone celestial events updater fetching USNO eclipses/phases and COBS comet data */
/**
 * Standalone CLI to fetch and merge upcoming celestial events (USNO + COBS comets + MPC elements)
 * into a static CORS-friendly JSON file for GH Pages and offline builds.
 */
import fs from "node:fs";
import path from "node:path";
import { fetchDynamicEvents } from "../backend/events_updater.js";

/** Parse Args @param {*} argv @returns {*} */
function parseArgs(argv) {
  const out = { existing: null, out: path.resolve("tmp/events_latest.json") };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--existing" && argv[i + 1]) out.existing = path.resolve(argv[++i]);
    else if (argv[i] === "--out" && argv[i + 1]) out.out = path.resolve(argv[++i]);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
let existing = null;
if (args.existing && fs.existsSync(args.existing)) {
  try {
    existing = JSON.parse(fs.readFileSync(args.existing, "utf8"));
  } catch (err) {
    console.warn(`[events] Could not parse existing ${args.existing}: ${err.message}`);
  }
}

try {
  const fresh = await fetchDynamicEvents({ nowDate: new Date() });
  if (existing && fresh.partialErrors?.length) {
    if (!fresh.sources.includes("USNO Eclipses") && Array.isArray(existing.eclipses)) fresh.eclipses = existing.eclipses;
    if (!fresh.sources.includes("USNO Seasons") && Array.isArray(existing.seasons)) fresh.seasons = existing.seasons;
    if (!fresh.sources.includes("USNO Moon Phases") && Array.isArray(existing.moonPhases)) fresh.moonPhases = existing.moonPhases;
    if (!fresh.sources.includes("COBS Comet Database") && Array.isArray(existing.comets)) fresh.comets = existing.comets;
  }
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(fresh));
  console.log(`[events] Wrote ${args.out}: ${fresh.eclipses.length} eclipses, ${fresh.seasons.length} seasons, ${fresh.moonPhases.length} moon phases, ${fresh.comets.length} comets (sources: ${fresh.sources.join(", ")})`);
  if (fresh.partialErrors?.length) {
    console.warn(`[events] Partial upstream errors: ${fresh.partialErrors.join("; ")}`);
  }
} catch (err) {
  if (existing && Number(existing.version || 0) >= 2) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(existing));
    console.warn(`[events] Refresh failed (${err.message}); preserved existing snapshot at ${args.out}`);
    process.exit(0);
  }
  console.error(`[events] Fatal: ${err.message}`);
  process.exit(1);
}
