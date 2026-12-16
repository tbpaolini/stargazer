#!/usr/bin/env node
/**
 * @file Single-entrypoint backend dispatcher routing Kin actions, wakes, and cron schedules.
 */
import fs from "node:fs";
import { kinEnd, debugLog } from "./kin_cli.js";
import { handleSkyReport, handleLookupObject, handleSkyEvents, handleManageReminders, handleObservingLog, handleAppChatHistory } from "./actions.js";
import { runOrchestrator, computeUnifiedNextWakeIso } from "./orchestrator.js";

/**
 * Read and parse the Kindroid trigger JSON payload from stdin.
 * @returns {object} Parsed trigger event or empty object on parse/empty stdin.
 */
function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, "utf8").trim();
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/**
 * End a Kin-callable action run while preserving the earliest active `--next` wake across jobs, reminders, and chat summaries.
 * @param {string|{text: string, nextIso?: string|null}} result Action handler output.
 * @returns {Promise<void>}
 */
async function endActionWithWake(result) {
  const isObj = result && typeof result === "object";
  const text = isObj ? result.text : result;
  const nextIso = isObj && "nextIso" in result ? result.nextIso : await computeUnifiedNextWakeIso();
  await kinEnd(text, { nextIso });
}

/**
 * Main single-runner entrypoint routing Kindroid `action`, `wake`, and `schedule` triggers.
 * @returns {Promise<void>}
 */
async function main() {
  const ev = readStdinJson();
  debugLog("trigger", ev);
  try {
    if (ev.trigger === "action") {
      const ctx = { kinId: ev.kin || null, groupId: ev.group || null };
      if (ev.action === "sky_report") {
        await endActionWithWake(await handleSkyReport(ev.input || {}, {}, ctx));
        return;
      }
      if (ev.action === "lookup_object") {
        await endActionWithWake(await handleLookupObject(ev.input || {}, {}, ctx));
        return;
      }
      if (ev.action === "sky_events") {
        await endActionWithWake(await handleSkyEvents(ev.input || {}, {}, ctx));
        return;
      }
      if (ev.action === "manage_reminders") {
        await endActionWithWake(await handleManageReminders(ev.input || {}, {}, ctx));
        return;
      }
      if (ev.action === "observing_log") {
        await endActionWithWake(await handleObservingLog(ev.input || {}, {}, ctx));
        return;
      }
      if (ev.action === "app_chat_history") {
        await endActionWithWake(await handleAppChatHistory(ev.input || {}, {}, ctx));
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
    await kinEnd("Stargazer ready.", { nextIso: await computeUnifiedNextWakeIso() });
  } catch (err) {
    debugLog("fatal error", { message: err.message });
    await kinEnd(`Stargazer error: ${err.message}`, { failed: true });
  }
}
main();
