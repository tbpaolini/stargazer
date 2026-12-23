/** @file Persistent AI request rate limiter & per-model circuit breaker wrapping every `kin ask`, `kin tell`, `kin/flash` and `kin/mid` call */
import { filesGetJsonSafe, enqueueWrite } from "./kin_cli.js";
import { writeDebugLog } from "./debug_logger.js";
export const AI_GUARD_STATE_PATH = "state/ai_rate_limit.json";
const HOUR_MS = 3600_000, DAY_MS = 86_400_000, RETRY_SAFETY_MARGIN_MS = 5_000;
export const CALL_TYPES = ["kin_ask", "kin_tell", "kin_flash", "kin_mid"];
/** Balanced def rate-limiter & circuit-breaker caps (live-editable in the Debug window) */
export const DEFAULT_AI_LIMITS = {
 perRun: { autoAi: 8, autoTell: 6, interactiveAi: 4, interactiveTell: 4 },
 auto: { globalHour: 12, globalDay: 48, kin_flash: { hour: 10, day: 40 }, kin_mid: { hour: 6, day: 24 }, kin_tell: { hour: 6, day: 24 }, kin_ask: { hour: 0, day: 0 } },
 interactive: { globalHour: 30, globalDay: 150, kin_flash: { hour: 25, day: 120 }, kin_mid: { hour: 12, day: 60 }, kin_ask: { hour: 15, day: 75 }, kin_tell: { hour: 15, day: 75 } },
 circuitBreaker: { maxConsecutiveFailures: 3, cooldownMs: 30 * 60_000, creditsCooldownMs: 60 * 60_000 }
};
/** Typed error thrown when an AI or Kin call is blocked by the rate limiter or circuit breaker */
export class AiGuardError extends Error {
 /** @param {str} code Error code (`AI_RATE_LIMITED` or `AI_CIRCUIT_OPEN`) @param {str} userMessage Human-readable explanation for Screen UI @param {obj} [meta] `{ callType,mode,retryAfterMs,reason }` */
 constructor(code, userMessage, meta = {}) {
	super(userMessage);
	Object.assign(this, { name: "AiGuardError", code, userMessage, callType: meta.callType || null, mode: meta.mode || null, retryAfterMs: meta.retryAfterMs ?? null, reason: meta.reason || code });
 }
}
let runCounts = { autoAi: 0, autoTell: 0, interactiveAi: 0, interactiveTell: 0 };
/** Reset in-process per-run counters (used at run boundaries or in tests) @returns {void} */
export function resetRunCounters() { runCounts = { autoAi: 0, autoTell: 0, interactiveAi: 0, interactiveTell: 0 }; }
const clampCap = (v, def, min = 0, max = 5000) => { const n = Number(v); return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : def; };
const emptyBreakerSlot = () => ({ consecutiveFailures: 0, openUntilMs: 0, reason: "", lastFailureKind: "", lastFailureAtMs: 0, tripCount: 0 });
function normalizeBreakerSlot(raw) {
 const br = raw && typeof raw === "object" ? raw : {};
 return { consecutiveFailures: Math.max(0, Math.round(Number(br.consecutiveFailures) || 0)), openUntilMs: Number.isFinite(Number(br.openUntilMs)) ? Number(br.openUntilMs) : 0, reason: String(br.reason || "").slice(0, 240), lastFailureKind: String(br.lastFailureKind || "").slice(0, 60), lastFailureAtMs: Number.isFinite(Number(br.lastFailureAtMs)) ? Number(br.lastFailureAtMs) : 0, tripCount: Math.max(0, Math.round(Number(br.tripCount) || 0)) };
}
/** Normalize rate-limiter config limits with safe numeric clamping @param {any} raw Candidate limits patch or stored limits @returns {typeof DEFAULT_AI_LIMITS} norm. limits obj */
export function normalizeAiLimits(raw) {
 const s = raw && typeof raw === "object" ? raw : {};
 const normBucket = (src, def) => {
	const b = src && typeof src === "object" ? src : {};
	const out = { globalHour: clampCap(b.globalHour, def.globalHour), globalDay: clampCap(b.globalDay, def.globalDay) };
	for (const k of CALL_TYPES) { const sub = b[k] && typeof b[k] === "object" ? b[k] : {}; out[k] = { hour: clampCap(sub.hour, def[k].hour), day: clampCap(sub.day, def[k].day) }; }
	return out;
 };
 const cb = s.circuitBreaker && typeof s.circuitBreaker === "object" ? s.circuitBreaker : {};
 const pr = s.perRun && typeof s.perRun === "object" ? s.perRun : {}, defCb = DEFAULT_AI_LIMITS.circuitBreaker, defPr = DEFAULT_AI_LIMITS.perRun;
 return {
	perRun: Object.fromEntries(Object.keys(defPr).map((k) => [k, clampCap(pr[k], defPr[k], 1, 50)])),
	auto: normBucket(s.auto, DEFAULT_AI_LIMITS.auto),
	interactive: normBucket(s.interactive, DEFAULT_AI_LIMITS.interactive),
	circuitBreaker: { maxConsecutiveFailures: clampCap(cb.maxConsecutiveFailures, defCb.maxConsecutiveFailures, 1, 20), cooldownMs: clampCap(cb.cooldownMs, defCb.cooldownMs, 60_000, DAY_MS), creditsCooldownMs: clampCap(cb.creditsCooldownMs, defCb.creditsCooldownMs, 60_000, DAY_MS) }
 };
}
function defaultState() {
 const breakers = Object.fromEntries(CALL_TYPES.map((k) => [k, emptyBreakerSlot()]));
 // `breaker`: global credits breaker (HTTP 402); `breakers`: per-callType isolation
 return { version: 2, limits: normalizeAiLimits(DEFAULT_AI_LIMITS), events: [], breaker: emptyBreakerSlot(), breakers };
}
function normalizeState(raw, nowMs = Date.now()) {
 if (!raw || typeof raw !== "object") return defaultState();
 const cutoff = nowMs - DAY_MS, rawBreakers = raw.breakers && typeof raw.breakers === "object" ? raw.breakers : {};
 return {
	version: 2, limits: normalizeAiLimits(raw.limits),
	events: (Array.isArray(raw.events) ? raw.events.filter((e) => e && Number.isFinite(e.t) && e.t >= cutoff && CALL_TYPES.includes(e.k)) : []).slice(-1000),
	breaker: normalizeBreakerSlot(raw.breaker), breakers: Object.fromEntries(CALL_TYPES.map((k) => [k, normalizeBreakerSlot(rawBreakers[k])]))
 };
}
/** Compute sliding-window 1h and 24h usage counts across `auto` and `interactive` modes; Excludes `kin_tell` from `auto.globalHour` / `auto.globalDay` so summary delivery never competes with AI-model caps @param {Array<{t:num,k:str,m:str}>} events Recorded call events @param {num} nowMs Now ms @returns {{auto:obj,interactive:obj}} Usage snapshot */
function computeWindowUsage(events, nowMs) {
 const hCut = nowMs - HOUR_MS;
 const mk = () => ({ globalHour: 0, globalDay: 0, kin_ask: { hour: 0, day: 0 }, kin_tell: { hour: 0, day: 0 }, kin_flash: { hour: 0, day: 0 }, kin_mid: { hour: 0, day: 0 } });
 const usage = { auto: mk(), interactive: mk() };
 for (const e of events) {
	const isInteractive = e.m === "interactive", bucket = isInteractive ? usage.interactive : usage.auto;
	if (!bucket[e.k]) continue;
	const inGlobal = isInteractive || e.k !== "kin_tell";
	if (inGlobal) bucket.globalDay++;
	bucket[e.k].day++;
	if (e.t >= hCut) { if (inGlobal) bucket.globalHour++; bucket[e.k].hour++; }
 }
 return usage;
}
/** Compute actual remaining wait time until enough oldest events expire from a sliding window to drop below `cap` @param {Array<{t:num,k:str,m:str}>} events Recorded call events @param {obj} opts Filter opts (`mode`, `callType`, `windowMs`, `cap`, `excludeTellFromGlobal`, `nowMs`) @returns {num} Wait duration ms (at least `RETRY_SAFETY_MARGIN_MS`) */
function computeWindowRetryAfterMs(events, { mode, callType = null, windowMs, cap, excludeTellFromGlobal = false, nowMs }) {
 if (cap <= 0) return windowMs;
 const cut = nowMs - windowMs, times = [];
 for (const e of events) {
	if (!e || e.t < cut || (e.m === "interactive" ? "interactive" : "auto") !== mode) continue;
	if (callType ? e.k !== callType : excludeTellFromGlobal && e.k === "kin_tell") continue;
	times.push(e.t);
 }
 if (times.length < cap) return RETRY_SAFETY_MARGIN_MS;
 times.sort((a, b) => a - b);
 return Math.max(RETRY_SAFETY_MARGIN_MS, (times[times.length - cap] + windowMs) - nowMs + RETRY_SAFETY_MARGIN_MS);
}
const formatRetryMins = (ms) => { const mins = Math.max(1, Math.ceil(ms / 60_000)); return mins >= 60 ? `${Math.ceil(mins / 60)}h` : `${mins}m`; };
/** Check per-run caps, sliding-window hourly/daily limits and global/per-model circuit breaker state before an AI/Kin call; Atomically records the call timestamp when allowed; Retractions (`isRetraction: true`) bypass blocking @param {obj} opts Guard check opts @param {"kin_ask"|"kin_tell"|"kin_flash"|"kin_mid"} opts.callType AI/Kin call category @param {"auto"|"interactive"} [opts.mode] Trigger class (`auto` is stricter than `interactive`) @param {bool} [opts.isRetraction] True for `kin tell --ttl 0` memory retractions (never blocked) @param {num} [opts.nowMs] Now ms @returns {Promise<{allowed:bool,code?:str,reason?:str,userMessage?:str,retryAfterMs?:num}>} Decision */
export async function checkAndConsumeAiBudget({ callType, mode = "auto", isRetraction = false, nowMs = Date.now() } = {}) {
 if (isRetraction || !CALL_TYPES.includes(callType)) return { allowed: true };
 const effMode = mode === "interactive" ? "interactive" : "auto", isTell = callType === "kin_tell";
 const runKey = `${effMode}${isTell ? "Tell" : "Ai"}`;
 let decision = { allowed: true };
 await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
	const st = normalizeState(prev, nowMs), lim = st.limits;
	const block = (code, reason, retryAfterMs, userMessage) => { decision = { allowed: false, code, reason, retryAfterMs, userMessage }; return undefined; };
	// 1a. Global credits circuit breaker check (HTTP 402 pauses all models/modes)
	if (st.breaker.openUntilMs > nowMs) {
		const wait = st.breaker.openUntilMs - nowMs, isCredits = st.breaker.lastFailureKind === "credits_exhausted";
		if (isCredits || effMode === "auto") return block("AI_CIRCUIT_OPEN", st.breaker.reason || "circuit_open", wait, isCredits ? `AI calls are paused (~${formatRetryMins(wait)}) because Kindroid reported insufficient credits/allowance. Check your credits or reset in the Debug window.` : `Automated AI calls are in cooldown (~${formatRetryMins(wait)}) after repeated failures (${st.breaker.reason || "error"}).`);
	}
	// 1b. Per-model circuit breaker check (automated mode only; isolates e.g. kin_flash from kin_mid and kin_tell)
	const mb = st.breakers[callType];
	if (effMode === "auto" && mb?.openUntilMs > nowMs) {
		const wait = mb.openUntilMs - nowMs;
		return block("AI_CIRCUIT_OPEN", mb.reason || `${callType}_circuit_open`, wait, `Automated ${callType} calls are in cooldown (~${formatRetryMins(wait)}) after repeated failures (${mb.reason || "error"}).`);
	}
	// 2. Per-run hard cap
	const maxRun = lim.perRun[runKey];
	if (runCounts[runKey] >= maxRun) return block("AI_RATE_LIMITED", `per_run_${runKey}`, 60_000, `Per-run AI safety cap reached (${maxRun} ${callType} calls in one run). Please try again shortly.`);
	// 3. Sliding-window hourly & daily caps (kin_tell is excluded from auto.globalHour / auto.globalDay)
	const u = computeWindowUsage(st.events, nowMs)[effMode], bLim = lim[effMode], typeLim = bLim[callType] || { hour: 0, day: 0 };
	const checks = [...(effMode === "auto" && isTell ? [] : [[`${effMode}_global_hour`, u.globalHour, bLim.globalHour, null, HOUR_MS, effMode === "auto"], [`${effMode}_global_day`, u.globalDay, bLim.globalDay, null, DAY_MS, effMode === "auto"]]), [`${effMode}_${callType}_hour`, u[callType].hour, typeLim.hour, callType, HOUR_MS, false], [`${effMode}_${callType}_day`, u[callType].day, typeLim.day, callType, DAY_MS, false]];
	for (const [label, used, cap, ct, windowMs, excludeTellFromGlobal] of checks) {
		if (used >= cap) {
			const hitReason = `${label} (${used}/${cap})`;
			return block("AI_RATE_LIMITED", hitReason, computeWindowRetryAfterMs(st.events, { mode: effMode, callType: ct, windowMs, cap, excludeTellFromGlobal, nowMs }), `Stargazer AI safety limit reached (${hitReason}). You can view or adjust limits in the Debug window.`);
		}
	}
	runCounts[runKey]++; st.events.push({ t: nowMs, k: callType, m: effMode });
	return st;
 });
 if (!decision.allowed) await writeDebugLog(["rate_limiter", "errors", callType], "ai_guard_blocked", { status: "blocked", params: { callType, mode: effMode, reason: decision.reason, retryAfterMs: decision.retryAfterMs }, error: decision.userMessage });
 return decision;
}
/** Record the outcome of an AI/Kin call to update the global credits breaker or per-model circuit breaker; Trips the global breaker immediately on `credits_exhausted` (HTTP 402) and tracks non-credit failures independently per `callType` (`kin_flash`, `kin_mid`, `kin_ask`, `kin_tell`) @param {obj} opts Outcome metadata (`callType`, `mode`, `ok`, `errorKind`, `statusCode`, `message`, `nowMs`) @returns {Promise<{tripped:bool,openUntilMs:num}>} Updated breaker state */
export async function recordAiOutcome({ callType, mode = "auto", ok = true, errorKind = "", statusCode = null, message = "", nowMs = Date.now() } = {}) {
 let tripped = false, openUntilMs = 0;
 const targetKey = CALL_TYPES.includes(callType) ? callType : null;
 try {
	await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
		const st = normalizeState(prev, nowMs);
		if (ok) {
			const clearSlot = (slot) => {
				if (!slot || !(slot.consecutiveFailures > 0 || (slot.openUntilMs > 0 && slot.openUntilMs <= nowMs) || slot.reason)) return false;
				slot.consecutiveFailures = 0;
				if (slot.openUntilMs <= nowMs) { slot.openUntilMs = 0; slot.reason = ""; slot.lastFailureKind = ""; }
				return true;
			};
			const changedA = targetKey ? clearSlot(st.breakers[targetKey]) : false;
			const changedB = st.breaker.openUntilMs <= nowMs ? clearSlot(st.breaker) : false;
			return changedA || changedB ? st : undefined;
		}
		if (errorKind === "bad_request") return undefined;
		const isCredits = errorKind === "credits_exhausted" || statusCode === 402;
		const slot = isCredits || !targetKey ? st.breaker : st.breakers[targetKey];
		slot.consecutiveFailures += 1; slot.lastFailureKind = isCredits ? "credits_exhausted" : (errorKind || "error"); slot.lastFailureAtMs = nowMs;
		if (isCredits || slot.consecutiveFailures >= st.limits.circuitBreaker.maxConsecutiveFailures) {
			slot.openUntilMs = nowMs + (isCredits ? st.limits.circuitBreaker.creditsCooldownMs : st.limits.circuitBreaker.cooldownMs);
			slot.reason = isCredits ? "HTTP 402 credits exhausted" : `${targetKey ? `${targetKey}: ` : ""}${slot.consecutiveFailures} consecutive failures (${errorKind || message || "error"})`;
			slot.tripCount += 1; tripped = true; openUntilMs = slot.openUntilMs;
		}
		return st;
	});
	if (tripped) await writeDebugLog(["rate_limiter", "errors", callType || "kin_ask"], "circuit_breaker_tripped", { status: "error", params: { callType, mode, errorKind, statusCode, openUntilMs }, error: message || errorKind });
 } catch {}
 return { tripped, openUntilMs };
}
/** Load cur AI rate-limiter usage counts, limits and global/per-model circuit breaker status for the Debug window @param {num} [nowMs] Now ms @returns {Promise<{limits:obj,usage:obj,breaker:obj,breakers:obj,runCounts:obj,nowMs:num}>} Guard status snapshot */
export async function getAiGuardStatus(nowMs = Date.now()) {
 const rd = await filesGetJsonSafe(AI_GUARD_STATE_PATH);
 const st = normalizeState(rd.ok && !rd.missing ? rd.data : null, nowMs);
 return { limits: st.limits, usage: computeWindowUsage(st.events, nowMs), breaker: st.breaker, breakers: st.breakers, runCounts: { ...runCounts }, nowMs };
}
/** Update persistent AI rate-limiter caps from the Debug window @param {obj} patch Partial or full `limits` obj @returns {Promise<obj>} Updated guard status snapshot */
export async function updateAiGuardLimits(patch) {
 const nowMs = Date.now(), p = patch && typeof patch === "object" ? patch : {};
 await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
	const st = normalizeState(prev, nowMs);
	st.limits = normalizeAiLimits({ perRun: { ...st.limits.perRun, ...(p.perRun || {}) }, auto: { ...st.limits.auto, ...(p.auto || {}) }, interactive: { ...st.limits.interactive, ...(p.interactive || {}) }, circuitBreaker: { ...st.limits.circuitBreaker, ...(p.circuitBreaker || {}) } });
	return st;
 });
 return getAiGuardStatus(nowMs);
}
/** Reset the global and per-model circuit breakers and/or sliding-window counters from the Debug window @param {obj} [opts] Reset flags (`resetBreaker`, `resetCounters`, `resetLimits`) @returns {Promise<obj>} Updated guard status snapshot */
export async function resetAiGuard({ resetBreaker = true, resetCounters = false, resetLimits = false } = {}) {
 const nowMs = Date.now();
 await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
	const st = normalizeState(prev, nowMs);
	if (resetBreaker) { st.breaker = emptyBreakerSlot(); for (const k of CALL_TYPES) st.breakers[k] = emptyBreakerSlot(); }
	if (resetCounters) { st.events = []; resetRunCounters(); }
	if (resetLimits) st.limits = normalizeAiLimits(DEFAULT_AI_LIMITS);
	return st;
 });
 return getAiGuardStatus(nowMs);
}
