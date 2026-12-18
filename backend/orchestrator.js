/**
 * @file Single-runner orchestrator loop for Screen mailbox jobs, dynamic `--next` wakes, and daily cron housekeeping.
 */
import { filesGetJson, filesGetJsonSafe, filesPut, filesLs, filesRm, kinEnd, debugLog } from "./kin_cli.js";
import { writeDebugLog, saveDebugConfig, deleteDebugLogs } from "./debug_logger.js";
import { resetRunCounters, updateAiGuardLimits, resetAiGuard } from "./ai_guard.js";
import { TaskScheduler } from "./scheduler.js";
import { ensurePackFiles, removeAllPackFiles } from "./pack_manager.js";
import { ensureFreshEvents } from "./events_updater.js";
import { getWeather, getWeatherForDate, lookupTimezoneForCoords } from "./weather.js";
import { listAttachedKinsWithGroups, runKinChatTurn } from "./kin_companion.js";
import { processDueReminders, loadReminders, getEarliestNextWakeIso } from "./reminders.js";
import { loadChatIndex, loadKinSettings, deleteChatsBackend, pruneChatStorage } from "./chat_store.js";
import { summarizeChatIncremental, sweepIdleChatsForSummary, getEarliestSummaryWakeIso } from "./chat_summarizer.js";

const PRESENCE_PATH = "presence/orchestrator.json";
const SAFE_JOB_ID_RX = /^[a-zA-Z0-9_-]{1,64}$/;
const STALE_JOB_AGE_MS = 30 * 60 * 1000;
const ERROR_WAKE_FLOOR_MS = 15 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* Job Identification, Priority Classification, & Dispatch                    */
/* -------------------------------------------------------------------------- */

function sanitizeJobId(rawId, reqPath) {
 if (typeof rawId === "string" && SAFE_JOB_ID_RX.test(rawId)) return rawId;
 const stem = String(reqPath || "").replace(/^jobs\/req_\d+_/, "").replace(/\.json$/, "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
 return stem && SAFE_JOB_ID_RX.test(stem) ? stem : `job_${Date.now()}`;
}

async function writeProgress(jobId, stage, detail = "") {
 try {
  await filesPut(`jobs/prog_${jobId}.json`, { jobId, stage, detail, updatedAtMs: Date.now() });
 } catch (err) {
  debugLog("progress_write_err", { jobId, error: err?.message });
 }
}

/**
 * Classify a Screen mailbox job request into a TaskScheduler lane, priority, and lock key set.
 * @param {string} reqType Mailbox request type string.
 * @param {object|null} [payload] Optional job payload for per-entity key sharding.
 * @returns {{lane: string, basePriority: number, agingRate: number, keys: string[]}} Scheduling descriptor.
 */
export function classifyJobPriority(reqType, payload = null) {
 if (reqType === "ping") {
  return { lane: "control", basePriority: 100, agingRate: 0, keys: [] };
 }
 if (
  reqType === "debug_set_config" ||
  reqType === "debug_update_ai_limits" ||
  reqType === "debug_reset_ai_guard" ||
  reqType === "debug_delete_logs" ||
  reqType === "debug_log_client"
 ) {
  return { lane: "control", basePriority: 92, agingRate: 0, keys: ["debug_io"] };
 }
 if (reqType === "kin_chat_ask" || reqType === "kin_list_kins" || reqType === "kin_reminders_sync") {
  return { lane: "default", basePriority: 95, agingRate: 5, keys: ["kin_io"] };
 }
 if (reqType === "kin_delete_chats") {
  return { lane: "default", basePriority: 90, agingRate: 5, keys: ["kin_io", "kin_chat_meta"] };
 }
 if (reqType === "remove_amateur_pack") {
  return { lane: "default", basePriority: 90, agingRate: 2, keys: ["pack_io"] };
 }
 if (reqType === "refresh_weather" || reqType === "fetch_historical_weather" || reqType === "lookup_timezone") {
  return { lane: "default", basePriority: 85, agingRate: 3, keys: ["weather_io"] };
 }
 if (reqType === "refresh_events") {
  return { lane: "default", basePriority: 80, agingRate: 3, keys: ["events_io"] };
 }
 if (
  reqType === "download_pack_files" ||
  reqType === "download_pack_bundle" ||
  reqType === "download_amateur_pack" ||
  reqType === "ensure_pack"
 ) {
  return { lane: "default", basePriority: 75, agingRate: 3, keys: ["pack_io"] };
 }
 if (reqType === "kin_summarize_chat") {
  const sumKey = payload?.kinId ? `kin_sum_${payload.kinId}` : "kin_sum";
  return { lane: "default", basePriority: 70, agingRate: 3, keys: [sumKey, "kin_chat_meta"] };
 }
 return { lane: "default", basePriority: 50, agingRate: 2, keys: ["pack_io"] };
}

async function processJobRequest(reqPath, preloadedReq = null, deps = {}) {
 const req = preloadedReq || (await filesGetJson(reqPath));
 if (!req) {
  try { await filesRm(reqPath); } catch {}
  return;
 }
 const jobId = sanitizeJobId(req.jobId, reqPath);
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
   const res = await ensurePackFiles({
    keys,
    useCustomBaseUrl: req.payload?.useCustomBaseUrl ?? null,
    baseUrl: req.payload?.baseUrl || null,
    fetchFn,
    onProgress,
    forceRedownload: Boolean(req.payload?.forceRedownload),
    refreshRemoteManifest: Boolean(req.payload?.refreshRemoteManifest)
   });
   const { texts, ...meta } = res;
   data = meta;
  } else if (req.type === "remove_amateur_pack") {
   data = await removeAllPackFiles();
  } else if (req.type === "refresh_events") {
   await onProgress("downloading", "Updating dynamic celestial events (USNO & COBS)...");
   data = await ensureFreshEvents({ maxAgeDays: req.payload?.maxAgeDays, force: req.payload?.force !== false, fetchFn });
  } else if (req.type === "refresh_weather") {
   const { lat, lon } = req.payload || {};
   if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("Missing lat/lon for weather refresh");
   data = await getWeather(lat, lon, { forceRefresh: true, fetchFn });
  } else if (req.type === "fetch_historical_weather") {
   const { lat, lon, targetIso } = req.payload || {};
   const targetMs = targetIso ? Date.parse(targetIso) : NaN;
   if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(targetMs)) throw new Error("Missing or invalid params for historical weather");
   data = await getWeatherForDate(lat, lon, new Date(targetMs), { fetchFn });
  } else if (req.type === "lookup_timezone") {
   const { lat, lon } = req.payload || {};
   if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("Missing lat/lon for timezone lookup");
   data = { timezone: await lookupTimezoneForCoords(lat, lon, { fetchFn }) };
  } else if (req.type === "kin_list_kins") {
   data = await listAttachedKinsWithGroups();
  } else if (req.type === "kin_chat_ask") {
   data = await runKinChatTurn(req.payload || {}, { fetchFn });
  } else if (req.type === "kin_reminders_sync") {
   data = await processDueReminders({ nowMs: Date.now(), fetchFn, forceRecompute: true });
  } else if (req.type === "kin_summarize_chat") {
   const { kinId, chatId, kinName, force } = req.payload || {};
   data = await summarizeChatIncremental({ kinId, chatId, kinName, force: Boolean(force), fetchFn });
  } else if (req.type === "kin_delete_chats") {
   data = await deleteChatsBackend(req.payload?.chatKeys || [], { retractOnlyKeys: req.payload?.retractOnlyKeys || [] });
  } else if (req.type === "debug_set_config") {
   data = await saveDebugConfig(req.payload?.config || req.payload || {});
  } else if (req.type === "debug_update_ai_limits") {
   data = await updateAiGuardLimits(req.payload?.limits || req.payload || {});
  } else if (req.type === "debug_reset_ai_guard") {
   data = await resetAiGuard({
    resetBreaker: req.payload?.resetBreaker !== false,
    resetCounters: Boolean(req.payload?.resetCounters)
   });
  } else if (req.type === "debug_delete_logs") {
   data = await deleteDebugLogs({
    ids: req.payload?.ids || req.payload?.paths || [],
    all: Boolean(req.payload?.all || req.payload?.deleteAll)
   });
  } else if (req.type === "debug_log_client") {
   const p = req.payload || {};
   await writeDebugLog(p.categories || p.category || "kin_avatar", String(p.event || "client_event").slice(0, 80), p.data || {});
   data = { logged: true };
  } else if (req.type === "ping") {
   data = { pong: true, ts: Date.now() };
  } else {
   throw new Error(`Unknown job type: ${req.type}`);
  }
  resultPayload = { jobId, ok: true, data, finishedAtMs: Date.now() };
 } catch (err) {
  debugLog("job_error", { jobId, type: req.type, error: err.message });
  resultPayload = {
   jobId,
   ok: false,
   error: err.userMessage || err.message,
   errorKind: err.errorKind || err.reason || null,
   statusCode: err.statusCode ?? null,
   finishedAtMs: Date.now()
  };
 }
 if (req.type !== "debug_log_client") {
  await writeDebugLog(resultPayload.ok ? "mailbox" : ["mailbox", "errors"], "job_done", {
   jobId, type: req.type, ok: resultPayload.ok, error: resultPayload.error || null
  });
 }
 try { await filesPut(`jobs/res_${jobId}.json`, resultPayload); } catch (err) { debugLog("res_write_err", { jobId, error: err?.message }); }
 try {
  const removed = await filesRm(reqPath);
  if (!removed) await writeDebugLog(["mailbox", "errors"], "req_rm_failed", { reqPath, jobId });
 } catch {}
 try { await filesRm(`jobs/prog_${jobId}.json`); } catch {}
}

function parseReqPaths(allFiles) {
 return allFiles.filter((p) => /^jobs\/req_.*\.json$/.test(p)).sort();
}

function parseAnsweredJobIds(allFiles) {
 const ids = new Set();
 for (const p of allFiles || []) {
  const m = p.match(/^jobs\/res_([a-zA-Z0-9_-]{1,64})\.json$/);
  if (m) ids.add(m[1]);
 }
 return ids;
}

function filterUnansweredReqs(allFiles, dispatchedReqs = null) {
 const answeredIds = parseAnsweredJobIds(allFiles);
 return parseReqPaths(allFiles).filter((p) => {
  if (dispatchedReqs && dispatchedReqs.has(p)) return false;
  const stemId = sanitizeJobId(null, p);
  return !answeredIds.has(stemId);
 });
}

/**
 * Prune stale `jobs/res_*` and `jobs/prog_*` mailbox files oldest-first.
 * Parses embedded base-36 timestamps directly from standard job filenames to avoid unnecessary reads,
 * and skips files on transient read errors rather than deleting potentially active jobs.
 * @param {number} [nowMs] Reference epoch milliseconds.
 * @param {number} [maxSweep] Maximum stale candidates processed per sweep.
 * @returns {Promise<number>} Number of pruned files.
 */
export async function pruneStaleJobFiles(nowMs = Date.now(), maxSweep = 100) {
 let pruned = 0;
 try {
  const all = await filesLs("jobs");
  const candidates = all
   .filter((p) => /^jobs\/(?:res|prog)_.*\.json$/.test(p))
   .map((p) => {
    const m = p.match(/^jobs\/(?:res|prog)_([0-9a-z]+)_[0-9a-z0-9_-]+\.json$/i);
    const parsedTs = m ? parseInt(m[1], 36) : NaN;
    const validTs = Number.isFinite(parsedTs) && parsedTs > 1577836800000 && parsedTs < 4102444800000 ? parsedTs : null;
    return { p, ts: validTs };
   })
   .sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))
   .slice(0, maxSweep);

  for (const item of candidates) {
   if (item.ts !== null) {
    if (nowMs - item.ts > STALE_JOB_AGE_MS) {
     if (await filesRm(item.p)) pruned++;
    }
    continue;
   }
   const rd = await filesGetJsonSafe(item.p);
   if (!rd.ok && !rd.parseError) continue; // Skip on transient CLI/timeout read error
   const doc = rd.data;
   const ts = doc?.finishedAtMs || doc?.updatedAtMs || 0;
   if (rd.parseError || rd.missing || !doc || (Number.isFinite(ts) && nowMs - ts > STALE_JOB_AGE_MS)) {
    if (await filesRm(item.p)) pruned++;
   }
  }
 } catch (err) {
  debugLog("prune_jobs_err", { error: err?.message });
 }
 return pruned;
}

/* -------------------------------------------------------------------------- */
/* Daily Cron Housekeeping & Main Orchestrator Loop                           */
/* -------------------------------------------------------------------------- */

/**
 * Run daily cron housekeeping: events refresh, pack integrity repair, idle chat summarization, and chat retention pruning.
 * @param {object} [opts] Dependency options.
 * @param {Function} [opts.fetchFn] Custom fetch implementation.
 * @returns {Promise<{events: string, pack: string, summaries: string, chatRetention: string}>} Housekeeping status report.
 */
export async function runCronHousekeeping({ fetchFn = fetch } = {}) {
 const settings = (await filesGetJson("state/settings.json")) || {};
 const report = { events: "skipped", pack: "skipped", summaries: "skipped", chatRetention: "skipped" };
 try {
  const ev = await ensureFreshEvents({ maxAgeDays: settings.eventsMaxAgeDays ?? 7, force: false, fetchFn });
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
 try {
  const sm = await sweepIdleChatsForSummary({ nowMs: Date.now(), fetchFn });
  report.summaries = sm.processed ? `summarized:${sm.processed}` : "clean";
 } catch (err) {
  report.summaries = `error: ${err.message}`;
  debugLog("cron_summary_err", { error: err.message });
 }
 try {
  const pr = await pruneChatStorage({ nowMs: Date.now() });
  report.chatRetention = pr.deletedChats || pr.trimmedMainChats
   ? `del:${pr.deletedChats},trim:${pr.trimmedMainChats}`
   : "ok";
 } catch (err) {
  report.chatRetention = `error: ${err.message}`;
  debugLog("cron_retention_err", { error: err.message });
 }
 return report;
}

/**
 * Pick the earliest non-null ISO timestamp across pending job/reminder/summary wake targets.
 * @param {Array<string|null|undefined>} candidates Candidate ISO strings.
 * @returns {string|null} Earliest valid ISO string or null.
 */
export function pickEarliestWakeIso(candidates) {
 let bestIso = null, bestMs = Infinity;
 for (const iso of candidates || []) {
  if (!iso) continue;
  const ms = Date.parse(iso);
  if (Number.isFinite(ms) && ms < bestMs) {
   bestMs = ms;
   bestIso = new Date(ms).toISOString();
  }
 }
 return bestIso;
}

/**
 * Compute the unified earliest `kin end --next` wake timestamp across pending mailbox jobs,
 * scheduled reminders, and idle unsummarized chats so no exit path clobbers an earlier wake.
 * @param {number} [nowMs] Reference epoch milliseconds.
 * @returns {Promise<string|null>} Earliest ISO wake timestamp or null if no wake is needed.
 */
export async function computeUnifiedNextWakeIso(nowMs = Date.now()) {
 let jobNext = null, remNext = null, sumNext = null;
 try {
  const pendingReqs = filterUnansweredReqs(await filesLs("jobs"));
  if (pendingReqs.length > 0) jobNext = new Date(nowMs + 60000).toISOString();
 } catch (err) {
  debugLog("job_next_err", { error: err?.message });
 }
 try {
  remNext = getEarliestNextWakeIso((await loadReminders()).reminders, nowMs);
 } catch (err) {
  debugLog("rem_next_err", { error: err?.message });
 }
 try {
  sumNext = getEarliestSummaryWakeIso(await loadChatIndex(), await loadKinSettings(), nowMs);
 } catch (err) {
  debugLog("sum_next_err", { error: err?.message });
 }
 return pickEarliestWakeIso([jobNext, remNext, sumNext]);
}

/**
 * Execute the single-runner orchestrator loop for `process_queue`, `wake`, and `schedule` triggers.
 * @param {object} [triggerEvent] Incoming trigger JSON from Kindroid stdin.
 * @param {object} [opts] Timing and test dependency overrides.
 * @returns {Promise<{ok: boolean, processedCount: number, remaining: number, nextIso: string|null, cronReport: object|null, reminderReport: object|null}>} Run outcome summary.
 */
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
 resetRunCounters();
 const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
 const startedAtMs = Date.now();
 const isBgTrigger = triggerEvent.trigger === "wake" || triggerEvent.trigger === "schedule";
 const scheduler = new TaskScheduler({ maxConcurrent: 2 });
 const dispatchedReqs = new Set();
 let sigRequested = false;
 const onSig = () => { sigRequested = true; scheduler.shuttingDown = true; };
 process.on("SIGTERM", onSig);
 process.on("SIGINT", onSig);

 let lastPresenceWriteMs = 0;
 async function publishPresence(status, force = false) {
  const now = Date.now();
  if (!force && status === "running" && now - lastPresenceWriteMs < 8000) return;
  lastPresenceWriteMs = now;
  try {
   await filesPut(PRESENCE_PATH, {
    run_id: runId,
    trigger: triggerEvent.trigger || "action",
    status,
    started_at_ms: startedAtMs,
    updated_at_ms: now
   });
  } catch (err) {
   debugLog("presence_write_err", { status, error: err?.message });
  }
 }

 async function scanAndEnqueue() {
  const jobFiles = await filesLs("jobs");
  const reqs = parseReqPaths(jobFiles);
  let newlyEnqueued = 0;
  for (const reqPath of reqs) {
   if (dispatchedReqs.has(reqPath)) continue;
   dispatchedReqs.add(reqPath);
   newlyEnqueued++;
   const req = await filesGetJson(reqPath);
   const prio = classifyJobPriority(req?.type || "", req?.payload || null);
   scheduler.enqueue({
    id: reqPath,
    lane: prio.lane,
    basePriority: prio.basePriority,
    agingRate: prio.agingRate,
    keys: prio.keys,
    run: () => processJobRequest(reqPath, req, { fetchFn })
   });
  }
  return newlyEnqueued;
 }

 let processedCount = 0;
 let cronReport = null;
 let reminderReport = null;
 let summaryReport = null;
 let bgUnhandledErr = false;
 let presenceExited = false;
 try {
  await publishPresence("running", true);
  if (triggerEvent.trigger === "schedule") {
   cronReport = await runCronHousekeeping({ fetchFn });
   try {
    reminderReport = await processDueReminders({ nowMs: Date.now(), fetchFn, forceRecompute: true });
   } catch (err) {
    bgUnhandledErr = true;
    debugLog("cron_reminders_err", { error: err?.message });
    await writeDebugLog(["wake_scheduler", "reminders", "errors"], "cron_reminders_err", { error: err?.message });
   }
   await pruneStaleJobFiles(Date.now(), 100);
  } else if (triggerEvent.trigger === "wake") {
   try {
    reminderReport = await processDueReminders({ nowMs: Date.now(), fetchFn, forceRecompute: false });
   } catch (err) {
    bgUnhandledErr = true;
    debugLog("wake_reminders_err", { error: err?.message });
    await writeDebugLog(["wake_scheduler", "reminders", "errors"], "wake_reminders_err", { error: err?.message });
   }
   try {
    summaryReport = await sweepIdleChatsForSummary({ nowMs: Date.now(), fetchFn });
   } catch (err) {
    bgUnhandledErr = true;
    debugLog("wake_summary_err", { error: err?.message });
    await writeDebugLog(["wake_scheduler", "chat_summary", "errors"], "wake_summary_err", { error: err?.message });
   }
  }

  let lastActiveMs = Date.now();
  let firstScan = true;
  while (!sigRequested && Date.now() - startedAtMs < sliceBudgetMs) {
   const newlyEnqueued = await scanAndEnqueue();
   const launched = scheduler.step();
   if (launched > 0) processedCount += launched;
   if (newlyEnqueued > 0 || scheduler.hasPendingOrActive()) {
    lastActiveMs = Date.now();
    firstScan = false;
   } else if (isBgTrigger && firstScan) {
    break;
   } else if (Date.now() - lastActiveMs >= idleGraceMs) {
    break;
   }
   firstScan = false;
   await publishPresence("running");
   await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  await publishPresence("draining", true);
  await scheduler.drain(drainTimeoutMs);

  // Late-request re-check after draining (skip on idle bg runs, SIGTERM, or tight budget)
  if (!sigRequested && (!isBgTrigger || processedCount > 0) && Date.now() - startedAtMs < sliceBudgetMs - 15000) {
   const lateFiles = await filesLs("jobs");
   const lateReqs = filterUnansweredReqs(lateFiles, dispatchedReqs);
   for (const reqPath of lateReqs) {
    if (sigRequested || Date.now() - startedAtMs >= sliceBudgetMs) break;
    dispatchedReqs.add(reqPath);
    await processJobRequest(reqPath, null, { fetchFn });
    processedCount++;
   }
  }

  const exitJobFiles = await filesLs("jobs");
  const remaining = filterUnansweredReqs(exitJobFiles, dispatchedReqs);
  if (remaining.length === 0 && triggerEvent.trigger !== "schedule") {
   await pruneStaleJobFiles(Date.now(), 25);
  }
  const exitNowMs = Date.now();
  let remNext = null, sumNext = null;
  try { remNext = getEarliestNextWakeIso((await loadReminders()).reminders, exitNowMs); } catch (err) { debugLog("rem_next_err", { error: err?.message }); }
  try { sumNext = getEarliestSummaryWakeIso(await loadChatIndex(), await loadKinSettings(), exitNowMs); } catch (err) { debugLog("sum_next_err", { error: err?.message }); }
  const jobNext = remaining.length > 0 ? new Date(exitNowMs + 60000).toISOString() : null;
  let nextIso = pickEarliestWakeIso([jobNext, remNext, sumNext]);
  if (isBgTrigger && bgUnhandledErr && remaining.length === 0 && nextIso) {
   const parsedNext = Date.parse(nextIso);
   if (Number.isFinite(parsedNext) && parsedNext < exitNowMs + ERROR_WAKE_FLOOR_MS) {
    nextIso = new Date(exitNowMs + ERROR_WAKE_FLOOR_MS).toISOString();
   }
  }

  await publishPresence("exited", true);
  presenceExited = true;
  const cronTxt = cronReport ? ` Housekeeping: events=${cronReport.events}, pack=${cronReport.pack}.` : "";
  const remTxt = reminderReport && (reminderReport.fired || reminderReport.deferred) ? ` Reminders: sent=${reminderReport.fired}, deferred=${reminderReport.deferred}.` : "";
  const summary = `Queue processed (${processedCount} job${processedCount === 1 ? "" : "s"}).${cronTxt}${remTxt}`;
  debugLog("orchestrator exit", { processedCount, remaining: remaining.length, nextIso, cronReport, reminderReport, summaryReport });
  await writeDebugLog("wake_scheduler", "orchestrator_exit", {
   trigger: triggerEvent.trigger || "action", processedCount, remaining: remaining.length, nextIso, cronReport, reminderReport, summaryReport
  });
  if (!skipKinEnd) {
   await kinEnd(summary, { nextIso });
  }
  return { ok: true, processedCount, remaining: remaining.length, nextIso, cronReport, reminderReport };
 } finally {
  if (!presenceExited) await publishPresence("exited", true);
  process.off("SIGTERM", onSig);
  process.off("SIGINT", onSig);
 }
}
