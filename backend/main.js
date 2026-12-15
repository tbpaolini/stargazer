#!/usr/bin/env node
/**
 * @file Single-entrypoint backend dispatcher routing Kin actions, wakes, and cron schedules.
 */
import fs from "node:fs";
import { kinEnd, debugLog } from "./kin_cli.js";
import { handleSkyReport, handleLookupObject, handleSkyEvents, handleManageReminders, handleObservingLog, handleAppChatHistory } from "./actions.js";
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
      const ctx = { kinId: ev.kin || null, groupId: ev.group || null };
      if (ev.action === "sky_report") {
        const result = await handleSkyReport(ev.input || {}, {}, ctx);
        await kinEnd(result);
        return;
      }
      if (ev.action === "lookup_object") {
        const result = await handleLookupObject(ev.input || {}, {}, ctx);
        await kinEnd(result);
        return;
      }
      if (ev.action === "sky_events") {
        const result = await handleSkyEvents(ev.input || {}, {}, ctx);
        await kinEnd(result);
        return;
      }
      if (ev.action === "manage_reminders") {
        const result = await handleManageReminders(ev.input || {}, {}, ctx);
        if (result && typeof result === "object") await kinEnd(result.text, { nextIso: result.nextIso });
        else await kinEnd(result);
        return;
      }
      if (ev.action === "observing_log") {
        const result = await handleObservingLog(ev.input || {}, {}, ctx);
        await kinEnd(result);
        return;
      }
      if (ev.action === "app_chat_history") {
        const result = await handleAppChatHistory(ev.input || {}, {}, ctx);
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
