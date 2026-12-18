/**
 * @file Frontend sharded chat storage, legacy migration, Integration Options persistence, inactivity summarization triggers, and TXT/JSON export builders.
 */
import { isEmbeddedInKindroid, readKinJson, writeKinFile } from "./kin_bridge.js";
import { DEFAULT_AI_PERSONALITY, isAiAssistantId } from "./ai_assistants.js";

/* -------------------------------------------------------------------------- */
/* Constants, Errors, & Integration Options                                   */
/* -------------------------------------------------------------------------- */

export const CHAT_INDEX_PATH = "kin_chat/index.json";
export const KIN_SETTINGS_PATH = "state/kin_settings.json";
export const MAX_CHAT_MSGS = 120;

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

/** Typed error thrown when `files.read` fails (`ok: false`) so callers never clobber existing state. */
export class StorageReadError extends Error {
  constructor(path, detail = "Storage read failed") {
    super(`Failed to read ${path}: ${detail}`);
    this.name = "StorageReadError";
    this.path = path;
  }
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

/**
 * Normalize Integration Options while preserving explicit `null` ("Unlimited") retention settings.
 * @param {object|null|undefined} raw Candidate settings object.
 * @returns {object} Normalized settings matching DEFAULT_KIN_SETTINGS.
 */
export function normalizeKinSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const s = r.summarization && typeof r.summarization === "object" ? r.summarization : {};
  const ret = r.retention && typeof r.retention === "object" ? r.retention : {};
  const rem = r.reminderDefaults && typeof r.reminderDefaults === "object" ? r.reminderDefaults : {};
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
      maxChatAgeDays: ret.maxChatAgeDays === null ? null : clampInt(ret.maxChatAgeDays, 1, 3650, DEFAULT_KIN_SETTINGS.retention.maxChatAgeDays),
      maxStorageBytes: ret.maxStorageBytes === null ? null : clampInt(ret.maxStorageBytes, 65536, 104857600, DEFAULT_KIN_SETTINGS.retention.maxStorageBytes)
    },
    reminderDefaults: {
      delivery: ["soon", "now", "memory"].includes(rem.delivery) ? rem.delivery : "soon",
      useLightSettings: rem.useLightSettings !== false
    }
  };
}

/**
 * Safely load Integration Options, throwing StorageReadError if Kindroid storage fails (`ok === false`).
 * @returns {Promise<object>} Normalized Integration Options.
 */
export async function loadKinSettingsSafe() {
  if (!isEmbeddedInKindroid()) return normalizeKinSettings(null);
  const res = await readKinJson(KIN_SETTINGS_PATH);
  if (!res.ok) throw new StorageReadError(KIN_SETTINGS_PATH, res.timeout ? "Timed out" : "Read error");
  return normalizeKinSettings(res.missing ? null : res.data);
}

/**
 * Save normalized Integration Options into `state/kin_settings.json`.
 * @param {object} raw Settings payload.
 * @returns {Promise<object>} Saved normalized settings.
 */
export async function saveKinSettingsSafe(raw) {
  const norm = normalizeKinSettings(raw);
  if (isEmbeddedInKindroid()) {
    const ok = await writeKinFile(KIN_SETTINGS_PATH, norm);
    if (!ok) throw new Error("Could not save Kin Integration Options.");
  }
  return norm;
}

/* -------------------------------------------------------------------------- */
/* Path & Formatting Helpers                                                  */
/* -------------------------------------------------------------------------- */

export const safeSeg = (id) => String(id || "default").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "default";
export const chatStoragePath = (kinId, chatId) => `kin_chat/c_${safeSeg(kinId)}_${safeSeg(chatId)}.json`;
export const chatIndexKey = (kinId, chatId) => `${String(kinId)}::${String(chatId)}`;
export const subjectChatIdFor = (item) => !item ? "main" : `subj_${String(item.kind || "obj")}_${String(item.id || item.hip || item.hr || item.messier || item.name || "obj").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48)}`;

const SUBJECT_BADGES = {
  main: "💬", star: "★", dso: "✦", constellation: "✨", planet: "🪐",
  sun: "☀", moon: "☾", comet: "☄", meteor_shower: "☄", solar_eclipse: "🌑",
  lunar_eclipse: "🌕", event: "📅", moon_phase: "🌗", planet_highlight: "🪐", season: "🗓"
};

/**
 * Return a compact visual badge icon string for a chat's subject type.
 * @param {string} subjectKind Subject kind (`main`, `star`, `planet`, `dso`, `comet`, `event`, etc.).
 * @returns {string} Unicode badge icon.
 */
export function subjectBadgeIcon(subjectKind) {
  return SUBJECT_BADGES[String(subjectKind || "main").toLowerCase()] || "✦";
}

/**
 * Format exported chats as a clean plain-text transcript.
 * @param {Array<{kinName: string, chat: object}>} entries List of `{ kinName, chat }` objects.
 * @returns {string} Plain-text transcript.
 */
export function formatChatsAsTxt(entries) {
  const sections = [];
  for (const { kinName, chat } of entries) {
    const header = [
      `============================================================`,
      `Kin: ${kinName || chat.kinId} | Chat: ${chat.title || chat.chatId} (${chat.kind || "main"})`,
      `Messages: ${(chat.messages || []).length}${chat.subject?.mag != null ? ` | Mag: ${chat.subject.mag}` : ""}`,
      `============================================================`
    ].join("\n");
    const lines = (chat.messages || []).map((m) => {
      const ts = m.ts ? new Date(m.ts).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "—";
      const who = m.role === "user" ? "You" : (kinName || "Kin");
      return `[${ts}] ${who}:\n${m.text || ""}`;
    });
    sections.push(`${header}\n${lines.length ? lines.join("\n\n") : "(No messages)"}`);
  }
  return sections.join("\n\n\n");
}

/**
 * Format exported chats as structured JSON.
 * @param {object} meta Export metadata `{ scope, exportedAtIso, app }`.
 * @param {Array<{kinName: string, chat: object}>} entries Exported chat entries.
 * @returns {string} Indented JSON export string.
 */
export function formatChatsAsJson(meta, entries) {
  return JSON.stringify({
    app: "Stargazer",
    formatVersion: 2,
    exportedAtIso: new Date().toISOString(),
    ...meta,
    chats: entries.map(({ kinName, chat }) => ({
      kinId: chat.kinId,
      kinName: kinName || chat.kinId,
      chatId: chat.chatId,
      kind: chat.kind || "main",
      subjectKind: chat.subjectKind || "main",
      title: chat.title || chat.chatId,
      subject: chat.subject || null,
      summaryText: chat.summaryText || "",
      lastMessageAtMs: chat.lastMessageAtMs || 0,
      messages: (chat.messages || []).map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text,
        ts: m.ts,
        iso: m.ts ? new Date(m.ts).toISOString() : null,
        ...(m.actions?.length ? { actions: m.actions } : {}),
        ...(m.searchUsed ? { searchUsed: m.searchUsed } : {})
      }))
    }))
  }, null, 2);
}

/* -------------------------------------------------------------------------- */
/* Sharded Store Instance Factory                                             */
/* -------------------------------------------------------------------------- */

/**
 * Create a sharded chat store instance with safe reads, per-path write serialization,
 * legacy migration, summarization trigger timers, and export support.
 * @param {object} [opts] Store callbacks.
 * @param {Function} [opts.submitMailboxJob] Backend mailbox dispatcher.
 * @param {Function} [opts.onSummaryEvent] Optional callback when a summary job completes or errors.
 * @returns {object} Chat store API.
 */
export function createChatStore({ submitMailboxJob = null, onSummaryEvent = null } = {}) {
  let index = null;
  const chatCache = new Map();
  const pathQueues = new Map();
  const lastWriteMs = new Map();
  const idleTimers = new Map();
  const sumInFlight = new Set();

  function enqueuePathWrite(relPath, fn) {
    const prev = pathQueues.get(relPath) || Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      // Respect ~1 write/sec per path limit
      const elapsed = Date.now() - (lastWriteMs.get(relPath) || 0);
      if (elapsed < 1050) await new Promise((r) => setTimeout(r, 1050 - elapsed));
      const res = await fn();
      lastWriteMs.set(relPath, Date.now());
      return res;
    });
    const tracked = next.finally(() => {
      if (pathQueues.get(relPath) === tracked) pathQueues.delete(relPath);
    });
    pathQueues.set(relPath, tracked);
    return next;
  }

  async function persistIndex() {
    if (!index) return;
    index.updatedAtMs = Date.now();
    if (!isEmbeddedInKindroid()) return;
    const ok = await enqueuePathWrite(CHAT_INDEX_PATH, () => writeKinFile(CHAT_INDEX_PATH, index));
    if (!ok) throw new Error("Failed to save chat index.");
  }

  async function ensureIndexLoaded(force = false) {
    if (index && !force) return index;
    if (!isEmbeddedInKindroid()) {
      index = index || { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} };
      return index;
    }
    const res = await readKinJson(CHAT_INDEX_PATH, 8000);
    if (!res.ok) throw new StorageReadError(CHAT_INDEX_PATH, res.timeout ? "Timed out" : "Read error");
    index = res.missing || !res.data?.chats
      ? { version: 2, updatedAtMs: Date.now(), migratedKins: [], chats: {} }
      : {
          version: 2,
          updatedAtMs: res.data.updatedAtMs || Date.now(),
          migratedKins: Array.isArray(res.data.migratedKins) ? res.data.migratedKins : [],
          chats: res.data.chats
        };
    return index;
  }

  async function migrateLegacyKinIfNeeded(kinId) {
    await ensureIndexLoaded();
    if (!kinId || index.migratedKins.includes(kinId)) return;
    if (!isEmbeddedInKindroid()) {
      index.migratedKins.push(kinId);
      return;
    }
    const legacyPath = `kin_chat/${safeSeg(kinId)}.json`;
    const res = await readKinJson(legacyPath, 6000);
    if (!res.ok) return; // Don't mark migrated on transient failure
    if (!res.missing && res.data?.threads && typeof res.data.threads === "object") {
      for (const [tid, t] of Object.entries(res.data.threads)) {
        if (!t || typeof t !== "object") continue;
        const key = chatIndexKey(kinId, tid);
        if (Object.hasOwn(index.chats, key)) continue;
        const msgs = Array.isArray(t.messages) ? t.messages : [];
        const doc = {
          version: 2,
          kinId,
          chatId: tid,
          filePath: chatStoragePath(kinId, tid),
          kind: t.kind || (tid === "main" ? "main" : "subject"),
          subjectKind: t.subject?.kind || (tid === "main" ? "main" : "object"),
          title: t.title || (tid === "main" ? "Main Chat" : tid),
          subject: t.subject || null,
          createdAtMs: msgs[0]?.ts || res.data.updatedAtMs || Date.now(),
          lastMessageAtMs: msgs[msgs.length - 1]?.ts || res.data.updatedAtMs || Date.now(),
          summaryText: "",
          summarizedUpToMsgId: null,
          summarizedAtMs: 0,
          unsummarizedCount: 0,
          unsummarizedChars: 0,
          messages: msgs
        };
        chatCache.set(key, doc);
        await saveChatDoc(doc, { skipIndexWrite: true });
      }
    }
    if (!index.migratedKins.includes(kinId)) {
      index.migratedKins.push(kinId);
      try {
        await persistIndex();
      } catch {
        index.migratedKins = index.migratedKins.filter((id) => id !== kinId);
      }
    }
  }

  async function loadChatDoc(kinId, chatId = "main", { createIfMissing = true } = {}) {
    await ensureIndexLoaded();
    await migrateLegacyKinIfNeeded(kinId);
    const key = chatIndexKey(kinId, chatId);
    if (chatCache.has(key)) return chatCache.get(key);

    const meta = index.chats[key];
    const filePath = meta?.filePath || chatStoragePath(kinId, chatId);
    if (isEmbeddedInKindroid() && (meta || chatId === "main")) {
      const res = await readKinJson(filePath, 6000);
      if (!res.ok) throw new StorageReadError(filePath, res.timeout ? "Timed out" : "Read error");
      if (!res.missing && res.data && typeof res.data === "object") {
        const doc = {
          version: 2,
          kinId,
          chatId,
          filePath,
          kind: res.data.kind || (chatId === "main" ? "main" : "subject"),
          subjectKind: res.data.subjectKind || res.data.subject?.kind || (chatId === "main" ? "main" : "object"),
          title: res.data.title || (chatId === "main" ? "Main Chat" : chatId),
          subject: res.data.subject || null,
          createdAtMs: res.data.createdAtMs || Date.now(),
          lastMessageAtMs: res.data.lastMessageAtMs || Date.now(),
          summaryText: res.data.summaryText || "",
          summarizedUpToMsgId: res.data.summarizedUpToMsgId || null,
          summarizedAtMs: res.data.summarizedAtMs || 0,
          unsummarizedCount: Number(res.data.unsummarizedCount || 0),
          unsummarizedChars: Number(res.data.unsummarizedChars || 0),
          messages: Array.isArray(res.data.messages) ? res.data.messages : []
        };
        chatCache.set(key, doc);
        return doc;
      }
    }
    if (!createIfMissing) return null;
    const now = Date.now();
    const blank = {
      version: 2,
      kinId,
      chatId,
      filePath,
      kind: chatId === "main" ? "main" : "subject",
      subjectKind: chatId === "main" ? "main" : "object",
      title: chatId === "main" ? "Main Chat" : chatId,
      subject: null,
      createdAtMs: now,
      lastMessageAtMs: now,
      summaryText: "",
      summarizedUpToMsgId: null,
      summarizedAtMs: 0,
      unsummarizedCount: 0,
      unsummarizedChars: 0,
      messages: []
    };
    chatCache.set(key, blank);
    index.chats[key] = buildMetaRow(blank);
    return blank;
  }

  function buildMetaRow(doc) {
    const msgs = Array.isArray(doc.messages) ? doc.messages : [];
    const lastTs = msgs.length ? Number(msgs[msgs.length - 1].ts || doc.lastMessageAtMs || Date.now()) : Number(doc.lastMessageAtMs || doc.createdAtMs || Date.now());
    return {
      kinId: doc.kinId,
      chatId: doc.chatId,
      filePath: doc.filePath || chatStoragePath(doc.kinId, doc.chatId),
      kind: doc.kind || (doc.chatId === "main" ? "main" : "subject"),
      subjectKind: doc.subjectKind || doc.subject?.kind || (doc.chatId === "main" ? "main" : "object"),
      title: String(doc.title || (doc.chatId === "main" ? "Main Chat" : doc.chatId)),
      createdAtMs: Number(doc.createdAtMs || lastTs),
      lastMessageAtMs: lastTs,
      messageCount: msgs.length,
      unsummarizedCount: Number(doc.unsummarizedCount || 0),
      unsummarizedChars: Number(doc.unsummarizedChars || 0),
      summarizedAtMs: Number(doc.summarizedAtMs || 0)
    };
  }

  async function saveChatDoc(doc, { skipIndexWrite = false } = {}) {
    await ensureIndexLoaded();
    const key = chatIndexKey(doc.kinId, doc.chatId);
    const msgs = Array.isArray(doc.messages) ? doc.messages : [];
    doc.lastMessageAtMs = msgs.length ? Number(msgs[msgs.length - 1].ts || Date.now()) : Number(doc.lastMessageAtMs || Date.now());
    doc.filePath = doc.filePath || chatStoragePath(doc.kinId, doc.chatId);
    chatCache.set(key, doc);
    index.chats[key] = buildMetaRow(doc);
    if (isEmbeddedInKindroid()) {
      await enqueuePathWrite(doc.filePath, () => writeKinFile(doc.filePath, doc));
      if (!skipIndexWrite) await persistIndex();
    }
  }

  function listChatsForKin(kinId, { search = "", offset = 0, limit = 15 } = {}) {
    if (!index || !kinId) return { items: [], total: 0, hasMore: false };
    const q = String(search || "").trim().toLowerCase();
    const all = Object.values(index.chats).filter((c) => c && c.kinId === kinId);
    const main = all.find((c) => c.chatId === "main") || {
      kinId,
      chatId: "main",
      kind: "main",
      subjectKind: "main",
      title: "Main Chat",
      lastMessageAtMs: 0,
      messageCount: 0
    };
    const subjects = all
      .filter((c) => c.chatId !== "main")
      .sort((a, b) => Number(b.lastMessageAtMs || 0) - Number(a.lastMessageAtMs || 0));

    const ordered = [main, ...subjects];
    const filtered = q
      ? ordered.filter((c) => `${c.title} ${c.subjectKind || ""} ${c.kind || ""}`.toLowerCase().includes(q))
      : ordered;

    const slice = filtered.slice(offset, offset + limit);
    return { items: slice, total: filtered.length, hasMore: offset + slice.length < filtered.length, allFilteredKeys: filtered.filter((c) => c.chatId !== "main").map((c) => chatIndexKey(c.kinId, c.chatId)) };
  }

  async function ensureSubjectChat(kinId, item) {
    const cid = subjectChatIdFor(item);
    const doc = await loadChatDoc(kinId, cid, { createIfMissing: true });
    if (!doc.subject) {
      doc.kind = "subject";
      doc.subjectKind = item.eventType || item.kind || "object";
      doc.title = item.name || item.messier || item.id || item.hip || "Object";
      doc.subject = { kind: item.kind, eventType: item.eventType || null, name: doc.title, mag: item.mag ?? null, ra: item.ra ?? null, dec: item.dec ?? null, summary: item.summary || null };
      await saveChatDoc(doc);
    }
    return doc;
  }

  async function runSummaryJob(kinId, chatId, kinName) {
    if (isAiAssistantId(kinId)) return;
    const key = chatIndexKey(kinId, chatId);
    if (!submitMailboxJob || !isEmbeddedInKindroid() || sumInFlight.has(key)) return;
    const doc = chatCache.get(key) || (await loadChatDoc(kinId, chatId, { createIfMissing: false }));
    if (!doc || !doc.unsummarizedCount) return;
    sumInFlight.add(key);
    try {
      const res = await submitMailboxJob("kin_summarize_chat", { kinId, chatId, kinName });
      if (res && !res.skipped && res.ok) {
        chatCache.delete(key);
        index = null;
        await ensureIndexLoaded(true);
      }
      if (onSummaryEvent) onSummaryEvent({ ok: true, kinId, chatId, res });
    } catch (err) {
      if (onSummaryEvent) onSummaryEvent({ ok: false, kinId, chatId, error: err?.message });
    } finally {
      sumInFlight.delete(key);
    }
  }

  function notifyChatActivity(kinId, chatId, kinName, settings) {
    if (isAiAssistantId(kinId)) return;
    const cfg = normalizeKinSettings(settings);
    if (!cfg.summarization.enabled || !isEmbeddedInKindroid() || !submitMailboxJob) return;
    const key = chatIndexKey(kinId, chatId);
    const doc = chatCache.get(key);
    if (!doc) return;

    if (idleTimers.has(key)) {
      clearTimeout(idleTimers.get(key));
      idleTimers.delete(key);
    }

    if (doc.unsummarizedCount >= cfg.summarization.checkpointMessages || Number(doc.unsummarizedChars || 0) >= cfg.summarization.checkpointChars) {
      runSummaryJob(kinId, chatId, kinName);
      return;
    }

    const waitMs = Math.max(60000, cfg.summarization.inactivityMinutes * 60000);
    const timer = setTimeout(() => {
      idleTimers.delete(key);
      runSummaryJob(kinId, chatId, kinName);
    }, waitMs);
    idleTimers.set(key, timer);
  }

  async function deleteChats(chatKeys = []) {
    await ensureIndexLoaded();
    const cleanKeys = chatKeys.filter((k) => {
      const [, cid] = String(k).split("::");
      return cid && cid !== "main";
    });
    if (!cleanKeys.length) return { deleted: 0 };
    for (const k of cleanKeys) {
      if (idleTimers.has(k)) { clearTimeout(idleTimers.get(k)); idleTimers.delete(k); }
      chatCache.delete(k);
      delete index.chats[k];
    }
    if (isEmbeddedInKindroid() && submitMailboxJob) {
      const res = await submitMailboxJob("kin_delete_chats", { chatKeys: cleanKeys });
      index = null;
      await ensureIndexLoaded(true);
      return res;
    }
    await persistIndex();
    return { deleted: cleanKeys.length };
  }

  async function clearKinChats(kinId) {
    await ensureIndexLoaded();
    const subjectKeys = Object.keys(index.chats).filter((k) => k.startsWith(`${kinId}::`) && !k.endsWith("::main"));
    if (subjectKeys.length) await deleteChats(subjectKeys);
    const mainDoc = await loadChatDoc(kinId, "main", { createIfMissing: true });
    mainDoc.messages = [];
    mainDoc.summaryText = "";
    mainDoc.summarizedUpToMsgId = null;
    mainDoc.unsummarizedCount = 0;
    mainDoc.unsummarizedChars = 0;
    await saveChatDoc(mainDoc);
    if (isEmbeddedInKindroid() && submitMailboxJob && !isAiAssistantId(kinId)) {
      await submitMailboxJob("kin_delete_chats", { chatKeys: [], retractOnlyKeys: [chatIndexKey(kinId, "main")] });
    }
  }

  async function clearAllChats(kinList = []) {
    await ensureIndexLoaded();
    const subjectKeys = Object.keys(index.chats).filter((k) => !k.endsWith("::main"));
    if (subjectKeys.length) await deleteChats(subjectKeys);
    const allKinIds = new Set(kinList.map((k) => k.id));
    for (const k of Object.keys(index.chats)) allKinIds.add(k.split("::")[0]);
    const mainKeys = [];
    for (const kid of allKinIds) {
      if (!kid) continue;
      mainKeys.push(chatIndexKey(kid, "main"));
      const mainDoc = await loadChatDoc(kid, "main", { createIfMissing: false });
      if (mainDoc) {
        mainDoc.messages = [];
        mainDoc.summaryText = "";
        mainDoc.summarizedUpToMsgId = null;
        mainDoc.unsummarizedCount = 0;
        mainDoc.unsummarizedChars = 0;
        await saveChatDoc(mainDoc);
      }
    }
    if (mainKeys.length && isEmbeddedInKindroid() && submitMailboxJob) {
      await submitMailboxJob("kin_delete_chats", { chatKeys: [], retractOnlyKeys: mainKeys });
    }
  }

  async function buildChatExport({ scope = "single", format = "txt", activeKinId, activeChatId, kins = [] }) {
    await ensureIndexLoaded();
    const kinNameById = new Map(kins.map((k) => [k.id, k.name]));
    const entries = [];
    let targetKeys = [];
    if (scope === "single") {
      targetKeys = [chatIndexKey(activeKinId, activeChatId)];
    } else if (scope === "kin") {
      await migrateLegacyKinIfNeeded(activeKinId);
      targetKeys = Object.keys(index.chats).filter((k) => k.startsWith(`${activeKinId}::`));
      if (!targetKeys.includes(chatIndexKey(activeKinId, "main"))) targetKeys.unshift(chatIndexKey(activeKinId, "main"));
    } else {
      for (const k of kins) await migrateLegacyKinIfNeeded(k.id);
      targetKeys = Object.keys(index.chats);
    }

    for (const key of targetKeys) {
      const [kid, ...rest] = key.split("::");
      const cid = rest.join("::");
      const doc = await loadChatDoc(kid, cid, { createIfMissing: scope === "single" });
      if (doc) entries.push({ kinName: kinNameById.get(kid) || kid, chat: doc });
    }

    const slug = (s) => String(s || "chat").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 32) || "chat";
    const ext = format === "json" ? "json" : "txt";
    const filename = scope === "single"
      ? `stargazer_${slug(kinNameById.get(activeKinId))}_${slug(entries[0]?.chat?.title || activeChatId)}.${ext}`
      : scope === "kin"
      ? `stargazer_${slug(kinNameById.get(activeKinId))}_all_chats.${ext}`
      : `stargazer_all_kins_chats.${ext}`;
    const body = format === "json"
      ? formatChatsAsJson({ scope, kinId: scope === "all" ? null : activeKinId }, entries)
      : formatChatsAsTxt(entries);
    return { filename, body, count: entries.length };
  }

  return {
    ensureIndexLoaded,
    loadChatDoc,
    saveChatDoc,
    listChatsForKin,
    ensureSubjectChat,
    notifyChatActivity,
    deleteChats,
    clearKinChats,
    clearAllChats,
    buildChatExport,
    getIndexMeta: (kinId, chatId) => index?.chats?.[chatIndexKey(kinId, chatId)] || null
  };
}
