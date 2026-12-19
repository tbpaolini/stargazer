/**
 * @file Shared pure-JS utilities consolidated across `screen/` and `backend/`: chat/settings schemas, TSV parsers, reminder expiry, URL validation, and DOM micro-helpers.
 */
import { PACK_CONFIG } from "./pack_config.js";
import { DEFAULT_AI_PERSONALITY } from "./ai_assistants.js";

/* Chat & Settings Constants & Normalizers                                    */

export const CHAT_INDEX_PATH = "kin_chat/index.json";
export const KIN_SETTINGS_PATH = "state/kin_settings.json";
export const MAX_CHAT_MSGS = 120;

export const MIN_AI_MAX_TOKENS = 500;
export const MAX_AI_MAX_TOKENS = 16000;

export const DEFAULT_KIN_SETTINGS = {
 version: 1,
 autoApplyActions: true,
 lastSelectedId: null,
 assistants: {
  sky_assistant: { personality: DEFAULT_AI_PERSONALITY, temperature: 0.65, maxTokens: 4000, noReasoning: false },
  sky_expert: { personality: DEFAULT_AI_PERSONALITY, temperature: 0.7, maxTokens: 6000 }
 },
 summarization: {
  enabled: true,
  model: "kin/flash",
  flashMaxTokens: 4000,
  midMaxTokens: 6000,
  flashNoReasoning: true,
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

/**
 * Clamp a numeric input to an integer range with default fallback.
 * @param {any} val Raw value.
 * @param {number} min Minimum integer.
 * @param {number} max Maximum integer.
 * @param {number} def Default fallback.
 * @returns {number} Clamped integer.
 */
export function clampInt(val, min, max, def) {
 const n = Number(val);
 return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : def;
}

/**
 * Normalize and validate Kin Integration Options loaded from `state/kin_settings.json`.
 * @param {any} raw Raw parsed settings object.
 * @returns {typeof DEFAULT_KIN_SETTINGS} Normalized settings object.
 */
export function normalizeKinSettings(raw) {
 const s = raw && typeof raw === "object" ? raw : {};
 const sum = s.summarization && typeof s.summarization === "object" ? s.summarization : {};
 const ret = s.retention && typeof s.retention === "object" ? s.retention : {};
 const rem = s.reminderDefaults && typeof s.reminderDefaults === "object" ? s.reminderDefaults : {};
 const ast = s.assistants && typeof s.assistants === "object" ? s.assistants : {};
 const normAi = (src, def, allowNoReasoning = false) => {
  const o = src && typeof src === "object" ? src : {};
  const p = typeof o.personality === "string" && o.personality.trim() ? o.personality.trim().slice(0, 800) : def.personality;
  const t = Number(o.temperature);
  const out = {
   personality: p,
   temperature: Number.isFinite(t) ? Math.max(0, Math.min(1.2, Math.round(t * 20) / 20)) : def.temperature,
   maxTokens: clampInt(o.maxTokens, MIN_AI_MAX_TOKENS, MAX_AI_MAX_TOKENS, def.maxTokens)
  };
  if (allowNoReasoning) out.noReasoning = o.noReasoning === true;
  return out;
 };
 const maxAgeRaw = ret.maxChatAgeDays;
 const maxChatAgeDays = maxAgeRaw === null || maxAgeRaw === "unlimited" ? null : clampInt(maxAgeRaw, 1, 3650, DEFAULT_KIN_SETTINGS.retention.maxChatAgeDays);
 const maxBytesRaw = ret.maxStorageBytes;
 const maxStorageBytes = maxBytesRaw === null || maxBytesRaw === "unlimited" ? null : clampInt(maxBytesRaw, 65536, 104857600, DEFAULT_KIN_SETTINGS.retention.maxStorageBytes);
 return {
  version: 1,
  autoApplyActions: s.autoApplyActions !== false,
  lastSelectedId: typeof s.lastSelectedId === "string" && s.lastSelectedId.trim() ? s.lastSelectedId.trim().slice(0, 128) : null,
  assistants: {
   sky_assistant: normAi(ast.sky_assistant, DEFAULT_KIN_SETTINGS.assistants.sky_assistant, true),
   sky_expert: normAi(ast.sky_expert, DEFAULT_KIN_SETTINGS.assistants.sky_expert, false)
  },
  summarization: {
   enabled: sum.enabled !== false,
   model: sum.model === "kin/mid" ? "kin/mid" : "kin/flash",
   flashMaxTokens: clampInt(sum.flashMaxTokens, MIN_AI_MAX_TOKENS, MAX_AI_MAX_TOKENS, DEFAULT_KIN_SETTINGS.summarization.flashMaxTokens),
   midMaxTokens: clampInt(sum.midMaxTokens, MIN_AI_MAX_TOKENS, MAX_AI_MAX_TOKENS, DEFAULT_KIN_SETTINGS.summarization.midMaxTokens),
   flashNoReasoning: sum.flashNoReasoning !== false,
   inactivityMinutes: clampInt(sum.inactivityMinutes, 1, 240, DEFAULT_KIN_SETTINGS.summarization.inactivityMinutes),
   checkpointMessages: clampInt(sum.checkpointMessages, 2, 200, DEFAULT_KIN_SETTINGS.summarization.checkpointMessages),
   checkpointChars: clampInt(sum.checkpointChars, 500, 40000, DEFAULT_KIN_SETTINGS.summarization.checkpointChars),
   ttlHours: Number.isFinite(Number(sum.ttlHours)) ? Math.max(1, Math.min(168, Number(sum.ttlHours))) : DEFAULT_KIN_SETTINGS.summarization.ttlHours,
   maxSlotsPerKin: clampInt(sum.maxSlotsPerKin, 1, 10, DEFAULT_KIN_SETTINGS.summarization.maxSlotsPerKin)
  },
  retention: { maxChatAgeDays, maxStorageBytes },
  reminderDefaults: {
   delivery: rem.delivery === "now" || rem.delivery === "memory" ? rem.delivery : "soon",
   useLightSettings: rem.useLightSettings !== false
  }
 };
}

/**
 * Sanitize an ID segment for safe use in `kin files` storage paths.
 * @param {string} seg Raw identifier segment.
 * @returns {string} Safe alphanumeric/underscore/dash path segment.
 */
export function safeStorageSegment(seg) {
 return String(seg || "default").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "default";
}

/**
 * Compute the sharded `kin files` path for one Kin + chat thread.
 * @param {string} kinId Kin identifier.
 * @param {string} [chatId] Chat identifier (`"main"` or subject ID).
 * @returns {string} Relative path under `kin_chat/`.
 */
export function chatStoragePath(kinId, chatId = "main") {
 return `kin_chat/c_${safeStorageSegment(kinId)}_${safeStorageSegment(chatId || "main")}.json`;
}

/**
 * Compute the canonical index map key (`<kinId>::<chatId>`).
 * @param {string} kinId Kin identifier.
 * @param {string} [chatId] Chat identifier.
 * @returns {string} Composite key.
 */
export function chatIndexKey(kinId, chatId = "main") {
 return `${String(kinId || "default")}::${String(chatId || "main")}`;
}

/* Reminder Expiry Constants & Helpers                                        */

export const REMINDERS_PATH = "state/kin_reminders.json";
export const EXPIRED_RETENTION_MS = 30 * 86400000;

/**
 * Parse a `YYYY-MM-DD` date or full ISO timestamp into an end-of-day UTC epoch ms value.
 * @param {string} s Date/ISO string.
 * @returns {number} Epoch ms or `NaN`.
 */
export function parseUntilMs(s) {
 if (!s || typeof s !== "string") return NaN;
 const trimmed = s.trim();
 return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? Date.parse(`${trimmed}T23:59:59.999Z`) : Date.parse(trimmed);
}

/**
 * Determine whether a reminder record is expired.
 * @param {object|null} r Reminder record.
 * @param {number} [nowMs] Reference epoch ms.
 * @returns {boolean} True if expired.
 */
export function isReminderExpired(r, nowMs = Date.now()) {
 if (!r) return false;
 if (r.status === "expired") return true;
 if (r.recurrence === "once" && Number(r.firedCount || 0) >= 1 && !r.enabled) return true;
 if (r.recurrence === "count" && r.remainingCount != null && Number(r.remainingCount) <= 0 && !r.enabled) return true;
 if (r.recurrence === "until_date" && r.untilIso) {
  const ms = parseUntilMs(r.untilIso);
  if (Number.isFinite(ms) && nowMs > ms) return true;
 }
 return false;
}

/* Catalog TSV Parsers & Object Helpers                                       */

function optFloat(v) {
 if (v === undefined || v === null || v === "") return null;
 const n = parseFloat(v);
 return Number.isFinite(n) ? n : null;
}

/**
 * Parse a tab-separated GeoNames cities catalog into normalized city entries.
 * @param {string} tsvText Raw TSV text (with header row).
 * @returns {Array<object>} Parsed city entries (`n`, `a`, `s`, `cn`, `c`, `lat`, `lon`, `b`, `p`, `tz`).
 */
export function parseCitiesTsv(tsvText) {
 if (!tsvText) return [];
 const lines = tsvText.split(/\r?\n/);
 const cities = [];
 for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line) continue;
  const [name, ascii, admin1, country, cc, lat, lon, bortle, pop, tz] = line.split("\t");
  const latNum = parseFloat(lat), lonNum = parseFloat(lon);
  if (!name || !Number.isFinite(latNum) || !Number.isFinite(lonNum)) continue;
  cities.push({
   n: name, a: ascii || name, s: admin1 || "", cn: country || cc || "", c: cc || "",
   lat: latNum, lon: lonNum, b: parseInt(bortle, 10) || 6, p: parseInt(pop, 10) || 0, tz: tz || ""
  });
 }
 return cities;
}

/**
 * Parse a tab-separated HYG star catalog into normalized star objects.
 * @param {string} tsvText Raw TSV text (with header row).
 * @param {string} [tier] Catalog tier (`"core"` or `"amateur"`).
 * @returns {Array<object>} Parsed star objects.
 */
export function parseStarsTsv(tsvText, tier = "core") {
 if (!tsvText) return [];
 const lines = tsvText.split(/\r?\n/);
 const out = [];
 for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line) continue;
  const [hip, hr, ra, dec, mag, bv, dist, spect, con, bf, name] = line.split("\t");
  const raN = parseFloat(ra), decN = parseFloat(dec), magN = parseFloat(mag);
  if (!Number.isFinite(raN) || !Number.isFinite(decN) || !Number.isFinite(magN)) continue;
  out.push({
   kind: "star", tier, hip: hip || "", hr: hr || "", ra: raN, dec: decN, mag: magN,
   bv: optFloat(bv), distPc: optFloat(dist), spect: spect || "", con: con || "",
   bf: bf || "", name: name || "", credit: PACK_CONFIG.credits.stars
  });
 }
 return out;
}

/**
 * Parse a tab-separated OpenNGC deep-sky catalog into normalized DSO objects.
 * @param {string} tsvText Raw TSV text (with header row).
 * @param {string} [tier] Catalog tier (`"core"` or `"amateur"`).
 * @returns {Array<object>} Parsed DSO objects.
 */
export function parseDsoTsv(tsvText, tier = "core") {
 if (!tsvText) return [];
 const lines = tsvText.split(/\r?\n/);
 const out = [];
 for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line) continue;
  const [id, m, name, type, ra, dec, mag, size, con, alts, minAx, pa, hubble, surfBr, pax, z, distLy] = line.split("\t");
  const raN = parseFloat(ra), decN = parseFloat(dec);
  if (!Number.isFinite(raN) || !Number.isFinite(decN)) continue;
  out.push({
   kind: "dso", tier, id: id || m, messier: m || "", name: name || "", alts: alts || "",
   type: type || "Deep-Sky Object", ra: raN, dec: decN, mag: optFloat(mag),
   sizeArcmin: optFloat(size), minAxArcmin: optFloat(minAx), posAngDeg: optFloat(pa),
   hubble: hubble || "", surfBr: optFloat(surfBr), paxMas: optFloat(pax),
   redshift: optFloat(z), distLy: optFloat(distLy), con: con || "", credit: PACK_CONFIG.credits.dso
  });
 }
 return out;
}

/**
 * Compute shortest angular longitude difference in degrees across the ±180° antimeridian.
 * @param {number} a First longitude in degrees.
 * @param {number} b Second longitude in degrees.
 * @returns {number} Non-negative angular difference in degrees.
 */
export function lonDeltaDeg(a, b) {
 let d = Math.abs(Number(a) - Number(b)) % 360;
 return d > 180 ? 360 - d : d;
}

/**
 * Build a stable canonical storage/lookup key for a celestial object or event.
 * @param {object} obj Celestial object or event.
 * @returns {string} Canonical key.
 */
export function objectKey(obj) {
 if (!obj) return "";
 if (obj.key) return obj.key;
 if (obj.kind === "event") return obj.id || `event:${obj.name}`;
 return obj.kind === "star" ? `star:${obj.hip || obj.hr || obj.name}` : `${obj.kind}:${obj.id || obj.name}`;
}

/**
 * Resolve a clean display name for any celestial object or event.
 * @param {object} obj Celestial object or event.
 * @returns {string} Human-readable label.
 */
export function objectDisplayName(obj) {
 if (!obj) return "Unknown Object";
 return obj.name || obj.messier || obj.id || obj.bf || (obj.hip ? `HIP ${obj.hip}` : "Unknown Object");
}

/* Custom Pack Base URL Validation                                            */

/**
 * Validate and normalize an optional custom pack base URL on `https://raw.githubusercontent.com/<owner>/<repo>/<ref>`.
 * Rejects path traversal (`..`, `.%2e`, `%2e.`, `.`), control chars, credentials, queries, hashes, and non-443 ports.
 * @param {string} rawUrl Candidate custom base URL.
 * @returns {string} Normalized HTTPS base URL without trailing slash.
 */
export function validateCustomBaseUrl(rawUrl) {
 const s = String(rawUrl || "").trim().replace(/\/+$/, "");
 if (!s || s.length > 300 || /[\s\0\\]/.test(s)) throw new Error("Invalid custom pack URL");
 if (/(?:^|\/)\.\.?(?:\/|$)|%2e%2e|\.%2e|%2e\./i.test(s)) throw new Error("Custom pack URL contains unsafe path segments");
 let u;
 try { u = new URL(s); } catch { throw new Error("Malformed custom pack URL"); }
 if (u.protocol !== "https:" || u.hostname !== "raw.githubusercontent.com") throw new Error("Custom pack URL must use https://raw.githubusercontent.com/");
 if (u.username || u.password || u.search || u.hash || (u.port && u.port !== "443")) throw new Error("Custom pack URL cannot include credentials, port, query, or fragment");
 if (u.pathname.includes("//")) throw new Error("Custom pack URL path cannot contain empty segments");
 const segs = u.pathname.split("/").filter(Boolean);
 if (segs.length < 3 || segs.some((seg) => seg === "." || seg === ".." || /%2e/i.test(seg))) {
  throw new Error("Custom pack URL must include /<owner>/<repo>/<ref>");
 }
 return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

/**
 * Boolean wrapper around `validateCustomBaseUrl`.
 * @param {string} rawUrl Candidate URL.
 * @returns {boolean} True if valid.
 */
export function isAllowedCustomPackUrl(rawUrl) {
 try { validateCustomBaseUrl(rawUrl); return true; } catch { return false; }
}

/* Compact DOM & ID Micro-Helpers                                             */

/**
 * Generate a short collision-resistant client ID.
 * @returns {string} Unique ID string.
 */
export const uid = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

/**
 * Create a DOM element with optional class name and textContent.
 * @param {string} tag HTML tag name.
 * @param {string|null} [cls] Optional CSS class string.
 * @param {string} [txt] Optional textContent.
 * @returns {HTMLElement} Created element.
 */
export function mk(tag, cls, txt) {
 const e = document.createElement(tag);
 if (cls) e.className = cls;
 if (txt !== undefined) e.textContent = txt;
 return e;
}

/**
 * Create an `<option>` element with value and text.
 * @param {string} val Option value.
 * @param {string} txt Option label.
 * @returns {HTMLOptionElement} Created option element.
 */
export function mkOpt(val, txt) {
 const o = document.createElement("option");
 o.value = val;
 o.textContent = txt;
 return o;
}

const EMOJI_RUN_RE = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu;

/**
 * Append plain text into a DOM element while wrapping Unicode emoji sequences in
 * `<span class="nv-emoji">` so Night Vision red-channel filtering tints emojis cleanly.
 * @param {HTMLElement} el Target container element.
 * @param {string} text Raw text content.
 */
export function appendTextWithNvEmojis(el, text) {
 const str = String(text ?? "");
 if (!str) return;
 EMOJI_RUN_RE.lastIndex = 0;
 let last = 0, m;
 while ((m = EMOJI_RUN_RE.exec(str)) !== null) {
  if (m.index > last) el.appendChild(document.createTextNode(str.slice(last, m.index)));
  const sp = document.createElement("span");
  sp.className = "nv-emoji";
  sp.textContent = m[0];
  el.appendChild(sp);
  last = m.index + m[0].length;
 }
 if (last < str.length) el.appendChild(document.createTextNode(str.slice(last)));
}
