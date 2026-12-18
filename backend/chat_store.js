/**
 * @file Sharded chat storage, Integration Options persistence, summary slot tracking, and retention pruning.
 */
import crypto from "node:crypto";
import { filesGetJson, filesGetJsonSafe, filesPut, filesRm, filesLsWithSizes, enqueueWrite, kinTell, debugLog } from "./kin_cli.js";
import { DEFAULT_AI_PERSONALITY } from "../screen/ai_assistants.js";

/* -------------------------------------------------------------------------- */
/* Constants & Settings Normalization                                         */
/* -------------------------------------------------------------------------- */

export const CHAT_INDEX_PATH = "kin_chat/index.json";
export const SUMMARY_SLOTS_PATH = "kin_chat/summary_slots.json";
export const KIN_SETTINGS_PATH = "state/kin_settings.json";

export const DEFAULT_KIN_SETTINGS = {
  version: 1,
  autoApplyActions: true,
  lastSelectedId: null,
  assistants: {
    sky_assistant: { personality: DEFAULT_AI_PERSONALITY, temperature: 0.65 },
    sky_expert: { personality: DEFAULT_AI_PERSONALITY, temperature: 0.7 }
  },
  summarization: {
    enabled: true,
    inactivityMinutes: 15,
    checkpointMessages: 12,
    checkpointChars: 4000,
    ttlHours: 12,
    maxSlotsPerKin: 3
  },
  retention: {
    maxChatAgeDays: 90,
    maxStorageBytes: 2097152
  },
  reminderDefaults: {
    delivery: "soon",
    useLightSettings: true
  }
};

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

/**
 * Normalize Integration Options while preserving explicit `null` ("Unlimited") retention caps.
 * @param {object|null|undefined} raw Raw settings object from storage or UI.
 * @returns {object} Normalized settings object matching DEFAULT_KIN_SETTINGS schema.
 */
export function normalizeKinSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const s = r.summarization && typeof r.summarization === "object" ? r.summarization : {};
  const ret = r.retention && typeof r.retention === "object" ? r.retention : {};
  const rem = r.reminderDefaults && typeof r.reminderDefaults === "object" ? r.reminderDefaults : {};
  const rawAge = ret.maxChatAgeDays;
  const rawBytes = ret.maxStorageBytes;
  const ai = r.assistants && typeof r.assistants === "object" ? r.assistants : {};
  const normAi = (rawAi, defTemp) => {
    const o = rawAi && typeof rawAi === "object" ? rawAi : {};
    const t = Number(o.temperature);
    const p = typeof o.personality === "string" ? o.personality.trim().slice(0, 800) : "";
    return {
      personality: p || DEFAULT_AI_PERSONALITY,
      temperature: Number.isFinite(t) ? Math.max(0, Math.min(1.2, Math.round(t * 20) / 20)) : defTemp
    };
  };
  return {
    version: 1,
    autoApplyActions: r.autoApplyActions !== false,
    lastSelectedId: typeof r.lastSelectedId === "string" && r.lastSelectedId.trim() ? r.lastSelectedId.trim().slice(0, 80) : null,
    assistants: {
      sky_assistant: normAi(ai.sky_assistant, 0.65),
      sky_expert: normAi(ai.sky_expert, 0.7)
    },
    summarization: {
      enabled: s.enabled !== false,
      inactivityMinutes: clampInt(s.inactivityMinutes, 1, 240, DEFAULT_KIN_SETTINGS.summarization.inactivityMinutes),
      checkpointMessages: clampInt(s.checkpointMessages, 2, 200, DEFAULT_KIN_SETTINGS.summarization.checkpointMessages),
      checkpointChars: clampInt(s.checkpointChars, 500, 40000, DEFAULT_KIN_SETTINGS.summarization.checkpointChars),
      ttlHours: Number.isFinite(Number(s.ttlHours)) ? Math.max(1, Math.min(168, Number(s.ttlHours))) : DEFAULT_KIN_SETTINGS.summarization.ttlHours,
      maxSlotsPerKin: clampInt(s.maxSlotsPerKin, 1, 10, DEFAULT_KIN_SETTINGS.summarization.maxSlotsPerKin)
    },
    retention: {
      maxChatAgeDays: rawAge === null ? null : clampInt(rawAge, 1, 3650, DEFAULT_KIN_SETTINGS.retention.maxChatAgeDays),
      maxStorageBytes: rawBytes === null ? null : clampInt(rawBytes, 65536, 104857600, DEFAULT_KIN_SETTINGS.retention.maxStorageBytes)
    },
    reminderDefaults: {
      delivery: ["soon", "now", "memory"].includes(rem.delivery) ? rem.delivery : "soon",
      useLightSettings: rem.useLightSettings !== false
    }
  };
}

/**
 * Load Integration Options from `kin files`, falling back to defaults when missing.
 * @returns {Promise<object>} Normalized Integration Options.
 */
export async function loadKinSettings() {
  const doc = await filesGetJson(KIN_SETTINGS_PATH);
  return normalizeKinSettings(doc);
}

/**
 * Save normalized Integration Options into `state/kin_settings.json`.
 * @param {object} raw Settings payload.
 * @returns {Promise<object>} Saved normalized settings.
 */
export async function saveKinSettings(raw) {
  const norm = normalizeKinSettings(raw);
  await filesPut(KIN_SETTINGS_PATH, norm);
  return norm;
}

/* -------------------------------------------------------------------------- */
/* Path, Index & Deterministic Key Helpers                                    */
/* -------------------------------------------------------------------------- */

/**
 * Sanitize an identifier for safe inclusion in a `kin files` filename.
 * @param {string} id Raw identifier.
 * @returns {string} Filesystem-safe ASCII segment (<= 48 chars).
 */
export function safeStorageSegment(id) {
  return String(id || "default").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "default";
}

/**
 * Compute the sharded per-chat storage path for a Kin and chat thread.
 * @param {string} kinId Kin identifier.
 * @param {string} chatId Chat identifier ("main" or subject ID).
 * @returns {string} Relative path inside `kin files`.
 */
export function chatStoragePath(kinId, chatId) {
  return `kin_chat/c_${safeStorageSegment(kinId)}_${safeStorageSegment(chatId)}.json`;
}

/**
 * Build the unique map key used inside `kin_chat/index.json`.
 * @param {string} kinId Kin identifier.
 * @param {string} chatId Chat identifier.
 * @returns {string} Composite index key.
 */
export function chatIndexKey(kinId, chatId) {
  return `${String(kinId)}::${String(chatId)}`;
}

/**
 * Compute a deterministic `kin tell --key` string (<= 20 chars, `[A-Za-z0-9._-]`) per chat.
 * @param {string} kinId Kin identifier.
 * @param {string} chatId Chat identifier.
 * @returns {string} Deterministic memory key for `kin tell --key`.
 */
export function deterministicSummaryKey(kinId, chatId) {
  const hex = crypto.createHash("sha256").update(`${String(kinId)}:${String(chatId)}`).digest("hex").slice(0, 12);
  return `sg_chat_${hex}`;
}

/* -------------------------------------------------------------------------- */
/* Index, Chat Document, & Summary Slot Persistence                           */
/* -------------------------------------------------------------------------- */

/**
 * Load the sharded chat index from `kin_chat/index.json`.
 * @returns {Promise<{version: number, updatedAtMs: number, migratedKins: string[], chats: Record<string, object>}>} Index object.
 */
export async function loadChatIndex() {
  const rd = await filesGetJsonSafe(CHAT_INDEX_PATH);
  if (!rd.ok) {
    throw new Error(`Failed to read ${CHAT_INDEX_PATH}: ${rd.stderr || rd.code}`);
  }
  const doc = rd.data;
  if (doc && typeof doc === "object" && doc.chats && typeof doc.chats === "object") {
    return {
      version: 2,
      updatedAtMs: doc.updatedAtMs || Date.now(),
      migratedKins: Array.isArray(doc.migratedKins) ? doc.migratedKins : [],
      chats: doc.chats
    };
  }
  return { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} };
}

/**
 * Persist the sharded chat index via `filesPut`.
 * @param {object} index Chat index object.
 * @returns {Promise<void>}
 */
export async function saveChatIndex(index) {
  const payload = {
    version: 2,
    updatedAtMs: Date.now(),
    migratedKins: Array.isArray(index?.migratedKins) ? index.migratedKins : [],
    chats: index?.chats && typeof index.chats === "object" ? index.chats : {}
  };
  await filesPut(CHAT_INDEX_PATH, payload);
}

/**
 * Load an individual chat document from its sharded storage file.
 * @param {string} kinId Kin identifier.
 * @param {string} chatId Chat identifier.
 * @param {string|null} [explicitPath] Optional override path from index entry.
 * @returns {Promise<object|null>} Parsed chat document or null if missing.
 */
export async function loadChatDoc(kinId, chatId, explicitPath = null) {
  if (explicitPath !== null && explicitPath !== undefined) {
    const p = String(explicitPath);
    if (!p.startsWith("kin_chat/") || p.includes("..") || p.includes("\\") || p.includes("\0")) {
      throw new Error(`Invalid chat shard path: ${p}`);
    }
    return await filesGetJson(p);
  }
  const target = chatStoragePath(kinId, chatId);
  return await filesGetJson(target);
}

/**
 * Save a per-chat document and atomically update its metadata row in `kin_chat/index.json`.
 * @param {object} doc Chat document with `kinId`, `chatId`, and `messages`.
 * @returns {Promise<string>} Storage path written.
 */
export async function saveChatDoc(doc) {
  const kinId = String(doc.kinId || "default");
  const chatId = String(doc.chatId || "main");
  const filePath = doc.filePath || chatStoragePath(kinId, chatId);
  const msgs = Array.isArray(doc.messages) ? doc.messages : [];
  const lastMsgTs = msgs.length ? Number(msgs[msgs.length - 1].ts || Date.now()) : Number(doc.lastMessageAtMs || doc.createdAtMs || Date.now());
  const nextDoc = { ...doc, version: 2, kinId, chatId, filePath, lastMessageAtMs: lastMsgTs };
  await filesPut(filePath, nextDoc);

  await enqueueWrite(CHAT_INDEX_PATH, (prev) => {
    const idx = prev && typeof prev === "object" && prev.chats ? prev : { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} };
    idx.updatedAtMs = Date.now();
    idx.chats[chatIndexKey(kinId, chatId)] = {
      kinId,
      chatId,
      filePath,
      kind: nextDoc.kind || (chatId === "main" ? "main" : "subject"),
      subjectKind: nextDoc.subjectKind || nextDoc.subject?.kind || (chatId === "main" ? "main" : "object"),
      title: String(nextDoc.title || (chatId === "main" ? "Main Chat" : chatId)),
      createdAtMs: Number(nextDoc.createdAtMs || lastMsgTs),
      lastMessageAtMs: lastMsgTs,
      messageCount: msgs.length,
      unsummarizedCount: Number(nextDoc.unsummarizedCount || 0),
      unsummarizedChars: Number(nextDoc.unsummarizedChars || 0),
      summarizedAtMs: Number(nextDoc.summarizedAtMs || 0)
    };
    return idx;
  });
  return filePath;
}

/**
 * Load active `kin tell` chat summary slot registry.
 * @returns {Promise<{version: number, byKin: Record<string, Array<{key: string, chatKey: string, updatedAtMs: number}>>}>} Slot tracker.
 */
export async function loadSummarySlots() {
  const doc = await filesGetJson(SUMMARY_SLOTS_PATH);
  if (doc && typeof doc === "object" && doc.byKin && typeof doc.byKin === "object") {
    return { version: 1, byKin: doc.byKin };
  }
  return { version: 1, byKin: {} };
}

/**
 * Save active `kin tell` chat summary slot registry.
 * @param {object} slots Slot tracker object.
 * @returns {Promise<void>}
 */
export async function saveSummarySlots(slots) {
  await filesPut(SUMMARY_SLOTS_PATH, {
    version: 1,
    byKin: slots?.byKin && typeof slots.byKin === "object" ? slots.byKin : {}
  });
}

/**
 * Retract active `kin tell` summary memory slots for deleted or cleared chat keys.
 * Serializes updates to `kin_chat/summary_slots.json` via `enqueueWrite`.
 * @param {string[]} chatKeys Composite `<kinId>::<chatId>` keys whose slots should be retracted.
 * @param {Function} [tellFn] `kinTell` implementation.
 * @returns {Promise<string[]>} List of retracted deterministic slot keys.
 */
async function retractSlotsForChatKeys(chatKeys, tellFn = kinTell) {
  if (!chatKeys.length) return [];
  const keySet = new Set(chatKeys);
  const toRetract = [];
  await enqueueWrite(SUMMARY_SLOTS_PATH, (prev) => {
    const byKin = prev && typeof prev === "object" && prev.byKin && typeof prev.byKin === "object" ? { ...prev.byKin } : {};
    let changed = false;
    for (const [kinId, list] of Object.entries(byKin)) {
      if (!Array.isArray(list)) continue;
      const kept = [];
      for (const item of list) {
        if (item && keySet.has(item.chatKey)) {
          changed = true;
          toRetract.push({ kinId, key: item.key });
        } else {
          kept.push(item);
        }
      }
      byKin[kinId] = kept;
    }
    return changed ? { version: 1, byKin } : undefined;
  });
  const retracted = [];
  for (const { kinId, key } of toRetract) {
    try {
      await tellFn("", { kinId, key, ttlHours: 0 });
      retracted.push(key);
    } catch (err) {
      debugLog("retract_slot_err", { kinId, key, error: err?.message });
    }
  }
  return retracted;
}

/**
 * Delete specified chat shards, update `kin_chat/index.json` atomically, and retract active memory summaries.
 * @param {string[]} chatKeys Array of `<kinId>::<chatId>` keys to delete.
 * @param {object} [opts] Optional deletion & dependency overrides.
 * @param {string[]} [opts.retractOnlyKeys] Chat keys whose summary slots should be retracted without removing shards.
 * @param {Function} [opts.tellFn] `kinTell` implementation.
 * @returns {Promise<{deleted: number, retractedKeys: string[]}>} Deletion summary.
 */
export async function deleteChatsBackend(chatKeys = [], { retractOnlyKeys = [], tellFn = kinTell } = {}) {
  const keys = (Array.isArray(chatKeys) ? chatKeys : []).map(String).filter(Boolean);
  const retractOnly = (Array.isArray(retractOnlyKeys) ? retractOnlyKeys : []).map(String).filter(Boolean);
  if (!keys.length && !retractOnly.length) return { deleted: 0, retractedKeys: [] };
  const idx = await loadChatIndex();
  const targetsToRetract = [...retractOnly];
  const rmKeySet = new Set(keys);

  for (const k of keys) {
    const meta = idx.chats[k];
    const [kinId, ...rest] = k.split("::");
    const chatId = rest.join("::");
    const filePath = meta?.filePath || (kinId && chatId ? chatStoragePath(kinId, chatId) : null);
    if (filePath) {
      await filesRm(filePath);
    }
    targetsToRetract.push(k);
  }

  let deleted = 0;
  await enqueueWrite(CHAT_INDEX_PATH, (prev) => {
    const cur = prev && typeof prev === "object" && prev.chats ? prev : { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} };
    for (const k of rmKeySet) {
      if (Object.hasOwn(cur.chats, k)) {
        delete cur.chats[k];
        deleted++;
      }
    }
    if (!deleted) return undefined;
    cur.updatedAtMs = Date.now();
    return cur;
  });

  const retractedKeys = await retractSlotsForChatKeys(targetsToRetract, tellFn);
  return { deleted, retractedKeys };
}

/* -------------------------------------------------------------------------- */
/* Retention & Storage Pruning                                                */
/* -------------------------------------------------------------------------- */

/**
 * Enforce configurable max chat age and max `kin_chat/` storage cap during housekeeping.
 * Deletes oldest inactive subject chats first; only trims oldest Main Chat messages if total storage still exceeds cap.
 * @param {object} [opts] Pruning options.
 * @param {number} [opts.nowMs] Current epoch ms.
 * @param {object|null} [opts.settings] Optional Integration Options override.
 * @param {Function} [opts.tellFn] Optional `kinTell` override for memory retraction.
 * @returns {Promise<{deletedChats: number, trimmedMainChats: number, totalBytesBefore: number, totalBytesAfter: number}>} Pruning report.
 */
export async function pruneChatStorage({ nowMs = Date.now(), settings = null, tellFn = kinTell } = {}) {
  const cfg = normalizeKinSettings(settings || (await loadKinSettings()));
  const maxAgeDays = cfg.retention.maxChatAgeDays;
  const maxBytes = cfg.retention.maxStorageBytes;

  const entries = (await filesLsWithSizes("kin_chat")).filter((e) => e.path.startsWith("kin_chat/"));
  const sizeByPath = new Map(entries.map((e) => [e.path, e.bytes]));
  const sumBytes = () => {
    let total = 0;
    for (const b of sizeByPath.values()) total += b;
    return total;
  };
  const totalBytesBefore = sumBytes();
  let index = await loadChatIndex();
  const deleteKeys = [];

  // 1. Delete inactive subject chats exceeding max age (Main Chat is never deleted for age)
  if (Number.isFinite(maxAgeDays) && maxAgeDays > 0) {
    const cutoffMs = nowMs - maxAgeDays * 86400000;
    for (const [k, meta] of Object.entries(index.chats)) {
      if (!meta || meta.chatId === "main") continue;
      const lastTs = Number(meta.lastMessageAtMs || meta.createdAtMs || 0);
      if (lastTs > 0 && lastTs < cutoffMs) {
        deleteKeys.push(k);
        if (meta.filePath) sizeByPath.delete(meta.filePath);
      }
    }
  }

  // 2. Delete oldest inactive subject chats if total kin_chat/ storage exceeds cap
  if (Number.isFinite(maxBytes) && maxBytes > 0 && sumBytes() > maxBytes) {
    const subjectSorted = Object.entries(index.chats)
      .filter(([k, m]) => m && m.chatId !== "main" && !deleteKeys.includes(k))
      .sort((a, b) => Number(a[1].lastMessageAtMs || 0) - Number(b[1].lastMessageAtMs || 0));

    for (const [k, meta] of subjectSorted) {
      if (sumBytes() <= maxBytes) break;
      deleteKeys.push(k);
      if (meta.filePath) sizeByPath.delete(meta.filePath);
    }
  }

  let deletedChats = 0;
  if (deleteKeys.length) {
    const res = await deleteChatsBackend(deleteKeys, { tellFn });
    deletedChats = res.deleted;
    index = await loadChatIndex();
  }

  // 3. Only if still over size cap after subject chats are gone: trim oldest Main Chat messages
  let trimmedMainChats = 0;
  if (Number.isFinite(maxBytes) && maxBytes > 0 && sumBytes() > maxBytes) {
    const mainChats = Object.entries(index.chats)
      .filter(([, m]) => m && m.chatId === "main")
      .sort((a, b) => (sizeByPath.get(b[1].filePath) || 0) - (sizeByPath.get(a[1].filePath) || 0));

    for (const [, meta] of mainChats) {
      if (sumBytes() <= maxBytes) break;
      const doc = await loadChatDoc(meta.kinId, "main", meta.filePath);
      if (!doc || !Array.isArray(doc.messages) || doc.messages.length === 0) continue;
      const origLen = doc.messages.length;
      const oldBytes = sizeByPath.get(meta.filePath) || Buffer.byteLength(JSON.stringify(doc), "utf8");
      while (doc.messages.length > 0 && sumBytes() > maxBytes) {
        const drop = Math.max(1, Math.ceil(doc.messages.length * 0.25));
        doc.messages = doc.messages.slice(drop);
        const newBytes = Buffer.byteLength(JSON.stringify(doc), "utf8");
        sizeByPath.set(meta.filePath, newBytes);
        if (doc.messages.length === 0 || newBytes >= oldBytes && drop === origLen) break;
      }
      if (doc.messages.length !== origLen) {
        doc.unsummarizedCount = Math.min(Number(doc.unsummarizedCount || 0), doc.messages.length);
        await saveChatDoc(doc);
        trimmedMainChats++;
      }
    }
  }

  return { deletedChats, trimmedMainChats, totalBytesBefore, totalBytesAfter: sumBytes() };
}
