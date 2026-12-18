/**
 * @file Sandboxed Kindroid Screen postMessage bridge: files I/O, Kins discovery, session avatar ObjectURLs, actions, and file downloads.
 */
let nextMsgId = 1;
let latestKinsMsg = null;
let openBlockedByHost = false;
let lastActionTriggerMs = 0;
let actionRateLimitedUntilMs = 0;
let wakePromise = null;
let cachedAvatarDebugFlag = { checkedAtMs: 0, enabled: false };

async function isAvatarDebugEnabled() {
 if (!isIframe) return false;
 const now = Date.now();
 if (now - cachedAvatarDebugFlag.checkedAtMs < 60000) return cachedAvatarDebugFlag.enabled;
 cachedAvatarDebugFlag.checkedAtMs = now;
 try {
  const rd = await readKinJson("state/debug_config.json", 2500);
  cachedAvatarDebugFlag.enabled = Boolean(rd?.ok && rd.data?.enabled && Array.isArray(rd.data.categories) && rd.data.categories.includes("kin_avatar"));
 } catch {
  cachedAvatarDebugFlag.enabled = false;
 }
 return cachedAvatarDebugFlag.enabled;
}

const pending = new Map();
const kinsListeners = new Set();
const pendingKins = [];
const avatarUrlCache = new Map();
const avatarInFlight = new Map();
const isIframe = typeof window !== "undefined" && window.parent && window.parent !== window;

function normalizeKinsMsg(msg) {
 const raw = Array.isArray(msg?.kins) ? msg.kins : Array.isArray(msg?.body) ? msg.body : [];
 return {
  ok: Boolean(msg?.ok),
  kins: raw.filter((k) => k && k.id).map((k) => ({ id: String(k.id), name: String(k.name || "Kin"), groups: Array.isArray(k.groups) ? k.groups : [] })),
  current: msg?.current ?? null
 };
}

/**
 * Revoke all session-cached Kin avatar ObjectURLs to prevent memory leaks.
 * @returns {void}
 */
export function revokeAllKinAvatarUrls() {
 for (const url of avatarUrlCache.values()) {
  try { URL.revokeObjectURL(url); } catch {}
 }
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
   while (pendingKins.length) {
    const p = pendingKins.shift();
    clearTimeout(p.timer);
    p.resolve(norm);
   }
   if (norm.ok) for (const cb of kinsListeners) { try { cb(norm); } catch {} }
   if (msg.id == null) return;
  }
  if (msg.id == null) return;
  const entry = pending.get(msg.id);
  if (!entry || (entry.kin && msg.kin !== entry.kin)) return;
  pending.delete(msg.id);
  clearTimeout(entry.timer);
  entry.resolve(msg);
 });
 window.addEventListener("pagehide", (ev) => { if (!ev?.persisted) revokeAllKinAvatarUrls(); });
 window.addEventListener("beforeunload", revokeAllKinAvatarUrls);
}

function sendKinRequest(payload, timeoutMs = 4000) {
 if (!isIframe) {
  return Promise.resolve({ kin: payload.kin, ok: false, body: null, standalone: true });
 }
 const id = nextMsgId++;
 return new Promise((resolve) => {
  const timer = setTimeout(() => {
   pending.delete(id);
   resolve({ kin: payload.kin, id, ok: false, body: null, timeout: true });
  }, timeoutMs);
  pending.set(id, { resolve, timer, kin: payload.kin });
  window.parent.postMessage({ ...payload, id }, "*");
 });
}

/* -------------------------------------------------------------------------- */
/* Environment, Kins Discovery, & Avatar Session Caching                      */
/* -------------------------------------------------------------------------- */

/**
 * Determine whether the Screen is running embedded inside Kindroid's iframe host.
 * @returns {boolean} True when hosted inside an iframe.
 */
export function isEmbeddedInKindroid() {
 return isIframe;
}

/**
 * Subscribe to live updates of the attached Kins list.
 * @param {Function} cb Listener called with `{ ok, kins, current }`.
 * @returns {Function} Unsubscribe callback.
 */
export function onAttachedKinsChanged(cb) {
 if (typeof cb === "function") kinsListeners.add(cb);
 return () => kinsListeners.delete(cb);
}

/**
 * Request attached Kins from the Kindroid host frame.
 * @param {object} [opts] Query options.
 * @param {boolean} [opts.fresh] Bypass cached Kins response.
 * @returns {Promise<{ok: boolean, kins: Array<object>, current: any, timeout?: boolean}>} Host Kins reply.
 */
export async function getAttachedKins({ fresh = false } = {}) {
 if (!isIframe) return { ok: false, kins: [], current: null, standalone: true };
 if (!fresh && latestKinsMsg?.ok) return latestKinsMsg;
 return new Promise((resolve) => {
  const timer = setTimeout(() => {
   const idx = pendingKins.findIndex((p) => p.timer === timer);
   if (idx >= 0) pendingKins.splice(idx, 1);
   resolve({ ok: false, kins: [], current: null, timeout: true });
  }, 4000);
  pendingKins.push({ resolve, timer });
  window.parent.postMessage({ kin: "kins" }, "*");
 });
}

/**
 * Fetch the raw avatar Blob for a Kin via `{ kin: "avatar", id, kin_id }`.
 * @param {string|null} [kinId] Target Kin ID (defaults to host active Kin).
 * @returns {Promise<Blob|null>} Avatar Blob or null if unavailable.
 */
export async function fetchKinAvatarBlob(kinId = null) {
 if (!isIframe) return null;
 const payload = kinId ? { kin: "avatar", kin_id: kinId } : { kin: "avatar" };
 const res = await sendKinRequest(payload, 10000);
 if (res.ok && res.body instanceof Blob) return res.body;
 return null;
}

/**
 * Get a session-cached `blob:` ObjectURL for a Kin's avatar, fetching once if needed.
 * Automatically revokes all cached ObjectURLs on page unload.
 * @param {string|null} kinId Kin identifier.
 * @returns {Promise<string|null>} Blob ObjectURL or null if unavailable.
 */
export async function getKinAvatarObjectUrl(kinId) {
 const key = kinId || "default";
 if (avatarUrlCache.has(key)) return avatarUrlCache.get(key);
 if (!isIframe) return null;
 if (avatarInFlight.has(key)) return avatarInFlight.get(key);
 const p = (async () => {
  try {
   const blob = await fetchKinAvatarBlob(kinId);
   if (!(blob instanceof Blob) || blob.size === 0) {
    if (await isAvatarDebugEnabled()) {
     submitMailboxJob("debug_log_client", { category: "kin_avatar", event: "avatar_miss", data: { kinId: key } }).catch(() => {});
    }
    return null;
   }
   const prev = avatarUrlCache.get(key);
   if (prev) try { URL.revokeObjectURL(prev); } catch {}
   const objUrl = URL.createObjectURL(blob);
   avatarUrlCache.set(key, objUrl);
   if (await isAvatarDebugEnabled()) {
    submitMailboxJob("debug_log_client", { category: "kin_avatar", event: "avatar_ok", data: { kinId: key, bytes: blob.size } }).catch(() => {});
   }
   return objUrl;
  } catch {
   return null;
  } finally {
   avatarInFlight.delete(key);
  }
 })();
 avatarInFlight.set(key, p);
 return p;
}

/* -------------------------------------------------------------------------- */
/* Storage (`files.read` / `files.write`), External Links, Save, & Mailbox    */
/* -------------------------------------------------------------------------- */

/**
 * Check whether `{ kin: "open" }` external navigation is still permitted by the host.
 * @returns {boolean} True when opening external HTTPS links is allowed.
 */
export function canOpenExternalLinks() {
 return !openBlockedByHost;
}

function extractHostErr(res) {
 const detail = typeof res?.error === "string" && res.error.trim()
  ? res.error.trim()
  : typeof res?.summary === "string" && res.summary.trim()
  ? res.summary.trim()
  : typeof res?.message === "string" && res.message.trim()
  ? res.message.trim()
  : "";
 const status = Number.isFinite(Number(res?.status)) ? Number(res.status) : (Number.isFinite(Number(res?.statusCode)) ? Number(res.statusCode) : null);
 return { error: detail || null, status };
}

/**
 * Format a clear user-facing hint for a failed Kindroid storage read, surfacing any host error detail
 * and reminding the user to check their connection or Kindroid Apps credits/allowance.
 * @param {{timeout?: boolean, error?: string|null, status?: number|null, parseError?: boolean}} [res] Read result object.
 * @returns {string} Human-readable hint string.
 */
export function formatStorageReadHint(res = {}) {
 if (res?.parseError) return "Stored data could not be parsed cleanly. Check connection or retry.";
 const detail = res?.error ? ` (${res.error})` : (res?.status ? ` (HTTP ${res.status})` : "");
 if (res?.status === 402 || /402|credit|allowance|quota|exhaust/i.test(String(res?.error || ""))) {
  return `Kindroid storage read rejected${detail}. Please check your Kindroid Apps credits/allowance before retrying.`;
 }
 if (res?.timeout) {
  return "Storage read timed out. Check your connection or Kindroid Apps credits/allowance and retry.";
 }
 return `Storage read failed${detail}. Check your connection or Kindroid Apps credits/allowance and retry.`;
}

/**
 * Read a text file via `files.read`, distinguishing transport failure (`ok: false`) from missing (`missing: true`).
 * @param {string} path Relative path in program storage.
 * @param {number} [timeoutMs] Request timeout in milliseconds.
 * @returns {Promise<{ok: boolean, missing: boolean, timeout: boolean, body: string|null, error?: string|null, status?: number|null}>} Structured read result.
 */
export async function readKinText(path, timeoutMs = 25000) {
 const res = await sendKinRequest({ kin: "files.read", path }, timeoutMs);
 if (!res.ok) {
  return { ok: false, missing: false, timeout: Boolean(res.timeout), body: null, ...extractHostErr(res) };
 }
 if (res.body === null || res.body === undefined) {
  return { ok: true, missing: true, timeout: false, body: null };
 }
 return {
  ok: true,
  missing: false,
  timeout: false,
  body: typeof res.body === "string" ? res.body : String(res.body)
 };
}

/**
 * Read and parse a JSON file safely, returning `{ ok, missing, timeout, data, parseError, error, status }`.
 * Callers MUST treat `ok: false` as a read error and never overwrite the remote file with defaults.
 * @param {string} path Relative path in program storage.
 * @param {number} [timeoutMs] Request timeout in milliseconds.
 * @returns {Promise<{ok: boolean, missing: boolean, timeout: boolean, data: any|null, parseError?: boolean, error?: string|null, status?: number|null}>} Safe JSON read outcome.
 */
export async function readKinJson(path, timeoutMs = 6000) {
 const res = await sendKinRequest({ kin: "files.read", path }, timeoutMs);
 if (!res.ok) {
  return { ok: false, missing: false, timeout: Boolean(res.timeout), data: null, standalone: Boolean(res.standalone), ...extractHostErr(res) };
 }
 if (res.body === null || res.body === undefined) {
  return { ok: true, missing: true, timeout: false, data: null };
 }
 if (typeof res.body === "string") {
  try {
   return { ok: true, missing: false, timeout: false, data: JSON.parse(res.body) };
  } catch {
   return { ok: false, missing: false, timeout: false, data: null, parseError: true };
  }
 }
 return { ok: true, missing: false, timeout: false, data: res.body };
}

/**
 * Convenience reader returning parsed JSON/text or null on error/missing.
 * @param {string} path Relative path in program storage.
 * @param {number} [timeoutMs] Request timeout in milliseconds.
 * @returns {Promise<any|null>} Parsed value or null.
 */
export async function readKinFile(path, timeoutMs = 6000) {
 const res = await sendKinRequest({ kin: "files.read", path }, timeoutMs);
 if (!res.ok) return null;
 if (res.body === null || res.body === undefined) return null;
 if (typeof res.body === "string") {
  try { return JSON.parse(res.body); } catch { return res.body; }
 }
 return res.body;
}

const MAX_KIN_WRITE_BYTES = 5 * 1024 * 1024;
const MAX_KIN_SAVE_BYTES = 100 * 1024 * 1024;

/**
 * Write a string or JSON-serializable object via `files.write`, enforcing Kindroid's 5 MB file cap and path safety.
 * @param {string} path Relative target path inside program storage.
 * @param {string|object} bodyObj Data to store.
 * @param {number} [timeoutMs] Host acknowledgement timeout in milliseconds (default 8000).
 * @returns {Promise<boolean>} True if host acknowledged write.
 */
export async function writeKinFile(path, bodyObj, timeoutMs = 8000) {
 if (typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\") || path.includes("\0") || /(?:^|\/)\.\.(?:\/|$)/.test(path)) {
  return false;
 }
 let body;
 try {
  body = typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
 } catch {
  return false;
 }
 if (typeof body !== "string") return false;
 if (body.length > MAX_KIN_WRITE_BYTES) return false;
 if (body.length > 1600000 && typeof TextEncoder !== "undefined" && new TextEncoder().encode(body).byteLength > MAX_KIN_WRITE_BYTES) {
  return false;
 }
 const res = await sendKinRequest({ kin: "files.write", path, body }, timeoutMs);
 return Boolean(res.ok);
}

/**
 * Open an external HTTPS URL via Kindroid's user-confirmed `{ kin: "open" }` flow.
 * @param {string} url Destination HTTPS URL (<= 2000 chars).
 * @returns {Promise<boolean>} True if opened.
 */
export async function openExternalUrl(url) {
 if (openBlockedByHost) return false;
 if (typeof url !== "string" || url.length > 2000 || !/^https:\/\//i.test(url)) return false;
 if (!isIframe) { window.open(url, "_blank", "noopener,noreferrer"); return true; }
 const res = await sendKinRequest({ kin: "open", url }, 30000);
 if (!res.ok) {
  if (!res.timeout) openBlockedByHost = true;
  return false;
 }
 return true;
}

/**
 * Export/download a file via `{ kin: "save" }` inside Kindroid, or browser download outside iframe.
 * @param {string} name Suggested filename.
 * @param {string|Blob} body File content.
 * @returns {Promise<{ok: boolean, mode: string, timeout?: boolean}>} Save result.
 */
export async function saveKinFile(name, body) {
 const safeName = String(name || "stargazer_export.txt").replace(/[/\\:\0]/g, "_").slice(0, 120) || "stargazer_export.txt";
 const byteSize = body instanceof Blob ? body.size : (typeof TextEncoder !== "undefined" ? new TextEncoder().encode(String(body ?? "")).byteLength : String(body ?? "").length);
 if (byteSize > MAX_KIN_SAVE_BYTES) return { ok: false, mode: isIframe ? "kindroid" : "browser", oversized: true };
 if (!isIframe) {
  let url = null;
  try {
   const mime = safeName.endsWith(".json")
    ? "application/json;charset=utf-8"
    : safeName.endsWith(".txt")
    ? "text/plain;charset=utf-8"
    : safeName.endsWith(".csv")
    ? "text/csv;charset=utf-8"
    : "application/octet-stream";
   url = URL.createObjectURL(body instanceof Blob ? body : new Blob([String(body)], { type: mime }));
   const a = document.createElement("a");
   a.href = url;
   a.download = safeName;
   document.body.appendChild(a);
   a.click();
   a.remove();
   const revokeTarget = url;
   setTimeout(() => { try { URL.revokeObjectURL(revokeTarget); } catch {} }, 10000);
   return { ok: true, mode: "browser" };
  } catch {
   if (url) try { URL.revokeObjectURL(url); } catch {}
   return { ok: false, mode: "browser" };
  }
 }
 const t0 = Date.now();
 const res = await sendKinRequest({ kin: "save", name: safeName, body }, 60000);
 const elapsedMs = Date.now() - t0;
 // On desktop, cancelling a save dialog blocks both `save` and `open` for the session; fast (<250ms) rejections on mobile indicate unsupported save rather than interactive Cancel
 if (!res.ok && !res.timeout && elapsedMs >= 250) {
  openBlockedByHost = true;
 }
 return { ok: Boolean(res.ok), mode: "kindroid", timeout: Boolean(res.timeout) };
}

/**
 * Wake the single-runner backend orchestrator via `process_queue` unless it is already running or rate-limited.
 * @returns {Promise<void>}
 */
function maybeWakeOrchestrator() {
 if (wakePromise) return wakePromise;
 const now = Date.now();
 if (now < actionRateLimitedUntilMs || now - lastActionTriggerMs < 3000) return Promise.resolve();
 wakePromise = (async () => {
  try {
   const presRes = await readKinJson("presence/orchestrator.json", 4000);
   if (!presRes.ok && presRes.timeout) return;
   const presence = presRes.data;
   if (presence?.status === "running" && Date.now() - (presence.updated_at_ms || 0) < 25000) return;
   lastActionTriggerMs = Date.now();
   const res = await sendKinRequest({ kin: "action", name: "process_queue", input: { reason: "screen_job" } }, 35000);
   if (res.timeout) lastActionTriggerMs = Date.now();
   if (!res.ok && String(res.summary || "").toLowerCase().includes("hour")) actionRateLimitedUntilMs = Date.now() + 60000;
  } finally { wakePromise = null; }
 })();
 return wakePromise;
}

/**
 * Enqueue a backend job via `jobs/req_*`, wake `process_queue` if needed, and poll `jobs/res_*` for completion.
 * @param {string} type Backend job type identifier.
 * @param {object} [payload] Job arguments.
 * @param {Function|null} [onProgress] Optional progress callback `(progDoc) => void`.
 * @returns {Promise<any>} Job result payload.
 */
export async function submitMailboxJob(type, payload = {}, onProgress = null) {
 if (!isIframe) throw new Error("Background jobs require running inside Kindroid Apps.");
 const jobId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
 const reqPath = `jobs/req_${Date.now()}_${jobId}.json`;
 const progPath = `jobs/prog_${jobId}.json`;
 const resPath = `jobs/res_${jobId}.json`;
 if (!(await writeKinFile(reqPath, { jobId, type, payload, createdAtMs: Date.now() }))) {
  throw new Error("Could not write job request to Kindroid storage.");
 }
 maybeWakeOrchestrator();
 const start = Date.now();
 let delayMs = 900;
 let rewoke = false;
 let sawProg = false;
 while (Date.now() - start < 180000) {
  await new Promise((r) => setTimeout(r, delayMs));
  delayMs = Math.min(3000, Math.round(delayMs * 1.15));
  const res = await readKinFile(resPath);
  if (res && typeof res === "object") {
   if (!res.ok) throw new Error(res.error || "Job failed");
   return res.data;
  }
  if (onProgress) {
   const prog = await readKinFile(progPath);
   if (prog?.detail) {
    sawProg = true;
    onProgress(prog);
   }
  }
  if (!rewoke && !sawProg && Date.now() - start > 10000) {
   rewoke = true;
   maybeWakeOrchestrator();
  }
 }
 throw new Error("Timed out waiting for background runner.");
}
