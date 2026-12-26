/** @file Single-runner orchestrator loop for Screen mailbox jobs, dynamic `--next` wakes and daily cron housekeeping */
import { filesGetJson, filesGetJsonSafe, filesPut, filesLs, filesRm, kinEnd, debugLog } from "./kin_cli.js";
import { writeDebugLog, saveDebugConfig, deleteDebugLogs } from "./debug_logger.js";
import { resetRunCounters, updateAiGuardLimits, resetAiGuard } from "./ai_guard.js";
import { TaskScheduler } from "./scheduler.js";
import { ensurePackFiles, removeAllPackFiles, ensureLanguagePacks, removeLanguagePacks } from "./pack_manager.js";
import { ensureFreshEvents } from "./events_updater.js";
import { fetchAndCacheWeather, getWeather, getWeatherForDate, lookupTimezoneForCoords } from "./weather.js";
import { listAttachedKinsWithGroups, runKinChatTurn } from "./kin_companion.js";
import { processDueReminders, loadReminders, getEarliestNextWakeIso } from "./reminders.js";
import { loadChatIndex, loadKinSettings, deleteChatsBackend, pruneChatStorage } from "./chat_store.js";
import { summarizeChatIncremental, sweepIdleChatsForSummary, getEarliestSummaryWakeIso } from "./chat_summarizer.js";
const PRESENCE_PATH = "presence/orchestrator.json";
const SAFE_JOB_ID_RX = /^[a-zA-Z0-9_-]{1,64}$/;
const STALE_JOB_AGE_MS = 30 * 60 * 1000;
const ERROR_WAKE_FLOOR_MS = 15 * 60 * 1000;
/* Job Identification, Priority Classification, & Dispatch */
function sanitizeJobId(rawId, reqPath) {
 if (typeof rawId === "string" && SAFE_JOB_ID_RX.test(rawId)) return rawId;
 const stem = String(reqPath || "").replace(/^jobs\/req_\d+_/, "").replace(/\.json$/, "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
 return stem && SAFE_JOB_ID_RX.test(stem) ? stem : `job_${Date.now()}`;
}
/** Write Progress @param {*} jobId @param {*} stage @param {*} detail @returns {Promise<*>} */
async function writeProgress(jobId, stage, detail = "") {
 try {
 await filesPut(`jobs/prog_${jobId}.json`, { jobId, stage, detail, updatedAtMs: Date.now() });
 } catch (err) {
 debugLog("progress_write_err", { jobId, error: err?.message });
 }
}
const DEBUG_REQ_TYPES = new Set(["debug_set_config", "debug_update_ai_limits", "debug_reset_ai_guard", "debug_delete_logs", "debug_log_client"]);
const PACK_REQ_TYPES = new Set(["download_pack_files", "download_pack_bundle", "download_amateur_pack", "ensure_pack"]);
const LANG_REQ_TYPES = new Set(["download_language", "download_all_languages", "remove_language"]);
const PRIO_TABLE = {
	ping: { lane: "control", basePriority: 100, agingRate: 0, keys: [] },
	kin_chat_ask: { lane: "default", basePriority: 95, agingRate: 5, keys: ["kin_io"] },
	kin_list_kins: { lane: "default", basePriority: 95, agingRate: 5, keys: ["kin_io"] },
	kin_reminders_sync: { lane: "default", basePriority: 95, agingRate: 5, keys: ["kin_io"] },
	kin_delete_chats: { lane: "default", basePriority: 90, agingRate: 5, keys: ["kin_io", "kin_chat_meta"] },
	remove_amateur_pack: { lane: "default", basePriority: 90, agingRate: 2, keys: ["pack_io"] },
	refresh_weather: { lane: "default", basePriority: 85, agingRate: 3, keys: ["weather_io"] },
	fetch_historical_weather: { lane: "default", basePriority: 85, agingRate: 3, keys: ["weather_io"] },
	lookup_timezone: { lane: "default", basePriority: 85, agingRate: 3, keys: ["weather_io"] },
	refresh_events: { lane: "default", basePriority: 80, agingRate: 3, keys: ["events_io"] }
};
/** Classify mailbox job into lane, priority, and lock keys @param {str} reqType Type @param {obj|null} [payload] Args @returns {obj} */
export function classifyJobPriority(reqType, payload = null) {
	if (PRIO_TABLE[reqType]) return PRIO_TABLE[reqType];
	if (DEBUG_REQ_TYPES.has(reqType)) return { lane: "control", basePriority: 92, agingRate: 0, keys: ["debug_io"] };
	if (LANG_REQ_TYPES.has(reqType)) return { lane: "default", basePriority: 88, agingRate: 3, keys: ["lang_io"] };
	if (PACK_REQ_TYPES.has(reqType)) return { lane: "default", basePriority: 75, agingRate: 3, keys: ["pack_io"] };
	if (reqType === "kin_summarize_chat") return { lane: "default", basePriority: 70, agingRate: 3, keys: [payload?.kinId ? `kin_sum_${payload.kinId}` : "kin_sum", "kin_chat_meta"] };
	return { lane: "default", basePriority: 50, agingRate: 2, keys: ["pack_io"] };
}
/** Process Job Request @param {*} reqPath @param {*} preloadedReq @param {*} deps @returns {Promise<*>} */
async function processJobRequest(reqPath, preloadedReq = null, deps = {}) {
	const req = preloadedReq || (await filesGetJson(reqPath));
	if (!req) { try { await filesRm(reqPath); } catch {} return; }
	if (Number.isFinite(req.createdAtMs) && Date.now() - req.createdAtMs > STALE_JOB_AGE_MS) {
	 debugLog("stale_req_dropped", { reqPath, ageMs: Date.now() - req.createdAtMs });
	 try { await filesRm(reqPath); } catch {}
	 return;
	}
	const jobId = sanitizeJobId(req.jobId, reqPath), onProgress = (stage, detail) => writeProgress(jobId, stage, detail), fetchFn = deps.fetchFn || fetch, p = req.payload || {};
	let resultPayload;
	try {
		let data;
		if (PACK_REQ_TYPES.has(req.type)) {
			const keys = Array.isArray(p.keys) && p.keys.length > 0 ? p.keys : undefined;
			const { texts, ...meta } = await ensurePackFiles({ keys, useCustomBaseUrl: p.useCustomBaseUrl ?? null, baseUrl: p.baseUrl || null, fetchFn, onProgress, forceRedownload: Boolean(p.forceRedownload), refreshRemoteManifest: Boolean(p.refreshRemoteManifest) });
			data = meta;
		} else if (req.type === "remove_amateur_pack") data = await removeAllPackFiles();
		else if (req.type === "download_language") data = await ensureLanguagePacks({ codes: p.code ? [String(p.code)] : (Array.isArray(p.codes) ? p.codes : []), useCustomBaseUrl: p.useCustomBaseUrl ?? null, baseUrl: p.baseUrl || null, fetchFn, onProgress, forceRedownload: Boolean(p.forceRedownload) });
		else if (req.type === "download_all_languages") data = await ensureLanguagePacks({ codes: null, useCustomBaseUrl: p.useCustomBaseUrl ?? null, baseUrl: p.baseUrl || null, fetchFn, onProgress, forceRedownload: Boolean(p.forceRedownload) });
		else if (req.type === "remove_language") data = await removeLanguagePacks(p.codes || (p.code ? [String(p.code)] : null));
		else if (req.type === "refresh_events") {
			await onProgress("downloading", "Updating dynamic celestial events (USNO & COBS)...");
			data = await ensureFreshEvents({ maxAgeDays: p.maxAgeDays, force: p.force !== false, fetchFn });
		} else if (req.type === "refresh_weather") {
			if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) throw new Error("Missing lat/lon for weather refresh");
			if (p.plannerOnly) {
				const w = await fetchAndCacheWeather(p.lat, p.lon, { forceRefresh: false, skipCacheWrite: true, fetchFn });
				data = { lat: w.lat, lon: w.lon, timezone: w.timezone ?? null, utcOffsetSeconds: w.utcOffsetSeconds ?? null, cloudCoverPct: w.cloudCoverPct ?? 0, hourly: w.hourly ? { time: w.hourly.time, cloud_cover: w.hourly.cloud_cover } : null, fetchedAtMs: w.fetchedAtMs || Date.now() };
			} else data = await getWeather(p.lat, p.lon, { forceRefresh: true, fetchFn });
		} else if (req.type === "fetch_historical_weather") {
			const targetMs = p.targetIso ? Date.parse(p.targetIso) : NaN;
			if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || !Number.isFinite(targetMs)) throw new Error("Missing or invalid params for historical weather");
			data = await getWeatherForDate(p.lat, p.lon, new Date(targetMs), { fetchFn });
		} else if (req.type === "lookup_timezone") {
			if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) throw new Error("Missing lat/lon for timezone lookup");
			data = { timezone: await lookupTimezoneForCoords(p.lat, p.lon, { fetchFn }) };
		} else if (req.type === "kin_list_kins") data = await listAttachedKinsWithGroups();
		else if (req.type === "kin_chat_ask") data = await runKinChatTurn(p, { fetchFn });
		else if (req.type === "kin_reminders_sync") data = await processDueReminders({ nowMs: Date.now(), fetchFn, forceRecompute: true });
		else if (req.type === "kin_summarize_chat") data = await summarizeChatIncremental({ kinId: p.kinId, chatId: p.chatId, kinName: p.kinName, force: Boolean(p.force), fetchFn });
		else if (req.type === "kin_delete_chats") data = await deleteChatsBackend(p.chatKeys || [], { retractOnlyKeys: p.retractOnlyKeys || [] });
		else if (req.type === "debug_set_config") data = await saveDebugConfig(p.config || p);
		else if (req.type === "debug_update_ai_limits") data = await updateAiGuardLimits(p.limits || p);
		else if (req.type === "debug_reset_ai_guard") data = await resetAiGuard({ resetBreaker: p.resetBreaker !== false, resetCounters: Boolean(p.resetCounters) });
		else if (req.type === "debug_delete_logs") data = await deleteDebugLogs({ ids: p.ids || p.paths || [], all: Boolean(p.all || p.deleteAll) });
		else if (req.type === "debug_log_client") { await writeDebugLog(p.categories || p.category || "kin_avatar", String(p.event || "client_event").slice(0, 80), p.data || {}); data = { logged: true }; }
		else if (req.type === "ping") data = { pong: true, ts: Date.now() };
		else throw new Error(`Unknown job type: ${req.type}`);
		resultPayload = { jobId, ok: true, data, finishedAtMs: Date.now() };
	} catch (err) {
		debugLog("job_error", { jobId, type: req.type, error: err.message });
		resultPayload = { jobId, ok: false, error: err.userMessage || err.message, errorKind: err.errorKind || err.reason || null, statusCode: err.statusCode ?? null, finishedAtMs: Date.now() };
	}
	if (req.type !== "debug_log_client") await writeDebugLog(resultPayload.ok ? "mailbox" : ["mailbox", "errors"], "job_done", { jobId, type: req.type, ok: resultPayload.ok, error: resultPayload.error || null });
	try { await filesPut(`jobs/res_${jobId}.json`, resultPayload); } catch (err) { debugLog("res_write_err", { jobId, error: err?.message }); }
	try { if (!(await filesRm(reqPath))) await writeDebugLog(["mailbox", "errors"], "req_rm_failed", { reqPath, jobId }); } catch {}
	try { await filesRm(`jobs/prog_${jobId}.json`); } catch {}
}
const parseReqPaths = (allFiles) => allFiles.filter((p) => /^jobs\/req_.*\.json$/.test(p)).sort();
/** Parse Answered Job Ids @param {*} allFiles @returns {*} */
function parseAnsweredJobIds(allFiles) {
	const ids = new Set();
	for (const p of allFiles || []) { const m = p.match(/^jobs\/res_([a-zA-Z0-9_-]{1,64})\.json$/); if (m) ids.add(m[1]); }
	return ids;
}
/** Filter Unanswered Reqs @param {*} allFiles @param {*} dispatchedReqs @returns {*} */
function filterUnansweredReqs(allFiles, dispatchedReqs = null) {
	const answeredIds = parseAnsweredJobIds(allFiles);
	return parseReqPaths(allFiles).filter((p) => !(dispatchedReqs && dispatchedReqs.has(p)) && !answeredIds.has(sanitizeJobId(null, p)));
}
/** Prune stale `jobs/res_*` and `jobs/prog_*` files oldest-first @param {num} [nowMs] Now @param {num} [maxSweep] Max @returns {Promise<num>} */
export async function pruneStaleJobFiles(nowMs = Date.now(), maxSweep = 100) {
	let pruned = 0;
	try {
		const candidates = (await filesLs("jobs")).filter((p) => /^jobs\/(?:res|prog|req)_.*\.json$/.test(p)).map((p) => {
			const m = p.match(/^jobs\/(?:res|prog|req)_([0-9a-z]+)_[0-9a-z0-9_-]+\.json$/i);
			const parsedTs = m ? (/^\d{12,14}$/.test(m[1]) ? Number(m[1]) : parseInt(m[1], 36)) : NaN;
			return { p, ts: Number.isFinite(parsedTs) && parsedTs > 1577836800000 && parsedTs < 4102444800000 ? parsedTs : null };
		}).sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0)).slice(0, maxSweep);
		for (const item of candidates) {
			if (item.ts !== null) { if (nowMs - item.ts > STALE_JOB_AGE_MS && (await filesRm(item.p))) pruned++; continue; }
			const rd = await filesGetJsonSafe(item.p);
			if (!rd.ok && !rd.parseError) continue; // Skip on transient CLI/timeout read error
			const ts = rd.data?.finishedAtMs || rd.data?.updatedAtMs || rd.data?.createdAtMs || 0;
			if ((rd.parseError || rd.missing || !rd.data || (Number.isFinite(ts) && nowMs - ts > STALE_JOB_AGE_MS)) && (await filesRm(item.p))) pruned++;
		}
	} catch (err) { debugLog("prune_jobs_err", { error: err?.message }); }
	return pruned;
}
/* Daily Cron Housekeeping & Main Orchestrator Loop */
/** Run daily cron housekeeping (events, packs, summaries, retention) @param {obj} [opts] `{fetchFn}` @returns {Promise<obj>} */
export async function runCronHousekeeping({ fetchFn = fetch } = {}) {
	const settings = (await filesGetJson("state/settings.json")) || {}, report = { events: "skipped", pack: "skipped", summaries: "skipped", chatRetention: "skipped" };
	const step = async (key, logTag, fn) => { try { report[key] = await fn(); } catch (err) { report[key] = `error: ${err.message}`; debugLog(logTag, { error: err.message }); } };
	await step("events", "cron_events_err", async () => (await ensureFreshEvents({ maxAgeDays: settings.eventsMaxAgeDays ?? 7, force: false, fetchFn })).fromCache ? "fresh" : "updated");
	await step("pack", "cron_pack_err", async () => { const pk = await ensurePackFiles({ settings, fetchFn }); return pk.downloaded?.length ? `repaired:${pk.downloaded.join(",")}` : "verified"; });
	await step("summaries", "cron_summary_err", async () => { const sm = await sweepIdleChatsForSummary({ nowMs: Date.now(), fetchFn }); return sm.processed ? `summarized:${sm.processed}` : "clean"; });
	await step("chatRetention", "cron_retention_err", async () => { const pr = await pruneChatStorage({ nowMs: Date.now() }); return pr.deletedChats || pr.trimmedMainChats ? `del:${pr.deletedChats},trim:${pr.trimmedMainChats}` : "ok"; });
	return report;
}
/** Pick the earliest non-null ISO timestamp across pending job/reminder/summary wake targets @param {Array<str|null|undef>} candidates Candidate ISO strings @returns {str|null} Earliest valid ISO str or null */
export function pickEarliestWakeIso(candidates) {
	let bestIso = null, bestMs = Infinity;
	for (const iso of candidates || []) {
		if (!iso) continue;
		const ms = Date.parse(iso);
		if (Number.isFinite(ms) && ms < bestMs) { bestMs = ms; bestIso = new Date(ms).toISOString(); }
	}
	return bestIso;
}
/** Earliest `kin end --next` wake ISO across jobs, reminders & idle chats @param {num} [nowMs] Now @returns {Promise<str|null>} */
export async function computeUnifiedNextWakeIso(nowMs = Date.now()) {
	const safe = async (tag, fn) => { try { return await fn(); } catch (err) { debugLog(tag, { error: err?.message }); return null; } };
	const jobNext = await safe("job_next_err", async () => (filterUnansweredReqs(await filesLs("jobs")).length > 0 ? new Date(nowMs + 60000).toISOString() : null));
	const remNext = await safe("rem_next_err", async () => getEarliestNextWakeIso((await loadReminders()).reminders, nowMs));
	const sumNext = await safe("sum_next_err", async () => getEarliestSummaryWakeIso(await loadChatIndex(), await loadKinSettings(), nowMs));
	return pickEarliestWakeIso([jobNext, remNext, sumNext]);
}
/** Single-runner orchestrator loop for `process_queue`, `wake` & `schedule` @param {obj} [triggerEvent] Trigger @param {obj} [opts] Overrides @returns {Promise<obj>} */
export async function runOrchestrator(triggerEvent = { trigger: "action", action: "process_queue" }, { sliceBudgetMs = 220000, idleGraceMs = 4500, pollIntervalMs = 1000, drainTimeoutMs = 30000, fetchFn = fetch, skipKinEnd = false } = {}) {
	resetRunCounters();
	const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, startedAtMs = Date.now();
	const isBgTrigger = triggerEvent.trigger === "wake" || triggerEvent.trigger === "schedule", scheduler = new TaskScheduler({ maxConcurrent: 2 }), dispatchedReqs = new Set();
	let sigRequested = false, lastPresenceWriteMs = 0, processedCount = 0, cronReport = null, reminderReport = null, summaryReport = null, bgUnhandledErr = false, presenceExited = false;
	const onSig = () => { sigRequested = true; scheduler.shuttingDown = true; };
	process.on("SIGTERM", onSig); process.on("SIGINT", onSig);
	async function publishPresence(status, force = false) {
		const now = Date.now();
		if (!force && status === "running" && now - lastPresenceWriteMs < 8000) return;
		lastPresenceWriteMs = now;
		try { await filesPut(PRESENCE_PATH, { run_id: runId, trigger: triggerEvent.trigger || "action", status, started_at_ms: startedAtMs, updated_at_ms: now }); }
		catch (err) { debugLog("presence_write_err", { status, error: err?.message }); }
	}
	async function scanAndEnqueue() {
		let newlyEnqueued = 0;
		for (const reqPath of filterUnansweredReqs(await filesLs("jobs"), dispatchedReqs)) {
			if (dispatchedReqs.has(reqPath)) continue;
			dispatchedReqs.add(reqPath); newlyEnqueued++;
			const req = await filesGetJson(reqPath), prio = classifyJobPriority(req?.type || "", req?.payload || null);
			scheduler.enqueue({ id: reqPath, ...prio, run: () => processJobRequest(reqPath, req, { fetchFn }) });
		}
		return newlyEnqueued;
	}
	const runBg = async (cats, tag, fn) => { try { return await fn(); } catch (err) { bgUnhandledErr = true; debugLog(tag, { error: err?.message }); await writeDebugLog(cats, tag, { error: err?.message }); return null; } };
	try {
		await publishPresence("running", true);
		if (triggerEvent.trigger === "schedule") {
			cronReport = await runCronHousekeeping({ fetchFn });
			reminderReport = await runBg(["wake_scheduler", "reminders", "errors"], "cron_reminders_err", () => processDueReminders({ nowMs: Date.now(), fetchFn, forceRecompute: true }));
			await pruneStaleJobFiles(Date.now(), 100);
		} else if (triggerEvent.trigger === "wake") {
			reminderReport = await runBg(["wake_scheduler", "reminders", "errors"], "wake_reminders_err", () => processDueReminders({ nowMs: Date.now(), fetchFn, forceRecompute: false }));
			summaryReport = await runBg(["wake_scheduler", "chat_summary", "errors"], "wake_summary_err", () => sweepIdleChatsForSummary({ nowMs: Date.now(), fetchFn }));
		}
		let lastActiveMs = Date.now(), firstScan = true;
		while (!sigRequested && Date.now() - startedAtMs < sliceBudgetMs) {
			const newlyEnqueued = await scanAndEnqueue(), launched = scheduler.step();
			if (launched > 0) processedCount += launched;
			if (newlyEnqueued > 0 || scheduler.hasPendingOrActive()) { lastActiveMs = Date.now(); firstScan = false; }
			else if ((isBgTrigger && firstScan) || Date.now() - lastActiveMs >= idleGraceMs) break;
			firstScan = false;
			await publishPresence("running");
			await new Promise((r) => setTimeout(r, pollIntervalMs));
		}
		await publishPresence("draining", true);
		await scheduler.drain(drainTimeoutMs);
		// Late-request re-check after draining (skip on idle bg runs, SIGTERM, or tight budget)
		if (!sigRequested && (!isBgTrigger || processedCount > 0) && Date.now() - startedAtMs < sliceBudgetMs - 15000) {
			for (const reqPath of filterUnansweredReqs(await filesLs("jobs"), dispatchedReqs)) {
				if (sigRequested || Date.now() - startedAtMs >= sliceBudgetMs) break;
				dispatchedReqs.add(reqPath); await processJobRequest(reqPath, null, { fetchFn }); processedCount++;
			}
		}
		const remaining = filterUnansweredReqs(await filesLs("jobs"), dispatchedReqs);
		if (remaining.length === 0 && triggerEvent.trigger !== "schedule") await pruneStaleJobFiles(Date.now(), 25);
		const exitNowMs = Date.now();
		let remNext = null, sumNext = null;
		try { remNext = getEarliestNextWakeIso((await loadReminders()).reminders, exitNowMs); } catch (err) { debugLog("rem_next_err", { error: err?.message }); }
		try { sumNext = getEarliestSummaryWakeIso(await loadChatIndex(), await loadKinSettings(), exitNowMs); } catch (err) { debugLog("sum_next_err", { error: err?.message }); }
		let nextIso = pickEarliestWakeIso([remaining.length > 0 ? new Date(exitNowMs + 60000).toISOString() : null, remNext, sumNext]);
		if (isBgTrigger && bgUnhandledErr && remaining.length === 0 && nextIso && Date.parse(nextIso) < exitNowMs + ERROR_WAKE_FLOOR_MS) nextIso = new Date(exitNowMs + ERROR_WAKE_FLOOR_MS).toISOString();
		await publishPresence("exited", true); presenceExited = true;
		const cronTxt = cronReport ? ` Housekeeping: events=${cronReport.events}, pack=${cronReport.pack}.` : "";
		const remTxt = reminderReport && (reminderReport.fired || reminderReport.deferred) ? ` Reminders: sent=${reminderReport.fired}, deferred=${reminderReport.deferred}.` : "";
		const summary = `Queue processed (${processedCount} job${processedCount === 1 ? "" : "s"}).${cronTxt}${remTxt}`;
		debugLog("orchestrator exit", { processedCount, remaining: remaining.length, nextIso, cronReport, reminderReport, summaryReport });
		await writeDebugLog("wake_scheduler", "orchestrator_exit", { trigger: triggerEvent.trigger || "action", processedCount, remaining: remaining.length, nextIso, cronReport, reminderReport, summaryReport });
		if (!skipKinEnd) await kinEnd(summary, { nextIso });
		return { ok: true, processedCount, remaining: remaining.length, nextIso, cronReport, reminderReport };
	} finally {
		if (!presenceExited) await publishPresence("exited", true);
		process.off("SIGTERM", onSig); process.off("SIGINT", onSig);
	}
}
