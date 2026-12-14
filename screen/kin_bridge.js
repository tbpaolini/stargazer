let nextMsgId = 1, latestKinsMsg = null, openBlockedByHost = false, lastActionTriggerMs = 0, actionRateLimitedUntilMs = 0, wakePromise = null;
const pending = new Map(), kinsListeners = new Set(), pendingKins = [];
const isIframe = typeof window !== "undefined" && window.parent && window.parent !== window;
function normalizeKinsMsg(msg) {
  const raw = Array.isArray(msg?.kins) ? msg.kins : Array.isArray(msg?.body) ? msg.body : [];
  return { ok: Boolean(msg?.ok), kins: raw.filter((k) => k && k.id).map((k) => ({ id: String(k.id), name: String(k.name || "Kin"), groups: Array.isArray(k.groups) ? k.groups : [] })), current: msg?.current ?? null };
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
      if (norm.ok) for (const cb of kinsListeners) { try { cb(norm); } catch {} }
      if (msg.id == null) return;
    }
    if (msg.id == null) return;
    const entry = pending.get(msg.id);
    if (!entry || (entry.kin && msg.kin !== entry.kin)) return;
    pending.delete(msg.id); clearTimeout(entry.timer); entry.resolve(msg);
  });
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
export function isEmbeddedInKindroid() {
  return isIframe;
}
export function onAttachedKinsChanged(cb) {
  if (typeof cb === "function") kinsListeners.add(cb);
  return () => kinsListeners.delete(cb);
}
export async function getAttachedKins({ fresh = false } = {}) {
  if (!isIframe) return { ok: false, kins: [], current: null, standalone: true };
  if (!fresh && latestKinsMsg?.ok) return latestKinsMsg;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const idx = pendingKins.findIndex((p) => p.timer === timer);
      if (idx >= 0) pendingKins.splice(idx, 1);
      resolve({ ok: false, kins: [], current: null, timeout: true });
    }, 2000);
    pendingKins.push({ resolve, timer });
    window.parent.postMessage({ kin: "kins" }, "*");
  });
}
export async function fetchKinAvatarBlob(kinId = null) {
  if (!isIframe) return null;
  const payload = kinId ? { kin: "avatar", kin_id: kinId } : { kin: "avatar" };
  const res = await sendKinRequest(payload, 10000);
  if (res.ok && res.body instanceof Blob) return res.body;
  return null;
}
export function canOpenExternalLinks() {
  return !openBlockedByHost;
}
export async function readKinText(path, timeoutMs = 25000) {
  const res = await sendKinRequest({ kin: "files.read", path }, timeoutMs);
  if (!res.ok) {
    return {
      ok: false,
      missing: false,
      timeout: Boolean(res.timeout),
      body: null
    };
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
export async function readKinFile(path, timeoutMs = 6000) {
  const res = await sendKinRequest({ kin: "files.read", path }, timeoutMs);
  if (!res.ok) return null;
  if (res.body === null || res.body === undefined) return null;
  if (typeof res.body === "string") {
    try {
      return JSON.parse(res.body);
    } catch {
      return res.body;
    }
  }
  return res.body;
}
export async function writeKinFile(path, bodyObj) {
  const body = typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
  const res = await sendKinRequest({ kin: "files.write", path, body }, 4500);
  return Boolean(res.ok);
}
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
export async function saveKinFile(name, body) {
  if (!isIframe) {
    try {
      const mime = String(name).endsWith(".json") ? "application/json;charset=utf-8" : String(name).endsWith(".csv") ? "text/csv;charset=utf-8" : "application/octet-stream";
      const url = URL.createObjectURL(body instanceof Blob ? body : new Blob([String(body)], { type: mime }));
      const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { ok: true, mode: "browser" };
    } catch { return { ok: false, mode: "browser" }; }
  }
  const res = await sendKinRequest({ kin: "save", name, body }, 60000);
  return { ok: Boolean(res.ok), mode: "kindroid", timeout: Boolean(res.timeout) };
}
function maybeWakeOrchestrator() {
  if (wakePromise) return wakePromise;
  const now = Date.now();
  if (now < actionRateLimitedUntilMs || now - lastActionTriggerMs < 3000) return Promise.resolve();
  wakePromise = (async () => {
    try {
      const presence = await readKinFile("presence/orchestrator.json");
      if (presence?.status === "running" && Date.now() - (presence.updated_at_ms || 0) < 25000) return;
      lastActionTriggerMs = Date.now();
      const res = await sendKinRequest({ kin: "action", name: "process_queue", input: { reason: "screen_job" } }, 35000);
      if (!res.ok && String(res.summary || "").toLowerCase().includes("hour")) actionRateLimitedUntilMs = Date.now() + 60000;
    } finally { wakePromise = null; }
  })();
  return wakePromise;
}
export async function submitMailboxJob(type, payload = {}, onProgress = null) {
  if (!isIframe) throw new Error("Background jobs require running inside Kindroid Apps.");
  const jobId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const reqPath = `jobs/req_${Date.now()}_${jobId}.json`, progPath = `jobs/prog_${jobId}.json`, resPath = `jobs/res_${jobId}.json`;
  if (!(await writeKinFile(reqPath, { jobId, type, payload, createdAtMs: Date.now() }))) throw new Error("Could not write job request to Kindroid storage.");
  maybeWakeOrchestrator();
  const start = Date.now(); let delayMs = 900, rewoke = false, sawProg = false;
  while (Date.now() - start < 180000) {
    await new Promise((r) => setTimeout(r, delayMs));
    delayMs = Math.min(3000, Math.round(delayMs * 1.15));
    const res = await readKinFile(resPath);
    if (res && typeof res === "object") { if (!res.ok) throw new Error(res.error || "Job failed"); return res.data; }
    const prog = await readKinFile(progPath);
    if (prog?.detail) { sawProg = true; if (onProgress) onProgress(prog); }
    else if (!rewoke && !sawProg && Date.now() - start > 10000) { rewoke = true; maybeWakeOrchestrator(); }
  }
  throw new Error("Timed out waiting for background runner.");
}
