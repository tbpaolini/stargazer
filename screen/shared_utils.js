import { t } from "./i18n.js";
/** @file Shared pure-JS utilities consolidated across `screen/` and `backend/`: chat/settings schemas, TSV parsers, reminder expiry, URL validation and DOM micro-helpers */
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
/** Clamp a numeric input to an integer range with def fallback @param {any} val Raw value @param {num} min Minimum integer @param {num} max Maximum integer @param {num} def def fallback @returns {num} Clamped integer */
export function clampInt(val, min, max, def) {
 const n = Number(val);
 return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : def;
}
/** Normalize and validate Kin Integration opts loaded from `state/kin_settings.json` @param {any} raw Raw parsed settings obj @returns {typeof DEFAULT_KIN_SETTINGS} norm. settings obj */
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
/** Sanitize an ID segment for safe use in `kin files` storage paths @param {str} seg Raw ID segment @returns {str} Safe alphanumeric/underscore/dash path segment */
export function safeStorageSegment(seg) {
 return String(seg || "default").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48) || "default";
}
/** Compute sharded `kin files` path for one Kin + chat thread; Appends a deterministic 6-char hash suffix when `chatId` exceeds 48 chars to avoid truncation collisions @param {str} kinId Kin ID @param {str} [chatId] Chat ID (`"main"` or subject ID) @returns {str} Relative path under `kin_chat/` */
export function chatStoragePath(kinId, chatId = "main") {
 const rawChat = String(chatId || "main");
 const cleanChat = rawChat.replace(/[^A-Za-z0-9_-]/g, "_");
 let safeChat = cleanChat.slice(0, 48) || "default";
 if (cleanChat.length > 48 || rawChat.length > 48) {
	let h = 2166136261;
	for (let i = 0; i < rawChat.length; i++) h = Math.imul(h ^ rawChat.charCodeAt(i), 16777619) >>> 0;
	safeChat = `${cleanChat.slice(0, 41)}_${h.toString(36).padStart(6, "0").slice(-6)}`;
 }
 return `kin_chat/c_${safeStorageSegment(kinId)}_${safeChat}.json`;
}
/** Compute canonical index map key (`<kinId>::<chatId>`) @param {str} kinId Kin ID @param {str} [chatId] Chat ID @returns {str} Composite key */
export function chatIndexKey(kinId, chatId = "main") {
 return `${String(kinId || "default")}::${String(chatId || "main")}`;
}
/** Build a normalized `kin_chat/index.json` metadata row for a chat document @param {obj} doc Chat doc @param {obj|null} [oldMeta] Prior index row for backoff fields @returns {obj} Index metadata row */
export function buildChatMetaRow(doc, oldMeta = null) {
 const kinId = String(doc.kinId || "default"), chatId = String(doc.chatId || "main"), isMain = chatId === "main";
 const msgs = Array.isArray(doc.messages) ? doc.messages : [];
 const lastTs = msgs.length ? Number(msgs[msgs.length - 1].ts || doc.lastMessageAtMs || Date.now()) : Number(doc.lastMessageAtMs || doc.createdAtMs || Date.now());
 const unsummarizedCount = Number(doc.unsummarizedCount || 0);
 const row = {
  kinId, chatId, filePath: doc.filePath || chatStoragePath(kinId, chatId),
  kind: doc.kind || (isMain ? "main" : "subject"),
  subjectKind: doc.subjectKind || doc.subject?.kind || (isMain ? "main" : "object"),
  title: String(doc.title || (isMain ? "Main Chat" : chatId)),
  createdAtMs: Number(doc.createdAtMs || lastTs), lastMessageAtMs: lastTs,
  messageCount: msgs.length, unsummarizedCount,
  unsummarizedChars: Number(doc.unsummarizedChars || 0), summarizedAtMs: Number(doc.summarizedAtMs || 0)
 };
 if (oldMeta !== null || doc.summaryFailCount != null || doc.summaryNextRetryAtMs != null || doc.summaryPaused != null) {
  const grew = unsummarizedCount > Number(oldMeta?.unsummarizedCount || 0);
  row.summaryFailCount = grew ? 0 : Number(doc.summaryFailCount ?? oldMeta?.summaryFailCount ?? 0);
  row.summaryNextRetryAtMs = grew ? null : (doc.summaryNextRetryAtMs ?? oldMeta?.summaryNextRetryAtMs ?? null);
  row.summaryPaused = grew ? false : Boolean(doc.summaryPaused ?? oldMeta?.summaryPaused ?? false);
 }
 return row;
}
/* Reminder Expiry Constants & Helpers                                        */
export const REMINDERS_PATH = "state/kin_reminders.json";
export const EXPIRED_RETENTION_MS = 30 * 86400000;
/** Parse a `YYYY-MM-DD` date or full ISO timestamp into an end-of-day UTC epoch ms value @param {str} s Date/ISO str @returns {num} Epoch ms or `NaN` */
export function parseUntilMs(s) {
 if (!s || typeof s !== "string") return NaN;
 const trimmed = s.trim();
 return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? Date.parse(`${trimmed}T23:59:59.999Z`) : Date.parse(trimmed);
}
/** Check if a reminder record is expired @param {obj|null} r Reminder record @param {num} [nowMs] Now ms @returns {bool} True if expired */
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
/** Parse a tab-separated GeoNames cities catalog into norm. city entries @param {str} tsvText Raw TSV text (with header row) @returns {Array<obj>} Parsed city entries (`n`, `a`, `s`, `cn`, `c`, `lat`, `lon`, `b`, `p`, `tz`) */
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
/** Parse a tab-separated HYG star catalog into norm. star objects @param {str} tsvText Raw TSV text (with header row) @param {str} [tier] Catalog tier (`"core"` or `"amateur"`) @returns {Array<obj>} Parsed star objects */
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
/** Parse a tab-separated OpenNGC deep-sky catalog into norm; DSO objects @param {str} tsvText Raw TSV text (with header row) @param {str} [tier] Catalog tier (`"core"` or `"amateur"`) @returns {Array<obj>} Parsed DSO objects */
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
/** Parse trivia TSV (`key\ttrivia\twiki\tsimbad[\tkin_trivia]`) @param {str} txt Raw TSV @returns {obj} Key map */
export function parseTriviaTsv(txt) {
 const ls = String(txt || "").split(/\r?\n/), out = {}, u = (x) => x.replace(/\\n/g, "\n");
 for (let i = 1; i < ls.length; i++) {
	const [key, t, w, s, k] = ls[i].split("\t");
	if (key && t) out[key] = { t: u(t), ...(w && { w }), ...(s && { s }), ...(k && { k: u(k) }) };
 }
 return out;
}
/** Compute shortest angular longitude difference deg across the ±180° antimeridian @param {num} a First longitude deg @param {num} b Second longitude deg @returns {num} Non-negative angular difference deg */
export function lonDeltaDeg(a, b) {
 let d = Math.abs(Number(a) - Number(b)) % 360;
 return d > 180 ? 360 - d : d;
}
/** Build a stable canonical storage/lookup key for a celestial obj or event @param {obj} obj Celestial obj or event @returns {str} Canonical key */
export function objectKey(obj) {
 if (!obj) return "";
 if (obj.key) return obj.key;
 if (obj.kind === "event") return obj.id || `event:${obj.name}`;
 return obj.kind === "star" ? `star:${obj.hip || obj.hr || obj.name}` : `${obj.kind}:${obj.id || obj.name}`;
}
/** Resolve a clean display name for any celestial obj or event @param {obj} obj Celestial obj or event @returns {str} Human-readable label */
export function objectDisplayName(obj) {
 if (!obj) return "Unknown Object";
 return obj.name || obj.messier || obj.id || obj.bf || (obj.hip ? `HIP ${obj.hip}` : "Unknown Object");
}
/* Custom Pack Base URL Validation                                            */
/** Validate and normalize an optional custom pack base URL on `https://raw.githubusercontent.com/<owner>/<repo>/<ref>`; Rejects path traversal (`..`, `.%2e`, `%2e.`, `.`), control chars, credentials, queries, hashes and non-443 ports @param {str} rawUrl Candidate custom base URL @returns {str} norm; HTTPS base URL without trailing slash */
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
/** Boolean wrapper around `validateCustomBaseUrl` @param {str} rawUrl Candidate URL @returns {bool} True if valid */
export function isAllowedCustomPackUrl(rawUrl) {
 try { validateCustomBaseUrl(rawUrl); return true; } catch { return false; }
}
/* Compact DOM & ID Micro-Helpers                                             */
/** Generate a short collision-resistant client ID @returns {str} Unique ID str */
export const uid = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
/** Create a DOM element with optional class name and textContent @param {str} tag HTML tag name @param {str|null} [cls] CSS class str @param {str} [txt] textContent @returns {HTMLElement} Created element */
export function mk(tag, cls, txt) {
 const e = document.createElement(tag);
 if (cls) e.className = cls;
 if (txt !== undefined) e.textContent = txt;
 return e;
}
/** Create an `<option>` element with value and text @param {str} val Option value @param {str} txt Option label @returns {HTMLOptionElement} Created option element */
export function mkOpt(val, txt) {
 const o = document.createElement("option");
 o.value = val;
 o.textContent = txt;
 return o;
}
/** Build a DOM element with attribute/text/state shorthands and child nodes @param {str} tag HTML tag @param {obj} [attrs] Attributes/flags @param {...any} children Child nodes or strings @returns {HTMLElement} Created element */
export function el(tag, attrs = {}, ...children) {
 const node = document.createElement(tag);
 for (const [key, val] of Object.entries(attrs || {})) {
  if (val === null || val === undefined || val === false) continue;
  if (key === "class") node.className = val;
  else if (key === "text") node.textContent = String(val);
  else if (key === "checked" || key === "disabled") node[key] = Boolean(val);
  else if (key === "inert" && val) node.setAttribute("inert", "");
  else node.setAttribute(key, val === true ? "" : String(val));
 }
 for (const child of children.flat()) {
  if (child !== null && child !== undefined && child !== false) node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
 }
 return node;
}
/** Create a button element with text or child node(s) and optional click handler @param {str} cls CSS classes @param {str|Node|Array<Node|str>} content Button label or child node(s) @param {Function|null} [onClick] Optional click listener @param {obj} [attrs] Extra attributes @returns {HTMLButtonElement} Created button */
export function mkBtn(cls, content, onClick = null, attrs = {}) {
 const isNodes = Array.isArray(content) || (content && typeof content === "object");
 const b = isNodes
  ? el("button", { type: "button", class: cls, ...attrs }, content)
  : el("button", { type: "button", class: cls, text: content, ...attrs });
 if (onClick) b.addEventListener("click", onClick);
 return b;
}
/** Create a labeled form field wrapper (`<label class="kin-rem-field">`) @param {str} labelText Label text @param {HTMLElement} controlEl Form control @param {obj} [attrs] Extra label attributes @returns {HTMLLabelElement} Field wrapper */
export function mkField(labelText, controlEl, attrs = {}) {
 const forId = attrs.for || controlEl?.id || null;
 return el("label", { class: attrs.class || "kin-rem-field", id: attrs.id || null, for: forId, style: attrs.style || null }, mk("span", "muted-small", labelText), controlEl);
}
const EMOJI_RUN_RE = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu;
/** Append plain text into a DOM element while wrapping Unicode emoji sequences in `<span class="nv-emoji">` so Night Vision red-channel filtering tints emojis cleanly @param {HTMLElement} el Target container element @param {str} text Raw text content */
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
/* Time Machine Speed Presets & Formatting                                    */
export const TM_SPEEDS = [0, 60, 900, 3600, 21600, 86400];
export const TM_SPEED_LABELS = ["Paused", "1m/s", "15m/s", "1h/s", "6h/s", "1d/s"];
/** Format any simulation playback speed (preset or custom) into a concise label; Never returns `"Paused"` for a non-zero speed @param {num} speed Sim seconds per real second @param {obj} [opts] flags (`timeLive`) @returns {str} Display label (e.g., `"Live"`, `"Paused"`, `"15m/s"`, `"-2.5m/s"`, `"10x"`) */
export function formatPlaybackSpeed(speed, { timeLive = false } = {}) {
 if (timeLive) return t("tm.live");
 if (!Number.isFinite(speed) || speed === 0) return t("tm.speed_paused");
 const sign = speed < 0 ? "-" : "";
 const abs = Math.abs(speed);
 const idx = TM_SPEEDS.indexOf(abs);
 if (idx >= 0) return sign + TM_SPEED_LABELS[idx];
 const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ""));
 if (abs < 60) return `${sign}${fmt(abs)}x`;
 if (abs < 3600) return `${sign}${fmt(abs / 60)}m/s`;
 if (abs < 86400) return `${sign}${fmt(abs / 3600)}h/s`;
 return `${sign}${fmt(abs / 86400)}d/s`;
}
/** Step playback speed forward (`dir > 0`) or backward (`dir < 0`) across `TM_SPEEDS` presets smoothly even when starting from a custom non-preset speed @param {num} currentSpeed cur sim speed (sec/real sec) @param {num} dir Step direction (`> 0` forward, `< 0` reverse) @returns {num} Next preset speed */
export function stepPlaybackSpeed(currentSpeed, dir) {
 const cur = Number.isFinite(currentSpeed) ? currentSpeed : 0;
 if (dir > 0) {
	if (cur <= 0) return TM_SPEEDS[1];
	for (let i = 1; i < TM_SPEEDS.length; i++) if (TM_SPEEDS[i] > cur) return TM_SPEEDS[i];
	return TM_SPEEDS[TM_SPEEDS.length - 1];
 }
 if (cur >= 0) return -TM_SPEEDS[1];
 const abs = Math.abs(cur);
 for (let i = 1; i < TM_SPEEDS.length; i++) if (TM_SPEEDS[i] > abs) return -TM_SPEEDS[i];
 return -TM_SPEEDS[TM_SPEEDS.length - 1];
}
/* Reminder Time Window Helpers                                               */
/** Parse `"HH:MM"` or numeric minute-of-day (`0..1439`) @param {any} val Raw time value @returns {num|null} Minutes since midnight (`0..1439`) or `null` */
export function parseTimeMinutes(val) {
 if (val === null || val === undefined || val === "" || typeof val === "boolean") return null;
 if (typeof val === "number" && Number.isFinite(val)) {
	const m = Math.round(val);
	return m >= 0 && m <= 1439 ? m : null;
 }
 const s = String(val).trim();
 const match = /^(\d{1,2}):(\d{2})$/.exec(s);
 if (!match) return null;
 const hh = parseInt(match[1], 10), mm = parseInt(match[2], 10);
 return hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 ? hh * 60 + mm : null;
}
/** Format minute-of-day (`0..1439`) as `"HH:MM"` @param {num} min Minutes since midnight @returns {str} Zero-padded `"HH:MM"` str */
export function formatTimeMinutes(min) {
 const m = ((Math.round(Number(min) || 0) % 1440) + 1440) % 1440;
 return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
/** Normalize a reminder local Time Window config (supports overnight wraparound where `startMin > endMin`) @param {any} raw Raw window obj (`{enabled,startMin,endMin}` or `{start:"HH:MM",end:"HH:MM"}`) @returns {{enabled:bool,startMin:num,endMin:num}} norm. time window */
export function normalizeTimeWindow(raw) {
 const def = { enabled: false, startMin: 1140, endMin: 1410 }; // 19:00–23:30
 if (!raw || typeof raw !== "object") return def;
 const sMin = parseTimeMinutes(raw.startMin ?? raw.start);
 const eMin = parseTimeMinutes(raw.endMin ?? raw.end);
 const hasBounds = sMin !== null && eMin !== null;
 const enabled = raw.enabled === true || (raw.enabled !== false && hasBounds && (raw.start != null || raw.end != null));
 return {
	enabled: Boolean(enabled),
	startMin: sMin !== null ? sMin : def.startMin,
	endMin: eMin !== null ? eMin : def.endMin
 };
}
/** Format an active reminder time window for display (empty str when disabled) @param {obj|null} tw norm. or raw time window @returns {str} Label like `"19:00–23:30"` or `""` */
export function formatTimeWindowLabel(tw) {
 const n = normalizeTimeWindow(tw);
 return n.enabled ? `${formatTimeMinutes(n.startMin)}–${formatTimeMinutes(n.endMin)}` : "";
}
/** Compute local minute-of-day (`0..1439`) for a Date given a UTC offset min @param {Date} dt UTC timestamp @param {num} [tzOffsetMin=0] Local UTC offset min @returns {num} Minutes since local midnight */
export function getLocalMinutesOfDay(dt, tzOffsetMin = 0) {
 return ((dt.getUTCHours() * 60 + dt.getUTCMinutes() + Math.round(Number(tzOffsetMin) || 0)) % 1440 + 1440) % 1440;
}
/** Check if a local minute-of-day falls inside a reminder Time Window (supports overnight wraparound) @param {num} localMin Local minute-of-day (`0..1439`) @param {obj|null} tw norm. or raw time window @returns {bool} True if allowed */
export function isMinutesInTimeWindow(localMin, tw) {
 const n = normalizeTimeWindow(tw);
 if (!n.enabled) return true;
 if (n.startMin === n.endMin) return false;
 if (n.startMin < n.endMin) return localMin >= n.startMin && localMin <= n.endMin;
 return localMin >= n.startMin || localMin <= n.endMin;
}
/** Clamp a notification wake timestamp into the active local Time Window containing `eventMs`; Returns `wakeMs` unchanged if already inside the window or disabled, snaps forward to the window's local start if `wakeMs` falls just before it or returns `null` if it cannot fit @param {num} wakeMs Proposed wake epoch ms @param {num} eventMs Event/observing epoch ms (must be inside `tw`) @param {num} tzOffsetMin Local UTC offset min @param {obj|null} tw Time window config @returns {num|null} Clamped wake epoch ms or `null` */
export function clampWakeIntoTimeWindow(wakeMs, eventMs, tzOffsetMin, tw) {
 const n = normalizeTimeWindow(tw);
 if (!n.enabled) return wakeMs;
 if (n.startMin === n.endMin) return null;
 const evMin = getLocalMinutesOfDay(new Date(eventMs), tzOffsetMin);
 if (!isMinutesInTimeWindow(evMin, n)) return null;
 if (isMinutesInTimeWindow(getLocalMinutesOfDay(new Date(wakeMs), tzOffsetMin), n)) return wakeMs;
 const deltaMin = ((evMin - n.startMin) % 1440 + 1440) % 1440;
 const winStartMs = eventMs - deltaMin * 60000;
 if (winStartMs >= wakeMs && winStartMs <= eventMs) return winStartMs;
 return null;
}
/* Shared Numeric, Coord, Filter, Status & Clipboard Helpers                  */
export const FILTER_KEYS = [
 "lightPollution", "daylight", "weather", "constellations", "constellationLabels",
 "starLabels", "dsos", "planets", "events", "milkyWay", "horizon", "altAzGrid",
 "eqGrid", "ecliptic", "nightVision"
];
/** Strictly coerce a value to a finite num, rejecting `null`, `undefined`, `""` and booleans @param {any} v Candidate value @returns {num|null} Finite num or `null` */
export function optNum(v) {
 if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
 const n = Number(v);
 return Number.isFinite(n) ? n : null;
}
/** Parse a `"lat, lon"` or `"lat lon"` coordinate query into validated coords @param {str} q User input str @returns {{lat:num,lon:num}|null} coords or `null` */
export function parseCoordQuery(q) {
 const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(q || ""));
 if (!m) return null;
 const lat = parseFloat(m[1]), lon = parseFloat(m[2]);
 return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
/** Update a transient status badge element with optional auto-clear timer; Matches `.kin-opt-status` CSS states (`saving`, `saved`, `error`, `idle`) @param {HTMLElement|null} el Badge element @param {"idle"|"saving"|"saved"|"error"} state Visual status state @param {str} [text=""] Status text @param {Map<str,any>|null} [timers=null] Mutable timer Map keyed by `key` @param {str} [key="opt"] Key inside `timers` @param {num} [clearMs=2500] Auto-clear delay in ms for `"saved"` (`0` = keep) */
export function setStatusBadge(el, state, text = "", timers = null, key = "opt", clearMs = 2500) {
 if (!el) return;
 if (timers && timers.has(key)) {
	clearTimeout(timers.get(key));
	timers.delete(key);
 }
 el.textContent = text;
 el.classList.remove("is-saving", "is-saved", "is-error");
 if (state === "saving") el.classList.add("is-saving");
 else if (state === "saved") {
	el.classList.add("is-saved");
	if (clearMs > 0 && timers) {
	 const t = setTimeout(() => {
		timers.delete(key);
		if (el.classList.contains("is-saved")) {
		 el.textContent = "";
		 el.classList.remove("is-saved");
		}
	 }, clearMs);
	 timers.set(key, t);
	}
 } else if (state === "error") el.classList.add("is-error");
}
/** Copy text to clipboard with sandboxed-iframe `execCommand("copy")` fallback @param {str} text Text to copy @returns {Promise<bool>} True if copy succeeded */
export async function copyTextSafe(text) {
 const s = String(text ?? "");
 if (!s) return false;
 try {
	if (navigator?.clipboard?.writeText) { await navigator.clipboard.writeText(s); return true; }
 } catch { /* fallback below */ }
 try {
	const ta = document.createElement("textarea");
	ta.value = s;
	ta.setAttribute("readonly", "");
	ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
	document.body.appendChild(ta);
	ta.select();
	const ok = document.execCommand("copy");
	ta.remove();
	return Boolean(ok);
 } catch { return false; }
}
