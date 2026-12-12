/**
 * Modular Kindroid Kin Companion backend module.
 * Handles Kin/group discovery, structured `kin ask` prompt generation,
 * tolerant JSON reply parsing, and 2-step search-then-answer execution.
 */

import { kinKins, kinAsk, filesPut, debugLog } from "./kin_cli.js";
import { loadAllCatalogs, searchCelestialObjects } from "./catalog_loader.js";
import { getCachedEvents } from "./events_updater.js";
import { buildUnifiedEvents, searchEvents } from "../screen/events_engine.js";
import { searchCitiesWithFuzzy } from "../screen/search_utils.js";

const PROMPT_MAX_CHARS = 7800;

export async function listAttachedKinsWithGroups() {
  const kins = await kinKins();
  try { await filesPut("cache/kins.json", { updatedAtMs: Date.now(), kins }); } catch (err) { debugLog("kins_cache_warn", { error: err.message }); }
  return { kins };
}

export function buildStructuredAskPrompt({ kinName = "Kin", userMessage = "", threadKind = "main", threadMeta = null, history = [], skyContext = {}, searchResults = null, allowSearch = true }) {
  const recentHist = (Array.isArray(history) ? history : []).slice(-6).map((m) => ({ from: m.role === "user" ? "User" : kinName, text: String(m.text || "").slice(0, 260) }));
  const buildWith = (hist, ctx) => {
    const ctxObj = { sky: ctx, thread: threadKind === "subject" && threadMeta ? threadMeta : { kind: "main" }, recent: hist, ...(searchResults ? { searchResults } : {}) };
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
  let prompt = buildWith(recentHist, skyContext);
  if (prompt.length > PROMPT_MAX_CHARS && recentHist.length > 2) prompt = buildWith(recentHist.slice(-2), skyContext);
  if (prompt.length > PROMPT_MAX_CHARS) prompt = buildWith([], { location: skyContext.location, timeIso: skyContext.timeIso, camera: skyContext.camera, topObjects: (skyContext.topObjects || []).slice(0, 4), topEvents: (skyContext.topEvents || []).slice(0, 3) }).slice(0, PROMPT_MAX_CHARS);
  return prompt;
}

export function parseKinJsonReply(rawText) {
  const raw = String(rawText || "").trim();
  if (!raw) return { reply: "", search: null, actions: [], rawFallback: true };
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim(), s = cleaned.indexOf("{"), e = cleaned.lastIndexOf("}");
  if (s >= 0 && e > s) {
    try {
      const obj = JSON.parse(cleaned.slice(s, e + 1));
      if (obj && typeof obj === "object") {
        const search = obj.search?.query && typeof obj.search.query === "string" && obj.search.query.trim()
          ? { scope: String(obj.search.scope || "objects"), query: obj.search.query.trim(), days: Number(obj.search.days || 30) } : null;
        const actions = Array.isArray(obj.actions) ? obj.actions.filter((a) => a && typeof a === "object" && typeof a.type === "string").slice(0, 6) : [];
        return { reply: typeof obj.reply === "string" ? obj.reply.trim() : "", search, actions, rawFallback: false };
      }
    } catch {}
  }
  return { reply: raw, search: null, actions: [], rawFallback: true };
}

export async function executeBackendSearch({ scope = "objects", query = "", days = 30, skyContext = {} }) {
  const q = String(query || "").trim();
  if (!q) return { scope, query: q, count: 0, items: [] };
  const sc = String(scope || "objects").toLowerCase(), refDate = skyContext.timeIso ? new Date(skyContext.timeIso) : new Date();
  const validDate = Number.isNaN(refDate.getTime()) ? new Date() : refDate, lat = Number.isFinite(skyContext.location?.lat) ? skyContext.location.lat : 0, lon = Number.isFinite(skyContext.location?.lon) ? skyContext.location.lon : 0;
  const cats = await loadAllCatalogs({ includeAmateur: true, includeCities: sc === "cities", autoDownload: false });
  if (sc === "cities") {
    const { results } = searchCitiesWithFuzzy(cats.cities, q, { limit: 8 });
    return { scope: "cities", query: q, count: results.length, items: results.map((c) => ({ name: c.n, region: c.s, country: c.cn || c.c, lat: c.lat, lon: c.lon, bortle: c.b, tz: c.tz || null })) };
  }
  if (sc === "events") {
    const dyn = await getCachedEvents(), all = buildUnifiedEvents(validDate, { lat, lon, dynamicEvents: dyn, days: Math.max(7, Math.min(365, Number(days) || 30)) }), hits = searchEvents(all, q, { limit: 8 });
    return { scope: "events", query: q, count: hits.length, items: hits.map((ev) => ({ id: ev.id, name: ev.name, type: ev.eventType, dateIso: ev.dateIso || null, summary: ev.summary || "", visibleLocally: ev.visibleLocally ?? null })) };
  }
  const hits = searchCelestialObjects(q, cats, validDate, 8, { lat, lon, nelm: skyContext.nelm ?? 6.2 });
  return { scope: "objects", query: q, count: hits.length, items: hits.map((o) => ({ kind: o.kind, name: o.name || o.id || o.hip || "Object", type: o.type || o.kind, mag: Number.isFinite(o.mag) ? o.mag : null, constellation: o.con || null, ra: Number.isFinite(o.ra) ? Number(o.ra.toFixed(3)) : null, dec: Number.isFinite(o.dec) ? Number(o.dec.toFixed(2)) : null })) };
}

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
