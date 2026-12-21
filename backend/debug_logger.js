/** @file Opt-in disk debug logging modeled on checkers-with-kin (`debug_config.json` + `state/debug_config.json` runtime overrides, `debug_logs/` rolling JSON entries) */
import fs from "node:fs";
import path from "node:path";
import { ROOT_DIR, filesGetJsonSafe, filesPut, enqueueWrite, filesRm, filesLs } from "./kin_cli.js";
export const DEBUG_CONFIG_STATE_PATH = "state/debug_config.json";
export const DEBUG_INDEX_PATH = "debug_logs/index.json";
const DEBUG_LOG_PATH_RX = /^debug_logs\/log_[A-Za-z0-9_-]+\.json$/;
const CONFIG_REFRESH_MS = 60_000;
/** All supported Stargazer debug log categories (overlapping allowed) */
export const ALL_DEBUG_CATEGORIES = [
 "kin_ask", "kin_tell", "kin_flash", "kin_mid", "chat_summary",
 "kin_avatar", "errors", "rate_limiter", "mailbox", "wake_scheduler",
 "kin_actions", "reminders", "packs", "weather", "events"
];
let cachedCfg = null;
let cachedAtMs = 0;
function readRepoDefaultConfig() {
 const cfgPath = process.env.STARGAZER_DEBUG_CONFIG_PATH || path.join(ROOT_DIR, "debug_config.json");
 try {
	return JSON.parse(fs.readFileSync(cfgPath, "utf8"));
 } catch {
	return null;
 }
}
/** Normalize an opt-in disk debug config obj @param {any} raw Raw config obj (from `debug_config.json` or `state/debug_config.json`) @param {obj|null} [base] repo defaults to fall back to @returns {{enabled:bool,detail_level:"minimal"|"standard"|"full",categories:str[],include_raw_payloads:bool,max_files:num,max_payload_chars:num}} norm. config */
export function normalizeDebugConfig(raw, base = null) {
 const src = raw && typeof raw === "object" ? raw : (base && typeof base === "object" ? base : {});
 const level = src.detail_level === "minimal" || src.detail_level === "standard" || src.detail_level === "full"
	? src.detail_level
	: "full";
 const cats = Array.isArray(src.categories)
	? [...new Set(src.categories.map((c) => String(c || "").trim().toLowerCase()).filter(Boolean))]
	: [...ALL_DEBUG_CATEGORIES];
 const includeRaw = src.include_raw_payloads !== undefined ? Boolean(src.include_raw_payloads) : level === "full";
 const maxFiles = Math.max(1, Math.min(200, Math.round(Number(src.max_files) || 40)));
 const maxPayloadChars = Math.max(200, Math.min(100000, Math.round(Number(src.max_payload_chars) || 16000)));
 return {
	enabled: src.enabled === true,
	detail_level: level,
	categories: cats,
	include_raw_payloads: includeRaw,
	max_files: maxFiles,
	max_payload_chars: maxPayloadChars
 };
}
const AUTH_SECRET_KEY_RE = /(?:^|[_-])(?:secret|password|passwd|authorization|api[_-]?key|private[_-]?key)$/i;
const AUTH_TOKEN_KEY_RE = /^(?:(?:auth|access|refresh|session|csrf|oauth|bearer|api|kin|secret|private|client|id|x[_-]?auth)[_-]?)?tokens?$/i;
const USAGE_TOKEN_KEY_RE = /(?:^|[_-])tokens?(?:[_-]?details|[_-]?(?:count|used|limit))?$/i;
const MODEL_TOKEN_PARAM_RE = /^(?:(?:flash|mid)[_-]?)?(?:max|min)[_-]?tokens?$/i;
const SENSITIVE_KEY_RE = /secret|password|passwd|authorization|api[_-]?key|private[_-]?key/i;
/** Check if an obj key represents an auth/API secret that must be redacted in debug logs, while preserving AI usage/billing metrics (`cache_write_tokens`, `audio_tokens`, `video_tokens`, `image_tokens`, `reasoning_tokens`, `*_tokens_details`) and model params (`maxTokens`) @param {str} k Object key name @returns {bool} True when the key's value must be replaced with `"[REDACTED]"` */
function isSensitiveDebugKey(k) {
 const key = String(k || "").trim();
 if (!key) return false;
 if (AUTH_SECRET_KEY_RE.test(key) || SENSITIVE_KEY_RE.test(key) || AUTH_TOKEN_KEY_RE.test(key)) return true;
 if (MODEL_TOKEN_PARAM_RE.test(key) || USAGE_TOKEN_KEY_RE.test(key)) return false;
 return /token/i.test(key);
}
/** Redact tokens/secrets and truncate nested debug payloads safely before writing to disk @param {any} val Candidate value @param {num} maxChars Max str length @param {num} [depth] cur recursion depth @returns {any} Sanitized JSON-safe value */
export function sanitizeDebugValue(val, maxChars = 16000, depth = 0) {
 if (val === null || val === undefined) return val;
 if (typeof val === "string") {
	const redacted = val
	 .replace(/\b(kk|kn)_[A-Za-z0-9_]{8,}\b/g, "[REDACTED_TOKEN]")
	 .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, "$1[REDACTED]");
	return redacted.length > maxChars ? `${redacted.slice(0, maxChars)}…[truncated]` : redacted;
 }
 if (typeof val === "number" || typeof val === "boolean") return val;
 if (depth >= 5) return "[max_depth]";
 if (Array.isArray(val)) return val.slice(0, 60).map((item) => sanitizeDebugValue(item, maxChars, depth + 1));
 if (typeof val === "object") {
	const out = {};
	for (const [k, v] of Object.entries(val)) {
	 if (isSensitiveDebugKey(k)) out[k] = "[REDACTED]";
	 else out[k] = sanitizeDebugValue(v, maxChars, depth + 1);
	}
	return out;
 }
 return String(val).slice(0, maxChars);
}
/** Reset the in-process debug config cache (for tests or runtime updates) @returns {void} */
export function resetDebugConfigCache() {
 cachedCfg = null;
 cachedAtMs = 0;
}
/** Load effective debug config by merging repo `debug_config.json` defaults with optional runtime overrides in `kin files` (`state/debug_config.json`); Cached for 60s @param {obj} [opts] Loader opts (`force`, `nowMs`) @returns {Promise<ReturnType<typeof normalizeDebugConfig>>} Effective config */
export async function loadDebugConfig({ force = false, nowMs = Date.now() } = {}) {
 if (!force && cachedCfg && nowMs - cachedAtMs < CONFIG_REFRESH_MS) return cachedCfg;
 const repoRaw = readRepoDefaultConfig();
 let stateRaw = null;
 try {
	const rd = await filesGetJsonSafe(DEBUG_CONFIG_STATE_PATH);
	if (rd.ok && !rd.missing && rd.data && typeof rd.data === "object") stateRaw = rd.data;
 } catch {
	// Ignore storage read error; fall back to repo config
 }
 cachedCfg = normalizeDebugConfig(stateRaw ? { ...(repoRaw || {}), ...stateRaw } : repoRaw, repoRaw);
 cachedAtMs = nowMs;
 return cachedCfg;
}
/** Persist live debug config overrides to `state/debug_config.json` without deleting existing logs @param {obj} nextRaw Partial or full debug config fields @returns {Promise<ReturnType<typeof normalizeDebugConfig>>} Saved norm. config */
export async function saveDebugConfig(nextRaw) {
 const cur = await loadDebugConfig({ force: true });
 const merged = normalizeDebugConfig({ ...cur, ...(nextRaw && typeof nextRaw === "object" ? nextRaw : {}) }, cur);
 await enqueueWrite(DEBUG_CONFIG_STATE_PATH, { ...merged, updatedAtMs: Date.now() });
 cachedCfg = merged;
 cachedAtMs = Date.now();
 return merged;
}
/** Write a structured JSON debug log entry to `debug_logs/log_<ts>_<cat>_<shortId>.json` and update `debug_logs/index.json` newest-first, enforcing the rolling `max_files` cap; Supports single or overlapping category arrays @param {str|str[]} categoryOrList Primary category or overlapping category list @param {str} event Short event tag @param {obj} [data] metadata, error, duration_ms, prompt, response or payload @returns {Promise<str|null>} Written log path or null if disabled/filtered */
export async function writeDebugLog(categoryOrList, event, data = {}) {
 try {
	const cfg = await loadDebugConfig({ force: false });
	if (!cfg || !cfg.enabled || !cfg.categories.length) return null;
	const rawCats = Array.isArray(categoryOrList) ? categoryOrList : [categoryOrList];
	const cleanCats = [...new Set(rawCats.map((c) => String(c || "general").toLowerCase().replace(/[^a-z0-9_]+/g, "_")).filter(Boolean))];
	const matched = cfg.categories.includes("all")
	 ? cleanCats
	 : cleanCats.filter((c) => cfg.categories.includes(c));
	if (!matched.length) return null;
	const nowMs = Date.now();
	const primaryCat = matched[0];
	const shortId = Math.random().toString(36).slice(2, 8);
	const id = `log_${nowMs}_${primaryCat}_${shortId}`;
	const filePath = `debug_logs/${id}.json`;
	const isMinimal = cfg.detail_level === "minimal";
	const isStandard = cfg.detail_level === "standard";
	const paramsCap = isStandard ? Math.min(300, cfg.max_payload_chars) : cfg.max_payload_chars;
	const previewCap = Math.min(300, cfg.max_payload_chars);
	const entry = {
	 log_id: id,
	 file_path: filePath,
	 ts: new Date(nowMs).toISOString(),
	 ts_ms: nowMs,
	 category: primaryCat,
	 categories: cleanCats,
	 event: String(event || ""),
	 detail_level: cfg.detail_level,
	 status: data.status || (data.error ? "error" : "ok"),
	 duration_ms: data.duration_ms ?? null,
	 kin_id: data.kin_id || null
	};
	const RESERVED_DATA_KEYS = new Set(["status", "duration_ms", "kin_id", "error", "params", "cli_args", "prompt", "response", "payload"]);
	const extraKeys = Object.keys(data || {}).filter((k) => !RESERVED_DATA_KEYS.has(k));
	const autoPayload = data.payload !== undefined ? data.payload : (extraKeys.length ? Object.fromEntries(extraKeys.map((k) => [k, data[k]])) : undefined);
	if (data.error) entry.error = sanitizeDebugValue(data.error, Math.min(600, cfg.max_payload_chars));
	if (!isMinimal) {
	 if (data.params !== undefined) entry.params = sanitizeDebugValue(data.params, paramsCap);
	 if (data.cli_args !== undefined) entry.cli_args = sanitizeDebugValue(data.cli_args, paramsCap);
	 if (cfg.include_raw_payloads) {
		if (data.prompt !== undefined) entry.prompt = sanitizeDebugValue(data.prompt, cfg.max_payload_chars);
		if (data.response !== undefined) entry.response = sanitizeDebugValue(data.response, cfg.max_payload_chars);
		if (autoPayload !== undefined) entry.payload = sanitizeDebugValue(autoPayload, cfg.max_payload_chars);
	 } else {
		if (data.prompt !== undefined) entry.prompt_preview = sanitizeDebugValue(data.prompt, previewCap);
		if (data.response !== undefined) entry.response_preview = sanitizeDebugValue(data.response, previewCap);
		if (autoPayload !== undefined) entry.payload_preview = sanitizeDebugValue(autoPayload, previewCap);
	 }
	}
	const MAX_ENTRY_BYTES = 250_000;
 if (JSON.stringify(entry).length > MAX_ENTRY_BYTES) {
	for (const field of ["payload", "prompt", "response"]) {
	 if (entry[field] !== undefined) entry[field] = "[truncated: entry exceeded 250KB]";
	}
 }
 await filesPut(filePath, entry);
	const prunedPaths = [];
	await enqueueWrite(DEBUG_INDEX_PATH, (current) => {
	 const list = Array.isArray(current?.logs) ? [...current.logs] : [];
	 list.unshift({
		log_id: id,
		file_path: filePath,
		ts: entry.ts,
		ts_ms: nowMs,
		category: primaryCat,
		categories: cleanCats,
		event: entry.event,
		status: entry.status,
		kin_id: entry.kin_id
	 });
	 list.sort((a, b) => Number(b.ts_ms || 0) - Number(a.ts_ms || 0));
	 while (list.length > cfg.max_files) {
		const old = list.pop();
		if (old?.file_path && DEBUG_LOG_PATH_RX.test(old.file_path)) prunedPaths.push(old.file_path);
	 }
	 return { logs: list };
	});
	for (const oldPath of prunedPaths) {
	 await filesRm(oldPath);
	}
	return filePath;
 } catch {
	return null;
 }
}
/** Delete selected or all debug log files under `debug_logs/` and update `debug_logs/index.json`; Rejects any path outside `debug_logs/log_*.json` @param {obj} [opts] Deletion selector (`ids`, `all`) @returns {Promise<{deleted:num,remaining:num}>} Deletion counts */
export async function deleteDebugLogs({ ids = [], all = false } = {}) {
 const idSet = new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean));
 const toDelete = [];
 const toDelSet = new Set();
 const addPath = (p) => {
	if (typeof p === "string" && DEBUG_LOG_PATH_RX.test(p) && !toDelSet.has(p)) {
	 toDelSet.add(p);
	 toDelete.push(p);
	}
 };
 let remaining = 0;
 await enqueueWrite(DEBUG_INDEX_PATH, (current) => {
	const list = Array.isArray(current?.logs) ? current.logs : [];
	const kept = [];
	for (const item of list) {
	 if (!item) continue;
	 const shouldDel = all || idSet.has(item.log_id) || idSet.has(item.file_path);
	 if (shouldDel) addPath(item.file_path);
	 else kept.push(item);
	}
	remaining = kept.length;
	return { logs: kept };
 });
 if (all) {
	try {
	 const ls = await filesLs("debug_logs");
	 for (const row of Array.isArray(ls) ? ls : []) {
		const p = typeof row === "string" ? row : (row?.path || "");
		const full = p.startsWith("debug_logs/") ? p : `debug_logs/${p}`;
		addPath(full);
	 }
	} catch { /* index cleanup already completed */ }
 }
 let deleted = 0;
 for (const p of toDelete) {
	if (await filesRm(p)) deleted++;
 }
 return { deleted, remaining };
}
