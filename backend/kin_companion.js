/** @file Backend Kin companion turn runner: builds structured context prompts, executes 2-step search and validates UI actions */
import { kinKins, kinAsk, kinAiChatCompletion, filesGetJson, filesPut, debugLog } from "./kin_cli.js";
import { loadAllCatalogs, resolveLocation, needsCityCatalogForLocation, searchCelestialObjects, attachDynamicComets } from "./catalog_loader.js";
import { getCachedEvents } from "./events_updater.js";
import { fetchAndCacheWeather, selectWeatherFromPayload, lookupTimezoneForCoords } from "./weather.js";
import { buildUnifiedEvents, searchEvents, resolveIanaOffsetMinutes, formatDateTimeInTz, formatUtcOffset } from "../screen/events_engine.js";
import { checkReminderFeasibility } from "../screen/reminder_feasibility.js";
import { findUpcomingWindows, buildVisibilityQueryFromInput } from "../screen/planner_engine.js";
import { searchCitiesWithFuzzy, normalizeSearchText } from "../screen/search_utils.js";
import { getAiAssistant, DEFAULT_AI_PERSONALITY } from "../screen/ai_assistants.js";
import { MIN_AI_MAX_TOKENS, MAX_AI_MAX_TOKENS, FILTER_KEYS, optNum as toFiniteNum } from "../screen/shared_utils.js";
import { loadKinSettings } from "./chat_store.js";
const PROMPT_MAX_CHARS = 7800;
const VALID_SCOPES = new Set(["objects", "events", "cities", "log", "visibility"]);
const EMPTY_SEARCH_TERMS = new Set(["null", "none", "n/a", "na", "undefined", "-", "nil"]);
const VALID_ACTIONS = new Set([
 "slew", "select_object", "jump_event", "set_location", "set_time", "playback",
 "pin", "follow", "toggle_filter", "set_optics", "log_object", "manage_reminder",
 "find_visibility_windows"
]);
const EQUIP_MODES = new Set(["naked_eye", "amateur", "long_exposure"]);
const REM_TRIGGERS = new Set(["object_best_vis", "event_before", "event_best_vis", "visible_count"]);
const REM_CATS = new Set(["any", "planets", "dsos", "events"]);
const CARDINAL_DIRS = new Set(["N", "NE", "E", "SE", "S", "SW", "W", "NW"]);
const BASE_ACTION_SPEC = `{"type":"slew","az":0..360,"alt":-85..89,"fov":5..120}; {"type":"select_object","query":"..."}; {"type":"jump_event","query":"...","bestLocation?":true}; {"type":"set_location","name":"...","lat":0,"lon":0}|{"type":"set_location","query":"..."}; {"type":"set_time","iso":"..."}|{"type":"set_time","live":true}; {"type":"playback","speed":±0..86400}; {"type":"follow","query":"..."}|{"type":"follow","stop":true}; {"type":"pin","query":"...","remove?":true}|{"type":"pin","clearAll":true}; {"type":"toggle_filter","lightPollution|daylight|weather|constellations|constellationLabels|starLabels|dsos|planets|events|milkyWay|horizon|altAzGrid|eqGrid|ecliptic|nightVision":bool}; {"type":"set_optics","equipmentMode":"naked_eye"|"amateur"|"long_exposure","bortle":1..9,"fovReticleDeg":0..20,"manualMagLimit":null|1..14}; {"type":"log_object","query":"...","favorite?":bool,"observed?":bool}; {"type":"find_visibility_windows","query":"...","location?":"city|preset|default|current","triggerType?":"object_best_vis|event_best_vis|event_before|visible_count","days?":90,"timeWindowStart?":"HH:MM","timeWindowEnd?":"HH:MM","skyRegionPreset?":"N..NW","minAlt?":10,"useLightSettings?":true}`;
const REM_ACTION_SPEC = `{"type":"manage_reminder","mode":"create"|"cancel","id?":"...","title?":"...","triggerType?":"object_best_vis"|"event_before"|"event_best_vis"|"visible_count","query?":"...","leadMinutes?":60,"category?":"any|planets|dsos|events","minCount?":1,"delivery?":"soon|now|memory","recurrence?":"once|always","timeWindowStart?":"HH:MM","timeWindowEnd?":"HH:MM"}`;
const REM_DELIVS = new Set(["soon", "now", "memory"]);
/** Escape raw unescaped control characters (`\n`, `\r`, `\t`) appearing inside JSON str literals @param {str} jsonStr Candidate JSON substring @returns {str} Repaired JSON str */
function escapeControlCharsInJsonStrings(jsonStr) {
 let out = "", inStr = false, esc = false;
 for (let i = 0; i < jsonStr.length; i++) {
	const ch = jsonStr[i];
	if (inStr) {
	 if (esc) { out += ch; esc = false; continue; }
	 if (ch === "\\") { out += ch; esc = true; continue; }
	 if (ch === '"') { out += ch; inStr = false; continue; }
	 if (ch === "\n") { out += "\\n"; continue; }
	 if (ch === "\r") { out += "\\r"; continue; }
	 if (ch === "\t") { out += "\\t"; continue; }
	 if (ch.charCodeAt(0) < 0x20) { out += " "; continue; }
	 out += ch;
	} else {
	 if (ch === '"') inStr = true;
	 out += ch;
	}
 }
 return out;
}
/** Normalize escaped literal `\n` and hallucinated standalone `/n` sequences into real line breaks without corrupting URLs or normal slash words (`y/n`, `yes/no`, `and/no`) @param {str} text Raw reply text @returns {str} Text with norm. line breaks */
export function normalizeReplyNewlines(text) {
 return String(text || "")
	.replace(/\\r\\n|\\n/g, "\n")
	.replace(/(?<![:/A-Za-z0-9])\/n(?![A-Za-z0-9_/-])/g, "\n")
	.replace(/(?<=[.!?:;])\s*\/n(?=[A-Z0-9•*#-])/g, "\n")
	.replace(/(^|\s)\/n(?=[A-Z0-9•*#-])/g, "\n")
	.replace(/\r\n/g, "\n")
	.replace(/\n{3,}/g, "\n\n")
	.trim();
}
/** Extract the first balanced top-level JSON obj literal from a raw LLM str; Ignores quotes outside braces and retries with escaped control characters inside JSON strings @param {str} str Raw reply text @returns {obj|null} Parsed JSON obj or null */
function extractFirstJsonObject(str) {
 let depth = 0, start = -1, inStr = false, esc = false;
 for (let i = 0; i < str.length; i++) {
	const ch = str[i];
	if (depth > 0 && inStr) {
	 if (esc) { esc = false; continue; }
	 if (ch === "\\") { esc = true; continue; }
	 if (ch === '"') inStr = false;
	 continue;
	}
	if (depth > 0 && ch === '"') { inStr = true; continue; }
	if (ch === "{") { if (depth === 0) start = i; depth++; }
	else if (ch === "}" && depth > 0) {
	 depth--;
	 if (depth === 0 && start >= 0) {
		const slice = str.slice(start, i + 1);
		try { return JSON.parse(slice); } catch {
		 try { return JSON.parse(escapeControlCharsInJsonStrings(slice)); } catch { start = -1; }
		}
	 }
	}
 }
 return null;
}
/** Salvage the `"reply"` str (and any complete `"actions"` items) from a truncated JSON envelope so raw JSON never leaks into the chat UI when a model hits `max_tokens` @param {str} raw Cleaned raw response str @returns {{reply:str,actions:Array<obj>}|null} Salvaged fields or null */
function salvageTruncatedReplyJson(raw) {
 const m = raw.match(/"reply"\s*:\s*"/);
 if (!m) return null;
 let i = m.index + m[0].length;
 let out = "";
 while (i < raw.length) {
	const ch = raw[i];
	if (ch === "\\") {
	 const nxt = raw[i + 1];
	 if (nxt === undefined) break;
	 if (nxt === "n") out += "\n";
	 else if (nxt === "r") out += "\r";
	 else if (nxt === "t") out += "\t";
	 else if (nxt === '"' || nxt === "\\" || nxt === "/") out += nxt;
	 else if (nxt === "u" && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))) {
		out += String.fromCharCode(parseInt(raw.slice(i + 2, i + 6), 16));
		i += 4;
	 } else out += nxt;
	 i += 2;
	 continue;
	}
	if (ch === '"') break;
	out += ch;
	i++;
 }
 const actions = [];
 const actMatch = raw.slice(i).match(/"actions"\s*:\s*\[/);
 if (actMatch) {
	let pos = i + actMatch.index + actMatch[0].length;
	while (pos < raw.length) {
	 const brace = raw.indexOf("{", pos);
	 if (brace < 0) break;
	 const obj = extractFirstJsonObject(raw.slice(brace));
	 if (!obj) break;
	 actions.push(obj);
	 pos = brace + 1;
	 // Advance past this matched object
	 let d = 0, s = false, e = false;
	 for (let j = brace; j < raw.length; j++) {
		const c = raw[j];
		if (s) { if (e) e = false; else if (c === "\\") e = true; else if (c === '"') s = false; continue; }
		if (c === '"') { s = true; continue; }
		if (c === "{") d++;
		else if (c === "}") { d--; if (d === 0) { pos = j + 1; break; } }
	 }
	}
 }
 return out.trim() ? { reply: out.trim(), actions } : null;
}
/** Normalize prior turns into strictly alternating `user`/`assistant` history ending in `"assistant"` @param {Array<obj>} history Raw turns @param {str} currentUserText Current msg @param {obj} [opts] `{maxTurns,maxChars}` @returns {Array<{role:str,content:str}>} */
export function normalizeAlternatingHistory(history = [], currentUserText = "", { maxTurns = 8, maxChars = 400 } = {}) {
 const curTrim = String(currentUserText || "").trim().slice(0, maxChars);
 const filtered = (Array.isArray(history) ? history : [])
	.filter((m) => m && typeof m === "object" && !m.synthetic && !m.failed && typeof m.text === "string" && m.text.trim())
	.map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: String(m.text).trim().slice(0, maxChars) }));
 if (filtered.length && curTrim && filtered[filtered.length - 1].role === "user" && filtered[filtered.length - 1].content === curTrim) {
	filtered.pop();
 }
 const sliced = filtered.slice(-maxTurns);
 const out = [];
 for (const m of sliced) {
	if (!out.length && m.role !== "user") continue;
	if (out.length && out[out.length - 1].role === m.role) {
	 out[out.length - 1].content = `${out[out.length - 1].content}\n\n${m.content}`.slice(0, maxChars * 2);
	} else {
	 out.push({ ...m });
	}
 }
 if (out.length && out[out.length - 1].role === "user") out.pop();
 return out;
}
/** Unwrap nested, alias, or shorthand action payloads into flat `{type,...}` form @param {any} a Candidate action @returns {obj|null} */
function normalizeRawAction(a) {
 if (!a || typeof a !== "object" || Array.isArray(a)) return null;
 if (typeof a.type === "string" && VALID_ACTIONS.has(a.type)) return a;
 if (typeof a.action === "string" && VALID_ACTIONS.has(a.action)) return { ...a, type: a.action };
 const keys = Object.keys(a).filter((k) => VALID_ACTIONS.has(k));
 if (keys.length !== 1) return null;
 const k = keys[0], v = a[k];
 if (v && typeof v === "object" && !Array.isArray(v)) return { ...v, type: k };
 if (typeof v === "string" && v.trim()) {
	const s = v.trim();
	if (k === "set_time") return s.toLowerCase() === "live" ? { type: k, live: true } : { type: k, iso: s };
	if (k === "set_optics") return { type: k, equipmentMode: s };
	if (k === "select_object" || k === "jump_event" || k === "follow" || k === "pin" || k === "set_location") return { type: k, query: s };
 }
 if (k === "playback" && toFiniteNum(v) !== null) return { type: k, speed: v };
 if (k === "set_time" && v === true) return { type: k, live: true };
 if (k === "follow" && v === false) return { type: k, stop: true };
 return null;
}
/** Validate and clamp a single Kin-emitted UI action obj; Accepts both flat (`{"type":"set_time","iso":"..."}`) and nested (`{"set_time":{"iso":"..."}}`) forms @param {obj} a Raw action obj from a Kin JSON reply @returns {obj|null} Sanitized action obj or null if invalid */
export function sanitizeKinAction(a, { allowReminders = true } = {}) {
 const raw = normalizeRawAction(a);
 if (!raw || !VALID_ACTIONS.has(raw.type)) return null;
 a = raw;
 if (!allowReminders && a.type === "manage_reminder") return null;
 const t = a.type;
 if (t === "slew") {
	const out = { type: t };
	const az = toFiniteNum(a.az), alt = toFiniteNum(a.alt), fov = toFiniteNum(a.fov);
	if (az !== null) out.az = ((az % 360) + 360) % 360;
	if (alt !== null) out.alt = Math.max(-85, Math.min(89, alt));
	if (fov !== null) out.fov = Math.max(5, Math.min(120, fov));
	return (az !== null || alt !== null || fov !== null) ? out : null;
 }
 if (t === "select_object") {
	const q = String(a.query || "").trim().slice(0, 120);
	return q ? { type: t, query: q } : null;
 }
 if (t === "jump_event") {
	const q = String(a.query || "").trim().slice(0, 120);
	return q ? { type: t, query: q, ...(a.bestLocation === true ? { bestLocation: true } : {}) } : null;
 }
 if (t === "follow") {
	if (a.stop === true) return { type: t, stop: true };
	const q = String(a.query || "").trim().slice(0, 120);
	return q ? { type: t, query: q } : null;
 }
 if (t === "pin") {
	if (a.clearAll === true) return { type: t, clearAll: true };
	const q = String(a.query || "").trim().slice(0, 120);
	return q ? { type: t, query: q, ...(a.remove === true ? { remove: true } : {}) } : null;
 }
 if (t === "set_location") {
	const lat = toFiniteNum(a.lat), lon = toFiniteNum(a.lon);
	if (lat !== null && lon !== null) {
	 return { type: t, name: String(a.name || "Custom Location").trim().slice(0, 80), lat: Math.max(-90, Math.min(90, lat)), lon: Math.max(-180, Math.min(180, lon)) };
	}
	const q = String(a.query || a.name || "").trim().slice(0, 120);
	return q ? { type: t, query: q } : null;
 }
 if (t === "set_time") {
	if (a.live === true) return { type: t, live: true };
	if (typeof a.iso === "string" && Number.isFinite(Date.parse(a.iso))) return { type: t, iso: new Date(Date.parse(a.iso)).toISOString() };
	return null;
 }
 if (t === "playback") {
	const sp = toFiniteNum(a.speed);
	return sp !== null ? { type: t, speed: Math.max(-86400, Math.min(86400, Math.round(sp))) } : null;
 }
 if (t === "toggle_filter") {
	const out = { type: t };
	let count = 0;
	for (const k of FILTER_KEYS) { if (typeof a[k] === "boolean") { out[k] = a[k]; count++; } }
	return count > 0 ? out : null;
 }
 if (t === "set_optics") {
	const out = { type: t };
	let count = 0;
	if (typeof a.equipmentMode === "string" && EQUIP_MODES.has(a.equipmentMode)) { out.equipmentMode = a.equipmentMode; count++; }
	const bortle = toFiniteNum(a.bortle), ret = toFiniteNum(a.fovReticleDeg);
	if (bortle !== null) { out.bortle = Math.max(1, Math.min(9, Math.round(bortle))); count++; }
	if (ret !== null) { out.fovReticleDeg = Math.max(0, Math.min(20, ret)); count++; }
	if (a.manualMagLimit === null) { out.manualMagLimit = null; count++; }
	else {
	 const mml = toFiniteNum(a.manualMagLimit);
	 if (mml !== null) { out.manualMagLimit = Math.max(1, Math.min(14, mml)); count++; }
	}
	return count > 0 ? out : null;
 }
 if (t === "log_object") {
	const q = String(a.query || "").trim().slice(0, 120);
	if (!q) return null;
	const out = { type: t, query: q };
	let count = 0;
	if (typeof a.favorite === "boolean") { out.favorite = a.favorite; count++; }
	if (typeof a.observed === "boolean") { out.observed = a.observed; count++; }
	return count > 0 ? out : null;
 }
 if (t === "manage_reminder") {
	const mode = String(a.mode || "").toLowerCase();
	if (mode !== "create" && mode !== "cancel") return null;
	const out = { type: t, mode };
	const id = typeof a.id === "string" ? a.id.trim().slice(0, 64) : "";
	const title = typeof a.title === "string" ? a.title.trim().slice(0, 80) : "";
	const query = typeof (a.query || a.target || a.event) === "string" ? String(a.query || a.target || a.event).trim().slice(0, 120) : "";
	if (id) out.id = id;
	if (title) out.title = title;
	if (query) out.query = query;
	if (mode === "cancel") return (id || query || title) ? out : null;
	const minC = toFiniteNum(a.minCount);
	const lead = toFiniteNum(a.leadMinutes);
	const trig = REM_TRIGGERS.has(a.triggerType) ? a.triggerType : ((REM_CATS.has(a.category) || minC !== null) ? "visible_count" : "object_best_vis");
	out.triggerType = trig;
	if (trig !== "visible_count" && !query) return null;
	if (lead !== null) out.leadMinutes = Math.max(5, Math.min(1440, Math.round(lead)));
	if (REM_CATS.has(a.category)) out.category = a.category;
	if (minC !== null) out.minCount = Math.max(1, Math.min(50, Math.round(minC)));
	if (REM_DELIVS.has(a.delivery)) out.delivery = a.delivery;
	const rawRec = String(a.recurrence || "").toLowerCase();
	if (rawRec === "once") out.recurrence = "once";
	else if (rawRec === "always" || rawRec === "forever") out.recurrence = "forever";
	const twStart = typeof a.timeWindowStart === "string" && /^\d{1,2}:\d{2}$/.test(a.timeWindowStart.trim()) ? a.timeWindowStart.trim() : null;
	const twEnd = typeof a.timeWindowEnd === "string" && /^\d{1,2}:\d{2}$/.test(a.timeWindowEnd.trim()) ? a.timeWindowEnd.trim() : null;
	if (twStart && twEnd) { out.timeWindowStart = twStart; out.timeWindowEnd = twEnd; }
	return out;
 }
 if (t === "find_visibility_windows") {
	const rawTrig = String(a.triggerType || "").trim();
	const rawQ = String(a.query || a.target || a.event || "").trim().slice(0, 120);
	const minC = toFiniteNum(a.minCount);
	const trig = REM_TRIGGERS.has(rawTrig)
	 ? rawTrig
	 : (a.event ? "event_best_vis" : (!rawQ && (REM_CATS.has(a.category) || minC !== null)) ? "visible_count" : "object_best_vis");
	if (trig !== "visible_count" && !rawQ) return null;
	const out = { type: t, triggerType: trig };
	if (rawQ) out.query = rawQ;
	if (a.matchMode === "all" || a.matchMode === "any" || a.matchMode === "at_least") out.matchMode = a.matchMode;
	const mMin = toFiniteNum(a.matchMinCount);
	if (mMin !== null) out.matchMinCount = Math.max(1, Math.min(10, Math.round(mMin)));
	const lead = toFiniteNum(a.leadMinutes);
	if (lead !== null) out.leadMinutes = Math.max(5, Math.min(720, Math.round(lead)));
	if (REM_CATS.has(a.category)) out.category = a.category;
	if (minC !== null) out.minCount = Math.max(1, Math.min(50, Math.round(minC)));
	const days = toFiniteNum(a.scanDays ?? a.days);
	if (days !== null) out.scanDays = Math.max(1, Math.min(365, Math.round(days)));
	const maxW = toFiniteNum(a.maxWindows);
	if (maxW !== null) out.maxWindows = Math.max(1, Math.min(10, Math.round(maxW)));
	if (typeof a.useLightSettings === "boolean") out.useLightSettings = a.useLightSettings;
	const eq = String(a.equipmentMode || a.equipment || "").trim();
	if (EQUIP_MODES.has(eq)) out.equipmentMode = eq;
	const bortle = toFiniteNum(a.bortle);
	if (bortle !== null) out.bortle = Math.max(1, Math.min(9, Math.round(bortle)));
	if (typeof a.location === "string" && a.location.trim()) out.location = a.location.trim().slice(0, 120);
	else if (a.location && typeof a.location === "object" && !Array.isArray(a.location)) {
	 const objLat = toFiniteNum(a.location.lat), objLon = toFiniteNum(a.location.lon);
	 const objName = String(a.location.name || a.location.query || "").trim().slice(0, 120);
	 if (objLat !== null && objLon !== null) {
		out.lat = Math.max(-90, Math.min(90, objLat));
		out.lon = Math.max(-180, Math.min(180, objLon));
		if (objName) out.location = objName;
	 } else if (objName) {
		out.location = objName;
	 }
	}
	const topLat = toFiniteNum(a.lat), topLon = toFiniteNum(a.lon);
	if (out.lat === undefined && out.lon === undefined && topLat !== null && topLon !== null) {
	 out.lat = Math.max(-90, Math.min(90, topLat));
	 out.lon = Math.max(-180, Math.min(180, topLon));
	}
	const twStart = typeof a.timeWindowStart === "string" && /^\d{1,2}:\d{2}$/.test(a.timeWindowStart.trim()) ? a.timeWindowStart.trim() : null;
	const twEnd = typeof a.timeWindowEnd === "string" && /^\d{1,2}:\d{2}$/.test(a.timeWindowEnd.trim()) ? a.timeWindowEnd.trim() : null;
	if (twStart && twEnd) { out.timeWindowStart = twStart; out.timeWindowEnd = twEnd; }
	const preset = String(a.skyRegionPreset || "").trim().toUpperCase();
	if (CARDINAL_DIRS.has(preset)) out.skyRegionPreset = preset;
	const azMin = toFiniteNum(a.azMin), azMax = toFiniteNum(a.azMax), minAlt = toFiniteNum(a.minAlt), maxAlt = toFiniteNum(a.maxAlt);
	if (azMin !== null) out.azMin = ((azMin % 360) + 360) % 360;
	if (azMax !== null) out.azMax = ((azMax % 360) + 360) % 360;
	if (minAlt !== null) out.minAlt = Math.max(0, Math.min(90, minAlt));
	if (maxAlt !== null) out.maxAlt = Math.max(0, Math.min(90, maxAlt));
	return out;
 }
 return null;
}
/** Query Kindroid CLI for attached Kins and group chats, updating `cache/kins.json` @returns {Promise<{kins:Array<obj>}>} Attached Kins list */
export async function listAttachedKinsWithGroups() {
 const kins = await kinKins();
 try { await filesPut("cache/kins.json", { updatedAtMs: Date.now(), kins }); } catch (err) { debugLog("kins_cache_warn", { error: err.message }); }
 return { kins };
}
/** Build a condensed role/task + JSON context prompt for structured `kin ask` replies @param {obj} opts Prompt builder inputs @returns {str} Prompt str bounded under 7,800 chars */
/** Progressively trim `skyContext` arrays/strings to fit within a JSON character budget, keeping `selected` intact until the final fallback tier @param {obj} safeCtx Shallow copy of skyContext @param {num} maxLen Target JSON byte/char ceiling @returns {obj} Budget-fitted context obj */
function fitContextToBudget(safeCtx, maxLen) {
 const clone = {
	...safeCtx,
	...(safeCtx.logSummary ? { logSummary: { ...safeCtx.logSummary, pinned: Array.isArray(safeCtx.logSummary.pinned) ? [...safeCtx.logSummary.pinned] : [] } } : {}),
	...(Array.isArray(safeCtx.reminders) ? { reminders: [...safeCtx.reminders] } : {}),
	...(Array.isArray(safeCtx.topObjects) ? { topObjects: [...safeCtx.topObjects] } : {}),
	...(Array.isArray(safeCtx.topEvents) ? { topEvents: [...safeCtx.topEvents] } : {})
 };
 const steps = [
	() => { if (clone.logSummary?.pinned) clone.logSummary.pinned = clone.logSummary.pinned.slice(0, 6).map((n) => String(n || "").slice(0, 32)); if (clone.reminders) clone.reminders = clone.reminders.slice(0, 4).map((r) => ({ ...r, title: String(r?.title || "").slice(0, 40) })); },
	() => { delete clone.toggles; if (clone.selected?.summary) clone.selected = { ...clone.selected, summary: String(clone.selected.summary).slice(0, 80) }; },
	() => { if (clone.topObjects) clone.topObjects = clone.topObjects.slice(0, 4); if (clone.topEvents) clone.topEvents = clone.topEvents.slice(0, 3).map((e) => ({ name: String(e?.name || "").slice(0, 45), type: e?.type })); },
	() => { delete clone.logSummary; delete clone.reminders; if (clone.topObjects) clone.topObjects = clone.topObjects.slice(0, 2); },
	() => {
	 const base = { location: clone.location, timeIso: clone.timeIso, camera: clone.camera, ...(clone.selected ? { selected: { name: String(clone.selected.name || "").slice(0, 40), kind: clone.selected.kind } } : {}) };
	 Object.keys(clone).forEach((k) => delete clone[k]);
	 Object.assign(clone, base);
	}
 ];
 if (JSON.stringify(clone).length <= maxLen) return clone;
 for (const step of steps) {
	step();
	if (JSON.stringify(clone).length <= maxLen) return clone;
 }
 return { location: clone.location, timeIso: clone.timeIso };
}
/** Build Structured Ask Prompt @param {object} opts @returns {*} */
export function buildStructuredAskPrompt({ kinName = "Kin", userMessage = "", threadKind = "main", threadMeta = null, history = [], skyContext = {}, searchResults = null, allowSearch = true }) {
 const safeCtx = skyContext && typeof skyContext === "object" ? skyContext : {};
 const recentHist = (Array.isArray(history) ? history : [])
	.filter((m) => m && typeof m === "object")
	.slice(-6)
	.map((m) => ({ from: m.role === "user" ? "User" : kinName, text: String(m.text || "").slice(0, 260) }));
 const buildWith = (hist, ctx, sr) => {
	const ctxObj = { sky: ctx, thread: threadKind === "subject" && threadMeta ? threadMeta : { kind: "main" }, recent: hist, ...(sr ? { searchResults: sr } : {}) };
	const searchInst = allowSearch
	 ? `Need data not in CONTEXT? Return {"reply":"","search":{"scope":"objects|events|cities|log|visibility","query":"term","days":30},"actions":[]} (scope:"log" accepts "all"|"observed"|"favorites"|"pinned"|name; scope:"visibility" computes upcoming windows, pass "location":"city|preset|default|current" whenever checking a location other than CONTEXT.sky.location, plus optional days:90, triggerType, timeWindowStart/End, skyRegionPreset, minAlt, useLightSettings, equipment, bortle).`
	 : `Use "searchResults" in CONTEXT, set "search":null, and write your final reply.`;
	return [
	 `ROLE & TASK: You are ${kinName} in Stargazer (3D planetarium). Reply warmly and concisely in character using CONTEXT JSON.`,
	 `USER MESSAGE: ${String(userMessage || "").slice(0, 1000)}`,
	 `CONTEXT JSON: ${JSON.stringify(ctxObj)}`,
	 `INSTRUCTIONS: Return ONLY the raw JSON object starting with { and ending with } (no prose before/after, no markdown fences, <=1500 chars). ${searchInst} Optional "actions" (<=6): each item MUST be a flat object with "type" (never nest under the action name), e.g. {"type":"set_time","iso":"..."} or {"type":"select_object","query":"Sirius"}. Allowed "type" schemas: ${BASE_ACTION_SPEC}; ${REM_ACTION_SPEC}.`,
	 `RESPONSE TEMPLATE: {"reply":"your in-character response","search":null,"actions":[]}`
	].join("\n\n");
 };
 let prompt = buildWith(recentHist, safeCtx, searchResults);
 if (prompt.length > PROMPT_MAX_CHARS && recentHist.length > 2) prompt = buildWith(recentHist.slice(-2), safeCtx, searchResults);
 if (prompt.length > PROMPT_MAX_CHARS) {
	const overhead = prompt.length - JSON.stringify(safeCtx).length;
	const fitted = fitContextToBudget(safeCtx, Math.max(250, PROMPT_MAX_CHARS - overhead - 20));
	prompt = buildWith(recentHist.slice(-2), fitted, searchResults);
 }
 if (prompt.length > PROMPT_MAX_CHARS) {
	const slimSr = searchResults ? { scope: searchResults.scope, query: searchResults.query, count: searchResults.count, items: (searchResults.items || []).slice(0, 5), ...(searchResults.location ? { location: searchResults.location } : {}), ...(searchResults.locationNote ? { locationNote: searchResults.locationNote } : {}), ...(searchResults.feasibility ? { feasibility: searchResults.feasibility } : {}) } : null;
	prompt = buildWith([], fitContextToBudget(safeCtx, 1200), slimSr);
 }
 if (prompt.length > PROMPT_MAX_CHARS) {
	prompt = buildWith([], { location: safeCtx.location, timeIso: safeCtx.timeIso }, searchResults ? { scope: searchResults.scope, query: searchResults.query, items: (searchResults.items || []).slice(0, 3), ...(searchResults.location ? { location: searchResults.location } : {}), ...(searchResults.locationNote ? { locationNote: searchResults.locationNote } : {}), ...(searchResults.feasibility ? { feasibility: searchResults.feasibility } : {}) } : null);
 }
 return prompt;
}
/** Normalize a 2-step search scope alias (`"windows"` / `"vis"` -> `"visibility"`).
 * @param {string} rawScope Raw scope string from model JSON
 * @returns {string} Canonical scope name
 */
function normalizeSearchScope(rawScope) {
 const low = String(rawScope || "objects").trim().toLowerCase();
 if (low === "windows" || low === "vis") return "visibility";
 return VALID_SCOPES.has(low) ? low : "objects";
}
/** Extract the first balanced JSON obj from a Kin reply str, normalize optional search options, and clamp action params
 * @param {string} rawText Raw stdout from `kin ask` or AI completion
 * @param {{allowReminders?:boolean}} [opts] Toggle `manage_reminder` action support
 * @returns {{reply:string,search:object|null,actions:Array<object>,rawFallback:boolean}} Parsed reply envelope
 */
export function parseKinJsonReply(rawText, { allowReminders = true } = {}) {
 const raw = String(rawText || "").trim();
 if (!raw) return { reply: "", search: null, actions: [], rawFallback: true };
 const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
 const obj = extractFirstJsonObject(cleaned);
 if (obj && typeof obj === "object" && !Array.isArray(obj)) {
	const scope = normalizeSearchScope(obj.search?.scope);
	const rawQuery = typeof obj.search?.query === "string"
	 ? obj.search.query
	 : typeof obj.search?.target === "string"
		? obj.search.target
		: typeof obj.search?.event === "string"
		 ? obj.search.event
		 : "";
	const qTrim = rawQuery.trim().slice(0, 120);
	const qValid = qTrim && !EMPTY_SEARCH_TERMS.has(qTrim.toLowerCase()) ? qTrim : "";
	let search = null;
	if (scope === "visibility" && (qValid || obj.search?.triggerType === "visible_count" || REM_CATS.has(obj.search?.category) || toFiniteNum(obj.search?.minCount) !== null)) {
	 const vis = sanitizeKinAction({
		type: "find_visibility_windows",
		...obj.search,
		query: qValid,
		scanDays: obj.search?.scanDays ?? obj.search?.days ?? 90
	 });
	 if (vis) {
		const { type: _t, ...visOpts } = vis;
		const labelQ = qValid || `${vis.minCount || 3}+ ${vis.category || "any"}`;
		search = { scope: "visibility", query: labelQ, days: vis.scanDays || 90, ...visOpts };
	 }
	} else if (qValid) {
	 search = { scope, query: qValid, days: Math.max(1, Math.min(365, Number(obj.search.days) || 30)) };
	}
	const actions = Array.isArray(obj.actions) ? obj.actions.map((a) => sanitizeKinAction(a, { allowReminders })).filter(Boolean).slice(0, 6) : [];
	return { reply: typeof obj.reply === "string" ? normalizeReplyNewlines(obj.reply) : "", search, actions, rawFallback: false };
 }
 const salvaged = salvageTruncatedReplyJson(cleaned);
 if (salvaged) {
	const actions = salvaged.actions.map((a) => sanitizeKinAction(a, { allowReminders })).filter(Boolean).slice(0, 6);
	return { reply: normalizeReplyNewlines(salvaged.reply), search: null, actions, rawFallback: false };
 }
 return { reply: normalizeReplyNewlines(cleaned), search: null, actions: [], rawFallback: true };
}
/** Execute a scoped backend catalog, event, city, observing-log, or visibility-window search requested during Pass 1.
 * For `scope: "visibility"` (or `"windows"`), reuses `buildVisibilityQueryFromInput`, `checkReminderFeasibility`,
 * cached/fetched weather, and `findUpcomingWindows`, returning compact local-time windows plus a `plannerQuery`
 * descriptor so the Screen UI can render a one-tap "Open Visibility Planner" button below the organic reply.
 * @param {object} searchOpts Scope, query, horizon days, optional visibility overrides, `skyContext`, and `fetchFn`
 * @returns {Promise<object>} Search result payload fed back into Pass 2
 */
export async function executeBackendSearch(searchOpts = {}) {
 const { scope = "objects", query = "", days = 30, skyContext = {}, fetchFn = fetch } = searchOpts;
 const sc = normalizeSearchScope(scope);
 const q = String(query || "").trim().slice(0, 120);
 if (!q && !(sc === "visibility" && (searchOpts.triggerType === "visible_count" || REM_CATS.has(searchOpts.category)))) {
	return { scope: sc, query: q, count: 0, items: [] };
 }
 if (sc === "visibility") {
	const safeCtx = skyContext && typeof skyContext === "object" ? skyContext : {};
	const refDate = safeCtx.timeIso ? new Date(safeCtx.timeIso) : new Date();
	const validDate = Number.isNaN(refDate.getTime()) ? new Date() : refDate;
	const startMs = validDate.getTime();
	const settings = (await filesGetJson("state/settings.json")) || {};
	const locInput = {
	 location: searchOpts.location,
	 ...(toFiniteNum(searchOpts.lat) !== null && toFiniteNum(searchOpts.lon) !== null ? { lat: toFiniteNum(searchOpts.lat), lon: toFiniteNum(searchOpts.lon) } : {}),
	 ...(toFiniteNum(searchOpts.bortle) !== null ? { bortle: toFiniteNum(searchOpts.bortle) } : {})
	};
	const needCities = needsCityCatalogForLocation(locInput);
	const cats = await loadAllCatalogs({ includeAmateurStars: true, includeAmateurDso: true, includeCities: needCities, autoDownload: false, settings, fetchFn });
	const dyn = await getCachedEvents();
	attachDynamicComets(cats, dyn, validDate);
	const currentLoc = safeCtx.location && Number.isFinite(Number(safeCtx.location.lat)) && Number.isFinite(Number(safeCtx.location.lon))
	 ? { ...safeCtx.location, bortle: toFiniteNum(safeCtx.optics?.bortle) ?? toFiniteNum(safeCtx.location.bortle) ?? toFiniteNum(settings?.bortle) ?? 5 }
	 : null;
	const resolved = resolveLocation(locInput, settings, cats.cities, { defaultTo: "current", currentLocation: currentLoc });
	const loc = {
	 name: resolved.name,
	 lat: resolved.lat,
	 lon: resolved.lon,
	 tz: resolved.tz || null,
	 bortle: toFiniteNum(searchOpts.bortle) ?? resolved.bortle ?? toFiniteNum(safeCtx.optics?.bortle) ?? toFiniteNum(settings?.bortle) ?? 5,
	 ...(resolved.fallbackNote ? { fallbackNote: resolved.fallbackNote } : {}),
	 ...(resolved.unresolvedQuery ? { unresolvedQuery: resolved.unresolvedQuery } : {})
	};
	const hasExplicitLocOverride = Boolean(
	 (typeof searchOpts.location === "string" && searchOpts.location.trim()) ||
	 (toFiniteNum(searchOpts.lat) !== null && toFiniteNum(searchOpts.lon) !== null)
	);
	if (!loc.tz) {
	 try {
		const resolvedTz = await lookupTimezoneForCoords(loc.lat, loc.lon, { fetchFn });
		if (resolvedTz) loc.tz = resolvedTz;
	 } catch {}
	}
	const eqMode = searchOpts.equipmentMode || searchOpts.equipment || safeCtx.optics?.mode || settings?.equipmentMode || "naked_eye";
	const searchFn = (term, c, d, l) => searchCelestialObjects(term, c, d, 1, { lat: l.lat, lon: l.lon })[0] || null;
	const visQuery = buildVisibilityQueryFromInput(
	 { ...searchOpts, query: q, scanDays: searchOpts.scanDays ?? days ?? 90, maxWindows: searchOpts.maxWindows ?? 5, equipment: eqMode, bortle: loc.bortle },
	 { settings, catalogs: cats, loc, equipmentMode: eqMode, nowMs: startMs, searchObjectsFn: searchFn }
	);
	const feas = checkReminderFeasibility(visQuery, { loc: visQuery.locationSpec.snapshot, bortle: visQuery.bortle, equipmentMode: visQuery.equipmentMode, cats, dynamicEvents: dyn, nowMs: startMs });
	let weatherPayload = null;
	if (feas.ok && visQuery.useLightSettings) {
	 try { weatherPayload = await fetchAndCacheWeather(loc.lat, loc.lon, { forceRefresh: false, fetchFn }); } catch { weatherPayload = null; }
	}
	const scan = feas.ok
	 ? findUpcomingWindows(visQuery, { maxWindows: visQuery.maxWindows, scanDays: visQuery.scanDays, nowMs: startMs, settings, cats, dynamicEvents: dyn, weatherPayload, selectWeatherFn: selectWeatherFromPayload, searchObjectsFn: searchFn })
	 : { location: loc, windows: [], scanDays: visQuery.scanDays };
	const items = scan.windows.map((w) => {
	 const pDt = new Date(w.peakMs ?? w.startMs);
	 const offMin = loc.tz ? (resolveIanaOffsetMinutes(loc.tz, pDt) ?? 0) : (Number.isFinite(settings?.userTzOffsetMin) ? settings.userTzOffsetMin : 0);
	 const tzLbl = formatUtcOffset(offMin);
	 const tgt = w.matchedTargets?.[0];
	 return {
		startLocal: `${formatDateTimeInTz(new Date(w.startMs), offMin, { includeDate: true, includeTime: true, includeYear: true })} ${tzLbl}`,
		peakLocal: formatDateTimeInTz(pDt, offMin, { includeDate: false, includeTime: true }),
		endLocal: formatDateTimeInTz(new Date(w.endMs), offMin, { includeDate: false, includeTime: true }),
		durationHours: Number(Number(w.durationHours || 1).toFixed(1)),
		detail: w.detail,
		...(tgt && Number.isFinite(tgt.alt) ? { altDeg: Math.round(tgt.alt), compass: tgt.compass || "" } : {}),
		cloudPct: w.cloudPct ?? null,
		weatherModel: w.cloudPct != null ? "forecast" : "clear_sky"
	 };
	});
	// Build a sanitized planner button payload for the Screen UI to render below the organic chat reply
	const rawReqLocLow = typeof searchOpts.location === "string" ? searchOpts.location.trim().toLowerCase() : "";
	const plannerLocFields = hasExplicitLocOverride
	 ? (rawReqLocLow === "default" && !loc.unresolvedQuery
		? { location: "default" }
		: rawReqLocLow === "current"
		 ? {}
		 : { location: loc.name, lat: loc.lat, lon: loc.lon })
	 : {};
	const plannerQuery = sanitizeKinAction({
	 type: "find_visibility_windows",
	 triggerType: visQuery.triggerType,
	 ...(visQuery.triggerType === "visible_count" ? { category: visQuery.category, minCount: visQuery.minCount } : { query: visQuery.targetQuery || q }),
	 ...(visQuery.triggerType === "object_best_vis" && visQuery.targets.length > 1 ? { matchMode: visQuery.matchMode, matchMinCount: visQuery.matchMinCount } : {}),
	 ...(visQuery.triggerType === "event_before" ? { leadMinutes: visQuery.leadMinutes } : {}),
	 scanDays: visQuery.scanDays,
	 maxWindows: visQuery.maxWindows,
	 useLightSettings: visQuery.useLightSettings,
	 equipmentMode: visQuery.equipmentMode,
	 bortle: visQuery.bortle,
	 ...plannerLocFields,
	 ...(searchOpts.timeWindowStart && searchOpts.timeWindowEnd ? { timeWindowStart: searchOpts.timeWindowStart, timeWindowEnd: searchOpts.timeWindowEnd } : {}),
	 ...(searchOpts.skyRegionPreset ? { skyRegionPreset: searchOpts.skyRegionPreset } : {}),
	 ...(toFiniteNum(searchOpts.azMin) !== null ? { azMin: searchOpts.azMin } : {}),
	 ...(toFiniteNum(searchOpts.azMax) !== null ? { azMax: searchOpts.azMax } : {}),
	 ...(toFiniteNum(searchOpts.minAlt) !== null ? { minAlt: searchOpts.minAlt } : {}),
	 ...(toFiniteNum(searchOpts.maxAlt) !== null ? { maxAlt: searchOpts.maxAlt } : {})
	});
	return {
	 scope: "visibility",
	 query: visQuery.title || q,
	 count: items.length,
	 location: loc.name,
	 ...(loc.fallbackNote ? { locationNote: loc.fallbackNote } : {}),
	 bortle: visQuery.bortle,
	 equipmentMode: visQuery.equipmentMode,
	 scanDays: scan.scanDays,
	 items,
	 feasibility: { ok: feas.ok, hardErrors: feas.hardErrors, softWarnings: feas.softWarnings },
	 plannerQuery
	};
 }
 if (sc === "log") {
	const doc = (await filesGetJson("state/observing_log.json")) || {};
	const observed = Array.isArray(doc.observed) ? doc.observed : [];
	const favorites = Array.isArray(doc.favorites) ? doc.favorites : [];
	const pinned = Array.isArray(doc.pinned) ? doc.pinned : (Array.isArray(doc.pinnedObjects) ? doc.pinnedObjects : []);
	const low = q.toLowerCase();
	const qNorm = normalizeSearchText(q);
	const items = [];
	const pushList = (listName, arr) => {
	 for (const x of arr) {
		if (!x) continue;
		if (low === "all" || low === listName || normalizeSearchText(x.name || "").includes(qNorm) || normalizeSearchText(x.key || "").includes(qNorm)) {
		 items.push({ list: listName, key: x.key || null, name: x.name || x.id || "Object", ...(x.date ? { date: String(x.date).slice(0, 10) } : {}) });
		}
	 }
	};
	pushList("observed", observed);
	pushList("favorites", favorites);
	pushList("pinned", pinned);
	return { scope: "log", query: q, count: items.length, items: items.slice(0, 20) };
 }
 const safeCtx = skyContext && typeof skyContext === "object" ? skyContext : {};
 const refDate = safeCtx.timeIso ? new Date(safeCtx.timeIso) : new Date();
 const validDate = Number.isNaN(refDate.getTime()) ? new Date() : refDate;
 const lat = Number.isFinite(safeCtx.location?.lat) ? safeCtx.location.lat : 0;
 const lon = Number.isFinite(safeCtx.location?.lon) ? safeCtx.location.lon : 0;
 const cats = await loadAllCatalogs({ includeAmateur: sc === "objects", includeCities: sc === "cities", autoDownload: false });
 if (sc === "cities") {
	const { results } = searchCitiesWithFuzzy(cats.cities, q, { limit: 8 });
	return { scope: "cities", query: q, count: results.length, items: results.map((c) => ({ name: c.n, region: c.s, country: c.cn || c.c, lat: c.lat, lon: c.lon, bortle: c.b, tz: c.tz || null })) };
 }
 if (sc === "events") {
	const dyn = await getCachedEvents(), all = buildUnifiedEvents(validDate, { lat, lon, dynamicEvents: dyn, days: Math.max(7, Math.min(365, Number(days) || 30)) }), hits = searchEvents(all, q, { limit: 8 });
	return { scope: "events", query: q, count: hits.length, items: hits.map((ev) => ({ id: ev.id, name: ev.name, type: ev.eventType, dateIso: ev.dateIso || null, summary: String(ev.summary || "").slice(0, 140), visibleLocally: ev.visibleLocally ?? null })) };
 }
 const dyn = await getCachedEvents();
 attachDynamicComets(cats, dyn);
 const hits = searchCelestialObjects(q, cats, validDate, 8, { lat, lon, lim: { nelm: Number.isFinite(safeCtx.nelm) ? safeCtx.nelm : 6.2, daylightFactor: 0 } });
 return { scope: "objects", query: q, count: hits.length, items: hits.map((o) => ({ kind: o.kind, name: o.name || o.id || o.hip || "Object", type: o.type || o.kind, mag: Number.isFinite(o.mag) ? o.mag : null, constellation: o.con || null, ra: Number.isFinite(o.ra) ? Number(o.ra.toFixed(3)) : null, dec: Number.isFinite(o.dec) ? Number(o.dec.toFixed(2)) : null })) };
}
/** Build messages array for Sky Assistant (`kin/flash`) or Sky Expert (`kin/mid`) @param {obj} opts Prompt inputs @returns {Array<{role:str,content:str}>} */
export function buildAiAssistantMessages({
 assistant,
 personality = DEFAULT_AI_PERSONALITY,
 userMessage = "",
 threadKind = "main",
 threadMeta = null,
 history = [],
 skyContext = {},
 searchResults = null,
 allowSearch = true
}) {
 const isExpert = assistant?.key === "sky_expert";
 const name = assistant?.name || "Sky Assistant";
 const safeCtx = skyContext && typeof skyContext === "object" ? { ...skyContext } : {};
 delete safeCtx.reminders;
 const persona = String(personality || DEFAULT_AI_PERSONALITY).trim().slice(0, 800);
 const searchRule = allowSearch
	? `If you need catalog/event/city/log/visibility-window details not in SKY_CONTEXT, respond ONLY with {"reply":"","search":{"scope":"objects|events|cities|log|visibility","query":"term","days":30},"actions":[]} (scope:"log" accepts "all"|"observed"|"favorites"|"pinned"|name; scope:"visibility" computes real upcoming windows—pass "location":"city|preset|default|current" whenever checking a location other than SKY_CONTEXT.sky.location—and accepts optional days:90, triggerType, timeWindowStart/End, skyRegionPreset, minAlt, useLightSettings, equipment, bortle). Otherwise set "search":null (never set search.query to "null" or "none").`
	: `Use "searchResults" in SKY_CONTEXT below, set "search":null, and write your final reply.`;
 const roleGuide = isExpert
	? `You are ${name} inside Stargazer (a 3D planetarium). Give insightful, scientifically accurate astronomy guidance—including equipment/Bortle suitability, observing strategy, and astrophysical context when helpful—while staying concise and grounded in SKY_CONTEXT. Never invent reminders (built-in assistants cannot create Kin reminders; gently suggest switching to a Kin if asked).`
	: `You are ${name} inside Stargazer (a 3D planetarium). Give clear, friendly, accurate, concise sky answers grounded strictly in SKY_CONTEXT. Never invent reminders (built-in assistants cannot create Kin reminders; suggest switching to a Kin if asked).`;
 const systemPrompt = [
	roleGuide,
	`PERSONALITY: ${persona}`,
	`OUTPUT FORMAT: Return ONLY the raw JSON object starting with { and ending with } (no prose before/after the JSON, no markdown code fences around the JSON). Inside "reply", use standard JSON \\n for line breaks (never literal /n); basic Markdown (**bold**, *italic*, bullets) is supported. Schema: {"reply":"string","search":null|{"scope":"objects|events|cities|log|visibility","query":"string","days":30},"actions":[]}.`,
	searchRule,
	`OPTIONAL ACTIONS (max 6, only when helpful or requested): Each action MUST be a flat object with "type" (never nest under the action name), e.g. {"type":"set_time","iso":"..."} or {"type":"select_object","query":"Sirius"}. Allowed schemas: ${BASE_ACTION_SPEC}.`
 ].join("\n\n");
 const recent = normalizeAlternatingHistory(history, userMessage, { maxTurns: isExpert ? 10 : 6, maxChars: isExpert ? 600 : 320 });
 const ctxPayload = { sky: safeCtx, thread: threadKind === "subject" && threadMeta ? threadMeta : { kind: "main" }, ...(searchResults ? { searchResults } : {}) };
 let ctxStr = JSON.stringify(ctxPayload);
 if (ctxStr.length > 5200) {
	ctxStr = JSON.stringify({
	 sky: fitContextToBudget(safeCtx, 2800),
	 thread: ctxPayload.thread,
	 ...(searchResults ? { searchResults: { scope: searchResults.scope, query: searchResults.query, count: searchResults.count, items: (searchResults.items || []).slice(0, 6), ...(searchResults.location ? { location: searchResults.location } : {}), ...(searchResults.locationNote ? { locationNote: searchResults.locationNote } : {}) } } : {})
	});
 }
 return [{ role: "system", content: systemPrompt }, ...recent, { role: "user", content: `SKY_CONTEXT: ${ctxStr}\n\nUSER MESSAGE: ${String(userMessage || "").slice(0, 1200)}` }];
}
/** Call `/ai/chat/completions` for Sky Assistant / Sky Expert @param {obj} opts Completion opts @returns {Promise<str|{text:str,finishReason:str|null,usage:obj|null}>} */
export async function callAiAssistantModel({ model = "kin/flash", messages = [], temperature = 0.65, maxTokens = model === "kin/mid" ? 6000 : 4000, noReasoning = false, returnMeta = false, fetchFn = fetch, kinId = null } = {}) {
 return kinAiChatCompletion({ model, messages, temperature, maxTokens, noReasoning: model === "kin/flash" && noReasoning === true, returnMeta, mode: "interactive", scope: "ai_assistant", kinId, fetchFn });
}
/** Execute a single AI Assistant completion without auto-retrying on `finish_reason === "length"` (per Kindroid guide; user may retry manually at 1.5x base max_tokens) @param {obj} opts Call params @returns {Promise<str>} Assistant raw response str */
async function callAiAssistantOnce({ aiModelFn, model, messages, temperature, baseMaxTokens, retryWithBoost = false, noReasoning, fetchFn, kinId }) {
 const defTok = model === "kin/mid" ? 6000 : 4000;
 const base = Math.max(MIN_AI_MAX_TOKENS, Math.min(MAX_AI_MAX_TOKENS, Math.round(Number(baseMaxTokens) || defTok)));
 const boosted = Math.min(MAX_AI_MAX_TOKENS, Math.round(base * 1.5));
 const maxTokens = retryWithBoost ? boosted : base;
 const mkLenErr = () => Object.assign(new Error(`Response hit the max_tokens limit (${maxTokens}). Click Retry to try again with ${boosted} max tokens.`), { errorKind: "length_truncated", finishReason: "length", baseMaxTokens: base, boostedMaxTokens: boosted });
 try {
	const res = await aiModelFn({ model, messages, temperature, maxTokens, noReasoning, returnMeta: true, fetchFn, kinId });
	const text = typeof res === "string" ? res : String(res?.text || "");
	const finishReason = typeof res === "object" && res ? (res.finishReason || null) : null;
	if (finishReason === "length") throw mkLenErr();
	return text;
 } catch (err) {
	if (err?.finishReason === "length") throw mkLenErr();
	throw err;
 }
}
/** Run a 1- or 2-pass Kin/AI Assistant chat turn @param {obj} [payload] Turn payload @param {obj} [deps] Overrides @returns {Promise<{reply:str,actions:Array<obj>,searchUsed:obj|null,passes:num}>} */
export async function runKinChatTurn(payload = {}, { askFn = kinAsk, fetchFn = fetch, aiModelFn = callAiAssistantModel } = {}) {
 const { kinId = null, kinName = "Kin", userMessage = "", threadKind = "main", threadMeta = null, history = [], skyContext = {}, aiConfig = null, retryWithBoost = false } = payload;
 const assistant = getAiAssistant(kinId);
 let callPass, allowReminders = true, fallbackReply = "I looked at the sky, let me know what you'd like to explore next!";
 if (assistant) {
	let savedCfg = null;
	if (!aiConfig) { try { savedCfg = (await loadKinSettings())?.assistants?.[assistant.key] || null; } catch {} }
	const personality = aiConfig?.personality || savedCfg?.personality || assistant.defaultPersonality;
	const temperature = aiConfig?.temperature ?? savedCfg?.temperature ?? assistant.defaultTemperature;
	const defTok = assistant.key === "sky_expert" ? 6000 : 4000;
	const maxTokens = Math.max(MIN_AI_MAX_TOKENS, Math.min(MAX_AI_MAX_TOKENS, Math.round(Number(aiConfig?.maxTokens ?? savedCfg?.maxTokens ?? assistant.defaultMaxTokens ?? defTok) || defTok)));
	const noReasoning = assistant.model === "kin/flash" && Boolean(aiConfig?.noReasoning ?? savedCfg?.noReasoning ?? false);
	allowReminders = false;
	fallbackReply = "I looked at the sky—let me know what you'd like to explore next!";
	callPass = (searchResults, allowSearch) => callAiAssistantOnce({
	 aiModelFn, model: assistant.model, temperature, baseMaxTokens: maxTokens, retryWithBoost: Boolean(retryWithBoost), noReasoning, fetchFn, kinId,
	 messages: buildAiAssistantMessages({ assistant, personality, userMessage, threadKind, threadMeta, history, skyContext, searchResults, allowSearch })
	});
 } else {
	const cleanHistory = (Array.isArray(history) ? history : []).filter((m) => m && !m.failed && !m.synthetic);
	callPass = (searchResults, allowSearch) => askFn(
	 buildStructuredAskPrompt({ kinName, userMessage, threadKind, threadMeta, history: cleanHistory, skyContext, searchResults, allowSearch }),
	 { kinId, mode: "interactive" }
	);
 }
 const parsed1 = parseKinJsonReply(await callPass(null, true), { allowReminders });
 if (parsed1.search?.query || (parsed1.search?.scope === "visibility" && parsed1.search?.triggerType === "visible_count")) {
	// Carry Pass-1 co-emitted `set_location` into a `visibility` search when `search` omitted an explicit location
	let searchInput = parsed1.search;
	if (searchInput.scope === "visibility" && !searchInput.location && toFiniteNum(searchInput.lat) === null && toFiniteNum(searchInput.lon) === null) {
	 const setLocAct = parsed1.actions.find((a) => a.type === "set_location");
	 if (setLocAct) {
		if (toFiniteNum(setLocAct.lat) !== null && toFiniteNum(setLocAct.lon) !== null) {
		 searchInput = { ...searchInput, lat: setLocAct.lat, lon: setLocAct.lon, ...(setLocAct.name ? { location: setLocAct.name } : {}) };
		} else if (setLocAct.query || setLocAct.name) {
		 searchInput = { ...searchInput, location: String(setLocAct.query || setLocAct.name).trim() };
		}
	 }
	}
	const searchResults = await executeBackendSearch({ ...searchInput, skyContext, fetchFn });
	const parsed2 = parseKinJsonReply(await callPass(searchResults, false), { allowReminders });
	return { reply: parsed2.reply || parsed1.reply || "Done!", actions: parsed2.actions.length ? parsed2.actions : parsed1.actions, searchUsed: searchResults, passes: 2 };
 }
 return { reply: parsed1.reply || fallbackReply, actions: parsed1.actions, searchUsed: null, passes: 1 };
}
