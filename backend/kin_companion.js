/**
 * @file Backend Kin companion turn runner: builds structured context prompts, executes 2-step search, and validates UI actions.
 */
import { kinKins, kinAsk, filesPut, debugLog } from "./kin_cli.js";
import { loadAllCatalogs, searchCelestialObjects } from "./catalog_loader.js";
import { getCachedEvents } from "./events_updater.js";
import { buildUnifiedEvents, searchEvents } from "../screen/events_engine.js";
import { searchCitiesWithFuzzy } from "../screen/search_utils.js";
const PROMPT_MAX_CHARS = 7800;
const VALID_SCOPES = new Set(["objects", "events", "cities"]);
const VALID_ACTIONS = new Set(["slew", "select_object", "jump_event", "set_location", "set_time", "playback", "pin", "follow", "toggle_filter"]);
const FILTER_KEYS = ["lightPollution", "daylight", "weather", "constellations", "milkyWay", "horizon"];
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
function sanitizeKinAction(a) {
  if (!a || typeof a !== "object" || !VALID_ACTIONS.has(a.type)) return null;
  const t = a.type;
  if (t === "slew") {
    const out = { type: t };
    if (Number.isFinite(Number(a.az))) out.az = ((Number(a.az) % 360) + 360) % 360;
    if (Number.isFinite(Number(a.alt))) out.alt = Math.max(-85, Math.min(89, Number(a.alt)));
    if (Number.isFinite(Number(a.fov))) out.fov = Math.max(5, Math.min(120, Number(a.fov)));
    return out;
  }
  if (t === "select_object" || t === "jump_event" || t === "pin" || t === "follow") {
    const q = String(a.query || "").trim().slice(0, 120);
    return q ? { type: t, query: q } : null;
  }
  if (t === "set_location") {
    if (Number.isFinite(Number(a.lat)) && Number.isFinite(Number(a.lon))) {
      return { type: t, name: String(a.name || "Custom Location").trim().slice(0, 80), lat: Math.max(-90, Math.min(90, Number(a.lat))), lon: Math.max(-180, Math.min(180, Number(a.lon))) };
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
    const sp = Number(a.speed);
    return Number.isFinite(sp) ? { type: t, speed: Math.max(-86400, Math.min(86400, Math.round(sp))) } : null;
  }
  if (t === "toggle_filter") {
    const out = { type: t };
    let count = 0;
    for (const k of FILTER_KEYS) { if (typeof a[k] === "boolean") { out[k] = a[k]; count++; } }
    return count > 0 ? out : null;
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
      ? `If you need to look up an object/event/city not in CONTEXT JSON, return {"reply":"","search":{"scope":"objects|events|cities","query":"term","days":30},"actions":[]} so Stargazer searches and asks you again with results.`
      : `Use "searchResults" in CONTEXT JSON, set "search":null, and write your final reply.`;
    return [
      `ROLE & TASK: You are ${kinName} inside Stargazer (3D planetarium). Reply warmly and concisely in character using CONTEXT JSON.`,
      `USER MESSAGE: ${String(userMessage || "").slice(0, 1000)}`,
      `CONTEXT JSON: ${JSON.stringify(ctxObj)}`,
      `INSTRUCTIONS: Reply ONLY with one compact JSON object (no markdown, <=1500 chars). ${searchInst} Optional "actions": {"type":"slew","az":deg,"alt":deg,"fov":deg}; {"type":"select_object","query":"name"}; {"type":"jump_event","query":"event"}; {"type":"set_location","name":"city","lat":deg,"lon":deg}|{"type":"set_location","query":"city"}; {"type":"set_time","iso":"YYYY-MM-DDTHH:MM:SSZ"}|{"type":"set_time","live":true}; {"type":"playback","speed":0|60|900|3600|21600|86400|-60|-900|-3600|-21600|-86400}; {"type":"pin"|"follow","query":"name"}; {"type":"toggle_filter","lightPollution":bool,"daylight":bool,"weather":bool,"constellations":bool,"milkyWay":bool,"horizon":bool}.`,
      `RESPONSE TEMPLATE: {"reply":"your in-character response","search":null,"actions":[]}`
    ].join("\n\n");
  };
  let prompt = buildWith(recentHist, safeCtx, searchResults);
  if (prompt.length > PROMPT_MAX_CHARS && recentHist.length > 2) prompt = buildWith(recentHist.slice(-2), safeCtx, searchResults);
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
