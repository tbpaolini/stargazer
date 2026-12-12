/**
 * Single-runner orchestrator loop for Stargazer.
 * Implements the file-based mailbox (jobs/req_* -> jobs/res_*),
 * presence/orchestrator.json heartbeat, priority task lanes, daily cron
 * housekeeping (events refresh + pack repair + pending jobs recovery),
 * graceful drain, and late-request re-check.
 */

import { filesGetJson, filesPut, filesLs, filesRm, kinEnd, debugLog } from "./kin_cli.js";
import { TaskScheduler } from "./scheduler.js";
import {
  sha256Hex,
  verifyLocalFile,
  verifyAndUnpackGz,
  verifyAndUnpackTarGz,
  ensurePackFiles,
  removeAllPackFiles
} from "./pack_manager.js";
import { ensureFreshEvents } from "./events_updater.js";
import { getWeather, getWeatherForDate, lookupTimezoneForCoords } from "./weather.js";
import { listAttachedKinsWithGroups, runKinChatTurn } from "./kin_companion.js";
import { processDueReminders, loadReminders, getEarliestNextWakeIso } from "./reminders.js";

export { sha256Hex, verifyLocalFile, verifyAndUnpackGz, verifyAndUnpackTarGz };

const PRESENCE_PATH = "presence/orchestrator.json";

async function writeProgress(jobId, stage, detail = "") {
  await filesPut(`jobs/prog_${jobId}.json`, {
    jobId,
    stage,
    detail,
    updatedAtMs: Date.now()
  });
}

export function classifyJobPriority(reqType) {
  if (reqType === "ping" || reqType === "remove_amateur_pack") {
    return { lane: "control", basePriority: 100, agingRate: 0, keys: [] };
  }
  if (reqType === "kin_chat_ask" || reqType === "kin_list_kins" || reqType === "kin_reminders_sync") {
    return { lane: "default", basePriority: 95, agingRate: 5, keys: ["kin_io"] };
  }
  if (reqType === "refresh_weather" || reqType === "fetch_historical_weather" || reqType === "lookup_timezone") {
    return { lane: "default", basePriority: 85, agingRate: 3, keys: ["weather_io"] };
  }
  if (reqType === "refresh_events") {
    return { lane: "default", basePriority: 80, agingRate: 3, keys: ["events_io"] };
  }
  if (reqType === "download_pack_files") {
    return { lane: "default", basePriority: 75, agingRate: 3, keys: ["pack_io"] };
  }
  // Full bundle / boot download / ensure_pack
  return { lane: "default", basePriority: 50, agingRate: 2, keys: ["pack_io"] };
}

async function processJobRequest(reqPath, preloadedReq = null, deps = {}) {
  const req = preloadedReq || (await filesGetJson(reqPath));
  if (!req) {
    await filesRm(reqPath);
    return;
  }
  const jobId = req.jobId || reqPath.replace(/^jobs\/req_\d+_/, "").replace(/\.json$/, "");
  const onProgress = (stage, detail) => writeProgress(jobId, stage, detail);
  const fetchFn = deps.fetchFn || fetch;

  let resultPayload;
  try {
    let data;
    if (
      req.type === "download_pack_bundle" ||
      req.type === "download_pack_files" ||
      req.type === "download_amateur_pack" ||
      req.type === "ensure_pack"
    ) {
      const keys = Array.isArray(req.payload?.keys) && req.payload.keys.length > 0 ? req.payload.keys : undefined;
      const forceRedownload = Boolean(req.payload?.forceRedownload);
      const res = await ensurePackFiles({
        keys,
        useCustomBaseUrl: req.payload?.useCustomBaseUrl ?? null,
        baseUrl: req.payload?.baseUrl || null,
        fetchFn,
        onProgress,
        forceRedownload,
        refreshRemoteManifest: Boolean(req.payload?.refreshRemoteManifest)
      });
      const { texts, ...meta } = res;
      data = meta;
    } else if (req.type === "remove_amateur_pack") {
      data = await removeAllPackFiles();
    } else if (req.type === "refresh_events") {
      await onProgress("downloading", "Updating dynamic celestial events (USNO & COBS)...");
      data = await ensureFreshEvents({
        maxAgeDays: req.payload?.maxAgeDays,
        force: req.payload?.force !== false,
        fetchFn
      });
    } else if (req.type === "refresh_weather") {
      const { lat, lon } = req.payload || {};
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("Missing lat/lon for weather refresh");
      data = await getWeather(lat, lon, { forceRefresh: true, fetchFn });
    } else if (req.type === "fetch_historical_weather") {
      const { lat, lon, targetIso } = req.payload || {};
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !targetIso) throw new Error("Missing params for historical weather");
      data = await getWeatherForDate(lat, lon, new Date(targetIso), { fetchFn });
    } else if (req.type === "lookup_timezone") {
      const { lat, lon } = req.payload || {};
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("Missing lat/lon for timezone lookup");
      data = { timezone: await lookupTimezoneForCoords(lat, lon, { fetchFn }) };
    } else if (req.type === "kin_list_kins") {
      data = await listAttachedKinsWithGroups();
    } else if (req.type === "kin_chat_ask") {
      data = await runKinChatTurn(req.payload || {});
    } else if (req.type === "kin_reminders_sync") {
      data = await processDueReminders({ nowMs: Date.now(), fetchFn, forceRecompute: true });
    } else if (req.type === "ping") {
      data = { pong: true, ts: Date.now() };
    } else {
      throw new Error(`Unknown job type: ${req.type}`);
    }
    resultPayload = { jobId, ok: true, data, finishedAtMs: Date.now() };
  } catch (err) {
    debugLog("job_error", { jobId, type: req.type, error: err.message });
    resultPayload = { jobId, ok: false, error: err.message, finishedAtMs: Date.now() };
  }

  await filesPut(`jobs/res_${jobId}.json`, resultPayload);
  await filesRm(reqPath);
  await filesRm(`jobs/prog_${jobId}.json`);
}

function parseReqPaths(allFiles) {
  return allFiles.filter((p) => /^jobs\/req_.*\.json$/.test(p)).sort();
}

export async function runCronHousekeeping({ fetchFn = fetch } = {}) {
  const settings = (await filesGetJson("state/settings.json")) || {};
  const report = { events: "skipped", pack: "skipped" };

  try {
    const ev = await ensureFreshEvents({
      maxAgeDays: settings.eventsMaxAgeDays ?? 7,
      force: false,
      fetchFn
    });
    report.events = ev.fromCache ? "fresh" : "updated";
  } catch (err) {
    report.events = `error: ${err.message}`;
    debugLog("cron_events_err", { error: err.message });
  }

  try {
    const pk = await ensurePackFiles({ settings, fetchFn });
    report.pack = pk.downloaded?.length ? `repaired:${pk.downloaded.join(",")}` : "verified";
  } catch (err) {
    report.pack = `error: ${err.message}`;
    debugLog("cron_pack_err", { error: err.message });
  }

  return report;
}

export async function runOrchestrator(
  triggerEvent = { trigger: "action", action: "process_queue" },
  {
    sliceBudgetMs = 220000,
    idleGraceMs = 4500,
    pollIntervalMs = 1000,
    drainTimeoutMs = 30000,
    fetchFn = fetch,
    skipKinEnd = false
  } = {}
) {
  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const startedAtMs = Date.now();
  const scheduler = new TaskScheduler({ maxConcurrent: 2 });
  const dispatchedReqs = new Set();

  let sigRequested = false;
  const onSig = () => {
    sigRequested = true;
    scheduler.shuttingDown = true;
  };
  process.on("SIGTERM", onSig);
  process.on("SIGINT", onSig);

  async function publishPresence(status) {
    await filesPut(PRESENCE_PATH, {
      run_id: runId,
      trigger: triggerEvent.trigger || "action",
      status,
      started_at_ms: startedAtMs,
      updated_at_ms: Date.now()
    });
  }

  async function scanAndEnqueue() {
    const jobFiles = await filesLs("jobs");
    const reqs = parseReqPaths(jobFiles);
    for (const reqPath of reqs) {
      if (dispatchedReqs.has(reqPath)) continue;
      dispatchedReqs.add(reqPath);
      const req = await filesGetJson(reqPath);
      const prio = classifyJobPriority(req?.type || "");
      scheduler.enqueue({
        id: reqPath,
        lane: prio.lane,
        basePriority: prio.basePriority,
        agingRate: prio.agingRate,
        keys: prio.keys,
        run: () => processJobRequest(reqPath, req, { fetchFn })
      });
    }
    return reqs.length;
  }

  let processedCount = 0;
  let cronReport = null;
  let reminderReport = null;
  try {
    await publishPresence("running");

    if (triggerEvent.trigger === "schedule") {
      cronReport = await runCronHousekeeping({ fetchFn });
      reminderReport = await processDueReminders({ nowMs: Date.now(), fetchFn, forceRecompute: true });
    } else if (triggerEvent.trigger === "wake") {
      reminderReport = await processDueReminders({ nowMs: Date.now(), fetchFn, forceRecompute: false });
    }

    let lastActiveMs = Date.now();

    while (!sigRequested && Date.now() - startedAtMs < sliceBudgetMs) {
      const pendingCount = await scanAndEnqueue();
      const launched = scheduler.step();
      if (launched > 0) processedCount += launched;

      if (pendingCount > 0 || scheduler.hasPendingOrActive()) {
        lastActiveMs = Date.now();
      } else if (Date.now() - lastActiveMs >= idleGraceMs) {
        break;
      }

      await publishPresence("running");
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }

    await publishPresence("draining");
    await scheduler.drain(drainTimeoutMs);

    // Late-request re-check after draining
    const lateFiles = await filesLs("jobs");
    const lateReqs = parseReqPaths(lateFiles).filter((p) => !dispatchedReqs.has(p));
    for (const reqPath of lateReqs) {
      await processJobRequest(reqPath, null, { fetchFn });
      processedCount++;
    }

    const remaining = parseReqPaths(await filesLs("jobs"));
    const remNext = getEarliestNextWakeIso((await loadReminders()).reminders, Date.now());
    const jobNext = remaining.length > 0 ? new Date(Date.now() + 60000).toISOString() : null;
    const nextIso = jobNext && remNext ? (Date.parse(jobNext) <= Date.parse(remNext) ? jobNext : remNext) : (jobNext || remNext);

    await publishPresence("exited");
    const cronTxt = cronReport ? ` Housekeeping: events=${cronReport.events}, pack=${cronReport.pack}.` : "";
    const remTxt = reminderReport && (reminderReport.fired || reminderReport.deferred) ? ` Reminders: sent=${reminderReport.fired}, deferred=${reminderReport.deferred}.` : "";
    const summary = `Queue processed (${processedCount} job${processedCount === 1 ? "" : "s"}).${cronTxt}${remTxt}`;
    debugLog("orchestrator exit", { processedCount, remaining: remaining.length, nextIso, cronReport, reminderReport });

    if (!skipKinEnd) {
      await kinEnd(summary, { nextIso });
    }
    return { ok: true, processedCount, remaining: remaining.length, nextIso, cronReport, reminderReport };
  } finally {
    process.off("SIGTERM", onSig);
    process.off("SIGINT", onSig);
  }
}
