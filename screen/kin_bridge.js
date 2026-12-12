/**
 * Kindroid Screen postMessage bridge + single-runner mailbox client.
 * Safely degrades when viewed standalone outside Kindroid's iframe.
 */

let nextMsgId = 1;
const pending = new Map();
const kinsListeners = new Set();
let openBlockedByHost = false;
let lastActionTriggerMs = 0;
let actionRateLimitedUntilMs = 0;
let actionInFlight = false;

const isIframe = typeof window !== "undefined" && window.parent && window.parent !== window;

if (typeof window !== "undefined") {
  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object" || !msg.kin) return;
    if (msg.kin === "kins" && msg.ok) {
      for (const cb of kinsListeners) {
        try { cb(msg); } catch {}
      }
    }
    if (msg.id == null) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    entry.resolve(msg);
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
    pending.set(id, { resolve, timer });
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

export async function getAttachedKins() {
  if (!isIframe) return { ok: false, kins: [], current: null, standalone: true };
  const res = await sendKinRequest({ kin: "kins" }, 4000);
  if (!res.ok) return { ok: false, kins: [], current: res.current || null };
  return {
    ok: true,
    kins: Array.isArray(res.kins) ? res.kins : [],
    current: res.current || null
  };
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
  if (!isIframe) {
    window.open(url, "_blank", "noopener,noreferrer");
    return true;
  }
  const res = await sendKinRequest({ kin: "open", url }, 30000);
  if (!res.ok) {
    openBlockedByHost = true;
    return false;
  }
  return true;
}

export async function saveKinFile(name, body) {
  if (!isIframe) {
    try {
      const mime = String(name).endsWith(".json")
        ? "application/json;charset=utf-8"
        : String(name).endsWith(".csv")
        ? "text/csv;charset=utf-8"
        : "application/octet-stream";
      const blob = body instanceof Blob ? body : new Blob([String(body)], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { ok: true, mode: "browser" };
    } catch {
      return { ok: false, mode: "browser" };
    }
  }
  const res = await sendKinRequest({ kin: "save", name, body }, 60000);
  return {
    ok: Boolean(res.ok),
    mode: "kindroid",
    timeout: Boolean(res.timeout)
  };
}

async function maybeWakeOrchestrator() {
  const now = Date.now();
  if (actionInFlight) return;
  if (now < actionRateLimitedUntilMs) return;
  if (now - lastActionTriggerMs < 3000) return;

  const presence = await readKinFile("presence/orchestrator.json");
  const isFreshRunning =
    presence &&
    presence.status === "running" &&
    now - (presence.updated_at_ms || 0) < 25000;
  if (isFreshRunning) return;

  actionInFlight = true;
  lastActionTriggerMs = now;
  try {
    const res = await sendKinRequest({ kin: "action", name: "process_queue", input: { reason: "screen_job" } }, 35000);
    if (!res.ok && String(res.summary || "").toLowerCase().includes("hour")) {
      actionRateLimitedUntilMs = Date.now() + 60000;
    }
  } finally {
    actionInFlight = false;
  }
}

/**
 * Submit a job through the single-runner mailbox (`jobs/req_*` -> `jobs/res_*`),
 * waking `process_queue` only if the orchestrator isn't already alive.
 */
export async function submitMailboxJob(type, payload = {}, onProgress = null) {
  if (!isIframe) {
    throw new Error("Background jobs require running inside Kindroid Apps.");
  }
  const jobId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const reqPath = `jobs/req_${Date.now()}_${jobId}.json`;
  const progPath = `jobs/prog_${jobId}.json`;
  const resPath = `jobs/res_${jobId}.json`;

  const wrote = await writeKinFile(reqPath, {
    jobId,
    type,
    payload,
    createdAtMs: Date.now()
  });
  if (!wrote) {
    throw new Error("Could not write job request to Kindroid storage.");
  }

  // Fire-and-forget wake (refused calls are non-fatal if another runner is active)
  maybeWakeOrchestrator();

  const start = Date.now();
  const maxWaitMs = 180000;
  let delayMs = 900;

  while (Date.now() - start < maxWaitMs) {
    await new Promise((r) => setTimeout(r, delayMs));
    delayMs = Math.min(3000, Math.round(delayMs * 1.15));

    const res = await readKinFile(resPath);
    if (res && typeof res === "object") {
      if (!res.ok) {
        throw new Error(res.error || "Job failed");
      }
      return res.data;
    }
    if (onProgress) {
      const prog = await readKinFile(progPath);
      if (prog && prog.detail) {
        onProgress(prog);
      }
    }
  }

  throw new Error("Timed out waiting for background runner.");
}
