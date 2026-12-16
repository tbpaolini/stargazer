/**
 * @file Backend Kin companion turn runner: builds structured context prompts, executes 2-step search, and validates UI actions.
 */
import { kinKins, kinAsk, filesGetJson, filesPut, debugLog } from "./kin_cli.js";
import { loadAllCatalogs, searchCelestialObjects } from "./catalog_loader.js";
import { getCachedEvents } from "./events_updater.js";
import { buildUnifiedEvents, searchEvents } from "../screen/events_engine.js";
import { searchCitiesWithFuzzy, normalizeSearchText } from "../screen/search_utils.js";
const PROMPT_MAX_CHARS = 7800;
const VALID_SCOPES = new Set(["objects", "events", "cities", "log"]);
const VALID_ACTIONS = new Set([
 "slew", "select_object", "jump_event", "set_location", "set_time", "playback",
 "pin", "follow", "toggle_filter", "set_optics", "log_object", "manage_reminder"
]);
const FILTER_KEYS = [
 "lightPollution", "daylight", "weather", "constellations", "constellationLabels",
 "starLabels", "dsos", "planets", "events", "milkyWay", "horizon",
 "altAzGrid", "eqGrid", "ecliptic", "nightVision"
];
const EQUIP_MODES = new Set(["naked_eye", "amateur", "long_exposure"]);
const REM_TRIGGERS = new Set(["object_best_vis", "event_before", "event_best_vis", "visible_count"]);
const REM_CATS = new Set(["any", "planets", "dsos", "events"]);
const REM_DELIVS = new Set(["soon", "now", "memory"]);
/**
 * Strictly convert a JSON field to a finite number, rejecting `null`, `undefined`, `""`, and booleans.
 * Prevents JavaScript `Number(null) === 0` / `Number("") === 0` coercion bugs.
 * @param {any} v Raw candidate value.
 * @returns {number|null} Finite numeric value or null.
 */
function toFiniteNum(v) {
 if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
 const n = Number(v);
 return Number.isFinite(n) ? n : null;
}
/**
 * Extract the first balanced top-level JSON object literal from a raw LLM string.
 * @param {string} str Raw reply text.
 * @returns {object|null} Parsed JSON object or null.
 */
function extractFirstJsonObject(str) {
 let depth = 0, start = -1, inStr = false, esc = false;
 for (let i = 0; i < str.length; i++) {
  const ch = str[i];
  if (inStr) {
   if (esc) { esc = false; continue; }
   if (ch === "\\") { esc = true; continue; }
   if (ch === '"') inStr = false;
   continue;
  }
  if (ch === '"') { inStr = true; continue; }
  if (ch === "{") { if (depth === 0) start = i; depth++; }
  else if (ch === "}" && depth > 0) {
   depth--;
   if (depth === 0 && start >= 0) {
    try { return JSON.parse(str.slice(start, i + 1)); } catch { start = -1; }
   }
  }
 }
 return null;
}
/**
 * Validate and clamp a single Kin-emitted UI action object.
 * @param {object} a Raw action object from a Kin JSON reply.
 * @returns {object|null} Sanitized action object or null if invalid.
 */
export function sanitizeKinAction(a) {
 if (!a || typeof a !== "object" || !VALID_ACTIONS.has(a.type)) return null;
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
  const query = typeof a.query === "string" ? a.query.trim().slice(0, 120) : "";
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
  return out;
 }
 return null;
}
/**
 * Query Kindroid CLI for attached Kins and group chats, updating `cache/kins.json`.
 * @returns {Promise<{kins: Array<object>}>} Attached Kins list.
 */
export async function listAttachedKinsWithGroups() {
 const kins = await kinKins();
 try { await filesPut("cache/kins.json", { updatedAtMs: Date.now(), kins }); } catch (err) { debugLog("kins_cache_warn", { error: err.message }); }
 return { kins };
}
/**
 * Build a condensed role/task + JSON context prompt for structured `kin ask` replies.
 * @param {object} opts Prompt builder inputs.
 * @returns {string} Prompt string bounded under 7,800 chars.
 */
export function buildStructuredAskPrompt({ kinName = "Kin", userMessage = "", threadKind = "main", threadMeta = null, history = [], skyContext = {}, searchResults = null, allowSearch = true }) {
 const safeCtx = skyContext && typeof skyContext === "object" ? skyContext : {};
 const recentHist = (Array.isArray(history) ? history : [])
  .filter((m) => m && typeof m === "object")
  .slice(-6)
  .map((m) => ({ from: m.role === "user" ? "User" : kinName, text: String(m.text || "").slice(0, 260) }));
 const buildWith = (hist, ctx, sr) => {
  const ctxObj = { sky: ctx, thread: threadKind === "subject" && threadMeta ? threadMeta : { kind: "main" }, recent: hist, ...(sr ? { searchResults: sr } : {}) };
  const searchInst = allowSearch
   ? `Need data not in CONTEXT? Return {"reply":"","search":{"scope":"objects|events|cities|log","query":"term","days":30},"actions":[]} (scope:"log" accepts "all"|"observed"|"favorites"|"pinned" or name).`
   : `Use "searchResults" in CONTEXT, set "search":null, and write your final reply.`;
  return [
   `ROLE & TASK: You are ${kinName} in Stargazer (3D planetarium). Reply warmly and concisely in character using CONTEXT JSON.`,
   `USER MESSAGE: ${String(userMessage || "").slice(0, 1000)}`,
   `CONTEXT JSON: ${JSON.stringify(ctxObj)}`,
   `INSTRUCTIONS: Reply ONLY with one compact JSON object (no markdown, <=1500 chars). ${searchInst} Optional "actions" (<=6): slew{az,alt,fov}; select_object{query}; jump_event{query,bestLocation?}; set_location{name,lat,lon}|{query}; set_time{iso}|{live:true}; playback{speed:±0..86400}; follow{query}|{stop:true}; pin{query,remove?}|{clearAll:true}; toggle_filter{lightPollution,daylight,weather,constellations,constellationLabels,starLabels,dsos,planets,events,milkyWay,horizon,altAzGrid,eqGrid,ecliptic,nightVision:bool}; set_optics{equipmentMode:"naked_eye"|"amateur"|"long_exposure",bortle:1..9,fovReticleDeg:0..20,manualMagLimit:null|1..14}; log_object{query,favorite?:bool,observed?:bool}; manage_reminder{mode:"create"|"cancel",id?,title?,triggerType?:"object_best_vis"|"event_before"|"event_best_vis"|"visible_count",query?,leadMinutes?,category?,minCount?,delivery?:"soon"|"now"|"memory",recurrence?:"once"|"always"}.`,
   `RESPONSE TEMPLATE: {"reply":"your in-character response","search":null,"actions":[]}`
  ].join("\n\n");
 };
 let prompt = buildWith(recentHist, safeCtx, searchResults);
 if (prompt.length > PROMPT_MAX_CHARS && recentHist.length > 2) prompt = buildWith(recentHist.slice(-2), safeCtx, searchResults);
 if (prompt.length > PROMPT_MAX_CHARS) {
  const { logSummary: _ls, reminders: _rm, toggles: _tg, ...trimmedCtx } = safeCtx;
  prompt = buildWith(recentHist.slice(-2), trimmedCtx, searchResults);
 }
 if (prompt.length > PROMPT_MAX_CHARS) {
  const slimCtx = { location: safeCtx.location, timeIso: safeCtx.timeIso, camera: safeCtx.camera, topObjects: (safeCtx.topObjects || []).slice(0, 4), topEvents: (safeCtx.topEvents || []).slice(0, 3) };
  const slimSr = searchResults ? { scope: searchResults.scope, query: searchResults.query, count: searchResults.count, items: (searchResults.items || []).slice(0, 5) } : null;
  prompt = buildWith([], slimCtx, slimSr);
 }
 if (prompt.length > PROMPT_MAX_CHARS) {
  prompt = buildWith([], { location: safeCtx.location, timeIso: safeCtx.timeIso }, searchResults ? { scope: searchResults.scope, query: searchResults.query, items: (searchResults.items || []).slice(0, 3) } : null);
 }
 return prompt;
}
/**
 * Extract the first balanced JSON object from a Kin reply string and clamp action parameters.
 * @param {string} rawText Raw stdout from `kin ask`.
 * @returns {{reply: string, search: object|null, actions: Array<object>, rawFallback: boolean}} Parsed reply envelope.
 */
export function parseKinJsonReply(rawText) {
 const raw = String(rawText || "").trim();
 if (!raw) return { reply: "", search: null, actions: [], rawFallback: true };
 const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
 const obj = extractFirstJsonObject(cleaned);
 if (obj && typeof obj === "object" && !Array.isArray(obj)) {
  const rawScope = String(obj.search?.scope || "objects").toLowerCase();
  const q = typeof obj.search?.query === "string" ? obj.search.query.trim().slice(0, 120) : "";
  const search = q ? { scope: VALID_SCOPES.has(rawScope) ? rawScope : "objects", query: q, days: Math.max(1, Math.min(365, Number(obj.search.days) || 30)) } : null;
  const actions = Array.isArray(obj.actions) ? obj.actions.map(sanitizeKinAction).filter(Boolean).slice(0, 6) : [];
  return { reply: typeof obj.reply === "string" ? obj.reply.trim() : "", search, actions, rawFallback: false };
 }
 return { reply: raw, search: null, actions: [], rawFallback: true };
}
/**
 * Execute a scoped backend catalog/event/city search requested by a Kin during Pass 1.
 * @param {object} opts Search scope, query, horizon days, and skyContext.
 * @returns {Promise<{scope: string, query: string, count: number, items: Array<object>}>} Matching items.
 */
export async function executeBackendSearch({ scope = "objects", query = "", days = 30, skyContext = {} }) {
 const q = String(query || "").trim().slice(0, 120);
 if (!q) return { scope, query: q, count: 0, items: [] };
 const sc = VALID_SCOPES.has(String(scope || "").toLowerCase()) ? String(scope).toLowerCase() : "objects";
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
  return { scope: "events", query: q, count: hits.length, items: hits.map((ev) => ({ id: ev.id, name: ev.name, type: ev.eventType, dateIso: ev.dateIso || null, summary: ev.summary || "", visibleLocally: ev.visibleLocally ?? null })) };
 }
 const dyn = await getCachedEvents();
 if (dyn?.comets?.length) {
  cats.comets = dyn.comets.filter((c) => c?.orbit).map((c) => ({ kind: "event", eventType: "comet", name: c.name, designation: c.designation || c.name, orbit: c.orbit, mag: c.mag }));
 }
 const hits = searchCelestialObjects(q, cats, validDate, 8, { lat, lon, lim: { nelm: Number.isFinite(safeCtx.nelm) ? safeCtx.nelm : 6.2, daylightFactor: 0 } });
 return { scope: "objects", query: q, count: hits.length, items: hits.map((o) => ({ kind: o.kind, name: o.name || o.id || o.hip || "Object", type: o.type || o.kind, mag: Number.isFinite(o.mag) ? o.mag : null, constellation: o.con || null, ra: Number.isFinite(o.ra) ? Number(o.ra.toFixed(3)) : null, dec: Number.isFinite(o.dec) ? Number(o.dec.toFixed(2)) : null })) };
}
/**
 * Run a 1-pass or 2-pass (`ask` -> search -> `ask`) Kin Companion chat turn.
 * @param {object} [payload] Chat turn payload (`kinId`, `kinName`, `userMessage`, `history`, `skyContext`).
 * @param {object} [deps] Dependency overrides (`askFn`).
 * @returns {Promise<{reply: string, actions: Array<object>, searchUsed: object|null, passes: number}>} Turn response.
 */
export async function runKinChatTurn(payload = {}, { askFn = kinAsk } = {}) {
 const { kinId = null, kinName = "Kin", userMessage = "", threadKind = "main", threadMeta = null, history = [], skyContext = {} } = payload;
 const raw1 = await askFn(buildStructuredAskPrompt({ kinName, userMessage, threadKind, threadMeta, history, skyContext, allowSearch: true }), { kinId });
 const parsed1 = parseKinJsonReply(raw1);
 if (parsed1.search?.query) {
  const searchResults = await executeBackendSearch({ scope: parsed1.search.scope, query: parsed1.search.query, days: parsed1.search.days, skyContext });
  const raw2 = await askFn(buildStructuredAskPrompt({ kinName, userMessage, threadKind, threadMeta, history, skyContext, searchResults, allowSearch: false }), { kinId });
  const parsed2 = parseKinJsonReply(raw2);
  return { reply: parsed2.reply || parsed1.reply || "Done!", actions: parsed2.actions.length ? parsed2.actions : parsed1.actions, searchUsed: searchResults, passes: 2 };
 }
 return { reply: parsed1.reply || "I looked at the sky, let me know what you'd like to explore next!", actions: parsed1.actions, searchUsed: null, passes: 1 };
}
