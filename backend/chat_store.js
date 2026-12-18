/**
 * @file Sharded chat storage, Integration Options persistence, summary slot tracking, and retention pruning.
 */
import crypto from "node:crypto";
import { filesGetJson, filesGetJsonSafe, filesPut, filesRm, filesLsWithSizes, enqueueWrite, kinTell, debugLog } from "./kin_cli.js";
import {
 CHAT_INDEX_PATH,
 KIN_SETTINGS_PATH,
 DEFAULT_KIN_SETTINGS,
 normalizeKinSettings,
 safeStorageSegment,
 chatStoragePath,
 chatIndexKey
} from "../screen/shared_utils.js";

export {
 CHAT_INDEX_PATH,
 KIN_SETTINGS_PATH,
 DEFAULT_KIN_SETTINGS,
 normalizeKinSettings,
 safeStorageSegment,
 chatStoragePath,
 chatIndexKey
};

export const SUMMARY_SLOTS_PATH = "kin_chat/summary_slots.json";
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertChatShardPath(p) {
 const s = String(p || "");
 if (!s.startsWith("kin_chat/") || s.includes("..") || s.includes("\\") || s.includes("\0")) {
  throw new Error(`Invalid chat shard path: ${s}`);
 }
 return s;
}

/**
 * Load Integration Options from `kin files`, falling back to defaults when missing.
 * @returns {Promise<object>} Normalized Integration Options.
 */
export async function loadKinSettings() {
 return normalizeKinSettings(await filesGetJson(KIN_SETTINGS_PATH));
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

/**
 * Compute a deterministic `kin tell --key` string (<= 20 chars) per chat.
 * @param {string} kinId Kin identifier.
 * @param {string} chatId Chat identifier.
 * @returns {string} Deterministic memory key.
 */
export function deterministicSummaryKey(kinId, chatId) {
 const hex = crypto.createHash("sha256").update(`${String(kinId)}:${String(chatId)}`).digest("hex").slice(0, 12);
 return `sg_chat_${hex}`;
}

/**
 * Load the sharded chat index from `kin_chat/index.json`.
 * @returns {Promise<{version: number, updatedAtMs: number, migratedKins: string[], chats: Record<string, object>}>} Index object.
 */
export async function loadChatIndex() {
 const rd = await filesGetJsonSafe(CHAT_INDEX_PATH);
 if (!rd.ok) throw new Error(`Failed to read ${CHAT_INDEX_PATH}: ${rd.stderr || rd.code}`);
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
 * Load an individual chat document from its sharded storage file.
 * @param {string} kinId Kin identifier.
 * @param {string} chatId Chat identifier.
 * @param {string|null} [explicitPath] Optional override path from index entry.
 * @returns {Promise<object|null>} Parsed chat document or null if missing.
 */
export async function loadChatDoc(kinId, chatId, explicitPath = null) {
 const target = explicitPath != null ? assertChatShardPath(explicitPath) : chatStoragePath(kinId, chatId);
 return await filesGetJson(target);
}

/**
 * Save a per-chat document and atomically update its metadata row in `kin_chat/index.json`.
 * Resets summary failure backoff whenever new unsummarized messages arrive.
 * @param {object} doc Chat document with `kinId`, `chatId`, and `messages`.
 * @returns {Promise<string>} Storage path written.
 */
export async function saveChatDoc(doc) {
 const kinId = String(doc.kinId || "default");
 const chatId = String(doc.chatId || "main");
 const filePath = assertChatShardPath(doc.filePath || chatStoragePath(kinId, chatId));
 const msgs = Array.isArray(doc.messages) ? doc.messages : [];
 const lastMsgTs = msgs.length ? Number(msgs[msgs.length - 1].ts || Date.now()) : Number(doc.lastMessageAtMs || doc.createdAtMs || Date.now());
 const nextDoc = { ...doc, version: 2, kinId, chatId, filePath, lastMessageAtMs: lastMsgTs };
 await filesPut(filePath, nextDoc);

 await enqueueWrite(CHAT_INDEX_PATH, (prev) => {
  const idx = prev && typeof prev === "object" && prev.chats ? prev : { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} };
  const key = chatIndexKey(kinId, chatId);
  const oldMeta = Object.hasOwn(idx.chats, key) ? idx.chats[key] : null;
  const grew = Number(nextDoc.unsummarizedCount || 0) > Number(oldMeta?.unsummarizedCount || 0);
  idx.updatedAtMs = Date.now();
  idx.chats[key] = {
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
   summarizedAtMs: Number(nextDoc.summarizedAtMs || 0),
   summaryFailCount: grew ? 0 : Number(nextDoc.summaryFailCount ?? oldMeta?.summaryFailCount ?? 0),
   summaryNextRetryAtMs: grew ? null : (nextDoc.summaryNextRetryAtMs ?? oldMeta?.summaryNextRetryAtMs ?? null),
   summaryPaused: grew ? false : Boolean(nextDoc.summaryPaused ?? oldMeta?.summaryPaused ?? false)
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
 * Retract active `kin tell` summary memory slots for deleted or cleared chat keys.
 * @param {string[]} chatKeys Composite `<kinId>::<chatId>` keys.
 * @param {Function} [tellFn] `kinTell` implementation.
 * @returns {Promise<string[]>} Retracted slot keys.
 */
async function retractSlotsForChatKeys(chatKeys, tellFn = kinTell) {
 if (!chatKeys.length) return [];
 const keySet = new Set(chatKeys);
 const toRetract = [];
 await enqueueWrite(SUMMARY_SLOTS_PATH, (prev) => {
  const byKin = prev && typeof prev === "object" && prev.byKin && typeof prev.byKin === "object" ? { ...prev.byKin } : {};
  let changed = false;
  for (const [kinId, list] of Object.entries(byKin)) {
   if (FORBIDDEN_KEYS.has(kinId) || !Array.isArray(list)) continue;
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
 * @param {object} [opts] Optional `{ retractOnlyKeys, tellFn }`.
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
  const meta = Object.hasOwn(idx.chats, k) ? idx.chats[k] : null;
  const [kinId, ...rest] = k.split("::");
  const chatId = rest.join("::");
  const rawPath = meta?.filePath || (kinId && chatId ? chatStoragePath(kinId, chatId) : null);
  if (rawPath) {
   try {
    await filesRm(assertChatShardPath(rawPath));
   } catch (err) {
    debugLog("delete_chat_invalid_path", { k, error: err?.message });
   }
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

/**
 * Enforce configurable max chat age and max `kin_chat/` storage cap during housekeeping,
 * counting and pruning stored `doc.summaries[]` records alongside chat messages.
 * @param {object} [opts] Pruning options (`nowMs`, `settings`, `tellFn`).
 * @returns {Promise<{deletedChats: number, trimmedMainChats: number, prunedSummaries: number, totalBytesBefore: number, totalBytesAfter: number}>} Pruning report.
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
 const cutoffMs = Number.isFinite(maxAgeDays) && maxAgeDays > 0 ? nowMs - maxAgeDays * 86400000 : null;
 if (cutoffMs !== null) {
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

 // 3. Age-prune historical doc.summaries[] on surviving chats (keeping newest summary record if active)
 let prunedSummaries = 0;
 if (cutoffMs !== null) {
  for (const meta of Object.values(index.chats)) {
   if (!meta?.filePath) continue;
   const doc = await loadChatDoc(meta.kinId, meta.chatId, meta.filePath).catch(() => null);
   if (!doc || !Array.isArray(doc.summaries) || doc.summaries.length <= 1) continue;
   const latestIdx = doc.summaries.length - 1;
   const kept = doc.summaries.filter((s, i) => i === latestIdx || Number(s?.generatedAtMs || 0) >= cutoffMs);
   if (kept.length !== doc.summaries.length) {
    prunedSummaries += doc.summaries.length - kept.length;
    doc.summaries = kept;
    await saveChatDoc(doc);
    sizeByPath.set(meta.filePath, Buffer.byteLength(JSON.stringify(doc), "utf8"));
   }
  }
 }

 // 4. If still over size cap after subject chats are gone: trim oldest Main Chat messages & historical summaries
 let trimmedMainChats = 0;
 if (Number.isFinite(maxBytes) && maxBytes > 0 && sumBytes() > maxBytes) {
  const mainChats = Object.entries(index.chats)
   .filter(([, m]) => m && m.chatId === "main")
   .sort((a, b) => (sizeByPath.get(b[1].filePath) || 0) - (sizeByPath.get(a[1].filePath) || 0));

  for (const [, meta] of mainChats) {
   if (sumBytes() <= maxBytes) break;
   const doc = await loadChatDoc(meta.kinId, "main", meta.filePath).catch(() => null);
   if (!doc) continue;
   const msgs = Array.isArray(doc.messages) ? doc.messages : [];
   const sums = Array.isArray(doc.summaries) ? doc.summaries : [];
   if (!msgs.length && sums.length <= 1) continue;
   const origLen = msgs.length;
   const origSumLen = sums.length;
   const oldBytes = sizeByPath.get(meta.filePath) || Buffer.byteLength(JSON.stringify(doc), "utf8");
   doc.messages = [...msgs];
   doc.summaries = [...sums];
   while (sumBytes() > maxBytes && (doc.messages.length > 0 || doc.summaries.length > 1)) {
    if (doc.summaries.length > 1) {
     doc.summaries.shift();
     prunedSummaries++;
    }
    if (doc.messages.length > 0) {
     const drop = Math.max(1, Math.ceil(doc.messages.length * 0.25));
     doc.messages = doc.messages.slice(drop);
    }
    const newBytes = Buffer.byteLength(JSON.stringify(doc), "utf8");
    sizeByPath.set(meta.filePath, newBytes);
    if (doc.messages.length === 0 && doc.summaries.length <= 1) break;
    if (newBytes >= oldBytes && doc.messages.length === 0) break;
   }
   if (doc.messages.length !== origLen || doc.summaries.length !== origSumLen) {
    doc.unsummarizedCount = Math.min(Number(doc.unsummarizedCount || 0), doc.messages.length);
    await saveChatDoc(doc);
    trimmedMainChats++;
   }
  }
 }

 return { deletedChats, trimmedMainChats, prunedSummaries, totalBytesBefore, totalBytesAfter: sumBytes() };
}
