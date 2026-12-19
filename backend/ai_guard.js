/**
 * @file Persistent AI request rate limiter & per-model circuit breaker wrapping every `kin ask`, `kin tell`, `kin/flash`, and `kin/mid` call.
 */
import { filesGetJsonSafe, enqueueWrite } from "./kin_cli.js";
import { writeDebugLog } from "./debug_logger.js";

export const AI_GUARD_STATE_PATH = "state/ai_rate_limit.json";
const HOUR_MS = 3600_000;
const DAY_MS = 86_400_000;
const RETRY_SAFETY_MARGIN_MS = 5_000;
export const CALL_TYPES = ["kin_ask", "kin_tell", "kin_flash", "kin_mid"];

/** Balanced default rate-limiter & circuit-breaker caps (live-editable in the Debug window). */
export const DEFAULT_AI_LIMITS = {
 perRun: { autoAi: 8, autoTell: 6, interactiveAi: 4, interactiveTell: 4 },
 auto: {
  globalHour: 12, globalDay: 48,
  kin_flash: { hour: 10, day: 40 },
  kin_mid: { hour: 6, day: 24 },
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

function emptyBreakerSlot() {
 return {
  consecutiveFailures: 0,
  openUntilMs: 0,
  reason: "",
  lastFailureKind: "",
  lastFailureAtMs: 0,
  tripCount: 0
 };
}

function normalizeBreakerSlot(raw) {
 const br = raw && typeof raw === "object" ? raw : {};
 return {
  consecutiveFailures: Math.max(0, Math.round(Number(br.consecutiveFailures) || 0)),
  openUntilMs: Number.isFinite(Number(br.openUntilMs)) ? Number(br.openUntilMs) : 0,
  reason: String(br.reason || "").slice(0, 240),
  lastFailureKind: String(br.lastFailureKind || "").slice(0, 60),
  lastFailureAtMs: Number.isFinite(Number(br.lastFailureAtMs)) ? Number(br.lastFailureAtMs) : 0,
  tripCount: Math.max(0, Math.round(Number(br.tripCount) || 0))
 };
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
 const breakers = {};
 for (const k of CALL_TYPES) breakers[k] = emptyBreakerSlot();
 return {
  version: 2,
  limits: normalizeAiLimits(DEFAULT_AI_LIMITS),
  events: [],
  // Global credits breaker (HTTP 402); also retains backward-compatible fields for legacy state files.
  breaker: emptyBreakerSlot(),
  // Per-callType circuit breakers so failures on one model (e.g. kin_flash) never block kin_mid or kin_tell.
  breakers
 };
}

function normalizeState(raw, nowMs = Date.now()) {
 const base = defaultState();
 if (!raw || typeof raw !== "object") return base;
 const cutoff = nowMs - DAY_MS;
 const events = Array.isArray(raw.events)
  ? raw.events.filter((e) => e && Number.isFinite(e.t) && e.t >= cutoff && CALL_TYPES.includes(e.k))
  : [];
 const rawBreakers = raw.breakers && typeof raw.breakers === "object" ? raw.breakers : {};
 const breakers = {};
 for (const k of CALL_TYPES) breakers[k] = normalizeBreakerSlot(rawBreakers[k]);
 return {
  version: 2,
  limits: normalizeAiLimits(raw.limits),
  events: events.slice(-1000),
  breaker: normalizeBreakerSlot(raw.breaker),
  breakers
 };
}

/**
 * Compute sliding-window 1h and 24h usage counts across `auto` and `interactive` modes.
 * Excludes `kin_tell` from `auto.globalHour` / `auto.globalDay` so summary delivery never competes with AI-model caps.
 * @param {Array<{t: number, k: string, m: string}>} events Recorded call events.
 * @param {number} nowMs Current epoch ms.
 * @returns {{auto: object, interactive: object}} Usage snapshot.
 */
function computeWindowUsage(events, nowMs) {
 const hCut = nowMs - HOUR_MS;
 const mk = () => ({ globalHour: 0, globalDay: 0, kin_ask: { hour: 0, day: 0 }, kin_tell: { hour: 0, day: 0 }, kin_flash: { hour: 0, day: 0 }, kin_mid: { hour: 0, day: 0 } });
 const usage = { auto: mk(), interactive: mk() };
 for (const e of events) {
  const isInteractive = e.m === "interactive";
  const bucket = isInteractive ? usage.interactive : usage.auto;
  if (!bucket[e.k]) continue;
  const countInGlobal = isInteractive || e.k !== "kin_tell";
  if (countInGlobal) bucket.globalDay++;
  bucket[e.k].day++;
  if (e.t >= hCut) {
   if (countInGlobal) bucket.globalHour++;
   bucket[e.k].hour++;
  }
 }
 return usage;
}

/**
 * Compute actual remaining wait time until enough oldest events expire from a sliding window to drop below `cap`.
 * @param {Array<{t: number, k: string, m: string}>} events Recorded call events.
 * @param {object} opts Filter options (`mode`, `callType`, `windowMs`, `cap`, `excludeTellFromGlobal`, `nowMs`).
 * @returns {number} Wait duration in milliseconds (at least `RETRY_SAFETY_MARGIN_MS`).
 */
function computeWindowRetryAfterMs(events, { mode, callType = null, windowMs, cap, excludeTellFromGlobal = false, nowMs }) {
 if (cap <= 0) return windowMs;
 const cut = nowMs - windowMs;
 const times = [];
 for (const e of events) {
  if (!e || e.t < cut) continue;
  const eMode = e.m === "interactive" ? "interactive" : "auto";
  if (eMode !== mode) continue;
  if (callType) {
   if (e.k !== callType) continue;
  } else if (excludeTellFromGlobal && e.k === "kin_tell") {
   continue;
  }
  times.push(e.t);
 }
 if (times.length < cap) return RETRY_SAFETY_MARGIN_MS;
 times.sort((a, b) => a - b);
 const expireIdx = times.length - cap;
 const remaining = (times[expireIdx] + windowMs) - nowMs;
 return Math.max(RETRY_SAFETY_MARGIN_MS, remaining + RETRY_SAFETY_MARGIN_MS);
}

function formatRetryMins(ms) {
 const mins = Math.max(1, Math.ceil(ms / 60_000));
 return mins >= 60 ? `${Math.ceil(mins / 60)}h` : `${mins}m`;
}

/**
 * Check per-run caps, sliding-window hourly/daily limits, and global/per-model circuit breaker state before an AI/Kin call.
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

  // 1a. Global credits circuit breaker check (HTTP 402 pauses all models/modes)
  if (st.breaker.openUntilMs > nowMs) {
   const retryAfterMs = st.breaker.openUntilMs - nowMs;
   const isCredits = st.breaker.lastFailureKind === "credits_exhausted";
   if (isCredits || effMode === "auto") {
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

  // 1b. Per-model circuit breaker check (automated mode only; isolates e.g. kin_flash from kin_mid and kin_tell)
  const modelBreaker = st.breakers[callType];
  if (effMode === "auto" && modelBreaker && modelBreaker.openUntilMs > nowMs) {
   const retryAfterMs = modelBreaker.openUntilMs - nowMs;
   decision = {
    allowed: false,
    code: "AI_CIRCUIT_OPEN",
    reason: modelBreaker.reason || `${callType}_circuit_open`,
    retryAfterMs,
    userMessage: `Automated ${callType} calls are in cooldown (~${formatRetryMins(retryAfterMs)}) after repeated failures (${modelBreaker.reason || "error"}).`
   };
   return undefined;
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

  // 3. Sliding-window hourly & daily caps (kin_tell is excluded from auto.globalHour / auto.globalDay)
  const usage = computeWindowUsage(st.events, nowMs);
  const u = usage[effMode];
  const bLim = lim[effMode];
  const typeLim = bLim[callType] || { hour: 0, day: 0 };
  const checkGlobal = !(effMode === "auto" && isTell);
  let hitReason = null;
  let retryAfterMs = null;

  if (checkGlobal && u.globalHour >= bLim.globalHour) {
   hitReason = `${effMode}_global_hour (${u.globalHour}/${bLim.globalHour})`;
   retryAfterMs = computeWindowRetryAfterMs(st.events, { mode: effMode, windowMs: HOUR_MS, cap: bLim.globalHour, excludeTellFromGlobal: effMode === "auto", nowMs });
  } else if (checkGlobal && u.globalDay >= bLim.globalDay) {
   hitReason = `${effMode}_global_day (${u.globalDay}/${bLim.globalDay})`;
   retryAfterMs = computeWindowRetryAfterMs(st.events, { mode: effMode, windowMs: DAY_MS, cap: bLim.globalDay, excludeTellFromGlobal: effMode === "auto", nowMs });
  } else if (u[callType].hour >= typeLim.hour) {
   hitReason = `${effMode}_${callType}_hour (${u[callType].hour}/${typeLim.hour})`;
   retryAfterMs = computeWindowRetryAfterMs(st.events, { mode: effMode, callType, windowMs: HOUR_MS, cap: typeLim.hour, nowMs });
  } else if (u[callType].day >= typeLim.day) {
   hitReason = `${effMode}_${callType}_day (${u[callType].day}/${typeLim.day})`;
   retryAfterMs = computeWindowRetryAfterMs(st.events, { mode: effMode, callType, windowMs: DAY_MS, cap: typeLim.day, nowMs });
  }

  if (hitReason) {
   decision = {
    allowed: false,
    code: "AI_RATE_LIMITED",
    reason: hitReason,
    retryAfterMs,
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
 * Record the outcome of an AI/Kin call to update the global credits breaker or per-model circuit breaker.
 * Trips the global breaker immediately on `credits_exhausted` (HTTP 402), and tracks non-credit failures
 * independently per `callType` (`kin_flash`, `kin_mid`, `kin_ask`, `kin_tell`).
 * @param {object} opts Outcome metadata (`callType`, `mode`, `ok`, `errorKind`, `statusCode`, `message`, `nowMs`).
 * @returns {Promise<{tripped: boolean, openUntilMs: number}>} Updated breaker state.
 */
export async function recordAiOutcome({ callType, mode = "auto", ok = true, errorKind = "", statusCode = null, message = "", nowMs = Date.now() } = {}) {
 let tripped = false;
 let openUntilMs = 0;
 const targetKey = CALL_TYPES.includes(callType) ? callType : null;
 try {
  await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
   const st = normalizeState(prev, nowMs);
   if (ok) {
    let changed = false;
    if (targetKey && st.breakers[targetKey]) {
     const mb = st.breakers[targetKey];
     if (mb.consecutiveFailures > 0 || (mb.openUntilMs > 0 && mb.openUntilMs <= nowMs) || mb.reason) {
      mb.consecutiveFailures = 0;
      if (mb.openUntilMs <= nowMs) {
       mb.openUntilMs = 0;
       mb.reason = "";
       mb.lastFailureKind = "";
      }
      changed = true;
     }
    }
    if (st.breaker.openUntilMs <= nowMs && (st.breaker.consecutiveFailures > 0 || st.breaker.openUntilMs > 0 || st.breaker.reason)) {
     st.breaker.consecutiveFailures = 0;
     st.breaker.openUntilMs = 0;
     st.breaker.reason = "";
     st.breaker.lastFailureKind = "";
     changed = true;
    }
    return changed ? st : undefined;
   }
   if (errorKind === "bad_request") return undefined;

   const isCredits = errorKind === "credits_exhausted" || statusCode === 402;
   if (isCredits) {
    st.breaker.consecutiveFailures += 1;
    st.breaker.lastFailureKind = "credits_exhausted";
    st.breaker.lastFailureAtMs = nowMs;
    st.breaker.openUntilMs = nowMs + st.limits.circuitBreaker.creditsCooldownMs;
    st.breaker.reason = "HTTP 402 credits exhausted";
    st.breaker.tripCount += 1;
    tripped = true;
    openUntilMs = st.breaker.openUntilMs;
    return st;
   }

   // Non-credit failure: isolate to per-model breaker when callType is known
   const slot = targetKey ? st.breakers[targetKey] : st.breaker;
   slot.consecutiveFailures += 1;
   slot.lastFailureKind = errorKind || "error";
   slot.lastFailureAtMs = nowMs;
   if (slot.consecutiveFailures >= st.limits.circuitBreaker.maxConsecutiveFailures) {
    slot.openUntilMs = nowMs + st.limits.circuitBreaker.cooldownMs;
    slot.reason = `${targetKey ? `${targetKey}: ` : ""}${slot.consecutiveFailures} consecutive failures (${errorKind || message || "error"})`;
    slot.tripCount += 1;
    tripped = true;
    openUntilMs = slot.openUntilMs;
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
 * Load current AI rate-limiter usage counts, limits, and global/per-model circuit breaker status for the Debug window.
 * @param {number} [nowMs] Reference epoch ms.
 * @returns {Promise<{limits: object, usage: object, breaker: object, breakers: object, runCounts: object, nowMs: number}>} Guard status snapshot.
 */
export async function getAiGuardStatus(nowMs = Date.now()) {
 const rd = await filesGetJsonSafe(AI_GUARD_STATE_PATH);
 const st = normalizeState(rd.ok && !rd.missing ? rd.data : null, nowMs);
 return {
  limits: st.limits,
  usage: computeWindowUsage(st.events, nowMs),
  breaker: st.breaker,
  breakers: st.breakers,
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
 * Reset the global and per-model circuit breakers and/or sliding-window counters from the Debug window.
 * @param {object} [opts] Reset flags (`resetBreaker`, `resetCounters`, `resetLimits`).
 * @returns {Promise<object>} Updated guard status snapshot.
 */
export async function resetAiGuard({ resetBreaker = true, resetCounters = false, resetLimits = false } = {}) {
 const nowMs = Date.now();
 await enqueueWrite(AI_GUARD_STATE_PATH, (prev) => {
  const st = normalizeState(prev, nowMs);
  if (resetBreaker) {
   st.breaker = emptyBreakerSlot();
   for (const k of CALL_TYPES) st.breakers[k] = emptyBreakerSlot();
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
