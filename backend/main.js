#!/usr/bin/env node
/**
 * @file Single-entrypoint backend dispatcher routing Kin actions, wakes, and cron schedules.
 */
import fs from "node:fs";
import { kinEnd, debugLog } from "./kin_cli.js";
import { writeDebugLog } from "./debug_logger.js";
import { handleSkyReport, handleLookupObject, handleSkyEvents, handleManageReminders, handleObservingLog, handleAppChatHistory } from "./actions.js";
import { runOrchestrator, computeUnifiedNextWakeIso } from "./orchestrator.js";

const KIN_ACTION_HANDLERS = {
  sky_report: handleSkyReport,
  lookup_object: handleLookupObject,
  sky_events: handleSkyEvents,
  manage_reminders: handleManageReminders,
  observing_log: handleObservingLog,
  app_chat_history: handleAppChatHistory
};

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
      if (Object.hasOwn(KIN_ACTION_HANDLERS, ev.action)) {
        const res = await KIN_ACTION_HANDLERS[ev.action](ev.input || {}, {}, ctx);
        await writeDebugLog("kin_actions", ev.action, { kinId: ctx.kinId, input: ev.input || {}, outputPreview: typeof res === "string" ? res.slice(0, 400) : res?.text?.slice(0, 400) });
        await endActionWithWake(res);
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
    await writeDebugLog(["kin_actions", "errors"], "fatal_error", { trigger: ev?.trigger, action: ev?.action, error: err.message });
    await kinEnd(`Stargazer error: ${err.message}`, { failed: true });
  }
}
main();
