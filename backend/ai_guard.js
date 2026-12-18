/**
 * @file Persistent AI request rate limiter & circuit breaker wrapping every `kin ask`, `kin tell`, `kin/flash`, and `kin/mid` call.
 */
import { filesGetJsonSafe, enqueueWrite } from "./kin_cli.js";
import { writeDebugLog } from "./debug_logger.js";

export const AI_GUARD_STATE_PATH = "state/ai_rate_limit.json";
const HOUR_MS = 3600_000;
const DAY_MS = 86_400_000;
const CALL_TYPES = ["kin_ask", "kin_tell", "kin_flash", "kin_mid"];

/** Balanced default rate-limiter & circuit-breaker caps (live-editable in the Debug window). */
export const DEFAULT_AI_LIMITS = {
 perRun: { autoAi: 4, autoTell: 6, interactiveAi: 4, interactiveTell: 4 },
 auto: {
  globalHour: 6, globalDay: 24,
  kin_flash: { hour: 4, day: 16 },
  kin_mid: { hour: 2, day: 8 },
  kin_tell: { hour: 6, day: 24 },
  kin_ask: { hour: 0, day: 0 }
 },
 interactive: {
  globalHour: 30, globalDay: 150,
  kin_flash: { hour: 25, day: 120 },
  kin_mid: { hour: 12, day: 60 },
  kin_ask: { hour: 15, day: 75 },
  kin_tell: { hour: 15, day: 75 }
 },
 circuitBreaker: {
  maxConsecutiveFailures: 3,
  cooldownMs: 30 * 60_000,
  creditsCooldownMs: 60 * 60_000
 }
};

/** Typed error thrown when an AI or Kin call is blocked by the rate limiter or circuit breaker. */
export class AiGuardError extends Error {
 /**
  * @param {string} code Error code (`AI_RATE_LIMITED` or `AI_CIRCUIT_OPEN`).
  * @param {string} userMessage Human-readable explanation for Screen UI.
  * @param {object} [meta] Optional `{ callType, mode, retryAfterMs, reason }`.
  */
 constructor(code, userMessage, meta = {}) {
  super(userMessage);
  this.name = "AiGuardError";
  this.code = code;
  this.userMessage = userMessage;
  this.callType = meta.callType || null;
  this.mode = meta.mode || null;
  this.retryAfterMs = meta.retryAfterMs ?? null;
  this.reason = meta.reason || code;
 }
}

let runCounts = { autoAi: 0, autoTell: 0, interactiveAi: 0, interactiveTell: 0 };

/**
 * Reset in-process per-run counters (used at run boundaries or in tests).
 * @returns {void}
 */
export function resetRunCounters() {
 runCounts = { autoAi: 0, autoTell: 0, interactiveAi: 0, interactiveTell: 0 };
}

function clampCap(v, def, min = 0, max = 5000) {
 const n = Number(v);
 return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : def;
}

/**
 * Normalize rate-limiter configuration limits with safe numeric clamping.
 * @param {any} raw Candidate limits patch or stored limits.
 * @returns {typeof DEFAULT_AI_LIMITS} Normalized limits object.
 */
export function normalizeAiLimits(raw) {
 const s = raw && typeof raw === "object" ? raw : {};
 const normBucket = (src, def) => {
  const b = src && typeof src === "object" ? src : {};
  const out = {
   globalHour: clampCap(b.globalHour, def.globalHour),
   globalDay: clampCap(b.globalDay, def.globalDay)
  };
  for (const k of CALL_TYPES) {
   const sub = b[k] && typeof b[k] === "object" ? b[k] : {};
   out[k] = {
    hour: clampCap(sub.hour, def[k].hour),
    day: clampCap(sub.day, def[k].day)
   };
  }
  return out;
 };
 const cb = s.circuitBreaker && typeof s.circuitBreaker === "object" ? s.circuitBreaker : {};
 const pr = s.perRun && typeof s.perRun === "object" ? s.perRun : {};
 return {
  perRun: {
   autoAi: clampCap(pr.autoAi, DEFAULT_AI_LIMITS.perRun.autoAi, 1, 50),
   autoTell: clampCap(pr.autoTell, DEFAULT_AI_LIMITS.perRun.autoTell, 1, 50),
   interactiveAi: clampCap(pr.interactiveAi, DEFAULT_AI_LIMITS.perRun.interactiveAi, 1, 50),
   interactiveTell: clampCap(pr.interactiveTell, DEFAULT_AI_LIMITS.perRun.interactiveTell, 1, 50)
  },
  auto: normBucket(s.auto, DEFAULT_AI_LIMITS.auto),
  interactive: normBucket(s.interactive, DEFAULT_AI_LIMITS.interactive),
  circuitBreaker: {
   maxConsecutiveFailures: clampCap(cb.maxConsecutiveFailures, DEFAULT_AI_LIMITS.circuitBreaker.maxConsecutiveFailures, 1, 20),
   cooldownMs: clampCap(cb.cooldownMs, DEFAULT_AI_LIMITS.circuitBreaker.cooldownMs, 60_000, 86_400_000),
   creditsCooldownMs: clampCap(cb.creditsCooldownMs, DEFAULT_AI_LIMITS.circuitBreaker.creditsCooldownMs, 60_000, 86_400_000)
  }
 };
}

function defaultState() {
 return {
  version: 1,
  limits: normalizeAiLimits(DEFAULT_AI_LIMITS),
  events: [],
  breaker: {
   consecutiveFailures: 0,
   openUntilMs: 0,
   reason: "",
   lastFailureKind: "",
   lastFailureAtMs: 0,
   tripCount: 0
  }
 };
}

function normalizeState(raw, nowMs = Date.now()) {
 const base = defaultState();
 if (!raw || typeof raw !== "object") return base;
 const cutoff = nowMs - DAY_MS;
 const events = Array.isArray(raw.events)
  ? raw.events.filter((e) => e && Number.isFinite(e.t) && e.t >= cutoff && CALL_TYPES.includes(e.k))
  : [];
 const br = raw.breaker && typeof raw.breaker === "object" ? raw.breaker : {};
 return {
  version: 1,
  limits: normalizeAiLimits(raw.limits),
  events: events.slice(-1000),
  breaker: {
   consecutiveFailures: Math.max(0, Math.round(Number(br.consecutiveFailures) || 0)),
   openUntilMs: Number.isFinite(Number(br.openUntilMs)) ? Number(br.openUntilMs) : 0,
   reason: String(br.reason || "").slice(0, 240),
   lastFailureKind: String(br.lastFailureKind || "").slice(0, 60),
   lastFailureAtMs: Number.isFinite(Number(br.lastFailureAtMs)) ? Number(br.lastFailureAtMs) : 0,
   tripCount: Math.max(0, Math.round(Number(br.tripCount) || 0))
  }
 };
}

function computeWindowUsage(events, nowMs) {
 const hCut = nowMs - HOUR_MS;
 const mk = () => ({ globalHour: 0, globalDay: 0, kin_ask: { hour: 0, day: 0 }, kin_tell: { hour: 0, day: 0 }, kin_flash: { hour: 0, day: 0 }, kin_mid: { hour: 0, day: 0 } });
 const usage = { auto: mk(), interactive: mk() };
 for (const e of events) {
  const bucket = e.m === "interactive" ? usage.interactive : usage.auto;
  if (!bucket[e.k]) continue;
  bucket.globalDay++;
  bucket[e.k].day++;
  if (e.t >= hCut) {
   bucket.globalHour++;
   bucket[e.k].hour++;
  }
 }
 return usage;
}

function formatRetryMins(ms) {
 const mins = Math.max(1, Math.ceil(ms / 60_000));
 return mins >= 60 ? `${Math.ceil(mins / 60)}h` : `${mins}m`;
}

/**
 * Check per-run caps, sliding-window hourly/daily limits, and circuit breaker state before an AI/Kin call.
 * Atomically records the call timestamp when allowed. Retractions (`isRetraction: true`) bypass blocking.
 * @param {object} opts Guard check options.
 * @param {"kin_ask"|"kin_tell"|"kin_flash"|"kin_mid"} opts.callType AI/Kin call category.
 * @param {"auto"|"interactive"} [opts.mode] Trigger class (`auto` is stricter than `interactive`).
 * @param {boolean} [opts.isRetraction] True for `kin tell --ttl 0` memory retractions (never blocked).
 * @param {number} [opts.nowMs] Reference epoch ms.
 * @returns {Promise<{allowed: boolean, code?: string, reason?: string, userMessage?: string, retryAfterMs?: number}>} Decision.
 */
export async function checkAndConsumeAiBudget({ callType, mode = "auto", isRetraction = false, nowMs = Date.now() } = {}) {
 if (isRetraction) return { allowed: true };
 if (!CALL_TYPES.includes(callType)) return { allowed: true };
 const effMode = mode === "interactive" ? "interactive" : "auto";
 const isTell = callType === "kin_tell";
 const runKey = effMode === "interactive"
  ? (isTell ? "interactiveTell" : "interactiveAi")
  : (isTell ? "autoTell" : "autoAi");

 let decision = { allowed: true };
 await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
  const st = normalizeState(prev, nowMs);
  const lim = st.limits;

  // 1. Circuit breaker check
  if (st.breaker.openUntilMs > nowMs) {
   const retryAfterMs = st.breaker.openUntilMs - nowMs;
   const isCredits = st.breaker.lastFailureKind === "credits_exhausted";
   if (effMode === "auto" || isCredits) {
    decision = {
     allowed: false,
     code: "AI_CIRCUIT_OPEN",
     reason: st.breaker.reason || "circuit_open",
     retryAfterMs,
     userMessage: isCredits
      ? `AI calls are paused (~${formatRetryMins(retryAfterMs)}) because Kindroid reported insufficient credits/allowance. Check your credits or reset in the Debug window.`
      : `Automated AI calls are in cooldown (~${formatRetryMins(retryAfterMs)}) after repeated failures (${st.breaker.reason || "error"}).`
    };
    return undefined;
   }
  }

  // 2. Per-run hard cap
  const maxRun = lim.perRun[runKey];
  if (runCounts[runKey] >= maxRun) {
   decision = {
    allowed: false,
    code: "AI_RATE_LIMITED",
    reason: `per_run_${runKey}`,
    retryAfterMs: 60_000,
    userMessage: `Per-run AI safety cap reached (${maxRun} ${callType} calls in one run). Please try again shortly.`
   };
   return undefined;
  }

  // 3. Sliding-window hourly & daily caps
  const usage = computeWindowUsage(st.events, nowMs);
  const u = usage[effMode];
  const bLim = lim[effMode];
  const typeLim = bLim[callType] || { hour: 0, day: 0 };
  let hitReason = null;
  if (u.globalHour >= bLim.globalHour) hitReason = `${effMode}_global_hour (${u.globalHour}/${bLim.globalHour})`;
  else if (u.globalDay >= bLim.globalDay) hitReason = `${effMode}_global_day (${u.globalDay}/${bLim.globalDay})`;
  else if (u[callType].hour >= typeLim.hour) hitReason = `${effMode}_${callType}_hour (${u[callType].hour}/${typeLim.hour})`;
  else if (u[callType].day >= typeLim.day) hitReason = `${effMode}_${callType}_day (${u[callType].day}/${typeLim.day})`;

  if (hitReason) {
   decision = {
    allowed: false,
    code: "AI_RATE_LIMITED",
    reason: hitReason,
    retryAfterMs: 15 * 60_000,
    userMessage: `Stargazer AI safety limit reached (${hitReason}). You can view or adjust limits in the Debug window.`
   };
   return undefined;
  }

  runCounts[runKey]++;
  st.events.push({ t: nowMs, k: callType, m: effMode });
  return st;
 });

 if (!decision.allowed) {
  await writeDebugLog(["rate_limiter", "errors", callType], "ai_guard_blocked", {
   status: "blocked",
   params: { callType, mode: effMode, reason: decision.reason, retryAfterMs: decision.retryAfterMs },
   error: decision.userMessage
  });
 }
 return decision;
}

/**
 * Record the outcome of an AI/Kin call to update the consecutive-failure circuit breaker.
 * Trips immediately on `credits_exhausted` (HTTP 402) or after `maxConsecutiveFailures` consecutive errors.
 * @param {object} opts Outcome metadata (`callType`, `mode`, `ok`, `errorKind`, `statusCode`, `message`, `nowMs`).
 * @returns {Promise<{tripped: boolean, openUntilMs: number}>} Updated breaker state.
 */
export async function recordAiOutcome({ callType, mode = "auto", ok = true, errorKind = "", statusCode = null, message = "", nowMs = Date.now() } = {}) {
 let tripped = false;
 let openUntilMs = 0;
 try {
  await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
   const st = normalizeState(prev, nowMs);
   if (ok) {
    if (st.breaker.consecutiveFailures === 0 && st.breaker.openUntilMs <= nowMs) return undefined;
    st.breaker.consecutiveFailures = 0;
    if (st.breaker.openUntilMs <= nowMs) {
     st.breaker.openUntilMs = 0;
     st.breaker.reason = "";
     st.breaker.lastFailureKind = "";
    }
    return st;
   }
   if (errorKind === "bad_request") return undefined;
   st.breaker.consecutiveFailures += 1;
   st.breaker.lastFailureKind = errorKind || "error";
   st.breaker.lastFailureAtMs = nowMs;
   const isCredits = errorKind === "credits_exhausted" || statusCode === 402;
   if (isCredits || st.breaker.consecutiveFailures >= st.limits.circuitBreaker.maxConsecutiveFailures) {
    const dur = isCredits ? st.limits.circuitBreaker.creditsCooldownMs : st.limits.circuitBreaker.cooldownMs;
    st.breaker.openUntilMs = nowMs + dur;
    st.breaker.reason = isCredits ? "HTTP 402 credits exhausted" : `${st.breaker.consecutiveFailures} consecutive failures (${errorKind || message || "error"})`;
    st.breaker.tripCount += 1;
    tripped = true;
    openUntilMs = st.breaker.openUntilMs;
   }
   return st;
  });
  if (tripped) {
   await writeDebugLog(["rate_limiter", "errors", callType || "kin_ask"], "circuit_breaker_tripped", {
    status: "error",
    params: { callType, mode, errorKind, statusCode, openUntilMs },
    error: message || errorKind
   });
  }
 } catch {
  // Non-fatal guard persistence error
 }
 return { tripped, openUntilMs };
}

/**
 * Load current AI rate-limiter usage counts, limits, and circuit breaker status for the Debug window.
 * @param {number} [nowMs] Reference epoch ms.
 * @returns {Promise<{limits: object, usage: object, breaker: object, runCounts: object, nowMs: number}>} Guard status snapshot.
 */
export async function getAiGuardStatus(nowMs = Date.now()) {
 const rd = await filesGetJsonSafe(AI_GUARD_STATE_PATH);
 const st = normalizeState(rd.ok && !rd.missing ? rd.data : null, nowMs);
 return {
  limits: st.limits,
  usage: computeWindowUsage(st.events, nowMs),
  breaker: st.breaker,
  runCounts: { ...runCounts },
  nowMs
 };
}

/**
 * Update persistent AI rate-limiter caps from the Debug window.
 * @param {object} patch Partial or full `limits` object.
 * @returns {Promise<object>} Updated guard status snapshot.
 */
export async function updateAiGuardLimits(patch) {
 const nowMs = Date.now();
 await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
  const st = normalizeState(prev, nowMs);
  const p = patch && typeof patch === "object" ? patch : {};
  st.limits = normalizeAiLimits({
   perRun: { ...st.limits.perRun, ...(p.perRun || {}) },
   auto: { ...st.limits.auto, ...(p.auto || {}) },
   interactive: { ...st.limits.interactive, ...(p.interactive || {}) },
   circuitBreaker: { ...st.limits.circuitBreaker, ...(p.circuitBreaker || {}) }
  });
  return st;
 });
 return getAiGuardStatus(nowMs);
}

/**
 * Reset the circuit breaker and/or sliding-window counters from the Debug window.
 * @param {object} [opts] Reset flags (`resetBreaker`, `resetCounters`, `resetLimits`).
 * @returns {Promise<object>} Updated guard status snapshot.
 */
export async function resetAiGuard({ resetBreaker = true, resetCounters = false, resetLimits = false } = {}) {
 const nowMs = Date.now();
 await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
  const st = normalizeState(prev, nowMs);
  if (resetBreaker) {
   st.breaker = { consecutiveFailures: 0, openUntilMs: 0, reason: "", lastFailureKind: "", lastFailureAtMs: 0, tripCount: 0 };
  }
  if (resetCounters) {
   st.events = [];
   resetRunCounters();
  }
  if (resetLimits) {
   st.limits = normalizeAiLimits(DEFAULT_AI_LIMITS);
  }
  return st;
 });
 return getAiGuardStatus(nowMs);
}
