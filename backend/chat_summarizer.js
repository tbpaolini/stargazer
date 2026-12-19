/**
 * @file Incremental AI chat summarizer (`kin/flash` / `kin/mid`), `finish_reason`-gated retry/fallback, backoff/circuit safety, AI shortening cascade, and `kin tell` memory slot manager.
 */
import { kinTell, kinAiChatCompletion, filesGetJson, enqueueWrite, debugLog } from "./kin_cli.js";
import { AiGuardError } from "./ai_guard.js";
import { writeDebugLog } from "./debug_logger.js";
import { isAiAssistantId } from "../screen/ai_assistants.js";
import { MAX_AI_MAX_TOKENS } from "../screen/shared_utils.js";
import {
 CHAT_INDEX_PATH,
 SUMMARY_SLOTS_PATH,
 chatStoragePath,
 deterministicSummaryKey,
 loadKinSettings,
 loadChatIndex,
 loadChatDoc,
 saveChatDoc
} from "./chat_store.js";

export const PRIMARY_SUMMARY_MODEL = "kin/flash";
export const FALLBACK_SUMMARY_MODEL = "kin/mid";
export const DEFAULT_FLASH_SUMMARY_TOKENS = 4000;
export const DEFAULT_MID_SUMMARY_TOKENS = 6000;
export const MAX_BATCH_INPUT_CHARS = 10000;
export const MAX_TELL_CHARS = 980;
const MAX_LENGTH_RETRIES = 2;
const BACKOFF_MINS = [15, 60, 360];
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Call Kindroid's OpenAI-compatible AI completion endpoint for summarization via `kinAiChatCompletion`.
 * @param {object} opts Model request parameters (`messagesPayload`, `model`, `maxTokens`, `noReasoning`, `returnMeta`, `mode`, `kinId`, `fetchFn`).
 * @returns {Promise<string|{text: string, finishReason: string|null, usage: object|null}>} Model output string or metadata envelope.
 */
export async function callSummaryModel({
 messagesPayload,
 model = PRIMARY_SUMMARY_MODEL,
 maxTokens = model === FALLBACK_SUMMARY_MODEL ? DEFAULT_MID_SUMMARY_TOKENS : DEFAULT_FLASH_SUMMARY_TOKENS,
 noReasoning = model === PRIMARY_SUMMARY_MODEL,
 returnMeta = false,
 mode = "auto",
 kinId = null,
 fetchFn = fetch
} = {}) {
 return kinAiChatCompletion({
  model,
  messages: messagesPayload,
  temperature: 0.25,
  maxTokens,
  noReasoning: model === PRIMARY_SUMMARY_MODEL && noReasoning === true,
  returnMeta,
  mode,
  scope: "chat_summary",
  kinId,
  timeoutMs: 30000,
  fetchFn
 });
}

/**
 * Execute a summary completion with `finish_reason === "length"` same-model 1.5x `max_tokens` retry
 * (up to `MAX_LENGTH_RETRIES` retries, clamped to `MAX_AI_MAX_TOKENS`). Non-length empty outputs fail
 * immediately without wasting same-model retries so callers can fall back once to `kin/mid`.
 * @param {object} opts Completion and retry options.
 * @returns {Promise<{text: string, finishReason: string|null, retries: number}>} Cleaned summary text and metadata.
 */
async function callSummaryWithLengthRetry({
 messagesPayload,
 model,
 baseMaxTokens,
 noReasoning,
 minLen = 15,
 mode = "auto",
 kinId = null,
 fetchFn = fetch
}) {
 let curMax = Math.max(500, Math.min(MAX_AI_MAX_TOKENS, Math.round(Number(baseMaxTokens) || (model === FALLBACK_SUMMARY_MODEL ? DEFAULT_MID_SUMMARY_TOKENS : DEFAULT_FLASH_SUMMARY_TOKENS))));
 for (let attempt = 0; attempt <= MAX_LENGTH_RETRIES; attempt++) {
  try {
   const res = await callSummaryModel({
    messagesPayload,
    model,
    maxTokens: curMax,
    noReasoning,
    returnMeta: true,
    mode,
    kinId,
    fetchFn
   });
   const cleaned = cleanSummaryText(res?.text);
   const finishReason = res?.finishReason || null;
   if (finishReason === "length" && attempt < MAX_LENGTH_RETRIES) {
    curMax = Math.min(MAX_AI_MAX_TOKENS, Math.round(curMax * 1.5));
    debugLog("summary_length_retry", { kinId, model, attempt: attempt + 1, nextMaxTokens: curMax });
    continue;
   }
   if (!cleaned || cleaned.length < minLen) {
    const e = new Error(`Summary output too short from ${model}${finishReason ? ` (finish_reason=${finishReason})` : ""}`);
    e.errorKind = "empty_response";
    e.finishReason = finishReason;
    throw e;
   }
   return { text: cleaned, finishReason, retries: attempt };
  } catch (err) {
   if (err?.errorKind === "empty_response" && err?.finishReason === "length" && attempt < MAX_LENGTH_RETRIES) {
    curMax = Math.min(MAX_AI_MAX_TOKENS, Math.round(curMax * 1.5));
    debugLog("summary_empty_length_retry", { kinId, model, attempt: attempt + 1, nextMaxTokens: curMax });
    continue;
   }
   throw err;
  }
 }
 const exhausted = new Error(`Summary exhausted length retries on ${model}`);
 exhausted.errorKind = "empty_response";
 exhausted.finishReason = "length";
 throw exhausted;
}

function cleanSummaryText(raw) {
 let s = String(raw || "").trim();
 s = s.replace(/^```(?:text|markdown)?\s*/i, "").replace(/\s*```$/i, "").trim();
 s = s.replace(/^(?:updated\s+)?summary\s*:\s*/i, "").trim();
 return s.replace(/\s+/g, " ").trim();
}

function cleanHardTruncate(text, limit = MAX_TELL_CHARS) {
 const s = cleanSummaryText(text);
 if (s.length <= limit) return s;
 const slice = s.slice(0, limit - 1);
 const sentCut = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("! "), slice.lastIndexOf("? "));
 if (sentCut >= Math.floor(limit * 0.6)) return slice.slice(0, sentCut + 1).trim();
 const wordCut = slice.lastIndexOf(" ");
 return (wordCut > 40 ? slice.slice(0, wordCut) : slice).replace(/[,;:\s]+$/, "") + "…";
}

function isNonFallbackError(err) {
 if (!err) return false;
 if (err instanceof AiGuardError) return true;
 const k = err.errorKind || "";
 return k === "credits_exhausted" || k === "rate_limited" || k === "server_error" || k === "timeout" || k === "auth";
}

/**
 * Partition unsummarized chat messages into bounded text batches while tracking each batch's last message metadata.
 * @param {Array<{id?: string, role: string, text: string, ts?: number}>} messages Unsummarized message slice.
 * @param {string} [kinName] Display name of the Kin.
 * @param {number} [maxChars] Maximum characters per formatted batch.
 * @returns {string[]} Formatted transcript batches (use `splitUnsummarizedBatchesWithMeta` for checkpoint tracking).
 */
export function splitUnsummarizedBatches(messages, kinName = "Kin", maxChars = MAX_BATCH_INPUT_CHARS) {
 return splitUnsummarizedBatchesWithMeta(messages, kinName, maxChars).map((b) => b.text);
}

function splitUnsummarizedBatchesWithMeta(messages, kinName = "Kin", maxChars = MAX_BATCH_INPUT_CHARS) {
 const safeMax = Math.max(500, Number(maxChars) || MAX_BATCH_INPUT_CHARS);
 const batches = [];
 let cur = "", lastId = null, lastTs = 0;
 for (const m of messages || []) {
  if (!m || typeof m !== "object") continue;
  const tsNum = Number(m.ts || 0);
  const d = tsNum ? new Date(tsNum) : null;
  const tsStr = d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 16).replace("T", " ") : "";
  const speaker = m.role === "user" ? "User" : kinName;
  const line = `${tsStr ? `[${tsStr}] ` : ""}${speaker}: ${String(m.text || "").replace(/\s+/g, " ").trim()}`;
  if (!cur) {
   cur = line.slice(0, safeMax);
   lastId = m.id || null;
   lastTs = tsNum;
  } else if (cur.length + 1 + line.length <= safeMax) {
   cur += "\n" + line;
   lastId = m.id || lastId;
   lastTs = tsNum || lastTs;
  } else {
   batches.push({ text: cur, lastMsgId: lastId, lastMsgTs: lastTs });
   cur = line.slice(0, safeMax);
   lastId = m.id || null;
   lastTs = tsNum;
  }
 }
 if (cur) batches.push({ text: cur, lastMsgId: lastId, lastMsgTs: lastTs });
 return batches;
}

function buildBatchPrompt({ kinName, chatTitle, previousSummary, batchText }) {
 const sys =
  "Summarize this Stargazer astronomy app conversation as ONE dense, complete plain-text paragraph (650-900 chars, strictly <=950 chars) for the Kin's working memory. Preserve celestial objects, dates/times, locations, plans, and user preferences. Merge any Previous Summary cleanly with New Messages. Output ONLY the plain paragraph—no markdown, no bullets, no title or prefix.";
 const user = [
  `Kin: ${kinName} | Thread: ${chatTitle || "Main Chat"}`,
  previousSummary ? `Previous Summary: ${previousSummary}` : "Previous Summary: (none)",
  `New Messages:\n${batchText}`
 ].join("\n\n");
 return [{ role: "system", content: sys }, { role: "user", content: user }];
}

function buildShortenPrompt(text, targetChars) {
 return [
  {
   role: "system",
   content: `Condense this Stargazer memory summary into ONE complete plain-text paragraph strictly under ${targetChars} characters (hard max ${MAX_TELL_CHARS}). Keep all key celestial objects, locations, plans, and preferences. Output ONLY the condensed paragraph with no prefix or markdown.`
  },
  { role: "user", content: text }
 ];
}

/**
 * Shorten an oversized summary via AI cascade (`1x kin/flash` -> up to `2x kin/mid`, or `2x kin/mid` when sticky/selected)
 * using configured generous `max_tokens`, `flashNoReasoning`, and `finish_reason === "length"` retry before clean hard truncation.
 * @param {string} text Candidate summary text.
 * @param {object} [opts] Execution options (`mode`, `kinId`, `fetchFn`, `stickyModel`, `flashMaxTokens`, `midMaxTokens`, `flashNoReasoning`).
 * @returns {Promise<{text: string, attempts: number, truncated: boolean}>} Bounded summary under `MAX_TELL_CHARS`.
 */
export async function shortenSummaryCascade(text, {
 mode = "auto",
 kinId = null,
 fetchFn = fetch,
 stickyModel = PRIMARY_SUMMARY_MODEL,
 flashMaxTokens = DEFAULT_FLASH_SUMMARY_TOKENS,
 midMaxTokens = DEFAULT_MID_SUMMARY_TOKENS,
 flashNoReasoning = true
} = {}) {
 let cur = cleanSummaryText(text);
 if (cur.length <= MAX_TELL_CHARS) return { text: cur, attempts: 0, truncated: false };

 const plan = stickyModel === FALLBACK_SUMMARY_MODEL
  ? [
    { model: FALLBACK_SUMMARY_MODEL, target: 880 },
    { model: FALLBACK_SUMMARY_MODEL, target: 820 }
   ]
  : [
    { model: PRIMARY_SUMMARY_MODEL, target: 900 },
    { model: FALLBACK_SUMMARY_MODEL, target: 880 },
    { model: FALLBACK_SUMMARY_MODEL, target: 820 }
   ];
 let attempts = 0;
 for (const step of plan) {
  attempts++;
  const isFlash = step.model === PRIMARY_SUMMARY_MODEL;
  try {
   const res = await callSummaryWithLengthRetry({
    messagesPayload: buildShortenPrompt(cur, step.target),
    model: step.model,
    baseMaxTokens: isFlash ? flashMaxTokens : midMaxTokens,
    noReasoning: isFlash && flashNoReasoning === true,
    minLen: 20,
    mode,
    kinId,
    fetchFn
   });
   if (res?.text && res.text.length >= 20) {
    cur = res.text;
    if (cur.length <= MAX_TELL_CHARS) return { text: cur, attempts, truncated: false };
   }
  } catch (err) {
   if (isNonFallbackError(err)) break;
  }
 }
 return { text: cleanHardTruncate(cur, MAX_TELL_CHARS), attempts, truncated: true };
}

async function repairIndexToUpToDate(kinId, chatId, shardPath = null, extra = {}) {
 const chatKey = `${kinId}::${chatId}`;
 await enqueueWrite(CHAT_INDEX_PATH, (prev) => {
  if (!prev || typeof prev !== "object" || !prev.chats || !Object.hasOwn(prev.chats, chatKey)) return undefined;
  const ex = prev.chats[chatKey];
  if (Number(ex.unsummarizedCount || 0) === 0 && Number(ex.unsummarizedChars || 0) === 0 && !Object.keys(extra).length) return undefined;
  prev.updatedAtMs = Date.now();
  prev.chats[chatKey] = {
   ...ex,
   ...(shardPath ? { filePath: shardPath } : {}),
   unsummarizedCount: 0,
   unsummarizedChars: 0,
   summaryFailCount: 0,
   summaryNextRetryAtMs: null,
   summaryPaused: false,
   ...extra
  };
  return prev;
 });
}

async function recordSummaryFailure(kinId, chatId, doc, err, nowMs, extraIndexFields = {}) {
 const chatKey = `${kinId}::${chatId}`;
 const prevFails = Number(doc?.summaryFailCount || 0);
 const nextFails = prevFails + 1;
 const isCredits = err?.errorKind === "credits_exhausted" || err?.statusCode === 402;
 const isGuard = err instanceof AiGuardError;
 // Escalate backoff for all failures (including AiGuardError) and pause after repeated failures
 const paused = nextFails > BACKOFF_MINS.length;
 const backoffMs = BACKOFF_MINS[Math.min(nextFails - 1, BACKOFF_MINS.length - 1)] * 60_000;
 const delayMs = paused
  ? null
  : isGuard
  ? Math.max(Number(err.retryAfterMs || 0), backoffMs)
  : isCredits
  ? Math.max(60 * 60_000, backoffMs)
  : backoffMs;
 const nextRetryAtMs = paused ? null : nowMs + delayMs;
 const errMsg = String(err?.message || "Summarization failed").slice(0, 240);

 if (doc) {
  const shardPath = doc.filePath || chatStoragePath(kinId, chatId);
  try {
   await enqueueWrite(shardPath, (fresh) => {
    if (!fresh || typeof fresh !== "object") return undefined;
    return {
     ...fresh,
     summaryFailCount: nextFails,
     summaryNextRetryAtMs: nextRetryAtMs,
     summaryPaused: paused,
     summaryLastError: errMsg
    };
   });
  } catch {}
 }
 try {
  await enqueueWrite(CHAT_INDEX_PATH, (prev) => {
   if (!prev || typeof prev !== "object" || !prev.chats || !Object.hasOwn(prev.chats, chatKey)) return undefined;
   prev.updatedAtMs = nowMs;
   prev.chats[chatKey] = {
    ...prev.chats[chatKey],
    ...extraIndexFields,
    summaryFailCount: nextFails,
    summaryNextRetryAtMs: nextRetryAtMs,
    summaryPaused: paused,
    summaryLastError: errMsg
   };
   return prev;
  });
 } catch {}
 await writeDebugLog(["chat_summary", "errors"], paused ? "summary_paused" : "summary_backoff", {
  status: "error",
  kin_id: kinId,
  params: { chatId, failCount: nextFails, paused, nextRetryAtMs, delayMs, errorKind: err?.errorKind || err?.code || null },
  error: errMsg
 });
}

function findDeltaStartIndex(messages, doc) {
 if (!Array.isArray(messages) || !messages.length) return 0;
 if (doc.summarizedUpToMsgId) {
  const idx = messages.findIndex((m) => m && m.id === doc.summarizedUpToMsgId);
  if (idx >= 0) return idx + 1;
 }
 const upToTs = Number(doc.summarizedUpToTs || 0);
 if (upToTs > 0) {
  const idx = messages.findIndex((m) => m && Number(m.ts || 0) > upToTs);
  return idx >= 0 ? idx : messages.length;
 }
 return 0;
}

/**
 * Incrementally summarize unsummarized messages for one chat thread with timestamp-fallback checkpointing,
 * per-batch persistence, `finish_reason`-gated retry/fallback, AI shortening cascade, cached `pendingSummary`
 * on `kinTell` failure (synced with `kin_chat/index.json`), and escalating backoff.
 * @param {object} opts Summarization job options (`kinId`, `chatId`, `kinName`, `force`, `nowMs`, `fetchFn`, `tellFn`).
 * @returns {Promise<object>} Summarization result metadata.
 */
export async function summarizeChatIncremental({
 kinId,
 chatId,
 kinName = "Kin",
 force = false,
 nowMs = Date.now(),
 fetchFn = fetch,
 tellFn = kinTell
} = {}) {
 if (!kinId || !chatId) return { ok: false, skipped: true, reason: "missing_ids" };
 if (isAiAssistantId(kinId)) return { ok: true, skipped: true, reason: "ai_assistant" };
 const settings = await loadKinSettings();
 if (!force && !settings.summarization.enabled) return { ok: true, skipped: true, reason: "disabled" };

 const doc = await loadChatDoc(kinId, chatId);
 if (!doc || !Array.isArray(doc.messages) || doc.messages.length === 0) {
  await repairIndexToUpToDate(kinId, chatId);
  return { ok: true, skipped: true, reason: "empty" };
 }

 if (!force) {
  if (doc.summaryPaused) return { ok: true, skipped: true, reason: "paused" };
  if (Number.isFinite(Number(doc.summaryNextRetryAtMs)) && Number(doc.summaryNextRetryAtMs) > nowMs) {
   return { ok: true, skipped: true, reason: "backoff" };
  }
 }

 const mode = force ? "interactive" : "auto";
 const shardPath = doc.filePath || chatStoragePath(kinId, chatId);
 const key = deterministicSummaryKey(kinId, chatId);
 const chatKey = `${kinId}::${chatId}`;
 const startIdx = findDeltaStartIndex(doc.messages, doc);
 const delta = doc.messages.slice(startIdx);

 const configuredModel = settings.summarization.model === FALLBACK_SUMMARY_MODEL ? FALLBACK_SUMMARY_MODEL : PRIMARY_SUMMARY_MODEL;
 const flashMaxTokens = settings.summarization.flashMaxTokens || DEFAULT_FLASH_SUMMARY_TOKENS;
 const midMaxTokens = settings.summarization.midMaxTokens || DEFAULT_MID_SUMMARY_TOKENS;
 const flashNoReasoning = settings.summarization.flashNoReasoning !== false;

 // Check if we have a cached pendingSummary from a previous kinTell failure (avoids re-paying AI!)
 let activeModel = configuredModel;
 let finalText = "";
 let summarizedUpToId = null;
 let summarizedUpToTs = Number(doc.summarizedUpToTs || 0);
 let batchesCount = 0;
 let reusedPending = false;

 if (doc.pendingSummary?.text && !delta.length) {
  finalText = cleanSummaryText(doc.pendingSummary.text);
  summarizedUpToId = doc.pendingSummary.upToMsgId || doc.summarizedUpToMsgId || null;
  summarizedUpToTs = Number(doc.pendingSummary.upToTs || doc.summarizedUpToTs || 0);
  activeModel = doc.pendingSummary.model || configuredModel;
  reusedPending = true;
 } else if (!delta.length) {
  if (doc.unsummarizedCount > 0 || doc.unsummarizedChars > 0) {
   doc.unsummarizedCount = 0;
   doc.unsummarizedChars = 0;
   doc.summaryFailCount = 0;
   doc.summaryNextRetryAtMs = null;
   doc.summaryPaused = false;
   await saveChatDoc(doc);
  } else {
   await repairIndexToUpToDate(kinId, chatId, shardPath);
  }
  return { ok: true, skipped: true, reason: "up_to_date" };
 } else {
  // Roll sequentially through bounded transcript batches, persisting checkpoint after EACH batch
  const batches = splitUnsummarizedBatchesWithMeta(delta, kinName, MAX_BATCH_INPUT_CHARS);
  batchesCount = batches.length;
  let runningSummary = String(doc.pendingSummary?.text || doc.summaryText || "").trim();

  for (let bi = 0; bi < batches.length; bi++) {
   const batch = batches[bi];
   const messagesPayload = buildBatchPrompt({
    kinName,
    chatTitle: doc.title || "Main Chat",
    previousSummary: runningSummary,
    batchText: batch.text
   });
   let out;
   try {
    const isFlash = activeModel === PRIMARY_SUMMARY_MODEL;
    const res = await callSummaryWithLengthRetry({
     messagesPayload,
     model: activeModel,
     baseMaxTokens: isFlash ? flashMaxTokens : midMaxTokens,
     noReasoning: isFlash && flashNoReasoning,
     minLen: 15,
     mode,
     kinId,
     fetchFn
    });
    out = res.text;
   } catch (err) {
    // Non-length empty/failure on kin/flash falls back once to kin/mid; length exhaustion or guard/network errors go straight to backoff
    if (activeModel === PRIMARY_SUMMARY_MODEL && !isNonFallbackError(err) && err?.finishReason !== "length") {
     debugLog("summary_model_fallback", { kinId, chatId, finishReason: err?.finishReason || null, err: err?.message });
     activeModel = FALLBACK_SUMMARY_MODEL;
     try {
      const fbRes = await callSummaryWithLengthRetry({
       messagesPayload,
       model: activeModel,
       baseMaxTokens: midMaxTokens,
       noReasoning: false,
       minLen: 15,
       mode,
       kinId,
       fetchFn
      });
      out = fbRes.text;
     } catch (err2) {
      await recordSummaryFailure(kinId, chatId, doc, err2, nowMs);
      throw err2;
     }
    } else {
     await recordSummaryFailure(kinId, chatId, doc, err, nowMs);
     throw err;
    }
   }
   runningSummary = out;
   summarizedUpToId = batch.lastMsgId || summarizedUpToId;
   summarizedUpToTs = batch.lastMsgTs || summarizedUpToTs;

   // Persist intermediate batch checkpoint so subsequent failures never re-summarize completed batches
   if (bi < batches.length - 1) {
    await enqueueWrite(shardPath, (fresh) => {
     const base = fresh && typeof fresh === "object" && Array.isArray(fresh.messages) ? fresh : doc;
     return {
      ...base,
      summaryText: runningSummary,
      summarizedUpToMsgId: summarizedUpToId,
      summarizedUpToTs
     };
    });
   }
  }

  const shortened = await shortenSummaryCascade(runningSummary, {
   mode,
   kinId,
   fetchFn,
   stickyModel: activeModel,
   flashMaxTokens,
   midMaxTokens,
   flashNoReasoning
  });
  finalText = shortened.text;
 }

 // Guard against resurrection: if the subject chat was deleted while the AI call was in flight, retract and abort
 const latestIdx = await loadChatIndex();
 if (chatId !== "main" && !Object.hasOwn(latestIdx.chats || {}, chatKey)) {
  try { await tellFn("", { kinId, key, ttlHours: 0 }); } catch {}
  return { ok: true, skipped: true, reason: "deleted_during_summary" };
 }

 const ttlHours = Math.max(1, Math.min(168, Number(settings.summarization.ttlHours) || 12));
 const tellRes = await tellFn(finalText, { kinId, key, ttlHours, reachOut: null, mode });
 if (!tellRes?.ok) {
  // Persist generated summary as pendingSummary + advance checkpoint & sync index counts so retries only call kinTell!
  let pendingUnsumCount = 1;
  let pendingUnsumChars = 0;
  await enqueueWrite(shardPath, (fresh) => {
   const base = fresh && typeof fresh === "object" && Array.isArray(fresh.messages) ? fresh : doc;
   const upIdx = summarizedUpToId ? base.messages.findIndex((m) => m && m.id === summarizedUpToId) : -1;
   const trailing = upIdx >= 0 ? base.messages.slice(upIdx + 1) : base.messages.filter((m) => Number(m?.ts || 0) > summarizedUpToTs);
   pendingUnsumCount = Math.max(1, trailing.length);
   pendingUnsumChars = trailing.reduce((s, m) => s + String(m?.text || "").length, 0);
   return {
    ...base,
    summaryText: finalText,
    summarizedUpToMsgId: summarizedUpToId,
    summarizedUpToTs,
    pendingSummary: { text: finalText, upToMsgId: summarizedUpToId, upToTs: summarizedUpToTs, generatedAtMs: nowMs, model: activeModel },
    unsummarizedCount: pendingUnsumCount,
    unsummarizedChars: pendingUnsumChars
   };
  });
  let tellErr;
  if (tellRes?.blocked) {
   tellErr = new AiGuardError(tellRes.errorKind || "AI_RATE_LIMITED", tellRes.stderr || "kin tell blocked by AI guard", {
    callType: "kin_tell",
    mode,
    retryAfterMs: tellRes.retryAfterMs ?? null
   });
  } else {
   tellErr = new Error(tellRes?.stderr || `kin tell failed (${tellRes?.code ?? "?"})`);
   tellErr.statusCode = tellRes?.statusCode ?? null;
   tellErr.errorKind = tellRes?.errorKind || "tell_failed";
  }
  await recordSummaryFailure(kinId, chatId, doc, tellErr, nowMs, {
   unsummarizedCount: pendingUnsumCount,
   unsummarizedChars: pendingUnsumChars
  });
  throw tellErr;
 }

 // Atomically update active memory slots for this Kin and evict oldest entries beyond maxSlotsPerKin
 const maxSlots = Math.max(1, Math.min(10, Number(settings.summarization.maxSlotsPerKin) || 3));
 const toEvict = [];
 if (!FORBIDDEN_KEYS.has(String(kinId))) {
  await enqueueWrite(SUMMARY_SLOTS_PATH, (prev) => {
   const byKin = prev && typeof prev === "object" && prev.byKin && typeof prev.byKin === "object" ? { ...prev.byKin } : {};
   const kinSlots = Object.hasOwn(byKin, kinId) && Array.isArray(byKin[kinId]) ? byKin[kinId] : [];
   const filtered = kinSlots.filter((s) => s && s.key !== key && s.chatKey !== chatKey);
   filtered.push({ key, chatKey, updatedAtMs: nowMs });
   while (filtered.length > maxSlots) {
    const oldest = filtered.shift();
    if (oldest?.key && oldest.key !== key) toEvict.push(oldest.key);
   }
   byKin[kinId] = filtered;
   return { version: 1, byKin };
  });
 }

 const evictedKeys = [];
 for (const oldKey of toEvict) {
  try {
   await tellFn("", { kinId, key: oldKey, ttlHours: 0 });
   evictedKeys.push(oldKey);
  } catch (err) {
   debugLog("slot_evict_err", { kinId, key: oldKey, error: err?.message });
  }
 }

 // Merge final checkpoint & summary record into chat shard (preserving messages sent during the AI call)
 const summaryRecord = {
  id: `sum_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
  text: finalText,
  generatedAtMs: nowMs,
  upToMsgId: summarizedUpToId,
  upToTs: summarizedUpToTs,
  model: activeModel,
  length: finalText.length
 };
 let mergedDoc = null;
 await enqueueWrite(shardPath, (fresh) => {
  const base = fresh && typeof fresh === "object" && Array.isArray(fresh.messages) ? fresh : doc;
  const upIdx = summarizedUpToId ? base.messages.findIndex((m) => m && m.id === summarizedUpToId) : -1;
  const trailing = upIdx >= 0
   ? base.messages.slice(upIdx + 1)
   : (summarizedUpToTs > 0 ? base.messages.filter((m) => Number(m?.ts || 0) > summarizedUpToTs) : []);
  const prevSummaries = Array.isArray(base.summaries) ? base.summaries : [];
  mergedDoc = {
   ...base,
   version: 2,
   kinId,
   chatId,
   filePath: shardPath,
   summaryText: finalText,
   summaries: [...prevSummaries, summaryRecord],
   pendingSummary: null,
   summarizedUpToMsgId: summarizedUpToId,
   summarizedUpToTs,
   summarizedAtMs: nowMs,
   summaryFailCount: 0,
   summaryNextRetryAtMs: null,
   summaryPaused: false,
   summaryLastError: "",
   unsummarizedCount: trailing.length,
   unsummarizedChars: trailing.reduce((s, m) => s + String(m?.text || "").length, 0)
  };
  return mergedDoc;
 });
 if (mergedDoc) {
  await enqueueWrite(CHAT_INDEX_PATH, (prev) => {
   const cur = prev && typeof prev === "object" && prev.chats ? prev : { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} };
   const existing = Object.hasOwn(cur.chats, chatKey) ? cur.chats[chatKey] : {};
   cur.updatedAtMs = Date.now();
   cur.chats[chatKey] = {
    ...existing,
    kinId,
    chatId,
    filePath: shardPath,
    kind: mergedDoc.kind || (chatId === "main" ? "main" : "subject"),
    title: String(mergedDoc.title || existing.title || (chatId === "main" ? "Main Chat" : chatId)),
    messageCount: mergedDoc.messages.length,
    unsummarizedCount: mergedDoc.unsummarizedCount,
    unsummarizedChars: mergedDoc.unsummarizedChars,
    summarizedAtMs: nowMs,
    summaryFailCount: 0,
    summaryNextRetryAtMs: null,
    summaryPaused: false
   };
   return cur;
  });
 }

 return {
  ok: true,
  skipped: false,
  reusedPending,
  modelUsed: activeModel,
  batches: batchesCount,
  key,
  evictedKeys,
  summaryLength: finalText.length
 };
}

/**
 * Sweep idle or checkpoint-ready unsummarized chats during cron or wake runs, honoring backoff & pause state.
 * @param {object} [opts] Sweep configuration (`nowMs`, `fetchFn`, `tellFn`, `maxPerSweep`).
 * @returns {Promise<{processed: number, errors: number}>} Sweep counts.
 */
export async function sweepIdleChatsForSummary({ nowMs = Date.now(), fetchFn = fetch, tellFn = kinTell, maxPerSweep = 5 } = {}) {
 const settings = await loadKinSettings();
 if (!settings.summarization.enabled) return { processed: 0, errors: 0 };
 const idx = await loadChatIndex();
 const idleMs = settings.summarization.inactivityMinutes * 60000;
 const maxMsgs = settings.summarization.checkpointMessages;
 const maxChars = settings.summarization.checkpointChars;

 const candidates = Object.values(idx.chats)
  .filter((c) => c && !isAiAssistantId(c.kinId) && !c.summaryPaused && c.unsummarizedCount > 0 &&
   !(Number.isFinite(Number(c.summaryNextRetryAtMs)) && Number(c.summaryNextRetryAtMs) > nowMs) && (
    nowMs - Number(c.lastMessageAtMs || 0) >= idleMs ||
    c.unsummarizedCount >= maxMsgs ||
    Number(c.unsummarizedChars || 0) >= maxChars
   ))
  .sort((a, b) => Number(a.lastMessageAtMs || 0) - Number(b.lastMessageAtMs || 0))
  .slice(0, maxPerSweep);

 const cachedKins = await filesGetJson("cache/kins.json");
 const kinNameById = new Map((Array.isArray(cachedKins?.kins) ? cachedKins.kins : []).map((k) => [String(k.id), String(k.name || "Kin")]));

 let processed = 0, errors = 0;
 for (const c of candidates) {
  try {
   const kinName = kinNameById.get(String(c.kinId)) || "Kin";
   const r = await summarizeChatIncremental({ kinId: c.kinId, chatId: c.chatId, kinName, force: false, nowMs, fetchFn, tellFn });
   if (!r.skipped) processed++;
  } catch (err) {
   errors++;
   debugLog("sweep_summary_err", { kinId: c.kinId, chatId: c.chatId, error: err?.message });
   if (err instanceof AiGuardError) break;
  }
 }
 return { processed, errors };
}

/**
 * Compute the earliest `kin end --next` wake ISO timestamp needed for unsummarized idle chats,
 * skipping paused chats and respecting failure backoff timestamps.
 * @param {object|null} index Loaded `kin_chat/index.json` object.
 * @param {object|null} settings Normalized `kin_settings.json` object.
 * @param {number} [nowMs] Current epoch ms.
 * @returns {string|null} Earliest ISO timestamp or null if no wake is needed.
 */
export function getEarliestSummaryWakeIso(index, settings, nowMs = Date.now()) {
 if (!settings?.summarization?.enabled || !index?.chats) return null;
 const idleMs = Math.max(60000, Number(settings.summarization.inactivityMinutes || 15) * 60000);
 let minMs = Infinity;
 for (const c of Object.values(index.chats)) {
  if (!c || isAiAssistantId(c.kinId) || c.summaryPaused || !(Number(c.unsummarizedCount) > 0) || !Number.isFinite(Number(c.lastMessageAtMs))) continue;
  const retryMs = Number(c.summaryNextRetryAtMs);
  const dueMs = Number.isFinite(retryMs) && retryMs > 0
   ? Math.max(retryMs, Number(c.lastMessageAtMs) + idleMs)
   : Number(c.lastMessageAtMs) + idleMs;
  if (dueMs < minMs) minMs = dueMs;
 }
 return Number.isFinite(minMs) ? new Date(Math.max(nowMs + 120000, minMs)).toISOString() : null;
}
