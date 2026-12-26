/** @file Sandboxed Kindroid Screen postMessage bridge: files I/O, Kins discovery, session avatar ObjectURLs, actions and file downloads */
import { t } from "./i18n.js";
import { lonDeltaDeg } from "./shared_utils.js";
let nextMsgId = 1, latestKinsMsg = null, openBlockedByHost = false, lastActionTriggerMs = 0, actionRateLimitedUntilMs = 0, wakePromise = null;
let cachedAvatarDebugFlag = { checkedAtMs: 0, enabled: false };
/** Is Avatar Debug Enabled @returns {Promise<*>} */
async function isAvatarDebugEnabled() {
 if (!isIframe) return false;
 const now = Date.now();
 if (now - cachedAvatarDebugFlag.checkedAtMs < 60000) return cachedAvatarDebugFlag.enabled;
 cachedAvatarDebugFlag.checkedAtMs = now;
 try {
	const rd = await readKinJson("state/debug_config.json", 2500);
	cachedAvatarDebugFlag.enabled = Boolean(rd?.ok && rd.data?.enabled && Array.isArray(rd.data.categories) && rd.data.categories.includes("kin_avatar"));
 } catch { cachedAvatarDebugFlag.enabled = false; }
 return cachedAvatarDebugFlag.enabled;
}
const pending = new Map(), kinsListeners = new Set(), pendingKins = [], avatarUrlCache = new Map(), avatarInFlight = new Map();
const isIframe = typeof window !== "undefined" && window.parent && window.parent !== window;
/** Normalize Kins Msg @param {*} msg @returns {*} */
function normalizeKinsMsg(msg) {
 const raw = Array.isArray(msg?.kins) ? msg.kins : Array.isArray(msg?.body) ? msg.body : [];
 return { ok: Boolean(msg?.ok), kins: raw.filter((k) => k?.id).map((k) => ({ id: String(k.id), name: String(k.name || "Kin"), groups: Array.isArray(k.groups) ? k.groups : [] })), current: msg?.current ?? null };
}
/** Revoke all session-cached Kin avatar ObjectURLs to prevent memory leaks @returns {void} */
export function revokeAllKinAvatarUrls() {
 for (const url of avatarUrlCache.values()) try { URL.revokeObjectURL(url); } catch {}
 avatarUrlCache.clear();
}
if (typeof window !== "undefined") {
 window.addEventListener("message", (event) => {
	if (isIframe && event.source !== window.parent) return;
	const msg = event.data;
	if (!msg || typeof msg !== "object" || !msg.kin) return;
	if (msg.kin === "kins") {
		const norm = normalizeKinsMsg(msg);
		if (norm.ok) latestKinsMsg = norm;
		while (pendingKins.length) { const p = pendingKins.shift(); clearTimeout(p.timer); p.resolve(norm); }
		if (norm.ok) for (const cb of kinsListeners) try { cb(norm); } catch {}
		if (msg.id == null) return;
	}
	let matchKey = msg.id != null ? msg.id : null, entry = matchKey != null ? pending.get(matchKey) : null;
	if (!entry) {
		const fb = `${msg.kin}:${msg.path || msg.name || ""}`;
		for (const [k, v] of pending.entries()) { if (v.fallbackKey === fb) { matchKey = k; entry = v; break; } }
	}
	if (!entry || (entry.kin && msg.kin !== entry.kin)) return;
	pending.delete(matchKey); clearTimeout(entry.timer); entry.resolve(msg);
 });
 window.addEventListener("pagehide", (ev) => { if (!ev?.persisted) revokeAllKinAvatarUrls(); });
 window.addEventListener("beforeunload", revokeAllKinAvatarUrls);
}
/** Send Kin Request @param {*} payload @param {*} timeoutMs @returns {*} */
function sendKinRequest(payload, timeoutMs = 4000) {
 if (!isIframe) return Promise.resolve({ kin: payload.kin, ok: false, body: null, standalone: true });
 const id = nextMsgId++;
 return new Promise((resolve) => {
	const timer = setTimeout(() => { pending.delete(id); resolve({ kin: payload.kin, id, ok: false, body: null, timeout: true }); }, timeoutMs);
	pending.set(id, { resolve, timer, kin: payload.kin, fallbackKey: `${payload.kin}:${payload.path || payload.name || ""}` });
	window.parent.postMessage({ ...payload, id }, "*");
 });
}
/* Environment, Kins Discovery, & Avatar Session Caching */
/** Check if the Screen is running embedded inside Kindroid's iframe host @returns {bool} True when hosted inside an iframe */
export function isEmbeddedInKindroid() { return isIframe; }
/** Subscribe to live updates of the attached Kins list @param {Function} cb Listener called with `{ ok,kins,cur }` @returns {Function} Unsubscribe callback */
export function onAttachedKinsChanged(cb) { if (typeof cb === "function") kinsListeners.add(cb); return () => kinsListeners.delete(cb); }
/** Request attached Kins from the Kindroid host frame @param {obj} [opts] Query opts @param {bool} [opts.fresh] Bypass cached Kins response @returns {Promise<{ok:bool,kins:Array<obj>,cur:any,timeout?:bool}>} Host Kins reply */
export async function getAttachedKins({ fresh = false } = {}) {
 if (!isIframe) return { ok: false, kins: [], current: null, standalone: true };
 if (!fresh && latestKinsMsg?.ok) return latestKinsMsg;
 return new Promise((resolve) => {
	const timer = setTimeout(() => { const idx = pendingKins.findIndex((p) => p.timer === timer); if (idx >= 0) pendingKins.splice(idx, 1); resolve({ ok: false, kins: [], current: null, timeout: true }); }, 4000);
	pendingKins.push({ resolve, timer }); window.parent.postMessage({ kin: "kins" }, "*");
 });
}
/** Fetch the raw avatar Blob for a Kin via `{ kin:"avatar",id,kin_id }` @param {str|null} [kinId] Target Kin ID (defaults to host active Kin) @returns {Promise<Blob|null>} Avatar Blob or null if unavailable */
export async function fetchKinAvatarBlob(kinId = null) {
 if (!isIframe) return null;
 const res = await sendKinRequest(kinId ? { kin: "avatar", kin_id: kinId } : { kin: "avatar" }, 10000);
 return res.ok && res.body instanceof Blob ? res.body : null;
}
/** Get a session-cached `blob:` ObjectURL for a Kin's avatar, fetching once if needed; Automatically revokes all cached ObjectURLs on page unload @param {str|null} kinId Kin ID @returns {Promise<str|null>} Blob ObjectURL or null if unavailable */
export async function getKinAvatarObjectUrl(kinId) {
 const key = kinId || "default";
 if (avatarUrlCache.has(key)) return avatarUrlCache.get(key);
 if (!isIframe) return null;
 if (avatarInFlight.has(key)) return avatarInFlight.get(key);
 const p = (async () => {
	try {
		const blob = await fetchKinAvatarBlob(kinId);
		if (!(blob instanceof Blob) || !blob.size) {
			if (await isAvatarDebugEnabled()) submitMailboxJob("debug_log_client", { category: "kin_avatar", event: "avatar_miss", data: { kinId: key } }).catch(() => {});
			return null;
		}
		const prev = avatarUrlCache.get(key); if (prev) try { URL.revokeObjectURL(prev); } catch {}
		const objUrl = URL.createObjectURL(blob); avatarUrlCache.set(key, objUrl);
		if (await isAvatarDebugEnabled()) submitMailboxJob("debug_log_client", { category: "kin_avatar", event: "avatar_ok", data: { kinId: key, bytes: blob.size } }).catch(() => {});
		return objUrl;
	} catch { return null; }
	finally { avatarInFlight.delete(key); }
 })();
 avatarInFlight.set(key, p); return p;
}
/* Storage (`files.read` / `files.write`), External Links, Save, & Mailbox */
/** Check if `{ kin:"open" }` external navigation is still permitted by the host @returns {bool} True when opening external HTTPS links is allowed */
export function canOpenExternalLinks() { return !openBlockedByHost; }
/** Extract Host Err @param {*} res @returns {*} */
function extractHostErr(res) {
 const detail = ["error", "summary", "message"].map((k) => (typeof res?.[k] === "string" ? res[k].trim() : "")).find(Boolean) || "";
 const s = res?.status ?? res?.statusCode;
 return { error: detail || null, status: Number.isFinite(Number(s)) ? Number(s) : null };
}
/** Format user-facing hint for a failed Kindroid storage read @param {obj} [res] Read result @returns {str} */
export function formatStorageReadHint(res = {}) {
 if (res?.parseError) return t("bridge.parse_err");
 const detail = res?.error ? ` (${res.error})` : (res?.status ? ` (HTTP ${res.status})` : "");
 if (res?.status === 402 || /402|credit|allowance|quota|exhaust/i.test(String(res?.error || ""))) return t("bridge.read_rejected", { detail });
 if (res?.timeout) return t("bridge.read_timeout");
 return t("bridge.read_failed", { detail });
}
/** Read text via `files.read` (`ok:false` on failure, `missing:true` if absent) @param {str} path Path @param {num} [timeoutMs] Timeout @returns {Promise<obj>} */
export async function readKinText(path, timeoutMs = 25000) {
 const res = await sendKinRequest({ kin: "files.read", path }, timeoutMs);
 if (!res.ok) return { ok: false, missing: false, timeout: Boolean(res.timeout), body: null, ...extractHostErr(res) };
 return res.body == null ? { ok: true, missing: true, timeout: false, body: null } : { ok: true, missing: false, timeout: false, body: typeof res.body === "string" ? res.body : String(res.body) };
}
/** Read & parse JSON safely; treat `ok:false` as transient error (never overwrite with defaults) @param {str} path Path @param {num} [timeoutMs] Timeout @returns {Promise<obj>} */
export async function readKinJson(path, timeoutMs = 6000) {
 const res = await sendKinRequest({ kin: "files.read", path }, timeoutMs);
 if (!res.ok) return { ok: false, missing: false, timeout: Boolean(res.timeout), data: null, standalone: Boolean(res.standalone), ...extractHostErr(res) };
 if (res.body == null) return { ok: true, missing: true, timeout: false, data: null };
 if (typeof res.body === "string") {
	try { return { ok: true, missing: false, timeout: false, data: JSON.parse(res.body) }; }
	catch { return { ok: false, missing: false, timeout: false, data: null, parseError: true }; }
 }
 return { ok: true, missing: false, timeout: false, data: res.body };
}
/** Convenience reader returning parsed JSON/text or null on error/missing @param {str} path Relative path in program storage @param {num} [timeoutMs] Request timeout ms @returns {Promise<any|null>} Parsed value or null */
export async function readKinFile(path, timeoutMs = 6000) {
 const res = await sendKinRequest({ kin: "files.read", path }, timeoutMs);
 if (!res.ok || res.body == null) return null;
 if (typeof res.body === "string") { try { return JSON.parse(res.body); } catch { return res.body; } }
 return res.body;
}
const MAX_KIN_WRITE_BYTES = 5 * 1024 * 1024, MAX_KIN_SAVE_BYTES = 100 * 1024 * 1024;
/** Write string/JSON via `files.write` (5 MB cap, path check) @param {str} path Path @param {str|obj} bodyObj Data @param {num} [timeoutMs] Timeout @returns {Promise<bool>} */
export async function writeKinFile(path, bodyObj, timeoutMs = 8000) {
 if (typeof path !== "string" || !path || path.startsWith("/") || path.startsWith("-") || path.includes("\\") || path.includes("\0") || /(?:^|\/)\.\.(?:\/|$)/.test(path)) return false;
 let body;
 try { body = typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj); } catch { return false; }
 if (typeof body !== "string" || body.length > MAX_KIN_WRITE_BYTES) return false;
 if (body.length > 1600000 && typeof TextEncoder !== "undefined" && new TextEncoder().encode(body).byteLength > MAX_KIN_WRITE_BYTES) return false;
 return Boolean((await sendKinRequest({ kin: "files.write", path, body }, timeoutMs)).ok);
}
/** Open an external HTTPS URL via Kindroid's user-confirmed `{ kin:"open" }` flow @param {str} url Destination HTTPS URL (<= 2000 chars) @returns {Promise<bool>} True if opened */
export async function openExternalUrl(url) {
 if (openBlockedByHost || typeof url !== "string" || url.length > 2000 || !/^https:\/\//i.test(url)) return false;
 if (!isIframe) { window.open(url, "_blank", "noopener,noreferrer"); return true; }
 const res = await sendKinRequest({ kin: "open", url }, 30000);
 if (!res.ok) { if (!res.timeout) openBlockedByHost = true; return false; }
 return true;
}
/** Export/download a file via `{ kin:"save" }` inside Kindroid or browser download outside iframe @param {str} name Suggested filename @param {str|Blob} body File content @returns {Promise<{ok:bool,mode:str,timeout?:bool}>} Save result */
export async function saveKinFile(name, body) {
 const safeName = String(name || "stargazer_export.txt").replace(/[/\\:\0]/g, "_").slice(0, 120) || "stargazer_export.txt";
 const byteSize = body instanceof Blob ? body.size : (typeof TextEncoder !== "undefined" ? new TextEncoder().encode(String(body ?? "")).byteLength : String(body ?? "").length);
 if (byteSize > MAX_KIN_SAVE_BYTES) return { ok: false, mode: isIframe ? "kindroid" : "browser", oversized: true };
 if (!isIframe) {
	let url = null;
	try {
		const mime = safeName.endsWith(".json") ? "application/json;charset=utf-8" : safeName.endsWith(".txt") ? "text/plain;charset=utf-8" : safeName.endsWith(".csv") ? "text/csv;charset=utf-8" : safeName.endsWith(".ics") ? "text/calendar;charset=utf-8" : "application/octet-stream";
		url = URL.createObjectURL(body instanceof Blob ? body : new Blob([String(body)], { type: mime }));
		const a = document.createElement("a"); a.href = url; a.download = safeName; document.body.appendChild(a); a.click(); a.remove();
		const revokeTarget = url; setTimeout(() => { try { URL.revokeObjectURL(revokeTarget); } catch {} }, 10000);
		return { ok: true, mode: "browser" };
	} catch { if (url) try { URL.revokeObjectURL(url); } catch {} return { ok: false, mode: "browser" }; }
 }
 const t0 = Date.now(), res = await sendKinRequest({ kin: "save", name: safeName, body }, 60000);
 // Desktop Cancel blocks save & open for the session; fast (<250ms) rejections on mobile mean unsupported save
 const canceled = !res.ok && !res.timeout && Date.now() - t0 >= 250;
 if (canceled) openBlockedByHost = true;
 return { ok: Boolean(res.ok), mode: "kindroid", timeout: Boolean(res.timeout), canceled };
}
/** Wake the single-runner backend orchestrator via `process_queue` unless it is already running or rate-limited @returns {Promise<{fatalError:str|null}>} */
function maybeWakeOrchestrator() {
 if (wakePromise) return wakePromise;
 const now = Date.now();
 if (now < actionRateLimitedUntilMs || now - lastActionTriggerMs < 3000) return Promise.resolve({ fatalError: null });
 wakePromise = (async () => {
	try {
		const presRes = await readKinJson("presence/orchestrator.json", 4000);
		if (!presRes.ok && presRes.timeout) return { fatalError: null };
		const presence = presRes.data;
		if (presence?.status === "running" && Date.now() - (presence.updated_at_ms || 0) < 25000) return { fatalError: null };
		lastActionTriggerMs = Date.now();
		const res = await sendKinRequest({ kin: "action", name: "process_queue", input: { reason: "screen_job" } }, 35000);
		if (res.timeout) { lastActionTriggerMs = Date.now(); return { fatalError: null }; }
		if (res.ok) return { fatalError: null };
		const msg = [res.summary, res.error, res.message].find((s) => typeof s === "string" && s.trim())?.trim() || "";
		if (/hour|120/i.test(msg)) actionRateLimitedUntilMs = Date.now() + 60000;
		if (/wait|busy|already|running/i.test(msg)) return { fatalError: null };
		const pres2 = await readKinJson("presence/orchestrator.json", 3000);
		if (pres2.ok && pres2.data?.status === "running" && Date.now() - (pres2.data.updated_at_ms || 0) < 25000) return { fatalError: null };
		return { fatalError: msg || t("bridge.job_failed") };
	} finally { wakePromise = null; }
 })();
 return wakePromise;
}
/** Enqueue `jobs/req_*`, wake `process_queue`, and poll `jobs/res_*` @param {str} type Job type @param {obj} [payload] Args @param {Function|null} [onProgress] Progress cb @param {{timeoutMs?:num}} [opts] Timeout opts @returns {Promise<any>} */
export async function submitMailboxJob(type, payload = {}, onProgress = null, { timeoutMs = 180000 } = {}) {
 if (!isIframe) throw new Error(t("bridge.jobs_kindroid_only"));
 const jobId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
 const reqPath = `jobs/req_${Date.now()}_${jobId}.json`, progPath = `jobs/prog_${jobId}.json`, resPath = `jobs/res_${jobId}.json`;
 if (!(await writeKinFile(reqPath, { jobId, type, payload, createdAtMs: Date.now() }))) throw new Error(t("bridge.job_write_err"));
 let fatalWakeError = null;
 const wake = () => { maybeWakeOrchestrator().then((w) => { if (w?.fatalError) fatalWakeError = w.fatalError; }).catch(() => {}); };
 wake();
 const start = Date.now();
 let delayMs = 900, rewoke = false, sawProg = false;
 while (Date.now() - start < timeoutMs) {
	await new Promise((r) => setTimeout(r, delayMs));
	delayMs = Math.min(3000, Math.round(delayMs * 1.15));
	const res = await readKinFile(resPath);
	if (res && typeof res === "object") { if (!res.ok) { const e = new Error(res.error || t("bridge.job_failed")); e.errorKind = res.errorKind || null; e.statusCode = res.statusCode ?? null; throw e; } return res.data; }
	if (fatalWakeError) throw new Error(fatalWakeError);
	if (onProgress) { const prog = await readKinFile(progPath); if (prog?.detail) { sawProg = true; onProgress(prog); } }
	if (!rewoke && !sawProg && Date.now() - start > 10000) { rewoke = true; wake(); }
 }
 throw new Error(t("bridge.job_timeout"));
}

const PLANNER_WEATHER_TTL_MS = 45 * 60000, plannerWeatherCache = new Map();
/** Fetch a 16-day Open-Meteo cloud-cover forecast for the Visibility Planner (non-destructive mailbox inside Kindroid, direct fetch outside). */
export async function fetchPlannerWeather(lat, lon, { existingPayload = null, timeoutMs = 6000, forceRefresh = false, nowMs = Date.now(), fetchFn = null } = {}) {
 const nLat = Number(lat), nLon = Number(lon);
 if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) return { payload: null, source: "unavailable", error: "Invalid coordinates" };
 const cLat = Math.max(-90, Math.min(90, nLat)), wLon = (((nLon + 180) % 360) + 360) % 360 - 180, cLon = wLon === -180 ? 180 : wLon;
 const key = `${cLat.toFixed(2)},${cLon.toFixed(2)}`;
 if (!forceRefresh) {
  const cached = plannerWeatherCache.get(key);
  if (cached && nowMs - Number(cached.fetchedAtMs || 0) < PLANNER_WEATHER_TTL_MS) return { payload: cached, source: "cache" };
  if (existingPayload && Math.abs(Number(existingPayload.lat) - cLat) <= 0.2 && lonDeltaDeg(existingPayload.lon, cLon) <= 0.2 && nowMs - Number(existingPayload.fetchedAtMs || 0) < PLANNER_WEATHER_TTL_MS && Array.isArray(existingPayload.hourly?.time)) {
   plannerWeatherCache.set(key, existingPayload); return { payload: existingPayload, source: "cache" };
  }
 }
 try {
  if (isIframe && !fetchFn) {
   const data = await submitMailboxJob("refresh_weather", { lat: cLat, lon: cLon, plannerOnly: true }, null, { timeoutMs: Math.max(Number(timeoutMs) || 6000, 10000) });
   if (!Array.isArray(data?.hourly?.time)) throw new Error("Forecast unavailable");
   const payload = { ...data, lat: data.lat ?? cLat, lon: data.lon ?? cLon, fetchedAtMs: data.fetchedAtMs || nowMs };
   plannerWeatherCache.set(key, payload); return { payload, source: "live" };
  }
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${cLat.toFixed(3)}&longitude=${cLon.toFixed(3)}&current=cloud_cover&hourly=cloud_cover&forecast_days=16&past_days=1&timezone=auto&timeformat=unixtime`;
  const ctrl = !fetchFn && typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let res;
  try { res = await (typeof fetchFn === "function" ? fetchFn(url, { timeoutMs }) : fetch(url, ctrl ? { signal: ctrl.signal } : undefined)); }
  finally { if (timer) clearTimeout(timer); }
  if (!res?.ok) throw new Error(`HTTP ${res?.status ?? "error"}`);
  const json = await res.json();
  if (!Array.isArray(json?.hourly?.time) || !Array.isArray(json?.hourly?.cloud_cover)) throw new Error("Invalid forecast payload");
  const payload = { lat: cLat, lon: cLon, timezone: typeof json.timezone === "string" ? json.timezone.trim() : null, utcOffsetSeconds: json.utc_offset_seconds ?? null, cloudCoverPct: Number(json.current?.cloud_cover ?? json.hourly.cloud_cover[0] ?? 0), hourly: json.hourly, fetchedAtMs: nowMs };
  plannerWeatherCache.set(key, payload); return { payload, source: "live" };
 } catch (err) {
  const stale = plannerWeatherCache.get(key);
  if (stale && nowMs - Number(stale.fetchedAtMs || 0) < 24 * 3600000) return { payload: stale, source: "cache" };
  return { payload: null, source: "unavailable", error: err?.message || "Forecast unavailable" };
 }
}
/** Clear cached Visibility Planner weather entries (used by tests). */
export function __clearPlannerWeatherCache() { plannerWeatherCache.clear(); }

