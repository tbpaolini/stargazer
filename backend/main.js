#!/usr/bin/env node
/**
 * Kindroid entry point for Stargazer (`node backend/main.js`).
 * Dispatches Kin actions directly for fast read-only replies, and routes
 * `process_queue`, `wake`, and `schedule` into the single-runner orchestrator.
 */

import fs from "node:fs";
import { kinEnd, debugLog } from "./kin_cli.js";
import { handleSkyReport, handleLookupObject, handleSkyEvents } from "./actions.js";
import { runOrchestrator } from "./orchestrator.js";

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, "utf8").trim();
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function main() {
  const ev = readStdinJson();
  debugLog("trigger", ev);

  try {
    if (ev.trigger === "action") {
      if (ev.action === "sky_report") {
        const result = await handleSkyReport(ev.input || {});
        await kinEnd(result);
        return;
      }
      if (ev.action === "lookup_object") {
        const result = await handleLookupObject(ev.input || {});
        await kinEnd(result);
        return;
      }
      if (ev.action === "sky_events") {
        const result = await handleSkyEvents(ev.input || {});
        await kinEnd(result);
        return;
      }
      if (ev.action === "process_queue") {
        await runOrchestrator(ev);
        return;
      }
      await kinEnd(`Unknown action: ${ev.action}`, { failed: true });
      return;
    }

    if (ev.trigger === "wake" || ev.trigger === "schedule") {
      await runOrchestrator(ev);
      return;
    }

    await kinEnd("Stargazer ready.");
  } catch (err) {
    debugLog("fatal error", { message: err.message });
    await kinEnd(`Stargazer error: ${err.message}`, { failed: true });
  }
}

main();
