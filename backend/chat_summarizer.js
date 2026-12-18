/**
 * @file Incremental AI chat summarizer (`kin/flash` -> `kin/mid` fallback) and `kin tell` memory slot manager.
 */
import { kinTell, filesGetJson, enqueueWrite, debugLog } from "./kin_cli.js";
import { isAiAssistantId } from "../screen/ai_assistants.js";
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

/* -------------------------------------------------------------------------- */
/* Constants & Model Invocation                                               */
/* -------------------------------------------------------------------------- */

export const PRIMARY_SUMMARY_MODEL = "kin/flash";
export const FALLBACK_SUMMARY_MODEL = "kin/mid";
export const MAX_BATCH_INPUT_CHARS = 10000;
export const MAX_TELL_CHARS = 980;

/**
 * Call Kindroid's OpenAI-compatible AI completion endpoint for summarization.
 * @param {object} opts Model request parameters.
 * @param {Array<{role: string, content: string}>} opts.messagesPayload Chat completion messages.
 * @param {string} [opts.model] Model name (`kin/flash` or `kin/mid`).
 * @param {Function} [opts.fetchFn] Fetch implementation.
 * @returns {Promise<string>} Model text output.
 */
export async function callSummaryModel({ messagesPayload, model = PRIMARY_SUMMARY_MODEL, fetchFn = fetch } = {}) {
  if (process.env.KIN_MOCK && fetchFn === fetch && !process.env.KIN_API) {
    return process.env.KIN_MOCK_AI || "Discussed tonight's celestial targets, visibility conditions, and observing plans in Stargazer.";
  }
  const baseUrl = String(process.env.KIN_API || "https://api.kinusercontent.com").replace(/\/+$/, "");
  const token = process.env.KIN_TOKEN || "";
  const res = await fetchFn(`${baseUrl}/ai/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify({
      model,
      messages: messagesPayload,
      temperature: 0.3,
      max_tokens: 450
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) {
    throw new Error(`AI summary ${model} HTTP ${res.status}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error(`Empty response from ${model}`);
  }
  return content.trim();
}

/**
 * Partition unsummarized chat messages into bounded text batches so large histories fit comfortably in context.
 * @param {Array<{role: string, text: string, ts?: number}>} messages Unsummarized message slice.
 * @param {string} [kinName] Display name of the Kin.
 * @param {number} [maxChars] Maximum characters per formatted batch.
 * @returns {string[]} Formatted transcript batches.
 */
export function splitUnsummarizedBatches(messages, kinName = "Kin", maxChars = MAX_BATCH_INPUT_CHARS) {
  const safeMax = Math.max(500, Number(maxChars) || MAX_BATCH_INPUT_CHARS);
  const batches = [];
  let cur = "";
  for (const m of messages || []) {
    if (!m || typeof m !== "object") continue;
    const d = m.ts ? new Date(Number(m.ts)) : null;
    const tsStr = d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 16).replace("T", " ") : "";
    const speaker = m.role === "user" ? "User" : kinName;
    const line = `${tsStr ? `[${tsStr}] ` : ""}${speaker}: ${String(m.text || "").replace(/\s+/g, " ").trim()}`;
    if (!cur) {
      cur = line.slice(0, safeMax);
    } else if (cur.length + 1 + line.length <= safeMax) {
      cur += "\n" + line;
    } else {
      batches.push(cur);
      cur = line.slice(0, safeMax);
    }
  }
  if (cur) batches.push(cur);
  return batches;
}

/* -------------------------------------------------------------------------- */
/* Incremental Checkpointing & Slot Eviction                                  */
/* -------------------------------------------------------------------------- */

function buildBatchPrompt({ kinName, chatTitle, previousSummary, batchText }) {
  const sys =
    "Summarize this Stargazer stargazing app chat as one dense, factual plain-text paragraph (700-900 chars max, hard limit 950 chars) for the Kin's working memory. Include celestial objects, events, locations, plans, and user preferences discussed. Combine any prior summary cleanly with the new messages; no markdown or bullets.";
  const user = [
    `Kin: ${kinName} | Chat Thread: ${chatTitle || "Main Chat"}`,
    previousSummary ? `Previous Summary: ${previousSummary}` : "Previous Summary: (none)",
    `New Messages:\n${batchText}`
  ].join("\n\n");
  return [{ role: "system", content: sys }, { role: "user", content: user }];
}

/**
 * Incrementally summarize unsummarized messages for one chat thread, falling back from `kin/flash`
 * to `kin/mid` if needed, pushing via `kin tell`, and evicting oldest summary slots over the limit.
 * @param {object} opts Summarization job options.
 * @param {string} opts.kinId Kin identifier.
 * @param {string} opts.chatId Chat identifier.
 * @param {string} [opts.kinName] Kin display name.
 * @param {boolean} [opts.force] Run even if auto-summarization is disabled in settings.
 * @param {number} [opts.nowMs] Reference epoch milliseconds.
 * @param {Function} [opts.fetchFn] Custom fetch for AI completion endpoint.
 * @param {Function} [opts.tellFn] Custom `kinTell` implementation.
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
    return { ok: true, skipped: true, reason: "empty" };
  }

  let startIdx = 0;
  if (doc.summarizedUpToMsgId) {
    const idx = doc.messages.findIndex((m) => m && m.id === doc.summarizedUpToMsgId);
    if (idx >= 0) startIdx = idx + 1;
  }
  const delta = doc.messages.slice(startIdx);
  if (!delta.length) {
    if (doc.unsummarizedCount > 0 || doc.unsummarizedChars > 0) {
      doc.unsummarizedCount = 0;
      doc.unsummarizedChars = 0;
      await saveChatDoc(doc);
    }
    return { ok: true, skipped: true, reason: "up_to_date" };
  }

  // Roll sequentially through bounded transcript batches, sticking on `kin/mid` if `kin/flash` fails
  const batches = splitUnsummarizedBatches(delta, kinName, MAX_BATCH_INPUT_CHARS);
  let activeModel = PRIMARY_SUMMARY_MODEL;
  let runningSummary = String(doc.summaryText || "").trim();

  for (const batchText of batches) {
    const messagesPayload = buildBatchPrompt({
      kinName,
      chatTitle: doc.title || "Main Chat",
      previousSummary: runningSummary,
      batchText
    });
    try {
      runningSummary = await callSummaryModel({ messagesPayload, model: activeModel, fetchFn });
    } catch (err) {
      if (activeModel === PRIMARY_SUMMARY_MODEL) {
        debugLog("summary_model_fallback", { kinId, chatId, err: err?.message });
        activeModel = FALLBACK_SUMMARY_MODEL;
        runningSummary = await callSummaryModel({ messagesPayload, model: activeModel, fetchFn });
      } else {
        throw err;
      }
    }
  }

  const finalText = String(runningSummary || "").replace(/\s+/g, " ").trim().slice(0, MAX_TELL_CHARS);
  const key = deterministicSummaryKey(kinId, chatId);
  const chatKey = `${kinId}::${chatId}`;

  // Guard against resurrection: if the subject chat was deleted while the AI call was in flight, retract and abort
  const latestIdx = await loadChatIndex();
  if (chatId !== "main" && !latestIdx.chats?.[chatKey]) {
    try { await tellFn("", { kinId, key, ttlHours: 0 }); } catch {}
    return { ok: true, skipped: true, reason: "deleted_during_summary" };
  }

  const ttlHours = Math.max(1, Math.min(168, Number(settings.summarization.ttlHours) || 12));
  const tellRes = await tellFn(finalText, { kinId, key, ttlHours, reachOut: null });
  if (!tellRes?.ok) {
    throw new Error(tellRes?.stderr || `kin tell failed (${tellRes?.code ?? "?"})`);
  }

  // Atomically update active memory slots for this Kin and evict oldest entries beyond maxSlotsPerKin
  const maxSlots = Math.max(1, Math.min(10, Number(settings.summarization.maxSlotsPerKin) || 3));
  const toEvict = [];
  await enqueueWrite(SUMMARY_SLOTS_PATH, (prev) => {
    const byKin = prev && typeof prev === "object" && prev.byKin && typeof prev.byKin === "object" ? { ...prev.byKin } : {};
    const kinSlots = Array.isArray(byKin[kinId]) ? byKin[kinId] : [];
    const filtered = kinSlots.filter((s) => s && s.key !== key && s.chatKey !== chatKey);
    filtered.push({ key, chatKey, updatedAtMs: nowMs });
    while (filtered.length > maxSlots) {
      const oldest = filtered.shift();
      if (oldest?.key && oldest.key !== key) toEvict.push(oldest.key);
    }
    byKin[kinId] = filtered;
    return { version: 1, byKin };
  });

  const evictedKeys = [];
  for (const oldKey of toEvict) {
    try {
      await tellFn("", { kinId, key: oldKey, ttlHours: 0 });
      evictedKeys.push(oldKey);
    } catch (err) {
      debugLog("slot_evict_err", { kinId, key: oldKey, error: err?.message });
    }
  }

  // Merge checkpoint into the latest chat shard so messages sent during the AI call are preserved
  const summarizedUpToId = delta[delta.length - 1]?.id || null;
  const shardPath = doc.filePath || chatStoragePath(kinId, chatId);
  let mergedDoc = null;
  await enqueueWrite(shardPath, (fresh) => {
    const base = fresh && typeof fresh === "object" && Array.isArray(fresh.messages) ? fresh : doc;
    const upIdx = summarizedUpToId ? base.messages.findIndex((m) => m && m.id === summarizedUpToId) : base.messages.length - 1;
    const trailing = upIdx >= 0 ? base.messages.slice(upIdx + 1) : [];
    mergedDoc = {
      ...base,
      version: 2,
      kinId,
      chatId,
      filePath: shardPath,
      summaryText: finalText,
      summarizedUpToMsgId: summarizedUpToId,
      summarizedAtMs: nowMs,
      unsummarizedCount: trailing.length,
      unsummarizedChars: trailing.reduce((s, m) => s + String(m?.text || "").length, 0)
    };
    return mergedDoc;
  });
  if (mergedDoc) {
    await enqueueWrite(CHAT_INDEX_PATH, (prev) => {
      const cur = prev && typeof prev === "object" && prev.chats ? prev : { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} };
      const existing = cur.chats[chatKey] || {};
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
        summarizedAtMs: nowMs
      };
      return cur;
    });
  }

  return { ok: true, skipped: false, modelUsed: activeModel, batches: batches.length, key, evictedKeys, summaryLength: finalText.length };
}

/* -------------------------------------------------------------------------- */
/* Idle Sweep & Dynamic Wake Computation                                      */
/* -------------------------------------------------------------------------- */

/**
 * Sweep idle or checkpoint-ready unsummarized chats during cron or wake runs.
 * @param {object} [opts] Sweep configuration.
 * @param {number} [opts.nowMs] Current epoch ms.
 * @param {Function} [opts.fetchFn] Custom fetch implementation.
 * @param {Function} [opts.tellFn] Custom `kinTell` implementation.
 * @param {number} [opts.maxPerSweep] Maximum chats summarized per pass.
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
    .filter((c) => c && !isAiAssistantId(c.kinId) && c.unsummarizedCount > 0 && (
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
    }
  }
  return { processed, errors };
}

/**
 * Compute the earliest `kin end --next` wake ISO timestamp needed to catch unsummarized idle chats.
 * @param {object|null} index Loaded `kin_chat/index.json` object.
 * @param {object|null} settings Normalized `kin_settings.json` object.
 * @param {number} [nowMs] Current epoch ms.
 * @returns {string|null} Earliest ISO timestamp or null if no unsummarized chats exist.
 */
export function getEarliestSummaryWakeIso(index, settings, nowMs = Date.now()) {
  if (!settings?.summarization?.enabled || !index?.chats) return null;
  const idleMs = Math.max(60000, Number(settings.summarization.inactivityMinutes || 15) * 60000);
  let minMs = Infinity;
  for (const c of Object.values(index.chats)) {
    if (!c || isAiAssistantId(c.kinId) || !(Number(c.unsummarizedCount) > 0) || !Number.isFinite(Number(c.lastMessageAtMs))) continue;
    const dueMs = Number(c.lastMessageAtMs) + idleMs;
    if (dueMs < minMs) minMs = dueMs;
  }
  return Number.isFinite(minMs) ? new Date(Math.max(nowMs + 30000, minMs)).toISOString() : null;
}
